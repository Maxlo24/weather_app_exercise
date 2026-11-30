"""Local history and per-conversation Python agent lifecycle."""

import asyncio
import copy
import json
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from .history_schema import Conversation, History
from .provider import redact_error
from .storage import write_json


def instant(now):
    """Format the supplied clock's current time as a UTC timestamp."""
    return now().astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def wire(model):
    """Serialize a validated record while omitting unset optional fields."""
    # Omit absent optional properties, but retain explicit result:null.
    return model.model_dump(exclude_unset=True)


class ConversationStore:
    """Validate and persist local conversation records in version-1 JSON."""

    def __init__(self, path: Path, now=None):
        """Load history and mark any unfinished user request as interrupted."""
        self.path = path
        self.now = now or (lambda: datetime.now(UTC))
        self.conversations = {}
        self.load_error = None
        try:
            if not path.exists():
                return
            history = History.model_validate(json.loads(path.read_text(encoding="utf-8")))
            self.conversations = {chat.id: wire(chat) for chat in history.conversations}
            if len(self.conversations) != len(history.conversations):
                raise ValueError("Duplicate IDs")
            for chat in self.conversations.values():
                if chat["messages"] and chat["messages"][-1]["role"] == "user":
                    chat["messages"].append({"id": str(uuid4()), "role": "assistant", "text": "The previous request was interrupted. Ask again to continue.", "error": True})
        except (ValueError, KeyError, TypeError, OSError):
            self.load_error = "Saved conversations could not be read. The history file has been left unchanged."

    def _check(self):
        """Reject operations when saved history could not be loaded safely."""
        if self.load_error:
            raise ValueError(self.load_error)

    def _commit(self, value):
        """Persist the next history snapshot before replacing in-memory state."""
        self._check()
        write_json(self.path, {"version": 1, "conversations": list(value.values())})
        self.conversations = value

    def list(self):
        """Return nonempty conversation summaries, newest activity first."""
        self._check()
        return [{**{key: chat[key] for key in ("id", "title", "createdAt", "updatedAt")}, "messageCount": len(chat["messages"])} for chat in sorted(self.conversations.values(), key=lambda c: c["updatedAt"], reverse=True) if chat["messages"]]

    def get(self, id):
        """Return an independent copy of an existing conversation."""
        self._check()
        if id not in self.conversations:
            raise ValueError("This conversation no longer exists. Start a new conversation.")
        return copy.deepcopy(self.conversations[id])

    def create(self):
        """Persist and return a new empty conversation."""
        timestamp = instant(self.now)
        chat = {"id": str(uuid4()), "title": "New conversation", "createdAt": timestamp, "updatedAt": timestamp, "messages": [], "result": None}
        self._commit({**self.conversations, chat["id"]: chat})
        return copy.deepcopy(chat)

    def update(self, id, change):
        """Validate and persist a changed conversation with a fresh timestamp."""
        changed = {**change(self.get(id)), "updatedAt": instant(self.now)}
        value = wire(Conversation.model_validate(changed))
        self._commit({**self.conversations, id: value})
        return copy.deepcopy(value)

    def remove(self, id):
        """Remove a conversation from local history."""
        self._commit({key: value for key, value in self.conversations.items() if key != id})


class ConversationManager:
    """Manage per-conversation agent sessions, requests, and cancellation."""

    def __init__(self, store, get_settings, make_agent, on_progress=None):
        """Connect history storage to settings, agent creation, and progress updates."""
        self.store, self.get_settings, self.make_agent = store, get_settings, make_agent
        self.on_progress = on_progress
        self.sessions = {}
        self.active = {}

    @property
    def busy(self):
        """Report whether any conversation request is running."""
        return bool(self.active)

    def open(self, id):
        """Reopen a conversation and reset its idle agent session."""
        if id not in self.active:
            self.sessions.pop(id, None)
        return self.store.get(id)

    def _session(self, id):
        """Create or reuse the agent session for a conversation."""
        if id not in self.sessions:
            self.sessions[id] = {"agent": self.make_agent(self.store.get(id)), "pending": False}
        return self.sessions[id]

    async def send(self, id, message):
        """Validate a user message and run it in its conversation."""
        if not isinstance(message, str) or not message.strip() or len(message) > 4000:
            raise ValueError("Enter a question up to 4,000 characters.")
        return await self._run(id, message.strip(), lambda session, settings, progress: session["agent"].run(message.strip(), settings, progress))

    async def select(self, id, candidate_id):
        """Continue a clarification using one of the current location choices."""
        chat = self.store.get(id)
        candidates = next((m.get("candidates", []) for m in chat["messages"] if m["id"] == chat.get("pendingId")), [])
        candidate = next((c for c in candidates if c["id"] == candidate_id), None)
        if not candidate:
            raise ValueError("Choose one of the current locations or ask again.")
        return await self._run(id, candidate["label"], lambda session, settings, progress: session["agent"].select_location(candidate_id, settings, progress) if session["pending"] else session["agent"].run(candidate["label"], settings, progress))

    async def refresh(self, id):
        """Refresh the conversation's latest weather result."""
        if not self.store.get(id).get("result"):
            raise ValueError("Ask for weather before refreshing a result.")
        return await self._run(id, None, lambda session, settings, progress: session["agent"].refresh_weather(settings, progress))

    async def _run(self, id, user_text, operation):
        """Persist a turn while guarding against cancellation and late replies."""
        if id in self.active:
            raise ValueError("A request is already running in this conversation.")
        session, task, settings = self._session(id), asyncio.current_task(), self.get_settings()
        self.active[id] = task

        def progress(value):
            """Forward progress only while this task still owns the request."""
            if self.active.get(id) is task and self.on_progress:
                self.on_progress(id, value)

        try:
            def begin(chat):
                """Record the new question and clear the previous result state."""
                if not chat["messages"] and user_text:
                    chat["title"] = " ".join(user_text.split())[:72]
                if user_text:
                    chat["messages"].append({"id": str(uuid4()), "role": "user", "text": user_text})
                chat["result"] = None
                chat.pop("pendingId", None)
                chat.pop("intent", None)
                return chat
            self.store.update(id, begin)
            reply = await operation(session, settings, progress)
            if self.active.get(id) is not task or id not in self.store.conversations or task.cancelling():
                raise asyncio.CancelledError()

            def finish(chat):
                """Store the assistant reply and its weather or clarification state."""
                message = {"id": str(uuid4()), "role": "assistant", "text": reply["text"]}
                if reply["kind"] == "clarification":
                    message["candidates"] = reply["candidates"]
                    chat["pendingId"] = message["id"]
                elif reply["kind"] == "weather":
                    message["resultId"] = reply["result"]["id"]
                    chat["result"], chat["intent"] = reply["result"], reply["intent"]
                chat["messages"].append(message)
                return chat
            self.store.update(id, finish)
            session["pending"] = reply["kind"] == "clarification"
            return reply
        except asyncio.CancelledError:
            raise ValueError("Request canceled.") from None
        except Exception as error:
            if self.active.get(id) is not task:
                raise ValueError("Request canceled.") from None
            self.sessions.pop(id, None)
            text = redact_error(error, [p.get("apiKey", "") for p in settings["providers"]])
            if id in self.store.conversations:
                self._append_error(id, text)
            raise ValueError(text) from None
        finally:
            if self.active.get(id) is task:
                self.active.pop(id, None)

    def _append_error(self, id, text):
        """Append an assistant error message and clear pending clarification."""
        def change(chat):
            """Apply the error message to a conversation snapshot."""
            chat.pop("pendingId", None)
            chat["messages"].append({"id": str(uuid4()), "role": "assistant", "text": text, "error": True})
            return chat
        self.store.update(id, change)

    def cancel(self, id):
        """Record cancellation and abort the conversation's active task."""
        task = self.active.get(id)
        if not task:
            return
        try:
            if id in self.store.conversations:
                self._append_error(id, "Request canceled.")
        finally:
            self.active.pop(id, None)
            self.sessions.pop(id, None)
            task.cancel()

    def remove(self, id):
        """Delete history and discard any active request and agent session."""
        self.store.remove(id)
        task = self.active.pop(id, None)
        self.sessions.pop(id, None)
        if task:
            task.cancel()

    def cancel_all(self):
        """Cancel all active conversations during shutdown."""
        for id in list(self.active):
            try:
                self.cancel(id)
            except OSError:
                pass
