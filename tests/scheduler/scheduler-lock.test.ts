import * as cron from 'node-cron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startScheduler } from '../../src/lib/scheduler/runtime';
import { ServiceRegistry } from '../../src/lib/services/service-registry';
import type { SchedulerLockProvider, SchedulerModule } from '../../src/lib/scheduler/types';

type ScheduledCallback = () => void | Promise<void>;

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
  vi.spyOn(cron, 'schedule').mockImplementation(((_expression, cb) => {
    callbacks.push(cb as ScheduledCallback);
    return {
      start: vi.fn(),
      stop: vi.fn(),
      destroy: vi.fn(),
      getStatus: vi.fn(() => 'scheduled'),
      now: vi.fn(),
      addCallback: vi.fn(),
    } as any;
  }) as typeof cron.schedule);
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
});
