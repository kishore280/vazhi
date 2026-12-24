from __future__ import annotations

import asyncio

from langchain_core.tools import tool
from langgraph.prebuilt.tool_node import ToolRuntime

from vazhi.knowledge.graphs.ppr import query_graph as ppr_query_graph
from vazhi.repositories.knowledge_base_repository import KnowledgeBaseRepository
from vazhi.repositories.knowledge_document_repository import KnowledgeDocumentRepository
from vazhi.storage.neo4j.manager import (
    get_shared_neo4j_connection,
    is_graph_configured,
    is_neo4j_unavailable,
    neo4j_read,
)
from vazhi.storage.postgres.manager import get_postgres_manager


@tool(response_format="content_and_artifact")
async def query_graph(kb_id: str, query_text: str, runtime: ToolRuntime) -> tuple[str, dict]:
    """Search a knowledge base's entity graph for information relevant to the query."""
    if not is_graph_configured():
        return "Knowledge graph is disabled. Use query_kb for document search instead.", {"sources": []}

    uid = str(getattr(runtime.context, "uid", "") or "")
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        kb = await KnowledgeBaseRepository(db).get_by_kb_id(kb_id)
        if kb is None or kb.created_by != uid:
            return "Knowledge base not found or access denied.", {"sources": []}
        docs = await KnowledgeDocumentRepository(db).list_by_kb(kb_id)

    results = await ppr_query_graph(kb_id, query_text)
    if not results:
        return "No relevant graph context found.", {"sources": []}

    try:
        conn = get_shared_neo4j_connection()
        chunk_ids = [r["chunk_id"] for r in results]
        rows = await asyncio.to_thread(
            neo4j_read,
            conn.driver,
            "MATCH (c:Chunk {kb_id: $kb_id}) WHERE c.chunk_id IN $chunk_ids "
            "RETURN c.chunk_id AS chunk_id, c.file_id AS file_id, c.content_preview AS content",
            kb_id=kb_id,
            chunk_ids=chunk_ids,
        )
    except Exception as exc:  # noqa: BLE001
        if is_neo4j_unavailable(exc):
            return (
                "Knowledge graph is temporarily paused or unreachable. Use query_kb for document search instead.",
                {"sources": []},
            )
        raise
    row_by_id = {row["chunk_id"]: row for row in rows}
    doc_names = {d.doc_id: d.filename for d in docs}

    formatted = []
    sources = []
    for r in results:
        cid = r["chunk_id"]
        row = row_by_id.get(cid) or {}
        doc_id = row.get("file_id") or (cid.split("_chunk_", 1)[0] if "_chunk_" in cid else None)
        filename = doc_names.get(doc_id) if doc_id else cid
        content = row.get("content") or ""
        score = float(r.get("score", 0.0))
        formatted.append(f"[source={filename} chunk={cid} score={score:.4f}]\n{content}")
        sources.append(
            {
                "kb_id": kb_id,
                "doc_id": doc_id,
                "chunk_id": cid,
                "filename": filename or cid,
                "score": round(score, 4),
                "rerank_score": None,
                "content": content,
                "tool": "query_graph",
            }
        )

    return "\n\n".join(formatted), {"sources": sources}
