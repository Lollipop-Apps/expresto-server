import * as cron from 'node-cron';
import type { ScheduledTask } from 'node-cron';
import {
  SchedulerConfig,
  SchedulerJobBackoffConfig,
  SchedulerJobConfig,
  SchedulerModule,
  HookContext,
} from './types';
import { createEventPayload, type StableEventBus } from '../events';

type Scheduled = {
  readonly name: string;
  readonly task: ScheduledTask;
  running: boolean; // Reentrancy-Guard
  readonly module: SchedulerModule;
  readonly cfg: SchedulerJobConfig;
};

type EventBusLike = {
  emit: StableEventBus['emit'];
};

/** Markiert eine Versuchsausführung, die durch das konfigurierte Job-Timeout beendet wurde. */
class JobTimeoutError extends Error {
  constructor(job: string, timeoutMs: number) {
    super(`[Scheduler] job "${job}" exceeded timeout of ${timeoutMs}ms`);
    this.name = 'SchedulerJobTimeout';
  }
}

function getEventBus(ctx: HookContext): EventBusLike | undefined {
  // HookContext may or may not expose an EventBus depending on the bootstrap wiring.
  // We keep this optional to avoid breaking standalone scheduler usage.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (ctx as any).eventBus as EventBusLike | undefined;
}

function serializeError(err: unknown): { name?: string; message: string; stack?: string } {
  if (err instanceof Error) {
    return { name: err.name, message: err.message, stack: err.stack };
  }
  return { message: String(err) };
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Berechnet die Retry-Verzögerung nach fehlgeschlagenem Versuch `attempt` (1-basiert). */
export function computeBackoffDelay(
  backoff: SchedulerJobBackoffConfig | undefined,
  attempt: number
): number {
  const base = backoff?.baseMs ?? 0;
  const mode = backoff?.mode ?? 'fixed';
  let delay = mode === 'exponential' ? base * 2 ** (attempt - 1) : base;
  if (backoff?.maxMs !== undefined) {
    delay = Math.min(delay, backoff.maxMs);
  }
  return delay;
}

export class SchedulerService {
  private readonly tasks = new Map<string, Scheduled>();
  private readonly tz?: string;
  private readonly leaderCheck?: () => Promise<boolean> | boolean; // optional external leader election

  constructor(
    private readonly cfg: SchedulerConfig,
    private readonly ctx: HookContext,
    opts?: { leaderCheck?: () => Promise<boolean> | boolean }
  ) {
    this.tz = this.cfg.timezone;
    this.leaderCheck = opts?.leaderCheck;
  }

  private emit(event: string, context?: Record<string, unknown>): void {
    getEventBus(this.ctx)?.emit(event, createEventPayload('scheduler-service', context));
  }

  /** Lädt Jobs aus der Config und registriert sie */
  async init(register: (name: string, cfg: SchedulerJobConfig) => Promise<SchedulerModule>) {
    if (!this.cfg?.enabled) {
      this.ctx.logger.app.info('[Scheduler] disabled via config');
      return;
    }
    for (const [name, jobCfg] of Object.entries(this.cfg.jobs ?? {})) {
      if (!jobCfg.enabled) {
        this.ctx.logger.app.debug(`[Scheduler] job "${name}" disabled`);
        continue;
      }
      const module = await register(name, jobCfg);
      this.register(name, jobCfg, module);
    }
    this.ctx.logger.app.info(`[Scheduler] initialized (${this.tasks.size} jobs)`);
    this.emit('expresto-server.scheduler.started', {
      mode: this.cfg.mode ?? 'attached',
      jobCount: this.tasks.size,
    });
  }

  /** Registriert eine Cron-Task (mit Reentrancy-Guard, optionaler leaderOnly-Prüfung,
   *  pro Job konfigurierbarem Timeout sowie Retry mit Backoff) */
  register(name: string, cfg: SchedulerJobConfig, mod: SchedulerModule) {
    if (this.tasks.has(name)) {
      throw new Error(`[Scheduler] job "${name}" already registered`);
    }
    const scheduled: Scheduled = {
      name,
      task: cron.schedule(
        cfg.cron,
        async () => {
          await this.runScheduled(scheduled);
        },
        { timezone: cfg.timezone || this.tz }
      ),
      running: false,
      module: mod,
      cfg,
    };
    scheduled.task.start();
    this.tasks.set(name, scheduled);
  }

  /** Ein Trigger-Lauf: Guards prüfen, dann Versuche mit Timeout/Retry ausführen. */
  private async runScheduled(scheduled: Scheduled): Promise<void> {
    const { name, cfg } = scheduled;
    if (scheduled.running) {
      this.ctx.logger.app.warn(`[Scheduler] skip "${name}" — still running`);
      this.emit('expresto-server.scheduler.job.skipped', {
        job: name,
        reason: 'running',
      });
      return;
    }
    // leaderOnly optional prüfen (process-scope; für verteilte Locks LockProvider nutzen)
    if (cfg.leaderOnly && this.leaderCheck) {
      let ok: boolean;
      try {
        ok = await Promise.resolve(this.leaderCheck());
      } catch (err) {
        // Ein werfender Provider ist ein Provider-Bug. node-cron würde die
        // Rejection nur mit seinem eigenen Logger schlucken, jede
        // Scheduler-Sichtbarkeit ginge verloren. Wir behandeln den Wurf wie
        // "not leader" mit eigenem reason; der Scheduler bleibt am Plan und
        // der Reentrancy-Guard bleibt frei (EXPSTO-1N N2, docs/scheduler.md).
        this.ctx.logger.app.error(`[Scheduler] skip "${name}" — leader check threw`, err);
        this.emit('expresto-server.scheduler.job.skipped', {
          job: name,
          reason: 'provider_error',
          error: serializeError(err),
        });
        return;
      }
      if (!ok) {
        this.ctx.logger.app.debug(`[Scheduler] skip "${name}" — not leader`);
        this.emit('expresto-server.scheduler.job.skipped', {
          job: name,
          reason: 'not_leader',
        });
        return;
      }
    }
    scheduled.running = true;
    try {
      await this.executeWithRetry(scheduled);
    } finally {
      scheduled.running = false;
    }
  }

  /**
   * Führt den Job mit maximal 1 + `retry` Versuchen aus. Ein Timeout gilt pro
   * Versuch; der Reentrancy-Guard wird dadurch frei, dass der Versuch nach
   * Ablauf des Timeouts als gescheitert gilt, auch wenn der Job-Promise noch läuft.
   */
  private async executeWithRetry(scheduled: Scheduled): Promise<void> {
    const { name, cfg } = scheduled;
    const maxAttempts = 1 + Math.max(0, cfg.retry ?? 0);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      this.ctx.logger.app.info(`[Scheduler] start "${name}"`);
      this.emit('expresto-server.scheduler.job.start', {
        job: name,
        attempt,
        maxAttempts,
      });
      const started = Date.now();
      try {
        await this.runAttempt(scheduled);
        const dur = Date.now() - started;
        this.ctx.logger.app.info(`[Scheduler] done "${name}" in ${dur}ms`);
        this.emit('expresto-server.scheduler.job.success', {
          job: name,
          durationMs: dur,
          attempt,
          maxAttempts,
          attempts: attempt,
        });
        return;
      } catch (err) {
        const dur = Date.now() - started;
        const cause: 'timeout' | 'error' = err instanceof JobTimeoutError ? 'timeout' : 'error';
        if (cause === 'timeout') {
          this.ctx.logger.app.error(
            `[Scheduler] timeout in "${name}" after ${cfg.timeout}ms (attempt ${attempt}/${maxAttempts})`
          );
          this.emit('expresto-server.scheduler.job.timeout', {
            job: name,
            attempt,
            maxAttempts,
            timeoutMs: cfg.timeout,
            durationMs: dur,
          });
        } else {
          this.ctx.logger.app.error(`[Scheduler] error in "${name}"`, err);
        }

        if (attempt < maxAttempts) {
          const delayMs = computeBackoffDelay(cfg.backoff, attempt);
          this.ctx.logger.app.warn(
            `[Scheduler] retry "${name}" attempt ${attempt + 1}/${maxAttempts} in ${delayMs}ms`
          );
          this.emit('expresto-server.scheduler.job.retry', {
            job: name,
            attempt,
            nextAttempt: attempt + 1,
            maxAttempts,
            delayMs,
            cause,
            error: serializeError(err),
          });
          if (delayMs > 0) {
            await sleep(delayMs);
          }
          continue;
        }

        this.ctx.logger.app.error(
          `[Scheduler] giving up on "${name}" after ${attempt} attempt(s)`
        );
        this.emit('expresto-server.scheduler.job.error', {
          job: name,
          durationMs: dur,
          error: serializeError(err),
          attempt,
          maxAttempts,
          attempts: attempt,
          exhausted: maxAttempts > 1,
          cause,
        });
      }
    }
  }

  /** Ein einzelner Job-Versuch, optional durch `cfg.timeout` begrenzt. */
  private async runAttempt(scheduled: Scheduled): Promise<void> {
    const { name, cfg } = scheduled;
    const running = Promise.resolve().then(() => scheduled.module.run(this.ctx, cfg.options));
    // Nach einem Timeout darf der noch laufende Promise kein unhandled rejection erzeugen.
    running.catch(() => undefined);

    if (!cfg.timeout) {
      await running;
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        running,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new JobTimeoutError(name, cfg.timeout!)), cfg.timeout);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** Einmaliger Delay-Job (ohne Cron) — sinnvoll für kleine Verzögerungen */
  scheduleTimeout(name: string, fn: () => Promise<void> | void, ms: number) {
    if (this.tasks.has(name)) {
      throw new Error(`[Scheduler] timeout "${name}" already exists`);
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      if (cancelled) return;
      const started = Date.now();
      this.ctx.logger.app.info(`[Scheduler] timeout "${name}" start`);
      this.emit('expresto-server.scheduler.timeout.start', { name });
      try {
        await fn();
        this.ctx.logger.app.info(`[Scheduler] timeout "${name}" done in ${Date.now() - started}ms`);
        this.emit('expresto-server.scheduler.timeout.success', {
          name,
          durationMs: Date.now() - started,
        });
      } catch (err) {
        const dur = Date.now() - started;
        this.ctx.logger.app.error(`[Scheduler] timeout "${name}" error`, err);
        this.emit('expresto-server.scheduler.timeout.error', {
          name,
          durationMs: dur,
          error: serializeError(err),
        });
      } finally {
        this.tasks.delete(name);
      }
    }, ms);

    // Dummy ScheduledTask-ähnlicher Eintrag zur Verwaltung
    this.tasks.set(name, {
      name,
      task: {
        start() {
          /* no-op */
        },
        stop() {
          clearTimeout(timer);
        },
        getStatus: () => 'scheduled',
        destroy: () => clearTimeout(timer),
        now: () => {
          /* no-op */
        },
        addCallback: () => {},
      } as ScheduledTask,
      running: false,
      module: {
        id: name,
        run: async () => {
          await Promise.resolve();
        },
      },
      cfg: { enabled: true, cron: '', module: name },
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }

  cancel(name: string) {
    const s = this.tasks.get(name);
    if (!s) return;
    s.task.stop();
    s.task.destroy?.();
    this.tasks.delete(name);
    this.ctx.logger.app.info(`[Scheduler] cancelled "${name}"`);
  }

  cancelAll() {
    const cancelledJobs = this.tasks.size;
    for (const name of this.tasks.keys()) this.cancel(name);
    this.emit('expresto-server.scheduler.stopped', {
      jobCount: cancelledJobs,
    });
  }

  async shutdown(): Promise<void> {
    this.cancelAll();
  }
}
