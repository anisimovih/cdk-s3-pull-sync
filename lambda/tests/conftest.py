import json

import boto3
import pytest
from moto import mock_aws

from s3_pull_sync import clients

BASE_ENV = {
    "AWS_DEFAULT_REGION": "us-east-1",
    "AWS_ACCESS_KEY_ID": "testing",
    "AWS_SECRET_ACCESS_KEY": "testing",
    "SOURCE_BUCKET": "source-bucket",
    "SOURCE_PREFIX": "in/",
    "SOURCE_REGION": "",
    "SOURCE_ENDPOINT_URL": "",
    "TARGET_BUCKET": "target-bucket",
    "TARGET_PREFIX": "out/",
    "WORK_BUCKET": "work-bucket",
    "DELETE_EXTRANEOUS": "false",
}


@pytest.fixture(autouse=True)
def aws(monkeypatch):
    for name, value in BASE_ENV.items():
        monkeypatch.setenv(name, value)
    clients.reset()
    with mock_aws():
        s3 = boto3.client("s3")
        for bucket in ("source-bucket", "target-bucket", "work-bucket"):
            s3.create_bucket(Bucket=bucket)
        secret_arn = boto3.client("secretsmanager").create_secret(
            Name="vendor",
            SecretString=json.dumps({"accessKeyId": "AKIAVENDOR", "secretAccessKey": "vendor-secret"}),
        )["ARN"]
        monkeypatch.setenv("SOURCE_SECRET_ARN", secret_arn)
        topic_arn = boto3.client("sns").create_topic(Name="alerts")["TopicArn"]
        monkeypatch.setenv("ALERT_TOPIC_ARN", topic_arn)
        yield s3
    clients.reset()


class FakeContext:
    def __init__(self, remaining_ms: int = 900_000):
        self.remaining_ms = remaining_ms

    def get_remaining_time_in_millis(self) -> int:
        return self.remaining_ms
