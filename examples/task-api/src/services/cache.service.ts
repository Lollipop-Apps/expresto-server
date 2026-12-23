import type { ServiceHealthResult } from 'expresto-server';

/**
 * Minimal in-memory cache demonstrating the ServiceRegistry lifecycle
 * (docs/service-registry.md → "Lifecycle"): it is registered without
 * dependencies, marked `ready` by server.ts, exposes `health()` for
 * `healthAll()`, and is shut down only after its dependents (tasks).
 */
export class CacheService {
  private readonly entries = new Map<string, string>();

  get(key: string): string | undefined {
    return this.entries.get(key);
  }

  set(key: string, value: string): void {
    this.entries.set(key, value);
  }

  get size(): number {
    return this.entries.size;
  }

  /** Health surface picked up by ServiceRegistry.healthAll(). */
  health(): ServiceHealthResult {
    return { ok: true, detail: `${this.entries.size} cached entries` };
  }

  /** Lifecycle method picked up by ServiceRegistry.shutdownAll(). */
  async shutdown(): Promise<void> {
    this.entries.clear();
  }
}
