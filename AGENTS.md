# AGENTS.md — expresto-server

Instructions for AI coding agents working **on this repository** (the
framework itself). For agents building an app *with* expresto, see
[examples/task-api/AGENTS.md](examples/task-api/AGENTS.md) and
[llms.txt](llms.txt).

## What this is

`expresto-server`: TypeScript middleware framework published to npm. Runtime
entry point `createServer()`; supported surface is defined by
[docs/public-api.md](docs/public-api.md) — anything not listed there is
internal ([docs/internal-components.md](docs/internal-components.md)).

## Commands

```bash
npm ci                  # install
npm run build           # tsup -> dist/ (cjs + esm + dts, clean: true!)
npm test                # vitest run (full suite incl. package + example gates)
npm run coverage        # vitest --coverage, thresholds 85% stmts/funcs/lines
npm run lint            # eslint src
node scripts/gen-llms.mjs   # regenerate llms.txt + llms-full.txt after doc edits
```

Skip the slow example gate locally during iteration:
`SKIP_EXAMPLE_TESTS=1 npx vitest run <file>`.

## Testing rules that bite

- **Build lock:** suites that run `npm run build` + `npm pack` must wrap that
  section in `withRepoBuildLock()` (tests/helpers/repo-build-lock.ts). tsup
  cleans `dist/` per build and vitest parallelizes files; two builders race
  (see commit f83e882).
- **Example gate** (tests/examples/example-app.test.ts): installs the
  `npm pack` tarball into `examples/task-api`, builds, starts, runs the smoke
  script. If you change the public surface, keep the example green.
- Never commit `dist/`, `coverage/`, `node_modules/` (also not inside
  `examples/`). Regenerate via `npm ci && npm run build` when needed.
- SonarCloud gates PRs on new code; run `npm run coverage` before pushing.

## Architecture map

Framework code lives in `src/`; each subsystem has a canonical doc — change
the code, change its doc in the same PR:

| Subsystem | Code | Doc |
|---|---|---|
| Bootstrap/runtime | `src/lib/runtime.ts`, `src/index.ts` | docs/startup-sequence.md |
| Controllers/routing | `src/lib/controller-loader.ts` | docs/controllers.md, docs/routing.md |
| Auth/security | `src/lib/security/` | docs/security.md |
| Events | `src/lib/events.ts` | docs/event-system.md |
| Hooks | `src/lib/hooks/` | docs/lifecycle-hooks.md |
| Services | `src/lib/services/` | docs/service-registry.md |
| Plugins | `src/lib/plugins/` | docs/plugin-system.md |
| Scheduler | `src/lib/scheduler/` | docs/scheduler.md |
| WebSocket | `src/lib/websocket/` | docs/websocket.md |
| Config/schema | `src/lib/config.ts`, `middleware.config.schema.json` | docs/configuration.md |

## Conventions

- Docs are truth: every behavior change updates its doc; new docs need YAML
  frontmatter (`title`, `description`, `group`, `order`, `full`) and a
  `node scripts/gen-llms.mjs` run — CI fails on stale `llms*.txt`.
- Consumer-facing examples must respect the module export shape rule:
  `export default` for ESM, `export =` for compiled CommonJS
  (docs/controllers.md).
- Do not break public APIs; deprecate via docs/versioning-policy.md.
- Work on `codex/<topic>` branches, never on `main`; open a PR and let the
  gates (Analyze + SonarCloud) run. Never amend or force-push commits that
  are already pushed — add follow-up commits.
- Full rules: [docs/agent-guidelines.md](docs/agent-guidelines.md);
  planning: [docs/roadmap.md](docs/roadmap.md); decisions:
  [docs/design-decisions.md](docs/design-decisions.md).
