---
title: Release plan
description: Version-to-package mapping and release gates. Read when deciding what is in which release.
group: Releases
order: 10
full: false
---
# Releases

This document tracks the planned feature scope per version for expresto-server.

It complements [roadmap.md](./roadmap.md):

- `docs/roadmap.md` describes the implementation packages and branch flow
- `docs/releases.md` describes which feature sets belong to which released
  version

## Release Rules

- The first public npm prerelease is tracked as `1.0.0-beta`
  (npm-compatible form of `1.0.0.beta`).
- Follow-up prereleases use npm-compatible suffixes such as `1.0.0-beta.1`
  and `1.1.0-beta`.
- Prereleases may be published before the example project is complete.
- No version may be declared stable until the example project covers the full
  supported feature set of that version.
- The example project must consume the published package only, not repo-local
  internal imports.
- When a stable release adds new supported features, the example project must
  be extended to cover those features before that version is declared stable.

## 1.0.0-beta

Status: published historical first public prerelease

Goal: publish the original supported v1 core on npm for early adopters and
integration testing.

Release notes:

- [1.0.0-beta](./release-notes/1.0.0-beta.md)

Roadmap scope:

- completed beta-foundation work archived from the active roadmap

Included feature set:

- npm packaging for CommonJS and ESM consumers
- published runtime schema and stable package entrypoints
- fail-closed JWT and Basic Auth behavior
- production-safe ops endpoint policy
- `createServer()` runtime bootstrap
- file-based controller loading
- lifecycle hooks
- EventBus and ServiceRegistry primitives
- Prometheus metrics and OpenTelemetry request tracing
- attached and standalone scheduler runtime
- optional WebSocket support on the shared HTTP server
- v1 public API and runtime contracts documented under `docs/`

Explicitly not included:

- stable example project requirement for release promotion
- plugin loading and plugin configuration
- real multi-process cluster runtime
- public Socket.IO accessor API

Release gate:

- beta-foundation work is complete
- package validation, tests, and coverage were green at publish time
- release notes were drafted
- supported docs were aligned with the implementation

## 1.0.0-beta.1

Status: published historical follow-up prerelease

Goal: publish the supported v1 core plus the new WebSocket runtime extension
API on npm for broader integration testing before the stable `1.0.0` release.

Release notes:

- [1.0.0-beta.1](./release-notes/1.0.0-beta.1.md)

Roadmap scope:

- completed beta-foundation work
- completed Package 4 from [roadmap.md](./roadmap.md)

Included feature set:

- everything from `1.0.0-beta`
- supported WebSocket extension API via `ExprestoRuntime.getSocketServer()`
- documented runtime timing rules for pre-listen, post-listen, and disabled
  WebSocket modes
- strengthened coverage baseline requiring at least 85% statements, functions,
  and lines

Explicitly not included:

- stable example project requirement for release promotion
- plugin loading and plugin configuration
- real multi-process cluster runtime

Release gate:

- `npm run build`, `npm test`, and `npm run coverage` are green
- the WebSocket runtime API is covered by automated tests
- release notes are drafted
- supported docs are aligned with the implementation

## 1.0.0

Status: planned first stable release

Goal: mark the v1 core as stable for production use.

Roadmap scope:

- Package 1 from [roadmap.md](./roadmap.md)
- published prerelease foundation from `1.0.0-beta.1`

Included feature set:

- everything from `1.0.0-beta.1`
- example project completed for the supported v1 surface
- example project referenced from README and integration docs

Stable release gate:

- Package 1 from [roadmap.md](./roadmap.md) is complete
- the example project uses the published package only
- the example project covers:
  - controller contract
  - JWT and Basic Auth
  - lifecycle hooks
  - EventBus and ServiceRegistry usage
  - ops endpoints and metrics
  - scheduler setup
  - supported WebSocket setup and extension path
- smoke checks validate example startup and basic requests

## 1.1.0-beta

Status: published prerelease (superseded in-tree by `1.1.0-beta.1`)

Goal: publish the clustered runtime preview for broader operational and
integration testing before the stable minor release.

Release notes:

- [1.1.0-beta](./release-notes/1.1.0-beta.md)

Roadmap scope:

- completed Package 2 from [roadmap.md](./roadmap.md)
- completed Package 3 from [roadmap.md](./roadmap.md) (supported plugin system)

Included feature set:

- everything from `1.0.0-beta.1`
- clustered primary/worker bootstrap through the bundled CLI runtime
- leader-only scheduler ownership in cluster mode
- documented cluster shutdown and worker restart behavior
- worker-local ops and metrics output with explicit cluster metadata
- automated integration coverage for clustered startup and restart flow
- supported plugin system: `plugins` configuration, ordered plugin loading
  before `LifecycleHook.INITIALIZE`, stable plugin context, and rollback of
  plugin services, hooks, event subscriptions, and controller registrations
  on setup failure (see [plugin-system.md](./plugin-system.md))

Explicitly not included:

- stable example project requirement for release promotion
- clustered WebSocket deployments

Release gate:

- `npm test` and `npm run coverage` are green
- clustered runtime bootstrap is covered by automated integration tests
- supported cluster documentation is aligned with the implementation

## 1.1.0-beta.1

Status: published to npm on 2026-12-13 (`beta` dist-tag)

Goal: publish the tree that resulted from the Package 3 merge and the
post-merge review, plus the Package 1 example app, as the next installable
prerelease. The original `1.1.0-beta` npm artifact predates the plugin system,
so the plugin-capable surface was never installable from the registry.

Included feature set:

- everything from `1.1.0-beta`
- supported plugin system (Package 3, previously only on the `1.1.0-beta`
  line in git): `plugins` config, ordered loading before
  `LifecycleHook.INITIALIZE`, rollback on failure
- example app `examples/task-api` (Package 1) demonstrating controllers,
  JWT/Basic auth, ops, scheduler jobs, a plugin, and the WebSocket surface;
  the release-gate test installs the packed package into the example and runs
  its smoke script
- JWT algorithm resolution parity between HTTP and WebSocket paths
  (`resolveHmacAlg`; lowercase/unknown values behave identically on both)
- schema support for the documented array form of `auth.basic.users`
- bootable default config (`src/controllers/ping.controller.ts`), config
  singleton init in `createServer()`, `PORT`/`HOST` environment overrides,
  quieter `ServiceRegistry` shutdown for non-lifecycle entries
- documentation alignment audit (release docs, startup sequence, event
  catalog, auth semantics, module export shape for CommonJS consumers)

Release gate:

- full test suite, lint, and build green
- example app smoke script green against the packed package
- [x] published: `1.1.0-beta.1` on npm (2FA staged publishing, approved
  2026-12-13); `examples/task-api` installs from the registry as designed

## 1.1.0

Status: tentative

Goal: ship the first stable additive release after `1.0.0` with supported
clustering.

Roadmap scope:

- Package 2 from [roadmap.md](./roadmap.md)
- final release validation for the clustered runtime
- example project refresh if clustering becomes part of the supported example
  surface

Planned feature set:

- everything from `1.1.0-beta`
- stable clustered runtime support
- final SemVer and compatibility review for the additive runtime change

Stable release gate:

- cluster behavior is fully documented and remains backwards compatible for
  single-process apps
- compatibility impact is reviewed against `docs/versioning-policy.md`
- release promotion is explicitly aligned with the stable-release plan

## 1.2.0

Status: tentative

Goal: close the last stable-release gate item (Package 1) and harden the
plugin system that shipped in `1.1.0-beta`.

Roadmap scope:

- Package 1 (stable example project) from [roadmap.md](./roadmap.md)
- example project refresh for the new stable feature set

Planned feature set:

- stable example project demonstrating the full supported feature set,
  including plugin loading and lifecycle integration
- plugin system refinements driven by real-world usage (additive only,
  within the v1 compatibility rules of `docs/versioning-policy.md`)

Stable release gate:

- example project demonstrates plugin loading and lifecycle integration
- existing v1 app contracts remain backwards compatible

## 1.3.0

Status: tentative

Goal: add scheduler reliability controls without breaking the stable v1 runtime.

Roadmap scope:

- Package 5 from [roadmap.md](./roadmap.md)
- example project refresh for the new stable feature set

Planned feature set:

- scheduler retries, timeout handling, and improved failure reporting
- scheduler observability improvements

Stable release gate:

- scheduler reliability behavior is documented and tested
- example project demonstrates the supported scheduled job setup

## 1.4.0

Status: published to npm on 2026-12-24 15:42 UTC

Goal: first stable release: production operations, diagnostics, and health
reporting on a hardened, pentest-gated security surface.

Release notes:

- [1.4.0](./release-notes/1.4.0.md)

Roadmap scope:

- Package 6 from [roadmap.md](./roadmap.md)
- example project refresh for the stable feature set (EX1-EX7)
- security chain 2026-12-24 (dependency floors, penetration-test gate,
  F4/E7 hardening)

Included feature set:

- everything shipped in `1.4.0-beta`, plus:
- shutdown hygiene (F1), `/__config` object-bootstrap fallback (F2),
  tsconfig `tests/tmp` exclusion (N1)
- dependency floors with a mechanical install/test-time gate, 43-check
  pentest gate (red on torn-down defenses), socket-address-keyed WS
  rate-limit buckets with opt-in `trustProxy`, `/__metrics` behind the
  `ops.secure` pipeline

Stable release gate:

- [x] example project covers the full supported feature set (scheduler,
  registry lifecycle, ops/health endpoints, security hooks, WS rate limiting,
  structured logging, Socket.IO runtime API)
- [x] example project consumes the published package from npm
- [x] ops and health contracts are documented
- [x] operational behavior remains fail-closed where required (pentest gate
  43/43 GREEN)

Publish checklist:

- [x] published: `1.4.0` on npm on the `latest` dist-tag on 2026-12-24
  15:42 UTC (2FA staged publishing, stage id
  a4b2d3a2-11ce-408f-b858-0d072397b402); consumer-side fresh install
  passes the SIGTERM proof (exit 0, no `ERR_SERVER_NOT_RUNNING`, complete
  log flush) and the `/__metrics` credential proof (401 without, 200 with
  ops credentials)
- [ ] examples: remove the EX5 config-snapshot workaround now that F2 ships
  in the published package (tracked as follow-up card)

## 1.4.0-beta

Status: published to npm on 2026-12-23 23:22 UTC

Goal: make everything merged into `main` after `1.1.0-beta.1` installable as
the next prerelease. Because this tree carries the tentative `1.3.0` and
`1.4.0` scopes together, the prerelease is numbered against the higher target
(`1.4.0`): a prerelease's contents must be a subset of its stable release.
Published on the `latest` dist-tag (no stable release exists; `latest`
previously pointed at the superseded `1.1.0-beta`).

Release notes:

- [1.4.0-beta](./release-notes/1.4.0-beta.md)

Included feature set:

- everything from `1.1.0-beta.1`
- scheduler reliability: per-job `timeout`, `retry` with fixed/exponential
  `backoff`, `job.timeout`/`job.retry` events, and `provider_error`
  leader-lock handling (Package 5, ADR-011, EXPSTO-1/1N)
- service registry lifecycle: `dependsOn` with fail-closed startup
  resolution, status tracking with `expresto-server.services.status.changed`,
  and `healthAll()` over optional `health()` methods (ADR-012)
- ops and health maturity: health contributor contract on the registry,
  `/__services` detail, runtime `GET`/`PUT /__loglevel`, optional
  per-contributor health timeout (Package 6, ADR-013, ADR-017)
- security hook pipeline: `beforeAuth`/`afterAuth`/`beforeAuthorize`/
  `afterAuthorize` with fail-closed semantics (ADR-014)
- WebSocket rate limiting: configurable `websocket.rateLimit` with the
  `expresto-server.websocket.ratelimited` event (ADR-015)
- structured logging: `requestId`/`service`/`module`/`duration` fields,
  sanitised-and-echoed `x-request-id`, per-request completion lines (EXPSTO-6)
- example app (`examples/task-api`) extended with rate-limit, request-id, and
  live scheduler-retry smoke checks

Release gate:

- full test suite, lint, and build green
- example app smoke script green against the packed package
- [x] published: `1.4.0-beta` on npm on 2026-12-23 23:22 UTC (2FA staged publishing,
  approved same day) on the `latest` dist-tag; the example app installed from
  the registry passes its smoke end to end (35 checks, HTTP + WebSocket)

## 1.4.0-beta.1

Status: not published; content shipped directly as `1.4.0` stable

Goal: make the F1 shutdown fix, the F2 `/__config` object-bootstrap fallback,
and the N1 tsconfig fix installable, and carry the 2026-12-24 security chain
(dependency floors, pentest gate, WS bucketing and `/__metrics` hardening
with behavior changes, see release notes). `1.4.0-beta` was published on
2026-12-23 23:22 UTC, before those fixes were merged into `main`, so the
published artifact did not contain them and example apps - which must consume
the published package only - still showed the defects. Numbered as a
follow-up prerelease per the release rules (npm-compatible suffix);
semver-greater than `1.4.0-beta`, published on the `latest` dist-tag.

Release notes:

- [1.4.0-beta.1](./release-notes/1.4.0-beta.1.md)

Included feature set:

- everything from `1.4.0-beta` plus the 2026-12-24 security chain
  (no new features; two security behavior changes, see release notes)
- shutdown hygiene: idempotent HTTP server close (no more
  `ERR_SERVER_NOT_RUNNING` on SIGTERM with `websocket.enabled: true`) and
  log4js flush before process exit so the shutdown tail lands in
  `application.log` (F1)
- ops `/__config` served from `app.locals.config` with singleton fallback,
  so object-style `createServer()` bootstraps expose it like file-based
  apps (F2)
- build: `tests/tmp` excluded from the root `tsconfig.json`, removing the
  declaration-emit race in example-app installs (N1)

Release gate:

- full test suite, lint, and docs check green
- [x] not published: superseded by `1.4.0` stable (owner decision 2026-12-24,
  content shipped directly as `1.4.0`)

## Version Mapping Summary

- `1.0.0-beta`: initial beta-foundation release
- `1.0.0-beta.1`: beta foundation plus completed Package 4
- `1.0.0`: `1.0.0-beta.1` plus Package 1
- `1.1.0-beta`: prerelease carrying completed Package 2 and Package 3
- `1.1.0-beta.1`: plugin-capable surface plus Package 1 example app (published to npm on 2026-12-13)
- `1.1.0`: stable release target for Packages 2 and 3
- `1.2.0`: Package 1 example project plus example refresh
- `1.3.0`: Package 5 plus example refresh
- `1.4.0-beta`: prerelease carrying Packages 5 and 6 plus security hooks, WebSocket rate limiting, and structured logging (published to npm on 2026-12-23 23:22 UTC)
- `1.4.0-beta.1`: follow-up prerelease carrying F1 shutdown hygiene, F2 `/__config` object-bootstrap fallback, the N1 tsconfig fix, and the 2026-12-24 security chain (staged, never published; content shipped directly as `1.4.0`)
- `1.4.0`: first stable release: Packages 5 and 6, example refresh, F1/F2/N1 fixes, and the 2026-12-24 security chain (published to npm on 2026-12-24 15:42 UTC)

_Last updated: 2026-12-24_
