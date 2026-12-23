from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Any

from langchain.agents.middleware import AgentMiddleware
from langchain_core.messages import ToolMessage
from langgraph.errors import GraphBubbleUp

logger = logging.getLogger(__name__)


class ToolErrorGuardMiddleware(AgentMiddleware):
    """Catch ordinary tool exceptions and return structured errors to the model,
    while preserving cancellations and LangGraph HITL interrupts."""

    async def awrap_tool_call(
        self,
        request: Any,
        handler: Callable[[Any], Awaitable[Any]],
    ) -> Any:
        tool_call = getattr(request, "tool_call", None) or {}
        tool_name = tool_call.get("name", "tool") if isinstance(tool_call, dict) else getattr(tool_call, "name", "tool")
        tool_call_id = (
            tool_call.get("id", "") if isinstance(tool_call, dict) else getattr(tool_call, "id", "")
        )
        try:
            return await handler(request)
        except (asyncio.CancelledError, KeyboardInterrupt, GraphBubbleUp):
            raise
        except Exception as exc:  # noqa: BLE001
            logger.warning(f"Tool '{tool_name}' failed: {type(exc).__name__}: {exc}")
            return ToolMessage(
                content=f"Error executing tool '{tool_name}': {type(exc).__name__}: {exc}",
                tool_call_id=tool_call_id or "error",
                name=tool_name,
                status="error",
            )
