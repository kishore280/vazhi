from __future__ import annotations

import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

from vazhi.config import settings
from vazhi.knowledge.eval import evaluator
from vazhi.knowledge.graphs import ppr, query as graph_query, service as graph_service
from vazhi.services import demo_seed
from vazhi.storage import minio as storage_minio
from vazhi.storage.neo4j import manager as neo4j_manager
from server.rate_limit import SlidingWindowRateLimiter, get_client_ip


def test_minio_endpoint_tls_auto_detection_for_neon_and_others():
    assert storage_minio._resolve_endpoint_and_tls("storage.us-east-2.neon.tech", False) == (
        "storage.us-east-2.neon.tech",
        True,
    )
    assert storage_minio._resolve_endpoint_and_tls("s3.us-west-004.backblazeb2.com/", False) == (
        "s3.us-west-004.backblazeb2.com",
        True,
    )
    assert storage_minio._resolve_endpoint_and_tls("https://proj.supabase.co/storage/v1/s3", False) == (
        "proj.supabase.co/storage/v1/s3",
        True,
    )
    assert storage_minio._resolve_endpoint_and_tls("rustfs:9000", False) == ("rustfs:9000", False)


def test_minio_unconfigured_raises_clear_error():
    with (
        patch.object(settings, "minio_endpoint", ""),
        patch.object(settings, "minio_access_key", ""),
        patch.object(settings, "minio_secret_key", ""),
        patch.object(storage_minio, "_client", None),
    ):
        assert storage_minio.is_storage_configured() is False
        with pytest.raises(storage_minio.ObjectStorageNotConfiguredError):
            storage_minio.get_minio_client()


def test_evaluator_does_not_eagerly_import_ragas():
    assert "score_with_ragas" not in vars(evaluator)


@pytest.mark.asyncio
async def test_evaluator_skips_ragas_when_disabled():
    with (
        patch.object(
            evaluator,
            "query_knowledge_base",
            AsyncMock(return_value=[{"chunk_id": "c1", "content": "Vazhi uses Milvus."}]),
        ),
        patch.object(evaluator, "_generate_answer", AsyncMock(return_value="Vazhi uses Milvus.")),
        patch.object(evaluator, "judge_correctness", AsyncMock(return_value={"score": 1.0, "reasoning": "ok"})),
        patch.dict(sys.modules, {"vazhi.knowledge.eval.ragas_eval": None}),
    ):
        result = await evaluator.evaluate_question(
            uid="u1",
            kb_id="kb1",
            query="What vector db?",
            gold_answer="Milvus",
            gold_chunk_ids=["c1"],
            use_ragas=False,
        )
    assert result["metrics"]["judge_score"] == 1.0
    assert "ragas_faithfulness" not in result["metrics"]


@pytest.mark.asyncio
async def test_neo4j_disabled_and_paused_graceful_fallbacks():
    with patch.object(settings, "graph_enabled", False):
        assert neo4j_manager.is_graph_configured() is False
        with pytest.raises(neo4j_manager.GraphUnavailableError):
            neo4j_manager.get_shared_neo4j_connection()
        with pytest.raises(neo4j_manager.GraphUnavailableError):
            await graph_query.get_subgraph("kb1")
        assert await ppr.query_graph("kb1", "hello") == []
        assert await graph_service.index_document_into_graph({}, "kb1", [{"chunk_id": "c1", "content": "x"}]) == 0
        assert await graph_service.delete_file_graph("kb1", "doc1") == []

        with patch.object(graph_service.entity_store, "delete_kb_entities") as mock_drop:
            await graph_service.delete_kb_graph("kb1")
            mock_drop.assert_called_once_with("kb1")

    with (
        patch.object(settings, "graph_enabled", True),
        patch.object(settings, "neo4j_uri", "neo4j+s://paused.databases.neo4j.io"),
        patch.object(
            graph_service,
            "get_shared_neo4j_connection",
            side_effect=neo4j_manager.GraphUnavailableError("paused"),
        ),
        patch.object(graph_service, "extract_triples", AsyncMock()) as mock_extract,
    ):
        assert await graph_service.index_document_into_graph({}, "kb1", [{"chunk_id": "c1", "content": "x"}]) == 0
        mock_extract.assert_not_awaited()


def test_rate_limiter_enforces_limit_and_extracts_forwarded_ip():
    limiter = SlidingWindowRateLimiter(max_keys=4)
    limiter.check("chat:u1:1.2.3.4", limit=2, window_seconds=60)
    limiter.check("chat:u1:1.2.3.4", limit=2, window_seconds=60)
    with pytest.raises(HTTPException) as exc_info:
        limiter.check("chat:u1:1.2.3.4", limit=2, window_seconds=60)
    assert exc_info.value.status_code == 429
    assert int(exc_info.value.headers["Retry-After"]) >= 1

    req = SimpleNamespace(headers={"x-forwarded-for": "203.0.113.5, 10.0.0.1"}, client=SimpleNamespace(host="127.0.0.1"))
    assert get_client_ip(req) == "203.0.113.5"


@pytest.mark.asyncio
async def test_demo_kb_seed_is_idempotent():
    fake_user = SimpleNamespace(uid="dev-user", email="demo@vazhi.ai")
    fake_repo = MagicMock()
    fake_repo.get_by_uid = AsyncMock(return_value=fake_user)
    fake_session = AsyncMock()
    fake_session.__aenter__ = AsyncMock(return_value=fake_session)
    fake_session.__aexit__ = AsyncMock(return_value=None)
    fake_manager = MagicMock()
    fake_manager.get_session.return_value = fake_session

    with (
        patch.object(demo_seed, "get_postgres_manager", return_value=fake_manager),
        patch.object(demo_seed, "UserRepository", return_value=fake_repo),
        patch.object(demo_seed.knowledge_service, "list_knowledge_bases", AsyncMock(return_value=[SimpleNamespace(kb_id="existing")])),
        patch.object(demo_seed.knowledge_service, "create_knowledge_base", AsyncMock()) as mock_create,
    ):
        assert await demo_seed.seed_demo_knowledge_base() is False
        mock_create.assert_not_awaited()

    fake_kb = SimpleNamespace(kb_id="kb-demo")
    with (
        patch.object(demo_seed, "get_postgres_manager", return_value=fake_manager),
        patch.object(demo_seed, "UserRepository", return_value=fake_repo),
        patch.object(demo_seed.knowledge_service, "list_knowledge_bases", AsyncMock(return_value=[])),
        patch.object(demo_seed.knowledge_service, "create_knowledge_base", AsyncMock(return_value=fake_kb)) as mock_create,
        patch.object(demo_seed.knowledge_service, "ingest_document", AsyncMock()) as mock_ingest,
    ):
        assert await demo_seed.seed_demo_knowledge_base() is True
        mock_create.assert_awaited_once()
        assert mock_ingest.await_count == len(demo_seed.DEMO_DOCUMENTS)
