import asyncio
from pathlib import Path
import sys

import httpx
import pytest
from anyio.streams.memory import MemoryObjectSendStream
from mcp import ClientSession, StdioServerParameters, stdio_client, types
from mcp.shared.memory import create_connected_server_and_client_session
from mcp.shared.message import SessionMessage

from home_agent.mcp_server import create_weather_server
from home_agent.services import WeatherServices
from home_agent.tools import connect_weather_tools
from weather_fixtures import NOMINATIM, NOW, PARIS, SPRINGFIELDS, weather_args, weather_transport


async def test_listed_memory_tools_return_verified_weather():
    requests = []
    async with httpx.AsyncClient(transport=weather_transport(requests)) as client:
        service = WeatherServices(client=client, now=lambda: NOW)
        async with connect_weather_tools(service) as bridge:
            catalog = {tool["name"]: tool for tool in bridge.tools}
            assert set(catalog) == {"search_locations", "get_weather"}
            assert catalog["search_locations"]["inputSchema"]["required"] == ["query"]
            found = await bridge.call("search_locations", {"query": "Paris"})
            assert found["status"] == "resolved"
            assert found["candidates"] == [PARIS]
            result = await bridge.call("get_weather", weather_args(found["resolutionId"], date={"relative": 1}))
            assert result["requestedDate"] == "2026-11-30"
            assert result["location"] == PARIS
            assert result["current"]["temperature"] == 8.5
        assert not client.is_closed
        assert requests[1].url.params["timezone"] == "auto"
        assert requests[1].url.params["forecast_days"] == "16"


async def test_memory_tools_reject_invalid_dates_and_unlisted_tools():
    requests = []
    async with httpx.AsyncClient(transport=weather_transport(requests)) as client:
        service = WeatherServices(client=client, now=lambda: NOW)
        async with connect_weather_tools(service) as bridge:
            assert "select_location" not in {tool["name"] for tool in bridge.tools}
            with pytest.raises(ValueError, match="Unknown.*select_location"):
                await bridge.call("select_location", {"id": PARIS["id"]})
            found = await bridge.call("search_locations", {"query": "Paris"})
            args = weather_args(found["resolutionId"], date={"relative": 0, "absolute": "2026-11-29"})
            with pytest.raises(ValueError, match="validation"):
                await bridge.call("get_weather", args)
        assert len(requests) == 1


async def test_coordinate_gate_requires_accepted_candidate_from_ambiguous_search():
    requests = []
    async with httpx.AsyncClient(transport=weather_transport(requests, search=SPRINGFIELDS)) as client:
        service = WeatherServices(client=client, now=lambda: NOW)
        async with connect_weather_tools(service) as bridge:
            found = await bridge.call("search_locations", {"query": "Springfield"})
            assert found["status"] == "clarification_required"
            assert "resolutionId" not in found
            first = found["candidates"][0]
            with pytest.raises(ValueError, match="accepted location"):
                await bridge.call("get_weather", weather_args(first["id"], first))
            selected = bridge.select(first["id"])
            args = weather_args(selected["resolutionId"], first)
            with pytest.raises(ValueError, match="coordinates"):
                await bridge.call("get_weather", {**args, "latitude": 0})
            assert (await bridge.call("get_weather", args))["location"]["latitude"] == 38


@pytest.mark.parametrize("send_pending", [False, True], ids=["awaiting-reply", "send-not-yet-returned"])
async def test_desktop_call_cancellation_reaches_upstream_and_releases_search_queue(monkeypatch, send_pending):
    started = asyncio.Event()
    stopped = asyncio.Event()

    if send_pending:
        original_send = MemoryObjectSendStream.send

        async def delay_tool_send_return(stream, item):
            await original_send(stream, item)
            if not isinstance(item, SessionMessage):
                return
            request = item.message.root
            if (
                isinstance(request, types.JSONRPCRequest)
                and request.method == "tools/call"
                and request.params["arguments"]["query"] == "Berlin"
            ):
                # With a full buffer the peer can receive a send before the sender resumes.
                await asyncio.Future()

        monkeypatch.setattr(MemoryObjectSendStream, "send", delay_tool_send_return)

    async def respond(request):
        if request.url.params["q"] == "Berlin":
            started.set()
            try:
                await asyncio.Future()
            finally:
                stopped.set()
        return httpx.Response(200, json=NOMINATIM)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        service = WeatherServices(client=client, now=lambda: NOW, min_search_interval=0)
        async with connect_weather_tools(service) as bridge:
            async with asyncio.timeout(2):
                pending = asyncio.create_task(bridge.call("search_locations", {"query": "Berlin"}))
                await started.wait()
                pending.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await pending
                await stopped.wait()
                assert (await bridge.call("search_locations", {"query": "Paris"}))["status"] == "resolved"


@pytest.mark.parametrize("accept", [True, False])
async def test_external_client_can_elicit_and_accept_a_specific_location(accept):
    requests = []

    async def elicit(_context, params):
        assert isinstance(params, types.ElicitRequestFormParams)
        field = params.requestedSchema["properties"]["location"]
        choices = field["oneOf"]
        assert choices[1]["title"] == "Springfield, State 1, USA"
        return (
            types.ElicitResult(action="accept", content={"location": choices[1]["const"]})
            if accept else types.ElicitResult(action="decline")
        )

    async with httpx.AsyncClient(transport=weather_transport(requests, search=SPRINGFIELDS)) as client:
        service = WeatherServices(client=client, now=lambda: NOW)
        server = create_weather_server(service, elicitation=True)
        async with create_connected_server_and_client_session(server, elicitation_callback=elicit) as session:
            result = await session.call_tool("search_locations", {"query": "Springfield"})
            assert not result.isError
            payload = result.structuredContent
            if accept:
                assert payload["status"] == "resolved"
                assert [candidate["latitude"] for candidate in payload["candidates"]] == [39]
                args = weather_args(payload["resolutionId"], payload["candidates"][0])
                assert not (await session.call_tool("get_weather", args)).isError
            else:
                assert payload["status"] == "clarification_required"
                assert "resolutionId" not in payload


async def test_standalone_mcp_process_serves_tools_and_validation_over_stdio():
    python_dir = Path(__file__).resolve().parents[1]
    parameters = StdioServerParameters(
        command=sys.executable,
        args=["-m", "home_agent.mcp_server"],
        env={"PYTHONPATH": str(python_dir)},
    )
    async with asyncio.timeout(10), stdio_client(parameters) as (reader, writer), ClientSession(reader, writer) as session:
        initialized = await session.initialize()
        assert initialized.serverInfo.name == "home-agent-weather"
        assert {tool.name for tool in (await session.list_tools()).tools} == {"search_locations", "get_weather"}
        response = await session.call_tool("get_weather", weather_args("untrusted"))
        assert response.isError
        assert "accepted location" in response.content[0].text
