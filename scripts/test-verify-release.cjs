#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Regression tests for scripts/verify-release.cjs.
//
// #1085 was a false FAIL: verify-release took one packument snapshot while
// dist-tags.latest still named the previous release and fetched attestations
// once, before the registry had them. The cases below drive the real CLI
// against a local registry substitute: metadata and attestations converge late,
// and negative controls prove stale metadata, missing provenance, tampered
// bytes and an empty wait budget still fail.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');

const CLI = path.join(__dirname, 'verify-release.cjs');
const { backoffDelay } = require('./verify-release.cjs');
const FAST_RETRY = ['--retry-base-ms', '5', '--retry-max-ms', '20'];

function integrityOf(buf) {
  return 'sha512-' + crypto.createHash('sha512').update(buf).digest('base64');
}

function makeState(overrides = {}) {
  const tarball = Buffer.from('expected tarball bytes');
  return {
    latestSeq: ['1.2.3'],
    attestationSeq: ['slsa'],
    tarballSeq: ['ok'],
    tarball,
    servedTarball: tarball,
    integrity: integrityOf(tarball),
    tarballUrls: [],
    counts: { packument: 0, version: 0, tarball: 0, attestations: 0 },
    ...overrides,
  };
}

function startServer(state) {
  return new Promise((resolve) => {
    let base = '';
    const sendJson = (res, status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const server = http.createServer((req, res) => {
      const { pathname } = new URL(req.url, 'http://127.0.0.1');
      if (pathname === '/demo') {
        const i = state.counts.packument++;
        const latest = state.latestSeq[Math.min(i, state.latestSeq.length - 1)];
        return sendJson(res, 200, { name: 'demo', 'dist-tags': { latest } });
      }
      if (pathname === '/demo/1.2.3') {
        state.counts.version += 1;
        return sendJson(res, 200, {
          name: 'demo',
          version: '1.2.3',
          dist: { tarball: `${base}/tarball/demo-1.2.3.tgz`, integrity: state.integrity },
        });
      }
      if (pathname === '/tarball/demo-1.2.3.tgz') {
        const i = state.counts.tarball++;
        state.tarballUrls.push(req.url);
        const mode = state.tarballSeq[Math.min(i, state.tarballSeq.length - 1)];
        if (mode === '404') return sendJson(res, 404, { error: 'not found' });
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        return res.end(state.servedTarball);
      }
      if (pathname === '/-/npm/v1/attestations/demo@1.2.3') {
        const i = state.counts.attestations++;
        const mode = state.attestationSeq[Math.min(i, state.attestationSeq.length - 1)];
        if (mode === '404') return sendJson(res, 404, { error: 'not found' });
        if (mode === 'empty') return sendJson(res, 200, { attestations: [] });
        if (mode === 'non-slsa') {
          return sendJson(res, 200, { attestations: [{ predicateType: 'https://example.test/other' }] });
        }
        return sendJson(res, 200, { attestations: [{ predicateType: 'https://slsa.dev/provenance/v1' }] });
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
    });
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve({
        base,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

async function withServer(state, fn) {
  const srv = await startServer(state);
  try {
    return await fn(srv.base);
  } finally {
    await srv.close();
  }
}

function runCli(base, extra = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [CLI, '--package', 'demo', '--version', '1.2.3', '--json', ...FAST_RETRY, ...extra],
      {
        env: {
          ...process.env,
          NPM_REGISTRY_OVERRIDE: base,
          HTTP_PROXY: '',
          HTTPS_PROXY: '',
          http_proxy: '',
          https_proxy: '',
          NO_PROXY: '127.0.0.1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function parseResult(r) {
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Error(`invalid JSON (exit ${r.code}) stdout=${r.stdout.slice(0, 200)} stderr=${r.stderr.slice(0, 200)}`);
  }
}

function check(result, name) {
  const found = result.checks.find((c) => c.name === name);
  assert.ok(found, `missing check: ${name}`);
  return found;
}

test('backoffDelay doubles and caps at maxMs', () => {
  assert.deepEqual([0, 1, 2, 3, 10].map((a) => backoffDelay(a, 5, 20)), [5, 10, 20, 20, 20]);
  assert.equal(backoffDelay(1000, 1000, 10000), 10000);
});

test('waits out stale dist-tags.latest and delayed attestations', async () => {
  const state = makeState({
    latestSeq: ['0.1.0', '0.1.0', '1.2.3'],
    attestationSeq: ['404', 'empty', 'slsa'],
  });
  const r = await withServer(state, (base) => runCli(base, ['--wait-seconds', '2']));
  const result = parseResult(r);
  assert.equal(r.code, 0, `${result.checks.map((c) => `${c.name}=${c.ok}`).join(', ')}`);
  assert.equal(result.ok, true);
  assert.equal(result.exit, 0);
  assert.equal(result.checks.length, 7);
  for (const c of result.checks) assert.equal(c.ok, true, `${c.name}: ${c.detail}`);
  assert.ok(state.counts.packument >= 3, `packument retries=${state.counts.packument}`);
  assert.ok(state.counts.attestations >= 3, `attestation retries=${state.counts.attestations}`);
});

test('tarball retries use a fresh cache-busting query', async () => {
  const state = makeState({ tarballSeq: ['404', 'ok'] });
  const r = await withServer(state, (base) => runCli(base, ['--wait-seconds', '1']));
  assert.equal(r.code, 0, r.stderr);
  assert.equal(state.counts.tarball, 2);
  assert.equal(state.tarballUrls.length, 2);
  assert.notEqual(state.tarballUrls[0], state.tarballUrls[1], 'retry reused the cache-busted URL');
  assert.match(state.tarballUrls[0], /cachebust=/);
  assert.match(state.tarballUrls[1], /cachebust=/);
});

test('negative control: latest never matching exits 1', async () => {
  const state = makeState({ latestSeq: ['0.1.0'] });
  const r = await withServer(state, (base) => runCli(base, ['--wait-seconds', '0']));
  assert.equal(r.code, 1, r.stderr);
  const result = parseResult(r);
  assert.equal(result.ok, false);
  assert.equal(check(result, 'packument exists').ok, true);
  assert.equal(check(result, 'dist-tags.latest').ok, false);
  assert.equal(state.counts.packument, 1, 'wait-seconds 0 must make exactly one attempt');
});

test('negative control: missing attestations exits 1 and stays red', async () => {
  const state = makeState({ attestationSeq: ['404'] });
  const r = await withServer(state, (base) => runCli(base, ['--wait-seconds', '0']));
  assert.equal(r.code, 1, r.stderr);
  const result = parseResult(r);
  assert.equal(check(result, 'attestations present').ok, false);
  assert.equal(check(result, 'SLSA provenance present').ok, false);
  assert.equal(state.counts.attestations, 1, 'wait-seconds 0 must make exactly one attempt');
});

test('negative control: non-SLSA attestation is present but provenance fails', async () => {
  const state = makeState({ attestationSeq: ['non-slsa'] });
  const r = await withServer(state, (base) => runCli(base, ['--wait-seconds', '0']));
  assert.equal(r.code, 1, r.stderr);
  const result = parseResult(r);
  assert.equal(check(result, 'attestations present').ok, true);
  assert.equal(check(result, 'SLSA provenance present').ok, false);
  assert.equal(state.counts.attestations, 1);
});

test('negative control: tampered tarball fails integrity without retry', async () => {
  const state = makeState({ servedTarball: Buffer.from('tampered tarball bytes') });
  const r = await withServer(state, (base) => runCli(base, ['--wait-seconds', '1']));
  assert.equal(r.code, 1, r.stderr);
  const result = parseResult(r);
  assert.equal(check(result, 'tarball downloadable').ok, true);
  assert.equal(check(result, 'tarball matches dist.integrity').ok, false);
  assert.equal(state.counts.tarball, 1, 'integrity failures must not be retried into success');
});
