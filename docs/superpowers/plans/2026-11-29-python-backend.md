# Python Backend Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans. The user has authorized implementation and keeping React/Electron; proceed through verification without another approval checkpoint.

**Goal:** Run backend application logic in Python while preserving the existing desktop experience and local data.

**Architecture:** React/preload → Electron platform adapter → private Python worker; Python agent → actual MCP tools → public services. Electron retains native encryption.

**Tech Stack:** Python 3.12, asyncio, httpx, Pydantic, official MCP Python SDK, pytest, PyInstaller; existing React/Electron/Vite.

**Spec:** `docs/superpowers/specs/2026-11-29-python-backend-design.md`.

## Global Constraints

- Keep existing bridge/JSON shapes, history compatibility, secret encryption, cancellation, and weather correctness.
- Do not touch user settings/history, commit, push, or change branches. Work in the user-selected shared workspace.
- Python 3.12 development environment; frozen packaged worker needs no system interpreter.
- Source responsibilities/interfaces are defined in the spec. All Python modules are under `python/home_agent/`; tests under `python/tests/`.

## Review Focus

- Existing settings and history must survive migration without exposing cleartext credentials.
- Cancellation must work while another request awaits network I/O; deletion must not resurrect history.
- Worker crashes/EOF must reject pending Electron requests and not leave orphan processes.
- A packaged app must launch without a Python installation or development checkout.
- Invalid dates, unknown tools, mismatched coordinates and malformed payloads must fail safely.

## Tasks

### 1. Python weather and MCP boundary

- [x] Port weather/service/MCP tests first, observe failure, implement `weather.py`, `services.py`, `mcp_server.py`, `tools.py` using spec interfaces.
- [x] Check timezone/DST/year rollover, missing versus zero, malformed data, caching, cancellation, ambiguity, coordinate gate, actual memory and stdio MCP, and external elicitation.
- [x] Run relevant pytest tests and report evidence.

### 2. Python agent and providers

- [x] Port provider/agent tests first, observe failure, implement `provider.py`, `prompt.py`, `agent.py` using spec interfaces and Task 1 dictionaries/tools.
- [x] Check examples, model discovery/authentication, endpoint policies, deterministic answers, clarification, bounded context/loop, refresh, cancellation, and redaction.
- [x] Run relevant pytest tests and report evidence.

### 3. Persistence and worker integration

- [x] Test compatible JSON history/settings, encrypted credential adapter, endpoint binding, cancellation/deletion, and real worker requests before implementation.
- [x] Implement `settings.py`, `conversations.py`, `worker.py`, entry point and thin Electron subprocess adapter. Keep public preload methods stable.
- [x] Run Python and real subprocess checks; preserve existing UI tests.

### 4. Build, migration cleanup, documentation

- [x] Add locked Python dependencies/setup and test commands, Python-aware development restart, frozen backend packaging, and standalone MCP launch.
- [x] Remove replaced TS backend/tests only after their behavior is covered in Python. Keep view-only formatting in TypeScript.
- [x] Update README and repository guide, retaining interview material with current source links.
- [x] Run all tests, typecheck, production/macOS builds, built and packaged model/conversation/desktop checks; obtain an independent review and resolve important findings.
