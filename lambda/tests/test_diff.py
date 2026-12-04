from datetime import datetime, timedelta, timezone

import pytest

from s3_pull_sync.diff import diff, needs_copy
from s3_pull_sync.listing import Entry

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=timezone.utc)


def src(rel, size=1, ts=T0):
    return Entry(rel, "in/" + rel, size, ts)


def dst(rel, size=1, ts=T0):
    return Entry(rel, "out/" + rel, size, ts)


def run(source, target, include_deletes=False):
    return [(kind, e.key) for kind, e in diff(source, target, include_deletes)]


def test_only_source_is_copied():
    assert run([src("a"), src("b")], []) == [("copy", "in/a"), ("copy", "in/b")]


def test_identical_is_skipped():
    assert run([src("a")], [dst("a", ts=T0 + timedelta(seconds=5))]) == []


def test_same_second_timestamps_are_skipped():
    assert run([src("a", ts=T0)], [dst("a", ts=T0)]) == []


def test_size_change_is_copied():
    assert run([src("a", size=2)], [dst("a", size=1, ts=T0 + timedelta(hours=1))]) == [("copy", "in/a")]


def test_newer_source_is_copied():
    assert run([src("a", ts=T0 + timedelta(seconds=1))], [dst("a", ts=T0)]) == [("copy", "in/a")]


def test_only_target_deleted_only_when_enabled():
    assert run([], [dst("z")]) == []
    assert run([], [dst("z")], include_deletes=True) == [("delete", "out/z")]


def test_interleaved_keys():
    source = [src("a"), src("c"), src("e")]
    target = [dst("b"), dst("c"), dst("d"), dst("f")]
    assert run(source, target, include_deletes=True) == [
        ("copy", "in/a"),
        ("delete", "out/b"),
        ("delete", "out/d"),
        ("copy", "in/e"),
        ("delete", "out/f"),
    ]


def test_both_empty():
    assert run([], [], include_deletes=True) == []


@pytest.mark.parametrize(
    "keys",
    [
        ["A", "B", "a", "b"],
        ["a/b", "a-b", "a.b"],
        ["café", "cafe", "café/x", "日本"],
    ],
)
def test_unicode_and_punctuation_follow_byte_order(keys):
    ordered = sorted(keys, key=lambda k: k.encode("utf-8"))
    source = [src(k) for k in ordered]
    assert [k for _, k in run(source, [])] == ["in/" + k for k in ordered]
    assert run(source, [dst(k, ts=T0 + timedelta(seconds=1)) for k in ordered]) == []


def test_needs_copy_rules():
    assert needs_copy(src("a", size=1), dst("a", size=2)) is True
    assert needs_copy(src("a", ts=T0 + timedelta(seconds=1)), dst("a", ts=T0)) is True
    assert needs_copy(src("a", ts=T0), dst("a", ts=T0 + timedelta(seconds=1))) is False
