#!/usr/bin/env node
'use strict';
// SPDX-License-Identifier: Apache-2.0
//
// Runs markdownlint over the documentation scope and reports what it found.
//
// Two modes:
//   default      print findings, exit 0 (observation mode while historical
//                warnings are being worked off)
//   --enforce    exit 1 if there is at least one finding (hard gate)
//
// It also refuses to be a no-op: if the linter prints its usage text instead of
// findings, this exits 2. That failure mode is real - `--disable A B C` swallows
// every following argument as a rule name, so a missing `--` terminator turns the
// file list into nothing, the linter prints "Usage:", and the step still goes
// green because the exit code is masked.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};

const root = path.resolve(value('--root', path.join(__dirname, '..')));
const enforce = flag('--enforce');
const jsonOut = value('--json', '');
const verbose = flag('--verbose');

// All four paths are expected. Filtering missing ones out silently shrank the
// scan: a rename of docs/ or a missing README would have made the gate check
// less without saying so.
const EXPECTED_SCOPE = ['README.md', 'CONTRIBUTING.md', 'BUILD.md', 'docs'];
const missing = EXPECTED_SCOPE.filter((p) => !fs.existsSync(path.join(root, p)));
if (missing.length) {
  console.error('ci-markdownlint: expected documentation path(s) missing under ' + root + ': ' + missing.join(', '));
  process.exit(2);
}
const scope = EXPECTED_SCOPE.map((p) => path.join(root, p));

// Count the markdown files the scope actually reaches. The linter reports only
// files that have findings, so its summary line used to read "0 file(s)" on a
// perfectly linted tree -- which a reader, and once this author, took to mean
// "nothing was linted". The denominator has to come from the tree, not from the
// list of offenders.
function countMarkdown(p) {
  const st = fs.statSync(p);
  if (st.isFile()) return /\.md$/i.test(p) ? 1 : 0;
  let n = 0;
  for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.git')) continue;
    n += countMarkdown(path.join(p, entry.name));
  }
  return n;
}
const lintedFiles = scope.reduce((n, p) => n + countMarkdown(p), 0);
// No empty-scope exit here: three of the four scope paths are .md files whose
// absence already exits 2 above, so a zero count is unreachable. A guard that
// cannot fire is decoration, not a guard.

// The rule config is not optional: without it, MD024 would flag every repeated
// section name ("Decision" under two different parents) and the fix would be to
// rename headings, which is a content change. Keep the config, and fail loudly
// if it disappears rather than silently linting with different rules.
const configPath = path.join(root, '.markdownlint.json');
if (!fs.existsSync(configPath)) {
  console.error('ci-markdownlint: .markdownlint.json missing under ' + root + '; refusing to lint with implicit rules');
  process.exit(2);
}

// CI_MDLINT_BIN exists so the guard test can point this at a fake linter and
// prove the failure paths below actually fire. Unset in CI, which uses npx.
const bin = process.env.CI_MDLINT_BIN || '';
const args = [
  ...(bin ? [] : ['--yes', 'markdownlint-cli@0.40.0']),
  '--config',
  configPath,
  '--disable',
  'MD013',
  'MD033',
  'MD041',
  'MD046',
  '--',
  ...scope,
];

const r = spawnSync(bin || 'npx', args, {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 1 << 28,
  shell: process.platform === 'win32',
});
const out = `${r.stdout || ''}${r.stderr || ''}`;

if (/^Usage: markdownlint/m.test(out)) {
  console.error('ci-markdownlint: the linter received no files (usage text printed).');
  console.error('ci-markdownlint: check that the rule list is terminated by `--`.');
  process.exit(2);
}
if (r.error) {
  console.error('ci-markdownlint: could not run the linter: ' + r.error.message);
  process.exit(2);
}

const findings = [];
for (const line of out.split(/\r?\n/)) {
  const m = line.match(/^(.+?):(\d+)(?::\d+)? (MD\d{3})\/([^\s]+)/);
  if (!m) continue;
  const abs = path.isAbsolute(m[1]) ? m[1] : path.join(root, m[1]);
  findings.push({
    file: path.relative(root, abs).replace(/\\/g, '/'),
    line: Number(m[2]),
    rule: m[3],
    name: m[4],
    text: line.trim(),
  });
}

// A linter that fails without printing a single parseable finding is not a
// clean tree: it is a crashed linter, a broken npx cache, or an output format
// change. All three used to look like "0 findings, exit 0".
if (findings.length === 0 && r.status !== 0) {
  console.error('ci-markdownlint: the linter exited ' + r.status + ' but produced no findings; that is a broken run, not a clean tree');
  console.error(out.trim().slice(0, 1000));
  process.exit(2);
}

const byRule = new Map();
const byFile = new Map();
for (const f of findings) {
  byRule.set(f.rule, (byRule.get(f.rule) || 0) + 1);
  byFile.set(f.file, (byFile.get(f.file) || 0) + 1);
}

console.log(`markdownlint: ${findings.length} finding(s) in ${byFile.size} file(s) with findings; ${lintedFiles} markdown file(s) linted across ${scope.length} scope path(s)`);
if (findings.length) {
  const rules = [...byRule].sort((a, b) => b[1] - a[1]).slice(0, 12);
  console.log('  by rule: ' + rules.map(([k, n]) => `${k}(${n})`).join(' '));
  const files = [...byFile].sort((a, b) => b[1] - a[1]).slice(0, 12);
  console.log('  by file: ' + files.map(([k, n]) => `${k}(${n})`).join(' '));
}
if (verbose) {
  for (const f of findings) console.log('  ' + f.text);
}

if (jsonOut) {
  const payload = {
    tool: 'markdownlint-cli@0.40.0',
    root,
    scope,
    total: findings.length,
    files: byFile.size,
    byRule: Object.fromEntries(byRule),
    findings,
  };
  fs.writeFileSync(jsonOut, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log('  report: ' + jsonOut);
}

if (enforce && findings.length) {
  console.error(`ci-markdownlint: ${findings.length} finding(s); the gate is in enforce mode.`);
  process.exit(1);
}
process.exit(0);
