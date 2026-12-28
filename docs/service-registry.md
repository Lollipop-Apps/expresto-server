---
title: Service registry
description: Registering app services on the runtime, lookup from controllers/plugins, dependency ordering, status tracking, health checks, and shutdown() lifecycle. Read when adding stateful resources (connections, stores, caches).
group: Features
order: 10
full: true
---
# Service Registry

The ServiceRegistry is the shared runtime store for infrastructure services
such as database clients, queues, caches, and route metadata.

It is available through hook context as `ctx.services` and is also exported
from the package root.

## Typical Usage

Register a service during startup:

```ts
import { hookManager, LifecycleHook } from 'expresto-server';

hookManager.on(LifecycleHook.STARTUP, async ctx => {
  const db = await connectDatabase();
  ctx.services.set('db', db);
});
```

Access a service later:

```ts
import { hookManager, LifecycleHook } from 'expresto-server';

hookManager.on(LifecycleHook.POST_INIT, async ctx => {
  if (ctx.services.has('db')) {
    const db = ctx.services.get('db');
    void db;
  }
});
```

## Supported API

The stable ServiceRegistry methods in v1 are:

- `register(name, instance, options?)`
- `set(name, instance)`
- `get(name)`
- `has(name)`
- `remove(name)`
- `delete(name)`
- `list()`
- `getAll()`
- `shutdownAll()`

Lifecycle additions (additive, see ADR-012):

- `getStatus(name)` — current `ServiceStatus` or `undefined`
- `setStatus(name, status)` — assign a status (emits an event on change)
- `listStatuses()` — `{ name, status, dependsOn }[]` in registration order
- `resolveStartupOrder()` — dependency-resolved startup order (fail-closed)
- `healthAll()` — aggregated health report for all lifecycle services

Health contributor additions (additive, see ADR-013):

- `addHealthContributor(name, contributor)` — register/replace a named probe
- `removeHealthContributor(name)` — remove one; returns whether it existed
- `listHealthContributors()` — contributor names in registration order
- `healthContributions()` — run all contributors, `Record<name, { ok, detail? }>`

Exported types: `ServiceStatus`, `ServiceRegisterOptions`,
`ServiceHealthResult`, `ServiceHealthReport`, `ServiceStatusInfo`,
`HealthContributor`.

## Lifecycle

Entries added via `register()` are lifecycle services with three extra
capabilities. Entries added via `set()` stay plain values without any
lifecycle tracking.

### Dependencies (`dependsOn`)

`register()` accepts an optional third argument:

```ts
ctx.services.register('db', dbClient, { dependsOn: ['config'] });
```

`createServer()` resolves the dependency graph right after the `STARTUP`
hook via `resolveStartupOrder()`. The returned order lists every dependency
before its dependents; independent services keep registration order. The
resolution fails closed — `createServer()` aborts when

- a `dependsOn` entry names an unknown or non-lifecycle service
  (`Service 'redis' depends on unknown service 'config'.`), or
- the graph contains a cycle (`Service dependency cycle detected:
  a -> b -> a.`).

Services registered after `createServer()` returned (for example directly on
`runtime.services` in the app bootstrap) are not covered by that automatic
pass; call `runtime.services.resolveStartupOrder()` yourself to validate
them, as the task-api example does.

### Status tracking

Every lifecycle service carries a `ServiceStatus`:

| Status     | Meaning                                                        |
| ---------- | -------------------------------------------------------------- |
| `starting` | registered, not yet confirmed ready (initial status)             |
| `ready`    | the application or owning plugin marked the service usable via `setStatus()` |
| `failed`   | shutdown errored, or the application or owning plugin marked failure via `setStatus()` |
| `stopped`  | `shutdownAll()` finished the service successfully                |

The application signals readiness with `setStatus(name, 'ready')`; the
registry itself never infers readiness. Services registered by a plugin via
`ctx.registerService()` are marked by their owning plugin through
`ctx.services.setStatus()` — scoped to own registrations, while
`ctx.services.getStatus()` reads are global (see
[Plugin System](./plugin-system.md)). Every actual status change emits
`expresto-server.services.status.changed` (see the event catalog).
`getStatus(name)` and `listStatuses()` expose the current state; plain
`set()` entries report `undefined` and cannot be assigned a status.

### Health checks (`health()`)

A service may expose an optional `health()` method:

```ts
class CacheService {
  health(): ServiceHealthResult {
    return { ok: this.entries.size < this.capacity, detail: `${this.entries.size} entries` };
  }
}
```

`healthAll()` runs every available `health()` and returns a
`Record<name, ServiceHealthReport>` in registration order:

- `checked: true` — the service exposed `health()` and it was executed; a
  throwing `health()` counts as `ok: false` with the error message as detail.
- `checked: false` — no `health()` method; the service is reported `ok` as
  long as its tracked status is not `failed`.
- `health()` may return `{ ok, detail? }` or a plain boolean.
- Every `health()` call is raced against the global health budget
  `ops.healthContributorTimeoutMs` (opt-in, unset by default, i.e. no
  timeout): a call that does not settle in time is rated `ok: false`,
  `checked: true` with the detail
  `service '<name>' health() timed out after <n>ms`, and the evaluation
  continues with the remaining services instead of hanging `/__health`
  (ADR-017 §4 semantics, extended to the service path by ADR-020).

`detail` strings are authored by service owners and must never contain
secrets.

Readiness and status are two axes that together form the contract. For
services *with* a `health()` method, the `/__health` readiness verdict (and
the 503 path) is driven solely by the probe's `ok`; the tracked status only
appears for display, as `dependencies.status` in `/__health` and in
`/__services`. Services *without* `health()` derive `ok` from the status
instead (`ok` unless `failed`). `health()` is thus authoritative for
readiness, while `setStatus()` drives status, visualization, and the
`status.changed` event: marking a probed service `failed` does not turn
`/__health` red as long as its `health()` keeps reporting `ok`.

### Health contributors (`addHealthContributor()`)

Components that are not lifecycle services (or that you simply do not want
to `register()`) can still contribute to the `/__health` dependency report.
A contributor is a named function returning `{ ok, detail? }` or a boolean,
sync or async, with an optional per-contributor timeout:

```ts
runtime.services.addHealthContributor(
  'search-index',
  () => ({
    ok: index.isHealthy(),
    detail: `${index.docCount} docs`,
  }),
  { timeoutMs: 500 }
);
```

Rules:

- Names are unique; adding an existing name replaces the contributor.
- A throwing/rejecting contributor counts as `ok: false` with the error
  message as detail.
- `timeoutMs` bounds how long the contributor may take; without it the
  global `ops.healthContributorTimeoutMs` applies (unset by default, i.e.
  no timeout). A contributor that does not settle in time is rated
  `ok: false` with the timeout as detail, and `/__health` keeps answering
  instead of hanging on it (ADR-017). The same global default also caps
  every lifecycle `health()` call in `healthAll()` (ADR-020).
- `healthContributions()` runs all of them and returns
  `Record<name, { ok, detail? }>` in registration order.
- `shutdownAll()` clears contributors together with the registry.
- `detail` is owner-authored and must never contain secrets — same boundary
  as `health()` detail.

See [ops endpoints](./operations.md) for how these reports surface in
`/__health`.

## Shutdown Behavior

`shutdownAll()` calls one of these methods on each registered service if
available:

- `shutdown()`
- `close()`

Lifecycle services are shut down in reverse startup order, so dependents
stop before the services they depend on; plain `set()` entries follow in
reverse insertion order. After a successful call the service status becomes
`stopped`, after a throwing call `failed` (shutdown stays best-effort and
continues with the remaining services).

If neither method exists, behavior depends on how the entry was added:

- Entries added via `register()` are treated as lifecycle services: the
  registry logs a warning, marks the service `stopped`, and continues.
- Entries added via `set()` are treated as plain values (for example the
  framework's internal `routes` snapshot): `shutdownAll()` skips them
  silently. If such a value exposes `shutdown()`/`close()`, it is still called.

The central runtime already calls `shutdownAll()` during graceful shutdown, so
applications usually do not need to call it from their own shutdown hooks.

## Recommendations

- Register services under stable, descriptive names
- Prefer `has()` before `get()` when a service is optional
- Give long-lived services a `shutdown()` or `close()` method
- Declare `dependsOn` for real startup orderings; keep `health()` cheap and secret-free
- Mark services `ready` only after initialization actually succeeded
- Avoid storing request-scoped values in the registry

_Last updated: 2026-12-28_
