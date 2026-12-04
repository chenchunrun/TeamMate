# Task 7 Report: 应用环境 API 与多客户端受控工具

## Status

**DONE** — committed `575e8d54f0d9380353247c535116e44fde1c12cf feat: expose delivery and uat tools to coding agents`

## Summary of Changes

This task exposes 11 new MCP-controlled tools to coding agents and adds first-class `claude-code` client support, while keeping the existing 8 migration tools fully compatible.

### New MCP Tools (11)

- `workspace_register`
- `delivery_create`, `delivery_status`, `delivery_cancel`, `delivery_retry`, `delivery_rollback`
- `environment_status`, `environment_restart`, `environment_stop`, `environment_start`, `environment_logs`

### Files Changed

| Path | Change |
|------|--------|
| `server/src/routes/applicationEnvironments.ts` | New application-environment lifecycle routes (status/logs use `environment:read`; restart/stop/start use `environment:operate`). |
| `server/src/index.ts` | Mounts `/api/application-environments` distinctly from `/api/environments`. |
| `server/src/services/applicationEnvironments/service.ts` | Exports `getEnvironment(id)` for route lookup. |
| `server/src/services/agentRegistry.ts` | Accepts `claude-code` as a normalized client type. |
| `server/src/services/operations/types.ts` | Adds `claude-code` to `AgentClientType`. |
| `tools/agent-contracts.mjs` | Adds `claude-code` to `AGENT_CLIENTS`; extends `toolDefinitions` with the 11 new tools. |
| `tools/agent-adapter.mjs` | Implements HTTP mapping for all new tools; reuses existing `callApi`/redaction. |
| `tools/agent-protocol.mjs` | Normalizes `claude-code` client type. |
| `tools/mcp-server.mjs` | Registers Zod input schemas for all new tools. |
| `server/src/tests/application-environment-api.test.ts` | New tests for route scope, redaction, and scope separation. |
| `server/src/tests/agent-delivery-adapters.test.ts` | New tests for identical behavior across `codex`, `zcode`, `claude-code`, and `kimi-code`. |
| `server/src/tests/agent-adapters.test.ts` | Updated to assert the 8 migration tools are present (not exactly equal to the full list). |

`tools/workstation-agent.mjs` was listed in the brief but required no code change: it already consumes `normalizeAgentClientType` from `agent-protocol.mjs`, so `claude-code` is accepted automatically.

## Test Evidence

### RED (before implementation)

```bash
npm --prefix server test -- --runInBand src/tests/application-environment-api.test.ts src/tests/agent-delivery-adapters.test.ts
```

Result: **FAIL** — new route `/api/application-environments` and tools `workspace_register`, `delivery_*`, `environment_*` did not exist; `claude-code` was not a recognized client.

### GREEN (after implementation)

```bash
npm --prefix server test -- --runInBand src/tests/application-environment-api.test.ts src/tests/agent-delivery-adapters.test.ts src/tests/agent-adapters.test.ts src/tests/migration-service.test.ts
```

Result: **PASS** — 4 test suites, 20 tests passed.

### Full Regression

```bash
npm --prefix server test -- --runInBand
```

Result: **PASS** — 27 test suites, 232 tests passed.

### Build

```bash
npm --prefix server run build
```

Result: **PASS** (`tsc` completed without errors).

## Self-Review

1. **Route collisions** — `/api/application-environments` is mounted separately from `/api/environments`. The test suite verifies that a workstation environment ID returns `404` on the application-environment route, confirming the namespaces are distinct.
2. **Project scope** — Every application-environment route checks `canAccessProject(req.user, environment.projectId, action)`. Cross-project access is hidden as `404`.
3. **Secret redaction** — Adapter output flows through `sanitizeForTransport` in `agent-contracts.mjs`. Environment logs are additionally scrubbed in the route via a regex matching secret-like key/value pairs and URL credentials.
4. **MCP schema/error consistency** — New tools reuse the same `callApi`/error-shape patterns as migration tools. The MCP server registers Zod schemas that mirror the HTTP request bodies.
5. **Client-type/capability compatibility** — `claude-code` is added to `AGENT_CLIENTS`, `AgentClientType`, and all `normalizeClientType`/`normalizeAgentClientType` paths. The existing `kimi` alias still maps to `kimi-code`.
6. **Existing migration compatibility** — The 8 migration tools remain in `toolDefinitions`; `agent-adapters.test.ts` was updated to assert inclusion rather than exact equality so the suite stays green with the expanded tool list.

## Concerns / Notes

- `workstation-agent.mjs` was not modified because `claude-code` support arrives through the shared `normalizeAgentClientType` in `agent-protocol.mjs`. No agent-side capability changes are needed for server-side environment lifecycle tools.
- Server lint (`npm --prefix server run lint`) reports 65 pre-existing errors unrelated to this task. The new files introduced here produce no lint errors.
- Access tools (`environment_access_get` / `environment_access_request`) are intentionally left for Tasks 8/9, per the brief.


---

## Fix Round 1 (2026-12-04)

### Findings Addressed

1. **Critical — mutation before access check:** `restart`, `stop`, and `start` now call `readEnvironmentWithAccess(req, id, 'write')` to verify project write access **before** invoking `applicationEnvironmentService.restartEnvironment|stopEnvironment|startEnvironment`. This prevents cross-project callers from triggering side effects.
2. **Important — data fetch before access check:** `GET /:id` and `GET /:id/logs` now use the same `readEnvironmentWithAccess` helper, so access is evaluated before any environment data is returned and before log collection runs.
3. **Important — route-boundary redaction:** A server-side `redactForTransport` helper (matching token/password/credential/kubeconfig/apiKey-style keys) now scrubs the environment object in `GET /:id` and in the response bodies of `restart`/`stop`/`start`.
4. **Important — cross-project mutation regression test:** Added `rejects cross-project restart/stop/start before causing side effects`, which creates an isolated project, spies on `k8sService.restartDeployment` and `k8sService.stopDeployment`, and verifies they are never called when the caller lacks project access.
5. Added `redacts secret-like fields from environment status` to prove the new route redaction contract.

### Files Changed in Fix

- `server/src/routes/applicationEnvironments.ts` — access-first ordering, route-level redaction, shared helper.
- `server/src/tests/application-environment-api.test.ts` — new regression tests for cross-project mutation rejection and secret-key redaction.

### Fix Verification

```bash
npm --prefix server test -- --runInBand src/tests/application-environment-api.test.ts src/tests/agent-delivery-adapters.test.ts src/tests/agent-adapters.test.ts src/tests/migration-service.test.ts
```

Result: **PASS** — 4 test suites, 22 tests passed.

```bash
npm --prefix server run build
```

Result: **PASS** (`tsc` completed without errors).

### Commit

`fix: enforce project access before uat actions`
