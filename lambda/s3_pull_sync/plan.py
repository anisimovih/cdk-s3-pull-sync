import logging

from . import clients
from .diff import diff
from .listing import iter_entries
from .manifest import JsonlManifest

logger = logging.getLogger()
logger.setLevel(logging.INFO)


def handler(event, context):
    cfg = clients.config()
    run_id = event["runId"]
    copy_key = f"runs/{run_id}/copy.jsonl"
    delete_key = f"runs/{run_id}/delete.jsonl"

    work_s3 = clients.target_s3()
    with (
        JsonlManifest(work_s3, cfg.work_bucket, copy_key) as copy_manifest,
        JsonlManifest(work_s3, cfg.work_bucket, delete_key) as delete_manifest,
    ):
        source = iter_entries(clients.source_s3(), cfg.source_bucket, cfg.source_prefix)
        target = iter_entries(clients.target_s3(), cfg.target_bucket, cfg.target_prefix)
        for kind, entry in diff(source, target, cfg.delete_extraneous):
            if kind == "copy":
                copy_manifest.write({"key": entry.key, "size": entry.size})
            else:
                delete_manifest.write({"key": entry.key})

        copy_manifest.upload()
        delete_manifest.upload()

    logger.info(
        "Plan %s: %d to copy, %d to delete", run_id, copy_manifest.count, delete_manifest.count
    )
    return {
        "runId": run_id,
        "copyManifestKey": copy_key,
        "deleteManifestKey": delete_key,
        "copyCount": copy_manifest.count,
        "deleteCount": delete_manifest.count,
    }
