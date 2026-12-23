import type { Socket } from 'socket.io';

/**
 * Rate limiting primitives used by the WebSocketManager.
 *
 * Two independent limit dimensions share one fixed time window:
 * - concurrent authenticated connections per client IP
 * - incoming messages per socket (per fixed window)
 *
 * Both trackers are plain in-memory structures on purpose: WebSocket support
 * runs single-process (`websocket.enabled` together with `cluster.enabled`
 * is rejected at startup), so there is no cross-worker state to synchronize.
 */

export interface RateLimitDecision {
  /** Whether the probed connection/message is within the configured limit. */
  allowed: boolean;
  /** Count including this probe (admitted connections or window messages). */
  count: number;
}

export interface MessageWindowDecision extends RateLimitDecision {
  /**
   * True only on the first breach inside the current window. The
   * `expresto-server.websocket.ratelimited` event is edge-triggered with
   * this flag so a dropping socket cannot amplify load onto the EventBus.
   */
  firstBreach: boolean;
}

/**
 * Counts active authenticated connections per client IP.
 *
 * The manager admits a socket in the handshake middleware (check + count in
 * one step, so bursts cannot overshoot) and releases it in the socket's
 * `disconnect` handler.
 */
export class IpConnectionTracker {
  private readonly byIp = new Map<string, Set<string>>();

  /**
   * Checks the limit for `ip` and, when allowed, records `socketId` as an
   * active connection. Rejected attempts never touch the counters.
   */
  tryAdmit(ip: string, socketId: string, max: number): RateLimitDecision {
    const active = this.byIp.get(ip);
    const count = (active?.size ?? 0) + 1;
    if (count > max) {
      return { allowed: false, count };
    }
    if (!active) {
      this.byIp.set(ip, new Set([socketId]));
    } else {
      active.add(socketId);
    }
    return { allowed: true, count };
  }

  /** Removes a previously admitted socket. */
  release(ip: string, socketId: string): void {
    const active = this.byIp.get(ip);
    if (!active) {
      return;
    }
    active.delete(socketId);
    if (active.size === 0) {
      this.byIp.delete(ip);
    }
  }

  /** Introspection for tests and diagnostics. */
  activeConnections(ip: string): number {
    return this.byIp.get(ip)?.size ?? 0;
  }
}

/**
 * Fixed-window message counter for a single socket.
 *
 * The window starts with the first counted message and resets once
 * `windowMs` have elapsed since the window start. Reserved lifecycle events
 * are not counted (the manager filters them before calling into here).
 */
export class MessageWindow {
  private readonly windowMs: number;
  private readonly now: () => number;
  private windowStart: number;
  private count = 0;
  private notified = false;

  constructor(windowMs: number, now: () => number = Date.now) {
    this.windowMs = windowMs;
    this.now = now;
    this.windowStart = this.now();
  }

  /** Registers one incoming message and evaluates it against `max`. */
  registerMessage(max: number): MessageWindowDecision {
    const now = this.now();
    if (now - this.windowStart >= this.windowMs) {
      this.windowStart = now;
      this.count = 0;
      this.notified = false;
    }
    this.count += 1;
    if (this.count <= max) {
      return { allowed: true, count: this.count, firstBreach: false };
    }
    const firstBreach = !this.notified;
    this.notified = true;
    return { allowed: false, count: this.count, firstBreach };
  }

  /** Introspection for tests and diagnostics. */
  currentCount(): number {
    return this.count;
  }
}

/**
 * Resolves the client IP for a handshake.
 *
 * Trust order mirrors the documented deployment model (TLS/termination at a
 * reverse proxy): the first `x-forwarded-for` entry wins, otherwise the
 * socket's own address. An app behind a proxy that must not be trusted for
 * `x-forwarded-for` should normalize the header at the proxy itself.
 */
export function resolveClientIp(socket: Socket): string {
  const raw = socket.handshake?.headers?.['x-forwarded-for'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first === 'string' && first.trim().length > 0) {
    const head = first.split(',')[0]?.trim();
    if (head) {
      return head;
    }
  }
  return socket.handshake?.address ?? 'unknown';
}
