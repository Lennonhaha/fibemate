#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
//
// Inspect how a CBOM encodes absence. The question this answers is not
// "how many components have a quantum level", but "is an omitted level
// distinguishable from a level that is really 0". A report that writes 0
// for "not assessed" is wrong, and no count-based gate will notice.
//
// Usage:
//   node scripts/audit/cbom-inspect.cjs <cbom.json>
//
// Exit: 0 report printed, 2 usage or parse error.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

function usage(message) {
  if (message) console.error(message);
  console.error('usage: node scripts/audit/cbom-inspect.cjs <cbom.json>');
  process.exit(2);
}

const argv = process.argv.slice(2);
if (argv.length !== 1) usage(argv.length === 0 ? null : 'expected exactly one file');
const file = argv[0];

let doc;
try {
  doc = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (err) {
  console.error('cannot read ' + file + ': ' + err.message);
  process.exit(2);
}

const components = Array.isArray(doc.components) ? doc.components : [];
const withCrypto = components.filter((c) => c && c.cryptoProperties);
const withoutCrypto = components.filter((c) => !c || !c.cryptoProperties);

const keys = new Set();
for (const component of withCrypto) {
  const crypto = component.cryptoProperties || {};
  for (const key of Object.keys(crypto)) keys.add('cp.' + key);
  const algorithm = crypto.algorithmProperties || {};
  for (const key of Object.keys(algorithm)) keys.add('ap.' + key);
}

const atAlgorithm = withCrypto.filter((c) => {
  const algorithm = (c.cryptoProperties && c.cryptoProperties.algorithmProperties) || {};
  return algorithm.nistQuantumSecurityLevel !== undefined;
});
const atCrypto = withCrypto.filter(
  (c) => c.cryptoProperties && c.cryptoProperties.nistQuantumSecurityLevel !== undefined,
);
const explicitZero = withCrypto.filter((c) => {
  const algorithm = (c.cryptoProperties && c.cryptoProperties.algorithmProperties) || {};
  return algorithm.nistQuantumSecurityLevel === 0;
});

let state = 'no-crypto-components';
if (withCrypto.length > 0) {
  if (atAlgorithm.length === 0 && atCrypto.length === 0) state = 'all-omitted';
  else if (atAlgorithm.length === withCrypto.length) state = 'all-present';
  else state = 'mixed';
}

const sample = withCrypto.find((c) => c.name === 'ML-KEM-768') || withCrypto[0] || null;

console.log('FILE ' + path.resolve(file));
console.log('TOTAL ' + components.length);
console.log('WITH_CRYPTO ' + withCrypto.length);
console.log('NO_CRYPTO ' + withoutCrypto.map((c) => (c && c.name) || '(unnamed)').join(','));
console.log('HAS_NQSL ' + atAlgorithm.length);
console.log('HAS_NQSL_CP ' + atCrypto.length);
console.log('NQSL_ZERO ' + explicitZero.length);
console.log('NQSL_STATE ' + state);
if (state === 'all-omitted') {
  console.log('NQSL_NOTE omitted by every component: absent means not assessed, not 0');
}
console.log('ALLKEYS ' + [...keys].sort().join(','));
console.log('PROPS ' + JSON.stringify(doc.properties || {}));
console.log('---SAMPLE---');
console.log(sample ? JSON.stringify(sample, null, 2).slice(0, 2000) : '(none)');
