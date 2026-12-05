#!/usr/bin/env node
'use strict';
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE contributors
//
// Make sure add-token.cjs can go red, and that it names the artifact it left
// behind. A verifier that only ever prints "consistent" is indistinguishable
// from `true`.
//
// The scenario is the one that actually happens: one token file is added, and
// nothing else is touched. The expected outcome is exit 1 with docs/metrics.json,
// docs/tsa/timestamp-manifest.json and the new path named in the output.
//
// The injection runs in a detached worktree so the real checkout is never
// mutated; the positive control (untouched worktree must exit 0) runs first,
// because a check that is red everywhere proves nothing about this change.
//
//   node scripts/test-add-token.cjs        # exit 0 all cases pass, 1 otherwise
//
// Skips with exit 0 when `git worktree` is unavailable, so a tarball checkout
// does not fail CI for a missing capability it never had.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.resolve(__dirname, '..');
let failures = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
  if (!ok) failures += 1;
};

const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 26 });
const probe = git(['rev-parse', '--is-inside-work-tree'], repo);
if (probe.status !== 0) {
  console.log('SKIP  not a git checkout; nothing to build a worktree from');
  process.exit(0);
}

const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'add-token-wt-'));
fs.rmdirSync(wt);
const added = git(['worktree', 'add', '--detach', wt, 'HEAD'], repo);
if (added.status !== 0) {
  console.log('SKIP  git worktree unavailable: ' + (added.stderr || '').trim().slice(0, 200));
  process.exit(0);
}

const run = (args) => spawnSync(process.execPath, ['scripts/add-token.cjs', ...args], { cwd: wt, encoding: 'utf8' });

try {
  // add-token.cjs may still be uncommitted while this test is being written; the
  // worktree is built from HEAD, so make sure the script under test is present.
  const toolInWt = path.join(wt, 'scripts', 'add-token.cjs');
  if (!fs.existsSync(toolInWt)) fs.copyFileSync(path.join(__dirname, 'add-token.cjs'), toolInWt);

  // 1. positive control: the tree as committed must be consistent
  const control = run(['--verify']);
  check('untouched worktree is consistent (exit 0)', control.status === 0, `exit=${control.status} ${(control.stdout || '').trim().split('\n')[0]}`);

  // 2. inject one token, refresh nothing
  const source = path.join(wt, 'docs', 'tsa', '2026-12-05-integrity-manifest', 'lg-118-integrity-manifest.tsr');
  const injectedRel = 'docs/tsa/lg-999-test-add-token.tsr';
  fs.copyFileSync(source, path.join(wt, injectedRel));
  const staged = git(['add', '-f', injectedRel], wt);
  check('injected token is staged', staged.status === 0, injectedRel);

  // 3. the verifier must refuse and name each stale registry
  const neg = run(['--verify']);
  const out = `${neg.stdout || ''}${neg.stderr || ''}`;
  check('stale tree exits non-zero', neg.status === 1, `exit=${neg.status}`);
  check('names docs/metrics.json', out.includes('STALE: docs/metrics.json'));
  check('names docs/tsa/timestamp-manifest.json', out.includes('STALE: docs/tsa/timestamp-manifest.json'));
  check('names the injected path as the missing row', out.includes(injectedRel));
  check('names the issuers table', out.includes('STALE: www/docs/TIMESTAMP-ISSUERS.md'));

  // 4. --write repairs the mechanical registries but must not rewrite prose,
  //    so it exits 1 while prose remains and says which files.
  const repair = run(['--write']);
  const repairOut = `${repair.stdout || ''}${repair.stderr || ''}`;
  const after = run(['--verify']);
  const afterOut = `${after.stdout || ''}${after.stderr || ''}`;
  check('--write repairs registries and still exits 1 for prose',
    repair.status === 1 && /STALE: (README\.md|PRINCIPLES\.md)/.test(repairOut) && !repairOut.includes('STALE: docs/metrics.json'),
    `exit=${repair.status}`);
  check('after --write, registries are no longer stale',
    !afterOut.includes('STALE: docs/metrics.json') &&
      !afterOut.includes('STALE: docs/tsa/timestamp-manifest.json') &&
      !afterOut.includes('STALE: www/docs/TIMESTAMP-ISSUERS.md'));
  check('after --write, prose is still reported (not silently rewritten)',
    after.status === 1 && /STALE: (README\.md|PRINCIPLES\.md)/.test(afterOut));
} finally {
  git(['worktree', 'remove', '--force', wt], repo);
  try { fs.rmSync(wt, { recursive: true, force: true }); } catch { /* worktree remove took it */ }
}

console.log(failures === 0 ? '\ntest-add-token: all cases passed' : `\ntest-add-token: ${failures} case(s) failed`);
process.exit(failures === 0 ? 0 : 1);
