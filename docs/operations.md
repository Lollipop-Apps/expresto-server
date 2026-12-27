---
title: Ops endpoints
description: Operations surface under the context root - /__health with readiness/liveness and dependency status, /__services registry inventory, /__routes, /__config, /__logs, /__loglevel runtime log levels, auth policy, and redaction rules. Read for monitoring, probes, and fail-closed ops access.
group: Operations
order: 5
full: true
---
# Ops Endpoints

expresto-server mounts a read-mostly operations surface under the
`contextRoot` (default: `/api/__*`). The endpoints are designed to be safe
by default: redacted output, no instance serialization, fail-closed auth.

## Endpoint Overview

| Endpoint            | Method    | Purpose                                            |
| ------------------- | --------- | -------------------------------------------------- |
| `/__health`         | `GET`     | liveness/readiness probe with dependency status    |
| `/__services`       | `GET`     | registry inventory: status, dependencies, health   |
| `/__routes`         | `GET`     | registered routes with method/path/secure/source   |
| `/__config`         | `GET`     | active config with secret values redacted          |
| `/__logs/:type`     | `GET`     | log tail (`application` or `access`, `?lines=N`)   |
| `/__loglevel`       | `GET/PUT` | read/modify framework log levels at runtime        |
| `/__metrics`        | `GET`     | Prometheus metrics (outside `contextRoot`, see [metrics](./metrics.md)) |

`/__logs` tails the raw files: `application` lines are structured JSON with
the operational fields `requestId`, `module`, `duration` and optionally
`service` (see
[configuration.md](configuration.md#structured-logging)); `access` lines are
plain text ending with the request's `x-request-id`. Correlate a failing
client by grepping the returned `x-request-id` response header.

## Auth Policy (fail-closed)

All ops endpoints including `/__metrics` share one policy configured via:

```json
{
  "ops": {
    "enabled": true,
    "secure": "none"
  }
}
```

- `ops.enabled: false` removes the entire ops router (requests 404).
- `ops.secure` is `none`, `basic`, or `jwt`; the security middleware wraps
  every ops route, including mutating ones.
- In `NODE_ENV=production`, startup fails unless ops are disabled or
  protected (`basic`/`jwt`). Nothing is exposed without auth in production.
- `/__metrics` is mounted outside `contextRoot` but governed by the same
  `ops.secure` policy (ADR-019): basic/jwt scrapes need the ops
  credentials; with `ops.enabled: false` the endpoint follows the
  (documented) `ops.secure` value - set `metrics.enabled: false` to drop
  it entirely.

## `GET /__health`

The health probe distinguishes the two orchestrator questions:

```json
{
  "status": "ok",
  "uptime": 123.4,
  "pid": 4242,
  "services": ["cache", "tasks", "routes"],
  "cluster": { "role": "single", "configured": false, "active": false },
  "liveness": { "alive": true },
  "readiness": { "ready": true, "failedDependencies": [] },
  "dependencies": {
    "cache": { "ok": true, "source": "service", "status": "ready", "checked": true },
    "search-index": { "ok": true, "source": "contributor", "detail": "42 docs" }
  }
}
```

- `liveness.alive` is process-level only: reaching the handler proves the
  event loop serves requests. Dependencies never fail liveness, because
  restarting the process would not fix a failing database.
- `readiness.ready` is `true` only when every dependency reports `ok`.
  A failed dependency turns the result red: `status: "unhealthy"`,
  `readiness.failedDependencies` lists the names, and the HTTP status is
  **503** so probes and load balancers can gate on it.
- `dependencies` merges two sources (see
  [service registry](./service-registry.md)):
  - `source: "service"` — lifecycle services from `healthAll()`
    (with `status` and `checked`). Every `health()` call is raced against
    the global health budget `ops.healthContributorTimeoutMs` (opt-in); a
    call that exceeds it is rated failed with the timeout as detail, so
    one hanging service cannot block the answer (ADR-020).
  - `source: "contributor"` — explicit probes from
    `addHealthContributor(name, fn, { timeoutMs? })` (`{ ok, detail? }` or
    boolean). A contributor that exceeds its timeout (per-contributor or
    `ops.healthContributorTimeoutMs`) is rated failed with the timeout as
    detail, so one hanging probe cannot block the answer (ADR-017).

## `GET /__services`

Registry inventory for ops:

```json
{
  "services": [
    {
      "name": "tasks",
      "kind": "lifecycle",
      "status": "ready",
      "dependsOn": ["cache"],
      "health": { "ok": true, "checked": true, "status": "ready", "detail": "1 task" }
    },
    { "name": "routes", "kind": "plain" }
  ]
}
```

- `kind: "lifecycle"` entries come from `register()` and carry status,
  declared dependencies, and the aggregated health report.
- `kind: "plain"` entries come from `set()` and are listed by name only.
- Service instances are never serialized: instance fields (credentials,
  connection strings, payloads) cannot leak through this endpoint.

## `GET /__config`

Returns the active configuration with secret values redacted. The handler
reads the same source as every other ops handler: `app.locals.config`, the
configuration the runtime resolved for this app. The `initConfig` singleton
is only a fallback for standalone `opsController` mounts.

This works for both configuration handover styles: a config file path or an
`AppConfig` object passed to `createServer()`. `createServer(config)` with
an object never initializes the singleton, and `/__config` used to answer
500 there while the other ops endpoints worked; since EXPSTO-F2 both
handover styles behave identically and no config file path is required for
`/__config`. If neither source exists the endpoint answers 500 instead of
an empty body. Consumers that need the singleton for their own `lib/config`
usage can initialize it explicitly via the exported `initConfig()`.

## `GET|PUT /__loglevel`

Runtime log levels of the two framework categories:

```
GET  /api/__loglevel  ->  { "application": "INFO", "access": "INFO" }
PUT  /api/__loglevel  { "level": "debug" }  ->  { "application": "DEBUG", "access": "DEBUG" }
```

- Accepted levels: `off`, `fatal`, `error`, `warn`, `info`, `debug`,
  `trace` (case-insensitive). Anything else fails with 400
  `INVALID_LOG_LEVEL`.
- The change is runtime-only and not persisted: the configured `log.level`
  applies again after a restart.
- Fail-closed: without an attached logger bundle the endpoint answers 503
  `LOGLEVEL_UNAVAILABLE`; it is covered by the ops auth policy like every
  other ops route, so the only mutating ops endpoint requires the same
  credentials as `/__config`.

## Redaction Rules

- `/__config` masks every key matching `secret|password|token|key` and all
  values under `auth.basic.users`. Redaction is identical for both config
  handover styles (file path or `AppConfig` object).
- `/__health` and `/__services` never serialize service instances; they
  expose only registry metadata plus owner-authored `detail` strings.
  `detail` must never contain secrets — the service author owns that text.
- `/__loglevel` exposes level names only.

## Cluster Note

Ops responses are per-process in clustered runtimes; the `cluster` block in
`/__health` makes it explicit which kind of worker answered. There is no
cross-worker aggregation.

## Events

Every ops read emits an event (`expresto-server.ops.health_read`,
`ops.services_read`, `ops.routes_read`, `ops.config_read`,
`ops.logs_read`, `ops.loglevel_read`, `ops.loglevel_changed`,
`ops.loglevel_error`, plus `*_error` variants); see the
[event catalog](./event-catalog.md).

_Last updated: 2026-12-24_
