# Python backend migration

The user approved keeping React/Electron and moving the code logic to Python. This records that approved scope; implementation details below are engineering choices.

## Approach

Keep the React interface, isolated preload contract, and Electron window/security controls. Move agent orchestration, provider HTTP calls/discovery, weather validation/formatting, geocoding, MCP tools, settings policy, and conversation persistence/sessions to `python/home_agent/`. Electron owns OS-backed encrypt/decrypt operations only. Python requests those operations over private pipes; no HTTP listener or renderer access to saved keys is introduced.

Alternatives considered: replacing the desktop interface with Python would discard a working UI and was explicitly declined; moving only the MCP server would leave the agent logic in TypeScript and would not satisfy the request.

## Contracts and invariants

- Keep the existing `window.homeAgent` interface and camelCase JSON result shapes.
- Maintain existing version-1 settings/history JSON compatibility, including safeStorage encrypted blobs. Never persist cleartext provider keys.
- Worker uses newline-delimited JSON requests `{id, method, params}` and replies `{id, result}` or `{id, error}`. Progress notifications are `{event:"progress", value}`. Crypto requests are `{cryptoId, operation, value}` with correlated `{cryptoId, result/error}` responses. Stdout is protocol-only.
- Worker starts with `--data-dir`; calls are processed concurrently so cancellation works during an outstanding completion. EOF/shutdown cancels work and closes resources.
- Python uses asyncio, httpx, Pydantic, the official MCP SDK, and zoneinfo. Use Python 3.12 for the development environment and frozen binary.
- Preserve two public MCP tools, ambiguity/coordinate enforcement, date and unit validation, source timestamps, null versus zero, caches, request pacing, eight-round limit, bounded context, cancellation, and deterministic factual answers.
- Python settings policy calls Electron encryption through an async adapter. The standalone MCP server requires no credential store.
- Desktop Python tools use actual MCP initialization/list/call exchanges over SDK memory streams; standalone server supports stdio and external clarification elicitation.
- Packaged macOS builds bundle a PyInstaller worker so the installed app requires no system Python. Development uses `.venv/bin/python`.
- Remove obsolete TypeScript backend implementation and port its meaningful tests; retain renderer presentation helpers and UI tests.

## Ownership

`weather.py`, `services.py`, `mcp_server.py`, `tools.py`: normalized JSON dictionaries; `normalize_weather(raw, location, units, date_request, now)`, `format_weather_answer(result, intent)`, `WeatherServices(client=None, now=None, min_search_interval=1.1)` with `search(query)`, `accept_candidate(id)`, `get_weather(args)`; async context manager `connect_weather_tools(services=None)` yielding `.tools`, async `.call(name,args)`, sync `.select(id)`.

`provider.py`, `prompt.py`, `agent.py`: `provider_endpoint`, `models_endpoint`, `redact_error`, async `list_provider_models(connection, client=None)`, `request_completion(profile,messages,tools,client=None,force_tool=False)`, `test_provider`; `WeatherAgent(tools, client=None, now=None, history=None, initial_weather=None, timezone=None)` with async `run(message,settings,progress=None)`, `select_location(id,settings,progress=None)`, `refresh_weather(settings,progress=None)`.

`settings.py`, `conversations.py`, `worker.py`: backend policy, compatible persistence, request dispatch and task lifecycle. TypeScript `main/backend.ts` owns subprocess correlation/lifecycle and crypto operations. The UI keeps its existing TypeScript view contracts.

## Verification

Port behavioral coverage to pytest with injected clocks and HTTP transports. Keep existing React tests. Add real worker/stdio integration tests, credential compatibility tests, request cancellation/late-reply tests, and packaged desktop smoke checks. Live services/paid LLM calls remain separate from deterministic verification. Update README and repository guide to describe the delivered hybrid architecture.
