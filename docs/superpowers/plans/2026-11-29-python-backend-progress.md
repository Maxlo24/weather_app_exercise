# Migration ledger — plan: docs/superpowers/plans/2026-11-29-python-backend.md

Scope approved by user: keep React/Electron; migrate backend logic to Python. Existing baseline: 69 Vitest tests pass; TypeScript check passes. Work remains in the shared user workspace; no commits/branch operations.

## Preflight

| Tasks/interfaces | Check |
| --- | --- |
| 1 → 2 | JSON dictionaries and tools context-manager API fixed in spec. |
| 1 → 3 | Same result wire shapes and async resource lifecycle. |
| 2 → 3 | Settings/profile dicts; async agent methods and synchronous progress callbacks. |
| 3 → 4 | Private line protocol; frozen and development entry share worker CLI. |
| 1 | Tests exercise real SDK and injected HTTP, not a second protocol implementation. |
| 2 | Preserve factual output and all agent boundaries; no direct network test dependency. |
| 3 | Crypto operations remain Electron-only; backend settings policy is Python. |
| 4 | Remove replaced source after porting tests; retain view helpers. |

Ruling: user approval of the proposed hybrid migration authorizes implementation; no additional approach/design confirmation. Python 3.12 is installed. Use uv with project-local environment and temporary cache. Parallel work is limited to disjoint Python weather/MCP and agent/provider files; integration is owned by the coordinator.


## Delivered

All four tasks are complete. Python now owns agent/provider/tool/service logic, settings policy, and conversation persistence/lifecycle. The React interface and preload contract remain; Electron supplies window/origin controls, native crypto, and the private process adapter. Obsolete TypeScript backend modules/tests were removed after porting behavioral coverage. The documentation and 30 interview answers now point to Python sources.

Review fixes were reproduced before changing implementation: malformed credential containers, explicit-null optional history properties, cumulative clarification budget, midnight intent inference, MCP send/cancellation race, worker stdout disconnect, and legacy URL/credential canonicalization. The independent reviewer confirmed all Important findings resolved, including a 480-case endpoint comparison with the original implementation.

## Final evidence

- `npm test`: 130 Python tests and 20 Vitest tests pass.
- `npm run typecheck`: passes; also included in the final macOS build.
- `uv sync --locked --offline --python 3.12`: lock and environment verified.
- `npm run build:mac`: passes and produces `release/mac-arm64/Home Agent.app` with the frozen Python runtime.
- Built desktop, model discovery, and conversation fixture checks pass.
- Packaged desktop, model discovery, and conversation fixture checks pass. Final model/conversation checks used the final rebuilt bundle.
- Frozen worker regression passes with `PATH=/usr/bin:/bin` and no Python environment variables; independent review also launched it from outside the checkout.
- Documentation verification: 154 local links/anchors and all 30 interview questions validated. npm manifest/lock match; `git diff --check` passes.

The sandbox blocked uv macOS configuration lookup, native GUI/loopback fixture checks, and an electron-builder helper download. Authorized build/test commands succeeded outside that restriction. PyInstaller cache stays within `out/python-build/cache`. No user data, Git history, remote repository, or paid provider was changed. Public-service and paid-model responses were simulated for deterministic verification; no new live-service claims are made.
