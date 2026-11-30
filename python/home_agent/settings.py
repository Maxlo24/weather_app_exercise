"""Provider preferences; native encryption is supplied by the Electron host."""

import copy
import json
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from .provider import provider_endpoint
from .storage import write_json

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class Profile(BaseModel):
    """Validated named LLM provider configuration and optional API key."""

    model_config = ConfigDict(strict=True)
    id: Name
    name: Name
    type: Literal["mistral", "custom"]
    baseURL: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    model: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]
    apiKey: Annotated[str, StringConstraints(strip_whitespace=True, max_length=8000)] | None = None


class SettingsModel(BaseModel):
    """Validated provider profiles, active provider, and unit preferences."""

    model_config = ConfigDict(strict=True)
    providers: list[Profile] = Field(min_length=1, max_length=8)
    activeProviderId: str = Field(max_length=80)
    units: Literal["metric", "imperial"]


def defaults() -> dict:
    """Return fresh default provider and unit settings."""
    return {"activeProviderId": "mistral", "units": "metric", "providers": [{"id": "mistral", "name": "Mistral", "type": "mistral", "baseURL": "https://api.mistral.ai/v1", "model": "mistral-small-latest"}]}


def validate_settings(value: dict) -> dict:
    """Validate preferences, unique provider IDs, and destination URLs."""
    try:
        parsed = SettingsModel.model_validate(value).model_dump(exclude_none=True)
    except ValueError:
        raise ValueError("Check provider names, model IDs, and unit settings. At least one provider is required.") from None
    ids = [item["id"] for item in parsed["providers"]]
    if len(set(ids)) != len(ids) or parsed["activeProviderId"] not in ids:
        raise ValueError("Select a valid, unique active provider.")
    for profile in parsed["providers"]:
        provider_endpoint(profile["baseURL"])
    return parsed


class SettingsStore:
    """Manage preferences and credentials using Electron's native crypto adapter."""

    def __init__(self, path: Path, crypto):
        """Initialize default settings and the host-provided crypto callback."""
        self.path = path
        self.crypto = crypto
        self.settings = defaults()
        self.encrypted = False

    async def load(self):
        """Restore preferences and decrypt saved keys through the native host."""
        self.encrypted = bool(await self.crypto("available"))
        try:
            if not self.path.exists():
                return
            persisted = json.loads(self.path.read_text(encoding="utf-8"))
            self.settings = validate_settings(persisted["settings"])
            secrets = persisted.get("secrets")
            if not isinstance(secrets, dict):
                secrets = {}
            for profile in self.settings["providers"]:
                profile.pop("apiKey", None)  # Never accept persisted plaintext credentials.
                ciphertext = secrets.get(profile["id"])
                if self.encrypted and isinstance(ciphertext, str):
                    try:
                        profile["apiKey"] = await self.crypto("decrypt", ciphertext)
                    except Exception:
                        pass  # An inaccessible/replaced keychain requires key entry again.
        except (ValueError, KeyError, TypeError, OSError):
            self.settings = defaults()

    def private_settings(self):
        """Return an independent settings copy including in-memory API keys."""
        return copy.deepcopy(self.settings)

    def public_settings(self):
        """Return settings with key-presence flags instead of API key values."""
        result = self.private_settings()
        result["credentialStorage"] = "encrypted" if self.encrypted else "session"
        for profile in result["providers"]:
            profile["hasKey"] = bool(profile.pop("apiKey", None))
        return result

    def _credentials(self, profile):
        """Reuse a saved key only for the same provider ID and destination."""
        previous = next((p for p in self.settings["providers"] if p["id"] == profile["id"]), None)
        if "apiKey" not in profile and previous and provider_endpoint(previous["baseURL"]) == provider_endpoint(profile["baseURL"]):
            if "apiKey" in previous:
                profile["apiKey"] = previous["apiKey"]
        return profile

    def profile_for_test(self, value):
        """Validate unsaved provider settings and apply destination-bound keys."""
        try:
            profile = Profile.model_validate(value).model_dump(exclude_none=True)
        except ValueError:
            raise ValueError("Check the provider configuration.") from None
        provider_endpoint(profile["baseURL"])
        return self._credentials(profile)

    def connection_for_models(self, value):
        """Prepare discovery credentials without requiring a selected model."""
        # Discovery deliberately does not require a model ID.
        if not isinstance(value, dict):
            raise ValueError("Check the provider connection.")
        profile = self.profile_for_test({**value, "name": "Discovery", "type": "custom", "model": "discovery"})
        return {key: profile[key] for key in ("id", "baseURL", "apiKey") if key in profile}

    async def save(self, value):
        """Persist validated preferences with native-encrypted credential blobs."""
        next_settings = validate_settings(value)
        secrets = {}
        for profile in next_settings["providers"]:
            self._credentials(profile)
            if profile.get("apiKey") and self.encrypted:
                secrets[profile["id"]] = await self.crypto("encrypt", profile["apiKey"])
        public = copy.deepcopy(next_settings)
        for profile in public["providers"]:
            profile.pop("apiKey", None)
        write_json(self.path, {"version": 1, "settings": public, "secrets": secrets})
        self.settings = next_settings
        return self.public_settings()
