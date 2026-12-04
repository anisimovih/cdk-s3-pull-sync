import json
import logging
from contextlib import closing

from . import clients
from .config import Config
from .errors import truncate_error

logger = logging.getLogger()

MAX_KEYS_IN_ALERT = 20


def handler(event, context):
    cfg = clients.config()
    s3 = clients.target_s3()
    run_id = event["runId"]
    plan = event["plan"]

    copy = MapTally("copy", ("copied", "deferred"))
    delete = MapTally("delete", ("deleted",))
    read_map_results(s3, event.get("copy"), copy)
    read_map_results(s3, event.get("delete"), delete)
    failures = copy.failures + delete.failures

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
        "copied": copy.counts["copied"],
        "deferred": copy.counts["deferred"],
        "failed": len(copy.failures),
        "deleted": delete.counts["deleted"],
        "deleteFailed": len(delete.failures),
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


class MapTally:
    """Aggregated counts and per-key failures of one Distributed Map run."""

    def __init__(self, action: str, count_fields: tuple[str, ...]):
        self.action = action
        self.count_fields = count_fields
        self.counts = {name: 0 for name in count_fields}
        self.failures: list[dict] = []

    def add(self, output) -> None:
        if not isinstance(output, dict):
            logger.warning("Ignoring unrecognized %s map result: %r", self.action, output)
            return
        failed_batch = output.get("failedBatch")
        if failed_batch is not None:
            error = failed_batch.get("error")
            if isinstance(error, dict):  # Catch output: the whole Step Functions error object
                self.add_failed_batch(failed_batch["items"], error.get("Error"), error.get("Cause"))
            else:
                self.add_failed_batch(failed_batch["items"], error, failed_batch.get("cause"))
            return
        for name in self.count_fields:
            self.counts[name] += int(output.get(name, 0))
        for failure in output.get("failures", []):
            self.failures.append({"action": self.action, "key": failure["key"], "error": failure.get("error", "")})

    def add_failed_batch(self, items: list[dict], error, cause) -> None:
        message = truncate_error(f"{error}: {cause}" if cause else str(error))
        for item in items:
            self.failures.append({"action": self.action, "key": item["key"], "error": message})


def read_map_results(s3, map_output, tally: MapTally) -> None:
    """Stream ResultWriter JSONL files line by line so only failures are held in memory.

    Each line should be one child execution output (COMPACT). Tolerates a line that is a JSON string
    holding the output and the non-COMPACT shape with an "Output" field.
    """
    if not map_output:
        return
    details = map_output["ResultWriterDetails"]
    manifest = json.loads(s3.get_object(Bucket=details["Bucket"], Key=details["Key"])["Body"].read())
    result_files = manifest.get("ResultFiles", {})
    for status in ("SUCCEEDED", "FAILED"):
        for result_file in result_files.get(status) or []:
            body = s3.get_object(Bucket=manifest["DestinationBucket"], Key=result_file["Key"])["Body"]
            with closing(body):
                for line in body.iter_lines():
                    if line.strip():
                        tally.add(parse_result_line(line))


def parse_result_line(line: bytes):
    value = json.loads(line)
    if isinstance(value, str):
        value = json.loads(value)
    if isinstance(value, dict) and "Output" in value:
        output = value["Output"]
        return json.loads(output) if isinstance(output, str) else output
    if isinstance(value, dict) and "Error" in value and "Input" in value:
        # A failed child execution in the non-COMPACT shape: every key of its batch failed.
        batch = json.loads(value["Input"]) if isinstance(value["Input"], str) else value["Input"]
        return {"failedBatch": {"items": batch.get("Items", []), "error": value["Error"], "cause": value.get("Cause")}}
    return value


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
