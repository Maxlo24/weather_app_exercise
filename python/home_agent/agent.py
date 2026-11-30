import asyncio
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, tzinfo
import json
from typing import Protocol

import httpx

from .prompt import system_prompt
from .provider import request_completion
from .weather import format_weather_answer, local_date


_STATUS_MESSAGES = {
    "needs_location": (
        "Which city or place would you like the weather for? Include a region or country if the name is ambiguous."
    ),
    "needs_date": "Which calendar date do you mean? You can say today, tomorrow, or give a date such as YYYY-MM-DD.",
    "unsupported": (
        "This version supports current conditions and daily forecasts for one location at a time. "
        "Historical or hourly weather, air quality, alerts, and comparisons between locations are not available."
    ),
}
_DEFAULT_MESSAGE = (
    "I can help with current weather and daily forecasts. Please include a place and date. "
    "If you already did, check that your provider model supports tool calling."
)
_MAX_TOOL_ROUNDS = 8
_Progress = Callable[[dict[str, str]], None]


class _WeatherTools(Protocol):
    """Tool catalog and operations required by the weather agent."""

    tools: list[dict]

    async def call(self, name: str, args: dict) -> dict:
        """Execute a named MCP tool with JSON arguments."""
        ...

    def select(self, id: str) -> dict:
        """Accept a user-selected location and return its resolution."""
        ...


@dataclass(slots=True)
class _WorkingTurn:
    """Track messages, tool rounds, and location choices for one turn."""

    messages: list[dict]
    start: int
    rounds: int = 0
    candidates: list[dict] | None = None
    search_message: int | None = None


@dataclass(slots=True)
class _Weather:
    """Keep the last weather result with its fetch arguments and intent."""

    args: dict
    result: dict
    intent: str


def _report(progress: _Progress | None, stage: str, detail: str) -> None:
    """Send a progress update when a listener is available."""
    if progress is not None:
        progress({"stage": stage, "detail": detail})


def _check_cancellation() -> None:
    """Stop execution when the current asyncio task has been canceled."""
    task = asyncio.current_task()
    if task is not None and task.cancelling():
        raise asyncio.CancelledError


def _status_message(content: str | None) -> str:
    """Translate a provider control status into fixed application text."""
    try:
        data = json.loads(content or "{}")
    except (ValueError, RecursionError):
        return _DEFAULT_MESSAGE
    status = data.get("status") if isinstance(data, dict) else None
    return _STATUS_MESSAGES.get(status, _DEFAULT_MESSAGE) if isinstance(status, str) else _DEFAULT_MESSAGE


def _reject_json_constant(value: str) -> None:
    """Reject nonstandard JSON constants such as NaN and Infinity."""
    raise ValueError("Invalid JSON constant.")


def _tool_arguments(call: dict) -> dict:
    """Decode tool arguments and require a valid JSON object."""
    message = "The provider returned malformed tool arguments. Please retry."
    try:
        args = json.loads(call["function"]["arguments"], parse_constant=_reject_json_constant)
    except (ValueError, RecursionError):
        raise ValueError(message) from None
    if not isinstance(args, dict):
        raise ValueError(message)
    return args


class WeatherAgent:
    """Answer weather questions through a bounded model and tool loop."""

    def __init__(
        self, tools: _WeatherTools, client: httpx.AsyncClient | None = None,
        now: Callable[[], datetime] | None = None, history: list[dict] | None = None,
        initial_weather: dict | None = None, timezone: str | tzinfo | None = None,
    ) -> None:
        """Set up tools, runtime context, and bounded conversation memory."""
        self._tools = tools
        self._client = client
        self._now = now if now is not None else lambda: datetime.now(UTC)
        self._timezone = timezone
        self._initial_weather = initial_weather
        self._last_weather: _Weather | None = None
        self._pending: _WorkingTurn | None = None
        self._turns: deque[list[dict]] = deque(maxlen=3)

        visible = history[-12:] if history else []
        restored = []
        for message in visible:
            if not restored and message["role"] != "user":
                continue
            text = message["text"]
            if "candidates" in message:
                labels = "; ".join(candidate["label"] for candidate in message["candidates"])
                text += f"\nLocation candidates: {labels}"
            restored.append({"role": message["role"], "content": text})
        if restored:
            self._turns.append(restored)

    async def run(self, message: str, settings: dict, progress: _Progress | None = None) -> dict:
        """Start a question or continue a pending location clarification."""
        _check_cancellation()
        if not isinstance(message, str) or not message.strip() or len(message) > 4000:
            raise ValueError("Enter a question up to 4,000 characters.")
        user = {"role": "user", "content": message.strip()}
        turn = self._pending
        self._pending = None
        if turn is None:
            context = [item for completed in self._turns for item in completed]
            turn = _WorkingTurn([*context, user], len(context))
        else:
            turn.messages.extend([
                {"role": "assistant", "content": (
                    "Which location did you mean? Please specify a region/country from the returned candidates."
                )},
                user,
            ])
        return await self._loop(turn, settings, progress)

    async def select_location(self, id: str, settings: dict, progress: _Progress | None = None) -> dict:
        """Resume the pending turn after a trusted location choice."""
        _check_cancellation()
        turn = self._pending
        if (turn is None or turn.search_message is None or not turn.candidates
                or not any(c["id"] == id for c in turn.candidates)):
            raise ValueError("Please ask again and choose one of the current locations.")
        selected = self._tools.select(id)
        resolved = {
            "status": "resolved", "resolutionId": selected["resolutionId"],
            "candidates": [selected["location"]],
        }
        turn.messages[turn.search_message]["content"] = json.dumps(resolved, ensure_ascii=False)
        self._pending = None
        return await self._loop(turn, settings, progress)

    async def refresh_weather(self, settings: dict, progress: _Progress | None = None) -> dict:
        """Refresh the previous weather in current units without a model call."""
        _check_cancellation()
        previous = self._last_weather
        if previous is None and self._initial_weather is not None:
            previous = await self._confirm_saved_weather(self._initial_weather, progress)
        if previous is None:
            raise ValueError("Ask for weather before refreshing a result.")
        units = settings["units"]
        date = {"relative": 0} if previous.intent == "current" else {"absolute": previous.result["requestedDate"]}
        args = {**previous.args, "units": units, "date": date}
        _report(progress, "weather", "Updating the weather units")
        result = await self._tools.call("get_weather", args)
        _check_cancellation()
        turn = _WorkingTurn([{"role": "user", "content": f"Show the same weather in {units} units."}], 0)
        return self._finish_weather(turn, args, result, previous.intent)

    async def _confirm_saved_weather(self, saved: dict, progress: _Progress | None) -> _Weather:
        """Resolve a restored result's location again before refreshing it."""
        original = saved["result"]["location"]
        _report(progress, "resolving", "Confirming the saved location")
        found = await self._tools.call("search_locations", {"query": original["label"]})
        _check_cancellation()
        if found["status"] != "resolved" or not found["candidates"]:
            raise ValueError("Please ask about this location again so I can confirm it before refreshing.")
        location = found["candidates"][0]
        if location["id"] != original["id"] and any(
            abs(location[coordinate] - original[coordinate]) > 0.02
            for coordinate in ("latitude", "longitude")
        ):
            raise ValueError("The saved location needs confirmation. Please ask for its weather again.")
        args = {
            "resolutionId": found["resolutionId"], "latitude": location["latitude"],
            "longitude": location["longitude"],
        }
        return _Weather(args, saved["result"], saved["intent"])

    def _finish(self, turn: _WorkingTurn, reply: dict) -> dict:
        """Save the completed turn in bounded memory and return its reply."""
        turn.messages.append({"role": "assistant", "content": reply["text"]})
        self._turns.append(turn.messages[turn.start:])
        return reply

    def _finish_weather(self, turn: _WorkingTurn, args: dict, result: dict, intent: str) -> dict:
        """Remember validated weather and build its factual reply."""
        text = format_weather_answer(result, intent)
        self._last_weather = _Weather(args, result, intent)
        return self._finish(turn, {"kind": "weather", "result": result, "intent": intent, "text": text})

    async def _loop(self, turn: _WorkingTurn, settings: dict, progress: _Progress | None) -> dict:
        """Execute the logical turn's remaining model and tool rounds."""
        profile_id = settings["activeProviderId"]
        profile = next((p for p in settings["providers"] if p["id"] == profile_id), None)
        if profile is None:
            raise ValueError("Choose and configure an LLM provider in Settings first.")
        tools = [{
            "type": "function", "function": {
                "name": tool["name"], "description": tool.get("description", ""),
                "parameters": tool["inputSchema"],
            },
        } for tool in self._tools.tools if tool["name"] in {"search_locations", "get_weather"}]
        units = settings["units"]

        for round_number in range(turn.rounds + 1, _MAX_TOOL_ROUNDS + 1):
            _check_cancellation()
            _report(progress, "thinking", "Understanding your question")
            system = {"role": "system", "content": system_prompt(self._now(), units, self._timezone)}
            reply = await request_completion(profile, [system, *turn.messages], tools, self._client)
            _check_cancellation()
            calls = reply.get("tool_calls", [])
            if not calls:
                return self._finish(turn, {"kind": "message", "text": _status_message(reply["content"])})
            if len(calls) != 1:
                raise ValueError(
                    "The model requested parallel tools. Please retry with a model that supports sequential tool calling."
                )
            call = calls[0]
            name = call["function"]["name"]
            if name not in {"search_locations", "get_weather"}:
                raise ValueError("The provider requested an unsupported tool. Please retry.")
            args = _tool_arguments(call)

            if name == "search_locations":
                _report(progress, "resolving", "Finding the right location")
            else:
                args["units"] = units
                _report(progress, "weather", "Getting the latest weather")
            result = await self._tools.call(name, args)
            _check_cancellation()
            turn.messages.extend([reply, {
                "role": "tool", "tool_call_id": call["id"],
                "content": json.dumps(result, ensure_ascii=False),
            }])

            if name == "get_weather":
                intent = args.get("intent")
                if intent not in ("forecast", "rain"):
                    today = local_date(self._now(), result["timezone"])
                    intent = "current" if result["requestedDate"] == today else "forecast"
                return self._finish_weather(turn, args, result, intent)
            if result["status"] == "not_found":
                return self._finish(turn, {"kind": "message", "text": result["message"]})
            if result["status"] == "clarification_required":
                if round_number == _MAX_TOOL_ROUNDS:
                    break
                turn.rounds = round_number
                turn.candidates = result["candidates"]
                turn.search_message = len(turn.messages) - 1
                self._pending = turn
                return {
                    "kind": "clarification", "text": "I found a few places with that name. Which one did you mean?",
                    "candidates": turn.candidates,
                }
        raise ValueError(
            "The model could not complete the weather request within eight tool steps. Please ask a more specific question."
        )
