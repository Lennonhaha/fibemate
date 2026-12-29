#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * CORS origin allowlist + batch test token guard.
 *
 * Pins F-01: the allowlist used `origin.startsWith(allowed)`, so
 * `https://fibemate.net.evil.example` was accepted. The server now parses the
 * Origin and uses exact matches plus a loopback hostname/protocol whitelist.
 * Also pins F-06: BATCH_TEST_TOKEN is compared with safeCompare and remains
 * fail-closed when the token is absent.
 *
 * Run: node test/cors-origin.test.js
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function request(port, route, headers) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, method: 'GET', headers, timeout: 5000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({
        status: res.statusCode,
        acao: res.headers['access-control-allow-origin'],
        body,
      }));
    });
    req.on('error', () => resolve({ status: 0, acao: undefined, body: '' }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, acao: undefined, body: '' }); });
    req.end();
  });
}

async function waitHealthy(port, child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return false;
    const res = await request(port, '/health', {});
    if (res.status === 200) return true;
    await sleep(150);
  }
  return false;
}

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass });
  console.log((pass ? 'ok   ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : ''));
}

(async () => {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fibemate-cors-'));
  const env = Object.assign({}, process.env, {
    PORT: String(port),
    FIBEMATE_DATA_DIR: dataDir,
    FIBEMATE_EXPERIMENTAL: '0',
    JWT_SECRET: 'cors-test-secret-0123456789abcdef0123456789abcdef',
    NODE_ENV: 'test',
    BATCH_TEST_TOKEN: 'test-batch-token',
    ALLOWED_ORIGINS_EXTRA: 'https://staging.fibemate.example, http://192.0.2.10:3001',
  });
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });

  try {
    const up = await waitHealthy(port, child, 30000);
    if (!up) {
      throw new Error('server did not become ready: ' + out.slice(-500));
    }

    const allowed = [
      ['https://fibemate.net', 'production domain'],
      ['http://localhost:5173', 'loopback http with port'],
      ['https://localhost:8443', 'loopback https with port'],
      ['http://127.0.0.1:3001', 'loopback IPv4 http'],
      ['https://127.0.0.1', 'loopback IPv4 https'],
      ['app://-', 'Electron protocol'],
      ['tauri://localhost', 'Tauri protocol'],
      ['http://tauri.localhost', 'Tauri v2 webview'],
      ['https://tauri.localhost', 'Tauri https'],
      ['https://staging.fibemate.example', 'ALLOWED_ORIGINS_EXTRA exact 1'],
      ['http://192.0.2.10:3001', 'ALLOWED_ORIGINS_EXTRA exact 2'],
    ];
    for (const [origin, label] of allowed) {
      const res = await request(port, '/health', { origin });
      check('allow ' + label + ' (' + origin + ')', res.status === 200 && res.acao === origin,
        'status=' + res.status + ' acao=' + res.acao);
    }

    const rejected = [
      ['https://fibemate.net.evil.example', 'F-01 core prefix bypass'],
      ['http://localhost.evil.example', 'loopback prefix bypass'],
      ['https://tauri.localhost.evil.example', 'Tauri prefix bypass'],
      ['http://127.0.0.1.evil.example', 'IPv4 prefix bypass'],
      ['https://fibemate.net:8443', 'production domain with non-default port'],
      ['https://localhost.evil.example', 'https loopback prefix bypass'],
      ['https://127.0.0.1.evil.example', 'https IPv4 prefix bypass'],
      ['http://fibemate.net', 'http production domain not in exact set'],
      ['null', 'Origin: null (file:// and sandboxed frames)'],
      ['file://', 'file scheme literal'],
      ['https://staging.fibemate.example.evil.example', 'extra origin prefix bypass'],
      ['http://192.0.2.10.evil.example', 'extra IP prefix bypass'],
    ];
    for (const [origin, label] of rejected) {
      const res = await request(port, '/health', { origin });
      check('reject ' + label + ' (' + origin + ')',
        res.status >= 400 && res.acao === undefined,
        'status=' + res.status + ' acao=' + res.acao);
    }

    const noOrigin = await request(port, '/health', {});
    check('allow no Origin header (non-browser request)',
      noOrigin.status === 200 && noOrigin.acao === undefined,
      'status=' + noOrigin.status + ' acao=' + noOrigin.acao);

    const denied = await request(port, '/api/mlkem/test-batch-purejs?count=1', {});
    check('batch endpoint rejects missing token', denied.status === 401, 'status=' + denied.status);

    const wrong = await request(port, '/api/mlkem/test-batch-purejs?count=1', { 'x-batch-test-token': 'wrong-token' });
    check('batch endpoint rejects wrong token', wrong.status === 401, 'status=' + wrong.status);

    const ok = await request(port, '/api/mlkem/test-batch-purejs?count=1', { 'x-batch-test-token': 'test-batch-token' });
    check('batch endpoint accepts expected token', ok.status === 200, 'status=' + ok.status);
  } catch (e) {
    check('harness', false, e.message);
  } finally {
    try { child.kill(); } catch (_) { /* already gone */ }
    await sleep(200);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* Windows lock */ }
  }

  const failed = results.filter((r) => !r.pass).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed');
  process.exit(failed === 0 ? 0 : 1);
})();
