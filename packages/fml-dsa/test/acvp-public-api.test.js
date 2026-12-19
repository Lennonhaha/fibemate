// SPDX-License-Identifier: GPL-3.0-only
// NIST ACVP FIPS 204, pure external interface. See kat-siggen-fetch.mjs --public-api.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ml_dsa44, ml_dsa65, ml_dsa87 } from '../src/index.js';

const file = new URL('../kat-vectors/ml-dsa-public-api.json', import.meta.url);
const vectors = JSON.parse(readFileSync(file, 'utf8'));
export const vectorCount = vectors.length;
assert.equal(vectorCount, 12, 'expected 12 ACVP cases');

function bytes(hex, label) {
  assert.equal(typeof hex, 'string', label);
  assert.match(hex, /^(?:[0-9a-f]{2})*$/i, label);
  return Uint8Array.from(Buffer.from(hex, 'hex'));
}

for (const api of [ml_dsa44, ml_dsa65, ml_dsa87]) {
  for (const mode of ['sigGen', 'sigVer']) {
    const label = api.name + ' ' + mode;
    const cases = vectors.filter(v => v.parameterSet === api.name && v.mode === mode);
    assert.equal(cases.length, 2, label + ' case count');
    assert.equal(cases.filter(v => v.context === '').length, 1, label + ' empty context count');
    if (mode === 'sigVer') {
      assert.equal(cases.filter(v => v.testPassed === true).length, 1, label + ' success count');
    }
    for (const v of cases) {
      const id = label + ' tgId=' + v.tgId + ' tcId=' + v.tcId;
      const msg = bytes(v.message, id);
      const context = bytes(v.context, id);
      const sig = bytes(v.signature, id);
      if (mode === 'sigGen') {
        const actual = api.sign(msg, bytes(v.sk, id), { context, extraEntropy: false });
        assert.deepEqual(actual, sig, id);
      } else {
        const pk = bytes(v.pk, id);
        assert.equal(api.verify(sig, msg, pk, { context }), v.testPassed, id);
        if (v.testPassed) {
          const wrong = context.length ? context.slice() : new Uint8Array(1);
          wrong[0] ^= 1;
          assert.equal(api.verify(sig, msg, pk, { context: wrong }), false, id + ' changed context');
        }
      }
    }
    console.log(label + ': ' + cases.length + ' passed (tgId/tcId ' +
      cases.map(v => v.tgId + '/' + v.tcId).join(', ') + ')');
  }
}
// A damaged negative case can still return false. Pin all inputs, verdicts and IDs.
assert.equal(createHash('sha256').update(JSON.stringify(vectors)).digest('hex'),
  'e722742421434c9cf1ab76556410718c1b64b44ba8aa394416255cd75e9aa08b',
  'ACVP subset changed. Regenerate with node test/kat-siggen-fetch.mjs --public-api');
console.log('ACVP public API: ' + vectorCount + ' vectors and 3 wrong-context checks passed');
