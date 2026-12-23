#!/usr/bin/env node
/**
 * End-to-end smoke check for the example app.
 *
 * Expects a running server (npm start) and exercises every supported feature
 * the example demonstrates: public/JWT/Basic routes, the plugin controller,
 * ops endpoints, and the authenticated WebSocket handshake.
 *
 * Env:
 *   SMOKE_BASE_URL  default http://127.0.0.1:4000
 * Exit code 0 and "SMOKE-OK" on success.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { io } from 'socket.io-client';
import { signToken } from 'expresto-server';

const here = path.dirname(fileURLToPath(import.meta.url));
const base = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:4000';
const config = JSON.parse(
  readFileSync(path.resolve(here, '..', 'middleware.config.json'), 'utf8')
);
const jwtSecret = config.auth.jwt.secret;
const token = await signToken({ sub: 'smoke-user' }, jwtSecret, 'HS512', '5m');

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

async function waitReady(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/meta`);
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise(r => setTimeout(r, 250));
  }
  return false;
}

if (!(await waitReady())) {
  console.error(`SMOKE-FAIL server not reachable at ${base}`);
  process.exit(1);
}

// 1. public route
{
  const res = await fetch(`${base}/api/meta`);
  const body = await res.json();
  check('GET /api/meta public', res.status === 200 && body.name === 'expresto-example-task-api');
}

// 1b. request-id correlation header (EXPSTO-6)
{
  const echoed = await fetch(`${base}/api/meta`, { headers: { 'x-request-id': 'smoke-req-1' } });
  check('x-request-id echoes client header', echoed.headers.get('x-request-id') === 'smoke-req-1');

  const generated = await fetch(`${base}/api/meta`);
  const genId = generated.headers.get('x-request-id') || '';
  check(
    'x-request-id generated when absent',
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(genId),
    genId
  );
}

// 2. JWT route rejects anonymous access
{
  const res = await fetch(`${base}/api/tasks`);
  check('GET /api/tasks without token -> 401', res.status === 401);
}

// 3. JWT CRUD flow
let created;
{
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const list = await (await fetch(`${base}/api/tasks`, { headers })).json();
  check('GET /api/tasks with JWT', Array.isArray(list.tasks));

  const createdRes = await fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ title: 'write the docs' }),
  });
  created = (await createdRes.json()).task;
  check('POST /api/tasks with JWT -> 201', createdRes.status === 201 && created?.id === 1);

  const badRes = await fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  check('POST /api/tasks invalid body -> 400', badRes.status === 400);

  const done = await (
    await fetch(`${base}/api/tasks/${created.id}/complete`, { method: 'POST', headers })
  ).json();
  check('POST complete flips done', done.task?.done === true);
}

// 4. Basic auth route
{
  const good = await fetch(
    `${base}/api/admin/stats`,
    { headers: { authorization: 'Basic ' + Buffer.from('admin:admin123').toString('base64') } }
  );
  const stats = await good.json();
  check('GET /api/admin/stats with Basic', good.status === 200 && stats.total === 1);

  const bad = await fetch(
    `${base}/api/admin/stats`,
    { headers: { authorization: 'Basic ' + Buffer.from('admin:wrong').toString('base64') } }
  );
  check('GET /api/admin/stats wrong creds -> 401', bad.status === 401);
}

// 5. plugin-provided route + security hook pipeline + recorded auth events
{
  const blocked = await fetch(`${base}/api/tasks`, {
    headers: { authorization: `Bearer ${token}`, 'x-demo-block': 'true' },
  });
  const blockedBody = await blocked.json().catch(() => ({}));
  check(
    'GET /api/tasks with x-demo-block -> 403 (beforeAuthorize hook rule)',
    blocked.status === 403 && String(blockedBody?.error?.message ?? '').includes('demo rule'),
    `status ${blocked.status}`
  );

  const res = await fetch(`${base}/api/audit/recent`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const body = await res.json();
  check(
    'GET /api/audit/recent (plugin route) records decisions',
    res.status === 200 && Array.isArray(body.entries) && body.entries.length > 0,
    `${body.entries?.length ?? 0} entries`
  );
  check(
    'audit entries carry allowed and denied results (event payload contract)',
    (body.entries ?? []).some(e => e.result === 'allowed') &&
      (body.entries ?? []).some(e => e.result === 'denied')
  );
  check(
    'afterAuth hook recorded authentications',
    Array.isArray(body.authEvents) && body.authEvents.some(e => e.user?.sub === 'smoke-user')
  );
}

// 6. ops endpoints (docs/operations.md)
{
  const healthRes = await fetch(`${base}/api/__health`);
  const health = await healthRes.json();
  check('GET /api/__health green', healthRes.status === 200 && health.status === 'ok');
  check(
    'health separates liveness/readiness',
    health.liveness?.alive === true &&
      health.readiness?.ready === true &&
      Array.isArray(health.readiness?.failedDependencies)
  );
  check(
    'health dependency sources (service + contributor)',
    health.dependencies?.tasks?.source === 'service' &&
      health.dependencies?.memory?.source === 'contributor' &&
      health.dependencies?.memory?.ok === true,
    JSON.stringify(health.dependencies?.memory ?? null)
  );

  const servicesRes = await fetch(`${base}/api/__services`);
  const services = await servicesRes.json();
  const byName = Object.fromEntries((services.services ?? []).map(s => [s.name, s]));
  check(
    'GET /api/__services lifecycle status + health',
    servicesRes.status === 200 &&
      byName.tasks?.kind === 'lifecycle' &&
      byName.tasks?.status === 'ready' &&
      byName.tasks?.health?.ok === true &&
      byName.tasks?.dependsOn?.includes('cache') === true
  );
  check('GET /api/__services lists plain entries', byName.routes?.kind === 'plain');

  const routesRes = await fetch(`${base}/api/__routes`);
  check('GET /api/__routes', routesRes.status === 200);

  const levelBefore = await (await fetch(`${base}/api/__loglevel`)).json();
  check(
    'GET /api/__loglevel',
    typeof levelBefore.application === 'string' && typeof levelBefore.access === 'string'
  );
  const putLevel = await fetch(`${base}/api/__loglevel`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ level: 'debug' }),
  });
  const putBody = await putLevel.json();
  check(
    'PUT /api/__loglevel -> DEBUG',
    putLevel.status === 200 && putBody.application === 'DEBUG' && putBody.access === 'DEBUG'
  );
  const badLevel = await fetch(`${base}/api/__loglevel`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ level: 'shout' }),
  });
  check('PUT /api/__loglevel invalid -> 400', badLevel.status === 400);
  // restore the configured level
  await fetch(`${base}/api/__loglevel`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ level: levelBefore.application }),
  });
}

// 7. WebSocket handshake (JWT required) + live event relay
{
  const socket = io(base, {
    path: '/socket.io',
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
  });
  const received = [];
  socket.on('task-api:hello', msg => received.push(['hello', msg]));
  socket.on('task:created', msg => received.push(['created', msg]));

  const connected = await new Promise(resolve => {
    socket.on('connect', () => resolve(true));
    socket.on('connect_error', () => resolve(false));
    setTimeout(() => resolve(false), 5000);
  });
  check('WS connect with JWT', connected);

  if (connected) {
    await fetch(`${base}/api/tasks`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'relayed over ws' }),
    });
    const gotEvent = await new Promise(resolve => {
      const deadline = Date.now() + 5000;
      const t = setInterval(() => {
        if (received.some(([k]) => k === 'created')) {
          clearInterval(t);
          resolve(true);
        } else if (Date.now() > deadline) {
          clearInterval(t);
          resolve(false);
        }
      }, 100);
    });
    check('WS receives task:created relay', gotEvent);
    check('WS got hello on connect', received.some(([k]) => k === 'hello'));
  }
  socket.close();

  const anon = io(base, { path: '/socket.io', transports: ['websocket'], reconnection: false });
  const anonRejected = await new Promise(resolve => {
    anon.on('connect', () => resolve(false));
    anon.on('connect_error', () => resolve(true));
    setTimeout(() => resolve(false), 5000);
  });
  check('WS without token is rejected', anonRejected);
  anon.close();
}

// 7b. WebSocket rate limiting (docs/websocket.md → "Rate Limiting")
{
  const rl = config.websocket?.rateLimit;
  check(
    'WS rate limit configured in example',
    rl?.enabled === true &&
      Number.isInteger(rl?.maxMessagesPerSocket) &&
      rl.maxMessagesPerSocket > 0 &&
      Number.isInteger(rl?.maxConnectionsPerIp) &&
      rl.maxConnectionsPerIp > 0 &&
      ['disconnect', 'drop'].includes(rl?.action)
  );

  const socket = io(base, {
    path: '/socket.io',
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
  });
  const limited = await new Promise(resolve => {
    socket.on('connect', () => {
      for (let i = 0; i < rl.maxMessagesPerSocket + 5; i++) {
        socket.emit('smoke:flood', { i });
      }
    });
    socket.on('disconnect', () => resolve(true));
    setTimeout(() => resolve(false), 5000);
  });
  check('WS flood over maxMessagesPerSocket is disconnected', limited);
  socket.close();
}

// 8. scheduler reliability surface (docs/scheduler.md → "Reliability")
{
  const reliabilityJob = config.scheduler?.jobs?.resilience;
  check(
    'scheduler resilience job configured',
    reliabilityJob?.enabled === true && typeof reliabilityJob?.cron === 'string'
  );
  check(
    'resilience job sets timeout + retry + backoff',
    Number.isInteger(reliabilityJob?.timeout) &&
      reliabilityJob.timeout > 0 &&
      Number.isInteger(reliabilityJob?.retry) &&
      reliabilityJob.retry >= 1 &&
      ['fixed', 'exponential'].includes(reliabilityJob?.backoff?.mode) &&
      Number.isInteger(reliabilityJob?.backoff?.baseMs) &&
      reliabilityJob.backoff.baseMs > 0
  );
  const jobModule = path.resolve(here, '..', reliabilityJob?.module ?? 'missing');
  check(
    'resilience job module built (dist)',
    existsSync(jobModule),
    jobModule
  );

  // Live retry path (EXPSTO-1N N3): the resilience job runs on a
  // seconds-granularity cron and fails its first invocation on purpose, so
  // the scheduler emits a real job.retry within seconds of server start.
  // Poll the observer-plugin route until it is visible. Deadline 15 s
  // covers the cron tick (<= 5 s), the synthetic failure and the 500 ms
  // backoff plus scheduling jitter.
  let retrySeen = null;
  const retryDeadline = Date.now() + 15_000;
  while (!retrySeen && Date.now() < retryDeadline) {
    try {
      const res = await fetch(`${base}/api/scheduler/events`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const body = await res.json();
        retrySeen =
          (body.events ?? []).find(
            e =>
              e.event === 'expresto-server.scheduler.job.retry' && e.job === 'resilience'
          ) ?? null;
      }
    } catch {
      /* server busy, keep polling */
    }
    if (!retrySeen) await new Promise(r => setTimeout(r, 500));
  }
  check(
    'live job.retry event observed for resilience job (observer plugin)',
    retrySeen !== null,
    retrySeen
      ? `attempt ${retrySeen.attempt} -> ${retrySeen.nextAttempt} in ${retrySeen.delayMs}ms (${retrySeen.cause})`
      : 'no job.retry within 15s'
  );
  check(
    'scheduler observer route requires JWT',
    (await fetch(`${base}/api/scheduler/events`)).status === 401
  );
}

// 9. service registry lifecycle (docs/service-registry.md → "Lifecycle")
{
  const body = await (await fetch(`${base}/api/meta`)).json();
  const svcs = body.services ?? {};
  const order = svcs.startupOrder ?? [];
  check(
    'registry startup order resolves dependsOn (cache before tasks)',
    order.includes('cache') &&
      order.includes('tasks') &&
      order.indexOf('cache') < order.indexOf('tasks'),
    order.join(' -> ')
  );
  check(
    'registry statuses tracked (cache/tasks ready)',
    svcs.statuses?.cache === 'ready' && svcs.statuses?.tasks === 'ready'
  );
  check(
    'registry healthAll() aggregates health()',
    svcs.health?.tasks?.ok === true &&
      svcs.health?.tasks?.checked === true &&
      svcs.health?.cache?.ok === true &&
      typeof svcs.health?.tasks?.detail === 'string'
  );
}

if (failures > 0) {
  console.error(`SMOKE-FAIL ${failures} check(s) failed`);
  process.exit(1);
}
console.log('SMOKE-OK');
