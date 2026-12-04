#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * Self-test for the ruler gate.
 *
 * A gate whose "cannot measure" path is never executed is how a threshold gate
 * turns into decoration. Each case states the expected verdict in advance and the
 * script exits non-zero if the implementation disagrees.
 *
 * The three scenarios live here rather than as .json files under scripts/: the
 * Sentinel/verifact gate treats every JSON file in the repo as an evidence
 * artifact, and these are synthetic test inputs, not measurements. Keeping them in
 * code stops a fixture number from being compared with a documented one.
 *
 *   node scripts/test-tvla-ruler.cjs    # exit 0 = all cases behave
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { evaluate } = require('./lib/tvla-ruler.cjs');

const CLI = path.join(__dirname, 'tvla-ruler-check.cjs');

const liveReport = (runId, runner, tests) => ({
  schema: 'tvla-live-gate/v2',
  protocol: { mode: 'paired' },
  host: { run_id: runId, runner_name: runner },
  samples_per_group: 5000,
  tests,
});

const rulerReport = (runId, runner, t, control) => ({
  protocol: { mode: 'paired' },
  host: { run_id: runId, runner_name: runner },
  arms: [
    { arm: 'same-inputs', t_median: t, control_max: control, samples: 3000 },
    { arm: 'cache-asym', t_median: t * 2, control_max: control, samples: 3000 },
  ],
});

// Case 1: quiet host, quiet target.
const clean = {
  target: liveReport('9001', 'runner-clean', [{ name: 'NTT', t: 1.24, samples: 5000 }]),
  ruler: rulerReport('9001', 'runner-clean', 0.62, 0.44),
};

// Case 2: 9.1 on a quiet host - a leak once k is set.
const leak = {
  target: liveReport('9002', 'runner-leak', [{ name: 'NTT', t: 9.1, samples: 5000 }]),
  ruler: rulerReport('9002', 'runner-leak', 0.58, 0.51),
};

// Case 3: the ruler's own control crosses 4.5 - the host cannot be measured.
const noisy = {
  target: liveReport('9003', 'runner-noisy', [{ name: 'NTT', t: 5.2, samples: 5000 }]),
  ruler: rulerReport('9003', 'runner-noisy', 0.91, 5.31),
};

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}${detail ? ' :: ' + detail : ''}`); }
}

// 1. Quiet host, quiet target: ok, and the source says this was recorded in shadow.
{
  const r = evaluate({ ...clean });
  check('clean -> ok', r.verdict === 'ok', r.verdict);
  check('clean -> verdict_source=shadow', r.verdict_source === 'shadow', r.verdict_source);
  check('clean -> N = max(R, C_r)', r.N === Math.max(0.62, 0.44), String(r.N));
}

// 2. Target above 4.5 with a quiet ruler and a k: new-leak.
{
  const r = evaluate({ ...leak, k: 2 });
  check('leak with k=2 -> new-leak', r.verdict === 'new-leak', r.verdict);
  check('leak -> bound is the 4.5 floor when k*N is smaller', r.tests[0].why === 't>4.500', r.tests[0].why);
}

// 2b. When the ruler is loud, k*N raises the bound: 4.9 is inside the band, 9.1 is not.
{
  const loud = JSON.parse(JSON.stringify(leak.ruler));
  loud.arms[0].t_median = 2.6;
  loud.arms[0].control_max = 2.4;
  const inside = evaluate({ target: { ...leak.target, tests: [{ name: 'NTT', t: 4.9, samples: 5000 }] }, ruler: loud, k: 2 });
  check('k*N raises the bound -> 4.9 inconclusive', inside.verdict === 'inconclusive', inside.verdict);
  check('band reason is explicit', /inside the noise band/.test(inside.tests[0].why), inside.tests[0].why);
  const outside = evaluate({ target: leak.target, ruler: loud, k: 2 });
  check('9.1 above k*N -> new-leak', outside.verdict === 'new-leak', outside.verdict);
}

// 3. Same target without k: cannot separate leak from noise -> inconclusive, never ok.
{
  const r = evaluate({ ...leak, k: null });
  check('leak with k unset -> inconclusive', r.verdict === 'inconclusive', r.verdict);
  check('leak with k unset -> reason k-unset', r.tests[0].why === 'k-unset', r.tests[0].why);
}

// 4. Ruler control above 4.5: the host cannot be measured, whatever the target says.
{
  const r = evaluate({ ...noisy, k: 2 });
  check('noisy control -> inconclusive', r.verdict === 'inconclusive', r.verdict);
  check('noisy control -> ruler invalid', r.ruler.valid === false);
  check('noisy control -> reason names the control', r.ruler.reasons.some((x) => x.startsWith('ruler-control')), r.ruler.reasons.join(','));
}

// 5. Protocol mismatch and run mismatch are separate reasons, not one generic failure.
{
  const badProto = JSON.parse(JSON.stringify(clean.ruler));
  badProto.protocol.mode = 'interleaved';
  const r1 = evaluate({ target: clean.target, ruler: badProto, k: 2 });
  check('protocol mismatch -> inconclusive', r1.verdict === 'inconclusive', r1.verdict);
  check('protocol mismatch -> named reason', r1.ruler.reasons.some((x) => x.startsWith('protocol-mismatch')), r1.ruler.reasons.join(','));

  const badRun = JSON.parse(JSON.stringify(clean.ruler));
  badRun.host.run_id = '9999';
  const r2 = evaluate({ target: clean.target, ruler: badRun, k: 2 });
  check('run mismatch -> inconclusive', r2.verdict === 'inconclusive', r2.verdict);
  check('run mismatch -> named reason', r2.ruler.reasons.includes('run-mismatch'), r2.ruler.reasons.join(','));
}

// 6. Real CLI: shadow never fails, enforce fails on a leak, usage errors are 2.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tvla-ruler-'));
  const write = (name, obj) => {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
    return p;
  };
  const leakTarget = write('leak-target.json', leak.target);
  const leakRuler = write('leak-ruler.json', leak.ruler);
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

  const shadow = run([`--target=${leakTarget}`, `--ruler=${leakRuler}`, '--k=2']);
  check('CLI shadow exits 0 on a leak', shadow.status === 0, `exit ${shadow.status}`);

  const out = path.join(tmp, 'verdict.json');
  const enforce = run([`--target=${leakTarget}`, `--ruler=${leakRuler}`, '--k=2', '--enforce-ruler', `--json-out=${out}`]);
  check('CLI enforce exits 1 on a leak', enforce.status === 1, `exit ${enforce.status}`);
  let written = null;
  try { written = JSON.parse(fs.readFileSync(out, 'utf8')); } catch {}
  check('CLI writes verdict_source=ruler-gated under enforce', !!written && written.verdict_source === 'ruler-gated', written ? written.verdict_source : 'no file');

  const missing = run([`--target=${path.join(tmp, 'nope.json')}`, `--ruler=${leakRuler}`]);
  check('CLI missing target exits 2', missing.status === 2, `exit ${missing.status}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
