#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
//
// test-mirror-gate.cjs - prove the mirror gate goes red before trusting it green.
//
// The cases run against throwaway directories, never the repository. Each case
// gets a fresh root so a failure cannot leak into the next one.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const GATE = path.join(__dirname, 'sync-www-tsa.cjs');
const sha = (text) => crypto.createHash('sha256').update(Buffer.from(text)).digest('hex');

let failures = 0;
let cases = 0;

function makeRoot(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fibemate-mirror-'));
  const all = { 'docs/MIRROR-PINS.json': JSON.stringify({ schemaVersion: 1, pins: [] }), ...files };
  for (const [rel, content] of Object.entries(all)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content, 'utf8');
  }
  return root;
}

function pin(pathName, canonical, published, delivery = 'served') {
  return {
    path: pathName,
    delivery,
    canonicalSha256: sha(canonical),
    publishedSha256: sha(published),
    reason: 'test fixture',
    recorded: '2026-12-07',
  };
}

function run(root, args = []) {
  return spawnSync(process.execPath, [GATE, '--root', root, ...args], { encoding: 'utf8' });
}

function check(name, fn) {
  cases += 1;
  let root;
  try {
    root = fn();
    process.stdout.write(`PASS ${name}\n`);
  } catch (err) {
    failures += 1;
    process.stderr.write(`FAIL ${name}: ${err.message}\n`);
  } finally {
    if (root && fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true });
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function assertStatus(res, want) {
  assert(res.status === want, `exit ${res.status}, want ${want}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
}

check('clean tree exits 0', () => {
  const root = makeRoot({
    'docs/tsa/a.md': 'A',
    'www/docs/tsa/a.md': 'A',
  });
  const res = run(root);
  assertStatus(res, 0);
  assert(res.stdout.includes('1 total / 1 OK / 0 PINNED / 0 DENIED / 0 MISSING / 0 DRIFT'), res.stdout);
  return root;
});

check('changed published byte -> DRIFT, names the path', () => {
  const root = makeRoot({
    'docs/tsa/a.md': 'A',
    'www/docs/tsa/a.md': 'B',
  });
  const res = run(root);
  assertStatus(res, 1);
  assert(res.stderr.includes('DRIFT docs/tsa/a.md'), res.stderr);
  return root;
});

check('www-only token is allowed (published superset)', () => {
  const root = makeRoot({
    'docs/tsa/a.md': 'A',
    'www/docs/tsa/a.md': 'A',
    'www/docs/tsa/token.tsr': 'T',
  });
  const res = run(root);
  assertStatus(res, 0);
  assert(res.stdout.includes('1 total / 1 OK'), res.stdout);
  return root;
});

check('missing published file -> MISSING, names the path', () => {
  const root = makeRoot({
    'docs/tsa/a.md': 'A',
  });
  const res = run(root);
  assertStatus(res, 1);
  assert(res.stderr.includes('MISSING docs/tsa/a.md'), res.stderr);
  return root;
});

check('served pin with both shas correct -> PINNED, exit 0', () => {
  const root = makeRoot({
    'docs/tsa/b.md': 'B',
    'www/docs/tsa/b.md': 'C',
    'docs/MIRROR-PINS.json': JSON.stringify({ schemaVersion: 1, pins: [pin('b.md', 'B', 'C')] }),
  });
  const res = run(root);
  assertStatus(res, 0);
  assert(res.stdout.includes('1 PINNED'), res.stdout);
  return root;
});

check('pin publishedSha256 all zeros -> DRIFT, names the path', () => {
  const root = makeRoot({
    'docs/tsa/b.md': 'B',
    'www/docs/tsa/b.md': 'C',
    'docs/MIRROR-PINS.json': JSON.stringify({
      schemaVersion: 1,
      pins: [{ ...pin('b.md', 'B', 'C'), publishedSha256: '0'.repeat(64) }],
    }),
  });
  const res = run(root);
  assertStatus(res, 1);
  assert(res.stderr.includes('DRIFT docs/tsa/b.md'), res.stderr);
  assert(res.stderr.includes('published changed'), res.stderr);
  return root;
});

check('denied pin keeps the historical .sh byte difference -> DENIED, exit 0', () => {
  const root = makeRoot({
    'docs/tsa/c.sh': 'old',
    'www/docs/tsa/c.sh': 'new',
    'docs/MIRROR-PINS.json': JSON.stringify({ schemaVersion: 1, pins: [pin('c.sh', 'old', 'new', 'denied')] }),
  });
  const res = run(root);
  assertStatus(res, 0);
  assert(res.stdout.includes('1 DENIED'), res.stdout);
  return root;
});

check('--write copies a missing file and exits 0', () => {
  const root = makeRoot({ 'docs/tsa/d.md': 'D' });
  const res = run(root, ['--write']);
  assertStatus(res, 0);
  assert(res.stdout.includes('WROTE docs/tsa/d.md'), res.stdout);
  assert(fs.readFileSync(path.join(root, 'www/docs/tsa/d.md'), 'utf8') === 'D', 'copied bytes differ');
  return root;
});

check('--write refuses to overwrite a divergent file', () => {
  const root = makeRoot({
    'docs/tsa/e.md': 'E',
    'www/docs/tsa/e.md': 'F',
  });
  const res = run(root, ['--write']);
  assertStatus(res, 1);
  assert(res.stdout.includes('0 file(s) written') === false, res.stdout);
  assert(res.stderr.includes('DRIFT docs/tsa/e.md'), res.stderr);
  assert(fs.readFileSync(path.join(root, 'www/docs/tsa/e.md'), 'utf8') === 'F', 'published file was overwritten');
  return root;
});

check('identical bytes with a pin -> STALE-PIN, exit 1', () => {
  const root = makeRoot({
    'docs/tsa/f.md': 'F',
    'www/docs/tsa/f.md': 'F',
    'docs/MIRROR-PINS.json': JSON.stringify({ schemaVersion: 1, pins: [pin('f.md', 'F', 'F')] }),
  });
  const res = run(root);
  assertStatus(res, 1);
  assert(res.stderr.includes('STALE-PIN docs/tsa/f.md'), res.stderr);
  return root;
});

check('--check and --write are mutually exclusive', () => {
  const root = makeRoot({ 'docs/tsa/a.md': 'A', 'www/docs/tsa/a.md': 'A' });
  const res = run(root, ['--check', '--write']);
  assertStatus(res, 2);
  assert(res.stderr.includes('mutually exclusive'), res.stderr);
  return root;
});

process.stdout.write(`\n${cases - failures}/${cases} cases passed\n`);
process.exit(failures ? 1 : 0);
