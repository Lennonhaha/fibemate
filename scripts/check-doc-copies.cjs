// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
//
// Some files under www/docs/ are published twice: a .md source and a .html
// copy that carries the same bytes (legacy URLs). A rendered page starts with
// '<' and is not a copy; those are skipped. A copy that drifts is served at
// the .html URL while the .md says something else, and the deploy's file
// checks cannot see it because both files match the commit.
//
// Zero pairs checked is a failure: a gate over an empty set is not a pass.

const fs = require('fs');
const path = require('path');

const DIR = 'www/docs';

function firstNonSpace(buf) {
  for (const b of buf) {
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
    return b;
  }
  return -1;
}

function main() {
  let entries;
  try {
    entries = fs.readdirSync(DIR);
  } catch (e) {
    console.error(`FAIL: cannot read ${DIR}: ${e.message}`);
    process.exit(2);
  }

  let checked = 0;
  const drift = [];
  for (const name of entries.sort()) {
    if (!name.endsWith('.md')) continue;
    const md = path.join(DIR, name);
    const html = path.join(DIR, name.replace(/\.md$/, '.html'));
    if (!fs.existsSync(html)) continue;
    const a = fs.readFileSync(md);
    const b = fs.readFileSync(html);
    if (firstNonSpace(b) === 0x3c) continue; // '<' => rendered page, not a copy
    checked += 1;
    if (Buffer.compare(a, b) !== 0) drift.push({ md, html, a: a.length, b: b.length });
  }

  if (checked === 0) {
    console.error('FAIL: no markdown-copy pairs found; the check would pass on nothing');
    process.exit(2);
  }

  for (const d of drift) {
    console.error(`DRIFT ${d.html}: ${d.b} B vs ${d.md} ${d.a} B`);
  }
  if (drift.length > 0) {
    console.error(`FAIL: ${drift.length} of ${checked} markdown copy pair(s) differ`);
    process.exit(1);
  }

  console.log(`OK: ${checked} markdown copy pair(s) byte-identical`);
}

main();
