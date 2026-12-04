import json
import logging
from collections import Counter

from . import clients
from .config import Config

logger = logging.getLogger()
logger.setLevel(logging.INFO)

MAX_KEYS_IN_ALERT = 20


def handler(event, context):
    cfg = clients.config()
    s3 = clients.target_s3()
    run_id = event["runId"]
    plan = event["plan"]

    copy_results = read_map_results(s3, event.get("copy"))
    delete_results = read_map_results(s3, event.get("delete"))
    copy_counts = Counter(r["status"] for r in copy_results)
    delete_counts = Counter(r["status"] for r in delete_results)
    failures = [r for r in copy_results + delete_results if r["status"] == "failed"]

    failures_uri = None
    if failures:
        failures_key = f"runs/{run_id}/failures.jsonl"
        s3.put_object(
            Bucket=cfg.work_bucket,
            Key=failures_key,
            Body="".join(json.dumps(f, ensure_ascii=False) + "\n" for f in failures).encode("utf-8"),
            ContentType="application/x-ndjson",
        )
        failures_uri = f"s3://{cfg.work_bucket}/{failures_key}"

    summary = {
        "planned": {"copy": plan["copyCount"], "delete": plan["deleteCount"]},
        "copied": copy_counts["copied"],
        "deferred": copy_counts["deferred"],
        "failed": copy_counts["failed"],
        "deleted": delete_counts["deleted"],
        "deleteFailed": delete_counts["failed"],
        "executionArn": event["executionArn"],
        "failuresUri": failures_uri,
    }
    s3.put_object(
        Bucket=cfg.work_bucket,
        Key=f"runs/{run_id}/summary.json",
        Body=json.dumps(summary).encode("utf-8"),
        ContentType="application/json",
    )
    logger.info("Run summary: %s", json.dumps(summary))

    if failures:
        publish_alert(cfg, summary, failures)
    return summary


def read_map_results(s3, map_output) -> list[dict]:
    if not map_output:
        return []
    details = map_output["ResultWriterDetails"]
    manifest = json.loads(s3.get_object(Bucket=details["Bucket"], Key=details["Key"])["Body"].read())
    results: list[dict] = []
    for result_file in manifest["ResultFiles"].get("SUCCEEDED", []):
        executions = json.loads(s3.get_object(Bucket=manifest["DestinationBucket"], Key=result_file["Key"])["Body"].read())
        for execution in executions:
            results.extend(json.loads(execution["Output"])["results"])
    return results


def publish_alert(cfg: Config, summary: dict, failures: list[dict]) -> None:
    region = summary["executionArn"].split(":")[3]
    console_url = (
        f"https://{region}.console.aws.amazon.com/states/home?region={region}"
        f"#/v2/executions/details/{summary['executionArn']}"
    )
    shown = failures[:MAX_KEYS_IN_ALERT]
    lines = [
        f"S3 pull sync from s3://{cfg.source_bucket}/{cfg.source_prefix} to s3://{cfg.target_bucket}/{cfg.target_prefix}",
        "",
        f"Planned copies: {summary['planned']['copy']}, planned deletes: {summary['planned']['delete']}",
        f"Copied: {summary['copied']}, deferred: {summary['deferred']}, failed: {summary['failed']}",
        f"Deleted: {summary['deleted']}, delete failures: {summary['deleteFailed']}",
        "",
        "Failed keys (retried automatically on the next run):",
        *[f"  {f['key']}: {f.get('error', '')}" for f in shown],
    ]
    if len(failures) > len(shown):
        lines.append(f"  ...and {len(failures) - len(shown)} more")
    lines += ["", f"Full list: {summary['failuresUri']}", f"Execution: {console_url}"]

    total = summary["failed"] + summary["deleteFailed"]
    clients.sns().publish(
        TopicArn=cfg.alert_topic_arn,
        Subject=f"S3 pull sync: {total} object(s) failed",
        Message="\n".join(lines),
    )
