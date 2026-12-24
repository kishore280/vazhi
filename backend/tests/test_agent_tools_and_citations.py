from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from vazhi.agents.citations import assign_cite_id, citation_scope
from vazhi.agents.toolkits import kb_tools
from vazhi.services.run_worker import build_agent_system_prompt


def test_citation_registry_is_monotonic_and_deduplicates_per_run():
    with citation_scope():
        assert assign_cite_id("kb1", "c1") == 1
        assert assign_cite_id("kb1", "c2") == 2
        assert assign_cite_id("kb1", "c1") == 1
        assert assign_cite_id("kb2", "c1") == 3

    # Fresh run starts back at [1]
    with citation_scope():
        assert assign_cite_id("kb9", "c9") == 1


@pytest.mark.asyncio
async def test_kb_list_documents_works_without_kb_id():
    kbs = [SimpleNamespace(kb_id="kb-1", name="Demo Knowledge Base")]
    docs = [{"doc_id": "d1", "filename": "vazhi_overview.md"}, {"doc_id": "d2", "filename": "notes.pdf"}]
    runtime = SimpleNamespace(context=SimpleNamespace(uid="u1", allowed_kb_ids=None))

    with (
        patch.object(kb_tools, "list_knowledge_bases", AsyncMock(return_value=kbs)),
        patch.object(kb_tools, "list_documents", AsyncMock(return_value=docs)),
    ):
        text = await kb_tools.kb_list_documents.coroutine(runtime=runtime)

    assert "Demo Knowledge Base" in text
    assert "vazhi_overview.md" in text
    assert "notes.pdf" in text


@pytest.mark.asyncio
async def test_kb_search_auto_searches_all_kbs_with_clean_citations():
    kbs = [
        SimpleNamespace(kb_id="kb-1", name="Engineering"),
        SimpleNamespace(kb_id="kb-2", name="Product"),
    ]
    runtime = SimpleNamespace(context=SimpleNamespace(uid="u1", allowed_kb_ids=None))

    async def fake_query(*, uid, kb_id, query_text, top_k, rerank):
        if kb_id == "kb-1":
            return [{"chunk_id": "c1", "doc_id": "d1", "filename": "arch.md", "score": 0.91, "content": "Uses Milvus."}]
        return [{"chunk_id": "c2", "doc_id": "d2", "filename": "roadmap.md", "score": 0.72, "content": "Free tier."}]

    with (
        patch.object(kb_tools, "list_knowledge_bases", AsyncMock(return_value=kbs)),
        patch.object(kb_tools, "query_knowledge_base", side_effect=fake_query),
        citation_scope(),
    ):
        text, artifact = await kb_tools.kb_search.coroutine(query="vector db", runtime=runtime)

    assert "[1] Engineering / arch.md" in text
    assert "[2] Product / roadmap.md" in text
    assert [s["cite_id"] for s in artifact["sources"]] == [1, 2]
    assert [s["kb_name"] for s in artifact["sources"]] == ["Engineering", "Product"]


@pytest.mark.asyncio
async def test_kb_search_returns_actionable_error_for_unknown_kb_name():
    kbs = [SimpleNamespace(kb_id="kb-1", name="Demo Knowledge Base")]
    runtime = SimpleNamespace(context=SimpleNamespace(uid="u1", allowed_kb_ids=None))

    with patch.object(kb_tools, "list_knowledge_bases", AsyncMock(return_value=kbs)):
        text, artifact = await kb_tools.kb_search.coroutine(query="milvus", kb_name="wrong", runtime=runtime)

    assert "Demo Knowledge Base" in text
    assert "Omit kb_name" in text
    assert artifact == {"sources": []}


@pytest.mark.asyncio
async def test_kb_search_respects_server_side_allowed_kb_ids_scope():
    kbs = [
        SimpleNamespace(kb_id="kb-1", name="Allowed KB"),
        SimpleNamespace(kb_id="kb-2", name="Hidden KB"),
    ]
    runtime = SimpleNamespace(context=SimpleNamespace(uid="u1", allowed_kb_ids=["kb-1"]))

    with (
        patch.object(kb_tools, "list_knowledge_bases", AsyncMock(return_value=kbs)),
        patch.object(kb_tools, "query_knowledge_base", AsyncMock(return_value=[])) as mock_query,
    ):
        text, _ = await kb_tools.kb_search.coroutine(query="secret", kb_name="Hidden KB", runtime=runtime)

    assert "No knowledge base named 'Hidden KB'" in text
    mock_query.assert_not_awaited()


def test_system_prompt_injects_kb_names_and_forbids_asking_for_kb_id():
    prompt = build_agent_system_prompt('- "Demo Knowledge Base" (2 docs: a.md, b.md)')
    assert "Demo Knowledge Base" in prompt
    assert "NEVER ask the user for a knowledge base ID" in prompt
    assert "kb_search" in prompt
    assert "kb_list_documents" in prompt
    assert "Never invent citation numbers" in prompt
