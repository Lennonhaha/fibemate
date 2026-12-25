#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const script = path.join(__dirname, 'safe-destructive.cjs');
const source = fs.readFileSync(script, 'utf8');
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

function run(args) {
  const r = spawnSync(process.execPath, [script].concat(args), { encoding: 'utf8' });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* negative: malformed output is caught below */ }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fibemate-sdc-'));
const trash = path.join(root, 'trash');

// 1. dry-run: normal file is described, never moved.
const normal = path.join(root, 'normal.txt');
fs.writeFileSync(normal, 'keep me\n');
let r = run(['--dry-run', '--trash-dir', trash, normal]);
check('dry-run exits 0 with JSON', r.status === 0 && r.json && r.json.dryRun === true, r.stderr);
check('dry-run does not move the target', fs.existsSync(normal));
check('dry-run names the planned action', r.json && r.json.results[0].status === 'dry-run' && r.json.results[0].action === 'move-to-trash');

// 2. negative control: a hard-linked target is refused (nlink > 1).
const hard1 = path.join(root, 'hard1.txt');
const hard2 = path.join(root, 'hard2.txt');
fs.writeFileSync(hard1, 'shared inode\n');
fs.linkSync(hard1, hard2);
r = run(['--dry-run', '--trash-dir', trash, hard2]);
check('hard link is rejected with exit 1', r.status === 1, 'status=' + r.status);
check('hard link reason names nlink', r.json && /nlink=2/.test(r.json.results[0].reason || ''));
check('hard link target still exists', fs.existsSync(hard2));

// 3. negative control: a directory containing a hard-linked .env is refused.
const dir = path.join(root, 'project');
fs.mkdirSync(dir);
fs.writeFileSync(path.join(dir, '.env'), 'JWT_SECRET=secret\n');
fs.linkSync(path.join(dir, '.env'), path.join(dir, 'copy-of-env'));
r = run(['--dry-run', '--trash-dir', trash, dir]);
check('hard-linked .env inside a directory is rejected', r.status === 1, 'status=' + r.status);
check('nested hardlink reason names nlink', r.json && /nlink=2/.test(r.json.results[0].reason || ''));
check('directory still exists after rejection', fs.existsSync(path.join(dir, '.env')));

// 4. negative control: a normal (single-link) .env is still protected by name.
const envDir = path.join(root, 'envonly');
fs.mkdirSync(envDir);
const env = path.join(envDir, '.env');
fs.writeFileSync(env, 'JWT_SECRET=secret\n');
r = run(['--dry-run', '--trash-dir', trash, env]);
check('protected .env is rejected even with nlink=1', r.status === 1 && /protected name/.test(r.json.results[0].reason || ''));

// 5. apply: a normal file moves to trash, content is intact.
const doomed = path.join(root, 'doomed.txt');
fs.writeFileSync(doomed, 'trash content\n');
r = run(['--apply', '--trash-dir', trash, doomed]);
check('apply exits 0', r.status === 0, r.stderr);
check('apply moves the target into trash', r.json && r.json.results[0].status === 'trashed' && fs.existsSync(r.json.results[0].trashPath));
check('original path is gone after apply', !fs.existsSync(doomed));
check('trashed bytes are intact', r.json && fs.readFileSync(r.json.results[0].trashPath, 'utf8') === 'trash content\n');

// 6. positive control: the same normal file is accepted after the negative cases.
const control = path.join(root, 'control.txt');
fs.writeFileSync(control, 'control\n');
r = run(['--dry-run', '--trash-dir', trash, control]);
check('positive control still passes', r.status === 0 && r.json.results[0].status === 'dry-run');

// 7. wrapper has no delete primitive of its own (no bare removal path).
const forbidden = /rmSync|unlinkSync|rimraf|\bshred\b|find\s+[^\n]*-delete/;
check('wrapper contains no delete primitive', !forbidden.test(source));

const usage = spawnSync(process.execPath, [script], { encoding: 'utf8' });
check('no targets is usage error exit 2', usage.status === 2);

fs.rmSync(root, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

