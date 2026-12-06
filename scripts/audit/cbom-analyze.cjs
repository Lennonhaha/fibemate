#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
//
// First pass over a CycloneDX CBOM: what is in it, and how many components
// carry cryptoProperties. Run this before asking "what changed" -- a count
// delta has no meaning until the report's own shape is known.
//
// Usage:
//   node scripts/audit/cbom-analyze.cjs <cbom.json> [--out-dir <dir>]
//
// Exit: 0 report printed, 2 usage or parse error.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

function usage(message) {
  if (message) console.error(message);
  console.error('usage: node scripts/audit/cbom-analyze.cjs <cbom.json> [--out-dir <dir>]');
  process.exit(2);
}

const argv = process.argv.slice(2);
if (argv.length === 0) usage();

let file = null;
let outDir = null;

for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (arg === '--out-dir') {
    outDir = argv[i + 1];
    if (!outDir) usage('--out-dir needs a value');
    i += 1;
  } else if (arg.startsWith('--')) {
    usage('unknown option: ' + arg);
  } else if (file === null) {
    file = arg;
  } else {
    usage('unexpected argument: ' + arg);
  }
}

if (file === null) usage();

let doc;
try {
  doc = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (err) {
  console.error('cannot read ' + file + ': ' + err.message);
  process.exit(2);
}

const components = Array.isArray(doc.components) ? doc.components : [];
const withCrypto = components.filter((c) => c && c.cryptoProperties);

const primitives = {};
const rows = [];
for (const component of withCrypto) {
  const crypto = component.cryptoProperties || {};
  const algorithm = crypto.algorithmProperties || {};
  const primitive = algorithm.primitive || '(none)';
  primitives[primitive] = (primitives[primitive] || 0) + 1;
  const level = algorithm.nistQuantumSecurityLevel;
  rows.push([
    component.name || '(unnamed)',
    primitive,
    level === undefined ? '(absent)' : String(level),
    crypto.assetType || '(none)',
  ].join(' | '));
}

const names = components.map((c) => (c && c.name) || '(unnamed)').sort();

console.log('FILE ' + path.resolve(file));
console.log('BOM_FORMAT ' + (doc.bomFormat || '(none)'));
console.log('SPEC_VERSION ' + (doc.specVersion || '(none)'));
console.log('TOTAL ' + components.length);
console.log('WITH_CRYPTO ' + withCrypto.length);
console.log('WITHOUT_CRYPTO ' + (components.length - withCrypto.length));
console.log('PRIM ' + JSON.stringify(primitives));
console.log('NAMES ' + names.join(','));
console.log('---ROWS---');
for (const row of rows) console.log(row);

if (outDir !== null) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'cbom-rows.txt'), rows.join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(outDir, 'cbom-names.txt'), names.join('\n') + '\n', 'utf8');
  console.log('WROTE ' + path.resolve(outDir));
}
