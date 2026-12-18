// SPDX-License-Identifier: Apache-2.0
// Negative controls for the KEM boundary: FIPS 203 §7.2 (encapsulation key) and
// §7.3 (decapsulation key). The checks exist in the JS backend and were exported,
// but the public API never called them, so a caller could hand a non-canonical
// public key to encapsulate() or a secret key whose stored H(ek) disagrees with
// the embedded ek to decapsulate(). fibemate-core already refuses both, with the
// messages asserted here, so the two packages agree at the boundary.
const test = require('node:test');
const assert = require('node:assert');
const kem = require('../packages/pqc-kem');

const K = 3;
const PK = 1184;
const SK = 2400;
const CT = 1088;

test('the parameter set is the one these lengths assume', () => {
  assert.strictEqual(kem.PUBLIC_KEY_BYTES, PK);
  assert.strictEqual(kem.SECRET_KEY_BYTES, SK);
  assert.strictEqual(kem.CIPHERTEXT_BYTES, CT);
});

test('a well-formed keypair still encapsulates and decapsulates', () => {
  const { publicKey, secretKey } = kem.generateKeypair();
  assert.strictEqual(kem.encapsKeyCheck(publicKey), true);
  assert.strictEqual(kem.decapsKeyCheck(secretKey), true);
  const { ciphertext, sharedSecret } = kem.encapsulate(publicKey);
  const back = kem.decapsulate(secretKey, ciphertext);
  assert.deepStrictEqual(Buffer.from(back), Buffer.from(sharedSecret));
});

test('encapsulate refuses a non-canonical public key', () => {
  const { publicKey } = kem.generateKeypair();
  const bad = Uint8Array.from(publicKey);
  // The first 12-bit coefficient becomes 0xFFF = 4095, which survives
  // byteDecode (it reduces mod q) but not the re-encode comparison.
  bad[0] = 0xff;
  bad[1] = 0x0f;
  assert.strictEqual(kem.encapsKeyCheck(bad), false);
  assert.throws(
    () => kem.encapsulate(bad),
    /encapsulate: public key is not canonical \(FIPS 203 7\.2\)/
  );
});

test('encapsulate refuses a public key of the wrong length', () => {
  assert.throws(
    () => kem.encapsulate(new Uint8Array(PK - 1)),
    /encapsulate: public key must be 1184 bytes, got 1183/
  );
});

test('encapsulate refuses a non-Uint8Array', () => {
  assert.throws(() => kem.encapsulate(Array.from({ length: PK }, () => 0)), /must be a Uint8Array/);
  assert.throws(() => kem.encapsulate(null), /must be a Uint8Array/);
});

test('decapsulate refuses a secret key whose H(ek) does not match the embedded ek', () => {
  const { secretKey } = kem.generateKeypair();
  const bad = Uint8Array.from(secretKey);
  // Layout: K*384 indCpa sk | 1184 ek | 32 H(ek) | 32 z.
  const hOff = K * 384 + PK;
  bad[hOff + 31] ^= 0x01;
  assert.strictEqual(kem.decapsKeyCheck(bad), false);
  assert.throws(
    () =>
      kem.decapsulate(bad, new Uint8Array(CT)),
    /decapsulate: secret key is inconsistent \(H\(ek\) mismatch, FIPS 203 7\.3\)/
  );
});

test('decapsulate refuses a truncated ciphertext', () => {
  const { secretKey } = kem.generateKeypair();
  assert.throws(
    () => kem.decapsulate(secretKey, new Uint8Array(CT - 1)),
    /decapsulate: ciphertext must be 1088 bytes, got 1087/
  );
});

test('decapsulate refuses a secret key of the wrong length', () => {
  assert.throws(
    () => kem.decapsulate(new Uint8Array(SK - 1), new Uint8Array(CT)),
    /decapsulate: secretKey must be 2400 bytes, got 2399/
  );
});
