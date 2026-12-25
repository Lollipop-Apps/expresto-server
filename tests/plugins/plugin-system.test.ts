import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus, LifecycleHook, ServiceRegistry, createServer, hookManager } from '../../src';
import type { AppConfig } from '../../src/lib/config';
import { resetPluginTestState, pluginTestState } from './fixtures/plugin-state';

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
  resetPluginTestState();
  vi.restoreAllMocks();
});

describe('Plugin system', () => {
  it('loads configured plugins in order and exposes services, hooks, controllers, and events', async () => {
    captureProcessHandlers();
    const restoreHooks = isolateHookManager();

    try {
      const runtime = await createServer(path.resolve(__dirname, 'fixtures/plugin-config.json'));

      expect(runtime.services.has('pluginState')).toBe(true);
      expect(runtime.services.has('pluginMeta')).toBe(true);
      expect(pluginTestState.loadOrder).toEqual(['plugin-alpha', 'plugin-beta']);
      expect(pluginTestState.startupHooks).toEqual(['plugin-alpha', 'plugin-beta']);

      const alpha = await request(runtime.app).get('/api/plugin-alpha');
      expect(alpha.status).toBe(200);
      expect(alpha.body).toEqual({
        plugin: 'plugin-alpha',
        order: ['plugin-alpha', 'plugin-beta'],
        serviceRegistered: true,
        options: { greeting: 'hello' },
      });

      const beta = await request(runtime.app).get('/api/plugin-beta');
      expect(beta.status).toBe(200);
      expect(beta.body).toEqual({
        plugin: 'plugin-beta',
        loadedAfter: 'plugin-alpha',
        options: { featureFlag: 'beta' },
      });

      expect(pluginTestState.emittedEvents).toEqual(['plugin-alpha']);
    } finally {
      restoreHooks();
    }
  });

  it('rolls back hook and service registrations when plugin startup fails', async () => {
    captureProcessHandlers();
    const restoreHooks = isolateHookManager();

    try {
      const pluginBasePath = path.resolve(__dirname, 'fixtures/plugins');

      await expect(
        createServer(
          createConfig({
            plugins: [
              {
                name: 'plugin-alpha',
                module: path.join(pluginBasePath, 'load-order-a.plugin.ts'),
              },
              {
                name: 'plugin-failing',
                module: path.join(pluginBasePath, 'failing.plugin.ts'),
              },
            ],
          })
        )
      ).rejects.toThrow('Plugin setup failed intentionally');

      expect(pluginTestState.loadOrder).toEqual(['plugin-alpha', 'plugin-failing']);
      expect(pluginTestState.cleanup).toEqual(['plugin-alpha:cleanup']);
      expect(pluginTestState.serviceShutdowns).toEqual([
        'failingPluginService',
        'pluginState',
      ]);
      expect(pluginTestState.startupHooks).toEqual([]);

      await hookManager.emit(LifecycleHook.STARTUP, {
        app: undefined,
        config: {} as AppConfig,
        logger: {
          app: {
            error: vi.fn(),
          },
          access: {} as never,
        } as never,
        eventBus: new EventBus(),
        services: new ServiceRegistry(),
      });

      expect(pluginTestState.startupHooks).toEqual([]);
    } finally {
      restoreHooks();
    }
  });

  it('aborts createServer when a plugin service depends on an unknown service', async () => {
    captureProcessHandlers();
    const restoreHooks = isolateHookManager();

    try {
      const calls: string[] = [];
      const pluginBasePath = path.resolve(__dirname, 'fixtures/plugins');

      await expect(
        createServer(
          createConfig({
            plugins: [
              {
                name: 'plugin-dep-unknown',
                module: path.join(pluginBasePath, 'depends-on.plugin.ts'),
                options: { calls, dependsOn: ['ghost-service'] },
              },
            ],
          })
        )
      ).rejects.toThrow("Service 'dep-client' depends on unknown service 'ghost-service'.");

      // rollback ran for the failing plugin itself: cleanup, then service close
      expect(calls).toEqual(['dep-client:startup', 'dep-client:cleanup', 'dep-client:close']);

      // the rolled back hook registration must no longer fire
      calls.length = 0;
      await hookManager.emit(LifecycleHook.STARTUP, {
        app: undefined,
        config: {} as AppConfig,
        logger: {
          app: {
            error: vi.fn(),
          },
          access: {} as never,
        } as never,
        eventBus: new EventBus(),
        services: new ServiceRegistry(),
      });

      expect(calls).toEqual([]);
    } finally {
      restoreHooks();
    }
  });
});
