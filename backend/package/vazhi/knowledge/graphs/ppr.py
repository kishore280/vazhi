import asyncio
import logging

import networkx as nx

from vazhi.knowledge.graphs import entity_store
from vazhi.knowledge.graphs.graph_utils import db_label_for
from vazhi.storage.neo4j.manager import (
    get_shared_neo4j_connection,
    is_graph_configured,
    is_neo4j_unavailable,
    neo4j_read,
)

logger = logging.getLogger(__name__)

CYPHER_FETCH_SUBGRAPH = """
MATCH (n:VazhiKB:`{db_label}` {{kb_id: $kb_id}})
OPTIONAL MATCH (n)-[rel:MENTIONS|RELATION]-(m:VazhiKB:`{db_label}` {{kb_id: $kb_id}})
RETURN
  labels(n) AS n_labels, coalesce(n.chunk_id, n.entity_id) AS n_id,
  labels(m) AS m_labels, coalesce(m.chunk_id, m.entity_id) AS m_id,
  type(rel) AS rel_type
"""

SEED_SIMILARITY_THRESHOLD = 0.3


def _find_seed_entities(kb_id: str, query_text: str) -> dict[str, float]:
    scores = entity_store.search_entities(kb_id, query_text, top_k=5)
    return {entity_id: score for entity_id, score in scores.items() if score > SEED_SIMILARITY_THRESHOLD}


def _fetch_subgraph(kb_id: str) -> nx.Graph:
    conn = get_shared_neo4j_connection()
    db_label = db_label_for(kb_id)
    rows = neo4j_read(conn.driver, CYPHER_FETCH_SUBGRAPH.format(db_label=db_label), kb_id=kb_id)

    graph = nx.Graph()
    node_types: dict[str, str] = {}
    for row in rows:
        if row["n_id"]:
            graph.add_node(row["n_id"])
            node_types[row["n_id"]] = "Chunk" if "Chunk" in (row["n_labels"] or []) else "Entity"
        if row["m_id"] and row["rel_type"]:
            graph.add_node(row["m_id"])
            node_types[row["m_id"]] = "Chunk" if "Chunk" in (row["m_labels"] or []) else "Entity"
            graph.add_edge(row["n_id"], row["m_id"])

    nx.set_node_attributes(graph, node_types, "node_type")
    return graph


def _personalized_pagerank(
    graph: nx.Graph,
    personalization: dict[str, float],
    *,
    alpha: float = 0.85,
    max_iter: int = 100,
    tol: float = 1e-6,
) -> dict[str, float]:
    """Pure-Python power-iteration Personalized PageRank (avoids scipy dependency)."""
    nodes = list(graph.nodes)
    n = len(nodes)
    if n == 0:
        return {}
    p_total = sum(personalization.get(u, 0.0) for u in nodes)
    if p_total <= 0:
        p = {u: 1.0 / n for u in nodes}
    else:
        p = {u: personalization.get(u, 0.0) / p_total for u in nodes}
    x = dict(p)
    neighbors = {u: list(graph.neighbors(u)) for u in nodes}
    for _ in range(max_iter):
        x_next = {u: (1.0 - alpha) * p[u] for u in nodes}
        dangling_sum = sum(x[u] for u in nodes if not neighbors[u])
        if dangling_sum:
            for u in nodes:
                x_next[u] += alpha * dangling_sum * p[u]
        for u in nodes:
            nbrs = neighbors[u]
            if nbrs:
                share = alpha * x[u] / len(nbrs)
                for v in nbrs:
                    x_next[v] += share
        err = sum(abs(x_next[u] - x[u]) for u in nodes)
        x = x_next
        if err < n * tol:
            break
    return x


def _rank_chunks_by_ppr(kb_id: str, query_text: str, top_k: int) -> list[tuple[str, float]]:
    if not is_graph_configured():
        return []
    seed_weights = _find_seed_entities(kb_id, query_text)
    if not seed_weights:
        return []

    try:
        graph = _fetch_subgraph(kb_id)
    except Exception as exc:  # noqa: BLE001
        if is_neo4j_unavailable(exc):
            logger.warning(f"Neo4j unavailable during PPR query for kb={kb_id}: {exc}")
            return []
        raise
    if graph.number_of_nodes() == 0:
        return []

    total_weight = sum(seed_weights.values())
    personalization = {node: seed_weights.get(node, 0.0) / total_weight for node in graph.nodes}

    scores = _personalized_pagerank(graph, personalization, alpha=0.85)

    chunk_scores = [
        (node, score) for node, score in scores.items() if graph.nodes[node].get("node_type") == "Chunk"
    ]
    chunk_scores.sort(key=lambda item: item[1], reverse=True)
    return chunk_scores[:top_k]


async def query_graph(kb_id: str, query_text: str, top_k: int = 5) -> list[dict]:
    ranked = await asyncio.to_thread(_rank_chunks_by_ppr, kb_id, query_text, top_k)
    return [{"chunk_id": chunk_id, "score": score} for chunk_id, score in ranked]
