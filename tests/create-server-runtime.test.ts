import { once } from 'node:events';
import path from 'node:path';
import log4js from 'log4js';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from '../src/index';
import { hookManager, LifecycleHook } from '../src/lib/hooks';

function createConfig(overrides: Record<string, any> = {}) {
  const base = {
    port: 0,
    host: '127.0.0.1',
    contextRoot: '/api',
    controllersPath: 'tests/controllers',
    log: {
      access: './tests/logs/access.log',
      application: './tests/logs/application.log',
      level: 'ERROR',
      traceRequests: false,
    },
    cors: { enabled: false, options: {} },
    helmet: { enabled: false, options: {} },
    rateLimit: { enabled: false, options: {} },
    metrics: { enabled: true, endpoint: '/__metrics' },
    telemetry: { enabled: false },
    auth: { jwt: { enabled: false }, basic: { enabled: false } },
  };

  return {
    ...base,
    ...overrides,
    log: { ...base.log, ...(overrides.log ?? {}) },
    cors: { ...base.cors, ...(overrides.cors ?? {}) },
    helmet: { ...base.helmet, ...(overrides.helmet ?? {}) },
    rateLimit: { ...base.rateLimit, ...(overrides.rateLimit ?? {}) },
    metrics: { ...base.metrics, ...(overrides.metrics ?? {}) },
    telemetry: { ...base.telemetry, ...(overrides.telemetry ?? {}) },
    auth: {
      jwt: { ...base.auth.jwt, ...(overrides.auth?.jwt ?? {}) },
      basic: { ...base.auth.basic, ...(overrides.auth?.basic ?? {}) },
    },
  };
}

function waitForDeferredMiddleware() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

async function closeHttpServer(server: { close: (callback: (err?: Error) => void) => void }) {
  await new Promise<void>((resolve, reject) => {
    server.close(err => (err ? reject(err) : resolve()));
  });
}

function captureProcessHandlers() {
  const handlers = new Map<string, (...args: any[]) => any>();
  vi.spyOn(process, 'on').mockImplementation(((event: string, handler: (...args: any[]) => any) => {
    handlers.set(String(event), handler);
    return process;
  }) as any);
  return handlers;
}

function isolateHookManager() {
  const listeners = (hookManager as any).listeners as Map<
    LifecycleHook,
    Array<(ctx: unknown) => unknown>
  >;
  const snapshot = new Map(
    Array.from(listeners.entries(), ([hook, callbacks]) => [hook, [...callbacks]])
  );

  listeners.clear();

  return () => {
    listeners.clear();
    for (const [hook, callbacks] of snapshot.entries()) {
      listeners.set(hook, callbacks);
    }
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createServer runtime behavior', () => {
  it('uses the built-in error handler for object and string errors', async () => {
    captureProcessHandlers();
    const runtime = await createServer(createConfig());
    const seen: unknown[] = [];
    runtime.eventBus.on('expresto-server.http.request_error', payload => {
      seen.push(payload);
    });

    runtime.app.get('/api/fail-object', (_req, _res, next) => {
      next({ status: 422, code: 'VALIDATION_FAILED', message: 'Bad input' });
    });
    runtime.app.get('/api/fail-string', (_req, _res, next) => {
      next('boom');
    });

    await waitForDeferredMiddleware();

    const objectRes = await request(runtime.app)
      .get('/api/fail-object')
      .set('x-request-id', 'req-123');
    expect(objectRes.status).toBe(422);
    expect(objectRes.body).toEqual({
      error: {
        message: 'Bad input',
        code: 'VALIDATION_FAILED',
      },
      requestId: 'req-123',
    });

    const stringRes = await request(runtime.app).get('/api/fail-string');
    expect(stringRes.status).toBe(500);
    expect(stringRes.body.error.message).toBe('Internal Server Error');
    expect(stringRes.body.error.code).toBeUndefined();

    expect(seen).toEqual([
      expect.objectContaining({
        source: 'http-error-handler',
        status: 422,
        url: '/api/fail-object',
        method: 'GET',
        code: 'VALIDATION_FAILED',
        message: 'Bad input',
      }),
      expect.objectContaining({
        source: 'http-error-handler',
        status: 500,
        url: '/api/fail-string',
        method: 'GET',
        code: undefined,
        message: 'Internal Server Error',
      }),
    ]);
  });

  it('attaches rate limiting when enabled in config', async () => {
    captureProcessHandlers();
    const runtime = await createServer(
      createConfig({
        rateLimit: {
          enabled: true,
          options: {
            windowMs: 60_000,
            max: 1,
            standardHeaders: false,
            legacyHeaders: false,
          },
        },
      })
    );

    const first = await request(runtime.app).get('/api/__health');
    const second = await request(runtime.app).get('/api/__health');

    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
  });

  it('starts the scheduler through createServer() when scheduler config is enabled', async () => {
    captureProcessHandlers();
    const runtime = await createServer(path.resolve(__dirname, 'config/scheduler.json'));

    expect(runtime.services.has('scheduler')).toBe(true);

    const scheduler = runtime.services.get<any>('scheduler');
    expect((scheduler as any).tasks.size).toBeGreaterThan(0);

    await scheduler.shutdown();
    runtime.services.delete('scheduler');
  });

  it('exposes the Socket.IO server only after app.listen() when WebSockets are enabled', async () => {
    captureProcessHandlers();
    const runtime = await createServer(
      createConfig({
        websocket: {
          enabled: true,
          path: '/socket.io-test',
          cors: { origin: '*', methods: ['GET'] },
        },
        auth: {
          jwt: {
            enabled: true,
            secret: 'test-secret',
            algorithm: 'HS256',
          },
          basic: {
            enabled: false,
          },
        },
      })
    );

    expect(runtime.getSocketServer()).toBeUndefined();
    expect(runtime.services.has('websocketManager')).toBe(false);

    const httpServer = runtime.app.listen(0, '127.0.0.1');
    await once(httpServer, 'listening');

    const io = runtime.getSocketServer();
    expect(io).toBeDefined();
    expect(io?.path()).toBe('/socket.io-test');
    expect(runtime.services.has('websocketManager')).toBe(true);

    const customConnectionHandler = vi.fn(
      (socket: { on: (event: string, cb: () => void) => void }) => {
        socket.on('custom:ping', () => {});
      }
    );

    io?.on('connection', customConnectionHandler);
    const connectionListeners = io?.listeners('connection') ?? [];
    expect(connectionListeners).toContain(customConnectionHandler);

    const fakeSocket = {
      id: 'socket-1',
      data: {
        auth: { sub: 'user-1' },
        context: { user: 'user-1', token: 'token-1', requestId: 'req-1' },
      },
      on: vi.fn(),
      onAny: vi.fn(),
    };

    const registeredHandler = connectionListeners.find(
      listener => listener === customConnectionHandler
    ) as ((socket: typeof fakeSocket) => void) | undefined;
    registeredHandler?.(fakeSocket);

    expect(customConnectionHandler).toHaveBeenCalledWith(fakeSocket);
    expect(fakeSocket.on).toHaveBeenCalledWith('custom:ping', expect.any(Function));

    await closeHttpServer(httpServer);
  });

  it('rejects unsupported clustered WebSocket startup with a clear error', async () => {
    captureProcessHandlers();

    await expect(
      createServer(
        createConfig({
          cluster: { enabled: true },
          websocket: {
            enabled: true,
          },
          auth: {
            jwt: {
              enabled: true,
              secret: 'test-secret',
              algorithm: 'HS256',
            },
            basic: {
              enabled: false,
            },
          },
        })
      )
    ).rejects.toThrow(
      '[Cluster] websocket.enabled is not supported with cluster.enabled; disable WebSockets or run a single worker'
    );
  });

  it('keeps the Socket.IO accessor undefined after app.listen() when WebSockets are disabled', async () => {
    captureProcessHandlers();
    const runtime = await createServer(createConfig());

    const httpServer = runtime.app.listen(0, '127.0.0.1');
    await once(httpServer, 'listening');

    expect(runtime.getSocketServer()).toBeUndefined();
    expect(runtime.services.has('websocketManager')).toBe(false);

    await closeHttpServer(httpServer);
  });

  it('runs lifecycle hooks in order and exposes the app during bootstrap', async () => {
    captureProcessHandlers();
    const restoreHooks = isolateHookManager();
    const order: string[] = [];

    try {
      hookManager.on(LifecycleHook.INITIALIZE, ctx => {
        order.push(LifecycleHook.INITIALIZE);
        expect(ctx.app).toBeDefined();
      });

      hookManager.on(LifecycleHook.STARTUP, ctx => {
        order.push(LifecycleHook.STARTUP);
        expect(ctx.services.has('routes')).toBe(false);
      });

      hookManager.on(LifecycleHook.PRE_INIT, ctx => {
        order.push(LifecycleHook.PRE_INIT);
        ctx.app!.use((_req, res, next) => {
          res.setHeader('x-pre-init-hook', 'true');
          next();
        });
      });

      hookManager.on(LifecycleHook.CUSTOM_MIDDLEWARE, ctx => {
        order.push(LifecycleHook.CUSTOM_MIDDLEWARE);
        ctx.app!.use((_req, res, next) => {
          res.setHeader('x-custom-hook', 'true');
          next();
        });
      });

      hookManager.on(LifecycleHook.POST_INIT, ctx => {
        order.push(LifecycleHook.POST_INIT);
        expect(ctx.services.has('routes')).toBe(true);
      });

      const runtime = await createServer(createConfig());
      const res = await request(runtime.app).get('/api/ping').set('Origin', 'https://example.com');

      expect(res.status).toBe(200);
      expect(res.headers['x-pre-init-hook']).toBe('true');
      expect(res.headers['x-custom-hook']).toBe('true');
      expect(order).toEqual([
        LifecycleHook.INITIALIZE,
        LifecycleHook.STARTUP,
        LifecycleHook.PRE_INIT,
        LifecycleHook.CUSTOM_MIDDLEWARE,
        LifecycleHook.POST_INIT,
      ]);
    } finally {
      restoreHooks();
    }
  });

  it('respects cors.enabled and helmet.enabled when explicitly disabled', async () => {
    captureProcessHandlers();
    const runtime = await createServer(createConfig());

    const res = await request(runtime.app).get('/api/ping').set('Origin', 'https://example.com');

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['x-dns-prefetch-control']).toBeUndefined();
  });

  it('applies cors and helmet middleware when enabled', async () => {
    captureProcessHandlers();
    const runtime = await createServer(
      createConfig({
        cors: { enabled: true, options: { origin: '*' } },
        helmet: { enabled: true, options: {} },
      })
    );

    const res = await request(runtime.app).get('/api/ping').set('Origin', 'https://example.com');

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['x-dns-prefetch-control']).toBe('off');
  });

  it('does not expose the Prometheus endpoint when metrics are disabled', async () => {
    captureProcessHandlers();
    const runtime = await createServer(
      createConfig({
        metrics: { enabled: false, endpoint: '/__metrics' },
      })
    );

    const res = await request(runtime.app).get('/__metrics');

    expect(res.status).toBe(404);
  });

  it('shuts services down and exits cleanly on SIGINT', async () => {
    const handlers = captureProcessHandlers();
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation(((_code?: number) => undefined as never) as (code?: number) => never);
    const shutdownSpy = vi
      .spyOn(log4js as typeof log4js & { shutdown: (callback: () => void) => void }, 'shutdown')
      .mockImplementation(callback => callback());

    const runtime = await createServer(createConfig());
    const serviceShutdown = vi.fn().mockResolvedValue(undefined);
    runtime.services.register('demo-service', { shutdown: serviceShutdown });

    await handlers.get('SIGINT')?.();

    expect(serviceShutdown).toHaveBeenCalledTimes(1);
    expect(shutdownSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(runtime.services.list()).toEqual([]);
  });

  it('shuts the active HTTP server down on SIGINT after app.listen()', async () => {
    const handlers = captureProcessHandlers();
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation(((_code?: number) => undefined as never) as (code?: number) => never);
    const shutdownSpy = vi
      .spyOn(log4js as typeof log4js & { shutdown: (callback: () => void) => void }, 'shutdown')
      .mockImplementation(callback => callback());

    const runtime = await createServer(createConfig());
    const httpServer = runtime.app.listen(0, '127.0.0.1');
    await once(httpServer, 'listening');

    const closeSpy = vi.spyOn(httpServer, 'close');
    const closed = once(httpServer, 'close');

    await handlers.get('SIGINT')?.();
    await closed;

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(shutdownSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('runs the fatal handler fallback for unhandled rejections', async () => {
    const handlers = captureProcessHandlers();
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation(((_code?: number) => undefined as never) as (code?: number) => never);
    const shutdownSpy = vi
      .spyOn(log4js as typeof log4js & { shutdown: (callback: () => void) => void }, 'shutdown')
      .mockImplementation(callback => callback());
    const clearTimeoutSpy = vi.spyOn(global, 'clearTimeout');

    const runtime = await createServer(createConfig());
    const serviceShutdown = vi.fn().mockResolvedValue(undefined);
    runtime.services.register('fatal-service', { shutdown: serviceShutdown });

    handlers.get('unhandledRejection')?.(new Error('boom'));
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    expect(serviceShutdown).toHaveBeenCalledTimes(1);
    expect(shutdownSpy).toHaveBeenCalledTimes(1);
    expect(clearTimeoutSpy).toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('replaces previously installed process handlers when a new runtime boots', async () => {
    const onSpy = vi.spyOn(process, 'on').mockReturnValue(process);
    const offSpy = vi.spyOn(process, 'off').mockReturnValue(process);

    await createServer(createConfig());
    onSpy.mockClear();
    offSpy.mockClear();

    await createServer(createConfig({ port: 3001 }));

    expect(offSpy).toHaveBeenCalledWith('unhandledRejection', expect.any(Function));
    expect(offSpy).toHaveBeenCalledWith('uncaughtException', expect.any(Function));
    expect(offSpy).toHaveBeenCalledWith('SIGINT', expect.any(Function));
    expect(offSpy).toHaveBeenCalledWith('SIGTERM', expect.any(Function));

    expect(onSpy).toHaveBeenCalledWith('unhandledRejection', expect.any(Function));
    expect(onSpy).toHaveBeenCalledWith('uncaughtException', expect.any(Function));
    expect(onSpy).toHaveBeenCalledWith('SIGINT', expect.any(Function));
    expect(onSpy).toHaveBeenCalledWith('SIGTERM', expect.any(Function));
  });

  it('aborts createServer() on a cyclic service dependency graph (fail-closed)', async () => {
    captureProcessHandlers();
    const restoreHooks = isolateHookManager();

    try {
      hookManager.on(LifecycleHook.STARTUP, ctx => {
        ctx.services.register('a', { shutdown: async () => {} }, { dependsOn: ['b'] });
        ctx.services.register('b', { shutdown: async () => {} }, { dependsOn: ['a'] });
      });

      await expect(createServer(createConfig())).rejects.toThrow(
        /Service dependency cycle detected: a -> b -> a\./
      );
    } finally {
      restoreHooks();
    }
  });

  it('aborts createServer() when a service depends on an unknown service (fail-closed)', async () => {
    captureProcessHandlers();
    const restoreHooks = isolateHookManager();

    try {
      hookManager.on(LifecycleHook.STARTUP, ctx => {
        ctx.services.register('redis', { shutdown: async () => {} }, { dependsOn: ['config'] });
      });

      await expect(createServer(createConfig())).rejects.toThrow(
        "Service 'redis' depends on unknown service 'config'."
      );
    } finally {
      restoreHooks();
    }
  });
});
