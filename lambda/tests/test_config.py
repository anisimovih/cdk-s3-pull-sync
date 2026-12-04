import json

from s3_pull_sync import clients
from s3_pull_sync.config import Config


def test_from_env_reads_all_fields(monkeypatch):
    monkeypatch.setenv("DELETE_EXTRANEOUS", "true")
    monkeypatch.setenv("SOURCE_REGION", "eu-west-1")
    cfg = Config.from_env()
    assert cfg.source_bucket == "source-bucket"
    assert cfg.source_prefix == "in/"
    assert cfg.source_region == "eu-west-1"
    assert cfg.source_endpoint_url is None
    assert cfg.target_prefix == "out/"
    assert cfg.work_bucket == "work-bucket"
    assert cfg.delete_extraneous is True


def test_empty_optional_values_become_none():
    cfg = Config.from_env()
    assert cfg.source_region is None
    assert cfg.delete_extraneous is False


def test_target_key_replaces_prefix():
    cfg = Config.from_env()
    assert cfg.target_key("in/a/b.csv") == "out/a/b.csv"


def test_source_client_uses_secret_credentials():
    creds = clients.source_s3()._request_signer._credentials
    assert creds.access_key == "AKIAVENDOR"
    assert creds.secret_key == "vendor-secret"


def test_source_client_uses_endpoint_url(monkeypatch):
    monkeypatch.setenv("SOURCE_ENDPOINT_URL", "https://example.r2.dev")
    clients.reset()
    assert clients.source_s3().meta.endpoint_url == "https://example.r2.dev"


def test_source_secret_without_keys_raises_without_leaking_values(monkeypatch):
    import boto3
    import pytest

    arn = boto3.client("secretsmanager").create_secret(
        Name="broken", SecretString=json.dumps({"user": "AKIALEAK", "password": "leaked-secret"})
    )["ARN"]
    monkeypatch.setenv("SOURCE_SECRET_ARN", arn)
    clients.reset()

    with pytest.raises(ValueError) as caught:
        clients.source_s3()

    assert str(caught.value) == "Source credentials secret must be JSON with accessKeyId and secretAccessKey"
    assert "leaked-secret" not in repr(caught.value)
    assert caught.value.__cause__ is None
    assert caught.value.__suppress_context__


def test_source_secret_that_is_not_json_raises_value_error(monkeypatch):
    import boto3
    import pytest

    arn = boto3.client("secretsmanager").create_secret(Name="plain", SecretString="not-json-secret")["ARN"]
    monkeypatch.setenv("SOURCE_SECRET_ARN", arn)
    clients.reset()

    with pytest.raises(ValueError, match="must be JSON with accessKeyId") as caught:
        clients.source_s3()
    assert caught.value.__suppress_context__


def test_handlers_do_not_override_lambda_log_level():
    import importlib
    import logging

    root = logging.getLogger()
    original = root.level
    root.setLevel(logging.WARNING)
    try:
        for name in ("plan", "copy_worker", "delete_worker", "report"):
            importlib.reload(importlib.import_module(f"s3_pull_sync.{name}"))
        assert root.level == logging.WARNING
    finally:
        root.setLevel(original)
