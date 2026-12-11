#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Assert that the text inside a PDF can be copied out and still be a command.
//
// Why this exists (2026-12-11): the v1.1 whitepaper was built with
// `xelatex` + `monofont=Consolas`. Every ASCII hyphen in a code span came out
// of the PDF as U+2010 (‐), so `--fibemate` copied as `‐‐fibemate` and §9's
// "every command can be re-run by the reader" promise was false while every
// other check was green. The defect is invisible in the rendered page: the
// glyph looks like a hyphen. Only the extracted text shows it.
//
// Shape first, then the verdict - the same contract as the other verifiers in
// this repository: if the input is not a readable PDF, print NO CONCLUSION and
// exit 2 instead of reporting "0 findings".
//
// Exit: 0 clean, 1 usage, 2 shape/parse failure (no conclusion), 3 defect.
'use strict';

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

// Copy hazards that look like a dash/space on screen but are not ASCII:
//   U+2010 HYPHEN, U+2011 NON-BREAKING HYPHEN, U+00AD SOFT HYPHEN,
//   U+FFFD REPLACEMENT CHARACTER (failed mapping in its own right).
const HAZARDS = [
  { cp: 0x2010, name: 'U+2010 HYPHEN' },
  { cp: 0x2011, name: 'U+2011 NON-BREAKING HYPHEN' },
  { cp: 0x00ad, name: 'U+00AD SOFT HYPHEN' },
  { cp: 0xfffd, name: 'U+FFFD REPLACEMENT CHARACTER' },
];

// Strings that must survive extraction verbatim. They are the §9 commands'
// distinguishing tokens: if the hyphens change, these stop matching.
const DEFAULT_REQUIRED = ['--fibemate', '--all-features', 'claim-evidence/run-e2e.cjs'];

const MIN_CHARS = 1000;

function countCodePoint(text, cp) {
  let n = 0;
  for (const ch of text) if (ch.codePointAt(0) === cp) n += 1;
  return n;
}

function auditText(text, required = DEFAULT_REQUIRED) {
  const hazards = HAZARDS.map((h) => ({ ...h, count: countCodePoint(text, h.cp), samples: samplesFor(text, h.cp) }));
  const missing = required.filter((s) => !text.includes(s));
  const defects = hazards.filter((h) => h.count > 0).length + (missing.length > 0 ? 1 : 0);
  return { hazards, missing, defects, chars: Array.from(text).length };
}

function samplesFor(text, cp, limit = 3) {
  const out = [];
  let idx = 0;
  while (out.length < limit && idx < text.length) {
    const at = text.indexOf(String.fromCodePoint(cp), idx);
    if (at < 0) break;
    out.push(text.slice(Math.max(0, at - 28), at + 28).replace(/\r?\n/g, ' '));
    idx = at + 1;
  }
  return out;
}

function extract(pdfPath) {
  return execFileSync('pdftotext', ['-enc', 'UTF-8', pdfPath, '-'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function main(argv) {
  const args = argv.slice(2);
  let pdf = null;
  let textFile = null;
  const required = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--require') { required.push(args[i + 1]); i += 1; }
    else if (a === '--text') { textFile = args[i + 1]; i += 1; }
    else if (!a.startsWith('--')) pdf = a;
    else { console.error(`unknown option: ${a}`); return 1; }
  }
  if (!pdf && !textFile) {
    console.error('usage: node scripts/check-pdf-copyable.cjs <file.pdf> [--require <string>]... | --text <file.txt>');
    return 1;
  }

  let text;
  if (textFile) {
    if (!fs.existsSync(textFile)) {
      console.log(`SHAPE FAIL: text file not found: ${textFile}`);
      console.log('NO CONCLUSION PRODUCED');
      return 2;
    }
    text = fs.readFileSync(textFile, 'utf8');
  } else {
    if (!fs.existsSync(pdf)) {
      console.log(`SHAPE FAIL: pdf not found: ${pdf}`);
      console.log('NO CONCLUSION PRODUCED');
      return 2;
    }
    const size = fs.statSync(pdf).size;
    if (size < 1024) {
      console.log(`SHAPE FAIL: ${pdf} is ${size} bytes, too small to be the document`);
      console.log('NO CONCLUSION PRODUCED');
      return 2;
    }
    try {
      text = extract(pdf);
    } catch (err) {
      const why = String(err.stderr || err.message).trim().split('\n')[0];
      console.log(`SHAPE FAIL: pdftotext could not read ${pdf}: ${why}`);
      console.log('NO CONCLUSION PRODUCED');
      return 2;
    }
  }

  const chars = Array.from(text).length;
  if (chars < MIN_CHARS) {
    console.log(`SHAPE FAIL: extracted ${chars} chars (< ${MIN_CHARS}); an almost-empty extraction proves nothing`);
    console.log('NO CONCLUSION PRODUCED');
    return 2;
  }

  const req = required.length ? required : DEFAULT_REQUIRED;
  console.log(`SHAPE CHECK: OK (${textFile ? 'text file' : 'pdf'}, ${textFile ? 'n/a' : `${fs.statSync(pdf).size} B`}, ${chars} chars, ${req.length} required strings)`);
  const result = auditText(text, req);
  for (const h of result.hazards) {
    console.log(`  ${h.name}: ${h.count}`);
  }
  if (result.defects === 0) {
    console.log(`PDF COPYABLE: PASS (${req.length}/${req.length} command tokens intact)`);
    return 0;
  }
  for (const h of result.hazards) {
    if (!h.count) continue;
    console.log(`  DEFECT ${h.name} x${h.count} - copying this yields a different character:`);
    for (const s of h.samples) console.log(`    …${s}…`);
  }
  for (const m of result.missing) console.log(`  DEFECT required string not found: ${JSON.stringify(m)}`);
  console.log(`PDF COPYABLE: FAIL (${result.defects} defect kind(s))`);
  return 3;
}

module.exports = { auditText, countCodePoint, DEFAULT_REQUIRED, HAZARDS };

if (require.main === module) process.exit(main(process.argv));
