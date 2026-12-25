"""Framework-agnostic domain error hierarchy (no HTTP imports)."""

from __future__ import annotations


class DomainError(Exception):
    """Base error for domain and service failures."""

    def __init__(self, message: str, *, code: str | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.code = code


class InvalidOperationError(DomainError):
    """Operation is not allowed in the current state or context (HTTP 400)."""


class PermissionDeniedError(DomainError):
    """Caller lacks permission for the requested resource (HTTP 403)."""


class ResourceNotFoundError(DomainError):
    """Requested resource does not exist (HTTP 404)."""


class StateConflictError(DomainError):
    """Operation conflicts with existing resource state (HTTP 409)."""


class ContentTooLargeError(DomainError):
    """Payload or input exceeds configured size limits (HTTP 413)."""


class InvalidInputError(DomainError):
    """Input validation or format error (HTTP 422)."""


class OperationFailedError(DomainError):
    """Unexpected internal failure during an operation (HTTP 500)."""


class UpstreamError(DomainError):
    """External dependency or model provider failure (HTTP 502)."""


class OperationTimeoutError(DomainError):
    """Operation exceeded its allowed execution window (HTTP 504)."""
