// EXPSTO-HTC regression: ops.healthContributorTimeoutMs must cap the
// lifecycle service path (healthAll) exactly like the contributor path.
// Budgets are configured in single-digit ms so the whole suite runs fast.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Application } from 'express';
import request from 'supertest';
import { createServer } from '../../src/index';

const HANGING_DETAIL = /service 'hanging' health\(\) timed out after 50ms/;

function baseConfig() {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'expsto-htc-'));
  return {
    port: 0,
    host: '127.0.0.1' as const,
    contextRoot: '/api',
    controllersPath: 'tests/controllers',
    log: {
      access: path.join(logDir, 'access.log'),
      application: path.join(logDir, 'application.log'),
      level: 'ERROR' as const,
      traceRequests: false,
    },
    cors: { enabled: false, options: {} },
    helmet: { enabled: false, options: {} },
    rateLimit: { enabled: false, options: {} },
    metrics: { enabled: true, endpoint: '/__metrics' },
    telemetry: { enabled: false },
    auth: { jwt: { enabled: false }, basic: { enabled: false } },
    ops: { healthContributorTimeoutMs: 50 },
  };
}

describe('Ops: /__health timeout cap on the service path (EXPSTO-HTC)', () => {
  let app: Application;

  beforeAll(async () => {
    const runtime = await createServer(baseConfig());
    app = runtime.app;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const services = app.locals.services as any;
    services.register('hanging', {
      shutdown: async () => {},
      health: () => new Promise(() => undefined), // never settles
    });
    services.register('healthy', {
      shutdown: async () => {},
      health: () => ({ ok: true, detail: 'fine' }),
    });
    services.addHealthContributor('probe', () => ({ ok: true, detail: 'depth 0' }));
  });

  it('answers with 503 and a timeout detail instead of hanging', async () => {
    const started = Date.now();
    const res = await request(app).get('/api/__health');
    const elapsedMs = Date.now() - started;

    expect(res.status).toBe(503);
    expect(res.body.status).toBe('unhealthy');
    expect(res.body.readiness.failedDependencies).toContain('hanging');
    expect(res.body.dependencies.hanging).toEqual({
      ok: false,
      source: 'service',
      status: 'starting',
      checked: true,
      detail: expect.stringMatching(HANGING_DETAIL),
    });
    // Fail-closed per contribution: the other service and the contributor
    // are evaluated and reported normally.
    expect(res.body.dependencies.healthy).toEqual({
      ok: true,
      source: 'service',
      status: 'starting',
      checked: true,
      detail: 'fine',
    });
    expect(res.body.dependencies.probe).toEqual({
      ok: true,
      source: 'contributor',
      detail: 'depth 0',
    });
    // The 50ms budget bounds the hanging probe; no route-level hang.
    expect(elapsedMs).toBeLessThan(5000);
  }, 15000);

  it('caps /__services health the same way', async () => {
    const res = await request(app).get('/api/__services');
    expect(res.status).toBe(200);
    const hanging = res.body.services.find(
      (entry: { name: string }) => entry.name === 'hanging'
    );
    expect(hanging.health).toEqual({
      ok: false,
      checked: true,
      status: 'starting',
      detail: expect.stringMatching(HANGING_DETAIL),
    });
  }, 15000);
});
