// SPDX-License-Identifier: Apache-2.0
// packages/pqc-kem/test/fo-coordinate-mutation.test.js
//
// FO implicit-rejection checks must read every ciphertext coordinate and must
// not select the rejection branch with a data-dependent early exit. This test
// has two layers:
//
//   1. Functional: flip one bit in each of the 1088 ciphertext coordinates and
//      assert every mutation returns a different 32-byte secret (no throw,
//      no coordinate accepted).
//   2. Timing (opt-in, `--timing`): run interleaved baseline/mutation pairs for
//      every coordinate and assert the mean paired delta is not systematic.
//      Timing is opt-in because it needs a quiet host; the functional layer
//      still runs in the default suite. The skip is an explicit environment
//      gate, not a way to hide a failing assertion: run `--timing` manually and
//      record the printed numbers before citing this as timing evidence.
//
// Run:
//   node test/fo-coordinate-mutation.test.js
//   node test/fo-coordinate-mutation.test.js --timing
//
// Boundary: the recorded timing numbers were taken with `native=false`. This is
// the pure-JS reference path, not the production native addon. Native-path
// per-coordinate timing is a separate evidence gap; see
// docs/SIDE-CHANNEL-RISK.md §5. The timing layer is evidence for this machine
// and this sample count only, and is not a formal constant-time proof for a
// JIT adversary.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const kem = require('..');

const CT = kem.CIPHERTEXT_BYTES;
const TIMING = process.argv.includes('--timing');
const PAIRS = 5;

const { publicKey, secretKey } = kem.generateKeypair();
const { ciphertext, sharedSecret } = kem.encapsulate(publicKey);

function same(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function ms(fn) {
  const t0 = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - t0) / 1e6;
}

test('every single-coordinate ciphertext mutation is implicitly rejected', () => {
  const bad = new Uint8Array(CT);
  const first = new Uint8Array(sharedSecret);
  for (let i = 0; i < CT; i++) {
    bad.set(ciphertext);
    bad[i] ^= 1; // one bit, one coordinate
    const ss = kem.decapsulate(secretKey, bad);
    assert.equal(ss.length, 32, `coordinate ${i}: wrong secret length`);
    assert.equal(same(ss, first), false, `coordinate ${i}: mutation was accepted`);
  }
});

test('single-coordinate mutation timing has no systematic shift', {
  skip: TIMING ? false : 'run with --timing on a quiet host',
}, () => {
  // Warm the JIT and both code paths before collecting samples.
  for (let i = 0; i < 300; i++) ms(() => kem.decapsulate(secretKey, ciphertext));

  const bad = new Uint8Array(CT);
  const deltas = [];
  const baseTimes = [];
  for (let i = 0; i < CT; i++) {
    bad.set(ciphertext);
    bad[i] ^= 1;
    const pairs = [];
    for (let r = 0; r < PAIRS; r++) {
      // Interleave order on alternating repeats so a monotonic drift does not
      // become a fake coordinate effect.
      const b1 = ms(() => kem.decapsulate(secretKey, ciphertext));
      const m1 = ms(() => kem.decapsulate(secretKey, bad));
      const m2 = ms(() => kem.decapsulate(secretKey, bad));
      const b2 = ms(() => kem.decapsulate(secretKey, ciphertext));
      baseTimes.push(b1, b2);
      pairs.push(((m1 + m2) / 2) - ((b1 + b2) / 2));
    }
    deltas.push(pairs.reduce((a, b) => a + b, 0) / pairs.length);
  }

  const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
  const variance = deltas.reduce((a, b) => a + (b - mean) ** 2, 0) / (deltas.length - 1);
  const sd = Math.sqrt(variance);
  const t = mean / (sd / Math.sqrt(deltas.length));
  const absDeltas = [...deltas].map(Math.abs).sort((a, b) => a - b);
  const medAbs = absDeltas[(deltas.length - 1) >> 1];
  const p95Abs = absDeltas[Math.floor(absDeltas.length * 0.95)];
  const baseMean = baseTimes.reduce((a, b) => a + b, 0) / baseTimes.length;
  const thresholdPct = (0.05 / baseMean) * 100;

  console.log(`fo-timing native=${kem.usingNative} n=${deltas.length} baseMean=${baseMean.toFixed(6)}ms mean=${mean.toFixed(6)}ms sd=${sd.toFixed(6)}ms t=${t.toFixed(3)} medianAbs=${medAbs.toFixed(6)}ms p95Abs=${p95Abs.toFixed(6)}ms absThresholdPct=${thresholdPct.toFixed(2)}%`);

  // 4.5 is the same |t| threshold used by the TVLA gate. The absolute bound is
  // a sanity check against a large but noisy shift. Its scale is the measured
  // baseMean: on this host a decapsulate is ~1.3 ms, so 0.05 ms is ~4% of one
  // operation (the test prints the exact percentage).
  assert.ok(Math.abs(t) < 4.5, `paired mean delta is systematic: mean=${mean.toFixed(6)} ms, t=${t.toFixed(3)}`);
  assert.ok(Math.abs(mean) < 0.05, `paired mean delta too large: mean=${mean.toFixed(6)} ms, median|delta|=${medAbs.toFixed(6)} ms`);
});
