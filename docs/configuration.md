---
title: Configuration
description: Every middleware.config.json key, defaults, PORT/HOST env overrides, and the JSON schema. Read for any config question.
group: Core Concepts
order: 30
full: true
---
# Configuration

expresto-server uses one JSON runtime config. The current minimum supported runtime is
Node.js 22.

The config is validated at startup against the versioned JSON Schema
[`middleware.config.schema.json`](../middleware.config.schema.json) (draft
2020-12). Unknown keys are rejected (`additionalProperties: false`), so a
typo fails startup with `Configuration validation failed` instead of being
silently ignored.

## Example

```json
{
  "port": 8080,
  "host": "0.0.0.0",
  "contextRoot": "/api",
  "controllersPath": "./dist/controllers",
  "log": {
    "level": "info",
    "application": "./logs/application.log",
    "access": "./logs/access.log"
  },
  "cors": {
    "enabled": true,
    "options": { "origin": "*" }
  },
  "helmet": {
    "enabled": true,
    "options": {}
  },
  "metrics": {
    "enabled": true,
    "endpoint": "/__metrics"
  },
  "auth": {
    "jwt": {
      "enabled": true,
      "secret": "replace-with-a-real-secret",
      "algorithm": "HS256"
    }
  },
  "ops": {
    "enabled": true,
    "secure": "jwt"
  },
  "plugins": [
    {
      "name": "audit-plugin",
      "module": "./dist/plugins/audit.plugin.js",
      "options": {
        "channel": "security"
      }
    }
  ],
  "scheduler": {
    "enabled": true,
    "mode": "attached",
    "jobs": {}
  }
}
```

## Fields

| Field                              | Description                                                                         |
| ---------------------------------- | ----------------------------------------------------------------------------------- |
| `port`                             | Port used when you call `app.listen(...)` or run the built CLI entrypoint           |
| `host`                             | Interface used by the CLI listener                                                  |
| `contextRoot`                      | Prefix for controller routes and ops endpoints                                      |
| `controllersPath`                  | Directory containing controller modules                                             |
| `log.level`                        | `error`, `warn`, `info`, `debug`, `trace`, or `fatal`; runtime changes via `PUT /__loglevel` are not persisted |
| `log.application`                  | Application log file                                                                |
| `log.access`                       | Access log file                                                                     |
| `log.traceRequests`                | Extra request tracing in logger integration                                         |
| `log.service`                      | Optional logical service name attached as `service` field to every structured log line |
| `cors.enabled`                     | Defaults to enabled unless explicitly set to `false`                                |
| `cors.options`                     | Passed to `cors(...)`                                                               |
| `helmet.enabled`                   | Defaults to enabled unless explicitly set to `false`                                |
| `helmet.options`                   | Passed to `helmet(...)`                                                             |
| `rateLimit.enabled`                | Mounts `express-rate-limit` only when `true`                                        |
| `rateLimit.options`                | Passed to `express-rate-limit`                                                      |
| `metrics.enabled`                  | Defaults to enabled unless explicitly set to `false`                                |
| `metrics.endpoint`                 | Prometheus endpoint outside `contextRoot`, default `/__metrics`                     |
| `telemetry.enabled`                | Enables OpenTelemetry request spans                                                 |
| `telemetry.serviceName`            | Logical service name for telemetry attributes                                       |
| `auth.jwt.enabled`                 | Enables JWT validation for JWT-protected routes                                     |
| `auth.jwt.secret`                  | Required shared HMAC secret                                                         |
| `auth.jwt.algorithm`               | `HS256`, `HS384`, or `HS512`                                                        |
| `auth.jwt.expiresIn`               | Optional token lifetime for helper tooling                                          |
| `auth.basic.enabled`               | Enables Basic Auth validation                                                       |
| `auth.basic.users`                 | Username/password map or array of `{ username, password }`                          |
| `ops.enabled`                      | Defaults to enabled unless explicitly set to `false`                                |
| `ops.secure`                       | `none`, `basic`, or `jwt`                                                           |
| `ops.healthContributorTimeoutMs`   | Optional global per-probe health budget for contributors and lifecycle `health()` (ms); unset means no limit (ADR-017, ADR-020)  |
| `plugins`                          | Ordered list of plugins loaded during startup                                       |
| `plugins[].name`                   | Optional label used in logs and diagnostics                                         |
| `plugins[].module`                 | Required Node specifier or local module path for the plugin entrypoint              |
| `plugins[].enabled`                | Optional opt-out flag for an individual plugin                                      |
| `plugins[].options`                | Opaque JSON payload exposed as `ctx.options` in the plugin                          |
| `cluster.enabled`                  | Enables the clustered primary/worker runtime when you use the bundled CLI bootstrap |
| `cluster.workers`                  | Worker count, default `os.availableParallelism()`                                   |
| `cluster.respawn`                  | Respawn unexpectedly exited workers, default `true`                                 |
| `cluster.maxRestarts`              | Maximum automatic restarts per worker slot before the primary aborts                |
| `cluster.workerShutdownTimeoutMs`  | Grace period before the primary escalates worker shutdown to `SIGKILL`              |
| `scheduler.enabled`                | Enables the scheduler bootstrap                                                     |
| `scheduler.mode`                   | `attached` or `standalone`                                                          |
| `scheduler.timezone`               | Default timezone for cron jobs                                                      |
| `scheduler.lockProvider`           | Service key or module path of a `SchedulerLockProvider` for `leaderOnly` jobs       |
| `scheduler.jobs.<name>.enabled`    | Enables or disables an individual job                                               |
| `scheduler.jobs.<name>.cron`       | Cron expression for the job                                                         |
| `scheduler.jobs.<name>.module`     | Service key or module path for the job                                              |
| `scheduler.jobs.<name>.timezone`   | Optional per-job timezone override                                                  |
| `scheduler.jobs.<name>.leaderOnly` | Skips job execution unless the configured lock provider reports leadership          |
| `scheduler.jobs.<name>.timeout`    | Per-attempt execution timeout in milliseconds (integer ≥ 1)                         |
| `scheduler.jobs.<name>.retry`      | Extra attempts after the first failed attempt (integer ≥ 0)                         |
| `scheduler.jobs.<name>.backoff`    | `{ mode: "fixed"|"exponential", baseMs, maxMs? }` delay between retries; requires `retry` |
| `scheduler.jobs.<name>.options`    | Arbitrary JSON payload passed to `run(ctx, options)`                                |
| `websocket.enabled`                | Enables Socket.IO on the shared HTTP server                                         |
| `websocket.path`                   | Socket.IO path                                                                      |
| `websocket.cors`                   | Socket.IO CORS settings                                                             |
| `websocket.rateLimit.enabled`      | Enables WebSocket rate limiting. Default `false` (no limits)                        |
| `websocket.rateLimit.windowMs`     | Fixed window for both limit dimensions. Default `60000`                             |
| `websocket.rateLimit.maxMessagesPerSocket` | Max inbound messages per socket per window (unset = unlimited)                |
| `websocket.rateLimit.maxConnectionsPerIp`  | Max concurrent authenticated connections per client IP (unset = unlimited)    |
| `websocket.rateLimit.trustProxy`   | Opt-in XFF trust for the per-IP bucket: named group/IP/CIDR or array (unset = socket address keys) |
| `websocket.rateLimit.action`       | `"disconnect"` (default) or `"drop"` for message-scope violations                   |

## Structured Logging

The application log (`log.application`) is line-oriented JSON (log4js JSON
layout). Framework request lines carry the operational fields
`requestId`, `service`, `module` and `duration` (milliseconds, two decimals)
plus free-form fields. A structured line serialises as:

```json
{
  "startTime": "2026-12-23T20:00:00.000Z",
  "categoryName": "application",
  "data": {
    "duration": 1.06,
    "message": "request completed",
    "method": "GET",
    "module": "http",
    "path": "/api/tasks",
    "requestId": "0b4c2e3f-…",
    "status": 200
  },
  "level": { "level": 20000, "levelStr": "INFO", "colour": "green" },
  "context": {},
  "pid": 4711
}
```

Determinism rules:

- `data` of a structured line is a single object whose keys are sorted
  alphabetically, so identical inputs produce byte-identical output.
- A call that passes exactly one plain object serializes it as that object
  (`"data": { … }`) instead of a one-element array; this also applies to
  consumer calls that previously produced `data: [ { … } ]` (ADR-016).
- Legacy multi-argument log calls keep the array form `"data": [ … ]`.
- The `service` field is only present when `log.service` is configured.

Per HTTP request the framework logs exactly one completion line
(`"message": "request completed"`) including the request `duration`, and one
`request_error` line per unhandled error. The completion line hangs on the
response's `finish` event, so it is written for completed requests; a client
abort before the response finishes (`close` without `finish`) stays without
a completion line. Both line kinds carry the request's
`requestId` (see [request-lifecycle.md](request-lifecycle.md) for the
`x-request-id` header contract). The access log (`log.access`) stays a
human-readable pattern line and now ends with the request's `x-request-id`.

Consumer code can emit the same shape via the exported
`createStructuredLogger(logger.app, { module: 'billing' })` helper
(see [public-api.md](public-api.md)).

## Umgebungs-Overrides

`PORT` und `HOST` überschreiben die Werte aus der Config-Datei
(Konvention: Umgebung schlägt Datei). Das gilt für jeden Start über
einen Config-Pfad, also auch für `node ./node_modules/expresto-server/dist/index.js`.

```bash
PORT=4010 HOST=0.0.0.0 node ./node_modules/expresto-server/dist/index.js
```

`PORT` muss eine Zahl zwischen 1 und 65535 sein; ungültige Werte brechen
den Start mit `Invalid PORT environment variable` ab. Leere Werte werden
ignoriert. Weitere Config-Felder haben bewusst keine Umgebungs-Overrides —
Secrets gehören in die (abgesicherte) Config-Datei, nicht in die Umgebung.

## Runtime Rules

- `cors.enabled`, `helmet.enabled`, and `metrics.enabled` are opt-out flags.
- `controllersPath` and scheduler job `module` paths are resolved from the
  current working directory unless you use absolute paths.
- `plugins[].module` resolves from the config file directory when you pass a
  config path to `createServer()`, otherwise from `process.cwd()`.
- `createServer()` always assembles the runtime and returns an Express app.
  The bundled CLI entrypoint is what decides whether an HTTP listener is opened
  and whether cluster workers are forked.
- Plugins load before `LifecycleHook.INITIALIZE` in the order listed in
  `plugins[]`.
- Plugin controller registrations are mounted after file-based controllers from
  `controllersPath`.
- Plugin startup failures abort `createServer()` and roll back tracked plugin
  services, hook registrations, event subscriptions, and controllers.
- `cluster.enabled: true` is activated only in the bundled CLI bootstrap path.
  `createServer()` itself never forks workers.
- `scheduler.mode: "standalone"` suppresses `listen()` only in the direct CLI
  startup path. It is rejected if `cluster.enabled` is also `true`.
- In clustered mode, attached scheduler startup is leader-only. Non-leader
  workers emit `expresto-server.scheduler.disabled` with
  `reason: "cluster_worker_non_leader"`.
- When `cluster.enabled: true` is configured but the runtime is created outside
  the clustered CLI bootstrap, attached scheduler startup stays disabled and
  emits `reason: "cluster_bootstrap_required"`.
- `websocket.enabled: true` together with `cluster.enabled: true` aborts
  startup with a clear error.

## Security-Sensitive Rules

- `auth.jwt.enabled: true` requires `auth.jwt.secret`
- placeholder JWT secrets are rejected at startup
- `auth.basic.enabled: true` requires at least one configured user
- `websocket.enabled: true` requires secure JWT configuration
- `websocket.rateLimit` checks run after successful handshake authentication
  and never bypass or precede a security decision
- when `NODE_ENV=production`, ops endpoints must be disabled or protected

Recommended production options:

```json
{
  "ops": {
    "enabled": false
  }
}
```

or:

```json
{
  "ops": {
    "enabled": true,
    "secure": "basic"
  }
}
```

## Tips

- Use `port: 0` only in tests when you pass config objects directly
- Keep `contextRoot` starting with `/`
- Prefer absolute log paths in packaged deployments
- Use built `.js` scheduler job modules in npm/published deployments
- Prefer built `.js` plugin entrypoints in published deployments and include the
  file extension for local plugin paths
- Treat ops and metrics responses in cluster mode as worker-local, not
  aggregated cluster-wide

_Last updated: 2026-12-23_
