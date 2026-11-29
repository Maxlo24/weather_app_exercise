import asyncio
import json

import httpx
import pytest

from home_agent import provider


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("https://api.mistral.ai", "https://api.mistral.ai/v1/models"),
        ("https://EXAMPLE.com:443/sibling/../", "https://example.com/v1/models"),
        ("https://example.com/sibling/%2e%2e/v1", "https://example.com/v1/models"),
        ("https://example.com/sibling/%2E./../v1", "https://example.com/v1/models"),
        ("https://example.com/path with space/v1", "https://example.com/path%20with%20space/v1/models"),
        ("https://example.com/gateway/v1/", "https://example.com/gateway/v1/models"),
        ("http://127.0.0.1:1234/v1/chat/completions", "http://127.0.0.1:1234/v1/models"),
        ("http://[::1]:1234/v1", "http://[::1]:1234/v1/models"),
        ("http://[0:0:0:0:0:0:0:1]:1234/v1", "http://[::1]:1234/v1/models"),
        ("http://127.1:1234/v1", "http://127.0.0.1:1234/v1/models"),
        ("http://2130706433:1234/v1", "http://127.0.0.1:1234/v1/models"),
        ("http://0x7f.1:1234/v1", "http://127.0.0.1:1234/v1/models"),
        ("http://0177.1.:1234/v1", "http://127.0.0.1:1234/v1/models"),
        ("http://%31%32%37.1:1234/v1", "http://127.0.0.1:1234/v1/models"),
        ("https://example.com/v1/models", "https://example.com/v1/models"),
        ("https://example.com/models", "https://example.com/models"),
        ("https://example.com/chat/completions/", "https://example.com/models"),
    ],
)
def test_endpoint_from_root_or_existing_endpoint(url, expected):
    assert provider.models_endpoint(url) == expected
    assert provider.provider_endpoint(url) == expected.removesuffix("models") + "chat/completions"


@pytest.mark.parametrize(
    ("url", "message"),
    [
        ("http://remote.example/v1", "HTTPS"),
        ("http://127.2:1234/v1", "HTTPS"),
        ("http://0x08080808:1234/v1", "HTTPS"),
        ("http://[::ffff:127.0.0.1]:1234/v1", "HTTPS"),
        ("http://127.09:1234/v1", "valid"),
        ("http://localhost%40remote.example/v1", "valid"),
        ("https://example.com:99999/v1", "valid"),
        ("https://key@example.com/v1", "credentials"),
        ("https://example.com/v1?key=secret", "query strings"),
        ("https://example.com/v1#secret", "fragments"),
    ],
)
def test_endpoint_rejects_unsafe_urls(url, message):
    with pytest.raises(ValueError, match=message):
        provider.provider_endpoint(url)


async def test_model_discovery_authenticates_and_preserves_reported_capabilities():
    def respond(request):
        assert request.url == "https://example.com/v1/models"
        assert request.method == "GET"
        assert request.headers["Authorization"] == "Bearer fixture-key"
        return httpx.Response(200, json={"data": [
            {"id": " zeta "},
            {"id": "alpha", "name": "Alpha",
             "capabilities": {"completion_chat": True, "function_calling": True}},
            {"id": "alpha"},
            {"id": "embedding", "capabilities": {"completion_chat": False, "function_calling": False}},
        ]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        models = await provider.list_provider_models(
            {"baseURL": "https://example.com/v1", "apiKey": "fixture-key"}, client,
        )
    assert models == [
        {"id": "alpha", "name": "Alpha", "supportsChat": True, "supportsTools": True},
        {"id": "embedding", "supportsChat": False, "supportsTools": False},
        {"id": "zeta"},
    ]


async def test_only_loopback_discovery_allows_missing_credentials():
    requests = []

    def respond(request):
        requests.append(request)
        return httpx.Response(200, json={"data": [{"id": "local-model"}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with pytest.raises(ValueError, match="API key"):
            await provider.list_provider_models({"baseURL": "https://example.com/v1"}, client)
        assert requests == []
        assert await provider.list_provider_models(
            {"baseURL": "http://127.1:1234/v1"}, client,
        ) == [{"id": "local-model"}]
    assert len(requests) == 1
    assert str(requests[0].url) == "http://127.0.0.1:1234/v1/models"
    assert "Authorization" not in requests[0].headers


@pytest.mark.parametrize(
    ("status", "body", "message"),
    [
        (401, "fixture-secret", "authentication"),
        (404, "", "model list"),
        (429, "", "rate limit"),
        (200, '{"data":[]}', "no models"),
        (200, '{"data":[{"id":null}]}', "invalid model list"),
        (200, "not json", "invalid model list"),
    ],
)
async def test_model_discovery_safely_reports_failures(status, body, message):
    connection = {"baseURL": "https://example.com/v1", "apiKey": "fixture-secret"}
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(status, text=body)),
    ) as client:
        with pytest.raises(ValueError, match=message) as error:
            await provider.list_provider_models(connection, client)
    assert "fixture-secret" not in str(error.value)


async def test_provider_credentials_are_never_forwarded_to_redirects():
    requested = []

    def respond(request):
        requested.append(request.url.host)
        return httpx.Response(307, headers={"Location": "https://redirect.example/v1"})

    connection = {"baseURL": "https://example.com/v1", "apiKey": "fixture-secret"}
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(respond), follow_redirects=True,
    ) as client:
        with pytest.raises(ValueError, match="redirect"):
            await provider.list_provider_models(connection, client)
        with pytest.raises(ValueError, match="redirect"):
            await provider.request_completion({**connection, "model": "fixture"}, [], [], client)
    assert requested == ["example.com", "example.com"]


PROFILE = {
    "baseURL": "https://example.com/v1", "apiKey": "fixture-secret",
    "model": "fixture-model", "type": "mistral",
}


@pytest.mark.parametrize(
    ("message", "error"),
    [
        ({"content": "hello"}, "tool calling"),
        ({"tool_calls": [{"id": "1", "type": "function",
                          "function": {"name": "connection_check", "arguments": "bad json"}}]},
         "invalid tool arguments"),
        ({"tool_calls": [{"id": "1", "type": "function",
                          "function": {"name": "connection_check", "arguments": '{"ok":1}'}}]},
         "invalid result"),
        ({"tool_calls": [{"id": "1", "type": "function",
                          "function": {"name": "connection_check", "arguments": '{"ok":true}'}}]},
         None),
    ],
)
async def test_connection_check_requires_a_real_successful_tool_call(message, error):
    def respond(request):
        assert request.headers["Authorization"] == "Bearer fixture-secret"
        body = json.loads(request.content)
        assert body["model"] == "fixture-model"
        assert body["tool_choice"] == "required"
        assert body["parallel_tool_calls"] is False
        assert body["max_tokens"] == 1200
        assert body["tools"][0]["function"]["name"] == "connection_check"
        return httpx.Response(200, json={"choices": [{"message": message}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        if error:
            with pytest.raises(ValueError, match=error):
                await provider.test_provider(PROFILE, client)
        else:
            assert "tool calling work" in await provider.test_provider(PROFILE, client)


@pytest.mark.parametrize(
    ("response", "message"),
    [
        (httpx.Response(401, text="fixture-secret"), "authentication"),
        (httpx.Response(200, json={"choices": []}), "invalid chat-completions"),
        (httpx.Response(200, json={"choices": [{"message": {"tool_calls": None}}]}),
         "invalid chat-completions"),
        (httpx.Response(200, json={"choices": [{"message": {"content": 42}}]}),
         "invalid chat-completions"),
    ],
)
async def test_completion_errors_do_not_expose_untrusted_payloads(response, message):
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: response)) as client:
        with pytest.raises(ValueError, match=message) as error:
            await provider.request_completion(PROFILE, [], [], client)
    assert "fixture-secret" not in str(error.value)


async def test_completion_uses_bounded_http_timeout_without_exposing_transport_error():
    def time_out(request):
        assert request.extensions["timeout"]["read"] == 45
        raise httpx.ReadTimeout("fixture-secret", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(time_out)) as client:
        with pytest.raises(ValueError, match="timed out") as error:
            await provider.request_completion(PROFILE, [], [], client)
    assert "fixture-secret" not in str(error.value)


async def test_completion_cancellation_interrupts_the_in_flight_request():
    started = asyncio.Event()
    stopped = asyncio.Event()

    async def wait(request):
        started.set()
        try:
            await asyncio.Future()
        finally:
            stopped.set()

    async with httpx.AsyncClient(transport=httpx.MockTransport(wait)) as client:
        task = asyncio.create_task(provider.request_completion(PROFILE, [], [], client))
        await asyncio.wait_for(started.wait(), 1)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert stopped.is_set()


def test_redaction_removes_known_keys_and_token_patterns():
    message = provider.redact_error(
        ValueError("fixture-secret bearer other-key sk-abcdef1234 " + "x" * 1000),
        ["fixture-secret"],
    )
    assert message.startswith("[redacted] Bearer [redacted] [redacted]")
    assert len(message) == 700
