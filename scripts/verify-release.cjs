#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// scripts/verify-release.cjs
//
// Answers one question about a published package: is this exact version really
// available to a consumer right now, and is the bytes-on-the-wire what CI built?
//
// Written after fml-dsa@0.1.0 went through three states in three minutes:
// absent, a 0.0.0-stage placeholder, then the real version. Every naive check
// during that window produced a confident wrong answer, so the checks below are
// ordered the way the registry actually behaves:
//
//   1. the packument exists                          (HTTP 200)
//   2. dist-tags.latest points at the version asked for
//   3. GET /{name}/{version} exists                  (propagation lags step 1)
//   4. the tarball is downloadable
//   5. sha512 of the downloaded bytes == dist.integrity
//   6. attestations carry SLSA provenance
//
// Steps 1-4 and 6 retry for --wait-seconds (default 180) with exponential
// backoff (--retry-base-ms 1000, --retry-max-ms 10000). The registry converges
// in stages, not atomically: the packument can still advertise the previous
// dist-tags.latest after the new version document exists, and attestations
// appear after the tarball. Inside that window those states are "not yet", not
// failures. An integrity mismatch is a real failure and is never retried.
//
// Tarball retries append a fresh cache-busting query on every attempt. A
// negative 404 for a tarball URL can be cached at the edge, so reusing one URL
// keeps answering 404 after the object exists; a new query gives the edge a
// new key.
//
// Exit codes: 0 verified, 1 failed, 2 could not verify (network/auth), 3 usage.
//
// Usage:
//   node scripts/verify-release.cjs --package fml-dsa --version 0.1.0
//   node scripts/verify-release.cjs --package fml-dsa --version 0.1.0 --json
//   node scripts/verify-release.cjs --package fml-dsa --version 9.9.9 --wait-seconds 0

'use strict';

const crypto = require('crypto');

const REGISTRY = process.env.NPM_REGISTRY_OVERRIDE || 'https://registry.npmjs.org';

function parseNumericFlag(value, flag) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    console.error(`invalid ${flag}: ${value}`);
    process.exit(3);
  }
  return n;
}

function parseArgs(argv) {
  const out = { waitSeconds: 180, retryBaseMs: 1000, retryMaxMs: 10000, json: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--package') out.pkg = argv[++i];
    else if (a === '--version') out.version = argv[++i];
    else if (a === '--wait-seconds') out.waitSeconds = parseNumericFlag(argv[++i], a);
    else if (a === '--retry-base-ms') out.retryBaseMs = parseNumericFlag(argv[++i], a);
    else if (a === '--retry-max-ms') out.retryMaxMs = parseNumericFlag(argv[++i], a);
    else if (a === '--json') out.json = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else {
      console.error(`unknown argument: ${a}`);
      process.exit(3);
    }
  }
  return out;
}

class Unverifiable extends Error {}

async function get(url, { parse = 'json', timeoutMs = 20000, allow404 = true } = {}) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
  } catch (e) {
    throw new Unverifiable(`${url} -> ${e.name === 'TimeoutError' ? 'timeout' : e.message}`);
  }
  if (res.status === 404 && allow404) return { status: 404 };
  if (res.status === 429 || res.status >= 500) {
    throw new Unverifiable(`${url} -> HTTP ${res.status} (rate limit or upstream error)`);
  }
  if (!res.ok) return { status: res.status, body: await res.text().catch(() => '') };
  if (parse === 'bytes') {
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, bytes: buf };
  }
  return { status: res.status, json: await res.json() };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function backoffDelay(attempt, baseMs, maxMs) {
  return Math.min(maxMs, baseMs * 2 ** Math.min(attempt, 30));
}

// Retry only propagation-sensitive states. A stale dist-tag, a 404, or an empty
// attestation list inside the window means "the publish is still converging",
// not "the release is broken".
async function waitForReady(fn, isReady, { waitSeconds, retryBaseMs, retryMaxMs }) {
  const deadline = Date.now() + waitSeconds * 1000;
  let attempt = 0;
  for (;;) {
    const value = await fn(attempt);
    if (isReady(value)) return value;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return value;
    await sleep(Math.min(backoffDelay(attempt, retryBaseMs, retryMaxMs), remaining));
    attempt += 1;
  }
}

function attestationList(res) {
  if (res.status !== 200 || !res.json || !Array.isArray(res.json.attestations)) return [];
  return res.json.attestations;
}

function hasSlsaProvenance(list) {
  return list.some((a) => /slsa\.dev\/provenance/.test((a && a.predicateType) || ''));
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.pkg || !args.version) {
    console.error('usage: node scripts/verify-release.cjs --package <name> --version <x.y.z> [--wait-seconds N] [--retry-base-ms N] [--retry-max-ms N] [--json]');
    process.exit(3);
  }
  if (args.retryBaseMs < 1 || args.retryMaxMs < args.retryBaseMs) {
    console.error('--retry-base-ms must be >= 1 and --retry-max-ms must be >= --retry-base-ms');
    process.exit(3);
  }

  const { pkg, version } = args;
  const retryOpts = { waitSeconds: args.waitSeconds, retryBaseMs: args.retryBaseMs, retryMaxMs: args.retryMaxMs };
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  try {
    const doc = await waitForReady(
      () => get(`${REGISTRY}/${encodeURIComponent(pkg)}`),
      (r) => r.status === 200 && (((r.json || {})['dist-tags'] || {}).latest === version),
      retryOpts,
    );
    add('packument exists', doc.status === 200, `HTTP ${doc.status}`);
    if (doc.status !== 200) return finish(checks, args, 'packument missing after waiting');

    const tags = doc.json['dist-tags'] || {};
    add('dist-tags.latest', tags.latest === version, `latest=${tags.latest || '(none)'} expected=${version}`);

    const vdoc = await waitForReady(
      () => get(`${REGISTRY}/${encodeURIComponent(pkg)}/${encodeURIComponent(version)}`),
      (r) => r.status === 200,
      retryOpts,
    );
    add('version document exists', vdoc.status === 200, `HTTP ${vdoc.status}`);
    if (vdoc.status !== 200) return finish(checks, args, 'version missing after waiting');

    const dist = vdoc.json.dist || {};
    const tarballUrl = dist.tarball;
    const tar = await waitForReady(
      (attempt) => {
        const sep = tarballUrl.includes('?') ? '&' : '?';
        return get(`${tarballUrl}${sep}cachebust=${Date.now()}-${attempt}`, { parse: 'bytes' });
      },
      (r) => r.status === 200,
      retryOpts,
    );
    add('tarball downloadable', tar.status === 200 && tar.bytes.length > 0, tar.status === 200 ? `${tar.bytes.length} bytes` : `HTTP ${tar.status}`);
    if (tar.status !== 200) return finish(checks, args, 'tarball missing after waiting');

    // The only check that ties the published bytes to what CI built. Everything
    // above can be true of a package whose tarball was swapped after upload.
    const digest = 'sha512-' + crypto.createHash('sha512').update(tar.bytes).digest('base64');
    add('tarball matches dist.integrity', digest === dist.integrity, `${digest.slice(0, 24)}… vs ${String(dist.integrity).slice(0, 24)}…`);

    const att = await waitForReady(
      () => get(`${REGISTRY}/-/npm/v1/attestations/${encodeURIComponent(pkg)}@${encodeURIComponent(version)}`, { allow404: true }),
      (r) => {
        const list = attestationList(r);
        return list.length > 0 && hasSlsaProvenance(list);
      },
      retryOpts,
    );
    const list = attestationList(att);
    const hasProvenance = hasSlsaProvenance(list);
    add('attestations present', list.length > 0, `${list.length} attestation(s)`);
    add('SLSA provenance present', hasProvenance, hasProvenance ? 'slsa.dev/provenance' : 'missing');

    const failed = checks.filter((c) => !c.ok);
    return finish(checks, args, failed.length ? `${failed.length} check(s) failed` : null);
  } catch (e) {
    if (e instanceof Unverifiable) {
      checks.push({ name: 'network', ok: null, detail: e.message });
      return finish(checks, args, 'could not verify: ' + e.message, 2);
    }
    throw e;
  }
}

function finish(checks, args, error, code) {
  const failed = checks.filter((c) => c.ok === false);
  const unknown = checks.filter((c) => c.ok === null);
  const exit = code !== undefined ? code : failed.length ? 1 : unknown.length ? 2 : 0;

  if (args.json) {
    console.log(JSON.stringify({ package: args.pkg, version: args.version, ok: exit === 0, exit, checks }, null, 2));
  } else {
    console.log(`verify-release ${args.pkg}@${args.version}`);
    for (const c of checks) {
      const mark = c.ok === true ? 'PASS' : c.ok === false ? 'FAIL' : 'UNKNOWN';
      console.log(`  ${mark.padEnd(8)} ${c.name.padEnd(32)} ${c.detail}`);
    }
    if (error) console.log(`\n${exit === 2 ? 'UNVERIFIED' : 'FAILED'}: ${error}`);
    else console.log('\nVERIFIED');
  }
  // Let pending fetch handles close first: process.exit() here asserts in
  // libuv on Windows when a keep-alive socket is still closing.
  process.exitCode = exit;
}

if (require.main === module) {
  main().catch((e) => {
    console.error('verify-release crashed:', e && e.stack ? e.stack : e);
    process.exitCode = 2;
  });
}

module.exports = { backoffDelay };
