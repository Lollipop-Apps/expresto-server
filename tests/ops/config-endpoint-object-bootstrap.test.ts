import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { loadConfig } from '../../src/lib/config';
import { createServer, initConfig } from '../../src';
import { opsController } from '../../src/core/ops/ops-controller';

/**
 * EXPSTO-F2 regression suite.
 *
 * Vitest gives every test file a fresh module registry, so in THIS file the
 * config singleton (src/lib/config) is never initialized. That is exactly
 * the object-bootstrap shape that answered `GET /__config` with 500
 * "Configuration not initialized. Call initConfig() first." before the fix:
 * createServer() only calls initConfig() for a config file PATH, never for
 * an AppConfig object.
 */
describe('Ops: __config with object bootstrap (no singleton)', () => {
  it('returns 200 when createServer() receives an AppConfig object', async () => {
    // loadConfig() resolves+validates without touching the singleton,
    // mirroring a demo/app that builds its AppConfig in memory.
    const config = await loadConfig('./tests/config/basic.json');
    const server = await createServer(config);

    const res = await request(server.app).get('/api/__config');
    expect(res.status).toBe(200);
    expect(res.type).toMatch(/application\/json/);

    // Body comes from the passed object (app.locals.config), not the singleton.
    expect(res.body).toHaveProperty('contextRoot');
    expect(res.body).toHaveProperty('log');
    expect(res.body.port).toBe(config.port);
  });

  it('redacts secret-like keys on the object bootstrap path', async () => {
    const config = await loadConfig('./tests/config/basic.json');
    (config as { nested?: unknown }).nested = {
      token: 'abc',
      apiKey: 'def',
      deep: [{ key: 'ghi' }],
    };
    const server = await createServer(config);

    const res = await request(server.app).get('/api/__config');
    expect(res.status).toBe(200);
    expect(res.body.nested.token).toBe('***');
    expect(res.body.nested.apiKey).toBe('***');
    expect(res.body.nested.deep[0].key).toBe('***');
  });

  it('still answers 500 when neither app.locals.config nor the singleton exists', async () => {
    // Standalone mount without bootstrap: the singleton fallback must keep
    // its previous error behavior (no silent empty config).
    const app = express();
    app.use('/api', opsController);

    const res = await request(app).get('/api/__config');
    expect(res.status).toBe(500);
    expect(res.body.error).toContain('Could not read config');
  });

  it('exports initConfig from the package root', () => {
    // Object bootstraps can now initialize the singleton explicitly
    // instead of writing a config snapshot to disk (EX5 workaround).
    expect(typeof initConfig).toBe('function');
  });
});
