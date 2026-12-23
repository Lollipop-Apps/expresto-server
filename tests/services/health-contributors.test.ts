import { describe, expect, it, vi } from 'vitest';

import { ServiceRegistry } from '../../src/lib/services/service-registry';

describe('ServiceRegistry: health contributors', () => {
  it('runs contributors in registration order and normalizes results', async () => {
    const registry = new ServiceRegistry();
    registry.addHealthContributor('queue', () => ({ ok: true, detail: 'depth 3' }));
    registry.addHealthContributor('flag', () => false);
    registry.addHealthContributor('async', async () => ({ ok: true }));

    expect(registry.listHealthContributors()).toEqual(['queue', 'flag', 'async']);

    const reports = await registry.healthContributions();
    expect(reports.queue).toEqual({ ok: true, detail: 'depth 3' });
    expect(reports.flag).toEqual({ ok: false });
    expect(reports.async).toEqual({ ok: true });
  });

  it('counts a throwing or rejecting contributor as failed with the message as detail', async () => {
    const registry = new ServiceRegistry();
    registry.addHealthContributor('sync-boom', () => {
      throw new Error('sync boom');
    });
    registry.addHealthContributor('async-boom', async () => {
      throw new Error('async boom');
    });

    const reports = await registry.healthContributions();
    expect(reports['sync-boom']).toEqual({ ok: false, detail: 'sync boom' });
    expect(reports['async-boom']).toEqual({ ok: false, detail: 'async boom' });
  });

  it('replaces a contributor with the same name', async () => {
    const registry = new ServiceRegistry();
    registry.addHealthContributor('db', () => false);
    registry.addHealthContributor('db', () => true);

    expect(registry.listHealthContributors()).toEqual(['db']);
    expect(await registry.healthContributions()).toEqual({ db: { ok: true } });
  });

  it('removes contributors and reports whether one was present', () => {
    const registry = new ServiceRegistry();
    registry.addHealthContributor('db', () => true);

    expect(registry.removeHealthContributor('db')).toBe(true);
    expect(registry.removeHealthContributor('db')).toBe(false);
    expect(registry.listHealthContributors()).toEqual([]);
  });

  it('fails closed on invalid name or contributor', () => {
    const registry = new ServiceRegistry();
    expect(() => registry.addHealthContributor('', () => true)).toThrow(
      'name must be a non-empty string'
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(() => registry.addHealthContributor('x', 'nope' as any)).toThrow(
      "Health contributor 'x' must be a function."
    );
  });

  it('emits added/removed events for contributor changes', () => {
    const emit = vi.fn();
    const registry = new ServiceRegistry({ emit } as never);

    registry.addHealthContributor('db', () => true);
    registry.addHealthContributor('db', () => false);
    registry.removeHealthContributor('db');
    registry.removeHealthContributor('gone');

    expect(emit).toHaveBeenCalledWith(
      'expresto-server.services.health_contributor.added',
      expect.objectContaining({ source: 'service-registry', name: 'db', replaced: false })
    );
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.services.health_contributor.added',
      expect.objectContaining({ source: 'service-registry', name: 'db', replaced: true })
    );
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.services.health_contributor.removed',
      expect.objectContaining({ source: 'service-registry', name: 'db', removed: true })
    );
    expect(emit).toHaveBeenCalledWith(
      'expresto-server.services.health_contributor.removed',
      expect.objectContaining({ source: 'service-registry', name: 'gone', removed: false })
    );
  });

  it('drops contributors on shutdownAll and reports the real serviceCount', async () => {
    const emit = vi.fn();
    const registry = new ServiceRegistry({ emit } as never);
    registry.register('a', { shutdown: async () => {} });
    registry.register('b', { shutdown: async () => {} });
    registry.set('plain', { value: 1 });
    registry.addHealthContributor('extra', () => true);

    await registry.shutdownAll();

    expect(registry.listHealthContributors()).toEqual([]);

    const completed = emit.mock.calls.find(
      call => call[0] === 'expresto-server.services.shutdown.completed'
    );
    expect(completed).toBeDefined();
    // Non-zero with >0 services: count captured before the registry clears.
    expect(completed![1]).toEqual(
      expect.objectContaining({ serviceCount: 3 })
    );
  });

  it('rates a contributor that exceeds its timeoutMs as failed with the timeout as detail', async () => {
    const registry = new ServiceRegistry();
    registry.addHealthContributor('hangs', () => new Promise(() => undefined), { timeoutMs: 25 });
    registry.addHealthContributor(
      'slow-but-ok',
      async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        return true;
      },
      { timeoutMs: 500 }
    );

    const reports = await registry.healthContributions();
    expect(reports.hangs).toEqual({
      ok: false,
      detail: "health contributor 'hangs' timed out after 25ms",
    });
    expect(reports['slow-but-ok']).toEqual({ ok: true });
  });

  it('applies the global default timeout from the registry options', async () => {
    const registry = new ServiceRegistry(undefined, { defaultHealthContributorTimeoutMs: 25 });
    registry.addHealthContributor('hangs', () => new Promise(() => undefined));
    registry.addHealthContributor('fast', async () => true);
    // Per-contributor override beats the global default.
    registry.addHealthContributor(
      'patient',
      async () => {
        await new Promise(resolve => setTimeout(resolve, 40));
        return { ok: true, detail: 'took its time' };
      },
      { timeoutMs: 500 }
    );

    const reports = await registry.healthContributions();
    expect(reports.hangs).toEqual({
      ok: false,
      detail: "health contributor 'hangs' timed out after 25ms",
    });
    expect(reports.fast).toEqual({ ok: true });
    expect(reports.patient).toEqual({ ok: true, detail: 'took its time' });
  });

  it('rejects an invalid timeoutMs on registration', () => {
    const registry = new ServiceRegistry();
    expect(() => registry.addHealthContributor('x', () => true, { timeoutMs: 0 })).toThrow(
      "Health contributor 'x' timeoutMs must be a positive integer."
    );
    expect(() => registry.addHealthContributor('y', () => true, { timeoutMs: 1.5 })).toThrow(
      "Health contributor 'y' timeoutMs must be a positive integer."
    );
  });
});
