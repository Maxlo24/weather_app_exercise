import asyncio
import json
from datetime import UTC, datetime

import pytest

from home_agent.settings import SettingsStore
from home_agent.conversations import ConversationManager, ConversationStore


BASE = {"activeProviderId": "one", "units": "metric", "providers": [{"id": "one", "name": "Mistral", "type": "mistral", "baseURL": "https://api.mistral.ai/v1", "model": "small", "apiKey": "private-key"}]}


async def crypto(operation, value=None):
    if operation == "available":
        return True
    if operation == "encrypt":
        return "encrypted:" + value
    if operation == "decrypt":
        return value.removeprefix("encrypted:")
    raise AssertionError(operation)


async def test_settings_keep_existing_ciphertext_compatible_and_hide_keys(tmp_path):
    path = tmp_path / "settings.json"
    store = SettingsStore(path, crypto)
    await store.load()
    public = await store.save(BASE)
    persisted = json.loads(path.read_text())
    assert "apiKey" not in persisted["settings"]["providers"][0]
    assert persisted["secrets"]["one"] == "encrypted:private-key"
    assert public["providers"][0]["hasKey"] is True
    assert "apiKey" not in public["providers"][0]
    restored = SettingsStore(path, crypto)
    await restored.load()
    assert restored.private_settings()["providers"][0]["apiKey"] == "private-key"
    snapshot = restored.public_settings()
    await restored.save(snapshot)
    assert restored.private_settings()["providers"][0]["apiKey"] == "private-key"
    changed = {**snapshot["providers"][0], "baseURL": "https://different.example/v1"}
    assert not restored.profile_for_test(changed).get("apiKey")
    assert not restored.connection_for_models({"id": "one", "baseURL": changed["baseURL"]}).get("apiKey")
    snapshot["providers"][0]["apiKey"] = ""
    await restored.save(snapshot)
    assert not restored.public_settings()["providers"][0]["hasKey"]


async def test_session_only_keys_and_invalid_settings_do_not_overwrite(tmp_path):
    async def unavailable(operation, value=None):
        assert operation == "available"
        return False
    store = SettingsStore(tmp_path / "settings.json", unavailable)
    await store.load()
    await store.save(BASE)
    assert "private-key" not in store.path.read_text()
    assert store.public_settings()["credentialStorage"] == "session"
    before = store.path.read_text()
    with pytest.raises(ValueError):
        await store.save({**BASE, "units": "kelvin"})
    assert store.path.read_text() == before
    for url in ["http://remote.example/v1", "https://user:key@example.com/v1"]:
        with pytest.raises(ValueError):
            await store.save({**BASE, "providers": [{**BASE["providers"][0], "baseURL": url}]})


@pytest.mark.parametrize("secrets", [None, [], "invalid"])
async def test_malformed_legacy_secret_container_keeps_preferences_without_keys(tmp_path, secrets):
    path = tmp_path / "settings.json"
    path.write_text(json.dumps({"version": 1, "settings": {**BASE, "units": "imperial"}, "secrets": secrets}))
    store = SettingsStore(path, crypto)
    await store.load()
    assert store.public_settings()["units"] == "imperial"
    assert store.public_settings()["providers"][0]["hasKey"] is False


@pytest.mark.parametrize("field", ["candidates", "error", "resultId", "pendingId", "intent"])
def test_invalid_explicit_null_optional_history_fields_preserve_original_file(tmp_path, field):
    path = tmp_path / "conversations.json"
    store = ConversationStore(path)
    chat = store.create()
    chat["messages"] = [{"id": "u", "role": "user", "text": "Paris"}]
    (chat["messages"][0] if field in {"candidates", "error", "resultId"} else chat)[field] = None
    path.write_text(json.dumps({"version": 1, "conversations": [chat]}))
    before = path.read_text()
    with pytest.raises(ValueError, match="left unchanged"):
        ConversationStore(path).list()
    assert path.read_text() == before


def test_history_preserves_existing_format_and_corrupt_file(tmp_path):
    path = tmp_path / "conversations.json"
    store = ConversationStore(path)
    chat = store.create()
    store.update(chat["id"], lambda value: {**value, "messages": [{"id": "u", "role": "user", "text": "Paris"}]})
    restored = ConversationStore(path)
    assert restored.get(chat["id"])["messages"][0]["text"] == "Paris"
    assert "interrupted" in restored.get(chat["id"])["messages"][-1]["text"]
    snapshot = restored.get(chat["id"])
    snapshot["messages"][0]["text"] = "edited"
    assert restored.get(chat["id"])["messages"][0]["text"] == "Paris"
    restored.remove(chat["id"])
    assert ConversationStore(path).list() == []
    path.write_text("broken history")
    broken = ConversationStore(path)
    with pytest.raises(ValueError, match="left unchanged"):
        broken.create()
    assert path.read_text() == "broken history"


async def test_manager_cancellation_deletion_and_context_isolation(tmp_path):
    store = ConversationStore(tmp_path / "conversations.json")
    started = asyncio.Event()
    release = asyncio.Event()

    class Agent:
        def __init__(self, chat):
            self.prior = [m["text"] for m in chat["messages"] if m["role"] == "user"]

        async def run(self, text, settings, progress=None):
            if text == "Long request":
                started.set()
                try:
                    await release.wait()
                except asyncio.CancelledError:
                    await release.wait()  # Simulate a late network response.
                return {"kind": "message", "text": "Late answer"}
            reply = {"kind": "message", "text": "Previous: " + " | ".join(self.prior)}
            self.prior.append(text)
            return reply

    manager = ConversationManager(store, lambda: BASE, Agent)
    a, b = store.create(), store.create()
    await manager.send(a["id"], "Paris")
    assert "Paris" not in (await manager.send(b["id"], "Tokyo"))["text"]
    assert "Paris" in (await manager.send(a["id"], "Tomorrow"))["text"]
    pending = asyncio.create_task(manager.send(a["id"], "Long request"))
    await started.wait()
    manager.cancel(a["id"])
    release.set()
    with pytest.raises(ValueError, match="canceled"):
        await pending
    assert not any(m["text"] == "Late answer" for m in store.get(a["id"])["messages"])
    manager.remove(a["id"])
    assert a["id"] not in [item["id"] for item in store.list()]
    assert "Tokyo" in (await manager.send(b["id"], "Again"))["text"]
