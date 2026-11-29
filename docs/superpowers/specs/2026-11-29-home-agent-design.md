# Home Agent — proposed design

Status: approved by the user on 2026-11-29. Product requirements come from `PROMPT.md` and the conversation; implementation choices below are recommendations.

## Intent and outcome

Build a macOS desktop app that answers natural-language weather questions with current conditions and forecasts from live services. A user should be able to understand which place and date the answer describes, check that place on a map, and distinguish a forecast from a current observation or model estimate.

Success means both example questions work with a configured, tool-capable LLM: “Hey, how cold is it in Paris?” and “Will it rain in New York tomorrow?” Ambiguous locations lead to a selection, unavailable information leads to an explanation, and chat numbers match the result cards.

The existing repository contains the requirements and no application code. The development machine is an Apple Silicon Mac with Node/npm and Rust available, but no full Xcode installation. A normal Node LTS release will be documented as the supported development environment.

## Scope

Included:

- Desktop app, initial chat screen, conversation/results workspace, provider settings, and connection test.
- An actual MCP weather server exposing `search_locations` and `get_weather`, consumed by the app's agent through an MCP client.
- Mistral and custom OpenAI-compatible chat-completions providers with tool calling.
- Metric/imperial preferences, location clarification, date/time handling, errors, loading states, current conditions, daily forecasts, and a Leaflet map.
- Development, verification, and macOS packaging commands, plus a concise README.

Not included in this version: historical weather, dates beyond the returned forecast horizon, severe-weather alerts, background monitoring, automatic geolocation, accounts, cloud synchronization, voice input, extra home automation skills, or automatic provider discovery.

Avoid these failure modes: invented weather; silently selecting an uncertain location; treating rain as certain; interpreting tomorrow in the wrong timezone; exposing API keys to the renderer; leaving cards from a previous place beside an answer that appears to describe a new place.

## Approaches

1. **Electron + React + TypeScript — recommended.** One language for the UI, agent, and MCP integration; straightforward local networking and macOS packaging. Its bundled Chromium makes the application larger.
2. **Tauri + React.** Smaller application bundle, with an additional Rust/native boundary and more packaging/tool integration for a JavaScript MCP agent.
3. **Native SwiftUI.** Native macOS presentation, but more work to integrate the MCP/provider ecosystem and less reusable UI code.

The user specified behavior and appearance rather than a framework. The implementation recommendation is Electron, with React, TypeScript, Vite, Leaflet, the official MCP TypeScript SDK, runtime schema validation, and electron-builder. Framework and dependency versions will be selected from mutually compatible stable releases during implementation.

## Application structure

```text
React renderer: chat, cards, map, settings
        │ narrow typed preload bridge
Electron main: settings, requests, agent, provider client
        │ MCP client / in-memory transport
Weather MCP server: validated location and weather tools
        ├─ Nominatim search
        └─ Open-Meteo forecast API
```

Use an actual SDK client/server connection with in-memory transport inside the desktop process. This avoids shipping a separate Node runtime or opening a local HTTP port. The same server implementation also gets a stdio entry point for external MCP clients and protocol verification; `npm run mcp` starts it after its build. Protocol output goes to stdout and diagnostics to stderr.

Proposed source boundaries: `src/renderer`, `src/preload`, `src/main`, `src/agent`, `src/mcp`, and `src/shared`. Data contracts and validators live in shared/backend modules; renderer components do not fetch weather or call LLM providers directly.

The packaged app loads bundled assets and needs no development server. Electron uses context isolation, a sandboxed renderer, disabled Node integration, an explicit navigation policy, and a content security policy suitable for local UI assets and the chosen map tiles. IPC exposes only the operations the UI needs and validates request payloads in the main process.

## Agent and authoritative answers

The LLM interprets the request, remembers conversation context for the current session, and selects tools. The backend executes a bounded tool loop, validates arguments/results, and emits progress events. It treats provider content and external service strings as data, never as instructions.

Build the system prompt on each turn with:

- Current UTC instant and the user's IANA timezone/local date.
- Selected temperature, wind, and precipitation units.
- Tool descriptions, location-resolution rules, and the supported weather scope.
- Instructions to use weather tools for factual answers, clarify uncertainty, and describe forecasts probabilistically.
- The rule that relative dates refer to the resolved location's timezone. Tools resolve relative dates after discovering that timezone.
- Instructions to explain missing data, unsupported dates, and failures without inventing replacements.

For a successful weather request, produce the factual chat answer from the validated weather result using a shared answer formatter. The LLM's unrestricted final text must not introduce weather facts. This makes location, dates, units, values, and rain wording consistent by construction, rather than relying on a prompt to keep independent generated prose accurate.

The answer formatter supports current conditions, temperature comparisons/ranges, daily forecasts, and precipitation questions using available fields. Questions requiring unsupported fields or services receive a scope explanation. Non-weather questions receive a short explanation of the app's current weather capability.

Each result has an ID, source, resolved place, coordinates, location timezone, applicable dates, units, source data times, and retrieval instant. Chat responses retain their result ID. The workspace displays the active turn's result; old results remain identifiable in chat and are never silently relabeled. Changing units applies to subsequent requests and re-fetches an active result when needed.

Handle one active request at a time. Allow cancellation, enforce network timeouts and a finite tool-round limit, and discard late events from canceled or superseded turns. Bound conversation context before sending it to a provider.

## MCP tools and service behavior

### `search_locations`

Input: a place query and optional country/context hints. Make an explicit submitted search against `https://nominatim.openstreetmap.org/search`, using JSON output, address details, a small result limit, and an identifiable application User-Agent. Do not use it for keystroke autocomplete.

Normalize candidates into stable provider IDs, display names, country/region, coordinates, place type, and available ranking metadata. Cache queries, deduplicate requests, and serialize public Nominatim requests with at least one second between starts. Handle HTTP 429 and `Retry-After` without rapid retry loops. No background bulk lookup.

Do not equate the first result with certainty. A single suitable match or a clearly dominant exact place-name match may resolve automatically; multiple similarly plausible places require clarification. Use explicit region/country hints, locality type, and a documented ranking margin. Thresholds are implementation choices to be exercised against fixtures such as Paris, New York, Springfield, and nonexistent names. Always show the full selected label, and permit the user to choose another candidate.

Clarification is an application state with selectable location candidates, not just a model question. The user can also clarify in text. While clarification is required, the backend blocks weather calls for an arbitrary candidate. The desktop bridge supports selecting a returned candidate and continuing the pending request.

The server stores a short-lived resolution ID for authorized candidates. Weather calls must reference a candidate accepted automatically or selected by the user; a model-supplied latitude/longitude alone cannot bypass an ambiguity decision. In the desktop app, the trusted main-process selection handler authorizes the candidate after the UI selection; no model-visible confirmation flag can do so.

For external stdio clients, ambiguous `search_locations` results use MCP form elicitation with a single-select candidate field if the client advertises that capability. An accepted elicitation authorizes only the chosen candidate and returns its resolution ID. Declining/canceling returns `clarification_required` without an authorized resolution. Clients without elicitation receive the candidates and an instruction to ask the user for a more specific place and submit a new, unambiguous search; an ambiguous resolution ID remains unusable. There is no third public tool or caller-controlled boolean that authorizes an ambiguous candidate. Both MCP transports use the same resolution registry and enforce the same check in `get_weather`.

### `get_weather`

Input: latitude, longitude, a resolution ID, the unit system, and a requested date expressed as either an ISO calendar date or a relative day offset. Validate coordinates and their association with the accepted resolution. The agent can distinguish current conditions from daily forecast intent; daily-relative dates are never calculated by adding 24 hours to a timestamp.

Fetch from `https://api.open-meteo.com/v1/forecast` with `timezone=auto`, current conditions, and daily forecast fields. Request up to the documented 16-day forecast horizon, subject to service/model coverage. Use the returned timezone and the request's current clock instant to resolve today/tomorrow as calendar dates at the selected location, including daylight-saving changes and year boundaries. Validate an explicitly requested date against dates actually returned by the service.

Normalized data includes, when present:

- Current temperature, apparent temperature, weather code, humidity, wind speed, precipitation, and the current data's valid time.
- Daily date, minimum/maximum temperature, weather code, maximum precipitation probability, precipitation sum, and available sunrise/sunset times.
- Explicit units from the response, location timezone, retrieval timestamp, and current-data interval if supplied.

Validate array lengths, finite values, date/time formats, and required fields. Preserve missing optional values as unavailable; never convert a missing probability or precipitation amount into zero. Request metric or imperial values from Open-Meteo and preserve the returned unit labels.

Current Open-Meteo conditions can be model-derived estimates. Label their time as the data's valid time, distinct from “retrieved at”; do not invent a provider publication/update time. Forecast daily dates are local calendar dates, not UTC timestamps to be shifted by JavaScript date parsing.

For rain questions, report the relevant local day, precipitation probability and/or amount when available, and explicitly say it is a forecast. If both are absent, explain that rain information is unavailable. A reported 0% remains a forecast rather than a guarantee.

Past dates and dates outside the returned horizon produce clear unsupported-date errors with the supported range. Invalid locations, invalid responses, service timeouts, offline failures, and rate limits get distinct actionable messages. Cache recent weather by resolved location, date coverage, and units with a short TTL; show retrieval time even when cached. Never present expired data as fresh after an error.

## Provider settings and secrets

Settings contain named provider profiles, an active profile, provider type, model ID, API base URL, API key, and metric/imperial units. Ship a Mistral preset with its documented API base URL and an editable model ID; support custom OpenAI-compatible chat-completions endpoints. The user supplies credentials and model access; no key or paid service is bundled.

Normalize base URLs deliberately, avoiding duplicate `/v1` or `/chat/completions` suffixes. Require HTTPS for remote providers and allow HTTP on loopback for local development servers. Validate URLs, model IDs, and timeout settings. Do not claim compatibility with models that cannot use the standard tool-calling contract.

“Test connection” makes a small real request against the selected model, including a harmless tool declaration, to check authentication, endpoint/model availability, and usable tool calling. Distinguish missing credentials, authentication errors, model-not-found, timeouts, and unsupported tool behavior. Testing unsaved settings does not silently save them.

Persist nonsecret settings under Electron's application data directory. Encrypt API keys with Electron `safeStorage` using the macOS keychain-backed facility; keys never return to the renderer after save. If encryption is unavailable, provide session-only credentials with an explicit status instead of writing plaintext. Renderer settings show whether a saved key exists and allow replacement/deletion. Redact keys and authorization headers from errors/logging.

Conversation history is session-only in this version. The README explains which data goes to providers and external weather/map services.

## Interface and interaction

Use a Mistral-inspired palette: warm cream background, orange/coral primary accents, near-black text, restrained borders, generous whitespace, and small geometric details. Use original app typography/icons and the name “Home Agent.” The requested palette and layout define the visual direction; no Mistral branding assets are needed.

Initial view:

```text
Home Agent                                      Settings

                 Ask anything to your home agent
                 [ Type your question…       ↑ ]
                 Paris now    Rain in New York tomorrow
```

After submission:

```text
Home Agent                                      Settings
┌────────────────────────────────┬──────────────────────┐
│ Paris, Île-de-France, France   │ Conversation         │
│ ┌────────────┐ ┌─────────────┐ │ You: How cold…       │
│ │ Current    │ │ Forecast    │ │ Agent: …             │
│ │ ° + time   │ │ days + rain │ │ Source/date/time     │
│ └────────────┘ └─────────────┘ │                      │
│ ┌───────────────────────────┐ │                      │
│ │ Map + location marker     │ │ [ Ask a follow-up  ↑ ]│
│ │ Visible attribution       │ │                      │
│ └───────────────────────────┘ │                      │
└────────────────────────────────┴──────────────────────┘
```

Use approximately two thirds of the workspace for results and one third for chat, with sensible minimum widths and a stacked layout for narrow windows. The forecast card includes the explicitly requested day and a short multi-day outlook. Current conditions always identify their own date even when the question concerns a future forecast.

Every card identifies the resolved place/date and units. A concise data footer exposes source, data-valid time where provided, timezone, and retrieval time. The map centers on the selected candidate with a marker and a descriptive label; selecting a clarification candidate updates it only when that location becomes active.

Leaflet uses OpenStreetMap's standard HTTPS raster tile source with visible “© OpenStreetMap contributors” attribution. Nominatim provides location search, not tiles. Respect the public tile service policy, including normal browser caching, visible attribution, no prefetch/offline download, and a valid application origin/referer. During implementation, verify the packaged Electron origin works with that policy; if necessary configure a stable custom app scheme or an alternate permitted tile source. Weather remains usable if tiles fail, with the resolved location and a map error displayed.

Explicit UI states: empty; provider setup required; resolving location; clarification candidates; fetching weather; responding; ready; canceled; and recoverable error. Disable duplicate submits, preserve typed text when appropriate, and provide retry/settings actions. Clarification and errors are also visible in chat. On a new turn, clear or clearly mark previous workspace data until the new result is known.

Settings is an accessible modal/sheet with provider fields, units, save/cancel, test feedback, and keyboard/focus handling. Inputs have labels; buttons have accessible names; loading/error updates use an appropriate live region. Render model/user text as text or sanitized Markdown, never raw HTML.

## Commands and deliverables

Target commands:

- `npm install` — install locked dependencies.
- `npm run dev` — start the renderer and desktop app together.
- `npm run typecheck` — check renderer/backend/shared types.
- `npm test` — run meaningful automated unit/integration tests without paid API access.
- `npm run build` — build renderer, Electron main/preload, and standalone MCP entry.
- `npm run build:mac` — build and package a local runnable `Home Agent.app` under `release/` for the host architecture; a distributable archive may also be generated.
- `npm run mcp` — launch the built stdio MCP server for external clients.

The local macOS build is unsigned unless signing credentials are supplied. Signing/notarization for public distribution is outside this task. The build must not require full Xcode merely to package prebuilt Electron assets.

README: prerequisites and exact commands; first-run provider setup; custom URL/model examples; supported units/date horizon; architecture and actual MCP transport/tools; data sources and attribution; credential storage; public-service/rate-limit constraints; test commands and verification results; macOS artifact location and signing limitation.

## Verification and acceptance

Automated tests should use recorded/constructed fixtures and a fake provider, with dependency-injected clock/network boundaries. Prioritize behavior that could give a wrong answer:

- Both example questions execute tool calls and produce correctly labeled results.
- Unique, ambiguous, empty, and failed location searches; ambiguity cannot be bypassed by a tool call.
- Tomorrow around midnight in different timezones, daylight-saving boundaries, year rollover, explicit dates, and dates beyond returned coverage.
- Metric/imperial units, missing optional data, true zero precipitation, malformed arrays, upstream errors/rate limits, and timeouts.
- Chat formatting/card models share the same result ID and values; no arbitrary model weather prose is trusted.
- Provider URL handling, tool-call parsing, bounded loops, connection-test failures, cancellation, and secret redaction.
- Real MCP initialize/list/call flow through the official client/server transport; stdio startup smoke test where feasible.

Run type checking, automated tests, and production build. Exercise the renderer with browser/desktop automation where available, checking the centered start, results layout, clarification, errors, settings, and map attribution. Package the macOS app and launch it to verify the bundled renderer/preload and MCP integration load outside the development server.

If network access is available, also smoke-test live Nominatim/Open-Meteo with minimal requests respecting rate limits. A live paid LLM response can only be verified if the user has configured credentials; report fixture/provider-contract verification separately from live provider verification. Do not invent verification results.

## Builder discretion

The builder may choose exact compatible dependency versions, internal file names, CSS details within the specified direction, icons, numeric resolution-ranking thresholds, cache TTLs, timeout durations, and test tooling. These choices must preserve the correctness rules above. Larger changes to scope, architecture, public-service usage, or data retention should be surfaced before implementation.
