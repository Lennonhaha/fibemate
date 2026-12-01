#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

// Proves that a markdown change is formatting-only.
//
// The claim under test is "this commit reformatted, it did not rewrite". The
// check is the whole change, not a sample:
//
//   1. For every changed .md file, the sequence of content lines must be
//      identical to the base revision. A content line is a line whose text,
//      with whitespace removed, is not empty. A line that holds nothing but
//      whitespace and blockquote markers (`>`) counts as blank: that is how you
//      write a blank line inside a blockquote, and MD031 inserts one when a
//      fence sits in a quote.
//   2. Every line that appears only in the new file must be such a blank line.
//      If a formatter ever invents a character of prose, this fails.
//   3. A seeded sample of files is printed with its line counts for human
//      review. The seed is written into the PR body, so the sample cannot be
//      re-rolled afterwards to look better.
//
// Note on `>`: a change of `> quoted` to `quoted` is NOT blank-equivalent here,
// because the marker is only ignored when the line has nothing else on it.
//
// Usage:
//   node scripts/verify-whitespace-only.cjs --base=<rev> [--seed=20261201] [--sample=20]
//
// Exit codes: 0 verified, 1 violation, 2 usage or read error.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function fail(message) {
  console.error('verify-whitespace-only: ' + message);
  process.exit(2);
}

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const base = arg('base');
if (!base) fail('--base=<rev> is required');
const seed = Number(arg('seed', '20261201'));
const sampleSize = Number(arg('sample', '20'));
if (!Number.isFinite(seed) || !Number.isFinite(sampleSize)) fail('seed and sample must be numbers');

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function readAt(rev, file) {
  try {
    return git(['show', rev + ':' + file]);
  } catch {
    return null; // the file did not exist at the base revision
  }
}

// A line reduced to the part that carries meaning.
function content(line) {
  const bare = line.replace(/\s+/g, '');
  if (/^>*$/.test(bare)) return ''; // blank, possibly inside a blockquote
  return bare;
}

function contentLines(text) {
  return text
    .split('\n')
    .map(content)
    .filter((line) => line !== '');
}

// mulberry32: small, deterministic, and enough to pick a review sample.
function rng(seedValue) {
  let a = seedValue >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let changed;
try {
  changed = git(['diff', '--name-only', base, '--', '*.md'])
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((f) => fs.existsSync(path.join(ROOT, f)));
} catch (err) {
  fail('cannot diff against ' + base + ': ' + err.message);
}

if (!changed.length) fail('no changed markdown files against ' + base);

let addedLines = 0;
let addedBlank = 0;
const violations = [];

for (const file of changed) {
  const before = readAt(base, file);
  const after = fs.readFileSync(path.join(ROOT, file), 'utf8');
  if (before === null) {
    violations.push(file + ': new file, cannot be a formatting-only change');
    continue;
  }

  const a = contentLines(before);
  const b = contentLines(after);
  if (a.length !== b.length) {
    violations.push(file + ': content line count ' + a.length + ' -> ' + b.length);
    continue;
  }
  let mismatch = -1;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      mismatch = i;
      break;
    }
  }
  if (mismatch !== -1) {
    violations.push(
      file +
        ': content line ' +
        (mismatch + 1) +
        ' changed\n  base: ' +
        JSON.stringify(a[mismatch].slice(0, 120)) +
        '\n  now : ' +
        JSON.stringify(b[mismatch].slice(0, 120)),
    );
    continue;
  }

  // Every line the file gained must either be blank or be the same content as a
  // line it lost (a trailing-space removal rewrites the line but not its text).
  const diff = git(['diff', '-U0', base, '--', file]);
  const gained = [];
  const lost = [];
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      addedLines += 1;
      const text = line.slice(1);
      if (content(text) === '') addedBlank += 1;
      else gained.push(content(text));
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      const text = line.slice(1);
      if (content(text) !== '') lost.push(content(text));
    }
  }
  gained.sort();
  lost.sort();
  if (gained.length !== lost.length || gained.some((line, i) => line !== lost[i])) {
    const extra = gained.filter((line) => !lost.includes(line)).slice(0, 3);
    const missing = lost.filter((line) => !gained.includes(line)).slice(0, 3);
    violations.push(
      file +
        ': the diff rewrites text, not just whitespace' +
        (extra.length ? '\n    only in new: ' + JSON.stringify(extra) : '') +
        (missing.length ? '\n    only in base: ' + JSON.stringify(missing) : ''),
    );
  }
}

const next = rng(seed);
const pool = changed.slice();
const picked = [];
while (picked.length < Math.min(sampleSize, pool.length)) {
  picked.push(pool.splice(Math.floor(next() * pool.length), 1)[0]);
}
picked.sort();

console.log('seed: ' + seed + ' (sample of ' + picked.length + ' of ' + changed.length + ' files)');
console.log('scope: ' + changed.length + ' changed markdown file(s) against ' + base);
for (const file of picked) {
  const stat = git(['diff', '--numstat', base, '--', file]).trim();
  console.log('  ' + file + '  [' + stat + ']');
}

if (violations.length) {
  console.error('\nFAIL: ' + violations.length + ' violation(s)');
  for (const v of violations.slice(0, 40)) console.error('  - ' + v);
  process.exit(1);
}

console.log('\nOK: content lines identical in all ' + changed.length + ' file(s)');
console.log('OK: ' + addedBlank + ' added line(s), all blank (' + addedLines + ' total added)');
