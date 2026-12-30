#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * TVLA live gate - run the timing test against the code in this checkout.
 *
 * Why this exists: until 2026-11-15 the only TVLA signal in CI came from
 * scripts/tvla-summary.js, which regex-scans checked-in text files. It reported
 * PASS while the live test failed (|t| = 58-86 for NTT). See issue #510.
 *
 * Measurement protocol (issue #547, plan A - 2026-11-30):
 *
 *   - ONE threshold: 4.5. The old second band ("fail only above 10") is gone.
 *     A higher fail line made a noisy harness look green; if the ruler is
 *     broken, fix the ruler, do not move the line.
 *   - INCONCLUSIVE is a real verdict. The harness measures a control group
 *     (same inputs twice) in every run; if the control itself crosses 4.5,
 *     the environment was too noisy to judge and this gate exits 3. "Could not
 *     measure" must never be reported as PASS.
 *   - TRIPLICATE: the harness runs every test three times and fails only when
 *     at least 2 of 3 runs cross the threshold. The median and max are printed.
 *
 * The allowlist is empty: NTT, invNTT and modMul all now measure below the
 * 4.5 threshold under the interleaved protocol (see #547). Keep it that way —
 * adding an entry is a decision to document a known leak, not a way to go green.
 * Every test must be below 4.5 in the majority of runs.
 *
 * #1050 (2026-12-30): delta_min is per arm, not one global 25 ns.
 * scripts/lib/tvla-arm-policy.cjs declares the measured quantity and
 * delta_min for each of the four fml-dsa arms:
 *
 *   delta_min = max(delta_min_declared, 2 * timer_granularity)
 *   resolved  = noise_floor < delta_min AND control |t| < 4.5
 *
 * The 4.5 statistic threshold, the FAIL floor max(noise_floor, delta_min) and
 * the PASS / FAIL / INCONCLUSIVE labels are unchanged. --delta-min-ns remains
 * the fallback for test names outside the arm policy.
 *
 * Usage:
 *   node scripts/tvla-live-gate.cjs                          # run and judge
 *   node scripts/tvla-live-gate.cjs --json-out=<path>        # also emit a report
 *   node scripts/tvla-live-gate.cjs --allow-leak=NTT,...     # replace the allowlist
 *   node scripts/tvla-live-gate.cjs --runs=3 --samples=5000  # protocol knobs
 *   node scripts/tvla-live-gate.cjs --warn-only              # locate leaks, do not fail on them
 *
 * Exit codes: 0 pass / 1 undocumented leak / 2 usage / 3 INCONCLUSIVE /
 *             4 runner-environment (harness or shape failure; NOT a leak and
 *             NOT an inconclusive measurement)
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { resolvedVerdict, REASON } = require('./lib/tvla-resolved.cjs');
const armPolicy = require('./lib/tvla-arm-policy.cjs');

const ROOT = path.resolve(__dirname, '..');
const TEST = path.join(ROOT, 'packages', 'fml-dsa', 'test', 'tvla-timing.test.js');

// Callers must be able to tell "the runner could not measure" apart from
// "the code leaks" (1) and "the measurement was inconclusive" (3). A shared 1
// made a harness crash look like a leak; a shared 3 made a shape failure look
// like evidence. Keep 4 distinct in every caller (nightly-phase2.yml).
const EXIT = {
  PASS: 0,
  LEAK: 1,
  USAGE: 2,
  INCONCLUSIVE: 3,
  RUNNER_ENVIRONMENT: 4,
};

const DEFAULTS = {
  threshold: 4.5,
  // 2026-11-30: empty. The branchless NTT/invNTT rewrite took both primitives
  // below the threshold, so nothing is documented as leaked any more.
  allow: [],
  runs: 3,
  samples: 5000,
  // #951: the smallest effect this gate claims it can detect, in nanoseconds.
  // #1050: fallback only. Declared arms (scripts/lib/tvla-arm-policy.cjs) carry
  // their own delta_min; this value still applies to names outside the policy
  // so synthetic reports and older harness reports stay judgeable.
  deltaMinNs: 25.0,
};

function parseArgs(argv) {
  const opts = {
    warnOnly: false,
    jsonOut: null,
    allow: DEFAULTS.allow.slice(),
    threshold: DEFAULTS.threshold,
    runs: DEFAULTS.runs,
    samples: DEFAULTS.samples,
    deltaMinNs: DEFAULTS.deltaMinNs,
  };
  for (const arg of argv) {
    if (arg === '--warn-only') opts.warnOnly = true;
    else if (arg.startsWith('--json-out=')) opts.jsonOut = arg.slice('--json-out='.length);
    else if (arg.startsWith('--allow-leak=')) {
      opts.allow = arg.slice('--allow-leak='.length).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--threshold=')) opts.threshold = Number(arg.slice('--threshold='.length));
    else if (arg.startsWith('--runs=')) opts.runs = Number(arg.slice('--runs='.length));
    else if (arg.startsWith('--samples=')) opts.samples = Number(arg.slice('--samples='.length));
    else if (arg.startsWith('--delta-min-ns=')) opts.deltaMinNs = Number(arg.slice('--delta-min-ns='.length));
    else if (arg.startsWith('--fail-t=')) {
      console.error('--fail-t is retired: the gate uses a single 4.5 threshold (issue #547 plan A).');
      console.error('Use --threshold=<value> only if you are deliberately changing the protocol.');
      process.exit(2);
    } else if (arg === '--help' || arg === '-h') opts.help = true;
    else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  if (!Number.isFinite(opts.threshold) || opts.threshold <= 0) {
    console.error('--threshold must be a positive number');
    process.exit(2);
  }
  if (!Number.isFinite(opts.runs) || opts.runs < 1) {
    console.error('--runs must be >= 1');
    process.exit(2);
  }
  if (!Number.isFinite(opts.samples) || opts.samples < 100) {
    console.error('--samples must be >= 100');
    process.exit(2);
  }
  if (!Number.isFinite(opts.deltaMinNs) || opts.deltaMinNs <= 0) {
    console.error('--delta-min-ns must be a positive number');
    process.exit(2);
  }
  return opts;
}

/**
 * #1050: resolve the delta_min for one test row. A name declared in the arm
 * policy gets its own value (max of the arm's declared line and twice the
 * measured timer granularity); any other name keeps the --delta-min-ns
 * fallback. Arms never borrow each other's delta_min.
 */
function deltaMinForName(name, opts) {
  const armDeltaMin = armPolicy.deltaMinNs(name, opts ? opts.timerGranularityNs : undefined);
  if (armDeltaMin !== null) return armDeltaMin;
  if (opts && opts.deltaMinNs !== undefined) return opts.deltaMinNs;
  return DEFAULTS.deltaMinNs;
}

/**
 * Decide the verdict from a parsed report. Pure function so the gate's own
 * failure and inconclusive paths can be exercised without running a timing
 * experiment.
 *
 * Accepts both the v3 report ({tests:[{name,t}]}) and the v2 gate/harness
 * report ({tests:[{name,t,t_median,control_max,status}]}).
 *
 * @param {{tests: Array}} report
 * @param {{threshold: number, allow: string[]}} opts
 * @returns {{exitCode: number, rows: Array, unexpected: Array, inconclusive: Array, missing: string[]}}
 */
function classify(report, opts) {
  const threshold = opts.threshold === undefined ? DEFAULTS.threshold : opts.threshold;
  const allow = new Set(opts.allow);
  const rows = [];
  const unexpected = [];
  const inconclusive = [];

  for (const test of report.tests) {
    const t = Number(test.t);
    const status = test.status || null;
    const controlMax = Number.isFinite(Number(test.control_max)) ? Number(test.control_max) : null;
    const allowed = allow.has(test.name);
    let verdict;

    if (status === 'inconclusive' || test.verdict_conflict === true || (controlMax !== null && controlMax > threshold)) {
      // An unmeasurable run is not a verdict, even for a documented leak: the
      // report would be claiming evidence it does not have. `verdict_conflict`
      // (#909) covers a harness that says pass/fail while its two statistics
      // disagree - the gate must not resolve that in either direction.
      verdict = 'inconclusive';
      inconclusive.push(test.name);
    } else if (allowed) {
      verdict = t > threshold ? 'expected-leak' : 'ok-improved';
    } else if (status === 'fail' || t > threshold) {
      verdict = 'new-leak';
      unexpected.push(test.name);
    } else {
      verdict = 'ok';
    }

    rows.push({
      name: test.name,
      t,
      tWelch: Number.isFinite(Number(test.t_welch_median)) ? Number(test.t_welch_median) : null,
      tMax: Number.isFinite(Number(test.t_max)) ? Number(test.t_max) : null,
      controlMax,
      conflict: test.verdict_conflict === true,
      reason: typeof test.verdict_reason === 'string' ? test.verdict_reason : null,
      reasonCode:
        verdict !== 'inconclusive'
          ? null
          : typeof test.reason_code === 'string' && test.reason_code
            ? test.reason_code
            : controlMax !== null && controlMax > threshold
              ? REASON.CONTROL_CROSSING
              : test.verdict_conflict === true
                ? REASON.ESTIMATOR_CONFLICT
                : REASON.UNSPECIFIED,
      status: verdict,
    });
  }

  // Allowlisted primitives that are no longer leaking are good news, not a
  // failure - but only when the whole triplicate stays below the line. A single
  // quiet run must not suggest retiring a documented leak.
  const missing = opts.allow.filter((name) => {
    const row = rows.find((r) => r.name === name);
    if (!row) return true;
    return row.status === 'ok-improved' && row.tMax !== null && row.tMax < threshold;
  });

  const exitCode = unexpected.length > 0 ? 1 : inconclusive.length > 0 ? 3 : 0;
  return { exitCode, rows, unexpected, inconclusive, missing };
}

/**
 * Name the actual cause of an INCONCLUSIVE row.
 *
 * The gate used to print "control group crossed 4.5" for every inconclusive
 * primitive. After #909 that is wrong twice over: a statistic conflict
 * (trimmed t fails, untrimmed t_welch passes) has a perfectly stable control,
 * and a shadow ruler that cannot calibrate itself (reason "k-unset") is not
 * host noise either. The verdict was right; the sentence sent the reader to
 * the wrong subsystem.
 */
function explainInconclusive(row, threshold) {
  const parts = [];
  if (row.reasonCode) parts.push(`reason=${row.reasonCode}`);
  if (row.conflict) {
    parts.push(`statistics disagree (t and t_welch fall on opposite sides of ${threshold})`);
  }
  if (row.controlMax !== null && row.controlMax > threshold) {
    parts.push(`control group crossed ${threshold} (${row.controlMax})`);
  }
  if (row.noisyControl) parts.push('noisy_control=true');
  if (row.resolvedVerdict === 'INCONCLUSIVE' && row.resolvedReason) {
    parts.push(`resolved: ${row.resolvedReason}`);
  }
  if (parts.length === 0 && row.reason) parts.push(row.reason);
  if (parts.length === 0) parts.push('reported inconclusive without a stated reason');
  return `${row.name}: ${parts.join('; ')}`;
}

function formatInconclusive(rows, threshold) {
  return [
    // #970 D-02: greppable, and never mistakable for a pass. The exit code stays
    // 3; mapping it to "job success" is the caller's job (nightly-phase2.yml).
    '\nTVLA: INCONCLUSIVE (advisory) - unresolved, not a pass',
    ...rows.filter((r) => r.status === 'inconclusive').map((r) => `  ${explainInconclusive(r, threshold)}`),
  ];
}

/** Shape gate for the #951 inputs. No number is printed before this passes. */
function resolvedShape(report, opts) {
  const tests = Array.isArray(report.tests) ? report.tests : [];
  const missing = [];
  if (tests.length === 0) missing.push('arms');

  for (const test of tests) {
    const deltaMin = deltaMinForName(test.name, opts);
    if (!Number.isFinite(deltaMin) || deltaMin <= 0) missing.push(`${test.name}.delta_min_ns`);
    const input = extractResolvedInputs(test, deltaMin, report, opts.threshold);
    for (const field of ['effect', 'noiseFloor', 't', 'tWelch']) {
      if (!Number.isFinite(input[field])) missing.push(`${test.name}.${field}`);
    }
  }

  const samplesPerGroup = Number(report.samples_per_group);
  if (!Number.isFinite(samplesPerGroup) || samplesPerGroup <= 0) missing.push('samples_per_group');

  const runs = Number(report.runs);
  if (!Number.isFinite(runs) || runs <= 0) missing.push('runs');

  const pairCounts = [];
  for (const test of tests) {
    const testRuns = Array.isArray(test.runs) ? test.runs : [];
    if (testRuns.length === 0) {
      missing.push(`${test.name}.pair_count`);
      continue;
    }
    for (const run of testRuns) {
      const diag = run.diag || {};
      const control = diag.control_diffs;
      const a = diag.a;
      const n = Number(control && control.n !== undefined ? control.n : a && a.n);
      if (!Number.isFinite(n) || n <= 0) {
        missing.push(`${test.name}.pair_count`);
        continue;
      }
      pairCounts.push(n);
    }
  }
  if (pairCounts.length === 0) missing.push('pair_count');

  const pairMin = pairCounts.length ? Math.min(...pairCounts) : 0;
  const pairMax = pairCounts.length ? Math.max(...pairCounts) : 0;
  return {
    ok: missing.length === 0,
    missing,
    counts: { arms: tests.length, runs: Number.isFinite(runs) ? runs : 0, samplesPerGroup, pairMin, pairMax },
  };
}

function medianOf(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Derive the #951 inputs from the report the harness already produces.
 *
 * No measurement code is touched: `runs[].delta_mean_ns` is the effect, and the
 * control's standard deviation (`diag.control_diffs` for the paired protocol,
 * `diag.a` / `diag.ap` for the interleaved one) gives the 4.5 sigma uncertainty
 * of the control mean. A raw per-sample quantile is deliberately not used:
 * `effect` is a mean, so the floor has to be an uncertainty of that mean.
 *
 * The direct `effect_ns` / `noise_floor_ns` fields are a fallback for synthetic
 * reports and for future harness versions that may pre-compute them.
 */
function extractResolvedInputs(test, deltaMin, report, statThreshold) {
  const runs = Array.isArray(test.runs) ? test.runs : [];
  const effects = runs.map((r) => Number(r.delta_mean_ns)).filter(Number.isFinite);
  const floors = [];

  for (const run of runs) {
    const diag = run.diag || {};
    const control = diag.control_diffs;
    if (control && Number.isFinite(Number(control.sd_ns)) && Number(control.n) > 0) {
      floors.push((4.5 * Number(control.sd_ns)) / Math.sqrt(Number(control.n)));
      continue;
    }
    const a = diag.a;
    const ap = diag.ap;
    if (
      a &&
      ap &&
      Number.isFinite(Number(a.sd_ns)) &&
      Number.isFinite(Number(ap.sd_ns)) &&
      Number(a.n) > 0 &&
      Number(ap.n) > 0
    ) {
      floors.push(
        4.5 *
          Math.sqrt(
            Math.pow(Number(a.sd_ns), 2) / Number(a.n) + Math.pow(Number(ap.sd_ns), 2) / Number(ap.n),
          ),
      );
      continue;
    }
    if (Number.isFinite(Number(run.noise_floor_ns))) floors.push(Number(run.noise_floor_ns));
  }

  const runCount = Array.isArray(runs) && runs.length ? runs.length : Number(report && report.runs) || 1;
  const needed = Math.floor(runCount / 2) + 1;
  const line = Number.isFinite(statThreshold) ? statThreshold : 4.5;
  const breachCount = test.breaches === undefined || test.breaches === null ? null : Number(test.breaches);
  const welchBreachCount =
    test.t_welch_breaches === undefined || test.t_welch_breaches === null
      ? null
      : Number(test.t_welch_breaches);

  return {
    effect: effects.length ? medianOf(effects) : Number(test.effect_ns),
    noiseFloor: floors.length ? Math.max(...floors) : Number(test.noise_floor_ns),
    deltaMin,
    t: Number(test.t),
    tWelch: Number(test.t_welch_median),
    // Majority-of-runs is the harness's own rule. A median can hide a
    // non-majority breach when the run count is even, so prefer the counts.
    tFail: Number.isFinite(breachCount) ? breachCount >= needed : Number(test.t) > line,
    wFail: Number.isFinite(welchBreachCount)
      ? welchBreachCount >= needed
      : Number(test.t_welch_median) > line,
    controlMax:
      test.control_max === undefined || test.control_max === null ? undefined : Number(test.control_max),
    statThreshold: line,
  };
}

/**
 * #960 candidate 4: the run-level noise label. Any arm with a control crossing
 * makes the run "control-noisy"; that says the host was noisy during this run,
 * not that a primitive leaked. Pure, so the fixture controls can pin it.
 */
function noiseLabelFor(rows) {
  if (rows.some((r) => r.noisyControl === true)) return 'control-noisy';
  // A row whose verdict could not be computed made no noise claim. Reporting
  // "clean" there would turn a shape failure into a quiet host.
  if (rows.some((r) => r.noiseState === 'unknown')) return 'unknown';
  return 'clean';
}

/**
 * #951 integration: apply the resolved effect-floor verdict to the rows the
 * legacy classifier produced.
 *
 * The resolved layer is now authoritative for the verdict. In particular, a
 * noisy control no longer vetoes a FAIL when both statistics breach and the
 * effect clears the threshold: the noise is recorded as `noisy_control` but it
 * must not turn a real leak into INCONCLUSIVE. Conversely, both statistics
 * breaching is not sufficient for FAIL: an effect below the noise floor is
 * `insufficient-resolution`, and an effect between the floor and delta_min is
 * PASS (control C1).
 *
 * Missing effect/noise fields are a shape failure, not a PASS: the row becomes
 * INCONCLUSIVE and names the missing input.
 */
function applyResolvedVerdict(verdict, report, opts) {
  const allow = new Set(opts.allow);
  const unexpected = [];
  const inconclusive = [];

  for (const row of verdict.rows) {
    const src = report.tests.find((t) => t.name === row.name) || {};
    const deltaMin = deltaMinForName(row.name, opts);
    const arm = armPolicy.armFor(row.name);
    row.arm = arm ? arm.arm : null;
    row.k = arm ? arm.k : null;
    row.deltaMinDeclared = arm ? arm.delta_min_declared_ns : null;
    row.deltaMinPerOp = arm ? arm.delta_min_per_op_ns : null;
    row.singleOpEquivalent = arm ? arm.delta_min_declared_ns / arm.k : null;
    const input = extractResolvedInputs(src, deltaMin, report, opts.threshold);
    const legacyReasonCode =
      row.reasonCode ||
      (typeof src.reason_code === 'string' && src.reason_code ? src.reason_code : null);

    let resolved;
    try {
      resolved = resolvedVerdict(input);
    } catch (error) {
      row.effect = Number.isFinite(input.effect) ? input.effect : null;
      row.noiseFloor = Number.isFinite(input.noiseFloor) ? input.noiseFloor : null;
      row.deltaMin = deltaMin;
      row.resolved = null;
      row.resolvedVerdict = 'INCONCLUSIVE';
      row.resolvedReason = error.message;
      row.reasonCode = REASON.RUNNER_ENVIRONMENT;
      row.noisyControl = false;
      row.effectPerOp = null;
      // No measurement was produced, so no noise claim is made either.
      row.noiseState = 'unknown';
      row.status = 'inconclusive';
      inconclusive.push(row.name);
      continue;
    }

    row.effect = input.effect;
    row.noiseFloor = input.noiseFloor;
    row.deltaMin = deltaMin;
    row.resolved = resolved.resolved;
    row.resolvedVerdict = resolved.verdict;
    row.resolvedReason = resolved.reason;
    row.reasonCode =
      resolved.verdict === 'INCONCLUSIVE'
        ? resolved.reasonCode || legacyReasonCode || REASON.UNSPECIFIED
        : null;
    row.noisyControl = resolved.noisyControl;
    row.noiseState = resolved.noiseState;
    // #1050: the batched arms report their single-operation equivalent next to
    // the per-sample effect so the batch cannot hide the per-op claim.
    row.effectPerOp =
      arm && arm.k > 1 && Number.isFinite(row.effect)
        ? Number((row.effect / arm.k).toFixed(3))
        : Number.isFinite(row.effect)
          ? row.effect
          : null;

    // The resolved verdict decides, not the legacy status. A noisy control is
    // a flag on the row, not a veto: if both statistics breach and the effect
    // clears the threshold, the FAIL stands. See resolvedVerdict for the full
    // ordering (insufficient-resolution > estimator-conflict > control-crossing
    // > ambiguous-effect).
    if (resolved.verdict === 'FAIL') {
      row.status = allow.has(row.name) ? 'expected-leak' : 'new-leak';
      if (!allow.has(row.name)) unexpected.push(row.name);
    } else if (resolved.verdict === 'PASS') {
      row.status = allow.has(row.name) ? 'ok-improved' : 'ok';
    } else {
      row.status = 'inconclusive';
      inconclusive.push(row.name);
    }
  }

  const missing = opts.allow.filter((name) => {
    const row = verdict.rows.find((r) => r.name === name);
    if (!row) return true;
    return row.status === 'ok-improved' && row.tMax !== null && row.tMax < opts.threshold;
  });

  return {
    exitCode:
      unexpected.length > 0
        ? EXIT.LEAK
        : inconclusive.length > 0
          ? EXIT.INCONCLUSIVE
          : EXIT.PASS,
    rows: verdict.rows,
    unexpected,
    inconclusive,
    missing,
  };
}

function runHarness(opts) {
  const tmpReport = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tvla-live-')), 'report.json');
  const res = spawnSync(
    process.execPath,
    [TEST, `--json=${tmpReport}`, `--runs=${opts.runs}`, `--samples=${opts.samples}`],
    {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30 * 60 * 1000,
      maxBuffer: 32 * 1024 * 1024,
    },
  );

  if (!fs.existsSync(tmpReport)) {
    return {
      ok: false,
      reason: `harness produced no report (exit ${res.status})`,
      stdout: (res.stdout || '').slice(-2000),
      stderr: (res.stderr || '').slice(-2000),
    };
  }

  const report = JSON.parse(fs.readFileSync(tmpReport, 'utf8'));
  // The harness exits 1 when it sees a leak or an inconclusive run. That is
  // expected here: this gate, not the harness, decides whether it is tolerated.
  if (res.status !== 0 && res.status !== 1) {
    return { ok: false, reason: `harness exited ${res.status}`, stdout: (res.stdout || '').slice(-2000) };
  }
  return { ok: true, report };
}

function main(argv = process.argv.slice(2), deps = {}) {
  const runHarnessImpl = deps.runHarness || runHarness;
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(
      'node scripts/tvla-live-gate.cjs [--json-out=<path>] [--allow-leak=NTT,...] [--warn-only] [--threshold=4.5] [--runs=3] [--samples=20000] [--delta-min-ns=25]',
    );
    return EXIT.PASS;
  }
  // #1050: delta_min = max(delta_min_declared, 2 * timer_granularity) per arm.
  // The granularity is measured here, not assumed; a caller that already knows
  // it (tests) can inject it through deps.
  const timerGranularityNs =
    deps && Number.isFinite(deps.timerGranularityNs) && deps.timerGranularityNs > 0
      ? deps.timerGranularityNs
      : armPolicy.measureTimerGranularityNs();
  opts.timerGranularityNs = timerGranularityNs;

  console.log('TVLA live gate\n');
  const run = runHarnessImpl(opts);
  if (!run.ok) {
    console.error(`  HARNESS FAILURE: ${run.reason}`);
    if (run.stdout) console.error(run.stdout);
    if (run.stderr) console.error(run.stderr);
    console.error('\nTVLA LIVE GATE: HARNESS FAILURE (runner-environment, exit 4)');
    return EXIT.RUNNER_ENVIRONMENT;
  }

  const report = run.report;
  const shape = resolvedShape(report, opts);
  if (!shape.ok) {
    console.error(`  SHAPE CHECK: FAIL - missing ${shape.missing.join(', ')}`);
    console.error('\nNO CONCLUSION PRODUCED (runner-environment, exit 4)');
    return EXIT.RUNNER_ENVIRONMENT;
  }
  const { arms, runs, samplesPerGroup, pairMin, pairMax } = shape.counts;
  const pairText = pairMin === pairMax ? `${pairMin}` : `${pairMin}..${pairMax}`;
  const attemptRaw = process.env.GITHUB_RUN_ATTEMPT;
  const runAttempt =
    attemptRaw !== undefined && attemptRaw !== '' && Number.isFinite(Number(attemptRaw))
      ? Number(attemptRaw)
      : null;
  // A green attempt 2 is not a first-pass green. Keep the fact in the report;
  // the retry workflow intentionally stays unchanged.
  const firstPass = runAttempt === null ? true : runAttempt === 1;
  console.log(
    `  SHAPE CHECK: OK arms=${arms} runs=${runs} samples/group=${samplesPerGroup} pairs/arm_run=${pairText}\n`,
  );
  console.log(`  harness:   ${path.relative(ROOT, TEST)}`);
  console.log(`  protocol:  ${opts.runs} run(s), ${opts.samples} samples/group, control group A vs A'`);
  console.log(`  threshold: |t| > ${opts.threshold} fails in the majority of runs; a control above it is noisy_control, not an automatic veto`);
  console.log(`  resolved:  per-arm delta_min (${armPolicy.SCHEMA}); fallback --delta-min-ns=${opts.deltaMinNs}ns for undeclared arms`);
  console.log(`             delta_min = max(delta_min_declared, 2 * timer_granularity=${timerGranularityNs}ns); resolved needs noise_floor < delta_min and control |t| < ${opts.threshold}`);
  console.log(`             FAIL needs both statistics and effect >= max(noise_floor,delta_min)`);
  for (const name of armPolicy.armNames()) {
    if (!report.tests.some((t) => t && t.name === name)) continue;
    const d = armPolicy.deltaMinDerivation(name, timerGranularityNs);
    console.log(
      `  arm:       ${name.padEnd(18)} k=${d.k} delta_min=${d.delta_min_ns}ns (declared=${d.delta_min_declared_ns}ns, single_op_equivalent=${d.single_op_equivalent_ns}ns, route=${d.route})`,
    );
  }
  console.log(`  attempt:   ${runAttempt === null ? 'local' : runAttempt} (first_pass=${firstPass})`);
  console.log(`  allowlist: ${opts.allow.length ? opts.allow.join(', ') : '(none)'}\n`);

  const legacy = classify(report, opts);
  const verdict = applyResolvedVerdict(legacy, report, opts);

  if (report.decision_statistic) {
    const ref = (report.statistics && report.statistics.t_welch) || 'untrimmed Welch |t|';
    console.log(
      `  statistic: decision=${report.decision_statistic.field} (${report.decision_statistic.label}); reference=t_welch (${ref})\n`,
    );
  }

  for (const row of verdict.rows) {
    const text =
      row.status === 'new-leak'
        ? 'FAIL'
        : row.status === 'inconclusive'
          ? 'INCONCLUSIVE'
          : row.status === 'expected-leak'
            ? 'EXPECTED'
            : row.status === 'ok-improved'
              ? 'IMPROVED'
              : 'OK';
    const max = row.tMax === null ? '' : `  max=${row.tMax.toFixed(2)}`;
    const ctrl = row.controlMax === null ? '' : `  ctrl=${row.controlMax.toFixed(2)}`;
    const welch = row.tWelch === null ? '' : `  welch=${row.tWelch.toFixed(2)}`;
    const resolved =
      row.resolvedVerdict === undefined
        ? ''
        : `  effect=${row.effect === null ? '?' : row.effect.toFixed(2)}ns floor=${
            row.noiseFloor === null ? '?' : row.noiseFloor.toFixed(2)
          }ns dmin=${row.deltaMin}ns resolved=${row.resolved} rv=${row.resolvedVerdict}${
            row.k > 1 ? ` k=${row.k}` : ''
          }`;
    const code = row.reasonCode ? ` code=${row.reasonCode}` : '';
    const noisy = row.noisyControl ? ' noisy_control=true' : '';
    console.log(`  ${text.padEnd(12)} ${row.name.padEnd(20)} median |t|= ${row.t.toFixed(2).padStart(7)}${welch}${max}${ctrl}${resolved}${code}${noisy}`);
    if (row.conflict && row.reason) console.log(`               reason: ${row.reason}`);
  }

  console.log(`\n  runs:      ${report.runs || opts.runs} (threshold ${report.threshold || opts.threshold})`);
  console.log(`  measured on ${report.node || process.version} / ${report.platform || process.platform}`);

  if (verdict.missing.length > 0) {
    console.log(`\n  NOTE: allowlisted primitives no longer leak: ${verdict.missing.join(', ')} - retire them from the allowlist.`);
  }

  if (opts.jsonOut) {
    fs.writeFileSync(
      opts.jsonOut,
      JSON.stringify(
        {
          schema: 'tvla-live-gate/v2',
          generated_at: new Date().toISOString(),
          node: report.node,
          platform: report.platform,
          host: {
            run_id: process.env.GITHUB_RUN_ID || null,
            runner_name: process.env.RUNNER_NAME || null,
          },
          // A green attempt 2 is not a first-pass green. The retry workflow is
          // deliberately unchanged; the fact is recorded here instead.
          run_attempt: runAttempt,
          first_pass: firstPass,
          // What the ruler must match. The harness reads TVLA_PROTOCOL itself; this
          // records the same decision in the report so the two can be compared later.
          protocol: { mode: process.env.TVLA_PROTOCOL === 'paired' ? 'paired' : 'interleaved' },
          // Every gate report says what produced its verdict. "summary+resolved"
          // means the legacy 4.5 classifier ran first and the #951 effect-floor
          // verdict then decided the rows it did not already call INCONCLUSIVE.
          verdict_source: 'summary+resolved',
          resolved_source: 'effect-floor-951',
          // #1050: per-arm resolution policy. Each declared arm carries its own
          // delta_min in tests[].delta_min_ns; the top-level delta_min_ns below
          // is now only the fallback for undeclared test names.
          arm_policy: armPolicy.SCHEMA,
          timer_granularity_ns: timerGranularityNs,
          // Which commit produced this report. The four-arm acceptance needs
          // >= 5 consecutive runs across >= 3 commits; a local report (no
          // GITHUB_SHA) carries no commit and is not admissible there.
          commit: process.env.GITHUB_SHA || null,
          delta_min_ns: opts.deltaMinNs,
          // #909: never leave the report ambiguous about which statistic decided.
          decision_statistic: report.decision_statistic || null,
          statistics: report.statistics || null,
          threshold: opts.threshold,
          runs: opts.runs,
          samples_per_group: opts.samples,
          allowlist: opts.allow,
          tests: verdict.rows.map((r) => {
            const src = report.tests.find((t) => t.name === r.name) || {};
            return {
              name: r.name,
              samples: src.samples,
              t: r.t,
              t_median: r.t,
              t_max: r.tMax,
              t_welch_median: r.tWelch,
              effect_ns: r.effect,
              noise_floor_ns: r.noiseFloor,
              delta_min_ns: r.deltaMin,
              // #1050: which arm declaration produced delta_min_ns.
              arm: r.arm,
              k: r.k,
              batch: src.batch === undefined ? null : src.batch,
              delta_min_declared_ns: r.deltaMinDeclared,
              delta_min_per_op_ns: r.deltaMinPerOp,
              single_op_equivalent_ns: r.singleOpEquivalent,
              effect_per_op_ns: r.effectPerOp === undefined ? null : r.effectPerOp,
              resolved: r.resolved,
              resolved_verdict: r.resolvedVerdict,
              resolved_reason: r.resolvedReason,
              reason_code: r.reasonCode,
              noisy_control: r.noisyControl === true,
              // #960 candidate 4: a label, not a verdict. Consumers that do not
              // know this key keep working (no strict schema in-repo).
              noise_state: r.noiseState || null,
              t_welch_breaches: src.t_welch_breaches === undefined ? null : src.t_welch_breaches,
              verdict_conflict: r.conflict,
              verdict_reason: r.reason,
              statistic_disagreements: src.statistic_disagreements === undefined ? null : src.statistic_disagreements,
              control_max: r.controlMax,
              breaches: src.breaches === undefined ? null : src.breaches,
              // Per-run diagnostics (#779) ride inside `runs`; nothing here is
              // read by classify(): the verdict above already happened.
              runs: src.runs || null,
              status: r.status,
            };
          }),
          unexpected: verdict.unexpected,
          inconclusive: verdict.inconclusive,
          exit_code: verdict.exitCode,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    console.log(`  report:    ${opts.jsonOut}`);
  }

  const noisyFails = verdict.rows.filter((r) => r.resolvedVerdict === 'FAIL' && r.noisyControl);
  if (noisyFails.length > 0) {
    console.error(
      `  note: control crossed the statistic threshold for ${noisyFails
        .map((r) => r.name)
        .join(', ')}; the effect still clears the floor, so the FAIL stands (noisy_control=true).`,
    );
  }

  // #960 candidate 4: one run-level label so "the host was too noisy to
  // resolve delta_min" can be counted apart from "we could not tell". It is a
  // separate token because scripts/tvla-inconclusive-tally.cjs reads logs, not
  // this JSON file, and the verdict token must keep exactly one meaning.
  const noisyRows = verdict.rows.filter((r) => r.noisyControl === true);
  const noiseLabel = noiseLabelFor(verdict.rows);
  console.log(
    `  noise:     ${noiseLabel}${noisyRows.length ? ` (${noisyRows.map((r) => r.name).join(', ')})` : ''}`,
  );
  console.log(`[TVLA] tvla-noise=${noiseLabel}`);

  if (verdict.unexpected.length > 0) {
    console.error(`\nTVLA LIVE GATE: FAIL - undocumented timing leak in ${verdict.unexpected.join(', ')}`);
    console.error('  If this is expected, declare it in docs/security-limitations.md and add it to the allowlist.');
    return opts.warnOnly ? EXIT.PASS : EXIT.LEAK;
  }

  if (verdict.inconclusive.length > 0) {
    const codes = [
      ...new Set(
        verdict.rows
          .filter((r) => r.status === 'inconclusive')
          .map((r) => r.reasonCode || REASON.UNSPECIFIED),
      ),
    ].sort();
    console.log(`[TVLA] tvla-reason=${codes.join(',')}`);
    for (const line of formatInconclusive(verdict.rows, opts.threshold)) console.error(line);
    console.error('  INCONCLUSIVE is not a pass: fix the cause named above, then re-run.');
    return EXIT.INCONCLUSIVE;
  }

  console.log('\nTVLA LIVE GATE PASSED');
  return EXIT.PASS;
}

module.exports = {
  classify,
  applyResolvedVerdict,
  resolvedShape,
  extractResolvedInputs,
  explainInconclusive,
  formatInconclusive,
  noiseLabelFor,
  parseArgs,
  deltaMinForName,
  armPolicy,
  main,
  EXIT,
  REASON,
  DEFAULTS,
};

if (require.main === module) process.exit(main());
