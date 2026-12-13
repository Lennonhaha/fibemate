// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * Which half of the NTT test's A-vs-B difference is real?
 *
 * The TVLA harness compares one fixed polynomial against a pool of 20 random
 * ones. That comparison changes two things at once:
 *
 *   1. the values under test (fixed vs random), and
 *   2. the working set (1 KB always resident vs 20 KB cycled).
 *
 * A difference in (2) is a property of the cache, not of the algorithm, and no
 * amount of extra samples turns it into a leak claim. This probe holds the
 * working set fixed and asks the only question a TVLA arm is entitled to ask:
 * do the values change the timing?
 *
 *   A1  : 1 fixed poly            (1 KB, hot)        - what the gate uses as A
 *   A20 : 20 fixed polys cycled   (20 KB, matches B) - the matched arm
 *   B20 : 20 random polys cycled  (20 KB)            - what the gate uses as B
 *
 * All three are measured in one interleaved pass, so every arm sees the same
 * host state. Two paired statistics come out of the same samples:
 *
 *   A1  - B20 : footprint + values   (the gate's current comparison)
 *   A20 - B20 : values only          (the comparison a leak claim needs)
 *
 * Usage: node scripts/tvla-arm-probe.cjs [--samples=4000] [--json=out.json] [--welch]
 * Exit codes: 0 probe ran / 2 bad argument
 */
'use strict';

const path = require('path');
const { pathToFileURL } = require('url');
const { trimmedPaired, trimmedWelch, welchT } = require('./lib/tvla-stats.cjs');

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

const SAMPLES = Math.floor(argNumber('samples', 4000));
const Q = 8380417;
const N = 256;

function timeNS(fn) {
  const t0 = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - t0);
}

function makePoly(f) {
  const p = new Int32Array(N);
  for (let i = 0; i < N; i++) p[i] = f(i);
  return p;
}

const ORDERS = [
  ['A1', 'A20', 'B20'],
  ['A1', 'B20', 'A20'],
  ['B20', 'A1', 'A20'],
  ['B20', 'A20', 'A1'],
  ['A20', 'A1', 'B20'],
  ['A20', 'B20', 'A1'],
];

(async () => {
  const mod = await import(pathToFileURL(path.resolve(__dirname, '../packages/fml-dsa/src/core/ntt.js')).href);
  const ntt = mod.ntt;

  const fixed20 = Array.from({ length: 20 }, (_, k) => makePoly((i) => (i * 7919 + 104729 + k) % Q));
  const rand20 = Array.from({ length: 20 }, () => makePoly(() => Math.floor(Math.random() * Q)));
  const cursor = (pool) => {
    let i = 0;
    return () => ntt(pool[i++ % pool.length]);
  };
  const arms = {
    A1: () => ntt(fixed20[0]),
    A20: cursor(fixed20),
    B20: cursor(rand20),
  };

  for (let i = 0; i < 300; i++) for (const k of ORDERS[i % 6]) arms[k]();

  const dFoot = new Array(SAMPLES);
  const dValue = new Array(SAMPLES);
  // --welch: keep the per-arm samples from the *same* pass, so the two
  // estimators can be compared on identical data instead of across runs. See
  // #937: a paired t of 0.5 next to a trimmed-Welch t of 50 in one process is
  // the difference between "the arms match" and "the statistic inflates".
  const WELCH = process.argv.includes('--welch');
  const rawA20 = WELCH ? new Array(SAMPLES) : null;
  const rawB20 = WELCH ? new Array(SAMPLES) : null;
  for (let i = 0; i < SAMPLES; i++) {
    const t = {};
    for (const k of ORDERS[i % 6]) t[k] = timeNS(arms[k]);
    dFoot[i] = t.A1 - t.B20;
    dValue[i] = t.A20 - t.B20;
    if (WELCH) {
      rawA20[i] = t.A20;
      rawB20[i] = t.B20;
    }
  }

  const foot = trimmedPaired(dFoot);
  const value = trimmedPaired(dValue);
  const round = (x, d = 2) => Number(x.toFixed(d));

  console.log(`tvla arm probe  samples=${SAMPLES}  node=${process.version}  platform=${process.platform}`);
  console.log(`  A1  - B20  (footprint + values)  t=${round(foot.t)}  mean=${round(foot.mean, 1)} ns  sd=${round(foot.sd, 1)} ns`);
  console.log(`  A20 - B20  (values only)         t=${round(value.t)}  mean=${round(value.mean, 1)} ns  sd=${round(value.sd, 1)} ns`);
  console.log('');
  console.log('reading: if A1-B20 is large and A20-B20 is not, the gate is measuring the');
  console.log('working set. If both are large, the values themselves cost time.');

  // Same data, second estimator. Per-call rotation, not the gate's 100-call
  // chunks: if these two disagree, the disagreement is the statistic, not the
  // sampling design.
  let welch = null;
  if (WELCH) {
    const tw = trimmedWelch(rawA20, rawB20);
    const uw = welchT(rawA20, rawB20);
    welch = { t: tw.t, t_untrimmed: uw.t, mean_a_ns: tw.meanA, mean_b_ns: tw.meanB };
    console.log('\ntvla arm probe  --welch  (same samples, per-call interleave)');
    console.log(
      `  A20 vs B20  trimmed Welch  t=${round(tw.t)}  mean_a=${round(tw.meanA, 1)}  mean_b=${round(tw.meanB, 1)} ns`,
    );
    console.log(`  A20 vs B20  untrimmed      t=${round(uw.t)}`);
    console.log(`  A20 - B20   paired         t=${round(value.t)}  mean=${round(value.mean, 1)} ns`);
    console.log('');
    console.log('reading: paired is robust to drift because it compares calls made');
    console.log('microseconds apart; Welch compares independent groups. A large gap');
    console.log('between them on identical samples means the estimator, not the arms.');
  }

  const jsonFlag = process.argv.find((a) => a.startsWith('--json='));
  if (jsonFlag) {
    require('fs').writeFileSync(
      jsonFlag.slice('--json='.length),
      JSON.stringify(
        {
          schema: 'tvla-arm-probe/v1',
          node: process.version,
          platform: process.platform,
          samples: SAMPLES,
          footprint_plus_value: { t: foot.t, mean_ns: foot.mean, sd_ns: foot.sd, n: foot.n, dropped: foot.dropped },
          value_only: { t: value.t, mean_ns: value.mean, sd_ns: value.sd, n: value.n, dropped: value.dropped },
          welch,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
  }
})();
