---
title: Event catalog
description: All built-in event types and their payloads. Read when subscribing to framework events.
group: Reference
order: 20
full: true
---


# Expresto Event Catalog

This document lists all internal framework events emitted by Expresto.

The purpose of this catalog is to provide:

- a stable reference for developers
- integration points for plugins and extensions
- observability hooks for monitoring systems
- clear guidance for coding agents

All events follow the naming scheme:

```
expresto-server.<domain>.<event>
```

Example:

```
expresto-server.websocket.connected
```

---

# Event Naming Rules

Event names must follow these rules:

1. Lowercase
2. Dot separated
3. Domain based

```
expresto-server.<module>.<action>
```

Examples:

```
expresto-server.websocket.connected
expresto-server.scheduler.job.start
expresto-server.security.authorize
```

---

# Common Payload Structure

Events should follow a consistent payload structure when possible:

```
{
  ts: string        // ISO timestamp
  source?: string   // emitting module
  context?: object  // optional contextual data
}
```

Example:

```
{
  ts: "2025-01-01T12:00:00.000Z",
  source: "scheduler",
  context: {
    job: "cleanup"
  }
}
```

---

# WebSocket Events

### expresto-server.websocket.connected

Emitted when a client successfully connects.

Payload:

```
{
  ts: string
  source?: string
  context?: object
  socketId: string
  auth?: unknown
  socketContext?: {
    user?: unknown
    token?: string
    requestId?: string
  }
}
```

---

### expresto-server.websocket.disconnected

Emitted when a client disconnects.

Payload:

```
{
  ts: string
  source?: string
  context?: object
  socketId: string
  reason?: string
  socketContext?: {
    user?: unknown
    token?: string
    requestId?: string
  }
}
```

---

### expresto-server.websocket.error

Emitted when a WebSocket error occurs.

Payload:

```
{
  ts: string
  source?: string
  context?: object
  stage: "handshake" | "runtime"
  reason?: string
  // handshake reasons: "jwt_not_configured" | "missing_token" |
  // "invalid_token" | "rate_limit_error" (internal limiter fault,
  // connection still rejected fail-closed). Rate-limit policy rejections
  // are NOT error events; they emit websocket.ratelimited only.
  socketId?: string
  requestId?: string
  error?: string
}
```

---

### expresto-server.websocket.message

Emitted when a custom client message arrives on a socket.

Payload:

```
{
  ts: string
  source?: string
  context?: object
  socketId: string
  event: string
  payload: unknown
  socketContext?: {
    user?: unknown
    token?: string
    requestId?: string
  }
}
```

---

### expresto-server.websocket.ratelimited

Emitted when `websocket.rateLimit` is enabled and a limit is exceeded.
Edge-triggered: at most once per window per socket, never per dropped
message. The violating message is never relayed as
`expresto-server.websocket.message`.

Payload:

```
{
  ts: string
  source?: string
  context?: object
  scope: "connection" | "message"
  action: "disconnect" | "drop"
  limit: number
  windowMs: number
  count: number
  socketId?: string
  ip?: string          // connection scope
  requestId?: string
  socketContext?: {    // message scope
    user?: unknown
    token?: string
    requestId?: string
  }
}
```

`scope: "connection"` means the handshake was rejected because the client IP
is already at `maxConnectionsPerIp` authenticated connections. `scope:
"message"` means a socket sent more than `maxMessagesPerSocket` messages
inside the window; `action` then shows what the manager did with the socket.
In `scope: "connection"` the `action` field reflects the configured policy,
not an executed socket action (there is no socket to act on yet). Rate-limit
policy rejections (scope `connection`) do not emit
`expresto-server.websocket.error`; auth rejections (`missing_token`,
`invalid_token`) and internal limiter faults (`rate_limit_error`) do.

---

# Scheduler Events

### expresto-server.scheduler.started

Emitted when the scheduler starts.

Payload:

```
{
  ts: string
  source?: string
  context?: object
}
```

---

### expresto-server.scheduler.job.start

Emitted when a job attempt begins execution. A run with `retry` configured
emits one `.start` per attempt.

Payload:

```
{
  ts: string
  source?: string
  context?: object
  job: string
  attempt: number
  maxAttempts: number
}
```

---

### expresto-server.scheduler.job.success

Emitted when a job run finishes successfully (possibly after retries).

Payload:

```
{
  ts: string
  source?: string
  context?: object
  job: string
  durationMs: number
  attempt: number
  maxAttempts: number
  attempts: number
}
```

---

### expresto-server.scheduler.job.timeout

Emitted when an attempt exceeds the job's configured `timeout`. The attempt
then counts as failed, so a `.retry` or `.error` event follows.

Payload:

```
{
  ts: string
  source: "scheduler-service"
  job: string
  attempt: number
  maxAttempts: number
  timeoutMs: number
  durationMs: number
}
```

---

### expresto-server.scheduler.job.retry

Emitted when a failed attempt will be retried after `delayMs` of backoff.

Payload:

```
{
  ts: string
  source: "scheduler-service"
  job: string
  attempt: number
  nextAttempt: number
  maxAttempts: number
  delayMs: number
  cause: "error" | "timeout"
  error: object
}
```

---

### expresto-server.scheduler.job.error

Emitted when a job run fails. `exhausted: true` means all `1 + retry`
attempts failed; `attempts` reports how many were made. `cause` is the
failure class of the final attempt.

Payload:

```
{
  ts: string
  source?: string
  context?: object
  job: string
  durationMs: number
  error: unknown
  attempt: number
  maxAttempts: number
  attempts: number
  exhausted: boolean
  cause: "error" | "timeout"
}
```

---

### expresto-server.scheduler.stopped

Emitted when the scheduler shuts down.

Payload:

```
{
  ts: string
  source?: string
  context?: object
}
```

### expresto-server.scheduler.disabled

Emitted when the scheduler intentionally does not start.

Payload:

```
{
  ts: string
  source: "scheduler-runtime"
  reason: "config_disabled" | "cluster_bootstrap_required" | "cluster_worker_non_leader"
}
```

### expresto-server.scheduler.starting

Emitted when scheduler bootstrap begins (before job registration).

Payload: standard event payload (`ts`, `source`, `context`).

### expresto-server.scheduler.startup_error

Emitted when scheduler bootstrap fails — including an unresolvable
`scheduler.lockProvider` (`reason: "lock_provider_unresolved"`). Note: the
`cluster.enabled` + `scheduler.mode: "standalone"` rejection does not reach
this event — it is rejected earlier by cluster validation, before the
EventBus exists.

Payload:

```
{
  ts: string
  source: "scheduler-runtime"
  reason: string
  mode: string
  error: object
}
```

### expresto-server.scheduler.stopping

Emitted when scheduler shutdown begins.

Payload: standard event payload (`ts`, `source`).

### expresto-server.scheduler.job.skipped

Emitted when a scheduled run is skipped.

Payload:

```
{
  ts: string
  source: "scheduler-service"
  job: string
  reason: "running" | "not_leader" | "provider_error"
  error?: { name?: string; message: string; stack?: string }  // provider_error only
}
```

`reason: "provider_error"` means the configured lock provider's
`isLeader()` threw or rejected at trigger time; the scheduler treats it
like a skip, keeps its schedule, and releases no reentrancy state (the run
never started).

### expresto-server.scheduler.timeout.start / .success / .error

Emitted around job-context timeout operations (`name` identifies the
timeout). `.success` carries `durationMs`, `.error` carries the serialized
error.

---

# Security Events

### expresto-server.security.authorize

Emitted once per matched request as the final authorization decision of the
security hook pipeline (`beforeAuth` → authenticate → `afterAuth` →
`beforeAuthorize` → `SECURITY` → `afterAuthorize`).

`result: "allowed"` means the full pipeline passed and the request is handed
to the controller. `result: "denied"` covers failed authentication, a blocking
pipeline hook (thrown `HttpError`), a failing pipeline hook (fail-closed), and
a hook that answered on the response itself (then `status` is the sent status
code and `error` is `handled by security hook response`).

Payload:

```
{
  ts: string
  source?: string
  context?: object
  mode: "none" | "basic" | "jwt"
  method: string
  path: string
  route: string
  controller: string
  result: "allowed" | "denied"
  status?: number
  error?: string
}
```

---

# Ops Events

Operational endpoints may emit events for observability.

### expresto-server.ops.*

Operational endpoints emit:

```
expresto-server.ops.health_read
expresto-server.ops.routes_read
expresto-server.ops.services_read
expresto-server.ops.config_read
expresto-server.ops.config_error
expresto-server.ops.logs_read
expresto-server.ops.logs_error
expresto-server.ops.logs_not_found
expresto-server.ops.loglevel_read
expresto-server.ops.loglevel_changed
expresto-server.ops.loglevel_error
```

`ops.loglevel_changed` carries `from` and `to` objects with the
`application`/`access` levels before and after the change.
`ops.health_read` carries the outcome (`status`, `failedDependencies`).

All payloads follow:

```
{
  ts: string
  source?: string
  context?: object
  ...eventSpecificFields
}
```

---

# Service Registry Events

### expresto-server.services.registered

Payload carries `name` and the declared `dependsOn` list:

```
{
  ts: string
  source?: string
  context?: object
  name: string
  dependsOn: string[]
}
```

### expresto-server.services.status.changed

Emitted on every actual lifecycle status change of a registered service.
`from`/`to` are one of `starting`, `ready`, `failed`, `stopped`. During
`shutdownAll()` services transition to `stopped` (success) or `failed`
(shutdown threw) before the registry is cleared.

Payload:

```
{
  ts: string
  source?: string
  context?: object
  name: string
  from: string
  to: string
}
```

### expresto-server.services.set
### expresto-server.services.removed
### expresto-server.services.health_contributor.added

Emitted when `addHealthContributor()` registers or replaces a contributor.
`replaced` is `true` when a contributor with that name already existed.

```
{
  ts: string
  source?: string
  context?: object
  name: string
  replaced: boolean
}
```

### expresto-server.services.health_contributor.removed

Emitted on every `removeHealthContributor()` call. `removed` is `false`
when no contributor with that name existed.

```
{
  ts: string
  source?: string
  context?: object
  name: string
  removed: boolean
}
```

### expresto-server.services.shutdown.started
### expresto-server.services.shutdown.success
### expresto-server.services.shutdown.skipped
### expresto-server.services.shutdown.error
### expresto-server.services.shutdown.completed

`shutdown.started` and `shutdown.completed` carry `serviceCount`: the number
of registry entries present when `shutdownAll()` started (captured before
the registry is cleared, so it is non-zero whenever services were shut down).

Payload:

```
{
  ts: string
  source?: string
  context?: object
  ...eventSpecificFields
}
```

---

# Future Events

The following domains may introduce additional events:

```
expresto-server.metrics.*
expresto-server.cluster.*
expresto-server.database.*
```

New events must be documented in this file.

---

# Guidelines for Developers

When introducing new events:

1. Follow the naming convention
2. Document the event here
3. Provide a stable payload structure
4. Avoid breaking existing payload contracts

Events are part of the public extension interface of the framework.

Treat them as a stable API.

---

# HTTP Events

### expresto-server.http.request_error

Emitted by the global error handler for every unhandled request error,
before the error response is sent. A legacy, unprefixed `error` event is
emitted in parallel for backward compatibility.

Payload:

```
{
  ts: string
  source: "http-error-handler"
  status: number
  url: string
  method: string
  code: string
  message: string
  requestId: string
}
```

---

# EventBus Events

### expresto-server.eventbus.listener_error

Emitted when a registered EventBus listener throws. Unlike other framework
events this payload is raw (no `ts`/`source` envelope). If nobody subscribes
to this event, the EventBus `onUnhandledListenerError` fallback runs instead.

Payload:

```
{
  event: string        // the event whose listener failed
  error: unknown       // the thrown error
  payload: unknown     // the original event payload
}
```

---

# Summary

The EventBus enables loose coupling between modules.

Typical consumers:

- monitoring systems
- plugins
- scheduler jobs
- WebSocket bridges

Always keep this catalog up to date when adding new events.
