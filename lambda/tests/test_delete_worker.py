from unittest.mock import patch

from s3_pull_sync import clients, delete_worker
from tests.conftest import FakeContext


def test_deletes_target_keys(aws):
    aws.put_object(Bucket="target-bucket", Key="out/a.txt", Body=b"x")
    aws.put_object(Bucket="target-bucket", Key="out/b.txt", Body=b"x")

    result = delete_worker.handler({"Items": [{"key": "out/a.txt"}, {"key": "out/b.txt"}]}, FakeContext())

    assert result == {"deleted": 2, "failures": []}
    assert aws.list_objects_v2(Bucket="target-bucket").get("KeyCount") == 0


def test_maps_per_key_errors():
    fake_response = {"Errors": [{"Key": "out/b.txt", "Code": "AccessDenied", "Message": "Access Denied"}]}
    with patch.object(clients.target_s3(), "delete_objects", return_value=fake_response) as call:
        result = delete_worker.handler({"Items": [{"key": "out/a.txt"}, {"key": "out/b.txt"}]}, FakeContext())

    call.assert_called_once_with(
        Bucket="target-bucket",
        Delete={"Objects": [{"Key": "out/a.txt"}, {"Key": "out/b.txt"}], "Quiet": True},
    )
    assert result == {"deleted": 1, "failures": [{"key": "out/b.txt", "error": "AccessDenied: Access Denied"}]}


def test_error_strings_are_truncated():
    fake_response = {"Errors": [{"Key": "out/a.txt", "Code": "InternalError", "Message": "y" * 2000}]}
    with patch.object(clients.target_s3(), "delete_objects", return_value=fake_response):
        result = delete_worker.handler({"Items": [{"key": "out/a.txt"}]}, FakeContext())

    [failure] = result["failures"]
    assert len(failure["error"]) == 500
    assert failure["error"].startswith("InternalError: yyy")
