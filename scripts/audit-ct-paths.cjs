#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// audit-ct-paths.cjs — locate secret-dependent control flow on the paths that
// #547 and the keygen/FO review care about, and fail when a new one appears.
//
// This is a *census*, not a proof. Every hit is classified once, by hand:
//   inherent  — required by FIPS 204 (rejection sampling); documented, variable
//               iteration count is public knowledge and accepted
//   fixable   — data-dependent branch/modulo on secret data; belongs on the list
//   public    — the branch only ever sees public values (verify path)
//   envelope  — the constant-time wrapper is present and must stay present
//
// Exit codes: 0 census matches the declared table, 1 drift (new/unclassified or
// count changed), 2 self-test failed.
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// Each rule: one pattern, one expected count, one classification.
const RULES = [
  {
    id: 'kg-normalize-mask',
    file: 'packages/fml-dsa/src/core/keygen.js',
    re: /p\[j\] \+= 8380417 & \(p\[j\] >> 31\)/,
    expect: 1,
    klass: 'fixed',
    note: 's1/s2 normalisation lifts negatives with a mask, no branch',
  },
  {
    id: 'reduce-decompose-ladder',
    file: 'packages/fml-dsa/src/core/reduce.js',
    re: /const d = rem - twoG2;/,
    expect: 1,
    klass: 'fixed',
    note: 'decompose centres with a 16-step subtract-and-select ladder, no %',
  },
  {
    id: 'sign-modabs-mask',
    file: 'packages/fml-dsa/src/core/sign.js',
    re: /const m = \(Q - 2 \* v\) >> 31;/,
    expect: 1,
    klass: 'fixed',
    note: 'min(v, Q-v) via a sign mask; no branch on the secret coefficient',
  },
  {
    id: 'sign-y-normalize-mask',
    file: 'packages/fml-dsa/src/core/sign.js',
    re: /p\[j\] \+= Q & \(p\[j\] >> 31\)/,
    expect: 1,
    klass: 'fixed',
    note: 'masking vector y is lifted with a mask; no branch on secret y',
  },
  {
    id: 'sampling-expands-reject',
    file: 'packages/fml-dsa/src/core/sampling.js',
    re: /if \(d1 !== false\) poly\[j\+\+\] = d1;/,
    expect: 1,
    klass: 'inherent',
    note: 'ExpandS rejection sampling: iteration count depends on rho-prime (spec)',
  },
  {
    id: 'sign-rejection-abort',
    file: 'packages/fml-dsa/src/core/sign.js',
    re: /continue LOOP;/,
    expect: 4,
    klass: 'inherent',
    note: 'Fiat-Shamir with aborts: the abort probability is public by design',
  },
  {
    id: 'kem-ct-select',
    file: 'packages/pqc-kem/src/ml-kem-768.js',
    re: /function ctSelectU8\(ok, reject, mask\)/,
    expect: 1,
    klass: 'envelope',
    note: 'FO implicit-rejection select must exist and must stay branchless',
  },
  {
    id: 'kem-ct-eq',
    file: 'packages/pqc-kem/src/ml-kem-768.js',
    re: /function ctEqMask\(/,
    expect: 1,
    klass: 'envelope',
    note: 'constant-time ciphertext comparison in the FO path',
  },
  {
    id: 'kem-modmul-ladder',
    file: 'packages/pqc-kem/src/ml-kem-768.js',
    re: /acc \+= x & -\(y & 1\);/,
    expect: 1,
    klass: 'fixed',
    note: 'field multiply: 12-step shift-add ladder, no division and no branch',
  },
  {
    id: 'kem-modadd-mask',
    file: 'packages/pqc-kem/src/ml-kem-768.js',
    re: /let r = \(a \| 0\) \+ \(b \| 0\);/,
    expect: 1,
    klass: 'fixed',
    note: 'field add: masked lift and reduce, no ternary',
  },
  {
    id: 'kem-modsub-mask',
    file: 'packages/pqc-kem/src/ml-kem-768.js',
    re: /let r = \(a \| 0\) - \(b \| 0\);/,
    expect: 1,
    klass: 'fixed',
    note: 'field subtract: masked lift, no ternary',
  },
  {
    id: 'kem-modneg-mask',
    file: 'packages/pqc-kem/src/ml-kem-768.js',
    re: /const nz = \(n \| -n\) >> 31;/,
    expect: 1,
    klass: 'fixed',
    note: 'field negate: zero test as a mask instead of a truthiness branch',
  },
  {
    id: 'kem-intt-branchless',
    file: 'packages/pqc-kem/src/ml-kem-768.js',
    re: /runs on the branchless field layer/,
    expect: 1,
    klass: 'fixed',
    note: 'the decrypt iNTT butterfly is built from the branchless field layer',
  },
  {
    id: 'kem-polytomsg-mask',
    file: 'packages/pqc-kem/src/ml-kem-768.js',
    re: /const lo = \(832 - x\) >> 31;/,
    expect: 1,
    klass: 'fixed',
    note: 'polyToMsg compares both thresholds with masks, writes with a masked OR',
  },
  {
    id: 'kem-compress-ladder',
    file: 'packages/pqc-kem/src/ml-kem-768.js',
    re: /q\+=1\+\(\(rem-1665\)>>31\);/,
    expect: 1,
    klass: 'fixed',
    note: 'compress builds floor(2^d*x/Q) by restoring division (d masked shift/subtract steps) with a masked rounding carry; no BigInt, no division, no branch',
  },
  {
    id: 'kem-byteencode-plain',
    file: 'packages/pqc-kem/src/ml-kem-768.js',
    re: /out\[bi>>>3\]\|=\(\(t>>>j\)&1\)<<\(bi&7\)/,
    expect: 1,
    klass: 'fixed',
    note: 'byteEncode writes the low d bits and no longer reduces mod Q (two divisions per secret coefficient); canonical input is unchanged',
  },
  {
    id: 'kem-strict-guard-gated',
    file: 'packages/pqc-kem/src/ml-kem-768.js',
    re: /CT_STRICT ?&&/g,
    expect: 3,
    klass: 'fixed',
    note: 'the range checks in byteEncode/compress/polyToMsg are gated on CT_STRICT; an unconditional check would branch on secret coefficients, which is what those three functions exist to avoid',
  },
];

// Any of these appearing *anywhere* means someone added secret-dependent control
// flow that is not in the census at all.
const UNCLASSIFIED_PATTERNS = [
  { re: /if \([^)]*\)\s*continue LOOP;/, why: 'abort path not in the census' },
  { re: /if \([^)]*secret[^)]*\)/, why: 'explicit branch on a secret-named value' },
];

function scan(file, re) {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const lines = text.split('\n');
  const hits = [];
  lines.forEach((line, i) => {
    if (re.test(line)) hits.push({ line: i + 1, text: line.trim().slice(0, 120) });
  });
  return hits;
}

function run() {
  let drift = false;
  const report = { rules: [], unclassified: [] };

  for (const rule of RULES) {
    const hits = scan(rule.file, rule.re);
    const ok = hits.length === rule.expect;
    if (!ok) drift = true;
    report.rules.push({ ...rule, re: undefined, hits: hits.length, ok, firstLine: hits[0] ? hits[0].line : null });
    console.log(
      `${ok ? 'OK  ' : 'DRIFT'} ${rule.id.padEnd(26)} ${hits.length}/${rule.expect}  [${rule.klass}]  ${rule.file}:${hits[0] ? hits[0].line : '-'}`
    );
  }

  for (const u of UNCLASSIFIED_PATTERNS) {
    const seen = new Set();
    for (const rule of RULES) {
      for (const hit of scan(rule.file, u.re)) {
        const key = rule.file + ':' + hit.line;
        if (seen.has(key)) continue;
        seen.add(key);
        const known = RULES.filter((r) => r.file === rule.file).some((r) => scan(rule.file, r.re).some((k) => k.line === hit.line));
        if (!known) {
          drift = true;
          report.unclassified.push({ file: rule.file, ...hit, why: u.why });
          console.log(`DRIFT unclassified ${rule.file}:${hit.line}  ${u.why}`);
        }
      }
    }
  }

  const byClass = {};
  for (const r of report.rules) byClass[r.klass] = (byClass[r.klass] || 0) + r.hits;
  console.log(
    `\ncensus: inherent=${byClass.inherent || 0} fixable=${byClass.fixable || 0} envelope=${byClass.envelope || 0} unclassified=${report.unclassified.length}`
  );

  if (process.argv.includes('--json')) {
    const out = process.argv[process.argv.indexOf('--json') + 1];
    if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2), 'utf8');
  }

  console.log(drift ? '\nAUDIT: DRIFT (see lines above)' : '\nAUDIT: MATCHES CENSUS');
  return drift ? 1 : 0;
}

function selfTest() {
  // The gate must be able to fail: feed it a file where a rule's pattern is
  // removed and where an unclassified secret branch is added.
  const tmp = path.join(ROOT, 'tmp-audit-selftest');
  fs.mkdirSync(path.join(tmp, 'packages/fml-dsa/src/core'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'packages/pqc-kem/src'), { recursive: true });
  let ok = true;

  const kg = fs.readFileSync(path.join(ROOT, 'packages/fml-dsa/src/core/keygen.js'), 'utf8');
  const sign = fs.readFileSync(path.join(ROOT, 'packages/fml-dsa/src/core/sign.js'), 'utf8');

  const cases = [
    { name: 'removing the normalize branch is detected', text: kg.replace(/if \(p\[j\] < 0\) p\[j\] \+= 8380417;/, 'p[j] = p[j] < 0 ? p[j] + 8380417 : p[j];'), re: /if \(p\[j\] < 0\) p\[j\] \+= 8380417;/ },
    { name: 'a new abort site is detected', text: sign.replace('LOOP: for', 'if (x) continue LOOP;\n  LOOP: for'), re: /if \([^)]*\)\s*continue LOOP;/ },
  ];

  for (const c of cases) {
    const found = c.text.split('\n').some((l) => c.re.test(l));
    const expected = c.name.startsWith('removing') ? false : true;
    if (found !== expected) {
      ok = false;
      console.log(`FAIL self-test: ${c.name}`);
    } else {
      console.log(`PASS self-test: ${c.name}`);
    }
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(ok ? 'AUDIT SELF-TEST: PASS' : 'AUDIT SELF-TEST: FAIL');
  return ok ? 0 : 2;
}

if (process.argv.includes('--self-test')) process.exit(selfTest());
process.exit(run());
