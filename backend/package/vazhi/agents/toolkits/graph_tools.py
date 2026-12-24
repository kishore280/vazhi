from __future__ import annotations

import asyncio

from langchain_core.tools import tool
from langgraph.prebuilt.tool_node import ToolRuntime

from vazhi.agents.citations import assign_cite_id
from vazhi.agents.toolkits.kb_tools import resolve_target_kbs
from vazhi.knowledge.graphs.ppr import query_graph as ppr_query_graph
from vazhi.repositories.knowledge_document_repository import KnowledgeDocumentRepository
from vazhi.storage.neo4j.manager import (
    get_shared_neo4j_connection,
    is_graph_configured,
    is_neo4j_unavailable,
    neo4j_read,
)
from vazhi.storage.postgres.manager import get_postgres_manager


@tool(response_format="content_and_artifact")
async def query_graph(query: str, kb_name: str = "", runtime: ToolRuntime = None) -> tuple[str, dict]:  # type: ignore[assignment]
    """Search entity relationships in the user's knowledge graph (multi-hop GraphRAG).

    Use this for questions about entities, connections, or how concepts relate.
    Omit kb_name to search across all available knowledge bases. Returned passages
    are numbered [1], [2], ...; cite those exact bracket numbers inline.
    """
    if not is_graph_configured():
        return "Knowledge graph is disabled. Use kb_search for document search instead.", {"sources": []}

    cleaned_query = (query or "").strip()
    if not cleaned_query:
        return "Query text is empty. Retry with entity names or a concise question.", {"sources": []}

    kbs, err = await resolve_target_kbs(runtime, kb_name)
    if err:
        return err, {"sources": []}

    manager = get_postgres_manager()
    formatted: list[str] = []
    sources: list[dict] = []

    try:
        conn = get_shared_neo4j_connection()
        for kb in kbs:
            results = await ppr_query_graph(kb.kb_id, cleaned_query)
            if not results:
                continue

            async with manager.get_session() as db:
                docs = await KnowledgeDocumentRepository(db).list_by_kb(kb.kb_id)
            doc_names = {d.doc_id: d.filename for d in docs}

            chunk_ids = [r["chunk_id"] for r in results]
            rows = await asyncio.to_thread(
                neo4j_read,
                conn.driver,
                "MATCH (c:Chunk {kb_id: $kb_id}) WHERE c.chunk_id IN $chunk_ids "
                "RETURN c.chunk_id AS chunk_id, c.file_id AS file_id, c.content_preview AS content",
                kb_id=kb.kb_id,
                chunk_ids=chunk_ids,
            )
            row_by_id = {row["chunk_id"]: row for row in rows}

            for r in results:
                cid = r["chunk_id"]
                row = row_by_id.get(cid) or {}
                doc_id = row.get("file_id") or (cid.split("_chunk_", 1)[0] if "_chunk_" in cid else None)
                filename = doc_names.get(doc_id) if doc_id else cid
                content = row.get("content") or ""
                score = float(r.get("score", 0.0))
                cite_id = assign_cite_id(kb.kb_id, cid)
                formatted.append(f'[{cite_id}] {kb.name} / {filename or cid} (graph score={score:.3f})\n{content}')
                sources.append(
                    {
                        "cite_id": cite_id,
                        "kb_id": kb.kb_id,
                        "kb_name": kb.name,
                        "doc_id": doc_id,
                        "chunk_id": cid,
                        "filename": filename or cid,
                        "score": round(score, 4),
                        "rerank_score": None,
                        "content": content,
                        "tool": "query_graph",
                    }
                )
    except Exception as exc:  # noqa: BLE001
        if is_neo4j_unavailable(exc):
            return (
                "Knowledge graph is temporarily paused or unreachable. Use kb_search for document search instead.",
                {"sources": []},
            )
        raise

    if not formatted:
        return "No relevant entity graph context found. Try kb_search for direct document search.", {"sources": []}

    return "\n\n".join(formatted), {"sources": sources}
