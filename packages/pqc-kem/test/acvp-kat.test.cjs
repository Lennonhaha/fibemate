// SPDX-License-Identifier: Apache-2.0
// ACVP ML-KEM keyGen (FIPS 203) — known-answer vectors from NIST.
//
// Vectors live in test/vectors/mlkem-keygen.json (see test/acvp-vectors.mjs for
// provenance and the pinned upstream blob SHAs), so this runs offline on a clean
// checkout. Everything goes through the package's public entry point.
//
// The deterministic entry points are JS-backend by design (see index.js): the KAT
// must not silently switch to a native build that orders the seeds differently.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { test } = require('node:test');

const kem = require('../index.js');
const VECTORS = JSON.parse(fs.readFileSync(path.join(__dirname, 'vectors', 'mlkem-keygen.json'), 'utf8'));

const hexToBytes = h => Buffer.from(h, 'hex');
const bytesEqual = (a, b) => Buffer.from(a).equals(Buffer.from(b));

test('vector file provenance', () => {
  assert.strictEqual(VECTORS.total, 75, 'expected 75 keyGen cases');
  assert.strictEqual(VECTORS.provenance.files.length, 2, 'prompt + expectedResults');
  for (const f of VECTORS.provenance.files) {
    assert.match(f.blob_sha, /^[0-9a-f]{40}$/, 'pinned upstream blob sha');
    assert.match(f.sha256, /^[0-9a-f]{64}$/, 'local checksum');
  }
});

// A `for` over an empty array generates no tests at all, so a corpus that
// parsed to `groups: []` would report success by having nothing to run.
// Assert the shape before generating: at least one group, and the declared
// total must equal the sum of the group sizes.
test('vector file shape is non-empty and internally consistent', () => {
  assert.ok(Array.isArray(VECTORS.groups) && VECTORS.groups.length > 0,
    'groups must be a non-empty array - an empty corpus would generate zero tests');
  const sum = VECTORS.groups.reduce((n, g) => n + (Array.isArray(g.tests) ? g.tests.length : 0), 0);
  assert.strictEqual(sum, VECTORS.total,
    `group sizes (${sum}) must sum to total (${VECTORS.total})`);
  for (const g of VECTORS.groups) {
    assert.ok(Array.isArray(g.tests) && g.tests.length > 0, `group ${g.parameterSet} has no cases`);
  }
});

for (const group of VECTORS.groups) {
  test(`ACVP ML-KEM-keyGen ${group.parameterSet} tgId=${group.tgId} (${group.tests.length} cases)`, () => {
    kem.loadParams(group.parameterSet);
    const failures = [];

    for (const v of group.tests) {
      const kp = kem.generateKeypairDerand(hexToBytes(v.d), hexToBytes(v.z));
      const pkOk = bytesEqual(kp.publicKey, hexToBytes(v.ek));
      const skOk = bytesEqual(kp.secretKey, hexToBytes(v.dk));
      if (!pkOk || !skOk) {
        failures.push({
          tcId: v.tcId,
          pkOk,
          skOk,
          gotPk: Buffer.from(kp.publicKey).toString('hex').slice(0, 32),
          expPk: v.ek.slice(0, 32),
        });
      }
    }

    if (failures.length) console.error('first failure:', JSON.stringify(failures[0], null, 2));
    console.log(`[${group.parameterSet}] keyGen passed=${group.tests.length - failures.length}/${group.tests.length}`);
    assert.strictEqual(failures.length, 0, `${failures.length} failures in ${group.parameterSet}`);
  });
}

test('derand keygen rejects malformed seeds', () => {
  assert.throws(() => kem.generateKeypairDerand(new Uint8Array(31), new Uint8Array(32)), /d must be 32 bytes/);
  assert.throws(() => kem.generateKeypairDerand(new Uint8Array(32), new Uint8Array(16)), /z must be 32 bytes/);
});
