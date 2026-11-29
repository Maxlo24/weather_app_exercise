# Home Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Deliver the approved weather agent as a runnable macOS application.

**Architecture:** A React renderer uses a narrow Electron preload bridge. The main process owns settings, provider requests, and an agent connected to a real MCP weather server through in-memory transport. Shared validated weather results drive both cards and factual answers.

**Tech Stack:** TypeScript, Electron, React, Vite, Leaflet, MCP TypeScript SDK, Zod, Vitest, electron-builder.

**Spec:** `docs/superpowers/specs/2026-11-29-home-agent-design.md`

## Global Constraints

- Use Nominatim for explicit location searches and Open-Meteo for weather; public Nominatim requests start at least one second apart.
- Tool names are `search_locations` and `get_weather`; enforce accepted resolution IDs.
- Relative dates use the resolved location timezone; units and missing values must remain accurate.
- Credentials stay in the main process, encrypted using safeStorage or held only in memory.
- Package a local macOS `.app`; signing/notarization is outside scope.
- Preserve the user's `PROMPT.md`; no publishing, remote writes, or changes to existing commits.

## Review Focus

- A canceled request must never replace a later result (Tasks 3 and 5).
- An ambiguous token must not allow arbitrary-coordinate weather (Task 2).
- A local calendar date must survive DST/year boundaries without UTC conversion (Task 1).
- Malformed or non-tool provider replies must yield useful errors, not invented weather (Task 3).
- Editing a saved provider must preserve its key unless explicitly replaced/deleted (Task 4).

### Task 1: Weather contracts and interpretation

**Files:** `package.json`, build/TypeScript/Vite config, `src/shared/types.ts`, `src/shared/weather.ts`, `tests/weather.test.ts`.

**Interfaces:** `WeatherResult`, `LocationCandidate`, `Settings`, `AgentReply`, `DateRequest`; `localDate(now, timezone)`, `resolveDate(request, now, timezone)`, `normalizeWeather(raw, location, units, date, now)`, `formatWeatherAnswer(result, intent)`.

- [x] Write behavior tests for timezone/year/DST date resolution, unsupported dates, missing versus zero precipitation, malformed arrays, and units/answer consistency.
- [x] Run `npm test -- tests/weather.test.ts`; expect RED before implementation.
- [x] Implement the shared contracts, strict data normalization, and factual answer formatter.
- [x] Run the same tests; expect all PASS.

### Task 2: Weather services and actual MCP transport

**Files:** `src/mcp/services.ts`, `src/mcp/server.ts`, `src/mcp/client.ts`, `src/mcp/stdio.ts`, `tests/mcp.test.ts`.

**Interfaces:** `WeatherServices` accepts injected fetch/clock; `createWeatherServer(services)`; `connectWeatherTools(services)` returns client, tools, selection method, and cleanup. Tools return structured JSON conforming to Task 1.

- [x] Test actual MCP initialize/list/call through SDK, clear versus ambiguous geocoding, token/coordinate validation, service failures, and missing values using injected HTTP responses.
- [x] Run `npm test -- tests/mcp.test.ts`; expect RED.
- [x] Implement cached/rate-limited geocoding, Open-Meteo requests, resolution registry, MCP tools, in-memory client, and stdio entry. Support negotiated elicitation in stdio; desktop selection uses a trusted bridge method.
- [x] Run `npm test`; expect all PASS.

### Task 3: Provider client and tool-calling agent

**Files:** `src/agent/provider.ts`, `src/agent/prompt.ts`, `src/agent/agent.ts`, `tests/agent.test.ts`.

**Interfaces:** `providerEndpoint(baseURL)`, `requestCompletion(profile, messages, tools, signal)`, `testProvider(profile)`, `WeatherAgent.run(message, settings, signal, onProgress): Promise<AgentReply>`, `WeatherAgent.selectLocation(id, ...)`.

- [x] Test endpoint normalization; real agent with fake HTTP provider and actual MCP transport for both examples, ambiguity continuation, follow-up context, malformed calls, loop bounds, cancellation, and secret redaction.
- [x] Run `npm test -- tests/agent.test.ts`; expect RED.
- [x] Implement dynamic system prompt, bounded protocol loop, provider tool conversion, deterministic factual answers, and recoverable failures.
- [x] Run `npm test`; expect all PASS.

### Task 4: Desktop boundary and settings

**Files:** `src/main/settings.ts`, `src/main/index.ts`, `src/preload/index.ts`, `src/shared/bridge.ts`, `tests/settings.test.ts`.

**Interfaces:** typed `HomeAgentBridge` exposes settings read/save/test, chat/send/select/cancel, progress subscriptions. Settings read exposes key-presence state only; `SettingsStore` consumes encryption and filesystem boundaries.

- [x] Test encrypted persistence, session-only fallback, preserve/replace/delete key operations, invalid URLs/units/profiles, and error redaction.
- [x] Run `npm test -- tests/settings.test.ts`; expect RED.
- [x] Implement settings store, validated IPC with trusted-sender checks, application protocol/assets, safe navigation, and preload bridge.
- [x] Run `npm test` and `npm run typecheck`; expect PASS.

### Task 5: Chat/results UI

**Files:** `src/renderer/{main.tsx,App.tsx,Settings.tsx,WeatherCards.tsx,LocationMap.tsx,styles.css}`, `index.html`, `tests/ui.test.tsx`.

**Interfaces:** UI uses only `HomeAgentBridge` and Task 1 result types; no renderer weather/provider requests. Conversation entries retain result IDs; current turn owns the results pane.

- [x] Write interaction tests for the centered start, setup required, submit-to-workspace, clarification choice, shared result rendering, cancellation, errors, and settings validation.
- [x] Run `npm test -- tests/ui.test.tsx`; expect RED.
- [x] Implement the Mistral-inspired cream/orange interface, responsive layout, accessible settings and states, current/forecast cards, and attributed Leaflet map.
- [x] Run `npm test`, `npm run typecheck`, and `npm run build`; expect PASS. Inspect actual UI screenshots at desktop/narrow sizes.

### Task 6: Packaging, documentation, and final verification

**Files:** `scripts/{dev.mjs,build.mjs}`, electron-builder configuration, `README.md`, `tests/stdio.test.ts`, `.gitignore`.

- [x] Add stdio smoke test that initializes the built server and lists the two tools; run before completing the entry/build wiring to observe RED.
- [x] Finish development, production, MCP, and macOS packaging commands. Document provider configuration, service policies, data privacy, limits, verification, and the artifact path.
- [x] Run `npm test`, `npm run typecheck`, `npm run build`, `npm run build:mac`; expect exit 0 and a real `.app`.
- [x] Launch the packaged app and verify its renderer/preload, settings, and map behavior; smoke-test live public APIs when network access allows.
- [x] Request one fresh whole-project code review; fix important findings with regressions and rerun affected checks.

## Execution record

Progress and verification evidence are recorded in `docs/superpowers/plans/2026-11-29-home-agent-progress.md`. Implementation continues under the user's design approval; framework/build details are routine choices within that approval. Work stays in the current user-selected workspace; its protected `.git` directory is left untouched, so changes remain available for the user's review and commit.
