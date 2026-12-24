from fastapi import APIRouter, Response

from vazhi.storage.postgres.manager import get_postgres_manager
from vazhi.storage.redis import get_async_redis

router = APIRouter(prefix="/api/system", tags=["system"])

WORKER_HEALTH_KEY = "vazhi:worker:health"


@router.get("/health")
async def health():
    return {"status": "alive"}


@router.get("/ready")
async def ready(response: Response):
    checks = {}

    try:
        manager = get_postgres_manager()
        await manager.require_current_schema()
        checks["postgres"] = "ok"
    except Exception as e:  # noqa: BLE001
        checks["postgres"] = f"error: {e}"

    try:
        redis = get_async_redis()
        await redis.ping()
        checks["redis"] = "ok"
    except Exception as e:  # noqa: BLE001
        checks["redis"] = f"error: {e}"

    try:
        redis = get_async_redis()
        worker_alive = bool(await redis.get(WORKER_HEALTH_KEY))
        checks["worker"] = "ok" if worker_alive else "no recent worker heartbeat"
    except Exception as e:  # noqa: BLE001
        checks["worker"] = f"error: {e}"

    all_ok = all(v == "ok" for v in checks.values())
    if not all_ok:
        response.status_code = 503
    return {"status": "ready" if all_ok else "not_ready", "checks": checks}


@router.get("/info")
async def info():
    from vazhi.config import settings
    from vazhi.storage.minio import is_storage_configured
    from vazhi.storage.neo4j.manager import is_graph_configured

    base = (settings.chat_base_url or "").lower()
    if (
        "ollama" in base
        or "llama-chat" in base
        or "llama-embed" in base
        or "localhost:11434" in base
        or "127.0.0.1:11434" in base
    ):
        chat_provider = "local"
    elif "groq.com" in base:
        chat_provider = "groq"
    else:
        chat_provider = "custom"

    rerank_enabled = bool((settings.rerank_base_url or "").strip()) and (
        (settings.rerank_provider or "auto").strip().lower() != "none"
    )
    return {
        "chat_model": settings.groq_model,
        "chat_provider": chat_provider,
        "embed_model": settings.embed_model,
        "embed_dimension": settings.embed_dimension,
        "rerank_model": settings.rerank_model if rerank_enabled else None,
        "graph_enabled": is_graph_configured(),
        "storage_configured": is_storage_configured(),
    }
