// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * Shared TVLA statistics.
 *
 * Single implementation for every timing experiment in this repo: the fml-dsa
 * harness (packages/fml-dsa/test/tvla-timing.test.js) and the Falcon decode
 * experiment (scripts/falcon-decode-tvla.cjs) both require this file. Copying a
 * second Welch into a new harness is how two experiments end up disagreeing
 * about what "|t| > 4.5" means.
 *
 * Protocol notes live with the call sites; keep this file about arithmetic.
 */

'use strict';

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

/** Unpaired Welch t - the classic TVLA statistic. */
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
 * Symmetric trim: keep the middle 1 - 2*frac of a timing sample.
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
 * drift produces |t| > 10.
 * @param {Record<string, () => void>} [preludes] Per-group work to run BEFORE the
 *   timed call (e.g. refreshing a buffer's contents). Kept outside the timer on
 *   purpose: a memcpy inside the timed region would show up as a group effect
 *   that has nothing to do with what is being measured.
 */
function sampleInterleaved(fns, n, offset, preludes = {}) {
  const keys = Object.keys(fns);
  // The six-order rotation below is written for exactly three groups: every
  // group occupies every position once per cycle. A fourth group would be
  // silently left out and stay all zeros, which reads downstream as a gigantic
  // timing difference. Refuse instead of mismeasuring.
  if (keys.length !== 3) {
    throw new TypeError(
      `sampleInterleaved expects exactly 3 measurement groups (A, Ap, B), got ${keys.length}: ${keys.join(', ')}`,
    );
  }
  for (const key of keys) {
    for (let i = 0; i < Math.max(50, n * 0.02); i++) {
      // Warmup has to run the prelude too, or a group whose buffer is filled by
      // its prelude measures (or crashes on) an empty buffer.
      if (preludes[key]) preludes[key]();
      fns[key]();
    }
  }
  const out = {};
  for (const key of keys) out[key] = new Float64Array(n);
  for (let start = 0; start < n; start += CHUNK) {
    const order = ORDERS[(Math.floor(start / CHUNK) + offset) % ORDERS.length];
    const end = Math.min(n, start + CHUNK);
    for (let i = start; i < end; i++) {
      for (const key of order) {
        if (preludes[key]) preludes[key]();
        out[key][i] = timeNS(fns[key]);
      }
    }
  }
  const groups = {};
  for (const key of keys) groups[key] = Array.from(out[key]);
  return groups;
}

/**
 * Measure two groups as matched pairs.
 *
 * Every pair runs A and B microseconds apart, and the order alternates pair by
 * pair, so a drift in CPU frequency or a cache eviction lands on both members
 * (or on neither) instead of on one group. The statistic is then computed on the
 * differences; that is what removes the first-order noise a two-sample test has
 * to carry in its denominator.
 *
 * Unlike sampleInterleaved this takes exactly two groups: with pairing, the
 * control is "the same group against a second closure of itself", which the
 * caller builds as two factories.
 *
 * @param {() => void} fnA
 * @param {() => void} fnB
 * @param {number} n pairs
 * @param {{offset?: number, warmup?: number, preludeA?: () => void, preludeB?: () => void}} [opts]
 * @returns {{diffs: number[], t: number, mean: number, sd: number, n: number}}
 */
function samplePaired(fnA, fnB, n, opts = {}) {
  const warm = opts.warmup != null ? opts.warmup : Math.max(50, Math.floor(n * 0.02));
  const { preludeA, preludeB } = opts;
  for (let i = 0; i < warm; i += 1) {
    if (preludeA) preludeA();
    fnA();
    if (preludeB) preludeB();
    fnB();
  }
  const diffs = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const aFirst = ((i + (opts.offset || 0)) & 1) === 0;
    let ta;
    let tb;
    if (aFirst) {
      if (preludeA) preludeA();
      ta = timeNS(fnA);
      if (preludeB) preludeB();
      tb = timeNS(fnB);
    } else {
      if (preludeB) preludeB();
      tb = timeNS(fnB);
      if (preludeA) preludeA();
      ta = timeNS(fnA);
    }
    diffs[i] = ta - tb;
  }
  return { diffs, ...pairedT(diffs) };
}

/** Paired t on symmetrically trimmed differences (see trimBoth for why). */
function trimmedPaired(diffs, trim = 0.005) {
  const kept = trimBoth(diffs, trim);
  const r = pairedT(kept);
  return { ...r, dropped: diffs.length - kept.length };
}

/**
 * One-sample t on paired differences.
 *
 * Pairing removes the first-order drift that a two-sample test has to pay for:
 * both members of a pair run microseconds apart, so the only thing that differs
 * is the coefficient value under test.
 */
function pairedT(diffs) {
  const n = diffs.length;
  if (n < 2) return { t: 0, mean: n ? diffs[0] : 0, sd: 0, n };
  const m = mean(diffs);
  const sd = Math.sqrt(variance(diffs));
  if (sd === 0) return { t: 0, mean: m, sd: 0, n };
  return { t: Math.abs(m) / (sd / Math.sqrt(n)), mean: m, sd, n };
}

/** Nearest-rank quantile. Sorts a copy, so the caller's order is untouched. */
function quantile(s, p) {
  if (!s.length) return NaN;
  const sorted = [...s].sort((a, b) => a - b);
  const rank = Math.ceil(Math.min(1, Math.max(0, p)) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

/**
 * Lag-1 autocorrelation of a timing series.
 *
 * Non-zero means consecutive calls are not independent: a burst (GC pause,
 * scheduler preemption, frequency change) spans several samples. Welch's t
 * assumes independence, so this value is the evidence that n overstates the
 * amount of information a run actually carries.
 */
function lag1Autocorr(x) {
  if (x.length < 3) return 0;
  const m = mean(x);
  let num = 0;
  let den = 0;
  for (let i = 0; i < x.length; i += 1) {
    den += (x[i] - m) ** 2;
    if (i > 0) num += (x[i] - m) * (x[i - 1] - m);
  }
  return den === 0 ? 0 : num / den;
}

/**
 * Effective sample size under an AR(1) assumption: n(1-r)/(1+r).
 *
 * FIRST-ORDER APPROXIMATION ONLY. Heavy-tailed or bursty samples violate the
 * AR(1) model, and in that case this value OVERSTATES the usable sample count
 * (it understates the uncertainty). Report it for comparison across runs; do
 * not feed it into a verdict.
 *
 * Capped at n: under AR(1), negative correlation would report more effective
 * samples than were measured, which is not a quantity a reader can use.
 */
function effectiveNAr1(n, rho) {
  if (!Number.isFinite(rho) || n <= 0) return n;
  const r = Math.min(0.999, Math.max(-0.999, rho));
  return Math.min(n, Math.max(1, Math.round((n * (1 - r)) / (1 + r))));
}

/**
 * Describe one sample: location, spread, tail shape and dependence.
 *
 * Why: a red gate report used to carry only t / t_max / control_max, so a
 * later reader could not tell a burst (a few microsecond outliers) from a
 * location shift. Issue #779 stayed open for exactly that reason - not for
 * lack of analysis, but for lack of analysable input.
 */
function sampleDiagnostics(x) {
  const m = median(x);
  const round = (v, d = 2) => Number(v.toFixed(d));
  const rho = lag1Autocorr(x);
  return {
    n: x.length,
    median_ns: round(m),
    mean_ns: round(mean(x)),
    sd_ns: round(x.length > 1 ? Math.sqrt(variance(x)) : 0),
    p95_ns: round(quantile(x, 0.95)),
    p99_ns: round(quantile(x, 0.99)),
    max_ns: round(Math.max(...x)),
    count_gt_5x_median: x.filter((v) => v > 5 * m).length,
    count_gt_1us: x.filter((v) => v > 1000).length,
    lag1: round(rho, 3),
    effective_n_ar1_estimate: effectiveNAr1(x.length, rho),
  };
}

// ---------------------------------------------------------------- p-values
// Two-sided p from Student's t, via the regularized incomplete beta function.
// BH-FDR needs p-values, and "|t| looks big" is not a p-value.

function logGamma(x) {
  const c = [
    76.1800917294715, -86.5053203294168, 24.0140982408309, -1.23173957245016,
    0.001208650974, -0.000005395239385,
  ];
  let y = x;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.00000000019002;
  for (let j = 0; j < 6; j++) ser += c[j] / ++y;
  return -tmp + Math.log((2.506628274631 * ser) / x);
}

function betacf(a, b, x) {
  const MAXIT = 200;
  const EPS = 3e-12;
  const FPMIN = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/** Regularized incomplete beta I_x(a,b). */
function incompleteBeta(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const lbeta = logGamma(a + b) - logGamma(a) - logGamma(b);
  const front = Math.exp(lbeta + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) return (front * betacf(a, b, x)) / a;
  return 1 - (front * betacf(b, a, 1 - x)) / b;
}

/** Two-sided p-value for Student's t with df degrees of freedom. */
function tTwoSidedP(t, df) {
  if (!Number.isFinite(t)) return 0;
  if (df <= 0) return 1;
  const x = df / (df + t * t);
  return incompleteBeta(df / 2, 0.5, x);
}

/**
 * Two-sided critical value: the t with tTwoSidedP(t, df) === p.
 *
 * The 4.5/5.84/5.95 numbers quoted in the protocol are normal-approximation
 * values; at df = 1999 the real quantile is a little higher. Experiments print
 * which one they used instead of assuming they are the same.
 */
function tQuantile(p, df) {
  if (!(p > 0) || p >= 1) throw new RangeError('p must be in (0,1)');
  let lo = 0;
  let hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (tTwoSidedP(mid, df) > p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Benjamini-Hochberg step-up. Returns the largest k with p_(k) <= (k/m)*q,
 * the corresponding p cutoff, and which input indices are significant.
 */
function bhFdr(pValues, q = 0.05) {
  const m = pValues.length;
  const order = pValues.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  let kmax = 0;
  let cutoff = 0;
  for (let k = 1; k <= m; k++) {
    const bound = (k / m) * q;
    if (order[k - 1].p <= bound) {
      kmax = k;
      cutoff = bound;
    }
  }
  const significant = new Set();
  for (let k = 0; k < kmax; k++) significant.add(order[k].i);
  const minP = m ? order[0].p : 1;
  const minQ = minP * m; // smallest BH-adjusted q before monotone enforcement
  return { m, kmax, cutoff, significant, minP, minQ };
}

module.exports = {
  timeNS,
  mean,
  median,
  variance,
  welchT,
  trimBoth,
  trimmedWelch,
  quantile,
  lag1Autocorr,
  effectiveNAr1,
  sampleDiagnostics,
  ORDERS,
  CHUNK,
  sampleInterleaved,
  samplePaired,
  trimmedPaired,
  pairedT,
  tTwoSidedP,
  tQuantile,
  bhFdr,
};
