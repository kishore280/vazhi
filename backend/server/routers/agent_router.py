from __future__ import annotations

import json
import uuid

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from vazhi.config import settings
from vazhi.repositories.agent_run_repository import AgentRunRepository
from vazhi.services import agent_queue_service
from vazhi.storage.postgres.manager import get_postgres_manager
from vazhi.storage.postgres.models import AGENT_RUN_TERMINAL_STATUSES
from vazhi.storage.redis import get_async_redis, run_event_stream_key

from server.auth import require_uid
from server.rate_limit import enforce_rate_limit, get_client_ip
from server.sse_utils import (
    SSE_HEARTBEAT_SECONDS,
    SSE_MAX_CONNECTION_MINUTES,
    SSE_POLL_INTERVAL_SECONDS,
    format_heartbeat,
    format_sse,
)

router = APIRouter(prefix="/api/agent", tags=["agent"])

DEFAULT_AGENT_SLUG = "vazhi_demo"

class CreateRunRequest(BaseModel):
    thread_id:str
    content : str
    queue_policy: str = "enqueue"  #specify panlana queue deefault ah irkatummm
    tool_approval_mode: str | None = None
    kb_ids: list[str] | None = None

@router.post("/runs")
async def create_run(request: CreateRunRequest, http_request: Request, uid:str = Depends(require_uid)):
    enforce_rate_limit(
        "chat",
        f"{uid}:{get_client_ip(http_request)}",
        limit=settings.rate_limit_chat_per_min,
        window_seconds=60,
    )
    cleaned_kb_ids = [str(k).strip() for k in (request.kb_ids or []) if str(k).strip()]
    input_metadata = {"kb_scope": cleaned_kb_ids} if cleaned_kb_ids else None
    request_id = uuid.uuid4().hex
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        try:
            intake = await agent_queue_service.intake_request(
                db=db,
                request_id=request_id,
                uid=uid,
                agent_slug=DEFAULT_AGENT_SLUG,
                thread_id=request.thread_id,
                content=request.content,
                queue_policy=request.queue_policy,
                input_metadata=input_metadata,
            )
        except ValueError as e:
            raise HTTPException(status_code=422, detail=str(e)) from e
        await db.commit()

    await agent_queue_service.finalize_intake(intake)
    return {
        "request_id": request_id,
        "status": intake.status,
        "run_id": intake.run_id,
        "queue_position": intake.queue_position,
    }


@router.get("/runs/{run_id}/events")
async def stream_run_events(
    run_id: str,
    after_seq: str = "0-0",
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    uid: str = Depends(require_uid),
):
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        run = await AgentRunRepository(db).get_run(run_id)
    if run is None or run.uid != uid:
        raise HTTPException(status_code=404, detail="Run not found")

    cursor = last_event_id or after_seq

    async def event_source():
        redis = get_async_redis()
        last_id = cursor
        elapsed = 0.0
        idle_ticks = 0
        resynced = False

        while elapsed < SSE_MAX_CONNECTION_MINUTES * 60:
            entries = await redis.xread(
                {run_event_stream_key(run_id): last_id}, block=int(SSE_POLL_INTERVAL_SECONDS * 1000), count=50
            )
            if not entries:
                elapsed += SSE_POLL_INTERVAL_SECONDS
                idle_ticks += 1
                if idle_ticks >= 2:
                    idle_ticks = 0
                    async with manager.get_session() as db:
                        current_run = await AgentRunRepository(db).get_run(run_id)
                    if current_run is not None and current_run.status in AGENT_RUN_TERMINAL_STATUSES:
                        if not resynced:
                            oldest = await redis.xrange(run_event_stream_key(run_id), count=1)
                            if not oldest or (last_id != "0-0" and oldest[0][0] > last_id):
                                resynced = True
                                yield format_sse(
                                    {"run_id": run_id, "reason": "run_events_expired"},
                                    event="resync",
                                )
                        yield format_sse(
                            {
                                "status": current_run.status,
                                "message_id": current_run.output_message_id,
                                "error_message": current_run.error_message,
                                "total_tokens": (current_run.token_usage or {}).get("total", {}).get("total_tokens"),
                                "sources": [],
                            },
                            event="run-finished",
                        )
                        return
                if elapsed % SSE_HEARTBEAT_SECONDS < SSE_POLL_INTERVAL_SECONDS:
                    yield format_heartbeat()
                continue

            for _stream_key, messages in entries:
                for message_id, fields in messages:
                    last_id = message_id
                    payload = json.loads(fields.get("data", "{}"))
                    event_type = payload.pop("event", "message")
                    yield format_sse(payload, event=event_type, event_id=message_id)
                    if event_type == "run-finished":
                        return
            elapsed = 0.0
            idle_ticks = 0

    return StreamingResponse(
        event_source(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )


@router.post("/requests/{request_id}/steer")
async def steer_request(request_id: str, uid: str = Depends(require_uid)):
    try:
        result = await agent_queue_service.steer_queued_request(request_id=request_id, uid=uid)
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    return {"request_id": result.request_id, "status": result.status, "queue_policy": result.queue_policy}


@router.post("/requests/{request_id}/cancel")
async def cancel_request(request_id: str, uid: str = Depends(require_uid)):
    cancelled = await agent_queue_service.cancel_queued_request(request_id=request_id, uid=uid)
    if not cancelled:
        raise HTTPException(status_code=404, detail="Request not found or not cancellable")
    return {"cancelled": True}


@router.get("/runs/{run_id}")
async def get_run(run_id: str, uid: str = Depends(require_uid)):
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        run = await AgentRunRepository(db).get_run(run_id)
    if run is None or run.uid != uid:
        raise HTTPException(status_code=404, detail="Run not found")
    return {"run": run.to_dict()}


@router.get("/threads")
async def list_threads(limit: int = 40, uid: str = Depends(require_uid)):
    from vazhi.repositories.conversation_repository import ConversationRepository

    manager = get_postgres_manager()
    async with manager.get_session() as db:
        threads = await ConversationRepository(db).list_by_uid(uid=uid, limit=min(max(limit, 1), 100))
    return {"threads": threads}


@router.get("/thread/{thread_id}/history")
async def get_thread_history(thread_id: str, uid: str = Depends(require_uid)):
    from vazhi.services.chat_history_service import get_thread_history_view

    manager = get_postgres_manager()
    async with manager.get_session() as db:
        return await get_thread_history_view(thread_id=thread_id, current_uid=uid, db=db)


@router.get("/thread/{thread_id}/active_run")
async def get_thread_active_run(thread_id: str, uid: str = Depends(require_uid)):
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        run_repo = AgentRunRepository(db)
        run = await run_repo.get_active_run_by_thread_for_user(
            agent_slug=DEFAULT_AGENT_SLUG, conversation_thread_id=thread_id, uid=uid
        )
        if run is None:
            latest = await run_repo.get_latest_run(uid=uid, agent_slug=DEFAULT_AGENT_SLUG, conversation_thread_id=thread_id)
            if latest is not None and latest.status == "awaiting_approval":
                run = latest
    if run is None or (run.status in AGENT_RUN_TERMINAL_STATUSES and run.status != "awaiting_approval"):
        return {"run": None}
    return {"run": run.to_dict()}


@router.get("/stats")
async def get_usage_stats(days: int = 14, uid: str = Depends(require_uid)):
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        return await AgentRunRepository(db).get_usage_stats(uid=uid, days=days)


class MessageFeedbackRequest(BaseModel):
    rating: str
    reason: str | None = None


@router.post("/message/{message_id}/feedback")
async def submit_message_feedback(message_id: int, body: MessageFeedbackRequest, uid: str = Depends(require_uid)):
    from vazhi.services.feedback_service import submit_message_feedback_view

    manager = get_postgres_manager()
    async with manager.get_session() as db:
        return await submit_message_feedback_view(
            message_id=message_id, rating=body.rating, reason=body.reason, db=db, current_uid=uid
        )


@router.get("/message/{message_id}/feedback")
async def get_message_feedback(message_id: int, uid: str = Depends(require_uid)):
    from vazhi.services.feedback_service import get_message_feedback_view

    manager = get_postgres_manager()
    async with manager.get_session() as db:
        return await get_message_feedback_view(message_id=message_id, db=db, current_uid=uid)
