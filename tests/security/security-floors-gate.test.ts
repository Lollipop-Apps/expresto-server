import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Regression coverage for scripts/security-floors.mjs (EXPSTO-DEPS).
// The gate is spawned as a real process so its exit codes are exercised
// end-to-end; scratch lockfiles live in a temp dir outside the repo.

const GATE = resolve(__dirname, '../../scripts/security-floors.mjs');
const REPO_LOCK = resolve(__dirname, '../../package-lock.json');

let scratch: string;

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'security-floors-'));
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function writeLock(name: string, packages: Record<string, { name: string; version: string }>) {
  const file = join(scratch, name);
  writeFileSync(
    file,
    JSON.stringify({ name: 'fixture', lockfileVersion: 3, packages: { '': { name: 'fixture' }, ...packages } })
  );
  return file;
}

function runGate(args: string[]) {
  return spawnSync(process.execPath, [GATE, ...args], { encoding: 'utf8' });
}

const HEALTHY = {
  'node_modules/body-parser': { name: 'body-parser', version: '2.4.0' },
  'node_modules/qs': { name: 'qs', version: '6.17.2' },
  'node_modules/proxy-addr': { name: 'proxy-addr', version: '2.0.8' },
};

describe('security-floors gate', () => {
  it('passes on the repo lockfile with the current Node', () => {
    const r = runGate(['--lockfile', REPO_LOCK]);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('security floors OK');
  });

  it('passes on the exact floor versions and boundary Node versions', () => {
    const lock = writeLock('ok.json', HEALTHY);
    for (const node of ['22.24.0', '24.24.0', '26.15.1']) {
      const r = runGate(['--lockfile', lock, '--node-version', node]);
      expect(r.status, `node ${node}: ${r.stderr}`).toBe(0);
    }
  });

  it('fails when body-parser is below floor', () => {
    const lock = writeLock('bp.json', {
      ...HEALTHY,
      'node_modules/body-parser': { name: 'body-parser', version: '2.3.0' },
    });
    const r = runGate(['--lockfile', lock]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('body-parser@2.3.0');
    expect(r.stderr).toContain('below security floor 2.4.0');
  });

  it('fails when a nested qs copy is below floor even if a good copy exists', () => {
    const lock = writeLock('qs.json', {
      ...HEALTHY,
      'node_modules/express/node_modules/qs': { name: 'qs', version: '6.15.0' },
    });
    const r = runGate(['--lockfile', lock]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('qs@6.15.0');
    expect(r.stderr).toContain('node_modules/express/node_modules/qs');
  });

  it('fails when proxy-addr is below floor', () => {
    const lock = writeLock('pa.json', {
      ...HEALTHY,
      'node_modules/proxy-addr': { name: 'proxy-addr', version: '2.0.7' },
    });
    const r = runGate(['--lockfile', lock]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('proxy-addr@2.0.7');
  });

  it('fails when a floored package is missing from the lockfile', () => {
    const lock = writeLock('missing.json', {
      'node_modules/qs': { name: 'qs', version: '6.17.2' },
      'node_modules/proxy-addr': { name: 'proxy-addr', version: '2.0.8' },
    });
    const r = runGate(['--lockfile', lock]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('body-parser: not present');
  });

  it('fails for a Node line below its floor', () => {
    const lock = writeLock('node.json', HEALTHY);
    const r = runGate(['--lockfile', lock, '--node-version', '26.15.0']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('node 26.15.0 is below security floor 26.15.1');
  });

  it('fails for a Node major without a verified floor (fail closed)', () => {
    const lock = writeLock('unknown.json', HEALTHY);
    const r = runGate(['--lockfile', lock, '--node-version', '25.2.1']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('no verified security floor');
  });

  it('treats prerelease Node versions as below the release floor', () => {
    const lock = writeLock('pre.json', HEALTHY);
    const r = runGate(['--lockfile', lock, '--node-version', '22.24.0-rc.1']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('below security floor 22.24.0');
  });

  it('fails with usage error on unknown arguments', () => {
    const r = runGate(['--nope']);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('unknown argument');
  });

  it('derives package names from lock keys when the name field is omitted (npm >= 11)', () => {
    const lock = writeLock('noname.json', {
      'node_modules/body-parser': { version: '2.3.0' },
      'node_modules/express/node_modules/qs': { version: '6.17.2' },
      'node_modules/@scope/proxy-addr': { version: '2.0.8' },
    } as never);
    const r = runGate(['--lockfile', lock]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('body-parser@2.3.0');
    // the good copies must NOT be flagged
    expect(r.stderr).not.toContain('qs@');
    expect(r.stderr).not.toContain('proxy-addr@');
  });
});
