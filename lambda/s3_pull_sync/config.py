from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Config:
    source_bucket: str
    source_prefix: str
    source_secret_arn: str
    source_region: str | None
    source_endpoint_url: str | None
    target_bucket: str
    target_prefix: str
    work_bucket: str
    delete_extraneous: bool
    alert_topic_arn: str

    @classmethod
    def from_env(cls) -> Config:
        env = os.environ
        return cls(
            source_bucket=env["SOURCE_BUCKET"],
            source_prefix=env.get("SOURCE_PREFIX", ""),
            source_secret_arn=env["SOURCE_SECRET_ARN"],
            source_region=env.get("SOURCE_REGION") or None,
            source_endpoint_url=env.get("SOURCE_ENDPOINT_URL") or None,
            target_bucket=env["TARGET_BUCKET"],
            target_prefix=env.get("TARGET_PREFIX", ""),
            work_bucket=env["WORK_BUCKET"],
            delete_extraneous=env.get("DELETE_EXTRANEOUS", "false") == "true",
            alert_topic_arn=env["ALERT_TOPIC_ARN"],
        )

    def target_key(self, source_key: str) -> str:
        return self.target_prefix + source_key[len(self.source_prefix):]
