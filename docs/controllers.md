---
title: Controllers
description: File-based controller contract - route, handlers, per-route auth (none/jwt/basic), handler authoring styles (inline, named function, lambda, class method references, factory), sync vs. async handlers, and the module export shape rule (export default for ESM, export = for compiled CommonJS).
group: Core Concepts
order: 40
full: true
---
# Controllers

The stable v1 controller contract in expresto-server is a default export with a
`route` string and a `handlers` array.

## File Discovery

The loader scans the `controllersPath` directory (non-recursive) and loads
only files with the extensions `.js` and `.ts` as controller modules. Other
JavaScript module extensions are **not** supported: `.mjs`, `.cjs`, `.mts`,
and `.cts` files are skipped with a warning that names the file, so a
controller that never mounts is visible in the logs instead of failing
silently. Non-module files (JSON, source maps, docs) are skipped silently.
Ship controllers as `.ts` under on-the-fly TS, or as compiled `.js`.

## Supported Controller Shape

```ts
import type { ExtRequest, ExtResponse } from 'expresto-server';

export default {
  route: '/users',
  handlers: [
    {
      method: 'get',
      path: '/',
      secure: 'jwt',
      handler: (_req: ExtRequest, res: ExtResponse) => {
        res.json([{ id: '1', name: 'Ada' }]);
      },
    },
  ],
};
```

## Module Export Shape

The loader reads the `default` export of each imported controller module.

- Native ESM / on-the-fly TS (e.g. `tsx`, Node type-stripping): use
  `export default { route, handlers }` as shown above.
- TypeScript compiled to CommonJS (`"module": "commonjs"`): use
  `export = { route, handlers }` instead. `export default` compiles to
  `exports.default = ...` there, which the loader would see as a
  double-wrapped object, and the controller is rejected.

The same rule applies to plugin modules (`docs/plugin-system.md`) and
scheduler job modules (`docs/scheduler.md`): under compiled CommonJS,
`export =` is the supported shape.

## Handler Fields

Each entry in `handlers` supports:

- `method`: `get`, `post`, `put`, `delete`, `patch`, or `options`
- `path`: route path inside the controller route
- `secure`: `false`, `true`, `'jwt'`, or `'basic'`
- `handler`: Express-compatible request handler. Sync and async are both
  first-class: declare the handler `async` only when it awaits something.
  No wrapper is needed for async handlers, because the runtime is Express 5,
  which forwards rejected promises to the framework error handler (a
  rejected async handler answers 500 like a synchronous throw).
- `middlewares`: optional array of additional middleware handlers. They run
  inside the route chain **before** the security middleware (and therefore
  before authentication and the `SECURITY` hook pipeline) — do not rely on
  `req.user` being present in them.

The final route path is built from:

- `contextRoot`
- controller `route`
- handler `path`

## Security Behavior

- `secure: false` means public
- `secure: true` is treated as JWT-protected
- `secure: 'jwt'` requires working JWT auth
- `secure: 'basic'` requires working Basic Auth

Protected routes fail closed when the required auth mode is unavailable.

## Handler Authoring Styles

The contract only requires `handler` to be an Express-compatible function.
Where and how you write that function is your choice. The five styles below
are the same route expressed five ways, and they can be mixed freely inside a
single `handlers` array. The loader never sees the difference.

### 1. Inline arrow (baseline)

The shape shown at the top of this page. Right choice for short, one-off
handlers; anything longer than a few lines should move out.

### 2. Named function declaration, passed by reference

The `handlers` array becomes a table of contents, and `listUsers` is directly
unit-testable without spinning up HTTP.

```ts
import type { ExtRequest, ExtResponse } from 'expresto-server';

function listUsers(_req: ExtRequest, res: ExtResponse): void {
  res.json([{ id: '1', name: 'Ada' }]);
}

export default {
  route: '/users',
  handlers: [
    { method: 'get', path: '/', secure: 'jwt', handler: listUsers },
  ],
};
```

### 3. Arrow lambda in a const

Same benefits as style 2 with lexical `this` from the surrounding scope.

```ts
import type { ExtRequest, ExtResponse } from 'expresto-server';

const listUsers = (_req: ExtRequest, res: ExtResponse): void => {
  res.json([{ id: '1', name: 'Ada' }]);
};

export default {
  route: '/users',
  handlers: [
    { method: 'get', path: '/', secure: 'jwt', handler: listUsers },
  ],
};
```

### 4. Class with method references

Group handlers that share state or dependencies (services, clients) behind a
constructor. Pass arrow class fields as references so `this` stays bound; a
plain method would need `ctrl.list.bind(ctrl)` or a constructor bind.

```ts
import type { ControllerDefinition, ExtRequest, ExtResponse } from 'expresto-server';

class UserController {
  constructor(private readonly origin: string) {}

  list = (_req: ExtRequest, res: ExtResponse): void => {
    res.json([{ id: '1', name: 'Ada', origin: this.origin }]);
  };

  create = (_req: ExtRequest, res: ExtResponse): void => {
    res.status(201).json({ created: true, origin: this.origin });
  };
}

const ctrl = new UserController('db');

const controller: ControllerDefinition = {
  route: '/users',
  handlers: [
    { method: 'get', path: '/', secure: 'jwt', handler: ctrl.list },
    { method: 'post', path: '/', secure: 'jwt', handler: ctrl.create },
  ],
};

export default controller;
```

### 5. Factory function with dependency injection

Build the definition at registration time. Use this when handlers need
collaborators that are not reachable through `req.app.locals` (see
`docs/request-lifecycle.md`). `examples/task-api` applies it in
`tasks.controller.ts`.

```ts
import type { ControllerDefinition, ExtRequest, ExtResponse } from 'expresto-server';

function usersController(userService: { list(): unknown[] }): ControllerDefinition {
  return {
    route: '/users',
    handlers: [
      {
        method: 'get',
        path: '/',
        secure: 'jwt',
        handler: (_req: ExtRequest, res: ExtResponse) => {
          res.json(userService.list());
        },
      },
    ],
  };
}

export default usersController({ list: () => [{ id: '1', name: 'Ada' }] });
```

### Which style when

| Style | Use for |
| --- | --- |
| Inline arrow | One-liners, glue, throwaway routes |
| Named function / lambda const | Reusable or unit-testable handlers, readable handlers list |
| Class + method references | Several handlers sharing state or injected dependencies |
| Factory | Dependencies known at registration time, controllers built per app |

`examples/task-api` demonstrates the mix: `meta.controller.ts` (named
function), `tasks.controller.ts` (factory), `admin.controller.ts` (class with
method references).

## Sync vs. Async Handlers

A handler is not `async` by convention. Declare it `async` only when it
actually awaits something. `res.json()` is fire-and-forget, so a handler that
only computes and responds has nothing to await and stays synchronous.

Async when you await real work (services, I/O, downstream calls). This is the
`meta.controller.ts` pattern from `examples/task-api`:

```ts
import type { ExtRequest, ExtResponse } from 'expresto-server';

async function readMeta(req: ExtRequest, res: ExtResponse): Promise<void> {
  const services = req.app.locals.services as { healthAll(): Promise<unknown> };
  res.json({ health: await services.healthAll() });
}

export default {
  route: '/meta',
  handlers: [{ method: 'get', path: '/', secure: false, handler: readMeta }],
};
```

Sync when there is nothing to await. Do not mark handlers `async`
"for uniformity": it wraps every call in a needless promise and blurs which
routes actually do asynchronous work.

```ts
import type { ExtRequest, ExtResponse } from 'expresto-server';

function ping(_req: ExtRequest, res: ExtResponse): void {
  res.json({ pong: true });
}

export default {
  route: '/ping',
  handlers: [{ method: 'get', path: '/', secure: false, handler: ping }],
};
```

Error semantics are identical for both: the runtime is Express 5, which
forwards rejected promises from async handlers to the framework error
handler, so a rejection answers with the structured 500 envelope exactly
like a synchronous throw. No `asyncHandler`-style wrapper is needed (the
Express 4 workaround; expresto never exported one and removed the internal
helper in 1.4.x). The examples app proves both paths live:
`GET /api/demo/handler-styles/await` (awaits `ServiceRegistry.healthAll()`)
and `GET /api/demo/handler-styles/reject` (rejection answered 500).

## What Is Not Part of the Stable v1 Contract

The controller loader currently also accepts an advanced `init(router, logger,
security)` form, but that signature is not part of the documented v1 contract.

For package consumers, the recommended and supported authoring format is the
default export object shown above.

_Last updated: 2026-12-27_
