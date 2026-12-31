// SPDX-License-Identifier: GPL-3.0-only
// node test/kat-siggen-fetch.mjs regenerates the full ACVP ML-DSA sigGen/sigVer
// vector files and the manifest that pins their provenance, group matrix and
// public-API coverage.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';

const out = new URL('../kat-vectors/', import.meta.url);
// usnistgov/ACVP-Server at 2972def23bf9f3680c2c531561ed9bdd0f1086ad
// gen-val/json-files/ML-DSA-{sigGen,sigVer}-FIPS204/{prompt,expectedResults}.json
const SOURCE = {
  repository: 'usnistgov/ACVP-Server',
  commit: '2972def23bf9f3680c2c531561ed9bdd0f1086ad',
  revision: 'FIPS204',
};
const BLOBS = {
  sigGen: {
    prompt: 'd8325788fe4805a9598490f14c6adec07fe648fe',
    expected: 'd9923ac185db3955a1a1c8e4009ded404a4eec9b',
  },
  sigVer: {
    prompt: 'e12e0624ed8fd949c274785907fb351acbf7e90c',
    expected: 'f95cb6ca447eb3818bac26f36db9f9b8b2853623',
  },
};
const PARAMETER_SETS = ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function fetchBlob(sha) {
  const r = await fetch('https://api.github.com/repos/usnistgov/ACVP-Server/git/blobs/' + sha);
  if (!r.ok) throw new Error('ACVP blob ' + sha + ': HTTP ' + r.status);
  const bytes = Buffer.from((await r.json()).content, 'base64');
  const id = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  assert.equal(id, sha, 'ACVP Git blob ID');
  return bytes;
}

async function load(mode) {
  const [promptBytes, expectedBytes] = await Promise.all([
    fetchBlob(BLOBS[mode].prompt),
    fetchBlob(BLOBS[mode].expected),
  ]);
  const prompt = JSON.parse(promptBytes.toString('utf8'));
  const expected = JSON.parse(expectedBytes.toString('utf8'));
  assert.equal(prompt.algorithm, 'ML-DSA');
  assert.equal(prompt.mode, mode);
  assert.equal(prompt.revision, SOURCE.revision);
  assert.equal(prompt.isSample, false);

  const expectedGroups = new Map(expected.testGroups.map((g) => [g.tgId, g]));
  const seenTcIds = new Set();
  const groups = prompt.testGroups.map((group) => {
    const expectedGroup = expectedGroups.get(group.tgId);
    assert.ok(expectedGroup, `${mode} tgId ${group.tgId} missing expected group`);
    const results = new Map(expectedGroup.tests.map((t) => [t.tcId, t]));
    const tests = group.tests.map((t) => {
      const result = results.get(t.tcId);
      assert.ok(result, `${mode} missing result for ${group.tgId}/${t.tcId}`);
      assert.ok(!seenTcIds.has(t.tcId), `${mode} duplicate tcId ${t.tcId}`);
      seenTcIds.add(t.tcId);
      return { ...t, ...result };
    });
    return { ...group, tests };
  });

  return {
    vsId: prompt.vsId,
    groups,
    source: {
      prompt: { gitBlob: BLOBS[mode].prompt, bytes: promptBytes.length, sha256: sha256(promptBytes) },
      expected: { gitBlob: BLOBS[mode].expected, bytes: expectedBytes.length, sha256: sha256(expectedBytes) },
    },
  };
}

function publicApiReason(group) {
  if (group.signatureInterface !== 'external') return 'internal-interface';
  if (group.preHash !== 'pure') return 'preHash';
  return null;
}

function flatTests(mode, group) {
  return group.tests.map((test) => {
    const row = {
      tgId: group.tgId,
      tcId: test.tcId,
      parameterSet: group.parameterSet,
      signatureInterface: group.signatureInterface,
      preHash: group.preHash ?? null,
    };
    if (mode === 'sigGen') row.deterministic = group.deterministic;
    Object.assign(row, test);
    return row;
  });
}

mkdirSync(out, { recursive: true });

const manifest = {
  schema: 'fibemate-acvp-mldsa-manifest/1',
  source: {
    repository: SOURCE.repository,
    commit: SOURCE.commit,
    revision: SOURCE.revision,
    modes: {},
  },
  modes: {},
  summary: {},
};

const modes = ['sigGen', 'sigVer'];
let vsId = null;
for (const mode of modes) {
  const loaded = await load(mode);
  vsId = loaded.vsId;
  manifest.source.modes[mode] = loaded.source;

  const modeFiles = [];
  const groups = [];
  for (const parameterSet of PARAMETER_SETS) {
    const setGroups = loaded.groups.filter((g) => g.parameterSet === parameterSet);
    const cases = setGroups.flatMap((g) => flatTests(mode, g));
    const setNumber = parameterSet.replace('ML-DSA-', '');
    const file = `ml-dsa-mldsa-${setNumber}-${mode.toLowerCase()}.json`;
    const bytes = Buffer.from(JSON.stringify(cases, null, 2) + '\n', 'utf8');
    writeFileSync(new URL(file, out), bytes);
    const fileSha256 = sha256(bytes);
    modeFiles.push({
      file,
      parameterSet,
      bytes: bytes.length,
      testGroupCount: setGroups.length,
      testCount: cases.length,
      sha256: fileSha256,
    });
    for (const group of setGroups) {
      const reason = publicApiReason(group);
      const tcIds = group.tests.map((t) => t.tcId);
      groups.push({
        tgId: group.tgId,
        parameterSet: group.parameterSet,
        signatureInterface: group.signatureInterface,
        preHash: group.preHash ?? null,
        deterministic: mode === 'sigGen' ? group.deterministic : null,
        testCount: group.tests.length,
        tcIdMin: Math.min(...tcIds),
        tcIdMax: Math.max(...tcIds),
        file,
        fileSha256,
        publicApiRunnable: reason === null,
        publicApiReason: reason,
      });
    }
  }
  groups.sort((a, b) => a.tgId - b.tgId);

  const testCount = groups.reduce((n, g) => n + g.testCount, 0);
  const runnable = groups.filter((g) => g.publicApiRunnable);
  const unsupported = groups.filter((g) => !g.publicApiRunnable);
  const unsupportedByReason = {};
  for (const g of unsupported) {
    unsupportedByReason[g.publicApiReason] = (unsupportedByReason[g.publicApiReason] || 0) + g.testCount;
  }
  const publicApiRunnable = runnable.reduce((n, g) => n + g.testCount, 0);
  manifest.modes[mode] = {
    testGroupCount: groups.length,
    testCount,
    publicApiRunnable,
    publicApiUnsupported: testCount - publicApiRunnable,
    unsupportedByReason,
    files: modeFiles,
    groups,
  };
  console.log(`${mode}: ${groups.length} groups, ${testCount} tests, ${publicApiRunnable} public-API runnable, ${testCount - publicApiRunnable} unsupported`);
  for (const f of modeFiles) console.log(`  ${f.file}: ${f.testCount} cases, ${f.bytes} bytes, sha256 ${f.sha256}`);
}

manifest.source.vsId = vsId;
const byMode = {};
const byParameterSet = {};
const unsupportedByReason = {};
let totalGroups = 0;
let totalTests = 0;
let totalRunnable = 0;
for (const mode of modes) {
  const m = manifest.modes[mode];
  totalGroups += m.testGroupCount;
  totalTests += m.testCount;
  totalRunnable += m.publicApiRunnable;
  byMode[mode] = {
    testGroupCount: m.testGroupCount,
    testCount: m.testCount,
    publicApiRunnable: m.publicApiRunnable,
    publicApiUnsupported: m.publicApiUnsupported,
  };
  for (const [reason, count] of Object.entries(m.unsupportedByReason)) {
    unsupportedByReason[reason] = (unsupportedByReason[reason] || 0) + count;
  }
  for (const parameterSet of PARAMETER_SETS) {
    const groups = m.groups.filter((g) => g.parameterSet === parameterSet);
    const entry = byParameterSet[parameterSet] || (byParameterSet[parameterSet] = { testCount: 0, publicApiRunnable: 0 });
    entry.testCount += groups.reduce((n, g) => n + g.testCount, 0);
    entry.publicApiRunnable += groups.filter((g) => g.publicApiRunnable).reduce((n, g) => n + g.testCount, 0);
  }
}
manifest.summary = {
  testGroupCount: totalGroups,
  testCount: totalTests,
  publicApiRunnable: totalRunnable,
  publicApiUnsupported: totalTests - totalRunnable,
  unsupportedByReason,
  byMode,
  byParameterSet,
};

const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
// codeql[js/http-to-file-access] Test-vector fetch tool, not a service: the output path is fixed under ../kat-vectors/ and fetchBlob() verifies every downloaded blob against a hard-coded Git blob SHA-1 before any write.
writeFileSync(new URL('ml-dsa-acvp-manifest.json', out), manifestBytes);
console.log(`ml-dsa-acvp-manifest.json: ${manifestBytes.length} bytes, sha256 ${sha256(manifestBytes)}`);
console.log(`summary: ${totalGroups} groups, ${totalTests} tests, ${totalRunnable} public-API runnable, ${totalTests - totalRunnable} unsupported`);
