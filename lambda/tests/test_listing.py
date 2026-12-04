from datetime import datetime, timezone

import pytest

from s3_pull_sync.listing import Entry, ListingOrderError, iter_entries, iter_entry_pages, prefetch


def test_lists_with_relative_keys_across_pages(aws):
    for i in range(3):
        aws.put_object(Bucket="source-bucket", Key=f"in/f{i}.txt", Body=b"x" * i)
    aws.put_object(Bucket="source-bucket", Key="other/skip.txt", Body=b"")

    entries = list(iter_entries(aws, "source-bucket", "in/", page_size=2))

    assert [e.rel_key for e in entries] == ["f0.txt", "f1.txt", "f2.txt"]
    assert [e.key for e in entries] == ["in/f0.txt", "in/f1.txt", "in/f2.txt"]
    assert [e.size for e in entries] == [0, 1, 2]
    assert all(e.last_modified.tzinfo is not None for e in entries)


def test_empty_bucket_yields_nothing(aws):
    assert list(iter_entries(aws, "target-bucket", "out/")) == []


class _FakePaginator:
    def __init__(self, pages):
        self.pages = pages

    def paginate(self, **_kwargs):
        return iter(self.pages)


class _FakeClient:
    def __init__(self, pages):
        self.pages = pages

    def get_paginator(self, name):
        assert name == "list_objects_v2"
        return _FakePaginator(self.pages)


def _obj(key):
    return {"Key": key, "Size": 1, "LastModified": datetime(2026, 1, 1, tzinfo=timezone.utc)}


def test_out_of_order_listing_raises():
    client = _FakeClient([{"Contents": [_obj("b"), _obj("a")]}])
    with pytest.raises(ListingOrderError):
        list(iter_entries(client, "bucket", ""))


def test_entry_is_hashable_value():
    ts = datetime(2026, 1, 1, tzinfo=timezone.utc)
    assert Entry("a", "in/a", 1, ts) == Entry("a", "in/a", 1, ts)


def test_folder_marker_equal_to_prefix_is_skipped(aws):
    aws.put_object(Bucket="source-bucket", Key="in/", Body=b"")
    aws.put_object(Bucket="source-bucket", Key="in/a.txt", Body=b"x")

    assert [e.key for e in iter_entries(aws, "source-bucket", "in/")] == ["in/a.txt"]


def test_entry_pages_follow_listing_pages(aws):
    for i in range(5):
        aws.put_object(Bucket="source-bucket", Key=f"in/f{i}.txt", Body=b"x")

    pages = list(iter_entry_pages(aws, "source-bucket", "in/", page_size=2))

    assert [[e.rel_key for e in page] for page in pages] == [["f0.txt", "f1.txt"], ["f2.txt", "f3.txt"], ["f4.txt"]]


def test_order_is_checked_across_pages():
    client = _FakeClient([{"Contents": [_obj("a"), _obj("c")]}, {"Contents": [_obj("b")]}])
    with pytest.raises(ListingOrderError):
        list(iter_entries(client, "bucket", ""))


def test_prefetch_preserves_order():
    assert list(prefetch(iter(range(1000)), maxsize=2)) == list(range(1000))


def test_prefetch_propagates_producer_exceptions():
    def producer():
        yield 1
        yield 2
        raise ListingOrderError("boom")

    consumed = []
    with pytest.raises(ListingOrderError, match="boom"):
        for item in prefetch(producer(), maxsize=1):
            consumed.append(item)
    assert consumed == [1, 2]


def test_prefetch_runs_producer_in_background_thread():
    import threading

    seen = []

    def producer():
        seen.append(threading.current_thread() is threading.main_thread())
        yield "x"

    assert list(prefetch(producer())) == ["x"]
    assert seen == [False]


def test_prefetch_stops_producer_when_consumer_closes_early():
    import threading

    finished = threading.Event()

    def producer():
        try:
            for i in range(10_000):
                yield i
        finally:
            finished.set()

    stream = prefetch(producer(), maxsize=1)
    assert next(stream) == 0
    stream.close()
    assert finished.wait(timeout=5)


def test_prefetch_close_before_first_item_stops_producer():
    import threading

    finished = threading.Event()

    def producer():
        try:
            for i in range(10_000):
                yield i
        finally:
            finished.set()

    stream = prefetch(producer(), maxsize=1)
    stream.close()
    assert finished.wait(timeout=5)
