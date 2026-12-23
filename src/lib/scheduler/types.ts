export type SchedulerMode = 'attached' | 'standalone';

/** Backoff strategy between retry attempts of the same job run. */
export type SchedulerBackoffMode = 'fixed' | 'exponential';

/**
 * Retry backoff for one job run (docs/scheduler.md → "Reliability").
 *
 * - `fixed`: every delay equals `baseMs`.
 * - `exponential`: the delay before attempt `n + 1` is `baseMs * 2^(n - 1)`,
 *   capped at `maxMs` when set.
 */
export interface SchedulerJobBackoffConfig {
  /** Backoff strategy. Defaults to `fixed`. */
  mode?: SchedulerBackoffMode;
  /** Base delay in milliseconds (>= 0). */
  baseMs: number;
  /** Optional upper bound for the computed delay in milliseconds. */
  maxMs?: number;
}

export interface SchedulerJobConfig {
  enabled: boolean;
  cron: string; // Cron-Syntax, z.B. "*/5 * * * *"
  module: string; // Pfad oder Service-Key des Job-Moduls
  timezone?: string; // optional override
  leaderOnly?: boolean; // nur auf Leader/Single-Instance (Cluster/Container)
  /** Per-attempt execution timeout in milliseconds; the attempt is aborted when exceeded. */
  timeout?: number;
  /** Number of retry attempts after the first failed attempt (0 disables retries). */
  retry?: number;
  /** Backoff between retry attempts; only meaningful together with `retry`. */
  backoff?: SchedulerJobBackoffConfig;
  options?: Record<string, unknown>;
}

export interface SchedulerConfig {
  enabled: boolean;
  mode?: SchedulerMode; // default: 'attached'
  timezone?: string; // default: process TZ
  /**
   * Service key or module path of a `SchedulerLockProvider` consulted for
   * `leaderOnly` jobs (docs/scheduler.md → "Lock / Leader Contract").
   */
  lockProvider?: string;
  jobs: Record<string, SchedulerJobConfig>;
}

/**
 * Public contract for external leader election / distributed locks
 * (docs/scheduler.md → "Lock / Leader Contract").
 *
 * Resolution follows the same rules as `scheduler.jobs.<name>.module`:
 * first a ServiceRegistry lookup by key, then a module-path import.
 */
export interface SchedulerLockProvider {
  /** Optional id used for logging. */
  id?: string;
  /** `true` while this instance may execute `leaderOnly` jobs. */
  isLeader(): boolean | Promise<boolean>;
}

export interface SchedulerModule {
  /** Eindeutige ID/Name des Moduls (z.B. 'cleanup') */
  id: string;
  /** Wird bei Trigger ausgeführt – MUSS async-sicher sein */
  run(ctx: HookContext, options?: Record<string, unknown>): Promise<void>;
}

/** Kontext für Job-Ausführung — identisch zum Framework-Hook-Kontext. */
export type HookContext = import('../hooks').HookContext;
