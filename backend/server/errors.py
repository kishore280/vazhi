"""HTTP adapter mapping domain exceptions to FastAPI JSON responses."""

from __future__ import annotations

from fastapi import Request
from fastapi.responses import JSONResponse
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

_DOMAIN_HTTP_STATUS: dict[type[DomainError], int] = {
    InvalidOperationError: 400,
    PermissionDeniedError: 403,
    ResourceNotFoundError: 404,
    StateConflictError: 409,
    ContentTooLargeError: 413,
    InvalidInputError: 422,
    OperationFailedError: 500,
    UpstreamError: 502,
    OperationTimeoutError: 504,
}


async def domain_error_handler(_request: Request, error: DomainError) -> JSONResponse:
    """Translate domain errors into uniform FastAPI JSON responses."""
    if isinstance(error, EmbeddingError):
        status_code = 422 if error.is_input_too_large else 502
    else:
        status_code = next(
            (status for error_type, status in _DOMAIN_HTTP_STATUS.items() if isinstance(error, error_type)),
            500,
        )
    detail = error.message if error.code is None else {"code": error.code, "message": error.message}
    return JSONResponse(status_code=status_code, content={"detail": detail})
