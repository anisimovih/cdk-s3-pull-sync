from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime


class ListingOrderError(Exception):
    """Raised when a listing is not in strictly ascending key order."""


@dataclass(frozen=True)
class Entry:
    rel_key: str
    key: str
    size: int
    last_modified: datetime


def iter_entries(client, bucket: str, prefix: str, page_size: int = 1000) -> Iterator[Entry]:
    """Yield objects under prefix in key order. Python str order equals UTF-8 byte order used by S3."""
    paginator = client.get_paginator("list_objects_v2")
    previous: str | None = None
    pages = paginator.paginate(Bucket=bucket, Prefix=prefix, PaginationConfig={"PageSize": page_size})
    for page in pages:
        for obj in page.get("Contents", []):
            key = obj["Key"]
            if previous is not None and key <= previous:
                raise ListingOrderError(
                    f"Listing of s3://{bucket}/{prefix} is not in ascending key order: {previous!r} then {key!r}"
                )
            previous = key
            yield Entry(
                rel_key=key[len(prefix):],
                key=key,
                size=obj["Size"],
                last_modified=obj["LastModified"],
            )
