---
title: Lifecycle hooks
description: Hook enum, emission points, HookContext contents. Read together with startup-sequence when boot timing matters.
group: Reference
order: 30
full: true
---
# Lifecycle Hooks

expresto-server uses a small hook pipeline around `createServer()` and graceful
shutdown.

## Hook Order

The runtime emits hooks in this order during bootstrap:

1. `LifecycleHook.INITIALIZE`
2. `LifecycleHook.STARTUP`
3. attached scheduler startup
4. `LifecycleHook.PRE_INIT`
5. framework middleware registration
6. `LifecycleHook.CUSTOM_MIDDLEWARE`
7. controller and ops mounting
8. `LifecycleHook.POST_INIT`

During shutdown, the scheduler is stopped first, then
`LifecycleHook.SHUTDOWN` is emitted, and finally registered services are shut
down.

## Available Hooks

| Hook | When it runs | Typical use |
|------|--------------|-------------|
| `INITIALIZE` | After logger, EventBus, ServiceRegistry, and Express app are created and configured plugins have finished loading | Early config enrichment, minimal infrastructure prep |
| `STARTUP` | Before scheduler bootstrap and before middleware/routes are mounted | Register services, warm caches, validate dependencies |
| `PRE_INIT` | After startup services are ready and before framework middleware is mounted | Add very early Express middleware via `ctx.app` |
| `CUSTOM_MIDDLEWARE` | After framework middleware and security provider setup, before routes | Register custom middleware that should run before controllers |
| `POST_INIT` | After controllers, route registry, and ops endpoints are mounted | Final readiness checks, startup logging, route introspection |
| `SHUTDOWN` | During graceful shutdown, after scheduler stop begins and before service shutdown | Cleanup work that should run before registry teardown |
| `SECURITY` | Per matched request inside the security pipeline — after authentication on secure routes, including public (`secure: false`) routes, where no authentication has run | Custom authorization checks |
| `BEFORE_AUTH` | Per secured request (`secure: 'basic'`/`'jwt'`), before credential validation | Pre-auth guards: IP allow/deny lists, tenant checks, custom early rejections |
| `AFTER_AUTH` | Per secured request, immediately after successful authentication (`req.auth` is set) | Audit logging of identities, session bookkeeping |
| `BEFORE_AUTHORIZE` | Per matched request (also public routes), before the final authorization decision and before `SECURITY` hooks | Resource-level block rules, feature gates, rate policies |
| `AFTER_AUTHORIZE` | Per matched request, after the authorization decision passed, directly before the controller handler | Audit logging of successful decisions |

## Security Hook Pipeline

Request-scoped security hooks run in this fixed order inside the
`SecurityProvider` middleware:

```
beforeAuth        (secured routes only, before credential validation)
  → authenticate  (JWT / Basic, framework-internal)
  → afterAuth     (secured routes only, req.auth is set)
  → beforeAuthorize (every matched route, incl. public)
  → SECURITY hooks  (every matched route, incl. public)
  → afterAuthorize  (every matched route, incl. public)
  → controller handler
```

Blocking semantics per stage:

- A hook blocks by throwing an `HttpError`; its status becomes the response
  status (e.g. `beforeAuth` throwing `HttpError(401, 'blocked')` answers 401).
- Alternatively a hook may answer on `ctx.response` itself (set status, send
  body). What stops the pipeline is a *started send* (`res.headersSent`).
  A hook that only sets `statusCode` without ever sending is not an answer:
  it is indistinguishable from a controller setting a status, so the request
  continues and the controller payload is still delivered. Once a send has
  started, the pipeline stops and the request never reaches the controller;
  the `expresto-server.security.authorize` event then reports
  `result: "denied"` with the sent status code.
- A self-answer stops later *stages*, not the remaining listeners of the
  same stage: `HookManager.emit` runs every listener registered on the
  emitting stage. For clients this is harmless (the first send wins, the
  controller stays unreached, exactly one decision event is written), but a
  later listener of the same stage that tries to send on its own only earns
  an `ERR_HTTP_HEADERS_SENT` error in the hook log.
- Any other error thrown by a security pipeline hook rejects the request
  fail-closed with the stage's fallback status: `401 Unauthorized` for
  `beforeAuth`/`afterAuth`, `403 Forbidden` for
  `beforeAuthorize`/`afterAuthorize`. No hook error ever lets the request
  pass. The `SECURITY` stage itself has no guarded fallback (behaviour
  unchanged from earlier versions): a generic error there surfaces as `500`,
  while an `HttpError` keeps its status; the request is rejected either way.
- `afterAuth` and `afterAuthorize` are observer stages: they are not expected
  to block, but they still fail closed if they throw.

## Hook Context

Hook handlers receive a `HookContext` with:

- `app`: the Express app being assembled (not present in request-scoped hook
  invocations, which run per request)
- `config`: the validated runtime config
- `logger`: the framework logger bundle
- `eventBus`: the EventBus instance
- `services`: the ServiceRegistry
- `request`: present only for request-scoped hooks such as `SECURITY` and the
  security pipeline hooks
- `response`: present only for request-scoped security hooks (`SECURITY`,
  `BEFORE_AUTH`, `AFTER_AUTH`, `BEFORE_AUTHORIZE`, `AFTER_AUTHORIZE`)

## Registering a Hook

The supported hook API is exported from the package root:

```ts
import { hookManager, LifecycleHook, type HookContext } from 'expresto-server';

hookManager.on(LifecycleHook.STARTUP, async (ctx: HookContext) => {
  ctx.services.set('db', await connectDatabase());
});
```

`PRE_INIT` and `CUSTOM_MIDDLEWARE` can mount middleware directly:

```ts
hookManager.on(LifecycleHook.PRE_INIT, async (ctx) => {
  ctx.app?.use((req, _res, next) => {
    req.headers['x-runtime-ready'] = 'true';
    next();
  });
});
```

## Error Handling

- Errors in `INITIALIZE`, `STARTUP`, `PRE_INIT`, `POST_INIT`, and `SHUTDOWN`
  abort the current startup or shutdown flow.
- Errors in `CUSTOM_MIDDLEWARE` are logged but do not abort bootstrap.
- `SECURITY` hook failures reject the current request.
- Security pipeline hook failures (`beforeAuth`, `afterAuth`,
  `beforeAuthorize`, `afterAuthorize`) reject the current request fail-closed
  with the thrown `HttpError` status, or with `401`/`403` fallback statuses as
  described in the Security Hook Pipeline section.

_Last updated: 2026-12-23_
