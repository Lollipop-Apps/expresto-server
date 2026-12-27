import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LifecycleHook, createServer, hookManager } from '../../src';
import type { AppConfig } from '../../src/lib/config';
import { resetServiceStatusState, serviceStatusState } from './fixtures/plugin-state';

function createConfig(overrides: Record<string, unknown> = {}): AppConfig {
  const base: AppConfig = {
    port: 0,
    host: '127.0.0.1',
    contextRoot: '/api',
    controllersPath: 'tests/controllers',
    log: {
      access: './tests/logs/access.log',
      application: './tests/logs/application.log',
      level: 'ERROR',
      traceRequests: false,
    },
    cors: { enabled: false, options: {} },
    helmet: { enabled: false, options: {} },
    rateLimit: { enabled: false, options: {} },
    metrics: { enabled: false, endpoint: '/__metrics' },
    telemetry: { enabled: false },
    auth: { jwt: { enabled: false }, basic: { enabled: false } },
  };

  return {
    ...base,
    ...overrides,
    log: { ...base.log, ...((overrides.log as AppConfig['log']) ?? {}) },
    cors: { ...base.cors, ...((overrides.cors as AppConfig['cors']) ?? {}) },
    helmet: { ...base.helmet, ...((overrides.helmet as AppConfig['helmet']) ?? {}) },
    rateLimit: {
      ...base.rateLimit,
      ...((overrides.rateLimit as AppConfig['rateLimit']) ?? {}),
    },
    metrics: { ...base.metrics, ...((overrides.metrics as AppConfig['metrics']) ?? {}) },
    telemetry: {
      ...base.telemetry,
      ...((overrides.telemetry as AppConfig['telemetry']) ?? {}),
    },
    auth: {
      jwt: { ...base.auth?.jwt, ...(overrides.auth as AppConfig['auth'])?.jwt },
      basic: { ...base.auth?.basic, ...(overrides.auth as AppConfig['auth'])?.basic },
    },
  };
}

function captureProcessHandlers() {
  vi.spyOn(process, 'on').mockImplementation(((..._args: unknown[]) => process) as typeof process.on);
}

function isolateHookManager() {
  const listeners = (hookManager as unknown as { listeners: Map<LifecycleHook, Array<(ctx: unknown) => unknown>> })
    .listeners;
  const snapshot = new Map(
    Array.from(listeners.entries(), ([hook, callbacks]) => [hook, [...callbacks]])
  );

  listeners.clear();

  return () => {
    listeners.clear();
    for (const [hook, callbacks] of snapshot.entries()) {
      listeners.set(hook, callbacks);
    }
  };
}

afterEach(() => {
  resetServiceStatusState();
  vi.restoreAllMocks();
});

/**
 * Integration surface for the plugin setStatus passthrough (EXPSTO-RP2,
 * design spec t_8af2c4c8 test item 7): a real `createServer()` boot with a
 * plugin that registers a lifecycle service, marks it `ready` through
 * `ctx.services.setStatus()`, and later reports a background failure.
 * The ops endpoints must tell the same story as the registry.
 */
describe('Plugin service status passthrough (integration)', () => {
  const pluginModule = path.resolve(__dirname, 'fixtures/plugins/service-status.plugin.ts');

  it('reflects plugin-marked readiness in /__services and /__health', async () => {
    captureProcessHandlers();
    const restoreHooks = isolateHookManager();

    try {
      const runtime = await createServer(
        createConfig({
          plugins: [{ name: 'status-plugin', module: pluginModule }],
        })
      );

      const services = await request(runtime.app).get('/api/__services');
      expect(services.status).toBe(200);
      const reporter = services.body.services.find(
        (entry: { name: string }) => entry.name === 'statusReporter'
      );
      expect(reporter).toMatchObject({
        name: 'statusReporter',
        kind: 'lifecycle',
        status: 'ready',
        health: { ok: true, checked: true, status: 'ready' },
      });

      const health = await request(runtime.app).get('/api/__health');
      expect(health.status).toBe(200);
      expect(health.body.readiness).toEqual({ ready: true, failedDependencies: [] });
      expect(health.body.dependencies.statusReporter).toEqual({
        ok: true,
        source: 'service',
        status: 'ready',
        checked: true,
        detail: 'connection up',
      });

      // Global read through the plugin context agrees with the registry.
      expect(serviceStatusState.getStatus?.('statusReporter')).toBe('ready');
      expect(runtime.services.getStatus('statusReporter')).toBe('ready');
    } finally {
      restoreHooks();
    }
  });

  it('flips /__health to 503 when the plugin marks its service failed at runtime', async () => {
    captureProcessHandlers();
    const restoreHooks = isolateHookManager();

    try {
      const runtime = await createServer(
        createConfig({
          plugins: [{ name: 'status-plugin', module: pluginModule }],
        })
      );

      // Simulate a background reconnect failure the plugin reacts to:
      // health() goes red and the plugin mirrors it into the status.
      serviceStatusState.connected = false;
      serviceStatusState.setStatus?.('statusReporter', 'failed');

      const health = await request(runtime.app).get('/api/__health');
      expect(health.status).toBe(503);
      expect(health.body.status).toBe('unhealthy');
      expect(health.body.readiness).toEqual({
        ready: false,
        failedDependencies: ['statusReporter'],
      });
      expect(health.body.dependencies.statusReporter).toEqual({
        ok: false,
        source: 'service',
        status: 'failed',
        checked: true,
        detail: 'connection lost',
      });
      expect(runtime.services.getStatus('statusReporter')).toBe('failed');
    } finally {
      restoreHooks();
    }
  });
});
