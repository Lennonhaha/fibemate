#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// check-sca-claims.cjs - keep retired side-channel sentences out of the repo.
//
// Why: between July and December 2026 five documents described the side-channel
// boundary, and two of them ended up contradicting the evidence (issue #332 was
// the same failure for constant-time claims). docs/research/sca-claims.md is now
// the only place a retired sentence may appear, and only as a correction.
//
// The phrase list lives in scripts/sca-claims-retired.json, not here, because a
// checker that contains the strings it looks for flags itself. Two paths are
// excluded from the scan and no others: the registry, and that data file. Both
// are excluded by exact path, so a retired sentence pasted into any other file
// is still caught.
//
// Scope note: per-component statements that are still true are deliberately not
// matched. SM4 genuinely is "not evaluated for DPA/CPA" and that line must stay
// in docs/SIDE-CHANNEL-RISK.md. This check is about project-level claims, not
// per-component statuses.
//
// Exit codes: 0 clean, 1 a retired sentence appears outside the registry,
//             2 self-test failed.

'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const REGISTRY = 'docs/research/sca-claims.md';
const PHRASE_FILE = 'scripts/sca-claims-retired.json';
const EXCLUDE = new Set([REGISTRY, PHRASE_FILE]);
const EXT = new Set(['.md', '.html', '.js', '.cjs', '.mjs', '.py', '.txt', '.yml', '.yaml']);

function loadPhrases() {
  const data = JSON.parse(fs.readFileSync(path.resolve(ROOT, PHRASE_FILE), 'utf8'));
  if (!Array.isArray(data.phrases) || data.phrases.length === 0) {
    throw new Error(PHRASE_FILE + ': phrases must be a non-empty array');
  }
  return data.phrases.filter((p) => typeof p === 'string' && p.trim().length > 0);
}

const PHRASES = loadPhrases();

function trackedFiles() {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'buffer' });
  return out.toString('utf8').split('\0').filter(Boolean);
}

function scan(paths, root, phrases) {
  const hits = [];
  for (const rel of paths) {
    const relPosix = rel.split(path.sep).join('/');
    if (EXCLUDE.has(relPosix)) continue;
    if (!EXT.has(path.extname(rel).toLowerCase())) continue;
    const abs = path.resolve(root, rel);
    let buf;
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
      buf = fs.readFileSync(abs);
    } catch {
      continue;
    }
    const text = buf.toString('utf8');
    const lower = text.toLowerCase();
    const lines = text.split('\n');
    for (const phrase of phrases) {
      const needle = phrase.toLowerCase();
      let at = lower.indexOf(needle);
      while (at !== -1) {
        const line = lower.slice(0, at).split('\n').length;
        hits.push({ file: relPosix, line, phrase, text: (lines[line - 1] || '').trim().slice(0, 120) });
        at = lower.indexOf(needle, at + needle.length);
      }
    }
  }
  return hits;
}

function selfTest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sca-claims-'));
  const bad = path.join(dir, 'bad.md');
  const good = path.join(dir, 'good.md');
  // Built from the loaded list so that this file contains no retired literal.
  fs.writeFileSync(bad, '# note\n\nThe gate does not ' + PHRASES[0] + ' analysis.\n');
  fs.writeFileSync(good, '# note\n\nScope and limits: see ' + REGISTRY + '.\n');
  const r1 = scan([path.relative(ROOT, bad)], ROOT, PHRASES);
  const r2 = scan([path.relative(ROOT, good)], ROOT, PHRASES);
  const ok = r1.length === 1 && r2.length === 0;
  console.log(`SELF-TEST: flagged=${r1.length} clean=${r2.length} -> ${ok ? 'OK' : 'FAILED'}`);
  return ok ? 0 : 2;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--self-test')) {
    process.exitCode = selfTest();
    return;
  }
  const files = trackedFiles();
  const hits = scan(files, ROOT, PHRASES);
  if (hits.length === 0) {
    console.log(
      `sca-claims: clean (${files.length} tracked files scanned, ` +
        `${PHRASES.length} retired phrases, ${EXCLUDE.size} excluded paths)`
    );
    return;
  }
  for (const h of hits) {
    console.log(`${h.file}:${h.line}: retired sentence "${h.phrase}"`);
    console.log(`    ${h.text}`);
  }
  console.log(`\nsca-claims: ${hits.length} hit(s). Move the claim into ${REGISTRY} as a correction,`);
  console.log('or reword it so it is not a project-level claim.');
  process.exitCode = 1;
}

main();
