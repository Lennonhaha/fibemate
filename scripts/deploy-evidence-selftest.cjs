#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
//
// Runs the negative controls for scripts/deploy-evidence.cjs and writes what it saw.
//
// Why a script: a negative control that lives in a PR description is remembered, not
// reproduced. Everything else in the deploy-evidence mechanism is machine-generated; this
// was the one part still written by hand. Now the file is produced by running the checks,
// and re-running it is the test.
//
// Cases (all offline by default, against a local HTTP stub):
//   1. the gate's path set and deploy-release.sh's --tree arguments must agree
//   2. an unknown sha -> exit 2, no record
//   3. a timeout / unreachable transport -> exit 2 with UNKNOWN, no record
//   4. a valid ancestor whose only difference is the served commit -> exit 1, no record
//   5. the served commit -> exit 0, a record is written (positive control)
//   6. (--live) the same cases against production, including the --prev delta
//
// Exit 0 only when every case behaves as stated. A checker that cannot fail is decoration,
// and so is a negative-control file that cannot go red.
//
// Usage: node scripts/deploy-evidence-selftest.cjs [--live] [--write]

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { execFileSync, spawn } = require('child_process');
const { RUNTIME_PATHS } = require('./runtime-paths.cjs');
const { escapeMdTable } = require('./md-escape.cjs');

const HERE = __dirname;
const write = process.argv.includes('--write');
const live = process.argv.includes('--live');

const STUB_SERVED = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const STUB_ANCESTOR = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const STUB_HOME = '<!doctype html><title>fibemate stub</title><p>served bytes</p>\n';

function sh(cmd, args, opts) {
  return execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }, opts || {})).trim();
}

function get(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'user-agent': 'fibemate-deploy-evidence-selftest' } }, (res) => {
      res.setEncoding('utf8');
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('timeout')));
  });
}

function mkOut(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runEvidence(args, outDir, extraOpts) {
  const opts = extraOpts || {};
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(HERE, 'deploy-evidence.cjs')].concat(args, ['--out', outDir]), {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => child.kill(), opts.killAfterMs || 15000);
    child.on('close', (code) => {
      clearTimeout(timer);
      const wrote = fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0;
      const combined = (stderr + stdout).split('\n').filter((l) => l.trim());
      resolve({
        code,
        wrote,
        stdout,
        stderr,
        said: (stderr.split('\n').filter((l) => l.trim())[0] || stdout.split('\n').filter((l) => l.trim())[0] || '').trim(),
        combined,
      });
    });
  });
}

function firstFail(stderr) {
  const line = (stderr || '').split('\n').find((l) => l.trim().startsWith('FAIL'));
  return line ? line.trim() : '';
}

function startStub() {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        build: { commit: STUB_SERVED },
        served: { commit: STUB_SERVED, matches_process: true, files: 7 },
        mlkem: { backend: 'stub' },
      }));
      return;
    }
    if (req.url === '/slow/health') {
      setTimeout(() => {
        if (res.writableEnded) return;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ build: { commit: STUB_SERVED }, served: { commit: STUB_SERVED, matches_process: true, files: 7 } }));
      }, 600);
      return;
    }
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(STUB_HOME);
      return;
    }
    const m = /^\/raw\/([0-9a-f]{10,40})\/www\/index\.html$/.exec(req.url);
    if (m) {
      if (m[1] === '0000000000') {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('Not Found\n');
        return;
      }
      if (m[1] === STUB_SERVED || m[1] === STUB_ANCESTOR) {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(STUB_HOME);
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not Found\n');
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not Found\n');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        base: 'http://127.0.0.1:' + addr.port,
        requests,
        close: () => new Promise((done) => {
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          server.close(() => done());
        }),
      });
    });
  });
}

(async () => {
  const results = [];

  // 1. one definition of "runtime": the deploy script's --tree arguments
  const releaseScript = fs.readFileSync(path.join(HERE, 'deploy-release.sh'), 'utf8');
  const trees = [...releaseScript.matchAll(/--tree\s+(\S+)/g)].map((m) => m[1]);
  const uniqueTrees = [...new Set(trees)];
  const sameSet = uniqueTrees.length === RUNTIME_PATHS.length && uniqueTrees.every((t) => RUNTIME_PATHS.includes(t));
  results.push({
    name: 'runtime paths match deploy-release.sh --tree',
    input: '--tree ' + uniqueTrees.join(' --tree '),
    expect: RUNTIME_PATHS.join(' '),
    got: sameSet ? 'same set' : 'DIFFERENT: ' + uniqueTrees.join(' '),
    ok: sameSet,
  });

  // 1b. the table escaper, which was written by hand twice and got it wrong once each time
  const escapeProbe = 'a\\b|c';
  const escapeWant = 'a\\\\b\\|c';
  const escapeGot = escapeMdTable(escapeProbe);
  results.push({
    name: 'table escaping doubles backslashes before escaping pipes',
    input: JSON.stringify(escapeProbe),
    expect: JSON.stringify(escapeWant),
    got: JSON.stringify(escapeGot),
    ok: escapeGot === escapeWant,
  });

  const stub = await startStub();
  const stubArgs = [
    '--base', stub.base,
    '--raw-base', stub.base + '/raw',
  ];

  // 2. unknown sha: content does not exist anywhere
  const tmpA = mkOut('ev-a-');
  const a = await runEvidence(stubArgs.concat(['--sha', '0000000000']), tmpA);
  results.push({
    name: 'unknown sha is refused',
    input: '--sha 0000000000 (local stub)',
    expect: 'exit 2, no record',
    got: 'exit ' + a.code + ', ' + (a.wrote ? 'WROTE A RECORD' : 'no record') + ', ' + a.said,
    ok: a.code === 2 && !a.wrote,
  });

  // 3. transport timeout: no HTTP response -> UNKNOWN exit 2, never exit 1 or a record
  const tmpT = mkOut('ev-t-');
  const t = await runEvidence(stubArgs.concat(['--health-url', stub.base + '/slow/health', '--timeout', '80']), tmpT);
  results.push({
    name: 'a transport timeout is UNKNOWN (exit 2), not a mismatch',
    input: '--timeout 80 against a 600 ms stub',
    expect: 'exit 2, UNKNOWN, no record',
    got: 'exit ' + t.code + ', ' + (t.wrote ? 'WROTE A RECORD' : 'no record') + ', ' + t.said,
    ok: t.code === 2 && !t.wrote && /UNKNOWN/.test(t.stderr),
  });

  // 4. valid ancestor: raw content exists, served commit differs -> exit 1, no record
  const tmpB = mkOut('ev-b-');
  const b = await runEvidence(stubArgs.concat(['--sha', STUB_ANCESTOR]), tmpB);
  results.push({
    name: 'a valid ancestor is refused (alignment, not existence)',
    input: '--sha ' + STUB_ANCESTOR.slice(0, 8) + ' (stub served ' + STUB_SERVED.slice(0, 8) + ')',
    expect: 'exit 1, no record',
    got: 'exit ' + b.code + ', ' + (b.wrote ? 'WROTE A RECORD' : 'no record') + ', ' + firstFail(b.stderr),
    ok: b.code === 1 && !b.wrote,
  });

  // 5. positive control: served commit is accepted and a record is written
  const tmpC = mkOut('ev-c-');
  const c = await runEvidence(stubArgs, tmpC);
  results.push({
    name: 'the served commit is accepted',
    input: 'resolved from stub /health = ' + STUB_SERVED.slice(0, 8),
    expect: 'exit 0, record written',
    got: 'exit ' + c.code + ', ' + (c.wrote ? 'record written' : 'no record') + ', ' + c.said,
    ok: c.code === 0 && c.wrote && /ALIGNED /.test(c.stdout),
  });

  // 6. optional live production checks (the same cases plus the --prev attribution)
  if (live) {
    const health = await get('https://fibemate.net/health');
    const h = JSON.parse(health.body);
    const served = h.build && h.build.commit;
    const ancestor = sh('git', ['rev-parse', served + '^'], { cwd: path.join(HERE, '..') });
    const tmpD = mkOut('ev-d-');
    const d = await runEvidence(['--prev', ancestor], tmpD);
    const dFile = fs.existsSync(tmpD) ? fs.readdirSync(tmpD).map((f) => path.join(tmpD, f)) : [];
    const dText = dFile.length ? fs.readFileSync(dFile[0], 'utf8') : '';
    const deltaLine = (dText.split('\n').find((l) => l.startsWith('Against ')) || '').trim();
    const deltaOk = d.code === 0 && /^Against `[0-9a-f]{8}`: \*\*[+-]?\d+\*\* file\(s\)/.test(deltaLine);
    results.push({
      name: 'a moved file count is attributed, not left as a bare number (live)',
      input: '--prev ' + ancestor.slice(0, 8),
      expect: 'exit 0, record names the delta',
      got: 'exit ' + d.code + ', ' + (deltaLine || 'no delta line'),
      ok: deltaOk,
    });

    const tmpL = mkOut('ev-l-');
    const l = await runEvidence([], tmpL);
    results.push({
      name: 'production served commit is accepted (live)',
      input: 'resolved from /health = ' + served.slice(0, 8),
      expect: 'exit 0, record written',
      got: 'exit ' + l.code + ', ' + (l.wrote ? 'record written' : 'no record') + ', ' + l.said,
      ok: l.code === 0 && l.wrote,
    });
  }

  await stub.close();
  const allOk = results.every((r) => r.ok);
  for (const r of results) {
    console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name);
    console.log('     input:  ' + r.input);
    console.log('     expect: ' + r.expect);
    console.log('     got:    ' + r.got);
  }

  if (write) {
    const stamp = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const lines = [];
    lines.push('# Negative controls for the deploy-evidence check');
    lines.push('');
    lines.push('Generated by `scripts/deploy-evidence-selftest.cjs' + (live ? ' --live' : '') + '` at ' + stamp + '.');
    lines.push('Not written by hand: re-running the command regenerates this file. If a line here is');
    lines.push('wrong, the script failed and someone committed the output anyway.');
    lines.push('');
    lines.push('| case | input | expected | actual | result |');
    lines.push('|---|---|---|---|---|');
    for (const r of results) {
      lines.push('| ' + r.name + ' | `' + r.input + '` | ' + r.expect + ' | ' + escapeMdTable(r.got) + ' | ' + (r.ok ? 'pass' : 'FAIL') + ' |');
    }
    lines.push('');
    lines.push('## Why the third and fourth cases are load-bearing');
    lines.push('');
    lines.push('An unknown sha only proves that a missing object is missing. The timeout case proves a');
    lines.push('transport that never answered is reported as UNKNOWN (exit 2), not misclassified as a');
    lines.push('delivery mismatch (exit 1). The ancestor case uses content that exists and is valid --');
    lines.push('only the commit production serves differs. A checker that reports success there would');
    lines.push('be measuring the repository, not the deployment.');
    lines.push('');
    lines.push('The offline cases run against a local HTTP stub, so they do not depend on egress.');
    lines.push('`--live` adds the production checks and the --prev file-count attribution.');
    lines.push('');
    lines.push('## When to re-run');
    lines.push('');
    lines.push('After changing `deploy-evidence.cjs`, `check-deploy-alignment.cjs`, `runtime-paths.cjs`,');
    lines.push('or the `--tree` arguments of `deploy-release.sh`. The first case fails if the path set and');
    lines.push('the deploy script disagree, which is the one divergence neither of them can notice alone.');
    lines.push('');
    fs.mkdirSync(path.join(HERE, '..', 'docs', 'deploy-evidence'), { recursive: true });
    fs.writeFileSync(path.join(HERE, '..', 'docs', 'deploy-evidence', 'negative-controls.md'), lines.join('\n'), 'utf8');
    console.log('written: docs/deploy-evidence/negative-controls.md');
  }

  process.exit(allOk ? 0 : 1);
})().catch((err) => {
  console.error('selftest crashed: ' + (err && err.stack ? err.stack : err));
  process.exit(1);
});
