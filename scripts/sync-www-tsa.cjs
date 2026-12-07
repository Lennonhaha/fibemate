#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
//
// sync-www-tsa.cjs - keep the published evidence mirror honest.
//
// `docs/tsa/` is the only human-editable evidence tree. `www/docs/tsa/` is a
// published superset: it contains every canonical file plus tokens that were
// minted directly into www (since PR #399). This gate does not delete or
// rewrite either side. It proves that every canonical file exists in the
// published tree with the same bytes, except for entries recorded in
// `docs/MIRROR-PINS.json`, where both the canonical and published sha256 are
// pinned and checked.
//
// `--write` only fills missing files. It never overwrites an existing file,
// because an existing byte may be anchored by a TSA token. A real divergence
// must be resolved by a human: either fix the source or add a pin with a
// reason. There is no --force.
//
// Usage:
//   node scripts/sync-www-tsa.cjs [--check] [--root <dir>] [--pins <file>]
//   node scripts/sync-www-tsa.cjs --write [--root <dir>] [--pins <file>]
//
// Exit codes: 0 clean, 1 MISSING/DRIFT/STALE, 2 usage or config error.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const DOCS_DIR = 'docs/tsa';
const WWW_DIR = 'www/docs/tsa';

const USAGE = `Usage: node scripts/sync-www-tsa.cjs [options]

  --check             verify the mirror (default)
  --write             copy canonical files that are missing from www; never
                      overwrites an existing file and never deletes a www-only file
  --root <dir>        repository root to inspect (default: parent of this script)
  --pins <file>       pin ledger (default: <root>/docs/MIRROR-PINS.json)
  --help              show this text

Exit codes: 0 clean, 1 MISSING/DRIFT/STALE, 2 usage or config error.`;

function parseArgs(argv) {
  const opts = { mode: 'check', root: REPO_ROOT, pins: null };
  let sawCheck = false;
  let sawWrite = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      process.stdout.write(USAGE + '\n');
      process.exit(0);
    } else if (a === '--check') {
      if (sawWrite) {
        process.stderr.write('FAIL: --check and --write are mutually exclusive\n');
        process.exit(2);
      }
      sawCheck = true;
      opts.mode = 'check';
    } else if (a === '--write') {
      if (sawCheck) {
        process.stderr.write('FAIL: --check and --write are mutually exclusive\n');
        process.exit(2);
      }
      sawWrite = true;
      opts.mode = 'write';
    } else if (a === '--root') {
      opts.root = path.resolve(argv[(i += 1)]);
    } else if (a === '--pins') {
      opts.pins = path.resolve(argv[(i += 1)]);
    } else {
      process.stderr.write(`FAIL: unknown argument ${a}\n${USAGE}\n`);
      process.exit(2);
    }
  }
  if (!opts.pins) opts.pins = path.join(opts.root, 'docs', 'MIRROR-PINS.json');
  return opts;
}

function listFiles(root, relDir) {
  const abs = path.join(root, relDir);
  if (!fs.existsSync(abs)) return [];

  // git ls-files includes tracked and untracked (but not ignored) files, so a
  // new file is caught locally before it is committed. A temp fixture tree has
  // no .git, so fall back to a filesystem walk.
  if (fs.existsSync(path.join(root, '.git'))) {
    const out = execFileSync(
      'git',
      ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', relDir],
      { maxBuffer: 50 * 1024 * 1024 },
    );
    return out.toString('utf8').split('\0').filter(Boolean).sort();
  }

  const found = [];
  (function walk(dir, prefix) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === '.git') continue;
      const next = path.join(dir, ent.name);
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(next, rel);
      else if (ent.isFile() || ent.isSymbolicLink()) found.push(`${relDir}/${rel}`);
    }
  })(abs, '');
  return found.sort();
}

function sha256File(root, rel) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex');
}

function loadPins(file) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`cannot read pin ledger ${file}: ${err.message}`);
  }
  if (!raw || !Array.isArray(raw.pins)) throw new Error(`${file}: pins must be an array`);
  const map = new Map();
  for (const pin of raw.pins) {
    if (!pin || typeof pin.path !== 'string' || !pin.path) throw new Error(`${file}: pin.path must be a non-empty string`);
    if (pin.path.startsWith('/') || pin.path.includes('\\') || pin.path.split('/').includes('..')) {
      throw new Error(`${file}: pin.path must be relative and must not escape docs/tsa: ${pin.path}`);
    }
    if (pin.delivery !== 'served' && pin.delivery !== 'denied') {
      throw new Error(`${file}: pin.delivery must be served or denied: ${pin.path}`);
    }
    for (const key of ['canonicalSha256', 'publishedSha256']) {
      if (typeof pin[key] !== 'string' || !/^[0-9a-f]{64}$/.test(pin[key])) {
        throw new Error(`${file}: ${key} must be 64 lowercase hex characters: ${pin.path}`);
      }
    }
    if (map.has(pin.path)) throw new Error(`${file}: duplicate pin for ${pin.path}`);
    map.set(pin.path, pin);
  }
  return map;
}

function run(opts) {
  const docs = listFiles(opts.root, DOCS_DIR);
  const www = new Set(listFiles(opts.root, WWW_DIR));
  const pins = loadPins(opts.pins);

  const failures = [];
  let ok = 0;
  let pinned = 0;
  let denied = 0;
  let missing = 0;
  let drift = 0;
  let stale = 0;
  let wrote = 0;

  for (const rel of docs) {
    const sub = rel.slice(DOCS_DIR.length + 1);
    const dst = `${WWW_DIR}/${sub}`;

    if (!www.has(dst)) {
      if (opts.mode === 'write') {
        fs.mkdirSync(path.dirname(path.join(opts.root, dst)), { recursive: true });
        fs.copyFileSync(path.join(opts.root, rel), path.join(opts.root, dst));
        www.add(dst);
        wrote += 1;
        ok += 1;
        process.stdout.write(`WROTE ${rel} -> ${dst}\n`);
        continue;
      }
      missing += 1;
      failures.push(`MISSING ${rel} (expected ${dst})`);
      continue;
    }

    const canonical = sha256File(opts.root, rel);
    const published = sha256File(opts.root, dst);

    if (canonical === published) {
      if (pins.has(sub)) {
        stale += 1;
        failures.push(`STALE-PIN ${rel} (canonical and published are identical; remove the pin)`);
      } else {
        ok += 1;
      }
      continue;
    }

    const pin = pins.get(sub);
    if (!pin) {
      drift += 1;
      failures.push(`DRIFT ${rel} (canonical ${canonical.slice(0, 12)} != published ${published.slice(0, 12)}; no pin)`);
      continue;
    }
    if (canonical !== pin.canonicalSha256) {
      drift += 1;
      failures.push(`DRIFT ${rel} (canonical changed: ${canonical.slice(0, 12)}; pin says ${pin.canonicalSha256.slice(0, 12)})`);
      continue;
    }
    if (published !== pin.publishedSha256) {
      drift += 1;
      failures.push(`DRIFT ${rel} (published changed: ${published.slice(0, 12)}; pin says ${pin.publishedSha256.slice(0, 12)})`);
      continue;
    }
    if (pin.delivery === 'denied') denied += 1;
    else pinned += 1;
  }

  for (const failure of failures) process.stderr.write(`${failure}\n`);
  const stalePart = stale ? ` / ${stale} STALE` : '';
  process.stdout.write(
    `${docs.length} total / ${ok} OK / ${pinned} PINNED / ${denied} DENIED / ${missing} MISSING / ${drift} DRIFT${stalePart}\n`,
  );
  if (wrote) process.stdout.write(`${wrote} file(s) written\n`);
  return failures.length ? 1 : 0;
}

try {
  process.exit(run(parseArgs(process.argv.slice(2))));
} catch (err) {
  process.stderr.write(`FAIL: ${err.message}\n`);
  process.exit(2);
}
