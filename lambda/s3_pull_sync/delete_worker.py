import logging

from . import clients
from .errors import truncate_error

logger = logging.getLogger()
logger.setLevel(logging.INFO)


def handler(event, context):
    cfg = clients.config()
    keys = [item["key"] for item in event["Items"]]
    response = clients.target_s3().delete_objects(
        Bucket=cfg.target_bucket,
        Delete={"Objects": [{"Key": key} for key in keys], "Quiet": True},
    )
    failures = [
        {"key": e["Key"], "error": truncate_error(f"{e.get('Code')}: {e.get('Message')}")}
        for e in response.get("Errors", [])
    ]
    if failures:
        logger.error("Failed to delete %d of %d keys, first: %s", len(failures), len(keys), failures[0]["key"])
    return {"deleted": len(keys) - len(failures), "failures": failures}
