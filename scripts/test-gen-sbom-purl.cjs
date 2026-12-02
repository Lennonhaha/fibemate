// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { npmPurl } = require('./lib/purl.cjs');

test('unscoped package', () => {
  assert.strictEqual(npmPurl('fibemate', '3.3.4'), 'pkg:npm/fibemate@3.3.4');
});

test('scoped package encodes only the leading at-sign', () => {
  assert.strictEqual(npmPurl('@noble/hashes', '1.3.2'), 'pkg:npm/%40noble/hashes@1.3.2');
});

test('scoped package never contains an encoded separator', () => {
  const purl = npmPurl('@alicloud/credentials', '2.4.5');
  assert.strictEqual(purl.includes('%2F'), false);
  assert.strictEqual(purl.includes('%2f'), false);
});

test('scope keeps the characters npm allows', () => {
  assert.strictEqual(npmPurl('@babel/core-js', '7.0.0'), 'pkg:npm/%40babel/core-js@7.0.0');
  assert.strictEqual(npmPurl('@types/node', '22.0.0'), 'pkg:npm/%40types/node@22.0.0');
});

test('build metadata in a version is percent-encoded', () => {
  assert.strictEqual(npmPurl('pkg', '1.0.0+build.5'), 'pkg:npm/pkg@1.0.0%2Bbuild.5');
});

test('rejects malformed input instead of emitting a wrong purl', () => {
  assert.throws(() => npmPurl('@noble', '1.0.0'), /scoped name/);
  assert.throws(() => npmPurl('@/hashes', '1.0.0'), /scoped name/);
  assert.throws(() => npmPurl('@noble/hashes/extra', '1.0.0'), /second slash/);
  assert.throws(() => npmPurl('noble/hashes', '1.0.0'), /must not contain a slash/);
  assert.throws(() => npmPurl('', '1.0.0'), /required/);
  assert.throws(() => npmPurl('noble', ''), /required/);
});
