"""The desktop client's MCP connection to its local weather server."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any, cast

import anyio
from anyio.abc import ObjectSendStream
from anyio.streams.memory import MemoryObjectSendStream
from mcp import ClientSession, types
from mcp.shared.memory import create_client_server_memory_streams
from mcp.shared.message import SessionMessage

from .mcp_server import create_weather_server
from .services import WeatherServices

_TOOL_TIMEOUT = 45


@dataclass
class _Call:
    """Track the MCP wire request ID needed to cancel one tool call."""

    request_id: types.RequestId | None = None


_active_call: ContextVar[_Call | None] = ContextVar("active_weather_mcp_call", default=None)


class _ToolSendStream(ObjectSendStream[SessionMessage]):
    """Remember the SDK's wire ID to correlate task cancellation with a tool request."""

    def __init__(self, stream: MemoryObjectSendStream[SessionMessage]) -> None:
        """Wrap the SDK send stream while retaining its resource lifecycle."""
        self._stream = stream

    async def send(self, item: SessionMessage) -> None:
        """Record the tool request ID before sending its protocol message."""
        request = item.message.root
        call = _active_call.get()
        if call is not None and isinstance(request, types.JSONRPCRequest) and request.method == "tools/call":
            # A blocked send can reach the peer before its sender resumes.
            call.request_id = request.id
        await self._stream.send(item)

    async def aclose(self) -> None:
        """Close the wrapped MCP send stream."""
        await self._stream.aclose()


class WeatherTools:
    """Expose discovered MCP tools and trusted desktop location selection."""

    def __init__(self, session: ClientSession, services: WeatherServices, catalog: list[types.Tool]) -> None:
        """Bind the MCP session, location services, and discovered tool catalog."""
        self._session = session
        self._services = services
        self.tools = [
            {"name": tool.name, "description": tool.description, "inputSchema": tool.inputSchema}
            for tool in catalog
        ]

    async def _cancel(self, call: _Call) -> None:
        """Send a bounded cancellation notification for the tracked tool request."""
        if call.request_id is None:
            return
        with anyio.move_on_after(1, shield=True):
            try:
                await self._session.send_notification(types.ClientNotification(types.CancelledNotification(
                    params=types.CancelledNotificationParams(requestId=call.request_id),
                )))
            except (anyio.BrokenResourceError, anyio.ClosedResourceError):
                pass

    async def call(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        """Invoke an MCP tool with timeout, cancellation, and result handling."""
        call = _Call()
        token = _active_call.set(call)
        try:
            async with asyncio.timeout(_TOOL_TIMEOUT):
                result = await self._session.call_tool(name, args)
        except asyncio.CancelledError:
            await self._cancel(call)
            raise
        except TimeoutError:
            await self._cancel(call)
            raise ValueError("Weather tool timed out. Please retry.") from None
        finally:
            _active_call.reset(token)

        text = "\n".join(item.text for item in result.content if isinstance(item, types.TextContent))
        if result.isError:
            raise ValueError(text or "Weather tool failed. Please retry.")
        if result.structuredContent is not None:
            return result.structuredContent
        try:
            value = json.loads(text)
        except ValueError:
            raise ValueError("Weather tool returned invalid data. Please retry.") from None
        if not isinstance(value, dict):
            raise ValueError("Weather tool returned invalid data. Please retry.")
        return value

    def select(self, id: str) -> dict[str, Any]:
        """Accept a user-confirmed location through the trusted desktop path."""
        return self._services.accept_candidate(id)


@asynccontextmanager
async def connect_weather_tools(services: WeatherServices | None = None) -> AsyncIterator[WeatherTools]:
    """Connect the local MCP client and server and manage owned resources."""
    weather = services if services is not None else WeatherServices()
    server = create_weather_server(weather)
    try:
        async with create_client_server_memory_streams() as (client_streams, server_streams):
            client_read, client_write = client_streams
            # ClientSession needs the send stream's async context manager and send operation.
            tracked_write = cast(MemoryObjectSendStream[SessionMessage], _ToolSendStream(client_write))
            async with anyio.create_task_group() as tasks:
                tasks.start_soon(server.run, *server_streams, server.create_initialization_options())
                try:
                    async with ClientSession(
                        client_read,
                        tracked_write,
                        client_info=types.Implementation(name="home-agent-desktop", version="1.0.0"),
                    ) as session:
                        async with asyncio.timeout(_TOOL_TIMEOUT):
                            await session.initialize()
                            catalog = (await session.list_tools()).tools
                        yield WeatherTools(session, weather, catalog)
                finally:
                    tasks.cancel_scope.cancel()
    finally:
        if services is None:
            await weather.close()
