#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
//
// check-site-versions.cjs - fail when www/ advertises a package version that the
// registry does not publish any more (or never published).
//
// Why: on 2026-11-23 /tools/ still said `cbom-tools@0.3.1` and
// `fibemate-xdiff@0.1.0` hours after 0.3.2 and 0.1.1 were published. Every other
// gate was green, because `www/**` is excluded from verifact's scan (mirror
// copies of docs live there) - so `drift 0` was structurally incapable of
// noticing. This script reads the page that visitors read and the registry that
// they install from, and compares them by name.
//
// Usage:
//   node scripts/check-site-versions.cjs                       # local www/ page
//   node scripts/check-site-versions.cjs --url https://fibemate.net/tools/
//   node scripts/check-site-versions.cjs --file www/tools/index.html
//   node scripts/check-site-versions.cjs --no-cache --verbose
//   node scripts/check-site-versions.cjs --retries 2            # 400ms, 800ms backoff
//   node scripts/check-site-versions.cjs --allow-advisory       # 3 -> 0, loudly
//   node scripts/check-site-versions.cjs --allow-stale          # 1 -> 0, loudly (pre-deploy live only)
//   node scripts/check-site-versions.cjs --selftest            # no network
//
// Exit codes (a green run means "checked, and every checked package matched"):
//   0  every package on the page matches its registry's latest
//   1  at least one MISMATCH - printed by name, page value and registry value
//   2  usage or parse problem, including "parsed 0 packages" (never a pass)
//   3  ADVISORY: the page was fine but a registry could not be reached, so the
//      comparison did not happen. Distinct from 0 on purpose: an unreachable
//      registry must never render as green.
//
// Network is optional: `--selftest` needs none, and a cached answer younger than
// --cache-ttl (default 6h) is reused without a request.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_FILE = path.join(REPO_ROOT, 'www', 'tools', 'index.html');
const DEFAULT_CACHE = path.join(os.homedir(), '.cache', 'fibemate', 'site-versions.json');
const NPM_REGISTRY = 'https://registry.npmjs.org';
const PYPI_REGISTRY = 'https://pypi.org/pypi';

function parseArgs(argv) {
  const opts = {
    file: DEFAULT_FILE,
    url: null,
    cache: DEFAULT_CACHE,
    cacheTtlMs: 6 * 60 * 60 * 1000,
    noCache: false,
    selftest: false,
    verbose: false,
    allowAdvisory: false,
    allowStale: false,
    retries: 0,
    timeoutMs: 15000,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--file') opts.file = path.resolve(argv[++i]);
    else if (a === '--url') opts.url = argv[++i];
    else if (a === '--cache') opts.cache = path.resolve(argv[++i]);
    else if (a === '--cache-ttl') opts.cacheTtlMs = Number(argv[++i]) * 1000;
    else if (a === '--no-cache') opts.noCache = true;
    else if (a === '--allow-advisory') opts.allowAdvisory = true;
    else if (a === '--allow-stale') opts.allowStale = true;
    else if (a === '--retries') opts.retries = Number(argv[++i]);
    else if (a === '--selftest') opts.selftest = true;
    else if (a === '--verbose') opts.verbose = true;
    else if (a === '--timeout') opts.timeoutMs = Number(argv[++i]) * 1000;
    else if (a === '-h' || a === '--help') {
      console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(22, 36).join('\n'));
      process.exit(0);
    } else {
      console.error('unknown argument: ' + a);
      process.exit(2);
    }
  }
  if (!Number.isFinite(opts.cacheTtlMs) || opts.cacheTtlMs < 0) {
    console.error('--cache-ttl must be a non-negative number of seconds');
    process.exit(2);
  }
  if (!Number.isFinite(opts.retries) || opts.retries < 0) {
    console.error('--retries must be a non-negative number of attempts');
    process.exit(2);
  }
  return opts;
}

// One page block looks like:
//   <p class="meta">npm <code>verifact@0.2.5</code> · Node.js · <a ...>源码</a></p>
//   <p class="meta">PyPI <code>crypto-time-machine@0.1.2</code> · Python · ...</p>
// Only `name@x.y.z` inside <code> counts; prose that happens to mention a version
// is deliberately ignored, because this gate is about what a visitor is told to
// install.
const TOKEN = /^(@[^/@\s]+\/[^@\s]+|[A-Za-z0-9._-]+)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

// A package name lifted off a page ends up inside a request path, so it has to
// look like a package name and nothing else. The page is ours, but "ours" is a
// claim about today; the shape is checked on every run and an unrecognised name
// is a named failure (exit 2), not something to encode and send anyway.
const NPM_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const PYPI_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function isSafeName(name, registry) {
  if (!name || name.length > 214) return false;
  if (name.includes('..')) return false;
  return registry === 'pypi' ? PYPI_NAME.test(name) : NPM_NAME.test(name);
}

function extractVersions(html, sourceLabel) {
  const found = [];
  const rejected = [];
  const blocks = html.split('<p class="meta">').slice(1);
  for (const raw of blocks) {
    const block = raw.split('</p>')[0];
    let registry = null;
    if (/\bPyPI\b/.test(block)) registry = 'pypi';
    else if (/\bnpm\b/.test(block)) registry = 'npm';
    if (!registry) continue;
    const codes = [...block.matchAll(/<code>([^<]+)<\/code>/g)].map((m) => m[1].trim());
    for (const code of codes) {
      const m = TOKEN.exec(code);
      if (!m) continue;
      if (!isSafeName(m[1], registry)) {
        rejected.push({ pkg: m[1], version: m[2], registry, source: sourceLabel });
        continue;
      }
      found.push({ pkg: m[1], version: m[2], registry, source: sourceLabel });
    }
  }

  // The homepage does not use <code>pkg@ver</code>. It links the package and puts the
  // version in a badge inside that same anchor:
  //   <a href="https://www.npmjs.com/package/fibemate-xdiff"> ... <span>v0.1.2</span>
  // The archive list at the bottom writes the same claim without the `v`:
  //   <a href="https://www.npmjs.com/package/fibemate-core">npm 0.1.0</a>
  // Both forms are read, because the second one is the same promise to the reader and
  // it went stale unnoticed while the badge above it was correct. A bare `0.1.0` with
  // neither `v` nor `npm` is still skipped: prose numbers are not install claims.
  // The name comes from the link, the version from inside the same anchor, so a
  // version can never be read against a different package. An anchor with no version
  // is skipped rather than guessed at.
  // The <p class="meta"> path above cannot see homepage markup, which is how
  // fibemate-xdiff sat at 0.1.1 while the registry served 0.1.2.
  const seen = new Set(found.map((f) => f.registry + ':' + f.pkg + '=' + f.version));
  const anchors = [
    [/<a\b[^>]*href="https:\/\/(?:www\.)?npmjs\.com\/package\/([^"#?]+)"[^>]*>([\s\S]{0,600}?)<\/a>/g, 'npm'],
    [/<a\b[^>]*href="https:\/\/pypi\.org\/project\/([^"#?]+)\/?"[^>]*>([\s\S]{0,600}?)<\/a>/g, 'pypi'],
  ];
  for (const [re, registry] of anchors) {
    for (const m of html.matchAll(re)) {
      const vm = /\b(?:npm\s+v?|v)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(m[2]);
      if (!vm) continue;
      let name;
      try {
        name = decodeURIComponent(m[1]).replace(/\/+$/, '');
      } catch {
        continue;
      }
      const key = registry + ':' + name + '=' + vm[1];
      if (seen.has(key)) continue;
      if (!isSafeName(name, registry)) {
        rejected.push({ pkg: name, version: vm[1], registry, source: sourceLabel });
        continue;
      }
      seen.add(key);
      found.push({ pkg: name, version: vm[1], registry, source: sourceLabel });
    }
  }
  return { found, rejected };
}

function fetchJson(url, timeoutMs) {
  return new Promise((resolve) => {
    const req = https.get(
      url,
      { headers: { 'user-agent': 'fibemate-site-version-gate/1.0 (+https://fibemate.net)' }, timeout: timeoutMs },
      (res) => {
        if (res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 307 || res.statusCode === 308) {
          res.resume();
          resolve(fetchJson(res.headers.location, timeoutMs));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          resolve({ ok: false, error: 'HTTP ' + res.statusCode });
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try { resolve({ ok: true, json: JSON.parse(body) }); }
          catch (e) { resolve({ ok: false, error: 'invalid JSON: ' + e.message }); }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'timeout after ' + timeoutMs + 'ms' }); });
    req.on('error', (e) => resolve({ ok: false, error: e.code || e.message }));
  });
}

function fetchText(url, timeoutMs) {
  return new Promise((resolve) => {
    const req = https.get(url, { headers: { 'user-agent': 'Mozilla/5.0 (site-version-gate)' }, timeout: timeoutMs }, (res) => {
      if (res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 307 || res.statusCode === 308) {
        res.resume();
        resolve(fetchText(res.headers.location, timeoutMs));
        return;
      }
      if (res.statusCode !== 200) { res.resume(); resolve({ ok: false, error: 'HTTP ' + res.statusCode }); return; }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ ok: true, text: body }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'timeout after ' + timeoutMs + 'ms' }); });
    req.on('error', (e) => resolve({ ok: false, error: e.code || e.message }));
  });
}

function readCache(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return {}; }
}

function writeCache(file, data) {
  // Not os.tmpdir(): a predictable path in a world-writable directory is a
  // symlink target, and CodeQL is right to call that an insecure temporary
  // file. A private directory under the user's home, created 0700 and written
  // 0600, has no such property. Still best effort - a cache miss is not an error.
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  } catch (e) { /* cache is best effort */ }
}

async function latestVersion(entry, opts, cache) {
  const key = entry.registry + ':' + entry.pkg;
  const cached = cache[key];
  if (!opts.noCache && cached && Date.now() - cached.at < opts.cacheTtlMs) {
    return { ok: true, version: cached.version, cached: true };
  }
  // encodeURIComponent escapes the scope marker in `@scope/name`; the registry
  // accepts either form, but leave the leading @ alone so the URL a human reads
  // in --verbose matches the package name. split/join instead of replace()
  // because replace() with a string argument only touches the first match.
  const npmPath = encodeURIComponent(entry.pkg).split('%40').join('@');
  const url = entry.registry === 'pypi'
    ? PYPI_REGISTRY + '/' + encodeURIComponent(entry.pkg) + '/json'
    : NPM_REGISTRY + '/' + npmPath;
  const res = await fetchJson(url, opts.timeoutMs);
  if (!res.ok) return { ok: false, error: res.error };
  let version;
  if (entry.registry === 'pypi') version = res.json && res.json.info && res.json.info.version;
  else version = res.json && res.json['dist-tags'] && res.json['dist-tags'].latest;
  if (!version) return { ok: false, error: 'no latest/dist-tag in registry response' };
  cache[key] = { version, at: Date.now() };
  return { ok: true, version, cached: false };
}

async function runCompare(entries, opts, fetcher) {
  const cache = opts.noCache ? {} : readCache(opts.cache);
  const rows = [];
  const attempts = 1 + (Number.isFinite(opts.retries) ? opts.retries : 0);
  for (const entry of entries) {
    let got = null;
    for (let a = 0; a < attempts; a++) {
      got = fetcher ? await fetcher(entry) : await latestVersion(entry, opts, cache);
      if (got.ok) break;
      if (a + 1 < attempts) await new Promise((r) => setTimeout(r, 400 * Math.pow(2, a)));
    }
    if (!got.ok) rows.push({ state: 'unknown', entry, error: got.error });
    else if (got.version === entry.version) rows.push({ state: 'pass', entry, registry: got.version, cached: got.cached });
    else rows.push({ state: 'mismatch', entry, registry: got.version });
  }
  if (!opts.noCache && !fetcher) writeCache(opts.cache, cache);
  return rows;
}

function report(rows, opts) {
  const pad = (s, n) => (s + ' '.repeat(n)).slice(0, n);
  let pass = 0, mismatch = 0, unknown = 0;
  for (const r of rows) {
    const left = pad(r.entry.pkg, 30) + pad(r.entry.registry, 6);
    if (r.state === 'pass') {
      pass++;
      console.log('PASS      ' + left + 'page=' + r.entry.version + '  registry=' + r.registry + (r.cached ? '  (cache)' : ''));
    } else if (r.state === 'mismatch') {
      mismatch++;
      console.log('MISMATCH  ' + left + 'page=' + r.entry.version + '  registry=' + r.registry + '   <- ' + r.entry.source);
    } else {
      unknown++;
      console.log('ADVISORY  ' + left + 'page=' + r.entry.version + '  registry lookup failed: ' + r.error);
    }
  }
  console.log('');
  console.log('summary: checked=' + rows.length + ' pass=' + pass + ' mismatch=' + mismatch + ' unknown=' + unknown);
  if (mismatch > 0) {
    if (opts && opts.allowStale) {
      // A live page is the previous release until the deploy lands, so on PR/push a
      // mismatch says "this change has not shipped yet", not "the page is wrong".
      // The rows keep their MISMATCH label: nothing here may read as a pass.
      console.log('ADVISORY (allowed by --allow-stale; this is NOT a pass): ' + mismatch + ' package(s) still advertise an older version.');
      console.log('The live page is the previous release until the deploy lands; it is judged after the switch.');
      return 0;
    }
    console.log('FAIL: the page advertises a version the registry does not call latest. Fix the page, or say why the pin is deliberate.');
    return 1;
  }
  if (unknown > 0) {
    if (opts && opts.allowAdvisory) {
      console.log('ADVISORY (allowed by --allow-advisory; this is NOT a pass): ' + unknown + ' package(s) were not compared.');
      return 0;
    }
    console.log('ADVISORY (not a pass): at least one registry was unreachable, so those packages were not compared.');
    return 3;
  }
  if (rows.length === 0) {
    console.log('FAIL: parsed 0 packages - the gate checked nothing, so it cannot be green.');
    return 2;
  }
  return 0;
}

// ---- selftest: proves the gate goes red on an old version, without network ----

async function selftest() {
  const cases = [];
  const page = (pkg, ver, reg) => '<p class="meta">' + (reg === 'pypi' ? 'PyPI' : 'npm') + ' <code>' + pkg + '@' + ver + '</code> · Node.js</p>';
  const fixed = (map) => async (entry) => {
    const v = map[entry.pkg];
    return v ? { ok: true, version: v } : { ok: false, error: 'ENOTFOUND (fixture)' };
  };

  // 1. RED: page says 0.3.1, registry says 0.3.2
  let rows = await runCompare(extractVersions(page('cbom-tools', '0.3.1', 'npm'), 'fixture-red').found, { noCache: true }, fixed({ 'cbom-tools': '0.3.2' }));
  let code = report(rows, {});
  cases.push({ name: 'old version must be red', expect: 1, got: code, ok: code === 1, expectName: rows[0] && rows[0].state === 'mismatch' && rows[0].registry === '0.3.2' });

  // 2. GREEN: control group - same input, matching version
  console.log('');
  rows = await runCompare(extractVersions(page('cbom-tools', '0.3.2', 'npm'), 'fixture-green').found, { noCache: true }, fixed({ 'cbom-tools': '0.3.2' }));
  code = report(rows, {});
  cases.push({ name: 'matching version must be green', expect: 0, got: code, ok: code === 0 });

  // 3. ADVISORY: unreachable registry must not read as green
  console.log('');
  rows = await runCompare(extractVersions(page('cbom-tools', '0.3.2', 'npm'), 'fixture-netfail').found, { noCache: true }, fixed({}));
  code = report(rows, {});
  cases.push({ name: 'unreachable registry must be 3, never 0', expect: 3, got: code, ok: code === 3 });

  // 4. ZERO COVERAGE: a page with no version tokens may not exit 0
  console.log('');
  rows = await runCompare(extractVersions('<p>no packages here</p>', 'fixture-empty').found, { noCache: true }, fixed({}));
  code = report(rows, {});
  cases.push({ name: 'parsed 0 packages must be 2, never 0', expect: 2, got: code, ok: code === 2 });

  // 5. PyPI path and a scoped npm name still parse
  console.log('');
  const mixed = extractVersions(page('crypto-time-machine', '0.1.2', 'pypi') + page('@scope/pkg', '1.4.0', 'npm'), 'fixture-parse').found;
  cases.push({
    name: 'parse: pypi + scoped package',
    expect: 'pypi:crypto-time-machine=0.1.2,npm:@scope/pkg=1.4.0',
    got: mixed.map((m) => m.registry + ':' + m.pkg + '=' + m.version).join(','),
    ok: mixed.length === 2 && mixed[0].registry === 'pypi' && mixed[1].pkg === '@scope/pkg',
  });

  // 6. A name that cannot be a registry name is refused by shape, not encoded
  //    and sent anyway. `@scope/../etc` fits the loose token regex on purpose:
  //    the shape check is what stops it, and that is what this asserts.
  console.log('');
  const dirty = extractVersions(page('@scope/../etc', '1.0.0', 'npm') + page('ok-pkg', '1.0.0', 'npm'), 'fixture-dirty');  cases.push({
    name: 'unsafe package name rejected, safe one kept',
    expect: 'rejected=@scope/../etc kept=ok-pkg',
    got: 'rejected=' + dirty.rejected.map((r) => r.pkg).join(',') + ' kept=' + dirty.found.map((f) => f.pkg).join(','),
    ok: dirty.rejected.length === 1 && dirty.found.length === 1 && dirty.rejected[0].pkg === '@scope/../etc',
  });

  // 7. One transient registry failure is retried, not escalated to a red job.
  console.log('');
  let calls = 0;
  const flaky = async () => {
    calls++;
    return calls === 1 ? { ok: false, error: 'ETIMEDOUT (fixture)' } : { ok: true, version: '0.3.2' };
  };
  rows = await runCompare(extractVersions(page('cbom-tools', '0.3.2', 'npm'), 'fixture-flaky').found, { noCache: true, retries: 1 }, flaky);
  code = report(rows, {});
  cases.push({ name: 'one transient failure retried, then green', expect: 0, got: code, ok: code === 0 && calls === 2 });

  // 8. `--allow-advisory` maps "could not verify" to 0 for the advisory job, and
  //    says so in the output. The rows still read `unknown`, so nothing here can
  //    be mistaken for a comparison that happened.
  console.log('');
  rows = await runCompare(extractVersions(page('cbom-tools', '0.3.2', 'npm'), 'fixture-allow').found, { noCache: true, retries: 0 }, fixed({}));
  code = report(rows, { allowAdvisory: true });
  cases.push({ name: '--allow-advisory returns 0 but leaves the row unknown', expect: 0, got: code, ok: code === 0 && rows[0].state === 'unknown' });

  // 9. The homepage advertises versions in badge markup under the package link. That
  //    markup has to be read, or the page is 0-coverage and drifts unnoticed; a link
  //    with no version badge is skipped, not guessed.
  console.log('');
  const badge = (pkg, ver, reg) =>
    '<a href="https://' + (reg === 'pypi' ? 'pypi.org/project/' + pkg : 'www.npmjs.com/package/' + pkg) +
    '" style="x"><span>npm</span><span>v' + ver + '</span></span><span>' + pkg + ' &middot; x</span></a>';
  const stamped = extractVersions(
    badge('fibemate-xdiff', '0.1.2', 'npm') +
      badge('crypto-time-machine', '0.1.2', 'pypi') +
      '<a href="https://www.npmjs.com/package/no-badge">docs</a>',
    'fixture-badge'
  );
  cases.push({
    name: 'parse: homepage badge markup, badge-less link skipped',
    expect: 'npm:fibemate-xdiff=0.1.2,pypi:crypto-time-machine=0.1.2',
    got: stamped.found.map((m) => m.registry + ':' + m.pkg + '=' + m.version).join(','),
    ok: stamped.found.length === 2 && stamped.found[0].version === '0.1.2' && stamped.found[1].registry === 'pypi',
  });

  // 10. NEGATIVE: a stale badge must read as stale, not be skipped. This is the exact
  //     shape the homepage had (xdiff v0.1.1 while the registry served v0.1.2).
  console.log('');
  rows = await runCompare(
    extractVersions(badge('fibemate-xdiff', '0.1.1', 'npm'), 'fixture-stale-badge').found,
    { noCache: true },
    fixed({ 'fibemate-xdiff': '0.1.2' })
  );
  code = report(rows, {});
  cases.push({ name: 'stale homepage badge must be red', expect: 1, got: code, ok: code === 1 && !!rows[0] && rows[0].state === 'mismatch' });

  // 11. `--allow-stale` is for the pre-deploy live job only: the live page is the
  //     previous release, so lag cannot be a red. It must not turn the row into a pass.
  console.log('');
  rows = await runCompare(
    extractVersions(badge('fibemate-xdiff', '0.1.1', 'npm'), 'fixture-stale-allowed').found,
    { noCache: true },
    fixed({ 'fibemate-xdiff': '0.1.2' })
  );
  code = report(rows, { allowStale: true });
  cases.push({ name: '--allow-stale returns 0 but the row stays mismatch', expect: 0, got: code, ok: code === 0 && rows[0].state === 'mismatch' });

  // 12. The archive list at the bottom of the homepage writes `npm 0.1.0` — no leading
  //     `v`. That line was invisible to this gate (the badge above it was correct, so the
  //     page passed while the footer advertised a version nobody publishes), which is
  //     how fibemate-core 0.1.0 outlived 0.1.1. It must be read, and it must be red.
  console.log('');
  const archive = (pkg, ver) => '<a href="https://www.npmjs.com/package/' + pkg + '" style="color:#00d4aa;">npm ' + ver + '</a>';
  rows = await runCompare(
    extractVersions(archive('fibemate-core', '0.1.0'), 'fixture-archive-npm').found,
    { noCache: true },
    fixed({ 'fibemate-core': '0.1.1' })
  );
  code = report(rows, {});
  cases.push({ name: 'stale "npm X.Y.Z" anchor must be red', expect: 1, got: code, ok: code === 1 && rows[0].state === 'mismatch' });

  // 13. Control: a bare number in an anchor, with neither `v` nor `npm`, is still not a
  //     version claim. Widening the parser must not invent comparisons out of prose.
  console.log('');
  const bare = extractVersions('<a href="https://www.npmjs.com/package/plain">0.1.0</a>', 'fixture-bare-number').found;
  cases.push({ name: 'bare number without npm/v is skipped', expect: 0, got: bare.length, ok: bare.length === 0 });

  console.log('');
  let bad = 0;
  for (const c of cases) {
    if (c.ok) console.log('SELFTEST PASS  ' + c.name);
    else { bad++; console.log('SELFTEST FAIL  ' + c.name + '  expected ' + c.expect + ', got ' + c.got); }
  }
  console.log('');
  console.log('selftest: ' + (cases.length - bad) + '/' + cases.length + ' as expected');
  return bad === 0 ? 0 : 1;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.selftest) process.exit(await selftest());

  let html, label;
  if (opts.url) {
    const res = await fetchText(opts.url, opts.timeoutMs);
    if (!res.ok) {
      console.log('ADVISORY: could not read ' + opts.url + ': ' + res.error);
      console.log('summary: checked=0 pass=0 mismatch=0 unknown=1');
      process.exit(3);
    }
    html = res.text;
    label = opts.url;
  } else {
    if (!fs.existsSync(opts.file)) {
      console.log('FAIL: page not found: ' + opts.file);
      process.exit(2);
    }
    html = fs.readFileSync(opts.file, 'utf8');
    label = path.relative(REPO_ROOT, opts.file).replace(/\\/g, '/');
  }

  const { found: entries, rejected } = extractVersions(html, label);
  if (opts.verbose) console.log('parsed ' + entries.length + ' package(s) from ' + label);
  if (rejected.length) {
    for (const r of rejected) console.log('REJECTED  ' + r.pkg + ' (' + r.registry + ') - not a valid registry name, so it is not requested');
    console.log('');
    console.log('FAIL: ' + rejected.length + ' package name(s) on the page cannot be a registry name. Fix the page.');
    process.exit(2);
  }
  const rows = await runCompare(entries, opts);
  process.exit(report(rows, opts));
}

main();
