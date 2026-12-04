import logging

from . import clients

logger = logging.getLogger()
logger.setLevel(logging.INFO)


def handler(event, context):
    cfg = clients.config()
    keys = [item["key"] for item in event["Items"]]
    response = clients.target_s3().delete_objects(
        Bucket=cfg.target_bucket,
        Delete={"Objects": [{"Key": key} for key in keys], "Quiet": True},
    )
    errors = {e["Key"]: f"{e.get('Code')}: {e.get('Message')}" for e in response.get("Errors", [])}
    if errors:
        logger.error("Failed to delete %d of %d keys", len(errors), len(keys))
    return {
        "results": [
            {"key": key, "status": "failed", "error": errors[key]} if key in errors else {"key": key, "status": "deleted"}
            for key in keys
        ]
    }
