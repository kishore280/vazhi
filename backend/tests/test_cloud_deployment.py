from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from vazhi.models import rerank
from vazhi.storage.postgres.manager import normalize_asyncpg_dsn, normalize_psycopg_dsn
from server.main import _parse_cors_origins


def test_normalize_asyncpg_dsn_handles_neon_and_render_urls():
    neon = "postgresql://user:pass@ep-cool.neon.tech/neondb?sslmode=require&channel_binding=require"
    assert normalize_asyncpg_dsn(neon) == "postgresql+asyncpg://user:pass@ep-cool.neon.tech/neondb?ssl=require"

    render_url = "postgres://user:pass@dpg-123.render.com/vazhi?sslmode=require"
    assert normalize_asyncpg_dsn(render_url) == "postgresql+asyncpg://user:pass@dpg-123.render.com/vazhi?ssl=require"

    local = "postgresql+asyncpg://vazhi:pw@postgres:5432/vazhi"
    assert normalize_asyncpg_dsn(local) == local


def test_normalize_psycopg_dsn_handles_asyncpg_and_ssl_param():
    dsn = "postgresql+asyncpg://user:pass@ep-cool.neon.tech/neondb?ssl=require"
    assert normalize_psycopg_dsn(dsn) == "postgresql://user:pass@ep-cool.neon.tech/neondb?sslmode=require"

    render_url = "postgres://user:pass@host/db?sslmode=require"
    assert normalize_psycopg_dsn(render_url) == "postgresql://user:pass@host/db?sslmode=require"


def test_parse_cors_origins():
    assert _parse_cors_origins("https://a.com, https://b.com ") == ["https://a.com", "https://b.com"]
    assert _parse_cors_origins("") == ["http://localhost:5173"]


def test_get_reranker_auto_detection_and_disabled_mode():
    from vazhi.config import settings

    with patch.object(settings, "rerank_provider", "none"):
        assert rerank.get_reranker() is None

    with patch.object(settings, "rerank_provider", "auto"), patch.object(settings, "rerank_base_url", ""):
        assert rerank.get_reranker() is None

    with (
        patch.object(settings, "rerank_provider", "auto"),
        patch.object(settings, "rerank_base_url", "https://api.jina.ai/v1/rerank"),
        patch.object(settings, "rerank_api_key", "k"),
        patch.object(settings, "rerank_model", "jina-reranker-v2-base-multilingual"),
    ):
        r = rerank.get_reranker()
        assert isinstance(r, rerank.HostedAPIReranker)

    with (
        patch.object(settings, "rerank_provider", "auto"),
        patch.object(settings, "rerank_base_url", "http://reranker:80/rerank"),
    ):
        r = rerank.get_reranker()
        assert isinstance(r, rerank.TEIReranker)


@pytest.mark.asyncio
async def test_hosted_api_reranker_parses_results_and_data():
    fake_resp = MagicMock()
    fake_resp.raise_for_status = MagicMock()
    fake_resp.json.return_value = {
        "results": [
            {"index": 1, "relevance_score": 0.92},
            {"index": 0, "relevance_score": 0.14},
        ]
    }
    fake_client = MagicMock()
    fake_client.__aenter__ = AsyncMock(return_value=fake_client)
    fake_client.__aexit__ = AsyncMock(return_value=None)
    fake_client.post = AsyncMock(return_value=fake_resp)

    r = rerank.HostedAPIReranker(
        base_url="https://api.jina.ai/v1/rerank",
        api_key="test-key",
        model="jina-reranker-v2-base-multilingual",
    )
    with patch.object(rerank.httpx, "AsyncClient", return_value=fake_client):
        scores = await r.acompute_score(["query", ["doc0", "doc1"]])

    assert scores == [pytest.approx(0.14), pytest.approx(0.92)]
    fake_client.post.assert_awaited_once()
