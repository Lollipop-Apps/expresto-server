import type { Request, Response } from 'express';
import { SignJWT } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../src/lib/config';
import { HttpError } from '../../src/lib/errors';
import { EventBus } from '../../src/lib/events';
import { HookManager, LifecycleHook, type HookContext } from '../../src/lib/hooks';
import type { AppLogger } from '../../src/lib/logger';
import type { ServiceRegistry } from '../../src/lib/services/service-registry';
import { SecurityProvider, type RouteSecurityMeta } from '../../src/lib/security/security-provider';

function createLoggerMock(): AppLogger {
  return {
    app: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    },
    access: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    },
  } as unknown as AppLogger;
}

function createConfig(): AppConfig {
  return {
    port: 3000,
    contextRoot: '/api',
    log: { directory: './logs', level: 'debug' },
    auth: {
      jwt: {
        enabled: true,
        secret: 'test-secret',
        algorithm: 'HS256',
      },
      basic: {
        enabled: true,
        users: { alice: 'password123' },
      },
    },
  } as unknown as AppConfig;
}

const jwtMeta: RouteSecurityMeta = {
  mode: 'jwt',
  controller: 'test-controller',
  fullPath: '/api/secure/jwt',
  handlerPath: 'test-handler',
  method: 'GET',
};

const publicMeta: RouteSecurityMeta = {
  ...jwtMeta,
  mode: 'none',
  fullPath: '/api/open',
};

const basicMeta: RouteSecurityMeta = {
  ...jwtMeta,
  mode: 'basic',
  fullPath: '/api/secure/basic',
};

function createServices(): ServiceRegistry {
  return {} as unknown as ServiceRegistry;
}

async function signTestToken(sub: string): Promise<string> {
  return new SignJWT({ sub })
    .setProtectedHeader({ alg: 'HS256' })
    .sign(new TextEncoder().encode('test-secret'));
}

interface RunResult {
  /** Value passed to next(): undefined on pass-through, HttpError on rejection. */
  nextArg: unknown;
  /** 'NOT_CALLED' when the pipeline stopped without ever invoking next(). */
  nextCalled: boolean;
  events: Array<{ event: string; payload: Record<string, unknown> }>;
}

async function runMiddleware(
  provider: SecurityProvider,
  meta: RouteSecurityMeta,
  req: Partial<Request>,
  res: Partial<Response>
): Promise<RunResult> {
  const middleware = provider.createMiddleware(meta);
  return await new Promise<RunResult>(resolve => {
    let settled = false;
    const finish = (nextArg: unknown, nextCalled: boolean) => {
      if (!settled) {
        settled = true;
        resolve({ nextArg, nextCalled, events: [] });
      }
    };
    // A stopped pipeline never calls next(); resolve via timeout in that case.
    // The fallback must stay well above the slowest instrumented path: under
    // full-suite coverage load the positive path can exceed 50 ms and used to
    // lose this race (nextCalled=false flake). 2 s costs one negative test
    // only and cannot race a path that is expected to call next().
    setTimeout(() => finish(undefined, false), 2000);
    middleware(req as Request, res as Response, (err?: unknown) => {
      finish(err, true);
    });
  });
}

function collectEvents(
  eventBus: EventBus
): Array<{ event: string; payload: Record<string, unknown> }> {
  const seen: Array<{ event: string; payload: Record<string, unknown> }> = [];
  eventBus.onAny((event, payload) => {
    seen.push({ event, payload: payload as Record<string, unknown> });
  });
  return seen;
}

function authorizeEvents(seen: Array<{ event: string; payload: Record<string, unknown> }>) {
  return seen
    .filter(x => x.event === 'expresto-server.security.authorize')
    .map(x => x.payload);
}

function setup() {
  const hooks = new HookManager();
  const eventBus = new EventBus();
  const seen = collectEvents(eventBus);
  const logger = createLoggerMock();
  const provider = new SecurityProvider(
    createConfig(),
    logger,
    hooks,
    createServices(),
    eventBus
  );
  return { hooks, eventBus, seen, logger, provider };
}

describe('SecurityProvider hook pipeline', () => {
  it('runs the full pipeline in order on a secured route with valid JWT', async () => {
    const { hooks, seen, provider } = setup();
    const order: string[] = [];
    const authSeen: unknown[] = [];

    hooks.on(LifecycleHook.BEFORE_AUTH, (ctx: HookContext) => {
      order.push('beforeAuth');
      authSeen.push((ctx.request as Request & { auth?: unknown }).auth);
      expect(ctx.response).toBeDefined();
    });
    hooks.on(LifecycleHook.AFTER_AUTH, (ctx: HookContext) => {
      order.push('afterAuth');
      authSeen.push((ctx.request as Request & { auth?: { sub?: string } }).auth);
    });
    hooks.on(LifecycleHook.BEFORE_AUTHORIZE, () => { order.push('beforeAuthorize'); });
    hooks.on(LifecycleHook.SECURITY, () => { order.push('security'); });
    hooks.on(LifecycleHook.AFTER_AUTHORIZE, () => { order.push('afterAuthorize'); });

    const token = await signTestToken('pipeline-user');
    const result = await runMiddleware(
      provider,
      jwtMeta,
      {
        method: 'GET',
        originalUrl: '/api/secure/jwt',
        url: '/api/secure/jwt',
        headers: { authorization: `Bearer ${token}` },
      },
      { set: vi.fn() }
    );

    expect(result.nextCalled).toBe(true);
    expect(result.nextArg).toBeUndefined();
    expect(order).toEqual([
      'beforeAuth',
      'afterAuth',
      'beforeAuthorize',
      'security',
      'afterAuthorize',
    ]);
    // beforeAuth ran before credential validation, afterAuth after it.
    expect(authSeen[0]).toBeUndefined();
    expect((authSeen[1] as { sub?: string }).sub).toBe('pipeline-user');

    const events = authorizeEvents(seen);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(
      expect.objectContaining({ result: 'allowed', mode: 'jwt' })
    );
  });

  it('runs auth-stage hooks on basic routes too', async () => {
    const { hooks, provider } = setup();
    const order: string[] = [];
    hooks.on(LifecycleHook.BEFORE_AUTH, () => { order.push('beforeAuth'); });
    hooks.on(LifecycleHook.AFTER_AUTH, () => { order.push('afterAuth'); });
    hooks.on(LifecycleHook.BEFORE_AUTHORIZE, () => { order.push('beforeAuthorize'); });
    hooks.on(LifecycleHook.AFTER_AUTHORIZE, () => { order.push('afterAuthorize'); });

    const credentials = Buffer.from('alice:password123').toString('base64');
    const result = await runMiddleware(
      provider,
      basicMeta,
      {
        method: 'GET',
        originalUrl: '/api/secure/basic',
        url: '/api/secure/basic',
        headers: { authorization: `Basic ${credentials}` },
      },
      { set: vi.fn() }
    );

    expect(result.nextCalled).toBe(true);
    expect(result.nextArg).toBeUndefined();
    expect(order).toEqual(['beforeAuth', 'afterAuth', 'beforeAuthorize', 'afterAuthorize']);
  });

  it('skips auth-stage hooks on public routes but keeps authorize stages', async () => {
    const { hooks, seen, provider } = setup();
    const order: string[] = [];
    hooks.on(LifecycleHook.BEFORE_AUTH, () => { order.push('beforeAuth'); });
    hooks.on(LifecycleHook.AFTER_AUTH, () => { order.push('afterAuth'); });
    hooks.on(LifecycleHook.BEFORE_AUTHORIZE, () => { order.push('beforeAuthorize'); });
    hooks.on(LifecycleHook.SECURITY, () => { order.push('security'); });
    hooks.on(LifecycleHook.AFTER_AUTHORIZE, () => { order.push('afterAuthorize'); });

    const result = await runMiddleware(
      provider,
      publicMeta,
      { method: 'GET', originalUrl: '/api/open', url: '/api/open', headers: {} },
      { set: vi.fn() }
    );

    expect(result.nextCalled).toBe(true);
    expect(result.nextArg).toBeUndefined();
    expect(order).toEqual(['beforeAuthorize', 'security', 'afterAuthorize']);
    expect(authorizeEvents(seen)[0]).toEqual(
      expect.objectContaining({ result: 'allowed', mode: 'none' })
    );
  });

  it('beforeAuth can block the request with its own 401', async () => {
    const { hooks, seen, provider } = setup();
    const order: string[] = [];
    hooks.on(LifecycleHook.BEFORE_AUTH, () => {
      throw new HttpError(401, 'custom block');
    });
    hooks.on(LifecycleHook.AFTER_AUTH, () => { order.push('afterAuth'); });
    hooks.on(LifecycleHook.BEFORE_AUTHORIZE, () => { order.push('beforeAuthorize'); });
    hooks.on(LifecycleHook.SECURITY, () => { order.push('security'); });
    hooks.on(LifecycleHook.AFTER_AUTHORIZE, () => { order.push('afterAuthorize'); });

    const token = await signTestToken('blocked-user');
    const result = await runMiddleware(
      provider,
      jwtMeta,
      {
        method: 'GET',
        originalUrl: '/api/secure/jwt',
        url: '/api/secure/jwt',
        headers: { authorization: `Bearer ${token}` },
      },
      { set: vi.fn() }
    );

    expect(result.nextCalled).toBe(true);
    expect(result.nextArg).toBeInstanceOf(HttpError);
    expect((result.nextArg as HttpError).status).toBe(401);
    expect((result.nextArg as HttpError).message).toBe('custom block');
    // The pipeline stopped: no later stage ran, no credential was validated.
    expect(order).toEqual([]);

    const events = authorizeEvents(seen);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(
      expect.objectContaining({
        ts: expect.any(String),
        source: 'security-provider',
        mode: 'jwt',
        method: 'GET',
        path: '/api/secure/jwt',
        route: '/api/secure/jwt',
        controller: 'test-controller',
        result: 'denied',
        status: 401,
        error: 'custom block',
      })
    );
  });

  it('beforeAuth can answer on its own; pipeline stops without next()', async () => {
    const { hooks, seen, provider } = setup();
    const order: string[] = [];
    hooks.on(LifecycleHook.BEFORE_AUTH, (ctx: HookContext) => {
      const res = ctx.response as Response;
      res.statusCode = 401;
      res.headersSent = true;
    });
    hooks.on(LifecycleHook.AFTER_AUTH, () => { order.push('afterAuth'); });
    hooks.on(LifecycleHook.BEFORE_AUTHORIZE, () => { order.push('beforeAuthorize'); });

    const token = await signTestToken('answered-user');
    const result = await runMiddleware(
      provider,
      jwtMeta,
      {
        method: 'GET',
        originalUrl: '/api/secure/jwt',
        url: '/api/secure/jwt',
        headers: { authorization: `Bearer ${token}` },
      },
      { set: vi.fn(), statusCode: 200, headersSent: false }
    );

    // The framework must never hand the request to the controller.
    expect(result.nextCalled).toBe(false);
    expect(order).toEqual([]);

    const events = authorizeEvents(seen);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(
      expect.objectContaining({
        result: 'denied',
        status: 401,
        error: 'handled by security hook response',
      })
    );
  });

  it('beforeAuthorize can prevent authorization with 403', async () => {
    const { hooks, seen, provider } = setup();
    const order: string[] = [];
    hooks.on(LifecycleHook.BEFORE_AUTHORIZE, () => {
      throw new HttpError(403, 'denied by rule');
    });
    hooks.on(LifecycleHook.SECURITY, () => { order.push('security'); });
    hooks.on(LifecycleHook.AFTER_AUTHORIZE, () => { order.push('afterAuthorize'); });

    const result = await runMiddleware(
      provider,
      publicMeta,
      { method: 'GET', originalUrl: '/api/open', url: '/api/open', headers: {} },
      { set: vi.fn() }
    );

    expect(result.nextCalled).toBe(true);
    expect(result.nextArg).toBeInstanceOf(HttpError);
    expect((result.nextArg as HttpError).status).toBe(403);
    expect((result.nextArg as HttpError).message).toBe('denied by rule');
    expect(order).toEqual([]);

    const events = authorizeEvents(seen);
    expect(events[0]).toEqual(
      expect.objectContaining({ result: 'denied', status: 403, error: 'denied by rule' })
    );
  });

  it('preserves an explicit HttpError status thrown by a pipeline hook', async () => {
    const { hooks, provider } = setup();
    hooks.on(LifecycleHook.BEFORE_AUTHORIZE, () => {
      throw new HttpError(429, 'slow down');
    });

    const result = await runMiddleware(
      provider,
      publicMeta,
      { method: 'GET', originalUrl: '/api/open', url: '/api/open', headers: {} },
      { set: vi.fn() }
    );

    expect(result.nextArg).toBeInstanceOf(HttpError);
    expect((result.nextArg as HttpError).status).toBe(429);
  });

  describe('fail-closed on hook errors', () => {
    const cases: Array<{
      name: string;
      hook: LifecycleHook;
      meta: RouteSecurityMeta;
      status: number;
      message: string;
      // Sync throws and async rejections run through different code paths
      // (listener throw vs. awaited rejection in HookManager.emit); both
      // stages must stay covered (EXPSTO-1N scope-3, criterion 11).
      style: 'sync' | 'async-rejection';
    }> = [
      {
        name: 'beforeAuth',
        hook: LifecycleHook.BEFORE_AUTH,
        meta: jwtMeta,
        status: 401,
        message: 'Unauthorized',
        style: 'sync',
      },
      {
        name: 'afterAuth',
        hook: LifecycleHook.AFTER_AUTH,
        meta: jwtMeta,
        status: 401,
        message: 'Unauthorized',
        style: 'sync',
      },
      {
        name: 'beforeAuthorize',
        hook: LifecycleHook.BEFORE_AUTHORIZE,
        meta: publicMeta,
        status: 403,
        message: 'Forbidden',
        style: 'async-rejection',
      },
      {
        name: 'afterAuthorize',
        hook: LifecycleHook.AFTER_AUTHORIZE,
        meta: publicMeta,
        status: 403,
        message: 'Forbidden',
        style: 'async-rejection',
      },
    ];

    for (const testCase of cases) {
      it(`${testCase.name} throwing a plain error (${testCase.style}) rejects fail-closed with ${testCase.status}`, async () => {
        const { hooks, seen, provider } = setup();
        hooks.on(testCase.hook, () => {
          if (testCase.style === 'async-rejection') {
            return Promise.reject(new Error('boom'));
          }
          throw new Error('boom');
        });

        const headers: Record<string, string> = {};
        if (testCase.meta.mode === 'jwt') {
          headers.authorization = `Bearer ${await signTestToken('fail-closed-user')}`;
        }

        const result = await runMiddleware(
          provider,
          testCase.meta,
          {
            method: 'GET',
            originalUrl: testCase.meta.fullPath,
            url: testCase.meta.fullPath,
            headers,
          },
          { set: vi.fn() }
        );

        expect(result.nextCalled).toBe(true);
        expect(result.nextArg).toBeInstanceOf(HttpError);
        expect((result.nextArg as HttpError).status).toBe(testCase.status);
        expect((result.nextArg as HttpError).message).toBe(testCase.message);

        const events = authorizeEvents(seen);
        expect(events).toHaveLength(1);
        expect(events[0]).toEqual(
          expect.objectContaining({ result: 'denied', status: testCase.status })
        );
      });
    }
  });

  it('keeps behavior unchanged when no hooks are registered', async () => {
    const { seen, provider } = setup();
    const token = await signTestToken('quiet-user');

    const result = await runMiddleware(
      provider,
      jwtMeta,
      {
        method: 'GET',
        originalUrl: '/api/secure/jwt',
        url: '/api/secure/jwt',
        headers: { authorization: `Bearer ${token}` },
      },
      { set: vi.fn() }
    );

    expect(result.nextCalled).toBe(true);
    expect(result.nextArg).toBeUndefined();
    const events = authorizeEvents(seen);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(expect.objectContaining({ result: 'allowed' }));
  });
});
