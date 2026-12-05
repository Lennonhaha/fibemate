// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
//
// Parity gate for the two shipped SM2 artifacts.
//
// www/crypto/sm2-browser.bundle.js is what the site loads; www/crypto/
// sm2-browser.cjs.js is what scripts/ci-gm-sm2.cjs exercises. They come from
// one source but are not byte-identical builds, so a green KAT on the .cjs
// file said nothing about the bytes a browser actually gets. That is the
// "tested artifact is not the shipped artifact" failure mode - the same family
// as the SBOM copy that drifted (#850) and the actionlint run on the wrong
// branch (#575). This gate closes it.
//
// What is checked, and why not less:
//   1. The bundle loads in a browser-faithful sandbox: window, crypto
//      .getRandomValues and TextEncoder exist; require, module, process and
//      node:crypto do not. If the bundle starts leaning on a Node global, this
//      goes red here instead of on the live site.
//   2. Every SM2Browser member the repository actually references under www/
//      is present on the bundle, and every member referenced under scripts/ is
//      present on the cjs build. That is the consumer-visible surface, not a
//      cosmetic key-list comparison.
//   3. Shared public members behave the same: both accept the same KAT
//      signature, both decrypt the same KAT ciphertext, and a keypair from one
//      build signs/encrypts into something the other build accepts. These are
//      fatal on mismatch.
//   4. Ciphertext framing is asserted structurally (C1 length, C2+C3 length),
//      not merely "decrypt returned something".
//
// Asymmetry that is real and therefore only reported: the bundle exposes
// getGlobalCurve() and _BigInteger() because www/crypto/hybrid-kem-client.js
// uses them; the cjs build does not. That is a build-configuration difference,
// not a behavioural one, and no CI script needs those two.
//
// Exit codes: 0 = parity holds, 1 = mismatch, 2 = harness error.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const BUNDLE = process.env.SM2_BUNDLE_PATH || path.join(root, 'www/crypto/sm2-browser.bundle.js');
const CJS = path.join(root, 'www/crypto/sm2-browser.cjs.js');
const KAT = path.join(root, 'packages/sm2-ref/test/kat/sm2-KAT.json');

let failures = 0;

function fail(msg) {
  console.error('FAIL: ' + msg);
  failures++;
}

function harnessError(msg) {
  console.error('HARNESS ERROR: ' + msg);
  process.exit(2);
}

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!/node_modules|\.git|[\\/]docs[\\/]tsa/.test(p)) walk(p, out);
    } else if (/\.(js|cjs|mjs|html)$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

// Which SM2Browser members does each consumer set actually reference?
function requiredMembers(subdir) {
  const files = walk(path.join(root, subdir), []);
  const used = new Set();
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8');
    const re = /SM2Browser\.([A-Za-z_$][\w$]*)/g;
    let m;
    while ((m = re.exec(s))) used.add(m[1]);
  }
  return used;
}

function loadBundleInBrowserSandbox() {
  const source = fs.readFileSync(BUNDLE, 'utf8');
  const sandbox = { window: {}, crypto: webcrypto, TextEncoder, TextDecoder, console };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox.window;
  const context = vm.createContext(sandbox);
  new vm.Script(source, { filename: BUNDLE }).runInContext(context);
  const api = sandbox.window.SM2Browser || sandbox.SM2Browser;
  if (!api) harnessError('bundle did not publish SM2Browser');
  return api;
}

function checkMembers(label, api, required) {
  const missing = [...required].filter((k) => typeof api[k] !== 'function');
  if (missing.length) fail(`${label} is missing referenced members: ${missing.join(', ')}`);
  else console.log(`ok  ${label} exposes every referenced member (${[...required].sort().join(', ')})`);
}

function main() {
  for (const f of [BUNDLE, CJS, KAT]) if (!fs.existsSync(f)) harnessError('missing ' + f);

  const bundle = loadBundleInBrowserSandbox();
  const cjs = require(CJS);
  console.log('ok  bundle loaded with no require/module/process (browser-faithful sandbox)');

  const siteNeeds = requiredMembers('www');
  const ciNeeds = requiredMembers('scripts');
  checkMembers('shipped bundle', bundle, siteNeeds);
  checkMembers('cjs build', cjs, ciNeeds);

  const bundleOnly = Object.keys(bundle).filter((k) => !(k in cjs)).sort();
  if (bundleOnly.length) console.log(`note build asymmetry (bundle-only): ${bundleOnly.join(', ')}`);

  const kat = JSON.parse(fs.readFileSync(KAT, 'utf8'));
  const v = kat[0];
  const msg = Buffer.from(v.message, 'hex').toString();
  const plain = Buffer.from(v.plaintext, 'hex').toString();

  const bOk = bundle.verify(v.publicKey, v.signature, msg) === true;
  const cOk = cjs.verify(v.publicKey, v.signature, msg) === true;
  if (bOk && cOk) console.log('ok  both builds accept the same KAT #0 signature');
  else fail(`KAT #0 signature: bundle=${bOk} cjs=${cOk}`);

  const bPlain = bundle.decrypt(v.privateKey, v.ciphertext);
  const cPlain = cjs.decrypt(v.privateKey, v.ciphertext);
  if (bPlain === plain && cPlain === plain) console.log('ok  both builds decrypt KAT #0 ciphertext to the same plaintext');
  else fail(`KAT #0 decrypt: bundle=${bPlain === plain} cjs=${cPlain === plain}`);

  const kp = cjs.generateKeypair();
  const pub = kp.publicKey;
  const priv = kp.privateKey;
  if (!pub || !priv) harnessError('generateKeypair() shape not understood: ' + Object.keys(kp));

  const text = 'parity-probe-message';
  const sigC = cjs.sign(priv, text);
  const sigB = bundle.sign(priv, text);
  if (bundle.verify(pub, sigC, text) && cjs.verify(pub, sigB, text)) {
    console.log('ok  cross-artifact sign/verify in both directions');
  } else {
    fail('cross-artifact sign/verify failed');
  }

  const encC = cjs.encrypt(pub, text);
  const encB = bundle.encrypt(pub, text);
  if (bundle.decrypt(priv, encC) === text && cjs.decrypt(priv, encB) === text) {
    console.log('ok  cross-artifact encrypt/decrypt in both directions');
  } else {
    fail('cross-artifact encrypt/decrypt failed');
  }

  // Structural assertion: C1 is 64 bytes (no 04 prefix in this build), C2 is
  // the plaintext length, C3 is 32 bytes. "It decrypted" is not enough.
  const hex = String(encB);
  const rest = hex.length - 128;
  const expected = Buffer.byteLength(text, 'utf8') * 2 + 64;
  if (rest === expected) {
    console.log(`ok  ciphertext framing: C1=128 hex (unprefixed), C2+C3=${rest} hex (expected ${expected})`);
  } else {
    fail(`ciphertext framing: total=${hex.length}, rest=${rest}, expected=${expected}`);
  }

  if (failures) {
    console.error(`\nparity gate FAILED (${failures} check(s))`);
    process.exit(1);
  }
  console.log('\nparity gate PASSED');
}

main();
