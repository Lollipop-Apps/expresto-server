---
title: Roadmap
description: Release-readiness packages, execution order, branch workflow for agents. Read before planning framework work.
group: Repository
order: 40
full: false
---
# Current Focus

## Release Readiness Packages

All packages listed below have been implemented and merged; this section is the
implementation record of the release-readiness work.

Package numbers stay stable as package IDs for planning and branch mapping. The
active execution order is defined explicitly below.

The completed beta-foundation packages were removed from the active roadmap for
clarity. Their outcomes are already reflected in the codebase, release notes,
and supporting documentation.

Each package was implemented in a dedicated branch and not split across
multiple branches.

Execution rule for release work:

- Finish one package completely before starting the next.
- Keep code changes, tests, and documentation updates in the same branch.
- Merge only after the listed verification steps are green.
- If scope needs to be reduced, update README and `docs/` in the same package.
- Always generate a commit message

## Stabilization Package (Post-beta, Pre-1.0.0)

The first public npm prerelease is `1.0.0-beta`. The current follow-up
prerelease for continued validation is `1.1.0-beta.1`, published to npm on
2026-12-13. Both stabilization packages below (4 and 1) are implemented and
merged; Package 1 provides the public example app that the stable `1.0.0`
release gate requires.

### Package 4 — WebSocket Extension API

Branch: `codex/feature-04-websocket-extension-api`

Goal: Introduce a deliberate developer-facing WebSocket extension surface before
the first stable release, or explicitly document why it stays internal.

Checklist:

- [x] Decide whether a public accessor such as `getSocketServer()` is actually
      part of the supported API.
- [x] If supported, export a stable runtime access pattern for Socket.IO after
      server startup.
- [x] Define timing rules for when the WebSocket server is available and how
      non-listening or test runtimes should behave.
- [x] Add tests for access before/after startup, auth context propagation, and
      custom event registration.
- [x] Update `docs/websocket.md`, README, and public API docs to match the
      chosen contract.

Verification:

- [x] Public WebSocket access is covered by tests or explicitly documented as unsupported
- [x] No docs mention private/internal access patterns anymore

### Package 1 — Example App and Integration Starter

Branch: `codex/feature-01-example-app-starter`

Goal: Give adopters a realistic reference project for the supported v1 API,
including the supported WebSocket surface, and close the stable-release gate.

Checklist:

- [x] Create a small example app that consumes the published
      `expresto-server@^1.1.0-beta.1` package only, not repo-internal imports
      (`examples/task-api`).
- [x] Demonstrate the supported controller contract, auth, ops, scheduler,
      plugin system, and supported WebSocket setup.
- [x] Decide whether the database facade belongs inside this repository or as a
      companion project; document the decision (ADR-010: separate project).
- [x] Add smoke checks for the example app startup path and basic requests
      (`examples/task-api/scripts/smoke.mjs`, run by
      `tests/examples/example-app.test.ts`).
- [x] Update README and docs to point new users to the example.

Verification:

- [x] Example app runs from the published beta package surface (CI installs
      the `npm pack` tarball, byte-identical to the publish payload; requires
      `1.1.0-beta.1` to be published to npm for plain `npm install` flows)
- [x] Docs reference the example as the canonical starting point
- [x] Integration guidance no longer depends on private repo structure

## Deferred Feature Packages (Post-1.0.0)

The following feature areas remain intentionally **not** part of the first
stable production release. They should only be started after Packages 4 and 1
are finished and `1.0.0` has been shipped, or once the release plan has been
explicitly changed.

Status note:

- All deferred packages have been implemented on their dedicated branches
  ahead of the originally recommended execution order.
- Packages 2 and 3 shipped with the `1.1.0-beta` prerelease line; the
  Package 1 example app shipped with `1.1.0-beta.1`.
- Package 5 (scheduler reliability) and Package 6 (ops and health maturity)
  are merged into `main` and not yet published to npm; see
  [releases.md](./releases.md).

### Package 2 — Real Clustering Support

Branch: `codex/feature-02-clustering-runtime`

Goal: Turn the current `cluster.enabled` placeholder into a real, supported
multi-process runtime.

Checklist:

- [x] Decide the supported cluster model for v2
      (primary/worker, local multi-core only, or extensible abstraction).
- [x] Implement real bootstrap behavior when `cluster.enabled === true` instead
      of treating the flag only as a scheduler constraint.
- [x] Define how ops endpoints, metrics, WebSockets, and scheduler behavior work
      across workers.
- [x] Implement graceful worker shutdown and restart strategy.
- [x] Add tests for clustered startup, shutdown, worker lifecycle, and
      incompatible mode combinations.
- [x] Update `docs/clustering.md`, `docs/configuration.md`,
      `docs/startup-sequence.md`, and relevant WebSocket/scheduler docs.

Verification:

- [x] Cluster bootstrap works in an automated integration test
- [x] Shutdown behavior is documented and tested
- [x] Unsupported combinations fail with clear startup errors

### Package 3 — Supported Plugin System

Branch: `codex/feature-03-plugin-system`

Goal: Replace the current design-only plugin documentation with a real,
supported plugin contract.

Checklist:

- [x] Decide the minimal supported plugin scope for the first plugin release
      (services, hooks, controllers, events, config extension).
- [x] Extend config/schema with an explicit `plugins` contract if the feature is
      accepted.
- [x] Implement plugin discovery, loading order, error handling, and rollback on
      startup failure.
- [x] Define and export a stable plugin context built only from supported public
      API primitives.
- [x] Add tests for plugin load order, failing plugins, hook participation, and
      service/controller registration.
- [x] Update `docs/plugin-system.md`, `docs/versioning-policy.md`, README, and
      any public API docs.

Verification:

- [x] Example plugin loads from config in an integration test
- [x] Plugin startup failures abort safely without partial runtime state
- [x] Plugin docs describe only implemented behavior

### Package 5 — Scheduler Reliability Extensions

Branch: `codex/feature-05-scheduler-reliability`

Goal: Add the operational controls needed for more demanding background job
workloads.

Checklist:

- [x] Extend the scheduler config/schema for per-job timeout, retry, and backoff
      behavior.
- [x] Implement timeout handling and retry execution with clear event emission.
- [x] Define a leader-election or lock-provider contract for multi-instance job
      coordination.
- [x] Add tests for timeout expiry, retry exhaustion, backoff behavior, and
      leader-only execution.
- [x] Update `docs/scheduler.md`, `docs/configuration.md`, and event
      documentation.

Verification:

- [x] Timeout and retry behavior is deterministic in tests
- [x] Scheduler events cover new reliability outcomes
- [x] Multi-instance coordination is either implemented or explicitly deferred

### Package 6 — Ops and Health Maturity

Branch: `codex/feature-06-ops-health-observability`

Goal: Evolve ops endpoints from basic diagnostics into a production-ready
observability surface.

Checklist:

- [x] Define a health contributor contract for services and infrastructure
      dependencies.
- [x] Add readiness/liveness detail and dependency status reporting without
      exposing secrets.
- [x] Decide whether runtime log-level changes are supported; implement or
      remove the idea from docs.
- [x] Extend metrics and ops documentation with the final production policy.
- [x] Add tests for authenticated ops access, redaction, dependency health, and
      any mutating ops endpoints.

Verification:

- [x] Health output is stable and documented
- [x] Protected ops behavior remains fail-closed
- [x] Observability docs match the real endpoint surface

### Recommended Merge Order

1. `codex/feature-04-websocket-extension-api`
2. `codex/feature-01-example-app-starter`
3. `codex/feature-02-clustering-runtime`
4. `codex/feature-03-plugin-system`
5. `codex/feature-05-scheduler-reliability`
6. `codex/feature-06-ops-health-observability`

## Agent Execution Order

Coding agents should implement the current focus areas in the following order:

1. WebSocket Extension API
2. Example App and Stable Release Gate
3. Real Clustering Support
4. Supported Plugin System
5. Scheduler Reliability Extensions
6. Ops and Health Maturity

Execution rules:

- Finish one focus area before starting the next.
- Do not work on multiple focus areas in the same branch.
- Use the matching `codex/*` branch for the active task.
- Run tests after each focus area is completed.
- Update documentation when behavior changes.
- If a significant architectural change is required, add a new ADR entry to `docs/design-decisions.md`.

# Expresto – Development Roadmap

This roadmap is written for both humans and coding agents (Codex, etc.).
Each task should be implemented without breaking existing public APIs unless explicitly stated.
The release packages above define the short-term execution order for the first
production-ready release; the thematic sections below remain the longer-term
backlog.

---

# Priority Overview

1. EventBus stabilization
2. WebSocket integration improvements
3. Scheduler events and reliability
4. Ops endpoints extensions
5. Service registry improvements
6. Security hook pipeline
7. Logging improvements
8. Test coverage
9. Example project
10. Database facade (separate project)

---

# 1. EventBus

Goal: Provide a consistent internal event system used by all modules.

Tasks:

- [x] Ensure API is stable

Required methods:

```
on(event, handler)
off(event, handler)
emit(event, payload)
emitAsync(event, payload)
```

- [x] Define naming convention

```
expresto-server.*
expresto-server.ops.*
expresto-server.websocket.*
expresto-server.scheduler.*
expresto-server.security.*
```

- [x] Define payload standard

```
{
  ts: string
  source?: string
  context?: object
}
```

- [x] Verify EventBus integration in:

```
ops-controller
websocket-manager
scheduler-service
security-provider
service-registry
```

---

# 2. WebSocket System

Goal: Stable real‑time communication layer with EventBus integration.

Tasks:

- [x] Emit lifecycle events

```
expresto-server.websocket.connected
expresto-server.websocket.disconnected
expresto-server.websocket.error
expresto-server.websocket.message
```

- [x] Improve handshake context

Socket context should contain:

```
socket.context.user
socket.context.token
socket.context.requestId
```

- [x] Document websocket usage

File:

```
docs/websocket.md
```

Optional:

- [x] WebSocket rate limiting

  Implemented with EXPSTO-5 (ADR-015): configurable `websocket.rateLimit`
  enforced after successful handshake auth, edge-triggered
  `expresto-server.websocket.ratelimited` event. See `docs/websocket.md`.

---

# 3. Scheduler

Goal: Reliable async cron‑based job execution.

Tasks:

- [x] Emit scheduler events

```
expresto-server.scheduler.started
expresto-server.scheduler.job.start
expresto-server.scheduler.job.success
expresto-server.scheduler.job.error
expresto-server.scheduler.stopped
```

- [x] Add job timeout support

- [x] Add job retry support

  Both implemented with Package 5 (ADR-011): per-attempt `timeout`,
  `retry` with fixed/exponential `backoff`, plus the `provider_error`
  runtime fault handling from the reliability follow-up (EXPSTO-1N).

Example config:

```
{
  "scheduler": {
    "jobs": [
      {
        "cron": "* * * * *",
        "module": "./jobs/example",
        "timeout": 60000,
        "retry": 3
      }
    ]
  }
}
```

- [x] Extend job context

```
context.logger
context.services
context.eventBus
context.config
```

  Done via the job contract: `run(ctx, options)` hands every job the full
  `HookContext` (`logger`, `services`, `eventBus`, `config`). See
  `docs/scheduler.md`.

---

# 4. Ops Controller

Goal: Operational endpoints for monitoring and debugging.

Existing endpoints:

```
/__health
/__routes
/__config
/__logs
/__services
/__loglevel
/__metrics
```

Tasks:

- [x] Add `/__services`

  Implemented with Package 6 (EXPSTO-3): lists every registry entry with
  lifecycle status, `dependsOn`, and aggregated `health()` detail. See
  `docs/operations.md`.

Response:

```
{
  "services": [
    { "name": "scheduler", "kind": "lifecycle", "status": "ready", "dependsOn": [] }
  ]
}
```

Optional:

- [x] Add `/__metrics`

  Implemented long before Package 6 (`src/lib/monitoring.ts`): Prometheus
  endpoint at `metrics.endpoint` (default `/__metrics`) with process metrics
  (uptime, memory, event loop lag) plus HTTP request/error/in-flight and
  route/service gauges. See `docs/metrics.md`.

Metrics may include:

```
uptime
memory
event loop lag
request count
```

---

# 5. Service Registry

Goal: Central service lifecycle management.

Tasks:

- [x] Support service dependencies

Example:

```
registry.register("redis", redisClient, { dependsOn: ["config"] })
```

- [x] Track service status

```
starting
ready
failed
stopped
```

- [x] Optional health checks

```
service.health()
```

Implemented in the lifecycle contract (ADR-012): `dependsOn` with
fail-closed startup resolution, `getStatus()`/`setStatus()`/`listStatuses()`
with `expresto-server.services.status.changed`, and `healthAll()` aggregating
optional `health()` methods. See `docs/service-registry.md`.

---

# 6. Security System

Goal: Flexible authentication and authorization pipeline.

Tasks:

- [x] Implement hook pipeline (ADR-014)

```
beforeAuth
afterAuth
beforeAuthorize
afterAuthorize
```

- [x] Resource authorization hook

```
expresto-server.security.authorize
```

- [x] WebSocket authentication support

Token sources, in precedence order (implemented in
`src/lib/websocket/websocket-manager.ts`):

```
auth.token
query.token
Authorization header
```

---

# 7. Logging

Goal: Structured logging with operational visibility.

Tasks:

- [x] Add dynamic log level endpoint

```
/__loglevel
```

  Implemented with Package 6 (ADR-013): `GET`/`PUT` under the ops auth
  policy, runtime-only, documented in `docs/operations.md`.

- [x] Add structured logging fields

```
requestId
service
module
duration
```

  Implemented with EXPSTO-6: structured log4js payloads with sorted keys in
  the JSON application log, per-request `requestId` (sanitised
  `x-request-id` header or generated UUID, echoed as response header),
  `log.service` config, per-request completion line with `duration`, and
  requestId propagation into WebSocket log lines. Documented in
  `docs/configuration.md` (Structured Logging) and
  `docs/request-lifecycle.md`.

---

# 8. Test Coverage

Goal: >90% overall coverage, with at least 85% statements, functions, and
lines for release-ready code.

Add tests for:

```
eventBus
scheduler events
websocket events
service registry shutdown
security hooks
```

---

# 9. Example Project

Goal: Demonstrate full framework usage.

Project should include:

```
controller
websocket
scheduler job
security hook
service registry
```

- [x] Make the scheduler reliability path observable at runtime, not just
      in config: the example's `scheduler-observer` plugin records the job
      lifecycle events and exposes them under `/api/scheduler/events`; the
      `resilience` job runs on a seconds-granularity cron so the smoke
      script asserts a live `job.retry` event (EXPSTO-1N).

---

# 10. Database Facade (separate project)

Goal: Unified interface for relational databases.

Supported drivers:

```
postgres
mysql
sqlite
mssql
```

Target API:

```
db.query()
db.transaction()
db.prepare()
db.pool()
```

---

# Branch Strategy

All work should be done on **dedicated topic branches**.
Neither humans nor coding agents should work directly on `main`.

Branch naming rules:

```
main                         -> stable branch
codex/<topic>                -> branch for coding-agent work
feature/<topic>              -> branch for manual feature work
fix/<topic>                  -> branch for bug fixes
refactor/<topic>             -> branch for non-functional internal cleanup
docs/<topic>                 -> branch for documentation-only work
```

Rules:

- Use `main` only as the protected integration branch.
- Use `codex/<topic>` when Codex or another coding agent implements a task.
- Use `feature/<topic>` for manual feature development.
- Use `fix/<topic>` for bug fixes.
- Use `refactor/<topic>` for internal cleanup without behavior changes.
- Use `docs/<topic>` for documentation-only changes.
- Open a pull request before merging into `main`.
- Delete merged topic branches afterwards.

## Recommended Branches for Current Roadmap

```
codex/eventbus-stabilization
codex/websocket-events
codex/scheduler-events
codex/ops-services-endpoint
codex/ops-metrics-endpoint
codex/service-registry-dependencies
codex/service-registry-status-tracking
codex/security-hook-pipeline
codex/websocket-auth-support
codex/logging-structured-fields
codex/test-coverage-increase
codex/example-project
codex/docs-synchronization
```

### Create Branches (Git Commands)

You can create all recommended branches using the following commands:

```
git checkout main

git checkout -b codex/eventbus-stabilization

git checkout -b codex/websocket-events

git checkout -b codex/scheduler-events

git checkout -b codex/ops-services-endpoint

git checkout -b codex/ops-metrics-endpoint

git checkout -b codex/service-registry-dependencies

git checkout -b codex/service-registry-status-tracking

git checkout -b codex/security-hook-pipeline

git checkout -b codex/websocket-auth-support

git checkout -b codex/logging-structured-fields

git checkout -b codex/test-coverage-increase

git checkout -b codex/example-project

git checkout -b codex/docs-synchronization
```

If the branches should also be pushed to the remote repository:

```
git push -u origin codex/eventbus-stabilization
```

Repeat for each branch as needed.

Agents should always work on the corresponding `codex/*` branch for the
specific task they are implementing.

Optional manual branches:

```
feature/database-facade-design
feature/database-facade-prototype
refactor/core-cleanup
docs/architecture-maintenance
```

Use one branch per task or per tightly related task group.
Avoid mixing unrelated changes in the same branch.

# Notes for Coding Agents

- Do not break existing public APIs unless explicitly required.
- Always add or update tests when changing behavior.
- Update documentation when module behavior changes.

---

# Architecture Decision Records (ADR)

When introducing **significant architectural changes**, a new ADR entry must be
added to:

```
docs/design-decisions.md
```

Examples of changes that require a new ADR:

```
new core subsystem
changes to EventBus behavior
changes to Hook lifecycle
changes to ServiceRegistry contracts
plugin system extensions
security pipeline changes
```

ADR entries must follow this structure:

```
ADR-XXX — Title

Context
Decision
Consequences
```

This ensures that architectural reasoning remains documented and prevents
future regressions or accidental design drift.
