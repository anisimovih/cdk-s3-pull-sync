import json
from functools import cache

import boto3
from botocore.config import Config as BotoConfig

from .config import Config

_RETRIES = BotoConfig(retries={"max_attempts": 10, "mode": "adaptive"})


@cache
def config() -> Config:
    return Config.from_env()


@cache
def source_s3():
    cfg = config()
    secret = json.loads(
        boto3.client("secretsmanager").get_secret_value(SecretId=cfg.source_secret_arn)["SecretString"]
    )
    return boto3.client(
        "s3",
        aws_access_key_id=secret["accessKeyId"],
        aws_secret_access_key=secret["secretAccessKey"],
        region_name=cfg.source_region,
        endpoint_url=cfg.source_endpoint_url,
        config=_RETRIES,
    )


@cache
def target_s3():
    return boto3.client("s3", config=_RETRIES)


@cache
def sns():
    return boto3.client("sns")


def reset() -> None:
    for factory in (config, source_s3, target_s3, sns):
        factory.cache_clear()
