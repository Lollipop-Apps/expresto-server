import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WebSocketManager } from '../../src/lib/websocket/websocket-manager';
import {
  IpConnectionTracker,
  MessageWindow,
  resolveClientIp,
} from '../../src/lib/websocket/rate-limit';
import type { AppConfig, WebsocketRateLimitConfig } from '../../src/lib/config';
import { EventBus } from '../../src/lib/events';
import type { AppLogger } from '../../src/lib/logger';
import { Server } from 'node:http';
import { ServiceRegistry } from '../../src/lib/services/service-registry';
import { Server as IOServer } from 'socket.io';
import { SignJWT } from 'jose';

// --- Helpers -----------------------------------------------------------

function createLoggerMock(): AppLogger {
  return {
    app: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    },
  } as unknown as AppLogger;
}

function createConfig(rateLimit?: WebsocketRateLimitConfig): AppConfig {
  return {
    port: 3000,
    contextRoot: '/api',
    log: { directory: './logs', level: 'debug' },
    websocket: {
      enabled: true,
      path: '/socket.io-test',
      rateLimit,
    },
    auth: {
      jwt: {
        enabled: true,
        secret: 'test-secret',
        algorithm: 'HS256',
      },
    },
  } as unknown as AppConfig;
}

async function validToken(): Promise<string> {
  return new SignJWT({ sub: 'rl-user' })
    .setProtectedHeader({ alg: 'HS256' })
    .sign(new TextEncoder().encode('test-secret'));
}

/** Captures the connection handler the manager registers on the IOServer. */
function setupConnectionCapture(): () => ((socket: any) => void) | undefined {
  let connectionHandler: ((socket: any) => void) | undefined;
  vi.spyOn(IOServer.prototype, 'on').mockImplementation(function (event: any, cb: any) {
    if (event === 'connection') connectionHandler = cb;
    return this as any;
  });
  return () => connectionHandler;
}

// --- Unit: IpConnectionTracker ----------------------------------------

describe('IpConnectionTracker', () => {
  it('admits up to max and rejects beyond', () => {
    const tracker = new IpConnectionTracker();
    expect(tracker.tryAdmit('1.2.3.4', 's1', 2)).toEqual({ allowed: true, count: 1 });
    expect(tracker.tryAdmit('1.2.3.4', 's2', 2)).toEqual({ allowed: true, count: 2 });
    expect(tracker.tryAdmit('1.2.3.4', 's3', 2)).toEqual({ allowed: false, count: 3 });
    // rejected attempts never occupy the counter
    expect(tracker.activeConnections('1.2.3.4')).toBe(2);
  });

  it('tracks IPs independently and frees slots on release', () => {
    const tracker = new IpConnectionTracker();
    tracker.tryAdmit('1.1.1.1', 'a1', 1);
    expect(tracker.tryAdmit('2.2.2.2', 'b1', 1).allowed).toBe(true);
    expect(tracker.tryAdmit('1.1.1.1', 'a2', 1).allowed).toBe(false);

    tracker.release('1.1.1.1', 'a1');
    expect(tracker.activeConnections('1.1.1.1')).toBe(0);
    expect(tracker.tryAdmit('1.1.1.1', 'a3', 1).allowed).toBe(true);
  });

  it('release is a no-op for unknown ip/socket', () => {
    const tracker = new IpConnectionTracker();
    expect(() => tracker.release('9.9.9.9', 'ghost')).not.toThrow();
  });
});

// --- Unit: MessageWindow ------------------------------------------------

describe('MessageWindow', () => {
  it('allows up to max, flags only the first breach per window', () => {
    let now = 1_000;
    const window = new MessageWindow(5_000, () => now);
    expect(window.registerMessage(2)).toEqual({ allowed: true, count: 1, firstBreach: false });
    expect(window.registerMessage(2)).toEqual({ allowed: true, count: 2, firstBreach: false });
    expect(window.registerMessage(2)).toEqual({ allowed: false, count: 3, firstBreach: true });
    expect(window.registerMessage(2)).toEqual({ allowed: false, count: 4, firstBreach: false });
  });

  it('resets after the window elapses', () => {
    let now = 1_000;
    const window = new MessageWindow(5_000, () => now);
    window.registerMessage(1);
    expect(window.registerMessage(1).allowed).toBe(false);

    now += 5_000;
    expect(window.registerMessage(1)).toEqual({ allowed: true, count: 1, firstBreach: false });
    expect(window.currentCount()).toBe(1);
  });
});

// --- Unit: resolveClientIp ----------------------------------------------

describe('resolveClientIp', () => {
  it('prefers the first x-forwarded-for entry', () => {
    const socket = {
      handshake: { headers: { 'x-forwarded-for': ' 203.0.113.7, 10.0.0.1 ' }, address: '10.0.0.1' },
    } as any;
    expect(resolveClientIp(socket)).toBe('203.0.113.7');
  });

  it('falls back to the socket address', () => {
    const socket = { handshake: { headers: {}, address: '::ffff:10.0.0.2' } } as any;
    expect(resolveClientIp(socket)).toBe('::ffff:10.0.0.2');
  });
});

// --- Integration: WebSocketManager --------------------------------------

describe('WebSocketManager rate limiting', () => {
  let logger: AppLogger;
  let eventBus: EventBus;
  let services: ServiceRegistry;
  let server: Server;

  beforeEach(() => {
    logger = createLoggerMock();
    eventBus = new EventBus();
    services = new ServiceRegistry();
    server = new Server();
  });

  /** Builds a manager with the given rate limit config and returns handles. */
  function buildManager(rateLimit?: WebsocketRateLimitConfig) {
    const useSpy = vi.spyOn(IOServer.prototype, 'use');
    const getConnection = setupConnectionCapture();
    const emitSpy = vi.spyOn(eventBus, 'emit');
    const config = createConfig(rateLimit);
    const manager = new WebSocketManager(server, config, logger, eventBus, services);
    const middleware = useSpy.mock.calls.at(-1)?.[0] as (
      socket: any,
      next: (err?: Error) => void
    ) => Promise<void>;
    return { manager, middleware, getConnection, emitSpy };
  }

  /** Runs the handshake middleware with a valid token and returns next mock. */
  async function handshake(
    middleware: (socket: any, next: (err?: Error) => void) => Promise<void>,
    socketId: string,
    handshakeExtras: Record<string, unknown> = {}
  ) {
    const token = await validToken();
    const socket: any = {
      id: socketId,
      data: {},
      handshake: {
        auth: { token },
        headers: {},
        address: '10.0.0.1',
        ...handshakeExtras,
      },
    };
    const next = vi.fn();
    await middleware(socket, next);
    return { socket, next };
  }

  /** Wires a connected fake socket and returns its onAny + disconnect mock. */
  function connectSocket(getConnection: () => ((socket: any) => void) | undefined, socket: any) {
    let onAnyHandler: ((event: string, ...args: unknown[]) => void) | undefined;
    let disconnectHandler: ((reason: string) => void) | undefined;
    socket.on = vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      if (event === 'disconnect') disconnectHandler = cb as (reason: string) => void;
    });
    socket.onAny = vi.fn((cb: (event: string, ...args: unknown[]) => void) => {
      onAnyHandler = cb;
    });
    socket.disconnect = vi.fn();
    getConnection()?.(socket);
    return {
      send: (event: string, payload?: unknown) => onAnyHandler?.(event, payload),
      disconnect: () => disconnectHandler?.('io client disconnect'),
    };
  }

  it('message limit exceeded emits ratelimited + disconnects (default action)', () => {
    const { middleware, getConnection, emitSpy } = buildManager({
      enabled: true,
      windowMs: 10_000,
      maxMessagesPerSocket: 2,
    });

    const result = connectSocket(getConnection, { id: 'sock-rl', data: {} });
    void middleware;

    result.send('chat.a', 1);
    result.send('chat.b', 2);
    result.send('chat.c', 3);
    result.send('chat.d', 4);

    // only the two within-limit messages reach the bus
    const messageEvents = emitSpy.mock.calls.filter(([name]) => name === 'expresto-server.websocket.message');
    expect(messageEvents).toHaveLength(2);

    const limited = emitSpy.mock.calls.filter(([name]) => name === 'expresto-server.websocket.ratelimited');
    expect(limited).toHaveLength(1);
    expect(limited[0][1]).toEqual(
      expect.objectContaining({
        source: 'websocket-manager',
        scope: 'message',
        action: 'disconnect',
        limit: 2,
        windowMs: 10_000,
        count: 3,
        socketId: 'sock-rl',
      })
    );
  });

  it('disconnect action closes the socket on breach', () => {
    const { middleware, getConnection } = buildManager({
      enabled: true,
      windowMs: 10_000,
      maxMessagesPerSocket: 1,
    });
    void middleware;
    const fake: any = { id: 'sock-dis', data: {} };
    const result = connectSocket(getConnection, fake);

    result.send('ok', 1);
    expect(fake.disconnect).not.toHaveBeenCalled();
    result.send('over', 2);
    expect(fake.disconnect).toHaveBeenCalledWith(true);
  });

  it('drop action keeps the socket and drops over-limit messages silently', () => {
    const { middleware, getConnection, emitSpy } = buildManager({
      enabled: true,
      windowMs: 10_000,
      maxMessagesPerSocket: 1,
      action: 'drop',
    });
    void middleware;
    const fake: any = { id: 'sock-drop', data: {} };
    const result = connectSocket(getConnection, fake);

    result.send('one', 1);
    result.send('two', 2);
    result.send('three', 3);

    expect(fake.disconnect).not.toHaveBeenCalled();
    const messageEvents = emitSpy.mock.calls.filter(([name]) => name === 'expresto-server.websocket.message');
    expect(messageEvents).toHaveLength(1);
    // edge-triggered: exactly one ratelimited event for the whole window
    const limited = emitSpy.mock.calls.filter(([name]) => name === 'expresto-server.websocket.ratelimited');
    expect(limited).toHaveLength(1);
    expect(limited[0][1]).toEqual(expect.objectContaining({ scope: 'message', action: 'drop', count: 2 }));
  });

  it('messages below the limit pass through untouched', () => {
    const { middleware, getConnection, emitSpy } = buildManager({
      enabled: true,
      windowMs: 10_000,
      maxMessagesPerSocket: 5,
    });
    void middleware;
    const fake: any = { id: 'sock-ok', data: {} };
    const result = connectSocket(getConnection, fake);

    result.send('a', 1);
    result.send('b', 2);

    const messageEvents = emitSpy.mock.calls.filter(([name]) => name === 'expresto-server.websocket.message');
    expect(messageEvents).toHaveLength(2);
    expect(emitSpy).not.toHaveBeenCalledWith(
      'expresto-server.websocket.ratelimited',
      expect.anything()
    );
  });

  it('message window resets after windowMs', () => {
    vi.useFakeTimers();
    try {
      const { middleware, getConnection, emitSpy } = buildManager({
        enabled: true,
        windowMs: 1_000,
        maxMessagesPerSocket: 1,
        action: 'drop',
      });
      void middleware;
      const fake: any = { id: 'sock-win', data: {} };
      const result = connectSocket(getConnection, fake);

      result.send('one', 1);
      result.send('two', 2); // breach, dropped
      vi.advanceTimersByTime(1_001);
      result.send('three', 3); // new window -> allowed again

      const messageEvents = emitSpy.mock.calls.filter(([name]) => name === 'expresto-server.websocket.message');
      expect(messageEvents).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('without rateLimit config nothing is limited (backward-compatible default)', () => {
    const { middleware, getConnection, emitSpy } = buildManager(undefined);
    void middleware;
    const fake: any = { id: 'sock-default', data: {} };
    const result = connectSocket(getConnection, fake);

    for (let i = 0; i < 100; i++) {
      result.send('spam', i);
    }
    expect(fake.disconnect).not.toHaveBeenCalled();
    const messageEvents = emitSpy.mock.calls.filter(([name]) => name === 'expresto-server.websocket.message');
    expect(messageEvents).toHaveLength(100);
    expect(emitSpy).not.toHaveBeenCalledWith('expresto-server.websocket.ratelimited', expect.anything());
  });

  it('enabled without limits logs a warning and enforces nothing', () => {
    const { middleware, getConnection, emitSpy } = buildManager({ enabled: true });
    void middleware;
    expect(logger.app.warn).toHaveBeenCalledWith(
      expect.stringContaining('neither maxMessagesPerSocket nor maxConnectionsPerIp')
    );
    const fake: any = { id: 'sock-nolimit', data: {} };
    const result = connectSocket(getConnection, fake);
    result.send('x', 1);
    expect(emitSpy).not.toHaveBeenCalledWith('expresto-server.websocket.ratelimited', expect.anything());
  });

  it('connection limit rejects the handshake with event + error', async () => {
    const { middleware, emitSpy } = buildManager({
      enabled: true,
      windowMs: 60_000,
      maxConnectionsPerIp: 2,
    });

    const first = await handshake(middleware, 'c1');
    expect(first.next).toHaveBeenCalledWith();
    const second = await handshake(middleware, 'c2');
    expect(second.next).toHaveBeenCalledWith();

    const third = await handshake(middleware, 'c3');
    const err = third.next.mock.calls[0][0];
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('Too many connections');
    expect(emitSpy).toHaveBeenCalledWith(
      'expresto-server.websocket.ratelimited',
      expect.objectContaining({
        source: 'websocket-manager',
        scope: 'connection',
        limit: 2,
        count: 3,
        ip: '10.0.0.1',
        socketId: 'c3',
      })
    );

    // rejected attempts do not occupy slots: after one disconnect the next
    // handshake from the same IP passes again (covered in detail below)
  });

  it('connection slot is released on disconnect and other IPs are independent', async () => {
    const { middleware, getConnection } = buildManager({
      enabled: true,
      windowMs: 60_000,
      maxConnectionsPerIp: 1,
    });

    const a = await handshake(middleware, 'ip-a');
    expect(a.next).toHaveBeenCalledWith();
    connectSocket(getConnection, a.socket);

    const b = await handshake(middleware, 'ip-a2');
    expect(b.next.mock.calls[0][0]).toBeInstanceOf(Error);

    // same limit, different IP works
    const c = await handshake(middleware, 'ip-b', { headers: { 'x-forwarded-for': '203.0.113.9' }, address: '10.9.9.9' });
    expect(c.next).toHaveBeenCalledWith();

    // after the first socket disconnects, the slot frees up
    const conn = connectSocket(getConnection, a.socket);
    conn.disconnect();
    const d = await handshake(middleware, 'ip-a3');
    expect(d.next).toHaveBeenCalledWith();
  });

  it('auth still decides first: bad token over connection limit gets the auth error', async () => {
    const { middleware } = buildManager({
      enabled: true,
      windowMs: 60_000,
      maxConnectionsPerIp: 1,
    });

    const admitted = await handshake(middleware, 'auth-1');
    expect(admitted.next).toHaveBeenCalledWith();

    const badToken = await new SignJWT({ sub: 'x' })
      .setProtectedHeader({ alg: 'HS256' })
      .sign(new TextEncoder().encode('wrong-secret'));
    const socket: any = {
      id: 'auth-2',
      data: {},
      handshake: { auth: { token: badToken }, headers: {}, address: '10.0.0.1' },
    };
    const next = vi.fn();
    await middleware(socket, next);
    expect(next.mock.calls[0][0].message).toBe('Forbidden');
  });

  it('x-forwarded-for groups connections per original client', async () => {
    const { middleware } = buildManager({
      enabled: true,
      windowMs: 60_000,
      maxConnectionsPerIp: 1,
    });

    const viaProxy = (id: string, ip: string) =>
      handshake(middleware, id, { headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` } });

    const one = await viaProxy('xff-1', '198.51.100.1');
    expect(one.next).toHaveBeenCalledWith();
    const two = await viaProxy('xff-2', '198.51.100.1');
    expect(two.next.mock.calls[0][0].message).toBe('Too many connections');
    const other = await viaProxy('xff-3', '198.51.100.2');
    expect(other.next).toHaveBeenCalledWith();
  });
});
