import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import {
  getRequestId,
  MAX_REQUEST_ID_LENGTH,
  REQUEST_ID_HEADER,
  requestContextMiddleware,
  resolveRequestId,
} from '../../src/lib/request-context';

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('resolveRequestId', () => {
  it('reuses a usable client-supplied header value', () => {
    expect(resolveRequestId('req-123')).toBe('req-123');
    expect(resolveRequestId(['first', 'second'])).toBe('first');
  });

  it('trims and strips unsafe characters instead of trusting the raw value', () => {
    expect(resolveRequestId('  sp!a ce/123 ')).toBe('space/123');
    expect(resolveRequestId('ok.id:name=value+extra~_@/=-')).toBe('ok.id:name=value+extra~_@/=-');
  });

  it('caps accepted ids at MAX_REQUEST_ID_LENGTH', () => {
    expect(resolveRequestId('x'.repeat(MAX_REQUEST_ID_LENGTH + 50))).toHaveLength(
      MAX_REQUEST_ID_LENGTH
    );
  });

  it('generates a UUID when the header is missing or unusable', () => {
    expect(resolveRequestId(undefined)).toMatch(UUID_V4_PATTERN);
    expect(resolveRequestId('')).toMatch(UUID_V4_PATTERN);
    expect(resolveRequestId('   ')).toMatch(UUID_V4_PATTERN);
    expect(resolveRequestId('!!!')).toMatch(UUID_V4_PATTERN);
    expect(resolveRequestId([])).toMatch(UUID_V4_PATTERN);
  });
});

interface Harness {
  req: Request;
  res: {
    statusCode: number;
    setHeader: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
  };
  logger: { info: ReturnType<typeof vi.fn> };
  next: ReturnType<typeof vi.fn>;
  finishHandler: () => void;
}

function createHarness(headerValue: string | string[] | undefined): Harness {
  const req = {
    headers: headerValue === undefined ? {} : { [REQUEST_ID_HEADER]: headerValue },
    method: 'GET',
    originalUrl: '/api/probe',
  } as unknown as Request;

  let finishHandler = (): void => {
    throw new Error('finish listener was not registered');
  };
  const res = {
    statusCode: 201,
    setHeader: vi.fn(),
    on: vi.fn((event: string, cb: () => void) => {
      if (event === 'finish') {
        finishHandler = cb;
      }
    }),
  };

  const logger = { info: vi.fn() };
  const next = vi.fn();
  const middleware = requestContextMiddleware({ logger: logger as never });
  middleware(req, res as unknown as Response, next);

  return { req, res, logger, next, finishHandler };
}

describe('requestContextMiddleware', () => {
  it('resolves the id, exposes it on the request and echoes it as response header', () => {
    const { req, res, next } = createHarness('chain-42');

    expect(getRequestId(req)).toBe('chain-42');
    expect(res.setHeader).toHaveBeenCalledWith(REQUEST_ID_HEADER, 'chain-42');
    expect(next).toHaveBeenCalledOnce();
  });

  it('registers exactly one finish listener per request', () => {
    const { res } = createHarness('chain-42');
    expect(res.on).toHaveBeenCalledTimes(1);
    expect(res.on).toHaveBeenCalledWith('finish', expect.any(Function));
  });

  it('logs one structured completion line with duration on response finish', () => {
    const { logger, finishHandler } = createHarness('chain-42');

    finishHandler();

    expect(logger.info).toHaveBeenCalledTimes(1);
    const [message, fields] = logger.info.mock.calls[0] as [string, Record<string, unknown>];
    expect(message).toBe('request completed');
    expect(fields.requestId).toBe('chain-42');
    expect(fields.method).toBe('GET');
    expect(fields.path).toBe('/api/probe');
    expect(fields.status).toBe(201);
    expect(typeof fields.duration).toBe('number');
    expect(fields.duration).toBeGreaterThanOrEqual(0);
  });

  it('generates and echoes a UUID when no header was sent', () => {
    const { req, res } = createHarness(undefined);
    const generated = getRequestId(req);
    expect(generated).toMatch(UUID_V4_PATTERN);
    expect(res.setHeader).toHaveBeenCalledWith(REQUEST_ID_HEADER, generated);
  });
});

describe('getRequestId', () => {
  it('returns undefined before the middleware ran', () => {
    expect(getRequestId({} as Request)).toBeUndefined();
  });
});
