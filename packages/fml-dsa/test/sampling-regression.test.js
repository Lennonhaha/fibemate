// SPDX-License-Identifier: GPL-3.0-only
// fml-dsa/test/sampling-regression.test.js
//
// Regression guard for src/core/sampling.js. It has two halves on purpose:
//
//   1. Contract: the rejection thresholds and loop bounds are the sampler's
//      "precision matrix". A property test cannot see a threshold that is
//      still in range but biased (for example changing eta=2's `n < 15` to
//      `n < 16`), so the literals are pinned here. Editing them turns this
//      test red and forces the change to be reviewed as a security change.
//   2. Property: every coefficient is an integer inside its FIPS 204 range,
//      every polynomial has exactly N coefficients, and the same seed gives
//      the same output. A truncated read or an off-by-one loop shows up as
//      NaN/undefined, a short array, or a non-deterministic result.
//
// It does not test the distribution, and it does not claim the sampler is
// unbiased. Those need a statistical test with a stated sample size.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expandA, expandS, expandMask } from '../src/core/sampling.js';
import { Q, N, MLDSA_PARAMS } from '../src/core/params.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.join(here, '..', 'src', 'core', 'sampling.js');
const source = fs.readFileSync(sourcePath, 'utf8');

let passed = 0;
let failed = 0;

function check(label, condition, detail) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${label}${detail ? ' — ' + detail : ''}`);
  }
}

function sameIntArray(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// --- 1. Contract -----------------------------------------------------------

const contracts = [
  ['RejNTTPoly reads 23 bits', /&\s*0x7FFFFF/],
  ['RejNTTPoly accepts only t < Q', /if\s*\(\s*t\s*<\s*Q\s*\)/],
  ['RejNTTPoly fills exactly N coefficients', /idx\s*<\s*N/],
  ['RejBoundedPoly eta=2 accepts n < 15', /n\s*<\s*15\s*\?\s*2\s*-\s*\(\s*n\s*%\s*5\s*\)\s*:\s*false/],
  ['RejBoundedPoly eta=4 accepts n < 9', /n\s*<\s*9\s*\?\s*4\s*-\s*n\s*:\s*false/],
  ['RejBoundedPoly fills exactly 256 coefficients', /while\s*\(\s*j\s*<\s*256\s*\)/],
  ['RejBoundedPoly refills the 168-byte SHAKE rate', /pos\s*>=\s*buf\.length[\s\S]{0,80}xof\.xofInto\(buf\)/],
];

for (const [label, re] of contracts) {
  check('contract: ' + label, re.test(source));
}

// Parameter pins: a changed modulus, dimension or eta is a different scheme.
check('params: Q is 8380417', Q === 8380417, String(Q));
check('params: N is 256', N === 256, String(N));
for (const name of ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87']) {
  const p = MLDSA_PARAMS[name];
  check(`params: ${name} has eta in {2,4}`, p && (p.eta === 2 || p.eta === 4), p && String(p.eta));
  check(`params: ${name} has gamma1 > 0`, p && Number.isInteger(p.gamma1) && p.gamma1 > 0);
}

// --- 2. Property -----------------------------------------------------------

function assertPoly(label, poly, min, max) {
  check(`${label}: length ${N}`, poly.length === N, String(poly.length));
  let bad = 0;
  let firstBad = null;
  for (let i = 0; i < poly.length; i++) {
    const c = poly[i];
    if (!Number.isInteger(c) || c < min || c > max) {
      bad++;
      if (firstBad === null) firstBad = { i, c };
    }
  }
  check(`${label}: all coefficients integers in [${min},${max}]`, bad === 0, firstBad && JSON.stringify(firstBad));
}

for (const name of ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87']) {
  const p = MLDSA_PARAMS[name];
  const rho = new Uint8Array(32).fill(0x5a);
  const rhoPrime = new Uint8Array(64).fill(0xa5);
  const mu = new Uint8Array(64).fill(0x3c);

  const a = expandA(rho, name);
  check(`${name}: expandA returns k rows`, a.length === p.k, String(a.length));
  check(`${name}: expandA returns l columns`, a.every((row) => row.length === p.l));
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < a[i].length; j++) {
      assertPoly(`${name}: A[${i}][${j}]`, a[i][j], 0, Q - 1);
    }
  }

  const a2 = expandA(rho, name);
  check(`${name}: expandA is deterministic`, a.every((row, i) => row.every((poly, j) => sameIntArray(poly, a2[i][j]))));

  const s = expandS(rhoPrime, name);
  check(`${name}: expandS returns l+k polynomials`, s.length === p.l + p.k, String(s.length));
  for (let i = 0; i < s.length; i++) assertPoly(`${name}: s[${i}]`, s[i], -p.eta, p.eta);

  // Acceptance bits: eta=2 must never emit ±3, eta=4 must never emit ±5.
  const all = s.flatMap((poly) => Array.from(poly));
  check(`${name}: eta boundary reached at -${p.eta}`, all.includes(-p.eta));
  check(`${name}: eta boundary reached at +${p.eta}`, all.includes(p.eta));
  check(`${name}: no coefficient outside eta`, all.every((c) => Math.abs(c) <= p.eta));

  const y = expandMask(mu, 0, name);
  check(`${name}: expandMask returns l polynomials`, y.length === p.l, String(y.length));
  for (let i = 0; i < y.length; i++) assertPoly(`${name}: y[${i}]`, y[i], -(p.gamma1 - 1), p.gamma1 - 1);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
