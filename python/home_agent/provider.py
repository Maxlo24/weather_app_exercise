import asyncio
from collections.abc import Iterable
from contextlib import nullcontext
from ipaddress import IPv4Address, IPv6Address
import json
import re
from typing import Annotated, Literal
from urllib.parse import unquote, urlsplit

import httpx
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError


_LOOPBACK = {"localhost", "127.0.0.1", "::1"}
_INVALID_URL = "Enter a valid provider base URL."
_REDIRECT = "The provider returned a redirect. Check the base URL in Settings."
_NETWORK_ERROR = "Cannot reach the provider. Check your internet connection and base URL."
_IPV4_PART = re.compile(r"(?:[0-9]+|0x[0-9a-f]*)")
_ENCODED_DOT_SEGMENTS = {"%2e": ".", ".%2e": "..", "%2e.": "..", "%2e%2e": ".."}


class _ProviderPayload(BaseModel):
    """Shared strict validation rules for provider response payloads."""

    model_config = ConfigDict(strict=True)


class _FunctionCall(_ProviderPayload):
    """Validated function name and JSON argument string from a provider."""

    name: str = Field(min_length=1)
    arguments: str = Field(max_length=20_000)


class _ToolCall(_ProviderPayload):
    """Validated function tool call with its provider-issued identifier."""

    id: str = Field(min_length=1)
    type: Literal["function"]
    function: _FunctionCall


class _Reply(_ProviderPayload):
    """Assistant message content and optional requested tool calls."""

    content: str | None = None
    tool_calls: list[_ToolCall] = Field(default_factory=list, max_length=8)


class _Choice(_ProviderPayload):
    """A single message choice returned by the provider."""

    message: _Reply


class _Completion(_ProviderPayload):
    """Chat-completion response containing at least one choice."""

    choices: list[_Choice] = Field(min_length=1)


class _ModelEntry(_ProviderPayload):
    """A discovered model identifier and optional capability metadata."""

    id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]
    name: str | None = Field(default=None, max_length=500)
    capabilities: object = None


class _ModelList(_ProviderPayload):
    """Validated response from the provider's model-list endpoint."""

    data: list[_ModelEntry] = Field(max_length=10_000)


class _Capabilities(_ProviderPayload):
    """Optional provider flags for chat completion and function calling."""

    completion_chat: bool = False
    function_calling: bool = False


def _parse_ipv4_part(value: str) -> int:
    """Parse a browser-compatible decimal, octal, or hexadecimal IPv4 part."""
    if value.startswith("0x"):
        return int(value[2:] or "0", 16)
    base = 8 if len(value) > 1 and value.startswith("0") else 10
    return int(value, base)


def _canonical_host(host: str, ipv6: bool) -> str:
    """Normalize host spelling before applying provider destination policy."""
    if ipv6:
        if "%" in host:
            raise ValueError(_INVALID_URL)
        return IPv6Address(host).compressed

    host = unquote(host, errors="strict").lower()
    if re.search(r"[%\x00-\x20\x7f#/:<>?@\[\]\\^|]", host) or any(c.isspace() for c in host):
        raise ValueError(_INVALID_URL)
    parts = host.removesuffix(".").split(".")
    if not _IPV4_PART.fullmatch(parts[-1]):
        return host
    # Legacy browser URLs also accept shortened, octal, and hexadecimal IPv4 addresses.
    if len(parts) > 4 or any(not _IPV4_PART.fullmatch(part) for part in parts):
        raise ValueError(_INVALID_URL)
    *prefix, last = map(_parse_ipv4_part, parts)
    if any(value > 255 for value in prefix) or last >= 256 ** (4 - len(prefix)):
        raise ValueError(_INVALID_URL)
    return str(IPv4Address(last + sum(value << (24 - 8 * index) for index, value in enumerate(prefix))))


def _endpoint(base_url: str, endpoint: str) -> str:
    """Validate a base URL and build its canonical provider endpoint."""
    if not isinstance(base_url, str):
        raise ValueError(_INVALID_URL)
    root = base_url.strip()
    if re.search(r"[\\\x00-\x1f\x7f]", root):
        raise ValueError(_INVALID_URL)
    try:
        parts = urlsplit(root)
        host = parts.hostname
        port = parts.port
    except ValueError:
        raise ValueError(_INVALID_URL) from None
    if not host or port == 0:
        raise ValueError(_INVALID_URL)
    if "@" in parts.netloc or "?" in root or "#" in root:
        raise ValueError("Provider URLs must not contain credentials, query strings, or fragments.")
    ipv6 = parts.netloc.startswith("[")
    if ipv6 and not re.fullmatch(r"\[[^\]]+\](?::[0-9]*)?", parts.netloc):
        raise ValueError(_INVALID_URL)
    try:
        host = _canonical_host(host, ipv6)
    except ValueError:
        raise ValueError(_INVALID_URL) from None
    if parts.scheme != "https" and not (parts.scheme == "http" and host in _LOOPBACK):
        raise ValueError("Use HTTPS for remote providers. HTTP is allowed only for localhost.")
    authority = f"[{host}]" if ipv6 else host
    if port is not None:
        authority += f":{port}"
    path = "/".join(_ENCODED_DOT_SEGMENTS.get(segment.lower(), segment) for segment in parts.path.split("/"))
    try:
        url = httpx.URL(parts._replace(netloc=authority, path=path).geturl())
    except (httpx.InvalidURL, UnicodeError):
        raise ValueError(_INVALID_URL) from None
    path = url.raw_path.rstrip(b"/")
    if path.endswith(b"/chat/completions"):
        path = path.removesuffix(b"/chat/completions")
    elif path.endswith(b"/models"):
        path = path.removesuffix(b"/models")
    elif not path:
        path = b"/v1"
    return str(url.copy_with(raw_path=path.rstrip(b"/") + endpoint.encode("ascii")))


def provider_endpoint(base_url: str) -> str:
    """Return the validated chat-completions endpoint for a provider URL."""
    return _endpoint(base_url, "/chat/completions")


def models_endpoint(base_url: str) -> str:
    """Return the validated model-discovery endpoint for a provider URL."""
    return _endpoint(base_url, "/models")


def redact_error(error: object, secrets: Iterable[str] = ()) -> str:
    """Remove configured secrets and common key patterns from error text."""
    message = str(error) if isinstance(error, Exception) else "Something went wrong. Please retry."
    for secret in sorted(filter(None, secrets), key=len, reverse=True):
        message = message.replace(secret, "[redacted]")
    message = re.sub(r"Bearer\s+\S+", "Bearer [redacted]", message, flags=re.IGNORECASE)
    return re.sub(r"sk-[\w-]{8,}", "[redacted]", message)[:700]


def _auth_headers(endpoint: str, api_key: str | None, missing_message: str) -> dict[str, str]:
    """Build bearer headers, allowing missing keys only for loopback providers."""
    if not api_key and urlsplit(endpoint).hostname not in _LOOPBACK:
        raise ValueError(missing_message)
    return {"Authorization": f"Bearer {api_key}"} if api_key else {}


async def _request(
    client: httpx.AsyncClient | None, method: str, endpoint: str, headers: dict[str, str],
    *, timeout: float, timeout_message: str, body: dict | None = None,
) -> httpx.Response:
    """Send a bounded provider request with redirect and cancellation checks."""
    resource = nullcontext(client) if client is not None else httpx.AsyncClient()
    try:
        async with resource as active_client:
            async with asyncio.timeout(timeout) as deadline:
                response = await active_client.request(
                    method, endpoint, headers=headers, json=body,
                    follow_redirects=False, timeout=timeout,
                )
            if deadline.expired():
                raise TimeoutError
    except (TimeoutError, httpx.TimeoutException):
        raise ValueError(timeout_message) from None
    except (UnicodeError, httpx.HTTPError):
        raise ValueError(_NETWORK_ERROR) from None

    task = asyncio.current_task()
    if task is not None and task.cancelling():
        raise asyncio.CancelledError
    if response.is_redirect:
        raise ValueError(_REDIRECT)
    return response


async def list_provider_models(
    connection: dict, client: httpx.AsyncClient | None = None,
) -> list[dict]:
    """Discover, validate, and deduplicate the provider's available models."""
    endpoint = models_endpoint(connection.get("baseURL"))
    headers = _auth_headers(endpoint, connection.get("apiKey"), "Enter an API key before loading models.")
    response = await _request(
        client, "GET", endpoint, {"Accept": "application/json", **headers},
        timeout=15, timeout_message="Loading models timed out. Check your connection and retry.",
    )
    status = response.status_code
    if status in (401, 403):
        raise ValueError("Provider authentication failed. Check the URL, API key, and account permissions.")
    if status in (404, 405, 501):
        raise ValueError(
            "This provider does not expose a model list at this URL. Check the base URL or enter a model ID manually."
        )
    if status == 429:
        raise ValueError("Provider rate limit reached. Please wait before loading models again.")
    if not response.is_success:
        raise ValueError(f"Could not load models (HTTP {status}). Check the URL or retry later.")
    try:
        entries = _ModelList.model_validate_json(response.content).data
    except ValidationError:
        raise ValueError(
            "The provider returned an invalid model list. Enter a model ID manually or check API compatibility."
        ) from None
    if not entries:
        raise ValueError("Connected, but no models are available to this API key. Check your account permissions.")

    models = {}
    for entry in entries:
        if entry.id in models:
            continue
        model = {"id": entry.id}
        if entry.name:
            model["name"] = entry.name
        try:
            capabilities = _Capabilities.model_validate(entry.capabilities).model_dump(exclude_unset=True)
        except ValidationError:
            capabilities = {}
        for capability, key in (("completion_chat", "supportsChat"), ("function_calling", "supportsTools")):
            if capability in capabilities:
                model[key] = capabilities[capability]
        models[entry.id] = model
    return [models[model_id] for model_id in sorted(models, key=str.casefold)]


async def request_completion(
    profile: dict, messages: list[dict], tools: list[dict],
    client: httpx.AsyncClient | None = None, force_tool: bool = False,
) -> dict:
    """Request a chat completion and validate its assistant tool-call payload."""
    endpoint = provider_endpoint(profile.get("baseURL"))
    model = profile.get("model")
    if not isinstance(model, str) or not model.strip():
        raise ValueError("Choose a model in Settings.")
    headers = _auth_headers(endpoint, profile.get("apiKey"), "Add an API key for this provider in Settings.")
    body = {
        "model": model, "messages": messages, "tools": tools,
        "tool_choice": "required" if force_tool else "auto", "parallel_tool_calls": False,
    }
    if profile.get("type") == "mistral":
        body["max_tokens"] = 1200
    response = await _request(
        client, "POST", endpoint, {"Content-Type": "application/json", **headers},
        timeout=45, timeout_message="Provider request timed out. Please retry.", body=body,
    )
    status = response.status_code
    if status in (401, 403):
        raise ValueError("Provider authentication failed. Check your API key and model access in Settings.")
    if status == 404:
        raise ValueError("Provider endpoint or model was not found. Check the base URL and model ID in Settings.")
    if status == 429:
        raise ValueError("Provider rate limit or quota reached. Please wait or check your account.")
    if not response.is_success:
        raise ValueError(f"Provider request failed (HTTP {status}). Check model/tool-calling compatibility in Settings.")
    try:
        message = _Completion.model_validate_json(response.content).choices[0].message
    except ValidationError:
        raise ValueError(
            "Provider returned an invalid chat-completions response. Choose a compatible tool-calling model."
        ) from None
    reply = {"role": "assistant", "content": message.content}
    if "tool_calls" in message.model_fields_set:
        reply["tool_calls"] = [call.model_dump() for call in message.tool_calls]
    return reply


async def test_provider(profile: dict, client: httpx.AsyncClient | None = None) -> str:
    """Verify authentication and tool calling with a harmless connection check."""
    reply = await request_completion(
        profile,
        [{"role": "user", "content": "Call connection_check with ok=true. Do not write prose."}],
        [{
            "type": "function", "function": {
                "name": "connection_check", "description": "Verify tool calling without side effects.",
                "parameters": {
                    "type": "object", "properties": {"ok": {"type": "boolean"}},
                    "required": ["ok"], "additionalProperties": False,
                },
            },
        }],
        client, force_tool=True,
    )
    calls = reply.get("tool_calls", [])
    if len(calls) != 1 or calls[0]["function"]["name"] != "connection_check":
        raise ValueError("Connected, but the model did not use tool calling. Choose a tool-capable model.")
    try:
        args = json.loads(calls[0]["function"]["arguments"])
    except (ValueError, RecursionError):
        raise ValueError("Connected, but the model returned invalid tool arguments.") from None
    if not isinstance(args, dict) or args.get("ok") is not True:
        raise ValueError("Connected, but tool calling returned an invalid result.")
    return "Connected. Authentication, model access, and tool calling work."
