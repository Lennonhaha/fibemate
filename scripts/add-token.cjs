#!/usr/bin/env node
'use strict';
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE contributors
//
// One command for "a fact changed, refresh everything derived from it".
//
// Adding one token touches five places that each recompute the same tree:
//
//   1. docs/metrics.json                  tsr.files, tsr.uniqueTokens, tsq.files,
//                                         tsq.uniqueTokens (from git, not typed)
//   2. docs/tsa/timestamp-manifest.json    one row per tracked .tsr
//   3. www/docs/timestamp-manifest.json    served copies, byte-identical
//      www/docs/tsa/timestamp-manifest.json
//   4. www/docs/TIMESTAMP-ISSUERS.md       who signed what
//   5. the public prose                    files/basenames/tokens quoted by hand
//
// Every one of these has drifted at least once, and each time the failure looked
// like something else: a metrics gate red on a tree nobody had touched, a
// manifest one row short of 367, a served copy lagging the canonical one. The
// order matters too: running the gates in CI order means the first red is often
// a symptom of a file three steps earlier.
//
//   node scripts/add-token.cjs --verify [--root <dir>]   # report every stale artifact
//   node scripts/add-token.cjs --write  [--root <dir>]   # refresh what is mechanical
//
// Exit: 0 consistent · 1 stale (names each artifact) · 2 usage or IO failure.
//
// --write refreshes 1-4 and then re-measures. Step 5 is never touched: those are
// prose files, and a script that silently rewrites prose is how a number ends up
// in a sentence it does not belong in. Remaining prose files are still named, and
// the exit code stays 1 until a human edits them.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);

const rootFlag = argv.indexOf('--root');
const root = path.resolve(rootFlag >= 0 && argv[rootFlag + 1] ? argv[rootFlag + 1] : path.join(__dirname, '..'));
const write = has('--write');
if (!write && !has('--verify')) {
  console.error('usage: node scripts/add-token.cjs --verify|--write [--root <dir>]');
  process.exit(2);
}
if (!fs.existsSync(path.join(root, 'scripts', 'count-tsr.cjs'))) {
  console.error(`add-token: ${root} does not look like the repository root (scripts/count-tsr.cjs missing)`);
  process.exit(2);
}

const node = process.execPath;
const run = (script, args) => {
  const r = spawnSync(node, [path.join(root, 'scripts', script), ...args], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
};

const metricsPath = path.join(root, 'docs', 'metrics.json');
const canonical = path.join(root, 'docs', 'tsa', 'timestamp-manifest.json');
const copies = [
  path.join(root, 'www', 'docs', 'timestamp-manifest.json'),
  path.join(root, 'www', 'docs', 'tsa', 'timestamp-manifest.json'),
];

let metricsDoc;
try {
  metricsDoc = JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
} catch (e) {
  console.error(`add-token: cannot read docs/metrics.json: ${e.message}`);
  process.exit(2);
}

// Unique tokens are counted by blob id from the index, which is what
// docs/metrics.json has always meant by "duplicates collapsed". Counting lg-NNN
// identifiers instead gives a smaller number (95 vs 263), and quoting the wrong
// one is how the site ended up with three different totals.
function blobCounts() {
  const r = spawnSync('git', ['ls-files', '-s', '*.tsr', '*.tsq'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`git ls-files failed: ${(r.stderr || '').trim()}`);
  const out = { tsrFiles: 0, tsrBlobs: new Set(), tsqFiles: 0, tsqBlobs: new Set() };
  for (const line of r.stdout.split('\n')) {
    if (!line.trim()) continue;
    const [meta, file] = line.split('\t');
    if (!file) continue;
    const blob = meta.split(/\s+/)[1];
    if (file.endsWith('.tsr')) { out.tsrFiles += 1; out.tsrBlobs.add(blob); }
    else if (file.endsWith('.tsq')) { out.tsqFiles += 1; out.tsqBlobs.add(blob); }
  }
  return {
    'tsr.files': out.tsrFiles,
    'tsr.uniqueTokens': out.tsrBlobs.size,
    'tsq.files': out.tsqFiles,
    'tsq.uniqueTokens': out.tsqBlobs.size,
  };
}

function collect() {
  const stale = [];
  const notes = [];
  const counts = blobCounts();

  // 1. counters
  const metricDrift = [];
  for (const [key, actual] of Object.entries(counts)) {
    const entry = metricsDoc.metrics && metricsDoc.metrics[key];
    if (!entry) metricDrift.push(`${key}: absent from docs/metrics.json`);
    else if (entry.value !== actual) metricDrift.push(`${key}: metrics.json says ${entry.value}, tree says ${actual}`);
  }
  if (metricDrift.length) stale.push({ file: 'docs/metrics.json', detail: metricDrift.join('; ') });

  // 2. manifest rows
  const manifestCheck = run('build-tsr-manifest.cjs', ['--check']);
  if (manifestCheck.status !== 0) {
    const lines = manifestCheck.out.split('\n');
    const pick = (re) => lines.map((l) => (l.match(re) || [])[1]).filter(Boolean);
    const missingRows = pick(/\bmissing: (.+)$/);
    const tracked = pick(/\btracked \.tsr\s*:\s*(\d+)/)[0];
    const rows = pick(/\bmanifest rows\s*:\s*(\d+)/)[0];
    const bits = [];
    if (tracked && rows) bits.push(`tree ${tracked}, manifest ${rows}`);
    if (missingRows.length) bits.push(`missing row(s): ${missingRows.slice(0, 3).join(', ')}`);
    if (!bits.length) bits.push(`build-tsr-manifest --check exited ${manifestCheck.status}`);
    stale.push({ file: 'docs/tsa/timestamp-manifest.json', detail: bits.join('; ').slice(0, 240) });
  }

  // 3. served copies
  let canonBytes = null;
  try { canonBytes = fs.readFileSync(canonical); }
  catch (e) { stale.push({ file: 'docs/tsa/timestamp-manifest.json', detail: `cannot read: ${e.message}` }); }
  if (canonBytes) {
    for (const copy of copies) {
      let bytes;
      try { bytes = fs.readFileSync(copy); }
      catch { stale.push({ file: path.relative(root, copy), detail: 'served copy missing' }); continue; }
      if (!bytes.equals(canonBytes)) {
        stale.push({ file: path.relative(root, copy), detail: 'served copy differs from docs/tsa/timestamp-manifest.json' });
      }
    }
  }

  // 4. issuers table
  const issuers = run('tsa-issuers.cjs', ['--check']);
  if (issuers.status !== 0) {
    const line = issuers.out.split('\n').find((l) => /drift|unlisted|missing/i.test(l)) || `tsa-issuers --check exited ${issuers.status}`;
    stale.push({ file: 'www/docs/TIMESTAMP-ISSUERS.md', detail: line.trim().slice(0, 240) });
  }

  // 5. public prose -- report only, never rewrite
  const prose = run('check-tsr-copy.cjs', []);
  if (prose.status !== 0) {
    // Findings read `  README.md:18 [files-zh-...] found 367, expected 368`, so the
    // path is followed by a line number. A bare host in a message is not a file
    // to edit, which is why the alternatives are anchored to repo-relative shapes.
    const FILE_RE = /(^|[\s"'(])((?:(?:www|docs)\/[^\s"')]*?\.(?:md|html))|(?:(?:README|PRINCIPLES|CONTRIBUTING|BUILD)\.md))(?::\d+)?/g;
    const files = new Set();
    for (const line of prose.out.split('\n')) {
      let m;
      while ((m = FILE_RE.exec(line)) !== null) files.add(m[2]);
    }
    const list = [...files];
    if (list.length) {
      for (const f of list.slice(0, 12)) stale.push({ file: f, detail: 'quotes stale TSR numbers' });
      if (list.length > 12) notes.push(`${list.length - 12} more public file(s) quote stale numbers; run check-tsr-copy.cjs for the full list`);
    } else {
      stale.push({ file: 'public TSR count lines', detail: `check-tsr-copy exited ${prose.status}` });
    }
  }

  return { stale, notes, counts };
}

let result = collect();

if (write) {
  const log = [];
  log.push(`build-tsr-manifest --write exit=${run('build-tsr-manifest.cjs', ['--write']).status}`);
  try {
    const bytes = fs.readFileSync(canonical);
    for (const copy of copies) fs.writeFileSync(copy, bytes);
    log.push(`copied manifest to ${copies.length} served path(s)`);
  } catch (e) {
    console.error(`add-token: cannot refresh served copies: ${e.message}`);
    process.exit(2);
  }
  log.push(`tsa-issuers --write exit=${run('tsa-issuers.cjs', ['--write']).status}`);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  let changed = false;
  for (const [key, actual] of Object.entries(blobCounts())) {
    const entry = metricsDoc.metrics[key];
    if (!entry) continue;
    if (entry.value !== actual) { entry.value = actual; changed = true; }
    entry.date = today;
  }
  if (changed) {
    fs.writeFileSync(metricsPath, `${JSON.stringify(metricsDoc, null, 2)}\n`, 'utf8');
    log.push('updated docs/metrics.json');
  } else {
    log.push('docs/metrics.json already current');
  }
  for (const l of log) console.log(`  write: ${l}`);
  console.log('');
  result = collect(); // report what is left, not what was there before the repair
}

if (result.stale.length === 0) {
  console.log(`add-token: consistent (${result.counts['tsr.files']} .tsr files, ${result.counts['tsr.uniqueTokens']} unique, ${result.counts['tsq.files']} .tsq files)`);
  for (const n of result.notes) console.log(`  note: ${n}`);
  process.exit(0);
}

console.log(`add-token: ${result.stale.length} stale artifact(s)`);
for (const s of result.stale) {
  console.log(`STALE: ${s.file}`);
  console.log(`  ${s.detail}`);
}
for (const n of result.notes) console.log(`  note: ${n}`);
console.log('');
console.log('Fix: node scripts/add-token.cjs --write, then update the prose files it lists.');
process.exit(1);
