import json

from s3_pull_sync import plan
from tests.conftest import FakeContext


def read_jsonl(s3, key):
    body = s3.get_object(Bucket="work-bucket", Key=key)["Body"].read().decode("utf-8")
    return [json.loads(line) for line in body.splitlines()]


def test_plan_writes_copy_manifest(aws):
    aws.put_object(Bucket="source-bucket", Key="in/new.txt", Body=b"abc")
    aws.put_object(Bucket="source-bucket", Key="in/same.txt", Body=b"x")
    aws.put_object(Bucket="source-bucket", Key="in/resized.txt", Body=b"xx")
    aws.put_object(Bucket="target-bucket", Key="out/same.txt", Body=b"x")
    aws.put_object(Bucket="target-bucket", Key="out/resized.txt", Body=b"x")
    aws.put_object(Bucket="target-bucket", Key="out/extra.txt", Body=b"x")

    result = plan.handler({"runId": "run-1"}, FakeContext())

    assert result == {
        "runId": "run-1",
        "copyManifestKey": "runs/run-1/copy.jsonl",
        "deleteManifestKey": "runs/run-1/delete.jsonl",
        "copyCount": 2,
        "deleteCount": 0,
    }
    assert read_jsonl(aws, "runs/run-1/copy.jsonl") == [
        {"key": "in/new.txt", "size": 3},
        {"key": "in/resized.txt", "size": 2},
    ]
    assert read_jsonl(aws, "runs/run-1/delete.jsonl") == []


def test_plan_writes_delete_manifest_when_enabled(aws, monkeypatch):
    monkeypatch.setenv("DELETE_EXTRANEOUS", "true")
    aws.put_object(Bucket="target-bucket", Key="out/extra.txt", Body=b"x")

    result = plan.handler({"runId": "run-2"}, FakeContext())

    assert result["deleteCount"] == 1
    assert read_jsonl(aws, "runs/run-2/delete.jsonl") == [{"key": "out/extra.txt"}]


def test_plan_handles_unicode_keys(aws):
    aws.put_object(Bucket="source-bucket", Key="in/café.txt", Body=b"x")
    plan.handler({"runId": "run-3"}, FakeContext())
    assert read_jsonl(aws, "runs/run-3/copy.jsonl") == [{"key": "in/café.txt", "size": 1}]
