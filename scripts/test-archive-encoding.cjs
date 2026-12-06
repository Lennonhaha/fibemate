// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
//
// The encoding gate has to be run on the tree the deployer reads.
//
// scripts/check-encoding.cjs skips git mode 120000 when it enumerates with
// `git ls-files -s` (a symlink has no bytes of its own), but the deploy passes
// explicit paths taken from `git ls-tree -r --name-only`, and that branch calls
// existsSync() -- which follows the link. A tracked symlink with an absolute
// target therefore passes CI and fails only after `git archive | tar -x`
// produces a dangling link on the host (deploy runs 47630492213 and
// 47632693958, 2026-12-06).
//
// This test builds that exact shape from scratch: a temporary repository, a
// symlink, a git archive, an extraction, then the real checker against the
// extracted tree. The negative case must fail and must name the file; the
// positive case (relative link to a file inside the tree) must pass, so a gate
// that is simply always red cannot satisfy this test.
//
// POSIX-only for the fixture: creating symlinks on Windows needs privileges and
// a git configuration, so the CI job that runs this is the Linux one. The test
// says SKIP out loud rather than passing quietly.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CHECKER = path.join(ROOT, 'scripts', 'check-encoding.cjs');

let failures = 0;
function ok(msg) { console.log('PASS: ' + msg); }
function bad(msg) { console.error('FAIL: ' + msg); failures++; }

// ── static invariant: every tracked symlink must resolve inside its own tree
// Absolute targets are the failure mode that reached production; a relative
// target that leaves the repository is the same defect with better manners.
function staticInvariant() {
  let listing;
  try {
    listing = execFileSync('git', ['ls-tree', '-r', '-z', 'HEAD'], {
      cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    console.log('NOTE: static invariant skipped (not a git checkout)');
    return;
  }
  const entries = [];
  for (const rec of listing.split('\0')) {
    const tab = rec.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, sha] = rec.slice(0, tab).split(' ');
    entries.push({ mode, type, sha, p: rec.slice(tab + 1) });
  }
  const paths = new Set(entries.map((e) => e.p));
  // `git ls-tree -r` lists blobs only, so a symlink that points at a directory
  // (www/www-docs -> ../docs) has a target that is never a key in `paths`.
  // Treat a target as present when any tracked path sits beneath it; otherwise
  // this check reports a perfectly good link as dangling -- which it did on its
  // first CI run.
  const dirs = new Set();
  for (const p of paths) {
    let d = path.posix.dirname(p);
    while (d !== '.' && d !== '/') { dirs.add(d); d = path.posix.dirname(d); }
  }
  const present = (p) => paths.has(p) || dirs.has(p);
  const links = entries.filter((e) => e.mode === '120000');
  if (links.length === 0) {
    console.log('NOTE: no tracked symlinks in HEAD; the fixture below is the proof');
    return;
  }
  for (const l of links) {
    const target = execFileSync('git', ['cat-file', 'blob', l.sha], { cwd: ROOT, encoding: 'utf8' })
      .replace(/\n$/, '');
    if (target.startsWith('/') || /^[A-Za-z]:[\\/]/.test(target)) {
      bad(`${l.p} -> ${target}: absolute symlink target cannot survive git archive`);
      continue;
    }
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(l.p), target));
    if (resolved.startsWith('..')) {
      bad(`${l.p} -> ${target}: target escapes the repository`);
    } else if (!present(resolved)) {
      bad(`${l.p} -> ${target}: target ${resolved} is not in the tree, so the archive will dangle`);
    } else {
      ok(`${l.p} -> ${target} resolves inside the tree`);
    }
  }
}

function makeFixture(name, linkTarget) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fm-${name}-`));
  const repo = path.join(dir, 'repo');
  const extract = path.join(dir, 'extract');
  fs.mkdirSync(repo);
  fs.mkdirSync(extract);
  const git = (args) => execFileSync('git', [
    '-c', 'user.name=archive fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', ...args,
  ], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(['init', '-q']);
  fs.writeFileSync(path.join(repo, 'data.txt'), 'plain ascii\n');
  fs.mkdirSync(path.join(repo, 'sub'));
  fs.writeFileSync(path.join(repo, 'sub', 'keep.txt'), 'nested\n');
  fs.symlinkSync(linkTarget, path.join(repo, 'link.txt'));
  // A link to a directory is the case that made the first version of the static
  // check cry wolf: git ls-tree -r has no entry for a directory.
  fs.symlinkSync('sub', path.join(repo, 'dirlink'));
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'fixture']);
  const tar = path.join(dir, 'tree.tar');
  fs.writeFileSync(tar, execFileSync('git', ['archive', '--format=tar', 'HEAD'], { cwd: repo, maxBuffer: 64 * 1024 * 1024 }));
  execFileSync('tar', ['-xf', tar, '-C', extract]);
  const list = execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: repo, encoding: 'utf8' })
    .split('\n').filter(Boolean);
  return { dir, extract, list };
}

function runChecker(extract, list) {
  const r = spawnSync(process.execPath, [CHECKER, ...list], { cwd: extract, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function main() {
  if (process.platform === 'win32') {
    console.log('SKIP: symlink fixture needs POSIX (run this on the Linux job)');
    return;
  }
  if (!fs.existsSync(CHECKER)) {
    bad('checker not found at ' + CHECKER);
    return;
  }

  staticInvariant();

  // Negative: absolute target, dangling after extraction. The deploy's exact shape.
  const neg = makeFixture('neg', '/definitely/not/here/data.txt');
  try {
    const r = runChecker(neg.extract, neg.list);
    // check-encoding separates "corrupt" (1) from "could not read the input" (2).
    // A dangling tracked link is the second kind, and the deployer aborts on it
    // for that reason: it refused to report "no corruption" over a file it never
    // opened (exit 2, "tracked file(s) are missing").
    if (r.status !== 2) {
      bad(`dangling symlink should fail with exit 2 (missing input), got ${r.status}: ${r.stderr.trim().slice(0, 200)}`);
    } else if (!r.stderr.includes('link.txt')) {
      bad('failure did not name link.txt: ' + r.stderr.trim().slice(0, 200));
    } else if (!/missing/i.test(r.stderr)) {
      bad('failure did not say the file was missing: ' + r.stderr.trim().slice(0, 200));
    } else {
      ok('dangling symlink after git archive is rejected and named');
    }
  } finally {
    fs.rmSync(neg.dir, { recursive: true, force: true });
  }

  // Positive control: relative target inside the tree must stay green, otherwise
  // the test is satisfied by a checker that always fails.
  const pos = makeFixture('pos', 'data.txt');
  try {
    const r = runChecker(pos.extract, pos.list);
    if (r.status !== 0) bad(`relative symlink should pass, got ${r.status}: ${r.stderr.trim().slice(0, 200)}`);
    else ok('relative symlink resolves in the extracted tree');
  } finally {
    fs.rmSync(pos.dir, { recursive: true, force: true });
  }

  if (failures > 0) {
    console.error(`\narchive-encoding: ${failures} failure(s)`);
    process.exit(1);
  }
  console.log('\narchive-encoding: OK');
}

main();
