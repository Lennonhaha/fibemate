// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
// Tests for the paired protocol added in v5. Arithmetic only: no crypto, no timing
// thresholds, so this suite is deterministic on any machine.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { pairedT, trimmedPaired, samplePaired } = require('./tvla-stats.cjs');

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
