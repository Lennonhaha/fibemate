#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

// Negative controls for the live:citations split in check-live.cjs.
//
// The check has two halves and they must fail independently:
//   1. the ledger half - a row that disappeared from the homepage is red;
//   2. the probe half  - a target this host cannot reach is [WARN], never red.
//
// A gate that has only been seen green proves nothing, so every case below executes
// the branch it claims to test. Network is stubbed: the probe targets are real URLs
// (doi.org, github.com, orcid.org) and the point of these tests is the verdict logic,
// not today's reachability.

const test = require('node:test');
const assert = require('node:assert');

const live = require('./check-live.cjs');
const { checkCitations, CITATIONS } = live;

const BASE = 'https://example.test';
const OPTS = { base: BASE, timeout: 2000, external: true, probeOnly: false };

function homepage(rows) {
  const body = rows
    .map((c) => '<li><a href="' + c.url + '">' + (c.anchor || c.id) + '</a></li>')
    .join('');
  return '<html><body><section id="citation"><ul>' + body + '</ul></section></body></html>';
}

function handleRecord(token) {
  return JSON.stringify({
    responseCode: 1,
    handle: token,
    values: [{ type: 'URL', data: { value: 'https://example.org/' + token } }],
  });
}

// Every request the check makes, answered locally. `probeStatus` changes only the
// outbound citation probes, so the homepage assertion can stay green while the probe
// half is forced to fail - the exact shape of 2026-12-11 and 2026-12-20.
function stubFetch({ rows = CITATIONS, probeStatus = 200 } = {}) {
  return async (url) => {
    if (url === BASE + '/') {
      return new Response(homepage(rows), { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (probeStatus !== 200) {
      return new Response('blocked', { status: probeStatus, headers: { 'content-type': 'text/html' } });
    }
    const handle = 'https://doi.org/api/handles/';
    if (url.indexOf(handle) === 0) {
      return new Response(handleRecord(url.slice(handle.length)), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('resolved ' + url, { status: 200, headers: { 'content-type': 'text/html' } });
  };
}

async function withStub(options, fn) {
  const real = global.fetch;
  global.fetch = stubFetch(options);
  try {
    return await fn();
  } finally {
    global.fetch = real;
  }
}

test('ledger intact and every probe resolves: green, no advisories', async () => {
  const r = await withStub({}, () => checkCitations(OPTS));
  assert.strictEqual(r.ok, true, 'clean run must be green');
  assert.strictEqual(r.onPage, CITATIONS.length, 'every ledger row is found on the page');
  assert.strictEqual(r.advisories.length, 0, 'no advisories on a clean run');
  assert.strictEqual(r.resolved, CITATIONS.length, 'every probe resolved');
  assert.strictEqual(r.reason, '');
});

test('probes answer HTTP 503: still green, but recorded as advisories', async () => {
  const r = await withStub({ probeStatus: 503 }, () => checkCitations(OPTS));
  assert.strictEqual(r.ok, true, 'an unreachable target may not fail the ledger half');
  assert.strictEqual(r.onPage, CITATIONS.length);
  assert.strictEqual(r.failures.length, 0, 'no ledger failures when the rows are present');
  assert.strictEqual(r.advisories.length, CITATIONS.length, 'every blocked probe is recorded, not dropped');
  assert.match(r.advisoryReason, /HTTP 503/);
  assert.strictEqual(r.resolved, 0);
});

test('a ledger row disappears: red, and the missing row is named', async () => {
  const dropped = CITATIONS[1];
  const rows = CITATIONS.filter((c) => c.id !== dropped.id);
  const r = await withStub({ rows }, () => checkCitations(OPTS));
  assert.strictEqual(r.ok, false, 'a missing ledger row must fail the gate');
  assert.strictEqual(r.failures.length, 1);
  assert.strictEqual(r.failures[0].id, dropped.id);
  assert.strictEqual(r.failures[0].stage, 'on-page');
  assert.match(r.reason, /citation ledger assertion/);
});

test('the citation section is gone: red', async () => {
  const real = global.fetch;
  global.fetch = async (url) =>
    url === BASE + '/'
      ? new Response('<html><body><p>no ledger here</p></body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
      : new Response('resolved', { status: 200, headers: { 'content-type': 'text/html' } });
  try {
    const r = await checkCitations(OPTS);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.failures[0].id, 'citation-section');
  } finally {
    global.fetch = real;
  }
});

test('--no-external: probes are skipped and the ledger half still enforces', async () => {
  const dropped = CITATIONS[0];
  const rows = CITATIONS.filter((c) => c.id !== dropped.id);
  const r = await withStub({ rows }, () => checkCitations({ ...OPTS, external: false }));
  assert.strictEqual(r.ok, false, 'the ledger half is not weakened by --no-external');
  assert.strictEqual(r.failures.length, 1);
  assert.match(String(r.skipped), /--no-external/);
  assert.strictEqual(r.advisories.length, 0);
});
