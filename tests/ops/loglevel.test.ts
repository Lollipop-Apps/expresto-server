import request from 'supertest';
import express, { type Express } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Ops /__loglevel endpoint: authenticated (via ops mount policy), GET/PUT,
 * fail-closed when no logger bundle is attached.
 */
type FakeLogger = { level: string | { levelStr?: string } };

/**
 * Mirrors the log4js 6.x shape: the `level` getter returns a Level-like
 * object with `levelStr`, the setter accepts a level name string.
 */
function fakeLogger(level: string): FakeLogger {
  const store = { levelStr: level };
  return {
    get level() {
      return store;
    },
    set level(next: string | { levelStr?: string }) {
      store.levelStr = typeof next === 'string' ? next.toUpperCase() : next?.levelStr;
    },
  };
}

async function createApp(options?: { withLogger?: boolean }): Promise<Express> {
  const { opsController } = await import('../../src/core/ops/ops-controller.js');
  const app = express();
  app.use(express.json());
  if (options?.withLogger !== false) {
    app.locals.logger = { app: fakeLogger('INFO'), access: fakeLogger('INFO') };
  }
  app.use('/api', opsController);
  return app;
}

describe('Ops: /__loglevel endpoint', () => {
  let app: Express;

  beforeEach(async () => {
    app = await createApp();
  });

  it('GET returns the current levels of both categories', async () => {
    const res = await request(app).get('/api/__loglevel');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ application: 'INFO', access: 'INFO' });
  });

  it('PUT changes the level of both categories (case-insensitive)', async () => {
    const res = await request(app).put('/api/__loglevel').send({ level: 'Debug' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ application: 'DEBUG', access: 'DEBUG' });

    const after = await request(app).get('/api/__loglevel');
    expect(after.body).toEqual({ application: 'DEBUG', access: 'DEBUG' });
  });

  it('PUT rejects a missing or unknown level with 400', async () => {
    const missing = await request(app).put('/api/__loglevel').send({});
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('INVALID_LOG_LEVEL');

    const unknown = await request(app).put('/api/__loglevel').send({ level: 'shout' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('INVALID_LOG_LEVEL');
  });

  it('accepts every supported log4js level', async () => {
    for (const level of ['off', 'fatal', 'error', 'warn', 'info', 'debug', 'trace']) {
      const res = await request(app).put('/api/__loglevel').send({ level });
      expect(res.status).toBe(200);
      expect(res.body.application).toBe(level.toUpperCase());
    }
  });

  it('fails closed with 503 when no logger bundle is attached', async () => {
    const bare = await createApp({ withLogger: false });

    const get = await request(bare).get('/api/__loglevel');
    expect(get.status).toBe(503);
    expect(get.body.error.code).toBe('LOGLEVEL_UNAVAILABLE');

    const put = await request(bare).put('/api/__loglevel').send({ level: 'debug' });
    expect(put.status).toBe(503);
    expect(put.body.error.code).toBe('LOGLEVEL_UNAVAILABLE');
  });

  it('emits loglevel_read, loglevel_changed and loglevel_error events', async () => {
    const emit = vi.fn();
    app.locals.eventBus = { emit };

    await request(app).get('/api/__loglevel');
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.ops.loglevel_read',
      expect.objectContaining({ source: 'ops-controller', endpoint: '/__loglevel' })
    );

    await request(app).put('/api/__loglevel').send({ level: 'trace' });
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.ops.loglevel_changed',
      expect.objectContaining({
        source: 'ops-controller',
        from: { application: 'INFO', access: 'INFO' },
        to: { application: 'TRACE', access: 'TRACE' },
      })
    );

    await request(app).put('/api/__loglevel').send({ level: 'nope' });
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.ops.loglevel_error',
      expect.objectContaining({ source: 'ops-controller', requested: 'nope', status: 400 })
    );
  });
});
