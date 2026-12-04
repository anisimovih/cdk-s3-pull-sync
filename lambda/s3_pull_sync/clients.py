import json
from functools import cache

import boto3
from botocore.config import Config as BotoConfig

from .config import Config

SECRET_FORMAT_ERROR = "Source credentials secret must be JSON with accessKeyId and secretAccessKey"

_RETRIES = BotoConfig(retries={"max_attempts": 10, "mode": "adaptive"})


@cache
def config() -> Config:
    return Config.from_env()


@cache
def source_s3():
    cfg = config()
    secret_string = boto3.client("secretsmanager").get_secret_value(SecretId=cfg.source_secret_arn)["SecretString"]
    # Never chain the original error: a JSON or key error could carry secret contents into logs.
    try:
        secret = json.loads(secret_string)
        access_key_id, secret_access_key = secret["accessKeyId"], secret["secretAccessKey"]
    except (ValueError, TypeError, KeyError):
        raise ValueError(SECRET_FORMAT_ERROR) from None
    return boto3.client(
        "s3",
        aws_access_key_id=access_key_id,
        aws_secret_access_key=secret_access_key,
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
