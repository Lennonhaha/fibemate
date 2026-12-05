#!/usr/bin/env node
'use strict';
// SPDX-License-Identifier: Apache-2.0
//
// Zero-coverage guards: a scan that cannot see its input must fail loudly.
//
// Found on 2026-12-05 by deleting docs/, www/ and evidence/ from a throwaway
// worktree and running the gates: check-bom and check-encoding still printed
// "OK" over 917 files while 1,550 tracked files were gone, and check-claims
// shrank its scope to README.md and passed. All three exited 0.
//
// Each case below builds a tiny git repo, removes part of the input, and
// asserts the gate exits 2 naming what is missing. The clean-tree case is the
// control: the guard must not fire on healthy input.

const { spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.resolve(__dirname, '..');
const scripts = ['check-bom.cjs', 'check-encoding.cjs', 'check-claims.cjs'];

let failed = 0;
const ok = (n) => console.log('PASS ' + n);
const bad = (n, d) => { failed += 1; console.log('FAIL ' + n + (d ? ' :: ' + d : '')); };

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zero-scope-'));
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'www', 'sub'), { recursive: true });
  for (const s of scripts) fs.copyFileSync(path.join(repo, 'scripts', s), path.join(dir, 'scripts', s));
  fs.writeFileSync(path.join(dir, 'README.md'), '# readme\n\nPlain text, nothing to flag.\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'docs', 'a.md'), '# doc a\n\nPlain text.\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'www', 'index.html'), '<!doctype html><p>plain</p>\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'www', 'sub', 'b.md'), '# b\n\nPlain text.\n', 'utf8');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['add', '-A'], { cwd: dir });
  return dir;
}

const run = (dir, script, args = []) => spawnSync(process.execPath, [path.join('scripts', script), ...args], { cwd: dir, encoding: 'utf8', timeout: 120000, maxBuffer: 1 << 26 });
const outOf = (r) => `${r.stdout || ''}${r.stderr || ''}`;

// control: healthy tree passes
{
  const dir = fixture();
  const problems = [];
  for (const s of scripts) {
    const r = run(dir, s);
    if (r.status !== 0) problems.push(`${s} exit=${r.status} ${outOf(r).trim().split('\n')[0]}`);
  }
  if (problems.length === 0) ok('control: clean fixture exits 0 for all three gates');
  else bad('control: clean fixture exits 0 for all three gates', problems.join(' / '));
  fs.rmSync(dir, { recursive: true, force: true });
}

// 1 + 2: a tracked file removed from the working tree
{
  const dir = fixture();
  fs.rmSync(path.join(dir, 'docs', 'a.md'));
  for (const [s, label] of [['check-bom.cjs', 'check-bom'], ['check-encoding.cjs', 'check-encoding']]) {
    const r = run(dir, s);
    const out = outOf(r);
    if (r.status === 2 && /docs\/a\.md/.test(out)) ok(`${label}: missing tracked file -> exit 2 naming docs/a.md`);
    else bad(`${label}: missing tracked file -> exit 2 naming docs/a.md`, `exit=${r.status} ${out.trim().split('\n')[0]}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

// 3: a scope root that is gone
{
  const dir = fixture();
  fs.rmSync(path.join(dir, 'www'), { recursive: true, force: true });
  const r = run(dir, 'check-claims.cjs');
  const out = outOf(r);
  if (r.status === 2 && /www/.test(out)) ok('check-claims: missing www/ -> exit 2 naming it');
  else bad('check-claims: missing www/ -> exit 2 naming it', `exit=${r.status} ${out.trim().split('\n')[0]}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

// 4: explicit file arguments still work (the guard must not break the normal path)
{
  const dir = fixture();
  const r = run(dir, 'check-bom.cjs', ['README.md']);
  if (r.status === 0) ok('check-bom with explicit paths still exits 0');
  else bad('check-bom with explicit paths still exits 0', `exit=${r.status} ${outOf(r).trim().split('\n')[0]}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
