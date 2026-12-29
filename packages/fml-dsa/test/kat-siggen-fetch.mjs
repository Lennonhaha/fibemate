// SPDX-License-Identifier: GPL-3.0-only
// node test/kat-siggen-fetch.mjs --public-api regenerates the offline test subset.
// Without the switch, keep writing the full per-parameter SigGen files.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';

const out = new URL('../kat-vectors/', import.meta.url);
// usnistgov/ACVP-Server at 2972def23bf9f3680c2c531561ed9bdd0f1086ad
// gen-val/json-files/ML-DSA-{sigGen,sigVer}-FIPS204/{prompt,expectedResults}.json
const blobs = {
  sigGen: ['d8325788fe4805a9598490f14c6adec07fe648fe', 'd9923ac185db3955a1a1c8e4009ded404a4eec9b'],
  sigVer: ['e12e0624ed8fd949c274785907fb351acbf7e90c', 'f95cb6ca447eb3818bac26f36db9f9b8b2853623'],
};

async function fetchBlob(sha) {
  const r = await fetch('https://api.github.com/repos/usnistgov/ACVP-Server/git/blobs/' + sha);
  if (!r.ok) throw new Error('ACVP blob ' + sha + ': HTTP ' + r.status);
  const bytes = Buffer.from((await r.json()).content, 'base64');
  const id = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  assert.equal(id, sha, 'ACVP Git blob ID');
  return JSON.parse(bytes.toString('utf8'));
}

async function load(mode) {
  const [prompt, expected] = await Promise.all(blobs[mode].map(fetchBlob));
  return prompt.testGroups.map(group => {
    const results = expected.testGroups.find(r => r.tgId === group.tgId);
    const tests = group.tests.map(t => {
      const result = results?.tests.find(r => r.tcId === t.tcId);
      assert.ok(result, mode + ' missing result for ' + group.tgId + '/' + t.tcId);
      return { ...t, ...result };
    });
    return { ...group, tests };
  });
}

function save(name, data) {
  writeFileSync(new URL(name, out), JSON.stringify(data, null, 2) + '\n');
  console.log(name + ': ' + data.length + ' cases');
}

mkdirSync(out, { recursive: true });
const gen = await load('sigGen');
if (process.argv.includes('--public-api')) {
  const ver = await load('sigVer');
  // One empty and one nonempty context per operation and parameter set.
  // Each SigVer pair includes both verdicts. Keep the original ACVP hex.
  const cases = [];
  for (const [mode, groups, ids] of [
    ['sigGen', gen, [5, 7, 41, 44, 70, 72]],
    ['sigVer', ver, [5, 12, 38, 43, 63, 70]],
  ]) {
    const before = cases.length;
    for (const { tgId, parameterSet, signatureInterface, preHash, deterministic, tests } of groups) {
      if (signatureInterface !== 'external' || preHash !== 'pure') continue;
      if (mode === 'sigGen' && deterministic !== true) continue;
      for (const t of tests.filter(t => ids.includes(t.tcId))) {
        assert.equal(typeof t.context, 'string', mode + ' context ' + t.tcId);
        cases.push({ mode, parameterSet, tgId, ...t });
      }
    }
    assert.deepEqual(cases.slice(before).map(t => t.tcId), ids, mode + ' subset');
  }
  save('ml-dsa-public-api.json', cases);
} else {
  for (const set of ['44', '65', '87']) {
    const tests = gen.filter(g => g.parameterSet === 'ML-DSA-' + set).flatMap(g => g.tests);
    save('ml-dsa-mldsa-' + set + '-siggen.json',
      tests.map(({ tcId, message, sk, context, signature }) => ({ tcId, message, sk, context, signature })));
  }
}
