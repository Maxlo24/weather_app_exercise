"""Concurrent private-pipe RPC host. This is not the public MCP transport."""

import asyncio
import json
import sys
from pathlib import Path

from .agent import WeatherAgent
from .conversations import ConversationManager, ConversationStore
from .provider import list_provider_models, redact_error, test_provider
from .settings import SettingsStore
from .tools import connect_weather_tools


def emit(value):
    """Write and flush one JSON message to the private protocol stream."""
    sys.stdout.write(json.dumps(value, ensure_ascii=False, allow_nan=False) + "\n")
    sys.stdout.flush()


class NativeCrypto:
    """Correlate Python encryption requests with native Electron replies."""

    def __init__(self):
        """Initialize pending crypto requests and their sequence counter."""
        self.pending = {}
        self.sequence = 0

    async def __call__(self, operation, value=None):
        """Ask Electron for a crypto operation and await its correlated reply."""
        self.sequence += 1
        id = self.sequence
        future = asyncio.get_running_loop().create_future()
        self.pending[id] = future
        emit({"cryptoId": id, "operation": operation, "value": value})
        try:
            return await asyncio.wait_for(future, 15)
        finally:
            self.pending.pop(id, None)

    def receive(self, message):
        """Resolve or reject the pending request matched by a native reply."""
        future = self.pending.get(message.get("cryptoId"))
        if future and not future.done():
            if "error" in message:
                future.set_exception(ValueError("Native credential storage is unavailable."))
            else:
                future.set_result(message.get("result"))


class Application:
    """Route desktop operations to Python settings, history, and agent services."""

    def __init__(self, directory, crypto, tools):
        """Wire persistent stores and conversation agents to the desktop host."""
        self.settings = SettingsStore(directory / "settings.json", crypto)
        self.history = ConversationStore(directory / "conversations.json")
        self.saving = False

        def agent(chat):
            """Restore an agent's visible history and saved weather context."""
            initial = None
            if chat.get("result"):
                result = chat["result"]
                initial = {"result": result, "intent": chat.get("intent") or ("current" if result["requestedDate"] == result["current"]["time"][:10] else "forecast")}
            return WeatherAgent(tools, history=chat["messages"], initial_weather=initial)

        self.conversations = ConversationManager(self.history, self.settings.private_settings, agent, lambda id, value: emit({"event": "progress", "value": {**value, "conversationId": id}}))

    async def dispatch(self, method, params):
        """Validate and route a named desktop operation to its backend service."""
        if method == "settings:get":
            return self.settings.public_settings()
        if method == "settings:save":
            if self.conversations.busy or self.saving:
                raise ValueError("Cancel the current request before changing settings.")
            self.saving = True
            try:
                return await self.settings.save(params[0])
            finally:
                self.saving = False
        if method == "settings:test":
            return await test_provider(self.settings.profile_for_test(params[0]))
        if method == "settings:models":
            return await list_provider_models(self.settings.connection_for_models(params[0]))
        if method == "conversations:list":
            return self.history.list()
        if method == "conversations:create":
            return self.history.create()
        if method == "agent:cancel_all":
            self.conversations.cancel_all()
            return None
        if method == "agent:send":
            id = params[1]
        elif method in {"conversations:get", "conversations:delete", "agent:refresh", "agent:cancel"}:
            id = params[0]
        elif method == "agent:select":
            id = params[1]
        else:
            raise ValueError("Unsupported backend operation.")
        if not isinstance(id, str) or not 1 <= len(id) <= 120:
            raise ValueError("Invalid conversation ID.")
        if method == "conversations:get":
            return self.conversations.open(id)
        if method == "conversations:delete":
            return self.conversations.remove(id)
        if method == "agent:cancel":
            return self.conversations.cancel(id)
        if self.saving:
            raise ValueError("Please wait until settings have been saved.")
        if method == "agent:send":
            return await self.conversations.send(id, params[0])
        if method == "agent:select":
            if not isinstance(params[0], str) or not 1 <= len(params[0]) <= 120:
                raise ValueError("Invalid location candidate.")
            return await self.conversations.select(id, params[0])
        return await self.conversations.refresh(id)


async def run(directory: Path):
    """Run the worker and MCP connection until the desktop host disconnects."""
    reader = asyncio.StreamReader(limit=8 * 1024 * 1024)
    transport, _ = await asyncio.get_running_loop().connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin.buffer)
    crypto = NativeCrypto()
    ready = asyncio.Event()
    requests = {}

    async with connect_weather_tools() as tools:
        application = Application(directory, crypto, tools)

        async def request(message):
            """Handle one correlated request and return a result or redacted error."""
            id = message["id"]
            try:
                await ready.wait()
                result = await application.dispatch(message["method"], message.get("params", []))
                emit({"id": id, "result": result})
            except asyncio.CancelledError:
                emit({"id": id, "error": "Request canceled."})
            except Exception as error:
                secrets = [p.get("apiKey", "") for p in application.settings.private_settings()["providers"]]
                text = "Invalid backend request." if isinstance(error, (IndexError, KeyError, TypeError)) else redact_error(error, secrets)
                emit({"id": id, "error": text})
            finally:
                requests.pop(id, None)

        async def read():
            """Read requests and crypto replies, canceling work on host disconnect."""
            try:
                while line := await reader.readline():
                    try:
                        message = json.loads(line)
                    except (ValueError, UnicodeError):
                        break
                    if not isinstance(message, dict):
                        break
                    if "cryptoId" in message:
                        crypto.receive(message)
                    elif message.get("method") == "__shutdown__":
                        break
                    elif isinstance(message.get("id"), int) and isinstance(message.get("method"), str) and isinstance(message.get("params", []), list):
                        if message["id"] in requests:
                            break
                        requests[message["id"]] = asyncio.create_task(request(message))
                    else:
                        break
            finally:
                application.conversations.cancel_all()
                for task in list(requests.values()):
                    task.cancel()
                for future in crypto.pending.values():
                    if not future.done():
                        future.set_exception(ValueError("Desktop host disconnected."))

        input_task = asyncio.create_task(read())
        try:
            await application.settings.load()
            ready.set()
            emit({"event": "ready"})
            await input_task
        finally:
            input_task.cancel()
            application.conversations.cancel_all()
            await asyncio.gather(input_task, *list(requests.values()), return_exceptions=True)
            transport.close()
