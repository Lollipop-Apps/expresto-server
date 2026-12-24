import { afterEach, describe, expect, it, vi } from 'vitest';
import { startScheduler } from '../../src/lib/scheduler/runtime';
import { ServiceRegistry } from '../../src/lib/services/service-registry';
import type { SchedulerLockProvider, SchedulerModule } from '../../src/lib/scheduler/types';
import { stubCronSchedule, type ScheduledCallback } from '../helpers/cron-mock';

// node-cron >= 4.6 ist echtes ESM mit eingefrorenem Namespace; spyOn schlaegt
// dort fehl, daher Modul-Mock (siehe tests/helpers/cron-mock.ts).
const { cronSchedule } = vi.hoisted(() => ({ cronSchedule: vi.fn() }));
vi.mock('node-cron', () => ({
  __esModule: true,
  default: { schedule: cronSchedule },
  schedule: cronSchedule,
}));

function createCtx(schedulerConfig: Record<string, unknown>) {
  const emit = vi.fn();
  const services = new ServiceRegistry({ emit });
  const ctx = {
    config: {
      cluster: { enabled: false },
      scheduler: { enabled: true, mode: 'attached', ...schedulerConfig },
    },
    logger: {
      app: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
      },
    },
    eventBus: { emit },
    services,
  } as any;

  return { ctx, emit, services };
}

function installCronMock(callbacks: ScheduledCallback[]) {
  stubCronSchedule(cronSchedule, callbacks);
}

function eventsOf(emit: ReturnType<typeof vi.fn>, eventName: string): any[] {
  return emit.mock.calls.filter(([event]) => event === eventName).map(([, payload]) => payload);
}

const leaderJobCfg = {
  solo: {
    enabled: true,
    cron: '* * * * *',
    module: 'solo-job',
    leaderOnly: true,
  },
};

afterEach(() => {
  cronSchedule.mockReset();
  vi.restoreAllMocks();
  delete process.env.FIXTURE_LEADER;
});

describe('scheduler lock provider contract', () => {
  it('resolves a provider from the ServiceRegistry and skips leaderOnly jobs when not leader', async () => {
    const callbacks: ScheduledCallback[] = [];
    installCronMock(callbacks);
    const { ctx, emit, services } = createCtx({
      lockProvider: 'app-lock',
      jobs: leaderJobCfg,
    });

    const isLeader = vi.fn(() => false);
    services.set('app-lock', { id: 'app-lock', isLeader } satisfies SchedulerLockProvider);
    const run = vi.fn(async () => undefined);
    services.set('solo-job', { id: 'solo', run } satisfies SchedulerModule);

    await startScheduler(ctx);
    await callbacks[0]!();

    expect(isLeader).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(eventsOf(emit, 'expresto-server.scheduler.job.skipped')).toEqual([
      expect.objectContaining({ job: 'solo', reason: 'not_leader' }),
    ]);
  });

  it('executes leaderOnly jobs while the provider reports leadership', async () => {
    const callbacks: ScheduledCallback[] = [];
    installCronMock(callbacks);
    const { ctx, emit, services } = createCtx({
      lockProvider: 'app-lock',
      jobs: leaderJobCfg,
    });

    services.set('app-lock', { isLeader: async () => true });
    const run = vi.fn(async () => undefined);
    services.set('solo-job', { id: 'solo', run } satisfies SchedulerModule);

    await startScheduler(ctx);
    await callbacks[0]!();

    expect(run).toHaveBeenCalledTimes(1);
    expect(eventsOf(emit, 'expresto-server.scheduler.job.success')).toEqual([
      expect.objectContaining({ job: 'solo', attempt: 1 }),
    ]);
  });

  it('resolves a provider through the module-path branch of the contract', async () => {
    const callbacks: ScheduledCallback[] = [];
    installCronMock(callbacks);
    const { ctx, emit, services } = createCtx({
      lockProvider: './tests/fixtures/leader-lock.provider.ts',
      jobs: leaderJobCfg,
    });
    const run = vi.fn(async () => undefined);
    services.set('solo-job', { id: 'solo', run } satisfies SchedulerModule);

    await startScheduler(ctx);
    expect(ctx.logger.app.info).toHaveBeenCalledWith(
      '[Scheduler] lock provider "fixture-lock" resolved for leaderOnly jobs'
    );

    process.env.FIXTURE_LEADER = '0';
    await callbacks[0]!();
    expect(run).not.toHaveBeenCalled();

    process.env.FIXTURE_LEADER = '1';
    await callbacks[0]!();
    expect(run).toHaveBeenCalledTimes(1);
    expect(eventsOf(emit, 'expresto-server.scheduler.job.skipped')).toHaveLength(1);
  });

  it('fails startup with startup_error when the provider cannot be resolved', async () => {
    const { ctx, emit } = createCtx({
      lockProvider: 'missing-lock',
      jobs: {},
    });

    await expect(startScheduler(ctx)).rejects.toThrow();
    expect(ctx.services.has('scheduler')).toBe(false);
    expect(eventsOf(emit, 'expresto-server.scheduler.startup_error')).toEqual([
      expect.objectContaining({
        source: 'scheduler-runtime',
        reason: 'lock_provider_unresolved',
        lockProvider: 'missing-lock',
      }),
    ]);
  });

  it('rejects a registered service that does not implement the contract', async () => {
    const { ctx, emit, services } = createCtx({
      lockProvider: 'app-lock',
      jobs: {},
    });
    services.set('app-lock', { id: 'app-lock' });

    await expect(startScheduler(ctx)).rejects.toThrow(
      '[Scheduler] lockProvider service "app-lock" does not implement the SchedulerLockProvider contract'
    );
    expect(eventsOf(emit, 'expresto-server.scheduler.startup_error')).toEqual([
      expect.objectContaining({ reason: 'lock_provider_unresolved' }),
    ]);
  });

  it('treats a provider that throws at runtime as provider_error and keeps the scheduler alive', async () => {
    const callbacks: ScheduledCallback[] = [];
    installCronMock(callbacks);
    const { ctx, emit, services } = createCtx({
      lockProvider: 'app-lock',
      jobs: leaderJobCfg,
    });

    // Trigger 1: synchronous throw. Trigger 2: async rejection. Trigger 3: healthy.
    let calls = 0;
    const isLeader = vi.fn(() => {
      calls++;
      if (calls === 1) throw new Error('redis connection lost');
      if (calls === 2) return Promise.reject(new Error('quorum lost'));
      return true;
    });
    services.set('app-lock', { id: 'app-lock', isLeader } satisfies SchedulerLockProvider);
    const run = vi.fn(async () => undefined);
    services.set('solo-job', { id: 'solo', run } satisfies SchedulerModule);

    await startScheduler(ctx);

    // The cron callback must resolve, not reject: node-cron would otherwise
    // swallow the rejection and every scheduler visibility would be lost.
    await expect(callbacks[0]!()).resolves.toBeUndefined();
    expect(run).not.toHaveBeenCalled();

    await expect(callbacks[0]!()).resolves.toBeUndefined();
    expect(run).not.toHaveBeenCalled();

    const skipped = eventsOf(emit, 'expresto-server.scheduler.job.skipped');
    expect(skipped).toHaveLength(2);
    expect(skipped[0]).toEqual(
      expect.objectContaining({
        job: 'solo',
        reason: 'provider_error',
        error: expect.objectContaining({ message: 'redis connection lost' }),
      })
    );
    expect(skipped[1]).toEqual(
      expect.objectContaining({
        job: 'solo',
        reason: 'provider_error',
        error: expect.objectContaining({ message: 'quorum lost' }),
      })
    );

    // Scheduler stays alive and the guard stayed free: a later trigger runs.
    await callbacks[0]!();
    expect(run).toHaveBeenCalledTimes(1);
    expect(eventsOf(emit, 'expresto-server.scheduler.job.success')).toEqual([
      expect.objectContaining({ job: 'solo', attempt: 1 }),
    ]);
  });
});
