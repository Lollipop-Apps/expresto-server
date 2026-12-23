---
title: Request lifecycle
description: Middleware pipeline order per request (helmet, cors, rate limit, auth, controller, error handling). Read when middleware interaction or auth ordering matters.
group: Core Concepts
order: 60
full: true
---


# Expresto Request Lifecycle

This document describes the complete lifecycle of an incoming HTTP request
inside the Expresto framework.

The goal is to make the internal flow predictable and observable for both
framework developers and projects built on top of Expresto.

---

# High-Level Request Flow

```
Client
  │
  ▼
HTTP Server (Express)
  │
  ▼
Request Context Middleware (requestId, x-request-id)
  │
  ▼
Router
  │
  ▼
Controller Resolution
  │
  ▼
Security / Authorization Hooks
  │
  ▼
Controller Handler
  │
  ▼
Business Logic
  │
  ▼
Response Serialization
  │
  ▼
HTTP Response
```

Each stage has clearly defined responsibilities and extension points.

---

# Step 1 — Incoming Request

An HTTP request arrives at the Express server.

Example:

```
GET /api/users/42
Authorization: Bearer <token>
```

Express parses the request and forwards it to the Expresto router.

Responsibilities:

- HTTP parsing
- header normalization
- body parsing

---

# Step 2 — Router

The router resolves the request to a controller method.

Responsibilities:

- match HTTP method
- match route path
- extract route parameters

Example route:

```
GET /users/:id
```

Resolved controller:

```
UserController.getUser(id)
```

If no route matches:

→ HTTP `404 Not Found`

---

# Step 3 — Controller Resolution

After routing, Expresto prepares the controller invocation.

Tasks performed:

- controller instance resolution
- parameter extraction
- request context creation

The request context contains:

```
{
  logger,
  services,
  config,
  eventBus
}
```

This context object allows controllers to access framework services
without relying on global state.

## Request ID

The request-context middleware is the first middleware in the chain and
resolves exactly one `requestId` per request:

- If the client sends an `x-request-id` header, its value is reused after
  sanitising (unsafe characters are stripped, the result is capped at 200
  characters). An empty or fully stripped value falls through to generation.
- Otherwise the framework generates a UUID v4.

The resolved id is echoed back as the `x-request-id` **response header** on
every response (success, error, ops endpoints). It is exposed to controllers
and custom middleware via `getRequestId(req)`, appears in the error payload
(`requestId`), and is attached to every structured log line of the same
request — the identifier is therefore stable across the whole request chain.

---

# Step 4 — Security Pipeline

Before executing the controller logic, the `SecurityProvider` runs its hook
pipeline:

```
beforeAuth (secured routes only)
  → authenticate (basic / jwt)
  → afterAuth (secured routes only)
  → beforeAuthorize (every matched route, incl. public)
  → SECURITY hooks (every matched route, incl. public)
  → afterAuthorize (every matched route, incl. public)
```

Typical responsibilities:

- authentication
- authorization
- request validation

HTTP authentication sources:

```
Authorization: Bearer <jwt>
Authorization: Basic <base64>
```

(WebSocket handshakes additionally support `handshake.auth.token` and
`query.token`; cookies are not an authentication source anywhere.)

Example flow:

```
verify JWT
extract user
attach user to request context
```

Failure status codes:

- missing or invalid credentials → `401 Unauthorized`
- rejection by a pipeline hook → the thrown `HttpError` status; hook errors
  without an explicit status fail closed with `401` (auth stages
  `beforeAuth`/`afterAuth`) or `403` (authorize stages
  `beforeAuthorize`/`afterAuthorize`)
- rejection by a `SECURITY` hook that throws `HttpError(403)` →
  `403 Forbidden`; a generic (status-less) error in the `SECURITY` stage
  surfaces as `500` instead. The guarded fail-closed fallbacks cover the
  four pipeline stages; `SECURITY` keeps its long-standing unguarded
  behaviour, but the request is still rejected and the controller never
  runs.
- security mode required but not configured (fail-closed) → `503`

---

# Step 5 — Controller Handler

The controller method is executed.

Example:

```
async getUser(ctx) {
  return userService.findById(ctx.params.id)
}
```

Responsibilities of controllers:

- orchestrate business logic
- validate input
- call services

Controllers should remain thin and avoid embedding heavy business logic.

---

# Step 6 — Business Logic

Business logic may interact with:

- database services
- external APIs
- message queues
- caches

Services are retrieved from the ServiceRegistry.

Example:

```
const db = ctx.services.get("database")
```

This keeps infrastructure concerns separate from controller code.

---

# Step 7 — Event Emission (Optional)

During request processing, modules may emit events through the EventBus.
Framework events follow the catalog in [event-catalog.md](./event-catalog.md),
for example:

```
eventBus.emit("expresto-server.ops.health_read", {
  endpoint: "/__health"
})
```

Events allow:

- monitoring
- plugin integrations
- asynchronous reactions

---

# Step 8 — Response Serialization

The controller return value is converted into an HTTP response.

Examples:

Controller return value:

```
{
  id: 42,
  name: "Alice"
}
```

Serialized response:

```
HTTP/1.1 200 OK
Content-Type: application/json

{
  "id": 42,
  "name": "Alice"
}
```

Errors may be converted into structured responses.

Example:

```
{
  "error": {
    "code": "NOT_FOUND",
    "message": "User not found"
  }
}
```

---

# Step 9 — Logging

Every request produces deterministic structured log lines in the application
log (JSON). The framework's request-context middleware logs exactly one
completion line when the response finishes (see Step 10), and the global
error handler logs one `request_error` line per unhandled error. Both carry
the operational fields:

```
requestId
module ("http")
method
path
status
duration (milliseconds, two decimals)
service (only when log.service is set)
```

Completion log entry (keys sorted, full serialisation):

```
{
  "startTime": "2026-12-23T20:00:00.000Z",
  "categoryName": "application",
  "data": {
    "duration": 12.4,
    "message": "request completed",
    "method": "GET",
    "module": "http",
    "path": "/api/users/42",
    "requestId": "req-123",
    "status": 200
  },
  "level": { "level": 20000, "levelStr": "INFO", "colour": "green" },
  "context": {},
  "pid": 4711
}
```

The access log line ends with the request's `x-request-id`:

```
::ffff:127.0.0.1 "GET /api/users/42" 200 12 ms req-123
```

The same `requestId` appears in the `expresto-server.http.request_error`
event payload and in the error response body. See
[configuration.md](configuration.md#structured-logging) for the full field
contract and `createStructuredLogger` for consumer-side structured logging.

---

# Step 10 — Response Sent

The HTTP response is returned to the client.

When the response has fully finished, the request-context middleware emits
the structured `request completed` line including the measured `duration`.
The hook is the response's `finish` event: a client abort (`close` without
`finish`) never fires it, so the one-completion-line guarantee covers
completed responses; aborted requests stay without a completion line.

The request lifecycle ends at this point.

Any asynchronous tasks (events, background jobs) may continue
independently of the request.

---

# Error Handling

Errors may occur at different stages.

Typical categories:

```
Routing errors
Authentication errors
Authorization errors
Validation errors
Internal server errors
```

Framework behavior:

```
400 → validation error
401 → authentication error
403 → authorization error
404 → route not found
500 → internal error
```

Errors should always be logged and converted into structured responses.

---

# Observability

Several mechanisms provide insight into the request lifecycle:

```
structured logs
EventBus events
ops endpoints
metrics
```

These tools help operators and developers understand runtime behavior.

---

# Summary

The Expresto request lifecycle is designed to be:

- predictable
- extensible
- observable

Core stages:

```
Request
→ Router
→ Controller
→ Security Hooks
→ Business Logic
→ Events
→ Response
```

Understanding this lifecycle is essential when extending the framework
or implementing custom controllers.
