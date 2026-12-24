import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SchedulerService,
  computeBackoffDelay,
} from '../../src/lib/scheduler/scheduler-service';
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

function eventsOf(emit: ReturnType<typeof vi.fn>, eventName: string): any[] {
  return emit.mock.calls.filter(([event]) => event === eventName).map(([, payload]) => payload);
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

async function setupJob(
  jobCfg: Record<string, unknown>,
  module: SchedulerModule,
  emit = vi.fn(),
  opts?: { leaderCheck?: () => boolean | Promise<boolean> }
) {
  const callbacks: ScheduledCallback[] = [];
  installCronMock(callbacks);
  const ctx = createCtx(emit);
  const scheduler = new SchedulerService(
    {
      enabled: true,
      jobs: { demo: { enabled: true, cron: '* * * * *', module: 'demo', ...jobCfg } },
    } as any,
    ctx,
    opts
  );
  await scheduler.init(async () => module);
  return { scheduler, ctx, emit, callbacks };
}

afterEach(() => {
  cronSchedule.mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('computeBackoffDelay', () => {
  it('defaults to fixed mode with zero base', () => {
    expect(computeBackoffDelay(undefined, 1)).toBe(0);
    expect(computeBackoffDelay({ baseMs: 150 }, 3)).toBe(150);
    expect(computeBackoffDelay({ mode: 'fixed', baseMs: 150 }, 3)).toBe(150);
  });

  it('doubles per attempt in exponential mode and honors maxMs', () => {
    expect(computeBackoffDelay({ mode: 'exponential', baseMs: 100 }, 1)).toBe(100);
    expect(computeBackoffDelay({ mode: 'exponential', baseMs: 100 }, 3)).toBe(400);
    expect(computeBackoffDelay({ mode: 'exponential', baseMs: 100, maxMs: 250 }, 3)).toBe(250);
  });
});

describe('SchedulerService timeout', () => {
  it('aborts a hanging attempt at the timeout, emits timeout + error, and unblocks later triggers', async () => {
    vi.useFakeTimers();
    let release: (() => void) | undefined;
    const run = vi.fn(
      () =>
        new Promise<void>(resolve => {
          release = resolve;
        })
    );
    const { emit, callbacks } = await setupJob({ timeout: 500 }, { id: 'demo', run });

    const first = callbacks[0]!();
    await vi.advanceTimersByTimeAsync(499);
    expect(eventsOf(emit, 'expresto-server.scheduler.job.timeout')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await first;

    expectEvent(emit, 'expresto-server.scheduler.job.timeout', {
      source: 'scheduler-service',
      job: 'demo',
      attempt: 1,
      maxAttempts: 1,
      timeoutMs: 500,
    });
    expectEvent(emit, 'expresto-server.scheduler.job.error', {
      source: 'scheduler-service',
      job: 'demo',
      cause: 'timeout',
      exhausted: false,
      attempts: 1,
    });

    // The reentrancy guard is released even though the original promise still hangs.
    release?.();
    run.mockImplementationOnce(async () => undefined);
    await callbacks[0]!();

    const starts = eventsOf(emit, 'expresto-server.scheduler.job.start');
    expect(starts).toHaveLength(2);
    expect(eventsOf(emit, 'expresto-server.scheduler.job.success')).toHaveLength(1);
  });
});

describe('SchedulerService retry + backoff', () => {
  it('retries until exhaustion with fixed backoff and marks the final error as exhausted', async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => {
      throw new Error('boom');
    });
    const { emit, callbacks } = await setupJob(
      { retry: 2, backoff: { mode: 'fixed', baseMs: 100 } },
      { id: 'demo', run }
    );

    const first = callbacks[0]!();
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(100);
    await first;
    expect(run).toHaveBeenCalledTimes(3);

    const starts = eventsOf(emit, 'expresto-server.scheduler.job.start');
    expect(starts.map(p => [p.attempt, p.maxAttempts])).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);

    const retries = eventsOf(emit, 'expresto-server.scheduler.job.retry');
    expect(retries).toHaveLength(2);
    expect(retries.map(p => [p.attempt, p.nextAttempt, p.delayMs, p.cause])).toEqual([
      [1, 2, 100, 'error'],
      [2, 3, 100, 'error'],
    ]);

    const errors = eventsOf(emit, 'expresto-server.scheduler.job.error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toEqual(
      expect.objectContaining({
        job: 'demo',
        attempts: 3,
        maxAttempts: 3,
        exhausted: true,
        cause: 'error',
        error: expect.objectContaining({ message: 'boom' }),
      })
    );
  });

  it('applies exponential delays with the maxMs cap', async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => {
      throw new Error('boom');
    });
    const { emit, callbacks } = await setupJob(
      { retry: 3, backoff: { mode: 'exponential', baseMs: 100, maxMs: 250 } },
      { id: 'demo', run }
    );

    const first = callbacks[0]!();
    await vi.advanceTimersByTimeAsync(10_000);
    await first;

    const retries = eventsOf(emit, 'expresto-server.scheduler.job.retry');
    expect(retries.map(p => p.delayMs)).toEqual([100, 200, 250]);
    expect(run).toHaveBeenCalledTimes(4);
  });

  it('succeeds mid-retry and reports the winning attempt', async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error('flaky'))
      .mockResolvedValueOnce(undefined);
    const { emit, callbacks } = await setupJob({ retry: 2 }, { id: 'demo', run });

    await callbacks[0]!();

    const retries = eventsOf(emit, 'expresto-server.scheduler.job.retry');
    expect(retries).toHaveLength(1);
    expect(retries[0]).toEqual(
      expect.objectContaining({ attempt: 1, nextAttempt: 2, delayMs: 0, cause: 'error' })
    );
    expectEvent(emit, 'expresto-server.scheduler.job.success', {
      job: 'demo',
      attempt: 2,
      attempts: 2,
      maxAttempts: 3,
    });
    expect(eventsOf(emit, 'expresto-server.scheduler.job.error')).toHaveLength(0);
  });

  it('treats a timeout as a retryable failure and reports exhaustion per timeout', async () => {
    vi.useFakeTimers();
    const run = vi.fn(() => new Promise<void>(() => undefined));
    const { emit, callbacks } = await setupJob({ timeout: 200, retry: 1 }, { id: 'demo', run });

    const first = callbacks[0]!();
    await vi.advanceTimersByTimeAsync(200);
    expect(run).toHaveBeenCalledTimes(2); // second attempt started immediately (delay 0)
    await vi.advanceTimersByTimeAsync(200);
    await first;

    const timeouts = eventsOf(emit, 'expresto-server.scheduler.job.timeout');
    expect(timeouts.map(p => p.attempt)).toEqual([1, 2]);
    const retries = eventsOf(emit, 'expresto-server.scheduler.job.retry');
    expect(retries).toHaveLength(1);
    expect(retries[0]).toEqual(expect.objectContaining({ attempt: 1, cause: 'timeout' }));
    const errors = eventsOf(emit, 'expresto-server.scheduler.job.error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toEqual(
      expect.objectContaining({ exhausted: true, cause: 'timeout', attempts: 2 })
    );
  });
});

describe('SchedulerService leaderOnly with a leader check', () => {
  it('runs the job when the leader check resolves true', async () => {
    const run = vi.fn(async () => undefined);
    const { emit, callbacks } = await setupJob(
      { leaderOnly: true },
      { id: 'demo', run },
      vi.fn(),
      { leaderCheck: async () => true }
    );

    await callbacks[0]!();

    expect(run).toHaveBeenCalledTimes(1);
    expectEvent(emit, 'expresto-server.scheduler.job.success', { job: 'demo', attempt: 1 });
    expect(eventsOf(emit, 'expresto-server.scheduler.job.skipped')).toHaveLength(0);
  });
});
