import logging
import uuid

from sqlalchemy import select

from vazhi.knowledge import milvus_store
from vazhi.knowledge.graphs import service as graph_service
from vazhi.models.rerank import get_reranker
from vazhi.repositories.knowledge_base_repository import KnowledgeBaseRepository
from vazhi.repositories.knowledge_document_repository import KnowledgeDocumentRepository
from vazhi.services.run_dispatch import enqueue_graph_indexing
from vazhi.storage.neo4j.manager import is_graph_configured
from vazhi.storage.postgres.manager import get_postgres_manager
from vazhi.storage.postgres.models import EvaluationRun, KnowledgeBase

logger = logging.getLogger(__name__)


async def create_knowledge_base(*, uid: str, name: str) -> KnowledgeBase:
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        kb = await KnowledgeBaseRepository(db).create(kb_id=uuid.uuid4().hex, name=name, created_by=uid)
        await db.commit()
        return kb


async def list_knowledge_bases(*, uid: str) -> list[KnowledgeBase]:
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        return await KnowledgeBaseRepository(db).list_by_owner(uid)


async def update_knowledge_base(*, uid: str, kb_id: str, name: str) -> KnowledgeBase:
    await _get_owned_knowledge_base(uid=uid, kb_id=kb_id)
    cleaned = name.strip()
    if not cleaned:
        raise ValueError("Knowledge base name cannot be empty")
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        kb = await KnowledgeBaseRepository(db).update_name(kb_id, cleaned)
        await db.commit()
        if kb is None:
            raise PermissionError(f"Knowledge base {kb_id} not found")
        return kb


async def delete_knowledge_base(*, uid: str, kb_id: str) -> None:
    """External-first KB delete: wipe Neo4j + Milvus before Postgres metadata."""
    await _get_owned_knowledge_base(uid=uid, kb_id=kb_id)
    await graph_service.delete_kb_graph(kb_id)
    await milvus_store.delete_kb_chunks(kb_id)
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        eval_runs = (await db.execute(select(EvaluationRun).where(EvaluationRun.kb_id == kb_id))).scalars().all()
        for run in eval_runs:
            await db.delete(run)
        await KnowledgeDocumentRepository(db).delete_by_kb(kb_id)
        await KnowledgeBaseRepository(db).delete(kb_id)
        await db.commit()


async def _get_owned_knowledge_base(*, uid: str, kb_id: str) -> KnowledgeBase:
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        kb = await KnowledgeBaseRepository(db).get_by_kb_id(kb_id)
    if kb is None or kb.created_by != uid:
        raise PermissionError(f"Knowledge base {kb_id} not found or not owned by {uid}")
    return kb


async def ingest_document(
    *,
    uid: str,
    kb_id: str,
    doc_id: str,
    content: str,
    filename: str = "document.md",
    preset_id: str = "general",
    parser_config: dict | None = None,
) -> list[dict]:
    await _get_owned_knowledge_base(uid=uid, kb_id=kb_id)
    records = await milvus_store.add_document(
        kb_id, doc_id, content, filename=filename, preset_id=preset_id, parser_config=parser_config
    )
    if records and is_graph_configured():
        await enqueue_graph_indexing(kb_id, records)
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        await KnowledgeDocumentRepository(db).create(kb_id=kb_id, doc_id=doc_id, filename=filename)
        await db.commit()
    return records


async def list_documents(*, uid: str, kb_id: str) -> list[dict]:
    await _get_owned_knowledge_base(uid=uid, kb_id=kb_id)
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        docs = await KnowledgeDocumentRepository(db).list_by_kb(kb_id)
        return [doc.to_dict() for doc in docs]


async def list_document_chunks(*, uid: str, kb_id: str, doc_id: str) -> dict:
    await _get_owned_knowledge_base(uid=uid, kb_id=kb_id)
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        doc = await KnowledgeDocumentRepository(db).get_by_doc_id(kb_id, doc_id)
    if doc is None:
        raise FileNotFoundError(f"Document {doc_id} not found")
    chunks = await milvus_store.list_document_chunks(kb_id, doc_id)
    return {"document": doc.to_dict(), "chunks": chunks}


async def get_chunk(*, uid: str, kb_id: str, chunk_id: str) -> dict | None:
    await _get_owned_knowledge_base(uid=uid, kb_id=kb_id)
    chunk = await milvus_store.get_chunk(kb_id, chunk_id)
    if chunk is None:
        return None
    doc_id = chunk_id.split("_chunk_", 1)[0] if "_chunk_" in chunk_id else None
    filename = None
    if doc_id:
        manager = get_postgres_manager()
        async with manager.get_session() as db:
            doc = await KnowledgeDocumentRepository(db).get_by_doc_id(kb_id, doc_id)
        filename = doc.filename if doc else None
    return {**chunk, "doc_id": doc_id, "filename": filename}


async def delete_document(*, uid: str, kb_id: str, doc_id: str) -> None:
    """External-first document delete: Neo4j graph -> Milvus chunks -> Postgres row."""
    await _get_owned_knowledge_base(uid=uid, kb_id=kb_id)
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        doc = await KnowledgeDocumentRepository(db).get_by_doc_id(kb_id, doc_id)
    if doc is None:
        raise FileNotFoundError(f"Document {doc_id} not found")

    await graph_service.delete_file_graph(kb_id, doc_id)
    await milvus_store.delete_document_chunks(kb_id, doc_id)

    async with manager.get_session() as db:
        await KnowledgeDocumentRepository(db).delete(kb_id, doc_id)
        await db.commit()


async def update_document(
    *,
    uid: str,
    kb_id: str,
    doc_id: str,
    filename: str | None = None,
    content: str | None = None,
    preset_id: str | None = None,
    parser_config: dict | None = None,
    reindex: bool = False,
) -> dict:
    """Update document metadata and optionally replace/re-index chunks with external-first cleanup."""
    await _get_owned_knowledge_base(uid=uid, kb_id=kb_id)
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        doc = await KnowledgeDocumentRepository(db).get_by_doc_id(kb_id, doc_id)
    if doc is None:
        raise FileNotFoundError(f"Document {doc_id} not found")

    target_filename = filename.strip() if isinstance(filename, str) and filename.strip() else doc.filename
    should_reindex = reindex or content is not None or preset_id is not None

    chunk_count = 0
    if should_reindex:
        source_content = content
        if source_content is None:
            existing_chunks = await milvus_store.list_document_chunks(kb_id, doc_id)
            source_content = "\n\n".join(c["content"] for c in existing_chunks if c.get("content"))
        if not source_content or not source_content.strip():
            raise ValueError("Document has no content to index")

        # External-first cleanup before inserting the new generation of chunks.
        await graph_service.delete_file_graph(kb_id, doc_id)
        await milvus_store.delete_document_chunks(kb_id, doc_id)

        records = await milvus_store.add_document(
            kb_id,
            doc_id,
            source_content,
            filename=target_filename,
            preset_id=preset_id or "general",
            parser_config=parser_config,
        )
        chunk_count = len(records)
        if records and is_graph_configured():
            await enqueue_graph_indexing(kb_id, records)
    else:
        existing_chunks = await milvus_store.list_document_chunks(kb_id, doc_id)
        chunk_count = len(existing_chunks)

    async with manager.get_session() as db:
        updated = await KnowledgeDocumentRepository(db).update(kb_id, doc_id, filename=target_filename)
        await db.commit()
    return {
        "document": updated.to_dict() if updated else doc.to_dict(),
        "chunk_count": chunk_count,
        "reindexed": should_reindex,
    }


async def query_knowledge_base(
    *,
    uid: str,
    kb_id: str,
    query_text: str,
    top_k: int = 3,
    mode: str = "hybrid",
    rerank: bool = True,
) -> list[dict]:
    await _get_owned_knowledge_base(uid=uid, kb_id=kb_id)
    results = await milvus_store.search(kb_id, query_text, top_k=top_k, mode=mode)
    if not results:
        return []

    manager = get_postgres_manager()
    async with manager.get_session() as db:
        docs = await KnowledgeDocumentRepository(db).list_by_kb(kb_id)
    doc_names = {d.doc_id: d.filename for d in docs}

    for r in results:
        chunk_id = str(r.get("chunk_id", ""))
        doc_id = chunk_id.split("_chunk_", 1)[0] if "_chunk_" in chunk_id else None
        r["doc_id"] = doc_id
        r["filename"] = doc_names.get(doc_id) if doc_id else None
        r["vector_score"] = float(r.get("score", 0.0))

    if rerank:
        reranker = get_reranker()
        if reranker is not None:
            try:
                scores = await reranker.acompute_score([query_text, [r["content"] for r in results]])
                for r, rerank_score in zip(results, scores, strict=True):
                    r["rerank_score"] = float(rerank_score)
                    r["score"] = float(rerank_score)
                results.sort(key=lambda r: r["rerank_score"], reverse=True)
            except Exception as exc:  # noqa: BLE001
                logger.warning(f"Reranker unavailable, falling back to {mode} scores: {exc}")

    return results
