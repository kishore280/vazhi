from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from ragas.metrics.result import MetricResult

from vazhi.knowledge.eval import evaluator, ragas_eval


def test_extract_score_handles_metric_result_and_invalid_values():
    assert ragas_eval._extract_score(MetricResult(value=0.875)) == pytest.approx(0.875)
    assert ragas_eval._extract_score(1) == 1.0
    assert ragas_eval._extract_score(True) is None
    assert ragas_eval._extract_score(float("nan")) is None
    assert ragas_eval._extract_score(float("inf")) is None
    assert ragas_eval._extract_score(MetricResult(value=float("nan"))) is None
    assert ragas_eval._extract_score("bad") is None


def test_vazhi_ragas_embeddings_sync_delegation():
    fake_model = MagicMock()
    fake_model.encode.side_effect = lambda texts: [[float(len(t))] for t in texts]
    emb = ragas_eval.VazhiRagasEmbeddings(embed_model=fake_model)

    assert emb.embed_text("hello") == [5.0]
    assert emb.embed_texts(["hi", "world"]) == [[2.0], [5.0]]
    assert emb.embed_texts([]) == []


@pytest.mark.asyncio
async def test_vazhi_ragas_embeddings_async_delegation():
    fake_model = MagicMock()
    fake_model.aencode = AsyncMock(side_effect=lambda texts: [[float(len(t))] for t in texts])
    emb = ragas_eval.VazhiRagasEmbeddings(embed_model=fake_model)

    assert await emb.aembed_text("hello") == [5.0]
    assert await emb.aembed_texts(["hi", "world"]) == [[2.0], [5.0]]
    assert await emb.aembed_texts([]) == []


@pytest.mark.asyncio
async def test_score_with_ragas_returns_all_four_metrics_and_guards_failures():
    fake_faith = SimpleNamespace(ascore=AsyncMock(return_value=MetricResult(value=0.9)))
    fake_rel = SimpleNamespace(ascore=AsyncMock(return_value=MetricResult(value=float("nan"))))
    fake_prec = SimpleNamespace(ascore=AsyncMock(side_effect=RuntimeError("llm timeout")))
    fake_rec = SimpleNamespace(ascore=AsyncMock(return_value=MetricResult(value=0.75)))

    with (
        patch.object(ragas_eval, "Faithfulness", return_value=fake_faith),
        patch.object(ragas_eval, "AnswerRelevancy", return_value=fake_rel),
        patch.object(ragas_eval, "ContextPrecisionWithReference", return_value=fake_prec),
        patch.object(ragas_eval, "ContextRecall", return_value=fake_rec),
    ):
        scores = await ragas_eval.score_with_ragas(
            question="What is Vazhi?",
            answer="Vazhi is an agentic knowledge platform.",
            contexts=["Vazhi is a self-hosted agentic knowledge platform."],
            reference="Vazhi is a self-hosted agentic knowledge platform.",
            llm=object(),
            embeddings=MagicMock(),
        )

    assert set(scores.keys()) == set(ragas_eval.RAGAS_METRIC_KEYS)
    assert scores["ragas_faithfulness"] == pytest.approx(0.9)
    assert scores["ragas_answer_relevancy"] is None
    assert scores["ragas_context_precision"] is None
    assert scores["ragas_context_recall"] == pytest.approx(0.75)

    fake_faith.ascore.assert_awaited_once_with(
        user_input="What is Vazhi?",
        response="Vazhi is an agentic knowledge platform.",
        retrieved_contexts=["Vazhi is a self-hosted agentic knowledge platform."],
    )
    fake_rel.ascore.assert_awaited_once_with(
        user_input="What is Vazhi?",
        response="Vazhi is an agentic knowledge platform.",
    )
    fake_prec.ascore.assert_awaited_once_with(
        user_input="What is Vazhi?",
        reference="Vazhi is a self-hosted agentic knowledge platform.",
        retrieved_contexts=["Vazhi is a self-hosted agentic knowledge platform."],
    )
    fake_rec.ascore.assert_awaited_once_with(
        user_input="What is Vazhi?",
        retrieved_contexts=["Vazhi is a self-hosted agentic knowledge platform."],
        reference="Vazhi is a self-hosted agentic knowledge platform.",
    )


@pytest.mark.asyncio
async def test_evaluate_question_respects_use_ragas_toggle():
    chunks = [{"chunk_id": "c1", "content": "Paris is the capital of France."}]
    isolated_mock = AsyncMock(
        return_value={
            "ragas_faithfulness": 1.0,
            "ragas_answer_relevancy": 0.8,
            "ragas_context_precision": 1.0,
            "ragas_context_recall": 1.0,
        }
    )

    with (
        patch.object(evaluator, "query_knowledge_base", AsyncMock(return_value=chunks)),
        patch.object(evaluator, "_generate_answer", AsyncMock(return_value="Paris.")),
        patch.object(evaluator, "judge_correctness", AsyncMock(return_value={"score": 1.0, "reasoning": "ok"})),
        patch.object(evaluator.settings, "ragas_subprocess_isolation", True),
        patch.object(evaluator, "_score_with_ragas_isolated", isolated_mock),
    ):
        with_ragas = await evaluator.evaluate_question(
            uid="u1",
            kb_id="kb1",
            query="Capital of France?",
            gold_answer="Paris",
            gold_chunk_ids=["c1"],
            use_ragas=True,
        )
        assert with_ragas["metrics"]["ragas_faithfulness"] == 1.0
        isolated_mock.assert_awaited_once()

        isolated_mock.reset_mock()
        without_ragas = await evaluator.evaluate_question(
            uid="u1",
            kb_id="kb1",
            query="Capital of France?",
            gold_answer="Paris",
            gold_chunk_ids=["c1"],
            use_ragas=False,
        )
        assert "ragas_faithfulness" not in without_ragas["metrics"]
        isolated_mock.assert_not_awaited()


@pytest.mark.asyncio
async def test_evaluate_question_in_process_lazy_fallback():
    chunks = [{"chunk_id": "c1", "content": "Paris is the capital of France."}]
    ragas_mock = AsyncMock(
        return_value={
            "ragas_faithfulness": 0.9,
            "ragas_answer_relevancy": 0.8,
            "ragas_context_precision": 1.0,
            "ragas_context_recall": 1.0,
        }
    )

    with (
        patch.object(evaluator, "query_knowledge_base", AsyncMock(return_value=chunks)),
        patch.object(evaluator, "_generate_answer", AsyncMock(return_value="Paris.")),
        patch.object(evaluator, "judge_correctness", AsyncMock(return_value={"score": 1.0, "reasoning": "ok"})),
        patch.object(evaluator.settings, "ragas_subprocess_isolation", False),
        patch("vazhi.knowledge.eval.ragas_eval.score_with_ragas", ragas_mock),
    ):
        res = await evaluator.evaluate_question(
            uid="u1",
            kb_id="kb1",
            query="Capital of France?",
            gold_answer="Paris",
            gold_chunk_ids=["c1"],
            use_ragas=True,
        )
        assert res["metrics"]["ragas_faithfulness"] == 0.9
        ragas_mock.assert_awaited_once()


def test_pdf_parser_does_not_eagerly_import_fitz():
    import importlib
    import sys

    sys.modules.pop("fitz", None)
    sys.modules.pop("vazhi.knowledge.parsers.pdf", None)
    importlib.import_module("vazhi.knowledge.parsers.pdf")
    assert "fitz" not in sys.modules
