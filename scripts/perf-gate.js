#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * FIBEMATE Performance Gate
 * Usage: node scripts/perf-gate.js [--baseline baseline.json] [--min-ops N]
 * Exit: 0 = PASS/WARN, 1 = FAIL, 2 = UNKNOWN (no verdict, or fewer than N ops measured)
 */

const fs = require('fs');

// Baselines (ms/op)
const DEFAULT_BASELINE = {
  'ML-KEM-768.keygen': { p95: 40.0, mean: 32.0 },
  'ML-KEM-768.encaps': { p95: 55.0, mean: 42.0 },
  'ML-KEM-768.decaps': { p95: 60.0, mean: 52.0 },
  'SM2.sign': { p95: 15.0, mean: 10.0 },
  'SM2.verify': { p95: 20.0, mean: 15.0 },
  'SM4-GCM.encrypt': { p95: 2.0, mean: 1.5 },
  'hybrid-kex.full': { p95: 200.0, mean: 150.0 },
};

// Thresholds
const REGRESSION_THRESHOLD = 1.20; // 20% degradation = WARN
const HARD_FAIL_THRESHOLD = 1.50;  // 50% degradation = FAIL

// The gate benchmarks three ML-KEM-768 operations (keygen, encaps, decaps).
// Fewer measured ops means a module export disappeared or a benchmark was
// skipped; that is UNKNOWN, never PASS.
const DEFAULT_MIN_OPS_TESTED = 3;

function parseMinOps() {
  const idx = process.argv.indexOf('--min-ops');
  if (idx < 0) return DEFAULT_MIN_OPS_TESTED;
  const raw = process.argv[idx + 1];
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error('--min-ops requires a positive integer, got ' + JSON.stringify(raw));
  return n;
}

function loadBaseline() {
  const baselineArgIdx = process.argv.indexOf('--baseline');
  if (baselineArgIdx < 0) return DEFAULT_BASELINE;
  const baselinePath = process.argv[baselineArgIdx + 1];
  if (!baselinePath) throw new Error('--baseline requires a file path');
  if (!fs.existsSync(baselinePath)) throw new Error('baseline file not found: ' + baselinePath);
  return JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
}

function runBenchmark(name, fn, iterations) {
  iterations = iterations || 100;
  // warmup
  for (let i = 0; i < 10; i++) fn();

  const times = [];
  for (let i = 0; i < iterations; i++) {
    const start = process.hrtime.bigint();
    fn();
    const end = process.hrtime.bigint();
    times.push(Number(end - start) / 1e6);
  }

  times.sort((a, b) => a - b);
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const p95 = times[Math.floor(times.length * 0.95)];
  const p99 = times[Math.floor(times.length * 0.99)];

  return { name, mean, p95, p99, min: times[0], max: times[times.length - 1] };
}

function checkRegression(result, baseline) {
  if (!baseline) return { status: 'UNKNOWN', reason: 'no baseline' };
  const valid = (v) => Number.isFinite(v) && v > 0;
  if (!valid(baseline.mean) || !valid(baseline.p95)) {
    return { status: 'UNKNOWN', reason: 'invalid baseline (mean/p95 must be positive numbers)' };
  }

  const p95Ratio = result.p95 / baseline.p95;
  const meanRatio = result.mean / baseline.mean;
  const maxRatio = Math.max(p95Ratio, meanRatio);

  if (maxRatio >= HARD_FAIL_THRESHOLD) {
    return { status: 'FAIL', reason: maxRatio.toFixed(2) + 'x (threshold ' + HARD_FAIL_THRESHOLD + 'x)', p95Ratio, meanRatio };
  }
  if (maxRatio >= REGRESSION_THRESHOLD) {
    return { status: 'WARN', reason: maxRatio.toFixed(2) + 'x (threshold ' + REGRESSION_THRESHOLD + 'x)', p95Ratio, meanRatio };
  }
  return { status: 'PASS', reason: maxRatio.toFixed(2) + 'x', p95Ratio, meanRatio };
}

function main() {
  console.log('FIBEMATE Performance Gate v1.0');
  console.log('==============================================');

  const baseline = loadBaseline();
  const minOps = parseMinOps();
  const results = [];
  let failCount = 0;
  let warnCount = 0;
  let unknownCount = 0;

  // Dynamically load modules
  const modules = {};
  try { modules.mlkem = require('../packages/pqc-kem/src/ml-kem-768.js'); } catch (e) { console.log('  SKIP mlkem: ' + e.message); }
  // SM2/SM4 perf gate pending module implementation

  // ML-KEM-768
  if (modules.mlkem) {
    const { generateKeypair, encapsulate, decapsulate } = modules.mlkem;
    if (generateKeypair) {
      const r = runBenchmark('ML-KEM-768.keygen', () => generateKeypair(), 50);
      const check = checkRegression(r, baseline['ML-KEM-768.keygen']);
      results.push(Object.assign({}, r, check));
      if (check.status === 'FAIL') failCount++;
      if (check.status === 'WARN') warnCount++;
      if (check.status === 'UNKNOWN') unknownCount++;
    }
    if (generateKeypair && encapsulate) {
      const kp = generateKeypair();
      const r = runBenchmark('ML-KEM-768.encaps', () => encapsulate(kp.publicKey), 50);
      const check = checkRegression(r, baseline['ML-KEM-768.encaps']);
      results.push(Object.assign({}, r, check));
      if (check.status === 'FAIL') failCount++;
      if (check.status === 'WARN') warnCount++;
      if (check.status === 'UNKNOWN') unknownCount++;
    }
    if (generateKeypair && encapsulate && decapsulate) {
      const kp = generateKeypair();
      const enc = encapsulate(kp.publicKey);
      const r = runBenchmark('ML-KEM-768.decaps', () => decapsulate(kp.secretKey, enc.ciphertext), 50);
      const check = checkRegression(r, baseline['ML-KEM-768.decaps']);
      results.push(Object.assign({}, r, check));
      if (check.status === 'FAIL') failCount++;
      if (check.status === 'WARN') warnCount++;
      if (check.status === 'UNKNOWN') unknownCount++;
    }
  }

  // Output
  console.log('\n  op              mean(ms)  p95(ms)  baseline  status');
  console.log('  ' + '-'.repeat(58));

  for (const r of results) {
    const b = baseline[r.name];
    const baselineStr = b && Number.isFinite(b.mean) && Number.isFinite(b.p95) ? b.mean + '/' + b.p95 : 'N/A';
    const statusIcon = r.status === 'PASS' ? 'OK' : r.status === 'WARN' ? 'WARN' : r.status === 'FAIL' ? 'FAIL' : 'UNKNOWN';
    console.log('  ' +
      r.name.padEnd(16) +
      r.mean.toFixed(3).padStart(10) +
      r.p95.toFixed(3).padStart(9) +
      baselineStr.padStart(10) +
      '  ' + statusIcon
    );
    if (r.reason && r.status !== 'PASS') {
      console.log('    -> ' + r.reason);
    }
  }

  console.log('\n  ' + results.length + ' ops tested (min ' + minOps + '), ' + failCount + ' failures, ' + warnCount + ' warnings, ' + unknownCount + ' unknown');
  console.log('  Thresholds: WARN=' + (REGRESSION_THRESHOLD * 100).toFixed(0) + '%, FAIL=' + (HARD_FAIL_THRESHOLD * 100).toFixed(0) + '%');

  if (failCount > 0) {
    console.log('\nPERF GATE: FAILED (severe regression)');
    process.exit(1);
  }
  if (results.length < minOps || unknownCount > 0) {
    const reasons = [];
    if (results.length < minOps) reasons.push('only ' + results.length + ' of ' + minOps + ' required ops measured');
    if (unknownCount > 0) reasons.push(unknownCount + ' op(s) without a valid baseline');
    console.log('\nPERF GATE: UNKNOWN (' + reasons.join('; ') + ')');
    process.exit(2);
  }
  if (warnCount > 0) {
    console.log('\nPERF GATE: WARNING (mild regression, non-blocking)');
    process.exit(0);
  }
  console.log('\nPERF GATE: PASSED');
  process.exit(0);
}

try {
  main();
} catch (e) {
  console.error('PERF GATE: UNKNOWN (error: ' + e.message + ')');
  process.exit(2);
}
