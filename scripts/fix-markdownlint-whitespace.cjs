#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

// Applies markdownlint's own fixes, but only for the rules whose fix is
// whitespace. Every other rule is left alone: MD036 changes emphasis into
// headings, MD034 wraps bare URLs, MD056 rewrites table cells, MD029 renumbers
// lists. Those are content decisions and belong to a human.
//
// Usage:
//   node scripts/fix-markdownlint-whitespace.cjs [--dry-run]
//
// The companion check is scripts/verify-whitespace-only.cjs, which proves
// afterwards that nothing but whitespace moved.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SCOPE_FILES = ['README.md', 'CONTRIBUTING.md', 'BUILD.md'];
const SCOPE_DIRS = ['docs'];
const FIXABLE_WHITESPACE_RULES = ['MD009', 'MD012', 'MD022', 'MD031', 'MD032', 'MD047'];
// MD028 is deliberately absent and must not be added to this list: its fix
// writes a '>' onto a blockquote blank line, which is a character of content,
// not whitespace. Measured 2026-12-02: it rewrote 13 blockquotes and the
// whitespace-only proof rejected the whole batch. Handle MD028 by hand.
const CANON = 'markdownlint-cli@0.40.0';

function collect(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full, out);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) out.push(full);
  }
}

function scope() {
  const out = [];
  for (const f of SCOPE_FILES) {
    const full = path.join(ROOT, f);
    if (!fs.existsSync(full)) throw new Error('scoped file is missing: ' + f);
    out.push(full);
  }
  for (const d of SCOPE_DIRS) {
    const full = path.join(ROOT, d);
    if (!fs.existsSync(full)) throw new Error('scoped directory is missing: ' + d);
    collect(full, out);
  }
  return out;
}

function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const files = scope();
  const config = { default: false };
  for (const rule of FIXABLE_WHITESPACE_RULES) config[rule] = true;
  // A private directory, not a predictable name in a shared temp dir: the config
  // is read back by a child process, so the path must not be guessable.
  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-whitespace-'));
  const cfgPath = path.join(cfgDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(config, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });

  // Windows caps a command line at ~32k characters, so the file list goes in
  // chunks. Each chunk is independent; a usage banner in any chunk is fatal.
  const CHUNK = 30;
  const remaining = [];
  let failed = null;
  try {
    for (let i = 0; i < files.length; i += CHUNK) {
      const args = ['--yes', CANON, '--config', cfgPath];
      if (!dryRun) args.push('--fix');
      args.push('--', ...files.slice(i, i + CHUNK));

      const res = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', args, {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        shell: process.platform === 'win32',
      });
      const combined = (res.stdout || '') + (res.stderr || '');

      if (/Usage:\s*markdownlint/i.test(combined)) {
        console.error(combined.trim());
        console.error('fixer: the linter printed its usage; nothing was fixed');
        return 2;
      }

      const hits = combined
        .split('\n')
        .filter((line) => /^.+?:\d+(?::\d+)? MD\d{3}\//.test(line));
      remaining.push(...hits);
      if (res.status !== 0 && hits.length === 0) failed = combined.trim().slice(0, 2000);
      process.stdout.write('.');
    }
  } finally {
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
  process.stdout.write('\n');

  console.log('fixer: ' + files.length + ' file(s) in scope, ' + remaining.length + ' finding(s) left');
  if (remaining.length) console.log(remaining.slice(0, 20).join('\n'));
  if (failed) {
    console.error(failed);
    console.error('fixer: the linter failed without reporting findings; refusing to call that clean');
    return 2;
  }
  return 0;
}

process.exitCode = (() => {
  try {
    return main(process.argv.slice(2));
  } catch (err) {
    console.error('fixer: ' + err.message);
    return 2;
  }
})();
