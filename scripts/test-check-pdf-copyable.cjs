#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Negative controls for check-pdf-copyable.cjs.
//
// A gate that only ever sees a clean PDF proves nothing: the failure it exists
// to catch (ASCII '-' rendered as U+2010) was green for three weeks. Each case
// below feeds the gate the shape it must reject and asserts the exit code, not
// the wording.
//
// Exit: 0 all cases behaved, 1 a case did not.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, 'check-pdf-copyable.cjs');
const FILLER = 'fill '.repeat(600); // > MIN_CHARS so the shape check passes

const cases = [];
function check(name, fn) {
  try {
    fn();
    cases.push([name, true, '']);
  } catch (err) {
    cases.push([name, false, err.message]);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function writeTmp(name, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-copyable-'));
  const p = path.join(dir, name);
  fs.writeFileSync(p, body, 'utf8');
  return p;
}

function run(args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

check('clean text passes (exit 0)', () => {
  const p = writeTmp('clean.txt', `${FILLER} cd x && node a.cjs --fibemate ../y --all-features claim-evidence/run-e2e.cjs`);
  const r = run(['--text', p]);
  assert(r.code === 0, `expected 0, got ${r.code}: ${r.out.slice(0, 200)}`);
  assert(/PDF COPYABLE: PASS/.test(r.out), 'missing PASS line');
});

check('one U+2010 is a defect (exit 3), not a parse error', () => {
  const p = writeTmp('hyphen.txt', `${FILLER} node a.cjs \u2010\u2010fibemate --all-features claim-evidence/run-e2e.cjs`);
  const r = run(['--text', p]);
  assert(r.code === 3, `expected 3, got ${r.code}`);
  assert(/U\+2010 HYPHEN: 2/.test(r.out), 'should count two U+2010');
  assert(/PDF COPYABLE: FAIL/.test(r.out), 'missing FAIL line');
});

check('U+2011 and U+00AD are also defects', () => {
  const p = writeTmp('other.txt', `${FILLER} a\u2011b c\u00add --fibemate --all-features claim-evidence/run-e2e.cjs`);
  const r = run(['--text', p]);
  assert(r.code === 3, `expected 3, got ${r.code}`);
  assert(/U\+2011/.test(r.out) && /U\+00AD/.test(r.out), 'both hazards must be reported');
});

check('U+FFFD is a defect', () => {
  const p = writeTmp('fffd.txt', `${FILLER} \ufffd --fibemate --all-features claim-evidence/run-e2e.cjs`);
  const r = run(['--text', p]);
  assert(r.code === 3, `expected 3, got ${r.code}`);
});

check('a lost command token is a defect (exit 3)', () => {
  const p = writeTmp('token.txt', `${FILLER} node a.cjs \u2010\u2010fibemate`);
  const r = run(['--text', p]);
  assert(r.code === 3, `expected 3, got ${r.code}`);
  assert(/required string not found/.test(r.out), 'must name the missing token');
});

check('short input is a shape failure (exit 2), never a verdict', () => {
  const p = writeTmp('short.txt', 'too short');
  const r = run(['--text', p]);
  assert(r.code === 2, `expected 2, got ${r.code}`);
  assert(/NO CONCLUSION PRODUCED/.test(r.out), 'must refuse to conclude');
  assert(!/PASS|FAIL \(/.test(r.out), 'must not print a verdict on a shape failure');
});

check('missing file is a shape failure (exit 2)', () => {
  const r = run(['--text', path.join(os.tmpdir(), 'definitely-absent-pdf-copyable.txt')]);
  assert(r.code === 2, `expected 2, got ${r.code}`);
  assert(/NO CONCLUSION PRODUCED/.test(r.out), 'must refuse to conclude');
});

check('no argument is a usage error (exit 1)', () => {
  const r = run([]);
  assert(r.code === 1, `expected 1, got ${r.code}`);
});

check('bad option is a usage error (exit 1)', () => {
  const r = run(['--nope']);
  assert(r.code === 1, `expected 1, got ${r.code}`);
});

// End-to-end on the shipped PDF, when the toolchain is present. This is the
// case that would have caught the v1.1 regression before publication.
const shipped = path.join(__dirname, '..', 'www', 'docs', 'fibemate-whitepaper-20261211.pdf');
const havePdftotext = spawnSync('pdftotext', ['-v'], { encoding: 'utf8' }).status !== null;
if (fs.existsSync(shipped) && havePdftotext) {
  check('shipped whitepaper PDF is copyable (no U+2010, tokens intact)', () => {
    const r = run([shipped]);
    assert(r.code === 0, `expected 0, got ${r.code}: ${r.out.split('\n').slice(0, 8).join(' | ')}`);
    assert(/PDF COPYABLE: PASS/.test(r.out), 'missing PASS line');
  });
} else {
  console.log('skip: shipped PDF or pdftotext not available; unit cases still ran');
}

let failed = 0;
for (const [name, ok, why] of cases) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` - ${why}`}`);
  if (!ok) failed += 1;
}
console.log(`\n${cases.length - failed}/${cases.length} cases passed`);
process.exit(failed === 0 ? 0 : 1);
