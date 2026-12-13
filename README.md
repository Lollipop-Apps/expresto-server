---
title: README
description: Project entry point - what expresto-server is, install, 20-line quickstart, feature list, docs map. Read first.
group: Getting Started
order: 10
full: true
---
# expresto-server

expresto-server is an Express-based framework for secured, observable APIs with
file-based controllers, lifecycle hooks, metrics, schedulers, and optional
WebSocket support.

## Supported v1 Scope

The first supported release focuses on the parts that are implemented,
packaged, and tested today:

- `createServer()` runtime bootstrap
- local multi-process cluster bootstrap through the bundled CLI runtime
- `runtime.getSocketServer()` after HTTP startup when WebSockets are enabled
- file-based controller loading
- JWT and Basic Auth
- lifecycle hooks
- EventBus and ServiceRegistry primitives
- config-driven plugin loading with stable hook/event/service/controller primitives
- Prometheus metrics and OpenTelemetry request tracing
- attached or standalone scheduler runtime
- Socket.IO support on the shared HTTP server

The following topics are intentionally not part of the supported v1 scope:

- clustered WebSocket deployments

## Install

```bash
npm install expresto-server
```

## Quick Start

Minimal application bootstrap:

```ts
import { createServer } from 'expresto-server';

const runtime = await createServer('./middleware.config.prod.json');

runtime.app.listen(runtime.config.port, runtime.config.host ?? '0.0.0.0');
```

The packaged runtime can also be started directly:

```bash
node ./node_modules/expresto-server/dist/index.js ./middleware.config.prod.json
```

`createServer()` assembles the runtime and returns the Express app together
with config, logger, EventBus, hook manager, services, and a supported
`getSocketServer()` accessor. It does not call `listen()` on its own.

For a complete, runnable reference (controllers, JWT/Basic auth, scheduler
jobs, a plugin, WebSocket relay, ops endpoints), see the example app in
[`examples/task-api`](examples/task-api/README.md). It consumes the published
package only and is exercised by the repository's release-gate tests.

## AI-agent-ready docs

The documentation is built so coding agents (Claude Code, Codex, Cursor,
Copilot…) can consume it directly instead of hallucinating an API:

- [`llms.txt`](llms.txt) — curated index: every doc page with a "when to read
  this" description, following the [llms.txt](https://llmstxt.org) convention
- [`llms-full.txt`](llms-full.txt) — all app-relevant docs as a single file
  (~100 KB), ideal for one context load
- Both files ship **inside the npm package**
  (`node_modules/expresto-server/llms.txt`), so your agent finds them locally
- [`AGENTS.md`](AGENTS.md) and
  [`examples/task-api/AGENTS.md`](examples/task-api/AGENTS.md) — drop-in
  instructions for agents working on the framework vs. on an app
- Every doc page carries frontmatter (title, description, reading order) and
  is verified by CI, so the index can never drift from the docs

Typical prompt: *"Read llms-full.txt from expresto-server, then build me a
tasks API with JWT auth following examples/task-api."*

## Cluster Runtime

When `cluster.enabled` is set, the bundled CLI bootstrap (`dist/index.js`) runs
the runtime in a local primary/worker layout:

- the primary process supervises workers and performs graceful shutdown
- workers serve HTTP traffic on the shared port
- the attached scheduler runs only on the designated leader worker
- ops endpoints and Prometheus metrics stay worker-local and expose cluster
  metadata explicitly

`createServer()` itself still assembles a single runtime and never forks
processes on its own.

## WebSocket Extension API

When `websocket.enabled` is set, the supported extension flow is:

```ts
import { createServer } from 'expresto-server';

const runtime = await createServer('./middleware.config.prod.json');

runtime.app.listen(runtime.config.port, runtime.config.host ?? '0.0.0.0');

const io = runtime.getSocketServer();
if (!io) {
  throw new Error('Socket.IO server is only available after app.listen().');
}

io.on('connection', socket => {
  socket.emit('server.ready', { ok: true });
});
```

`getSocketServer()` returns `undefined` when WebSockets are disabled or when the
runtime has not been attached to an HTTP server with `runtime.app.listen(...)`.

## Plugin System

Plugins are loaded from `config.plugins` before `LifecycleHook.INITIALIZE` runs.
They receive a stable plugin context built from the documented hook, event, and
service primitives plus a simple controller registration API.

```json
{
  "plugins": [
    {
      "name": "audit-plugin",
      "module": "./dist/plugins/audit.plugin.js",
      "options": {
        "channel": "security"
      }
    }
  ]
}
```

```ts
import { LifecycleHook, type ExprestoPlugin } from 'expresto-server';

const auditPlugin: ExprestoPlugin = async ctx => {
  ctx.eventBus.on('expresto-server.security.authorize', payload => {
    ctx.logger.app.info('auth event', payload);
  });

  ctx.hooks.on(LifecycleHook.STARTUP, () => {
    ctx.logger.app.info(`plugin '${ctx.name}' started`);
  });

  ctx.registerController({
    route: '/plugin-info',
    handlers: [
      {
        method: 'get',
        path: '/',
        secure: false,
        handler: (_req, res) => {
          res.json({ plugin: ctx.name, options: ctx.options });
        },
      },
    ],
  });
};

export default auditPlugin;
```

If plugin setup fails, `createServer()` aborts startup and rolls back plugin
services, hook registrations, event subscriptions, and registered controllers.

## Stable Controller Contract

```ts
import type { ExtRequest, ExtResponse } from 'expresto-server';

export default {
  route: '/ping',
  handlers: [
    {
      method: 'get',
      path: '/',
      secure: false,
      handler: (_req: ExtRequest, res: ExtResponse) => {
        res.json({ pong: true });
      },
    },
  ],
};
```

## Public API

The package root exports the supported extension primitives for v1, including:

- `createServer`
- `ExprestoRuntime`
- `hookManager`, `HookManager`, `LifecycleHook`
- `EventBus`, `createEventPayload`
- `ServiceRegistry`
- `HttpError` and the common HTTP error subclasses
- `signToken`, `verifyToken`
- the documented config, hook, controller, and scheduler types

See [Public API](./docs/public-api.md) for the exact supported surface,
method reference, and copy-paste examples for bootstrap, hooks, events,
services, JWT helpers, WebSocket access, and error handling.

## Documentation

- [Public API](./docs/public-api.md)
- [Releases](./docs/releases.md)
- [Release Notes](./docs/release-notes/1.1.0-beta.md)
- [Configuration](./docs/configuration.md)
- [Controllers](./docs/controllers.md)
- [Security](./docs/security.md)
- [Lifecycle Hooks](./docs/lifecycle-hooks.md)
- [Service Registry](./docs/service-registry.md)
- [Scheduler](./docs/scheduler.md)
- [WebSocket](./docs/websocket.md)
- [Plugin System](./docs/plugin-system.md)
- [Metrics](./docs/metrics.md)
- [Event System](./docs/event-system.md)
- [Framework Contracts](./docs/framework-contracts.md)

Implemented runtime guides:

- [Clustering](./docs/clustering.md)

## License

MIT License. See [LICENSE](./LICENSE).

_Last updated: 2026-03-25_
