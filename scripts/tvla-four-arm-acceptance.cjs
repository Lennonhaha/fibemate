// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * #1050 four-arm acceptance check.
 *
 * The issue's "what would count as fixed": every arm's noise floor below its
 * delta_min at 20000 samples/group, control |t| < 4.5, across at least 5
 * consecutive runs on at least 3 different commits. That bar is judged per arm
 * (tvla-arm-policy/v1), with two additions from the round-41 draft:
 *
 *   - a calibration record (tvla-arm-calibration/v1) must exist for the arm and
 *     must match the measurement implementation being judged
 *     (measurement_impl_sha256 === implFingerprint of this checkout). A record
 *     taken before the last change to a measurement file is stale and does not
 *     count.
 *   - each report row must show the declared arm policy: same k, same batch,
 *     the delta_min that follows from the report's own timer_granularity_ns,
 *     samples_per_group >= n_run.
 *
 * A "run" is one tvla-live-gate report (one workflow invocation). Reports are
 * sorted by generated_at; a report whose arm row is missing, failed or
 * inconclusive breaks that arm's streak. Local reports carry commit=null and
 * are shape-rejected: a run without a commit cannot contribute to the
 * "3 different commits" half of the bar.
 *
 * Usage:
 *   node scripts/tvla-four-arm-acceptance.cjs [--self-test] [--json-out=<path>]
 *        [--calibration=<record.json>]... <report.json>...
 *
 * Exit codes: 0 every declared arm accepted / 1 at least one arm rejected /
 *             2 usage error / 4 shape failure (NO CONCLUSION PRODUCED).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const armPolicy = require('./lib/tvla-arm-policy.cjs');

const SCHEMA = 'tvla-four-arm-acceptance/v1';
const REPORT_SCHEMA = 'tvla-live-gate/v2';
const CALIBRATION_SCHEMA = 'tvla-arm-calibration/v1';
const MIN_CONSECUTIVE_RUNS = 5;
const MIN_DISTINCT_COMMITS = 3;
const ROOT = path.resolve(__dirname, '..');

function isFinitePositive(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isParseableDate(v) {
  return typeof v === 'string' && v.length > 0 && Number.isFinite(Date.parse(v));
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/** Every reason a gate report cannot be used at all. Empty array = usable. */
function validateReport(report, label) {
  const problems = [];
  const at = (s) => `${label || 'report'}: ${s}`;
  if (report === null || typeof report !== 'object' || Array.isArray(report)) {
    problems.push(at('not an object'));
    return problems;
  }
  if (report.schema !== REPORT_SCHEMA) {
    problems.push(at(`schema is ${JSON.stringify(report.schema)}, expected ${REPORT_SCHEMA}`));
  }
  if (!isParseableDate(report.generated_at)) {
    problems.push(at('generated_at missing or unparseable'));
  }
  if (!isNonEmptyString(report.commit)) {
    problems.push(at('commit missing or null (a local report is not an admissible run)'));
  }
  if (!isFinitePositive(report.samples_per_group)) {
    problems.push(at('samples_per_group missing or not > 0'));
  }
  if (!isFinitePositive(report.runs)) problems.push(at('runs missing or not > 0'));
  if (!isFinitePositive(report.timer_granularity_ns)) {
    problems.push(at('timer_granularity_ns missing or not > 0'));
  }
  if (report.arm_policy !== armPolicy.SCHEMA) {
    problems.push(at(`arm_policy is ${JSON.stringify(report.arm_policy)}, expected ${armPolicy.SCHEMA}`));
  }
  if (!Array.isArray(report.tests) || report.tests.length === 0) {
    problems.push(at('tests missing or empty'));
    return problems;
  }
  report.tests.forEach((row, i) => {
    const r = at(`tests[${i}]`);
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      problems.push(`${r} not an object`);
      return;
    }
    if (typeof row.name !== 'string' || row.name.length === 0) problems.push(`${r}.name missing`);
    if (!('resolved' in row)) problems.push(`${r}.resolved missing`);
    else if (row.resolved !== null && typeof row.resolved !== 'boolean') {
      problems.push(`${r}.resolved is not boolean|null`);
    }
    if (typeof row.resolved_verdict !== 'string') problems.push(`${r}.resolved_verdict missing`);
    if (typeof row.noisy_control !== 'boolean') problems.push(`${r}.noisy_control missing`);
    if (!('delta_min_ns' in row)) problems.push(`${r}.delta_min_ns missing`);
    if (!('arm' in row)) problems.push(`${r}.arm missing`);
    if (!('k' in row)) problems.push(`${r}.k missing`);
    if (!('batch' in row)) problems.push(`${r}.batch missing`);
  });
  return problems;
}

/** Chronological, ties keep argv order (Array.prototype.sort is stable). */
function sortReports(reports) {
  return reports
    .map((rep, i) => ({ rep, i }))
    .sort((x, y) => Date.parse(x.rep.generated_at) - Date.parse(y.rep.generated_at) || x.i - y.i)
    .map((x) => x.rep);
}

/** One report's judgement for one arm: pass, fail (with the first cause) or missing. */
function outcomeFor(report, arm) {
  const policy = armPolicy.armFor(arm);
  const base = { commit: report.commit, at: report.generated_at };
  const row = report.tests.find((t) => t && t.name === arm);
  if (!row) return { ...base, status: 'missing', reason: 'arm row missing from report' };
  const expected = armPolicy.deltaMinNs(arm, report.timer_granularity_ns);
  const fail = (reason) => ({
    ...base,
    status: 'fail',
    reason,
    resolved_verdict: row.resolved_verdict,
  });
  if (report.samples_per_group < policy.n_run) {
    return fail(`samples_per_group ${report.samples_per_group} < n_run ${policy.n_run}`);
  }
  if (row.arm !== arm) return fail(`row.arm is ${JSON.stringify(row.arm)}, expected ${arm}`);
  if (row.k !== policy.k) return fail(`row.k is ${JSON.stringify(row.k)}, expected ${policy.k}`);
  if (row.batch !== policy.k) {
    return fail(`row.batch is ${JSON.stringify(row.batch)}, expected ${policy.k}`);
  }
  if (row.delta_min_ns !== expected) {
    return fail(
      `row.delta_min_ns is ${JSON.stringify(row.delta_min_ns)}, expected ${expected} for timer_granularity ${report.timer_granularity_ns} ns`,
    );
  }
  if (row.noisy_control === true) return fail('control group crossed 4.5 (noisy_control=true)');
  if (row.resolved !== true) {
    return fail(`resolved is ${JSON.stringify(row.resolved)} (verdict ${row.resolved_verdict})`);
  }
  if (row.resolved_verdict !== 'PASS') {
    return fail(`resolved_verdict is ${JSON.stringify(row.resolved_verdict)}, expected PASS`);
  }
  return { ...base, status: 'pass', resolved_verdict: row.resolved_verdict };
}

/** All maximal consecutive pass streaks for one arm's outcome list. */
function streaksOf(runs) {
  const streaks = [];
  let cur = null;
  runs.forEach((r, i) => {
    if (r.status === 'pass') {
      if (!cur) cur = { start: i, end: i, length: 0, commits: new Set() };
      cur.end = i;
      cur.length += 1;
      cur.commits.add(r.commit);
    } else if (cur) {
      streaks.push(cur);
      cur = null;
    }
  });
  if (cur) streaks.push(cur);
  const listed = streaks.map((s) => ({
    start: s.start,
    end: s.end,
    length: s.length,
    distinctCommits: s.commits.size,
  }));
  const qualifying = listed.filter(
    (s) => s.length >= MIN_CONSECUTIVE_RUNS && s.distinctCommits >= MIN_DISTINCT_COMMITS,
  );
  const best = qualifying.length
    ? qualifying.reduce((a, b) => (b.length > a.length ? b : a))
    : listed.length
      ? listed.reduce((a, b) => (b.length > a.length ? b : a))
      : { start: -1, end: -1, length: 0, distinctCommits: 0 };
  return {
    streaks: listed,
    qualifying: qualifying.length > 0,
    bestLength: best.length,
    bestDistinctCommits: best.distinctCommits,
    bestStart: best.start,
    bestEnd: best.end,
  };
}

/** Every reason one calibration record is not valid for one arm. */
function calibrationProblemsForArm(arm, record, implHash) {
  const policy = armPolicy.armFor(arm);
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    return ['record is not an object'];
  }
  const problems = [];
  if (record.schema !== CALIBRATION_SCHEMA) {
    problems.push(`schema is ${JSON.stringify(record.schema)}, expected ${CALIBRATION_SCHEMA}`);
  }
  if (!isParseableDate(record.generated_at)) problems.push('generated_at missing or unparseable');
  if (!isNonEmptyString(record.commit)) problems.push('commit missing');
  if (record.runner === null || typeof record.runner !== 'object' || Array.isArray(record.runner)) {
    problems.push('runner missing');
  } else if (!Object.values(record.runner).some(isNonEmptyString)) {
    problems.push('runner has no identifying field');
  }
  if (!isFinitePositive(record.timer_granularity_ns)) {
    problems.push('timer_granularity_ns missing or not > 0');
  }
  if (record.measurement_impl_sha256 !== implHash) problems.push('stale-calibration');
  const a = record.arms && typeof record.arms === 'object' ? record.arms[arm] : null;
  if (!a || typeof a !== 'object') {
    problems.push(`arms[${JSON.stringify(arm)}] missing`);
  } else {
    if (!isFinitePositive(a.se_cal_ns)) problems.push('se_cal_ns missing or not > 0');
    if (a.n_cal !== policy.n_cal) {
      problems.push(`n_cal is ${JSON.stringify(a.n_cal)}, expected ${policy.n_cal}`);
    }
  }
  return problems;
}

/**
 * Newest valid calibration record wins; when none is valid the newest record's
 * problems explain why. Records are {rec, label} pairs.
 */
function calibrationFor(arm, calibrations, implHash) {
  if (!Array.isArray(calibrations) || calibrations.length === 0) {
    return { valid: false, reason: 'no-calibration', problems: ['no calibration record supplied'] };
  }
  const sorted = [...calibrations].sort((x, y) => {
    const dx = isParseableDate(x.rec && x.rec.generated_at) ? Date.parse(x.rec.generated_at) : -1;
    const dy = isParseableDate(y.rec && y.rec.generated_at) ? Date.parse(y.rec.generated_at) : -1;
    return dy - dx;
  });
  let newestProblems = null;
  for (const entry of sorted) {
    const problems = calibrationProblemsForArm(arm, entry.rec, implHash);
    if (problems.length === 0) {
      return {
        valid: true,
        reason: null,
        label: entry.label,
        generated_at: entry.rec.generated_at,
        commit: entry.rec.commit,
        se_cal_ns: entry.rec.arms[arm].se_cal_ns,
      };
    }
    if (!newestProblems) newestProblems = { label: entry.label, problems };
  }
  const reason = newestProblems.problems.includes('stale-calibration')
    ? 'stale-calibration'
    : `invalid-calibration: ${newestProblems.problems[0]}`;
  return { valid: false, reason, label: newestProblems.label, problems: newestProblems.problems };
}

/** Pure: reports are assumed shape-valid (validateReport passed). */
function evaluateReports(reports, opts = {}) {
  const implHash = opts.implHash;
  const calibrations = Array.isArray(opts.calibrations) ? opts.calibrations : [];
  const sorted = sortReports(reports);
  const arms = {};
  for (const arm of armPolicy.armNames()) {
    const runs = sorted.map((rep) => outcomeFor(rep, arm));
    const st = streaksOf(runs);
    const cal = calibrationFor(arm, calibrations, implHash);
    const reasons = [];
    if (!st.qualifying) {
      reasons.push(
        `no passing streak of >= ${MIN_CONSECUTIVE_RUNS} consecutive runs across >= ${MIN_DISTINCT_COMMITS} distinct commits (best streak: ${st.bestLength} runs, ${st.bestDistinctCommits} distinct commits)`,
      );
    }
    if (!cal.valid) reasons.push(cal.reason);
    arms[arm] = {
      arm,
      accepted: st.qualifying && cal.valid,
      best_streak: st.bestLength,
      best_streak_distinct_commits: st.bestDistinctCommits,
      best_streak_start: st.bestStart,
      best_streak_end: st.bestEnd,
      streaks: st.streaks,
      qualifying: st.qualifying,
      calibration: cal,
      runs,
      reasons,
    };
  }
  const ok = Object.keys(arms).every((a) => arms[a].accepted);
  return { ok, arms, reports: sorted };
}

// ------------------------------------------------------------------ self-test

function selfTest() {
  const implHash = armPolicy.implFingerprint(ROOT);
  let checks = 0;
  let failed = 0;
  const check = (name, ok, detail) => {
    checks += 1;
    if (!ok) failed += 1;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  };
  const mkReport = (i, commit, overrides = {}, tg = 1) => {
    const tests = armPolicy.armNames().map((name) => {
      const p = armPolicy.armFor(name);
      const o = overrides[name] || {};
      return {
        name,
        arm: name,
        k: p.k,
        batch: p.k,
        delta_min_declared_ns: p.delta_min_declared_ns,
        delta_min_per_op_ns: p.delta_min_per_op_ns,
        single_op_equivalent_ns: p.delta_min_declared_ns / p.k,
        delta_min_ns: armPolicy.deltaMinNs(name, tg),
        effect_ns: 0.05,
        noise_floor_ns: 0.05,
        t: 0.1,
        t_welch_median: 0.1,
        resolved: true,
        resolved_verdict: 'PASS',
        noisy_control: false,
        status: 'ok',
        samples: 20000,
        ...o,
      };
    });
    return {
      schema: 'tvla-live-gate/v2',
      generated_at: new Date(Date.UTC(2026, 11, 31, 0, i)).toISOString(),
      commit,
      arm_policy: armPolicy.SCHEMA,
      timer_granularity_ns: tg,
      delta_min_ns: 25,
      samples_per_group: 20000,
      runs: 5,
      tests,
    };
  };
  const mkCalibration = (over = {}) => {
    const arms = {};
    for (const name of armPolicy.armNames()) {
      const p = armPolicy.armFor(name);
      arms[name] = {
        n_cal: p.n_cal,
        n_run: p.n_run,
        se_cal_ns: 12.5,
        control_t_max: 1.2,
        delta_min_ns: armPolicy.deltaMinNs(name, 1),
        delta_min_declared_ns: p.delta_min_declared_ns,
        delta_min_per_op_ns: p.delta_min_per_op_ns,
        k: p.k,
      };
    }
    return {
      schema: 'tvla-arm-calibration/v1',
      generated_at: '2026-12-31T00:10:00.000Z',
      commit: 'c0ffee01',
      runner: { name: 'ubuntu-latest', os: 'Linux', arch: 'X64' },
      platform: 'linux',
      node: 'v22.0.0',
      timer_granularity_ns: 1,
      n_cal: 1200,
      measurement_impl_sha256: implHash,
      arms,
      ...over,
    };
  };
  const cal = (rec) => [{ rec, label: 'selftest-calibration.json' }];
  const evalWith = (reports, calibration) =>
    evaluateReports(reports, { implHash, calibrations: calibration });

  console.log('TVLA four-arm acceptance self-test');

  // 1. positive: 5 reports on 3 distinct commits (a,b,c,c,d), fresh calibration.
  {
    const reps = ['a1', 'b1', 'c1', 'c2', 'd1'].map((c, i) => mkReport(i + 1, c));
    const r = evalWith(reps, cal(mkCalibration()));
    check(
      'positive: 5 runs / 3 commits / valid calibration accepted',
      r.ok && Object.values(r.arms).every((a) => a.accepted && a.best_streak === 5),
      r.ok ? 'all four arms accepted' : JSON.stringify(Object.values(r.arms).map((a) => a.reasons)),
    );
  }

  // 2. four runs are not five.
  {
    const reps = ['a1', 'b1', 'c1', 'd1'].map((c, i) => mkReport(i + 1, c));
    const r = evalWith(reps, cal(mkCalibration()));
    check(
      'negative: 4 consecutive runs rejected',
      !r.ok && Object.values(r.arms).every((a) => !a.accepted && a.best_streak === 4),
    );
  }

  // 3. five runs on only two distinct commits.
  {
    const reps = ['a', 'a', 'b', 'b', 'b'].map((c, i) => mkReport(i + 1, c));
    const r = evalWith(reps, cal(mkCalibration()));
    const a = r.arms.NTT;
    check(
      'negative: 5 runs across 2 commits rejected',
      !r.ok && !a.accepted && a.best_streak === 5 && a.best_streak_distinct_commits === 2,
      `streak=${a.best_streak} distinct=${a.best_streak_distinct_commits}`,
    );
  }

  // 4. a failing run in the middle splits the streak (2 + 3 < 5).
  {
    const bad = { resolved: false, resolved_verdict: 'INCONCLUSIVE' };
    const reps = [1, 2, 3, 4, 5, 6].map((i) =>
      mkReport(i, `c${i}`, i === 3 ? { NTT: bad } : {}),
    );
    const r = evalWith(reps, cal(mkCalibration()));
    const ntt = r.arms.NTT;
    const others = armPolicy.armNames().filter((n) => n !== 'NTT');
    check(
      'negative: mid-streak failure splits 6 runs into 2 + 3',
      !ntt.accepted && ntt.best_streak === 3 && others.every((n) => r.arms[n].accepted),
      `NTT best=${ntt.best_streak} others accepted=${others.every((n) => r.arms[n].accepted)}`,
    );
  }

  // 5. a noisy control breaks the streak even though the row says PASS.
  {
    const noisy = { noisy_control: true, resolved: false, resolved_verdict: 'INCONCLUSIVE' };
    const reps = [1, 2, 3, 4, 5].map((i) =>
      mkReport(i, `c${i}`, i === 2 ? { 'ctAdd+ctSub': noisy } : {}),
    );
    const r = evalWith(reps, cal(mkCalibration()));
    const a = r.arms['ctAdd+ctSub'];
    check(
      'negative: noisy control breaks the streak',
      !r.ok && !a.accepted && a.best_streak === 3 && a.runs[1].status === 'fail',
      `best=${a.best_streak} reason=${a.runs[1].reason}`,
    );
  }

  // 6. shape: report without a commit is inadmissible.
  {
    const rep = mkReport(1, null);
    const problems = validateReport(rep, 'no-commit.json');
    check(
      'negative: report with commit=null is a shape failure',
      problems.some((p) => p.includes('commit missing')),
      problems[0],
    );
  }

  // 7. shape: a pre-#1050 report (no arm_policy/timer fields) is inadmissible.
  {
    const rep = mkReport(1, 'a1');
    delete rep.arm_policy;
    delete rep.timer_granularity_ns;
    for (const row of rep.tests) {
      delete row.arm;
      delete row.k;
      delete row.batch;
    }
    const problems = validateReport(rep, 'old-report.json');
    check(
      'negative: old-shape report is a shape failure',
      problems.length >= 6 && problems.some((p) => p.includes('arm_policy')),
      `${problems.length} problems`,
    );
  }

  // 8. stale calibration (impl changed after the calibration was taken).
  {
    const reps = ['a1', 'b1', 'c1', 'd1', 'e1'].map((c, i) => mkReport(i + 1, c));
    const r = evalWith(reps, cal(mkCalibration({ measurement_impl_sha256: 'deadbeef' })));
    check(
      'negative: stale calibration rejected',
      !r.ok && Object.values(r.arms).every((a) => a.calibration.reason === 'stale-calibration'),
    );
  }

  // 9. no calibration supplied.
  {
    const reps = ['a1', 'b1', 'c1', 'd1', 'e1'].map((c, i) => mkReport(i + 1, c));
    const r = evalWith(reps, []);
    check(
      'negative: missing calibration rejected',
      !r.ok &&
        Object.values(r.arms).every(
          (a) => a.calibration.reason === 'no-calibration' && a.reasons.includes('no-calibration'),
        ),
    );
  }

  // 10. an arm judged with someone else's delta_min fails the row.
  {
    const reps = ['a1', 'b1', 'c1', 'd1', 'e1'].map((c, i) => mkReport(i + 1, c));
    for (const row of reps[0].tests) if (row.name === 'NTT') row.delta_min_ns = 25;
    const r = evalWith(reps, cal(mkCalibration()));
    const ntt = r.arms.NTT;
    check(
      'negative: NTT row with delta_min 25 is rejected',
      !r.ok && !ntt.accepted && ntt.runs[0].status === 'fail',
      ntt.runs[0].reason,
    );
  }

  // 11. a report below n_run does not count.
  {
    const reps = ['a1', 'b1', 'c1', 'd1', 'e1'].map((c, i) => mkReport(i + 1, c));
    reps[2].samples_per_group = 10000;
    const r = evalWith(reps, cal(mkCalibration()));
    const inv = r.arms.invNTT;
    check(
      'negative: samples_per_group below n_run fails',
      !r.ok && !inv.accepted && /samples_per_group 10000 < n_run 20000/.test(inv.runs[2].reason || ''),
      inv.runs[2].reason,
    );
  }

  // 12. timer granularity 100 ns lifts ctAdd+ctSub delta_min from 25 to 200.
  {
    const reps = ['a1', 'b1', 'c1', 'd1', 'e1'].map((c, i) => mkReport(i + 1, c, {}, 100));
    const r = evalWith(reps, cal(mkCalibration()));
    const ct = r.arms['ctAdd+ctSub'];
    check(
      'granularity 100 ns: ctAdd+ctSub delta_min 200 accepted',
      r.ok && ct.accepted && reps[0].tests.find((t) => t.name === 'ctAdd+ctSub').delta_min_ns === 200,
    );
    const tampered = reps.map((rep) => ({ ...rep }));
    for (const row of tampered[0].tests) if (row.name === 'ctAdd+ctSub') row.delta_min_ns = 25;
    const r2 = evalWith(tampered, cal(mkCalibration()));
    check(
      'granularity 100 ns: a 25 ns ctAdd+ctSub row is rejected',
      !r2.ok && !r2.arms['ctAdd+ctSub'].accepted && r2.arms['ctAdd+ctSub'].runs[0].status === 'fail',
      r2.arms['ctAdd+ctSub'].runs[0].reason,
    );
  }

  // 13. an arm row with resolved=null is usable shape but a non-pass run.
  {
    const reps = ['a1', 'b1', 'c1', 'd1', 'e1'].map((c, i) => mkReport(i + 1, c));
    reps[0].tests = reps[0].tests.filter((t) => t.name !== 'modMul (Barrett)');
    const r = evalWith(reps, cal(mkCalibration()));
    const mm = r.arms['modMul (Barrett)'];
    check(
      'negative: missing arm row breaks that arm only',
      !mm.accepted && mm.runs[0].status === 'missing' && r.arms.NTT.accepted,
      mm.runs[0].reason,
    );
  }

  console.log(`ACCEPTANCE SELF-TEST: ${checks - failed}/${checks} -> ${failed ? 'FAIL' : 'OK'}`);
  return failed ? 1 : 0;
}

// ------------------------------------------------------------------ main

function parseArgs(argv) {
  const opts = { reports: [], calibrations: [], jsonOut: null, selfTest: false, help: false };
  for (const a of argv) {
    if (a === '--self-test') opts.selfTest = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a.startsWith('--calibration=')) opts.calibrations.push(a.slice('--calibration='.length));
    else if (a.startsWith('--json-out=')) opts.jsonOut = a.slice('--json-out='.length);
    else if (a.startsWith('--')) return { error: `unknown option ${a}` };
    else opts.reports.push(a);
  }
  if (opts.selfTest || opts.help) return opts;
  if (opts.reports.length === 0) return { error: 'no report files given' };
  for (const p of [...opts.reports, ...opts.calibrations]) {
    if (!p || !p.trim()) return { error: 'empty path' };
  }
  return opts;
}

function readJson(file) {
  const text = fs.readFileSync(file, 'utf8');
  return JSON.parse(text);
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.error) {
    console.error(`usage: node scripts/tvla-four-arm-acceptance.cjs [--self-test] [--json-out=<path>] [--calibration=<record.json>]... <report.json>...`);
    console.error(opts.error);
    return 2;
  }
  if (opts.help) {
    console.log(
      'usage: node scripts/tvla-four-arm-acceptance.cjs [--self-test] [--json-out=<path>] [--calibration=<record.json>]... <report.json>...',
    );
    return 0;
  }
  if (opts.selfTest) return selfTest();

  const problems = [];
  const reports = [];
  for (const file of opts.reports) {
    try {
      const rep = readJson(file);
      const p = validateReport(rep, file);
      if (p.length) problems.push(...p);
      else reports.push(rep);
    } catch (e) {
      problems.push(`${file}: ${e.message}`);
    }
  }
  const calibrations = [];
  for (const file of opts.calibrations) {
    try {
      calibrations.push({ rec: readJson(file), label: file });
    } catch (e) {
      problems.push(`${file}: ${e.message}`);
    }
  }
  if (problems.length) {
    console.error('TVLA four-arm acceptance (#1050)');
    console.error('  SHAPE CHECK: FAIL');
    for (const p of problems) console.error(`    - ${p}`);
    console.error('NO CONCLUSION PRODUCED');
    return 4;
  }

  const implHash = armPolicy.implFingerprint(ROOT);
  const result = evaluateReports(reports, { implHash, calibrations });
  const sorted = result.reports;
  const pad = Math.max(...armPolicy.armNames().map((n) => n.length), 10) + 2;

  console.log('TVLA four-arm acceptance (#1050)');
  console.log(`  reports: ${sorted.length}   calibration records: ${calibrations.length}`);
  console.log(`  impl sha256: ${implHash}`);
  console.log(
    `  requirement: >= ${MIN_CONSECUTIVE_RUNS} consecutive passing runs per arm across >= ${MIN_DISTINCT_COMMITS} distinct commits, valid calibration for the impl above`,
  );
  console.log(`  SHAPE CHECK: OK reports=${sorted.length}`);
  for (const rep of sorted) {
    console.log(`    ${rep.generated_at}  ${rep.commit}  tg=${rep.timer_granularity_ns}ns  n=${rep.samples_per_group}`);
  }
  console.log('');
  console.log(
    `  ${'arm'.padEnd(pad)} verdict  streak  commits  calibration  reason`,
  );
  for (const arm of armPolicy.armNames()) {
    const a = result.arms[arm];
    const calText = a.calibration.valid
      ? `valid (se_cal=${a.calibration.se_cal_ns}ns)`
      : a.calibration.reason;
    console.log(
      `  ${arm.padEnd(pad)} ${(a.accepted ? 'ACCEPT' : 'REJECT').padEnd(7)}  ${String(a.best_streak).padStart(6)}  ${String(a.best_streak_distinct_commits).padStart(7)}  ${calText.padEnd(22)} ${a.reasons.join('; ')}`,
    );
  }
  for (const arm of armPolicy.armNames()) {
    const a = result.arms[arm];
    if (a.accepted) continue;
    a.runs.forEach((r, i) => {
      if (r.status !== 'pass') {
        console.log(`  ${arm} run ${i + 1} (${r.at}, ${r.commit}): ${r.status} — ${r.reason}`);
      }
    });
  }
  console.log('');
  console.log(`VERDICT: ${result.ok ? 'ALL FOUR ARMS ACCEPTED' : 'NOT ACCEPTED'}`);

  if (opts.jsonOut) {
    const payload = {
      schema: SCHEMA,
      generated_at: new Date().toISOString(),
      impl_sha256: implHash,
      requirement: {
        min_consecutive_runs: MIN_CONSECUTIVE_RUNS,
        min_distinct_commits: MIN_DISTINCT_COMMITS,
      },
      reports: sorted.map((r) => ({ generated_at: r.generated_at, commit: r.commit })),
      ok: result.ok,
      arms: result.arms,
    };
    fs.writeFileSync(opts.jsonOut, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  }
  return result.ok ? 0 : 1;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = {
  SCHEMA,
  REPORT_SCHEMA,
  CALIBRATION_SCHEMA,
  MIN_CONSECUTIVE_RUNS,
  MIN_DISTINCT_COMMITS,
  validateReport,
  sortReports,
  outcomeFor,
  streaksOf,
  calibrationProblemsForArm,
  calibrationFor,
  evaluateReports,
  selfTest,
  main,
};
