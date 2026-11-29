# Provider model discovery

User request: enter the URL and API key first, connect, then select an available model. This adds explicit model discovery to the existing provider settings.

Implementation: query the provider's authenticated `GET /models` endpoint in the main process, normalize model IDs and available capability metadata, and expose a narrow typed preload method. Discovery accepts a connection without a model ID, reuses saved credentials only for the same destination, and never persists unsaved settings. In Settings, place the API key before the model picker, add Connect & load models, then show a model dropdown. Test connection verifies the selected model's tool calling. Preserve manual entry for compatible servers without model discovery.

- [x] Add failing provider/discovery, saved-key boundary, and settings-flow tests.
- [x] Implement URL normalization, authenticated discovery, IPC, and the URL/key-first UI; clear stale lists on credential/destination changes.
- [x] Run the full suite/typecheck, inspect the new settings flow, and review the change.
- [x] Update README, rebuild the macOS app, and verify the final executable.

Verification: discovery/picker/key-boundary tests observed RED then GREEN. Full suite 54/54 and typecheck pass. Chrome checks and actual Electron-to-loopback-API verification pass, covering bad credentials, authenticated model listing without a model ID, selection, selected-model tool test, and persistence. Screenshot inspected in `artifacts/model-discovery.png`; user settings/credentials are untouched by verification.

Fresh review: one Important explicit-root-endpoint normalization defect, reproduced with two new failing tests then fixed. Complete `/models` and `/chat/completions` routes at the site root now stay at the root; bare origins keep the `/v1` default. No other substantive findings or deferred minors. Live provider behavior depends on the user's endpoint/credentials; verification uses a local fixture instead of reading user secrets.

Final packaging: `npm run build:mac` passed and rebuilt `release/mac-arm64/Home Agent.app`. `npm run verify:models -- --packaged` passed the real packaged renderer/preload/main/HTTP workflow, including authentication failure/retry, fetched model dropdown, selected-model tool test, and persisted selection. No commits or user-settings changes were made.
