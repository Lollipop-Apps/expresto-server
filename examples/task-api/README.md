---
title: Example app: task-api
description: Runnable reference app using only the published package - controllers, JWT/Basic auth, plugin, scheduler job, WebSocket relay, ops. Copy its structure for new apps; run npm run smoke to verify.
group: Getting Started
order: 20
full: true
---
# expresto example — task-api

A small but realistic reference app for **expresto-server**. It consumes the
published `expresto-server` package only — no repo-internal imports — so it
doubles as an integration check of the public API surface.

## What it demonstrates

| Feature | Where | Docs |
|---------|-------|------|
| Bootstrap via `createServer()` | `src/server.ts` | [docs/startup-sequence.md](../../docs/startup-sequence.md) |
| File-based controllers (public / JWT / Basic) | `src/controllers/*.ts` | [docs/controllers.md](../../docs/controllers.md) |
| Lifecycle service with `shutdown()` | `src/services/task.service.ts` | [docs/service-registry.md](../../docs/service-registry.md) |
| Plugin: EventBus + own controller + cleanup | `src/plugins/audit.plugin.ts` | [docs/plugin-system.md](../../docs/plugin-system.md) |
| Scheduler job with options | `src/jobs/archive.job.ts` | [docs/scheduler.md](../../docs/scheduler.md) |
| WebSocket (JWT handshake, event relay) | `src/server.ts` + config | [docs/websocket.md](../../docs/websocket.md) |
| Ops endpoints | config `ops` | [docs/security.md](../../docs/security.md) |

## Quickstart

```bash
npm install          # installs expresto-server from the npm registry
npm run build        # tsc -> dist/
npm start            # http://127.0.0.1:4000/api
```

`PORT` and `HOST` environment variables override the config file, e.g.
`PORT=4123 npm start`.

> Requires `expresto-server@^1.1.0-beta.1` or newer on the registry — that is
> the first published version that includes the plugin system.

## Try it

```bash
# public
curl http://127.0.0.1:4000/api/meta

# JWT (HS512, secret from middleware.config.json; sign one with the
# signToken helper the package exports)
node -e "import('expresto-server').then(async m => console.log(await m.signToken({sub:'me'},'exampl…e-me','HS512','15m')))"
TOKEN=***
curl -H "authorization: Bearer $TOKEN" http://127.0.0.1:4000/api/tasks
curl -X POST -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"title":"try expresto"}' http://127.0.0.1:4000/api/tasks

# Basic auth
curl -u admin:admin123 http://127.0.0.1:4000/api/admin/stats

# plugin route (JWT): recent authorization decisions
curl -H "authorization: Bearer $TOKEN" http://127.0.0.1:4000/api/audit/recent

# ops
curl http://127.0.0.1:4000/api/__health
curl http://127.0.0.1:4000/api/__services
curl http://127.0.0.1:4000/api/__loglevel
curl -X PUT -H 'content-type: application/json' \
  -d '{"level":"debug"}' http://127.0.0.1:4000/api/__loglevel
```

## Smoke check

With the server running:

```bash
npm run smoke
```

It walks the full feature set — public, JWT and Basic routes, input validation,
the plugin's audit route, ops endpoints, and an authenticated Socket.IO
handshake including the live `task:created` relay — and prints `SMOKE-OK`.

## Notes

- The JWT/Basic credentials in `middleware.config.json` are examples for local
  development. Replace them before deploying anywhere real.
- The scheduler job `archive` runs every minute and prunes done tasks older
  than `maxAgeMinutes` (config `scheduler.jobs.archive.options`).
- This example is part of the expresto-server repository release gate: the root
  test suite installs the packed package into a copy of this app and runs the
  smoke script against it (`tests/examples/example-app.test.ts`).
