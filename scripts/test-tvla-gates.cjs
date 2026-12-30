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

// Child-process output and report text can contain newlines; strip them so a
// failed case cannot forge extra log lines (CWE-117, alert #904).
function logSafe(value) {
  return String(value).replace(/\n|\r/g, '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, '');
}

function report(name, ok, detail) {
  cases++;
  const label = logSafe(name);
  if (ok) {
    console.log(`  PASS ${label}`);
  } else {
    failures++;
    const suffix = detail ? ' - ' + logSafe(detail) : '';
    console.log(`  FAIL ${label}${suffix}`);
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

// --- summary: NTT is not excused by default (#1012) -------------------------
{
  const f = writeJson('ntt-default.json', [{ name: 'NTT', samples: 5000, t: 60 }]);
  const r = runSummary([`--include=${f}`, '--min-samples=100']);
  report('summary fails an NTT breach nobody declared', r.code === 1 && /THRESHOLD BREACHED/.test(r.out) && !/EXPECTED/.test(r.out), `exit=${r.code}`);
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

// --- summary: --inconclusive=warn keeps an unmeasured run green (#970 D-02) --
{
  const f = writeJson('inconclusive-advisory.json', [
    { name: 'NTT', samples: 100000, t: 0.18, status: 'inconclusive' },
  ]);
  const r = runSummary([`--include=${f}`, '--min-samples=100', '--inconclusive=warn']);
  report(
    '--inconclusive=warn exits 0 and keeps the warning visible',
    r.code === 0 && /::warning::TVLA: INCONCLUSIVE \(advisory\)/.test(r.out) && /unresolved, not a pass/.test(r.out),
    `exit=${r.code}`,
  );
}
{
  const f = path.join(TMP, 'with-reason.json');
  fs.writeFileSync(
    f,
    JSON.stringify({
      schema: 'tvla-live-gate/v2',
      tests: [{ name: 'one-breacher', samples: 20000, t: 5.2, status: 'inconclusive', reason_code: 'estimator-conflict' }],
    }),
    'utf8',
  );
  const r = runSummary([`--include=${f}`, '--min-samples=100', '--inconclusive=warn']);
  report(
    'summary keeps reason_code visible and exit semantics unchanged for advisory',
    r.code === 0 && /INCONCLUSIVE with-reason\.json:one-breacher: reason=estimator-conflict/.test(r.out) && /advisory/.test(r.out),
    `exit=${r.code} line=${(r.out.match(/INCONCLUSIVE with-reason[^\n]*/) || ['<none>'])[0]}`,
  );
}

// --- negative control: the same flag must not downgrade a real breach --------
{
  const f = writeJson('leak-advisory.json', [{ name: 'ctAdd+ctSub', samples: 5000, t: 50 }]);
  const r = runSummary([`--include=${f}`, '--min-samples=100', '--allow-leak=NTT', '--inconclusive=warn']);
  report(
    '--inconclusive=warn still fails a threshold breach',
    r.code === 1 && /THRESHOLD BREACHED/.test(r.out),
    `exit=${r.code}`,
  );
}

// --- negative control: thin evidence stays fatal under the same flag --------
{
  const f = writeText('thin-advisory.txt', 'threshold |t|=4.50 at N>=1749\n');
  const r = runSummary([`--include=${f}`, '--min-samples=10', '--inconclusive=warn']);
  report(
    '--inconclusive=warn still fails thin evidence',
    r.code === 1 && /INSUFFICIENT/.test(r.out),
    `exit=${r.code}`,
  );
}

// --- visibility: a breach keeps its exit, the advisory stays reported -------
{
  const f = writeJson('mixed-advisory.json', [
    { name: 'modMul (Barrett)', samples: 5000, t: 1.2, status: 'inconclusive' },
    { name: 'ctAdd+ctSub', samples: 5000, t: 50 },
  ]);
  const r = runSummary([`--include=${f}`, '--min-samples=100', '--allow-leak=NTT', '--inconclusive=warn']);
  report(
    'a breach exits 1 while the advisory inconclusive is still warned about',
    r.code === 1 && /THRESHOLD BREACHED/.test(r.out) && /::warning::TVLA: INCONCLUSIVE/.test(r.out),
    `exit=${r.code}`,
  );
}

// --- shape: an unknown --inconclusive value is a usage error ----------------
{
  const r = runSummary(['--inconclusive=bogus']);
  report('--inconclusive rejects an unknown value', r.code === 2, `exit=${r.code}`);
}

// --- live gate: classifier, #547 plan A protocol ---------------------------
const { classify, applyResolvedVerdict, resolvedShape, explainInconclusive, formatInconclusive, noiseLabelFor, parseArgs, main, deltaMinForName } = require('./tvla-live-gate.cjs');
const opts = { threshold: 4.5, allow: ['NTT'] };

{
  // #960 candidate 4 follow-up: no default NTT exemption and reason_code is
  // carried on every INCONCLUSIVE row instead of being dropped.
  const defaults = parseArgs([]);
  report('live gate default allowlist is empty (no default NTT exemption)', Array.isArray(defaults.allow) && defaults.allow.length === 0, `allow=${JSON.stringify(defaults.allow)}`);
  const vNtt = classify({ tests: [{ name: 'NTT', t: 60, status: 'fail' }] }, defaults);
  report('live gate fails an undeclared NTT breach at the unchanged 4.5 line', vNtt.exitCode === 1 && vNtt.unexpected.includes('NTT'), `exit=${vNtt.exitCode}`);
  const vCode = classify(
    { tests: [{ name: 'kept', t: 1, status: 'inconclusive', reason_code: 'k-unset' }] },
    defaults,
  );
  report('classify preserves an input reason_code for INCONCLUSIVE', vCode.exitCode === 3 && vCode.rows[0].reasonCode === 'k-unset', `code=${vCode.rows[0].reasonCode}`);
  const vCtrl = classify({ tests: [{ name: 'c', t: 1, control_max: 5.1, status: 'inconclusive' }] }, defaults);
  report('classify derives control-crossing when the input has no reason_code', vCtrl.rows[0].reasonCode === 'control-crossing', `code=${vCtrl.rows[0].reasonCode}`);
  const vConf = classify({ tests: [{ name: 'd', t: 1, verdict_conflict: true, status: 'inconclusive' }] }, defaults);
  report('classify derives estimator-conflict when the input has no reason_code', vConf.rows[0].reasonCode === 'estimator-conflict', `code=${vConf.rows[0].reasonCode}`);
}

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
{
  const r = runGate(['--delta-min-ns=0']);
  report('gate rejects a non-positive delta_min', r.code === 2 && /delta-min-ns/.test(r.out), `exit=${r.code}`);
}

// --- verdict rule: two statistics, one verdict (#909) ----------------------
// `t` is the trimmed Welch statistic and decides; `t_welch` is the untrimmed
// reference. When their majority verdicts disagree the result must be
// INCONCLUSIVE, because neither number can then be read as evidence.
const { classifyRuns } = require('./lib/tvla-verdict.cjs');

{
  const v = classifyRuns({ tValues: [9.6, 16.6, 9.5], welchValues: [0.13, 1.72, 0.4], controlValues: [0.5, 0.4, 0.6], threshold: 4.5 });
  report(
    'verdict: trimmed fail + untrimmed pass is INCONCLUSIVE, not FAIL',
    v.status === 'inconclusive' && v.verdict_conflict === true,
    `status=${v.status} conflict=${v.verdict_conflict}`,
  );
  report(
    'verdict: the conflict reason names both statistics',
    typeof v.reason === 'string' && /t_welch/.test(v.reason) && /disagree/.test(v.reason),
    `reason=${v.reason}`,
  );
}
{
  const v = classifyRuns({ tValues: [1, 1, 1], welchValues: [9, 9, 9], controlValues: [0.5, 0.5, 0.5], threshold: 4.5 });
  report(
    'verdict: untrimmed fail + trimmed pass is also INCONCLUSIVE',
    v.status === 'inconclusive' && v.verdict_conflict === true,
    `status=${v.status}`,
  );
}
{
  const v = classifyRuns({ tValues: [6, 6, 1], welchValues: [6, 6, 1], controlValues: [0.2, 0.3, 0.1], threshold: 4.5 });
  report('verdict: both statistics agree on fail', v.status === 'fail' && v.verdict_conflict === false, `status=${v.status}`);
}
{
  const v = classifyRuns({ tValues: [1, 2, 1], welchValues: [1, 2, 1], controlValues: [0.2, 0.2, 0.2], threshold: 4.5 });
  report('verdict: both statistics agree on pass', v.status === 'pass' && v.verdict_conflict === false, `status=${v.status}`);
}

// --- #950: the second statistic must be computed, not copied --------------
// Copying t into t_welch keeps the report schema and removes the rule: the two
// inputs of every comparison are then the same number, so the disagreement case
// above can never be reached from a real run.
{
  const src = fs.readFileSync(path.join(ROOT, 'packages/fml-dsa/test/tvla-timing.test.js'), 'utf8');
  report(
    '#950 paired path derives t_welch from the untrimmed differences',
    /t_welch:\s*Number\(signalUntrimmed\.t\.toFixed\(4\)\)/.test(src) && !/t_welch:\s*Number\(signal\.t\.toFixed\(4\)\)/.test(src),
    'the paired branch still copies signal.t into t_welch',
  );

  // Same differences, two statistics: a 0.1 ns shift with three scheduler
  // bursts on top. Trimming drops the bursts, so the trimmed statistic clears
  // 4.5 while the untrimmed one does not see the shift at all.
  const { trimmedPaired, pairedT } = require('./lib/tvla-stats.cjs');
  const diffs = [];
  for (let i = 0; i < 4000; i++) diffs.push(0.1 + (i % 2 ? 0.5 : -0.5));
  diffs.push(40000, -40000, 38000);
  const trimmed = trimmedPaired(diffs).t;
  const untrimmed = pairedT(diffs).t;
  const v = classifyRuns({
    tValues: [trimmed, trimmed, trimmed],
    welchValues: [untrimmed, untrimmed, untrimmed],
    controlValues: [0.2, 0.2, 0.2],
    threshold: 4.5,
  });
  report(
    '#950 trimmed and untrimmed disagree on the same differences',
    trimmed > 4.5 && untrimmed < 4.5 && v.status === 'inconclusive' && v.verdict_conflict === true,
    `trimmed=${trimmed.toFixed(2)} untrimmed=${untrimmed.toFixed(2)} status=${v.status}`,
  );
  const vSame = classifyRuns({
    tValues: [trimmed, trimmed, trimmed],
    welchValues: [trimmed, trimmed, trimmed],
    controlValues: [0.2, 0.2, 0.2],
    threshold: 4.5,
  });
  report(
    '#950 negative control: equal statistics carry no conflict',
    vSame.verdict_conflict === false && vSame.status !== 'inconclusive',
    `status=${vSame.status} conflict=${vSame.verdict_conflict}`,
  );
}
{
  const v = classifyRuns({ tValues: [9, 9, 9], welchValues: [9, 9, 9], controlValues: [5.1, 0.2, 0.2], threshold: 4.5 });
  report(
    'verdict: a noisy control is INCONCLUSIVE even when both statistics fail',
    v.status === 'inconclusive' && /control/.test(v.reason || ''),
    `status=${v.status}`,
  );
}
{
  const v = classifyRuns({ tValues: [4.5, 4.5, 4.5], welchValues: [4.5, 4.5, 4.5], controlValues: [0.1], threshold: 4.5 });
  report('verdict: exactly at the threshold is not a breach', v.status === 'pass' && v.breaches === 0, `status=${v.status}`);
}

// --- live gate: honor a conflict even if the harness marked fail -----------
{
  const v = classify(
    { tests: [{ name: 'modMul (Barrett)', t: 9.6, status: 'fail', verdict_conflict: true, verdict_reason: 't=fail, t_welch=pass' }] },
    { threshold: 4.5, allow: [] },
  );
  report('gate turns a reported statistic conflict into INCONCLUSIVE', v.exitCode === 3, `exit=${v.exitCode}`);
}

// --- the summary line must name the cause, not a generic one ---------------
// The 2026-12-11 nightly reported modMul as "control group crossed 4.5" while
// its control_max was 3.08; the real cause was t vs t_welch disagreement.
{
  const conflictRow = {
    name: 'modMul (Barrett)',
    conflict: true,
    controlMax: 3.0841,
    reason: 'decision statistics disagree: t=fail (5/5), t_welch=pass (0/5)',
    status: 'inconclusive',
  };
  const line = explainInconclusive(conflictRow, 4.5);
  report('conflict row names the statistics, not the control group',
    /statistics disagree/.test(line) && !/control group crossed/.test(line), line);

  const controlRow = { name: 'ctAdd+ctSub', conflict: false, controlMax: 94.0745, reason: null, status: 'inconclusive' };
  const controlLine = explainInconclusive(controlRow, 4.5);
  report('control row still says the control group crossed the threshold',
    /control group crossed 4\.5/.test(controlLine), controlLine);

  const rulerRow = { name: 'NTT', conflict: false, controlMax: 0.5, reason: 'k-unset', status: 'inconclusive' };
  report('author-supplied reason is shown when nothing else applies',
    /k-unset/.test(explainInconclusive(rulerRow, 4.5)), explainInconclusive(rulerRow, 4.5));

  const bareRow = { name: 'invNTT', conflict: false, controlMax: null, reason: null, status: 'inconclusive' };
  report('a bare inconclusive says so instead of inventing a cause',
    /without a stated reason/.test(explainInconclusive(bareRow, 4.5)), explainInconclusive(bareRow, 4.5));

  const report2 = formatInconclusive([conflictRow, controlRow, { name: 'NTT', status: 'ok', conflict: false, controlMax: 0.2, reason: null }], 4.5);
  report('summary lists only inconclusive rows',
    report2.length === 3 && !report2.join('\n').includes('invNTT'), report2.join(' | '));
  report('summary keeps both causes distinct in one report',
    /modMul \(Barrett\): statistics disagree/.test(report2.join('\n')) && /ctAdd\+ctSub: control group crossed/.test(report2.join('\n')),
    report2.join(' | '));
}

// --- harness report: labels and conflict flag are part of the schema --------
{
  const out = path.join(TMP, 'shape.json');
  const res = spawnSync(
    process.execPath,
    [path.join(ROOT, 'packages', 'fml-dsa', 'test', 'tvla-timing.test.js'), '--runs=1', '--samples=100', `--json=${out}`],
    { cwd: ROOT, encoding: 'utf8', timeout: 120_000 },
  );
  let j = null;
  try {
    j = JSON.parse(fs.readFileSync(out, 'utf8'));
  } catch {
    j = null;
  }
  report(
    'harness report declares the decision statistic',
    j !== null && j.decision_statistic && j.decision_statistic.field === 't' && /trimmed/.test(j.decision_statistic.label),
    j === null ? `no report (exit ${res.status})` : `field=${j.decision_statistic && j.decision_statistic.field}`,
  );
  report(
    'harness report labels trimmed and untrimmed statistics',
    j !== null && /trimmed/.test(j.statistics.t) && /untrimmed/.test(j.statistics.t_welch),
    j === null ? 'no report' : 'missing labels',
  );
  report(
    'harness report carries a per-test conflict flag',
    j !== null && j.tests.every((t) => typeof t.verdict_conflict === 'boolean'),
    j === null ? 'no report' : 'flag missing',
  );
  report(
    'harness report preserves reason_code for an inconclusive test',
    j !== null &&
      j.tests.every((t) => t.status !== 'inconclusive' || (typeof t.reason_code === 'string' && t.reason_code.length > 0)),
    j === null
      ? 'no report'
      : `tests=${j.tests.map((t) => `${t.name}:${t.status}:${t.reason_code}`).join(',')}`,
  );
}

// --- #951 integration: resolved verdict drives the gate -------------------
{
  const data = {
    tests: [
      { name: 'C1', t: 30, t_welch_median: 28, control_max: 0.5, effect_ns: 0.1, noise_floor_ns: 0.01, status: 'fail' },
    ],
  };
  const opts = { threshold: 4.5, allow: [], deltaMinNs: 1 };
  const legacy = classify(data, opts);
  const applied = applyResolvedVerdict(legacy, data, opts);
  report(
    'resolved integration: 0.1 ns is PASS even though legacy t>4.5',
    legacy.exitCode === 1 && applied.exitCode === 0 && applied.rows[0].status === 'ok',
    `legacy=${legacy.exitCode} applied=${applied.exitCode} status=${applied.rows[0].status}`,
  );
  report(
    'resolved integration: the row carries all five inputs',
    applied.rows[0].effect === 0.1 &&
      applied.rows[0].noiseFloor === 0.01 &&
      applied.rows[0].deltaMin === 1 &&
      applied.rows[0].resolved === true &&
      applied.rows[0].resolvedVerdict === 'PASS',
  );
}
{
  const data = {
    tests: [
      { name: 'noisy', t: 30, t_welch_median: 28, control_max: 5.1, effect_ns: 2, noise_floor_ns: 5, status: 'inconclusive' },
    ],
  };
  const opts = { threshold: 4.5, allow: [], deltaMinNs: 1 };
  const applied = applyResolvedVerdict(classify(data, opts), data, opts);
  report(
    'resolved integration: a noisy control stays INCONCLUSIVE',
    applied.exitCode === 3 && applied.rows[0].status === 'inconclusive',
    `exit=${applied.exitCode} status=${applied.rows[0].status}`,
  );
}
{
  const data = {
    tests: [{ name: 'real-leak', t: 6, t_welch_median: 6, control_max: 0.5, effect_ns: 2, noise_floor_ns: 0.1, status: 'fail' }],
  };
  const opts = { threshold: 4.5, allow: [], deltaMinNs: 1 };
  const applied = applyResolvedVerdict(classify(data, opts), data, opts);
  report(
    'resolved integration: a visible effect with both statistics fails',
    applied.exitCode === 1 && applied.rows[0].status === 'new-leak' && applied.rows[0].resolvedVerdict === 'FAIL',
    `exit=${applied.exitCode} status=${applied.rows[0].status}`,
  );
}
{
  const data = { tests: [{ name: 'old-report', t: 1, t_welch_median: 1, control_max: 0.2 }] };
  const opts = { threshold: 4.5, allow: [], deltaMinNs: 1 };
  const shape = resolvedShape(data, opts);
  const applied = applyResolvedVerdict(classify(data, opts), data, opts);
  report(
    'resolved integration: missing effect/noise is INCONCLUSIVE, not PASS',
    shape.ok === false && applied.exitCode === 3 && applied.rows[0].status === 'inconclusive',
    `shape=${shape.ok} exit=${applied.exitCode} status=${applied.rows[0].status}`,
  );
}

// --- 2026-12-17: both-breach is not sufficient for FAIL -------------------
// The negative controls below are the point of the rule: a 4.5 crossing on
// both statistics is evidence of significance, not of a leak. The effect must
// also clear the floor. Conversely, a noisy control must not veto a FAIL once
// the effect clears the floor.
{
  const opts = { threshold: 4.5, allow: [], deltaMinNs: 25 };
  const data = {
    runs: 5,
    samples_per_group: 20000,
    tests: [
      {
        name: 'real-leak',
        t: 6,
        t_welch_median: 6,
        control_max: 5.1,
        effect_ns: 65.8,
        noise_floor_ns: 46.2,
        status: 'inconclusive',
      },
    ],
  };
  const applied = applyResolvedVerdict(classify(data, opts), data, opts);
  report(
    'both breach + effect >= floor + noisy control -> FAIL (noisy_control flag)',
    applied.exitCode === 1 &&
      applied.rows[0].status === 'new-leak' &&
      applied.rows[0].resolvedVerdict === 'FAIL' &&
      applied.rows[0].noisyControl === true,
    `exit=${applied.exitCode} status=${applied.rows[0].status} noisy=${applied.rows[0].noisyControl}`,
  );
}
{
  const opts = { threshold: 4.5, allow: [], deltaMinNs: 25 };
  const data = {
    runs: 5,
    samples_per_group: 20000,
    tests: [
      {
        name: 'sub-floor',
        t: 6,
        t_welch_median: 6,
        control_max: 5.1,
        effect_ns: 10,
        noise_floor_ns: 46.2,
        status: 'inconclusive',
      },
    ],
  };
  const applied = applyResolvedVerdict(classify(data, opts), data, opts);
  report(
    'both breach + effect < floor + noisy control -> INCONCLUSIVE (insufficient-resolution)',
    applied.exitCode === 3 &&
      applied.rows[0].status === 'inconclusive' &&
      applied.rows[0].reasonCode === 'insufficient-resolution' &&
      applied.rows[0].noisyControl === true,
    `exit=${applied.exitCode} status=${applied.rows[0].status} code=${applied.rows[0].reasonCode}`,
  );
}
{
  const opts = { threshold: 4.5, allow: [], deltaMinNs: 1 };
  const data = {
    runs: 5,
    samples_per_group: 20000,
    tests: [
      {
        name: 'sub-floor-clean',
        t: 6,
        t_welch_median: 6,
        control_max: 0.5,
        effect_ns: 10,
        noise_floor_ns: 46.2,
        status: 'fail',
      },
    ],
  };
  const applied = applyResolvedVerdict(classify(data, opts), data, opts);
  report(
    'both breach + effect < floor is INCONCLUSIVE even with a clean control',
    applied.exitCode === 3 && applied.rows[0].reasonCode === 'insufficient-resolution',
    `exit=${applied.exitCode} code=${applied.rows[0].reasonCode}`,
  );
}
{
  const opts = { threshold: 4.5, allow: [], deltaMinNs: 1 };
  const data = {
    runs: 5,
    samples_per_group: 20000,
    tests: [
      {
        name: 'one-breacher',
        t: 5.2,
        t_welch_median: 4.2,
        control_max: 0.5,
        effect_ns: 2,
        noise_floor_ns: 0.05,
        status: 'inconclusive',
      },
    ],
  };
  const applied = applyResolvedVerdict(classify(data, opts), data, opts);
  report(
    'only one breach -> INCONCLUSIVE (estimator-conflict)',
    applied.exitCode === 3 && applied.rows[0].reasonCode === 'estimator-conflict',
    `exit=${applied.exitCode} code=${applied.rows[0].reasonCode}`,
  );
}
{
  const opts = { threshold: 4.5, allow: [], deltaMinNs: 1 };
  const data = {
    runs: 5,
    samples_per_group: 20000,
    tests: [
      {
        name: 'noise-only',
        t: 1,
        t_welch_median: 1,
        control_max: 5.1,
        effect_ns: 0.5,
        noise_floor_ns: 0.05,
        status: 'inconclusive',
      },
    ],
  };
  const applied = applyResolvedVerdict(classify(data, opts), data, opts);
  report(
    'neither breach + control noisy -> INCONCLUSIVE (control-crossing)',
    applied.exitCode === 3 && applied.rows[0].reasonCode === 'control-crossing',
    `exit=${applied.exitCode} code=${applied.rows[0].reasonCode}`,
  );
}
{
  const opts = { threshold: 4.5, allow: [], deltaMinNs: 1 };
  const data = {
    runs: 5,
    samples_per_group: 20000,
    tests: [
      {
        name: 'quiet',
        t: 1,
        t_welch_median: 1,
        control_max: 0.5,
        effect_ns: 0.5,
        noise_floor_ns: 0.05,
        status: 'pass',
      },
    ],
  };
  const applied = applyResolvedVerdict(classify(data, opts), data, opts);
  report(
    'neither breach + control clean -> PASS',
    applied.exitCode === 0 && applied.rows[0].status === 'ok' && applied.rows[0].reasonCode === null,
    `exit=${applied.exitCode} status=${applied.rows[0].status} code=${applied.rows[0].reasonCode}`,
  );
}

// --- exit 4 is runner-environment, not leak (1) and not INCONCLUSIVE (3) ---
{
  const code = main([], { runHarness: () => ({ ok: false, reason: 'synthetic harness failure' }) });
  report('harness failure exits 4 (runner-environment), not 1', code === 4, `exit=${code}`);
}
{
  const code = main([], {
    runHarness: () => ({ ok: true, report: { tests: [], runs: 3, samples_per_group: 20000 } }),
  });
  report('shape failure exits 4 (runner-environment), not 3', code === 4, `exit=${code}`);
}

// --- first_pass survives attempt 2 ----------------------------------------
{
  const out = path.join(TMP, 'first-pass.json');
  const prev = process.env.GITHUB_RUN_ATTEMPT;
  process.env.GITHUB_RUN_ATTEMPT = '2';
  const reportData = {
    runs: 3,
    samples_per_group: 20000,
    tests: [
      {
        name: 'NTT',
        t: 1,
        t_welch_median: 1,
        control_max: 0.5,
        effect_ns: 0.1,
        noise_floor_ns: 0.01,
        samples: 20000,
        runs: [
          {
            delta_mean_ns: 0.1,
            diag: { a: { sd_ns: 0.01, n: 20000 }, ap: { sd_ns: 0.01, n: 20000 } },
          },
        ],
      },
    ],
  };
  const code = main([`--json-out=${out}`], { runHarness: () => ({ ok: true, report: reportData }) });
  let json = null;
  try {
    json = JSON.parse(fs.readFileSync(out, 'utf8'));
  } catch {
    json = null;
  }
  if (prev === undefined) delete process.env.GITHUB_RUN_ATTEMPT;
  else process.env.GITHUB_RUN_ATTEMPT = prev;
  report(
    'attempt 2 is recorded as first_pass=false',
    code === 0 && json !== null && json.run_attempt === 2 && json.first_pass === false,
    `exit=${code} attempt=${json && json.run_attempt} first_pass=${json && json.first_pass}`,
  );
}

// --- #951: resolved effect-floor controls and mutations -------------------
const { resolvedVerdict, formatResolvedLine } = require('./tvla-effect-floor-fixture.cjs');
{
  const r = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'tvla-effect-floor-fixture.cjs'), '--resolved-controls'],
    { cwd: ROOT, encoding: 'utf8', timeout: 30_000 },
  );
  const out = (r.stdout || '') + (r.stderr || '');
  report(
    'resolved controls: C1-C11 and three mutations pass',
    r.status === 0 && /RESOLVED-GATE CONTROLS: \d+\/\d+ -> OK/.test(out),
    `exit=${r.status}`,
  );
}
{
  const c1 = { effect: 0.1, noiseFloor: 0.01, deltaMin: 1, t: 30, tWelch: 28 };
  report(
    'resolved mutation: dropping delta_min reddens C1',
    resolvedVerdict(c1).verdict === 'PASS' && resolvedVerdict(c1, { dropDeltaMin: true }).verdict === 'FAIL',
  );
  const c4b = { effect: 0.005, noiseFloor: 5, deltaMin: 1, t: 0.3, tWelch: 0.2 };
  report(
    'resolved mutation: dropping resolved turns C4b into a false pass',
    resolvedVerdict(c4b).verdict === 'INCONCLUSIVE' && resolvedVerdict(c4b, { forceResolved: true }).verdict === 'PASS',
  );
  const line = formatResolvedLine('C1', c1, resolvedVerdict(c1));
  report(
    'resolved output carries effect, noise_floor, delta_min, t and t_welch',
    /effect=.*noise_floor=.*delta_min=.*t=.*t_welch=.*resolved=.*verdict=/.test(line),
    line,
  );
}
{
  let threw = false;
  try {
    resolvedVerdict({ effect: 1, noiseFloor: 0.1, deltaMin: 1, t: 2 });
  } catch {
    threw = true;
  }
  report('resolved shape: missing tWelch produces no verdict', threw);
}

// --- #1050: per-arm delta_min, control term, calibration, acceptance -------
const armPolicy = require('./lib/tvla-arm-policy.cjs');
{
  const names = armPolicy.armNames();
  report(
    'arm policy declares the four #1050 arms',
    names.length === 4 &&
      names.includes('ctAdd+ctSub') &&
      names.includes('NTT') &&
      names.includes('invNTT') &&
      names.includes('modMul (Barrett)'),
    names.join(', '),
  );
  report(
    'arm policy invariant: declared === k * per_op for every arm',
    names.every((n) => {
      const a = armPolicy.armFor(n);
      return a.delta_min_declared_ns === a.k * a.delta_min_per_op_ns;
    }),
    names
      .map((n) => {
        const a = armPolicy.armFor(n);
        return `${n}:${a.delta_min_declared_ns}=${a.k}*${a.delta_min_per_op_ns}`;
      })
      .join(' '),
  );
  report(
    'arm policy delta_min at 1 ns granularity: 25 / 1000 / 2000 / 5000',
    armPolicy.deltaMinNs('ctAdd+ctSub', 1) === 25 &&
      armPolicy.deltaMinNs('NTT', 1) === 1000 &&
      armPolicy.deltaMinNs('invNTT', 1) === 2000 &&
      armPolicy.deltaMinNs('modMul (Barrett)', 1) === 5000,
    names.map((n) => `${n}:${armPolicy.deltaMinNs(n, 1)}`).join(' '),
  );
  report(
    'arm policy delta_min = max(declared, 2 * granularity): ctAdd+ctSub 25 -> 200 at 100 ns',
    armPolicy.deltaMinNs('ctAdd+ctSub', 100) === 200 &&
      armPolicy.deltaMinNs('NTT', 100) === 1000 &&
      armPolicy.deltaMinNs('modMul (Barrett)', 100) === 5000,
    `ctAdd+ctSub@100=${armPolicy.deltaMinNs('ctAdd+ctSub', 100)} NTT@100=${armPolicy.deltaMinNs('NTT', 100)}`,
  );
  const modMulDerivation = armPolicy.deltaMinDerivation('modMul (Barrett)', 1);
  report(
    'modMul batch keeps its single-op equivalent visible (25 ns, k=200)',
    modMulDerivation.k === 200 &&
      modMulDerivation.single_op_equivalent_ns === 25 &&
      modMulDerivation.delta_min_ns === 5000 &&
      modMulDerivation.delta_min_declared_ns === 5000,
    JSON.stringify(modMulDerivation),
  );
  report(
    'undeclared arm names are not given a borrowed delta_min',
    armPolicy.armFor('NTT2') === null &&
      armPolicy.deltaMinNs('C1', 1) === null &&
      armPolicy.armFor('toString') === null &&
      armPolicy.armFor('__proto__') === null,
  );
  report(
    'deltaMinForName uses the arm policy first, --delta-min-ns only as fallback',
    deltaMinForName('NTT', { timerGranularityNs: 1, deltaMinNs: 25 }) === 1000 &&
      deltaMinForName('synthetic', { deltaMinNs: 25 }) === 25 &&
      deltaMinForName('modMul (Barrett)', { timerGranularityNs: 1, deltaMinNs: 25 }) === 5000,
  );
}
{
  // #1050 run 50621812903 floors: NTT 314.14, invNTT 1307.98, ctAdd+ctSub 5.57,
  // modMul (Barrett) 365.82 ns. Under the old global 25 ns three of the four
  // arms could never resolve (floor >= delta_min).
  const data = {
    runs: 5,
    samples_per_group: 20000,
    tests: [
      { name: 'NTT', t: 0.5, t_welch_median: 0.4, control_max: 0.6, effect_ns: 10, noise_floor_ns: 314.14, status: 'ok' },
      { name: 'invNTT', t: 0.4, t_welch_median: 0.3, control_max: 0.5, effect_ns: 20, noise_floor_ns: 1307.98, status: 'ok' },
      { name: 'ctAdd+ctSub', t: 0.1, t_welch_median: 0.1, control_max: 0.7, effect_ns: 0.2, noise_floor_ns: 5.57, status: 'ok' },
      { name: 'modMul (Barrett)', t: 0.3, t_welch_median: 0.2, control_max: 0.4, effect_ns: 5, noise_floor_ns: 365.82, status: 'ok' },
    ],
  };
  const armOpts = { threshold: 4.5, allow: [], timerGranularityNs: 1 };
  const applied = applyResolvedVerdict(classify(data, armOpts), data, armOpts);
  report(
    'per-arm delta_min resolves the #1050 floors (314/1308/5.6/366 ns)',
    applied.exitCode === 0 &&
      applied.rows.every((r) => r.resolved === true && r.resolvedVerdict === 'PASS') &&
      applied.rows.map((r) => r.deltaMin).join(',') === '1000,2000,25,5000',
    `exit=${applied.exitCode} rows=${applied.rows.map((r) => `${r.name}:dmin=${r.deltaMin}:${r.resolvedVerdict}`).join(' ')}`,
  );
  const mm = applied.rows.find((r) => r.name === 'modMul (Barrett)');
  report(
    'modMul row carries k=200, per-op delta_min 25 and per-op effect (5 / 200 = 0.025)',
    mm.arm === 'modMul (Barrett)' &&
      mm.k === 200 &&
      mm.deltaMinDeclared === 5000 &&
      mm.deltaMinPerOp === 25 &&
      mm.singleOpEquivalent === 25 &&
      mm.effectPerOp === 0.025,
    `k=${mm.k} declared=${mm.deltaMinDeclared} perOp=${mm.deltaMinPerOp} effectPerOp=${mm.effectPerOp}`,
  );
}
{
  const data = {
    runs: 5,
    samples_per_group: 20000,
    tests: [
      { name: 'NTT', t: 0.5, t_welch_median: 0.4, control_max: 0.6, effect_ns: 10, noise_floor_ns: 1500, status: 'ok' },
    ],
  };
  const armOpts = { threshold: 4.5, allow: [], timerGranularityNs: 1 };
  const applied = applyResolvedVerdict(classify(data, armOpts), data, armOpts);
  report(
    'NTT floor 1500 ns above its 1000 ns delta_min is insufficient-resolution',
    applied.exitCode === 3 && applied.rows[0].resolved === false && applied.rows[0].reasonCode === 'insufficient-resolution',
    `exit=${applied.exitCode} resolved=${applied.rows[0].resolved} code=${applied.rows[0].reasonCode}`,
  );
}
{
  // Both statistics breach below delta_min: clean control earns PASS (C1), a
  // crossed control does not (#1050: resolved needs control |t| < 4.5).
  const row = (control) => ({
    name: 'ctAdd+ctSub',
    t: 30,
    t_welch_median: 28,
    control_max: control,
    effect_ns: 1,
    noise_floor_ns: 0.05,
    status: 'fail',
  });
  const armOpts = { threshold: 4.5, allow: [], timerGranularityNs: 1 };
  const clean = { runs: 5, samples_per_group: 20000, tests: [row(0.5)] };
  const a1 = applyResolvedVerdict(classify(clean, armOpts), clean, armOpts);
  const crossed = { runs: 5, samples_per_group: 20000, tests: [row(5.1)] };
  const a2 = applyResolvedVerdict(classify(crossed, armOpts), crossed, armOpts);
  report(
    'both breach below delta_min: clean control PASS, crossed control INCONCLUSIVE control-crossing',
    a1.exitCode === 0 &&
      a1.rows[0].resolved === true &&
      a1.rows[0].resolvedVerdict === 'PASS' &&
      a2.exitCode === 3 &&
      a2.rows[0].resolved === false &&
      a2.rows[0].reasonCode === 'control-crossing',
    `clean=${a1.exitCode}/${a1.rows[0].resolvedVerdict} crossed=${a2.exitCode}/${a2.rows[0].reasonCode}`,
  );
}
{
  // The gate JSON carries the arm policy fields acceptance reads.
  const out = path.join(TMP, 'arm-fields.json');
  const reportData = {
    runs: 3,
    samples_per_group: 20000,
    tests: [
      {
        name: 'NTT',
        t: 1,
        t_welch_median: 1,
        control_max: 0.5,
        effect_ns: 0.1,
        noise_floor_ns: 0.01,
        samples: 20000,
        runs: [
          {
            delta_mean_ns: 0.1,
            diag: { a: { sd_ns: 0.01, n: 20000 }, ap: { sd_ns: 0.01, n: 20000 } },
          },
        ],
      },
    ],
  };
  const code = main([`--json-out=${out}`], {
    runHarness: () => ({ ok: true, report: reportData }),
    timerGranularityNs: 1,
  });
  let json = null;
  try {
    json = JSON.parse(fs.readFileSync(out, 'utf8'));
  } catch {
    json = null;
  }
  const row = json && json.tests && json.tests[0];
  report(
    'gate JSON carries arm_policy, timer_granularity_ns, commit and per-arm fields',
    code === 0 &&
      json !== null &&
      json.arm_policy === armPolicy.SCHEMA &&
      json.timer_granularity_ns === 1 &&
      'commit' in json &&
      row !== undefined &&
      row.arm === 'NTT' &&
      row.k === 1 &&
      row.batch === null &&
      row.delta_min_declared_ns === 1000 &&
      row.delta_min_per_op_ns === 1000 &&
      row.single_op_equivalent_ns === 1000 &&
      row.delta_min_ns === 1000 &&
      row.effect_per_op_ns === 0.1 &&
      row.resolved_verdict === 'PASS' &&
      row.noisy_control === false,
    `exit=${code} arm_policy=${json && json.arm_policy} row=${JSON.stringify(row && { arm: row.arm, k: row.k, dmin: row.delta_min_ns })}`,
  );
}
{
  const script = path.join(ROOT, 'scripts', 'tvla-four-arm-acceptance.cjs');
  const r = spawnSync(process.execPath, [script, '--self-test'], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
  report(
    'four-arm acceptance self-test passes (positive + 13 negative controls)',
    r.status === 0 && /ACCEPTANCE SELF-TEST: \d+\/\d+ -> OK/.test((r.stdout || '') + (r.stderr || '')),
    `exit=${r.status}`,
  );
  const bad = path.join(TMP, 'acceptance-old-report.json');
  fs.writeFileSync(bad, JSON.stringify({ schema: 'tvla-live-gate/v2', tests: [{ name: 'NTT' }] }));
  const r4 = spawnSync(process.execPath, [script, bad], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
  const out4 = (r4.stdout || '') + (r4.stderr || '');
  report(
    'acceptance rejects an old/incomplete report with exit 4 and no verdict',
    r4.status === 4 && /NO CONCLUSION PRODUCED/.test(out4) && !/VERDICT:/.test(out4),
    `exit=${r4.status}`,
  );
  const r2 = spawnSync(process.execPath, [script], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
  report('acceptance with no report files is a usage error (exit 2)', r2.status === 2, `exit=${r2.status}`);
}
{
  const script = path.join(ROOT, 'scripts', 'tvla-arm-calibration.cjs');
  const r = spawnSync(process.execPath, [script, '--self-test'], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
  report(
    'arm calibration self-test passes (SE derivation + shape negatives)',
    r.status === 0 && /CALIBRATION SELF-TEST: \d+\/\d+ -> OK/.test((r.stdout || '') + (r.stderr || '')),
    `exit=${r.status}`,
  );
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
  // #970: the summary step re-reads the same report as the live gate, so it has
  // to carry the same INCONCLUSIVE policy. Without this argument it exits 1 on
  // an unmeasured run and turns the advisory verdict back into a red nightly
  // (run 50621812903, attempt 2).
  report(
    'summary step passes --inconclusive=warn',
    /- name: TVLA summary check[\s\S]{0,600}?--inconclusive=warn/.test(wf),
    'expected --inconclusive=warn inside the TVLA summary check step',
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

// #960 candidate 4 follow-up: classifyRuns carries reason_code for its two
// INCONCLUSIVE causes, and the live gate emits one countable token.
{
  const conflict = classifyRuns({ tValues: [9, 9, 9], welchValues: [0.1, 0.1, 0.1], controlValues: [0.2], threshold: 4.5 });
  report(
    'classifyRuns names estimator-conflict as reason_code',
    conflict.status === 'inconclusive' && conflict.reason_code === 'estimator-conflict',
    `status=${conflict.status} code=${conflict.reason_code}`,
  );
  const control = classifyRuns({ tValues: [1, 1, 1], welchValues: [1, 1, 1], controlValues: [5.1], threshold: 4.5 });
  report(
    'classifyRuns names control-crossing as reason_code',
    control.status === 'inconclusive' && control.reason_code === 'control-crossing',
    `status=${control.status} code=${control.reason_code}`,
  );
  const pass = classifyRuns({ tValues: [1, 1, 1], welchValues: [1, 1, 1], controlValues: [0.2], threshold: 4.5 });
  report('classifyRuns leaves reason_code null on a decided run', pass.status === 'pass' && pass.reason_code === null, `status=${pass.status} code=${pass.reason_code}`);
}
{
  const logs = [];
  const origLog = console.log;
  const origErr = console.error;
  let code;
  try {
    console.log = (...a) => logs.push(a.join(' '));
    console.error = (...a) => logs.push(a.join(' '));
    const report = {
      runs: 5,
      samples_per_group: 20000,
      tests: [
        {
          name: 'noise-only',
          t: 1,
          t_welch_median: 1,
          control_max: 5.1,
          effect_ns: 0.5,
          noise_floor_ns: 0.05,
          status: 'inconclusive',
          runs: [{ diag: { control_diffs: { n: 100, sd_ns: 0.01 } } }],
        },
      ],
    };
    code = main([], { runHarness: () => ({ ok: true, report }) });
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
  report(
    'gate emits a countable tvla-reason token and keeps exit 3',
    code === 3 && logs.some((l) => l === '[TVLA] tvla-reason=control-crossing'),
    `exit=${code} token=${logs.find((l) => l.includes('tvla-reason')) || '<none>'}`,
  );
  report(
    'gate prints reason= on the advisory row',
    logs.some((l) => /noise-only: reason=control-crossing/.test(l)),
    logs.find((l) => l.includes('noise-only:') && l.includes('reason=')) || '<none>',
  );
}

// #970 D-02: INCONCLUSIVE is an advisory verdict - not a pass and not a code
// failure. The gate says so in a greppable line and keeps exit 3; only the
// nightly maps that one code to job success.
{
  const { formatInconclusive, EXIT } = require('./tvla-live-gate.cjs');
  const text = formatInconclusive(
    [{ name: 'modMul (Barrett)', status: 'inconclusive', controlMax: 5.1 }],
    4.5,
  ).join('\n');
  report(
    'gate prints a greppable INCONCLUSIVE advisory line',
    /TVLA: INCONCLUSIVE \(advisory\)/.test(text),
    text.split('\n')[1] || '',
  );
  report(
    'INCONCLUSIVE keeps its own exit code (3) instead of borrowing 0 or 1',
    EXIT.INCONCLUSIVE === 3 && EXIT.PASS === 0 && EXIT.LEAK === 1,
    `pass=${EXIT.PASS} leak=${EXIT.LEAK} inconclusive=${EXIT.INCONCLUSIVE}`,
  );
  report(
    'advisory wording never reports the run as passed',
    !/INCONCLUSIVE[^\n]*\bpassed\b/i.test(text),
    'INCONCLUSIVE must read as unresolved',
  );
}

{
  const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'nightly-phase2.yml'), 'utf8');
  report(
    'nightly maps exit 3 to job success (advisory)',
    /if \[ "\$rc" -eq 3 \]; then exit 0; fi/.test(wf),
    'expected the rc=3 -> exit 0 mapping',
  );
  report(
    'nightly still exits with the gate code for leak and runner-environment',
    /exit "\$rc"/.test(wf),
    'expected a trailing exit "$rc"',
  );
  report(
    'nightly records the advisory verdict in the step summary',
    /TVLA: INCONCLUSIVE \(advisory\)[^\n]*>> "\$GITHUB_STEP_SUMMARY"/.test(wf),
    'expected the step summary append',
  );
}

// #960 candidate 4: the run-level noise label is a label, never a verdict.
report(
  'noise label is clean when every control is quiet',
  noiseLabelFor([{ noisyControl: false, noiseState: 'clean' }, { noisyControl: false, noiseState: 'clean' }]) === 'clean',
  'expected clean',
);
report(
  'noise label is control-noisy when any arm crossed',
  noiseLabelFor([{ noisyControl: false, noiseState: 'clean' }, { noisyControl: true, noiseState: 'control-noisy' }]) ===
    'control-noisy',
  'expected control-noisy',
);
report(
  'noise label does not call a failed shape clean',
  noiseLabelFor([{ noisyControl: false, noiseState: 'unknown' }]) === 'unknown',
  'expected unknown',
);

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
