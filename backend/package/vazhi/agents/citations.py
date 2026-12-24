from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar


class CitationRegistry:
    """Per-run monotonic mapping from (kb_id, chunk_id) to short citation numbers."""

    def __init__(self) -> None:
        self._by_key: dict[tuple[str, str], int] = {}

    def assign(self, kb_id: str, chunk_id: str) -> int:
        key = (str(kb_id or ""), str(chunk_id or ""))
        existing = self._by_key.get(key)
        if existing is not None:
            return existing
        cite_id = len(self._by_key) + 1
        self._by_key[key] = cite_id
        return cite_id


_active_registry: ContextVar[CitationRegistry | None] = ContextVar("vazhi_citation_registry", default=None)


@contextmanager
def citation_scope() -> Iterator[CitationRegistry]:
    """Bind a fresh CitationRegistry to the current async run."""
    registry = CitationRegistry()
    token = _active_registry.set(registry)
    try:
        yield registry
    finally:
        _active_registry.reset(token)


def assign_cite_id(kb_id: str, chunk_id: str) -> int:
    """Assign a stable citation number for the active run, or 1 if called outside a scope."""
    registry = _active_registry.get()
    if registry is None:
        return 1
    return registry.assign(kb_id, chunk_id)
