from __future__ import annotations

import json
import time
from unittest.mock import MagicMock, patch

import pytest
from server.errors import domain_error_handler
from vazhi.errors import (
    ContentTooLargeError,
    DomainError,
    InvalidInputError,
    InvalidOperationError,
    OperationFailedError,
    OperationTimeoutError,
    PermissionDeniedError,
    ResourceNotFoundError,
    StateConflictError,
    UpstreamError,
)
from vazhi.models.embed import EmbeddingError
from vazhi.services.run_worker import _flush_langfuse_best_effort


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("exc", "expected_status"),
    [
        (InvalidOperationError("bad op"), 400),
        (PermissionDeniedError("denied"), 403),
        (ResourceNotFoundError("missing"), 404),
        (StateConflictError("conflict"), 409),
        (ContentTooLargeError("too large"), 413),
        (InvalidInputError("invalid"), 422),
        (OperationFailedError("failed"), 500),
        (UpstreamError("upstream down"), 502),
        (OperationTimeoutError("timed out"), 504),
        (DomainError("generic"), 500),
        (EmbeddingError("batch too large", is_input_too_large=True), 422),
        (EmbeddingError("provider error", is_input_too_large=False), 502),
    ],
)
async def test_domain_error_handler_status_mapping(exc: DomainError, expected_status: int) -> None:
    response = await domain_error_handler(MagicMock(), exc)
    assert response.status_code == expected_status
    body = json.loads(response.body.decode("utf-8"))
    assert body == {"detail": exc.message}


@pytest.mark.asyncio
async def test_domain_error_handler_with_code() -> None:
    exc = ResourceNotFoundError("KB not found", code="kb_not_found")
    response = await domain_error_handler(MagicMock(), exc)
    assert response.status_code == 404
    body = json.loads(response.body.decode("utf-8"))
    assert body == {"detail": {"code": "kb_not_found", "message": "KB not found"}}


def test_embedding_error_is_domain_error() -> None:
    exc = EmbeddingError("upstream failed", status_code=503, is_input_too_large=False)
    assert isinstance(exc, UpstreamError)
    assert isinstance(exc, DomainError)
    assert str(exc) == "upstream failed"


@pytest.mark.asyncio
async def test_flush_langfuse_best_effort_times_out_cleanly() -> None:
    def _slow_flush() -> None:
        time.sleep(0.5)

    with patch("vazhi.services.run_worker.flush_langfuse", _slow_flush):
        start = time.monotonic()
        await _flush_langfuse_best_effort(timeout=0.05)
        elapsed = time.monotonic() - start
    assert elapsed < 0.45
