import type { Server as HttpServer } from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import rateLimitMiddleware from 'express-rate-limit';
import helmet from 'helmet';
import log4js from 'log4js';
import type { Server as SocketIOServer } from 'socket.io';
import { AppConfig, initConfig, getConfig } from './lib/config';
import { resolveClusterRuntimeInfo } from './lib/cluster/context';
import { validateClusterRuntimeConfig } from './lib/cluster/runtime';
import { ControllerLoader } from './lib/controller-loader';
import { HttpError } from './lib/errors';
import { createEventPayload, EventBus } from './lib/events';
import { HookContext, hookManager, LifecycleHook } from './lib/hooks';
import {
  updateClusterMetrics,
  createPrometheusRouter,
  prometheusMiddleware,
  updateServiceMetrics,
} from './lib/monitoring';
import { otelMiddleware } from './lib/otel';
import { startConfiguredRuntime } from './lib/runtime-cli';
import { startScheduler, stopScheduler } from './lib/scheduler/runtime';
import { SecurityProvider } from './lib/security';
import { ServiceRegistry } from './lib/services/service-registry';
import { setupLogger } from './lib/setupLogger';
import {
  areOpsEnabled,
  getOpsSecurityMode,
  validateRuntimeSecurityConfig,
} from './lib/security/runtime-config';
import type { AppLogger } from './lib/logger';
import { createStructuredLogger } from './lib/logger';
import {
  requestContextMiddleware,
  resolveRequestId,
  type RequestWithId,
} from './lib/request-context';
import { PluginRuntime } from './lib/plugins/runtime';
import { WebSocketManager } from './lib/websocket/websocket-manager';
import { opsController } from './core/ops/ops-controller';

export type {
  AppConfig,
  AuthConfig,
  ClusterConfig,
  OpsConfig,
  PluginConfig,
  SchedulerConfig,
  SchedulerJobConfig,
  WebsocketConfig,
  WebsocketRateLimitConfig,
} from './lib/config';
// EXPSTO-F2: expose initConfig so object-based bootstraps can initialize the
// config singleton explicitly (e.g. for standalone ops mounts or lib/config
// consumers); createServer(path) keeps doing it implicitly.
export { initConfig } from './lib/config';
export { EventBus, createEventPayload } from './lib/events';
export type {
  AnyEventHandler,
  EventBusOptions,
  EventHandler,
  ListenerErrorPayload,
  StandardEventPayload,
  StableEventBus,
} from './lib/events';
export { HookManager, hookManager, LifecycleHook } from './lib/hooks';
export type { HookContext } from './lib/hooks';
export type { AppLogger } from './lib/logger';
export { createStructuredLogger, buildStructuredPayload } from './lib/logger';
export type { LogFields, StructuredLogger } from './lib/logger';
export {
  getRequestId,
  resolveRequestId,
  REQUEST_ID_HEADER,
  MAX_REQUEST_ID_LENGTH,
} from './lib/request-context';
export type { RequestWithId } from './lib/request-context';
export type {
  ControllerDefinition,
  ControllerHandler,
  HttpMethod,
} from './lib/controller-loader';
export {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  HttpError,
  InternalServerError,
  NotFoundError,
  UnauthorizedError,
} from './lib/errors';
export { ServiceRegistry } from './lib/services/service-registry';
export type {
  HealthContributor,
  HealthContributorOptions,
  ServiceHealthReport,
  ServiceHealthResult,
  ServiceRegisterOptions,
  ServiceStatus,
  ServiceStatusInfo,
} from './lib/services/service-registry';
export type {
  ExprestoPlugin,
  ExprestoPluginCleanup,
  ExprestoPluginContext,
  ExprestoPluginSetupResult,
  PluginHookAccess,
  PluginServiceAccess,
} from './lib/plugins/runtime';
export { signToken, verifyToken } from './lib/security/jwt';
export type { SupportedHmacAlg } from './lib/security/jwt';
export type {
  SchedulerBackoffMode,
  SchedulerJobBackoffConfig,
  SchedulerLockProvider,
  SchedulerMode,
  SchedulerModule,
} from './lib/scheduler/types';
export type { ExtHandler, ExtNext, ExtRequest, ExtResponse, SecurityMode } from './lib/types';

export interface ExprestoRuntime {
  app: express.Express;
  config: AppConfig;
  logger: AppLogger;
  hookManager: typeof hookManager;
  eventBus: EventBus;
  services: ServiceRegistry;
  /**
   * Returns the shared Socket.IO server after `runtime.app.listen(...)` has
   * been called with `websocket.enabled=true`.
   *
   * Returns `undefined` when WebSockets are disabled or when no HTTP server has
   * been started for this runtime.
   */
  getSocketServer: () => SocketIOServer | undefined;
}

type BasicAuthUsers = NonNullable<NonNullable<NonNullable<AppConfig['auth']>['basic']>['users']>;
type Log4jsWithShutdown = typeof log4js & { shutdown?: (callback: () => void) => void };
type RuntimeProcessHandlers = {
  unhandledRejection: (reason: unknown) => void;
  uncaughtException: (error: Error) => void;
  SIGINT: () => void;
  SIGTERM: () => void;
};

let activeRuntimeProcessHandlers: RuntimeProcessHandlers | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function getErrorStatus(err: unknown): number {
  if (err instanceof HttpError) {
    return err.status;
  }
  if (isRecord(err) && typeof err.status === 'number') {
    return err.status;
  }
  return 500;
}

function getErrorCode(err: unknown): string | undefined {
  if (isRecord(err) && typeof err.code === 'string') {
    return err.code;
  }
  return undefined;
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (isRecord(err) && typeof err.message === 'string') {
    return err.message;
  }
  return 'Internal Server Error';
}

function installRuntimeProcessHandlers(handlers: RuntimeProcessHandlers): void {
  if (activeRuntimeProcessHandlers) {
    process.off('unhandledRejection', activeRuntimeProcessHandlers.unhandledRejection);
    process.off('uncaughtException', activeRuntimeProcessHandlers.uncaughtException);
    process.off('SIGINT', activeRuntimeProcessHandlers.SIGINT);
    process.off('SIGTERM', activeRuntimeProcessHandlers.SIGTERM);
  }

  process.on('unhandledRejection', handlers.unhandledRejection);
  process.on('uncaughtException', handlers.uncaughtException);
  process.on('SIGINT', handlers.SIGINT);
  process.on('SIGTERM', handlers.SIGTERM);
  activeRuntimeProcessHandlers = handlers;
}

/**
 * Creates and configures the expresto-server runtime asynchronously.
 * @param configInput Path to the middleware config JSON file or an AppConfig object.
 */
export async function createServer(configInput: string | AppConfig): Promise<ExprestoRuntime> {
  // Load configuration
  let config: AppConfig;
  let configDirectory = process.cwd();
  if (typeof configInput === 'string') {
    const resolvedConfigPath = path.resolve(configInput);
    await initConfig(resolvedConfigPath);
    config = getConfig();
    configDirectory = path.dirname(resolvedConfigPath);
  } else {
    config = configInput;
  }

  validateClusterRuntimeConfig(config);
  validateRuntimeSecurityConfig(config);

  // Initialize logger, hooks, events, services
  const logger = setupLogger(config);

  // Mask sensitive config values before logging (supports both array and map forms)
  function maskConfigForLog(cfg: AppConfig): AppConfig {
    const maskUsers = (users: BasicAuthUsers | undefined): BasicAuthUsers | undefined => {
      // If array of user objects [{ username, password }]
      if (Array.isArray(users)) {
        return users.map(u => ({ ...u, password: '***' }));
      }
      // If record map { username: password }
      if (users && typeof users === 'object') {
        return Object.fromEntries(Object.keys(users).map(u => [u, '***'])) as BasicAuthUsers;
      }
      return users;
    };

    const clone = structuredClone(cfg);
    if (clone.auth?.jwt?.secret) {
      clone.auth.jwt.secret = '***';
    }
    if (clone.auth?.basic?.users) {
      clone.auth.basic.users = maskUsers(clone.auth.basic.users);
    }
    return clone;
  }

  const maskedConfig = maskConfigForLog(config);
  logger.app.info('Logger ready');
  logger.app.info('Loaded configuration', maskedConfig);
  const eventBus = new EventBus({
    onUnhandledListenerError: ({ event, error }) => {
      logger.app.error(`Unhandled EventBus listener error for '${event}'`, error);
    },
  });
  const services = new ServiceRegistry(eventBus, {
    defaultHealthContributorTimeoutMs: config.ops?.healthContributorTimeoutMs,
  });
  const clusterInfo = resolveClusterRuntimeInfo(config);

  // Create express app
  const app = express();
  app.locals.eventBus = eventBus;
  app.locals.config = config;
  app.locals.services = services;
  app.locals.cluster = clusterInfo;
  app.locals.logger = logger;

  // Structured request context (EXPSTO-6): mounted first so every request,
  // middleware, controller and the deferred error handler sees the same
  // requestId, the x-request-id response header is always set, and each
  // request produces one structured completion line with its duration.
  const httpLog = createStructuredLogger(logger.app, {
    module: 'http',
    ...(config.log.service ? { service: config.log.service } : {}),
  });
  app.use(requestContextMiddleware({ logger: httpLog }));

  let runtimeServer: HttpServer | undefined;
  let wsManager: WebSocketManager | undefined;

  const metricsEnabled = config.metrics?.enabled !== false;
  const corsEnabled = config.cors?.enabled !== false;
  const helmetEnabled = config.helmet?.enabled !== false;

  const ctx: HookContext = { app, config, logger, eventBus, services };

  updateClusterMetrics(clusterInfo);

  const attachWebSocketServer = (httpServer: HttpServer): void => {
    runtimeServer ??= httpServer;

    if (!config.websocket?.enabled || wsManager) {
      return;
    }

    wsManager = new WebSocketManager(httpServer, config, logger, eventBus, services);
    services.set('websocketManager', wsManager);
    updateServiceMetrics(Object.keys(services.getAll()));
    logger.app.info('WebSocket support enabled on shared HTTP server');
  };

  const originalListen = app.listen.bind(app);
  app.listen = ((...args: unknown[]) => {
    const httpServer = (originalListen as (...listenArgs: unknown[]) => HttpServer)(...args);
    attachWebSocketServer(httpServer);
    return httpServer;
  }) as typeof app.listen;
  const security = new SecurityProvider(config, logger, hookManager, services, eventBus);
  const pluginRuntime = new PluginRuntime(
    config,
    configDirectory,
    logger,
    eventBus,
    hookManager,
    services
  );

  try {
    await pluginRuntime.loadConfiguredPlugins();

    await hookManager.emit(LifecycleHook.INITIALIZE, ctx);
    await hookManager.emit(LifecycleHook.STARTUP, ctx);

    // Fail-closed service dependency resolution (docs/service-registry.md):
    // unknown dependsOn targets or cycles abort startup via the catch below.
    const serviceStartupOrder = services.resolveStartupOrder();
    logger.app.info('Service startup order resolved', { order: serviceStartupOrder });

    await startScheduler(ctx);

    updateServiceMetrics(Object.keys(services.getAll()));

    await hookManager.emit(LifecycleHook.PRE_INIT, ctx);

    if (metricsEnabled) {
      app.use(prometheusMiddleware());
      // E7 (EXPSTO-HARDEN): /__metrics is part of the ops surface and follows
      // the same ops.secure gate as the other ops endpoints (ADR-019). In
      // mode none the documented open default stands; in basic/jwt the exact
      // security pipeline of __ops guards the endpoint.
      const metricsSecurityMode = getOpsSecurityMode(config);
      const metricsEndpoint = config.metrics?.endpoint || '/__metrics';
      if (metricsSecurityMode !== 'none') {
        app.use(
          metricsEndpoint,
          security.createMiddleware({
            mode: metricsSecurityMode,
            controller: '__metrics',
            fullPath: metricsEndpoint,
            handlerPath: '__metrics',
            method: 'GET',
          })
        );
      }
      app.use(createPrometheusRouter(config, logger));
    }

    app.use(express.json());

    if (corsEnabled) {
      app.use(cors(config.cors?.options || {}));
    }

    if (helmetEnabled) {
      app.use(helmet(config.helmet?.options || {}));
    }

    if (config.rateLimit?.enabled) {
      app.use(rateLimitMiddleware(config.rateLimit.options));
    }

    app.use(otelMiddleware(config, logger));

    // Custom middleware hook
    await hookManager.emit(LifecycleHook.CUSTOM_MIDDLEWARE, ctx);

    // Access log middleware (the x-request-id response header is always set
    // by the request-context middleware, so the token is present on lines)
    app.use(
      log4js.connectLogger(logger.access, {
        level: 'auto',
        format: ':remote-addr ":method :url" :status :response-time ms :res[x-request-id]',
      })
    );

    // Load and register controllers
    const loader = new ControllerLoader(config.controllersPath, logger, security);
    await loader.load(app, config.contextRoot, pluginRuntime.getRegisteredControllers());

    // Expose routes via ServiceRegistry for ops/introspection
    services.set('routes', loader.getRegisteredRoutes());
    updateServiceMetrics(Object.keys(services.getAll()));

    // Mount consolidated ops endpoints under the contextRoot (e.g. /api/__health, /api/__routes, ...)
    if (areOpsEnabled(config)) {
      const opsSecurityMode = getOpsSecurityMode(config);
      if (opsSecurityMode === 'none') {
        app.use(config.contextRoot, opsController);
      } else {
        app.use(
          config.contextRoot,
          security.createMiddleware({
            mode: opsSecurityMode,
            controller: '__ops',
            fullPath: `${config.contextRoot}/__ops`,
            handlerPath: '__ops',
            method: 'ALL',
          }),
          opsController
        );
      }
    }

    await hookManager.emit(LifecycleHook.POST_INIT, ctx);
  } catch (error) {
    try {
      await pluginRuntime.rollbackLoadedPlugins();
    } catch (rollbackError) {
      logger.app.error('Error while rolling back plugins after startup failure', rollbackError);
    }

    try {
      await services.shutdownAll();
    } catch (shutdownError) {
      logger.app.error('Error while shutting down services after startup failure', shutdownError);
    }

    throw error;
  }

  // Global error handler (structured JSON) — deferred so tests/consumers can attach routes first
  const errorHandler: express.ErrorRequestHandler = (err, req, res, _next) => {
    const status = getErrorStatus(err);
    const code = getErrorCode(err);
    const message = getErrorMessage(err);
    // The request-context middleware always runs first; the raw-header
    // fallback keeps the legacy echo behavior for hand-rolled pipelines.
    const requestId =
      (req as RequestWithId).requestId ?? resolveRequestId(req.headers['x-request-id']);

    const payload = {
      error: {
        message,
        code,
      },
      requestId,
    } as const;

    httpLog.error('request_error', {
      requestId,
      status,
      code,
      method: req.method,
      path: req.originalUrl,
      error: err instanceof Error ? err.message : String(err),
    });
    // Namespaced framework event for consumers (metrics/audit/etc.)
    eventBus.emit(
      'expresto-server.http.request_error',
      createEventPayload('http-error-handler', {
        status,
        url: req.originalUrl,
        method: req.method,
        code,
        message,
        requestId,
      })
    );

    // Backward-compatible legacy event name
    eventBus.emit('error', err);

    if (!res.headersSent) {
      res.status(status).json(payload);
    }
  };

  // Defer to next timers phase to ensure consumers/tests can register routes synchronously after createServer()
  setTimeout(() => {
    app.use(errorHandler);
  }, 0);

  // —— Graceful shutdown and fatal handlers ——
  const SHUTDOWN_TIMEOUT_MS = 10_000;
  const SERVICE_SHUTDOWN_TIMEOUT_MS = 30_000;
  const LOG_FLUSH_TIMEOUT_MS = 2_000;

  /**
   * Flushes and disconnects the log4js appenders, waiting for the shutdown
   * callback so every log line emitted before the exit has actually reached
   * the log files. A timeout ceiling keeps a hanging appender from blocking
   * the process exit indefinitely.
   */
  const flushLoggers = (): Promise<void> =>
    new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, LOG_FLUSH_TIMEOUT_MS);
      try {
        (log4js as Log4jsWithShutdown).shutdown?.(done);
      } catch {
        done();
      }
    });

  const shutdown = async (reason?: unknown) => {
    try {
      logger.app.warn('Starting graceful shutdown...', { reason });

      try {
        await stopScheduler(ctx);
      } catch (err) {
        logger.app.error('Error during scheduler shutdown:', err);
      }

      await hookManager.emit(LifecycleHook.SHUTDOWN, ctx);

      // Ensure all registered services shut down (with 30s timeout safeguard)
      try {
        const shutdownPromise = ctx.services.shutdownAll();
        await Promise.race([
          shutdownPromise,
          new Promise<void>((_resolve, reject) =>
            setTimeout(
              () => reject(new Error('Service shutdown timed out after 30s')),
              SERVICE_SHUTDOWN_TIMEOUT_MS
            )
          ),
        ]);
      } catch (err) {
        logger.app.error('Error during service shutdown:', err);
      }

      if (runtimeServer) {
        logger.app.info('Shutting down HTTP server...');
        if (runtimeServer.listening) {
          try {
            await new Promise<void>((resolve, reject) => {
              runtimeServer!.close(err => (err ? reject(err) : resolve()));
            });
            logger.app.info('HTTP server closed');
          } catch (err) {
            logger.app.error('Error during HTTP server shutdown:', err);
          }
        } else {
          // The shared HTTP server was already closed during an earlier
          // shutdown step (socket.io's io.close() closes the HTTP server it
          // is attached to). A second close() would surface
          // ERR_SERVER_NOT_RUNNING as a spurious shutdown error.
          logger.app.info('HTTP server closed (already closed by an earlier shutdown step)');
        }
      }
      logger.app.info('expresto-server shutdown complete.');
    } catch (e) {
      logger.app.error('Error during shutdown', e);
    } finally {
      // Flush appenders as the very last step, after every shutdown line has
      // been emitted, so they reach the log file before the process exits.
      await flushLoggers();
      process.exit(0);
    }
  };

  const onFatal = (type: string) => (err: unknown) => {
    logger.app.fatal(`${type}:`, err);
    const timer = setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS).unref();
    void shutdown(type).finally(() => clearTimeout(timer));
  };

  installRuntimeProcessHandlers({
    unhandledRejection: onFatal('unhandledRejection'),
    uncaughtException: onFatal('uncaughtException'),
    SIGINT: () => shutdown('SIGINT'),
    SIGTERM: () => shutdown('SIGTERM'),
  });

  return {
    app,
    config,
    logger,
    hookManager,
    eventBus,
    services,
    getSocketServer: () => wsManager?.getServer(),
  } satisfies ExprestoRuntime;
}

const isDirectExecution =
  typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module;

// Allow direct execution as CLI
// This check ensures the server only starts automatically
// when this file is executed directly via `node`, and not when imported as a module.
if (isDirectExecution) {
  /* v8 ignore next 5 -- @preserve direct CLI bootstrap delegates to tested runtime-cli helper */
  void startConfiguredRuntime(createServer, process.argv[2] || './middleware.config.json').catch(
    err => {
      console.error('expresto-server failed to start:', err);
      process.exit(1);
    }
  );
}
