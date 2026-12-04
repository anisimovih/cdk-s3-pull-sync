from collections.abc import Iterable, Iterator
from typing import Literal

from .listing import Entry

Action = tuple[Literal["copy", "delete"], Entry]


def needs_copy(src: Entry, dst: Entry) -> bool:
    """A target object is always written after the source version it copies,
    so a newer source timestamp means the source was overwritten since."""
    return src.size != dst.size or src.last_modified > dst.last_modified


def diff(source: Iterable[Entry], target: Iterable[Entry], include_deletes: bool) -> Iterator[Action]:
    """Streaming merge-join of two listings sorted by rel_key."""
    src_it, dst_it = iter(source), iter(target)
    src, dst = next(src_it, None), next(dst_it, None)
    while src is not None or dst is not None:
        if dst is None or (src is not None and src.rel_key < dst.rel_key):
            yield ("copy", src)
            src = next(src_it, None)
        elif src is None or dst.rel_key < src.rel_key:
            if include_deletes:
                yield ("delete", dst)
            dst = next(dst_it, None)
        else:
            if needs_copy(src, dst):
                yield ("copy", src)
            src, dst = next(src_it, None), next(dst_it, None)
