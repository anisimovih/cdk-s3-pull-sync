import logging
from contextlib import closing

from . import clients
from .config import Config

logger = logging.getLogger()
logger.setLevel(logging.INFO)

SAFETY_MS = 60_000
PRESERVED_HEADERS = (
    "ContentType",
    "ContentEncoding",
    "ContentDisposition",
    "ContentLanguage",
    "CacheControl",
    "Expires",
)


def handler(event, context):
    cfg = clients.config()
    results = []
    for item in event["Items"]:
        key = item["key"]
        if context.get_remaining_time_in_millis() < SAFETY_MS:
            results.append({"key": key, "status": "deferred"})
            continue
        try:
            copy_object(cfg, key)
        except Exception as error:  # per-key failures are data, retried next run
            logger.exception("Failed to copy %s", key)
            results.append({"key": key, "status": "failed", "error": f"{type(error).__name__}: {error}"})
        else:
            results.append({"key": key, "status": "copied"})
    return {"results": results}


def copy_object(cfg: Config, key: str) -> None:
    response = clients.source_s3().get_object(Bucket=cfg.source_bucket, Key=key)
    extra_args = {name: response[name] for name in PRESERVED_HEADERS if response.get(name)}
    if response.get("Metadata"):
        extra_args["Metadata"] = response["Metadata"]
    with closing(response["Body"]) as body:
        clients.target_s3().upload_fileobj(body, cfg.target_bucket, cfg.target_key(key), ExtraArgs=extra_args)
