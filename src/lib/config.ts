import fs from 'node:fs/promises';
import path from 'node:path';
import type { ValidateFunction } from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import middlewareConfigSchema from '../../middleware.config.schema.json';
import type { SchedulerConfig, SchedulerJobConfig } from './scheduler/types';

export type { SchedulerConfig, SchedulerJobConfig };

let validate: ValidateFunction | null = null;

function getValidator(): ValidateFunction {
  if (validate) return validate;

  const ajv = new Ajv2020({ allErrors: true });
  addFormats(ajv);

  validate = ajv.compile(middlewareConfigSchema);
  return validate;
}

export interface AuthConfig {
  jwt?: {
    enabled?: boolean;
    secret?: string;
    algorithm?: string;
    expiresIn?: string;
  };
  basic?: {
    enabled?: boolean;
    users?: Record<string, string> | Array<{ username: string; password: string }>;
  };
}

export interface WebsocketConfig {
  /**
   * Enables WebSocket support on the same HTTP server.
   */
  enabled?: boolean;

  /**
   * Socket.IO path. Defaults to `/socket.io`.
   */
  path?: string;

  /**
   * Optional CORS configuration for WebSockets.
   */
  cors?: {
    origin?: string | string[];
    methods?: string[];
  };

  /**
   * Optional rate limiting for WebSocket connections and messages.
   * Disabled by default; see docs/websocket.md and ADR-015.
   */
  rateLimit?: WebsocketRateLimitConfig;
}

export interface WebsocketRateLimitConfig {
  /**
   * Enables WebSocket rate limiting. Defaults to `false`
   * (no limits), keeping existing deployments byte-identical in behavior.
   */
  enabled?: boolean;

  /**
   * Fixed window in milliseconds shared by both limit dimensions.
   * Defaults to `60000`.
   */
  windowMs?: number;

  /**
   * Maximum non-reserved inbound messages per socket within `windowMs`.
   * Unset means unlimited messages.
   */
  maxMessagesPerSocket?: number;

  /**
   * Maximum concurrent authenticated connections per client IP.
   * Unset means unlimited connections.
   */
  maxConnectionsPerIp?: number;

  /**
   * Opt-in `x-forwarded-for` trust for the per-IP connection bucket,
   * following the express proxy-trust value vocabulary but never a
   * boolean: named groups (`loopback`, `linklocal`, `private`), exact
   * IPv4/IPv6 addresses or CIDRs. Unset (default) keys the bucket on the
   * socket address and ignores the header entirely (EXPSTO-HARDEN F4).
   */
  trustProxy?: string | string[];

  /**
   * What to do when a socket exceeds `maxMessagesPerSocket`:
   * `disconnect` closes the socket, `drop` keeps it open and discards
   * messages over the limit. Defaults to `disconnect`.
   *
   * The connection scope always rejects the handshake (no socket exists yet).
   */
  action?: 'disconnect' | 'drop';
}

export interface OpsConfig {
  enabled?: boolean;
  secure?: 'none' | 'basic' | 'jwt';
  /**
   * Global per-probe health budget (milliseconds) for both health paths:
   * every health contributor and every lifecycle service `health()` call is
   * raced against it. A probe that does not settle within this budget is
   * rated failed with the timeout as detail, so `/__health` keeps answering
   * even when one probe hangs (ADR-017, extended to the service path by
   * ADR-020). Unset means no timeout; a contributor's own
   * `addHealthContributor(name, fn, { timeoutMs })` overrides this default
   * for that contributor.
   */
  healthContributorTimeoutMs?: number;
}

export interface ClusterConfig {
  /**
   * Enables the multi-process runtime when the bundled CLI bootstrap is used.
   *
   * `createServer()` itself never forks workers. Cluster mode is activated by
   * the direct runtime bootstrap (`dist/index.js` / `startConfiguredRuntime()`).
   */
  enabled?: boolean;

  /**
   * Number of worker processes to spawn. Defaults to the number returned by
   * `os.availableParallelism()`.
   */
  workers?: number;

  /**
   * Whether the primary process should respawn workers after unexpected exits.
   * Defaults to `true`.
   */
  respawn?: boolean;

  /**
   * Maximum number of automatic restarts per worker slot before the primary
   * aborts the clustered runtime. Defaults to the configured worker count.
   */
  maxRestarts?: number;

  /**
   * Grace period for worker shutdown before the primary escalates to SIGKILL.
   * Defaults to `10000`.
   */
  workerShutdownTimeoutMs?: number;
}

export interface PluginConfig {
  /**
   * Optional human-readable plugin name used for logs and diagnostics.
   * Defaults to the configured module specifier.
   */
  name?: string;

  /**
   * Node module specifier or local module path for the plugin entrypoint.
   *
   * Relative paths are resolved from the config file directory when
   * `createServer()` receives a config path, otherwise from `process.cwd()`.
   */
  module: string;

  /**
   * Allows shipping a plugin definition in config while leaving it disabled.
   * Defaults to `true`.
   */
  enabled?: boolean;

  /**
   * Opaque plugin-specific options passed through to the plugin context.
   */
  options?: Record<string, unknown>;
}

export interface AppConfig {
  port: number;
  host?: string;
  contextRoot: string;
  controllersPath: string;
  log: {
    access: string;
    application: string;
    level: string;
    traceRequests?: boolean;
    /**
     * Logical service name attached as the structured `service` field to
     * every framework log line (EXPSTO-6). Omitted when unset.
     */
    service?: string;
  };
  cors?: { enabled?: boolean; options?: Record<string, unknown> };
  helmet?: { enabled?: boolean; options?: Record<string, unknown> };
  rateLimit?: {
    enabled?: boolean;
    options: Record<string, unknown>;
  };
  websocket?: WebsocketConfig;
  auth?: AuthConfig;
  cluster?: ClusterConfig;
  metrics?: {
    enabled?: boolean;
    endpoint?: string;
  };
  ops?: OpsConfig;
  telemetry?: {
    /** enable/disable OpenTelemetry HTTP span creation (default: false) */
    enabled?: boolean;
    /** logical service name (only used as span attribute; SDK init bleibt beim Host) */
    serviceName?: string;
  };
  scheduler?: SchedulerConfig;
  plugins?: PluginConfig[];
}

/**
 * Loads and validates middleware configuration from JSON file.
 */
export async function loadConfig(configPath: string): Promise<AppConfig> {
  // The config path is an operator-supplied CLI/startup argument, not untrusted
  // input; resolving it relative to the process cwd is the documented behavior.
  const file = await fs.readFile(path.resolve(configPath), 'utf-8'); // NOSONAR
  const config = JSON.parse(file);

  const validator = getValidator();
  if (!validator(config)) {
    const errors = validator.errors?.map(err => `${err.instancePath} ${err.message}`).join('; ');
    throw new Error(`Configuration validation failed: ${errors}`);
  }

  // ✅ safe cast after schema validation
  const validatedConfig = config as AppConfig;
  applyEnvironmentOverrides(validatedConfig);
  return validatedConfig;
}

/**
 * Umgebungs-Overrides für Deployment-Tauglichkeit.
 * PORT und HOST schlagen die Config-Datei (Konvention: Umgebung > Datei).
 */
export function applyEnvironmentOverrides(config: AppConfig): void {
  const port = process.env.PORT;
  if (port !== undefined && port !== '') {
    const parsed = Number(port);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      throw new Error(`Invalid PORT environment variable: '${port}'`);
    }
    config.port = parsed;
  }

  const host = process.env.HOST;
  if (host !== undefined && host !== '') {
    config.host = host;
  }
}

let config: AppConfig | undefined = undefined;

/**
 * Initializes and validates the configuration once at startup.
 */
export async function initConfig(configPath: string): Promise<void> {
  config = await loadConfig(configPath);
}

/**
 * Returns the validated configuration after initialization.
 * Throws if not yet initialized.
 */
export function getConfig(): AppConfig {
  if (!config) {
    throw new Error('Configuration not initialized. Call initConfig() first.');
  }
  return config;
}
