from vazhi.knowledge.chunking.ragflow_like.dispatcher import chunk_markdown
from vazhi.knowledge.chunking.ragflow_like.presets import (
    map_to_internal_parser_id,
    normalize_chunk_preset_id,
)


def test_preset_normalization_and_mapping():
    assert normalize_chunk_preset_id("general") == "general"
    assert normalize_chunk_preset_id("unknown-preset") == "general"
    assert map_to_internal_parser_id("general") == "naive"
    assert map_to_internal_parser_id("qa") == "qa"
    assert map_to_internal_parser_id("book") == "book"
    assert map_to_internal_parser_id("separator") == "separator"


def test_chunk_markdown_general_produces_indexed_records():
    text = "# Intro\n\nVazhi is an agentic RAG platform.\n\n## Details\n\nHybrid search uses Milvus and BM25."
    records = chunk_markdown(text, "doc1", "guide.md", {"chunk_preset_id": "general"})
    assert len(records) >= 1
    assert records[0]["id"] == "doc1_chunk_0"
    assert records[0]["chunk_id"] == "doc1_chunk_0"
    assert records[0]["file_id"] == "doc1"
    assert records[0]["filename"] == "guide.md"
    assert "Vazhi" in " ".join(r["content"] for r in records)


def test_chunk_markdown_qa_and_separator():
    qa_text = "Q: What is Vazhi?\nA: An agentic knowledge platform.\n\nQ: What DB?\nA: Milvus and Neo4j."
    qa_records = chunk_markdown(qa_text, "faq1", "faq.md", {"chunk_preset_id": "qa"})
    assert len(qa_records) >= 1

    sep_text = "Alpha section\n---\nBeta section\n---\nGamma section"
    sep_records = chunk_markdown(
        sep_text,
        "sep1",
        "sections.md",
        {"chunk_preset_id": "separator", "chunk_parser_config": {"separator": "---"}},
    )
    assert len(sep_records) >= 2
