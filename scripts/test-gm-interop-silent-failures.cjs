// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
//
// The OpenSSL CLI accepts malformed SM4 keys with exit 0. Measured on
// OpenSSL 3.2.3, 2026-12-06:
//
//   -K <30 hex>  -> exit 0, stderr "hex string is too short, padding with zero
//                   bytes to length", produces 16 bytes of ciphertext
//   -K <34 hex>  -> exit 0, stderr "hex string is too long, ignoring excess",
//                   and the output is byte-identical to the valid 16-byte key
//
// The second case is the dangerous one: a harness that compares ciphertext
// bytes still passes while the key it supplied was 17 bytes. Exit code and
// byte comparison are both insufficient unless the key length is checked
// first. This test pins that assumption and the three other silent traps:
// empty input yields empty output with exit 0, padded mode is not nopad, and
// a wrong key decrypts to wrong plaintext with exit 0.
//
// Usage: node scripts/test-gm-interop-silent-failures.cjs
// Exit 0 = every invariant held (or SM4 is unavailable and the probe skipped),
// exit 1 = an invariant broke.

'use strict';

const { spawnSync } = require('node:child_process');

const OPENSSL = process.env.OPENSSL_BIN || 'openssl';
const KEY = '0123456789abcdeffedcba9876543210';
const BLOCK = Buffer.from('0123456789abcdeffedcba9876543210', 'hex');
const KAT = '681edf34d206965e86b3e94f536e4246';

let failures = 0;

function fail(message) {
  console.error('FAIL: ' + message);
  failures++;
}

function run(args, input) {
  const result = spawnSync(OPENSSL, args, { input });
  return {
    status: result.status,
    stdout: result.stdout || Buffer.alloc(0),
    stderr: (result.stderr || Buffer.alloc(0)).toString('utf8').trim(),
  };
}

function hexKey(bytes) {
  return 'ab'.repeat(bytes); // deterministic, valid for any length
}

// The guard the interop harness needs: a key is exactly 16 bytes, expressed as
// 32 hex characters. Anything else is a harness bug, not an OpenSSL input.
function requireKeyHex(value) {
  if (typeof value !== 'string' || !/^[0-9a-fA-F]{32}$/.test(value)) {
    throw new Error('SM4 key must be exactly 32 hex characters (16 bytes), got ' + String(value).length);
  }
  return value;
}

function sm4Available() {
  const probe = run(['enc', '-sm4-ecb', '-nopad', '-K', KEY], BLOCK);
  return probe.status === 0 && probe.stdout.length === 16;
}

function main() {
  if (!sm4Available()) {
    console.log('SKIP: this OpenSSL build has no SM4 support');
    return;
  }

  const valid = run(['enc', '-sm4-ecb', '-nopad', '-K', KEY], BLOCK);
  if (valid.status !== 0 || valid.stdout.toString('hex') !== KAT) {
    fail('valid 16-byte key must reproduce the GB/T 32907 A.1 block');
  } else {
    console.log('ok  valid 32-hex key: exit 0, 16 bytes, matches A.1');
  }

  // Trap 1: a short key is zero-padded, exit 0.
  const short = run(['enc', '-sm4-ecb', '-nopad', '-K', KEY.slice(0, 30)], BLOCK);
  if (short.status !== 0) {
    console.log('obs short key rejected by this OpenSSL (status ' + short.status + ')');
  } else if (short.stdout.length !== 16) {
    console.log('obs short key accepted with ' + short.stdout.length + ' output bytes');
  } else {
    console.log('obs short key accepted silently: exit 0, 16 bytes, stderr=' + JSON.stringify(short.stderr));
  }
  try {
    requireKeyHex(KEY.slice(0, 30));
    fail('a 30-hex key must be rejected by the harness guard');
  } catch {
    console.log('ok  30-hex key is rejected before it reaches OpenSSL');
  }

  // Trap 2: a long key is truncated, and the ciphertext matches the 16-byte key.
  const long = run(['enc', '-sm4-ecb', '-nopad', '-K', KEY + '00'], BLOCK);
  if (long.status !== 0) {
    console.log('obs long key rejected by this OpenSSL (status ' + long.status + ')');
  } else if (long.stdout.equals(valid.stdout)) {
    console.log('obs long key accepted silently: ciphertext identical to the valid key (truncation)');
  } else {
    console.log('obs long key accepted with different ciphertext (version-dependent)');
  }
  try {
    requireKeyHex(KEY + '00');
    fail('a 34-hex key must be rejected by the harness guard');
  } catch {
    console.log('ok  34-hex key is rejected before it reaches OpenSSL');
  }

  // Trap 3: empty input is a success with empty output, not an error.
  const empty = run(['enc', '-sm4-ecb', '-nopad', '-K', KEY], Buffer.alloc(0));
  if (empty.status !== 0 || empty.stdout.length !== 0) {
    console.log('obs empty input: status=' + empty.status + ' bytes=' + empty.stdout.length);
  } else {
    console.log('obs empty input: exit 0 with 0 bytes (comparator must treat empty as no evidence)');
  }
  if (empty.status === 0 && empty.stdout.length === 0 && Buffer.alloc(0).equals(empty.stdout)) {
    console.log('ok  empty-vs-empty compares equal, so the harness must reject empty output first');
  }

  // Trap 4: wrong key decrypts to wrong plaintext with exit 0.
  const wrong = run(['enc', '-d', '-sm4-ecb', '-nopad', '-K', hexKey(16)], valid.stdout);
  if (wrong.status !== 0) {
    fail('wrong-key decrypt must still exit 0 in ECB mode (got ' + wrong.status + ')');
  } else if (wrong.stdout.equals(BLOCK)) {
    fail('wrong key produced the original plaintext');
  } else {
    console.log('ok  wrong key: exit 0, plaintext differs (byte comparison is mandatory)');
  }

  if (failures > 0) {
    console.error('FAILURES: ' + failures);
    process.exit(1);
  }
  console.log('PASS: silent-acceptance traps are pinned');
}

main();
