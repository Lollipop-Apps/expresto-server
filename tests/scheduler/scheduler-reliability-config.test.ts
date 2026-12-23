import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import middlewareConfigSchema from '../../middleware.config.schema.json';
import { loadConfig } from '../../src/lib/config';

const ajv = new Ajv2020({ allErrors: true });
const validate = ajv.compile(middlewareConfigSchema);

function jobConfig(job: Record<string, unknown>) {
  return {
    port: 3000,
    contextRoot: '/api',
    controllersPath: './dist/controllers',
    log: { access: '/dev/null', application: '/dev/null', level: 'INFO' },
    scheduler: {
      enabled: true,
      jobs: { demo: { enabled: true, cron: '* * * * *', module: './demo.job.js', ...job } },
    },
  };
}

describe('scheduler reliability config schema', () => {
  it('accepts timeout, retry, backoff and lockProvider', () => {
    expect(
      validate({
        port: 3000,
        contextRoot: '/api',
        controllersPath: './dist/controllers',
        log: { access: '/dev/null', application: '/dev/null', level: 'INFO' },
        scheduler: {
          enabled: true,
          lockProvider: 'app-lock',
          jobs: {
            demo: {
              enabled: true,
              cron: '* * * * *',
              module: './demo.job.js',
              timeout: 5000,
              retry: 3,
              backoff: { mode: 'exponential', baseMs: 200, maxMs: 4000 },
            },
          },
        },
      })
    ).toBe(true);
  });

  it('accepts a fixed backoff with implicit mode', () => {
    expect(validate(jobConfig({ retry: 1, backoff: { baseMs: 0 } }))).toBe(true);
  });

  it.each([
    ['zero timeout', { timeout: 0 }],
    ['fractional timeout', { timeout: 1.5 }],
    ['negative retry', { retry: -1 }],
    ['fractional retry', { retry: 1.5 }],
    ['unknown backoff mode', { retry: 1, backoff: { mode: 'linear', baseMs: 100 } }],
    ['backoff without baseMs', { retry: 1, backoff: { mode: 'fixed' } }],
    ['backoff without retry', { backoff: { baseMs: 100 } }],
    ['unknown backoff property', { retry: 1, backoff: { baseMs: 100, jitter: true } }],
    ['negative maxMs', { retry: 1, backoff: { baseMs: 100, maxMs: -1 } }],
  ])('rejects %s', (_label, job) => {
    expect(validate(jobConfig(job as Record<string, unknown>))).toBe(false);
  });

  it('rejects an empty lockProvider', () => {
    expect(
      validate({
        port: 3000,
        contextRoot: '/api',
        controllersPath: './dist/controllers',
        log: { access: '/dev/null', application: '/dev/null', level: 'INFO' },
        scheduler: { enabled: true, lockProvider: '', jobs: {} },
      })
    ).toBe(false);
  });

  it('loads a reliability job through the full config loader', async () => {
    const config = await loadConfig('tests/fixtures/scheduler-reliability-config.json');
    const job = config.scheduler?.jobs.reliable;
    expect(job).toEqual(
      expect.objectContaining({
        timeout: 2000,
        retry: 2,
        backoff: { mode: 'exponential', baseMs: 250, maxMs: 2000 },
      })
    );
    expect(config.scheduler?.lockProvider).toBe('app-lock');
  });
});
