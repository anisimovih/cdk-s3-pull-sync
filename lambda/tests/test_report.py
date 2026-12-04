import json
from unittest.mock import patch

from s3_pull_sync import report
from tests.conftest import FakeContext

EXEC_ARN = "arn:aws:states:us-east-1:111111111111:execution:sync:run-1"
PLAN = {"runId": "run-1", "copyManifestKey": "k", "deleteManifestKey": "k", "copyCount": 3, "deleteCount": 1}


def write_map_results(s3, name, batches):
    result_key = f"results/{name}/map-run/SUCCEEDED_0.json"
    s3.put_object(
        Bucket="work-bucket",
        Key=result_key,
        Body=json.dumps([{"Output": json.dumps({"results": batch})} for batch in batches]),
    )
    manifest_key = f"results/{name}/map-run/manifest.json"
    s3.put_object(
        Bucket="work-bucket",
        Key=manifest_key,
        Body=json.dumps(
            {"DestinationBucket": "work-bucket", "ResultFiles": {"SUCCEEDED": [{"Key": result_key}], "FAILED": [], "PENDING": []}}
        ),
    )
    return {"MapRunArn": "arn:map", "ResultWriterDetails": {"Bucket": "work-bucket", "Key": manifest_key}}


def test_summary_without_failures_does_not_alert(aws):
    copy = write_map_results(
        aws, "copy", [[{"key": "in/a", "status": "copied"}, {"key": "in/b", "status": "deferred"}], [{"key": "in/c", "status": "copied"}]]
    )
    delete = write_map_results(aws, "delete", [[{"key": "out/z", "status": "deleted"}]])

    with patch.object(report, "publish_alert") as alert:
        summary = report.handler(
            {"runId": "run-1", "executionArn": EXEC_ARN, "plan": PLAN, "copy": copy, "delete": delete}, FakeContext()
        )

    assert summary == {
        "planned": {"copy": 3, "delete": 1},
        "copied": 2,
        "deferred": 1,
        "failed": 0,
        "deleted": 1,
        "deleteFailed": 0,
        "executionArn": EXEC_ARN,
        "failuresUri": None,
    }
    alert.assert_not_called()
    stored = json.loads(aws.get_object(Bucket="work-bucket", Key="runs/run-1/summary.json")["Body"].read())
    assert stored == summary


def test_failures_are_written_and_alerted(aws):
    copy = write_map_results(aws, "copy", [[{"key": "in/a", "status": "failed", "error": "NoSuchKey"}]])

    with patch.object(report, "publish_alert") as alert:
        summary = report.handler(
            {"runId": "run-1", "executionArn": EXEC_ARN, "plan": PLAN, "copy": copy, "delete": None}, FakeContext()
        )

    assert summary["failed"] == 1
    assert summary["failuresUri"] == "s3://work-bucket/runs/run-1/failures.jsonl"
    body = aws.get_object(Bucket="work-bucket", Key="runs/run-1/failures.jsonl")["Body"].read().decode()
    assert json.loads(body.splitlines()[0]) == {"key": "in/a", "status": "failed", "error": "NoSuchKey"}
    alert.assert_called_once()
    _cfg, alerted_summary, failures = alert.call_args.args
    assert alerted_summary == summary
    assert failures == [{"key": "in/a", "status": "failed", "error": "NoSuchKey"}]


def test_skipped_maps_produce_zero_counts(aws):
    summary = report.handler(
        {"runId": "run-1", "executionArn": EXEC_ARN, "plan": PLAN, "copy": None, "delete": None}, FakeContext()
    )
    assert summary["copied"] == 0
    assert summary["deleted"] == 0


def test_alert_message_lists_keys_and_links(aws):
    from s3_pull_sync import clients

    summary = {
        "planned": {"copy": 25, "delete": 0}, "copied": 0, "deferred": 0, "failed": 25, "deleted": 0, "deleteFailed": 0,
        "executionArn": EXEC_ARN, "failuresUri": "s3://work-bucket/runs/run-1/failures.jsonl",
    }
    failures = [{"key": f"in/{i}", "status": "failed", "error": "boom"} for i in range(25)]
    with patch.object(clients.sns(), "publish") as publish:
        report.publish_alert(clients.config(), summary, failures)

    kwargs = publish.call_args.kwargs
    assert kwargs["Subject"] == "S3 pull sync: 25 object(s) failed"
    assert "in/19: boom" in kwargs["Message"]
    assert "in/20: boom" not in kwargs["Message"]
    assert "...and 5 more" in kwargs["Message"]
    assert "s3://work-bucket/runs/run-1/failures.jsonl" in kwargs["Message"]
    assert "console.aws.amazon.com/states/home?region=us-east-1" in kwargs["Message"]
