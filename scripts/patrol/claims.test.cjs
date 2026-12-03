#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
//
// Tests for the claim binder. The cases that matter are the ones where a
// number would otherwise slip through: a disagreeing source, a missing source,
// a flaky rerun, and a renderer that must not invent a value.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { buildClaims, renderDigest } = require('./claims.cjs');
const { collectRepoCounts } = require('./evidence.cjs');

function baseEvidence(over = {}) {
  return {
    repo: 'Lennonhaha/fibemate',
    repos: ['Lennonhaha/fibemate', 'Lennonhaha/fibemate-tools', 'Lennonhaha/fibemate-tauri', 'Lennonhaha/fibemate-core'],
    baseUrl: 'https://fibemate.net',
    head: '7a96d206a04e6dce293223d70fe3b44296527ac7',
    mainHead: '7a96d206a04e6dce293223d70fe3b44296527ac7',
    health: {
      source: 'GET /health',
      json: {
        build: { commit: '7a96d20', files: 2454 },
        served: { commit: '7a96d20', matches_process: true },
        mlkem: { backend: 'native' },
      },
    },
    appVersion: { source: 'HEAD /', raw: 'v3.3.4 (7a96d206)', sha: '7a96d206' },
    sbom: { url: 'https://fibemate.net/docs/sbom.cdx.json', localSha256: 'abc', remoteSha256: 'abc' },
    jsCounts: { url: 'https://fibemate.net/crypto/hybrid-kem-client.js', scope: 'served file', hashCount: 0, plainCount: 5 },
    checks: { total: 50, dedupe: 'per check name, latest', byConclusion: { success: 50 } },
    dependabot: { open: 0, fetchedAt: '2026-12-02T15:30:00Z' },
    reruns: { maxAttempt: 1, attemptedNames: [] },
    alignment: { state: 'ALIGNED', served: '7a96d20', debt: 0, budget: 2 },
    dbUsers: 66,
    ...over,
  };
}

const find = (claims, key) => claims.find((c) => c.key === key);

test('every claim states its scope, and fetched claims carry a timestamp', () => {
  const { claims } = buildClaims(baseEvidence());
  for (const c of claims) {
    assert.ok(c.scope && typeof c.scope === 'object' && Object.keys(c.scope).length > 0, `${c.key} has no scope`);
  }
  const issues = find(claims, 'issues.open');
  assert.deepEqual(issues.scope.repos.slice().sort(), [
    'Lennonhaha/fibemate', 'Lennonhaha/fibemate-core', 'Lennonhaha/fibemate-tauri', 'Lennonhaha/fibemate-tools',
  ]);
  const sbom = find(claims, 'sbom.sha256');
  assert.equal(sbom.scope.path, 'www/docs/sbom.cdx.json');
  assert.equal(sbom.scope.at, '7a96d206a04e6dce293223d70fe3b44296527ac7');
  assert.equal(sbom.at, null); // base fixture carries no fetchedAt for sbom
  assert.equal(find(claims, 'dependabot.open').at, '2026-12-02T15:30:00Z');
});

test('the digest prints the scope next to the value', () => {
  const built = buildClaims(baseEvidence());
  const md = renderDigest({ generatedAt: 'T', schema: 'fibemate-patrol/1', claims: built.claims, counts: built.counts });
  assert.match(md, /\| scope \|/);
  assert.match(md, /"repos":\["Lennonhaha\/fibemate"/);
});

test('three agreeing sources bind the deploy commit', () => {
  const { claims, counts } = buildClaims(baseEvidence());
  const c = find(claims, 'deploy.commit');
  assert.equal(c.status, 'verified');
  assert.equal(c.value, '7a96d20');
  assert.equal(counts.drift, 0);
});

test('a disagreeing source is drift and keeps both values', () => {
  const ev = baseEvidence({ appVersion: { raw: 'v3.3.4 (1113df3)', sha: '1113df3' } });
  const c = find(buildClaims(ev).claims, 'deploy.commit');
  assert.equal(c.status, 'drift');
  assert.equal(c.value.build, '7a96d20');
  assert.equal(c.value.version, '1113df3');
});

test('an unreachable health endpoint is unbound, not zero', () => {
  const ev = baseEvidence({ health: { source: 'GET /health', error: 'timeout' } });
  const c = find(buildClaims(ev).claims, 'deploy.commit');
  assert.equal(c.status, 'unbound');
  assert.equal(c.value, null);
  assert.equal(c.reason, 'health_unreachable');
});

test('served SBOM must be byte-identical to the repo copy', () => {
  const ok = find(buildClaims(baseEvidence()).claims, 'sbom.sha256');
  assert.equal(ok.status, 'verified');
  const bad = find(buildClaims(baseEvidence({ sbom: { localSha256: 'abc', remoteSha256: 'def' } })).claims, 'sbom.sha256');
  assert.equal(bad.status, 'drift');
  assert.equal(bad.value.local, 'abc');
});

test('a hash still present in the served JS is ambiguous, not verified', () => {
  const ev = baseEvidence({ jsCounts: { url: 'u', scope: 's', hashCount: 2, plainCount: 5 } });
  const c = find(buildClaims(ev).claims, 'js.iana_hash_count');
  assert.equal(c.status, 'ambiguous');
  assert.equal(c.value, 2);
});

test('failed check runs are drift with the count in the reason', () => {
  const ev = baseEvidence({ checks: { total: 50, dedupe: 'd', byConclusion: { success: 48, failure: 2 } } });
  const c = find(buildClaims(ev).claims, 'checks.total');
  assert.equal(c.status, 'drift');
  assert.match(c.reason, /2 check/);
});

test('a rerun proves flakiness only when an attempt above one exists', () => {
  const c1 = find(buildClaims(baseEvidence()).claims, 'ci.max_run_attempt');
  assert.equal(c1.status, 'verified');
  const ev = baseEvidence({ reruns: { maxAttempt: 3, attemptedNames: ['node-test#3'] } });
  const c3 = find(buildClaims(ev).claims, 'ci.max_run_attempt');
  assert.equal(c3.status, 'ambiguous');
  assert.equal(c3.value, 3);
});

test('db.users without a previous value stays unbound', () => {
  const c = find(buildClaims(baseEvidence()).claims, 'db.users');
  assert.equal(c.status, 'unbound');
  assert.equal(c.reason, 'no_previous_value');
});

test('db.users binds against a baseline and reports the delta', () => {
  const baseline = { claims: [{ key: 'db.users', value: 66 }] };
  const c = find(buildClaims(baseEvidence({ dbUsers: 67 }), { baseline }).claims, 'db.users');
  assert.equal(c.status, 'drift');
  assert.equal(c.value, 67);
  assert.match(c.cmp, /previous=66 delta=1/);
});

test('the renderer prints the reason instead of a value when unbound', () => {
  const built = buildClaims(baseEvidence());
  const md = renderDigest({ generatedAt: 'T', schema: 'fibemate-patrol/1', claims: built.claims, counts: built.counts });
  const line = md.split('\n').find((l) => l.startsWith('| db.users |'));
  assert.ok(line, 'db.users row exists');
  assert.match(line, /\[待补\]/);
  assert.match(line, /no_previous_value/);
});

test('db.users accepts the collector object shape', () => {
  const ev = baseEvidence({ dbUsers: { source: 'sqlite3 /opt/fibemate/shared/data/fibemate.db', users: 66, error: null } });
  const c = find(buildClaims(ev).claims, 'db.users');
  assert.equal(c.value, 66);
  assert.equal(c.status, 'unbound');
  assert.equal(c.reason, 'no_previous_value');
  assert.match(c.sources.join(' '), /shared\/data/);
  assert.doesNotMatch(String(c.value), /NaN/);
});

test('db.users binds a collector object against a baseline', () => {
  const ev = baseEvidence({ dbUsers: { source: 'sqlite3 db', users: 67, error: null } });
  const baseline = { claims: [{ key: 'db.users', value: 66 }] };
  const c = find(buildClaims(ev, { baseline }).claims, 'db.users');
  assert.equal(c.status, 'drift');
  assert.equal(c.value, 67);
  assert.match(c.cmp, /previous=66 delta=1/);
});

test('a missing version header is ambiguous, not drift', () => {
  const ev = baseEvidence({ appVersion: { raw: '', sha: null } });
  const c = find(buildClaims(ev).claims, 'deploy.commit');
  assert.equal(c.status, 'ambiguous');
  assert.equal(c.reason, 'source_missing');
});

test('all checks skipped is ambiguous, not verified', () => {
  const ev = baseEvidence({ checks: { total: 3, dedupe: 'd', byConclusion: { skipped: 3 } } });
  const c = find(buildClaims(ev).claims, 'checks.total');
  assert.equal(c.status, 'ambiguous');
  assert.equal(c.reason, 'all_checks_skipped');
});

test('a repo whose pulls read failed makes pulls.open ambiguous', () => {
  const ev = baseEvidence({
    repoCounts: {
      issues: 5,
      pulls: 1,
      per: {
        'Lennonhaha/fibemate': { issues: 5, pulls: 1 },
        'Lennonhaha/fibemate-tools': { issues: 0, pulls: null, pullsError: 'HTTP 502' },
      },
    },
  });
  const c = find(buildClaims(ev).claims, 'pulls.open');
  assert.equal(c.status, 'ambiguous');
  assert.match(c.reason, /fibemate-tools/);
});

test('collectRepoCounts keeps issue counts when the pulls read fails', () => {
  const fake = (args) => {
    const url = args[1];
    if (url.includes('/pulls?')) throw new Error('HTTP 502');
    return ['1\tissue', '2\tissue', '3\tpr'];
  };
  const out = collectRepoCounts(['Lennonhaha/fibemate'], { ghLines: fake });
  assert.equal(out.issues, 2);
  assert.equal(out.pulls, 0);
  assert.equal(out.per['Lennonhaha/fibemate'].issues, 2);
  assert.match(out.per['Lennonhaha/fibemate'].pullsError, /502/);
});

test('a pinned patrol head never becomes the main anchor', () => {
  const pinned = '4b86a688d689e23c0d56d51740fd413c8de0bb70';
  const main = '09672c27f1f189fa0dfe00a3efc2660c92a1a932';
  const built = buildClaims(baseEvidence({ head: pinned, headSource: '--head', mainHead: main }));
  assert.equal(find(built.claims, 'main.head').value, main);
  assert.equal(find(built.claims, 'patrol.head').value, pinned);
  assert.equal(find(built.claims, 'patrol.head').reason, 'pinned_by_flag');
  assert.notEqual(find(built.claims, 'main.head').value, find(built.claims, 'patrol.head').value);
});
