// SPDX-License-Identifier: GPL-3.0-only
/**
 * Guard tests for scripts/backup-db.sh (#966 follow-up).
 *
 * The script's default cleanup directory is the directory that holds production
 * evidence. Two properties are load-bearing and both are tested here:
 *
 *   1. Reaching that directory requires ALLOW_PROD=1, and the comparison is on
 *      the resolved path, so "$DIR/", "$DIR/." and a symlink are not bypasses.
 *   2. The rejected-* cleanup path has no delete primitive at all: a call can
 *      only count and log. A future edit that re-adds -delete must fail here.
 *
 * The negative control is T1: it asserts a non-zero exit. If T1 goes green the
 * guard is not in effect, so the whole file is not evidence of anything.
 *
 * Usage: node --test test/backup-db-guard.test.cjs
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const script = path.join(root, 'scripts', 'backup-db.sh');
const scriptText = fs.readFileSync(script, 'utf8');

function findBash() {
  const candidates = [
    process.env.BASH,
    'bash',
    'D:\\Program Files\\Git\\bin\\bash.exe',
    'D:\\Program Files\\QClaw\\v0.2.37.630\\resources\\git\\usr\\bin\\bash.exe',
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
  ].filter(Boolean);
  for (const bin of candidates) {
    const r = spawnSync(bin, ['-c', 'command -v bash >/dev/null && echo ok'], {
      encoding: 'utf8',
    });
    if (r.status === 0 && String(r.stdout).includes('ok')) return bin;
  }
  return null;
}

const bash = findBash();

function run(env) {
  return spawnSync(bash, [script], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 20000,
  });
}

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fibemate-guard-'));
}

// Git Bash receives native Windows paths unless they are converted: a backslash
// is an escape character there, so readlink -f would fail and the guard would
// compare two unrelated strings. Forward slashes are understood by both.
function posix(p) {
  return p.replace(/\\/g, '/');
}

// Extract a shell function body so structural assertions look at the code that
// actually runs, not at a comment that happens to mention the same word.
function functionBody(name) {
  const start = scriptText.indexOf(name + '() {');
  assert.notStrictEqual(start, -1, `${name}() must exist in scripts/backup-db.sh`);
  const end = scriptText.indexOf('\n}\n', start);
  assert.notStrictEqual(end, -1, `${name}() must be closed by a line containing only }`);
  return scriptText.slice(start, end + 3);
}

test('T1 negative control: production evidence dir is refused without ALLOW_PROD=1', (t) => {
  if (!bash) return t.skip('bash not available on this host');
  const dir = tmpdir();
  const log = path.join(dir, 'backup.log');
  const r = run({ DIR: '/opt/backups/db', LOG: posix(log), ALLOW_PROD: '' });

  assert.strictEqual(r.status, 1, 'must exit 1; a 0 here means the guard did not run');
  const out = `${r.stdout}${r.stderr}${fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''}`;
  assert.match(out, /refusing DIR=.*production evidence directory/);
});

test('T5 resolved-path comparison: trailing slash and "/." are not bypasses', (t) => {
  if (!bash) return t.skip('bash not available on this host');
  for (const dir of ['/opt/backups/db/', '/opt/backups/./db', '/opt/backups/db//']) {
    const log = path.join(tmpdir(), 'backup.log');
    const r = run({ DIR: posix(dir), LOG: posix(log), ALLOW_PROD: '' });
    assert.strictEqual(r.status, 1, `DIR=${dir} must be refused`);
    const out = `${r.stdout}${r.stderr}${fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''}`;
    assert.match(out, /refusing DIR=/, `DIR=${dir} must log a refusal`);
  }
});

test('T5b symlink to the evidence dir is refused', (t) => {
  if (!bash) return t.skip('bash not available on this host');
  if (process.platform === 'win32') {
    return t.skip('symlink resolution is verified on Linux; Windows needs privilege and mangles paths');
  }
  const base = tmpdir();
  const prod = path.join(base, 'prod');
  const link = path.join(base, 'link');
  fs.mkdirSync(prod);
  try {
    fs.symlinkSync(prod, link, 'dir');
  } catch (e) {
    return t.skip(`cannot create symlink here: ${e.code}`);
  }
  const log = path.join(base, 'backup.log');
  const r = run({ DIR: posix(link), LOG: posix(log), PROD_EVIDENCE_DIR: posix(prod), ALLOW_PROD: '' });
  assert.strictEqual(r.status, 1, 'symlinked evidence dir must be refused');
  const out = `${r.stdout}${r.stderr}${fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''}`;
  assert.match(out, /refusing DIR=/);
});

test('T2 no over-trigger: an ordinary directory is not refused', (t) => {
  if (!bash) return t.skip('bash not available on this host');
  const dir = tmpdir();
  const log = path.join(dir, 'backup.log');
  // No database here on purpose: the run must reach the "database missing"
  // tripwire, which proves the guard let an ordinary path through.
  const r = run({ DIR: posix(dir), LOG: posix(log), ALLOW_PROD: '' });
  const out = `${r.stdout}${r.stderr}${fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''}`;
  assert.doesNotMatch(out, /refusing DIR=/, 'ordinary dir must not be refused');
  assert.match(out, /database missing/);
});

test('T3 prune_rejected has no delete primitive', () => {
  const body = functionBody('prune_rejected');
  assert.doesNotMatch(body, /(^|\s)-delete(\s|$)/, 'prune_rejected must never delete');
  assert.doesNotMatch(body, /\brm\b/, 'prune_rejected must never call rm');
  assert.doesNotMatch(body, /\bunlink\b/, 'prune_rejected must never call unlink');
  assert.match(body, /retained/, 'prune_rejected must log what it kept');
  assert.match(body, /KEEP_REJECTED/, 'retention must be observable through KEEP_REJECTED');
});

test('T6 snapshot rotation still only prunes fibemate-*.db.gz', () => {
  const m = scriptText.match(/ls -1t "\$DIR"\/fibemate-\*\.db\.gz/);
  assert.ok(m, 'KEEP rotation must keep matching fibemate-*.db.gz only');
  assert.doesNotMatch(scriptText, /fibemate-\*\.db\.gz.*rejected/);
});

test('T4 guard runs before the directory is created', () => {
  const guardCall = scriptText.indexOf('\nguard_dir\n');
  const mkdir = scriptText.indexOf('\nmkdir -p "$DIR"');
  assert.ok(guardCall !== -1, 'guard_dir must be called');
  assert.ok(mkdir !== -1, 'mkdir -p "$DIR" must exist');
  assert.ok(guardCall < mkdir, 'guard must run before the directory is created');
});
