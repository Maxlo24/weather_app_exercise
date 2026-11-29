import asyncio
import json
import os
import sys
from pathlib import Path

import pytest


async def test_real_worker_private_protocol_settings_history_and_eof(tmp_path):
    entry = Path(__file__).parents[1] / "backend_entry.py"
    frozen = os.environ.get("HOME_AGENT_TEST_BACKEND")
    command = [frozen] if frozen else [sys.executable, str(entry)]
    environment = {key: value for key, value in os.environ.items() if key not in {"PYTHONPATH", "PYTHONHOME"}}
    if frozen:
        environment["PATH"] = "/usr/bin:/bin"
    process = await asyncio.create_subprocess_exec(*command, "--data-dir", str(tmp_path), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, env=environment)

    async def send(value):
        process.stdin.write((json.dumps(value) + "\n").encode())
        await process.stdin.drain()

    async def receive():
        while True:
            line = await asyncio.wait_for(process.stdout.readline(), 15)
            assert line, (await process.stderr.read()).decode()
            value = json.loads(line)
            if "cryptoId" in value:
                assert value["operation"] == "available"
                await send({"cryptoId": value["cryptoId"], "result": False})
            else:
                return value

    try:
        assert (await receive())["event"] == "ready"
        await send({"id": 1, "method": "settings:get", "params": []})
        settings = (await receive())["result"]
        assert settings["units"] == "metric"
        assert "apiKey" not in settings["providers"][0]
        await send({"id": 2, "method": "conversations:create", "params": []})
        conversation = (await receive())["result"]
        await send({"id": 3, "method": "agent:send", "params": ["Paris", conversation["id"]]})
        reply = await receive()
        while reply.get("event") == "progress":
            reply = await receive()
        assert "API key" in reply["error"]
        await send({"id": 4, "method": "conversations:list", "params": []})
        assert (await receive())["result"][0]["title"] == "Paris"
        await send({"id": 5, "method": "run_shell", "params": ["do not execute"]})
        assert "Unsupported" in (await receive())["error"]
        process.stdin.close()
        assert await asyncio.wait_for(process.wait(), 10) == 0
        saved = json.loads((tmp_path / "conversations.json").read_text())
        assert saved["version"] == 1
        assert saved["conversations"][0]["messages"][0]["text"] == "Paris"
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
