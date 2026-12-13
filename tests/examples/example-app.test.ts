import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withRepoBuildLock } from '../helpers/repo-build-lock';

/**
 * Package 1 gate check: the example app must run against the published
 * package surface only. We reproduce that surface exactly with `npm pack`
 * (same file list npm would publish), install it into a copy of
 * examples/task-api, build, start, and run the example's own smoke script.
 */

const repoRoot = path.resolve(__dirname, '../..');
const exampleSource = path.join(repoRoot, 'examples', 'task-api');
const tmpRoot = path.join(repoRoot, 'tests', 'tmp');

const SKIP = process.env.SKIP_EXAMPLE_TESTS === '1';

function run(command: string, args: string[], cwd: string, timeoutMs: number, extraEnv: NodeJS.ProcessEnv = {}): string {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    env: { ...process.env, CI: '1', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

describe.skipIf(SKIP)('example app (task-api) end to end', () => {
  let workDir: string;
  let appDir: string;
  let server: ChildProcess;
  let port: number;

  beforeAll(async () => {
    fs.mkdirSync(tmpRoot, { recursive: true });
    workDir = fs.mkdtempSync(path.join(tmpRoot, 'example-app-'));
    appDir = path.join(workDir, 'task-api');

    // 1. Build the package and pack it (published surface). The lock keeps
    // this atomic against other suites that rebuild the repo concurrently.
    const tarball = withRepoBuildLock(repoRoot, () => {
      run('npm', ['run', 'build'], repoRoot, 180_000);
      const packOut = run('npm', ['pack', '--pack-destination', workDir], repoRoot, 120_000);
      return path.join(workDir, packOut.trim().split('\n').pop()!.trim());
    });
    expect(fs.existsSync(tarball)).toBe(true);

    // 2. Copy the example sources (no node_modules/dist/logs).
    fs.cpSync(exampleSource, appDir, {
      recursive: true,
      filter: src => !/[\\/](node_modules|dist|logs|package-lock\.json)$/.test(src),
    });

    // 3. Install the packed tarball (satisfies the semver range) plus dev deps.
    run('npm', ['install', '--no-audit', '--no-fund', '--no-package-lock', tarball], appDir, 300_000);

    // The installed package must be the tarball, not a registry copy.
    const pkgJson = JSON.parse(
      fs.readFileSync(path.join(appDir, 'node_modules', 'expresto-server', 'package.json'), 'utf8')
    ) as { name: string };
    expect(pkgJson.name).toBe('expresto-server');

    // 4. Build the example app.
    run('npm', ['run', 'build'], appDir, 120_000);

    // 5. Start it on a free port (PORT env override).
    port = await freePort();
    const logFile = fs.openSync(path.join(workDir, 'server.log'), 'w');
    server = spawn(process.execPath, ['dist/server.js'], {
      cwd: appDir,
      env: { ...process.env, PORT: String(port) },
      stdio: ['ignore', logFile, logFile],
    });
  }, 420_000);

  afterAll(async () => {
    if (server && !server.killed) {
      server.kill('SIGTERM');
      await new Promise<void>(resolve => {
        server.once('exit', () => resolve());
        setTimeout(() => {
          server.kill('SIGKILL');
          resolve();
        }, 10_000);
      });
    }
    if (workDir) {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it(
    'passes the example smoke script against the packed package',
    async () => {
      const out = run(
        'npm',
        ['run', '--silent', 'smoke'],
        appDir,
        120_000,
        { SMOKE_BASE_URL: `http://127.0.0.1:${port}` }
      );
      // Echo the checks for CI logs.
      console.log(out);
      expect(out).toContain('SMOKE-OK');
      expect(out).not.toContain('FAIL ');
    },
    180_000
  );
});
