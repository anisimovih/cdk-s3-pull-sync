import queue
import threading
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import datetime
from itertools import chain
from typing import TypeVar

T = TypeVar("T")

_PUT_POLL_SECONDS = 0.1


class ListingOrderError(Exception):
    """Raised when a listing is not in strictly ascending key order."""


@dataclass(frozen=True)
class Entry:
    rel_key: str
    key: str
    size: int
    last_modified: datetime


def iter_entry_pages(client, bucket: str, prefix: str, page_size: int = 1000) -> Iterator[list[Entry]]:
    """Yield one list of entries per listing page, in key order.

    Python str order equals UTF-8 byte order used by S3. The folder marker whose key equals
    the prefix (relative key "") is skipped on both sides: it has no target key of its own.
    """
    paginator = client.get_paginator("list_objects_v2")
    previous: str | None = None
    pages = paginator.paginate(Bucket=bucket, Prefix=prefix, PaginationConfig={"PageSize": page_size})
    for page in pages:
        entries = []
        for obj in page.get("Contents", []):
            key = obj["Key"]
            if previous is not None and key <= previous:
                raise ListingOrderError(
                    f"Listing of s3://{bucket}/{prefix} is not in ascending key order: {previous!r} then {key!r}"
                )
            previous = key
            rel_key = key[len(prefix):]
            if rel_key == "":
                continue
            entries.append(Entry(rel_key=rel_key, key=key, size=obj["Size"], last_modified=obj["LastModified"]))
        yield entries


def iter_entries(client, bucket: str, prefix: str, page_size: int = 1000) -> Iterator[Entry]:
    """Yield objects under prefix in key order."""
    return chain.from_iterable(iter_entry_pages(client, bucket, prefix, page_size))


_DONE = object()


class _Failure:
    def __init__(self, error: BaseException):
        self.error = error


class prefetch(Iterator[T]):  # noqa: N801 - used like a function
    """Consume items in a background thread through a bounded queue.

    Order is preserved and a producer exception is re-raised in the consumer. Call close()
    (or use contextlib.closing) to stop the producer early so no thread lingers in a warm Lambda.
    """

    def __init__(self, items: Iterable[T], maxsize: int = 4):
        self._items = items
        self._buffer: queue.Queue = queue.Queue(maxsize=maxsize)
        self._stop = threading.Event()
        self._finished = False
        self._thread = threading.Thread(target=self._produce, name="listing-prefetch", daemon=True)
        self._thread.start()

    def _put(self, value) -> bool:
        while not self._stop.is_set():
            try:
                self._buffer.put(value, timeout=_PUT_POLL_SECONDS)
                return True
            except queue.Full:
                continue
        return False

    def _produce(self) -> None:
        iterator = iter(self._items)
        try:
            for item in iterator:
                if not self._put(item):
                    return
        except BaseException as error:  # noqa: BLE001 - handed to the consumer
            self._put(_Failure(error))
            return
        finally:
            close = getattr(iterator, "close", None)
            if close is not None:
                close()
        self._put(_DONE)

    def __next__(self) -> T:
        if self._finished:
            raise StopIteration
        value = self._buffer.get()
        if value is _DONE:
            self.close()
            raise StopIteration
        if isinstance(value, _Failure):
            self.close()
            raise value.error
        return value

    def close(self) -> None:
        self._finished = True
        self._stop.set()
