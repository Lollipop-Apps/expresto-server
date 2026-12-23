import request from 'supertest';
import express, { type Express } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ServiceRegistry } from '../../src/lib/services/service-registry';

/**
 * Ops surface tests for the P6 endpoints: /__health dependency status
 * (liveness/readiness), /__services registry inventory, and the redaction
 * guarantee that service instance fields never reach the response.
 */
async function createApp(registry: ServiceRegistry): Promise<Express> {
  const { opsController } = await import('../../src/core/ops/ops-controller.js');
  const app = express();
  app.locals.services = registry;
  app.use('/api', opsController);
  return app;
}

describe('Ops: /__health dependency status', () => {
  let registry: ServiceRegistry;
  let app: Express;
  let dbHealthy: boolean;

  beforeEach(async () => {
    dbHealthy = true;
    registry = new ServiceRegistry();
    // Instance carries a secret-like field that must never be serialized.
    registry.register(
      'db',
      {
        password: 'hunter2',
        health: () =>
          dbHealthy ? { ok: true, detail: 'ping 2ms' } : (() => { throw new Error('db down'); })(),
      },
      { dependsOn: [] }
    );
    registry.setStatus('db', 'ready');
    registry.set('routes', [{ path: '/api/x' }]);
    registry.addHealthContributor('search-index', () => ({ ok: true, detail: '42 docs' }));
    app = await createApp(registry);
  });

  it('reports green readiness with per-dependency status while all are ok', async () => {
    const res = await request(app).get('/api/__health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.liveness).toEqual({ alive: true });
    expect(res.body.readiness).toEqual({ ready: true, failedDependencies: [] });

    expect(res.body.dependencies.db).toEqual({
      ok: true,
      source: 'service',
      status: 'ready',
      checked: true,
      detail: 'ping 2ms',
    });
    expect(res.body.dependencies['search-index']).toEqual({
      ok: true,
      source: 'contributor',
      detail: '42 docs',
    });
  });

  it('goes red (503/unhealthy) when a dependency fails, liveness stays alive', async () => {
    dbHealthy = false;

    const res = await request(app).get('/api/__health');

    expect(res.status).toBe(503);
    expect(res.body.status).toBe('unhealthy');
    expect(res.body.liveness).toEqual({ alive: true });
    expect(res.body.readiness).toEqual({ ready: false, failedDependencies: ['db'] });
    expect(res.body.dependencies.db.ok).toBe(false);
    expect(res.body.dependencies.db.detail).toBe('db down');
  });

  it('never leaks service instance fields into the health output (redaction)', async () => {
    const res = await request(app).get('/api/__health');

    expect(res.text).not.toContain('hunter2');
    expect(res.text).not.toContain('password');
  });

  it('keeps answering when a contributor hangs past its timeout (ADR-017)', async () => {
    // A contributor that never settles must not block the health answer:
    // the timeout rates it failed and readiness/liveness stay decidable.
    registry.addHealthContributor('hangs', () => new Promise(() => undefined), {
      timeoutMs: 25,
    });

    const res = await request(app).get('/api/__health');

    expect(res.status).toBe(503);
    expect(res.body.status).toBe('unhealthy');
    expect(res.body.liveness).toEqual({ alive: true });
    expect(res.body.readiness.failedDependencies).toContain('hangs');
    expect(res.body.dependencies.hangs).toEqual({
      ok: false,
      source: 'contributor',
      detail: "health contributor 'hangs' timed out after 25ms",
    });
    // The healthy contributor is still evaluated normally.
    expect(res.body.dependencies['search-index'].ok).toBe(true);
  });

  it('emits ops.health_read with the dependency outcome', async () => {
    const emit = vi.fn();
    app.locals.eventBus = { emit };
    dbHealthy = false;

    await request(app).get('/api/__health');

    expect(emit).toHaveBeenCalledWith(
      'expresto-server.ops.health_read',
      expect.objectContaining({
        source: 'ops-controller',
        endpoint: '/__health',
        status: 'unhealthy',
        failedDependencies: ['db'],
      })
    );
  });
});

describe('Ops: /__services endpoint', () => {
  let registry: ServiceRegistry;
  let app: Express;

  beforeEach(async () => {
    registry = new ServiceRegistry();
    registry.register(
      'cache',
      { secret: 's3cr3t-dont-serialize', health: () => true },
      { dependsOn: [] }
    );
    registry.setStatus('cache', 'ready');
    registry.register('store', { shutdown: async () => {} }, { dependsOn: ['cache'] });
    registry.set('routes', [{ path: '/api/tasks' }]);
    app = await createApp(registry);
  });

  it('lists lifecycle services with status, dependsOn and health', async () => {
    const res = await request(app).get('/api/__services');

    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.services.map((s: { name: string }) => [s.name, s]));

    expect(byName.cache).toEqual({
      name: 'cache',
      kind: 'lifecycle',
      status: 'ready',
      dependsOn: [],
      health: {
        ok: true,
        checked: true,
        status: 'ready',
      },
    });
    expect(byName.store.kind).toBe('lifecycle');
    expect(byName.store.status).toBe('starting');
    expect(byName.store.dependsOn).toEqual(['cache']);
    // no health() method -> derived report
    expect(byName.store.health.checked).toBe(false);
    expect(byName.store.health.ok).toBe(true);
  });

  it('lists plain set() entries by name only', async () => {
    const res = await request(app).get('/api/__services');
    const routes = res.body.services.find((s: { name: string }) => s.name === 'routes');

    expect(routes).toEqual({ name: 'routes', kind: 'plain' });
  });

  it('never serializes service instances (redaction)', async () => {
    const res = await request(app).get('/api/__services');

    expect(res.text).not.toContain('s3cr3t-dont-serialize');
    expect(res.text).not.toContain('/api/tasks');
  });

  it('emits ops.services_read with the entry count', async () => {
    const emit = vi.fn();
    app.locals.eventBus = { emit };

    const res = await request(app).get('/api/__services');

    expect(emit).toHaveBeenCalledWith(
      'expresto-server.ops.services_read',
      expect.objectContaining({
        source: 'ops-controller',
        endpoint: '/__services',
        count: res.body.services.length,
      })
    );
  });

  it('degrades gracefully for registries without lifecycle methods', async () => {
    const app = express();
    app.locals.services = { getAll: () => ({ legacy: { value: 1 } }) };
    const { opsController } = await import('../../src/core/ops/ops-controller.js');
    app.use('/api', opsController);

    const services = await request(app).get('/api/__services');
    expect(services.status).toBe(200);
    expect(services.body.services).toEqual([{ name: 'legacy', kind: 'plain' }]);

    const health = await request(app).get('/api/__health');
    expect(health.status).toBe(200);
    expect(health.body.dependencies).toEqual({});
  });
});
