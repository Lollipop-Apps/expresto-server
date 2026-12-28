---
title: Plugin system
description: Writing plugins - setup function, context surface (events, services, controllers, config), cleanup, load order. Read before writing or debugging plugins.
group: Features
order: 50
full: true
---
# Plugin System

## Status

Plugin loading is now a supported package feature in the current beta line.

The first supported plugin release is intentionally small and built on already
stable framework primitives.

## Supported Scope

Plugins can currently:

- load from `config.plugins`
- receive plugin-specific `options`
- register lifecycle hooks
- subscribe to and emit EventBus events
- register services and mark their lifecycle status
- register controllers through the documented simple controller contract
- return an optional cleanup function used during startup rollback (either
  the function directly or `{ cleanup: fn }` from `setup`)

The current release does not support:

- custom plugin-defined config schema extensions
- advanced controller `init(router, logger, security)` registration through plugins
- dynamic plugin loading after `createServer()` has finished
- hot reloading or runtime unload APIs

## Configuration

`plugins` is an ordered array in the runtime config:

```json
{
  "plugins": [
    {
      "name": "audit-plugin",
      "module": "./dist/plugins/audit.plugin.js",
      "enabled": true,
      "options": {
        "channel": "security"
      }
    }
  ]
}
```

Field meanings:

- `name`: optional label used in logs and diagnostics; it is purely a
  diagnostic label and duplicate names are allowed. Real collisions run
  through service names, which fail closed on duplicates.
- `module`: required Node module specifier or local module path
- `enabled`: optional flag, defaults to `true`
- `options`: optional opaque JSON object passed to the plugin context

Resolution rules:

- local plugin paths are resolved from the config file directory when
  `createServer()` receives a config path
- local plugin paths are resolved from `process.cwd()` when `createServer()`
  receives an inline config object
- bare specifiers such as `@company/expresto-plugin-audit` follow normal Node
  module resolution
- bare specifiers are `import()`ed from inside the compiled framework dist,
  so they resolve against the framework's own module tree: a plugin package
  must be reachable from that tree (typically installed in the same
  `node_modules` as `expresto-server`)

## Plugin Contract

Plugins default-export a function:

```ts
import { LifecycleHook, type ExprestoPlugin } from 'expresto-server';

const auditPlugin: ExprestoPlugin = async ctx => {
  ctx.registerService('auditSink', {
    write: async (payload: unknown) => {
      ctx.logger.app.info('audit payload', payload);
    },
    shutdown: async () => {
      ctx.logger.app.info('audit sink closed');
    },
  });

  ctx.eventBus.on('expresto-server.security.authorize', payload => {
    ctx.logger.app.info('security event', payload);
  });

  ctx.hooks.on(LifecycleHook.STARTUP, () => {
    ctx.logger.app.info(`plugin '${ctx.name}' is active`);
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

  return async () => {
    ctx.logger.app.info(`plugin '${ctx.name}' rolled back`);
  };
};

export default auditPlugin;
```

Note: if your plugin is TypeScript compiled to CommonJS, use `export = auditPlugin`
instead — see "Module Export Shape" in [controllers.md](./controllers.md).

Security note: `ctx.config` carries the full validated runtime config verbatim,
including raw tokens and passwords. The framework masks secret values only in
its own outputs (logs, ops endpoints); plugin code is responsible for never
leaking config values it received.

Supported plugin context members:

- `name`
- `options`
- `config`
- `logger`
- `eventBus.on/off/emit/emitAsync`
- `services.get/has/list/getStatus/setStatus`
- `hooks.on/off`
- `registerService(name, instance, options?)`
- `registerController(controller)`

### Startup dependencies with `dependsOn`

`registerService()` passes an optional third argument straight through to
`ServiceRegistry.register()` (type `ServiceRegisterOptions`). Use
`dependsOn` to declare that other lifecycle services must start before this
one:

```ts
ctx.registerService('reportingDb', dbService, { dependsOn: ['configStore'] });
```

The dependency graph is validated fail-closed after plugin setup finishes:
unknown target names or cycles abort `createServer()`, and the full plugin
rollback (cleanup, hooks, subscriptions, services) runs before the error is
rethrown. Note that this validation runs after the `STARTUP` hooks have
already fired: resources a plugin opens inside a `STARTUP` hook are outside
the rollback scope and must be released by the plugin's own cleanup. See
[Service Registry](./service-registry.md) for the resolution rules.

### Marking service status

`registerService()` tracks what a plugin registered. On top of the lookup
helpers, the service view therefore offers:

- `getStatus(name)` — the current `ServiceStatus` of any lifecycle service,
  or `undefined` for plain `set()` entries and unknown names. Reads are
  global; statuses are visible on `/__services` anyway.
- `setStatus(name, status)` — assign a lifecycle status to a service this
  plugin registered via `registerService()`. Writes are scoped to own
  registrations. Touching another plugin's or the application's service
  throws `Service '<name>' is not registered by plugin '<plugin>'.` and
  leaves that service untouched; unknown or already-removed names throw the
  registry's `Service '<name>' not found.` The scope check compares name
  *and* instance identity, so a service you removed that was since
  re-registered under the same name by someone else also throws the
  wrapper's `not registered by plugin` error instead of the registry's
  `not found.` — fail-closed, the foreign instance is never touched.

Validation, no-op semantics (assigning the current status does nothing), and
the `expresto-server.services.status.changed` event stay in
`ServiceRegistry.setStatus()` — see
[Service Registry](./service-registry.md).

```ts
export default async function dbPlugin(ctx: ExprestoPluginContext) {
  const pool = createPool(ctx.options);
  ctx.registerService('db:reporting', pool, { dependsOn: ['configStore'] });
  await pool.warmUp();
  ctx.services.setStatus('db:reporting', 'ready');
  return () => pool.close();
}
```

`setStatus()` may be called during setup, from a `STARTUP` hook, and at any
later time — for example when a background reconnect fails and the plugin
marks the service `failed`. The full `ServiceStatus` vocabulary is accepted;
by convention plugins use `ready` and `failed` as the primary markers,
`starting` when they restart a service, and leave `stopped` to
`shutdownAll()`.

Status and readiness are two axes that together form the contract.
`setStatus()` drives the status surface — `getStatus()`, `/__services`, and
the `status.changed` event — while the `/__health` readiness verdict (and
its 503 path) is driven by `health()`: for services that expose `health()`,
only the probe's `ok` counts and the status merely shows up as
`dependencies.status`; only services without `health()` derive `ok` from
the status. Marking such a probed service `failed` therefore does not by
itself turn `/__health` red as long as its `health()` keeps reporting `ok` —
see [Service Registry](./service-registry.md).

The scope check is a contract guardrail on the plugin context, not a
sandbox: plugin code that obtains the raw `ServiceRegistry` through another
surface (hook callbacks receive the full hook context with `services`) can
still write foreign statuses. Do not do it; the framework only enforces
ownership through `ctx.services`.

## Load Order and Startup Rules

- Plugins are loaded in the same order as `config.plugins`.
- Disabled entries are skipped.
- Plugin setup finishes before `LifecycleHook.INITIALIZE` runs.
- File-based controllers from `controllersPath` load first.
- Plugin controllers are mounted afterwards in plugin registration order.
- If a plugin setup throws, `createServer()` aborts startup immediately.

Rollback rules on startup failure:

- returned plugin cleanup functions run in reverse plugin order
- plugin hook registrations are removed
- plugin EventBus subscriptions are removed
- plugin services are shut down and removed from the registry
- plugin controller registrations are discarded before they become part of the runtime

## SemVer Expectations

The following are part of the supported plugin contract:

- the `plugins[]` configuration shape
- the exported plugin types documented in `docs/public-api.md`
- the load-order and rollback behavior described here
- the simple controller contract used by `registerController()`

Anything not documented here remains internal and may change without a major
version bump.

See also:

- [Configuration](./configuration.md)
- [Public API](./public-api.md)
- [Versioning Policy](./versioning-policy.md)

_Last updated: 2026-12-28_
