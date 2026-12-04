from unittest.mock import patch

from s3_pull_sync import copy_worker
from s3_pull_sync.errors import MAX_ERROR_CHARS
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

    assert result == {"copied": 1, "deferred": 0, "failures": []}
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

    assert result["copied"] == 1
    assert result["deferred"] == 0
    [failure] = result["failures"]
    assert failure["key"] == "in/gone.txt"
    assert "NoSuchKey" in failure["error"]
    assert set(failure) == {"key", "error"}


def test_error_strings_are_truncated(aws):
    with patch.object(copy_worker, "copy_object", side_effect=RuntimeError("x" * 2000)):
        result = copy_worker.handler({"Items": [{"key": "in/a.txt", "size": 1}]}, FakeContext())

    [failure] = result["failures"]
    assert len(failure["error"]) == MAX_ERROR_CHARS == 500
    assert failure["error"].startswith("RuntimeError: xxx")


def test_defers_when_time_budget_is_low(aws):
    aws.put_object(Bucket="source-bucket", Key="in/a.txt", Body=b"x")

    result = copy_worker.handler(
        {"Items": [{"key": "in/a.txt", "size": 1}]}, FakeContext(remaining_ms=copy_worker.SAFETY_MS - 1)
    )

    assert result == {"copied": 0, "deferred": 1, "failures": []}
    assert aws.list_objects_v2(Bucket="target-bucket").get("KeyCount") == 0


class DrainingContext(FakeContext):
    """Reports plenty of time for the first check, then too little."""

    def __init__(self):
        super().__init__()
        self.calls = 0

    def get_remaining_time_in_millis(self) -> int:
        self.calls += 1
        return 900_000 if self.calls == 1 else copy_worker.SAFETY_MS - 1


def test_partial_deferral_after_time_runs_low(aws):
    for name in ("a", "b", "c"):
        aws.put_object(Bucket="source-bucket", Key=f"in/{name}.txt", Body=b"x")

    result = copy_worker.handler(
        {"Items": [{"key": f"in/{name}.txt", "size": 1} for name in ("a", "b", "c")]}, DrainingContext()
    )

    assert result == {"copied": 1, "deferred": 2, "failures": []}
    keys = [o["Key"] for o in aws.list_objects_v2(Bucket="target-bucket").get("Contents", [])]
    assert keys == ["out/a.txt"]
