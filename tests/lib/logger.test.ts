import log4js from 'log4js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildStructuredPayload,
  createStructuredLogger,
  getLogger,
} from '../../src/lib/logger';

describe('getLogger', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns dedicated application and access loggers', () => {
    const getLoggerSpy = vi.spyOn(log4js, 'getLogger');

    const logger = getLogger();

    expect(getLoggerSpy).toHaveBeenNthCalledWith(1, 'application');
    expect(getLoggerSpy).toHaveBeenNthCalledWith(2, 'access');
    expect(logger.app).toBeDefined();
    expect(logger.access).toBeDefined();
  });
});

function createLevelSpyLogger() {
  return {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
  } as unknown as log4js.Logger & Record<'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal', ReturnType<typeof vi.fn>>;
}

describe('createStructuredLogger', () => {
  it('emits a single payload with message and fields, keys sorted', () => {
    const target = createLevelSpyLogger();
    const structured = createStructuredLogger(target);

    structured.info('request completed', { duration: 12.5, requestId: 'req-1', module: 'http' });

    expect(target.info).toHaveBeenCalledTimes(1);
    const payload = target.info.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toEqual({
      message: 'request completed',
      requestId: 'req-1',
      module: 'http',
      duration: 12.5,
    });
    expect(Object.keys(payload)).toEqual([...Object.keys(payload)].sort());
  });

  it('merges child defaults and lets per-call fields win', () => {
    const target = createLevelSpyLogger();
    const parent = createStructuredLogger(target, { service: 'billing-api' });
    const child = parent.child({ module: 'websocket', service: 'overridden' });

    child.warn('ws note', { requestId: 'req-2', module: 'explicit' });

    const payload = target.warn.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toEqual({
      message: 'ws note',
      requestId: 'req-2',
      service: 'overridden',
      module: 'explicit',
    });
  });

  it('drops undefined field values', () => {
    const target = createLevelSpyLogger();
    const structured = createStructuredLogger(target, { service: undefined });

    structured.error('failed', { requestId: undefined, status: 500 });

    const payload = target.error.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toEqual({ message: 'failed', status: 500 });
    expect('requestId' in payload).toBe(false);
    expect('service' in payload).toBe(false);
  });

  it('delegates every level to the matching log4js method', () => {
    const target = createLevelSpyLogger();
    const structured = createStructuredLogger(target);

    structured.trace('t');
    structured.debug('d');
    structured.info('i');
    structured.warn('w');
    structured.error('e');
    structured.fatal('f');

    expect(target.trace.mock.calls[0][0]).toEqual({ message: 't' });
    expect(target.debug.mock.calls[0][0]).toEqual({ message: 'd' });
    expect(target.info.mock.calls[0][0]).toEqual({ message: 'i' });
    expect(target.warn.mock.calls[0][0]).toEqual({ message: 'w' });
    expect(target.error.mock.calls[0][0]).toEqual({ message: 'e' });
    expect(target.fatal.mock.calls[0][0]).toEqual({ message: 'f' });
  });

  it('exposes the wrapped log4js logger as raw', () => {
    const target = createLevelSpyLogger();
    expect(createStructuredLogger(target).raw).toBe(target);
  });

  it('keeps the message argument authoritative over a message field', () => {
    const target = createLevelSpyLogger();
    createStructuredLogger(target).info('real message', { message: 'ignored' });
    expect(target.info.mock.calls[0][0]).toEqual({ message: 'real message' });
  });
});

describe('buildStructuredPayload', () => {
  it('is deterministic for identical inputs regardless of insertion order', () => {
    const a = buildStructuredPayload('m', { b: 1, a: 2, requestId: 'r' });
    const b = buildStructuredPayload('m', { requestId: 'r', a: 2, b: 1 });
    expect(JSON.stringify(a)).toEqual(JSON.stringify(b));
    expect(Object.keys(a)).toEqual(['a', 'b', 'message', 'requestId']);
  });
});
