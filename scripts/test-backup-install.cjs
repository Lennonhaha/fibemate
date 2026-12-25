#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const checker = path.join(__dirname, 'check-backup-install.cjs');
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

function run(repo) {
  const r = spawnSync(process.execPath, [checker, '--repo', repo], { encoding: 'utf8' });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fibemate-backup-check-'));
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs', 'tsa', '2026-10-28-retire-ml-kem-768-td'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'backup-db.sh'), path.join(root, 'scripts', 'backup-db.sh'));
  fs.writeFileSync(
    path.join(root, 'docs', 'tsa', '2026-10-28-retire-ml-kem-768-td', 'timestamp-manifest.json'),
    JSON.stringify([{ number: 'lg-109', file: 'retirement.md', sha256: 'a'.repeat(64) }], null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(root, 'docs', 'tsa', '2026-10-28-retire-ml-kem-768-td', 'SHA256SUMS'),
    'deadbeef  scripts/backup-db.sh\n',
    'utf8',
  );
  return root;
}

// 1. positive: full backup script plus manifest without shell passes.
let root = fixture();
let r = run(root);
check('complete release tree passes', r.status === 0, r.out);
check('historical SHA256SUMS containing shell is allowed', /historical SHA256SUMS/.test(r.out) && r.status === 0, r.out);
fs.rmSync(root, { recursive: true, force: true });

// 2. negative control: a 647-byte stub backup script fails.
root = fixture();
fs.writeFileSync(path.join(root, 'scripts', 'backup-db.sh'), '#!/bin/bash\n# stub only\nexit 0\n', 'utf8');
r = run(root);
check('stub backup script is rejected', r.status === 1 && /is .* B \(< 4096\)/.test(r.out), r.out);
fs.rmSync(root, { recursive: true, force: true });

// 3. negative control: empty backup script fails.
root = fixture();
fs.writeFileSync(path.join(root, 'scripts', 'backup-db.sh'), '', 'utf8');
r = run(root);
check('empty backup script is rejected', r.status === 1, r.out);
fs.rmSync(root, { recursive: true, force: true });

// 4. negative control: TSA timestamp manifest hashing a shell script fails.
root = fixture();
fs.writeFileSync(
  path.join(root, 'docs', 'tsa', '2026-10-28-retire-ml-kem-768-td', 'timestamp-manifest.json'),
  JSON.stringify([{ number: 'lg-111', file: 'scripts/backup-db.sh', sha256: 'b'.repeat(64) }], null, 2) + '\n',
  'utf8',
);
r = run(root);
check('TSA manifest hashing shell script is rejected', r.status === 1 && /hashes a shell script/.test(r.out), r.out);
fs.rmSync(root, { recursive: true, force: true });

// 4b. positive: wrapped object manifest (`files` array) is valid; nested shell row fails.
root = fixture();
fs.writeFileSync(
  path.join(root, 'docs', 'tsa', '2026-10-28-retire-ml-kem-768-td', 'timestamp-manifest.json'),
  JSON.stringify({ version: 'v1', files: [{ name: 'report.md', sha256: 'c'.repeat(64) }] }, null, 2) + '\n',
  'utf8',
);
r = run(root);
check('object manifest with files array passes', r.status === 0, r.out);
fs.rmSync(root, { recursive: true, force: true });

root = fixture();
fs.writeFileSync(
  path.join(root, 'docs', 'tsa', '2026-10-28-retire-ml-kem-768-td', 'timestamp-manifest.json'),
  JSON.stringify({ entries: [{ file: 'scripts/backup-db.sh', sha256: 'd'.repeat(64) }] }, null, 2) + '\n',
  'utf8',
);
r = run(root);
check('nested manifest shell row is rejected', r.status === 1 && /hashes a shell script/.test(r.out), r.out);
fs.rmSync(root, { recursive: true, force: true });

// 5. negative control: missing backup script fails.
root = fixture();
fs.rmSync(path.join(root, 'scripts', 'backup-db.sh'));
r = run(root);
check('missing backup script is rejected', r.status === 1 && /is missing/.test(r.out), r.out);
fs.rmSync(root, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

