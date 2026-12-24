#!/usr/bin/env node
// Security-Versionsfloor-Gate (EXPSTO-DEPS, Karte t_9f589202).
//
// Prueft zwei Dinge und failt mit Exit-Code 1, sobald eines verletzt ist:
//
//  1. Kritische transitive Abhaengigkeiten: Jede Instanz von body-parser, qs
//     und proxy-addr im Lockfile muss auf oder ueber dem CVE-Floor liegen.
//     Quelle der Floors: nodejs.org/expressjs.com Security-Releases Aug-Dez
//     2026 (body-parser CVE-2026-111181, qs CVE-2026-2391/-82417/-82562,
//     proxy-addr CVE-2026-90711). Der aktive npm-Tree wird per `npm ci` aus
//     dem Lockfile erzeugt, daher ist das Lockfile die pruefwuerdige
//     Wahrheit; verschachtelte Instanzen zaehlen einzeln.
//
//  2. Aktive Node-Linie: 22er >= 22.24.0, 24er >= 24.24.0, 26er >= 26.15.1
//     (Dezember-Security-Releases inkl. CVE-2026-143945 JSON.parse-RCE, der
//     erst in 26.15.1 gefixt ist). Eine unbekannte Major-Linie faellt, weil
//     fuer sie kein Floor verifiziert ist (fail closed).
//
// Testbarkeit (ROT-Nachweis ohne den echten Tree zu sabotieren):
//   --lockfile <pfad>   statt package-lock.json pruefen
//   --node-version <v>  aktive Node-Version simulieren
//
// Laeuft automatisch vor jeder Testsuite (package.json "pretest").

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const PKG_FLOORS = {
  'body-parser': '2.4.0',
  qs: '6.16.0',
  'proxy-addr': '2.0.8',
};

const NODE_FLOORS = {
  22: '22.24.0',
  24: '24.24.0',
  26: '26.15.1',
};

function parseArgs(argv) {
  const opts = { lockfile: 'package-lock.json', nodeVersion: process.versions.node };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--lockfile') opts.lockfile = argv[++i];
    else if (argv[i] === '--node-version') opts.nodeVersion = argv[++i];
    else {
      console.error(`unknown argument: ${argv[i]}`);
      process.exit(2);
    }
  }
  return opts;
}

// Vergleicht "X.Y.Z" (optionaler Prerelease-Suffix zaehlt als aelter als der
// Release selbst, analog zu semver). Gibt <0, 0 oder >0 zurueck.
function compareVersions(a, b) {
  const [aCore, aPre] = String(a).split('-', 2);
  const [bCore, bPre] = String(b).split('-', 2);
  const an = aCore.split('.').map(Number);
  const bn = bCore.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (an[i] || 0) - (bn[i] || 0);
    if (d !== 0) return d;
  }
  if (aPre && !bPre) return -1;
  if (!aPre && bPre) return 1;
  return 0;
}

// npm >= 11 laesst im Lockfile das "name"-Feld weg, wenn es aus dem Key
// ableitbar ist (Key = Pfad, letzter node_modules-Abschnitt, bei Scopes zwei).
function deriveName(path) {
  const marker = 'node_modules/';
  const idx = path.lastIndexOf(marker);
  if (idx === -1) return null;
  const tail = path.slice(idx + marker.length);
  const parts = tail.split('/');
  return tail.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

function collectLockInstances(lock, wanted) {
  const found = new Map(); // name -> [{ path, version }]
  for (const [path, pkg] of Object.entries(lock.packages || {})) {
    if (!pkg || !pkg.version) continue;
    const name = pkg.name || deriveName(path);
    if (!name || !wanted.has(name)) continue;
    if (!found.has(name)) found.set(name, []);
    found.get(name).push({ path: path || '<root>', version: pkg.version });
  }
  return found;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const violations = [];

  let lock;
  try {
    lock = JSON.parse(readFileSync(resolve(opts.lockfile), 'utf8'));
  } catch (err) {
    console.error(`FAIL: lockfile not readable: ${opts.lockfile} (${err.message})`);
    process.exit(1);
  }
  if (!lock.packages) {
    console.error('FAIL: lockfile has no "packages" map (lockfileVersion < 3?)');
    process.exit(1);
  }

  const instances = collectLockInstances(lock, new Set(Object.keys(PKG_FLOORS)));
  for (const [name, floor] of Object.entries(PKG_FLOORS)) {
    const hits = instances.get(name);
    if (!hits || hits.length === 0) {
      violations.push(`${name}: not present in lockfile (floor ${floor})`);
      continue;
    }
    for (const hit of hits) {
      if (compareVersions(hit.version, floor) < 0) {
        violations.push(
          `${name}@${hit.version} at ${hit.path} is below security floor ${floor}`
        );
      }
    }
  }

  const major = Number(String(opts.nodeVersion).split('.')[0]);
  const nodeFloor = NODE_FLOORS[major];
  if (!nodeFloor) {
    violations.push(
      `node ${opts.nodeVersion}: major ${major} has no verified security floor (known: ${Object.keys(
        NODE_FLOORS
      ).join(', ')})`
    );
  } else if (compareVersions(opts.nodeVersion, nodeFloor) < 0) {
    violations.push(
      `node ${opts.nodeVersion} is below security floor ${nodeFloor} for major ${major}`
    );
  }

  if (violations.length > 0) {
    console.error(`security floors violated (${violations.length}):`);
    for (const v of violations) console.error(`  - ${v}`);
    process.exit(1);
  }

  console.log(
    `security floors OK: ${Object.entries(PKG_FLOORS)
      .map(([n, f]) => `${n}>=${f}`)
      .join(', ')}; node ${opts.nodeVersion} >= ${nodeFloor}`
  );
}

main();
