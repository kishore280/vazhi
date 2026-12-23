import math

from vazhi.knowledge.eval.metrics import (
    calculate_overall_score,
    calculate_retrieval_metrics,
    f1_score_at_k,
    mrr,
    ndcg_at_k,
    precision_at_k,
    recall_at_k,
)


def test_precision_recall_f1_basic():
    retrieved = ["a", "b", "c", "d"]
    relevant = ["b", "d", "e"]

    assert precision_at_k(retrieved, relevant, 0) == 0.0
    assert precision_at_k(retrieved, relevant, 2) == 0.5
    assert recall_at_k(retrieved, relevant, 2) == 1 / 3
    assert recall_at_k(retrieved, [], 5) == 0.0
    assert math.isclose(f1_score_at_k(retrieved, relevant, 2), 0.4)
    assert f1_score_at_k(["x", "y"], relevant, 2) == 0.0


def test_mrr():
    assert mrr(["a", "b", "c"], ["b", "c"]) == 0.5
    assert mrr(["a", "b", "c"], ["a"]) == 1.0
    assert mrr(["a", "b", "c"], ["z"]) == 0.0
    assert mrr([], ["a"]) == 0.0
    assert mrr(["a"], []) == 0.0


def test_ndcg_at_k():
    assert math.isclose(ndcg_at_k(["a", "b"], ["a", "b"], 2), 1.0)
    # Single hit at rank 2: DCG = 1/log2(3), IDCG = 1/log2(2) = 1.0
    assert math.isclose(ndcg_at_k(["x", "a"], ["a"], 2), 1.0 / math.log2(3))
    # Duplicate relevant ID should only be counted once
    assert math.isclose(ndcg_at_k(["a", "a"], ["a", "b"], 2), 1.0 / (1.0 + 1.0 / math.log2(3)))
    assert ndcg_at_k(["x"], ["a"], 0) == 0.0
    assert ndcg_at_k(["x"], [], 5) == 0.0


def test_calculate_retrieval_metrics_includes_mrr_and_ndcg():
    metrics = calculate_retrieval_metrics(["c1", "c2", "c3"], ["c2"], k_values=[1, 3])
    assert metrics["mrr"] == 0.5
    assert metrics["recall@1"] == 0.0
    assert metrics["recall@3"] == 1.0
    assert metrics["ndcg@1"] == 0.0
    assert math.isclose(metrics["ndcg@3"], 1.0 / math.log2(3))


def test_calculate_overall_score_prefers_judge():
    items = [
        {"judge_score": 1.0, "recall@10": 0.2},
        {"judge_score": 0.0, "recall@10": 1.0},
    ]
    assert calculate_overall_score(items) == 0.5

    retrieval_only = [{"recall@10": 0.4}, {"recall@10": 0.8}]
    assert math.isclose(calculate_overall_score(retrieval_only), 0.6)
    assert calculate_overall_score([]) == 0.0
