from datetime import datetime, timezone

import pytest

from s3_pull_sync.listing import Entry, ListingOrderError, iter_entries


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
