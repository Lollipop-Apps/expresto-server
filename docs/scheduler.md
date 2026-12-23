---
title: Scheduler
description: Cron jobs via config - job modules, options, run modes, export = rule for CommonJS jobs. Read when adding scheduled work.
group: Features
order: 30
full: true
---
# Scheduler

## Overview

The scheduler runs cron-based async jobs inside the normal runtime bootstrap.
`createServer()` starts it explicitly after `LifecycleHook.STARTUP`; there is no
hidden side-effect import involved anymore.

Supported modes:

- `attached`: scheduler jobs run as part of the normal runtime
- `standalone`: intended for scheduler-only CLI execution

## Configuration

```json
{
  "scheduler": {
    "enabled": true,
    "mode": "attached",
    "timezone": "Europe/Berlin",
    "lockProvider": "app-lock",
    "jobs": {
      "cleanup": {
        "enabled": true,
        "cron": "*/5 * * * *",
        "module": "./dist/jobs/cleanup.job.js",
        "options": { "maxAgeMinutes": 60 }
      },
      "report": {
        "enabled": true,
        "cron": "*/15 * * * *",
        "module": "./dist/jobs/report.job.js",
        "timeout": 30000,
        "retry": 3,
        "backoff": { "mode": "exponential", "baseMs": 500, "maxMs": 8000 }
      }
    }
  }
}
```

## Job Resolution

For each configured job, expresto-server resolves `scheduler.jobs.<name>.module` like
this:

1. If a service with that exact key exists in the ServiceRegistry and looks like
   a `SchedulerModule`, it is used directly.
2. Otherwise the value is treated as a module path.
3. Relative paths are resolved from the current working directory.

Each job module must export:

```ts
import type { SchedulerModule } from 'expresto-server';

const cleanupJob: SchedulerModule = {
  id: 'cleanup',
  async run(ctx, options) {
    ctx.logger.app.info('[cleanup] running', options);
  },
};

export default cleanupJob;
```

Note: if your job is TypeScript compiled to CommonJS, use `export = cleanupJob`
instead — see "Module Export Shape" in [controllers.md](./controllers.md).

## Reliability: Timeout, Retry, Backoff

Each job supports per-run reliability controls:

| Key       | Type                              | Meaning                                                        |
| --------- | --------------------------------- | -------------------------------------------------------------- |
| `timeout` | integer ms (≥ 1)                  | Per-attempt execution limit                                     |
| `retry`   | integer (≥ 0)                     | Extra attempts after the first failed attempt                   |
| `backoff` | `{ mode?, baseMs, maxMs? }`       | Delay between attempts; `mode` is `fixed` (default) or `exponential` |

Semantics:

- A run executes at most `1 + retry` attempts. Every attempt emits
  `expresto-server.scheduler.job.start` with `attempt` / `maxAttempts`.
- `timeout` applies per attempt. When it expires, the attempt counts as
  failed with `cause: "timeout"`, the event
  `expresto-server.scheduler.job.timeout` is emitted, and the reentrancy
  guard is released — a hung job never blocks later cron triggers even
  though JavaScript cannot forcibly kill the abandoned promise. Design job
  bodies idempotently because an abandoned attempt may still be running.
- A failed attempt with retries left emits
  `expresto-server.scheduler.job.retry` (with `delayMs` and `cause`) and
  waits the backoff delay. `fixed` waits `baseMs` every time; `exponential`
  waits `baseMs * 2^(attempt - 1)`, capped at `maxMs` when set.
- When all attempts are exhausted, a single `expresto-server.scheduler.job.error`
  event carries `exhausted: true`, `attempts`, and the last `cause`
  (`"error"` or `"timeout"`). A job without `retry` emits the same event with
  `exhausted: false`.
- The schema requires `retry` whenever `backoff` is configured, so a
  backoff can never be silently ineffective.

## Lock / Leader Contract

For multi-instance deployments, `leaderOnly` jobs are gated by a public
lock-provider contract instead of process-local guessing:

```ts
import type { SchedulerLockProvider } from 'expresto-server';

const lock: SchedulerLockProvider = {
  id: 'redis-lock',
  async isLeader() {
    return myRedisLockHolder.isLeader(); // whatever "leader" means for your infra
  },
};

export = lock;
```

Contract rules:

- Set `scheduler.lockProvider` to a ServiceRegistry key or a module path.
  Resolution follows the same lookup order as `scheduler.jobs.<name>.module`
  (see "Job Resolution"): registry first, then module-path import. The
  failure behaviour differs on purpose: a registry hit that violates the
  contract fails immediately with the startup error below — on a contract
  violation there is no fallback to the module path (a job module with an
  unusable registry hit does fall back to its module path; a lock provider
  does not).
- The provider must be resolvable when the scheduler starts. That is the case
  for providers registered by plugins (plugins load before the scheduler) or
  by `LifecycleHook.STARTUP` listeners, and for providers referenced as module
  paths. A provider that cannot be resolved or does not implement the
  contract aborts scheduler startup with
  `expresto-server.scheduler.startup_error` (`reason: "lock_provider_unresolved"`).
- Before every trigger of a `leaderOnly` job the scheduler calls
  `isLeader()`. While it returns `false`, the run is skipped with
  `expresto-server.scheduler.job.skipped` (`reason: "not_leader"`). If the
  provider throws or rejects (a provider bug), the trigger is treated like a
  skip with `reason: "provider_error"` and the serialized `error` in the
  same event: the scheduler keeps its schedule, the reentrancy guard stays
  free, and node-cron never swallows the rejection without any scheduler
  visibility.
- `leaderOnly` without a configured provider keeps the documented
  single-instance behavior: the job runs on every instance. Configure a
  provider whenever more than one instance starts an attached scheduler.
- Cluster mode is orthogonal: the clustered CLI bootstrap already prevents
  non-leader workers from starting the attached scheduler at all
  (see "Cluster interaction" below). A lock provider adds application-level
  election on top, e.g. across hosts.

The framework ships no lock backend on purpose; leader election is
infrastructure (Redis, ZooKeeper, DB lease, …). The contract only standardizes
how the scheduler asks "am I the leader?".

## Runtime Behavior

- Scheduler startup happens immediately after `LifecycleHook.STARTUP`.
- Jobs are registered once during bootstrap and started with `node-cron`.
- Each job has a reentrancy guard, so the same job is not executed in parallel.
  A timed-out attempt releases the guard, so a hung job cannot wedge later
  triggers.
- `leaderOnly` jobs consult the configured `scheduler.lockProvider`
  (see "Lock / Leader Contract" above). The standard `createServer()`/CLI
  bootstrap without a `lockProvider` performs no leader check; cluster leader
  selection is handled one level up (non-leader workers do not start the
  attached scheduler at all).
- Scheduler shutdown cancels all registered tasks before service shutdown.

Cluster interaction:

- `cluster.enabled: true` supports only `scheduler.mode: "attached"`.
- the leader worker runs attached jobs
- non-leader workers emit `expresto-server.scheduler.disabled` with
  `reason: "cluster_worker_non_leader"`
- runtimes created outside the clustered CLI bootstrap emit
  `reason: "cluster_bootstrap_required"` instead of starting jobs without clear
  ownership
- `scheduler.mode: "standalone"` together with `cluster.enabled: true` and
  `scheduler.enabled: true` aborts startup with a plain cluster-validation
  error, before the EventBus exists — no event is emitted for this case.

Standalone note:

- In the direct CLI path, standalone mode prevents the HTTP server from calling
  `listen()`.
- `createServer()` still assembles and returns the runtime object either way.

## Events

Lifecycle events:

| Event                                       | Meaning                                       |
| ------------------------------------------- | --------------------------------------------- |
| `expresto-server.scheduler.disabled`        | Scheduler was intentionally not started       |
| `expresto-server.scheduler.starting`        | Scheduler bootstrap began                     |
| `expresto-server.scheduler.started`         | Scheduler finished registration               |
| `expresto-server.scheduler.startup_error`   | Scheduler bootstrap failed                    |
| `expresto-server.scheduler.stopping`        | Scheduler shutdown began                      |
| `expresto-server.scheduler.stopped`         | Scheduler shutdown completed                  |

Lifecycle `reason` values currently include:

- `config_disabled`
- `cluster_bootstrap_required`
- `cluster_worker_non_leader`
- `initialization_failed`
- `lock_provider_unresolved`

(`standalone_with_cluster` exists as a legacy reason value but is unreachable
through the standard bootstrap, because cluster validation rejects the
combination before the scheduler runs.)

Execution events:

| Event                                       | Meaning                                       |
| ------------------------------------------- | --------------------------------------------- |
| `expresto-server.scheduler.job.start`       | An attempt started (`attempt`, `maxAttempts`) |
| `expresto-server.scheduler.job.success`     | A run finished successfully (`attempt`, `attempts`) |
| `expresto-server.scheduler.job.timeout`     | An attempt exceeded its `timeout`             |
| `expresto-server.scheduler.job.retry`       | A failed attempt is retried after `delayMs`   |
| `expresto-server.scheduler.job.error`       | A run failed; `exhausted` marks retry exhaustion |
| `expresto-server.scheduler.job.skipped`     | A cron job was skipped (`running` / `not_leader` / `provider_error`) |
| `expresto-server.scheduler.timeout.start`   | A timeout task started                        |
| `expresto-server.scheduler.timeout.success` | A timeout task finished successfully          |
| `expresto-server.scheduler.timeout.error`   | A timeout task failed                         |

## Logging

- Scheduler startup and shutdown are logged through `logger.app`
- Each job can use the same logger through `ctx.logger`
- EventBus integration is optional; without an EventBus, jobs still run

_Last updated: 2026-12-23_
