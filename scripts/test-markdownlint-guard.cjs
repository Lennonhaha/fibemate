#!/usr/bin/env node
'use strict';
// SPDX-License-Identifier: Apache-2.0
//
// Guards the markdown gate against going back to being a no-op.
//
// A gate that runs and checks nothing is worse than no gate: it reports pass.
// The specific trap here is that `--disable` is variadic, so without a `--`
// terminator the file list is consumed as rule names, the linter prints its
// usage text, and `|| true` keeps the step green.
//
// Four cases:
//   1. deep nesting is in scope  - docs/a/b/c/page.md must be linted
//   2. a good tree exits 0       - the guard does not fail on clean input
//   3. the workflow calls this   - no `2>/dev/null`, no `|| true` on the step
//   4. characterization          - without `--`, the linter prints Usage

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.resolve(__dirname, '..');
const runner = path.join(repo, 'scripts', 'ci-markdownlint.cjs');
let failed = 0;

const ok = (name) => console.log('PASS ' + name);
const bad = (name, detail) => {
  failed += 1;
  console.log('FAIL ' + name + (detail ? ' :: ' + detail : ''));
};

function tree(contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-guard-'));
  const deep = path.join(dir, 'docs', 'a', 'b', 'c');
  fs.mkdirSync(deep, { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), '# readme\n\nPlain paragraph.\n', 'utf8');
  fs.writeFileSync(path.join(deep, 'page.md'), contents, 'utf8');
  return dir;
}

// 1 + 2: the same tree, once with a fence that has no language, once with one.
{
  const dirty = tree('## heading\n\n```\ncode\n```\n');
  const r = spawnSync(process.execPath, [runner, '--root', dirty, '--enforce'], {
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.status === 1 && /MD040/.test(out) && /docs\/a\/b\/c\/page\.md/.test(out)) ok('deep file is linted, enforce exits 1');
  else bad('deep file is linted, enforce exits 1', `status=${r.status} out=${out.split('\n')[0]}`);

  const clean = tree('## heading\n\n```bash\ncode\n```\n');
  const r2 = spawnSync(process.execPath, [runner, '--root', clean, '--enforce'], {
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  });
  if (r2.status === 0) ok('clean tree exits 0 in enforce mode');
  else bad('clean tree exits 0 in enforce mode', `status=${r2.status}`);
}

// 3: the workflow must call the runner and must not hide its exit code.
{
  const wf = path.join(repo, '.github', 'workflows', 'ci.yml');
  const text = fs.readFileSync(wf, 'utf8');
  const lines = text.split(/\r?\n/);
  const i = lines.findIndex((l) => l.includes('markdownlint'));
  let block = '';
  if (i >= 0) {
    const end = lines.findIndex((l, k) => k > i && /^      - name:/.test(l));
    block = lines.slice(i, end === -1 ? undefined : end).join('\n');
  }
  const problems = [];
  if (!/ci-markdownlint\.cjs/.test(block)) problems.push('step does not call ci-markdownlint.cjs');
  if (/2>\/dev\/null/.test(block)) problems.push('step discards stderr');
  if (/\|\|\s*true/.test(block)) problems.push('step masks the exit code with || true');
  if (problems.length === 0) ok('workflow step calls the runner without masking it');
  else bad('workflow step calls the runner without masking it', problems.join('; '));
}

// 4: characterization - keep the failure mode visible to the next reader.
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-noop-'));
  const f = path.join(dir, 'page.md');
  fs.writeFileSync(f, '```\ncode\n```\n', 'utf8');
  const r = spawnSync('npx', ['--yes', 'markdownlint-cli@0.40.0', '--disable', 'MD013', 'MD033', 'MD041', 'MD046', f], {
    encoding: 'utf8',
    maxBuffer: 1 << 26,
    shell: process.platform === 'win32',
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  if (/^Usage: markdownlint/m.test(out)) ok('without the -- terminator the linter prints usage (documented trap)');
  else bad('without the -- terminator the linter prints usage (documented trap)', out.split('\n')[0] || 'no output');
}

console.log(failed === 0 ? '\nmarkdownlint guard: 4/4 pass' : `\nmarkdownlint guard: ${failed} failure(s)`);
process.exit(failed === 0 ? 0 : 1);
