import json
from unittest.mock import patch

import pytest

from s3_pull_sync import report
from tests.conftest import FakeContext

EXEC_ARN = "arn:aws:states:us-east-1:111111111111:execution:sync:run-1"
PLAN = {"runId": "run-1", "copyManifestKey": "k", "deleteManifestKey": "k", "copyCount": 3, "deleteCount": 1}


def compact_lines(outputs):
    """COMPACT JSONL: one child execution output object per line."""
    return "".join(json.dumps(o) + "\n" for o in outputs)


def string_lines(outputs):
    """Defensive shape: each line is a JSON string holding the output document."""
    return "".join(json.dumps(json.dumps(o)) + "\n" for o in outputs)


def wrapped_lines(outputs):
    """Non-COMPACT shape: each line carries execution metadata and an Output string."""
    return "".join(json.dumps({"ExecutionArn": "arn:x", "Output": json.dumps(o), "Status": "SUCCEEDED"}) + "\n" for o in outputs)


def write_map_results(s3, name, outputs, encode=compact_lines, failed_outputs=None):
    files = {"SUCCEEDED": [], "FAILED": [], "PENDING": []}
    for status, chunk in (("SUCCEEDED", outputs), ("FAILED", failed_outputs)):
        if chunk is None:
            continue
        key = f"results/{name}/map-run/{status}_0.json"
        s3.put_object(Bucket="work-bucket", Key=key, Body=encode(chunk).encode("utf-8"))
        files[status].append({"Key": key, "Size": 1})
    manifest_key = f"results/{name}/map-run/manifest.json"
    s3.put_object(
        Bucket="work-bucket",
        Key=manifest_key,
        Body=json.dumps({"DestinationBucket": "work-bucket", "ResultFiles": files}),
    )
    return {"MapRunArn": "arn:map", "ResultWriterDetails": {"Bucket": "work-bucket", "Key": manifest_key}}


def run_report(copy=None, delete=None):
    return report.handler(
        {"runId": "run-1", "executionArn": EXEC_ARN, "plan": PLAN, "copy": copy, "delete": delete}, FakeContext()
    )


def read_failures(s3):
    body = s3.get_object(Bucket="work-bucket", Key="runs/run-1/failures.jsonl")["Body"].read().decode()
    return [json.loads(line) for line in body.splitlines()]


@pytest.mark.parametrize("encode", [compact_lines, string_lines, wrapped_lines])
def test_summary_without_failures_does_not_alert(aws, encode):
    copy = write_map_results(
        aws, "copy", [{"copied": 1, "deferred": 1, "failures": []}, {"copied": 1, "deferred": 0, "failures": []}], encode
    )
    delete = write_map_results(aws, "delete", [{"deleted": 1, "failures": []}], encode)

    with patch.object(report, "publish_alert") as alert:
        summary = run_report(copy, delete)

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


@pytest.mark.parametrize("encode", [compact_lines, wrapped_lines])
def test_copy_failures_are_written_and_alerted(aws, encode):
    copy = write_map_results(
        aws, "copy", [{"copied": 2, "deferred": 0, "failures": [{"key": "in/a", "error": "NoSuchKey"}]}], encode
    )

    with patch.object(report, "publish_alert") as alert:
        summary = run_report(copy)

    assert summary["copied"] == 2
    assert summary["failed"] == 1
    assert summary["failuresUri"] == "s3://work-bucket/runs/run-1/failures.jsonl"
    assert read_failures(aws) == [{"action": "copy", "key": "in/a", "error": "NoSuchKey"}]
    alert.assert_called_once()
    _cfg, alerted_summary, failures = alert.call_args.args
    assert alerted_summary == summary
    assert failures == [{"action": "copy", "key": "in/a", "error": "NoSuchKey"}]


def test_delete_failures_are_counted_and_alerted(aws):
    delete = write_map_results(
        aws, "delete", [{"deleted": 3, "failures": [{"key": "out/z", "error": "AccessDenied: Access Denied"}]}]
    )

    with patch.object(report, "publish_alert") as alert:
        summary = run_report(delete=delete)

    assert summary["deleted"] == 3
    assert summary["deleteFailed"] == 1
    assert summary["failed"] == 0
    assert read_failures(aws) == [{"action": "delete", "key": "out/z", "error": "AccessDenied: Access Denied"}]
    alert.assert_called_once()


def test_failed_copy_batch_expands_to_one_failure_per_key(aws):
    copy = write_map_results(
        aws,
        "copy",
        [
            {"copied": 1, "deferred": 0, "failures": []},
            {
                "failedBatch": {
                    "items": [{"key": "in/x", "size": 1}, {"key": "in/y", "size": 2}],
                    "error": "States.Timeout",
                    "cause": "c" * 1000,
                }
            },
        ],
    )

    with patch.object(report, "publish_alert"):
        summary = run_report(copy)

    assert summary["copied"] == 1
    assert summary["failed"] == 2
    failures = read_failures(aws)
    assert [f["key"] for f in failures] == ["in/x", "in/y"]
    assert all(f["action"] == "copy" for f in failures)
    assert failures[0]["error"].startswith("States.Timeout: ccc")
    assert len(failures[0]["error"]) == 500


def test_failed_delete_batch_expands_to_one_failure_per_key(aws):
    delete = write_map_results(
        aws,
        "delete",
        [{"failedBatch": {"items": [{"key": "out/a"}, {"key": "out/b"}], "error": "Lambda.Unknown", "cause": "boom"}}],
    )

    with patch.object(report, "publish_alert"):
        summary = run_report(delete=delete)

    assert summary["deleteFailed"] == 2
    assert summary["deleted"] == 0
    assert read_failures(aws) == [
        {"action": "delete", "key": "out/a", "error": "Lambda.Unknown: boom"},
        {"action": "delete", "key": "out/b", "error": "Lambda.Unknown: boom"},
    ]


def test_failed_result_files_are_read(aws):
    copy = write_map_results(
        aws,
        "copy",
        [{"copied": 1, "deferred": 0, "failures": []}],
        failed_outputs=[{"failedBatch": {"items": [{"key": "in/q"}], "error": "E", "cause": "C"}}],
    )

    with patch.object(report, "publish_alert"):
        summary = run_report(copy)

    assert summary["copied"] == 1
    assert summary["failed"] == 1


def test_mixed_copy_and_delete_failures_alert_with_total(aws):
    from s3_pull_sync import clients

    copy = write_map_results(
        aws,
        "copy",
        [
            {"copied": 0, "deferred": 0, "failures": [{"key": "in/a", "error": "NoSuchKey"}]},
            {"failedBatch": {"items": [{"key": "in/b"}], "error": "States.TaskFailed", "cause": "crash"}},
        ],
    )
    delete = write_map_results(aws, "delete", [{"deleted": 0, "failures": [{"key": "out/z", "error": "AccessDenied"}]}])

    with patch.object(clients.sns(), "publish") as publish:
        summary = run_report(copy, delete)

    assert summary["failed"] == 2
    assert summary["deleteFailed"] == 1
    kwargs = publish.call_args.kwargs
    assert kwargs["Subject"] == "S3 pull sync: 3 object(s) failed"
    assert "in/a: NoSuchKey" in kwargs["Message"]
    assert "in/b: States.TaskFailed: crash" in kwargs["Message"]
    assert "out/z: AccessDenied" in kwargs["Message"]


def test_skipped_maps_produce_zero_counts(aws):
    summary = run_report()
    assert summary["copied"] == 0
    assert summary["deleted"] == 0


def test_result_files_are_streamed_line_by_line(aws):
    copy = write_map_results(aws, "copy", [{"copied": 1, "deferred": 0, "failures": []}])
    original_get_object = aws.get_object
    streamed = []

    from s3_pull_sync import clients

    def spy_get_object(**kwargs):
        response = original_get_object(**kwargs)
        if kwargs["Key"].endswith("SUCCEEDED_0.json"):
            body = response["Body"]
            original_iter_lines = body.iter_lines

            def iter_lines(*args, **kw):
                streamed.append(kwargs["Key"])
                return original_iter_lines(*args, **kw)

            original_read = body.read

            def bounded_read(amt=None):
                assert amt is not None, "whole-file reads are not allowed"
                return original_read(amt)

            body.iter_lines = iter_lines
            body.read = bounded_read
        return response

    with patch.object(clients.target_s3(), "get_object", side_effect=spy_get_object):
        summary = run_report(copy)

    assert streamed == ["results/copy/map-run/SUCCEEDED_0.json"]
    assert summary["copied"] == 1


def test_alert_message_lists_keys_and_links(aws):
    from s3_pull_sync import clients

    summary = {
        "planned": {"copy": 25, "delete": 0}, "copied": 0, "deferred": 0, "failed": 25, "deleted": 0, "deleteFailed": 0,
        "executionArn": EXEC_ARN, "failuresUri": "s3://work-bucket/runs/run-1/failures.jsonl",
    }
    failures = [{"action": "copy", "key": f"in/{i}", "error": "boom"} for i in range(25)]
    with patch.object(clients.sns(), "publish") as publish:
        report.publish_alert(clients.config(), summary, failures)

    kwargs = publish.call_args.kwargs
    assert kwargs["Subject"] == "S3 pull sync: 25 object(s) failed"
    assert "in/19: boom" in kwargs["Message"]
    assert "in/20: boom" not in kwargs["Message"]
    assert "...and 5 more" in kwargs["Message"]
    assert "s3://work-bucket/runs/run-1/failures.jsonl" in kwargs["Message"]
    assert "console.aws.amazon.com/states/home?region=us-east-1" in kwargs["Message"]


def test_failed_batch_error_object_without_cause():
    from s3_pull_sync.report import MapTally

    tally = MapTally("copy", ("copied", "deferred"))
    tally.add({"failedBatch": {"items": [{"key": "in/a"}], "error": {"Error": "Sandbox.Timedout"}}})

    assert tally.failures == [{"action": "copy", "key": "in/a", "error": "Sandbox.Timedout"}]


def test_failed_batch_error_object_with_cause():
    from s3_pull_sync.report import MapTally

    tally = MapTally("delete", ("deleted",))
    tally.add({"failedBatch": {"items": [{"key": "out/a"}], "error": {"Error": "Lambda.Unknown", "Cause": "boom"}}})

    assert tally.failures == [{"action": "delete", "key": "out/a", "error": "Lambda.Unknown: boom"}]
