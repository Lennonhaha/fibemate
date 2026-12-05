// SPDX-License-Identifier: Apache-2.0
'use strict';

// Behavior tests for scripts/check-integrity-manifest.cjs (#858).
// The gate's whole point is that a mismatch must FAIL; a test suite that only
// covers the matching case would repeat the defect it was written to catch.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, 'check-integrity-manifest.cjs');
const KEY = 'www/crypto/ml-kem-768.js';

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'integrity-'));
}

function writeModule(dir, contents) {
  const p = path.join(dir, 'module.js');
  fs.writeFileSync(p, contents);
  return { path: p, sha: crypto.createHash('sha256').update(contents).digest('hex') };
}

function writeManifest(dir, obj) {
  const p = path.join(dir, 'manifest.json');
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n');
  return p;
}

function run(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

test('matching hash exits 0 and names the hash', () => {
  const dir = tmpdir();
  const mod = writeModule(dir, 'module-body\n');
  const man = writeManifest(dir, { [KEY]: mod.sha, timestamp: '2026-01-01T00:00:00.000Z' });
  const r = run(['--manifest', man, '--module', mod.path]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /integrity baseline OK/);
  assert.ok(r.stdout.includes(mod.sha));
});

test('mismatch exits 1 and prints both hashes', () => {
  const dir = tmpdir();
  const mod = writeModule(dir, 'module-body\n');
  const wrong = 'a'.repeat(64);
  const man = writeManifest(dir, { [KEY]: wrong, timestamp: '2026-09-05T01:21:24.870Z' });
  const r = run(['--manifest', man, '--module', mod.path]);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /DRIFT/);
  assert.ok(r.stdout.includes(wrong), 'committed value must be printed');
  assert.ok(r.stdout.includes(mod.sha), 'actual value must be printed');
});

test('mismatch is case-insensitive on hex', () => {
  const dir = tmpdir();
  const mod = writeModule(dir, 'module-body\n');
  const man = writeManifest(dir, { [KEY]: mod.sha.toUpperCase() });
  const r = run(['--manifest', man, '--module', mod.path]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});

test('legacy key is still honoured', () => {
  const dir = tmpdir();
  const mod = writeModule(dir, 'module-body\n');
  const man = writeManifest(dir, { 'ml-kem-768-td.js': mod.sha });
  const r = run(['--manifest', man, '--module', mod.path]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});

test('manifest without a usable key exits 2, not 1', () => {
  const dir = tmpdir();
  const mod = writeModule(dir, 'module-body\n');
  const man = writeManifest(dir, { something: 'else' });
  const r = run(['--manifest', man, '--module', mod.path]);
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /no usable key/);
});

test('missing module exits 2', () => {
  const dir = tmpdir();
  const man = writeManifest(dir, { [KEY]: 'a'.repeat(64) });
  const r = run(['--manifest', man, '--module', path.join(dir, 'nope.js')]);
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
});

test('unparseable manifest exits 2', () => {
  const dir = tmpdir();
  const mod = writeModule(dir, 'module-body\n');
  const man = path.join(dir, 'manifest.json');
  fs.writeFileSync(man, '{ not json');
  const r = run(['--manifest', man, '--module', mod.path]);
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
});

test('unknown argument exits 2 instead of guessing', () => {
  const r = run(['--update']);
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
});

test('the checker never writes the manifest', () => {
  const dir = tmpdir();
  const mod = writeModule(dir, 'module-body\n');
  const man = writeManifest(dir, { [KEY]: 'b'.repeat(64), timestamp: '2026-09-05T01:21:24.870Z' });
  const before = fs.readFileSync(man, 'utf8');
  const mtimeBefore = fs.statSync(man).mtimeMs;
  run(['--manifest', man, '--module', mod.path]);
  assert.strictEqual(fs.readFileSync(man, 'utf8'), before);
  assert.strictEqual(fs.statSync(man).mtimeMs, mtimeBefore);
});
