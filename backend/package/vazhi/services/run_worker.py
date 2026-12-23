from __future__ import annotations

import asyncio
import json
import logging
import socket
import time
import uuid
from datetime import timedelta
from typing import Any

from arq.worker import RetryJob
from langchain.agents import create_agent
from langchain.agents.middleware import AgentMiddleware
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.runnables import RunnableConfig
from sqlalchemy.exc import OperationalError

from vazhi.agents.context import VazhiContext
from vazhi.agents.mcp.service import get_tools_from_all_servers
from vazhi.agents.middlewares.steer import SteerMiddleware
from vazhi.agents.middlewares.subagent_task import create_subagent_task_middleware
from vazhi.agents.middlewares.token_usage import TokenUsageMiddleware
from vazhi.agents.middlewares.tool_error_guard import ToolErrorGuardMiddleware
from vazhi.agents.state import VazhiAgentState
from vazhi.agents.toolkits.graph_tools import query_graph
from vazhi.agents.toolkits.kb_tools import list_kbs, query_kb
from vazhi.models.chat import get_chat_model
from vazhi.repositories.agent_run_repository import (
    AgentRunAttemptRepository,
    AgentRunRepository,
)
from vazhi.repositories.conversation_repository import MessageRepository
from vazhi.services.langfuse_service import build_run_context, flush_langfuse
from vazhi.storage.postgres.manager import get_postgres_manager
from vazhi.storage.postgres.models import utc_now_naive
from vazhi.storage.redis import get_async_redis, run_cancel_key, run_event_stream_key

logger = logging.getLogger(__name__)

WORKER_ID = f"{socket.gethostname()}:{uuid.uuid4().hex[:8]}"


class RetryableRunError(RetryJob):
    """Raising this tells ARQ to requeue the job as a new attempt, instead
    of treating the run as failed."""


def _job_try(ctx: dict) -> int:
    try:
        return int(ctx.get("job_try") or 1)
    except (TypeError, ValueError):
        return 1


def _is_last_try(ctx: dict) -> bool:
    from vazhi.config import settings

    return _job_try(ctx) >= max(1, settings.run_max_retries)


def _is_retryable_exception(exc: Exception) -> bool:
    return isinstance(exc, RetryableRunError | OperationalError | ConnectionError | TimeoutError | asyncio.TimeoutError)


def _owner_token(job_try: int) -> str:
    return f"{WORKER_ID}:{job_try}:{uuid.uuid4().hex}"


async def _publish_event(run_id: str, event_type: str, payload: dict) -> None:
    redis = get_async_redis()
    await redis.xadd(run_event_stream_key(run_id), {"data": json.dumps({"event": event_type, **payload})})


async def _is_cancel_requested(run_id: str) -> bool:
    redis = get_async_redis()
    return bool(await redis.get(run_cancel_key(run_id)))


async def _cancel_active_children(run_id: str) -> None:
    manager = get_postgres_manager()
    cancelled: list[str] = []
    async with manager.get_session() as db:
        repo = AgentRunRepository(db)
        children = await repo.get_children(run_id)
        for child in children:
            if await repo.request_cancel(child.id):
                cancelled.append(child.id)
        await db.commit()
    for child_id in cancelled:
        redis = get_async_redis()
        await redis.set(run_cancel_key(child_id), "1", ex=3600)
        await _cancel_active_children(child_id)  # cascade through the whole execution tree


async def _heartbeat_loop(run_id: str, owner_token: str, ttl_seconds: int, stop: asyncio.Event) -> None:
    manager = get_postgres_manager()
    interval = max(5, ttl_seconds // 3)
    while not stop.is_set():
        try:
            await asyncio.wait_for(stop.wait(), timeout=interval)
        except TimeoutError:
            pass
        if stop.is_set():
            return
        async with manager.get_session() as db:
            lease_expires_at = utc_now_naive() + timedelta(seconds=ttl_seconds)
            renewed = await AgentRunRepository(db).renew_lease(
                run_id, worker_id=owner_token, lease_expires_at=lease_expires_at
            )
            if renewed:
                await AgentRunAttemptRepository(db).renew(
                    run_id, worker_id=owner_token, lease_expires_at=lease_expires_at
                )
            await db.commit()
            if not renewed:
                logger.warning(f"Heartbeat failed to renew lease for run {run_id} — ownership likely lost")
                return


def _extract_final_ai_text(messages: list) -> str:
    for message in reversed(messages):
        if not isinstance(message, AIMessage):
            continue
        content = message.content
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            return "".join(block.get("text", "") for block in content if isinstance(block, dict))
        return ""
    return ""


async def execute_agent_run(ctx: dict, run_id: str) -> None:
    from vazhi.config import settings

    job_try = _job_try(ctx)
    owner_token = _owner_token(job_try)
    manager = get_postgres_manager()

    lease_expires_at = utc_now_naive() + timedelta(seconds=settings.run_lease_ttl_seconds)
    async with manager.get_session() as db:
        acquired = await AgentRunRepository(db).mark_running(run_id, worker_id=owner_token, lease_expires_at=lease_expires_at)
        if acquired:
            await AgentRunAttemptRepository(db).open_attempt(run_id, worker_id=owner_token, lease_expires_at=lease_expires_at)
        await db.commit()
    if not acquired:
        logger.info(f"Run {run_id} could not be acquired (already running/terminal) — skipping")
        return

    stop_heartbeat = asyncio.Event()
    heartbeat_task = asyncio.create_task(
        _heartbeat_loop(run_id, owner_token, settings.run_lease_ttl_seconds, stop_heartbeat)
    )

    status = "failed"
    error_message: str | None = None
    output_text = ""
    output_message_id: int | None = None
    token_usage: dict | None = None
    trace_id: str | None = None
    try:
        async with manager.get_session() as db:
            run = await AgentRunRepository(db).get_run(run_id)
            input_message = (
                await MessageRepository(db).get(run.input_message_id)
                if run and run.input_message_id is not None
                else None
            )
        if run is None or input_message is None:
            raise RuntimeError(f"Run {run_id} or its input message is missing")

        checkpointer = await manager.setup_langgraph_checkpointer()
        context = VazhiContext(
            run_id=run.id,
            thread_id=run.conversation_thread_id,
            uid=run.uid,
            request_id=run.request_id,
            worker_id=owner_token,
        )
        middleware: list[AgentMiddleware[Any, Any, Any]] = [ToolErrorGuardMiddleware(), SteerMiddleware()]
        subagent_middleware = await create_subagent_task_middleware(context)
        if subagent_middleware is not None:
            middleware.append(subagent_middleware)
        middleware.append(TokenUsageMiddleware())
        tools: list[Any] = [list_kbs, query_kb, query_graph]
        if settings.vazhi_mcp_servers.strip():
            mcp_tools = await get_tools_from_all_servers()
            if mcp_tools:
                tools.extend(mcp_tools)
                logger.info(f"Loaded {len(mcp_tools)} MCP tools for run {run_id}")

        agent = create_agent(
            model=get_chat_model(),
            system_prompt=(
                "You can search the user's knowledge bases with query_kb and query_graph. "
                "Call list_kbs first if you don't already know a kb_id. "
                "When answering from retrieved documents, cite source filenames clearly."
            ),
            tools=tools,
            middleware=middleware,
            context_schema=VazhiContext,
            state_schema=VazhiAgentState,
            checkpointer=checkpointer,
        )
        config: RunnableConfig = {"configurable": {"thread_id": run.conversation_thread_id}}

        trace_context = build_run_context(
            user_id=run.uid,
            thread_id=run.conversation_thread_id,
            agent_id="vazhi-demo",
            request_id=run.request_id,
            operation="agent_run",
        )
        if trace_context.callbacks:
            config["callbacks"] = list(trace_context.callbacks)
        if trace_context.metadata:
            config["metadata"] = dict(trace_context.metadata)
        if trace_context.tags:
            config["tags"] = list(trace_context.tags)
        trace_id = trace_context.trace_id

        run_started = time.monotonic()
        tool_steps: list[dict[str, Any]] = []
        collected_sources: list[dict[str, Any]] = []
        seen_source_keys: set[tuple[str, str]] = set()
        async for mode, chunk in agent.astream(
            {"messages": [{"role": "user", "content": input_message.content}]},
            config=config,
            context=context,
            stream_mode=["updates", "messages"],
        ):
            if await _is_cancel_requested(run_id):
                status = "cancelled"
                break

            if mode == "messages":
                message_chunk, _metadata = chunk
                delta = getattr(message_chunk, "content", "") or ""
                if delta and not isinstance(message_chunk, ToolMessage):
                    await _publish_event(run_id, "message-delta", {"content": delta})
                continue

            if not isinstance(chunk, dict):
                continue
            for node_output in chunk.values():
                if not isinstance(node_output, dict):
                    continue
                node_token_usage = node_output.get("token_usage")
                run_usage = node_token_usage.get("run") if isinstance(node_token_usage, dict) else None
                if isinstance(run_usage, dict):
                    token_usage = run_usage

                for msg in node_output.get("messages") or []:
                    if isinstance(msg, AIMessage) and getattr(msg, "tool_calls", None):
                        for tc in msg.tool_calls:
                            step = {
                                "type": "tool_call",
                                "id": tc.get("id") or uuid.uuid4().hex[:8],
                                "name": tc.get("name", "tool"),
                                "args": tc.get("args", {}),
                                "status": "running",
                            }
                            tool_steps.append(step)
                            await _publish_event(run_id, "tool-call", step)
                    elif isinstance(msg, ToolMessage):
                        preview = str(msg.content or "")[:600]
                        matched = next(
                            (s for s in reversed(tool_steps) if s.get("id") == getattr(msg, "tool_call_id", None)),
                            None,
                        )
                        is_error = getattr(msg, "status", None) == "error"
                        if matched is not None:
                            matched["status"] = "error" if is_error else "done"
                            matched["preview"] = preview
                        artifact = getattr(msg, "artifact", None)
                        step_sources: list[dict[str, Any]] = []
                        if not is_error and isinstance(artifact, dict) and isinstance(artifact.get("sources"), list):
                            for src in artifact["sources"]:
                                if not isinstance(src, dict) or not src.get("chunk_id"):
                                    continue
                                key = (str(src.get("kb_id") or ""), str(src["chunk_id"]))
                                step_sources.append(src)
                                if key not in seen_source_keys:
                                    seen_source_keys.add(key)
                                    collected_sources.append(src)
                        event_payload: dict[str, Any] = {
                            "id": getattr(msg, "tool_call_id", None) or "",
                            "name": getattr(msg, "name", None) or "tool",
                            "status": "error" if is_error else "done",
                            "preview": preview,
                        }
                        if step_sources:
                            event_payload["sources"] = step_sources
                        await _publish_event(run_id, "tool-result", event_payload)
        else:
            status = "completed"

        duration_ms = int((time.monotonic() - run_started) * 1000)

        if status == "completed":
            final_state = await agent.aget_state(config)
            output_text = _extract_final_ai_text(final_state.values.get("messages", []))

        if status == "completed" and output_text:
            extra_metadata: dict[str, Any] = {"duration_ms": duration_ms}
            if trace_id:
                extra_metadata["langfuse_trace_id"] = trace_id
            if tool_steps:
                extra_metadata["steps"] = tool_steps
            if collected_sources:
                extra_metadata["sources"] = collected_sources
            total_tokens = (token_usage or {}).get("total", {}).get("total_tokens")
            if isinstance(total_tokens, int):
                extra_metadata["total_tokens"] = total_tokens
            async with manager.get_session() as db:
                output_message = await MessageRepository(db).create(
                    conversation_id=input_message.conversation_id,
                    role="assistant",
                    content=output_text,
                    extra_metadata=extra_metadata,
                )
                output_message.run_id = run.id
                output_message_id = output_message.id
                await db.commit()

    except Exception as e:  # noqa: BLE001
        if _is_retryable_exception(e) and not _is_last_try(ctx):
            logger.warning(f"Run {run_id} retryable failure (try={job_try}): {e}")
            async with manager.get_session() as db:
                released = await AgentRunRepository(db).release_lease_for_retry(run_id, worker_id=owner_token)
                if released:
                    await AgentRunAttemptRepository(db).close(
                        run_id, worker_id=owner_token, outcome="retry_released", error_message=str(e)
                    )
                await db.commit()
            stop_heartbeat.set()
            await heartbeat_task
            raise RetryableRunError from e
        status = "failed"
        error_message = str(e)
        logger.exception(f"Run {run_id} failed: {e}")

    stop_heartbeat.set()
    await heartbeat_task
    await asyncio.to_thread(flush_langfuse)

    async with manager.get_session() as db:
        finalized = await AgentRunRepository(db).mark_terminal(
            run_id,
            status=status,
            worker_id=owner_token,
            error_message=error_message,
            output_message_id=output_message_id,
            token_usage=token_usage,
        )
        if finalized:
            await AgentRunAttemptRepository(db).close(
                run_id, worker_id=owner_token, outcome=status, error_message=error_message
            )
        await db.commit()

    if finalized:
        total_tokens = (token_usage or {}).get("total", {}).get("total_tokens")
        await _publish_event(
            run_id,
            "run-finished",
            {
                "status": status,
                "message_id": output_message_id,
                "total_tokens": total_tokens if isinstance(total_tokens, int) else None,
                "sources": collected_sources if status == "completed" else [],
            },
        )
        await _cancel_active_children(run_id)
        logger.info(f"Run {run_id} finished with status={status}")


async def reconcile_expired_run_leases() -> list[str]:
    """Periodic sweep: a run whose lease expired without a heartbeat means
    its worker died mid-execution. Fail it — this failure only proves
    ownership was lost, not that side effects didn't happen, so callers
    must treat re-runs as at-least-once, not exactly-once."""
    manager = get_postgres_manager()
    reconciled = []
    async with manager.get_session() as db:
        repo = AgentRunRepository(db)
        for run in await repo.find_expired_leases():
            await repo.mark_terminal(
                run.id,
                status="failed",
                error_type="worker_lease_expired",
                error_message="Worker lease expired without heartbeat",
            )
            await AgentRunAttemptRepository(db).close_expired(run.id)
            reconciled.append(run.id)
        await db.commit()
    return reconciled
