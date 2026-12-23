from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException
from vazhi.agents.toolkits import graph_tools


class _FakeSessionCtx:
    def __init__(self, db):
        self._db = db

    async def __aenter__(self):
        return self._db

    async def __aexit__(self, *_args):
        return None


def _fake_manager(db):
    mgr = MagicMock()
    mgr.get_session.return_value = _FakeSessionCtx(db)
    return mgr


async def test_query_graph_denies_other_users_kb():
    fake_db = MagicMock()
    runtime = SimpleNamespace(context=SimpleNamespace(uid="user-a"))
    other_kb = SimpleNamespace(kb_id="kb-1", created_by="user-b")

    with (
        patch.object(graph_tools, "get_postgres_manager", return_value=_fake_manager(fake_db)),
        patch.object(graph_tools.KnowledgeBaseRepository, "get_by_kb_id", AsyncMock(return_value=other_kb)),
        patch.object(graph_tools, "ppr_query_graph", AsyncMock()) as mock_ppr,
    ):
        text, artifact = await graph_tools.query_graph.coroutine(
            kb_id="kb-1", query_text="secret", runtime=runtime
        )

    assert "access denied" in text.lower()
    assert artifact == {"sources": []}
    mock_ppr.assert_not_called()


async def test_stream_run_events_denies_other_users_run():
    from server.routers import agent_router

    fake_db = MagicMock()
    other_run = SimpleNamespace(id="run-1", uid="user-b")

    with (
        patch.object(agent_router, "get_postgres_manager", return_value=_fake_manager(fake_db)),
        patch.object(agent_router.AgentRunRepository, "get_run", AsyncMock(return_value=other_run)),
    ):
        with pytest.raises(HTTPException) as exc:
            await agent_router.stream_run_events(run_id="run-1", uid="user-a")
    assert exc.value.status_code == 404


async def test_upload_attachment_denies_other_users_conversation():
    from server.routers import attachment_router

    fake_db = MagicMock()
    fake_db.get = AsyncMock(return_value=SimpleNamespace(id=10, uid="user-b"))
    fake_msg = SimpleNamespace(id=99, conversation_id=10)
    fake_file = MagicMock()
    fake_file.read = AsyncMock(return_value=b"hello")

    with (
        patch.object(attachment_router, "get_postgres_manager", return_value=_fake_manager(fake_db)),
        patch.object(attachment_router.MessageRepository, "get", AsyncMock(return_value=fake_msg)),
        patch.object(attachment_router, "upload_attachment") as mock_upload,
    ):
        with pytest.raises(HTTPException) as exc:
            await attachment_router.upload_message_attachment(message_id=99, file=fake_file, uid="user-a")

    assert exc.value.status_code == 404
    mock_upload.assert_not_called()
