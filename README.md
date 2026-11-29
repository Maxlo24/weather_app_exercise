# Home Agent

Made by **Maxime Gillot**.

![alt text](image-2.png)

A macOS weather assistant with a Mistral-inspired chat interface, current conditions, daily forecasts, and a map of the resolved location. An LLM interprets your question; live MCP tools supply the weather. Chat facts and cards use the same validated result.

The interface uses React and Electron; a local Python worker runs the agent, weather tools, settings, and conversation history. LangChain Core manages the system prompt template. See the [repository guide](docs/REPOSITORY_GUIDE.md) for a code walkthrough, technology choices, and interview questions with answers.

![alt text](image.png)

## Run

Use **Node.js 22.12+**, npm, and **[uv](https://docs.astral.sh/uv/getting-started/installation/)** on macOS. The Python setup command creates `.venv` with Python 3.12 and installs the locked backend dependencies.

```sh
npm install
npm run setup:python
npm run dev
```

The install script downloads Electron. The development command opens the desktop app, serves React on `127.0.0.1:5173`, and launches the backend with `.venv/bin/python`. React changes reload the UI; edits to the Python application files or Electron backend restart the desktop app. Quit the app or press Ctrl+C to stop. If your npm configuration blocks installation scripts, run `node node_modules/electron/install.js` explicitly.

Open **Settings**, enter the provider's **Base URL** and **API key**, then click **Connect & load models**. Select a model from the returned list, click **Test connection** to verify tool calling, and **Save settings**. Then try:

- “Hey, how cold is it in Paris?”
- “Will it rain in New York tomorrow?”
- “Weather in Springfield tomorrow” — select the intended place if ambiguous.

No API key is included. The app requires a configured tool-capable model; it never shows fixture weather as a live result.

## Build the macOS application

```sh
npm run build:mac
```

On Apple Silicon, the runnable bundle is **`release/mac-arm64/Home Agent.app`**. On an Intel build host, it is normally `release/mac/Home Agent.app`. Open the bundle in Finder or copy it to Applications. The bundle includes Electron and a frozen Python backend, so the installed app requires neither a system Python/Node installation nor a checkout. This is a local unsigned build; public distribution requires your own signing/notarization setup. Release output and dependencies are ignored by Git.

`npm run build` builds the renderer, Electron main/preload, and Node MCP compatibility launcher into `out/`. `npm run build:python` uses PyInstaller to bundle the Python interpreter, backend, dependencies, and timezone data. `build:mac` runs both builds and packages the Python executable at `Contents/Resources/python-backend/home-agent-backend` inside the application.

## Providers and preferences

![alt text](image-1.png)

| Provider | Base URL | Example model ID |
| --- | --- | --- |
| Mistral preset | `https://api.mistral.ai/v1` | `mistral-small-latest` |
| OpenAI compatible | `https://api.openai.com/v1` | `gpt-4o-mini` |
| Local compatible server | `http://127.0.0.1:1234/v1` | The exact tool-capable model loaded in your server |

Add named profiles and choose **Use this provider** to change the active one. Full `/chat/completions` or `/models` URLs are also accepted. Remote URLs require HTTPS; loopback HTTP is allowed for local servers, which may omit API keys.

**Connect & load models** authenticates with your URL/key using `GET /models` before any model ID is required. The model dropdown contains the IDs returned for that connection. Explicitly unsupported chat/tool models are disabled when the provider supplies capability metadata; otherwise **Test connection** checks tool calling after selection. **Refresh models** reloads the list. Changing the URL or key clears stale choices. Discovery uses unsaved credentials without persisting them and can reuse a saved key only for the same provider destination. If a compatible server does not expose a model list, use **Enter model ID manually**.

Compatibility requires the standard chat-completions tool-call contract, including `tool_choice` and sequential tool calling. A model connection test makes a small real request to verify that contract and may incur provider charges; it does not save changes. Loading the model list does not send a chat-completion request.

Choose Celsius/km/h/mm or Fahrenheit/mph/inches. Saving changed units refreshes the active result directly through MCP, without an extra LLM request. A LangChain Core `PromptTemplate` in [prompt.py](python/home_agent/prompt.py) renders the current clock, user timezone, units, and correctness rules for each model request. Today/tomorrow are resolved by the weather tool in the selected location's timezone, including calendar/DST boundaries.

Python manages settings and credential policy, delegating encryption/decryption to Electron `safeStorage` and macOS's keychain-backed encryption over private pipes. Encrypted keys are stored with settings under Electron's application-data directory. Existing version-1 settings and conversations remain compatible. The renderer receives only key-presence flags. If encryption is unavailable, keys remain session-only. Blank untouched key fields preserve a saved key; **Clear key** deletes it. Changing a destination URL requires entering a key for the new destination.

## Conversations

Click the **Home Agent** logo to return to the home page. **New conversation** starts a blank chat with a fresh agent context. Recent chats appear on the home page; **Conversations** opens the full list. Click a row to reopen it, or its trash button to delete it. Deleting the active chat returns home. Navigation cancels an in-flight answer and prevents late replies from appearing in another chat.

Messages, location choices, and the latest weather result are saved locally in `conversations.json` under Electron's application-data directory and survive app restarts. Provider credentials are not copied into history. Deleting a conversation removes its local record and agent context. Reopened weather cards say **Saved result**, retain their original source/retrieval times, and are not presented as fresh weather. Follow-up questions use that chat's context; new chats have none of it.

## Architecture

```text
React + Leaflet → isolated preload bridge → Electron main
                                             ├─ window security and native encryption
                                             └─ private JSON pipes ↔ Python worker
                                                                       ├─ agent + LangChain prompt ↔ LLM
                                                                       ├─ settings and conversation history
                                                                       └─ MCP client ↔ MCP weather server
                                                                                        ├─ Nominatim
                                                                                        └─ Open-Meteo
```

Electron validates the renderer's IPC caller and forwards named operations to a local Python worker through private stdin/stdout pipes. Inside the worker, the official MCP Python SDK performs actual initialize/list/call exchanges over memory streams. The app opens no local HTTP backend. The agent has an eight-round budget across clarification follow-ups, and Python formats factual answers from validated tool data. Errors, cancellation, clarification, and results remain tied to their conversation.

Start with [agent.py](python/home_agent/agent.py) for the tool loop, [prompt.py](python/home_agent/prompt.py) for the LangChain template, and [mcp_server.py](python/home_agent/mcp_server.py) for tool registration. Application logic lives in [python/home_agent/](python/home_agent/); [src/main/](src/main/) and [src/preload/](src/preload/) provide desktop integration, [src/renderer/](src/renderer/) contains the UI, and [src/shared/](src/shared/) defines desktop data contracts and presentation helpers. LangChain formats prompts; the application owns the agent loop and provider adapter.

## MCP tools

After Python setup, run the standalone stdio MCP server directly:

```sh
.venv/bin/python python/backend_entry.py --mcp
```

For an external MCP client, configure absolute paths to `.venv/bin/python` and `python/backend_entry.py`, followed by `--mcp`. After `npm run build`, `npm run mcp` or `node out/mcp/stdio.cjs` also launches the same Python server. Use a direct Python or Node entry in machine client configurations, because npm may print its script banner to stdout. The server expects MCP messages from a client rather than natural-language terminal input.

- **`search_locations({ query })`** calls Nominatim and returns full place labels, coordinates, candidates, and an accepted `resolutionId` when sufficiently clear. Multiple similarly plausible locations require clarification. Searches use exact-name/prominence ranking (a 0.15 importance margin), cache results for ten minutes, and serialize public requests at least 1.1 seconds apart. This is submitted search, never autocomplete.
- **`get_weather({ resolutionId, latitude, longitude, units, date, intent? })`** calls Open-Meteo. `units` is `metric` or `imperial`; `date` is `{ "relative": 1 }` for tomorrow or `{ "absolute": "2026-11-30" }` for a calendar date. `intent` may be `current`, `forecast`, or `rain`. Coordinates must match an accepted location. Results include current conditions, daily forecasts, units, timezone, applicable dates, data-valid time, and retrieval timestamp. Weather is cached for up to two minutes without changing its retrieval timestamp.

Desktop clarification is approved through the trusted UI selection handler. External clients with MCP form elicitation can present a location choice; accepted choices authorize just that candidate. Without elicitation, ask the user for a more specific query and search again. An ambiguous token cannot be passed directly to `get_weather`.

## Data sources and limits

- [Open-Meteo](https://open-meteo.com/) supplies model-derived current estimates and forecasts. “Data valid at” identifies the current data's local valid time; “retrieved” identifies when the app fetched it. It is not a fabricated publication timestamp.
- Forecast coverage is up to 16 days, subject to the actual returned dates and model availability. The card shows a short outlook including the requested day. Historical dates, hourly forecasts, alerts, air quality, and multi-location comparisons are unsupported. Use one place and one target day per question; unclear weekdays/weekends may need an explicit date.
- Rain answers are forecasts with precipitation probability and/or total precipitation, not guarantees. Missing values display as unavailable, distinct from zero. Total precipitation can include forms other than rain.
- [Nominatim](https://nominatim.openstreetmap.org/) supplies geocoding, not map tiles. Prominence is a heuristic: the full resolved label and map remain visible so you can correct an unexpected match. Public-service usage follows the [Nominatim policy](https://operations.osmfoundation.org/policies/nominatim/).
- Leaflet displays [OpenStreetMap](https://www.openstreetmap.org/copyright) tiles with visible attribution, normal caching, and no offline/prefetch downloads. See the [tile policy](https://operations.osmfoundation.org/policies/tiles/). These public endpoints are appropriate for this small exercise; larger/commercial deployments must arrange suitable service access and review the data providers' terms.
- Service failures, rate limits, invalid responses, unsupported dates, and timeouts appear as errors; the app does not replace failures with invented or expired weather. The map can fail independently while the weather remains usable.

Questions and tool context go to your selected LLM provider; location searches go to Nominatim, coordinates to Open-Meteo, and map-tile requests to OpenStreetMap. API keys are sent only to their configured provider. There is no app analytics or cloud chat storage.

## Verification

```sh
npm test                       # Python tests, Node entry build, then Vitest
npm run test:python            # backend pytest suite
npm run test:ui                # UI, private-pipe adapter, and stdio launcher tests
npm run typecheck
npm run build
npm run build:python
npm run build:mac
npm run verify:ui              # Chrome visual/interaction checks, fixture bridge
npm run verify:desktop         # actual built Electron app, temporary settings
npm run verify:desktop -- --packaged
npm run verify:models          # real desktop discovery against a local fixture API
npm run verify:models -- --packaged
npm run verify:conversations   # home/new/open/delete/restart with a local fixture
npm run verify:conversations -- --packaged
npm run verify:live            # two real public-API requests through stdio MCP
```

UI verification expects Google Chrome in `/Applications`; production does not require it. Screenshots are saved under `artifacts/`. Desktop verification uses a temporary user-data directory and does not change your configured providers.

Automated coverage includes both example questions, LangChain prompt rendering, timezone/year/DST dates, invalid dates/timestamps and API data, unit refresh, zero/missing rain data, ambiguity/coordinate enforcement, typed clarification, external MCP elicitation, provider protocol errors, bounded loops, credential/history compatibility, conversation lifecycle, cancellation (including late replies), UI states, and actual MCP memory/stdio and Electron/Python pipe connections. Offline suites use controlled clocks and HTTP responses. Run `npm run verify:live` separately for current public-service availability. A paid live LLM request requires your own configured credentials; fixture provider tests are separate from live provider verification.
