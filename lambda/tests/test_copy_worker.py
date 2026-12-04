from s3_pull_sync import copy_worker
from tests.conftest import FakeContext


def test_copies_object_with_metadata(aws):
    aws.put_object(
        Bucket="source-bucket",
        Key="in/a.json",
        Body=b'{"a": 1}',
        ContentType="application/json",
        ContentEncoding="identity",
        CacheControl="max-age=60",
        ContentDisposition="inline",
        ContentLanguage="en",
        Metadata={"origin": "vendor"},
    )

    result = copy_worker.handler({"Items": [{"key": "in/a.json", "size": 8}]}, FakeContext())

    assert result == {"results": [{"key": "in/a.json", "status": "copied"}]}
    copied = aws.get_object(Bucket="target-bucket", Key="out/a.json")
    assert copied["Body"].read() == b'{"a": 1}'
    assert copied["ContentType"] == "application/json"
    assert copied["ContentEncoding"] == "identity"
    assert copied["CacheControl"] == "max-age=60"
    assert copied["ContentDisposition"] == "inline"
    assert copied["ContentLanguage"] == "en"
    assert copied["Metadata"] == {"origin": "vendor"}


def test_missing_source_key_is_reported_as_failed(aws):
    aws.put_object(Bucket="source-bucket", Key="in/ok.txt", Body=b"x")

    result = copy_worker.handler(
        {"Items": [{"key": "in/gone.txt", "size": 1}, {"key": "in/ok.txt", "size": 1}]}, FakeContext()
    )

    gone, ok = result["results"]
    assert gone["key"] == "in/gone.txt"
    assert gone["status"] == "failed"
    assert "NoSuchKey" in gone["error"]
    assert ok == {"key": "in/ok.txt", "status": "copied"}


def test_defers_when_time_budget_is_low(aws):
    aws.put_object(Bucket="source-bucket", Key="in/a.txt", Body=b"x")

    result = copy_worker.handler(
        {"Items": [{"key": "in/a.txt", "size": 1}]}, FakeContext(remaining_ms=copy_worker.SAFETY_MS - 1)
    )

    assert result == {"results": [{"key": "in/a.txt", "status": "deferred"}]}
    assert aws.list_objects_v2(Bucket="target-bucket").get("KeyCount") == 0
