---
title: Agent guidelines (framework repo)
description: Rules for coding agents changing the framework itself - architecture, testing, docs duties. Read before editing this repository.
group: Repository
order: 20
full: false
---


# Expresto – Agent Guidelines

This document defines architectural and coding rules for automated coding agents
(Codex, ChatGPT, etc.) working inside the Expresto repository.

Agents must follow these guidelines to keep the framework consistent.

---

# 1. General Principles

Agents must follow these rules:

- Do NOT break existing public APIs.
- Always update tests when behavior changes.
- Keep the framework modular.
- Prefer simple, predictable designs.
- Avoid hidden side effects.

When modifying code:

1. Check tests
2. Update documentation
3. Ensure backward compatibility

---

# 2. Project Structure

The project follows a strict structure.

```
src/
  core/
  lib/
  jobs/
  types/

docs/

 tests/
```

Rules:

- `core` → framework runtime features (ops endpoints)
- `lib` → reusable components (controllers loading, hooks, events, services,
  scheduler, security, websocket, clustering)
- `jobs` → example scheduler jobs used by the default config
- `types` → public type definitions

Agents must NOT randomly introduce new top‑level folders.

---

# 3. EventBus Rules

The EventBus is the central internal communication system.

Allowed methods:

```
on(event, handler)
off(event, handler)
emit(event, payload)
emitAsync(event, payload)
```

Naming rules for events:

```
expresto-server.*
expresto-server.websocket.*
expresto-server.scheduler.*
expresto-server.ops.*
expresto-server.security.*
```

Example:

```
expresto-server.websocket.connected
expresto-server.websocket.disconnected
expresto-server.scheduler.job.start
expresto-server.scheduler.job.success
```

Payload structure should be predictable:

```
{
  ts: string,
  source?: string,
  context?: object
}
```

Events must always be emitted asynchronously if handlers may perform I/O.

---

# 4. Scheduler Rules

The scheduler executes cron-based jobs.

Rules:

- Jobs must run asynchronously
- Jobs must not block the event loop
- Jobs receive a context object

Job context:

```
{
  logger,
  services,
  eventBus,
  config
}
```

Scheduler must emit events:

```
expresto-server.scheduler.started
expresto-server.scheduler.job.start
expresto-server.scheduler.job.success
expresto-server.scheduler.job.error
expresto-server.scheduler.stopped
```

Agents must not introduce blocking code inside scheduler tasks.

---

# 5. WebSocket Rules

The WebSocketManager integrates real‑time connections.

Authentication sources:

```
handshake.auth.token
query.token
Authorization header
```

Connection context should expose:

```
socket.context.user
socket.context.token
socket.context.requestId
```

Required events:

```
expresto-server.websocket.connected
expresto-server.websocket.disconnected
expresto-server.websocket.error
```

---

# 6. Service Registry Rules

The ServiceRegistry manages lifecycle of infrastructure services.

Rules:

- Services must be registered explicitly
- Services should implement one of:

```
shutdown()
close()
```

If neither exists:

→ a warning must be logged

Services should be stopped during shutdown using:

```
shutdownAll()
```

Agents must ensure services shut down gracefully.

---

# 7. Security System

Authentication and authorization is implemented by the `SecurityProvider`
plus the lifecycle hook system.

Authorization pipeline:

```
SecurityProvider middleware (per matched route)
  → beforeAuth (secured routes only, can reject with 401)
  → authenticate (basic / jwt)
  → afterAuth (secured routes only, observer)
  → beforeAuthorize (every matched route, incl. public ones, can reject with 403)
  → LifecycleHook.SECURITY (runs for every matched route, including public ones)
  → afterAuthorize (every matched route, incl. public ones, observer)
  → controller handler
```

Pipeline hook errors reject the request fail-closed (`401` auth stages,
`403` authorize stages); see docs/lifecycle-hooks.md.

Authorization events may be emitted:

```
expresto-server.security.authorize
```

Agents must not embed project‑specific auth logic into the framework.

---

# 8. Ops Controller

Operational endpoints provide runtime diagnostics.

Endpoints:

```
/__health
/__routes
/__config
/__logs
```

Rules:

- Sensitive configuration must be redacted
- Endpoints must never expose secrets
- Response structures must stay stable

---

# 9. Logging Rules

Logging should be structured.

Preferred fields:

```
requestId
service
module
duration
```

Agents must not introduce excessive logging noise.

---

# 10. Testing Requirements

Every behavioral change requires tests.

Test framework:

```
vitest
```

Coverage targets:

```
> 90%
```

Critical areas requiring tests:

- EventBus
- Scheduler
- WebSocket authentication
- ServiceRegistry shutdown
- Ops endpoints

---

# 11. Coding Style

Preferred style:

- async/await
- explicit typing
- minimal abstractions

Avoid:

- unnecessary dependency injection
- magic behavior
- global state

---

# 12. Documentation

When code behavior changes:

Agents must update documentation in:

```
docs/
```

Relevant files include:

```
event-system.md
scheduler.md
lifecycle-hooks.md
websocket.md
```

Documentation is agent-ready: every page under `docs/` carries YAML
frontmatter (`title`, `description`, `group`, `order`, `full`) and the
generated `llms.txt` / `llms-full.txt` ship with the npm package. When adding
a new doc page, add the frontmatter, register the page in
`scripts/gen-llms.mjs` (SOURCES), and run `npm run docs:llms`. CI fails on
stale generated files (`tests/docs/agent-docs.test.ts`).

---

# Summary

Agents working on Expresto must:

1. Preserve architecture
2. Maintain backward compatibility
3. Extend the EventBus consistently
4. Add tests for behavioral changes
5. Update documentation when necessary

The goal is a clean, modular, predictable framework.
