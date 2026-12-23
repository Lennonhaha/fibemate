#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE contributors
//
// Keep the public TSR numbers equal to the canonical counter.
//
// Why this exists: the site quoted 372 files / 261 "unique tokens" / 111 copies
// for two weeks after the tree said otherwise, and the README quoted 261 tokens
// that were really basenames. Each number was typed by hand, at a different time,
// from a different definition. scripts/count-tsr.cjs fixed the vocabulary; this
// gate stops the copy from drifting away from it again.
//
// What it checks (public copy only):
//   "<N> 份 ... .tsr"      -> files
//   "<N> 个不同 basename"   -> basenames
//   "<N> 个 lg-NNN 令牌"    -> lgNNNTokens (strict; aliases are not lg-NNN)
//   Backticks around lg-NNN are optional: README wrote "95 个 `lg-NNN` 令牌",
//   and the rule that required bare lg-NNN never saw it.
//   "<N> 份为逐字节副本"     -> duplicates
//   "<N> 个不带 lg 编号"     -> untokened
//   "<N> timestamped evidence files" / "<N> distinct basenames" / "<N> lg-NNN tokens"
//   "<N> byte-identical copies" / "<N> without an lg number"     (English mirror)
//   "<N> unique tokens" / "<N> 个唯一令牌"                        (legacy phrasing)
//   "唯一 lg-NNN 编号 …… <N>" / "唯一编号 <N>"                      (number AFTER the unit)
//
// The legacy rules exist because the fix for the first drift missed one line: the
// English JSON-LD still read "372 ... 261 unique tokens" while every Chinese line
// had been corrected, and this gate passed it -- the rules only knew the new
// wording, so the old wording was invisible. A gate that only recognises the
// phrasing you just adopted protects the copy you just wrote, not the copy you
// forgot. Both spellings now resolve to the same counter.
//
// Usage: node scripts/check-tsr-copy.cjs [--json] [--ref <git-rev>] [--root <dir>]
//   --ref reads both the counter and the public files from that revision. Without
//   it the worktree is scanned; a stale checkout passing this gate says nothing
//   about origin/main (K28/K35). A ref that does not resolve is not drift: the run
//   exits 2 with UNKNOWN, because a gate cannot compare against a tree it never read.
//   --root points the gate at another tree. Only the negative tests use it; the
//   default is this script's parent repository.
// Exit:  0 consistent, 1 drift found, 2 cannot measure.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const rootFlag = process.argv.indexOf('--root');
const root = rootFlag >= 0 ? path.resolve(process.argv[rootFlag + 1]) : path.resolve(__dirname, '..');
const json = process.argv.includes('--json');
// A release directory is copied out of git and has no .git. Without this check
// the counter below died inside `git ls-files` and the gate exited 2 with a
// stack trace, so the tree that had just been published could not be checked at
// all (2026-12-23, /opt/fibemate/releases/19f20219...). Counting falls back to a
// directory walk only when there is no .git and no --ref: a ref that cannot be
// resolved is still UNKNOWN, never a walk.
const hasGit = (() => {
  try {
    execFileSync('git', ['-C', root, 'rev-parse', '--git-dir'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const refFlag = process.argv.indexOf('--ref');
const ref = refFlag >= 0 ? process.argv[refFlag + 1] : null;
if (!hasGit && !ref) {
  console.error(`SOURCE: filesystem (no .git) under ${root}; numbers come from a directory walk, not from git ls-files`);
}

// A ref that does not resolve used to fail inside `git show` with an unhelpful
// message, and on a default depth-1 checkout `origin/main` simply does not exist.
// Say UNKNOWN and stop: reporting 0 drift against a revision the gate never read
// is worse than reporting nothing.
if (ref) {
  try {
    execFileSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
      encoding: 'utf8',
    });
  } catch {
    console.error(`UNKNOWN: --ref ${ref} does not resolve to a commit in ${root}`);
    console.error('No comparison was made. Fetch the ref or drop --ref; do not read this as drift.');
    process.exit(2);
  }
}

const counter = JSON.parse(
  execFileSync(
    process.execPath,
    [
      path.join(__dirname, 'count-tsr.cjs'),
      '--json',
      '--root', root,
      ...(ref ? ['--rev', ref] : hasGit ? [] : ['--allow-no-git']),
    ],
    { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  ),
);

const readTarget = (rel) =>
  ref
    ? execFileSync('git', ['-C', root, 'show', `${ref}:${rel}`], {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      })
    : fs.readFileSync(path.join(root, rel), 'utf8');

// Public copy, not archives and not historical change logs. The list lives in
// lib/public-targets.cjs because check-measured-date.cjs must scan the same files:
// two copies drift, and a gate that scans a different set reports "all clear" over
// documents it never opened.
const TARGETS = require('./lib/public-targets.cjs');

const RULES = [
  { name: 'files', re: /(\d+)\s*份[^。\n]{0,16}\.tsr/g, expect: counter.files },
  // The same count is printed without the .tsr suffix, as "374 份 RFC 3161 时间戳存证".
  { name: 'files-zh-alt', re: /(\d+)\s*份\s*(?:RFC\s*3161\s*)?(?:真)?时间戳(?:存证)?/g, expect: counter.files },
  { name: 'files-en', re: /(\d+)\s+tracked\s+\.tsr\s+files/gi, expect: counter.files },
  // Phrasings added 2026-11-19: the gate passed while six spots still said 374,
  // because it only knew 份 + .tsr. Each rule below is a shape that really shipped.
  { name: 'files-zh-个-dot-tsr', re: /(\d+)\s*个\s*`?\.tsr/g, expect: counter.files },
  { name: 'files-zh-fen-tsr', re: /(\d+)\s*份\s*TSR/g, expect: counter.files },
  // "364 份 RFC 3161 时间戳" shipped on architecture.html for a month while every gate
  // read the file and said OK: the rules knew "个 + .tsr" and "份 + TSR", not "份 +
  // RFC 3161 + 时间戳", and the count sat behind a <strong> tag with no digit before it.
  // Inline tags between the number and the unit are part of the shape, not noise.
  { name: 'files-zh-fen-rfc', re: /(\d+)\s*(?:<\/?(?:strong|b|em|span)[^>]*>\s*)*份\s*RFC\s*3161\s*时间戳/g, expect: counter.files },
  // "编号段 lg-001~lg-117": the endpoint is the highest allocated number, which is not
  // lgNNNTokens (91 tokens, because gaps are not reused) and not files. The endpoint was
  // stale on three public pages and no rule could see the sentence at all.
  { name: 'lgNNN-range', re: /lg-\d{1,3}\s*[~～]\s*lg-(\d{1,4})/g, expect: counter.lgMaxNumber },
  { name: 'files-zh-fen-cunzheng', re: /(\d+)\s*份存证文件/g, expect: counter.files },
  { name: 'files-zh-fen-paren', re: /(\d+)\s*份\s*（\s*\d+\s*个不同/g, expect: counter.files },
  { name: 'files-zh-rows', re: /(\d+)\s*行，与本节同口径/g, expect: counter.files },
  { name: 'basenames', re: /(\d+)\s*个\s*不同\s*basename/g, expect: counter.basenames },
  { name: 'basenames-en', re: /(\d+)\s+distinct\s+basenames/gi, expect: counter.basenames },
  { name: 'tokens', re: /(\d+)\s*个\s*`?lg-NNN`?\s*令牌/g, expect: counter.lgNNNTokens },
  { name: 'tokens-en', re: /(\d+)\s+`?lg-NNN`?\s+tokens/gi, expect: counter.lgNNNTokens },
  { name: 'duplicates', re: /(\d+)\s*份为逐字节副本/g, expect: counter.duplicates },
  { name: 'untokened', re: /(\d+)\s*个不带\s*lg\s*编号/g, expect: counter.untokened },
  { name: 'files-en-alt', re: /(\d+)\s+timestamped\s+evidence\s+files/gi, expect: counter.files },
  { name: 'duplicates-en', re: /(\d+)\s+byte-identical\s+copies/gi, expect: counter.duplicates },
  { name: 'untokened-en', re: /(\d+)\s+without\s+an\s+lg\s+number/gi, expect: counter.untokened },
  // Legacy wording. These should never match again; if one does, the number it
  // carries is a basename count wearing a token's name.
  { name: 'tokens-legacy', re: /(\d+)\s+unique\s+tokens/gi, expect: counter.tokens },
  { name: 'tokens-legacy-zh', re: /(\d+)\s*个唯一令牌/g, expect: counter.tokens },
  // Phrasing where the number trails the unit. The gate missed exactly this on
  // the homepage: "唯一 lg-NNN 编号 …… 91" matched no rule because every rule
  // expected digits first.
  { name: 'lgNNN-num-after', re: /唯一\s*lg-NNN\s*编号[^。\n]{0,40}?(\d{1,4})/g, expect: counter.lgNNNTokens },
  { name: 'lgNNN-num-after-short', re: /唯一编号[^。\n]{0,24}?(\d{1,4})/g, expect: counter.lgNNNTokens },
];

const findings = [];
let checkedLines = 0;
let exemptLines = 0;

// One line at a time, so the negative test can feed synthetic sentences through the
// same matcher the public files go through. A rule that is only exercised by the
// copy it was written for has not been tested at all.
function findingsForLine(line, file, lineNo) {
  const hits = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(line)) !== null) {
      const found = Number(m[1]);
      if (found !== rule.expect) {
        hits.push({ file, line: lineNo, rule: rule.name, found, expected: rule.expect, text: line.trim().slice(0, 160) });
      }
    }
  }
  return hits;
}

if (process.argv.includes('--self-test')) {
  const n = counter;
  const cases = [
    {
      name: 'legacy English phrasing (the line #546 missed)',
      line: `${n.files - 2} timestamped evidence files (${n.basenames} unique tokens; measured 2026-11-14)`,
      rules: ['files-en-alt', 'tokens-legacy'],
    },
    {
      name: 'legacy Chinese phrasing',
      line: `共 ${n.files - 2} 份 RFC 3161 时间戳存证（${n.basenames} 个唯一令牌）`,
      // "份 RFC 3161 时间戳" is now its own rule (added for architecture.html:175), so the
      // same stale number is legitimately reported twice; both expectations are the counter.
      rules: ['files-zh-alt', 'files-zh-fen-rfc', 'tokens-legacy-zh'],
    },
    {
      name: 'Chinese count without the 存证 suffix (the 365 shape)',
      line: `生产账本：${n.files - 3} 份时间戳在仓里（${n.basenames} 个不同 basename）`,
      rules: ['files-zh-alt'],
    },
    {
      name: 'correct English phrasing',
      line:
        `${n.files} timestamped evidence files (${n.basenames} distinct basenames, ` +
        `${n.lgNNNTokens} lg-NNN tokens, ${n.duplicates} byte-identical copies, ` +
        `${n.untokened} without an lg number)`,
      rules: [],
    },
    {
      name: 'correct Chinese phrasing',
      line:
        `共 ${n.files} 份 .tsr 文件，其中 ${n.basenames} 个不同 basename、` +
        `${n.lgNNNTokens} 个 lg-NNN 令牌、${n.untokened} 个不带 lg 编号的 basename、` +
        `${n.duplicates} 件为逐字节副本`,
      rules: [],
    },
    {
      name: 'backticked lg-NNN with the strict count (README shape)',
      line: `| TSR | 368 个 \`.tsr\`（258 个不同 basename，${n.lgNNNTokens} 个 \`lg-NNN\` 令牌） |`,
      rules: [],
    },
    {
      name: 'backticked lg-NNN still rejects the loose count',
      line: `| TSR | 368 个 \`.tsr\`（258 个不同 basename，${n.tokens} 个 \`lg-NNN\` 令牌） |`,
      rules: ['tokens'],
    },
    {
      name: 'basename count wearing the token label',
      line: `共 ${n.basenames} 个 lg-NNN 令牌`,
      rules: ['tokens'],
    },
    {
      name: 'duplicate count without the unit',
      line: `${n.duplicates + 3} byte-identical copies`,
      rules: ['duplicates-en'],
    },
    {
      name: 'file count in the 个 form (added 2026-11-19)',
      line: `共 ${n.files} 个 \`.tsr\` 文件`,
      rules: [],
    },
    {
      name: 'lg-NNN number written after the unit (the homepage shape)',
      line: `全仓 tracked ${n.files} / 本目录 242 / 唯一 lg-NNN 编号 ${n.lgNNNTokens}`,
      rules: [],
    },
    {
      name: 'loose token count written as lg-NNN (must be rejected)',
      line: `全仓 tracked ${n.files} / 本目录 242 / 唯一 lg-NNN 编号 ${n.tokens}`,
      rules: ['lgNNN-num-after'],
    },
    {
      name: 'stale file count in the 个 form',
      line: `共 ${n.files - 1} 个 \`.tsr\` 文件`,
      rules: ['files-zh-个-dot-tsr'],
    },
  ];
  let bad = 0;
  for (const c of cases) {
    const got = findingsForLine(c.line, '<case>', 0).map((f) => f.rule).sort();
    const want = c.rules.slice().sort();
    const ok = got.length === want.length && got.every((r, i) => r === want[i]);
    if (!ok) bad += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name}: expected [${want.join(',') || 'none'}] got [${got.join(',') || 'none'}]`);
  }
  console.log(`${cases.length - bad}/${cases.length} behaved as expected`);
  process.exit(bad === 0 ? 0 : 1);
}

// A quoted historical claim is evidence, not copy. Lines carrying this marker are
// skipped, and the count is printed so the exemption cannot grow silently.
const EXEMPT = 'tsr-count-exempt';

for (const rel of TARGETS) {
  const file = path.join(root, rel);
  if (!fs.existsSync(file)) {
    findings.push({ file: rel, line: 0, rule: 'missing-file', found: '-', expected: 'present' });
    continue;
  }
  let content;
  try {
    content = readTarget(rel);
  } catch (err) {
    findings.push({ file: rel, line: 0, rule: `unreadable: ${err.status || err.code || 'ERR'}`, found: '-', expected: 'present' });
    continue;
  }
  const lines = content.split('\n');
  lines.forEach((line, i) => {
    checkedLines += 1;
    if (line.includes(EXEMPT)) {
      exemptLines += 1;
      return;
    }
    for (const f of findingsForLine(line, rel, i + 1)) findings.push(f);
  });
}

if (json) {
  console.log(JSON.stringify({ counter, checkedLines, exemptLines, findings }, null, 2));
} else if (findings.length === 0) {
  console.log(
    `OK: ${TARGETS.length} public files, ${checkedLines} lines (${exemptLines} exempt), numbers match ` +
      `files=${counter.files} basenames=${counter.basenames} tokens=${counter.tokens} lgNNNTokens=${counter.lgNNNTokens} ` +
      `duplicates=${counter.duplicates} untokened=${counter.untokened}`,
  );
} else {
  console.error(`DRIFT: ${findings.length} mismatch(es) against scripts/count-tsr.cjs`);
  for (const f of findings) {
    console.error(`  ${f.file}:${f.line} [${f.rule}] found ${f.found}, expected ${f.expected}`);
    if (f.text) console.error(`      ${f.text}`);
  }
  console.error('Rule: run node scripts/count-tsr.cjs, paste its output, keep the unit.');
}

process.exit(findings.length === 0 ? 0 : 1);
