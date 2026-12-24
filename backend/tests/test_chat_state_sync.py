from __future__ import annotations

from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from langchain_core.messages import AIMessage

from vazhi.config import settings
from vazhi.knowledge.graphs import service as graph_service
from vazhi.services.chat_history_service import get_thread_history_view
from vazhi.services.run_worker import _extract_final_ai_text


def test_graph_extraction_concurrency_defaults_to_one():
    assert settings.graph_extraction_concurrency == 1
    assert graph_service.GRAPH_EXTRACTION_CONCURRENCY == 1


def test_extract_final_ai_text_handles_string_and_blocks():
    assert _extract_final_ai_text([AIMessage(content="Hello world")]) == "Hello world"
    assert (
        _extract_final_ai_text([AIMessage(content=[{"type": "text", "text": "Part 1 "}, {"type": "text", "text": "Part 2"}])])
        == "Part 1 Part 2"
    )
    assert _extract_final_ai_text([]) == ""


@pytest.mark.asyncio
async def test_thread_history_view_exposes_active_and_latest_run():
    conv = SimpleNamespace(id=1, thread_id="t-1", uid="user-1")
    user_msg = SimpleNamespace(
        id=10,
        role="user",
        run_id="run-active",
        feedbacks=[],
        to_dict=lambda: {"id": 10, "role": "user", "content": "Hi", "run_id": "run-active", "metadata": {}},
    )
    active_run = SimpleNamespace(
        id="run-active",
        status="running",
        started_at=datetime(2026, 12, 24, 6, 0, 0),
        finished_at=None,
        to_dict=lambda: {
            "id": "run-active",
            "status": "running",
            "request_id": "req-1",
            "started_at": "2026-12-24T06:00:00",
            "finished_at": None,
            "error_message": None,
            "output_message_id": None,
        },
    )
    older_failed_run = SimpleNamespace(
        id="run-old",
        status="failed",
        started_at=datetime(2026, 12, 24, 5, 0, 0),
        finished_at=datetime(2026, 12, 24, 5, 1, 0),
        to_dict=lambda: {
            "id": "run-old",
            "status": "failed",
            "request_id": "req-0",
            "started_at": "2026-12-24T05:00:00",
            "finished_at": "2026-12-24T05:01:00",
            "error_message": "boom",
            "output_message_id": None,
        },
    )

    conv_res = MagicMock()
    conv_res.scalar_one_or_none.return_value = conv

    msg_res = MagicMock()
    msg_res.scalars.return_value.all.return_value = [user_msg]

    runs_res = MagicMock()
    runs_res.scalars.return_value.all.return_value = [active_run, older_failed_run]

    db = AsyncMock()
    db.execute = AsyncMock(side_effect=[conv_res, msg_res, runs_res])

    view = await get_thread_history_view(thread_id="t-1", current_uid="user-1", db=db)

    assert len(view["history"]) == 1
    assert view["history"][0]["type"] == "human"
    assert view["active_run"]["id"] == "run-active"
    assert view["active_run"]["status"] == "running"
    assert view["latest_run"]["id"] == "run-active"
