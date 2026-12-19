#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

// Negative controls for check-published-copies.cjs. A gate that has only been seen
// green proves nothing, and a gate that cannot tell "missing" from "drift" sends the
// reader looking in the wrong place - so all four failure shapes are exercised here.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const GATE = path.join(__dirname, 'check-published-copies.cjs');
const tmpRoots = [];

function makeFixture(list) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pubcopies-'));
  tmpRoots.push(root);
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'www', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), '# canonical\n', 'utf8');
  fs.writeFileSync(path.join(root, 'www', 'docs', 'note.md'), '# canonical\n', 'utf8');
  fs.writeFileSync(path.join(root, 'docs', 'PUBLISHED-COPIES.json'), JSON.stringify(list, null, 2) + '\n', 'utf8');
  return root;
}

function pair(overrides) {
  return Object.assign({
    canonical: 'docs/note.md',
    published: 'www/docs/note.md',
    reason: 'test fixture',
  }, overrides || {});
}

function goodList(entry) {
  return { schemaVersion: 1, copies: [entry || pair()] };
}

function run(root) {
  const r = spawnSync(process.execPath, [GATE, '--root', root], { encoding: 'utf8', maxBuffer: 1 << 22 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), stdout: r.stdout || '', stderr: r.stderr || '' };
}

function sha(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed += 1; return; }
  failures.push(name + (detail ? ' :: ' + detail : ''));
}

// 1. identical pair -> green
{
  const root = makeFixture(goodList());
  const r = run(root);
  check('identical exits 0', r.code === 0, 'exit=' + r.code + ' out=' + r.out.trim());
  check('identical prints OK', /\bOK docs\/note\.md 12B /.test(r.out), r.out.trim());
  check('identical summary', /checked=1 ok=1 drift=0 missing=0/.test(r.out), r.out.trim());
}

// 2. canonical mutated -> drift, with both digests printed
{
  const root = makeFixture(goodList());
  const canonical = Buffer.from('# canonical changed\n', 'utf8');
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), canonical);
  const published = fs.readFileSync(path.join(root, 'www', 'docs', 'note.md'));
  const r = run(root);
  check('mutated exits 1', r.code === 1, 'exit=' + r.code + ' out=' + r.out.trim());
  check('mutated says DRIFT', /\bDRIFT /.test(r.out), r.out.trim());
  check('mutated prints canonical digest', r.out.includes(sha(canonical)), 'canonical sha missing');
  check('mutated prints published digest', r.out.includes(sha(published)), 'published sha missing');
  check('mutated prints both sizes', r.out.includes('=' + canonical.length + 'B/') && r.out.includes(' published=' + published.length + 'B/'), r.out.trim());
}

// 3. published copy deleted -> MISSING, not DRIFT
{
  const root = makeFixture(goodList());
  fs.rmSync(path.join(root, 'www', 'docs', 'note.md'));
  const r = run(root);
  check('missing exits 1', r.code === 1, 'exit=' + r.code + ' out=' + r.out.trim());
  check('missing says MISSING', /\bMISSING www\/docs\/note\.md/.test(r.out), r.out.trim());
  check('missing is not reported as drift', !/\bDRIFT /.test(r.out), r.out.trim());
  check('missing summary counts it', /drift=0 missing=1/.test(r.out), r.out.trim());
}

// 4. malformed entry escapes the tree -> shape failure, no verdict
{
  const root = makeFixture(goodList(pair({ canonical: '../etc/passwd', published: 'www/docs/passwd' })));
  const r = run(root);
  check('malformed exits 2', r.code === 2, 'exit=' + r.code + ' out=' + r.out.trim());
  check('malformed says SHAPE CHECK: FAILED', /SHAPE CHECK: FAILED/.test(r.out), r.out.trim());
  check('malformed prints no counts', !/checked=/.test(r.out), r.out.trim());
  check('malformed prints no OK line', !/^OK /m.test(r.stdout), r.out.trim());
}

// 5. empty list asserts nothing -> shape failure, not a green run
{
  const root = makeFixture({ schemaVersion: 1, copies: [] });
  const r = run(root);
  check('empty list exits 2', r.code === 2, 'exit=' + r.code + ' out=' + r.out.trim());
  check('empty list explains why', /asserts nothing/.test(r.out), r.out.trim());
}

for (const root of tmpRoots) {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
}

const total = passed + failures.length;
if (failures.length) {
  for (const f of failures) console.error('FAIL ' + f);
  console.error('published-copies tests: ' + passed + '/' + total + ' passed');
  process.exit(1);
}
console.log('published-copies tests: ' + passed + '/' + total + ' passed');
