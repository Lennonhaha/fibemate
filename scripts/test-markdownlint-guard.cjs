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
// Nine cases:
//   1. deep nesting is in scope  - docs/a/b/c/page.md must be linted
//   2. a good tree exits 0       - the guard does not fail on clean input
//   3. the workflow calls this   - no `2>/dev/null`, no `|| true` on the step
//   4. characterization          - without `--`, the linter prints Usage
//   5. missing scope path        - a renamed docs/ exits 2, it does not shrink
//   6. linter crash              - exit != 0 with no findings exits 2
//   7. unparseable output        - exit 1 with no findings exits 2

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
  fs.writeFileSync(path.join(dir, 'CONTRIBUTING.md'), '# contributing\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'BUILD.md'), '# build\n', 'utf8');
  fs.writeFileSync(path.join(dir, '.markdownlint.json'), fs.readFileSync(path.join(repo, '.markdownlint.json')));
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

// 5. A missing scope path is a broken checkout, not a smaller scan.
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-guard-noscope-'));
  fs.writeFileSync(path.join(dir, 'README.md'), '# readme\n', 'utf8');
  const r = spawnSync(process.execPath, [runner, '--root', dir], { encoding: 'utf8' });
  if (r.status === 2 && /expected documentation path\(s\) missing/.test(r.stderr)) ok('missing scope path exits 2');
  else bad('missing scope path exits 2', 'status=' + r.status + ' stderr=' + (r.stderr || '').slice(0, 120));
}

// 6 and 7 point the runner at a fake linter, which is the only way to reach the
// failure branches without breaking the real toolchain.
function fakeLinter(name, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-guard-bin-'));
  const shim = path.join(dir, process.platform === 'win32' ? name + '.cmd' : name);
  fs.writeFileSync(shim, body, 'utf8');
  // POSIX needs the exec bit: the runner spawns this path directly, and without
  // it the spawn fails with EACCES, which would read as a linter crash.
  if (process.platform !== 'win32') fs.chmodSync(shim, 0o755);
  return shim;
}

{
  const shim = fakeLinter(
    'fake-crash',
    process.platform === 'win32' ? '@echo off\r\necho boom 1>&2\r\nexit /b 1\r\n' : '#!/bin/sh\necho boom >&2\nexit 1\n',
  );
  const dir = tree('# title\n\nText.\n');
  const r = spawnSync(process.execPath, [runner, '--root', dir], {
    encoding: 'utf8',
    env: { ...process.env, CI_MDLINT_BIN: shim },
  });
  if (r.status === 2 && /produced no findings/.test(r.stderr)) ok('a crashed linter exits 2');
  else bad('a crashed linter exits 2', 'status=' + r.status + ' stderr=' + (r.stderr || '').slice(0, 160));
}

{
  const shim = fakeLinter(
    'fake-format',
    process.platform === 'win32'
      ? '@echo off\r\necho output format changed 1>&2\r\nexit /b 1\r\n'
      : '#!/bin/sh\necho "output format changed" >&2\nexit 1\n',
  );
  const dir = tree('# title\n\nText.\n');
  const r = spawnSync(process.execPath, [runner, '--root', dir], {
    encoding: 'utf8',
    env: { ...process.env, CI_MDLINT_BIN: shim },
  });
  if (r.status === 2 && /produced no findings/.test(r.stderr)) ok('unparseable output exits 2');
  else bad('unparseable output exits 2', 'status=' + r.status + ' stderr=' + (r.stderr || '').slice(0, 160));
}

// 8. The rule config is a precondition, not a nicety: without it MD024 would
// flag every repeated section name and the only fix would be renaming headings.
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-guard-nocfg-'));
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), '# readme\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'CONTRIBUTING.md'), '# contributing\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'BUILD.md'), '# build\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'docs', 'page.md'), '# page\n', 'utf8');
  const r = spawnSync(process.execPath, [runner, '--root', dir], { encoding: 'utf8' });
  if (r.status === 2 && /markdownlint\.json missing/.test(r.stderr)) ok('missing rule config exits 2');
  else bad('missing rule config exits 2', 'status=' + r.status + ' stderr=' + (r.stderr || '').slice(0, 160));
}

// 9. Prove the config still has teeth: it only forgives repeats that sit under
// different parents. The same heading twice under one parent must stay an error.
{
  const cfg = fs.readFileSync(path.join(repo, '.markdownlint.json'));
  const build = (body) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-guard-md024-'));
    const deep = path.join(dir, 'docs');
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(path.join(dir, 'README.md'), '# readme\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'CONTRIBUTING.md'), '# contributing\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'BUILD.md'), '# build\n', 'utf8');
    fs.writeFileSync(path.join(dir, '.markdownlint.json'), cfg);
    fs.writeFileSync(path.join(deep, 'page.md'), body, 'utf8');
    return dir;
  };
  const okDir = build('## Parent one\n\n### Decision\n\ntext\n\n## Parent two\n\n### Decision\n\ntext\n');
  const r1 = spawnSync(process.execPath, [runner, '--root', okDir, '--enforce'], { encoding: 'utf8' });
  if (r1.status === 0) ok('repeats under different parents are allowed');
  else bad('repeats under different parents are allowed', 'status=' + r1.status + ' out=' + (r1.stdout || '').split('\n')[0]);

  const badDir = build('## Parent one\n\n### Decision\n\ntext\n\n### Decision\n\ntext\n');
  const r2 = spawnSync(process.execPath, [runner, '--root', badDir, '--enforce'], { encoding: 'utf8' });
  const out2 = `${r2.stdout || ''}${r2.stderr || ''}`;
  if (r2.status === 1 && /MD024/.test(out2)) ok('repeats under the same parent still fail');
  else bad('repeats under the same parent still fail', 'status=' + r2.status + ' out=' + out2.split('\n')[0]);
}

console.log(failed === 0 ? '\nmarkdownlint guard: 9/9 pass' : `\nmarkdownlint guard: ${failed} failure(s)`);
process.exit(failed === 0 ? 0 : 1);
