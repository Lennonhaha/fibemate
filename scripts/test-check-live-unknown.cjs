#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

// Negative controls for check-live's UNKNOWN (exit 2) vs FAIL (exit 1) split and --ref.
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const checker = path.join(__dirname, 'check-live.cjs');
const repo = path.resolve(__dirname, '..');
let pass = 0;
let fail = 0;

function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('PASS ' + name);
  } else {
    fail += 1;
    console.log('FAIL ' + name + (detail ? ' :: ' + detail : ''));
  }
}

function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, base: 'http://127.0.0.1:' + server.address().port }));
  });
}

function run(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [checker].concat(args), { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('close', (code) => resolve({ code, out, err, all: out + err }));
  });
}

(async () => {
  // 1. transport failure (connection destroyed) -> no verdict -> UNKNOWN exit 2.
  const broken = await serve((req, res) => res.destroy());
  const rUnknown = await run(['--base', broken.base, '--repo', repo, '--no-external', '--timeout', '200']);
  check('transport failure exits 2 as UNKNOWN', rUnknown.code === 2 && /DEPLOY VERIFY: UNKNOWN/.test(rUnknown.out) && /\[UNKNOWN\]/.test(rUnknown.out), rUnknown.all.split('\n').slice(-4).join(' | '));

  // 2. a delivered 503 is a known failure -> FAIL exit 1 (not UNKNOWN).
  const failing = await serve((req, res) => {
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end('unavailable\n');
  });
  const rFail = await run(['--base', failing.base, '--repo', repo, '--no-external', '--timeout', '500']);
  check('HTTP 503 exits 1 as FAIL', rFail.code === 1 && /DEPLOY VERIFY: FAIL/.test(rFail.out) && /\[FAIL\]/.test(rFail.out), rFail.all.split('\n').slice(-4).join(' | '));

  // 3. an unresolved --ref is a configuration error exit 2, never HEAD fallback.
  const rRef = await run(['--base', failing.base, '--repo', repo, '--ref', 'refs/heads/__missing__', '--no-external']);
  check('unresolved --ref exits 2', rRef.code === 2 && /cannot establish the expected bytes/.test(rRef.err), rRef.err);

  await new Promise((r) => broken.server.close(r));
  await new Promise((r) => failing.server.close(r));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
