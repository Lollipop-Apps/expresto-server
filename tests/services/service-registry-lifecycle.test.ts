import { describe, it, beforeEach, afterEach, expect, vi } from 'vitest';
import { ServiceRegistry } from '../../src/lib/services/service-registry';

function createRegistryWithBus(): { registry: ServiceRegistry; emit: ReturnType<typeof vi.fn> } {
  const emit = vi.fn();
  const registry = new ServiceRegistry({ emit } as { emit: (event: string, payload: unknown) => void });
  return { registry, emit };
}

describe('ServiceRegistry lifecycle: dependsOn + startup order', () => {
  let registry: ServiceRegistry;
  let warnMock: ReturnType<typeof vi.fn>;
  const originalWarn = console.warn;

  beforeEach(() => {
    registry = new ServiceRegistry();
    warnMock = vi.fn();
    console.warn = warnMock;
  });

  afterEach(() => {
    console.warn = originalWarn;
  });

  it('resolves dependencies before dependents and keeps registration order for independent services', () => {
    registry.register('api', { shutdown: async () => {} }, { dependsOn: ['cache'] });
    registry.register('metrics', { shutdown: async () => {} });
    registry.register('cache', { shutdown: async () => {} }, { dependsOn: ['db'] });
    registry.register('db', { shutdown: async () => {} });

    expect(registry.resolveStartupOrder()).toEqual(['metrics', 'db', 'cache', 'api']);
  });

  it('accepts register without options and with empty dependsOn (backward compatible)', () => {
    registry.register('plain', { shutdown: async () => {} });
    registry.register('free', { shutdown: async () => {} }, {});
    registry.register('empty', { shutdown: async () => {} }, { dependsOn: [] });
    expect(registry.resolveStartupOrder()).toEqual(['plain', 'free', 'empty']);
  });

  it('deduplicates dependsOn entries', () => {
    registry.register('db', { shutdown: async () => {} });
    registry.register('cache', { shutdown: async () => {} }, { dependsOn: ['db', 'db'] });
    expect(registry.listStatuses()).toContainEqual({
      name: 'cache',
      status: 'starting',
      dependsOn: ['db'],
    });
    expect(registry.resolveStartupOrder()).toEqual(['db', 'cache']);
  });

  it('rejects malformed dependsOn values', () => {
    expect(() =>
      registry.register('bad', {}, { dependsOn: 'db' as unknown as string[] })
    ).toThrow(/dependsOn must be an array/);
    expect(() =>
      registry.register('bad2', {}, { dependsOn: [''] })
    ).toThrow(/non-empty strings/);
    expect(() =>
      registry.register('bad3', {}, { dependsOn: [42 as unknown as string] })
    ).toThrow(/non-empty strings/);
  });

  it('fails closed on unknown dependency', () => {
    registry.register('cache', { shutdown: async () => {} }, { dependsOn: ['redis'] });
    expect(() => registry.resolveStartupOrder()).toThrow(
      "Service 'cache' depends on unknown service 'redis'."
    );
  });

  it('treats dependsOn on plain set() entries as unknown (not lifecycle)', () => {
    registry.set('config', { value: 1 });
    registry.register('cache', { shutdown: async () => {} }, { dependsOn: ['config'] });
    expect(() => registry.resolveStartupOrder()).toThrow(
      "Service 'cache' depends on unknown service 'config'."
    );
  });

  it('fails closed on dependency cycles and names the concrete cycle', () => {
    registry.register('a', { shutdown: async () => {} }, { dependsOn: ['b'] });
    registry.register('b', { shutdown: async () => {} }, { dependsOn: ['a'] });
    expect(() => registry.resolveStartupOrder()).toThrow(
      /Service dependency cycle detected: a -> b -> a\./
    );
  });

  it('detects self-dependency as a cycle', () => {
    registry.register('loop', { shutdown: async () => {} }, { dependsOn: ['loop'] });
    expect(() => registry.resolveStartupOrder()).toThrow(
      /Service dependency cycle detected: loop -> loop\./
    );
  });

  it('reports the cycle even when resolvable services exist', () => {
    registry.register('ok', { shutdown: async () => {} });
    registry.register('x', { shutdown: async () => {} }, { dependsOn: ['y'] });
    registry.register('y', { shutdown: async () => {} }, { dependsOn: ['x'] });
    expect(() => registry.resolveStartupOrder()).toThrow(/cycle detected: x -> y -> x/);
  });
});

describe('ServiceRegistry lifecycle: status tracking', () => {
  let registry: ServiceRegistry;
  let emit: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    const bus = createRegistryWithBus();
    registry = bus.registry;
    emit = bus.emit;
  });

  it('starts in status starting and tracks transitions with events', () => {
    registry.register('db', { shutdown: async () => {} });
    expect(registry.getStatus('db')).toBe('starting');

    registry.setStatus('db', 'ready');
    expect(registry.getStatus('db')).toBe('ready');
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.services.status.changed',
      expect.objectContaining({ source: 'service-registry', name: 'db', from: 'starting', to: 'ready' })
    );

    registry.setStatus('db', 'failed');
    expect(registry.getStatus('db')).toBe('failed');
  });

  it('does not emit an event when the status does not change', () => {
    registry.register('db', { shutdown: async () => {} });
    emit.mockClear();
    registry.setStatus('db', 'starting');
    expect(emit).not.toHaveBeenCalled();
  });

  it('emits dependsOn in the registered event payload', () => {
    registry.register('cache', { shutdown: async () => {} }, { dependsOn: ['db'] });
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.services.registered',
      expect.objectContaining({ name: 'cache', dependsOn: ['db'] })
    );
  });

  it('rejects status changes for unknown names, plain set() entries and invalid statuses', () => {
    registry.set('snapshot', { routes: [] });
    expect(() => registry.setStatus('ghost', 'ready')).toThrow(/Service 'ghost' not found\./);
    expect(() => registry.setStatus('snapshot', 'ready')).toThrow(/added via set\(\)/);
    expect(() =>
      registry.setStatus('ghost', 'bogus' as never)
    ).toThrow(/Unknown service status 'bogus'\./);
  });

  it('reports undefined status for plain entries and lists lifecycle statuses', () => {
    registry.set('routes', []);
    registry.register('db', { shutdown: async () => {} }, { dependsOn: [] });
    registry.setStatus('db', 'ready');
    expect(registry.getStatus('routes')).toBeUndefined();
    expect(registry.listStatuses()).toEqual([
      { name: 'db', status: 'ready', dependsOn: [] },
    ]);
  });

  it('clears status and dependencies on remove/delete', () => {
    registry.register('db', { shutdown: async () => {} }, { dependsOn: [] });
    registry.register('cache', { shutdown: async () => {} }, { dependsOn: ['db'] });
    registry.remove('db');
    expect(registry.getStatus('db')).toBeUndefined();
    expect(() => registry.resolveStartupOrder()).toThrow(
      "Service 'cache' depends on unknown service 'db'."
    );
    registry.register('db2', { shutdown: async () => {} });
    expect(registry.delete('db2')).toBe(true);
    expect(registry.getStatus('db2')).toBeUndefined();
  });
});

describe('ServiceRegistry lifecycle: healthAll()', () => {
  let registry: ServiceRegistry;

  beforeEach(() => {
    registry = new ServiceRegistry();
  });

  it('aggregates ok/failed results from health() methods', async () => {
    registry.register('good', {
      shutdown: async () => {},
      health: () => ({ ok: true, detail: '3 cached entries' }),
    });
    registry.register('bad', {
      shutdown: async () => {},
      health: async () => ({ ok: false, detail: 'queue depth 9001' }),
    });

    const reports = await registry.healthAll();
    expect(reports.good).toEqual({ ok: true, checked: true, status: 'starting', detail: '3 cached entries' });
    expect(reports.bad).toEqual({ ok: false, checked: true, status: 'starting', detail: 'queue depth 9001' });
  });

  it('accepts boolean health() results and rejects other shapes', async () => {
    registry.register('yes', { shutdown: async () => {}, health: () => true });
    registry.register('weird', { shutdown: async () => {}, health: () => 'up' });

    const reports = await registry.healthAll();
    expect(reports.yes).toEqual({ ok: true, checked: true, status: 'starting' });
    expect(reports.weird.ok).toBe(false);
    expect(reports.weird.detail).toMatch(/must return/);
  });

  it('counts a throwing health() as failed with the error message as detail', async () => {
    registry.register('boom', {
      shutdown: async () => {},
      health: () => {
        throw new Error('connection refused');
      },
    });

    const reports = await registry.healthAll();
    expect(reports.boom).toEqual({
      ok: false,
      checked: true,
      status: 'starting',
      detail: 'connection refused',
    });
  });

  it('treats services without health() as ready unless their status is failed', async () => {
    registry.register('plain', { shutdown: async () => {} });
    registry.register('broken', { shutdown: async () => {} });
    registry.setStatus('broken', 'failed');

    const reports = await registry.healthAll();
    expect(reports.plain.ok).toBe(true);
    expect(reports.plain.checked).toBe(false);
    expect(reports.plain.status).toBe('starting');
    expect(reports.broken.ok).toBe(false);
    expect(reports.broken.checked).toBe(false);
    expect(reports.broken.detail).toMatch(/status 'failed'/);
  });

  it('returns an empty report when no lifecycle services exist', async () => {
    registry.set('routes', []);
    expect(await registry.healthAll()).toEqual({});
  });

  it('rates a service health() that exceeds the global budget as failed (EXPSTO-HTC)', async () => {
    const capped = new ServiceRegistry(undefined, { defaultHealthContributorTimeoutMs: 25 });
    capped.register('hanging', {
      shutdown: async () => {},
      health: () => new Promise(() => undefined),
    });

    const started = Date.now();
    const reports = await capped.healthAll();

    expect(reports.hanging).toEqual({
      ok: false,
      checked: true,
      status: 'starting',
      detail: "service 'hanging' health() timed out after 25ms",
    });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('keeps evaluating the remaining services when one health() hangs (fail-closed)', async () => {
    const capped = new ServiceRegistry(undefined, { defaultHealthContributorTimeoutMs: 25 });
    capped.register('hanging', {
      shutdown: async () => {},
      health: () => new Promise(() => undefined),
    });
    capped.register('healthy', {
      shutdown: async () => {},
      health: () => ({ ok: true, detail: 'fine' }),
    });
    capped.register('plain', { shutdown: async () => {} });

    const reports = await capped.healthAll();

    expect(reports.hanging.ok).toBe(false);
    expect(reports.healthy).toEqual({
      ok: true,
      checked: true,
      status: 'starting',
      detail: 'fine',
    });
    expect(reports.plain.checked).toBe(false);
    expect(reports.plain.ok).toBe(true);
  });

  it('does not cap health() when no global budget is configured (opt-in)', async () => {
    registry.register('slow-but-ok', {
      shutdown: async () => {},
      health: async () => {
        await new Promise(resolve => setTimeout(resolve, 30));
        return { ok: true, detail: 'took its time' };
      },
    });

    const reports = await registry.healthAll();
    expect(reports['slow-but-ok']).toEqual({
      ok: true,
      checked: true,
      status: 'starting',
      detail: 'took its time',
    });
  });

  it('neutralizes a late rejection of a timed-out health() (no unhandled rejection)', async () => {
    const capped = new ServiceRegistry(undefined, { defaultHealthContributorTimeoutMs: 10 });
    let rejectLate: (err: Error) => void = () => {};
    capped.register('late-reject', {
      shutdown: async () => {},
      health: () =>
        new Promise((_resolve, reject) => {
          rejectLate = reject;
        }),
    });

    const reports = await capped.healthAll();
    expect(reports['late-reject'].ok).toBe(false);

    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    rejectLate(new Error('late failure'));
    await new Promise(resolve => setTimeout(resolve, 20));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

describe('ServiceRegistry lifecycle: shutdown order and statuses', () => {
  let registry: ServiceRegistry;
  let emit: ReturnType<typeof vi.fn>;
  const originalWarn = console.warn;
  const originalError = console.error;

  beforeEach(() => {
    const bus = createRegistryWithBus();
    registry = bus.registry;
    emit = bus.emit;
    console.warn = vi.fn();
    console.error = vi.fn();
  });

  afterEach(() => {
    console.warn = originalWarn;
    console.error = originalError;
  });

  it('shuts down dependents before their dependencies (reverse startup order)', async () => {
    const order: string[] = [];
    registry.register('db', { shutdown: async () => { order.push('db'); } });
    registry.register('cache', { shutdown: async () => { order.push('cache'); } }, { dependsOn: ['db'] });
    registry.register('api', { shutdown: async () => { order.push('api'); } }, { dependsOn: ['cache'] });

    await registry.shutdownAll();
    expect(order).toEqual(['api', 'cache', 'db']);
  });

  it('marks services stopped on successful shutdown and emits status events', async () => {
    registry.register('db', { shutdown: async () => {} });
    registry.setStatus('db', 'ready');
    emit.mockClear();

    await registry.shutdownAll();
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.services.status.changed',
      expect.objectContaining({ name: 'db', from: 'ready', to: 'stopped' })
    );
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.services.shutdown.success',
      expect.objectContaining({ name: 'db', method: 'shutdown' })
    );
    // Registry state is fully cleared afterwards.
    expect(registry.getStatus('db')).toBeUndefined();
    expect(registry.listStatuses()).toEqual([]);
  });

  it('marks services failed when their shutdown throws', async () => {
    registry.register('flaky', {
      shutdown: async () => {
        throw new Error('socket stuck');
      },
    });
    emit.mockClear();

    await registry.shutdownAll();
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.services.status.changed',
      expect.objectContaining({ name: 'flaky', from: 'starting', to: 'failed' })
    );
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.services.shutdown.error',
      expect.objectContaining({ name: 'flaky', error: 'socket stuck' })
    );
  });

  it('marks lifecycle services without shutdown/close as stopped when skipped', async () => {
    registry.register('data-only', {});
    emit.mockClear();

    await registry.shutdownAll();
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.services.status.changed',
      expect.objectContaining({ name: 'data-only', to: 'stopped' })
    );
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.services.shutdown.skipped',
      expect.objectContaining({ name: 'data-only', method: 'none' })
    );
  });

  it('shuts plain set() entries down after lifecycle services', async () => {
    const order: string[] = [];
    registry.set('early-plain', { close: async () => { order.push('early-plain'); } });
    registry.register('dep', { shutdown: async () => { order.push('dep'); } });
    registry.register('user', { shutdown: async () => { order.push('user'); } }, { dependsOn: ['dep'] });

    await registry.shutdownAll();
    expect(order).toEqual(['user', 'dep', 'early-plain']);
  });

  it('falls back to reversed registration order when the dependency graph is cyclic', async () => {
    const order: string[] = [];
    registry.register('a', { shutdown: async () => { order.push('a'); } }, { dependsOn: ['b'] });
    registry.register('b', { shutdown: async () => { order.push('b'); } }, { dependsOn: ['a'] });

    await registry.shutdownAll();
    expect(order).toEqual(['b', 'a']);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('dependency graph invalid during shutdown')
    );
  });
});
