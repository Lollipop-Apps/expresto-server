import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { LifecycleHook, createServer, hookManager } from '../../src';
import type { AppConfig } from '../../src';
import { EventBus } from '../../src/lib/events';
import { HookManager } from '../../src/lib/hooks';
import { PluginRuntime } from '../../src/lib/plugins/runtime';
import { ServiceRegistry } from '../../src/lib/services/service-registry';
import type { AppLogger } from '../../src/lib/logger';

const FIXTURES = path.join(__dirname, 'fixtures');
const STATUS_PLUGIN = path.join(FIXTURES, 'plugins', 'status-set.plugin.ts');

/**
 * Compile-time gate: the tsup-dts build only checks the entry graph, so
 * fixture files get checked here with the repo's compiler options instead.
 * Diagnostics are filtered to the fixture file itself; noise from the wider
 * src graph belongs to the build gate, not to this contract.
 */
function compileFixture(file: string): ts.Diagnostic[] {
  const program = ts.createProgram([file], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    resolveJsonModule: true,
    skipLibCheck: true,
  });
  return ts
    .getPreEmitDiagnostics(program)
    .filter(d => d.file?.fileName === file);
}

function createLogger(): AppLogger {
  const logger = {
    app: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), debug: vi.fn() },
    access: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), debug: vi.fn() },
  };
  return logger as unknown as AppLogger;
}

function createRuntime(plugins: { name: string; module: string; options?: Record<string, unknown> }[]) {
  const eventBus = new EventBus();
  const hookManagerInstance = new HookManager();
  const services = new ServiceRegistry(eventBus);
  const config = { plugins } as AppConfig;
  const runtime = new PluginRuntime(
    config,
    FIXTURES,
    createLogger(),
    eventBus,
    hookManagerInstance,
    services
  );
  return { runtime, eventBus, services };
}

// --- integration harness (mirrors plugin-system.test.ts) ---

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
  };
}

function captureProcessHandlers() {
  vi.spyOn(process, 'on').mockImplementation(((..._args: unknown[]) => process) as typeof process.on);
}

function isolateHookManager() {
  const listeners = (
    hookManager as unknown as { listeners: Map<LifecycleHook, Array<(ctx: unknown) => unknown>> }
  ).listeners;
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
  vi.restoreAllMocks();
});

describe('PluginRuntime setStatus passthrough', () => {
  it('lets a plugin mark its own service ready and reflects it in the registry', async () => {
    const calls: string[] = [];
    const { runtime, services } = createRuntime([
      {
        name: 'status-owner',
        module: './plugins/status-set.plugin.ts',
        options: { calls, serviceName: 'a', statusOnSetup: 'ready' },
      },
    ]);

    await runtime.loadConfiguredPlugins();

    expect(calls).toContain('afterRegister:starting');
    expect(calls).toContain('afterSetup:ready');
    expect(services.getStatus('a')).toBe('ready');
    expect(services.listStatuses()).toContainEqual({ name: 'a', status: 'ready', dependsOn: [] });

    await runtime.rollbackLoadedPlugins();
  });

  it('rejects writes against another plugin service and leaves its status untouched', async () => {
    const callsA: string[] = [];
    const callsB: string[] = [];
    const { runtime, services } = createRuntime([
      {
        name: 'plugin-b',
        module: './plugins/status-set.plugin.ts',
        options: { calls: callsB, serviceName: 'b-svc', statusOnSetup: 'ready' },
      },
      {
        name: 'plugin-a',
        module: './plugins/status-set.plugin.ts',
        options: { calls: callsA, serviceName: 'a-svc', foreignName: 'b-svc' },
      },
    ]);

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow(
      "Service 'b-svc' is not registered by plugin 'plugin-a'."
    );
    expect(services.getStatus('b-svc')).toBe('ready');

    await runtime.rollbackLoadedPlugins();
  });

  it('rejects writes against app-owned services', async () => {
    const calls: string[] = [];
    const { runtime, services } = createRuntime([
      {
        name: 'status-writer',
        module: './plugins/status-set.plugin.ts',
        options: { calls, serviceName: 'own-svc', foreignName: 'appStore' },
      },
    ]);

    services.register('appStore', { close: () => {} });

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow(
      "Service 'appStore' is not registered by plugin 'status-writer'."
    );
    expect(services.getStatus('appStore')).toBe('starting');

    await runtime.rollbackLoadedPlugins();
  });

  it('rejects unknown status values with the registry validation error', async () => {
    const calls: string[] = [];
    const { runtime } = createRuntime([
      {
        name: 'status-writer',
        module: './plugins/status-set.plugin.ts',
        options: { calls, serviceName: 'a', bogusStatus: true },
      },
    ]);

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow(
      "Unknown service status 'bogus'."
    );

    await runtime.rollbackLoadedPlugins();
  });

  it('delegates plain set() entries to the proven registry error', async () => {
    const calls: string[] = [];
    const { runtime, services } = createRuntime([
      {
        name: 'status-writer',
        module: './plugins/status-set.plugin.ts',
        options: { calls, serviceName: 'a', foreignName: 'websocketManager' },
      },
    ]);

    services.set('websocketManager', { attach: () => {} });

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow(
      "Service 'websocketManager' was added via set() and has no lifecycle status."
    );

    await runtime.rollbackLoadedPlugins();
  });

  it('reports unknown names through the registry not-found error', async () => {
    const calls: string[] = [];
    const { runtime } = createRuntime([
      {
        name: 'status-writer',
        module: './plugins/status-set.plugin.ts',
        options: { calls, serviceName: 'a', foreignName: 'ghost' },
      },
    ]);

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow("Service 'ghost' not found.");

    await runtime.rollbackLoadedPlugins();
  });

  it('emits status.changed exactly once and stays silent on no-op writes', async () => {
    const calls: string[] = [];
    const { runtime, eventBus } = createRuntime([
      {
        name: 'status-owner',
        module: './plugins/status-set.plugin.ts',
        options: { calls, serviceName: 'a', statusOnSetup: 'ready', setStatusTwice: true },
      },
    ]);

    const events: Array<{ context?: unknown }> = [];
    eventBus.on('expresto-server.services.status.changed', payload => {
      events.push(payload as { context?: unknown });
    });

    await runtime.loadConfiguredPlugins();

    expect(calls).toContain('afterSetup:ready');
    expect(calls).toContain('afterSecondSetup:ready');
    expect(events).toHaveLength(1);
    expect(events[0]?.context).toEqual({ name: 'a', from: 'starting', to: 'ready' });

    await runtime.rollbackLoadedPlugins();
  });

  it('treats a replaced own instance as foreign (stale registration window)', async () => {
    const calls: string[] = [];
    const { runtime, services } = createRuntime([
      {
        name: 'status-writer',
        module: './plugins/status-set.plugin.ts',
        options: {
          calls,
          serviceName: 'a',
          statusOnSetup: 'ready',
          interject: () => {
            services.set('a', { replaced: true });
          },
        },
      },
    ]);

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow(
      "Service 'a' is not registered by plugin 'status-writer'."
    );

    await runtime.rollbackLoadedPlugins();
    services.delete('a');
  });

  it('falls back to the registry not-found error after the own registration was deleted', async () => {
    const calls: string[] = [];
    const { runtime, services } = createRuntime([
      {
        name: 'status-writer',
        module: './plugins/status-set.plugin.ts',
        options: {
          calls,
          serviceName: 'a',
          statusOnSetup: 'ready',
          interject: () => {
            services.delete('a');
          },
        },
      },
    ]);

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow("Service 'a' not found.");

    await runtime.rollbackLoadedPlugins();
  });

  it('fails closed when a deleted own name was re-added via set()', async () => {
    const calls: string[] = [];
    const { runtime, services } = createRuntime([
      {
        name: 'status-writer',
        module: './plugins/status-set.plugin.ts',
        options: {
          calls,
          serviceName: 'a',
          statusOnSetup: 'ready',
          interject: () => {
            services.delete('a');
            services.set('a', { readded: true });
          },
        },
      },
    ]);

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow(
      "Service 'a' is not registered by plugin 'status-writer'."
    );

    await runtime.rollbackLoadedPlugins();
    services.delete('a');
  });

  it('reads statuses globally and returns undefined for plain or unknown names', async () => {
    const calls: string[] = [];
    const { runtime, services } = createRuntime([
      {
        name: 'status-reader',
        module: './plugins/status-set.plugin.ts',
        options: {
          calls,
          serviceName: 'own-svc',
          readNames: ['appStore', 'plainEntry', 'ghost'],
        },
      },
    ]);

    services.register('appStore', { close: () => {} });
    services.set('plainEntry', { value: 1 });

    await runtime.loadConfiguredPlugins();

    expect(calls).toContain('read:appStore:starting');
    expect(calls).toContain('read:plainEntry:undefined');
    expect(calls).toContain('read:ghost:undefined');

    await runtime.rollbackLoadedPlugins();
  });

  it('drops a ready-marked service from the registry when a later plugin fails', async () => {
    const calls: string[] = [];
    const { runtime, services } = createRuntime([
      {
        name: 'status-owner',
        module: './plugins/status-set.plugin.ts',
        options: { calls, serviceName: 'a', statusOnSetup: 'ready' },
      },
      { name: 'boom', module: './plugins/failing.plugin.ts' },
    ]);

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow(
      'Plugin setup failed intentionally'
    );

    await runtime.rollbackLoadedPlugins();

    expect(services.has('a')).toBe(false);
    expect(services.listStatuses()).not.toContainEqual(
      expect.objectContaining({ name: 'a' })
    );
  });

  it('type test: setStatus rejects foreign status literals at compile time', () => {
    const diagnostics = compileFixture(
      path.join(FIXTURES, 'type-tests', 'statusset-invalid.ts')
    );
    const error = diagnostics.find(d => d.code === 2345);
    expect(error).toBeDefined();
    expect(ts.flattenDiagnosticMessageText(error!.messageText, ' ')).toContain('"bogus"');
    // Building a TS program from scratch exceeds vitest's 5 s default on cold CI runners.
  }, 30_000);

  it('type test: the documented setStatus/getStatus usage compiles clean', () => {
    const diagnostics = compileFixture(
      path.join(FIXTURES, 'type-tests', 'statusset-valid.ts')
    );
    expect(
      diagnostics.map(
        d => `${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`
      )
    ).toEqual([]);
  }, 30_000);
});

describe('plugin status writes through the ops surfaces', () => {
  it('shows ready on /__services and /__health after a plugin marks its service', async () => {
    captureProcessHandlers();
    const restoreHooks = isolateHookManager();

    try {
      const calls: string[] = [];
      const runtime = await createServer(
        createConfig({
          plugins: [
            {
              name: 'status-owner',
              module: STATUS_PLUGIN,
              options: { calls, serviceName: 'a', statusOnSetup: 'ready' },
            },
          ],
        })
      );

      const servicesRes = await request(runtime.app).get('/api/__services');
      expect(servicesRes.status).toBe(200);
      expect(servicesRes.body.services).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'a', kind: 'lifecycle', status: 'ready' }),
        ])
      );

      const healthRes = await request(runtime.app).get('/api/__health');
      expect(healthRes.status).toBe(200);
      expect(healthRes.body.dependencies.a).toEqual(
        expect.objectContaining({ ok: true, status: 'ready', source: 'service' })
      );
    } finally {
      restoreHooks();
    }
  });

  it('flips /__health to 503 when the plugin writes failed at runtime', async () => {
    captureProcessHandlers();
    const restoreHooks = isolateHookManager();

    try {
      const calls: string[] = [];
      const runtime = await createServer(
        createConfig({
          plugins: [
            {
              name: 'status-flipper',
              module: STATUS_PLUGIN,
              options: {
                calls,
                serviceName: 'x',
                healthViaStatus: true,
                flipRoute: '/plugin-flip',
              },
            },
          ],
        })
      );

      const before = await request(runtime.app).get('/api/__health');
      expect(before.status).toBe(200);
      expect(before.body.dependencies.x).toEqual(
        expect.objectContaining({ ok: true, checked: true, status: 'starting' })
      );

      const flip = await request(runtime.app).get('/api/plugin-flip');
      expect(flip.status).toBe(200);
      expect(flip.body).toEqual({ status: 'failed' });

      const after = await request(runtime.app).get('/api/__health');
      expect(after.status).toBe(503);
      expect(after.body.dependencies.x).toEqual(
        expect.objectContaining({ ok: false, checked: true, status: 'failed' })
      );
      expect(after.body.readiness.failedDependencies).toContain('x');
    } finally {
      restoreHooks();
    }
  });
});
