from __future__ import annotations

from langchain_core.tools import tool
from langgraph.prebuilt.tool_node import ToolRuntime

from vazhi.agents.citations import assign_cite_id
from vazhi.services.knowledge_service import list_documents, list_knowledge_bases, query_knowledge_base


async def resolve_target_kbs(runtime: ToolRuntime, kb_name: str = "") -> tuple[list, str | None]:
    """Resolve user-owned, scope-filtered knowledge bases without requiring raw IDs."""
    ctx = getattr(runtime, "context", None)
    uid = str(getattr(ctx, "uid", "") or "")
    allowed_raw = getattr(ctx, "allowed_kb_ids", None)
    allowed_set = {str(x) for x in allowed_raw if x} if allowed_raw else None

    kbs = await list_knowledge_bases(uid=uid)
    if allowed_set is not None:
        kbs = [kb for kb in kbs if kb.kb_id in allowed_set]

    if not kbs:
        if allowed_set is not None:
            return [], "No accessible knowledge bases match the current chat selection. Ask the user to select a knowledge base."
        return [], "No knowledge bases exist yet. Tell the user to create a knowledge base and upload documents first."

    cleaned = (kb_name or "").strip()
    if not cleaned or cleaned.lower() in {"all", "*", "any"}:
        return kbs, None

    target_lower = cleaned.lower()
    exact = [kb for kb in kbs if kb.name.strip().lower() == target_lower or kb.kb_id == cleaned]
    if exact:
        return exact, None

    partial = [kb for kb in kbs if target_lower in kb.name.strip().lower()]
    if partial:
        return partial, None

    available = ", ".join(f'"{kb.name}"' for kb in kbs)
    return (
        [],
        f"No knowledge base named '{cleaned}'. Available knowledge bases: {available}. "
        "Omit kb_name to search all of them, or retry with one of those exact names.",
    )


@tool
async def kb_list_documents(kb_name: str = "", runtime: ToolRuntime = None) -> str:  # type: ignore[assignment]
    """List the user's knowledge bases and all document filenames inside them.

    Use this whenever the user asks what documents exist, or to start summarizing
    what is inside their knowledge base. Omit kb_name to list documents across
    all available knowledge bases.
    """
    kbs, err = await resolve_target_kbs(runtime, kb_name)
    if err:
        return err

    uid = str(getattr(runtime.context, "uid", "") or "")
    lines: list[str] = []
    for kb in kbs:
        docs = await list_documents(uid=uid, kb_id=kb.kb_id)
        if not docs:
            lines.append(f'Knowledge base "{kb.name}": 0 documents uploaded yet.')
            continue
        filenames = ", ".join(doc.get("filename") or doc.get("doc_id") or "document" for doc in docs)
        lines.append(f'Knowledge base "{kb.name}" ({len(docs)} doc{"s" if len(docs) != 1 else ""}): {filenames}')
    return "\n".join(lines)


@tool(response_format="content_and_artifact")
async def kb_search(query: str, kb_name: str = "", runtime: ToolRuntime = None) -> tuple[str, dict]:  # type: ignore[assignment]
    """Search the user's uploaded documents using hybrid semantic + keyword retrieval.

    Always call this tool directly to answer questions from documents — never ask
    the user for a knowledge base ID. Omit kb_name to search across all available
    knowledge bases. Returned passages are numbered [1], [2], ...; cite those exact
    bracket numbers inline in your answer.
    """
    cleaned_query = (query or "").strip()
    if not cleaned_query:
        return "Query text is empty. Retry with a concise search phrase.", {"sources": []}

    kbs, err = await resolve_target_kbs(runtime, kb_name)
    if err:
        return err, {"sources": []}

    uid = str(getattr(runtime.context, "uid", "") or "")
    merged: list[dict] = []
    for kb in kbs:
        results = await query_knowledge_base(
            uid=uid,
            kb_id=kb.kb_id,
            query_text=cleaned_query,
            top_k=4,
            rerank=True,
        )
        for r in results:
            merged.append({**r, "kb_id": kb.kb_id, "kb_name": kb.name})

    if not merged:
        searched = ", ".join(f'"{kb.name}"' for kb in kbs)
        return (
            f"No matching passages found in {searched} for '{cleaned_query}'. "
            "Try broader keywords or call kb_list_documents to see available files.",
            {"sources": []},
        )

    merged.sort(key=lambda r: float(r.get("score", 0.0)), reverse=True)
    top = merged[:6]
    formatted: list[str] = []
    sources: list[dict] = []
    for r in top:
        source_name = r.get("filename") or r.get("doc_id") or r["chunk_id"]
        score = float(r.get("score", 0.0))
        cite_id = assign_cite_id(r["kb_id"], r["chunk_id"])
        formatted.append(f'[{cite_id}] {r["kb_name"]} / {source_name} (score={score:.3f})\n{r["content"]}')
        sources.append(
            {
                "cite_id": cite_id,
                "kb_id": r["kb_id"],
                "kb_name": r["kb_name"],
                "doc_id": r.get("doc_id"),
                "chunk_id": r["chunk_id"],
                "filename": source_name,
                "score": round(score, 4),
                "rerank_score": (
                    round(float(r["rerank_score"]), 4)
                    if isinstance(r.get("rerank_score"), (int, float))
                    else None
                ),
                "content": r["content"],
                "tool": "kb_search",
            }
        )
    return "\n\n".join(formatted), {"sources": sources}
