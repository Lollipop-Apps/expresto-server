import {
  type ControllerDefinition,
  type ExprestoPlugin,
  type ExtRequest,
  type ExtResponse,
} from 'expresto-server';

interface SchedulerEventRecord {
  at: string;
  event: string;
  job?: unknown;
  attempt?: unknown;
  nextAttempt?: unknown;
  maxAttempts?: unknown;
  delayMs?: unknown;
  cause?: unknown;
  reason?: unknown;
}

/**
 * Example plugin (docs/plugin-system.md, docs/scheduler.md): makes the
 * scheduler reliability event stream observable over HTTP so the smoke
 * script can assert the live retry path, not just the config surface.
 *
 * - subscribes to the scheduler job lifecycle events on the EventBus
 *   (`job.start` / `.retry` / `.success` / `.error` / `.timeout` /
 *   `.skipped`) and keeps a bounded in-memory ring buffer
 * - exposes the buffer through a JWT-protected controller at
 *   GET /api/scheduler/events
 * - the `resilience` job runs on a seconds-granularity cron so the first
 *   trigger (and therefore the synthetic `job.retry`) is observable within
 *   seconds of server start
 */
const trackedEvents = [
  'expresto-server.scheduler.job.start',
  'expresto-server.scheduler.job.retry',
  'expresto-server.scheduler.job.success',
  'expresto-server.scheduler.job.error',
  'expresto-server.scheduler.job.timeout',
  'expresto-server.scheduler.job.skipped',
] as const;

const schedulerObserverPlugin: ExprestoPlugin = ctx => {
  const maxEntries = Number(ctx.options.maxEntries ?? 100);
  const events: SchedulerEventRecord[] = [];
  const unsubscribers: Array<() => void> = [];

  for (const event of trackedEvents) {
    const unsubscribe = ctx.eventBus.on(event, payload => {
      const p = payload as Record<string, unknown>;
      events.push({
        at: String(p.ts ?? new Date().toISOString()),
        event,
        job: p.job,
        attempt: p.attempt,
        nextAttempt: p.nextAttempt,
        maxAttempts: p.maxAttempts,
        delayMs: p.delayMs,
        cause: p.cause,
        reason: p.reason,
      });
      if (events.length > maxEntries) {
        events.shift();
      }
    });
    unsubscribers.push(unsubscribe);
  }

  const schedulerController: ControllerDefinition = {
    route: '/scheduler',
    handlers: [
      {
        method: 'get',
        path: '/events',
        secure: 'jwt',
        handler: (_req: ExtRequest, res: ExtResponse) => {
          res.json({ maxEntries, events });
        },
      },
    ],
  };
  ctx.registerController(schedulerController);

  ctx.logger.app.info(
    `[scheduler-observer] recording up to ${maxEntries} scheduler job events under /api/scheduler/events`
  );

  return () => {
    for (const off of unsubscribers) off();
    events.length = 0;
  };
};

// `export =` compiles to `module.exports = plugin` (AGENTS.md export rule).
export = schedulerObserverPlugin;
