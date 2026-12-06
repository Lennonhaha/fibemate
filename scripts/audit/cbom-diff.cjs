#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
//
// Compare two CBOM reports by component identity and algorithm signature.
// This is how a count delta is attributed: which names appeared, which
// disappeared, and which kept their name but changed primitive, quantum
// level or asset type. A gate on the total alone cannot tell those apart.
//
// Usage:
//   node scripts/audit/cbom-diff.cjs <baseline.json> <current.json> [--fail-on-diff]
//
// Exit: 0 no attribute difference (or --fail-on-diff not set),
//       1 difference found and --fail-on-diff set, 2 usage or parse error.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

function usage(message) {
  if (message) console.error(message);
  console.error(
    'usage: node scripts/audit/cbom-diff.cjs <baseline.json> <current.json> [--fail-on-diff]',
  );
  process.exit(2);
}

const argv = process.argv.slice(2);
const positional = [];
let failOnDiff = false;

for (const arg of argv) {
  if (arg === '--fail-on-diff') failOnDiff = true;
  else if (arg.startsWith('--')) usage('unknown option: ' + arg);
  else positional.push(arg);
}

if (positional.length !== 2) usage(positional.length === 0 ? null : 'expected two files');
const [baselineFile, currentFile] = positional;

function load(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.error('cannot read ' + file + ': ' + err.message);
    process.exit(2);
  }
}

const baseline = load(baselineFile);
const current = load(currentFile);

function componentsOf(doc) {
  return Array.isArray(doc.components) ? doc.components.filter(Boolean) : [];
}

const baselineComponents = componentsOf(baseline);
const currentComponents = componentsOf(current);

function indexByName(components) {
  const map = new Map();
  for (const component of components) {
    const name = component.name || '(unnamed)';
    map.set(name, component);
  }
  return map;
}

const baselineByName = indexByName(baselineComponents);
const currentByName = indexByName(currentComponents);

const baselineNames = new Set(baselineByName.keys());
const currentNames = new Set(currentByName.keys());

const onlyBaseline = [...baselineNames].filter((name) => !currentNames.has(name)).sort();
const onlyCurrent = [...currentNames].filter((name) => !baselineNames.has(name)).sort();
const shared = [...baselineNames].filter((name) => currentNames.has(name)).sort();

function signature(component) {
  const crypto = (component && component.cryptoProperties) || {};
  const algorithm = crypto.algorithmProperties || {};
  const level = algorithm.nistQuantumSecurityLevel;
  return [
    algorithm.primitive || 'none',
    level === undefined ? 'absent' : String(level),
    crypto.assetType || 'none',
  ].join('/');
}

const attributeDiffs = [];
for (const name of shared) {
  const before = signature(baselineByName.get(name));
  const after = signature(currentByName.get(name));
  if (before !== after) attributeDiffs.push(name + ': ' + before + ' -> ' + after);
}

function duplicateNames(components) {
  const counts = new Map();
  for (const component of components) {
    const name = component.name || '(unnamed)';
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts.entries()].filter(([, count]) => count > 1).map(([name, count]) => name + ' x' + count);
}

const duplicatesBaseline = duplicateNames(baselineComponents);
const duplicatesCurrent = duplicateNames(currentComponents);

console.log('BASELINE ' + path.resolve(baselineFile));
console.log('CURRENT ' + path.resolve(currentFile));
console.log(
  'BASELINE_TOTAL ' + baselineComponents.length +
  ' WITH_CRYPTO ' + baselineComponents.filter((c) => c.cryptoProperties).length,
);
console.log(
  'CURRENT_TOTAL ' + currentComponents.length +
  ' WITH_CRYPTO ' + currentComponents.filter((c) => c.cryptoProperties).length,
);
console.log('ONLY_IN_BASELINE ' + onlyBaseline.join(','));
console.log('ONLY_IN_CURRENT ' + onlyCurrent.join(','));
console.log('SHARED ' + shared.length + ' ATTRIBUTE_DIFFS ' + attributeDiffs.length);
for (const diff of attributeDiffs) console.log('  ' + diff);
console.log('DUPLICATE_BASELINE ' + duplicatesBaseline.join(','));
console.log('DUPLICATE_CURRENT ' + duplicatesCurrent.join(','));

const changed =
  onlyBaseline.length > 0 ||
  onlyCurrent.length > 0 ||
  attributeDiffs.length > 0 ||
  duplicatesBaseline.length !== duplicatesCurrent.length;

if (changed && failOnDiff) {
  console.error('DIFF_FOUND');
  process.exit(1);
}
