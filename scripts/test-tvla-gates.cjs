#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * Self-test for the TVLA gates.
 *
 * A gate whose failure path is never executed is how #510 happened: the summary
 * printed PASS every night because nothing ever fed it a failing input. These
 * cases drive both scripts through their real CLIs with fixtures and assert the
 * exit codes, plus the gate classifier for the #547 plan A protocol:
 *
 *   - one threshold (4.5); a 6.0 crossing without the allowlist must FAIL
 *   - majority-of-three decides a leak (2/3 crossings FAIL, 1/3 does not)
 *   - an unstable control group is INCONCLUSIVE (exit 3), never PASS
 *
 *   node scripts/test-tvla-gates.cjs      # exit 0 = all cases behave
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tvla-gates-'));
let failures = 0;
let cases = 0;

function report(name, ok, detail) {
  cases++;
  if (ok) {
    console.log(`  PASS ${name}`);
  } else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ' - ' + detail : ''}`);
  }
}

function writeJson(name, tests) {
  const file = path.join(TMP, name);
  fs.writeFileSync(
    file,
    JSON.stringify({
      schema: 'tvla-timing/v2',
      node: process.version,
      platform: process.platform,
      threshold: 4.5,
      tests: tests.map((t) => ({
        name: t.name,
        samples: t.samples === undefined ? 5000 : t.samples,
        t: t.t,
        t_max: t.t_max === undefined ? t.t : t.t_max,
        control_max: t.control_max === undefined ? null : t.control_max,
        status: t.status === undefined ? null : t.status,
      })),
      leaks: tests.filter((t) => t.t > 4.5).map((t) => t.name),
    }),
    'utf8',
  );
  return file;
}

function writeText(name, body) {
  const file = path.join(TMP, name);
  fs.writeFileSync(file, body, 'utf8');
  return file;
}

function runSummary(args) {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'tvla-summary.js'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return { code: res.status, out: (res.stdout || '') + (res.stderr || '') };
}

function runGate(args) {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'tvla-live-gate.cjs'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
  });
  return { code: res.status, out: (res.stdout || '') + (res.stderr || '') };
}

console.log('TVLA gate self-test\n');

// --- summary: thin evidence must not pass -----------------------------------
{
  const f = writeText('thin.txt', 'threshold |t|=4.50 at N>=1749\n');
  const r = runSummary([`--include=${f}`, '--min-samples=10']);
  report('summary rejects a 1-sample file (was the 2026-11-15 false green)', r.code === 1 && /INSUFFICIENT/.test(r.out), `exit=${r.code}`);
}

// --- summary: healthy report passes ----------------------------------------
{
  const f = writeJson('healthy.json', [
    { name: 'NTT', samples: 5000, t: 60 },
    { name: 'modMul (Barrett)', samples: 5000, t: 2 },
  ]);
  const r = runSummary([`--include=${f}`, `--min-samples=100`, '--allow-leak=NTT']);
  report('summary passes a documented leak with enough samples', r.code === 0 && /EXPECTED/.test(r.out), `exit=${r.code}`);
}

// --- summary: undocumented leak fails --------------------------------------
{
  const f = writeJson('leak.json', [{ name: 'ctAdd+ctSub', samples: 5000, t: 50 }]);
  const r = runSummary([`--include=${f}`, `--min-samples=100`, '--allow-leak=NTT']);
  report('summary fails an undocumented leak', r.code === 1 && /THRESHOLD BREACHED/.test(r.out), `exit=${r.code}`);
}

// --- summary: no evidence fails --------------------------------------------
{
  const r = runSummary(['--min-samples=10']);
  report('summary fails when nothing measured', r.code === 1 && /NO EVIDENCE/.test(r.out), `exit=${r.code}`);
}

// --- summary: an inconclusive measurement must not pass --------------------
{
  const f = writeJson('inconclusive.json', [
    { name: 'modMul (Barrett)', samples: 15000, t: 1.2, status: 'inconclusive' },
  ]);
  const r = runSummary([`--include=${f}`, '--min-samples=100']);
  report('summary fails an inconclusive measurement', r.code === 1 && /INCONCLUSIVE/.test(r.out), `exit=${r.code}`);
}

// --- live gate: classifier, #547 plan A protocol ---------------------------
const { classify } = require('./tvla-live-gate.cjs');
const opts = { threshold: 4.5, allow: ['NTT'] };

{
  const v = classify({ tests: [{ name: 'NTT', t: 85, status: 'fail' }] }, opts);
  report(
    'gate tolerates the documented NTT leak',
    v.exitCode === 0 && v.unexpected.length === 0 && v.rows[0].status === 'expected-leak',
    `exit=${v.exitCode}`,
  );
}
{
  const v = classify({ tests: [{ name: 'NTT', t: 85, status: 'fail' }, { name: 'ctAdd+ctSub', t: 42, status: 'fail' }] }, opts);
  report('gate fails a new leak', v.exitCode === 1 && v.unexpected.join() === 'ctAdd+ctSub', `exit=${v.exitCode}`);
}
{
  const v = classify({ tests: [{ name: 'NTT', t: 0.4, t_max: 0.4, status: 'pass' }] }, opts);
  report('gate reports a retired allowlist entry', v.exitCode === 0 && v.missing.includes('NTT'), `missing=${v.missing}`);
}
{
  // A single quiet run is not enough to retire a documented leak.
  const v = classify({ tests: [{ name: 'NTT', t: 4.4, t_max: 6.2, status: 'pass' }] }, opts);
  report('one quiet run does not retire an allowlist entry', v.exitCode === 0 && v.missing.length === 0, `missing=${v.missing}`);
}
{
  // 2 of 3 runs over the line -> FAIL. Before #547 this t=7 report passed
  // because the fail line was 10; this case exists to make that regression red.
  const v = classify({ tests: [{ name: 'modMul (Barrett)', t: 7, t_max: 8, status: 'fail' }] }, opts);
  report('one 4.5 threshold: t=7 is a failure, not a warning', v.exitCode === 1 && v.unexpected.includes('modMul (Barrett)'), `exit=${v.exitCode}`);
}
{
  // 1 of 3 runs over the line -> PASS, because the median is below.
  const v = classify({ tests: [{ name: 'modMul (Barrett)', t: 1.2, t_max: 5.2, status: 'pass' }] }, opts);
  report('majority rule: 1 of 3 crossings does not fail', v.exitCode === 0 && v.rows[0].status === 'ok', `exit=${v.exitCode}`);
}
{
  const v = classify({ tests: [{ name: 'modMul (Barrett)', t: 1.2, control_max: 5.1, status: 'inconclusive' }] }, opts);
  report(
    'gate exits 3 when the control group crosses 4.5',
    v.exitCode === 3 && v.inconclusive.join() === 'modMul (Barrett)',
    `exit=${v.exitCode}`,
  );
}
{
  // No allowlist exemption: a documented leak measured on a broken ruler is
  // still not evidence. This must be INCONCLUSIVE, not EXPECTED.
  const v = classify({ tests: [{ name: 'NTT', t: 60, control_max: 5.5, status: 'inconclusive' }] }, opts);
  report('allowlisted leak with an unstable control is still INCONCLUSIVE', v.exitCode === 3, `exit=${v.exitCode}`);
}
{
  // Legacy report without a status field must still be judged at 4.5.
  const v = classify({ tests: [{ name: 'ctAdd+ctSub', t: 6 }] }, opts);
  report('legacy report: t=6 fails at the single 4.5 threshold', v.exitCode === 1, `exit=${v.exitCode}`);
}
{
  const v = classify({ tests: [{ name: 'ctAdd+ctSub', t: 4.4 }] }, opts);
  report('legacy report: t=4.4 passes', v.exitCode === 0 && v.rows[0].status === 'ok', `exit=${v.exitCode}`);
}

// --- live gate CLI: the forgiving 10 band cannot come back -----------------
{
  const r = runGate(['--fail-t=10']);
  report('gate rejects the retired --fail-t=10 flag', r.code === 2 && /retired/.test(r.out), `exit=${r.code}`);
}

// --- workflow: one sample budget for the target and its ruler -------------
// #903: the gate asked for 20,000 samples/group while the ruler probe was a
// literal 3,000. tvla-ruler-check.cjs requires the ruler to carry at least
// half the target (max(500, ceil(0.5 * target))), so every ruler was rejected
// as `ruler-samples(3000 < 10000)` and the verdict could never leave
// INCONCLUSIVE. These assertions keep the two budgets derived from one value.
{
  const wfPath = path.join(ROOT, '.github', 'workflows', 'nightly-phase2.yml');
  const wf = fs.readFileSync(wfPath, 'utf8');
  const declaredMatch = wf.match(/^\s*TVLA_TARGET_SAMPLES:\s*'(\d+)'\s*$/m);
  const declared = declaredMatch ? Number(declaredMatch[1]) : null;

  report(
    'workflow declares one TVLA_TARGET_SAMPLES budget',
    declared !== null && declared > 0,
    `declared=${declared}`,
  );
  report(
    'workflow has no hardcoded probe sample budget (the #903 literal 3000)',
    !/--samples\s*=\s*["']?3000\b/.test(wf),
    'a fixed 3000 undercuts needSamples = ceil(0.5 * target)',
  );
  report(
    'gate samples derive from TVLA_TARGET_SAMPLES',
    /--samples\s*=\s*"\$\{TVLA_TARGET_SAMPLES\}"/.test(wf),
    'expected --samples="${TVLA_TARGET_SAMPLES}"',
  );
  report(
    'probe samples derive from TVLA_TARGET_SAMPLES (half, rounded up)',
    /--samples\s*=\s*"\$\(\(\s*\(\s*TVLA_TARGET_SAMPLES\s*\+\s*1\s*\)\s*\/\s*2\s*\)\)"/.test(wf),
    'expected --samples="$(( (TVLA_TARGET_SAMPLES + 1) / 2 ))"',
  );
  if (declared !== null) {
    // Bash integer arithmetic: (n + 1) / 2 is ceil(n / 2) for positive n.
    const probe = Math.floor((declared + 1) / 2);
    const need = Math.max(500, Math.ceil(declared * 0.5));
    report(
      `derived probe budget (${probe}) satisfies the ruler floor (${need})`,
      probe >= need,
      `probe=${probe} need=${need}`,
    );
  }
}

try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {
  /* best effort */
}

console.log(`\n${cases - failures}/${cases} cases passed`);
if (failures > 0) {
  console.error('TVLA GATE SELF-TEST: FAIL');
  process.exit(1);
}
console.log('TVLA GATE SELF-TEST: PASS');
