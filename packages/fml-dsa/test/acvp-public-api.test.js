// SPDX-License-Identifier: GPL-3.0-only
// NIST ACVP FIPS 204 full matrix. The manifest covers all 540 upstream
// sigGen/sigVer tests (36 groups); this suite executes the 135 that the public
// external pure interface can reproduce and records the 405 that it cannot.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ml_dsa44, ml_dsa65, ml_dsa87 } from '../src/index.js';

const KAT_DIR = new URL('../kat-vectors/', import.meta.url);
const MANIFEST_SHA256 = '3c976f06170c223e2bd83b32145d99a93c02bce2b8d6288d13082d34fb53f366';
const APIS = { 'ML-DSA-44': ml_dsa44, 'ML-DSA-65': ml_dsa65, 'ML-DSA-87': ml_dsa87 };
const SETS = ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'];
const SIG_BYTES = { 'ML-DSA-44': 2420, 'ML-DSA-65': 3309, 'ML-DSA-87': 4627 };
const PK_BYTES = { 'ML-DSA-44': 1312, 'ML-DSA-65': 1952, 'ML-DSA-87': 2592 };
const SK_BYTES = { 'ML-DSA-44': 2560, 'ML-DSA-65': 4032, 'ML-DSA-87': 4896 };
const EXPECTED = {
  sigGen: {
    groups: 24, tests: 360, files: { 'ML-DSA-44': 120, 'ML-DSA-65': 120, 'ML-DSA-87': 120 },
    runnable: 90, unsupported: 270, reasons: { preHash: 90, 'internal-interface': 180 },
  },
  sigVer: {
    groups: 12, tests: 180, files: { 'ML-DSA-44': 60, 'ML-DSA-65': 60, 'ML-DSA-87': 60 },
    runnable: 45, unsupported: 135, reasons: { preHash: 45, 'internal-interface': 90 },
  },
};

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function bytes(hex, label) {
  assert.equal(typeof hex, 'string', label);
  assert.match(hex, /^(?:[0-9a-f]{2})*$/i, label);
  return Uint8Array.from(Buffer.from(hex, 'hex'));
}

const manifestBytes = readFileSync(new URL('ml-dsa-acvp-manifest.json', KAT_DIR));
assert.equal(sha256(manifestBytes), MANIFEST_SHA256,
  'ACVP manifest changed. Regenerate with node test/kat-siggen-fetch.mjs');
const manifest = JSON.parse(manifestBytes.toString('utf8'));
assert.equal(manifest.schema, 'fibemate-acvp-mldsa-manifest/1');
assert.equal(manifest.source.repository, 'usnistgov/ACVP-Server');
assert.equal(manifest.source.commit, '2972def23bf9f3680c2c531561ed9bdd0f1086ad');
assert.equal(manifest.source.revision, 'FIPS204');
assert.equal(manifest.source.vsId, 42);
assert.deepEqual(manifest.source.modes.sigGen.prompt, {
  gitBlob: 'd8325788fe4805a9598490f14c6adec07fe648fe',
  bytes: 5044293,
  sha256: '447749d72817b211160d243311ce32302f3023e59c355b0f70be2bd3e9e7830d',
});
assert.deepEqual(manifest.source.modes.sigGen.expected, {
  gitBlob: 'd9923ac185db3955a1a1c8e4009ded404a4eec9b',
  bytes: 2511972,
  sha256: '228d011bbe274aeb93e22eea1e0d57b78f43795cf6a64fb5ef1e626485a0bedb',
});
assert.deepEqual(manifest.source.modes.sigVer.prompt, {
  gitBlob: 'e12e0624ed8fd949c274785907fb351acbf7e90c',
  bytes: 3091612,
  sha256: 'aeba1135e5dbda1681369cc7a7598c3d53e492d1c9881098556ba4dbe067b376',
});
assert.deepEqual(manifest.source.modes.sigVer.expected, {
  gitBlob: 'f95cb6ca447eb3818bac26f36db9f9b8b2853623',
  bytes: 13956,
  sha256: '99c5b82abf37bdf6f7bd11c6976e4d8007d70f9953dc13566232404647865bb8',
});

const vectorsByMode = {};
for (const mode of ['sigGen', 'sigVer']) {
  const expected = EXPECTED[mode];
  const entry = manifest.modes[mode];
  assert.equal(entry.testGroupCount, expected.groups, mode + ' group count');
  assert.equal(entry.testCount, expected.tests, mode + ' test count');
  assert.equal(entry.files.length, SETS.length, mode + ' file count');
  assert.equal(entry.groups.length, expected.groups, mode + ' manifest group count');

  const groups = new Map(entry.groups.map((g) => [g.tgId, g]));
  assert.equal(groups.size, expected.groups, mode + ' unique tgId');
  const fileHashes = new Map();
  const vectors = [];
  for (const set of SETS) {
    const files = entry.files.filter((f) => f.parameterSet === set);
    assert.equal(files.length, 1, mode + ' file for ' + set);
    const meta = files[0];
    const buf = readFileSync(new URL(meta.file, KAT_DIR));
    assert.equal(buf.length, meta.bytes, meta.file + ' byte length');
    assert.equal(sha256(buf), meta.sha256, meta.file + ' sha256');
    fileHashes.set(meta.file, meta.sha256);
    const rows = JSON.parse(buf.toString('utf8'));
    assert.ok(Array.isArray(rows), meta.file + ' is an array');
    assert.equal(rows.length, meta.testCount, meta.file + ' testCount');
    assert.equal(meta.testCount, expected.files[set], meta.file + ' expected count');
    vectors.push(...rows);
  }
  assert.equal(vectors.length, expected.tests, mode + ' total vectors');

  const tcIds = vectors.map((v) => v.tcId).sort((a, b) => a - b);
  assert.deepEqual(tcIds, Array.from({ length: expected.tests }, (_, i) => i + 1),
    mode + ' tcId range 1..' + expected.tests);

  const derivedReasons = {};
  let derivedRunnable = 0;
  for (const g of entry.groups) {
    const rows = vectors.filter((v) => v.tgId === g.tgId);
    assert.equal(rows.length, g.testCount, mode + ' tgId ' + g.tgId + ' test count');
    assert.equal(g.testCount, 15, mode + ' tgId ' + g.tgId + ' is 15');
    assert.equal(rows[0].tcId, g.tcIdMin, mode + ' tgId ' + g.tgId + ' tcIdMin');
    assert.equal(rows[rows.length - 1].tcId, g.tcIdMax, mode + ' tgId ' + g.tgId + ' tcIdMax');
    assert.equal(g.fileSha256, fileHashes.get(g.file), mode + ' tgId ' + g.tgId + ' file pin');
    const runnable = g.signatureInterface === 'external' && g.preHash === 'pure';
    const reason = runnable ? null : (g.signatureInterface !== 'external' ? 'internal-interface' : 'preHash');
    assert.equal(g.publicApiRunnable, runnable, mode + ' tgId ' + g.tgId + ' runnable');
    assert.equal(g.publicApiReason, reason, mode + ' tgId ' + g.tgId + ' reason');
    if (runnable) derivedRunnable += g.testCount;
    else derivedReasons[reason] = (derivedReasons[reason] || 0) + g.testCount;
    for (const v of rows) {
      assert.equal(v.parameterSet, g.parameterSet);
      assert.equal(v.signatureInterface, g.signatureInterface);
      assert.equal(v.preHash, g.preHash);
      if (mode === 'sigGen') assert.equal(v.deterministic, g.deterministic);
      else assert.equal(v.deterministic, undefined);
    }
  }
  assert.equal(derivedRunnable, expected.runnable, mode + ' runnable count');
  assert.equal(vectors.length - derivedRunnable, expected.unsupported, mode + ' unsupported count');
  assert.deepEqual(derivedReasons, expected.reasons, mode + ' unsupported reasons');
  assert.equal(entry.publicApiRunnable, expected.runnable);
  assert.equal(entry.publicApiUnsupported, expected.unsupported);
  assert.deepEqual(entry.unsupportedByReason, expected.reasons);
  vectorsByMode[mode] = vectors;
}
assert.equal(manifest.summary.testCount, 540);
assert.equal(manifest.summary.testGroupCount, 36);
assert.equal(manifest.summary.publicApiRunnable, 135);
assert.equal(manifest.summary.publicApiUnsupported, 405);
assert.deepEqual(manifest.summary.unsupportedByReason, { preHash: 135, 'internal-interface': 270 });

let executed = 0;
let negativeChecks = 0;
const sigGenSign = {};

for (const mode of ['sigGen', 'sigVer']) {
  const supported = vectorsByMode[mode].filter(
    (v) => v.signatureInterface === 'external' && v.preHash === 'pure');
  assert.equal(supported.length, EXPECTED[mode].runnable);
  let deterministic = 0;
  let randomized = 0;
  let accept = 0;
  let reject = 0;
  const randomChecked = new Set();

  for (const v of supported) {
    const id = `${mode} tgId=${v.tgId} tcId=${v.tcId}`;
    const api = APIS[v.parameterSet];
    assert.ok(api, id + ' parameter set');
    const msg = bytes(v.message, id + ' message');
    const ctx = bytes(v.context, id + ' context');
    assert.ok(ctx.length <= 255, id + ' context length');

    if (mode === 'sigGen') {
      const sk = bytes(v.sk, id + ' sk');
      const expectedSig = bytes(v.signature, id + ' signature');
      assert.equal(sk.length, SK_BYTES[v.parameterSet], id + ' sk length');
      assert.equal(expectedSig.length, SIG_BYTES[v.parameterSet], id + ' signature length');
      let opts;
      if (v.deterministic) {
        opts = { context: ctx, extraEntropy: false };
        deterministic++;
      } else {
        const rnd = bytes(v.rnd, id + ' rnd');
        assert.equal(rnd.length, 32, id + ' rnd length');
        opts = { context: ctx, extraEntropy: rnd };
        randomized++;
        if (!randomChecked.has(v.parameterSet)) {
          randomChecked.add(v.parameterSet);
          const deterministicSig = api.sign(msg, sk, { context: ctx, extraEntropy: false });
          assert.notDeepEqual(deterministicSig, expectedSig,
            id + ' randomized vector must differ from deterministic output');
          negativeChecks++;
        }
      }
      const actual = api.sign(msg, sk, opts);
      assert.equal(actual.length, SIG_BYTES[v.parameterSet], id + ' produced signature length');
      assert.deepEqual(actual, expectedSig, id + ' signature');
      sigGenSign[v.parameterSet] ??= { msg, ctx, sk };
    } else {
      const pk = bytes(v.pk, id + ' pk');
      const sig = bytes(v.signature, id + ' signature');
      assert.equal(pk.length, PK_BYTES[v.parameterSet], id + ' pk length');
      assert.equal(sig.length, SIG_BYTES[v.parameterSet], id + ' signature length');
      assert.ok(msg.length > 0, id + ' message length');
      const verdict = api.verify(sig, msg, pk, { context: ctx });
      assert.equal(typeof verdict, 'boolean', id + ' verdict type');
      assert.equal(verdict, v.testPassed, id + ' verdict');
      if (v.testPassed) {
        accept++;
        const wrongCtx = ctx.length ? ctx.slice() : new Uint8Array(1);
        wrongCtx[0] ^= 1;
        assert.equal(api.verify(sig, msg, pk, { context: wrongCtx }), false, id + ' altered context');
        const wrongMsg = msg.slice();
        wrongMsg[0] ^= 1;
        assert.equal(api.verify(sig, wrongMsg, pk, { context: ctx }), false, id + ' altered message');
        const wrongSig = sig.slice();
        wrongSig[0] ^= 1;
        assert.equal(api.verify(wrongSig, msg, pk, { context: ctx }), false, id + ' altered signature');
        assert.equal(api.verify(sig.subarray(0, sig.length - 1), msg, pk, { context: ctx }), false,
          id + ' truncated signature');
        negativeChecks += 4;
      } else {
        reject++;
      }
    }
    executed++;
  }

  if (mode === 'sigGen') {
    assert.equal(deterministic, 45);
    assert.equal(randomized, 45);
    console.log(`${mode}: ${supported.length}/${vectorsByMode[mode].length} public-API vectors passed ` +
      `(deterministic=${deterministic}, randomized=${randomized}); ` +
      `${vectorsByMode[mode].length - supported.length} unsupported by public API`);
  } else {
    assert.equal(accept, 9);
    assert.equal(reject, 36);
    console.log(`${mode}: ${supported.length}/${vectorsByMode[mode].length} public-API vectors passed ` +
      `(accept=${accept}, reject=${reject}); ` +
      `${vectorsByMode[mode].length - supported.length} unsupported by public API`);
  }
}

for (const [set, v] of Object.entries(sigGenSign)) {
  const api = APIS[set];
  assert.throws(() => api.sign(v.msg, v.sk, { context: v.ctx, extraEntropy: new Uint8Array(31) }),
    /extraEntropy must be 32 bytes/, set + ' rejects 31-byte extraEntropy');
  assert.throws(() => api.sign(v.msg, v.sk, { context: new Uint8Array(256) }),
    /context must be at most 255 bytes/, set + ' rejects 256-byte context');
  assert.throws(() => api.sign(v.msg, v.sk, { externalMu: true }),
    /externalMu is not supported/, set + ' rejects externalMu');
  negativeChecks += 3;
}

assert.equal(executed, 135);
console.log('ACVP full matrix: 540 upstream tests in 36 groups; 135/540 executed via public API ' +
  '(90 sigGen + 45 sigVer), 405 unsupported by public API (preHash 135, internal-interface 270); ' +
  negativeChecks + ' negative/format checks passed');
export const vectorCount = executed;
export const upstreamVectorCount = 540;
