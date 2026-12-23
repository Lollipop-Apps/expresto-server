import fs from 'node:fs';
import path from 'node:path';
import log4js from 'log4js';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from '../src/index';

/**
 * EXPSTO-6 end-to-end proof: requestId propagation (HTTP in and out),
 * structured completion logging with duration, and requestId stability across
 * the full request chain (success, error, response header, log lines).
 */

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function createConfig(overrides: Record<string, unknown> = {}) {
  return {
    port: 0,
    host: '127.0.0.1',
    contextRoot: '/api',
    controllersPath: 'tests/controllers',
    log: {
      access: './tests/tmp/structured-access.log',
      application: './tests/tmp/structured-app.log',
      level: 'INFO',
      traceRequests: false,
    },
    cors: { enabled: false, options: {} },
    helmet: { enabled: false, options: {} },
    rateLimit: { enabled: false, options: {} },
    metrics: { enabled: false, endpoint: '/__metrics' },
    telemetry: { enabled: false },
    auth: { jwt: { enabled: false }, basic: { enabled: false } },
    ...overrides,
  };
}

function waitForDeferredMiddleware() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

function captureProcessHandlers() {
  vi.spyOn(process, 'on').mockImplementation(((() => process) as unknown) as typeof process.on);
}

/** Parses the JSON application log and returns structured data payloads. */
function readStructuredData(filePath: string): Array<Record<string, unknown>> {
  if (!fs.existsSync(filePath)) {
    return [];
  }
  const events: Array<Record<string, unknown>> = [];
  for (const line of fs.readFileSync(filePath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as { data?: unknown };
      const data = Array.isArray(event.data) ? event.data[0] : event.data;
      if (data && typeof data === 'object') {
        events.push(data as Record<string, unknown>);
      }
    } catch {
      // Non-JSON lines (startup pattern output) are irrelevant here.
    }
  }
  return events;
}

/** Flushes all log4js appenders so file output is readable. */
async function flushLog4js(): Promise<void> {
  await new Promise<void>(resolve => {
    (log4js as typeof log4js & { shutdown: (callback: () => void) => void }).shutdown(() =>
      resolve()
    );
  });
}

/** Polls the application log until a structured line matches or times out. */
async function waitForStructuredData(
  filePath: string,
  predicate: (data: Record<string, unknown>) => boolean,
  timeoutMs = 3000
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await flushLog4js();
    const events = readStructuredData(filePath);
    const hit = events.find(predicate);
    if (hit) {
      return hit;
    }
    if (Date.now() > deadline) {
      throw new Error(`no structured log line matched within ${timeoutMs}ms in ${filePath}`);
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

function freshLogPath(name: string): string {
  const filePath = path.join('tests', 'tmp', `${name}-${process.pid}.log`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) {
    fs.rmSync(filePath);
  }
  return filePath;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('structured request logging (EXPSTO-6)', () => {
  it('echoes x-request-id, sets the response header and logs a structured completion line with duration', async () => {
    captureProcessHandlers();
    const applicationLog = freshLogPath('structured-ok');
    const runtime = await createServer(
      createConfig({ log: { ...createConfig().log, application: applicationLog } }) as never
    );
    runtime.app.get('/api/structured-probe', (_req, res) => {
      res.json({ ok: true });
    });
    await waitForDeferredMiddleware();

    const res = await request(runtime.app)
      .get('/api/structured-probe')
      .set('x-request-id', 'chain-42');

    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toBe('chain-42');

    const completion = await waitForStructuredData(
      applicationLog,
      data => data.message === 'request completed' && data.requestId === 'chain-42'
    );
    expect(completion).toEqual(
      expect.objectContaining({
        message: 'request completed',
        requestId: 'chain-42',
        module: 'http',
        method: 'GET',
        path: '/api/structured-probe',
        status: 200,
      })
    );
    expect(typeof completion.duration).toBe('number');
    expect(completion.duration as number).toBeGreaterThanOrEqual(0);

  });

  it('generates a UUID requestId when the client sends no header', async () => {
    captureProcessHandlers();
    const runtime = await createServer(createConfig() as never);
    runtime.app.get('/api/structured-generated', (_req, res) => {
      res.json({ ok: true });
    });
    await waitForDeferredMiddleware();

    const res = await request(runtime.app).get('/api/structured-generated');

    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toMatch(UUID_V4_PATTERN);

  });

  it('keeps one requestId stable across the error chain (header, payload, log lines)', async () => {
    captureProcessHandlers();
    const applicationLog = freshLogPath('structured-error');
    const runtime = await createServer(
      createConfig({ log: { ...createConfig().log, application: applicationLog } }) as never
    );
    runtime.app.get('/api/structured-fail', (_req, _res, next) => {
      next(new Error('structured boom'));
    });
    await waitForDeferredMiddleware();

    const res = await request(runtime.app)
      .get('/api/structured-fail')
      .set('x-request-id', 'chain-err-7');

    expect(res.status).toBe(500);
    expect(res.headers['x-request-id']).toBe('chain-err-7');
    expect(res.body.requestId).toBe('chain-err-7');

    const errorLine = await waitForStructuredData(
      applicationLog,
      data => data.message === 'request_error' && data.requestId === 'chain-err-7'
    );
    expect(errorLine).toEqual(
      expect.objectContaining({
        message: 'request_error',
        requestId: 'chain-err-7',
        module: 'http',
        status: 500,
        method: 'GET',
        path: '/api/structured-fail',
      })
    );

    const completion = await waitForStructuredData(
      applicationLog,
      data => data.message === 'request completed' && data.requestId === 'chain-err-7'
    );
    expect(completion.status).toBe(500);

  });

  it('attaches the configured service name to structured request lines', async () => {
    captureProcessHandlers();
    const applicationLog = freshLogPath('structured-service');
    const runtime = await createServer(
      createConfig({
        log: { ...createConfig().log, application: applicationLog, service: 'billing-api' },
      }) as never
    );
    runtime.app.get('/api/structured-service', (_req, res) => {
      res.json({ ok: true });
    });
    await waitForDeferredMiddleware();

    await request(runtime.app).get('/api/structured-service');

    const completion = await waitForStructuredData(
      applicationLog,
      data => data.message === 'request completed' && data.service === 'billing-api'
    );
    expect(completion.module).toBe('http');

  });

  it('sanitizes hostile client-supplied request ids', async () => {
    captureProcessHandlers();
    const runtime = await createServer(createConfig() as never);
    runtime.app.get('/api/structured-sanitize', (_req, res) => {
      res.json({ ok: true });
    });
    await waitForDeferredMiddleware();

    const res = await request(runtime.app)
      .get('/api/structured-sanitize')
      .set('x-request-id', 'a b c"inject');

    expect(res.headers['x-request-id']).toBe('abcinject');

  });
});
