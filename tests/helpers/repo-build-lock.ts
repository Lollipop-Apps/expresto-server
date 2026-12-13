import fs from 'node:fs';
import path from 'node:path';

/**
 * Serializes repository-wide `npm run build` + `npm pack` sections across
 * vitest worker processes. tsup runs with `clean: true`, so two concurrent
 * builds delete each other's dist/ mid-flight (observed in CI as a missing
 * dist/index.mjs for the ESM consumer). Callers must hold the lock for the
 * whole build -> pack sequence, not just the build.
 */

const STALE_AFTER_MS = 15 * 60 * 1000;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function withRepoBuildLock<T>(repoRoot: string, fn: () => T): T {
  const lockDir = path.join(repoRoot, 'tests', 'tmp', '.build.lock');
  fs.mkdirSync(path.dirname(lockDir), { recursive: true });

  const deadline = Date.now() + 10 * 60 * 1000;
  for (;;) {
    try {
      fs.mkdirSync(lockDir);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw err;
      }
      try {
        const age = Date.now() - fs.statSync(lockDir).mtimeMs;
        if (age > STALE_AFTER_MS) {
          fs.rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue; // lock vanished between EEXIST and stat
      }
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for repo build lock at ${lockDir}`);
      }
      sleepSync(500);
    }
  }

  try {
    fs.writeFileSync(path.join(lockDir, 'owner'), String(process.pid));
    return fn();
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true });
  }
}
