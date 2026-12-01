// SPDX-License-Identifier: GPL-3.0-only
// scripts/tvla-probe.cjs — measure the ruler, not the cipher.
//
// Why this exists (2026-12-01): the same branchless NTT measures |t| = 0.49 on a
// Windows laptop and |t| = 4.98 on a hosted Linux runner, with identical code,
// identical sample size and a control group that stays below 0.6 in both places.
// Two explanations fit that pair of numbers:
//
//   1. the implementation leaks on one platform and not the other, or
//   2. the harness measures something else on a shared runner, e.g. the working
//      set of each group (the NTT test compares one hot 1 KB array against 20
//      rotating arrays, so the two groups differ in more than their contents).
//
// This probe separates them without touching cryptography or the gate. Two arms:
//
//   same-inputs  A and A' are both "20 random polynomials, cycled". Identical
//                distribution, identical working set, different closures. Any
//                |t| here is the ruler talking, because there is no secret to leak.
//   value-only   both arms cycle 20 preallocated arrays, so the working set is the
//                same; A's twenty hold one fixed polynomial, B's hold twenty
//                different ones. Only the coefficients differ.
//   cache-asym   A is one fixed polynomial reused, B is 20 rotating polynomials —
//                the shape the real NTT test uses. If |t| jumps here but not in
//                same-inputs, the difference is footprint, not coefficients.
//
// Why paired (2026-12-01, second run): the first probe ran the interleaved
// protocol and reported same-inputs |t| = 3.19 with a control of 8.26 — a control
// group crossing 4.5 means the ruler could not separate two identical
// distributions on that host. Paired sampling measures A and B microseconds
// apart, alternating which one goes first, and tests the differences. Drift,
// turbo transitions and cache evictions then hit both members of a pair instead
// of one group, so they cancel in the difference instead of inflating the
// denominator.
//
// This script never fails: it prints measurements and always exits 0. It is not
// a gate and must not be wired into one.
//
// Usage:
//   node scripts/tvla-probe.cjs [--runs=3] [--samples=5000] [--mode=paired|interleaved] [--json-out=<path>]

'use strict';

const fs = require('node:fs');
const {
  median,
  sampleInterleaved,
  samplePaired,
  trimmedPaired,
  trimmedWelch,
} = require('./lib/tvla-stats.cjs');

function argNumber(name, fallback) {
  const flag = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (!flag) return fallback;
  const v = Number(flag.slice(name.length + 3));
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const RUNS = Math.max(1, Math.floor(argNumber('runs', 3)));
const SAMPLES = Math.max(100, Math.floor(argNumber('samples', 5000)));
const modeFlag = process.argv.find((a) => a.startsWith('--mode='));
const MODE = modeFlag ? modeFlag.slice('--mode='.length) : 'paired';
if (MODE !== 'paired' && MODE !== 'interleaved') {
  console.error('--mode must be paired or interleaved');
  process.exit(2);
}
const jsonFlag = process.argv.find((a) => a.startsWith('--json-out='));
const JSON_OUT = jsonFlag ? jsonFlag.slice('--json-out='.length) : null;

function randomPolys(count, N, Q) {
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const p = new Int32Array(N);
    for (let j = 0; j < N; j += 1) p[j] = Math.floor(Math.random() * Q);
    out.push(p);
  }
  return out;
}

async function main() {
  const { ntt } = await import('../packages/fml-dsa/src/core/ntt.js');
  const { Q, N } = await import('../packages/fml-dsa/src/core/params.js');

  const fixed = new Int32Array(N);
  for (let i = 0; i < N; i += 1) fixed[i] = (i * 7919 + 104729) % Q;

  const cycler = () => {
    const pool = randomPolys(20, N, Q);
    let i = 0;
    return () => ntt(pool[i++ % pool.length]);
  };

  // value-only: A cycles twenty arrays that all hold the same coefficients, B
  // cycles twenty that hold different ones. Both traverse the same twenty
  // addresses in the same order, so the working set is identical and only the
  // values differ. This is the arm that answers "does the value matter", which
  // cache-asym cannot: there A touches one array and B touches twenty.
  const fixedPool = () => {
    const pool = [];
    for (let i = 0; i < 20; i += 1) pool.push(Int32Array.from(fixed));
    let i = 0;
    return () => ntt(pool[i++ % pool.length]);
  };

  const arms = [
    {
      name: 'same-inputs',
      note: "A and A' both cycle 20 random polynomials",
      makeA: cycler,
      makeB: cycler,
    },
    {
      name: 'value-only',
      note: 'A cycles 20 copies of one poly, B cycles 20 different ones',
      makeA: fixedPool,
      makeB: cycler,
    },
    {
      name: 'cache-asym',
      note: 'A is one fixed polynomial, B cycles 20 random ones',
      makeA: () => () => ntt(fixed),
      makeB: cycler,
    },
  ];

  const report = { protocol: { runs: RUNS, samples: SAMPLES, mode: MODE }, arms: [] };
  console.log('TVLA probe — measuring the ruler, not the cipher\n');
  console.log(`  protocol: ${RUNS} run(s), ${SAMPLES} pairs/run, ${MODE}\n`);

  for (const arm of arms) {
    const runs = [];
    for (let r = 0; r < RUNS; r += 1) {
      let t;
      let control;
      let deltaMeanNs = null;
      if (MODE === 'paired') {
        const a = arm.makeA();
        const b = arm.makeB();
        samplePaired(a, b, Math.min(2000, SAMPLES), { offset: r }); // discarded warm pass
        const signal = trimmedPaired(samplePaired(a, b, SAMPLES, { offset: r }).diffs);
        const c1 = arm.makeA();
        const c2 = arm.makeA();
        const ctrl = trimmedPaired(samplePaired(c1, c2, SAMPLES, { offset: r }).diffs);
        t = signal.t;
        control = ctrl.t;
        deltaMeanNs = Number(signal.mean.toFixed(1));
      } else {
        const fns = { A: arm.makeA(), Ap: arm.makeA(), B: arm.makeB() };
        sampleInterleaved(fns, Math.min(2000, SAMPLES), r);
        const groups = sampleInterleaved(fns, SAMPLES, r);
        t = trimmedWelch(groups.A, groups.B).t;
        control = trimmedWelch(groups.A, groups.Ap).t;
      }
      runs.push({
        t: Number(t.toFixed(4)),
        control: Number(control.toFixed(4)),
        delta_mean_ns: deltaMeanNs,
      });
    }
    const tValues = runs.map((x) => x.t);
    const controls = runs.map((x) => x.control);
    const row = {
      arm: arm.name,
      note: arm.note,
      t_median: Number(median(tValues).toFixed(4)),
      t_max: Number(Math.max(...tValues).toFixed(4)),
      control_max: Number(Math.max(...controls).toFixed(4)),
      runs,
    };
    report.arms.push(row);
    console.log(
      `  ${arm.name.padEnd(12)} median |t| = ${String(row.t_median).padStart(7)}  max = ${String(row.t_max).padStart(7)}  control = ${String(row.control_max).padStart(6)}   ${arm.note}`,
    );
  }

  console.log('\n  reading: |t| in same-inputs cannot come from a secret — there is none.');
  console.log('           If it also approaches the gate threshold, the gate is measuring the host.\n');

  if (JSON_OUT) {
    fs.writeFileSync(JSON_OUT, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log('  report: ' + JSON_OUT);
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error('probe failed to run: ' + (e && e.stack ? e.stack : e));
    process.exit(0); // still not a gate
  },
);
