import { createEventPayload, type StableEventBus } from '../events';

type EventBusLike = {
  emit: StableEventBus['emit'];
};

/**
 * Lifecycle status of a service registered through `register()`.
 *
 * - `starting`: registered, not yet confirmed ready by the application.
 * - `ready`: the application marked the service usable via `setStatus()`.
 * - `failed`: shutdown errored, or the app marked failure via `setStatus()`.
 * - `stopped`: `shutdownAll()` called `shutdown`/`close` successfully.
 */
export type ServiceStatus = 'starting' | 'ready' | 'failed' | 'stopped';

const SERVICE_STATUSES: readonly ServiceStatus[] = ['starting', 'ready', 'failed', 'stopped'];

/** Options accepted by {@link ServiceRegistry.register}. */
export interface ServiceRegisterOptions {
  /**
   * Names of other lifecycle services that must start before this one.
   * Resolution happens in `resolveStartupOrder()`; unknown names and
   * dependency cycles fail startup (fail-closed).
   */
  dependsOn?: string[];
}

/** Value returned by an optional `health()` method on a service instance. */
export interface ServiceHealthResult {
  ok: boolean;
  /** Human-readable detail. Must never contain secrets. */
  detail?: string;
}

/** Per-service entry of {@link ServiceRegistry.healthAll}. */
export interface ServiceHealthReport {
  /** For services without `health()`: derived from the tracked status. */
  ok: boolean;
  /** `true` when the service exposes `health()` and it was executed. */
  checked: boolean;
  status: ServiceStatus;
  detail?: string;
}

/** Public description of a lifecycle service (name, status, dependencies). */
export interface ServiceStatusInfo {
  name: string;
  status: ServiceStatus;
  dependsOn: string[];
}

/**
 * A named health probe contributed to the ops health surface.
 *
 * Contributors let any component (not only lifecycle services registered via
 * `register()`) report health for `/__health`: databases, queues, external
 * APIs, feature gates. The function may return `{ ok, detail? }` or a plain
 * boolean, synchronously or as a promise. A throwing contributor counts as
 * failed. `detail` is owner-authored and must never contain secrets.
 *
 * A contributor that never settles would block the whole `/__health`
 * answer; an optional per-contributor timeout (see
 * `addHealthContributor(name, contributor, { timeoutMs })` or the global
 * `ops.healthContributorTimeoutMs`) rates a slow or hanging contributor as
 * failed with the timeout as detail instead (ADR-017).
 */
export type HealthContributor = () =>
  | ServiceHealthResult
  | boolean
  | Promise<ServiceHealthResult | boolean>;

/** Options accepted by {@link ServiceRegistry.addHealthContributor}. */
export interface HealthContributorOptions {
  /**
   * Maximum time the contributor may take, in milliseconds. When exceeded,
   * the contribution is rated `{ ok: false }` with the timeout as detail
   * and the health endpoint keeps answering. Overrides the global
   * `ops.healthContributorTimeoutMs` for this contributor.
   */
  timeoutMs?: number;
}

type HealthContributorEntry = {
  contributor: HealthContributor;
  timeoutMs?: number;
};

function normalizeDependsOn(name: string, dependsOn: string[] | undefined): string[] {
  if (dependsOn === undefined) {
    return [];
  }
  if (!Array.isArray(dependsOn)) {
    throw new Error(`Service '${name}' dependsOn must be an array of service names.`);
  }
  const unique: string[] = [];
  for (const dep of dependsOn) {
    if (typeof dep !== 'string' || dep.length === 0) {
      throw new Error(`Service '${name}' dependsOn must only contain non-empty strings.`);
    }
    if (!unique.includes(dep)) {
      unique.push(dep);
    }
  }
  return unique;
}

function normalizeHealthResult(raw: unknown): ServiceHealthResult {
  if (typeof raw === 'boolean') {
    return { ok: raw };
  }
  if (raw && typeof raw === 'object') {
    const candidate = raw as { ok?: unknown; detail?: unknown };
    const detail = typeof candidate.detail === 'string' ? candidate.detail : undefined;
    return { ok: Boolean(candidate.ok), ...(detail !== undefined ? { detail } : {}) };
  }
  return { ok: false, detail: 'health() must return { ok, detail? } or a boolean.' };
}

/**
 * A central service registry used to manage runtime dependencies like database clients, queues, etc.
 *
 * Services added via `register()` are lifecycle services: they carry a
 * {@link ServiceStatus}, optional `dependsOn` declarations, and participate in
 * dependency-ordered startup resolution and reverse-ordered shutdown.
 * Entries added via `set()` stay plain values without lifecycle tracking.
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
  private readonly statuses = new Map<string, ServiceStatus>();
  private readonly dependencies = new Map<string, string[]>();
  private readonly healthContributors = new Map<string, HealthContributorEntry>();
  private readonly eventBus?: EventBusLike;
  /**
   * Global per-probe health budget in ms for both health paths
   * (contributors and lifecycle `health()`); wired from
   * `ops.healthContributorTimeoutMs`. Unset means no timeout (ADR-017/020).
   */
  private readonly defaultHealthTimeoutMs?: number;

  constructor(
    eventBus?: EventBusLike,
    opts?: { defaultHealthContributorTimeoutMs?: number }
  ) {
    this.eventBus = eventBus;
    this.defaultHealthTimeoutMs = opts?.defaultHealthContributorTimeoutMs;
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
   * Registers a new lifecycle service instance.
   * Throws if the service name is already registered.
   *
   * The service starts in status `starting`. Declare startup dependencies via
   * `{ dependsOn: [...] }`; `resolveStartupOrder()` validates the graph and
   * returns dependencies before dependents.
   */
  register<T>(name: string, instance: T, options?: ServiceRegisterOptions): void {
    if (this.services.has(name)) {
      throw new Error(`Service '${name}' is already registered.`);
    }
    const dependsOn = normalizeDependsOn(name, options?.dependsOn);
    this.store(name, instance);
    this.lifecycleNames.add(name);
    this.statuses.set(name, 'starting');
    this.dependencies.set(name, dependsOn);
    if (!this.hasLifecycleMethod(instance)) {
      console.warn(`Service '${name}' does not have shutdown or close method.`);
    }
    this.emit('expresto-server.services.registered', { name, dependsOn });
  }

  /**
   * Sets a service instance, overwriting existing value if present.
   * This behaves like Map.set and does not throw on duplicates.
   * Entries added via `set()` are treated as plain values: no lifecycle
   * warning on registration, no status tracking, silent skip during
   * `shutdownAll()` unless the value happens to expose `shutdown`/`close`
   * (those are still called).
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
    this.statuses.delete(name);
    this.dependencies.delete(name);
    this.emit('expresto-server.services.removed', { name, removed });
  }

  /**
   * Deletes a service and returns whether it was present.
   */
  delete(name: string): boolean {
    const removed = this.services.delete(name);
    this.lifecycleNames.delete(name);
    this.statuses.delete(name);
    this.dependencies.delete(name);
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
   * Current lifecycle status of a lifecycle service, or `undefined` for
   * plain `set()` entries and unknown names.
   */
  getStatus(name: string): ServiceStatus | undefined {
    return this.statuses.get(name);
  }

  /**
   * Assigns a lifecycle status and emits
   * `expresto-server.services.status.changed` on every actual change.
   * Throws for unknown names and for plain `set()` entries.
   */
  setStatus(name: string, status: ServiceStatus): void {
    if (!SERVICE_STATUSES.includes(status)) {
      throw new Error(`Unknown service status '${String(status)}'.`);
    }
    if (!this.lifecycleNames.has(name)) {
      throw new Error(
        this.services.has(name)
          ? `Service '${name}' was added via set() and has no lifecycle status.`
          : `Service '${name}' not found.`
      );
    }
    const from = this.statuses.get(name) ?? 'starting';
    if (from === status) {
      return;
    }
    this.statuses.set(name, status);
    this.emit('expresto-server.services.status.changed', { name, from, to: status });
  }

  /**
   * Describes every lifecycle service (name, status, dependsOn) in
   * registration order.
   */
  listStatuses(): ServiceStatusInfo[] {
    return Array.from(this.statuses.entries(), ([name, status]) => ({
      name,
      status,
      dependsOn: [...(this.dependencies.get(name) ?? [])],
    }));
  }

  /**
   * Resolves the startup order of all lifecycle services: dependencies
   * appear before their dependents; independent services keep registration
   * order. Fails closed with a clear error on unknown dependencies or cycles
   * — `createServer()` calls this after `LifecycleHook.STARTUP`, so an
   * invalid graph aborts server startup.
   */
  resolveStartupOrder(): string[] {
    const names = Array.from(this.lifecycleNames);
    for (const name of names) {
      for (const dep of this.dependencies.get(name) ?? []) {
        if (!this.lifecycleNames.has(dep)) {
          throw new Error(`Service '${name}' depends on unknown service '${dep}'.`);
        }
      }
    }

    const remaining = new Set(names);
    const order: string[] = [];
    while (remaining.size > 0) {
      const ready = names.filter(
        name =>
          remaining.has(name) &&
          (this.dependencies.get(name) ?? []).every(dep => !remaining.has(dep))
      );
      if (ready.length === 0) {
        const cycle = this.findCyclePath(remaining);
        throw new Error(`Service dependency cycle detected: ${cycle.join(' -> ')}.`);
      }
      for (const name of ready) {
        order.push(name);
        remaining.delete(name);
      }
    }
    return order;
  }

  /** DFS over the remaining (blocked) subgraph to extract one concrete cycle path. */
  private findCyclePath(remaining: Set<string>): string[] {
    const stack: string[] = [];
    const onStack = new Set<string>();
    const visited = new Set<string>();

    const visit = (node: string): string[] | undefined => {
      if (onStack.has(node)) {
        return [...stack.slice(stack.indexOf(node)), node];
      }
      if (visited.has(node)) {
        return undefined;
      }
      visited.add(node);
      onStack.add(node);
      stack.push(node);
      for (const dep of this.dependencies.get(node) ?? []) {
        if (!remaining.has(dep)) {
          continue;
        }
        const cycle = visit(dep);
        if (cycle) {
          return cycle;
        }
      }
      stack.pop();
      onStack.delete(node);
      return undefined;
    };

    for (const name of remaining) {
      const cycle = visit(name);
      if (cycle) {
        return cycle;
      }
    }
    return [];
  }

  /**
   * Collectively checks the optional `health()` method of every lifecycle
   * service. Services exposing `health()` are executed (a throwing `health()`
   * counts as failed). Services without `health()` are reported `ok` as long
   * as their tracked status is not `failed`. `detail` strings are authored by
   * service owners and must never contain secrets.
   *
   * Every `health()` call is bounded by the global health budget
   * (`ops.healthContributorTimeoutMs`, opt-in): a call that does not settle
   * in time is rated `ok: false` with the timeout as detail, and the
   * evaluation continues with the remaining services instead of hanging
   * (ADR-017 §4 semantics, extended to the service path by ADR-020).
   */
  async healthAll(): Promise<Record<string, ServiceHealthReport>> {
    const reports: Record<string, ServiceHealthReport> = {};
    for (const name of this.lifecycleNames) {
      const status = this.statuses.get(name) ?? 'failed';
      const instance = this.services.get(name);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const hasHealth = Boolean(instance && typeof (instance as any).health === 'function');
      if (!hasHealth) {
        reports[name] = {
          ok: status !== 'failed',
          checked: false,
          status,
          detail: `no health() method; derived from status '${status}'`,
        };
        continue;
      }
      try {
        const result = normalizeHealthResult(
          await this.runWithBudget(
            `service '${name}' health()`,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            () => (instance as any).health(),
            this.defaultHealthTimeoutMs
          )
        );
        reports[name] = {
          ok: result.ok,
          checked: true,
          status,
          ...(result.detail !== undefined ? { detail: result.detail } : {}),
        };
      } catch (err) {
        reports[name] = {
          ok: false,
          checked: true,
          status,
          detail: err instanceof Error ? err.message : String(err),
        };
      }
    }
    return reports;
  }

  /**
   * Registers (or replaces) a named {@link HealthContributor}. Contributors
   * appear next to lifecycle health in the ops `/__health` dependency report.
   * Fails closed on empty names or non-function contributors. An optional
   * `timeoutMs` bounds how long this contributor may take; without it the
   * global `ops.healthContributorTimeoutMs` applies (ADR-017).
   */
  addHealthContributor(
    name: string,
    contributor: HealthContributor,
    options?: HealthContributorOptions
  ): void {
    if (typeof name !== 'string' || name.length === 0) {
      throw new Error('Health contributor name must be a non-empty string.');
    }
    if (typeof contributor !== 'function') {
      throw new Error(`Health contributor '${name}' must be a function.`);
    }
    const timeoutMs = options?.timeoutMs;
    if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1)) {
      throw new Error(`Health contributor '${name}' timeoutMs must be a positive integer.`);
    }
    const replaced = this.healthContributors.has(name);
    this.healthContributors.set(name, { contributor, timeoutMs });
    this.emit('expresto-server.services.health_contributor.added', { name, replaced });
  }

  /**
   * Removes a health contributor; returns `true` when one was present.
   */
  removeHealthContributor(name: string): boolean {
    const removed = this.healthContributors.delete(name);
    this.emit('expresto-server.services.health_contributor.removed', { name, removed });
    return removed;
  }

  /**
   * Names of all registered health contributors (insertion order).
   */
  listHealthContributors(): string[] {
    return Array.from(this.healthContributors.keys());
  }

  /**
   * Runs every {@link HealthContributor} and returns
   * `Record<name, ServiceHealthResult>` in registration order. A contributor
   * that throws (or rejects) counts as failed with the error message as
   * detail; results are normalized exactly like `health()` results. A
   * contributor configured with a timeout that elapses before it settles is
   * rated failed with the timeout as detail; the run never waits for it
   * (ADR-017).
   */
  async healthContributions(): Promise<Record<string, ServiceHealthResult>> {
    const reports: Record<string, ServiceHealthResult> = {};
    for (const [name, entry] of this.healthContributors) {
      const timeoutMs = entry.timeoutMs ?? this.defaultHealthTimeoutMs;
      try {
        reports[name] = normalizeHealthResult(
          await this.runWithBudget(`health contributor '${name}'`, entry.contributor, timeoutMs)
        );
      } catch (err) {
        reports[name] = {
          ok: false,
          detail: err instanceof Error ? err.message : String(err),
        };
      }
    }
    return reports;
  }

  /**
   * Awaits `run`, optionally racing it against `timeoutMs`. The timer is
   * always cleared, and the losing promise is neutralized so a late
   * rejection can never surface as an unhandled rejection. Used by both
   * health paths (contributors and lifecycle `health()`, ADR-017/020);
   * `label` prefixes the timeout error message.
   */
  private runWithBudget(
    label: string,
    run: () => unknown,
    timeoutMs: number | undefined
  ): Promise<unknown> {
    const running = Promise.resolve().then(run);
    if (timeoutMs === undefined) {
      return running;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`${label} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });
    timeout.catch(() => undefined);
    return Promise.race([running, timeout]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }

  /**
   * Shutdown iteration order: lifecycle services in reverse startup order
   * (dependents before their dependencies), then plain `set()` entries in
   * reverse insertion order. Falls back to reversed registration order when
   * the dependency graph is invalid — shutdown stays best-effort.
   */
  private shutdownOrder(): string[] {
    let lifecycleOrder: string[];
    try {
      lifecycleOrder = this.resolveStartupOrder();
    } catch (err) {
      console.warn(
        `ServiceRegistry: dependency graph invalid during shutdown (${
          err instanceof Error ? err.message : String(err)
        }); falling back to registration order.`
      );
      lifecycleOrder = Array.from(this.lifecycleNames);
    }
    const plainNames = this.list().filter(name => !this.lifecycleNames.has(name));
    return [...[...lifecycleOrder].reverse(), ...[...plainNames].reverse()];
  }

  /**
   * Attempts to gracefully shut down all registered services.
   * Calls `shutdown` or `close` if available. Lifecycle services transition to
   * `stopped` (success) or `failed` (error) and are shut down in reverse
   * dependency order, so dependents stop before their dependencies.
   *
   * Note: Services are expected to implement `shutdown` or `close` methods for graceful cleanup,
   * but this is not enforced. If neither method is found, a warning is logged.
   */
  async shutdownAll(): Promise<void> {
    const serviceCount = this.services.size;
    this.emit('expresto-server.services.shutdown.started', { serviceCount });

    for (const name of this.shutdownOrder()) {
      const service = this.services.get(name);
      try {
        let method: 'shutdown' | 'close' | 'none' = 'none';

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (service && typeof (service as any).shutdown === 'function') {
          method = 'shutdown';
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await (service as any).shutdown();
          if (this.lifecycleNames.has(name)) {
            this.setStatus(name, 'stopped');
          }
          this.emit('expresto-server.services.shutdown.success', { name, method });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } else if (service && typeof (service as any).close === 'function') {
          method = 'close';
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await (service as any).close();
          if (this.lifecycleNames.has(name)) {
            this.setStatus(name, 'stopped');
          }
          this.emit('expresto-server.services.shutdown.success', { name, method });
        } else if (this.lifecycleNames.has(name)) {
          console.warn(`Service '${name}' does not have shutdown or close method.`);
          this.setStatus(name, 'stopped');
          this.emit('expresto-server.services.shutdown.skipped', { name, method });
        } else {
          // Plain value entry (e.g. data snapshot) — nothing to shut down.
          this.emit('expresto-server.services.shutdown.skipped', { name, method });
        }
      } catch (err) {
        console.error(`Error shutting down service '${name}':`, err);
        if (this.lifecycleNames.has(name)) {
          this.setStatus(name, 'failed');
        }
        this.emit('expresto-server.services.shutdown.error', {
          name,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    this.services.clear();
    this.lifecycleNames.clear();
    this.statuses.clear();
    this.dependencies.clear();
    this.healthContributors.clear();
    this.emit('expresto-server.services.shutdown.completed', { serviceCount });
  }
}
