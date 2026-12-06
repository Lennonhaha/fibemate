#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
//
// Point lookup for one algorithm in a CBOM: every occurrence, grouped by
// file, plus the properties that were truncated in the summary view. This is
// the step that turns "one new component" into "one new component, and here
// is the only file that put it there".
//
// Usage:
//   node scripts/audit/cbom-sm4.cjs <cbom.json> [component-name]
//
// component-name defaults to SM4-ECB. Exit: 0 found, 2 usage/parse error or
// no exact match (candidates are printed).

'use strict';

const fs = require('node:fs');
const path = require('node:path');

function usage(message) {
  if (message) console.error(message);
  console.error('usage: node scripts/audit/cbom-sm4.cjs <cbom.json> [component-name]');
  process.exit(2);
}

const argv = process.argv.slice(2);
if (argv.length < 1 || argv.length > 2) usage(argv.length === 0 ? null : 'too many arguments');

const file = argv[0];
const wanted = argv[1] || 'SM4-ECB';

let doc;
try {
  doc = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (err) {
  console.error('cannot read ' + file + ': ' + err.message);
  process.exit(2);
}

const components = Array.isArray(doc.components) ? doc.components.filter(Boolean) : [];
const component = components.find((c) => c.name === wanted);

if (!component) {
  const candidates = components
    .map((c) => c.name || '(unnamed)')
    .filter((name) => name.toLowerCase().includes(wanted.toLowerCase()))
    .sort();
  console.error('no component named ' + wanted);
  console.error('candidates: ' + (candidates.length ? candidates.join(',') : '(none)'));
  process.exit(2);
}

const occurrences = (component.evidence && component.evidence.occurrences) || [];
const byFile = new Map();
for (const occurrence of occurrences) {
  const location = occurrence.location || '(unknown)';
  byFile.set(location, (byFile.get(location) || 0) + 1);
}

console.log('FILE ' + path.resolve(file));
console.log('COMPONENT ' + wanted);
console.log('OCC_COUNT ' + occurrences.length);
console.log('PROPS ' + JSON.stringify(component.properties || {}));
console.log('TRUNC ' + JSON.stringify(component));
console.log('---FILES---');
for (const [location, count] of [...byFile.entries()].sort()) {
  console.log(location + ' x' + count);
}
