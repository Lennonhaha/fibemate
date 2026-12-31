#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

// Negative controls for scripts/perf-gate.js and scripts/bench-v33.cjs:
// a gate that measured zero operations must not print PASSED or exit 0.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PERF_GATE = path.join(ROOT, 'scripts', 'perf-gate.js');
const BENCH_V33 = path.join(ROOT, 'scripts', 'bench-v33.cjs');

let pass = 0;
let fail = 0;

function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('PASS ' + name);
  } else {
    fail += 1;
    console.log('FAIL ' + name + (detail ? ' :: ' + String(detail).replace(/\s+/g, ' ').slice(0, 400) : ''));
  }
}

const trees = [];

function makeTree(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fibemate-perf-gate-'));
  trees.push(dir);
  for (const rel of Object.keys(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, files[rel]);
  }
  return dir;
}

function cleanup() {
  for (const dir of trees) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}

function run(dir, scriptRel, args) {
  const r = spawnSync(process.execPath, [path.join(dir, scriptRel)].concat(args || []), {
    cwd: dir,
    encoding: 'utf8',
    timeout: 60000,
  });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

const GATE_SRC = fs.readFileSync(PERF_GATE);
const BENCH_SRC = fs.readFileSync(BENCH_V33);

const FAKE_FUNCS = {
  generateKeypair: 'function generateKeypair() { return { publicKey: new Uint8Array(4), secretKey: new Uint8Array(4) }; }',
  encapsulate: 'function encapsulate(publicKey) { return { ciphertext: new Uint8Array(4) }; }',
  decapsulate: 'function decapsulate(secretKey, ciphertext) { return new Uint8Array(4); }',
};

function fakeModule(names, overrides) {
  const ov = overrides || {};
  const defs = names.map((n) => ov[n] || FAKE_FUNCS[n]);
  return defs.concat(['module.exports = { ' + names.join(', ') + ' };', '']).join('\n');
}

const GENEROUS = { mean: 1e9, p95: 1e9 };
const KEM_PATH = 'packages/pqc-kem/src/ml-kem-768.js';

function gateTree(opts) {
  const files = { 'scripts/perf-gate.js': GATE_SRC };
  if (opts.ops) files[KEM_PATH] = opts.ops;
  if (opts.baseline !== undefined) files['baseline.json'] = JSON.stringify(opts.baseline);
  return makeTree(files);
}

function main() {
  // Positive control: three measured ops against the default baseline.
  let dir = gateTree({ ops: fakeModule(['generateKeypair', 'encapsulate', 'decapsulate']) });
  let r = run(dir, 'scripts/perf-gate.js');
  check(
    'positive: 3 ops measured -> PASSED exit 0',
    r.code === 0 && /PERF GATE: PASSED/.test(r.out) && /3 ops tested/.test(r.out),
    r.out,
  );

  // Zero operations (module missing): the historical false green.
  dir = gateTree({});
  r = run(dir, 'scripts/perf-gate.js');
  check(
    'negative: zero ops -> UNKNOWN exit 2, never PASSED',
    r.code === 2 && /PERF GATE: UNKNOWN/.test(r.out) && /0 ops tested/.test(r.out) && /only 0 of 3 required ops/.test(r.out) && !/PERF GATE: PASSED/.test(r.out),
    r.out,
  );

  // Fewer than the minimum of three measured ops.
  dir = gateTree({ ops: fakeModule(['generateKeypair']) });
  r = run(dir, 'scripts/perf-gate.js');
  check(
    'negative: 1 op < 3 -> UNKNOWN exit 2, never PASSED',
    r.code === 2 && /PERF GATE: UNKNOWN/.test(r.out) && /1 ops tested/.test(r.out) && !/PERF GATE: PASSED/.test(r.out),
    r.out,
  );

  dir = gateTree({ ops: fakeModule(['generateKeypair', 'encapsulate']) });
  r = run(dir, 'scripts/perf-gate.js');
  check(
    'negative: 2 ops < 3 -> UNKNOWN exit 2, never PASSED',
    r.code === 2 && /PERF GATE: UNKNOWN/.test(r.out) && /2 ops tested/.test(r.out) && !/PERF GATE: PASSED/.test(r.out),
    r.out,
  );

  // Boundary: the same 2-op tree passes only when --min-ops says 2 is enough,
  // which proves the UNKNOWN above came from the count gate and not a crash.
  r = run(dir, 'scripts/perf-gate.js', ['--min-ops', '2']);
  check(
    'boundary: 2 ops with --min-ops 2 -> PASSED exit 0',
    r.code === 0 && /PERF GATE: PASSED/.test(r.out),
    r.out,
  );

  // --min-ops 0 must not disable the zero-op rule.
  r = run(dir, 'scripts/perf-gate.js', ['--min-ops', '0']);
  check(
    'negative: --min-ops 0 rejected -> UNKNOWN exit 2',
    r.code === 2 && /PERF GATE: UNKNOWN/.test(r.out) && /positive integer/.test(r.out) && !/PERF GATE: PASSED/.test(r.out),
    r.out,
  );

  // A measured op with no baseline entry is not a verdict.
  dir = gateTree({
    ops: fakeModule(['generateKeypair', 'encapsulate', 'decapsulate']),
    baseline: { 'ML-KEM-768.keygen': GENEROUS, 'ML-KEM-768.encaps': GENEROUS },
  });
  r = run(dir, 'scripts/perf-gate.js', ['--baseline', path.join(dir, 'baseline.json')]);
  check(
    'negative: baseline missing an op -> UNKNOWN exit 2, never PASSED',
    r.code === 2 && /PERF GATE: UNKNOWN/.test(r.out) && /3 ops tested/.test(r.out) && /without a valid baseline/.test(r.out) && !/PERF GATE: PASSED/.test(r.out),
    r.out,
  );

  // A malformed baseline entry used to yield NaN ratios, which compared as PASS.
  dir = gateTree({
    ops: fakeModule(['generateKeypair', 'encapsulate', 'decapsulate']),
    baseline: { 'ML-KEM-768.keygen': {}, 'ML-KEM-768.encaps': GENEROUS, 'ML-KEM-768.decaps': GENEROUS },
  });
  r = run(dir, 'scripts/perf-gate.js', ['--baseline', path.join(dir, 'baseline.json')]);
  check(
    'negative: malformed baseline entry -> UNKNOWN exit 2, never PASSED',
    r.code === 2 && /PERF GATE: UNKNOWN/.test(r.out) && /invalid baseline/.test(r.out) && !/PERF GATE: PASSED/.test(r.out),
    r.out,
  );

  // An explicitly named baseline that does not exist must not fall back to defaults.
  dir = gateTree({ ops: fakeModule(['generateKeypair', 'encapsulate', 'decapsulate']) });
  r = run(dir, 'scripts/perf-gate.js', ['--baseline', path.join(dir, 'no-such-baseline.json')]);
  check(
    'negative: missing --baseline file -> UNKNOWN exit 2, never PASSED',
    r.code === 2 && /PERF GATE: UNKNOWN/.test(r.out) && /baseline file not found/.test(r.out) && !/PERF GATE: PASSED/.test(r.out),
    r.out,
  );

  // Flip one op over the hard-fail threshold: the same tree goes FAIL exit 1.
  const slowDecaps = 'function decapsulate(secretKey, ciphertext) { const end = process.hrtime.bigint() + 200000n; while (process.hrtime.bigint() < end) {} return new Uint8Array(4); }';
  dir = gateTree({
    ops: fakeModule(['generateKeypair', 'encapsulate', 'decapsulate'], { decapsulate: slowDecaps }),
    baseline: {
      'ML-KEM-768.keygen': GENEROUS,
      'ML-KEM-768.encaps': GENEROUS,
      'ML-KEM-768.decaps': { mean: 1e-9, p95: 1e-9 },
    },
  });
  r = run(dir, 'scripts/perf-gate.js', ['--baseline', path.join(dir, 'baseline.json')]);
  check(
    'negative: one op over threshold -> FAILED exit 1',
    r.code === 1 && /PERF GATE: FAILED/.test(r.out) && /1 failures/.test(r.out),
    r.out,
  );

  // bench-v33: zero measured benchmarks must not exit 0.
  dir = makeTree({ 'scripts/bench-v33.cjs': BENCH_SRC });
  r = run(dir, 'scripts/bench-v33.cjs');
  check(
    'negative: bench-v33 zero results -> non-zero exit',
    r.code !== 0 && r.code !== null && /BENCH FAILED/.test(r.out) && /0 operations measured/.test(r.out),
    'code=' + r.code + ' ' + r.out,
  );

  // Positive control: one working section yields results and exit 0.
  const fakeKem = [
    'function keygen() { return { publicKey: new Uint8Array(4), secretKey: new Uint8Array(4) }; }',
    'function encaps(publicKey) { return new Uint8Array(4); }',
    'function decaps(ct, secretKey) { return new Uint8Array(4); }',
    'module.exports = { keygen, encaps, decaps };',
    '',
  ].join('\n');
  dir = makeTree({
    'scripts/bench-v33.cjs': BENCH_SRC,
    'packages/pqc-kem/index.js': fakeKem,
  });
  r = run(dir, 'scripts/bench-v33.cjs');
  check(
    'positive: bench-v33 with measured ops -> exit 0, no BENCH FAILED',
    r.code === 0 && /ML-KEM keygen/.test(r.out) && !/BENCH FAILED/.test(r.out),
    'code=' + r.code + ' ' + r.out,
  );
}

try {
  main();
  cleanup();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail === 0 ? 0 : 1);
} catch (e) {
  cleanup();
  console.error('test-perf-gate error: ' + e.message);
  process.exit(1);
}
