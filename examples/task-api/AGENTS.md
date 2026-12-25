# AGENTS.md — task-api example app

Instructions for AI coding agents working **inside this example app**.

## Ground rules

- This app consumes the published `expresto-server` package only. Never
  import from the framework repo's `src/`. If a capability seems missing,
  check `node_modules/expresto-server/llms.txt` (shipped with the package)
  or report it — do not reach around the public API.
- The framework never calls `listen()`; `src/server.ts` owns the port.
- Register app services on the returned `runtime.services` — registering a
  `LifecycleHook.STARTUP` listener after `createServer()` returns is a no-op
  (the hook already ran).

## Module export shape (the classic trap)

This app compiles to CommonJS. Controllers, plugins and jobs must use
`export =`, not `export default` — `export default` double-wraps through
`import()` and the loaders reject the module:

```ts
export = myController;   // controllers
export = myPlugin;       // plugins
export = myJob;          // scheduler jobs
```

## How to add things

| Task | Do this |
|---|---|
| New REST resource | add `src/controllers/<name>.controller.ts` (auto-mounted under `/api/<name>`) |
| Auth on a route | set `auth: 'jwt'` / `'basic'` + `requiredRole` on the handler (see tasks.controller.ts) |
| Stateful resource | class with optional `shutdown()`, register in `src/server.ts` via `runtime.services.register(...)` |
| Background work | add `src/jobs/<name>.job.ts` + entry in `middleware.config.json` under `scheduler.jobs` |
| Cross-module reaction | subscribe on `runtime.events` (see src/plugins/audit.plugin.ts) |
| Realtime push | relay EventBus events to sockets (see src/server.ts WebSocket section) |

## Verify your change

```bash
npm run build        # tsc must stay clean
npm start &          # or PORT=4123 npm start
npm run smoke        # must print SMOKE-OK (add checks for new features)
```

`scripts/smoke.mjs` is the executable contract — extend it when you add
routes, then it protects your work in CI.

## Config

`middleware.config.json` drives auth, scheduler, websocket, ops. `PORT` and
`HOST` env vars override the file. Secrets in the file are dev placeholders;
never commit real ones.

Full framework docs: https://github.com/Lollipop-Apps/expresto-server —
`llms-full.txt` in the repo root (or inside
`node_modules/expresto-server/`) is the whole documentation in one file.
