/**
 * Regression tests for SIGTERM shutdown hygiene (EXPSTO-F1).
 *
 * Two verified defects are covered, each for websocket.enabled=true and
 * websocket.enabled=false:
 *
 * 1. Double close of the shared HTTP server: the WebSocket service shutdown
 *    (io.close()) already closes the attached HTTP server, so the framework's
 *    own runtimeServer.close() used to fail with ERR_SERVER_NOT_RUNNING and
 *    logged an ERROR line during shutdown.
 * 2. Lost final log flush: the non-clustered shutdown called process.exit()
 *    before log4js appenders were flushed, so application.log ended at
 *    'Starting graceful shutdown...' while the remaining shutdown lines only
 *    reached stdout.
 *
 * Each scenario boots the real runtime in a child process (real listen,
 * real file logging), sends SIGTERM, waits for exit and then asserts on
 * stdout, exit code and the application.log file content.
 */
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '../..');
const runnerPath = path.join(repoRoot, 'tests/integration/shutdown-runner.ts');

const childProcesses = new Set<ChildProcess>();

afterEach(async () => {
  await Promise.all(Array.from(childProcesses, (child) => terminateChild(child)));
  childProcesses.clear();
});

async function terminateChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.killed) {
    return;
  }

  const exited = onceProcessExit(child);
  child.kill('SIGKILL');
  await exited;
}

function onceProcessExit(
  child: ChildProcess
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
}

interface ShutdownScenarioResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  applicationLog: string;
}

function writeShutdownConfig(tmpDir: string, websocketEnabled: boolean): {
  configPath: string;
  applicationLogPath: string;
} {
  const logsDir = path.join(tmpDir, 'logs');
  const configPath = path.join(tmpDir, 'middleware.config.json');
  const applicationLogPath = path.join(logsDir, 'application.log');
  fs.mkdirSync(logsDir, { recursive: true });

  fs.writeFileSync(
    configPath,
    JSON.stringify(
      {
        port: 3000,
        host: '127.0.0.1',
        contextRoot: '/api',
        controllersPath: path.join(repoRoot, 'tests/controllers'),
        log: {
          access: path.join(logsDir, 'access.log'),
          application: applicationLogPath,
          level: 'info',
          traceRequests: false,
        },
        cors: { enabled: false, options: {} },
        helmet: { enabled: false, options: {} },
        rateLimit: { enabled: false, options: {} },
        metrics: { enabled: false, endpoint: '/__metrics' },
        telemetry: { enabled: false },
        auth: {
          jwt: { enabled: true, secret: 'shutdown-test-secret-value', algorithm: 'HS256' },
          basic: { enabled: false },
        },
        websocket: { enabled: websocketEnabled },
      },
      null,
      2
    ),
    'utf8'
  );

  return { configPath, applicationLogPath };
}

async function runShutdownScenario(websocketEnabled: boolean): Promise<ShutdownScenarioResult> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'expresto-shutdown-'));
  const { configPath, applicationLogPath } = writeShutdownConfig(tmpDir, websocketEnabled);

  const child = fork(runnerPath, [configPath], {
    cwd: repoRoot,
    execArgv: ['-r', 'ts-node/register/transpile-only'],
    silent: true,
  });
  childProcesses.add(child);

  let stdout = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });

  await waitForText(
    child,
    () => stdout.includes('LISTENING '),
    () => stdout + stderr,
    60_000,
    'server LISTENING'
  );

  child.kill('SIGTERM');
  const exited = await withTimeout(
    onceProcessExit(child),
    30_000,
    'child process did not exit after SIGTERM'
  );

  const applicationLog = fs.existsSync(applicationLogPath)
    ? fs.readFileSync(applicationLogPath, 'utf8')
    : '';

  return { stdout, stderr, exitCode: exited.code, applicationLog };
}

async function waitForText(
  child: ChildProcess,
  check: () => boolean,
  getDiagnostic: () => string,
  timeoutMs: number,
  label: string
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Child exited (${child.exitCode ?? child.signalCode}) before ${label}. Output:\n${getDiagnostic()}`
      );
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}. Output so far:\n${getDiagnostic()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/** Asserts first < second < third by first-occurrence index in a text. */
function expectOrder(text: string, first: string, second: string, third?: string): void {
  const idxFirst = text.indexOf(first);
  const idxSecond = text.indexOf(second);
  expect(idxFirst, `expected ${JSON.stringify(first)} to be present`).toBeGreaterThanOrEqual(0);
  expect(idxSecond, `expected ${JSON.stringify(second)} to be present`).toBeGreaterThanOrEqual(0);
  expect(idxFirst, `${JSON.stringify(first)} must precede ${JSON.stringify(second)}`).toBeLessThan(
    idxSecond
  );
  if (third !== undefined) {
    const idxThird = text.indexOf(third);
    expect(idxThird, `expected ${JSON.stringify(third)} to be present`).toBeGreaterThanOrEqual(0);
    expect(
      idxSecond,
      `${JSON.stringify(second)} must precede ${JSON.stringify(third)}`
    ).toBeLessThan(idxThird);
  }
}

describe('SIGTERM shutdown hygiene (EXPSTO-F1)', () => {
  it(
    'websocket.enabled=true: clean shutdown without ERR_SERVER_NOT_RUNNING and with flushed log file',
    { timeout: 180_000 },
    async () => {
      const result = await runShutdownScenario(true);
      const output = `${result.stdout}\n${result.stderr}`;

      // Criterion 2: exit code preserved, no error noise at all.
      expect(result.exitCode).toBe(0);
      expect(output).not.toContain('ERR_SERVER_NOT_RUNNING');
      expect(output).not.toContain('Error during HTTP server shutdown');
      expect(output).not.toContain('[ERROR]');

      // Criterion 2: INFO sequence bridge detach -> WS graceful -> HTTP closed.
      expectOrder(
        result.stdout,
        'test bridge detached',
        'WebSocket server shut down gracefully',
        'HTTP server closed'
      );

      // Criterion 3: the last shutdown lines are in the file, not only stdout.
      expect(result.applicationLog).toContain('Starting graceful shutdown...');
      expectOrder(
        result.applicationLog,
        'test bridge detached',
        'WebSocket server shut down gracefully',
        'HTTP server closed'
      );
      expect(result.applicationLog).toContain('expresto-server shutdown complete.');
    }
  );

  it(
    'websocket.enabled=false: unchanged clean sequence and flush before exit',
    { timeout: 180_000 },
    async () => {
      const result = await runShutdownScenario(false);
      const output = `${result.stdout}\n${result.stderr}`;

      // Criterion 4: same clean sequence as before, minus the WS line.
      expect(result.exitCode).toBe(0);
      expect(output).not.toContain('ERR_SERVER_NOT_RUNNING');
      expect(output).not.toContain('Error during HTTP server shutdown');
      expect(output).not.toContain('[ERROR]');
      expect(output).not.toContain('WebSocket server shut down gracefully');

      expectOrder(
        result.stdout,
        'test bridge detached',
        'HTTP server closed',
        'expresto-server shutdown complete.'
      );

      // Criterion 4: flush present for the non-WS path as well.
      expect(result.applicationLog).toContain('Starting graceful shutdown...');
      expectOrder(
        result.applicationLog,
        'test bridge detached',
        'HTTP server closed',
        'expresto-server shutdown complete.'
      );
    }
  );
});
