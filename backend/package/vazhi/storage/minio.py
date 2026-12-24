from __future__ import annotations

import io
import logging

from minio import Minio

logger = logging.getLogger(__name__)

_client: Minio | None = None


def get_minio_client() -> Minio:
    global _client
    if _client is None:
        from vazhi.config import settings

        endpoint = settings.minio_endpoint.strip()
        secure = settings.minio_secure
        if endpoint.startswith("https://"):
            endpoint = endpoint.removeprefix("https://")
            secure = True
        elif endpoint.startswith("http://"):
            endpoint = endpoint.removeprefix("http://")
        elif "r2.cloudflarestorage.com" in endpoint.lower():
            secure = True

        _client = Minio(
            endpoint.rstrip("/"),
            access_key=settings.minio_access_key,
            secret_key=settings.minio_secret_key,
            secure=secure,
        )
        if not _client.bucket_exists(settings.minio_bucket):
            _client.make_bucket(settings.minio_bucket)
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
