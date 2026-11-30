// SPDX-License-Identifier: GPL-3.0-only
// packages/fml-dsa/src/core/ntt.js
// Branchless NTT / invNTT for ML-DSA, matching the FIPS 204 §7.5 Algorithm 41/42
// butterfly order that @noble/post-quantum uses (DIF forward, DIT inverse,
// inverted butterflies, bit-reversal-major zeta table, F = 256^-1 mod Q).
//
// Why this exists (2026-11-30): the previous implementation delegated to
// noble's genCrystals NTT, whose Dilithium field is
//     mul: (a, b) => mod((a | 0) * (b | 0))
// i.e. a 46-bit product followed by `%`, plus a `result >= 0` branch inside
// mod(). Two groups of inputs hit those paths with different probability, and
// the interleaved TVLA harness measured |t| = 84-136 for the forward transform.
//
// This version keeps every intermediate below 2^24 (Smi):
//   add/sub  -> masked correction instead of a branch
//   mul      -> fixed 23-iteration shift-add ladder (see modmul.js), no `%`
//   indices  -> loop counters only, never derived from coefficients
// The transform is the same mathematical map, so the canonical [0,Q) output is
// byte-identical to noble's; that is asserted by the interop suite.

import { Q, N } from './params.js';
import { selftestConsole } from './selftest-log.js';

const ZETA = 1753;      // 512th primitive root of unity in Z_q[x]/(x^256+1)
const F = 8347681;      // 256^-1 mod Q, inverse-NTT normalisation

// zetas[i] = ZETA^bitRev8(i) mod Q — same table noble derives at import time.
function bitRev8(i) {
  let r = 0;
  for (let j = 0; j < 8; j++) r = (r << 1) | ((i >>> j) & 1);
  return r;
}
function powMod(base, exp) {
  let b = BigInt(base);
  let e = BigInt(exp);
  let r = 1n;
  const m = BigInt(Q);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return Number(r);
}
const ZETAS = new Int32Array(N);
for (let i = 0; i < N; i++) ZETAS[i] = powMod(ZETA, bitRev8(i));

// ── Smi-only modular arithmetic ────────────────────────────────────────────
// All arguments and results are in [0, Q).
function addMod(a, b) {
  let s = a + b;                 // < 2Q < 2^24
  s -= Q & ~((s - Q) >> 31);     // s >= Q -> s - Q
  return s;
}
function subMod(a, b) {
  let d = a - b;                 // in (-Q, Q)
  d += Q & (d >> 31);            // d < 0 -> d + Q
  return d;
}
// Fixed 23-iteration ladder: no multiply, no divide, no branch.
function mulMod(a, b) {
  let r = 0;
  let x = a;
  let y = b;
  for (let i = 0; i < 23; i++) {
    r = addMod(r, x & -(y & 1));
    x = addMod(x, x);
    y >>>= 1;
  }
  return r;
}

function assertPoly(v, name) {
  if (!(v instanceof Int32Array)) throw new TypeError(`${name} must be Int32Array`);
  if (v.length !== N) throw new RangeError(`${name} length=${v.length}, expected ${N}`);
  // Signed inputs ({-1, 0, 1} from SampleInBall; [-γ₁+1, γ₁-1] for z) are accepted
  // and reduced mod Q while copying.
  for (let i = 0; i < N; i++) {
    if (typeof v[i] !== 'number' || !Number.isInteger(v[i]) || v[i] < -Q || v[i] >= Q) {
      throw new RangeError(`${name}[${i}]=${v[i]} not in [-Q+1,Q-1]`);
    }
  }
}

// ============================================================
// NTT (forward) — natural input → bit-reversed output
// ============================================================
export function ntt(poly) {
  assertPoly(poly, 'ntt(poly)');
  const a = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const v = poly[i];
    a[i] = v < 0 ? v + Q : v;    // canonical [0, Q)
  }
  // Standard DIT butterfly, stage length m = 256, 128, ..., 2 (noble's encode)
  let g = 1;
  for (let s = 8; s >= 1; s--) {
    const m = 1 << s;
    const m2 = m >> 1;
    for (let k = 0; k < N; k += m) {
      const w = ZETAS[g++];
      for (let j = 0; j < m2; j++) {
        const i0 = k + j;
        const i1 = i0 + m2;
        const x = a[i0];
        const t = mulMod(a[i1], w);
        a[i0] = addMod(x, t);
        a[i1] = subMod(x, t);
      }
    }
  }
  return a;
}

// ============================================================
// Inverse NTT — bit-reversed input → natural output, scaled by 256^-1
// ============================================================
export function invNtt(polyNtt) {
  assertPoly(polyNtt, 'invNtt(poly)');
  const a = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const v = polyNtt[i];
    a[i] = v < 0 ? v + Q : v;
  }
  // Inverted butterfly, stage length m = 2, 4, ..., 256; zeta index N-g (noble's decode)
  let g = 1;
  for (let s = 1; s <= 8; s++) {
    const m = 1 << s;
    const m2 = m >> 1;
    for (let k = 0; k < N; k += m) {
      const w = ZETAS[N - g++];
      for (let j = 0; j < m2; j++) {
        const i0 = k + j;
        const i1 = i0 + m2;
        const b = a[i1];
        const x = a[i0];
        a[i0] = addMod(b, x);
        a[i1] = mulMod(subMod(b, x), w);
      }
    }
  }
  for (let i = 0; i < N; i++) a[i] = mulMod(F, a[i]);
  return a;
}

// ============================================================
// Self-test
// ============================================================
(function selfTest() {
  const console = selftestConsole();
  const orig = new Int32Array(N);
  for (let i = 0; i < N; i++) orig[i] = (i * 12345 + 6789) % Q;
  const n = ntt(orig);
  const b = invNtt(n);
  for (let i = 0; i < N; i++) {
    if (b[i] !== orig[i]) throw new Error(`roundtrip FAIL at ${i}: ${orig[i]}→${n[i]}→${b[i]}`);
  }
  console.log('✅ ntt: branchless roundtrip OK');
})();