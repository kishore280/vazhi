from vazhi.knowledge.eval.metrics import calculate_retrieval_metrics, judge_correctness
from vazhi.models.chat import get_chat_model
from vazhi.services.knowledge_service import query_knowledge_base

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
        # Lazy-import ragas so API startup avoids loading pyarrow/pandas/datasets until needed.
        from vazhi.knowledge.eval.ragas_eval import score_with_ragas

        retrieved_contexts = [str(c.get("content", "")) for c in retrieved_chunks[:5] if c.get("content")]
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
