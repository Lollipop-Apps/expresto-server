---
title: Design decisions (ADR log)
description: Architecture Decision Records with context and consequences. Read when questioning why something is built the way it is.
group: Repository
order: 30
full: false
---
# Expresto Architecture Decisions (ADR)

This document records important architectural decisions made during the
creation of the Expresto framework.

Architecture Decision Records (ADR) explain **why the system was designed the
way it is**.

They are important because over time developers forget the original reasoning
behind design choices.

Status note:

- ADRs may discuss roadmap ideas and historical designs that are not yet part
  of the supported release surface
- for current supported behavior, use `docs/public-api.md`,
  `docs/framework-contracts.md`, and the topic-specific runtime docs

Each decision record contains:

- context
- decision
- consequences

---

# ADR‑001 — EventBus as the Backbone of the Runtime

## Context

Many parts of the framework must communicate with each other:

- Scheduler
- WebSocket layer
- Metrics
- Logging
- Plugins

Direct dependencies between these components would create tight coupling.

Tightly coupled systems are harder to extend and test.

## Decision

Introduce a central **EventBus** for asynchronous communication.

Core API:

```
on(event, handler)
off(event, handler)
emit(event, payload)
emitAsync(event, payload)
```

Framework subsystems emit domain events.

Other modules subscribe to these events.

Example:

```
eventBus.emit("expresto-server.websocket.connected", payload)
```

## Consequences

Advantages:

- loose coupling between modules
- easy observability
- plugins can react to framework events

Trade-offs:

- debugging event flows can be harder
- event contracts must remain stable

---

# ADR‑002 — Hooks Instead of Guards

## Context

Initially the framework considered a **guard system** similar to frameworks
like NestJS.

Guards typically intercept requests and apply logic such as authentication or
validation.

However guards are often tightly coupled to the HTTP request pipeline.

## Decision

Use a **hook system** instead of guards.

Hooks allow extensions at different lifecycle phases:

```
INITIALIZE
STARTUP
PRE_INIT
CUSTOM_MIDDLEWARE
POST_INIT
SHUTDOWN
SECURITY
```

Hooks operate at the **framework lifecycle level**, not just the HTTP layer.

## Consequences

Advantages:

- hooks apply to the entire runtime
- easier plugin integration
- consistent lifecycle extension points

Trade-offs:

- less fine-grained request interception compared to guard pipelines

---

# ADR‑003 — ServiceRegistry for Infrastructure

## Context

Applications typically depend on external infrastructure:

- databases
- caches
- message queues
- search engines

Without a central registry these services become scattered across the codebase.

## Decision

Introduce a **ServiceRegistry** responsible for managing infrastructure
services.

Responsibilities:

- register services
- provide lookup
- coordinate shutdown

Example:

```
services.register("database", dbPool)
```

## Consequences

Advantages:

- consistent access to infrastructure
- centralized lifecycle management
- easier testing

Trade-offs:

- services become indirectly coupled through the registry

---

# ADR‑004 — Plugin System Built on Existing Primitives

## Context

Many frameworks introduce complex plugin systems with dedicated runtime
layers.

This often increases complexity and creates additional maintenance burden.

## Decision

Design the plugin system using existing primitives:

```
EventBus
Hooks
ServiceRegistry
```

Plugins simply receive the runtime context and compose these primitives.

The supported first release keeps the contract intentionally small:

- config-driven plugin loading through `plugins[]`
- ordered startup before `LifecycleHook.INITIALIZE`
- stable access to EventBus, hooks, services, logger, and config
- service and simple-controller registration
- rollback of plugin-owned startup state on failure

Example:

```
export default async function plugin(ctx) {

  ctx.eventBus.on("expresto-server.websocket.connected", handler)
  ctx.registerController({ route: "/plugin", handlers: [...] })

}
```

## Consequences

Advantages:

- minimal additional runtime complexity
- plugins remain lightweight
- framework core stays small

Trade-offs:

- plugins must understand framework primitives

---

# ADR‑005 — Event‑Driven Observability

## Context

Observability is often added late in projects and requires invasive code
changes.

## Decision

Emit important runtime events through the EventBus.

Examples:

```
expresto-server.websocket.connected
expresto-server.scheduler.job.success
expresto-server.scheduler.job.error
expresto-server.startup.complete
```

Monitoring systems can subscribe to these events.

## Consequences

Advantages:

- observability without modifying core logic
- plugins can collect metrics
- logging becomes event‑driven

Trade-offs:

- event volume must be controlled

---

# ADR‑006 — Scheduler as a First‑Class Subsystem

## Context

Background jobs are a common requirement for backend systems.

Typical examples:

- cleanup jobs
- batch processing
- data synchronization

Many frameworks delegate scheduling to external tools.

## Decision

Include a built‑in scheduler service.

Jobs are configured via cron expressions and loaded dynamically.

Example:

```
{
  "cron": "*/5 * * * *",
  "module": "./jobs/cleanup"
}
```

## Consequences

Advantages:

- unified runtime for HTTP and background jobs
- consistent service access
- observability through EventBus

Trade-offs:

- scheduler adds runtime complexity

---

# ADR‑007 — WebSocket Integration as Core Infrastructure

## Context

Real‑time features are increasingly common in modern applications.

Examples:

- live dashboards
- collaborative tools
- notifications

## Decision

Provide built‑in WebSocket support using Socket.IO.

The WebSocket manager integrates with:

- EventBus
- authentication
- ServiceRegistry

Connection lifecycle events are emitted.

Example:

```
expresto-server.websocket.connected
expresto-server.websocket.disconnected
```

## Consequences

Advantages:

- real‑time features integrated with the framework
- consistent authentication
- observability through events

Trade-offs:

- additional runtime dependencies

---

# ADR‑008 — Documentation as a First‑Class Feature

## Context

Many frameworks accumulate documentation over time in an unstructured
manner.

This leads to outdated or inconsistent docs.

## Decision

Maintain a structured documentation set covering:

```
architecture
runtime lifecycle
subsystems
contracts
plugin system
```

Documentation is stored in the repository and evolves with the codebase.

## Consequences

Advantages:

- easier onboarding
- clearer architectural intent
- long‑term maintainability

Trade-offs:

- documentation must be actively maintained

---

# ADR‑009 — Clustered Runtime Uses a Local Primary/Worker Model

## Context

`cluster.enabled` started as a placeholder flag, but operational users need a
real supported multi-process runtime.

At the same time, expresto-server should not over-promise features that require
additional distributed infrastructure.

In particular:

- HTTP request handling can be scaled locally with worker processes
- attached scheduler execution must stay singleton
- clustered WebSockets would require a supported adapter and sticky-session
  policy
- ops and metrics responses must not pretend to be globally aggregated when
  they are emitted by one worker

## Decision

Adopt a conservative local primary/worker clustering model:

- the primary process supervises worker lifecycle only
- workers run the normal HTTP runtime
- attached scheduler jobs run on exactly one leader worker
- worker-local ops and metrics responses expose cluster metadata explicitly
- clustered WebSockets are rejected until a supported adapter strategy exists

## Consequences

Advantages:

- real multi-process scaling without changing the `createServer()` contract
- deterministic scheduler ownership inside the local cluster
- clear operational story for worker restarts and shutdown
- unsupported WebSocket clustering fails fast instead of degrading silently

Trade-offs:

- metrics remain worker-local unless aggregated externally
- the clustered runtime is intentionally scoped to local multi-core execution
- WebSockets require a single-worker runtime for now

---

# ADR-010 — Example App Lives In-Repo; Database Facade Stays Separate

## Context

Package 1 of the roadmap requires a realistic example app that consumes the
published `expresto-server` package only, and asks for an explicit decision on
whether the planned database facade belongs in this repository or in a
companion project.

## Decision

1. The example app lives in this repository under `examples/task-api` as a
   standalone npm project (own `package.json`, no workspace linking). It
   depends on the published `expresto-server` semver range only; repo-internal
   imports are not allowed. The root test suite reproduces the published
   surface with `npm pack` and runs the example's smoke script against it
   (`tests/examples/example-app.test.ts`).
2. The database facade remains a separate project (roadmap item 10). The
   example demonstrates the service-registry integration point (a lifecycle
   service with `shutdown()`) with an in-memory store instead, so no DB
   dependency leaks into the framework's release gate.

## Consequences

- Every framework release that changes the supported surface must keep the
  example green; the smoke script is the executable definition of "covers the
  supported feature set".
- Installing the example against an unpublished version is impossible by
  design; CI therefore installs the packed tarball, which is byte-identical to
  what npm would publish.
- When the database facade ships as its own package, a follow-up example (or
  an extension of `task-api`) should consume it the same published-only way.

---

# ADR-011 — Scheduler Reliability Contract: Timeout/Retry/Backoff and a Pluggable Lock Provider

## Context

Roadmap Package 5 requires operational controls for background jobs:
per-job timeout, retry with backoff, deterministic events for both, and a
supported way to coordinate `leaderOnly` jobs across instances. Until now
`SchedulerJobConfig` had none of these, and the only leader hook was an
internal constructor callback that no supported bootstrap path could set.
Timeout semantics in JavaScript are constrained: an abandoned promise keeps
running, so a "timeout" can only end the scheduler's *interest* in an
attempt, not the attempt itself.

## Decision

1. Config surface (schema + types, additive, no breaking change):
   `scheduler.jobs.<name>.timeout` (ms per attempt), `.retry` (extra
   attempts), `.backoff { mode: fixed|exponential, baseMs, maxMs? }`, and
   `scheduler.lockProvider` (string). The schema requires `retry` whenever
   `backoff` is set.
2. Execution model: one trigger run performs at most `1 + retry` attempts.
   The timeout races each attempt; on expiry the attempt is recorded with
   `cause: "timeout"` and the reentrancy guard is released, so a hung job
   cannot block later cron triggers. Events: `.job.start` carries
   `attempt`/`maxAttempts` per attempt, `.job.timeout` and `.job.retry` are
   new, and `.job.error` carries `attempts`, `cause`, and `exhausted` to make
   retry exhaustion an explicit outcome instead of an inferred one.
3. Lock contract: a public `SchedulerLockProvider { id?; isLeader() }`
   interface. `scheduler.lockProvider` resolves through the same lookup
   order as a job module (ServiceRegistry key first, then module path) at
   scheduler start. The failure behaviour differs on purpose: on a contract
   violation there is no fallback to the module path, a registry hit
   without a valid `isLeader()` aborts immediately, just like an
   unresolvable key; both paths abort scheduler startup with
   `expresto-server.scheduler.startup_error` (`reason:
   "lock_provider_unresolved"`). `leaderOnly` without a provider keeps the
   previous single-instance behavior. The framework ships no lock backend;
   election stays infrastructure.
4. Runtime provider faults: if `isLeader()` throws or rejects during a
   trigger, the run is skipped like a `false` answer but with
   `expresto-server.scheduler.job.skipped` (`reason: "provider_error"`) and
   the serialized error. Without this, node-cron would swallow the
   rejection into its own logger and every scheduler-side visibility would
   be lost; the scheduler keeps its schedule and the reentrancy guard
   stays untouched.

## Consequences

- Consumers can bound worst-case job latency and ride out transient
  failures purely through config.
- Job authors must write idempotent job bodies: a timed-out attempt may keep
  running in the background; only its result is ignored. This is documented
  in `docs/scheduler.md`.
- Event consumers get a deterministic state machine per attempt and can alert
  on `exhausted: true` without counting events.
- Multi-instance deployments get one supported integration point instead of
  bespoke forks of the bootstrap; single-instance users pay nothing for it.
- The duplicated `SchedulerJobConfig`/`SchedulerConfig` definitions in
  `src/lib/config.ts` and `src/lib/scheduler/types.ts` were unified on the
  scheduler types (re-exported), so schema, runtime and public API share one
  source of truth.

---

# ADR-012 — Service Registry Lifecycle Contract: dependsOn, Status, health()

## Context

The roadmap's Service Registry package required dependency ordering, status
tracking, and optional health checks. Until now `register(name, instance)`
stored values without lifecycle semantics: no declared startup order, no
observable state, no aggregated health surface. Shutdown iterated insertion
order, so a dependent service could outlive the service it needs. The
registry doubles as a plain key-value store (`set()`, e.g. the internal
`routes` snapshot), and that dual role must not regress.

## Decision

1. Dependencies: `register(name, instance, { dependsOn: [...] })` (optional
   third argument, fully backward compatible). `resolveStartupOrder()`
   returns a deterministic topological order (dependencies first,
   registration order for independent services) and fails closed: unknown
   or non-lifecycle targets and cycles throw with the concrete cycle path
   in the message. `createServer()` calls it after `LifecycleHook.STARTUP`,
   so an invalid graph aborts startup through the existing rollback path.
   Shutdown reverses that order (dependents stop first); during shutdown an
   invalid graph degrades to reversed registration order instead of
   throwing, because shutdown stays best-effort.
2. Status: lifecycle services track `starting | ready | failed | stopped`.
   Registration starts at `starting`; the application signals readiness via
   `setStatus(name, 'ready')` — the registry never infers readiness. Every
   actual change emits `expresto-server.services.status.changed`.
   `shutdownAll()` moves services to `stopped` (success) or `failed`
   (shutdown threw). `getStatus()`/`listStatuses()` expose the state.
3. Health: services may expose `health()` returning `{ ok, detail? }` or a
   boolean. `healthAll()` aggregates them into
   `Record<name, { ok, checked, status, detail? }>`; a throwing `health()`
   counts as failed, services without `health()` are `ok` unless their
   status is `failed`. `detail` is owner-authored and must not contain
   secrets.
4. Plain `set()` entries keep their old contract exactly: no status, no
   warning, shut down after lifecycle services (reverse insertion order).

## Consequences

- Ops tooling gets one authoritative place for "what is up and why" —
  the basis for the later ops/health endpoint work.
- The `expresto-server.services.*` event family becomes a real state
  machine consumers can alert on; payloads stay additive (registered now
  also carries `dependsOn`).
- Apps must mark services `ready` explicitly; a forgotten `setStatus`
  shows as `starting`, never as a false `ready`.
- Health detail strings are a secret-leak surface by design; the docs
  assign responsibility to the service author, matching the framework's
  existing config-masking boundary.

---

# ADR-013 — Ops Health Contract: Contributors, Readiness/Liveness, Runtime Log Level

## Context

Package 6 (roadmap) evolves the ops endpoints from basic diagnostics into a
production-ready observability surface. Until now `/__health` only listed
service names, there was no way for infrastructure components to report
health, no registry inventory endpoint, and the `/__loglevel` idea sat
unused in the roadmap backlog. Ops endpoints are mounted behind one shared
auth policy (`ops.enabled`/`ops.secure`, fail-closed in production); any new
endpoint must inherit it. A Giovanni review also caught a real bug:
`shutdown.completed` reported `serviceCount` after the registry was cleared,
so the counter was always `0`.

## Decision

1. Health contributor contract: `ServiceRegistry.addHealthContributor(name,
   contributor)` / `removeHealthContributor` / `listHealthContributors` /
   `healthContributions()`. A contributor is a named function returning
   `{ ok, detail? }` or a boolean (sync or async); throwing counts as
   failed. Contributors join lifecycle `health()` reports in the `/__health`
   dependency section with `source: "contributor"`. The contract reuses
   `ServiceHealthResult`; `detail` stays owner-authored and secret-free —
   the same boundary as ADR-012.
2. `/__health` distinguishes liveness and readiness: `liveness.alive` is
   process-level only (dependencies never fail it; a restart would not fix a
   failing database), `readiness.ready` requires every dependency ok. Any
   failed dependency turns the result red: `status: "unhealthy"` plus HTTP
   503, with `readiness.failedDependencies` naming them. All previous
   response fields are kept (additive change).
3. `/__services` exposes the registry inventory: lifecycle entries as
   `{ name, kind: "lifecycle", status, dependsOn, health? }`, plain `set()`
   entries as `{ name, kind: "plain" }`. Service instances are never
   serialized — only registry metadata crosses the endpoint, so instance
   fields (credentials, connection strings) cannot leak.
4. Runtime log level: the `/__loglevel` idea is implemented, not dropped.
   `GET /__loglevel` reports both framework categories; `PUT /__loglevel`
   with `{ "level": "<off|fatal|error|warn|info|debug|trace>" }` changes
   them at runtime through the log4js level property. The change is
   runtime-only (config `log.level` applies again after restart). Invalid
   levels fail with 400, a missing logger bundle fails closed with 503.
5. `shutdown.started`/`shutdown.completed` carry the entry count captured
   at `shutdownAll()` start, fixing the always-zero payload.

## Consequences

- One health surface answers "is this instance ready, and which dependency
  says no" without exposing secrets; orchestrators can gate traffic on the
  503.
- Apps must mark readiness explicitly (status) and contribute probes for
  non-registry dependencies — the framework never guesses health.
- The mutating `/__loglevel` endpoint widens the ops attack surface by one
  endpoint; it is covered by the existing ops auth policy and requires
  `basic`/`jwt` in production, matching `/__config`'s trust level.
- New ops events (`ops.services_read`, `ops.loglevel_read`,
  `ops.loglevel_changed`, `ops.loglevel_error`) and two service events
  (`services.health_contributor.added`/`.removed`) extend the catalog;
  consumers must treat event payloads as additive.

---

# ADR-014 — Security Hook Pipeline: beforeAuth/afterAuth/beforeAuthorize/afterAuthorize

## Context

The roadmap's security package (roadmap section 6) called for a supported
hook pipeline around authentication and authorization. Until now the
security middleware had exactly one extension point,
`LifecycleHook.SECURITY`, which runs per matched request after
authentication. That is enough for custom role/claim checks, but apps could
not:

- reject a request before credentials are even parsed (e.g. IP allow/deny
  lists),
- observe successful authentication (who authenticated when) separately
  from the authorization decision,
- run resource-level block rules ahead of the existing `SECURITY` checks,

and had no documented failure semantics for hook errors. The authorization
event `expresto-server.security.authorize` already existed but was only
thinly specified in the catalog.

## Decision

1. Four additive `LifecycleHook` values extend the per-request pipeline:
   `BEFORE_AUTH` (secured routes, before credential validation),
   `AFTER_AUTH` (secured routes, after successful authentication),
   `BEFORE_AUTHORIZE` (every matched route, before the final decision),
   `AFTER_AUTHORIZE` (every matched route, before the controller). Fixed
   order: `beforeAuth` → authenticate → `afterAuth` → `beforeAuthorize` →
   `SECURITY` → `afterAuthorize`. The existing `SECURITY` hook keeps its
   position and behavior unchanged; apps without registered hooks behave
   exactly as before.
2. `HookContext` gains an optional `response` field, present for all
   request-scoped security hooks, so handlers can inspect or answer the
   response.
3. Blocking contract: a hook throws an `HttpError` and its status becomes
   the response status. A hook may also answer on `res` itself; once the
   response has started, the pipeline stops and `next()` is never called —
   the request never reaches the controller.
4. Fail-closed contract: any other error thrown by a pipeline hook rejects
   the request with the stage fallback status — `401 Unauthorized` for the
   auth stages, `403 Forbidden` for the authorize stages. There is no code
   path where a hook error passes the request through.
5. `expresto-server.security.authorize` is contractually the single final
   authorization decision event per matched request: `allowed` after the
   full pipeline passed, `denied` (with `status`/`error`) otherwise,
   including hook-caused denials and self-answered hook responses.

## Consequences

- Apps get typed extension points at every security stage without touching
  framework middleware ordering; the event stays the one audit trail of
  decisions.
- The contract is purely additive (new enum values, optional context field),
  so minor-version compatible per the versioning policy; existing tests for
  hook-less behavior remain the compatibility gate.
- Observer stages (`afterAuth`/`afterAuthorize`) fail closed like the
  blocking ones: an app that logs in a hook must keep the hook cheap and
  error-free, which is the honest trade-off for "no hook failure lets a
  request through".
- WebSocket handshake authentication is unchanged; it does not run this
  pipeline (HTTP request scope only).

---

# ADR-015 — WebSocket Rate Limiting: Post-Auth Limits, Edge-Triggered Event, Opt-In Default

## Context

`src/lib/websocket/` enforced JWT handshake auth and emitted lifecycle
events, but had no rate limiting at all: one authenticated client could open
unbounded sockets or flood inbound events onto the EventBus. The HTTP side
already had a config-gated limiter (`rateLimit.enabled` + options), and the
roadmap listed WebSocket rate limiting as an optional item (section 2). The
open questions were: which limit dimensions, what happens on violation, and
what the default should be.

## Decision

1. Configuration lives under `websocket.rateLimit` and mirrors the HTTP
   limiter's opt-in style: `enabled` (default `false`), `windowMs` (default
   `60000`), `maxMessagesPerSocket`, `maxConnectionsPerIp`,
   `action: "disconnect" | "drop"` (default `disconnect`). Both dimensions
   are independent; unsetting a limit means unlimited for that dimension.
2. The default is **no limiting**. A framework must not silently change the
   behavior of running deployments with a new ceiling nobody asked for;
   operators opt in explicitly, the same way `rateLimit.enabled` works for
   HTTP.
3. Checks run strictly **after** successful JWT authentication in the
   handshake middleware. Only authenticated peers occupy the per-IP
   counters, so unauthenticated floods can neither fill nor probe limiter
   state, and no rate-limit path can grant what auth denied. Connection
   violations reject the handshake (`Too many connections`); there is no
   socket to disconnect yet.
4. Message violations never reach the EventBus: the violating message is
   dropped first, then the configured action applies (`disconnect` closes
   the socket, `drop` keeps it connected and silently discards further
   over-limit messages until the window resets).
5. `expresto-server.websocket.ratelimited` is edge-triggered: at most once
   per window per socket. A per-message emission would let the abuser
   amplify load onto the very bus consumers use to observe the abuse.
6. Client IP resolution trusts the first `x-forwarded-for` entry, falling
   back to the socket address, matching the documented reverse-proxy
   deployment model. Counters are per process; the supported runtime
   rejects `websocket.enabled` together with `cluster.enabled` anyway.
   Accepted trust boundary: without a proxy in front, `x-forwarded-for` is
   client-supplied, so `maxConnectionsPerIp` is spoofable by sending
   distinct header values; deployments without a proxy must not rely on
   that dimension (the per-socket message scope is unaffected). A
   `trustProxy`-style opt-in that ignores the header unless a trusted
   proxy is configured is a future option, deliberately not implemented
   here.

## Consequences

- New supported surface: one config block, one exported type
  (`WebsocketRateLimitConfig`), one event. Purely additive, minor-version
  compatible; with the block absent, behavior is byte-identical to before
  and the existing WebSocket tests remain the compatibility gate.
- `action` only governs the message scope; the connection scope has exactly
  one sane reaction (reject the handshake). The event payload still carries
  `action` so consumers see the configured policy in both scopes.
- Fixed windows (not sliding/token-bucket) keep the implementation honest
  and stateless between windows; two bursts at a window boundary can pass
  twice the nominal limit, which is the accepted trade-off of this shape.
- `enabled: true` without any limit logs a startup warning instead of
  failing: misconfiguration should be loud, not fatal, for an optional
  hardening feature.

---

# ADR-016 — JSON Log Layout: Single Plain-Object Lines Serialize as Objects

## Context

EXPSTO-6 introduced the structured logger, whose canonical emission is one
plain object per line. log4js always stores log arguments as an array, so
the JSON layout originally wrapped every line as `data: [ … ]`, including
single-object calls (`data: [ { … } ]`). Consumers had to index into
`data[0]` to read structured fields, which is awkward and hides typos. The
framework itself never emitted single-object lines before EXPSTO-6, and no
in-repo consumer reads `data[0]`; the only JSON reader (`/__logs`) tails
raw lines without parsing.

## Decision

1. The custom `json` layout (`src/lib/setupLogger.ts`) detects lines whose
   payload is exactly one plain object (`isStructuredSingle`: array of
   length one, element is a non-null non-array object) and serializes
   `data` as that object: `data: { … }`. Field access becomes
   `data.requestId` instead of `data[0].requestId`.
2. Everything else keeps the array form. Multi-argument calls, scalar
   calls, and array arguments serialize exactly as before, so legacy
   output stays value-compatible.
3. The rule is about the shape of the call, not the caller: consumer code
   that already passed a single plain object to `logger.app.info(...)`
   changes output form with this version. That is the intentional,
   documented compatibility rule: single plain object means "this is a
   structured line".

## Consequences

- Structured lines are directly queryable (`jq '.data.requestId'`) without
  array unwrapping, and the sorted-key determinism rule applies inside
  `data`.
- Any external log pipeline that special-cased `data[0]` for framework
  lines must read `data` as an object for structured lines; the array form
  remains for everything else, and both forms are documented in
  `docs/configuration.md`.
- The framework promises no heuristic redaction inside `data`; owners keep
  that responsibility (same boundary as ADR-012/013).

---

# ADR-017 — Per-Contributor Health Timeout: Optional, Contract Field Plus Global Default

## Context

`/__health` evaluates lifecycle `health()` and all health contributors per
request. A contributor that never settles (hung database connection, dead
external API without its own timeout) blocks the whole answer, including
the liveness statement the endpoint is supposed to keep dependency-free.
Throwing contributors were already rated failed; hanging ones were not
recoverable (Giovanni review EXPSTO-3, N2).

## Decision

1. `addHealthContributor(name, fn, { timeoutMs? })` accepts an optional
   per-contributor budget (positive integer, validated at registration).
   The contributor owner declares it because only the owner knows the
   dependency's normal latency.
2. `ops.healthContributorTimeoutMs` provides a global default for
   contributors registered without their own value.
3. Both are opt-in: unset means no timeout, so existing deployments keep
   their exact behavior (same philosophy as ADR-015's inert default).
4. A contributor that exceeds its budget is rated
   `{ ok: false, detail: "health contributor '<name>' timed out after <n>ms" }`
   by `healthContributions()`; the evaluation never waits for it, and the
   endpoint keeps answering. The timer is always cleared and the losing
   promise neutralized (no unhandled rejections from a late settle).
5. Scope stays contributors. Lifecycle `health()` calls remain governed by
   ADR-012 (owner-owned, no framework timeout) to avoid silently changing
   semantics of already-merged surfaces; if ops pressure grows, extending
   the same default to `health()` is a separate decision.

## Consequences

- One hanging contributor can no longer take down the health verdict; it
  shows up as a failed dependency with an explicit timeout detail, which
  readiness gates and alerting can consume like any other failure.
- Two small additive surfaces: one optional parameter on
  `addHealthContributor`, one optional `ops` config key; both documented in
  `docs/service-registry.md`, `docs/operations.md`, and
  `docs/configuration.md`.
- Contributors racing their own internal timeouts keep working; the
  framework budget is only the outer bound.

---

# ADR-018 — TypeScript 7 Deferral: Stay on 5.9 Until the Toolchain Catches Up

## Context

The EXPSTO-DEPS dependency refresh (24.12.2026) evaluated bumping
TypeScript from 5.9.3 to 7.1.2, which is available in the default range.
The bump was attempted and reverted after three empirically reproduced
blockers (reproductions in the DEPS commit message of d048d58 and in the
Giovanni review notes for EXPSTO-DEPS, section K7):

1. TypeScript 7 ships without the legacy Compiler API. `ts-node` crashes
   with `ts.sys` undefined, which takes down `npm run validate` and
   `npm run start:dev` (both drive TypeScript through ts-node).
2. tsup's DTS phase resolves through `rollup-plugin-dts`, which on a TS7
   host requires the separate `@typescript/typescript6` compatibility
   package - the build would carry a second, hidden TypeScript compiler.
3. `@typescript-eslint` 8.77 (and its `ts-api-utils` dependency) enters an
   `ERESOLVE` conflict against TS7, so the lint gate cannot run on the new
   compiler either.

A framework cannot gate releases on a compiler its own toolchain cannot
load; a shadow-compat-package build would also violate the "one toolchain
visible in package.json" principle.

## Decision

TypeScript stays on `^5.9.3`. The dependency floor gate
(`scripts/security-floors.mjs`) does not pin a TS7 floor, and no
`overrides`/`force` workarounds are introduced. This is a deferral, not a
rejection: TypeScript itself is on a security floor of its own only where
the compiler is shipped to users, which it is not (devDependency, no
runtime surface).

## Re-evaluation anchor

Revisit at the beginning of 2027, once all three of
`@typescript-eslint` (ts-api-utils lineage), `ts-node`, and tsup's DTS
(`rollup-plugin-dts`) officially support TypeScript 7. Re-evaluation
trigger: `npm view <pkg> peerDependencies` shows a TS7-compatible range for
all three; then bump in a dedicated card with the full gate suite
(`npm test`, `npm run lint`, `npm run build`, `npm run pentest`).

## Consequences

- `npm outdated` will keep showing `typescript 7.x` as `latest`; that line
  is a known, documented deferral - do not "fix" it ad hoc.
- Docs and examples stay valid unchanged; no public API is affected.
- When the ecosystem catches up, the bump is expected to be mechanical:
  this ADR records only the toolchain constraint, not any source-level
  incompatibility (none was found in src/).

---

# ADR-019 — /__metrics Follows ops.secure: One Security Policy for the Ops Surface

## Context

The repeatable pentest gate (EXPSTO-PENTEST, 24.12.2026) recorded finding
E7: `createPrometheusRouter()` was mounted at app level in `src/index.ts`
before and independent of the ops-security chain, so `/__metrics` answered
without credentials in **all** ops modes (proven: none=200 basic=200
jwt=200). The Prometheus body enumerates route names and traffic shapes -
exactly the information the `__ops` endpoints protect behind `ops.secure`
(ADR-era decision recorded in docs/operations.md). Deployments had to
firewall the path at the proxy, and the docs even stated the gap
explicitly ("not covered by ops security settings").

## Decision

`/__metrics` is an ops endpoint and inherits the ops security policy
verbatim. The mount resolves `getOpsSecurityMode(config)` (the same
`ops.secure` source as `__ops`, docs/configuration.md) and, in mode
`basic`/`jwt`, guards the endpoint path with the identical
`security.createMiddleware(...)` pipeline - hooks included - before the
Prometheus router. Mode `none` keeps the documented open default; the
production startup guard (refusing ops-none in `NODE_ENV=production`)
already refuses the same posture for metrics whenever ops are enabled.

Deliberately **no** `metrics.secure` switch was introduced: a second knob
with its own default invites policy drift between the ops endpoints and
the metrics endpoint (open metrics behind protected ops, or vice versa).
One surface, one policy source. The residual documented posture: with
`ops.enabled: false` and `metrics.enabled: true`, the endpoint keeps
serving under `ops.secure` (unset -> `none`); operators who disable ops
but keep scrapes must set `ops.secure` or disable metrics. The pentest
instance R deliberately lives in that configuration, so the gate proves
the endpoint still boots there.

## Consequences

- Prometheus scrapers against basic/jwt deployments must present the ops
  credentials (Basic auth header or Bearer token); anonymous scrapes get
  401, forged tokens 403 - locked by `tests/ops/metrics-security.test.ts`.
- The metrics *collection* middleware (`prometheusMiddleware`) stays
  global and unguarded: it only records, never serves; the guard covers
  the endpoint that reads the registry.
- `docs/operations.md` and `docs/metrics.md` lose their "outside ops
  security" carve-out; the pentest check E7 flipped to PASS without
  touching its assertion.
- If a future card wants per-endpoint granularity (`metrics.secure`), it
  must re-open this ADR with a drift-prevention story, not just add the
  flag.

---

# ADR-020 — Health Timeout Cap Extends to Lifecycle health() (Amends ADR-017 §5)

## Context

ADR-017 §5 deliberately scoped the health timeout cap to contributors and
left lifecycle `health()` uncapped (ADR-012: owner-owned, no framework
timeout). Field evidence (connector review EXPSTO-HTC, December 2026)
showed the remaining hole: a lifecycle service whose `health()` never
settles keeps `/__health` open indefinitely even with
`ops.healthContributorTimeoutMs` configured, because the cap only wrapped
`healthContributions()` and the endpoint handler awaits `healthAll()`
first. One owner-owned probe could therefore still silence the readiness
verdict and stall every orchestrator probe behind it. Reproduction on
1.4.0/main: hanging service `health()` plus a 3000ms cap configured —
`GET /__health` did not answer within 6000ms.

## Decision

1. `healthAll()` races every lifecycle `health()` call against the global
   health budget (`ops.healthContributorTimeoutMs`, wired into the
   registry as `defaultHealthContributorTimeoutMs`), with the exact
   contributor semantics of ADR-017 §4: the call is raced, a timeout is
   rated
   `{ ok: false, checked: true, detail: "service '<name>' health() timed out after <n>ms" }`,
   the timer is always cleared, and the losing promise is neutralized.
2. The cap stays opt-in: unset means no timeout, so deployments without
   the key keep their exact previous behavior (ADR-017 §3 philosophy).
3. `healthAll()` keeps its sequential evaluation model (ADR-012); the cap
   is per contribution, so one hanging service costs at most its budget
   and every other service and contributor is still evaluated and
   reported (fail-closed per contribution).
4. ADR-017 §5 ("scope stays contributors") is superseded; ADR-017 §1-4
   stand untouched. The config key keeps the historical
   `healthContributor` spelling to avoid a breaking rename — its
   documented meaning is now the global per-probe health budget covering
   both the contributor and the service path.

## Consequences

- No single probe (contributor or lifecycle service) can keep `/__health`
  open any longer; worst-case route latency is the number of hanging
  probes times the budget.
- Deployments that already set `ops.healthContributorTimeoutMs` get the
  cap on the service path without any configuration change. Owners of
  slow-by-design services must keep `health()` under the budget or leave
  the key unset; a budget breach shows up as a failed dependency with an
  explicit timeout detail, like any other failure.

---

# Summary

These decisions define the core philosophy of the Expresto framework:

```
event-driven architecture
hook-based extensibility
service-oriented infrastructure
built-in observability
```

Future changes should respect these principles unless a new ADR replaces
them.
