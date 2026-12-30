// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * #1050: per-arm resolution declarations for the four fml-dsa timing arms.
 *
 * The live gate judged every arm against one global delta_min of 25 ns. On a
 * hosted runner that number sits below the noise floor of every arm whose
 * sample is a single call: #1050 (run 50621812903, commit 3a09883, 20000
 * samples/group, 5 runs) measured floors of 314.14 ns (NTT), 1307.98 ns
 * (invNTT) and 365.82 ns (modMul, already a 200-call batch), so
 * `noise_floor < delta_min` was false for three of four arms and the gate could
 * only ever answer INCONCLUSIVE. ctAdd+ctSub cleared the floor (5.57 ns < 25 ns)
 * but its control crossed 4.5 (11.7444).
 *
 * The round-41 draft (sections 3.2/3.3) settles one declaration per arm:
 *
 *   arm                   per sample                  k    route
 *   ctAdd+ctSub           1 ctAdd + 1 ctSub           1    stabilise-control
 *   NTT                   1 ntt call                  1    natural-us-effect
 *   invNTT                1 invNtt call               1    natural-us-effect
 *   modMul (Barrett)      200 modMul calls (batch)    200  batch
 *
 * Every arm declares delta_min_declared_ns (the smallest per-sample effect it
 * claims to detect), delta_min_per_op_ns (per single operation, for comparison
 * only), the timer granularity the declaration assumes, and the calibration and
 * judging sample counts separately (n_cal != n_run; they are never mixed).
 *
 *   delta_min        = max(delta_min_declared, 2 * timer_granularity)
 *   single_op_equiv  = delta_min_declared / k
 *   delta_min_batched= k * delta_min_per_op   (route 2, modMul: 200 * 25 = 5000)
 *
 * The batch is not a way to inflate the line: single_op_equivalent_ns is
 * reported next to delta_min_batched_ns, so the per-operation claim (25 ns)
 * stays visible. Thresholds are not relaxed and verdict labels do not change:
 * the 4.5 statistic threshold, the FAIL floor `max(noise_floor, delta_min)` and
 * the PASS / FAIL / INCONCLUSIVE vocabulary are all untouched.
 *
 * An arm never borrows another arm's delta_min. A test name that is not
 * declared here returns null from armFor()/deltaMinNs() and the gate keeps its
 * --delta-min-ns fallback, so synthetic reports and older harness reports stay
 * judgeable without being mistaken for a declared arm.
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCHEMA = 'tvla-arm-policy/v1';

const ARMS = Object.freeze({
  'ctAdd+ctSub': Object.freeze({
    arm: 'ctAdd+ctSub',
    primitive: 'ctAdd, ctSub',
    per_sample: '1 ctAdd + 1 ctSub',
    k: 1,
    route: 'stabilise-control',
    // Floor 5.57 ns was already below 25 ns; the control crossed 4.5 (11.7444).
    // Route 1: stabilise the control at n=20000 and re-run; the batch is the
    // fallback only if the control cannot be held under 4.5.
    delta_min_declared_ns: 25,
    delta_min_per_op_ns: 25,
    timer_granularity_ns: 1,
    n_cal: 1200,
    n_run: 20000,
  }),
  NTT: Object.freeze({
    arm: 'NTT',
    primitive: 'ntt',
    per_sample: '1 ntt call',
    k: 1,
    route: 'natural-us-effect',
    // One ntt call is 71-78 us/op (docs/research/tvla-effect-floor.md §2).
    // 1 us is ~1.3-1.4% of the operation and sits above the 314.14 ns floor.
    delta_min_declared_ns: 1000,
    delta_min_per_op_ns: 1000,
    timer_granularity_ns: 1,
    n_cal: 1200,
    n_run: 20000,
  }),
  invNTT: Object.freeze({
    arm: 'invNTT',
    primitive: 'invNtt',
    per_sample: '1 invNtt call',
    k: 1,
    route: 'natural-us-effect',
    // A single invNtt call costs tens of microseconds; 2 us sits above the
    // measured 1307.98 ns floor with ~1.5x margin.
    delta_min_declared_ns: 2000,
    delta_min_per_op_ns: 2000,
    timer_granularity_ns: 1,
    n_cal: 1200,
    n_run: 20000,
  }),
  'modMul (Barrett)': Object.freeze({
    arm: 'modMul (Barrett)',
    primitive: 'modMul (Barrett reduction)',
    per_sample: '200 modMul calls (batch)',
    k: 200,
    route: 'batch',
    // The harness already batches k=200 Barrett reductions per sample (#942:
    // ~10 us a sample). 200 * 25 ns = 5000 ns sits above the 365.82 ns floor;
    // the single-op equivalent stays 25 ns.
    delta_min_declared_ns: 5000,
    delta_min_per_op_ns: 25,
    timer_granularity_ns: 1,
    n_cal: 1200,
    n_run: 20000,
  }),
});

// Files whose bytes define the measurement implementation a calibration record
// describes. Any edit to one of them changes the fingerprint and makes older
// calibration records stale (the draft's "calibration must be later than the
// last timer/measurement implementation change").
const IMPL_FILES = Object.freeze([
  'packages/fml-dsa/test/tvla-timing.test.js',
  'packages/fml-dsa/src/core/ntt.js',
  'packages/fml-dsa/src/core/modmul.js',
  'scripts/lib/tvla-stats.cjs',
  'scripts/lib/tvla-resolved.cjs',
  'scripts/lib/tvla-arm-policy.cjs',
  'scripts/tvla-live-gate.cjs',
]);

function armNames() {
  return Object.keys(ARMS);
}

function armFor(name) {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(ARMS, name) ? ARMS[name] : null;
}

function effectiveGranularity(arm, timerGranularityNs) {
  return Number.isFinite(timerGranularityNs) && timerGranularityNs > 0
    ? timerGranularityNs
    : arm.timer_granularity_ns;
}

/**
 * delta_min = max(delta_min_declared, 2 * timer_granularity) for a declared
 * arm, or null for an undeclared name (the caller keeps its own fallback).
 */
function deltaMinNs(name, timerGranularityNs) {
  const arm = armFor(name);
  if (!arm) return null;
  const tg = effectiveGranularity(arm, timerGranularityNs);
  return Math.max(arm.delta_min_declared_ns, 2 * tg);
}

/**
 * The full derivation for one arm, so a report can show every number that
 * produced delta_min instead of a bare constant.
 */
function deltaMinDerivation(name, timerGranularityNs) {
  const arm = armFor(name);
  if (!arm) return null;
  const tg = effectiveGranularity(arm, timerGranularityNs);
  return {
    arm: arm.arm,
    k: arm.k,
    per_sample: arm.per_sample,
    route: arm.route,
    delta_min_declared_ns: arm.delta_min_declared_ns,
    delta_min_per_op_ns: arm.delta_min_per_op_ns,
    single_op_equivalent_ns: arm.delta_min_declared_ns / arm.k,
    timer_granularity_ns: tg,
    delta_min_ns: Math.max(arm.delta_min_declared_ns, 2 * tg),
  };
}

function gcd(a, b) {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) {
    const r = x % y;
    x = y;
    y = r;
  }
  return x;
}

/**
 * Smallest step the platform clock reports, in ns (same estimator as
 * scripts/tvla-effect-floor-fixture.cjs: GCD of deltas from loops of varying
 * small lengths). A Linux runner answers 1; the Windows development host
 * answers 100.
 */
function measureTimerGranularityNs(rounds = 600) {
  let sink = 0;
  let seed = 0x2f6e2b1;
  let g = 0;
  for (let i = 0; i < rounds && g !== 1; i += 1) {
    const n = 5 + (i % 37);
    const t0 = process.hrtime.bigint();
    for (let j = 0; j < n; j += 1) seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const dt = Number(process.hrtime.bigint() - t0);
    sink = (sink + seed) >>> 0;
    if (dt > 0) g = gcd(g, dt);
  }
  // The spin result must reach an observable store or the loop could be elided.
  if (sink === 0xffffffff) g = g || 1;
  return g > 0 ? g : 1;
}

function implFingerprint(root) {
  const base = root || path.resolve(__dirname, '..', '..');
  const hash = crypto.createHash('sha256');
  for (const rel of IMPL_FILES) {
    hash.update(rel + '\0');
    hash.update(fs.readFileSync(path.join(base, rel)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

module.exports = {
  SCHEMA,
  ARMS,
  IMPL_FILES,
  armNames,
  armFor,
  deltaMinNs,
  deltaMinDerivation,
  measureTimerGranularityNs,
  implFingerprint,
};
