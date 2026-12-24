import { Server as HttpServer } from 'node:http';
import { Server as IOServer, type Socket } from 'socket.io';
import type { AppConfig, WebsocketConfig, WebsocketRateLimitConfig } from '../config';
import type { AppLogger } from '../logger';
import { createStructuredLogger, type StructuredLogger } from '../logger';
import { createEventPayload, EventBus } from '../events';
import { sanitizeRequestId } from '../request-context';
import { resolveHmacAlg, verifyToken, type SupportedHmacAlg } from '../security/jwt';
import { assertJwtAuthConfigured } from '../security/runtime-config';
import type { ServiceRegistry } from '../services/service-registry';
import {
  IpConnectionTracker,
  MessageWindow,
  parseProxyTrust,
  resolveClientIp,
  type ProxyTrust,
} from './rate-limit';

/** Default fixed window for both limit dimensions: 60 seconds. */
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;

/** Resolved, validated view of `websocket.rateLimit` used at runtime. */
interface ResolvedRateLimit {
  enabled: boolean;
  windowMs: number;
  action: 'disconnect' | 'drop';
  maxMessagesPerSocket?: number;
  maxConnectionsPerIp?: number;
  /** Compiled `trustProxy` opt-in; undefined means "bucket on socket address". */
  trustProxy?: ProxyTrust;
}

/** Per-socket rate limit bookkeeping attached to `socket.data.rl`. */
interface SocketRateLimitState {
  ip?: string;
  window?: MessageWindow;
}

/**
 * Manages the Socket.IO server that is attached to the existing HTTP server.
 *
 * Responsibilities:
 * - Attach Socket.IO to the existing HTTP server (no extra port).
 * - Enforce JWT-based authentication on the WebSocket handshake.
 * - Expose a shutdown() method so the HTTP shutdown can gracefully close WS, too.
 *
 * NOTE:
 *  - TLS termination is expected to happen at the reverse proxy (e.g. nginx).
 *  - This manager only deals with ws:// on the backend side; from the outside
 *    the client will typically speak wss:// through the proxy.
 */
export class WebSocketManager {
  /**
   * Underlying Socket.IO server instance.
   * Kept private but accessed in tests via @ts-expect-error.
   */
  private readonly io: IOServer;

  private readonly config: AppConfig;
  private readonly wsConfig: WebsocketConfig;
  private readonly logger: AppLogger;
  /**
   * Structured view of the application logger (EXPSTO-6): every WS log line
   * carries `module: 'websocket'` and, once known, the same requestId as
   * `socket.context.requestId`.
   */
  private readonly wsLog: StructuredLogger;
  private readonly eventBus: EventBus;

  private readonly jwtEnabled: boolean;
  private readonly jwtSecret: string;
  private readonly jwtAlgorithm: SupportedHmacAlg;

  private readonly rateLimit: ResolvedRateLimit;
  private readonly ipTracker = new IpConnectionTracker();

  private static readonly RESERVED_MESSAGE_EVENTS = new Set(['connect', 'disconnect', 'disconnecting', 'error']);

  constructor(
    server: HttpServer,
    config: AppConfig,
    logger: AppLogger,
    eventBus: EventBus,
    _services?: ServiceRegistry // currently not used directly, reserved for future integration
  ) {
    this.config = config;
    this.logger = logger;
    this.eventBus = eventBus;
    this.wsConfig = config.websocket ?? {};
    this.wsLog = createStructuredLogger(logger.app, {
      module: 'websocket',
      ...(config.log.service ? { service: config.log.service } : {}),
    });

    assertJwtAuthConfigured(config, 'WebSocket authentication');

    this.io = new IOServer(server, {
      path: this.wsConfig.path ?? '/socket.io',
      // Socket.IO CORS options are more flexible than our config type.
      // We intentionally keep this loosely typed here.
      cors: this.wsConfig.cors,
    });

    const auth = config.auth;
    this.jwtEnabled = auth?.jwt?.enabled === true;
    this.jwtSecret = auth?.jwt?.secret?.trim() ?? '';
    // Same resolution as the HTTP security path (default HS512, normalized):
    // one auth.jwt.algorithm value must verify identically on HTTP and WS.
    this.jwtAlgorithm = resolveHmacAlg(auth?.jwt?.algorithm);

    this.rateLimit = WebSocketManager.resolveRateLimit(this.wsConfig.rateLimit, this.logger);

    this.setup();
  }

  /**
   * Normalizes `websocket.rateLimit` into the runtime view.
   *
   * Defaults are deliberately inert (disabled) so existing deployments keep
   * their behavior; see ADR-015.
   */
  private static resolveRateLimit(
    cfg: WebsocketRateLimitConfig | undefined,
    logger: AppLogger
  ): ResolvedRateLimit {
    const resolved: ResolvedRateLimit = {
      enabled: cfg?.enabled === true,
      windowMs: cfg?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS,
      action: cfg?.action ?? 'disconnect',
      maxMessagesPerSocket: cfg?.maxMessagesPerSocket,
      maxConnectionsPerIp: cfg?.maxConnectionsPerIp,
    };
    if (cfg?.trustProxy !== undefined) {
      const entries = Array.isArray(cfg.trustProxy) ? cfg.trustProxy : [cfg.trustProxy];
      try {
        resolved.trustProxy = parseProxyTrust(entries);
      } catch (err) {
        // Fail-fast: a malformed trust list must abort startup, never be
        // silently downgraded to "ignore the header" (F4 trust semantics).
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`Invalid websocket.rateLimit.trustProxy configuration: ${message}`);
      }
    }
    if (resolved.enabled && resolved.maxMessagesPerSocket === undefined && resolved.maxConnectionsPerIp === undefined) {
      logger.app.warn(
        'WebSocket rate limiting is enabled but neither maxMessagesPerSocket nor maxConnectionsPerIp is configured; no limit will be enforced.'
      );
    }
    return resolved;
  }

  /**
   * Returns the underlying Socket.IO server instance for supported runtime
   * extension use cases.
   */
  getServer(): IOServer {
    return this.io;
  }

  /**
   * Configure authentication middleware and connection lifecycle logging.
   */
  private setup(): void {
    // Authentication middleware: runs on every incoming connection
    this.io.use(async (socket, next) => {
      const token = this.extractTokenFromHandshake(socket);
      const requestId = this.extractRequestIdFromHandshake(socket);

      if (!this.jwtEnabled) {
        this.wsLog.error('WebSocket connection rejected: JWT auth is disabled', { requestId });
        this.eventBus.emit(
          'expresto-server.websocket.error',
          createEventPayload('websocket-manager', {
            stage: 'handshake',
            reason: 'jwt_not_configured',
            requestId,
          })
        );
        return next(new Error('WebSocket authentication is not configured'));
      }

      if (!token) {
        this.wsLog.warn('WebSocket connection rejected: missing token', { requestId });
        this.eventBus.emit(
          'expresto-server.websocket.error',
          createEventPayload('websocket-manager', {
            stage: 'handshake',
            reason: 'missing_token',
            requestId,
          })
        );
        return next(new Error('Unauthorized'));
      }

      try {
        const payload = await verifyToken(token, this.jwtSecret, this.jwtAlgorithm);
        // Attach auth payload to the socket context so handlers can use it
        // without re-validating the token.
        const s = this.socketState(socket);
        s.data = s.data || {};
        s.data.auth = payload;
        this.attachSocketContext(socket, {
          token,
          requestId,
          user: this.resolveUserFromPayload(payload),
        });

        // Rate limiting runs strictly after successful authentication so it
        // can never precede or weaken a security decision (ADR-015): only
        // authenticated peers occupy the per-IP counters. The block has its
        // own catch: an internal limiter fault must not surface as a
        // misleading invalid_token rejection (fail-closed, correct reason).
        if (this.rateLimit.enabled && this.rateLimit.maxConnectionsPerIp !== undefined) {
          try {
            const ip = resolveClientIp(socket, this.rateLimit.trustProxy);
            const decision = this.ipTracker.tryAdmit(
              ip,
              socket.id,
              this.rateLimit.maxConnectionsPerIp
            );
            if (!decision.allowed) {
              this.wsLog.warn(
                `WebSocket connection rejected by rate limit: ${socket.id} from ${ip}`,
                {
                  requestId,
                  socketId: socket.id,
                  ip,
                }
              );
              this.eventBus.emit(
                'expresto-server.websocket.ratelimited',
                createEventPayload('websocket-manager', {
                  scope: 'connection',
                  action: this.rateLimit.action,
                  limit: this.rateLimit.maxConnectionsPerIp,
                  windowMs: this.rateLimit.windowMs,
                  count: decision.count,
                  ip,
                  socketId: socket.id,
                  requestId,
                })
              );
              return next(new Error('Too many connections'));
            }
            this.socketRateLimit(socket).ip = ip;
          } catch (err) {
            this.wsLog.error('WebSocket rate limiter fault; rejecting connection (fail-closed)', {
              requestId,
              socketId: socket.id,
              error: err instanceof Error ? err.message : String(err),
            });
            this.eventBus.emit(
              'expresto-server.websocket.error',
              createEventPayload('websocket-manager', {
                stage: 'handshake',
                reason: 'rate_limit_error',
                requestId,
                error: err instanceof Error ? err.message : String(err),
              })
            );
            return next(new Error('WebSocket connection rejected'));
          }
        }

        return next();
      } catch (err) {
        this.wsLog.warn('WebSocket connection rejected: invalid token', { requestId });
        this.eventBus.emit(
          'expresto-server.websocket.error',
          createEventPayload('websocket-manager', {
            stage: 'handshake',
            reason: 'invalid_token',
            requestId,
            error: err instanceof Error ? err.message : String(err),
          })
        );
        return next(new Error('Forbidden'));
      }
    });

    // Basic connection lifecycle logging + EventBus integration
    this.io.on('connection', socket => {
      // Keep payloads small and stable for consumers.
      const s = this.socketState(socket);
      const socketContext = s.data?.context ?? s.context;
      this.wsLog.info(`WebSocket client connected: ${socket.id}`, {
        requestId: socketContext?.requestId,
        socketId: socket.id,
      });
      this.eventBus.emit(
        'expresto-server.websocket.connected',
        createEventPayload('websocket-manager', {
          socketId: socket.id,
          auth: s.data?.auth,
          socketContext,
        })
      );

      if (typeof socket.onAny === 'function') {
        socket.onAny((eventName, ...args) => {
          if (WebSocketManager.RESERVED_MESSAGE_EVENTS.has(eventName)) return;
          if (this.enforceMessageLimit(socket, eventName)) return;
          this.eventBus.emit(
            'expresto-server.websocket.message',
            createEventPayload('websocket-manager', {
              socketId: socket.id,
              event: eventName,
              payload: args.length <= 1 ? args[0] : args,
              socketContext,
            })
          );
        });
      }

      socket.on('error', err => {
        this.eventBus.emit(
          'expresto-server.websocket.error',
          createEventPayload('websocket-manager', {
            stage: 'runtime',
            socketId: socket.id,
            requestId: socketContext?.requestId,
            error: err instanceof Error ? err.message : String(err),
            socketContext,
          })
        );
      });

      socket.on('disconnect', reason => {
        this.wsLog.info(`WebSocket client disconnected: ${socket.id} (${reason})`, {
          requestId: socketContext?.requestId,
          socketId: socket.id,
          reason,
        });
        const rl = s.data?.rl;
        if (rl?.ip) {
          this.ipTracker.release(rl.ip, socket.id);
        }
        this.eventBus.emit(
          'expresto-server.websocket.disconnected',
          createEventPayload('websocket-manager', {
            socketId: socket.id,
            reason,
            socketContext,
          })
        );
      });
    });
  }

  /**
   * Message-scope limit check, called for every non-reserved inbound event.
   *
   * Returns true when the message must not be relayed to the EventBus
   * (limit exceeded). The violating message is never forwarded; the
   * configured action decides what happens to the socket: `disconnect`
   * closes it, `drop` keeps it open and silently discards messages over
   * the limit. The `ratelimited` event is edge-triggered once per window.
   */
  private enforceMessageLimit(socket: Socket, eventName: string): boolean {
    const max = this.rateLimit.maxMessagesPerSocket;
    if (!this.rateLimit.enabled || max === undefined) {
      return false;
    }
    const rl = this.socketRateLimit(socket);
    rl.window ??= new MessageWindow(this.rateLimit.windowMs);
    const decision = rl.window.registerMessage(max);
    if (decision.allowed) {
      return false;
    }
    if (decision.firstBreach) {
      const socketContext = this.socketState(socket).data?.context;
      this.wsLog.warn(
        `WebSocket rate limit exceeded for socket ${socket.id} (event: ${eventName}, action: ${this.rateLimit.action})`,
        {
          requestId: socketContext?.requestId,
          socketId: socket.id,
          event: eventName,
          action: this.rateLimit.action,
        }
      );
      this.eventBus.emit(
        'expresto-server.websocket.ratelimited',
        createEventPayload('websocket-manager', {
          scope: 'message',
          action: this.rateLimit.action,
          limit: max,
          windowMs: this.rateLimit.windowMs,
          count: decision.count,
          socketId: socket.id,
          requestId: socketContext?.requestId,
          socketContext,
        })
      );
      if (this.rateLimit.action === 'disconnect') {
        socket.disconnect(true);
      }
    }
    return true;
  }

  /** Per-socket rate limit state, created on first use. */
  private socketRateLimit(socket: Socket): SocketRateLimitState {
    const s = this.socketState(socket);
    s.data = s.data || {};
    s.data.rl ??= {};
    return s.data.rl;
  }

  private resolveUserFromPayload(payload: unknown): unknown {
    if (!payload || typeof payload !== 'object') {
      return undefined;
    }
    const data = payload as Record<string, unknown>;
    return data.user ?? data.username ?? data.sub ?? data.id;
  }

  private attachSocketContext(socket: Socket, context: { user?: unknown; token?: string; requestId?: string }): void {
    const s = this.socketState(socket);
    s.data = s.data || {};
    s.data.context = context;
    // Expose the same context on `socket.context` for framework conventions.
    s.context = context;
  }

  private socketState(
    socket: Socket
  ): Socket & {
    data: Record<string, unknown> & {
      auth?: unknown;
      context?: { user?: unknown; token?: string; requestId?: string };
      rl?: SocketRateLimitState;
    };
    context?: { user?: unknown; token?: string; requestId?: string };
  } {
    return socket as Socket & {
      data: Record<string, unknown> & {
        auth?: unknown;
        context?: { user?: unknown; token?: string; requestId?: string };
        rl?: SocketRateLimitState;
      };
      context?: { user?: unknown; token?: string; requestId?: string };
    };
  }

  /**
   * Extracts a JWT token from the Socket.IO handshake.
   *
   * Priorities:
   * 1. handshake.auth.token
   * 2. handshake.query.token
   * 3. Authorization header: "Bearer <token>"
   */
  // Kept private; tests access via @ts-expect-error on purpose.
  private extractTokenFromHandshake(socket: Socket): string | undefined {
    // 1. Preferred: handshake.auth.token (socket.io standard)
    const auth = socket.handshake.auth;
    if (auth && typeof auth.token === 'string') {
      return auth.token;
    }

    // 2. Fallback: handshake.query.token
    const query = socket.handshake.query;
    if (query && typeof query.token === 'string') {
      return query.token;
    }

    // 3. Authorization header
    const header = socket.handshake.headers?.['authorization'];
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      return header.slice(7);
    }

    return undefined;
  }

  /**
   * Correlation id for handshake log lines and events. Normalised with the
   * same allowlist and length cap as the HTTP path (shared
   * `sanitizeRequestId`), so a hostile 269-character header cannot bloat WS
   * log lines while staying symmetric to HTTP correlation. Unlike HTTP, no
   * UUID is generated: a WebSocket handshake has no response to echo.
   */
  private extractRequestIdFromHandshake(socket: Socket): string | undefined {
    return sanitizeRequestId(socket.handshake.headers?.['x-request-id']);
  }

  /**
   * Gracefully shuts down the Socket.IO server.
   * Called from the global shutdown logic so that all WebSocket
   * connections are closed before the process exits.
   */
  async shutdown(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.io.close(err => {
        if (err) {
          this.logger.app.error('Error while shutting down WebSocket server', err);
          reject(err);
        } else {
          this.logger.app.info('WebSocket server shut down gracefully');
          resolve();
        }
      });
    });
  }
}
