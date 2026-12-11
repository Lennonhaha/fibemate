#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Rebuild www/docs/fibemate-whitepaper-20261211.pdf from docs/whitepaper-fibemate.md.
//
// The only non-obvious choice here is `monofont`. Consolas (the previous value)
// makes xelatex emit U+2010 for every ASCII hyphen in code spans; the page looks
// right and the copied text is wrong. Cascadia Mono keeps 0x2D as 0x2D, so §9's
// commands survive copy-paste. `check-pdf-copyable.cjs` asserts this after the
// build; run it whenever the font, the engine or the pandoc version changes.
//
// Fonts embedded in the PDF and their licences:
//   Times New Roman (Monotype) - shipped with Windows, redistributed inside the
//     PDF as a subset; no separate distribution of the font file.
//   Microsoft YaHei (Microsoft) - same: subset embedding only.
//   Cascadia Mono (Microsoft, SIL Open Font License 1.1) - subset embedding.
// If a future build needs to ship the font files themselves, Cascadia Mono is
// the only one of the three that permits it.
//
// Usage: node scripts/build-whitepaper-pdf.cjs [--check-only]
'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const MD = path.join(ROOT, 'docs', 'whitepaper-fibemate.md');
const PDF = path.join(ROOT, 'www', 'docs', 'fibemate-whitepaper-20261211.pdf');

const args = [
  MD, '-o', PDF,
  '--pdf-engine=xelatex',
  '--syntax-highlighting=none', // MiKTeX: the default highlighter dies with "You can't use \relax after \the"
  '-V', 'mainfont=Times New Roman',
  '-V', 'CJKmainfont=Microsoft YaHei',
  '-V', 'monofont=Cascadia Mono',
  '-V', 'geometry:margin=2.4cm',
  '-V', 'fontsize=10pt',
];

if (process.argv.includes('--check-only')) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'check-pdf-copyable.cjs'), PDF], { stdio: 'inherit' });
  process.exit(r.status === null ? 1 : r.status);
}

const build = spawnSync('pandoc', args, { stdio: 'inherit' });
if (build.status !== 0) {
  console.error(`pandoc failed (${build.status}); ${PDF} was not replaced`);
  process.exit(build.status === null ? 1 : build.status);
}
const gate = spawnSync(process.execPath, [path.join(__dirname, 'check-pdf-copyable.cjs'), PDF], { stdio: 'inherit' });
if (gate.status !== 0) {
  console.error('built PDF failed the copyability gate; do not commit it');
  process.exit(gate.status === null ? 1 : gate.status);
}
