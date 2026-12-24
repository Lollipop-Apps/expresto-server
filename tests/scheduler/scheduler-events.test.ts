import { describe, expect, it, vi, afterEach } from 'vitest';
import { SchedulerService } from '../../src/lib/scheduler/scheduler-service';
import type { SchedulerModule } from '../../src/lib/scheduler/types';
import { stubCronSchedule, type ScheduledCallback } from '../helpers/cron-mock';

// node-cron >= 4.6 ist echtes ESM mit eingefrorenem Namespace; spyOn schlaegt
// dort fehl, daher Modul-Mock (siehe tests/helpers/cron-mock.ts).
const { cronSchedule } = vi.hoisted(() => ({ cronSchedule: vi.fn() }));
vi.mock('node-cron', () => ({
  __esModule: true,
  default: { schedule: cronSchedule },
  schedule: cronSchedule,
}));

function createCtx(emit = vi.fn()) {
  return {
    config: {},
    logger: {
      app: {
        info: vi.fn(),
        error: vi.fn(),
        warn: vi.fn(),
        debug: vi.fn(),
      },
    },
    services: new Map(),
    eventBus: { emit },
  } as any;
}

function installCronMock(callbacks: ScheduledCallback[]) {
  stubCronSchedule(cronSchedule, callbacks);
}

function expectEvent(
  emit: ReturnType<typeof vi.fn>,
  eventName: string,
  payloadMatcher: Parameters<typeof expect.objectContaining>[0]
) {
  const match = emit.mock.calls.find(([event]) => event === eventName);
  expect(match).toBeDefined();
  expect(match?.[1]).toEqual(expect.objectContaining(payloadMatcher));
}

afterEach(() => {
  cronSchedule.mockReset();
  vi.restoreAllMocks();
});

describe('Scheduler events', () => {
  it('emits expresto-server.scheduler.started and expresto-server.scheduler.stopped', async () => {
    const emit = vi.fn();
    const callbacks: ScheduledCallback[] = [];
    installCronMock(callbacks);

    const ctx = createCtx(emit);
    const scheduler = new SchedulerService(
      {
        enabled: true,
        mode: 'attached',
        jobs: {
          demo: {
            enabled: true,
            cron: '* * * * *',
            module: 'demo',
          },
        },
      },
      ctx
    );

    const register = async (): Promise<SchedulerModule> => ({
      id: 'demo',
      run: async () => {
        await Promise.resolve();
      },
    });

    await scheduler.init(register);
    scheduler.cancelAll();

    expectEvent(emit, 'expresto-server.scheduler.started', {
      ts: expect.any(String),
      source: 'scheduler-service',
      mode: 'attached',
      jobCount: 1,
    });

    expectEvent(emit, 'expresto-server.scheduler.stopped', {
      ts: expect.any(String),
      source: 'scheduler-service',
      jobCount: 1,
    });
  });

  it('emits job start/success for successful runs', async () => {
    const emit = vi.fn();
    const callbacks: ScheduledCallback[] = [];
    installCronMock(callbacks);

    const ctx = createCtx(emit);
    const scheduler = new SchedulerService(
      {
        enabled: true,
        mode: 'attached',
        jobs: {
          cleanup: {
            enabled: true,
            cron: '* * * * *',
            module: 'cleanup',
          },
        },
      },
      ctx
    );

    await scheduler.init(async () => ({
      id: 'cleanup',
      run: async () => {
        await Promise.resolve();
      },
    }));

    await callbacks[0]?.();

    expectEvent(emit, 'expresto-server.scheduler.job.start', {
      ts: expect.any(String),
      source: 'scheduler-service',
      job: 'cleanup',
    });

    expectEvent(emit, 'expresto-server.scheduler.job.success', {
      ts: expect.any(String),
      source: 'scheduler-service',
      job: 'cleanup',
      durationMs: expect.any(Number),
    });
  });

  it('emits job error for failing runs', async () => {
    const emit = vi.fn();
    const callbacks: ScheduledCallback[] = [];
    installCronMock(callbacks);

    const ctx = createCtx(emit);
    const scheduler = new SchedulerService(
      {
        enabled: true,
        mode: 'attached',
        jobs: {
          failing: {
            enabled: true,
            cron: '* * * * *',
            module: 'failing',
          },
        },
      },
      ctx
    );

    await scheduler.init(async () => ({
      id: 'failing',
      run: async () => {
        throw new Error('boom');
      },
    }));

    await callbacks[0]?.();

    expectEvent(emit, 'expresto-server.scheduler.job.start', {
      source: 'scheduler-service',
      job: 'failing',
    });

    expectEvent(emit, 'expresto-server.scheduler.job.error', {
      ts: expect.any(String),
      source: 'scheduler-service',
      job: 'failing',
      durationMs: expect.any(Number),
      error: expect.objectContaining({
        message: 'boom',
      }),
    });
  });
});
