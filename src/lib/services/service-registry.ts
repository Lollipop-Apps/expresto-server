import { createEventPayload, type StableEventBus } from '../events';

type EventBusLike = {
  emit: StableEventBus['emit'];
};

/**
 * A central service registry used to manage runtime dependencies like database clients, queues, etc.
 */
export class ServiceRegistry {
  private readonly services = new Map<string, unknown>();
  /**
   * Namen, die über `register()` als Lifecycle-Services angemeldet wurden.
   * Nur für diese Einträge erwartet das Registry `shutdown`/`close` und warnt
   * sonst; über `set()` abgelegte Daten-Snapshots (z. B. die `routes`-Liste)
   * bleiben bewusst warnfrei.
   */
  private readonly lifecycleNames = new Set<string>();
  private readonly eventBus?: EventBusLike;

  constructor(eventBus?: EventBusLike) {
    this.eventBus = eventBus;
  }

  private emit(event: string, context: Record<string, unknown>): void {
    this.eventBus?.emit(event, createEventPayload('service-registry', context));
  }

  private hasLifecycleMethod(instance: unknown): boolean {
    return Boolean(
      instance &&
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (typeof (instance as any).shutdown === 'function' ||
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        typeof (instance as any).close === 'function')
    );
  }

  private store<T>(name: string, instance: T): void {
    this.services.set(name, instance);
  }

  /**
   * Registers a new service instance.
   * Throws if the service name is already registered.
   */
  register<T>(name: string, instance: T): void {
    if (this.services.has(name)) {
      throw new Error(`Service '${name}' is already registered.`);
    }
    this.store(name, instance);
    this.lifecycleNames.add(name);
    if (!this.hasLifecycleMethod(instance)) {
      console.warn(`Service '${name}' does not have shutdown or close method.`);
    }
    this.emit('expresto-server.services.registered', { name });
  }

  /**
   * Sets a service instance, overwriting existing value if present.
   * This behaves like Map.set and does not throw on duplicates.
   * Entries added via `set()` are treated as plain values: no lifecycle
   * warning on registration, silent skip during `shutdownAll()` unless the
   * value happens to expose `shutdown`/`close` (those are still called).
   */
  set<T>(name: string, instance: T): void {
    const replaced = this.services.has(name);
    this.store(name, instance);
    this.emit('expresto-server.services.set', { name, replaced });
  }

  /**
   * Retrieves a service instance by name.
   * Throws if the service is not registered.
   */
  get<T>(name: string): T {
    if (!this.services.has(name)) {
      throw new Error(`Service '${name}' not found.`);
    }
    return this.services.get(name) as T;
  }

  /**
   * Checks if a service is registered.
   */
  has(name: string): boolean {
    return this.services.has(name);
  }

  /**
   * Optionally allow removing a service (e.g. for shutdown/cleanup).
   */
  remove(name: string): void {
    const removed = this.services.delete(name);
    this.lifecycleNames.delete(name);
    this.emit('expresto-server.services.removed', { name, removed });
  }

  /**
   * Deletes a service and returns whether it was present.
   */
  delete(name: string): boolean {
    const removed = this.services.delete(name);
    this.lifecycleNames.delete(name);
    this.emit('expresto-server.services.removed', { name, removed });
    return removed;
  }

  /**
   * Lists all registered service names (useful for debug).
   */
  list(): string[] {
    return Array.from(this.services.keys());
  }

  /**
   * Returns all registered services as a key-value object.
   */
  getAll(): Record<string, unknown> {
    return Object.fromEntries(this.services.entries());
  }
  /**
   * Attempts to gracefully shut down all registered services.
   * Calls `shutdown` or `close` if available.
   *
   * Note: Services are expected to implement `shutdown` or `close` methods for graceful cleanup,
   * but this is not enforced. If neither method is found, a warning is logged.
   */
  async shutdownAll(): Promise<void> {
    this.emit('expresto-server.services.shutdown.started', { serviceCount: this.services.size });

    for (const [name, service] of this.services.entries()) {
      try {
        let method: 'shutdown' | 'close' | 'none' = 'none';

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (service && typeof (service as any).shutdown === 'function') {
          method = 'shutdown';
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await (service as any).shutdown();
          this.emit('expresto-server.services.shutdown.success', { name, method });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } else if (service && typeof (service as any).close === 'function') {
          method = 'close';
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await (service as any).close();
          this.emit('expresto-server.services.shutdown.success', { name, method });
        } else if (this.lifecycleNames.has(name)) {
          console.warn(`Service '${name}' does not have shutdown or close method.`);
          this.emit('expresto-server.services.shutdown.skipped', { name, method });
        } else {
          // Plain value entry (e.g. data snapshot) — nothing to shut down.
          this.emit('expresto-server.services.shutdown.skipped', { name, method });
        }
      } catch (err) {
        console.error(`Error shutting down service '${name}':`, err);
        this.emit('expresto-server.services.shutdown.error', {
          name,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    this.services.clear();
    this.lifecycleNames.clear();
    this.emit('expresto-server.services.shutdown.completed', { serviceCount: this.services.size });
  }
}
