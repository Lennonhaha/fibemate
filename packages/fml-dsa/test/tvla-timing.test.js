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

function timeNS(fn) {
  const t0 = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - t0);
}

function mean(s) {
  return s.reduce((a, v) => a + v, 0) / s.length;
}

function median(s) {
  const sorted = [...s].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function variance(s) {
  const m = mean(s);
  return s.reduce((acc, v) => acc + (v - m) ** 2, 0) / (s.length - 1);
}

/** Unpaired Welch t - the classic TVLA statistic. Kept for the report. */
function welchT(sA, sB) {
  const nA = sA.length;
  const nB = sB.length;
  const meanA = mean(sA);
  const meanB = mean(sB);
  const se = Math.sqrt(variance(sA) / nA + variance(sB) / nB);
  if (se === 0) return { t: 0, meanA, meanB };
  return { t: Math.abs(meanA - meanB) / se, meanA, meanB };
}

/**
 * Symmetric trim: keep the middle 99% of a timing sample.
 *
 * At ~100 ns per call a single GC pause or scheduler preemption lands as a
 * millisecond outlier and inflates the standard deviation by 5x. Trimming both
 * tails keeps the location shift a leak produces while removing the spikes.
 */
function trimBoth(arr, frac) {
  const sorted = [...arr].sort((a, b) => a - b);
  const cut = Math.floor(sorted.length * frac);
  return sorted.slice(cut, sorted.length - cut);
}

function trimmedWelch(x, y, trim = 0.005) {
  const tx = trimBoth(x, trim);
  const ty = trimBoth(y, trim);
  const w = welchT(tx, ty);
  return { t: w.t, meanA: w.meanA, meanB: w.meanB, dropped: x.length + y.length - tx.length - ty.length };
}

// All six orders: every group occupies each position exactly once per cycle,
// so no group gets a fixed first/last advantage.
const ORDERS = [
  ['A', 'Ap', 'B'],
  ['A', 'B', 'Ap'],
  ['B', 'A', 'Ap'],
  ['B', 'Ap', 'A'],
  ['Ap', 'A', 'B'],
  ['Ap', 'B', 'A'],
];

const CHUNK = 100;

/**
 * Measure all groups in short interleaved chunks.
 *
 * Block designs are invalid for wall-clock timing: a 5,000-sample block runs at
 * a different CPU frequency than the next one, and with n that large even 0.5%
 * drift produces |t| > 10. That is what the old harness was measuring - and why
 * the same test read 58, 78 and 85 on three runs.
 */
function sampleInterleaved(fns, n, offset) {
  const keys = Object.keys(fns);
  for (const key of keys) {
    for (let i = 0; i < Math.max(50, n * 0.02); i++) fns[key]();
  }
  const out = {};
  for (const key of keys) out[key] = new Float64Array(n);
  for (let start = 0; start < n; start += CHUNK) {
    const order = ORDERS[(Math.floor(start / CHUNK) + offset) % ORDERS.length];
    const end = Math.min(n, start + CHUNK);
    for (let i = start; i < end; i++) {
      for (const key of order) out[key][i] = timeNS(fns[key]);
    }
  }
  const groups = {};
  for (const key of keys) groups[key] = Array.from(out[key]);
  return groups;
}

function measure(test) {
  const runs = [];
  for (let r = 0; r < RUNS; r++) {
    test.warmup();
    const fns = { A: test.makeA(), Ap: test.makeA(), B: test.makeB() };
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
    });
  }

  const tValues = runs.map((r) => r.t);
  const controlValues = runs.map((r) => r.control);
  const breaches = tValues.filter((t) => t > THRESHOLD).length;
  const needed = Math.floor(RUNS / 2) + 1;
  const controlMax = Math.max(...controlValues);

  let status;
  if (controlMax > THRESHOLD) status = 'inconclusive';
  else if (breaches >= needed) status = 'fail';
  else status = 'pass';

  return {
    name: test.name,
    samples: SAMPLES * RUNS,
    status,
    t: Number(median(tValues).toFixed(4)),
    t_median: Number(median(tValues).toFixed(4)),
    t_max: Number(Math.max(...tValues).toFixed(4)),
    t_welch_median: Number(median(runs.map((r) => r.t_welch)).toFixed(4)),
    control_max: Number(controlMax.toFixed(4)),
    breaches,
    runs,
  };
}

// ---------------------------------------------------------------- test cases
// Each test exposes makeA() / makeB() factories: the control group needs its own
// closure so stateful input cursors do not interleave between A and A'.

// T1: NTT - fixed (realistic) vs random polynomials
function nttTest() {
  const fixedPoly = new Int32Array(N);
  for (let i = 0; i < N; i++) fixedPoly[i] = (i * 7919 + 104729) % Q;

  const randomPolys = Array.from({ length: 20 }, () => {
    const p = new Int32Array(N);
    for (let j = 0; j < N; j++) p[j] = Math.floor(Math.random() * Q);
    return p;
  });

  return {
    name: 'NTT',
    makeA: () => () => ntt(fixedPoly),
    makeB: () => {
      let i = 0;
      return () => {
        const p = randomPolys[i % randomPolys.length];
        i++;
        return ntt(p);
      };
    },
    warmup: () => {
      for (let i = 0; i < 500; i++) {
        ntt(fixedPoly);
        ntt(randomPolys[i % randomPolys.length]);
      }
    },
  };
}

// T2: modMul (Barrett) - small vs large first operand
function modMulTest() {
  const pSmall = Array.from({ length: 100 }, () => [Math.floor(Math.random() * 100), Math.floor(Math.random() * Q)]);
  const pLarge = Array.from({ length: 100 }, () => [Q - Math.floor(Math.random() * 100) - 1, Math.floor(Math.random() * Q)]);

  const cursor = (pool) => {
    let i = 0;
    return () => {
      const p = pool[i % pool.length];
      i++;
      return modMul(p[0], p[1]);
    };
  };

  return {
    name: 'modMul (Barrett)',
    makeA: () => cursor(pSmall),
    makeB: () => cursor(pLarge),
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

  return {
    name: 'ctAdd+ctSub',
    makeA: () => cursor(pNoOver),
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
function invNttTest() {
  const fixedPoly = new Int32Array(N);
  for (let i = 0; i < N; i++) fixedPoly[i] = (i * 7919 + 104729) % Q;
  const fixedNtt = ntt(fixedPoly);

  const randomNtts = Array.from({ length: 20 }, () => {
    const p = new Int32Array(N);
    for (let j = 0; j < N; j++) p[j] = Math.floor(Math.random() * Q);
    return ntt(p);
  });

  return {
    name: 'invNTT',
    makeA: () => () => invNtt(fixedNtt),
    makeB: () => {
      let i = 0;
      return () => {
        const p = randomNtts[i % randomNtts.length];
        i++;
        return invNtt(p);
      };
    },
    warmup: () => {
      for (let i = 0; i < 500; i++) {
        invNtt(fixedNtt);
        invNtt(randomNtts[i % randomNtts.length]);
      }
    },
  };
}

function label(status) {
  return status === 'fail' ? 'FAIL' : status === 'inconclusive' ? 'INCONCLUSIVE' : 'OK  ';
}

async function main() {
  console.log(`fml-dsa TVLA v4.1 - threshold |t| > ${THRESHOLD}, ${RUNS} run(s), ${SAMPLES} samples/group`);
  console.log(`Node ${process.version} | platform=${process.platform} | Q=${Q} N=${N}\n`);

  const results = [nttTest(), modMulTest(), ctOpsTest(), invNttTest()].map(measure);

  for (const r of results) {
    console.log(`${r.name}`);
    for (let i = 0; i < r.runs.length; i++) {
      const run = r.runs[i];
      console.log(
        `  run ${i + 1}: |t|=${String(run.t).padStart(7)}  welch=${String(run.t_welch).padStart(7)}  control|t|=${String(run.control).padStart(6)}  dmean=${run.delta_mean_ns}ns  trimmed=${run.dropped}`,
      );
    }
    console.log(
      `  => ${label(r.status)}  median=${r.t_median}  max=${r.t_max}  control_max=${r.control_max}  breaches=${r.breaches}/${r.runs.length}\n`,
    );
  }

  console.log(`${'='.repeat(64)}`);
  console.log('SUMMARY');
  for (const r of results) {
    console.log(`  ${label(r.status)}  ${r.name.padEnd(20)} median |t|= ${String(r.t_median).padStart(7)}  max=${r.t_max}`);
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
      protocol: 'interleaved-paired-v4.1',
      node: process.version,
      platform: process.platform,
      threshold: THRESHOLD,
      runs: RUNS,
      samples_per_group: SAMPLES,
      tests: results.map((r) => ({
        name: r.name,
        samples: r.samples,
        t: r.t,
        t_median: r.t_median,
        t_max: r.t_max,
        t_welch_median: r.t_welch_median,
        control_max: r.control_max,
        breaches: r.breaches,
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
