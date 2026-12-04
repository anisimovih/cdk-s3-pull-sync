import logging
from contextlib import closing
from itertools import chain

from . import clients
from .diff import diff
from .listing import iter_entry_pages, prefetch
from .manifest import JsonlManifest

logger = logging.getLogger()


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
        # List both sides concurrently: each listing fills a small page queue in its own thread
        # while the merge-join below consumes them, so Plan time is the slower listing, not the sum.
        # Build both clients before starting any thread so a setup error cannot orphan a listing thread.
        source_s3, target_s3 = clients.source_s3(), clients.target_s3()
        with (
            closing(prefetch(iter_entry_pages(source_s3, cfg.source_bucket, cfg.source_prefix))) as source,
            closing(prefetch(iter_entry_pages(target_s3, cfg.target_bucket, cfg.target_prefix))) as target,
        ):
            for kind, entry in diff(chain.from_iterable(source), chain.from_iterable(target), cfg.delete_extraneous):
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
