from __future__ import annotations

import io
import logging

from minio import Minio

logger = logging.getLogger(__name__)

_client: Minio | None = None


class ObjectStorageNotConfiguredError(RuntimeError):
    """Raised when S3-compatible object storage is not configured."""


def is_storage_configured() -> bool:
    from vazhi.config import settings

    return bool(
        (settings.minio_endpoint or "").strip()
        and (settings.minio_access_key or "").strip()
        and (settings.minio_secret_key or "").strip()
    )


def _resolve_endpoint_and_tls(raw_endpoint: str, default_secure: bool) -> tuple[str, bool]:
    endpoint = (raw_endpoint or "").strip()
    secure = default_secure
    if endpoint.startswith("https://"):
        endpoint = endpoint.removeprefix("https://")
        secure = True
    elif endpoint.startswith("http://"):
        endpoint = endpoint.removeprefix("http://")
    elif any(
        host in endpoint.lower()
        for host in ("neon.tech", "backblazeb2.com", "supabase.co", "r2.cloudflarestorage.com")
    ):
        secure = True
    return endpoint.rstrip("/"), secure


def get_minio_client() -> Minio:
    global _client
    if _client is None:
        from vazhi.config import settings

        if not is_storage_configured():
            raise ObjectStorageNotConfiguredError(
                "Chat attachment storage is not configured (set MINIO_ENDPOINT, MINIO_ACCESS_KEY, MINIO_SECRET_KEY)."
            )

        endpoint, secure = _resolve_endpoint_and_tls(settings.minio_endpoint, settings.minio_secure)
        region = (settings.minio_region or "").strip() or None

        _client = Minio(
            endpoint,
            access_key=settings.minio_access_key,
            secret_key=settings.minio_secret_key,
            secure=secure,
            region=region,
        )
        try:
            if not _client.bucket_exists(settings.minio_bucket):
                _client.make_bucket(settings.minio_bucket)
        except Exception as exc:  # noqa: BLE001
            logger.warning(f"Skipping automatic bucket check/create for '{settings.minio_bucket}': {exc}")
    return _client


def upload_attachment(object_key: str, data: bytes, content_type: str | None = None) -> None:
    from vazhi.config import settings

    client = get_minio_client()
    client.put_object(
        settings.minio_bucket,
        object_key,
        io.BytesIO(data),
        length=len(data),
        content_type=content_type or "application/octet-stream",
    )


def download_attachment(object_key: str) -> bytes:
    from vazhi.config import settings

    client = get_minio_client()
    response = client.get_object(settings.minio_bucket, object_key)
    try:
        return response.read()
    finally:
        response.close()
        response.release_conn()
