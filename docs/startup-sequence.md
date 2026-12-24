---
title: Startup sequence
description: Exact ordering of plugin load, INITIALIZE/STARTUP hooks, controller mounting and listen. Read when code must run at a specific boot stage (hook listeners registered after createServer() are too late).
group: Core Concepts
order: 20
full: true
---
# Expresto Startup Sequence

This document describes the runtime order implemented by `createServer()` and
the direct CLI bootstrap in `src/index.ts`.

## `createServer()` Bootstrap

`createServer()` assembles the runtime and returns:

- `app`
- `config`
- `logger`
- `hookManager`
- `eventBus`
- `services`
- `getSocketServer()` (returns `undefined` until `app.listen()` has attached
  the shared HTTP server with `websocket.enabled=true`)

It does not call `listen()` by itself. Any `listen()` call on the returned
`app` is captured by the runtime, so graceful shutdown closes the HTTP server
regardless of whether the CLI or the embedding application started it.

### Runtime Order

1. Load and validate configuration (from a path — which also initializes the
   config singleton used by `GET /__config` — or take the given `AppConfig`
   object). `PORT` and `HOST` environment variables override the file values.
2. Validate cluster runtime rules, then runtime security rules.
3. Create logger, EventBus, ServiceRegistry, and Express app.
4. Create the `SecurityProvider`.
5. Load configured plugins in config order (disabled entries are skipped).
   Plugin failures roll back already-loaded plugins and abort startup.
6. Emit `LifecycleHook.INITIALIZE`.
7. Emit `LifecycleHook.STARTUP`.
8. Resolve the service dependency graph (`services.resolveStartupOrder()`)
   and log the startup order. Unknown `dependsOn` targets or cycles abort
   startup here (fail-closed, see docs/service-registry.md).
9. Start the scheduler (when `scheduler.enabled !== true` this emits
   `expresto-server.scheduler.disabled` and is a no-op).
10. Emit `LifecycleHook.PRE_INIT`.
11. Mount built-in middleware:
    - Prometheus middleware and `/__metrics` when `metrics.enabled !==
    false`; in ops modes `basic`/`jwt` the endpoint is guarded by the same
    security pipeline as `__ops` (ADR-019)
    - `express.json()`
    - `cors(...)` when `cors.enabled !== false`
    - `helmet(...)` when `helmet.enabled !== false`
    - `express-rate-limit` when `rateLimit.enabled === true`
    - OpenTelemetry middleware
12. Emit `LifecycleHook.CUSTOM_MIDDLEWARE`.
13. Mount access logging.
14. Load controllers (file-based first, then plugin-registered) and register
    route metadata.
15. Mount ops endpoints when `ops.enabled !== false`.
16. Emit `LifecycleHook.POST_INIT`.
17. Return the assembled runtime object.

If any step inside the bootstrap throws, the runtime shuts down services,
rolls back plugin registrations, and rethrows — `createServer()` never
returns a partially assembled runtime.

## Direct CLI Execution

When `dist/index.js` is executed directly:

1. The config file is loaded and validated first.
2. Cluster/runtime compatibility rules are checked before any listener starts.
3. If `cluster.enabled !== true`, the normal single-process runtime starts:
   - `createServer()` runs
   - standalone scheduler mode suppresses HTTP `listen()`
   - otherwise the framework calls `app.listen(config.port, config.host)`
4. If `cluster.enabled === true`, the primary process starts instead:
   - worker processes are forked
   - each worker runs the normal `createServer()` bootstrap
   - each worker calls `app.listen(config.port, config.host)` on the shared port
   - only the leader worker starts the attached scheduler
5. If WebSockets are enabled in a non-clustered runtime,
   `WebSocketManager` is attached to the shared HTTP server.

## Shutdown Order

On `SIGINT`, `SIGTERM`, `uncaughtException`, or `unhandledRejection`:

1. Scheduler shutdown begins.
2. `LifecycleHook.SHUTDOWN` is emitted.
3. All registered services are shut down through `ServiceRegistry.shutdownAll()`.
   With WebSockets enabled this includes `WebSocketManager.shutdown()`, whose
   `io.close()` also closes the shared HTTP server it is attached to.
4. The HTTP server is closed if one was started through the runtime's
   `app.listen()` (CLI bootstrap or embedding application alike). The close is
   idempotent: a server that no longer listens (e.g. already closed through
   socket.io in step 3) is not closed a second time, so no spurious
   `ERR_SERVER_NOT_RUNNING` error is logged.
5. Log appenders are flushed as the very last step: the runtime waits for the
   log4js shutdown callback so the shutdown lines above reach the log file
   before the process exits, capped by a 2-second ceiling so a hanging
   appender cannot block the exit.
6. The process exits.

Clustered CLI shutdown adds a primary-driven outer layer:

1. the primary receives `SIGINT` or `SIGTERM`
2. the primary sends `SIGTERM` to each worker
3. each worker performs the normal shutdown order above
4. after `cluster.workerShutdownTimeoutMs`, the primary sends `SIGKILL` to any
   remaining workers
5. the primary flushes its logger and exits

## Failure Behavior

- Config validation failures abort startup before any runtime is returned.
- Failing `INITIALIZE`, `STARTUP`, `PRE_INIT`, or `POST_INIT` hooks abort
  `createServer()`.
- Failing plugin setup aborts `createServer()` and rolls back all plugins
  loaded so far (services, hooks, event subscriptions, controller
  registrations).
- Failing scheduler bootstrap aborts `createServer()`.
- An unresolvable service dependency graph (unknown `dependsOn` target or
  cycle) aborts `createServer()` right after the `STARTUP` hook.
- Failing `CUSTOM_MIDDLEWARE` hooks are logged and bootstrap continues.
- `cluster.enabled` with `scheduler.mode: "standalone"` aborts before worker
  startup.
- `cluster.enabled` with `websocket.enabled: true` aborts before worker
  startup.

_Last updated: 2026-12-23_
