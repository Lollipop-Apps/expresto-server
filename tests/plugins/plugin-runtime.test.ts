import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../src/lib/events';
import { HookManager, LifecycleHook } from '../../src/lib/hooks';
import { PluginRuntime } from '../../src/lib/plugins/runtime';
import { ServiceRegistry } from '../../src/lib/services/service-registry';
import type { AppConfig, PluginConfig } from '../../src/lib/config';
import type { AppLogger } from '../../src/lib/logger';

const FIXTURES = path.join(__dirname, 'fixtures');

function createLogger(): AppLogger {
  const logger = {
    app: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), debug: vi.fn() },
    access: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), debug: vi.fn() },
  };
  return logger as unknown as AppLogger;
}

function createRuntime(plugins: PluginConfig[], logger = createLogger()) {
  const eventBus = new EventBus();
  const hookManager = new HookManager();
  const services = new ServiceRegistry(eventBus);
  const config = { plugins } as AppConfig;
  const runtime = new PluginRuntime(config, FIXTURES, logger, eventBus, hookManager, services);
  return { runtime, eventBus, hookManager, services, logger };
}

describe('PluginRuntime', () => {
  it('skips disabled plugins', async () => {
    const { runtime } = createRuntime([
      { module: './plugins/load-order-a.plugin.ts', enabled: false },
    ]);

    await runtime.loadConfiguredPlugins();

    expect(runtime.getRegisteredControllers()).toHaveLength(0);
  });

  it('falls back to the module specifier as plugin name', async () => {
    const { runtime } = createRuntime([{ module: './plugins/not-a-function.plugin.ts' }]);

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow(
      "./plugins/not-a-function.plugin.ts' must default export"
    );
  });

  it('rejects bare specifiers that do not export a setup function', async () => {
    const { runtime } = createRuntime([{ name: 'node-path', module: 'node:path' }]);

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow(TypeError);
  });

  it('accepts cleanup functions and { cleanup } objects', async () => {
    const calls: string[] = [];
    const { runtime } = createRuntime([
      { name: 'a', module: './plugins/result-variants.plugin.ts', options: { mode: 'cleanup-function', calls } },
      { name: 'b', module: './plugins/result-variants.plugin.ts', options: { mode: 'cleanup-object', calls } },
    ]);

    await runtime.loadConfiguredPlugins();
    await runtime.rollbackLoadedPlugins();

    // rollback runs in reverse load order
    expect(calls).toEqual(['cleanup-object', 'cleanup-function']);
  });

  it('rejects unsupported setup results', async () => {
    const { runtime } = createRuntime([
      { name: 'bad', module: './plugins/result-variants.plugin.ts', options: { mode: 'bad-result' } },
    ]);

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow(/unsupported setup result/);
  });

  it('rejects controllers with an invalid route', async () => {
    const { runtime } = createRuntime([
      {
        name: 'bad-route',
        module: './plugins/result-variants.plugin.ts',
        options: { mode: 'invalid-controller-route' },
      },
    ]);

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow(/without a valid route/);
  });

  it('rejects controllers without handlers', async () => {
    const { runtime } = createRuntime([
      {
        name: 'no-handlers',
        module: './plugins/result-variants.plugin.ts',
        options: { mode: 'empty-handlers' },
      },
    ]);

    await expect(runtime.loadConfiguredPlugins()).rejects.toThrow(/without handlers/);
  });

  it('rolls back services, hooks, events, controllers and cleanup', async () => {
    const calls: string[] = [];
    const logger = createLogger();
    const { runtime, eventBus, hookManager, services } = createRuntime([
      { name: 'svc', module: './plugins/service-variants.plugin.ts', options: { calls } },
    ]);

    await runtime.loadConfiguredPlugins();

    expect(services.list()).toEqual(
      expect.arrayContaining(['svc-shutdown', 'svc-close', 'svc-plain', 'svc-throwing'])
    );
    expect(runtime.getRegisteredControllers()).toHaveLength(1);
    expect(calls).toContain('event');
    expect(calls).toContain('event-2');

    await hookManager.emit(LifecycleHook.STARTUP, { logger } as never);
    expect(calls).toContain('startup-hook');

    await runtime.rollbackLoadedPlugins();

    expect(calls).toContain('svc-shutdown');
    expect(calls).toContain('svc-close');
    expect(calls).toContain('svc-throwing');
    expect(calls).toContain('cleanup');
    expect(services.has('svc-shutdown')).toBe(false);
    expect(services.has('svc-plain')).toBe(false);
    expect(runtime.getRegisteredControllers()).toHaveLength(0);

    // rolled back hooks and subscriptions must no longer fire
    calls.length = 0;
    await hookManager.emit(LifecycleHook.STARTUP, { logger } as never);
    eventBus.emit('plugin-runtime.test.event', { source: 'after-rollback' });
    eventBus.emit('plugin-runtime.test.event-2', { source: 'after-rollback' });
    expect(calls).toEqual([]);
  });

  it('logs failures during cleanup and service rollback without aborting', async () => {
    const calls: string[] = [];
    const logger = createLogger();
    const { runtime, services } = createRuntime(
      [
        { name: 'svc', module: './plugins/service-variants.plugin.ts', options: { calls } },
        { name: 'boom', module: './plugins/result-variants.plugin.ts', options: { mode: 'cleanup-throws' } },
      ],
      logger
    );

    await runtime.loadConfiguredPlugins();
    await runtime.rollbackLoadedPlugins();

    expect(logger.app.error).toHaveBeenCalledWith(
      expect.stringContaining("'boom' cleanup failed"),
      expect.any(Error)
    );
    expect(logger.app.error).toHaveBeenCalledWith(
      expect.stringContaining("'svc-throwing'"),
      expect.any(Error)
    );
    // rollback still continued and removed remaining services
    expect(services.has('svc-close')).toBe(false);
    expect(calls).toContain('cleanup');
  });

  it('passes dependsOn options through to the service registry', async () => {
    const calls: string[] = [];
    const { runtime, services } = createRuntime([
      {
        name: 'dep',
        module: './plugins/depends-on.plugin.ts',
        options: { calls, dependsOn: ['platform'] },
      },
    ]);

    services.register('platform', { close: () => {} });
    await runtime.loadConfiguredPlugins();

    expect(services.listStatuses()).toEqual(
      expect.arrayContaining([
        { name: 'platform', status: 'starting', dependsOn: [] },
        { name: 'dep-client', status: 'starting', dependsOn: ['platform'] },
      ])
    );
    expect(services.resolveStartupOrder()).toEqual(['platform', 'dep-client']);

    await runtime.rollbackLoadedPlugins();
  });

  it('fails closed on an unknown dependsOn target and rolls the plugin back completely', async () => {
    const calls: string[] = [];
    const logger = createLogger();
    const { runtime, eventBus, hookManager, services } = createRuntime(
      [
        {
          name: 'dep',
          module: './plugins/depends-on.plugin.ts',
          options: { calls, dependsOn: ['ghost-service'] },
        },
      ],
      logger
    );

    await runtime.loadConfiguredPlugins();

    expect(() => services.resolveStartupOrder()).toThrow(
      "Service 'dep-client' depends on unknown service 'ghost-service'."
    );

    await runtime.rollbackLoadedPlugins();

    expect(services.has('dep-client')).toBe(false);
    expect(services.listStatuses()).toEqual([]);
    expect(calls).toEqual(['dep-client:cleanup', 'dep-client:close']);

    // rolled back hooks and subscriptions must no longer fire
    calls.length = 0;
    await hookManager.emit(LifecycleHook.STARTUP, { logger } as never);
    eventBus.emit('expresto-plugin-test.depends-on', { source: 'after-rollback' });
    expect(calls).toEqual([]);
  });

  it('warns about services without lifecycle methods', async () => {
    const calls: string[] = [];
    const logger = createLogger();
    const { runtime } = createRuntime([
      { name: 'svc', module: './plugins/service-variants.plugin.ts', options: { calls } },
    ], logger);

    await runtime.loadConfiguredPlugins();
    await runtime.rollbackLoadedPlugins();

    expect(logger.app.warn).toHaveBeenCalledWith(
      expect.stringContaining("Service 'svc-plain' does not have shutdown or close method")
    );
  });

  it('skips service shutdown when the registration was replaced meanwhile', async () => {
    const calls: string[] = [];
    const { runtime, services } = createRuntime([
      { name: 'svc', module: './plugins/service-variants.plugin.ts', options: { calls } },
    ]);

    await runtime.loadConfiguredPlugins();
    services.set('svc-shutdown', { replaced: true });

    await runtime.rollbackLoadedPlugins();

    expect(calls).not.toContain('svc-shutdown');
    expect(services.has('svc-shutdown')).toBe(true);
    services.delete('svc-shutdown');
  });
});
