#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const pkg = require(path.join(ROOT, 'package.json'));
const REPO_URL = 'https://github.com/Lennonhaha/fibemate/tree/main/packages/fml-dsa';

const MODES = {
  test: ['test/fml-dsa.test.js'],
  'test:edge': ['test/edge.test.js'],
  'test:ntt': ['test/ntt.test.js'],
  'test:noble': ['test/noble-oracle.test.js'],
  'test:kat': ['test/kat-verify.mjs'],
  'test:input': ['test/input-validation.test.js'],
  'test:tvla': ['test/tvla-timing.test.js'],
  'test:all': [
    'test/ntt.test.js',
    'test/noble-oracle.test.js',
    'test/fml-dsa.test.js',
    'test/edge.test.js',
    'test/input-validation.test.js',
    'test/context-passthrough.test.js',
    'test/interop-oracle.test.js',
    'test/verify-constant-time.test.js',
    'test/sk-encoding.test.js',
    'test/sign-deterministic-parity.test.js',
  ],
  'test:interop': ['test/interop-oracle.test.js'],
  'test:sk': ['test/sk-encoding.test.js'],
  'test:det': ['test/sign-deterministic-parity.test.js'],
};

function failNotShipped(mode, absent) {
  console.error(`[${pkg.name}] Tests are not shipped in the npm package.`);
  console.error(`Requested script: ${mode}`);
  console.error(`Missing from this install: ${absent.join(', ')}`);
  console.error('');
  console.error('This npm package ships runtime files only. Run the test suite from the source repository:');
  console.error('  ' + REPO_URL);
  process.exit(1);
}

const mode = process.argv[2] || 'test';
const files = MODES[mode];
if (!files) {
  console.error(`[${pkg.name}] unknown test-guard mode: ${mode}`);
  process.exit(2);
}

const absent = files.filter((rel) => !fs.existsSync(path.join(ROOT, rel)));
if (absent.length > 0) failNotShipped(mode, absent);

for (const rel of files) {
  const result = spawnSync(process.execPath, [path.join(ROOT, rel)], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (result.error) {
    console.error(`[${pkg.name}] failed to start ${rel}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status === null ? 1 : result.status);
  }
}
process.exit(0);
