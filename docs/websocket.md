---
title: WebSocket
description: Socket.IO setup - handshake auth (JWT), getSocketServer(), relaying EventBus events to sockets. Read before touching realtime features.
group: Features
order: 40
full: true
---
# WebSocket Support

expresto-server can attach Socket.IO to the same HTTP server as the Express runtime.

---

## Enabling WebSockets

WebSocket support must be enabled explicitly:

```json
{
  "websocket": {
    "enabled": true,
    "path": "/socket.io"
  }
}
```

WebSocket authentication uses the same JWT configuration as HTTP routes.
The `auth.jwt.algorithm` value resolves identically on both paths (case and
whitespace are normalized, unknown values fall back to `HS512`), so a token
signed with the framework `signToken` helper verifies on HTTP and WebSocket
alike.

Required configuration:

```json
{
  "auth": {
    "jwt": {
      "enabled": true,
      "secret": "replace-with-a-real-secret",
      "algorithm": "HS256"
    }
  }
}
```

If WebSockets are enabled without secure JWT configuration, startup fails.

Cluster rule:

- `websocket.enabled: true` together with `cluster.enabled: true` is rejected
  at startup
- clustered Socket.IO adapters and sticky-session behavior are not part of the
  supported runtime yet

---

## Authentication Sources

The WebSocket handshake checks for a token in this order:

1. `socket.handshake.auth.token`
2. `socket.handshake.query.token`
3. `Authorization: Bearer <token>` header

If no token is present, the connection is rejected. Invalid tokens are also
rejected.

---

## Rate Limiting

WebSocket rate limiting is configured under `websocket.rateLimit`. It is
**disabled by default**; without configuration nothing is limited and
existing deployments keep their exact behavior (see ADR-015).

```json
{
  "websocket": {
    "enabled": true,
    "rateLimit": {
      "enabled": true,
      "windowMs": 60000,
      "maxMessagesPerSocket": 120,
      "maxConnectionsPerIp": 5,
      "action": "disconnect"
    }
  }
}
```

| Key                                       | Meaning                                                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------------------------- |
| `rateLimit.enabled`                       | Activates limiting. Default `false` (no limits)                                               |
| `rateLimit.windowMs`                      | Fixed window shared by both limit dimensions. Default `60000`                                 |
| `rateLimit.maxMessagesPerSocket`          | Max inbound messages per socket per window. Unset means unlimited                             |
| `rateLimit.maxConnectionsPerIp`           | Max concurrent authenticated connections per client IP. Unset means unlimited                 |
| `rateLimit.trustProxy`                    | Opt-in `x-forwarded-for` trust for the per-IP bucket: named group, IP or CIDR (string or array). Unset (default) ignores the header |
| `rateLimit.action`                        | `disconnect` (default) or `drop`; applies to the message scope                                |

Semantics:

- Both dimensions are independent; configure one, both, or none. Enabling
  the block without any limit logs a startup warning and enforces nothing.
- The limit check runs **after** successful JWT authentication, so rate
  limiting never precedes or weakens a security decision. Only authenticated
  peers occupy per-IP counters; rejected handshakes never count.
- Connection scope: a handshake over `maxConnectionsPerIp` is rejected with
  `Too many connections` (there is no socket to disconnect yet). The slot is
  released when the socket disconnects. This rejection deliberately emits
  only `expresto-server.websocket.ratelimited` (`scope: "connection"`) and
  no `websocket.error`; the error event stays reserved for auth and
  internal faults.
- Message scope: the violating message is never relayed to the EventBus.
  With `action: "disconnect"` the socket is closed; with `action: "drop"`
  the socket stays connected and over-limit messages are silently discarded
  until the window resets.
- The `expresto-server.websocket.ratelimited` event is emitted once per
  window per socket (edge-triggered), never per dropped message.
- Reserved lifecycle events (`connect`, `disconnect`, `disconnecting`,
  `error`) do not count as messages.
- The bucket key is the **socket address** (normalized: IPv4-mapped IPv6
  unmapped, zone ids dropped). `x-forwarded-for` is client-written and
  spoofable, so it never influences the bucket by default: rotating the
  header cannot mint fresh buckets (EXPSTO-HARDEN F4, proven by the
  pentest gate). Operators behind a real reverse proxy opt in with
  `rateLimit.trustProxy`: a named group (`loopback`, `linklocal`,
  `private`), an exact IP, a CIDR, or an array of these - mirroring the
  express proxy-trust value vocabulary, but never a boolean `true`
  (trusting "everyone" defeats the bucket). When set, the XFF chain is
  walked right-to-left from the socket peer (proxy-addr algorithm): the
  header is ignored unless the direct peer is a named proxy, and the
  first untrusted hop becomes the bucket key. Malformed entries abort
  startup (fail-fast). The per-socket message scope is unaffected.
- Counters are per process. This matches the supported runtime, which
  rejects `websocket.enabled` together with `cluster.enabled`.

---

## Socket Context

After successful authentication, the manager attaches normalized context data:

- `socket.context.user`
- `socket.context.token`
- `socket.context.requestId`

The same object is also available as `socket.data.context`.

The verified JWT payload is stored in `socket.data.auth`.

Framework WebSocket log lines are structured (JSON application log) and
carry `module: "websocket"` plus the same `requestId` as
`socket.context.requestId`, so HTTP handshake correlation and log
correlation use one identifier. The `x-request-id` handshake header is
normalised exactly like on the HTTP path (same allowlist and 200-character
cap); unlike HTTP no id is generated when the header is absent.

---

## EventBus Integration

The framework emits:

- `expresto-server.websocket.connected`
- `expresto-server.websocket.disconnected`
- `expresto-server.websocket.error`
- `expresto-server.websocket.message`
- `expresto-server.websocket.ratelimited` (only with `websocket.rateLimit`)

Handshake failures emit `expresto-server.websocket.error` with a reason such as:

- `jwt_not_configured`
- `missing_token`
- `invalid_token`
- `rate_limit_error` (internal limiter fault; the connection is still
  rejected fail-closed)

Rate-limit policy rejections are the deliberate exception: they emit only
`expresto-server.websocket.ratelimited` (see "Rate Limiting"), no
`websocket.error`.

Runtime-stage errors additionally carry the offending `socketContext` in the
payload (beyond `stage`, `reason`, `socketId`, `requestId`, and `error`).

---

## Runtime Notes

- Socket.IO runs on the shared HTTP server
- no extra backend port is opened
- TLS termination is expected to happen at the reverse proxy
- the supported runtime accessor is `runtime.getSocketServer()`
- `runtime.getSocketServer()` returns `undefined` until `runtime.app.listen(...)`
  has been called
- `runtime.getSocketServer()` also returns `undefined` in non-listening test
  runtimes and scheduler-only runtimes

## Supported Extension Pattern

Use the shared runtime returned by `createServer()` and attach your custom
Socket.IO behavior after starting the HTTP server:

```ts
import { createServer } from 'expresto-server';

const runtime = await createServer('./middleware.config.prod.json');

runtime.app.listen(runtime.config.port, runtime.config.host ?? '0.0.0.0');

const io = runtime.getSocketServer();
if (!io) {
  throw new Error('Socket.IO server is not available for this runtime.');
}

io.on('connection', socket => {
  socket.on('chat:ping', payload => {
    socket.emit('chat:pong', payload);
  });
});
```

---

_Last updated: 2026-12-23_
