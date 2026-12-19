#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

// Every published copy that lives outside docs/tsa/ and is asserted about must be
// byte-identical to its canonical file. docs/tsa/ has its own gate
// (sync-www-tsa.cjs); this one covers the docs/ root, where TSR-MANIFEST sits.
//
// Why an explicit list and not a glob: docs/ and www/docs/ are a published
// subset/superset by design - 298 names in common, 269 identical, 29 different
// (5 pinned inside docs/tsa, 2 delivery-denied .sh files, the rest simply not
// published). Globbing the root would report those 24 legitimate differences as
// failures and bury the one file that matters.
//
// Exit: 0 all identical, 1 drift or missing, 2 usage or malformed list.
// Shape is validated before anything is counted: a gate that cannot describe its
// subject must not print a verdict about it.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LIST_REL = 'docs/PUBLISHED-COPIES.json';
const DEFAULT_ROOT = path.resolve(__dirname, '..');

function usage(msg) {
  if (msg) console.error(msg);
  console.error('usage: node scripts/check-published-copies.cjs [--root <dir>] [--list <rel>]');
  console.error('  verifies every docs/<p> listed in --list is byte-identical to www/<p>');
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { root: DEFAULT_ROOT, list: LIST_REL };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--root') opts.root = argv[(i += 1)];
    else if (a === '--list') opts.list = argv[(i += 1)];
    else if (a === '--help' || a === '-h') usage();
    else usage('unknown argument: ' + a);
    if (opts.root === undefined || opts.list === undefined) usage('missing value for ' + a);
  }
  return opts;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function safeRel(rel) {
  if (typeof rel !== 'string' || rel.length === 0) return 'not a non-empty string';
  if (rel.includes('\\')) return 'contains a backslash';
  if (path.posix.isAbsolute(rel)) return 'is absolute';
  if (rel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return 'has an empty, "." or ".." segment';
  return null;
}

function readList(root, listRel) {
  const abs = path.resolve(root, listRel);
  let raw;
  try {
    raw = fs.readFileSync(abs, 'utf8');
  } catch (err) {
    return { error: 'cannot read ' + listRel + ' (' + (err.code || err.message) + ')' };
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    return { error: listRel + ' is not valid JSON: ' + err.message };
  }
  if (!doc || doc.schemaVersion !== 1) return { error: listRel + ' must declare schemaVersion: 1' };
  if (!Array.isArray(doc.copies)) return { error: listRel + ' must carry a copies array' };
  if (doc.copies.length === 0) {
    return { error: listRel + ' lists no copies - an empty list asserts nothing, so it cannot pass' };
  }
  const problems = [];
  const seenCanonical = new Set();
  const seenPublished = new Set();
  doc.copies.forEach((entry, i) => {
    const at = listRel + ' copies[' + i + ']';
    if (!entry || typeof entry !== 'object') {
      problems.push(at + ' is not an object');
      return;
    }
    const badC = safeRel(entry.canonical);
    const badP = safeRel(entry.published);
    if (badC) problems.push(at + '.canonical ' + badC);
    if (badP) problems.push(at + '.published ' + badP);
    if (badC || badP) return;
    if (!entry.canonical.startsWith('docs/')) problems.push(at + '.canonical must live under docs/');
    if (!entry.published.startsWith('www/docs/')) problems.push(at + '.published must live under www/docs/');
    if (entry.published !== 'www/' + entry.canonical) {
      problems.push(at + '.published must be www/ + canonical (' + 'www/' + entry.canonical + ')');
    }
    if (seenCanonical.has(entry.canonical)) problems.push(at + ' repeats canonical ' + entry.canonical);
    if (seenPublished.has(entry.published)) problems.push(at + ' repeats published ' + entry.published);
    seenCanonical.add(entry.canonical);
    seenPublished.add(entry.published);
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      problems.push(at + '.reason must say why the pair is asserted');
    }
  });
  if (problems.length) return { error: 'malformed list:\n  ' + problems.join('\n  ') };
  return { copies: doc.copies };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const root = path.resolve(opts.root);

  const parsed = readList(root, opts.list);
  if (parsed.error) {
    console.error('SHAPE CHECK: FAILED - ' + parsed.error);
    console.error('NO CONCLUSION PRODUCED');
    process.exit(2);
  }

  console.log('SHAPE CHECK: OK - ' + parsed.copies.length + ' pair(s) from ' + opts.list);

  let ok = 0;
  let drift = 0;
  let missing = 0;
  for (const entry of parsed.copies) {
    const canonicalAbs = path.resolve(root, entry.canonical);
    const publishedAbs = path.resolve(root, entry.published);
    let canonical;
    let published;
    try {
      canonical = fs.readFileSync(canonicalAbs);
    } catch (err) {
      console.log('MISSING ' + entry.canonical + ' (' + (err.code || err.message) + ')');
      missing += 1;
      continue;
    }
    try {
      published = fs.readFileSync(publishedAbs);
    } catch (err) {
      console.log('MISSING ' + entry.published + ' (' + (err.code || err.message) + ')');
      missing += 1;
      continue;
    }
    const cSha = sha256(canonical);
    const pSha = sha256(published);
    if (canonical.equals(published)) {
      console.log('OK ' + entry.canonical + ' ' + canonical.length + 'B ' + cSha.slice(0, 12));
      ok += 1;
    } else {
      console.log(
        'DRIFT ' + entry.canonical + '=' + canonical.length + 'B/' + cSha +
        ' published=' + published.length + 'B/' + pSha
      );
      drift += 1;
    }
  }

  console.log('published-copies: checked=' + parsed.copies.length + ' ok=' + ok + ' drift=' + drift + ' missing=' + missing);
  if (drift || missing) {
    console.error('FAIL: a published copy does not match its canonical file');
    process.exit(1);
  }
  console.log('PASS: every listed published copy is byte-identical to its canonical file');
  process.exit(0);
}

main();
