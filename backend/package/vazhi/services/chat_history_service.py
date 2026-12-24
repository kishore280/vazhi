from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from vazhi.storage.postgres.models import AGENT_RUN_TERMINAL_STATUSES, AgentRun, Conversation, Message

_ROLE_TO_TYPE = {"user": "human", "assistant": "ai", "system": "system"}


async def get_thread_history_view(*, thread_id: str, current_uid: str, db: AsyncSession) -> dict:
    result = await db.execute(select(Conversation).where(Conversation.thread_id == thread_id))
    conversation = result.scalar_one_or_none()
    if conversation is None or conversation.uid != str(current_uid):
        raise HTTPException(status_code=404, detail="Conversation thread not found")

    messages_result = await db.execute(
        select(Message)
        .options(selectinload(Message.attachments), selectinload(Message.feedbacks))
        .where(Message.conversation_id == conversation.id)
        .order_by(Message.created_at.asc(), Message.id.asc())
    )
    messages = list(messages_result.scalars().all())

    runs_result = await db.execute(
        select(AgentRun)
        .where(AgentRun.conversation_id == conversation.id, AgentRun.parent_run_id.is_(None))
        .order_by(AgentRun.created_at.desc())
    )
    runs = list(runs_result.scalars().all())
    run_timing: dict[str, AgentRun] = {run.id: run for run in runs}
    active_run = next((r for r in runs if r.status not in AGENT_RUN_TERMINAL_STATUSES), None)
    latest_run = runs[0] if runs else None

    history = []
    for message in messages:
        item = message.to_dict()
        item["type"] = _ROLE_TO_TYPE.get(message.role, message.role)
        run = run_timing.get(message.run_id) if message.run_id else None
        item["run_started_at"] = run.to_dict()["started_at"] if run else None
        item["run_finished_at"] = run.to_dict()["finished_at"] if run else None
        user_feedback = next(
            (fb for fb in sorted(message.feedbacks, key=lambda f: f.created_at, reverse=True) if fb.uid == str(current_uid)),
            None,
        )
        item["feedback"] = user_feedback.rating if user_feedback else None
        history.append(item)

    return {
        "history": history,
        "active_run": active_run.to_dict() if active_run else None,
        "latest_run": latest_run.to_dict() if latest_run else None,
    }
