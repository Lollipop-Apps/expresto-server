import type { Application } from 'express';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import path from 'node:path';
import { createServer } from '../src/index';
import { ControllerLoader } from '../src/lib/controller-loader';
import type { SecurityProvider } from '../src/lib/security/security-provider';

/** Minimal AppLogger stand-in; only the app channel matters for the loader. */
function createStubLogger() {
  const app = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    isDebugEnabled: () => false,
  };
  return { logger: { app, access: app } as never, warn: app.warn };
}

function createStubSecurity(): SecurityProvider {
  return {
    createMiddleware: () => (_req: never, _res: never, next: () => void) => next(),
  } as unknown as SecurityProvider;
}

describe('ControllerLoader and example endpoint', () => {
  let app: Application;

  beforeAll(async () => {
    // Starte Server mit Test-Konfiguration
    const configPath = path.resolve(__dirname, './fixtures/integration-config.json');
    const server = await createServer(configPath);
    app = server.app;
  });

  it('should respond to GET /api/ping/ with pong', async () => {
    const response = await request(app).get('/api/ping/');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ pong: true });
  });
});

describe('ControllerLoader file discovery', () => {
  // EXPSTO-RP2 Randbefund B: `.mjs` used to be skipped silently, so authors
  // debugged "controller never mounts" without a hint. Discovery now warns
  // for JS-module-looking extensions while still mounting only .js/.ts.
  const fixtureDir = path.resolve(__dirname, 'fixtures/ignored-controllers');

  it('warns about ignored .mjs/.cjs candidates and mounts only .js/.ts', async () => {
    const { logger, warn } = createStubLogger();
    const app = express();
    const loader = new ControllerLoader(fixtureDir, logger, createStubSecurity());

    await loader.load(app, '/api');

    const warnings = warn.mock.calls.map(call => String(call[0]));
    expect(warnings.filter(w => w.includes('ignored-module.mjs'))).toHaveLength(1);
    expect(warnings.filter(w => w.includes('ignored-module.cjs'))).toHaveLength(1);
    expect(warnings[0]).toContain("only '.js' and '.ts' files are loaded");
    // Non-module files keep being skipped silently.
    expect(warnings.filter(w => w.includes('notes.json'))).toHaveLength(0);

    // The supported controller mounts; the ignored candidates do not.
    const visible = await request(app).get('/api/discovery-visible/');
    expect(visible.status).toBe(200);
    expect(visible.body).toEqual({ visible: true });
    expect((await request(app).get('/api/never-mounted/')).status).toBe(404);
    expect((await request(app).get('/api/also-never-mounted/')).status).toBe(404);

    expect(loader.getRegisteredRoutes().map(route => route.controller)).toEqual([
      'discovery-visible.js',
    ]);
  });
});
