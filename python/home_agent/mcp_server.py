"""Public weather tools for SDK clients and the standalone stdio server."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from mcp import types
from mcp.server import Server
from mcp.server.stdio import stdio_server
from pydantic import TypeAdapter

from .services import SearchArguments, WeatherArguments, WeatherServices

_SEARCH_DESCRIPTION = (
    "Resolve an explicitly requested place using Nominatim. Always use this before weather for a new location. "
    "If clarification_required, ask the user to choose; never choose an ambiguous candidate yourself. Return full labels."
)
_WEATHER_DESCRIPTION = (
    "Retrieve current weather and daily forecasts from Open-Meteo for an accepted search resolution. "
    "Relative date 0=today, 1=tomorrow in the LOCATION timezone. Use the current unit setting. "
    "Dates outside returned coverage are unsupported. Use precipitation values only as forecasts."
)


def create_weather_server(services: WeatherServices | None = None, elicitation: bool = False) -> Server:
    """Register the public weather tools on an MCP server."""
    @asynccontextmanager
    async def lifespan(_: Server) -> AsyncIterator[WeatherServices]:
        """Reuse supplied services or manage a server-owned service instance."""
        if services is not None:
            yield services
        else:
            owned = WeatherServices()
            try:
                yield owned
            finally:
                await owned.close()

    server = Server("home-agent-weather", version="1.0.0", lifespan=lifespan)
    annotations = types.ToolAnnotations(readOnlyHint=True, openWorldHint=True)
    tools = [
        types.Tool(
            name="search_locations",
            description=_SEARCH_DESCRIPTION,
            inputSchema=TypeAdapter(SearchArguments).json_schema(),
            annotations=annotations,
        ),
        types.Tool(
            name="get_weather",
            description=_WEATHER_DESCRIPTION,
            inputSchema=TypeAdapter(WeatherArguments).json_schema(),
            annotations=annotations,
        ),
    ]

    @server.list_tools()
    async def list_tools() -> list[types.Tool]:
        """Return the registered public weather tool definitions."""
        return tools

    @server.call_tool()
    async def call_tool(name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        """Dispatch a weather tool and optionally elicit an ambiguous location."""
        context = server.request_context
        weather = context.lifespan_context
        if name == "get_weather":
            return await weather.get_weather(arguments)
        if name != "search_locations":
            raise ValueError(f"Unknown weather tool: {name}")

        result = await weather.search(arguments["query"])
        if not elicitation or result["status"] != "clarification_required":
            return result
        client = context.session.client_params
        capability = client.capabilities.elicitation if client is not None else None
        if capability is None or capability.form is None:
            return result

        choices = [{"const": location["id"], "title": location["label"]} for location in result["candidates"]]
        reply = await context.session.elicit_form(
            message="Which location did you mean?",
            requestedSchema={
                "type": "object",
                "properties": {"location": {"type": "string", "title": "Location", "oneOf": choices}},
                "required": ["location"],
            },
            related_request_id=context.request_id,
        )
        selected = (reply.content or {}).get("location")
        if reply.action == "accept" and isinstance(selected, str) and any(
            selected == choice["const"] for choice in choices
        ):
            accepted = weather.accept_candidate(selected)
            return {
                "status": "resolved",
                "candidates": [accepted["location"]],
                "resolutionId": accepted["resolutionId"],
            }
        return result

    return server


async def run_stdio() -> None:
    """Serve weather tools over standard input and output."""
    server = create_weather_server(elicitation=True)
    async with stdio_server() as (reader, writer):
        await server.run(reader, writer, server.create_initialization_options())


if __name__ == "__main__":
    asyncio.run(run_stdio())
