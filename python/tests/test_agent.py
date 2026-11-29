import asyncio
import json
from datetime import datetime, timezone
from functools import partial

import httpx
import pytest

from agent_fixtures import (
    NEW_YORK, NOW, PARIS, SETTINGS, SPRINGFIELDS, WeatherTools, provider_client,
    search_reply, tool_reply, weather_reply, weather_result,
)
from home_agent.agent import WeatherAgent
from home_agent.prompt import system_prompt
from home_agent.services import WeatherServices
from home_agent.tools import connect_weather_tools
from weather_fixtures import NOMINATIM, PARIS as MCP_PARIS, raw_weather


@pytest.mark.parametrize(
    ("question", "place", "intent", "expected"),
    [
        ("Hey, how cold is it in Paris?", "Paris", "current", ("8.5 °C", "2026-11-29 10:00", "Europe/Paris")),
        ("Will it rain in Paris tomorrow?", "Paris", "rain", ("80%", "2026-11-30", "Europe/Paris")),
        ("Will it rain in New York tomorrow?", "New York", "rain", ("80%", "2026-11-30", "America/New_York")),
    ],
)
async def test_only_tool_facts_are_used_to_answer_weather(question, place, intent, expected):
    requests, progress = [], []
    weather_requests = []
    replies = [search_reply(place), partial(weather_reply, intent=intent)]
    location = {**NEW_YORK, "id": "relation:2"} if place == "New York" else MCP_PARIS

    def respond(request):
        weather_requests.append(request)
        if request.url.host == "nominatim.openstreetmap.org":
            assert request.url.params["q"] == place
            if place == "Paris":
                return httpx.Response(200, json=NOMINATIM)
            return httpx.Response(200, json=[{
                **NOMINATIM[0], "osm_id": 2, "name": "New York",
                "display_name": "New York, New York, United States", "lat": "40.7128", "lon": "-74.0060",
                "address": {"city": "New York", "state": "New York", "country": "United States"},
            }])
        assert request.url.host == "api.open-meteo.com"
        assert request.url.params["temperature_unit"] == "celsius"
        raw = raw_weather()
        if place == "New York":
            raw.update(timezone="America/New_York", utc_offset_seconds=-18000)
            raw["current"]["time"] = "2026-11-29T04:00"
        return httpx.Response(200, json=raw)

    async with (
        provider_client(replies, requests) as client,
        httpx.AsyncClient(transport=httpx.MockTransport(respond)) as weather_client,
        connect_weather_tools(WeatherServices(client=weather_client, now=lambda: NOW)) as tools,
    ):
        agent = WeatherAgent(tools, client=client, now=lambda: NOW, timezone="Europe/Paris")
        reply = await agent.run(question, SETTINGS, progress.append)
    assert reply["kind"] == "weather"
    assert reply["intent"] == intent
    assert reply["result"]["location"] == location
    for fragment in expected:
        assert fragment in reply["text"]
    assert requests[0]["messages"][0]["role"] == "system"
    assert "2026-11-29T09:15:00.000Z" in requests[0]["messages"][0]["content"]
    assert "Selected units: metric" in requests[0]["messages"][0]["content"]
    assert [p["stage"] for p in progress] == ["thinking", "resolving", "thinking", "weather"]
    assert len(weather_requests) == 2
    assert {tool["function"]["name"] for tool in requests[0]["tools"]} == {
        "search_locations", "get_weather",
    }


async def test_current_weather_after_midnight_keeps_previous_day_sample_time():
    now = datetime(2026, 11, 28, 23, 1, tzinfo=timezone.utc)

    def respond(request):
        if request.url.host == "nominatim.openstreetmap.org":
            return httpx.Response(200, json=NOMINATIM)
        assert request.url.host == "api.open-meteo.com"
        raw = raw_weather()
        raw["current"]["time"] = "2026-11-28T23:45"
        return httpx.Response(200, json=raw)

    replies = [search_reply(), partial(weather_reply, intent="current")]
    async with (
        provider_client(replies, []) as client,
        httpx.AsyncClient(transport=httpx.MockTransport(respond)) as weather_client,
        connect_weather_tools(WeatherServices(client=weather_client, now=lambda: now)) as tools,
    ):
        agent = WeatherAgent(tools, client=client, now=lambda: now)
        reply = await agent.run("How cold is it in Paris now?", SETTINGS)
    assert reply["result"]["requestedDate"] == "2026-11-29"
    assert reply["intent"] == "current"
    assert "valid at 2026-11-28 23:45 (Europe/Paris)" in reply["text"]
    assert "8.5 °C" in reply["text"]


def test_prompt_uses_local_date_and_offset_across_midnight():
    instant = datetime(2026, 11, 29, 1, 5, tzinfo=timezone.utc)
    prompt = system_prompt(instant, "imperial", "America/New_York")
    assert "2026-11-29T01:05:00.000Z" in prompt
    assert "America/New_York" in prompt
    assert "2026-11-28 20:05:00-05:00" in prompt
    assert "imperial (°F, mph, inch)" in prompt
    assert "RESOLVED LOCATION timezone" in prompt


@pytest.mark.parametrize(
    ("content", "expected"),
    [
        ('{"status":"needs_location"}', "Which city or place"),
        ('{"status":"needs_date"}', "Which calendar date"),
        ('{"status":"unsupported"}', "Historical or hourly weather, air quality"),
        ("It is definitely 99 degrees.", "provider model supports tool calling"),
    ],
)
async def test_only_fixed_user_facing_messages_are_used_without_tools(content, expected):
    async with provider_client([{"content": content}], []) as client:
        reply = await WeatherAgent(WeatherTools(), client=client).run("Weather?", SETTINGS)
    assert reply["kind"] == "message"
    assert expected in reply["text"]
    assert "99 degrees" not in reply["text"]


async def test_ambiguous_places_require_a_current_user_selection():
    requests = []
    replies = [search_reply("Springfield"), partial(weather_reply, intent="rain")]
    async with provider_client(replies, requests) as client:
        agent = WeatherAgent(WeatherTools(), client=client, now=lambda: NOW)
        reply = await agent.run("Will it rain in Springfield tomorrow?", SETTINGS)
        assert len(requests) == 1
        assert reply["kind"] == "clarification"
        assert reply["candidates"] == SPRINGFIELDS
        with pytest.raises(ValueError, match="current locations"):
            await agent.select_location("unknown", SETTINGS)
        selected = await agent.select_location(SPRINGFIELDS[1]["id"], SETTINGS)
    assert selected["kind"] == "weather"
    assert selected["result"]["location"]["latitude"] == 39


async def test_typed_clarification_preserves_original_question_and_candidates():
    requests = []
    question = "Will it rain in Springfield tomorrow?"
    replies = [
        search_reply("Springfield"), search_reply("Springfield, Illinois"),
        partial(weather_reply, intent="rain"),
    ]
    async with provider_client(replies, requests) as client:
        agent = WeatherAgent(WeatherTools(), client=client, now=lambda: NOW)
        await agent.run(question, SETTINGS)
        reply = await agent.run("Illinois", SETTINGS)
    messages = requests[1]["messages"]
    assert {"role": "user", "content": question} in messages
    search = next(json.loads(msg["content"]) for msg in messages if msg["role"] == "tool")
    assert search["status"] == "clarification_required"
    assert search["candidates"] == SPRINGFIELDS
    assert messages[-1] == {"role": "user", "content": "Illinois"}
    assert reply["kind"] == "weather"
    assert "80%" in reply["text"]


@pytest.mark.parametrize("intent", ["current", "rain"])
async def test_unit_refresh_uses_existing_resolution_and_preserves_requested_date(intent):
    tools = WeatherTools()
    requests = []
    replies = [search_reply(), partial(weather_reply, intent=intent, units="metric")]
    async with provider_client(replies, requests) as client:
        agent = WeatherAgent(tools, client=client, now=lambda: NOW)
        result = await agent.run("Paris weather?", SETTINGS)
        refreshed = await agent.refresh_weather({**SETTINGS, "units": "imperial"})
    assert len(requests) == 2
    assert refreshed["kind"] == "weather"
    assert refreshed["intent"] == intent
    assert refreshed["result"]["unitSystem"] == "imperial"
    assert refreshed["result"]["requestedDate"] == result["result"]["requestedDate"]
    assert tools.calls[-1][1]["date"] == (
        {"relative": 0} if intent == "current" else {"absolute": "2026-11-30"}
    )


async def test_unit_refresh_confirms_saved_location_without_a_model_request():
    tools = WeatherTools()
    saved = {"result": weather_result(PARIS, "metric", "2026-11-29"), "intent": "current"}
    async with provider_client([], []) as client:
        agent = WeatherAgent(tools, client=client, now=lambda: NOW, initial_weather=saved)
        reply = await agent.refresh_weather({**SETTINGS, "units": "imperial"})
    assert "47.3 °F" in reply["text"]
    assert tools.calls[0] == ("search_locations", {"query": "Paris, Île-de-France, France"})
    assert tools.calls[-1][1]["units"] == "imperial"


async def test_unit_refresh_rejects_a_restored_location_with_different_coordinates():
    tools = WeatherTools()
    mismatched_place = {**PARIS, "id": "osm:different", "latitude": 13}
    saved = {"result": weather_result(mismatched_place, "metric", "2026-11-29"),
             "intent": "current"}
    async with provider_client([], []) as client:
        agent = WeatherAgent(tools, client=client, initial_weather=saved)
        with pytest.raises(ValueError, match="confirmation"):
            await agent.refresh_weather(SETTINGS)
    assert [call[0] for call in tools.calls] == ["search_locations"]


@pytest.mark.parametrize(
    ("reply", "error"),
    [
        (tool_reply("search_locations", "bad json"), "malformed"),
        (tool_reply("search_locations", "[]"), "malformed"),
        (tool_reply("unknown_tool", {}), "unsupported tool"),
        ({"tool_calls": search_reply()["tool_calls"] * 2}, "parallel tools"),
    ],
)
async def test_disallowed_tool_requests_never_execute(reply, error):
    tools = WeatherTools()
    async with provider_client([reply], []) as client:
        agent = WeatherAgent(tools, client=client)
        with pytest.raises(ValueError, match=error):
            await agent.run("Paris?", SETTINGS)
    assert tools.calls == []


async def test_agent_rejects_invalid_input_and_missing_provider_before_contacting_llm():
    async with provider_client([], []) as client:
        agent = WeatherAgent(WeatherTools(), client=client)
        with pytest.raises(ValueError, match="4,000 characters"):
            await agent.run(" ", SETTINGS)
        with pytest.raises(ValueError, match="4,000 characters"):
            await agent.run("x" * 4001, SETTINGS)
        with pytest.raises(ValueError, match="provider"):
            await agent.run("Paris?", {**SETTINGS, "providers": []})


async def test_agent_discards_a_model_response_returned_despite_cancellation():
    tools = WeatherTools()
    started = asyncio.Event()

    async def respond(_):
        started.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            return httpx.Response(200, json={"choices": [{"message": search_reply()}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        agent = WeatherAgent(tools, client=client)
        task = asyncio.create_task(agent.run("Paris?", SETTINGS))
        await asyncio.wait_for(started.wait(), 1)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert tools.calls == []


async def test_agent_stops_after_eight_tool_rounds():
    requests = []
    tools = WeatherTools()
    async with provider_client([search_reply()] * 8, requests) as client:
        agent = WeatherAgent(tools, client=client)
        with pytest.raises(ValueError, match="eight tool steps"):
            await agent.run("Paris weather?", SETTINGS)
    assert len(requests) == len(tools.calls) == 8


async def test_tool_round_limit_covers_repeated_typed_clarifications():
    requests = []
    replies = [search_reply("Springfield")] * 8 + [{"content": '{"status":"needs_location"}'}]
    async with provider_client(replies, requests) as client:
        agent = WeatherAgent(WeatherTools(), client=client)
        for _ in range(7):
            reply = await agent.run("Springfield?", SETTINGS)
            assert reply["kind"] == "clarification"
        with pytest.raises(ValueError, match="eight tool steps"):
            await agent.run("Springfield again?", SETTINGS)
        assert len(requests) == 8
        await agent.run("Fresh question", SETTINGS)
    assert requests[-1]["messages"][1:] == [{"role": "user", "content": "Fresh question"}]


async def test_restored_context_uses_at_most_twelve_visible_messages():
    history = [
        {"id": str(i), "role": "assistant" if i % 2 else "user", "text": f"message {i}"}
        for i in range(14)
    ]
    requests = []
    async with provider_client([{"content": '{"status":"needs_date"}'}], requests) as client:
        agent = WeatherAgent(WeatherTools(), client=client, history=history)
        await agent.run("And tomorrow?", SETTINGS)
    context = requests[0]["messages"][1:]
    assert len(context) == 13
    assert context[0]["content"] == "message 2"
    assert context[-1]["content"] == "And tomorrow?"


async def test_running_context_keeps_only_three_completed_turns():
    requests = []
    replies = [{"content": '{"status":"needs_location"}'}] * 5
    async with provider_client(replies, requests) as client:
        agent = WeatherAgent(WeatherTools(), client=client)
        for index in range(5):
            await agent.run(f"Question {index}", SETTINGS)
    assert [m["content"] for m in requests[-1]["messages"] if m["role"] == "user"] == [
        "Question 1", "Question 2", "Question 3", "Question 4",
    ]
