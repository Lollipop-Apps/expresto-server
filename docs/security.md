---
title: Security and auth
description: JWT and Basic auth configuration, role checks, ops endpoint protection, secret handling. Read for anything touching auth.
group: Core Concepts
order: 70
full: true
---
# Security

expresto-server supports route-level authentication via:

- JWT bearer tokens
- HTTP Basic Authentication
- shared security hooks for project-specific authorization

Protected routes fail closed. A route declared with `secure: 'jwt'` or
`secure: 'basic'` is never treated as public just because the corresponding
auth provider is disabled or missing.

---

## Configuration

Authentication is configured under `auth` in the main config file.

```json
{
  "auth": {
    "jwt": {
      "enabled": true,
      "secret": "replace-with-a-real-secret",
      "algorithm": "HS256",
      "expiresIn": "1h"
    },
    "basic": {
      "enabled": true,
      "users": {
        "alice": "password123"
      }
    }
  }
}
```

Rules enforced at startup:

- `auth.jwt.enabled: true` requires a non-empty `auth.jwt.secret`
- the placeholder JWT secrets `default_secret` and `change-me` are rejected
  (exact match — pick any other value; the check is not a heuristic)
- `auth.basic.enabled: true` requires at least one configured Basic Auth user

If these checks fail, server startup is aborted.

Note: the framework only verifies tokens; it never signs them.
`auth.jwt.expiresIn` is therefore not enforced by the runtime — it is a
convention value your application code is expected to pass to the exported
`signToken` helper when it issues tokens itself.

---

## Supported Modes

| Mode    | Behavior |
|---------|----------|
| `none`  | Public route, no authentication required |
| `basic` | Requires valid HTTP Basic credentials |
| `jwt`   | Requires a valid `Authorization: Bearer <token>` header |

Example controller metadata:

```ts
export default {
  route: '/secure',
  handlers: [
    {
      method: 'get',
      path: '/jwt',
      secure: 'jwt',
      handler: (_req, res) => {
        res.json({ ok: true });
      },
    },
  ],
};
```

---

## Fail-Closed Behavior

Protected routes are rejected when the required auth mode is unavailable:

- `secure: 'jwt'` returns `503` when JWT auth is disabled
- `secure: 'basic'` returns `503` when Basic Auth is disabled
- missing or malformed credentials still return `401`
- invalid JWTs return `403`

On successful authentication, the framework attaches:

- `req.auth`
- `req.user`

This keeps existing middleware and controller conventions working.

---

## Security Hooks and Events

The security middleware runs a fixed hook pipeline for every matched
request:

```
beforeAuth → authenticate → afterAuth → beforeAuthorize → SECURITY → afterAuthorize
```

- `beforeAuth` and `afterAuth` run only on secured routes (`secure: 'basic'`
  or `'jwt'`): `beforeAuth` before credential validation, `afterAuth` after
  successful authentication with `req.auth` set.
- `beforeAuthorize`, the existing `SECURITY` hooks, and `afterAuthorize` run
  for every matched route, including public ones (`secure: false`), so
  applications can apply additional authorization checks regardless of the
  route's security mode.

Blocking and fail-closed semantics:

- A hook blocks by throwing an `HttpError`; its status becomes the response
  status. `beforeAuth` typically answers `401`, `beforeAuthorize` typically
  `403`.
- A hook may also answer on the response itself; the pipeline then stops and
  the request never reaches the controller.
- Any other error thrown by a pipeline hook rejects the request fail-closed:
  `401 Unauthorized` for the auth stages (`beforeAuth`/`afterAuth`),
  `403 Forbidden` for the authorize stages (`beforeAuthorize`/`afterAuthorize`).
  No hook failure path ever passes the request through.

The framework emits `expresto-server.security.authorize` once per matched
request as the final authorization decision event: `result: "allowed"` after
the full pipeline passed, `result: "denied"` (with `status` and `error`) when
authentication, a pipeline hook, or a hook failure denied the request.
Payloads include the route mode, path, method, route, and controller. See
[event-catalog.md](event-catalog.md).

---

## Ops Endpoints in Production

Ops endpoints are intentionally treated as sensitive in production. They are
enabled by default (`ops.enabled` defaults to `true`) and unprotected by
default (`ops.secure` defaults to `none`).

When `NODE_ENV=production`, startup fails unless you choose one of these
options:

- disable ops endpoints with `ops.enabled: false`
- protect ops endpoints with `ops.secure: 'basic'`
- protect ops endpoints with `ops.secure: 'jwt'`

Example:

```json
{
  "ops": {
    "enabled": true,
    "secure": "basic"
  }
}
```

---

## Dependency security floors

The framework pins mechanical minimum versions for the dependencies that
carry known exploitable CVEs against this stack. The check runs as
`npm run security:floors`, is wired into `pretest` (so every `npm test`
enforces it), and fails the build when violated:

| Dependency    | Floor  | Advisory                                            |
| ------------- | ------ | --------------------------------------------------- |
| body-parser   | 2.4.0  | CVE-2026-111181 (gzip trailing-byte process crash)  |
| qs            | 6.16.0 | CVE-2026-2391 / -82417 / -82562 (arrayLimit, DoS)   |
| proxy-addr    | 2.0.8  | CVE-2026-90711 (spoofable `req.ip`)                 |

Every instance of these packages in the lockfile counts, including nested
copies, so a transitive downgrade fails the gate even if a good copy is
hoisted. The active Node runtime is checked the same way against per-major
floors: 22.x ≥ 22.24.0, 24.x ≥ 24.24.0, 26.x ≥ 26.15.1 (December 2026
security releases, including CVE-2026-143945, the `JSON.parse()` use-after-free
fixed only in 26.15.1). Node majors without a verified floor are rejected
(fail closed).

Consumer note: the runtime ships with helmet 9. `helmet(options)` now throws
at startup for option shapes that helmet 8 only warned about (non-string/array/Set
CSP directive values, `maxAge` above ~100 years, empty-string Referrer-Policy,
options on headers that take none). If you pass `helmet.options` through
config, validate it against helmet 9's rules.

---

_Last updated: 2026-12-24_
