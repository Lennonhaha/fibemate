#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * Smoke Test —Minimal health check
 * 
 * Verifies:
 *   - Core modules load without error
 *   - Basic roundtrip (keygen —encaps —decaps) works
 *   - SM2/SM3/SM4 modules are importable
 * 
 * Exit codes:
 *   0 = all passed
 *   1 = any check failed
 */

const assert = require('assert');

console.log('FIBEMATE Smoke Test\n');

let checks = 0;
let passed = 0;

function check(name, fn) {
  checks++;
  try {
    fn();
    passed++;
    console.log(`  —${name}`);
  } catch (err) {
    console.error(`  ❌${name}: ${err.message}`);
  }
}

// === Module Load Checks ===
check('ML-KEM-768 module loads', () => {
  const mlKem = require('../www/crypto/ml-kem-768.js');
  assert(typeof mlKem.generateKeypair === 'function');
  assert(typeof mlKem.encapsulate === 'function');
  assert(typeof mlKem.decapsulate === 'function');
});

check('SM2 module loads', () => {
  const sm2 = require('../www/crypto/sm2-bigint-ec.js');
  assert(typeof sm2.makePoint === 'function');
});

check('SM3 module loads', () => {
  const sm3 = require('../www/crypto/sm3-browser.js');
  assert(typeof sm3.digest === 'function');
});

check('SM4 module loads', () => {
  const sm4 = require('../www/crypto/sm4-browser.js');
  assert(typeof sm4.encrypt === 'function');
});

// === Basic Roundtrip ===
check('ML-KEM roundtrip', () => {
  const mlKem = require('../www/crypto/ml-kem-768.js');
  const kp = mlKem.generateKeypair();
  assert(kp.publicKey.length === 1184); // ML-KEM-768 pk size
  assert(kp.secretKey.length === 2400); // ML-KEM-768 sk size

  const enc = mlKem.encapsulate(kp.publicKey);
  assert(enc.ciphertext.length === 1088); // ML-KEM-768 ct size
  assert(enc.sharedSecret.length === 32);

  // The two sides must agree. FIPS 203 defines one shared secret K, computed
  // by encapsulate and recovered by decapsulate; a version where each side
  // hashes its own copy agrees with itself and disagrees with its peer, which
  // is the failure mode that no round-trip-only test can see.
  const dec = mlKem.decapsulate(kp.secretKey, enc.ciphertext);
  assert(dec.length === 32);
  const encHex = Buffer.from(enc.sharedSecret).toString('hex');
  const decHex = Buffer.from(dec).toString('hex');
  assert(encHex === decHex, `encapsulate and decapsulate disagree: ${encHex} != ${decHex}`);

  const dec2 = mlKem.decapsulate(kp.secretKey, enc.ciphertext);
  assert(Buffer.from(dec2).toString('hex') === decHex, 'decapsulate is not deterministic');

  // (secretKey, ciphertext) is the order the package, the docs and the C addon
  // all use. The reverse order used to be accepted silently in an older
  // wrapper, and it fails here rather than producing a wrong secret.
  assert.throws(
    () => mlKem.decapsulate(enc.ciphertext, kp.secretKey),
    (e) => e instanceof RangeError && /secretKey/.test(e.message),
    'decapsulate(ciphertext, secretKey) must be rejected, not reinterpreted'
  );
});

check('SM3 digest produces 256-bit output', () => {
  const sm3 = require('../www/crypto/sm3-browser.js');
  const hash = sm3.digest('test');
  assert(hash.length === 32); // 256 bits = 32 bytes
});

// === Summary ===
console.log(`\n${passed}/${checks} checks passed`);

if (passed < checks) {
  console.error('\nSMOKE TEST FAILED');
  process.exit(1);
}

console.log('SMOKE TEST PASSED');
