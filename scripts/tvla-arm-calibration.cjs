// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * #1050 per-arm calibration record.
 *
 * The round-41 draft (§3.2) keeps calibration and judging sample counts apart
 * and requires a record per run: runner, commit, time, timer granularity, the
 * control-group standard error at n_cal, and n_cal itself. This script produces
 * that record (schema tvla-arm-calibration/v1) from a raw tvla-timing/v2
 * harness report — spawned here at n_cal (default 1200), or read from
 * --harness-report.
 *
 *   se_cal_ns            max over harness runs of the control-group SE:
 *                        paired      diag.control_diffs.sd_ns / sqrt(n)
 *                        interleaved sqrt(diag.a.sd_ns^2/n_a + diag.ap.sd_ns^2/n_ap)
 *   projected_floor_ns   4.5 * se_cal_ns * sqrt(n_cal / n_run) — what the
 *                        noise floor would be at n_run if the host stayed put.
 *                        Informational: the draft's acceptance bar is the
 *                        measured floor (noise_floor < delta_min), not this
 *                        projection.
 *   delta_min_ns         max(delta_min_declared, 2 * timer_granularity) per arm
 *   measurement_impl_sha256  armPolicy.implFingerprint(ROOT); any edit to the
 *                        measurement files makes older records stale.
 *
 * A record taken without GITHUB_SHA carries commit=null and a runner without
 * identifying fields; the acceptance check rejects such records on purpose.
 *
 * Usage:
 *   node scripts/tvla-arm-calibration.cjs [--json-out=<path>] [--samples=1200]
 *        [--runs=1] [--harness-report=<file>] [--self-test]
 *
 * Exit codes: 0 record produced / 2 usage error / 4 shape or harness failure
 *             (NO CONCLUSION PRODUCED).
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const armPolicy = require('./lib/tvla-arm-policy.cjs');

const SCHEMA = 'tvla-arm-calibration/v1';
const HARNESS_SCHEMA = 'tvla-timing/v2';
const ROOT = path.resolve(__dirname, '..');
const HARNESS = 'packages/fml-dsa/test/tvla-timing.test.js';
const DEFAULT_SAMPLES = 1200;
const DEFAULT_RUNS = 1;
const STAT_THRESHOLD = 4.5;

function isFinitePositive(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

/** Control-group standard error of one harness run, in ns, or null. */
function controlSeNs(run) {
  const d = run && run.diag;
  if (!d || typeof d !== 'object') return null;
  const se = (g) =>
    g && isFinitePositive(g.n) && typeof g.sd_ns === 'number' && Number.isFinite(g.sd_ns) && g.sd_ns >= 0
      ? g.sd_ns / Math.sqrt(g.n)
      : null;
  if (d.control_diffs) return se(d.control_diffs);
  if (d.a && d.ap) {
    const va = se(d.a);
    const vp = se(d.ap);
    if (va === null || vp === null) return null;
    return Math.sqrt(va * va + vp * vp);
  }
  return null;
}

/** Max control SE over the harness runs of one test, or null if any run lacks it. */
function seCalFromTest(test) {
  if (!test || !Array.isArray(test.runs) || test.runs.length === 0) return null;
  const values = [];
  for (const run of test.runs) {
    const v = controlSeNs(run);
    if (v === null) return null;
    values.push(v);
  }
  return Math.max(...values);
}

function round3(v) {
  return Number(v.toFixed(3));
}

/**
 * Build a calibration record from a tvla-timing/v2 report. Throws on any shape
 * problem: a missing arm or a non-derivable SE must not produce a record.
 */
function buildRecord(harnessReport, opts = {}) {
  if (harnessReport === null || typeof harnessReport !== 'object' || Array.isArray(harnessReport)) {
    throw new Error('SHAPE: harness report is not an object');
  }
  if (harnessReport.schema !== HARNESS_SCHEMA) {
    throw new Error(
      `SHAPE: harness schema is ${JSON.stringify(harnessReport.schema)}, expected ${HARNESS_SCHEMA}`,
    );
  }
  if (!Array.isArray(harnessReport.tests) || harnessReport.tests.length === 0) {
    throw new Error('SHAPE: harness report has no tests');
  }
  if (!isFinitePositive(harnessReport.samples_per_group)) {
    throw new Error('SHAPE: harness samples_per_group missing or not > 0');
  }
  const tg = opts.timerGranularityNs;
  if (!isFinitePositive(tg)) throw new Error('SHAPE: timerGranularityNs missing or not > 0');
  const implHash = opts.implHash;
  if (typeof implHash !== 'string' || implHash.length !== 64) {
    throw new Error('SHAPE: implHash missing or not a sha256 hex digest');
  }
  const nCal = harnessReport.samples_per_group;
  const arms = {};
  const problems = [];
  for (const name of armPolicy.armNames()) {
    const policy = armPolicy.armFor(name);
    const test = harnessReport.tests.find((t) => t && t.name === name);
    if (!test) {
      problems.push(`${name}: missing from harness report`);
      continue;
    }
    if (test.batch !== policy.k) {
      problems.push(`${name}: harness batch ${test.batch} != policy k ${policy.k}`);
    }
    const se = seCalFromTest(test);
    if (se === null) {
      problems.push(`${name}: control SE not derivable from runs[].diag`);
      continue;
    }
    if (!Number.isFinite(test.control_max)) {
      problems.push(`${name}: control_max missing`);
      continue;
    }
    arms[name] = {
      n_cal: nCal,
      n_run: policy.n_run,
      se_cal_ns: round3(se),
      control_t_max: test.control_max,
      projected_floor_ns: round3(STAT_THRESHOLD * se * Math.sqrt(nCal / policy.n_run)),
      delta_min_ns: armPolicy.deltaMinNs(name, tg),
      delta_min_declared_ns: policy.delta_min_declared_ns,
      delta_min_per_op_ns: policy.delta_min_per_op_ns,
      k: policy.k,
      route: policy.route,
    };
  }
  if (problems.length) throw new Error(`SHAPE: ${problems.join('; ')}`);
  return {
    schema: SCHEMA,
    generated_at: opts.generatedAt || new Date().toISOString(),
    commit: opts.commit === undefined ? null : opts.commit,
    runner: opts.runner || { name: null, os: null, arch: null },
    platform: opts.platform || harnessReport.platform || process.platform,
    node: opts.node || harnessReport.node || process.version,
    timer_granularity_ns: tg,
    n_cal: nCal,
    measurement_impl_sha256: implHash,
    arms,
  };
}

function envRunner() {
  return {
    name: process.env.RUNNER_NAME || null,
    os: process.env.RUNNER_OS || null,
    arch: process.env.RUNNER_ARCH || null,
  };
}

// ------------------------------------------------------------------ self-test

function selfTest() {
  const acceptance = require('./tvla-four-arm-acceptance.cjs');
  const implHash = armPolicy.implFingerprint(ROOT);
  let checks = 0;
  let failed = 0;
  const check = (name, ok, detail) => {
    checks += 1;
    if (!ok) failed += 1;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  };
  const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

  const mkHarness = (overrides = {}) => ({
    schema: 'tvla-timing/v2',
    node: 'v22.0.0',
    platform: 'linux',
    runs: 1,
    samples_per_group: 1200,
    tests: armPolicy.armNames().map((name) => {
      const p = armPolicy.armFor(name);
      return {
        name,
        batch: p.k,
        control_max: 1.5,
        runs: [
          {
            t: 0.1,
            control: 0.9,
            diag: {
              a: { n: 600, sd_ns: 100 },
              b: { n: 600, sd_ns: 100 },
              ap: { n: 600, sd_ns: 50 },
            },
          },
        ],
        ...(overrides[name] || {}),
      };
    }),
  });

  console.log('TVLA arm calibration self-test');

  // 1. paired control SE.
  {
    const se = controlSeNs({ diag: { control_diffs: { n: 400, sd_ns: 100 } } });
    check('paired SE: sd 100 / sqrt(400) = 5', near(se, 5), String(se));
  }

  // 2. interleaved control SE = sqrt(sd_a^2/n_a + sd_ap^2/n_ap).
  {
    const se = controlSeNs({ diag: { a: { n: 100, sd_ns: 100 }, ap: { n: 100, sd_ns: 50 } } });
    check('interleaved SE: sqrt(100 + 25)', near(se, Math.sqrt(125)), String(se));
  }

  // 3. max over runs; missing diag is null.
  {
    const t = {
      runs: [
        { diag: { control_diffs: { n: 100, sd_ns: 50 } } },
        { diag: { control_diffs: { n: 100, sd_ns: 80 } } },
      ],
    };
    check('SE is max over runs (8 ns)', near(seCalFromTest(t), 8), String(seCalFromTest(t)));
    check(
      'missing diag yields null, not a number',
      seCalFromTest({ runs: [{ t: 0.1 }] }) === null && controlSeNs({}) === null,
    );
  }

  // 4. record builds from the interleaved fixture and passes acceptance shape.
  {
    const rec = buildRecord(mkHarness(), {
      timerGranularityNs: 1,
      implHash,
      commit: 'abc123',
      runner: { name: 'GitHub Actions 1', os: 'Linux', arch: 'X64' },
      generatedAt: '2026-12-31T00:00:00.000Z',
    });
    const seExpected = Math.sqrt(100 * 100 / 600 + 50 * 50 / 600);
    const ntt = rec.arms.NTT;
    const problems = armPolicy
      .armNames()
      .map((a) => acceptance.calibrationProblemsForArm(a, rec, implHash).length);
    check(
      'record: schema, 4 arms, se_cal matches derivation',
      rec.schema === 'tvla-arm-calibration/v1' &&
        Object.keys(rec.arms).length === 4 &&
        near(ntt.se_cal_ns, Number(seExpected.toFixed(3)), 1e-3) &&
        rec.n_cal === 1200 &&
        rec.timer_granularity_ns === 1,
      `se_cal_ns=${ntt.se_cal_ns}`,
    );
    check(
      'record: delta_min and projected floor follow the policy',
      ntt.delta_min_ns === 1000 &&
        rec.arms['modMul (Barrett)'].delta_min_ns === 5000 &&
        rec.arms['ctAdd+ctSub'].delta_min_ns === 25 &&
        near(ntt.projected_floor_ns, Number((4.5 * seExpected * Math.sqrt(1200 / 20000)).toFixed(3)), 1e-3),
    );
    check(
      'record: acceptance shape check accepts it for all four arms',
      problems.every((n) => n === 0),
      JSON.stringify(problems),
    );
  }

  // 5. timer granularity 100 lifts ctAdd+ctSub delta_min to 200.
  {
    const rec = buildRecord(mkHarness(), { timerGranularityNs: 100, implHash });
    check(
      'granularity 100 ns: ctAdd+ctSub delta_min 200, NTT stays 1000',
      rec.arms['ctAdd+ctSub'].delta_min_ns === 200 && rec.arms.NTT.delta_min_ns === 1000,
    );
  }

  // 6. negatives: missing arm, non-derivable SE, wrong batch all throw.
  {
    const throws = (fn) => {
      try {
        fn();
        return null;
      } catch (e) {
        return e.message;
      }
    };
    const noArm = mkHarness();
    noArm.tests = noArm.tests.filter((t) => t.name !== 'invNTT');
    const m1 = throws(() => buildRecord(noArm, { timerGranularityNs: 1, implHash }));
    const noSe = mkHarness({ NTT: { runs: [{ t: 0.1 }] } });
    const m2 = throws(() => buildRecord(noSe, { timerGranularityNs: 1, implHash }));
    const wrongBatch = mkHarness({ 'modMul (Barrett)': { batch: 100 } });
    const m3 = throws(() => buildRecord(wrongBatch, { timerGranularityNs: 1, implHash }));
    check(
      'negative: missing arm throws',
      m1 !== null && m1.includes('invNTT'),
      m1 || 'no throw',
    );
    check('negative: non-derivable SE throws', m2 !== null && m2.includes('NTT'), m2 || 'no throw');
    check(
      'negative: batch != policy k throws',
      m3 !== null && m3.includes('batch 100 != policy k 200'),
      m3 || 'no throw',
    );
  }

  console.log(`CALIBRATION SELF-TEST: ${checks - failed}/${checks} -> ${failed ? 'FAIL' : 'OK'}`);
  return failed ? 1 : 0;
}

// ------------------------------------------------------------------ main

function parseArgs(argv) {
  const opts = {
    jsonOut: null,
    harnessReport: null,
    samples: DEFAULT_SAMPLES,
    runs: DEFAULT_RUNS,
    samplesGiven: false,
    selfTest: false,
    help: false,
  };
  for (const a of argv) {
    if (a === '--self-test') opts.selfTest = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a.startsWith('--json-out=')) opts.jsonOut = a.slice('--json-out='.length);
    else if (a.startsWith('--harness-report=')) {
      opts.harnessReport = a.slice('--harness-report='.length);
    } else if (a.startsWith('--samples=')) {
      opts.samples = Number(a.slice('--samples='.length));
      opts.samplesGiven = true;
    } else if (a.startsWith('--runs=')) opts.runs = Number(a.slice('--runs='.length));
    else return { error: `unknown option ${a}` };
  }
  if (opts.selfTest || opts.help) return opts;
  if (!Number.isInteger(opts.samples) || opts.samples < 100) {
    return { error: '--samples must be an integer >= 100 (harness minimum)' };
  }
  if (!Number.isInteger(opts.runs) || opts.runs < 1) return { error: '--runs must be an integer >= 1' };
  if (opts.harnessReport && opts.samplesGiven) {
    return { error: '--samples cannot be combined with --harness-report (the report states n_cal)' };
  }
  if (opts.jsonOut !== null && !opts.jsonOut.trim()) return { error: '--json-out path is empty' };
  return opts;
}

function runHarness(samples, runs) {
  const tmp = path.join(os.tmpdir(), `tvla-arm-calibration-${process.pid}-${Date.now()}.json`);
  const res = spawnSync(
    process.execPath,
    [path.join(ROOT, HARNESS), `--json=${tmp}`, `--runs=${runs}`, `--samples=${samples}`],
    { cwd: ROOT, encoding: 'utf8', timeout: 600000 },
  );
  let text = null;
  try {
    text = fs.readFileSync(tmp, 'utf8');
  } catch {
    text = null;
  }
  try {
    fs.unlinkSync(tmp);
  } catch {
    /* temp file already gone */
  }
  if (text === null) {
    const tail = `${res.stdout || ''}${res.stderr || ''}`.trim().split('\n').slice(-8).join('\n');
    return { error: `harness produced no JSON report (status ${res.status}${res.error ? `, ${res.error.message}` : ''})\n${tail}` };
  }
  return { text };
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.error) {
    console.error(
      'usage: node scripts/tvla-arm-calibration.cjs [--json-out=<path>] [--samples=1200] [--runs=1] [--harness-report=<file>] [--self-test]',
    );
    console.error(opts.error);
    return 2;
  }
  if (opts.help) {
    console.log(
      'usage: node scripts/tvla-arm-calibration.cjs [--json-out=<path>] [--samples=1200] [--runs=1] [--harness-report=<file>] [--self-test]',
    );
    return 0;
  }
  if (opts.selfTest) return selfTest();

  let report;
  if (opts.harnessReport) {
    try {
      report = JSON.parse(fs.readFileSync(opts.harnessReport, 'utf8'));
    } catch (e) {
      console.error(`SHAPE: cannot read harness report ${opts.harnessReport}: ${e.message}`);
      console.error('NO CONCLUSION PRODUCED');
      return 4;
    }
  } else {
    const res = runHarness(opts.samples, opts.runs);
    if (res.error) {
      console.error(`SHAPE: ${res.error}`);
      console.error('NO CONCLUSION PRODUCED');
      return 4;
    }
    try {
      report = JSON.parse(res.text);
    } catch (e) {
      console.error(`SHAPE: harness JSON does not parse: ${e.message}`);
      console.error('NO CONCLUSION PRODUCED');
      return 4;
    }
  }

  const timerGranularityNs = armPolicy.measureTimerGranularityNs();
  let record;
  try {
    record = buildRecord(report, {
      timerGranularityNs,
      implHash: armPolicy.implFingerprint(ROOT),
      commit: process.env.GITHUB_SHA || null,
      runner: envRunner(),
    });
  } catch (e) {
    console.error(e.message);
    console.error('NO CONCLUSION PRODUCED');
    return 4;
  }

  console.log('TVLA arm calibration (#1050)');
  console.log(`  schema: ${record.schema}`);
  console.log(`  impl sha256: ${record.measurement_impl_sha256}`);
  console.log(
    `  timer_granularity: ${record.timer_granularity_ns} ns   n_cal: ${record.n_cal}   commit: ${record.commit === null ? 'null' : record.commit}`,
  );
  console.log(
    `  runner: name=${record.runner.name} os=${record.runner.os} arch=${record.runner.arch} platform=${record.platform} node=${record.node}`,
  );
  console.log('');
  console.log('  arm                 k    se_cal_ns  projected_floor_ns  delta_min_ns');
  for (const name of armPolicy.armNames()) {
    const a = record.arms[name];
    console.log(
      `  ${name.padEnd(18)} ${String(a.k).padStart(4)}  ${String(a.se_cal_ns).padStart(9)}  ${String(a.projected_floor_ns).padStart(18)}  ${String(a.delta_min_ns).padStart(12)}`,
    );
  }
  if (record.commit === null) {
    console.log('');
    console.log('  note: commit is null (GITHUB_SHA unset) — the acceptance check rejects this record.');
  }
  if (opts.jsonOut) {
    fs.writeFileSync(opts.jsonOut, JSON.stringify(record, null, 2) + '\n', 'utf8');
    console.log(`\nJSON calibration record written to ${opts.jsonOut}`);
  }
  return 0;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = {
  SCHEMA,
  HARNESS_SCHEMA,
  controlSeNs,
  seCalFromTest,
  buildRecord,
  selfTest,
  main,
};
