#!/usr/bin/env node
/**
 * Generates the agent-ready documentation entry points:
 *
 *   - llms.txt       curated index (llmstxt.org style) for LLM context
 *   - llms-full.txt  concatenation of all app-relevant docs for one-shot ingestion
 *
 * Both files are derived artifacts. Every docs/*.md carries YAML frontmatter
 * (title, description, group, order, full) that drives this generator.
 * Run `node scripts/gen-llms.mjs` to regenerate, `--check` to verify
 * freshness (used by tests/docs/agent-docs.test.ts and the release gate).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const GROUP_ORDER = [
  'Getting Started',
  'Core Concepts',
  'Features',
  'Operations',
  'Reference',
  'Repository',
  'Releases',
];

const SOURCES = [
  'README.md',
  'examples/task-api/README.md',
  'docs/architecture-overview.md',
  'docs/startup-sequence.md',
  'docs/configuration.md',
  'docs/controllers.md',
  'docs/routing.md',
  'docs/request-lifecycle.md',
  'docs/security.md',
  'docs/service-registry.md',
  'docs/event-system.md',
  'docs/event-catalog.md',
  'docs/lifecycle-hooks.md',
  'docs/scheduler.md',
  'docs/websocket.md',
  'docs/operations.md',
  'docs/metrics.md',
  'docs/clustering.md',
  'docs/security-pentest.md',
  'docs/plugin-system.md',
  'docs/public-api.md',
  'docs/framework-contracts.md',
  'docs/versioning-policy.md',
  'docs/internal-components.md',
  'docs/agent-guidelines.md',
  'docs/design-decisions.md',
  'docs/roadmap.md',
  'docs/releases.md',
];

/**
 * Minimal frontmatter parser: a leading `---` block of `key: value` pairs.
 * Values are plain single-line scalars; no nesting, no lists.
 */
export function parseFrontmatter(raw, file) {
  if (!raw.startsWith('---\n')) {
    throw new Error(`${file}: missing YAML frontmatter (--- block at top)`);
  }
  const end = raw.indexOf('\n---\n', 3);
  if (end === -1) {
    throw new Error(`${file}: unterminated frontmatter block`);
  }
  const meta = {};
  for (const line of raw.slice(4, end).split('\n')) {
    if (line.trim() === '') continue;
    const idx = line.indexOf(':');
    if (idx === -1) {
      throw new Error(`${file}: bad frontmatter line: ${line}`);
    }
    meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  const body = raw.slice(end + 5).replace(/^\n/, '');
  return { meta, body };
}

function loadEntries() {
  const files = [...SOURCES];
  const notesDir = path.join(repoRoot, 'docs', 'release-notes');
  if (fs.existsSync(notesDir)) {
    for (const name of fs.readdirSync(notesDir).filter(n => n.endsWith('.md')).sort()) {
      files.push(`docs/release-notes/${name}`);
    }
  }

  const entries = [];
  for (const rel of files) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`doc source missing: ${rel}`);
    }
    const { meta, body } = parseFrontmatter(fs.readFileSync(abs, 'utf8'), rel);
    for (const key of ['title', 'description', 'group', 'order', 'full']) {
      if (meta[key] === undefined) {
        throw new Error(`${rel}: frontmatter missing '${key}'`);
      }
    }
    if (!GROUP_ORDER.includes(meta.group)) {
      throw new Error(`${rel}: unknown group '${meta.group}' (known: ${GROUP_ORDER.join(', ')})`);
    }
    if (meta.full !== 'true' && meta.full !== 'false') {
      throw new Error(`${rel}: full must be true or false`);
    }
    entries.push({
      rel,
      title: meta.title,
      description: meta.description,
      group: meta.group,
      order: Number(meta.order),
      full: meta.full === 'true',
      body,
    });
  }

  const seen = new Set();
  for (const e of entries) {
    const key = `${e.group}#${e.order}`;
    if (seen.has(key)) throw new Error(`duplicate group/order: ${key} (${e.rel})`);
    seen.add(key);
  }
  return entries.sort(
    (a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.order - b.order
  );
}

function pkgVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  return pkg.version;
}

export function renderLlmsTxt(entries) {
  const lines = [];
  lines.push('# expresto-server');
  lines.push('');
  lines.push(
    '> Node.js/TypeScript middleware framework: file-based controllers with JWT/Basic auth, EventBus, lifecycle hooks, service registry, plugin system, cron scheduler, Socket.IO WebSocket, ops endpoints. Bootstrap via `createServer()`; the framework never calls `listen()` for you.'
  );
  lines.push('');
  lines.push(`- Package version: ${pkgVersion()} (see docs/releases.md for the release plan)`);
  lines.push('- Install: `npm install expresto-server`');
  lines.push('- Requires: Node.js >= 18, TypeScript recommended');
  lines.push('- Runnable reference app: [examples/task-api](examples/task-api/README.md)');
  lines.push(
    '- Full docs in one file: [llms-full.txt](llms-full.txt) — every app-relevant page concatenated, ideal for a single context load'
  );
  lines.push(
    '- Working on the framework repo itself: start with [AGENTS.md](AGENTS.md) and [docs/agent-guidelines.md](docs/agent-guidelines.md)'
  );
  lines.push('');
  lines.push('## Documentation');
  lines.push('');
  for (const group of GROUP_ORDER) {
    const inGroup = entries.filter(e => e.group === group);
    if (inGroup.length === 0) continue;
    lines.push(`### ${group}`);
    lines.push('');
    for (const e of inGroup) {
      lines.push(`- [${e.title}](${e.rel}): ${e.description}`);
    }
    lines.push('');
  }
  lines.push('## Optional (MCP, etc.)');
  lines.push('');
  lines.push('- None. All supported surface is documented in the pages above.');
  lines.push('');
  return lines.join('\n');
}

export function renderLlmsFull(entries) {
  const full = entries.filter(e => e.full);
  const lines = [];
  lines.push('# expresto-server — full documentation for AI agents');
  lines.push('');
  lines.push(
    `This file is generated by scripts/gen-llms.mjs from ${full.length} documentation pages. Do not edit it by hand; edit the sources and regenerate.`
  );
  lines.push('');
  lines.push('## Table of contents');
  lines.push('');
  for (const e of full) {
    lines.push(`- ${e.title} (${e.rel})`);
  }
  lines.push('');
  for (const e of full) {
    lines.push('\n---\n');
    lines.push(`<!-- source: ${e.rel} -->`);
    lines.push('');
    lines.push(e.body.trimEnd());
  }
  return `${lines.join('\n')}\n`;
}

function main() {
  const check = process.argv.includes('--check');
  const entries = loadEntries();
  const outputs = {
    'llms.txt': renderLlmsTxt(entries),
    'llms-full.txt': renderLlmsFull(entries),
  };
  let stale = [];
  for (const [name, content] of Object.entries(outputs)) {
    const abs = path.join(repoRoot, name);
    const current = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
    if (current !== content) {
      if (check) {
        stale.push(name);
      } else {
        fs.writeFileSync(abs, content);
        console.log(`wrote ${name} (${content.length} bytes)`);
      }
    } else if (!check) {
      console.log(`${name} already up to date`);
    }
  }
  if (check && stale.length > 0) {
    console.error(`stale (run 'node scripts/gen-llms.mjs'): ${stale.join(', ')}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
