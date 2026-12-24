// E7 (EXPSTO-HARDEN): /__metrics follows the ops security chain (ADR-019).
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import type { Application } from 'express';
import { SignJWT } from 'jose';
import { createServer } from '../../src/index';
import type { AppConfig } from '../../src/lib/config';

const JWT_SECRET = 'metrics-e7-test-secret-value';
const BASIC_USER = 'ops-viewer';
const BASIC_PW = 'metrics-e7-basic-pw';

function baseConfig(ops: AppConfig['ops']): AppConfig {
  return {
    port: 0,
    host: '127.0.0.1',
    contextRoot: '/api',
    controllersPath: 'tests/controllers',
    log: {
      access: './tests/logs/access.log',
      application: './tests/logs/application.log',
      level: 'fatal',
      traceRequests: false,
    },
    cors: { enabled: false, options: {} },
    helmet: { enabled: false, options: {} },
    rateLimit: { enabled: false, options: {} },
    metrics: { endpoint: '/__metrics' },
    telemetry: { enabled: false },
    ops,
    auth: {
      jwt: { enabled: true, secret: JWT_SECRET, algorithm: 'HS256', expiresIn: '1h' },
      basic: { enabled: true, users: { [BASIC_USER]: BASIC_PW } },
    },
  };
}

async function start(ops: AppConfig['ops']): Promise<Application> {
  const server = await createServer(baseConfig(ops));
  return server.app;
}

function basicHeader(username: string = BASIC_USER, password: string = BASIC_PW): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

async function validToken(): Promise<string> {
  return new SignJWT({ sub: 'metrics-tester' })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

describe('Ops security covers /__metrics (E7)', () => {
  describe('mode none (documented open default)', () => {
    let app: Application;
    beforeAll(async () => {
      app = await start({ enabled: true, secure: 'none' });
    });

    it('answers without credentials', async () => {
      const res = await request(app).get('/__metrics');
      expect(res.status).toBe(200);
      expect(res.text).toContain('http_requests_total');
    });
  });

  describe('mode basic', () => {
    let app: Application;
    beforeAll(async () => {
      app = await start({ enabled: true, secure: 'basic' });
    });

    it('rejects anonymous scrapes with 401', async () => {
      const res = await request(app).get('/__metrics');
      expect(res.status).toBe(401);
      expect(res.headers['www-authenticate']).toContain('Basic');
    });

    it('rejects wrong credentials with 401', async () => {
      const res = await request(app).get('/__metrics').set('authorization', basicHeader(BASIC_USER, 'wrong-pw'));
      expect(res.status).toBe(401);
    });

    it('serves metrics with valid credentials', async () => {
      const res = await request(app).get('/__metrics').set('authorization', basicHeader());
      expect(res.status).toBe(200);
      expect(res.text).toContain('http_requests_total');
    });
  });

  describe('mode jwt', () => {
    let app: Application;
    beforeAll(async () => {
      app = await start({ enabled: true, secure: 'jwt' });
    });

    it('rejects anonymous scrapes with 401', async () => {
      const res = await request(app).get('/__metrics');
      expect(res.status).toBe(401);
    });

    it('rejects forged tokens with 403', async () => {
      const forged = await new SignJWT({ sub: 'attacker' })
        .setProtectedHeader({ alg: 'HS256' })
        .setExpirationTime('5m')
        .sign(new TextEncoder().encode('wrong-secret-metrics-e7'));
      const res = await request(app).get('/__metrics').set('authorization', `Bearer ${forged}`);
      expect(res.status).toBe(403);
    });

    it('serves metrics with a valid token', async () => {
      const res = await request(app).get('/__metrics').set('authorization', `Bearer ${await validToken()}`);
      expect(res.status).toBe(200);
      expect(res.text).toContain('http_requests_total');
    });
  });

  describe('ops disabled with metrics enabled (ADR-019 documented posture)', () => {
    let app: Application;
    beforeAll(async () => {
      app = await start({ enabled: false });
    });

    it('keeps the metrics endpoint governed by ops.secure (unset -> none -> open)', async () => {
      const res = await request(app).get('/__metrics');
      // ops.enabled=false removes the __ops controller; the metrics endpoint
      // keeps its own metrics.enabled switch and follows ops.secure, which is
      // the documented default 'none' here. Locking this in as documented
      // behavior of ADR-019, not an oversight.
      expect(res.status).toBe(200);
    });
  });

  describe('metrics disabled', () => {
    let app: Application;
    beforeAll(async () => {
      const config = baseConfig({ enabled: true, secure: 'basic' });
      config.metrics = { enabled: false, endpoint: '/__metrics' };
      const server = await createServer(config);
      app = server.app;
    });

    it('does not expose the endpoint at all', async () => {
      const res = await request(app).get('/__metrics');
      expect(res.status).toBe(404);
    });
  });
});
