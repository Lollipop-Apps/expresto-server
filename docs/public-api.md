---
title: Public API surface
description: The complete list of supported package exports for v1.x. Anything not here is internal. Check before importing from expresto-server.
group: Reference
order: 10
full: true
---
# Public API

This document defines the supported npm package surface for the first
production release of expresto-server.

Only the APIs documented here are considered stable package entrypoints for
v1.x.

## Package Root Exports

Stable runtime bootstrap:

- `createServer`
- `initConfig`
- `ExprestoRuntime` type

Stable hook API:

- `HookManager`
- `hookManager`
- `LifecycleHook`
- `HookContext` type

Stable event API:

- `EventBus`
- `createEventPayload`
- `AnyEventHandler` type
- `EventBusOptions` type
- `EventHandler` type
- `ListenerErrorPayload` type
- `StableEventBus` type
- `StandardEventPayload` type

Stable service API:

- `ServiceRegistry`
- `ServiceStatus` type
- `ServiceRegisterOptions` type
- `ServiceHealthResult` type
- `ServiceHealthReport` type
- `ServiceStatusInfo` type
- `HealthContributor` type
- `HealthContributorOptions` type

Stable plugin API:

- `ExprestoPlugin` type
- `ExprestoPluginCleanup` type
- `ExprestoPluginContext` type
- `ExprestoPluginSetupResult` type
- `PluginHookAccess` type
- `PluginServiceAccess` type

Stable error API:

- `AppError`
- `HttpError`
- `BadRequestError`
- `UnauthorizedError`
- `ForbiddenError`
- `NotFoundError`
- `ConflictError`
- `InternalServerError`

Stable JWT helper API:

- `signToken`
- `verifyToken`
- `SupportedHmacAlg` type

Stable logging and request-context API:

- `createStructuredLogger`
- `buildStructuredPayload`
- `LogFields` type
- `StructuredLogger` type
- `getRequestId`
- `resolveRequestId`
- `REQUEST_ID_HEADER`
- `MAX_REQUEST_ID_LENGTH`
- `RequestWithId` type

Stable config and authoring types:

- `AppConfig`
- `AuthConfig`
- `ClusterConfig`
- `OpsConfig`
- `PluginConfig`
- `SchedulerConfig`
- `SchedulerJobConfig`
- `SchedulerJobBackoffConfig`
- `SchedulerBackoffMode`
- `SchedulerLockProvider`
- `WebsocketConfig`
- `WebsocketRateLimitConfig`
- `ExprestoRuntime`
- `ControllerDefinition`
- `ControllerHandler`
- `HttpMethod`
- `SchedulerMode`
- `SchedulerModule`
- `ExtRequest`
- `ExtResponse`
- `ExtHandler`
- `ExtNext`
- `SecurityMode`
- `AppLogger`

## Runtime Bootstrap

### `createServer(configInput)`

Creates the expresto-server runtime from either:

- a path to a JSON config file
- an `AppConfig` object

It returns:

- `app`: the assembled Express app
- `config`: the validated runtime config
- `logger`: the framework logger bundle
- `hookManager`: the hook manager instance used for bootstrap and shutdown
- `eventBus`: the runtime EventBus
- `services`: the shared ServiceRegistry
- `getSocketServer()`: the shared Socket.IO server after `runtime.app.listen(...)`
  when `websocket.enabled=true`

`createServer()` assembles the runtime but does not call `listen()` for you.

Plugin bootstrap note:

- configured plugins load before `LifecycleHook.INITIALIZE`
- plugin setup failures abort `createServer()` and roll back every
  registration made by already-loaded plugins (services, hooks, event
  subscriptions, controller registrations) before rethrowing

### `runtime.getSocketServer()`

Returns the Socket.IO `Server` instance that expresto-server attaches to the
shared HTTP server.

Behavior rules:

- returns `undefined` before `runtime.app.listen(...)` has been called
- returns `undefined` when `websocket.enabled` is not set to `true`
- returns the same Socket.IO server instance for the lifetime of the runtime
- is the supported extension point for custom event registration on the shared
  WebSocket server

Supported usage pattern:

```ts
import { createServer } from 'expresto-server';

const runtime = await createServer('./middleware.config.prod.json');

runtime.app.listen(runtime.config.port, runtime.config.host ?? '0.0.0.0');

const io = runtime.getSocketServer();
if (!io) {
  throw new Error('Socket.IO server is not available for this runtime.');
}

io.on('connection', socket => {
  socket.on('chat:join', payload => {
    socket.emit('chat:joined', payload);
  });
});
```

Example with a config file:

```ts
import { createServer } from 'expresto-server';

const runtime = await createServer('./middleware.config.prod.json');

runtime.app.listen(runtime.config.port, runtime.config.host ?? '0.0.0.0');
```

Example with an inline config object:

```ts
import { createServer, type AppConfig } from 'expresto-server';

const config: AppConfig = {
  port: 3000,
  host: '127.0.0.1',
  contextRoot: '/api',
  controllersPath: './dist/controllers',
  log: {
    level: 'info',
    application: './logs/application.log',
    access: './logs/access.log',
  },
  cors: { enabled: false, options: {} },
  helmet: { enabled: false, options: {} },
  rateLimit: { enabled: false, options: {} },
  metrics: { enabled: true, endpoint: '/__metrics' },
  telemetry: { enabled: false },
  auth: { jwt: { enabled: false }, basic: { enabled: false } },
};

const runtime = await createServer(config);
```

For config fields and runtime rules, see [Configuration](./configuration.md).

Cluster note:

- `createServer()` remains a single-runtime assembly API
- the supported clustered primary/worker bootstrap is the bundled CLI start
  path documented in [Clustering](./clustering.md)
- `cluster.enabled` is therefore a supported config field, but not a new
  package-root function

### `initConfig(configPath)`

Initializes and validates the framework configuration singleton once at
startup from a JSON config file path:

```ts
import { initConfig } from 'expresto-server';

await initConfig('./middleware.config.json');
```

Behavior rules:

- `createServer()` with a config file path initializes the singleton
  internally; an explicit call before it is allowed but not required
- `createServer()` with an `AppConfig` object deliberately does not
  initialize the singleton (EXPSTO-F2); both handover styles still behave
  identically on the ops endpoints
- explicit `initConfig()` is the supported way to bootstrap the singleton
  ahead of `createServer()` or without one: standalone `opsController`
  mounts resolve `GET /__config` through the singleton fallback, and
  consumers with their own `lib/config` usage can rely on the same
  validated config the runtime would load
- an invalid config file fails the call; validation runs during
  initialization, not lazily

For the `/__config` singleton fallback semantics, see
[Operations](./operations.md#get--config).

## Hook API

Stable hook exports:

- `HookManager`
- `hookManager`
- `LifecycleHook`
- `HookContext`

Supported `HookManager` instance methods:

| Method                     | Purpose                                           |
| -------------------------- | ------------------------------------------------- |
| `register(hook, callback)` | Register a callback for a lifecycle hook          |
| `on(hook, callback)`       | Alias for `register()`                            |
| `off(hook, callback)`      | Remove a previously registered hook callback      |
| `emit(hook, context)`      | Run all callbacks for a hook and await completion |

Security hook pipeline (request-scoped, fail-closed; see
[lifecycle-hooks.md](lifecycle-hooks.md) and
[security.md](security.md)):

- `LifecycleHook.BEFORE_AUTH` — before credential validation on secured
  routes; blocking answers `401`
- `LifecycleHook.AFTER_AUTH` — after successful authentication on secured
  routes (observer; failures still reject with `401`)
- `LifecycleHook.BEFORE_AUTHORIZE` — before the final authorization decision
  on every matched route, including public ones; blocking answers `403`
- `LifecycleHook.AFTER_AUTHORIZE` — after the decision passed, before the
  controller (observer; failures still reject with `403`)

For these hooks the `HookContext` additionally carries `response` (the
Express response). Throwing an `HttpError` uses its status; any other error
fails closed with the stage fallback (`401`/`403`). The final decision is
emitted as the `expresto-server.security.authorize` event.

Typical usage with the shared `hookManager`:

```ts
import { hookManager, LifecycleHook } from 'expresto-server';

hookManager.on(LifecycleHook.STARTUP, async ctx => {
  const cache = await createCacheClient();
  ctx.services.set('cache', cache);
});

hookManager.on(LifecycleHook.POST_INIT, async ctx => {
  ctx.logger.app.info('Application routes loaded', {
    services: ctx.services.list(),
  });
});
```

Isolated usage in tests or standalone modules:

```ts
import { HookManager, LifecycleHook, ServiceRegistry } from 'expresto-server';

const hooks = new HookManager();
const services = new ServiceRegistry();

hooks.on(LifecycleHook.STARTUP, async ctx => {
  ctx.services.set('mail', { shutdown: async () => {} });
});

await hooks.emit(LifecycleHook.STARTUP, {
  app: undefined,
  config: {} as never,
  logger: {
    app: console,
    access: console,
  } as never,
  services,
});
```

For hook order and runtime behavior, see [Lifecycle Hooks](./lifecycle-hooks.md).

## Event API

Stable event exports:

- `EventBus`
- `createEventPayload`
- `EventBusOptions`
- `EventHandler`
- `StableEventBus`

Stable `EventBus` methods:

| Method                      | Purpose                                               |
| --------------------------- | ----------------------------------------------------- |
| `on(event, handler)`        | Subscribe to an event and get an unsubscribe function |
| `once(event, handler)`      | Subscribe to the next emission only                   |
| `onAny(handler)`            | Observe every emitted event                           |
| `onNamespace(prefix, h)`    | Observe every event under a prefix (e.g. `scheduler.`) |
| `off(event, handler)`       | Remove a previously registered handler                |
| `emit(event, payload)`      | Fire-and-forget async emission                        |
| `emitAsync(event, payload)` | Emit and await all handlers                           |

A listener that throws produces an `expresto-server.eventbus.listener_error`
event (see `EventBus.LISTENER_ERROR_EVENT`, payload type
`ListenerErrorPayload`, and [event-catalog.md](./event-catalog.md)).

`createEventPayload(source, context)` builds the standard payload shape used by
framework events (type `StandardEventPayload`). `AnyEventHandler` is the
handler type accepted by `onAny()` and `onNamespace()`.

Example:

```ts
import { EventBus, createEventPayload, type StandardEventPayload } from 'expresto-server';

const eventBus = new EventBus({
  onUnhandledListenerError: ({ event, error }) => {
    console.error('Listener error', event, error);
  },
});

const unsubscribe = eventBus.on<StandardEventPayload<{ userId: string }>>(
  'example.audit.user_login',
  async payload => {
    console.log(payload.source, payload.userId);
  }
);

await eventBus.emitAsync(
  'example.audit.user_login',
  createEventPayload('example-app', {
    userId: '42',
    route: '/api/login',
  })
);

unsubscribe();
```

Use `emit()` when listeners should run in the background:

```ts
eventBus.emit('example.audit.user_login', createEventPayload('example-app', { userId: '42' }));
```

For naming conventions, framework event names, and broader EventBus patterns,
see [Event System](./event-system.md).

## Service API

Stable service export:

- `ServiceRegistry`

Supported `ServiceRegistry` methods:

| Method                     | Purpose                                                            |
| -------------------------- | ------------------------------------------------------------------ |
| `register(name, instance)` | Add a service and throw if the key already exists                  |
| `set(name, instance)`      | Add or replace a service                                           |
| `get(name)`                | Return a service or throw if it does not exist                     |
| `has(name)`                | Check whether a service exists                                     |
| `remove(name)`             | Remove a service without a return value                            |
| `delete(name)`             | Remove a service and return whether it existed                     |
| `list()`                   | Return all registered service names                                |
| `getAll()`                 | Return all services as an object                                   |
| `shutdownAll()`            | Call `shutdown()` or `close()` on registered services if available |

Example:

```ts
import { ServiceRegistry } from 'expresto-server';

const services = new ServiceRegistry();

services.register('db', {
  query: async (sql: string) => [{ sql }],
  shutdown: async () => {
    console.log('db closed');
  },
});

if (services.has('db')) {
  const db = services.get<{ query: (sql: string) => Promise<unknown[]> }>('db');
  await db.query('select 1');
}

console.log(services.list());
await services.shutdownAll();
```

For runtime usage through hooks and shutdown behavior, see
[Service Registry](./service-registry.md).

## Plugin API

Stable plugin exports:

- `ExprestoPlugin`
- `ExprestoPluginCleanup`
- `ExprestoPluginContext`
- `ExprestoPluginSetupResult`
- `PluginHookAccess`
- `PluginServiceAccess`
- `PluginConfig`
- `ControllerDefinition`
- `ControllerHandler`
- `HttpMethod`

Supported plugin context members:

- `name`
- `options`
- `config`
- `logger`
- `eventBus`
- `services`
- `hooks`
- `registerService(name, instance, options?)` — `options` is
  `ServiceRegisterOptions`; `{ dependsOn: [...] }` declares startup
  dependencies and fails closed on unknown targets or cycles
- `registerController(controller)`

Plugin authoring example:

```ts
import { LifecycleHook, type ExprestoPlugin } from 'expresto-server';

const plugin: ExprestoPlugin = async ctx => {
  ctx.hooks.on(LifecycleHook.STARTUP, () => {
    ctx.logger.app.info(`plugin '${ctx.name}' started`);
  });

  ctx.registerService('plugin-cache', {
    get: async (key: string) => ({ key }),
    shutdown: async () => {
      ctx.logger.app.info('plugin cache closed');
    },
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

export default plugin;
```

Supported bootstrap guarantees:

- plugins load in `config.plugins` order
- plugin setup completes before lifecycle initialization starts
- plugin controllers use the documented simple controller contract
- startup rollback removes tracked plugin hooks, EventBus listeners, services,
  and controller registrations

See [Plugin System](./plugin-system.md) for the operational rules and config
details.

## Error API

Stable error exports:

- `AppError`
- `HttpError`
- `BadRequestError`
- `UnauthorizedError`
- `ForbiddenError`
- `NotFoundError`
- `ConflictError`
- `InternalServerError`

Use these errors in controllers and hooks when you want HTTP-aware failures.

Example controller:

```ts
import { BadRequestError, NotFoundError, type ExtRequest, type ExtResponse } from 'expresto-server';

export default {
  route: '/users',
  handlers: [
    {
      method: 'get',
      path: '/:id',
      secure: 'jwt',
      handler: async (req: ExtRequest, res: ExtResponse) => {
        const userId = req.params.id;
        if (!userId) {
          throw new BadRequestError('Missing user id', { code: 'USER_ID_REQUIRED' });
        }

        const user = await findUserById(userId);
        if (!user) {
          throw new NotFoundError('User not found', { code: 'USER_NOT_FOUND' });
        }

        res.json(user);
      },
    },
  ],
};
```

## JWT Helper API

Stable JWT exports:

- `signToken`
- `verifyToken`
- `SupportedHmacAlg`

Example:

```ts
import { signToken, verifyToken } from 'expresto-server';

const secret = 'replace-with-a-real-secret';

const token = await signToken({ sub: 'demo-user', role: 'admin' }, secret, 'HS256', '1h');

const payload = await verifyToken<{ sub: string; role: string }>(token, secret, 'HS256');

console.log(payload.sub, payload.role);
```

See [Security](./security.md) for runtime auth configuration.

## Logging API

Structured logging with the operational fields `requestId`, `service`,
`module`, `duration` plus free-form fields (EXPSTO-6). The output contract
(JSON shape, determinism rules) is defined in
[configuration.md](configuration.md#structured-logging).

Stable logging exports:

- `createStructuredLogger(logger, defaults?)` — wraps a log4js logger (for
  example `runtime.logger.app`) so every line is emitted as one
  `{ message, ...fields }` object with alphabetically sorted keys.
  `defaults` are merged into every line; per-call fields win. `.child()`
  derives a logger with additional defaults.
- `LogFields` / `StructuredLogger` types
- `buildStructuredPayload(message, fields)` — the deterministic payload
  builder itself (used for custom appenders/tests)
- `REQUEST_ID_HEADER` (`"x-request-id"`), `MAX_REQUEST_ID_LENGTH` (200)
- `resolveRequestId(headerValue)` — sanitise-or-generate logic, same as the
  framework middleware
- `getRequestId(req)` — the requestId the framework resolved for a request
  (`undefined` before middleware order); usable in controllers
- `RequestWithId` type

Example (controller/plugin):

```ts
import { createStructuredLogger, getRequestId } from 'expresto-server';

const log = createStructuredLogger(runtime.logger.app, { module: 'billing' });

runtime.app.get('/api/invoices/:id', (req, res) => {
  log.info('invoice requested', { requestId: getRequestId(req), invoiceId: req.params.id });
  res.json({ id: req.params.id });
});
```

Framework behaviour you get for free: every HTTP request receives a
requestId (sanitised `x-request-id` header or generated UUID v4), the
`x-request-id` response header is always set, and one structured
`request completed` line with `duration` is logged per request. See
[request-lifecycle.md](request-lifecycle.md).

## Authoring Types and Runtime Contracts

The following user-facing contracts are supported in v1:

- the package root exports listed above
- the JSON configuration schema in `middleware.config.schema.json`
- the documented controller module contract
- the documented plugin module contract
- the documented scheduler job contract
- the documented EventBus event names and payload shapes

Controller authoring example:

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

Scheduler job authoring example:

```ts
import type { SchedulerModule } from 'expresto-server';

const cleanupJob: SchedulerModule = {
  id: 'cleanup',
  async run(ctx, options) {
    ctx.logger.app.info('cleanup job running', options);
  },
};

export default cleanupJob;
```

Per-job reliability (`timeout`, `retry`, `backoff`) and the
`scheduler.lockProvider` contract are configured, not coded into the job —
see [Scheduler](./scheduler.md). Lock provider authoring example:

```ts
import type { SchedulerLockProvider } from 'expresto-server';

const redisLock: SchedulerLockProvider = {
  id: 'redis-lock',
  async isLeader() {
    return true; // delegate to your leader election
  },
};

export default redisLock;
```

Schema resolution example:

```ts
const schemaPath = require.resolve('expresto-server/middleware.config.schema.json');
```

See the focused guides for the full authoring contracts:

- [Configuration](./configuration.md)
- [Controllers](./controllers.md)
- [Plugin System](./plugin-system.md)
- [Scheduler](./scheduler.md)
- [Event System](./event-system.md)

## Explicitly Out of Scope for v1

The following areas are intentionally not supported package API in the first
release:

- clustered WebSocket runtime behavior
- internal classes that are not exported from the package root

If one of these areas becomes supported later, it should first be added to this
document and to the versioning policy.

_Last updated: 2026-12-24_
