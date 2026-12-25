#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const fs = require('fs');
const path = require('path');

const MIN_BACKUP_BYTES = 4096;
const ALLOWED_SHELL_HISTORY = 'SHA256SUMS';

function parse(argv) {
  const opts = { repo: path.resolve(__dirname, '..'), json: false, minBytes: MIN_BACKUP_BYTES };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--repo') opts.repo = path.resolve(argv[(i += 1)]);
    else if (a.startsWith('--repo=')) opts.repo = path.resolve(a.slice('--repo='.length));
    else if (a === '--json') opts.json = true;
    else if (a.startsWith('--min-bytes=')) opts.minBytes = Number(a.slice('--min-bytes='.length));
    else if (a === '--help' || a === '-h') return { help: true };
    else throw new Error('unknown argument: ' + a);
  }
  if (!Number.isFinite(opts.minBytes) || opts.minBytes < 1) throw new Error('--min-bytes must be positive');
  return opts;
}

function walk(dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && entry.name === 'timestamp-manifest.json') out.push(full);
  }
}

function collectFileNames(value, out) {
  if (Array.isArray(value)) {
    for (const item of value) collectFileNames(item, out);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if ((key === 'file' || key === 'name' || key === 'display') && typeof child === 'string' && child) {
      out.push(child);
    } else if (child && typeof child === 'object') {
      collectFileNames(child, out);
    }
  }
}

function main(argv) {
  let opts;
  try {
    opts = parse(argv);
  } catch (err) {
    process.stderr.write('check-backup-install: ' + err.message + '\n');
    return 2;
  }
  if (opts.help) {
    process.stdout.write('usage: node scripts/check-backup-install.cjs [--repo <dir>] [--min-bytes=N] [--json]\n');
    return 0;
  }

  const failures = [];
  const checks = [];
  const backupPath = path.join(opts.repo, 'scripts', 'backup-db.sh');
  let backupShapeOk = true;
  if (!fs.existsSync(backupPath)) {
    backupShapeOk = false;
    failures.push('scripts/backup-db.sh is missing from the release tree');
  } else {
    const st = fs.statSync(backupPath);
    const text = fs.readFileSync(backupPath, 'utf8');
    if (st.size < opts.minBytes) failures.push(`scripts/backup-db.sh is ${st.size} B (< ${opts.minBytes}); refusing an empty/stub backup script`);
    if (!text.includes('sqlite3 "$DB" ".backup')) failures.push('scripts/backup-db.sh has no sqlite3 .backup primitive');
    if (!text.includes('prune_rejected')) failures.push('scripts/backup-db.sh has no rejected-snapshot retention path');
    if (!/exit 1/.test(text)) failures.push('scripts/backup-db.sh has no failure exit 1');
    checks.push({ name: 'backup-db non-empty and complete', ok: st.size >= opts.minBytes, bytes: st.size });
  }

  const manifests = [];
  for (const rel of ['docs', path.join('www', 'docs')]) {
    walk(path.join(opts.repo, rel), manifests);
  }
  let manifestRows = 0;
  let shellRows = 0;
  for (const file of manifests) {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      failures.push(`malformed timestamp manifest ${path.relative(opts.repo, file)}: ${err.message}`);
      backupShapeOk = false;
      continue;
    }
    if (data === null || typeof data !== 'object') {
      failures.push(`timestamp manifest ${path.relative(opts.repo, file)} is not an array or object`);
      backupShapeOk = false;
      continue;
    }
    const names = [];
    collectFileNames(data, names);
    manifestRows += names.length;
    for (const name of names) {
      if (/\.(sh|bash)$/i.test(name) || name.startsWith('scripts/')) {
        shellRows += 1;
        failures.push(`timestamp manifest ${path.relative(opts.repo, file)} hashes a shell script: ${name}`);
      }
    }
  }
  checks.push({ name: 'TSA manifests do not hash shell scripts', ok: shellRows === 0, manifests: manifests.length, rows: manifestRows });

  // Historical SHA256SUMS is allowed to name shell scripts: it records what existed at
  // the retirement commit and must never be rewritten. Its presence is a positive control
  // that the manifest rule above targets timestamp manifests, not every digest list.
  const history = path.join(opts.repo, 'docs', 'tsa', '2026-10-28-retire-ml-kem-768-td', ALLOWED_SHELL_HISTORY);
  const historyPresent = fs.existsSync(history);
  if (historyPresent) {
    const text = fs.readFileSync(history, 'utf8');
    checks.push({ name: 'historical SHA256SUMS may name shell scripts', ok: /backup-db\.sh/.test(text), historical: true });
  }

  const ok = failures.length === 0 && backupShapeOk;
  const report = { schema: 'fibemate.backup-install/v1', repo: opts.repo, ok, checks, failures };
  if (opts.json) process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  else {
    for (const c of checks) process.stdout.write((c.ok ? 'PASS ' : 'FAIL ') + c.name + '\n');
    for (const f of failures) process.stderr.write('FAIL ' + f + '\n');
    process.stdout.write((ok ? 'BACKUP INSTALL: PASS' : 'BACKUP INSTALL: FAIL') + '\n');
  }
  return ok ? 0 : 1;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = { main };

