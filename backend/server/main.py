import asyncio
import contextlib
import logging
import sys
from contextlib import asynccontextmanager

sys.path.insert(0, "package")

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from vazhi.config import settings
from vazhi.models.embed import EmbeddingError
from vazhi.storage.postgres.manager import BUSINESS_SCHEMA_VERSION, get_postgres_manager

from server.routers import agent_router, attachment_router, auth_router, graph_router, knowledge_router, system_router

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


async def _run_startup_migrations() -> None:
    manager = get_postgres_manager()
    async with manager.schema_migration_lock():
        await manager.create_schema_version_table()
        versions = await manager.get_schema_versions()
        if versions.get("business") != BUSINESS_SCHEMA_VERSION:
            await manager.create_business_tables()
            await manager.record_schema_version("business", BUSINESS_SCHEMA_VERSION)
            logger.info(f"Business schema migrated to version {BUSINESS_SCHEMA_VERSION}")
        await manager.seed_demo_user()


def _parse_cors_origins(raw: str) -> list[str]:
    origins = [o.strip() for o in (raw or "").split(",") if o.strip()]
    return origins or ["http://localhost:5173"]


@asynccontextmanager
async def lifespan(app: FastAPI):
    manager = get_postgres_manager()
    if settings.run_migrations:
        await _run_startup_migrations()
    await manager.require_current_schema()
    await manager.setup_langgraph_checkpointer()

    worker = None
    worker_task: asyncio.Task | None = None
    if settings.embedded_worker:
        from arq.worker import create_worker
        from worker_main import WorkerSettings

        worker = create_worker(WorkerSettings, handle_signals=False)
        worker_task = asyncio.create_task(worker.async_run(), name="embedded-arq-worker")
        logger.info("Embedded ARQ worker started")

    if settings.seed_demo_kb:
        try:
            from vazhi.services.demo_seed import seed_demo_knowledge_base

            await seed_demo_knowledge_base()
        except Exception as exc:  # noqa: BLE001
            logger.warning(f"Demo KB seed skipped due to startup error: {exc}")

    logger.info("Schema verified, API ready")
    try:
        yield
    finally:
        if worker is not None:
            with contextlib.suppress(Exception):
                await worker.close()
        if worker_task is not None:
            worker_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await worker_task
        if manager.langgraph_pool is not None:
            await manager.langgraph_pool.close()


cors_origins = _parse_cors_origins(settings.cors_origins)
app = FastAPI(title="Vazhi", lifespan=lifespan)


@app.exception_handler(EmbeddingError)
async def embedding_error_handler(_request: Request, exc: EmbeddingError) -> JSONResponse:
    status_code = 422 if exc.is_input_too_large else 502
    return JSONResponse(status_code=status_code, content={"detail": str(exc)})


app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials="*" not in cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(auth_router.router)
app.include_router(system_router.router)
app.include_router(agent_router.router)
app.include_router(attachment_router.router)
app.include_router(knowledge_router.router)
app.include_router(graph_router.router)
