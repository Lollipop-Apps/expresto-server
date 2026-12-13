---
title: Controllers
description: File-based controller contract - route, handlers, per-route auth (none/jwt/basic), validation, and the module export shape rule (export default for ESM, export = for compiled CommonJS).
group: Core Concepts
order: 40
full: true
---
# Controllers

The stable v1 controller contract in expresto-server is a default export with a
`route` string and a `handlers` array.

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
- `handler`: Express-compatible request handler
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

## What Is Not Part of the Stable v1 Contract

The controller loader currently also accepts an advanced `init(router, logger,
security)` form, but that signature is not part of the documented v1 contract.

For package consumers, the recommended and supported authoring format is the
default export object shown above.

_Last updated: 2026-03-15_
