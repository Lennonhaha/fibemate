// SPDX-License-Identifier: GPL-3.0-only
// fml-dsa/test/tvla-timing.test.js - TVLA v4.1: a measurement protocol, not a number
//
// Why v4 (issue #547, plan A): the v3 harness produced a single |t| per test and
// the live gate judged it against two thresholds (warn at 4.5, fail at 10). Two
// runs of the same code on the same host could differ by 8x, so the gate could
// not tell a real regression from a noisy machine. Before touching crypto code
// we need a ruler that says "I cannot measure this" instead of "PASS".
//
// The protocol, applied to every test:
//
//   1. ONE threshold: 4.5. The TVLA line is the judgement line. There is no
//      second, more forgiving band.
//   2. CONTROL GROUP A vs A': the same input group is measured twice in every
//      run. If the control |t| > 4.5 the environment was too noisy to judge,
//      and the test is INCONCLUSIVE - never PASS.
//   3. TRIPLICATE: three independent runs. FAIL requires a crossing in at
//      least 2 of 3 runs. Median and max of the three |t| are recorded so the
//      spread is visible in the report.
//
// Why v4.1: the first v4 draft measured each group in a block. Block designs are
// invalid for wall-clock timing - CPU frequency drift between blocks produced
// control |t| of 8-16 with identical inputs. Groups are now interleaved in
// 100-call chunks, all six orders are rotated so every group occupies every
// position equally, and the statistic is Welch's t on a symmetrically trimmed
// sample (the untrimmed Welch value is kept in the report). A discarded full
// pass removes JIT tier-up from the first timed run.
//
// Input groups are unchanged from v3: A is fixed/controlled, B is random or
// magnitude-shifted. The v3 finding (both groups must be random enough that V8
// cannot constant-fold) still applies.
//
// Why v4.2 (#909): the report carries two statistics - `t` (trimmed, decides)
// and `t_welch` (untrimmed, reference). Both are the same estimator applied to
// the same samples; trimming drops 0.5% of each tail, which removes the
// millisecond outliers that inflate the SD, so at 20,000 samples a 0.2 ns shift
// can give a large trimmed t while the untrimmed value sees nothing. Each is
// judged by the same majority rule; if the two verdicts disagree the test is
// INCONCLUSIVE, never FAIL. That rule only exists if the second number is
// actually computed - see #950 for the paired path, where it was once copied.
//
// Usage:
//   node packages/fml-dsa/test/tvla-timing.test.js
//   node packages/fml-dsa/test/tvla-timing.test.js --json=report.json --runs=3 --samples=5000
//
// Exit codes: 0 every test PASS / 1 any FAIL or INCONCLUSIVE

import { ntt, invNtt } from '../src/core/ntt.js';
import { modMul, ctAdd, ctSub } from '../src/core/modmul.js';
import { Q, N } from '../src/core/params.js';

const THRESHOLD = 4.5;

function argNumber(name, fallback) {
  const flag = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (!flag) return fallback;
  const v = Number(flag.slice(name.length + 3));
  if (!Number.isFinite(v) || v <= 0) {
    console.error(`--${name} must be a positive number`);
    process.exit(2);
  }
  return v;
}

const RUNS = Math.max(1, Math.floor(argNumber('runs', 3)));
const SAMPLES = Math.max(100, Math.floor(argNumber('samples', 5000)));

// Statistics live in scripts/lib/tvla-stats.cjs so the Falcon decode experiment
// (scripts/falcon-decode-tvla.cjs) measures with the same ruler instead of
// growing a second Welch implementation.
import {
  mean,
  median,
  welchT,
  trimmedWelch,
  sampleInterleaved,
  samplePaired,
  trimmedPaired,
  pairedT,
  sampleDiagnostics,
} from '../../../scripts/lib/tvla-stats.cjs';

// The verdict rule lives in scripts/lib/tvla-verdict.cjs (#909). `t` is the
// trimmed statistic and decides; `t_welch` is the untrimmed reference. When the
// two disagree on the verdict the result is INCONCLUSIVE, never FAIL: a gate
// must not call a leak while its own two estimators point in opposite
// directions.
import { DECISION_STATISTIC, STATISTIC_LABELS, TRIM_FRACTION, classifyRuns } from '../../../scripts/lib/tvla-verdict.cjs';

// Paired protocol (v5, opt-in while it is being validated on the runner): the
// interleaved design removes block drift, but it still compares two independent
// samples whose working sets can differ. Pairing measures A and B a few
// microseconds apart and tests the differences, so drift hits both members of a
// pair instead of one group.
const PAIRED = process.argv.includes('--paired') || process.env.TVLA_PROTOCOL === 'paired';

function measure(test) {
  const runs = [];
  for (let r = 0; r < RUNS; r++) {
    test.warmup();
    if (PAIRED) {
      const a = test.makeA();
      const b = test.makeB();
      samplePaired(a, b, Math.min(2000, SAMPLES), { offset: r }); // discarded warm pass
      const signalPairs = samplePaired(a, b, SAMPLES, { offset: r });
      const signal = trimmedPaired(signalPairs.diffs);
      // The untrimmed reference, computed on the same differences. Copying
      // signal.t here would make the #909 disagreement rule unreachable (#950).
      const signalUntrimmed = pairedT(signalPairs.diffs);
      const c1 = test.makeA();
      const c2 = test.makeControl();
      const controlPairs = samplePaired(c1, c2, SAMPLES, { offset: r });
      const control = trimmedPaired(controlPairs.diffs);
      runs.push({
        t: Number(signal.t.toFixed(4)),
        t_welch: Number(signalUntrimmed.t.toFixed(4)),
        control: Number(control.t.toFixed(4)),
        dropped: signal.dropped,
        delta_mean_ns: Number(Math.abs(signal.mean).toFixed(1)),
        mean_a_ns: null,
        mean_b_ns: null,
        // Diagnostics only - classify() never reads these. See #779.
        diag: {
          signal_diffs: sampleDiagnostics(signalPairs.diffs),
          control_diffs: sampleDiagnostics(controlPairs.diffs),
        },
      });
      continue;
    }
    const fns = { A: test.makeA(), Ap: test.makeControl(), B: test.makeB() };
    // Discarded full pass: warms the interleaving loop itself, so JIT tier-up
    // does not land inside the timed run (it inflated run 1 variance to 10x).
    sampleInterleaved(fns, Math.min(2000, SAMPLES), r);
    const groups = sampleInterleaved(fns, SAMPLES, r);

    const signal = trimmedWelch(groups.A, groups.B);
    const control = trimmedWelch(groups.A, groups.Ap);
    const welch = welchT(groups.A, groups.B);
    runs.push({
      t: Number(signal.t.toFixed(4)),
      t_welch: Number(welch.t.toFixed(4)),
      control: Number(control.t.toFixed(4)),
      dropped: signal.dropped,
      delta_mean_ns: Number(Math.abs(mean(groups.A) - mean(groups.B)).toFixed(1)),
      mean_a_ns: Number(mean(groups.A).toFixed(1)),
      mean_b_ns: Number(mean(groups.B).toFixed(1)),
      // Diagnostics only - classify() never reads these. A red run keeps no raw
      // samples, so this is what lets the next reader separate a burst from a
      // location shift. See #779.
      diag: {
        a: sampleDiagnostics(groups.A),
        b: sampleDiagnostics(groups.B),
        ap: sampleDiagnostics(groups.Ap),
      },
    });
  }

  const tValues = runs.map((r) => r.t);
  const welchValues = runs.map((r) => r.t_welch);
  const controlValues = runs.map((r) => r.control);
  const verdict = classifyRuns({ tValues, welchValues, controlValues, threshold: THRESHOLD });

  return {
    name: test.name,
    batch: test.batch || 1,
    samples: SAMPLES * RUNS,
    status: verdict.status,
    t: Number(median(tValues).toFixed(4)),
    t_median: Number(median(tValues).toFixed(4)),
    t_max: Number(Math.max(...tValues).toFixed(4)),
    t_welch_median: Number(median(welchValues).toFixed(4)),
    t_welch_max: Number(Math.max(...welchValues).toFixed(4)),
    control_max: Number(verdict.control_max.toFixed(4)),
    breaches: verdict.breaches,
    t_welch_breaches: verdict.welch_breaches,
    verdict_conflict: verdict.verdict_conflict,
    verdict_reason: verdict.reason,
    reason_code: verdict.reason_code,
    statistic_disagreements: verdict.disagreements,
    runs,
  };
}

// ---------------------------------------------------------------- test cases
// Each test exposes makeA() / makeB() / makeControl() factories: the control
// group needs its own closure so stateful input cursors do not interleave
// between A and A', and its own *pool* so the control is not blind to placement.
//
// Why the control pool must be a copy (#937): if A and A' read the same arrays,
// every address-dependent effect - page offset, cache set, TLB entry - is
// identical on both sides by construction. The control then reports a clean 0.6
// while the signal arm carries the entire placement cost, and nothing in the
// report can separate that from a value-dependent leak. A and A' therefore get
// the same values at different addresses.
function clonePool(pool) {
  return pool.map((entry) => {
    if (ArrayBuffer.isView(entry)) return new Int32Array(entry);
    if (Array.isArray(entry)) return entry.slice();
    return entry;
  });
}

// T1: NTT - fixed (realistic) vs random polynomials
//
// Both arms cycle 20 polynomials. The arm sizes have to match: one fixed
// polynomial against a pool of 20 compares a 1 KB working set with a 20 KB one,
// and that difference is a property of the cache, not of the algorithm. On
// ubuntu-latest the mismatched pair measured 5.2-18.5 with a mean that flipped
// sign between runs (+204, -436, -163 ns), while the matched pair measured
// 0.06-0.50 with the mean inside +/- 13 ns across three dispatches (#937).
function nttTest() {
  const fixedPolys = Array.from({ length: 20 }, (_, k) => {
    const p = new Int32Array(N);
    for (let i = 0; i < N; i++) p[i] = (i * 7919 + 104729 + k) % Q;
    return p;
  });

  const randomPolys = Array.from({ length: 20 }, () => {
    const p = new Int32Array(N);
    for (let j = 0; j < N; j++) p[j] = Math.floor(Math.random() * Q);
    return p;
  });

  // Same values, different addresses: this is what makes the control a null for
  // pool placement as well as for the cursor state.
  const fixedControlPolys = clonePool(fixedPolys);

  const nttCursor = (pool) => {
    let i = 0;
    return () => ntt(pool[i++ % pool.length]);
  };

  return {
    name: 'NTT',
    makeA: () => nttCursor(fixedPolys),
    makeControl: () => nttCursor(fixedControlPolys),
    makeB: () => nttCursor(randomPolys),
    warmup: () => {
      for (let i = 0; i < 500; i++) {
        ntt(fixedPolys[i % fixedPolys.length]);
        ntt(randomPolys[i % randomPolys.length]);
      }
    },
  };
}

// T2: modMul (Barrett) - small vs large first operand
function modMulTest() {
  // Flat pool: all 100 (a, b) pairs live back to back in one Int32Array. The
  // previous shape - an array of 100 two-element arrays - gave every pair its
  // own allocation, so A/A' could resolve the distance between two allocations
  // rather than between the two values, and the control group crossed the
  // threshold on identical inputs (#943). Same 100 pairs, same rotation, same
  // values; only the placement changes. clonePool() is deliberately not touched:
  // it is shared with the NTT arms, whose pools are arrays of Int32Array.
  const makePool = (firstOf) => {
    const pool = new Int32Array(200);
    for (let i = 0; i < 100; i++) {
      pool[2 * i] = firstOf(i);
      pool[2 * i + 1] = Math.floor(Math.random() * Q);
    }
    return pool;
  };

  const pSmall = makePool(() => Math.floor(Math.random() * 100));
  const pLarge = makePool(() => Q - Math.floor(Math.random() * 100) - 1);

  const cursor = (pool) => {
    const pairs = pool.length >> 1;
    let i = 0;
    return () => {
      const k = (i++ % pairs) * 2;
      return modMul(pool[k], pool[k + 1]);
    };
  };

  const pSmallControl = pSmall.slice();

  // A single Barrett reduction is ~100 ns (#937). The clock resolves that, but
  // the statistic trims 0.5% of each tail and a shared runner adds jitter of the
  // same order, so the control group ends up judging differences it cannot
  // resolve: 4.75 and 26.97 on identical inputs, while the signal arm read 3.13
  // and 22.46. Each timed sample is therefore a batch of BATCH reductions,
  // which puts the measured object at ~10 us - three orders of magnitude above
  // the clock - without changing what is compared: the same 100 (a, b) pairs in
  // the same rotation, and A/A' still read the same values. The loop adds the
  // same constant to every arm, so it cancels in the difference.
  // 100 calls measured 5.2 us: inside a tight loop a reduction costs ~52 ns, not
  // the ~100 ns a single-call measurement shows. 200 calls puts the sample at
  // ~10 us, which is the scale this was aimed at.
  const BATCH = 200;
  const batch = (call) => () => {
    for (let k = 0; k < BATCH; k++) call();
  };

  return {
    name: 'modMul (Barrett)',
    batch: BATCH,
    makeA: () => batch(cursor(pSmall)),
    makeControl: () => batch(cursor(pSmallControl)),
    makeB: () => batch(cursor(pLarge)),
    warmup: () => {
      for (let i = 0; i < 4000; i++) modMul(Math.floor(Math.random() * Q), Math.floor(Math.random() * Q));
    },
  };
}

// T3: ctAdd / ctSub - no-overflow vs overflow inputs
function ctOpsTest() {
  const pNoOver = Array.from({ length: 100 }, () => [Math.floor(Math.random() * (Q >> 1)), Math.floor(Math.random() * (Q >> 1))]);
  const pOver = Array.from({ length: 100 }, () => [Q - Math.floor(Math.random() * 100) - 1, Math.floor(Math.random() * 100)]);

  const cursor = (pool) => {
    let i = 0;
    return () => {
      const p = pool[i % pool.length];
      i++;
      ctAdd(p[0], p[1]);
      return ctSub(p[0], p[1]);
    };
  };

  const pNoOverControl = clonePool(pNoOver);

  return {
    name: 'ctAdd+ctSub',
    makeA: () => cursor(pNoOver),
    makeControl: () => cursor(pNoOverControl),
    makeB: () => cursor(pOver),
    warmup: () => {
      for (let i = 0; i < 4000; i++) {
        ctAdd(Math.floor(Math.random() * Q), Math.floor(Math.random() * Q));
        ctSub(Math.floor(Math.random() * Q), Math.floor(Math.random() * Q));
      }
    },
  };
}

// T4: invNTT - fixed vs random transform inputs
//
// Same construction and same constraint as T1: both arms cycle 20 transforms,
// so the working sets match and only the values differ (#937).
function invNttTest() {
  const fixedNtts = Array.from({ length: 20 }, (_, k) => {
    const p = new Int32Array(N);
    for (let i = 0; i < N; i++) p[i] = (i * 7919 + 104729 + k) % Q;
    return ntt(p);
  });

  const randomNtts = Array.from({ length: 20 }, () => {
    const p = new Int32Array(N);
    for (let j = 0; j < N; j++) p[j] = Math.floor(Math.random() * Q);
    return ntt(p);
  });

  const invNttCursor = (pool) => {
    let i = 0;
    return () => invNtt(pool[i++ % pool.length]);
  };
  const fixedNttsControl = clonePool(fixedNtts);

  return {
    name: 'invNTT',
    makeA: () => invNttCursor(fixedNtts),
    makeControl: () => invNttCursor(fixedNttsControl),
    makeB: () => invNttCursor(randomNtts),
    warmup: () => {
      for (let i = 0; i < 500; i++) {
        invNtt(fixedNtts[i % fixedNtts.length]);
        invNtt(randomNtts[i % randomNtts.length]);
      }
    },
  };
}

function label(status) {
  return status === 'fail' ? 'FAIL' : status === 'inconclusive' ? 'INCONCLUSIVE' : 'OK  ';
}

async function main() {
  console.log(`fml-dsa TVLA ${PAIRED ? 'v5 paired' : 'v4.1 interleaved'} - threshold |t| > ${THRESHOLD}, ${RUNS} run(s), ${SAMPLES} ${PAIRED ? 'pairs' : 'samples'}/group`);
  console.log(`statistic: decision=${DECISION_STATISTIC} (${STATISTIC_LABELS.t}); reference=t_welch (${STATISTIC_LABELS.t_welch})`);
  console.log('rule: if the two verdicts disagree the test is INCONCLUSIVE, never FAIL (#909)');
  console.log(`Node ${process.version} | platform=${process.platform} | Q=${Q} N=${N}\n`);

  const results = [nttTest(), modMulTest(), ctOpsTest(), invNttTest()].map(measure);

  for (const r of results) {
    console.log(`${r.name}${r.batch > 1 ? ` (${r.batch} calls/sample)` : ''}`);
    for (let i = 0; i < r.runs.length; i++) {
      const run = r.runs[i];
      console.log(
        `  run ${i + 1}: |t|(trim)=${String(run.t).padStart(7)}  welch(raw)=${String(run.t_welch).padStart(7)}  control|t|=${String(run.control).padStart(6)}  dmean=${run.delta_mean_ns}ns  trimmed=${run.dropped}`,
      );
    }
    console.log(
      `  => ${label(r.status)}  median=${r.t_median}  welch_median=${r.t_welch_median}  max=${r.t_max}  control_max=${r.control_max}  breaches=${r.breaches}/${r.runs.length}  welch_breaches=${r.t_welch_breaches}/${r.runs.length}`,
    );
    if (r.verdict_conflict) console.log(`     CONFLICT: ${r.verdict_reason}`);
    console.log('');
  }

  console.log(`${'='.repeat(64)}`);
  console.log('SUMMARY');
  for (const r of results) {
    const conflict = r.verdict_conflict ? '  CONFLICT(t vs t_welch)' : '';
    console.log(`  ${label(r.status)}  ${r.name.padEnd(20)} median |t|= ${String(r.t_median).padStart(7)}  welch=${String(r.t_welch_median).padStart(7)}  max=${r.t_max}${conflict}`);
  }

  const failed = results.filter((r) => r.status === 'fail');
  const inconclusive = results.filter((r) => r.status === 'inconclusive');
  if (failed.length === 0 && inconclusive.length === 0) {
    console.log('\nAll tests below the 4.5 threshold with a stable control group.');
  } else {
    if (failed.length) console.log(`\n${failed.length} test(s) crossed 4.5 in a majority of runs: ${failed.map((r) => r.name).join(', ')}`);
    if (inconclusive.length) console.log(`\n${inconclusive.length} test(s) INCONCLUSIVE (control group above 4.5): ${inconclusive.map((r) => r.name).join(', ')}`);
  }

  const jsonFlag = process.argv.find((a) => a.startsWith('--json='));
  if (jsonFlag) {
    const outPath = jsonFlag.slice('--json='.length);
    const payload = {
      schema: 'tvla-timing/v2',
      protocol: PAIRED ? 'paired-v5' : 'interleaved-paired-v4.1',
      node: process.version,
      platform: process.platform,
      threshold: THRESHOLD,
      runs: RUNS,
      samples_per_group: SAMPLES,
      // Which number decides, and what each column actually is (#909). Consumer
      // scripts must not treat `t_welch` as a synonym for `t`.
      decision_statistic: {
        field: DECISION_STATISTIC,
        kind: 'trimmed-welch',
        trim_fraction: TRIM_FRACTION,
        label: STATISTIC_LABELS.t,
      },
      statistics: { t: STATISTIC_LABELS.t, t_welch: STATISTIC_LABELS.t_welch },
      tests: results.map((r) => ({
        name: r.name,
        batch: r.batch,
        samples: r.samples,
        t: r.t,
        t_median: r.t_median,
        t_max: r.t_max,
        t_welch_median: r.t_welch_median,
        t_welch_max: r.t_welch_max,
        control_max: r.control_max,
        breaches: r.breaches,
        t_welch_breaches: r.t_welch_breaches,
        verdict_conflict: r.verdict_conflict,
        verdict_reason: r.verdict_reason,
        reason_code: r.reason_code,
        statistic_disagreements: r.statistic_disagreements,
        status: r.status,
        leak: r.status === 'fail',
        runs: r.runs,
      })),
      leaks: failed.map((r) => r.name),
      inconclusive: inconclusive.map((r) => r.name),
    };
    const fsm = await import('node:fs');
    fsm.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    console.log('\nJSON report written to ' + outPath);
  }

  process.exit(failed.length > 0 || inconclusive.length > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
