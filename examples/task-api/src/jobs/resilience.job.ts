import type { HookContext, SchedulerModule } from 'expresto-server';

/**
 * Demonstrates the scheduler reliability surface (docs/scheduler.md →
 * "Reliability"): the config entry for this job sets `timeout`, `retry`
 * and `backoff`. The first invocation fails on purpose so the scheduler
 * retries it; every later invocation succeeds, so the job recovers within
 * the same trigger run and the events show the retry path.
 */
let invocations = 0;

const resilienceJob: SchedulerModule = {
  id: 'resilience',
  async run(ctx: HookContext, options?: Record<string, unknown>): Promise<void> {
    invocations++;
    const failFirst = Number(options?.failFirst ?? 1);
    if (invocations <= failFirst) {
      throw new Error(
        `[resilience-job] synthetic failure #${invocations} — the scheduler retry should recover this run`
      );
    }
    ctx.logger.app.info(`[resilience-job] synthetic work ok on invocation ${invocations}`);
  },
};

// `export =` — CommonJS job modules must not use `export default` (AGENTS.md).
export = resilienceJob;
