// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
// Tests for the paired protocol added in v5. Arithmetic only: no crypto, no timing
// thresholds, so this suite is deterministic on any machine.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { pairedT, trimmedPaired, samplePaired, quantile, lag1Autocorr, effectiveNAr1, sampleDiagnostics } = require('./tvla-stats.cjs');

test('pairedT: a constant difference has no variance and reports t = 0', () => {
  const r = pairedT([5, 5, 5, 5]);
  assert.strictEqual(r.sd, 0);
  assert.strictEqual(r.t, 0);
  assert.strictEqual(r.mean, 5);
  assert.strictEqual(r.n, 4);
});

test('pairedT: symmetric differences cancel to zero', () => {
  const r = pairedT([1, -1, 1, -1, 1, -1]);
  assert.ok(r.t < 1e-12, `expected ~0, got ${r.t}`);
});

test('pairedT: a steady offset is significant even with noise', () => {
  const diffs = [10, 11, 9, 10.5, 10.2, 9.8, 10.1];
  const r = pairedT(diffs);
  assert.ok(r.t > 20, `expected a large t, got ${r.t}`);
  assert.ok(r.mean > 0);
});

test('pairedT: fewer than two pairs cannot be judged', () => {
  assert.deepStrictEqual(pairedT([]), { t: 0, mean: 0, sd: 0, n: 0 });
  const one = pairedT([7]);
  assert.strictEqual(one.t, 0);
  assert.strictEqual(one.n, 1);
});

test('trimmedPaired: drops the configured fraction from both tails', () => {
  const diffs = [];
  for (let i = 0; i < 1000; i += 1) diffs.push(1);
  diffs[0] = 1e6;
  diffs[999] = -1e6;
  const r = trimmedPaired(diffs, 0.005);
  assert.strictEqual(r.dropped, 10); // 5 from each tail
});

test('quantile: nearest-rank on unsorted input, without mutating it', () => {
  const x = [5, 1, 4, 2, 3];
  assert.strictEqual(quantile(x, 0.5), 3);
  assert.strictEqual(quantile(x, 0), 1);
  assert.strictEqual(quantile(x, 1), 5);
  assert.strictEqual(quantile(x, 0.99), 5);
  assert.deepStrictEqual(x, [5, 1, 4, 2, 3]);
});

test('lag1Autocorr: constant series has zero variance and reports 0', () => {
  assert.strictEqual(lag1Autocorr([7, 7, 7, 7]), 0);
});

test('lag1Autocorr: alternating series is strongly negative', () => {
  // Finite-sample lag-1 on a perfect alternation lands near -1 but not on it.
  const r = lag1Autocorr([1, -1, 1, -1, 1, -1, 1, -1]);
  assert.ok(r < -0.8, `expected strongly negative, got ${r}`);
});

test('lag1Autocorr: a slow ramp is strongly positive', () => {
  const ramp = Array.from({ length: 50 }, (_, i) => i);
  assert.ok(lag1Autocorr(ramp) > 0.9);
});

test('effectiveNAr1: rho 0 keeps n, rho 0.5 cuts it to a third', () => {
  assert.strictEqual(effectiveNAr1(20000, 0), 20000);
  assert.strictEqual(effectiveNAr1(20000, 0.5), 6667);
  // Clamped so a pathological rho cannot produce a divide-by-zero or a
  // negative count, and capped so it never claims more data than was measured.
  assert.ok(effectiveNAr1(20000, 1) >= 1);
  assert.strictEqual(effectiveNAr1(20000, -1), 20000);
});

test('sampleDiagnostics: separates a burst from a location shift', () => {
  // Two series with the same median and the same 5% tail, one of which has a
  // handful of microsecond outliers. The burst series must show it in sd and
  // count_gt_1us while the median barely moves - that is the distinction a red
  // gate report could not previously express.
  const clean = Array.from({ length: 1000 }, (_, i) => 100 + (i % 2));
  const burst = [...clean];
  for (let i = 0; i < 5; i += 1) burst[i * 100] = 5000;

  const a = sampleDiagnostics(clean);
  const b = sampleDiagnostics(burst);
  assert.strictEqual(a.count_gt_1us, 0);
  assert.strictEqual(b.count_gt_1us, 5);
  assert.ok(b.sd_ns > a.sd_ns * 10, `sd should explode: ${a.sd_ns} -> ${b.sd_ns}`);
  assert.ok(Math.abs(b.median_ns - a.median_ns) < 2, 'median should survive five outliers');
  assert.strictEqual(a.n, 1000);
  assert.ok(a.effective_n_ar1_estimate <= 1000);
});

test('sampleDiagnostics: empty input does not throw', () => {
  const d = sampleDiagnostics([]);
  assert.strictEqual(d.n, 0);
  assert.strictEqual(d.lag1, 0);
});

test('samplePaired: returns one difference per pair and finite statistics', () => {
  let a = 0;
  let b = 0;
  const r = samplePaired(() => { a += 1; }, () => { b += 1; }, 200, { warmup: 10 });
  assert.strictEqual(r.diffs.length, 200);
  assert.strictEqual(r.n, 200);
  assert.ok(Number.isFinite(r.t));
  assert.strictEqual(a, 210); // warmup calls the function too
  assert.strictEqual(b, 210);
});
