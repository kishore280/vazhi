from __future__ import annotations

from langchain_core.tools import tool
from langgraph.prebuilt.tool_node import ToolRuntime

from vazhi.services.knowledge_service import list_knowledge_bases, query_knowledge_base


@tool
async def list_kbs(runtime: ToolRuntime) -> str:
    """List the knowledge bases available to search. Call this first if you don't already know a kb_id."""
    uid = str(getattr(runtime.context, "uid", "") or "")
    kbs = await list_knowledge_bases(uid=uid)
    if not kbs:
        return "No knowledge bases available."
    return "\n".join(f"kb_id={kb.kb_id} name={kb.name!r}" for kb in kbs)


@tool(response_format="content_and_artifact")
async def query_kb(kb_id: str | list[str], query_text: str, runtime: ToolRuntime) -> tuple[str, dict]:
    """Search one or more knowledge bases for information relevant to the query. Pass a kb_id string or a list of kb_id strings."""
    uid = str(getattr(runtime.context, "uid", "") or "")
    kb_ids = [kb_id] if isinstance(kb_id, str) else [k for k in kb_id if k]
    if not kb_ids:
        return "No knowledge base IDs provided.", {"sources": []}

    merged: list[dict] = []
    for target_kb_id in kb_ids:
        results = await query_knowledge_base(
            uid=uid,
            kb_id=target_kb_id,
            query_text=query_text,
            top_k=4,
            rerank=True,
        )
        for r in results:
            merged.append({**r, "kb_id": target_kb_id})

    if not merged:
        return "No relevant documents found.", {"sources": []}

    merged.sort(key=lambda r: float(r.get("score", 0.0)), reverse=True)
    top = merged[:6]
    formatted = []
    sources = []
    for r in top:
        source_name = r.get("filename") or r.get("doc_id") or r["chunk_id"]
        score = float(r.get("score", 0.0))
        formatted.append(f"[source={source_name} chunk={r['chunk_id']} score={score:.4f}]\n{r['content']}")
        sources.append(
            {
                "kb_id": r["kb_id"],
                "doc_id": r.get("doc_id"),
                "chunk_id": r["chunk_id"],
                "filename": source_name,
                "score": round(score, 4),
                "rerank_score": round(float(r["rerank_score"]), 4) if isinstance(r.get("rerank_score"), (int, float)) else None,
                "content": r["content"],
                "tool": "query_kb",
            }
        )
    return "\n\n".join(formatted), {"sources": sources}
