#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * T12 - Falcon secret-key decode, measured rather than argued.
 *
 * Plan: docs/research/falcon-keydecode-experiment-plan.md
 *
 * What is measured: `secretKeyCoder.decode(sk)` from @noble/post-quantum 0.7.1,
 * i.e. the ByteDecode path that turns sk bytes into f, g, F. The only branch on
 * this path that depends on a secret value is the sentinel check in
 * trimI8Coder.decode ("forbidden private key coeff"), and legal keys never hit
 * it - so the primary criterion is not "does the branch fire" but "does changing
 * one coefficient change the time".
 *
 * Primary criterion: per-coefficient paired difference.
 *   positions = 1536 coefficients (f:512 + g:512 + F:512)
 *   families  = K1 (v <-> -v), K2 (min+1 <-> 0)  -> m = 3072 tests
 *   statistic = one-sample t on R paired differences per position
 *   verdict   = BH-FDR q=0.05, plus a Bonferroni floor computed from the real df
 *
 * Secondary criterion: whole-key A/B (fixed vs random pool) with the same
 * interleaved/trimmed protocol as the fml-dsa harness, so a whole-key effect
 * cannot hide behind the per-coefficient test.
 *
 * Modes:
 *   --mode=smoke   plumbing only. Small N, prints SMOKE - NOT A VERDICT.
 *   --mode=d-step  measure sigma_ship (shipping path) and sigma_pre
 *                  (instrumented preallocated path) and recommend N. No verdict.
 *   --mode=full    D step, primary criterion, secondary criterion, and the
 *                  known-leak controls. Only this mode can report PASS/FAIL.
 *
 * Instrumented copies live in tmp/falcon-instr (git-ignored) and are generated
 * by tmp/make-falcon-instr.cjs. node_modules is never modified.
 *
 * Usage:
 *   node scripts/falcon-decode-tvla.cjs --mode=smoke --pairs=50 --samples=2000 --runs=1
 *   node scripts/falcon-decode-tvla.cjs --mode=d-step
 *   node scripts/falcon-decode-tvla.cjs --mode=full --json-out=report.json
 *
 * Exit codes: 0 ok / 1 leak detected / 2 usage / 3 INCONCLUSIVE
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  timeNS,
  mean,
  median,
  variance,
  pairedT,
  tTwoSidedP,
  tQuantile,
  bhFdr,
  sampleInterleaved,
  trimmedWelch,
  trimBoth,
} = require('./lib/tvla-stats.cjs');

const ROOT = path.resolve(__dirname, '..');
const NOBLE = path.join(ROOT, 'node_modules', '@noble', 'post-quantum');
const INSTR_DIR = path.join(ROOT, 'tmp', 'falcon-instr');

// Pinned coordinates. If these change, §1 line numbers in the plan are stale.
const PINNED = {
  falcon_sha256: '0db64ec731a1bd98215b7d43bf8ce74101202354752904b2e7a703cf9276368e',
  utils_sha256: '01e9046ea3e45fe7569d3ae2881515d0a9446882d602255ab7627915aa0fd2af',
  package_version: '0.7.1',
};

const Q_THRESHOLD = 4.5; // the TVLA line, unchanged from #547
const FDR_Q = 0.05;

const DEFAULTS = {
  mode: null,
  pairs: 2000,
  samples: 100000,
  runs: 3,
  pool: 512,
  seed: 20261130,
  trim: 0.01,
  // Fraction of paired differences trimmed from EACH tail before the t test.
  // DEFAULT 0 - and it must stay 0 for any verdict.
  //
  // Trimming 5% cut the diff sd from 18.5us to 1.6us on a single position, which
  // looked like a free 10x in resolution. It is not: the trimmed t is not
  // t-distributed. Evidence from the run in tmp/t12-full3.json:
  //   - 232-266 tests per run "significant" at BH q=0.05, against a bound of
  //     m*q = 154 that holds for any valid p-value under the null;
  //   - sign-flip resampling of the observed diffs puts |t| > 4.7 at about 1 in
  //     400, where t(df=1799) claims 2e-9;
  //   - the whole-key secondary crossed 4.5 in 2 of 3 runs on a contrast that
  //     shows nothing without trimming.
  // A trimmed run is therefore reported as EXPLORATORY and never as a verdict.
  trimPairs: 0,
  jsonOut: null,
};

// ---------------------------------------------------------------- helpers

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function parseArgs(argv) {
  const opts = { ...DEFAULTS };
  for (const arg of argv) {
    if (arg.startsWith('--mode=')) opts.mode = arg.slice(7);
    else if (arg.startsWith('--pairs=')) opts.pairs = Number(arg.slice(8));
    else if (arg.startsWith('--samples=')) opts.samples = Number(arg.slice(10));
    else if (arg.startsWith('--runs=')) opts.runs = Number(arg.slice(7));
    else if (arg.startsWith('--pool=')) opts.pool = Number(arg.slice(7));
    else if (arg.startsWith('--seed=')) opts.seed = Number(arg.slice(7));
    else if (arg.startsWith('--trim=')) opts.trim = Number(arg.slice(7));
    else if (arg.startsWith('--trim-pairs=')) opts.trimPairs = Number(arg.slice(13));
    else if (arg.startsWith('--json-out=')) opts.jsonOut = arg.slice(11);
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  if (opts.help) return opts;
  if (!['smoke', 'd-step', 'full'].includes(opts.mode)) {
    console.error('--mode must be one of: smoke, d-step, full');
    process.exit(2);
  }
  for (const k of ['pairs', 'samples', 'runs', 'pool']) {
    if (!Number.isFinite(opts[k]) || opts[k] < 1) {
      console.error(`--${k} must be a positive number`);
      process.exit(2);
    }
  }
  if (!(opts.trim > 0 && opts.trim < 0.5)) {
    console.error('--trim is the total fraction trimmed, in (0, 0.5)');
    process.exit(2);
  }
  if (!(opts.trimPairs >= 0 && opts.trimPairs < 0.5)) {
    console.error('--trim-pairs is the per-tail fraction trimmed off the paired differences, in [0, 0.5)');
    process.exit(2);
  }
  return opts;
}

/** Deterministic PRNG so a re-run with the same seed repeats the same pairs. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedBytes(label) {
  // Falcon keygen wants exactly 48 bytes; sha512 gives 64, so slice.
  return new Uint8Array(crypto.createHash('sha512').update(label).digest().subarray(0, 48));
}

function loadFalcon(file) {
  // Node >=22 can require() an ESM module; the instrumented copies are ESM too.
  const mod = require(file);
  if (!mod.falcon512 || !mod.falcon512.__test || !mod.falcon512.__test.privateKeyCoder) {
    throw new Error(`${file}: falcon512.__test.privateKeyCoder is not reachable`);
  }
  return mod.falcon512.__test.privateKeyCoder;
}

function checkCoordinates() {
  const falconPath = path.join(NOBLE, 'falcon.js');
  const utilsPath = path.join(NOBLE, 'utils.js');
  const pkgPath = path.join(NOBLE, 'package.json');
  const got = {
    falcon_sha256: sha256File(falconPath),
    utils_sha256: sha256File(utilsPath),
    package_version: JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version,
  };
  const mismatches = Object.keys(PINNED).filter((k) => got[k] !== PINNED[k]);
  return { got, mismatches };
}

/** 1536 coefficient positions, in f, g, F order. */
function positions() {
  const out = [];
  for (let i = 0; i < 512; i++) out.push({ segment: 'f', index: i, bits: 6, min: -32 });
  for (let i = 0; i < 512; i++) out.push({ segment: 'g', index: i, bits: 6, min: -32 });
  for (let i = 0; i < 512; i++) out.push({ segment: 'F', index: i, bits: 8, min: -128 });
  return out;
}

function withCoefficient(bases, pos, value) {
  const [f, g, F] = bases;
  const pick = pos.segment === 'f' ? f : pos.segment === 'g' ? g : F;
  const copy = Int8Array.from(pick);
  copy[pos.index] = value;
  return [f, g, F].map((arr, i) => (i === (pos.segment === 'f' ? 0 : pos.segment === 'g' ? 1 : 2) ? copy : arr));
}

// ---------------------------------------------------------------- key pool

function buildPool(coder, size) {
  const pool = [];
  for (let i = 0; i < size; i++) {
    const kp = require(path.join(NOBLE, 'falcon.js')).falcon512.keygen(seedBytes(`t12-pool-${i}`));
    const bases = coder.decode(kp.secretKey).map((a) => Int8Array.from(a));
    pool.push({ sk: kp.secretKey, bases });
  }
  return pool;
}

// ---------------------------------------------------------------- D step

/**
 * sigma_ship: the shipping path, exactly as it runs in production (three fresh
 * typed arrays per decode). sigma_pre: the instrumented copy that reuses a ring
 * of preallocated arrays. The second number is a diagnostic for where the tail
 * comes from - it is never the object of a verdict.
 */
function measureSigma(coder, sk, n) {
  for (let i = 0; i < 2000; i++) coder.decode(sk);
  const ship = new Float64Array(n);
  for (let i = 0; i < n; i++) ship[i] = timeNS(() => coder.decode(sk));
  const sorted = Array.from(ship).sort((a, b) => a - b);
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  return {
    n,
    mean: mean(sorted),
    sd: Math.sqrt(variance(sorted)),
    p50: q(0.5),
    p90: q(0.9),
    p99: q(0.99),
    max: sorted[sorted.length - 1],
  };
}

function runDStep(coder, sk, n) {
  const ship = measureSigma(coder, sk, n);
  let pre = null;
  const d1Path = path.join(INSTR_DIR, 'falcon.d1.js');
  if (fs.existsSync(d1Path)) {
    pre = measureSigma(loadFalcon(d1Path), sk, n);
  }
  // §3.2 decision table: sigma_ship <= 6us -> N = 100k with 1% trim; above that
  // go to 500k and try both trims; if it still will not settle, unquantified.
  const recommendedN = ship.sd <= 6000 ? 100000 : 500000;
  return { ship, pre, recommended_n: recommendedN, rule: 'sigma_ship <= 6us -> N=100000 else N=500000' };
}

// ---------------------------------------------------------------- primary

/**
 * Paired, per-coefficient difference. For each position and family, R pairs are
 * measured with the order randomised inside the pair, so neither value gets the
 * systematically-hotter slot.
 */
function runPaired(coder, pool, opts, runIndex) {
  const pos = positions();
  const rnd = mulberry32(opts.seed + runIndex * 7919);
  const records = [];

  for (const p of pos) {
    const base = pool[0].bases;
    const v = base[p.segment === 'f' ? 0 : p.segment === 'g' ? 1 : 2][p.index];
    // K1: v <-> -v. A zero coefficient would make the two sides identical, and
    // -min would be illegal; fall back to 1 <-> -1 in both cases.
    const k1a = v !== 0 && -v !== p.min ? v : 1;
    const k1 = { a: k1a, b: -k1a };
    const k2 = { a: p.min + 1, b: 0 };
    const abs = p.segment === 'f' ? p.index : p.segment === 'g' ? 512 + p.index : 1024 + p.index;

    for (const [name, pair] of [['K1', k1], ['K2', k2]]) {
      if (pair.a === pair.b) continue;
      const skA = coder.encode(withCoefficient(base, p, pair.a));
      const skB = coder.encode(withCoefficient(base, p, pair.b));
      const diffs = new Float64Array(opts.pairs);
      for (let r = 0; r < opts.pairs; r++) {
        const flip = rnd() < 0.5;
        const t1 = timeNS(() => coder.decode(flip ? skA : skB));
        const t2 = timeNS(() => coder.decode(flip ? skB : skA));
        diffs[r] = flip ? t1 - t2 : t2 - t1;
      }
      // Symmetric trim of the paired differences before the t test. The raw diff
      // sd is 16-26us on a 20us operation - jitter, not signal - and a symmetric
      // trim removes it without biasing the mean. df shrinks with the sample
      // count, so the threshold is recomputed rather than reused.
      const kept = opts.trimPairs > 0 ? trimBoth(Array.from(diffs), opts.trimPairs) : Array.from(diffs);
      const st = pairedT(kept);
      records.push({
        key: `${name}:${p.segment}:${p.index}`,
        family: name,
        position: abs,
        segment: p.segment,
        index: p.index,
        contrast: `${pair.a} vs ${pair.b}`,
        t: st.t,
        dmean_ns: st.mean,
        sd_ns: st.sd,
        n: st.n,
        df: st.n - 1,
        p: tTwoSidedP(st.t, st.n - 1),
      });
    }
  }
  return records;
}

/** One run's verdict surface: BH-FDR over m tests plus the hard Bonferroni floor. */
function judgeRun(records, pairs) {
  const fdr = bhFdr(records.map((r) => r.p), FDR_Q);
  const dfRaw = pairs - 1;
  const df = records[0].df;
  if (!records.every((r) => r.df === df)) {
    throw new Error('records disagree on df; trimming must keep a fixed sample count');
  }
  const p45 = tTwoSidedP(Q_THRESHOLD, 1e12);
  const bonferroni = {
    m: records.length,
    alpha: p45 / records.length,
    // df comes from the trimmed sample count, so the floor moves up a little when
    // trimming is on: a thinner tail has to be paid for with a higher bar.
    threshold: tQuantile(p45 / records.length, df),
    threshold_untrimmed: tQuantile(p45 / records.length, dfRaw),
    df,
    df_untrimmed: dfRaw,
  };
  const flagged = records
    .map((r, i) => ({ ...r, fdr_significant: fdr.significant.has(i) }))
    .filter((r) => r.fdr_significant && r.t >= bonferroni.threshold);
  return {
    m: records.length,
    df,
    fdr_q: FDR_Q,
    fdr_significant: fdr.significant.size,
    fdr_min_q: fdr.minQ,
    bonferroni,
    beyond_bonferroni: records.filter((r) => r.t >= bonferroni.threshold).length,
    flagged: flagged.map((r) => ({ key: r.key, t: r.t, dmean_ns: r.dmean_ns })),
    median_t: median(records.map((r) => r.t)),
    max_t: Math.max(...records.map((r) => r.t)),
    records,
  };
}

/**
 * §3.5 requires a hit to reproduce in the majority of runs. A position is only
 * ever reported as a finding when it clears FDR *and* the Bonferroni floor in
 * at least ceil(runs/2) independent repetitions.
 */
function aggregatePrimary(runs) {
  const needed = Math.floor(runs.length / 2) + 1;
  const counts = new Map();
  for (const run of runs) {
    for (const f of run.flagged) {
      const prev = counts.get(f.key) || { key: f.key, runs: 0, t_max: 0, dmean_ns: 0 };
      prev.runs += 1;
      prev.t_max = Math.max(prev.t_max, f.t);
      prev.dmean_ns = f.dmean_ns;
      counts.set(f.key, prev);
    }
  }
  const hits = [...counts.values()].filter((c) => c.runs >= needed);
  const top10 = runs[0].records
    .map((r) => ({ ...r }))
    .sort((a, b) => b.t - a.t)
    .slice(0, 10)
    .map((r) => ({
      position: r.position,
      segment: r.segment,
      index: r.index,
      contrast: r.contrast,
      t: Number(r.t.toFixed(3)),
      dmean_ns: Number(r.dmean_ns.toFixed(1)),
      p: r.p,
    }));
  return {
    runs: runs.length,
    needed_runs: needed,
    m: runs[0].m,
    df: runs[0].df,
    fdr_q: FDR_Q,
    bonferroni: runs[0].bonferroni,
    per_run: runs.map((r) => ({
      fdr_significant: r.fdr_significant,
      fdr_min_q: r.fdr_min_q,
      beyond_bonferroni: r.beyond_bonferroni,
      median_t: r.median_t,
      max_t: r.max_t,
    })),
    hits,
    candidates: [...counts.values()].filter((c) => c.runs < needed),
    top10: top10,
    fdr_significant: runs.reduce((a, r) => a + r.fdr_significant, 0),
    fdr_min_q: Math.min(...runs.map((r) => r.fdr_min_q)),
    beyond_bonferroni: runs.reduce((a, r) => a + r.beyond_bonferroni, 0),
    median_t: median(runs.flatMap((r) => r.records.map((x) => x.t))),
    max_t: Math.max(...runs.map((r) => r.max_t)),
  };
}

// ---------------------------------------------------------------- secondary

function runSecondary(coder, pool, opts) {
  // Both groups decode from a single, already-hot buffer of the same size. The
  // only difference is the bytes inside it, refreshed before each timed call.
  //
  // The earlier design decoded the B group straight out of a 512-key pool. That
  // measured cache locality as much as key content: 512 x 1281 B is 656 KB of
  // cold buffers against one hot one, and a control that repeated the same bytes
  // from 512 distinct copies was just as loud as the real contrast (t 6.6-8.2 vs
  // 8.3-17.6 at N=100k). Single hot buffer on both sides removes that confound.
  const bufA = Uint8Array.from(pool[0].sk);
  const bufB = new Uint8Array(bufA.length);
  // §3.2: when sigma_ship > 6us the protocol asks for both a 1% and a 5% trim and
  // the lower control_max wins. Both are always computed so the choice is visible.
  const trims = [opts.trim, 0.05];
  const runsByTrim = {};
  for (const t of trims) runsByTrim[t] = [];

  for (let r = 0; r < opts.runs; r++) {
    let cursor = 0;
    const fns = {
      A: () => coder.decode(bufA),
      Ap: () => coder.decode(bufA),
      B: () => coder.decode(bufB),
    };
    const preludes = {
      B: () => {
        cursor = (cursor + 1) % pool.length;
        bufB.set(pool[cursor].sk);
      },
    };
    sampleInterleaved(fns, Math.min(2000, opts.samples), r, preludes);
    const g = sampleInterleaved(fns, opts.samples, r, preludes);
    for (const t of trims) {
      const signal = trimmedWelch(g.A, g.B, t / 2);
      const control = trimmedWelch(g.A, g.Ap, t / 2);
      runsByTrim[t].push({
        t: signal.t,
        control: control.t,
        dmean_ns: Math.abs(signal.meanA - signal.meanB),
      });
    }
  }

  const summarise = (runs) => {
    const controlMax = Math.max(...runs.map((r) => r.control));
    const breaches = runs.filter((r) => r.t > Q_THRESHOLD).length;
    const needed = Math.floor(opts.runs / 2) + 1;
    let status = 'pass';
    if (controlMax > Q_THRESHOLD) status = 'inconclusive';
    else if (breaches >= needed) status = 'fail';
    return { runs, control_max: controlMax, breaches, t_median: median(runs.map((r) => r.t)), status };
  };

  const byTrim = {};
  for (const t of trims) byTrim[t] = summarise(runsByTrim[t]);
  const chosen = trims.reduce((a, b) => (byTrim[a].control_max <= byTrim[b].control_max ? a : b));
  return { ...byTrim[chosen], chosen_trim: chosen, by_trim: byTrim };
}

// ---------------------------------------------------------------- controls

/**
 * Known-leak controls on the instrumented copies.
 *
 * The injected leak fires on a coefficient whose value equals `min + 1`, so the
 * only contrast that can see it is K2 (`min+1` vs `0`). The first full run drove
 * this control with K1 (`v` <-> `-v`) and read "not caught" - misleading, because
 * K1 leaves the fired-on value untouched. The control has to use the contrast
 * that moves the value the leak depends on.
 *
 * Because exactly one position is manipulated, the statistic is max|t| over the
 * sampled positions, compared against the same Bonferroni floor the real test
 * must clear. A median would divide a single loud position by 31 quiet ones and
 * declare the detector broken when it is working.
 */
function runControls(opts, samplePositions = 32) {
  const out = {};
  const m = 2 * positions().length;
  const p45 = tTwoSidedP(Q_THRESHOLD, 1e12);
  // Controls must be judged by the same statistic as the real test: same trim,
  // same df, same floor. A control evaluated under a sharper ruler than the test
  // proves nothing about the test.
  const perTail = opts.trimPairs > 0 ? Math.floor(opts.pairs * opts.trimPairs) : 0;
  const df = opts.pairs - 2 * perTail - 1;
  const threshold = tQuantile(p45 / m, df);
  const variants = ['l1-10', 'l1-1', 'flat'];
  for (const name of variants) {
    const file = path.join(INSTR_DIR, `falcon.${name}.js`);
    if (!fs.existsSync(file)) {
      out[name] = { status: 'missing', file: path.basename(file) };
      continue;
    }
    const coder = loadFalcon(file);
    const bases = coder.decode(require(path.join(NOBLE, 'falcon.js')).falcon512.keygen(seedBytes('t12-pool-0')).secretKey);
    const pos = positions().slice(0, samplePositions);
    const rnd = mulberry32(opts.seed ^ 0x9e37);
    const ts = [];
    for (const p of pos) {
      const skA = coder.encode(withCoefficient(bases.map((x) => Int8Array.from(x)), p, p.min + 1));
      const skB = coder.encode(withCoefficient(bases.map((x) => Int8Array.from(x)), p, 0));
      const diffs = [];
      for (let r = 0; r < opts.pairs; r++) {
        const flip = rnd() < 0.5;
        const t1 = timeNS(() => coder.decode(flip ? skA : skB));
        const t2 = timeNS(() => coder.decode(flip ? skB : skA));
        diffs.push(flip ? t1 - t2 : t2 - t1);
      }
      ts.push(pairedT(opts.trimPairs > 0 ? trimBoth(diffs, opts.trimPairs) : diffs).t);
    }
    const sorted = [...ts].sort((a, b) => b - a);
    out[name] = {
      contrast: 'K2 (min+1 vs 0)',
      positions: pos.length,
      median_t: median(ts),
      max_t: sorted[0],
      min_t: sorted[sorted.length - 1],
      threshold,
      caught: sorted[0] >= threshold,
    };
  }
  return out;
}

// ---------------------------------------------------------------- main

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('node scripts/falcon-decode-tvla.cjs --mode=smoke|d-step|full [--pairs=] [--samples=] [--runs=] [--pool=] [--json-out=]');
    return 0;
  }

  const coords = checkCoordinates();
  if (coords.mismatches.length > 0) {
    console.error('COORDINATE DRIFT - the plan\'s line numbers no longer describe this package:');
    for (const k of coords.mismatches) console.error(`  ${k}: pinned ${PINNED[k]}, got ${coords.got[k]}`);
    console.error('Re-derive §1 before measuring. Refusing to report numbers for a different object.');
    return 1;
  }

  const shipCoder = loadFalcon(path.join(NOBLE, 'falcon.js'));
  const poolSize = opts.mode === 'smoke' ? Math.min(opts.pool, 16) : opts.pool;
  const pool = buildPool(shipCoder, poolSize);

  console.log('T12 - Falcon secret-key decode (keyDecode / ByteDecode)');
  console.log(`  mode:       ${opts.mode}`);
  console.log(`  object:     @noble/post-quantum@${coords.got.package_version} falcon.js ${coords.got.falcon_sha256.slice(0, 16)}…`);
  console.log(`  positions:  1536 coefficients (f:512 + g:512 + F:512), m = 3072 tests`);
  console.log(`  pairs:      ${opts.pairs}   samples: ${opts.samples}   runs: ${opts.runs}   pool: ${pool.length}`);
  console.log(`  node:       ${process.version} / ${process.platform}\n`);

  const report = {
    schema: 'falcon-t12/v1',
    generated_at: new Date().toISOString(),
    mode: opts.mode,
    coordinates: coords.got,
    protocol: {
      positions: 1536,
      families: { K1: 'v <-> -v', K2: 'min+1 <-> 0' },
      m: 3072,
      pairs: opts.pairs,
      samples: opts.samples,
      runs: opts.runs,
      pool: pool.length,
      seed: opts.seed,
      tvla_threshold: Q_THRESHOLD,
      fdr_q: FDR_Q,
      trim_total: opts.trim,
      trim_pairs_per_tail: opts.trimPairs,
    },
    verdict: 'SMOKE - NOT A VERDICT',
  };

  let exitCode = 0;

  const dstepN = opts.mode === 'smoke' ? 2000 : Math.min(opts.samples, 50000);
  const dstep = runDStep(shipCoder, pool[0].sk, dstepN);
  report.d_step = dstep;
  console.log(
    `  D step: sigma_ship=${(dstep.ship.sd / 1000).toFixed(2)}us ` +
      `(p50 ${(dstep.ship.p50 / 1000).toFixed(1)} / p99 ${(dstep.ship.p99 / 1000).toFixed(1)} / max ${(dstep.ship.max / 1000).toFixed(1)}us)` +
      (dstep.pre ? `  sigma_pre=${(dstep.pre.sd / 1000).toFixed(2)}us` : '  sigma_pre=n/a (no instrumented copy)'),
  );
  console.log(`          recommended N = ${dstep.recommended_n}\n`);

  if (opts.mode === 'd-step') {
    report.verdict = 'D-STEP ONLY - NO VERDICT';
  } else {
    const runs = [];
    for (let r = 0; r < opts.runs; r++) {
      const started = Date.now();
      const judged = judgeRun(runPaired(shipCoder, pool, opts, r), opts.pairs);
      runs.push(judged);
      console.log(
        `  primary run ${r + 1}/${opts.runs}: median|t|=${judged.median_t.toFixed(2)} max|t|=${judged.max_t.toFixed(2)}` +
          ` | FDR ${judged.fdr_significant} sig (min q=${judged.fdr_min_q.toFixed(3)})` +
          ` | floor ${judged.bonferroni.threshold.toFixed(3)} (df ${judged.bonferroni.df}; without pair-trim ${judged.bonferroni.threshold_untrimmed.toFixed(3)} at df ${judged.bonferroni.df_untrimmed}): ${judged.beyond_bonferroni} beyond` +
          ` | ${((Date.now() - started) / 1000).toFixed(1)}s`,
      );
    }
    const primary = aggregatePrimary(runs);
    report.primary = primary;
    console.log(
      `  primary (paired): m=${primary.m} df=${primary.df} median|t|=${primary.median_t.toFixed(2)} max|t|=${primary.max_t.toFixed(2)}`,
    );
    console.log(
      `          FDR-significant across runs: ${primary.fdr_significant} (min q=${primary.fdr_min_q.toFixed(3)})` +
        ` | beyond floor: ${primary.beyond_bonferroni} | reproducible hits (>=${primary.needed_runs}/${primary.runs}): ${primary.hits.length}`,
    );
    for (const h of primary.hits) console.log(`          HIT ${h.key} |t|max=${h.t_max.toFixed(2)} dmean=${h.dmean_ns.toFixed(1)}ns`);
    for (const c of primary.candidates) console.log(`          candidate ${c.key} in ${c.runs}/${primary.runs} runs`);
    const t0 = primary.top10[0];
    if (t0) console.log(`          top: ${t0.segment}[${t0.index}] ${t0.contrast} |t|=${t0.t} dmean=${t0.dmean_ns}ns`);

    const secondary = runSecondary(shipCoder, pool, opts);
    report.secondary = secondary;
    console.log(`\n  secondary (whole key A/B): median|t|=${secondary.t_median.toFixed(2)} control_max=${secondary.control_max.toFixed(2)} breaches=${secondary.breaches}/${opts.runs} trim=${(secondary.chosen_trim * 100).toFixed(0)}% -> ${secondary.status}`);

    if (opts.mode === 'full') {
      const controls = runControls(opts);
      report.controls = controls;
      for (const [name, c] of Object.entries(controls)) {
        console.log(
          c.status === 'missing'
            ? `  control ${name.padEnd(6)} MISSING`
            : `  control ${name.padEnd(6)} max|t|=${c.max_t.toFixed(2)} median|t|=${c.median_t.toFixed(2)} floor=${c.threshold.toFixed(2)} caught=${c.caught}`,
        );
      }

      const inconclusive = secondary.status === 'inconclusive';
      const l1Caught = controls['l1-10'] && controls['l1-10'].caught;
      const flatQuiet = controls.flat && !controls.flat.caught;
      // secondary.status already applies the >=2/3 reproducibility rule; a single
      // run above 4.5 is not a leak, so do not key off secondary.breaches here.
      const leaked = primary.hits.length > 0 || secondary.status === 'fail';

      // Controls first: a leak claim from a detector that cannot see a planted
      // leak is not a leak claim. Exit 5 rather than 1 so the two are never
      // confused in a dashboard.
      if (!l1Caught || !flatQuiet) {
        report.verdict = 'INVALID - controls did not behave (planted leak missed or flat control noisy)';
        exitCode = 5;
      } else if (inconclusive) {
        report.verdict = 'INCONCLUSIVE';
        exitCode = 3;
      } else if (leaked) {
        report.verdict = 'FAIL - leak detected';
        exitCode = 1;
      } else if (primary.hits.length > 0) {
        report.verdict = 'FAIL - reproducible hits';
        exitCode = 1;
      } else if (primary.candidates.length > 0) {
        report.verdict = 'CANDIDATE - FDR hits did not reproduce in the majority of runs; report as candidate only';
      } else if (primary.fdr_significant > 0) {
        report.verdict = 'CANDIDATE - FDR hits below the Bonferroni floor; report as candidate only';
      } else {
        report.verdict = 'PASS - not detected';
      }
      if (opts.trimPairs > 0) {
        // The trimmed t has no validated null (see DEFAULTS.trimPairs), so nothing
        // computed under it may be published as a verdict - in either direction.
        report.verdict = `EXPLORATORY - pair-trim ${opts.trimPairs} has no validated null; suppressed: ${report.verdict}`;
        exitCode = 3;
      }
      console.log(`\n  VERDICT: ${report.verdict}`);
    } else {
      console.log('\n  SMOKE - NOT A VERDICT (plumbing only; N and R are below the protocol)');
    }
  }

  if (opts.jsonOut) {
    fs.writeFileSync(opts.jsonOut, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(`  report: ${opts.jsonOut}`);
  }
  return exitCode;
}

module.exports = { positions, judgeRun, aggregatePrimary, parseArgs, PINNED };

if (require.main === module) process.exit(main());
