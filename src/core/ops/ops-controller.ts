/**
 * Ops Controller
 *
 * Read-only endpoints for operations and debugging.
 *
 * Design goals:
 * - Safe by default (redacts secrets via config-reader).
 * - No hard dependency on the bootstrap code.
 *   Optional integrations are accessed via `req.app.locals`.
 * - Deterministic and stable response shapes for tests and tooling.
 * - Emits ops events when an EventBus is available.
 *
 * Optional app.locals used:
 * - `app.locals.eventBus`: EventBus-like object with `emit(event, payload)`
 * - `app.locals.services`: ServiceRegistry-like object with `getAll()` and
 *   optional lifecycle methods (`listStatuses`, `healthAll`,
 *   `healthContributions`)
 * - `app.locals.config`: Config-like object with `log.application` / `log.access`
 * - `app.locals.logger`: logger bundle with `app` / `access` categories whose
 *   `level` property can be read and assigned (used by `/__loglevel`)
 */
import express from 'express';
import path from 'node:path';

import { createEventPayload, type StableEventBus } from '../../lib/events';
import { getConfig as getLoadedConfig } from '../../lib/config';
import { routeRegistry } from '../../lib/routing/route-registry';
import { readLogTail } from './log-reader';

// Express router mounted under the configured contextRoot (e.g. /api).
export const opsController = express.Router();

// ------------------------------------------------------------
// Optional integrations (kept deliberately loose)
// ------------------------------------------------------------

/**
 * Minimal EventBus contract used by this controller.
 *
 * We intentionally do not import the concrete EventBus class here to avoid
 * circular dependencies and to keep the ops controller usable in tests.
 */
type EventBusLike = {
  emit: StableEventBus['emit'];
};

/**
 * Minimal ServiceRegistry contract.
 *
 * The bootstrap may attach the real ServiceRegistry to `app.locals.services`.
 * Only `getAll()` is required; the lifecycle/health methods are optional so
 * plain test doubles keep working.
 */
type ServicesLike = {
  getAll: () => Record<string, unknown>;
  listStatuses?: () => Array<{ name: string; status: string; dependsOn: string[] }>;
  healthAll?: () => Promise<Record<string, ServiceHealthLike>>;
  healthContributions?: () => Promise<Record<string, { ok: boolean; detail?: string }>>;
};

/** Health report shape as produced by ServiceRegistry.healthAll(). */
type ServiceHealthLike = {
  ok: boolean;
  checked?: boolean;
  status?: string;
  detail?: string;
};

/**
 * Minimal logger bundle contract for `/__loglevel`.
 *
 * The bootstrap attaches the log4js-backed `AppLogger` to `app.locals.logger`.
 * Levels are read/written through the `level` property: log4js returns a
 * `Level` object (`{ levelStr }`) from the getter and accepts a level name
 * string on the setter; plain test doubles may use a plain string instead.
 */
type LogLevelLoggerLike = {
  level?: string | { levelStr?: string };
};

type LoggerLike = {
  app?: LogLevelLoggerLike;
  access?: LogLevelLoggerLike;
};

/**
 * Minimal config contract for resolving log file locations.
 */
type ConfigLike = {
  log?: {
    application?: string;
    access?: string;
  };
};

type ClusterInfoLike = {
  configured?: boolean;
  active?: boolean;
  role?: string;
  primaryPid?: number;
  workerId?: number;
  workerOrdinal?: number;
  workerCount?: number;
  schedulerLeader?: boolean;
};

/**
 * Retrieve an optional EventBus from `app.locals`.
 *
 * When present, ops endpoints emit namespaced events such as:
 * - expresto-server.ops.health_read
 * - expresto-server.ops.routes_read
 * - expresto-server.ops.config_read / expresto-server.ops.config_error
 * - expresto-server.ops.logs_read / expresto-server.ops.logs_error / expresto-server.ops.logs_not_found
 */
function getEventBus(req: express.Request): EventBusLike | undefined {
  // The bootstrap may attach the EventBus to app.locals.
  // We keep this optional so ops endpoints remain usable in tests/standalone.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (req.app.locals as any).eventBus as EventBusLike | undefined;
}

/**
 * Retrieve an optional ServiceRegistry from `app.locals`.
 *
 * Used to:
 * - list registered services in `__health`
 * - prefer precomputed route metadata in `__routes` (single source of truth)
 */
function getServices(req: express.Request): ServicesLike | undefined {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (req.app.locals as any).services as ServicesLike | undefined;
}

/**
 * Retrieve an optional config object from `app.locals`.
 *
 * Used to resolve configured log file paths and as the primary config
 * source for `/__config` (singleton as fallback, EXPSTO-F2).
 */
function getConfig(req: express.Request): ConfigLike | undefined {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (req.app.locals as any).config as ConfigLike | undefined;
}

/**
 * Retrieve optional cluster metadata from `app.locals`.
 *
 * This is populated by the main bootstrap so ops responses can make it explicit
 * when a request was served by a cluster worker instead of pretending the
 * response is globally aggregated.
 */
function getClusterInfo(req: express.Request): ClusterInfoLike | undefined {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (req.app.locals as any).cluster as ClusterInfoLike | undefined;
}

/**
 * Retrieve the optional logger bundle from `app.locals`.
 *
 * Populated by the bootstrap; required by `/__loglevel`.
 */
function getLogger(req: express.Request): LoggerLike | undefined {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (req.app.locals as any).logger as LoggerLike | undefined;
}

/**
 * Collects the dependency health report for `/__health`:
 * lifecycle services (via `healthAll()`) first, then explicit
 * {@link HealthContributor} contributions (via `healthContributions()`).
 * Only ok/status/checked/detail cross this boundary; service instances and
 * their fields are never serialized.
 */
async function collectHealthDependencies(
  services: ServicesLike | undefined
): Promise<Record<string, HealthDependency>> {
  const dependencies: Record<string, HealthDependency> = {};
  if (!services) {
    return dependencies;
  }

  const reports = (await services.healthAll?.()) ?? {};
  for (const [name, report] of Object.entries(reports)) {
    dependencies[name] = {
      ok: Boolean(report.ok),
      source: 'service',
      ...(report.status !== undefined ? { status: report.status } : {}),
      ...(report.checked !== undefined ? { checked: report.checked } : {}),
      ...(report.detail !== undefined ? { detail: report.detail } : {}),
    };
  }

  const contributions = (await services.healthContributions?.()) ?? {};
  for (const [name, contribution] of Object.entries(contributions)) {
    dependencies[name] = {
      ok: Boolean(contribution.ok),
      source: 'contributor',
      ...(contribution.detail !== undefined ? { detail: contribution.detail } : {}),
    };
  }

  return dependencies;
}

/** One entry of the `/__health` dependency report. */
interface HealthDependency {
  ok: boolean;
  /** Where the report comes from: lifecycle service or explicit contributor. */
  source: 'service' | 'contributor';
  status?: string;
  checked?: boolean;
  detail?: string;
}

/**
 * Redacts secret-like config values before they are exposed via `GET /__config`.
 *
 * Rules:
 * - Keys containing `secret`, `password`, `token`, `key` are masked.
 * - Special case: `auth.basic.users` is a username->password map, therefore
 *   all values below that path are masked even though the keys are usernames.
 */
const SECRET_KEY_PATTERN = /(secret|password|token|key)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBasicAuthUsersPath(path: string[]): boolean {
  return path.join('.') === 'auth.basic.users';
}

function maskBasicAuthUsers(users: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(users).map(user => [user, '***']));
}

function redactObject(obj: Record<string, unknown>, path: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_KEY_PATTERN.test(k)) {
      out[k] = v;
      if (v != null) {
        out[k] = '***';
      }
      continue;
    }

    out[k] = redact(v, [...path, k]);
  }

  return out;
}

function redact(value: unknown, path: string[] = []): unknown {
  // Special case: basic auth user map -> always mask values
  if (isBasicAuthUsersPath(path) && isRecord(value)) {
    return maskBasicAuthUsers(value);
  }

  if (Array.isArray(value)) {
    return value.map((v, i) => redact(v, [...path, String(i)]));
  }

  if (isRecord(value)) {
    return redactObject(value, path);
  }

  return value;
}

/**
 * GET /__health
 *
 * Health probe with liveness/readiness detail and dependency status.
 *
 * Response:
 * - status: "ok" when every dependency is healthy, "unhealthy" otherwise
 * - uptime: process uptime in seconds
 * - services: names of registered services (if ServiceRegistry is available)
 * - liveness: process-level aliveness; reaching this handler proves the
 *   event loop serves requests, so `alive` is always true here. Dependencies
 *   never fail liveness (a restart would not fix a failing database).
 * - readiness: ready only when every dependency (lifecycle service or health
 *   contributor) reports `ok`; `failedDependencies` lists the failing names.
 * - dependencies: per-name health from `healthAll()` (source `service`) and
 *   `healthContributions()` (source `contributor`); instances are never
 *   serialized, only ok/status/checked/detail. Detail strings are
 *   owner-authored and must not contain secrets.
 *
 * HTTP status: 200 while all dependencies are ok, 503 once any dependency
 * fails (red result for orchestrators and load balancers).
 *
 * Emits: expresto-server.ops.health_read
 */
opsController.get('/__health', async (req, res) => {
  const services = getServices(req);
  const serviceNames = services ? Object.keys(services.getAll()) : [];
  const cluster = getClusterInfo(req);

  const dependencies = await collectHealthDependencies(services);
  const failedDependencies = Object.entries(dependencies)
    .filter(([, dep]) => !dep.ok)
    .map(([name]) => name);
  const ready = failedDependencies.length === 0;

  getEventBus(req)?.emit(
    'expresto-server.ops.health_read',
    createEventPayload('ops-controller', {
      endpoint: '/__health',
      services: serviceNames,
      cluster,
      status: ready ? 'ok' : 'unhealthy',
      failedDependencies,
    })
  );

  res.status(ready ? 200 : 503).json({
    status: ready ? 'ok' : 'unhealthy',
    uptime: process.uptime(),
    pid: process.pid,
    services: serviceNames,
    cluster,
    liveness: { alive: true },
    readiness: { ready, failedDependencies },
    dependencies,
  });
});

/**
 * GET /__services
 *
 * Registry inventory for ops: every registry entry with its kind and, for
 * lifecycle services, status, dependencies, and aggregated health.
 *
 * Response: `{ services: [...] }` where each entry is
 * - lifecycle: `{ name, kind: "lifecycle", status, dependsOn, health? }`
 * - plain `set()` entries: `{ name, kind: "plain" }`
 *
 * Service instances are never serialized; only the metadata above crosses
 * this boundary. Falls back gracefully when the attached registry lacks
 * lifecycle methods (plain test doubles).
 *
 * Emits: expresto-server.ops.services_read
 */
opsController.get('/__services', async (req, res) => {
  const services = getServices(req);
  const all = services ? services.getAll() : {};
  const statusByName = new Map(
    (services?.listStatuses?.() ?? []).map(info => [info.name, info])
  );
  const health = (await services?.healthAll?.()) ?? {};

  const entries = Object.keys(all).map(name => {
    const info = statusByName.get(name);
    if (!info) {
      return { name, kind: 'plain' as const };
    }
    return {
      name,
      kind: 'lifecycle' as const,
      status: info.status,
      dependsOn: info.dependsOn,
      ...(health[name] !== undefined ? { health: health[name] } : {}),
    };
  });

  getEventBus(req)?.emit(
    'expresto-server.ops.services_read',
    createEventPayload('ops-controller', {
      endpoint: '/__services',
      count: entries.length,
    })
  );

  res.json({ services: entries });
});

/**
 * GET /__routes
 *
 * Returns the currently registered HTTP routes.
 *
 * Preferred source: ServiceRegistry (app.locals.services.getAll().routes)
 * - This is the single source of truth because controllers are loaded during bootstrap.
 * Fallback source: routeRegistry (used in tests/standalone scenarios)
 *
 * Response is an array of:
 * - method: HTTP method (lowercase)
 * - path: full route path (including contextRoot)
 * - secure: "jwt" | "basic" | "none"
 * - source: origin identifier (e.g. controller file), defaults to "unknown"
 *
 * Emits: expresto-server.ops.routes_read (includes which source was used)
 */
opsController.get('/__routes', (req, res) => {
  const services = getServices(req);

  // Prefer routes provided via ServiceRegistry (set during bootstrap)
  const serviceRoutes = services?.getAll()?.routes as
    | Array<{ method: string; path: string; secure: string; source?: string }>
    | undefined;

  const routes =
    serviceRoutes ??
    routeRegistry.getRoutes().map(r => ({
      method: r.method,
      path: r.path,
      secure: r.secure,
      source: r.source ?? 'unknown',
    }));

  const routesSource = serviceRoutes ? 'service-registry' : 'route-registry';

  getEventBus(req)?.emit('expresto-server.ops.routes_read', {
    ...createEventPayload('ops-controller', {
      endpoint: '/__routes',
      count: routes.length,
      routeSource: routesSource,
    }),
    source: routesSource,
  });

  res.json(routes);
});

/**
 * GET /__config
 *
 * Returns the active configuration in a form that is safe to expose.
 * The implementation uses a local path-aware `redact()` helper which masks
 * secret-like keys and special cases such as `auth.basic.users`.
 *
 * Config source (EXPSTO-F2): prefer `app.locals.config` like every other ops
 * handler, so object-based `createServer(config)` bootstraps work without a
 * config singleton; fall back to the singleton for standalone mounts.
 *
 * Emits:
 * - expresto-server.ops.config_read on success
 * - expresto-server.ops.config_error on failure
 */
opsController.get('/__config', (req, res) => {
  try {
    const cfg = redact(getConfig(req) ?? getLoadedConfig());

    getEventBus(req)?.emit(
      'expresto-server.ops.config_read',
      createEventPayload('ops-controller', { endpoint: '/__config' })
    );

    res.json(cfg);
  } catch (err) {
    getEventBus(req)?.emit(
      'expresto-server.ops.config_error',
      createEventPayload('ops-controller', {
        endpoint: '/__config',
        error: String(err),
      })
    );

    res.status(500).json({ error: `Could not read config: ${String(err)}` });
  }
});

/**
 * GET /__logs/:type
 *
 * Reads the tail of a log file.
 *
 * Params:
 * - type: "application" | "access"
 * Query:
 * - lines: number of lines to return (defaults to 50)
 *
 * Log file resolution:
 * - Prefer config paths from app.locals.config.log.{application|access}
 * - Fallback to ./logs/{type}.log (useful in tests)
 *
 * Emits:
 * - expresto-server.ops.logs_read on success
 * - expresto-server.ops.logs_error on read errors
 * - expresto-server.ops.logs_not_found when type is invalid
 */
opsController.get('/__logs/:type', async (req, res) => {
  const { type } = req.params;
  const lines = Number.parseInt(req.query.lines as string, 10);
  const lineCount = Number.isFinite(lines) && lines > 0 ? lines : 50;

  const eventBus = getEventBus(req);

  if (!['application', 'access'].includes(type)) {
    eventBus?.emit('expresto-server.ops.logs_not_found', {
      ...createEventPayload('ops-controller'),
      endpoint: '/__logs/:type',
      type,
      lines: lineCount,
      status: 400,
    });

    return res.status(400).json({
      error: {
        code: 'INVALID_LOG_TYPE',
        message: 'unknown log type',
      },
    });
  }

  const cfg = getConfig(req);

  let configuredPath: string | undefined;
  if (type === 'application') {
    configuredPath = cfg?.log?.application;
  } else if (type === 'access') {
    configuredPath = cfg?.log?.access;
  } else {
    configuredPath = undefined;
  }

  // Fallback to the conventional local logs folder for tests/standalone.
  const filePath = configuredPath ?? path.join('logs', `${type}.log`);

  try {
    const content = await readLogTail(filePath, lineCount);
    eventBus?.emit('expresto-server.ops.logs_read', {
      ...createEventPayload('ops-controller'),
      endpoint: '/__logs/:type',
      type,
      lines: lineCount,
    });
    res.type('text/plain').send(content);
  } catch (err) {
    eventBus?.emit('expresto-server.ops.logs_error', {
      ...createEventPayload('ops-controller'),
      endpoint: '/__logs/:type',
      type,
      lines: lineCount,
      error: String(err),
    });
    res.status(500).json({ error: `Could not read log: ${String(err)}` });
  }
});

/**
 * Accepted runtime log levels (log4js category levels, case-insensitive).
 */
const LOG_LEVELS = ['off', 'fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const;

function currentLevel(logger: LogLevelLoggerLike | undefined): string | undefined {
  const level = logger?.level;
  if (typeof level === 'string') {
    return level;
  }
  if (level && typeof level === 'object' && typeof level.levelStr === 'string') {
    return level.levelStr;
  }
  return undefined;
}

/**
 * Shared precondition for `/__loglevel`: the bootstrap must have attached a
 * logger bundle with both categories. Fail-closed with 503 when missing.
 */
function requireLogger(req: express.Request): LoggerLike | undefined {
  const logger = getLogger(req);
  if (logger?.app && logger?.access) {
    return logger;
  }
  return undefined;
}

/**
 * GET /__loglevel
 *
 * Current runtime log levels of the framework logger categories.
 *
 * Response: `{ application: string, access: string }`
 *
 * Returns 503 LOGLEVEL_UNAVAILABLE when no logger bundle is attached.
 *
 * Emits: expresto-server.ops.loglevel_read
 */
opsController.get('/__loglevel', (req, res) => {
  const logger = requireLogger(req);
  if (!logger) {
    return res.status(503).json({
      error: {
        code: 'LOGLEVEL_UNAVAILABLE',
        message: 'no logger bundle attached (app.locals.logger)',
      },
    });
  }

  getEventBus(req)?.emit(
    'expresto-server.ops.loglevel_read',
    createEventPayload('ops-controller', { endpoint: '/__loglevel' })
  );

  res.json({
    application: currentLevel(logger.app),
    access: currentLevel(logger.access),
  });
});

/**
 * PUT /__loglevel
 *
 * Sets the runtime log level of both framework categories at once.
 *
 * Body: `{ "level": "debug" }` — one of off/fatal/error/warn/info/debug/trace
 * (case-insensitive). The change is runtime-only: it is not persisted and the
 * configured `log.level` applies again after a restart.
 *
 * Responses:
 * - 200 `{ application, access }` with the levels actually in effect
 * - 400 INVALID_LOG_LEVEL for a missing/unknown level
 * - 503 LOGLEVEL_UNAVAILABLE when no logger bundle is attached
 *
 * Emits:
 * - expresto-server.ops.loglevel_changed on success (from/to)
 * - expresto-server.ops.loglevel_error on invalid level
 */
opsController.put('/__loglevel', (req, res) => {
  const logger = requireLogger(req);
  if (!logger) {
    return res.status(503).json({
      error: {
        code: 'LOGLEVEL_UNAVAILABLE',
        message: 'no logger bundle attached (app.locals.logger)',
      },
    });
  }

  const requested = (req.body as { level?: unknown } | undefined)?.level;
  const level = typeof requested === 'string' ? requested.toLowerCase() : '';
  if (!(LOG_LEVELS as readonly string[]).includes(level)) {
    getEventBus(req)?.emit(
      'expresto-server.ops.loglevel_error',
      createEventPayload('ops-controller', {
        endpoint: '/__loglevel',
        requested: String(requested ?? ''),
        status: 400,
      })
    );
    return res.status(400).json({
      error: {
        code: 'INVALID_LOG_LEVEL',
        message: `level must be one of: ${LOG_LEVELS.join(', ')}`,
      },
    });
  }

  const from = {
    application: currentLevel(logger.app),
    access: currentLevel(logger.access),
  };
  if (logger.app) {
    logger.app.level = level;
  }
  if (logger.access) {
    logger.access.level = level;
  }
  const to = {
    application: currentLevel(logger.app),
    access: currentLevel(logger.access),
  };

  getEventBus(req)?.emit(
    'expresto-server.ops.loglevel_changed',
    createEventPayload('ops-controller', {
      endpoint: '/__loglevel',
      from,
      to,
    })
  );

  res.json(to);
});
