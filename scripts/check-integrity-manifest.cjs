#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

/**
 * Read-only check: does the committed integrity baseline describe the module?
 *
 * Why this exists (#858): test/test-fibemate.js Track 3b used to rewrite
 * test/INTEGRITY-MANIFEST.json on mismatch and then count itself as passed, so
 * a module change without a baseline update was indistinguishable from a clean
 * run. The baseline on main was in fact stale: it asserted a6d4e8d8... while
 * the shipped module hashed to a0a042b6... . A check that edits its subject
 * cannot see the defect it exists to report.
 *
 * This script only reads. It never writes the manifest.
 *
 * Usage:
 *   node scripts/check-integrity-manifest.cjs [--manifest <path>] [--module <path>] [--json]
 *
 * Exit: 0 match, 1 mismatch (drift), 2 bad input / unreadable file / missing key.
 * 0 and 1 are different answers; 2 means the question could not be asked.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_MANIFEST = path.join(__dirname, '..', 'test', 'INTEGRITY-MANIFEST.json');
const DEFAULT_MODULE = path.join(__dirname, '..', 'www', 'crypto', 'ml-kem-768.js');
const PRIMARY_KEY = 'www/crypto/ml-kem-768.js';
const LEGACY_KEY = 'ml-kem-768-td.js';

function parseArgs(argv) {
  const out = { manifest: DEFAULT_MANIFEST, module: DEFAULT_MODULE, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--manifest' || a === '--module') {
      const v = argv[i + 1];
      if (!v) throw new Error(`${a} needs a value`);
      out[a.slice(2)] = path.resolve(v);
      i++;
    } else if (a === '-h' || a === '--help') {
      out.help = true;
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  return out;
}

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`FAILED: ${e.message}\n`);
    process.exit(2);
  }
  if (args.help) {
    process.stdout.write('usage: check-integrity-manifest.cjs [--manifest <path>] [--module <path>] [--json]\n');
    process.exit(0);
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(args.manifest, 'utf8'));
  } catch (e) {
    process.stderr.write(`FAILED: cannot read manifest ${args.manifest}: ${e.message}\n`);
    process.exit(2);
  }

  const key = Object.prototype.hasOwnProperty.call(manifest, PRIMARY_KEY) ? PRIMARY_KEY : LEGACY_KEY;
  const expected = manifest[key];
  if (typeof expected !== 'string' || expected === '') {
    process.stderr.write(`FAILED: manifest ${args.manifest} has no usable key (${PRIMARY_KEY} or ${LEGACY_KEY})\n`);
    process.exit(2);
  }

  let actual;
  try {
    actual = sha256File(args.module);
  } catch (e) {
    process.stderr.write(`FAILED: cannot read module ${args.module}: ${e.message}\n`);
    process.exit(2);
  }

  const match = expected.toLowerCase() === actual.toLowerCase();
  const result = {
    match,
    key,
    expected,
    actual,
    module: args.module,
    manifest: args.manifest,
    baselineTimestamp: manifest.timestamp || null,
  };

  if (args.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else if (match) {
    process.stdout.write(`integrity baseline OK: ${key} sha256 ${actual}\n`);
  } else {
    process.stdout.write(`integrity baseline DRIFT\n`);
    process.stdout.write(`  key       ${key}\n`);
    process.stdout.write(`  committed ${expected}\n`);
    process.stdout.write(`  actual    ${actual}\n`);
    if (result.baselineTimestamp) process.stdout.write(`  baseline timestamp ${result.baselineTimestamp}\n`);
    process.stdout.write(`  The module and its baseline disagree. Update the baseline deliberately\n`);
    process.stdout.write(`  (node test/test-fibemate.js --update-baseline) and commit the result, or\n`);
    process.stdout.write(`  revert the module change.\n`);
  }

  process.exit(match ? 0 : 1);
}

main();
