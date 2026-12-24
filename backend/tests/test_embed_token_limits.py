from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest

from vazhi.knowledge import milvus_store
from vazhi.models.embed import EmbeddingError, OtherEmbedding, _is_too_large_error


def test_is_too_large_error_matches_llama_cpp_and_hosted_messages():
    assert _is_too_large_error(400, "input (829 tokens) is too large to process. increase the physical batch size")
    assert _is_too_large_error(500, "input (681 tokens) is too large to process. increase the physical batch size")
    assert _is_too_large_error(400, "This model's maximum context length is 8192 tokens")
    assert _is_too_large_error(413, "Request payload exceeds the maximum input length")
    assert not _is_too_large_error(401, "Invalid API key")
    assert not _is_too_large_error(400, "Invalid JSON syntax")


def test_other_embedding_batches_and_preserves_index_order():
    embedder = OtherEmbedding(
        model="all-minilm",
        base_url="http://llama-embed:8080/v1/embeddings",
        api_key="local",
        dimension=2,
        max_tokens=256,
        batch_size=2,
    )

    resp1 = MagicMock(status_code=200)
    resp1.json.return_value = {"data": [{"index": 1, "embedding": [1.0, 1.0]}, {"index": 0, "embedding": [0.0, 0.0]}]}
    resp2 = MagicMock(status_code=200)
    resp2.json.return_value = {"data": [{"index": 0, "embedding": [2.0, 2.0]}]}

    with patch("vazhi.models.embed.requests.post", side_effect=[resp1, resp2]) as mock_post:
        vectors = embedder.encode(["a", "b", "c"])

    assert vectors == [[0.0, 0.0], [1.0, 1.0], [2.0, 2.0]]
    assert mock_post.call_count == 2


def test_other_embedding_wraps_llama_cpp_400_in_typed_embedding_error():
    embedder = OtherEmbedding(
        model="all-minilm",
        base_url="http://llama-embed:8080/v1/embeddings",
        api_key="local",
        dimension=384,
    )
    resp = MagicMock(status_code=400)
    resp.json.return_value = {
        "error": {
            "code": 400,
            "message": "input (829 tokens) is too large to process. increase the physical batch size (current batch size: 512)",
        }
    }
    resp.text = ""

    with patch("vazhi.models.embed.requests.post", return_value=resp):
        with pytest.raises(EmbeddingError) as exc_info:
            embedder.encode(["huge table chunk"])

    assert exc_info.value.status_code == 400
    assert exc_info.value.is_input_too_large is True
    assert "829 tokens" in str(exc_info.value)


def test_split_text_to_fit_preserves_all_content_without_truncation():
    paragraphs = [f"Paragraph {i}: revenue={i * 1234.56} margin={i}%." for i in range(40)]
    full_text = "\n\n".join(paragraphs)

    pieces = milvus_store._split_text_to_fit(full_text, max_chars=250)
    assert len(pieces) > 1
    assert all(len(p) <= 250 for p in pieces)
    joined = "\n\n".join(pieces)
    # Every paragraph — including the very last one — must survive intact.
    assert "Paragraph 0:" in joined
    assert "Paragraph 39:" in joined
    assert "margin=39%." in joined


def test_adaptive_encode_splits_dense_oversized_chunk_instead_of_failing():
    # Simulates a dense numeric table that slips under char budget but overflows BERT tokens.
    dense_chunk = " ".join(f"1234.{i}" for i in range(120))
    normal_chunk = "Short intro paragraph."
    records = [
        {"id": "d1_chunk_0", "chunk_id": "d1_chunk_0", "chunk_index": 0, "content": normal_chunk},
        {"id": "d1_chunk_1", "chunk_id": "d1_chunk_1", "chunk_index": 1, "content": dense_chunk},
    ]

    class FakeEmbedder:
        def encode(self, items: list[str]) -> list[list[float]]:
            for item in items:
                if len(item) > 300:
                    raise EmbeddingError(
                        "input (829 tokens) is too large to process. increase the physical batch size",
                        status_code=400,
                        is_input_too_large=True,
                    )
            return [[float(len(item)), 1.0] for item in items]

    out_records, out_vectors = milvus_store._encode_records_adaptive(FakeEmbedder(), records)
    reindexed = milvus_store._reindex_records(out_records, "d1")

    assert len(reindexed) == len(out_vectors)
    assert len(reindexed) > 2
    assert [r["chunk_index"] for r in reindexed] == list(range(len(reindexed)))
    assert reindexed[0]["content"] == normal_chunk
    # First and last numeric entries from the dense table must still be embedded.
    combined = " ".join(r["content"] for r in reindexed)
    assert "1234.0" in combined
    assert "1234.119" in combined


@pytest.mark.asyncio
async def test_embedding_error_handler_maps_status_codes():
    from server.main import embedding_error_handler

    res_422 = await embedding_error_handler(None, EmbeddingError("too large", status_code=400, is_input_too_large=True))
    assert res_422.status_code == 422
    assert b"too large" in res_422.body

    res_502 = await embedding_error_handler(
        None, EmbeddingError("connection refused", status_code=None, is_input_too_large=False)
    )
    assert res_502.status_code == 502
