import asyncio
import logging

from vazhi.knowledge.graphs import entity_store
from vazhi.knowledge.graphs.extractors.llm import extract_triples
from vazhi.knowledge.graphs.graph_utils import (
    CYPHER_MERGE_CHUNK,
    CYPHER_MERGE_ENTITY_MENTION,
    CYPHER_MERGE_RELATION,
    compute_entity_id,
    compute_triple_id,
    db_label_for,
    normalize_entity_name,
)
from vazhi.storage.neo4j.manager import get_shared_neo4j_connection, is_graph_configured, is_neo4j_unavailable

logger = logging.getLogger(__name__)


def _write_chunk_and_triples(
    driver, kb_id: str, chunk_id: str, file_id: str, chunk_index: int, content: str, relations: list[dict]
) -> set[tuple[str, str]]:
    db_label = db_label_for(kb_id)
    written_entities: set[tuple[str, str]] = set()

    with driver.session() as session:
        session.run(
            CYPHER_MERGE_CHUNK.format(db_label=db_label),
            chunk_id=chunk_id,
            file_id=file_id,
            kb_id=kb_id,
            chunk_index=chunk_index,
            content_preview=content[:200],
        )

        for relation in relations:
            source = relation.get("source") or {}
            target = relation.get("target") or {}
            source_name = normalize_entity_name(source.get("text", ""))
            target_name = normalize_entity_name(target.get("text", ""))
            source_label = source.get("label") or "Entity"
            target_label = target.get("label") or "Entity"
            relation_type = relation.get("label") or "RELATED_TO"

            if not source_name or not target_name:
                continue

            source_entity_id = compute_entity_id(kb_id, source_name, source_label)
            target_entity_id = compute_entity_id(kb_id, target_name, target_label)

            session.run(
                CYPHER_MERGE_ENTITY_MENTION.format(db_label=db_label),
                chunk_id=chunk_id,
                file_id=file_id,
                kb_id=kb_id,
                normalized_name=source_name,
                entity_label=source_label,
                entity_id=source_entity_id,
                name=source.get("text", ""),
            )
            session.run(
                CYPHER_MERGE_ENTITY_MENTION.format(db_label=db_label),
                chunk_id=chunk_id,
                file_id=file_id,
                kb_id=kb_id,
                normalized_name=target_name,
                entity_label=target_label,
                entity_id=target_entity_id,
                name=target.get("text", ""),
            )
            written_entities.add((source_entity_id, source.get("text", "")))
            written_entities.add((target_entity_id, target.get("text", "")))
            session.run(
                CYPHER_MERGE_RELATION.format(db_label=db_label),
                kb_id=kb_id,
                chunk_id=chunk_id,
                file_id=file_id,
                source_name=source_name,
                target_name=target_name,
                source_label=source_label,
                target_label=target_label,
                relation_type=relation_type,
                triple_id=compute_triple_id(kb_id, source_name, target_name, relation_type),
                text=relation.get("text", ""),
            )

    return written_entities


async def index_chunk_into_graph(kb_id: str, chunk_id: str, file_id: str, chunk_index: int, content: str) -> int:
    if not is_graph_configured():
        return 0
    try:
        conn = get_shared_neo4j_connection()
    except Exception as exc:  # noqa: BLE001
        if is_neo4j_unavailable(exc):
            logger.warning(f"Skipping graph indexing for chunk={chunk_id} (Neo4j unavailable): {exc}")
            return 0
        raise
    relations = await extract_triples(content)
    written_entities = await asyncio.to_thread(
        _write_chunk_and_triples, conn.driver, kb_id, chunk_id, file_id, chunk_index, content, relations
    )
    for entity_id, name in written_entities:
        if name:
            await asyncio.to_thread(entity_store.add_entity, kb_id, entity_id, name)
    return len(relations)


GRAPH_EXTRACTION_CONCURRENCY = 1


async def _extraction_worker(queue: asyncio.Queue, write_queue: asyncio.Queue) -> None:
    while True:
        record = await queue.get()
        if record is None:
            queue.task_done()
            break
        relations = await extract_triples(record["content"])
        await write_queue.put((record, relations))
        queue.task_done()


async def _write_worker(kb_id: str, write_queue: asyncio.Queue, result: dict) -> None:
    conn = get_shared_neo4j_connection()
    while True:
        item = await write_queue.get()
        if item is None:
            write_queue.task_done()
            break
        record, relations = item
        written_entities = await asyncio.to_thread(
            _write_chunk_and_triples,
            conn.driver,
            kb_id,
            record["chunk_id"],
            record["file_id"],
            record["chunk_index"],
            record["content"],
            relations,
        )
        for entity_id, name in written_entities:
            if name:
                await asyncio.to_thread(entity_store.add_entity, kb_id, entity_id, name)
        result["total_relations"] += len(relations)
        write_queue.task_done()


async def index_document_into_graph(
    ctx: dict, kb_id: str, records: list[dict], concurrency: int | None = None
) -> int:
    from vazhi.config import settings

    if not records or not is_graph_configured():
        return 0
    if concurrency is None:
        concurrency = settings.graph_extraction_concurrency
    try:
        # Verify Neo4j is reachable before spending LLM tokens on triple extraction.
        get_shared_neo4j_connection()
    except Exception as exc:  # noqa: BLE001
        if is_neo4j_unavailable(exc):
            logger.warning(f"Skipping graph indexing for kb={kb_id} (Neo4j unavailable): {exc}")
            return 0
        raise

    worker_count = max(1, min(concurrency, len(records)))
    queue_capacity = max(worker_count * 2, 1)
    extraction_queue: asyncio.Queue = asyncio.Queue(maxsize=queue_capacity)
    write_queue: asyncio.Queue = asyncio.Queue(maxsize=queue_capacity)
    result = {"total_relations": 0}

    extraction_workers = [
        asyncio.create_task(_extraction_worker(extraction_queue, write_queue)) for _ in range(worker_count)
    ]
    write_task = asyncio.create_task(_write_worker(kb_id, write_queue, result))

    for record in records:
        await extraction_queue.put(record)
    for _ in range(worker_count):
        await extraction_queue.put(None)
    await asyncio.gather(*extraction_workers)

    await write_queue.put(None)
    await write_task

    return result["total_relations"]


def _delete_file_graph_sync(driver, kb_id: str, file_id: str) -> list[str]:
    """Delete a file's chunks, relations, and any entities orphaned by that removal."""
    db_label = db_label_for(kb_id)
    orphan_ids: list[str] = []

    with driver.session() as session:
        # 1. Track entities mentioned by this file before removing edges.
        affected = session.run(
            f"""
            MATCH (:Chunk:VazhiKB:`{db_label}` {{kb_id: $kb_id, file_id: $file_id}})-[:MENTIONS]->(e:Entity:VazhiKB:`{db_label}` {{kb_id: $kb_id}})
            RETURN DISTINCT e.entity_id AS entity_id
            """,
            kb_id=kb_id,
            file_id=file_id,
        )
        affected_ids = [row["entity_id"] for row in affected if row["entity_id"]]

        # 2. Delete RELATION edges sourced from this file and DETACH DELETE its Chunk nodes.
        session.run(
            f"""
            MATCH ()-[r:RELATION {{kb_id: $kb_id, file_id: $file_id}}]->()
            DELETE r
            """,
            kb_id=kb_id,
            file_id=file_id,
        )
        session.run(
            f"""
            MATCH (c:Chunk:VazhiKB:`{db_label}` {{kb_id: $kb_id, file_id: $file_id}})
            DETACH DELETE c
            """,
            kb_id=kb_id,
            file_id=file_id,
        )

        # 3. Remove entities that no longer have any MENTIONS edges from remaining chunks.
        if affected_ids:
            deleted = session.run(
                f"""
                MATCH (e:Entity:VazhiKB:`{db_label}` {{kb_id: $kb_id}})
                WHERE e.entity_id IN $affected_ids
                  AND NOT (:Chunk:VazhiKB:`{db_label}` {{kb_id: $kb_id}})-[:MENTIONS]->(e)
                WITH e, e.entity_id AS entity_id
                DETACH DELETE e
                RETURN entity_id
                """,
                kb_id=kb_id,
                affected_ids=affected_ids,
            )
            orphan_ids = [row["entity_id"] for row in deleted if row["entity_id"]]

    return orphan_ids


async def delete_file_graph(kb_id: str, file_id: str) -> list[str]:
    """Clean Neo4j first, then remove orphaned Milvus entity embeddings."""
    if not is_graph_configured():
        return []
    try:
        conn = get_shared_neo4j_connection()
        orphan_ids = await asyncio.to_thread(_delete_file_graph_sync, conn.driver, kb_id, file_id)
    except Exception as exc:  # noqa: BLE001
        if is_neo4j_unavailable(exc):
            logger.warning(f"Skipping graph cleanup for file={file_id} (Neo4j unavailable): {exc}")
            return []
        raise
    if orphan_ids:
        await asyncio.to_thread(entity_store.delete_entities_by_ids, kb_id, orphan_ids)
    return orphan_ids


def _delete_kb_graph_sync(driver, kb_id: str) -> None:
    db_label = db_label_for(kb_id)
    with driver.session() as session:
        session.run(
            f"MATCH (n:VazhiKB:`{db_label}` {{kb_id: $kb_id}}) DETACH DELETE n",
            kb_id=kb_id,
        )


async def delete_kb_graph(kb_id: str) -> None:
    """Wipe Neo4j subgraph and drop KB entity vectors."""
    if is_graph_configured():
        try:
            conn = get_shared_neo4j_connection()
            await asyncio.to_thread(_delete_kb_graph_sync, conn.driver, kb_id)
        except Exception as exc:  # noqa: BLE001
            if is_neo4j_unavailable(exc):
                logger.warning(f"Skipping Neo4j subgraph deletion for kb={kb_id} (Neo4j unavailable): {exc}")
            else:
                raise
    await asyncio.to_thread(entity_store.delete_kb_entities, kb_id)
