import logging
import math
from typing import Any

from openai import AsyncOpenAI
from ragas.embeddings.base import BaseRagasEmbedding
from ragas.llms import llm_factory
from ragas.metrics.collections import (
    AnswerRelevancy,
    ContextPrecisionWithReference,
    ContextRecall,
    Faithfulness,
)

from vazhi.config import settings
from vazhi.models.embed import get_embedding_model

logger = logging.getLogger(__name__)

RAGAS_METRIC_KEYS = (
    "ragas_faithfulness",
    "ragas_answer_relevancy",
    "ragas_context_precision",
    "ragas_context_recall",
)


class VazhiRagasEmbeddings(BaseRagasEmbedding):
    """Adapter exposing Vazhi's configured embedding client to official ragas metrics."""

    def __init__(self, embed_model: Any | None = None) -> None:
        super().__init__()
        self._embed_model = embed_model

    def _model(self) -> Any:
        if self._embed_model is None:
            self._embed_model = get_embedding_model()
        return self._embed_model

    def embed_text(self, text: str, **kwargs: Any) -> list[float]:
        vectors = self._model().encode([text])
        return vectors[0] if vectors else []

    async def aembed_text(self, text: str, **kwargs: Any) -> list[float]:
        vectors = await self._model().aencode([text])
        return vectors[0] if vectors else []

    def embed_texts(self, texts: list[str], **kwargs: Any) -> list[list[float]]:
        if not texts:
            return []
        return self._model().encode(texts)

    async def aembed_texts(self, texts: list[str], **kwargs: Any) -> list[list[float]]:
        if not texts:
            return []
        return await self._model().aencode(texts)


def _get_ragas_llm() -> Any:
    client = AsyncOpenAI(
        api_key=settings.groq_api_key or "ollama",
        base_url=settings.chat_base_url,
    )
    return llm_factory(model=settings.groq_model, provider="openai", client=client)


def _extract_score(result: Any) -> float | None:
    raw = getattr(result, "value", result)
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return None
    val = float(raw)
    if math.isnan(val) or math.isinf(val):
        return None
    return val


async def _run_metric(metric_key: str, coro: Any) -> float | None:
    try:
        return _extract_score(await coro)
    except Exception:
        logger.warning("RAGAS metric %s failed; recording None", metric_key, exc_info=True)
        return None


async def score_with_ragas(
    *,
    question: str,
    answer: str,
    contexts: list[str],
    reference: str,
    llm: Any | None = None,
    embeddings: BaseRagasEmbedding | None = None,
) -> dict[str, float | None]:
    """Score a single QA item using official ragas.metrics.collections metrics."""
    ragas_llm = llm if llm is not None else _get_ragas_llm()
    ragas_embeddings = embeddings if embeddings is not None else VazhiRagasEmbeddings()

    faithfulness = Faithfulness(llm=ragas_llm)
    answer_relevancy = AnswerRelevancy(llm=ragas_llm, embeddings=ragas_embeddings)
    context_precision = ContextPrecisionWithReference(llm=ragas_llm)
    context_recall = ContextRecall(llm=ragas_llm)

    scores: dict[str, float | None] = {
        "ragas_faithfulness": await _run_metric(
            "ragas_faithfulness",
            faithfulness.ascore(
                user_input=question,
                response=answer,
                retrieved_contexts=contexts,
            ),
        ),
        "ragas_answer_relevancy": await _run_metric(
            "ragas_answer_relevancy",
            answer_relevancy.ascore(
                user_input=question,
                response=answer,
            ),
        ),
        "ragas_context_precision": await _run_metric(
            "ragas_context_precision",
            context_precision.ascore(
                user_input=question,
                reference=reference,
                retrieved_contexts=contexts,
            ),
        ),
        "ragas_context_recall": await _run_metric(
            "ragas_context_recall",
            context_recall.ascore(
                user_input=question,
                retrieved_contexts=contexts,
                reference=reference,
            ),
        ),
    }
    return scores


async def _cli_main() -> None:
    import json
    import sys

    logging.basicConfig(level=logging.WARNING, stream=sys.stderr)
    payload = json.load(sys.stdin)
    scores = await score_with_ragas(
        question=payload["question"],
        answer=payload["answer"],
        contexts=payload["contexts"],
        reference=payload["reference"],
    )
    json.dump(scores, sys.stdout)
    sys.stdout.flush()


if __name__ == "__main__":
    import asyncio

    asyncio.run(_cli_main())
