import asyncio
import json
import logging
import sys

from vazhi.config import settings
from vazhi.knowledge.eval.metrics import calculate_retrieval_metrics, judge_correctness
from vazhi.models.chat import get_chat_model
from vazhi.services.knowledge_service import query_knowledge_base

logger = logging.getLogger(__name__)

_RAGAS_EMPTY_SCORES: dict[str, float | None] = {
    "ragas_faithfulness": None,
    "ragas_answer_relevancy": None,
    "ragas_context_precision": None,
    "ragas_context_recall": None,
}

ANSWER_PROMPT = """Based on the following context, answer the user's question.

Context:
{context}

Question: {question}

Answer accurately based on the context above. If the context lacks relevant information, \
respond "insufficient information to answer".
"""


async def _generate_answer(query: str, retrieved_chunks: list[dict]) -> str:
    context = "\n\n".join(f"Document {i + 1}:\n{c['content']}" for i, c in enumerate(retrieved_chunks[:5]))
    model = get_chat_model()
    response = await model.ainvoke(ANSWER_PROMPT.format(context=context, question=query))
    return response.content if isinstance(response.content, str) else str(response.content)


async def _score_with_ragas_isolated(
    *,
    question: str,
    answer: str,
    contexts: list[str],
    reference: str,
    timeout: float | None = None,
) -> dict[str, float | None]:
    """Execute ragas scoring in a short-lived subprocess so peak RSS is reclaimed on exit."""
    payload = json.dumps(
        {
            "question": question,
            "answer": answer,
            "contexts": contexts,
            "reference": reference,
        }
    ).encode("utf-8")
    effective_timeout = settings.ragas_subprocess_timeout_seconds if timeout is None else timeout
    try:
        proc = await asyncio.create_subprocess_exec(
            sys.executable,
            "-m",
            "vazhi.knowledge.eval.ragas_eval",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            stdout, stderr = await asyncio.wait_for(proc.communicate(input=payload), timeout=effective_timeout)
        except TimeoutError:
            proc.kill()
            await proc.communicate()
            logger.warning("Isolated ragas subprocess timed out after %.1fs", effective_timeout)
            return dict(_RAGAS_EMPTY_SCORES)
        if proc.returncode != 0:
            logger.warning(
                "Isolated ragas subprocess failed (exit %s): %s",
                proc.returncode,
                stderr.decode("utf-8", errors="replace").strip()[:500],
            )
            return dict(_RAGAS_EMPTY_SCORES)
        parsed = json.loads(stdout.decode("utf-8"))
        if not isinstance(parsed, dict):
            return dict(_RAGAS_EMPTY_SCORES)
        return {key: parsed.get(key) for key in _RAGAS_EMPTY_SCORES}
    except Exception:
        logger.warning("Failed to run isolated ragas subprocess", exc_info=True)
        return dict(_RAGAS_EMPTY_SCORES)


async def evaluate_question(
    *,
    uid: str,
    kb_id: str,
    query: str,
    gold_answer: str,
    gold_chunk_ids: list[str],
    use_ragas: bool = True,
) -> dict:
    retrieved_chunks = await query_knowledge_base(uid=uid, kb_id=kb_id, query_text=query, top_k=10)
    generated_answer = await _generate_answer(query, retrieved_chunks)

    retrieved_ids = [str(c.get("chunk_id", "")) for c in retrieved_chunks]
    retrieval_metrics = calculate_retrieval_metrics(retrieved_ids, gold_chunk_ids)

    judge_result = await judge_correctness(query, gold_answer, generated_answer)
    item_metrics: dict[str, float | str | None] = {
        **retrieval_metrics,
        "judge_score": judge_result["score"],
        "judge_reasoning": judge_result["reasoning"],
    }

    if use_ragas:
        retrieved_contexts = [str(c.get("content", "")) for c in retrieved_chunks[:5] if c.get("content")]
        if settings.ragas_subprocess_isolation:
            ragas_scores = await _score_with_ragas_isolated(
                question=query,
                answer=generated_answer,
                contexts=retrieved_contexts,
                reference=gold_answer,
            )
        else:
            # Lazy-import ragas so API startup avoids loading pyarrow/pandas/datasets until needed.
            from vazhi.knowledge.eval.ragas_eval import score_with_ragas

            ragas_scores = await score_with_ragas(
                question=query,
                answer=generated_answer,
                contexts=retrieved_contexts,
                reference=gold_answer,
            )
        item_metrics.update(ragas_scores)

    return {
        "query_text": query,
        "gold_chunk_ids": gold_chunk_ids,
        "gold_answer": gold_answer,
        "generated_answer": generated_answer,
        "retrieved_chunk_ids": retrieved_ids,
        "metrics": item_metrics,
    }
