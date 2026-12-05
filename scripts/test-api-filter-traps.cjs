#!/usr/bin/env node
'use strict';
// SPDX-License-Identifier: Apache-2.0
//
// Negative test for "the query parameter was accepted and ignored".
//
// GET /code-scanning/alerts?pr=N returns 200 and alerts from other PRs
// (docs/engineering-notes.md §20). The trap is that everything looks fine:
// status 200, JSON array, plausible rows. Only the row count is wrong.
//
// The local server below reproduces that behaviour — it ignores `pr` on
// purpose, exactly like the real endpoint — and the test asserts:
//
//   1. trusting the server filter yields alerts from another PR (the trap fires)
//   2. the client-side filter yields only the requested PR
//   3. a row with no PR binding is dropped, not counted as a match

const http = require('node:http');
const { filterAlertsByPr, alertPr } = require('./lib/api-filter.cjs');

let failed = 0;
const ok = (n) => console.log('PASS ' + n);
const bad = (n, d) => { failed += 1; console.log('FAIL ' + n + (d ? ' :: ' + d : '')); };

const ALERTS = [
  { number: 1, pull_request: { number: 7 } },
  { number: 2, most_recent_instance: { pull_request: { number: 9 } } },
  { number: 3 },
];

const server = http.createServer((req, res) => {
  // deliberately ignores req.url's ?pr= — that is the behaviour under test
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(ALERTS));
});

server.listen(0, '127.0.0.1', async () => {
  const port = server.address().port;
  try {
    const naive = await (await fetch(`http://127.0.0.1:${port}/repos/x/y/code-scanning/alerts?pr=7`)).json();
    if (naive.length === 3) ok('server-side filter is ignored: ?pr=7 returns 3 alerts (trap reproduced)');
    else bad('server-side filter is ignored', `got ${naive.length}`);

    const guarded = filterAlertsByPr(naive, 7);
    if (guarded.length === 1 && guarded[0].number === 1) ok('client-side filter keeps only PR 7');
    else bad('client-side filter keeps only PR 7', JSON.stringify(guarded));

    if (alertPr(ALERTS[2]) === null) ok('a row with no PR binding has no PR (it cannot match by accident)');
    else bad('a row with no PR binding has no PR', String(alertPr(ALERTS[2])));

    if (filterAlertsByPr(naive, 42).length === 0) ok('asking for a PR with no alerts returns none, not everything');
    else bad('asking for a PR with no alerts returns none');
  } catch (e) {
    bad('requests completed', e.message);
  } finally {
    server.close();
    console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`);
    process.exit(failed === 0 ? 0 : 1);
  }
});
