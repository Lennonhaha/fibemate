#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * F-05: backend 500 responses must not echo internal error messages.
 *
 * The three ML-KEM routes (keygen / encaps / decaps) used to answer
 * `{ error: 'keygen failed: ' + err.message }`, which leaked addon paths and
 * stack details to the caller. They now go through sendInternalError():
 * generic body to the client, full error to the server log.
 *
 * Negative control (executed): the old response shape is run through the same
 * assertions in the second test and must fail them.
 *
 * Run: node --test test/http-errors.test.js
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { sendInternalError } = require('../src/lib/http-errors');

const ROOT = path.join(__dirname, '..');

function fakeRes() {
  const calls = [];
  return {
    calls,
    status(code) { calls.push(['status', code]); return this; },
    json(body) { calls.push(['json', body]); return this; },
  };
}

test('sendInternalError: 500 with a generic body, error logged server-side', () => {
  const logged = [];
  const orig = console.error;
  console.error = (...args) => logged.push(args);
  try {
    const res = fakeRes();
    const err = new Error('native addon exploded at /opt/secret/path/mlkem.node');
    sendInternalError(res, '[mlkem] keygen failed:', err);

    assert.deepEqual(res.calls, [['status', 500], ['json', { error: 'Internal Server Error' }]]);
    assert.equal(JSON.stringify(res.calls).includes('exploded'), false, 'response echoed err.message');
    assert.equal(JSON.stringify(res.calls).includes('secret'), false, 'response echoed internal path');
    assert.equal(logged.length, 1, 'error must still be logged once');
    assert.equal(logged[0][1], err, 'server log must carry the full error object');
  } finally {
    console.error = orig;
  }
});

test('negative control: the old leaky shape fails the same assertions', () => {
  const err = new Error('native addon exploded');
  // exactly what src/index.js answered before the fix
  const leaky = [['status', 500], ['json', { error: 'keygen failed: ' + err.message }]];

  assert.notDeepEqual(leaky, [['status', 500], ['json', { error: 'Internal Server Error' }]]);
  assert.equal(JSON.stringify(leaky).includes('exploded'), true, 'negative control is not sensitive');
});

test('the three ML-KEM 500 handlers use sendInternalError and never echo err.message', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/index.js'), 'utf8');

  assert.equal(/failed: ' \+ err\.message/.test(src), false, 'src/index.js still echoes err.message from a failed: handler');
  assert.match(src, /require\('\.\/lib\/http-errors'\)/);

  for (const name of ['keygen', 'encaps', 'decaps']) {
    const re = new RegExp("app\\.post\\('/api/mlkem/" + name + "'[\\s\\S]*?\\n\\}\\);");
    const block = src.match(re);
    assert.ok(block, 'route block not found: ' + name);
    assert.equal(block[0].includes('err.message'), false, name + ' route still mentions err.message');
    assert.ok(
      block[0].includes("sendInternalError(res, '[mlkem] " + name + " failed:', err)"),
      name + ' route does not call sendInternalError'
    );
  }
});
