// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
//
// SM3 / SM4 interoperation against OpenSSL 3.x as an independent party.
//
// Why OpenSSL is a legitimate counterpart here: www/crypto/sm3-browser.js and
// www/crypto/sm4-browser.js are pure JavaScript - no require(), no node:crypto,
// no BigInt64Array shortcuts - so OpenSSL is a different codebase, not the same
// library wearing a different hat. That is NOT true for SM2, whose reference in
// this repository is python-gmssl, the very thing that generated the KATs; SM2
// needs a third party (GmSSL C / Tongsuo / BouncyCastle) and is out of scope
// here.
//
// What this script does NOT claim:
//   - SM4-GCM is not a mode defined by GB/T 32907 (that standard covers the
//     block cipher and ECB/CBC/CTR/OFB/CFB). GCM here is an engineering
//     extension built on SM4, and its vectors in this repo are self-generated.
//     Nothing below turns GCM into a standards-conformance claim.
//   - Passing does not mean "conforms to GB/T 32905/32907". It means the tested
//     inputs produced identical bytes in two independent implementations.
//
// Exit codes: 0 = all comparisons matched, 1 = mismatch, 2 = harness error.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const SM3 = require(path.join(root, 'www/crypto/sm3-browser.js'));
const SM4 = require(path.join(root, 'www/crypto/sm4-browser.js'));

const OPENSSL = process.env.OPENSSL_BIN || 'openssl';
const ROUNDS_SM3 = Number(process.env.GM_INTEROP_SM3 || 200);
const ROUNDS_SM4 = Number(process.env.GM_INTEROP_SM4 || 100);
const EVIDENCE_DIR = path.join(root, 'evidence/verification/2026-12-05-china-standards');

let failures = 0;
const rows = [];

function fail(msg) {
  console.error('FAIL: ' + msg);
  failures++;
}

function openssl(args, input) {
  return execFileSync(OPENSSL, args, { input, maxBuffer: 8 << 20 });
}

function opensslVersion() {
  return String(openssl(['version'])).trim();
}

// --- SM3 -------------------------------------------------------------------
function checkSm3OfficialVectors() {
  const tv0 = SM3.digestHex('abc');
  const tv0Expected = '66c7f0f462eeedd9d1f2d46bdc10e4e24167c4875cf2f7a2297da02b8f4ba8e0';
  const tv1Hex =
    '6162636461626364616263646162636461626364616263646162636461626364' +
    '6162636461626364616263646162636461626364616263646162636461626364';
  const tv1 = SM3.digestHex(Buffer.from(tv1Hex, 'hex'));
  const tv1Expected = 'debe9ff92275b8a138604889c18e5a4d6fdb70e5387e5765293dcba39c0c5732';
  if (tv0 === tv0Expected) console.log('ok  SM3 GB/T 32905 TV0 ("abc") matches the published digest');
  else fail('SM3 TV0 mismatch');
  if (tv1 === tv1Expected) console.log('ok  SM3 GB/T 32905 TV1 (64 bytes) matches the published digest');
  else fail('SM3 TV1 mismatch');
  rows.push({ algorithm: 'SM3', case: 'GB/T 32905 TV0+TV1', result: tv0 === tv0Expected && tv1 === tv1Expected ? 'match' : 'MISMATCH' });
}

function checkSm3AgainstOpenssl() {
  let matched = 0;
  for (let i = 0; i < ROUNDS_SM3; i++) {
    const len = i % 97; // covers 0..96 bytes, straddling block boundaries
    const msg = crypto.randomBytes(len);
    const mine = SM3.digestHex(msg);
    const theirs = String(openssl(['dgst', '-sm3', '-binary'], msg)).length
      ? Buffer.from(openssl(['dgst', '-sm3', '-binary'], msg)).toString('hex')
      : '';
    if (mine === theirs) matched++;
    else if (matched === i) fail(`SM3 mismatch at round ${i} (len=${len}): mine=${mine} openssl=${theirs}`);
  }
  if (matched !== ROUNDS_SM3) fail(`SM3: only ${matched}/${ROUNDS_SM3} matched`);
  else console.log(`ok  SM3: ${matched}/${ROUNDS_SM3} random inputs (0..96 bytes) identical to openssl dgst -sm3`);
  rows.push({ algorithm: 'SM3', case: `${ROUNDS_SM3} random inputs vs openssl`, result: `${matched}/${ROUNDS_SM3}` });
}

// --- SM4 core --------------------------------------------------------------
function checkSm4OfficialVector() {
  const key = Buffer.from('0123456789abcdeffedcba9876543210', 'hex');
  const pt = Buffer.from('0123456789abcdeffedcba9876543210', 'hex');
  const expected = '681edf34d206965e86b3e94f536e4246';
  const mine = Buffer.from(SM4.encryptBlock(key, pt)).toString('hex');
  if (mine === expected) console.log('ok  SM4 GB/T 32907 Appendix A.1 single-block vector matches');
  else fail(`SM4 official vector: got ${mine}, expected ${expected}`);
  rows.push({ algorithm: 'SM4', case: 'GB/T 32907 A.1 single block', result: mine === expected ? 'match' : 'MISMATCH' });
}

function checkSm4AgainstOpenssl() {
  let matched = 0;
  for (let i = 0; i < ROUNDS_SM4; i++) {
    const key = crypto.randomBytes(16);
    const block = crypto.randomBytes(16);
    const mine = Buffer.from(SM4.encryptBlock(key, block)).toString('hex');
    const theirs = Buffer.from(
      openssl(['enc', '-sm4-ecb', '-nopad', '-K', key.toString('hex')], block)
    ).toString('hex');
    if (mine === theirs) matched++;
    else if (matched === i) fail(`SM4 block mismatch at round ${i}: mine=${mine} openssl=${theirs}`);
  }
  if (matched !== ROUNDS_SM4) fail(`SM4: only ${matched}/${ROUNDS_SM4} matched`);
  else console.log(`ok  SM4 core: ${matched}/${ROUNDS_SM4} random key/block pairs identical to openssl enc -sm4-ecb -nopad`);
  rows.push({ algorithm: 'SM4', case: `${ROUNDS_SM4} random blocks vs openssl ecb`, result: `${matched}/${ROUNDS_SM4}` });
}

// --- negative controls -----------------------------------------------------
function checkNegatives() {
  // A single flipped bit must change the SM3 digest.
  const msg = Buffer.from('negative-control-message');
  const h1 = SM3.digestHex(msg);
  const tampered = Buffer.from(msg);
  tampered[0] ^= 0x01;
  const h2 = SM3.digestHex(tampered);
  if (h1 !== h2) console.log('ok  SM3: flipping one bit changes the digest (no silent pass-through)');
  else fail('SM3: digest unchanged after a one-bit flip');

  // A flipped ciphertext byte or tag must make GCM decryption fail loudly.
  const key = crypto.randomBytes(16).toString('hex');
  const iv = crypto.randomBytes(12).toString('hex');
  const enc = SM4.encrypt('tamper-probe', key, iv);
  let caughtCt = false;
  let caughtTag = false;
  try {
    const ct = Buffer.from(enc.ct !== undefined ? enc.ct : enc.ciphertext, 'hex');
    ct[0] ^= 0x01;
    SM4.decrypt(ct.toString('hex'), key, iv, enc.tag);
  } catch (e) {
    caughtCt = true;
  }
  try {
    const tag = Buffer.from(enc.tag, 'hex');
    tag[0] ^= 0x01;
    SM4.decrypt(enc.ct !== undefined ? enc.ct : enc.ciphertext, key, iv, tag.toString('hex'));
  } catch (e) {
    caughtTag = true;
  }
  if (caughtCt && caughtTag) console.log('ok  SM4-GCM: tampered ciphertext and tampered tag both rejected');
  else fail(`SM4-GCM tamper rejection: ciphertext=${caughtCt} tag=${caughtTag}`);

  rows.push({ algorithm: 'SM3', case: 'one-bit flip changes digest', result: h1 !== h2 ? 'rejected' : 'MISMATCH' });
  rows.push({ algorithm: 'SM4-GCM', case: 'tampered ciphertext + tag', result: caughtCt && caughtTag ? 'rejected' : 'MISMATCH' });
}

function writeEvidence(version) {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const payload = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    openssl: version,
    counterparty: 'OpenSSL (independent implementation; FIBEMATE SM3/SM4 are pure JavaScript)',
    scope: ['SM3 digest', 'SM4 block cipher (ECB single block)', 'SM4-GCM tamper rejection'],
    outOfScope: [
      'SM2 (reference implementation here is python-gmssl, which generated the KATs; needs GmSSL C / Tongsuo / BouncyCastle)',
      'SM4-GCM vs third party (no OpenSSL CLI AEAD path; pending GmSSL C)',
      'any statement of GB/T conformance - passing means identical bytes on tested inputs only',
    ],
    rounds: { sm3: ROUNDS_SM3, sm4: ROUNDS_SM4 },
    rows,
    failures,
  };
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'openssl-interop.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8');
  const lines = [
    '# OpenSSL interoperation run (SM3 / SM4 core)',
    '',
    // Timestamp kept in the JSON only: verifact binds the day/month inside an
    // ISO timestamp to unrelated artifact fields, which produces a false
    // drift finding that says nothing about these results.
    `${version}`,
    `Node: ${payload.node}`,
    '',
    '| algorithm | case | result |',
    '|---|---|---|',
    ...rows.map((r) => `| ${r.algorithm} | ${r.case} | ${r.result} |`),
    '',
    'Scope limits: ' + payload.outOfScope.map((s) => '- ' + s).join(' '),
    '',
  ];
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'openssl-interop.md'), lines.join('\n'), 'utf8');
  console.log(`evidence written to ${path.relative(root, EVIDENCE_DIR)}`);
}

function main() {
  let version = 'unavailable';
  try {
    version = opensslVersion();
  } catch (e) {
    console.error('HARNESS ERROR: openssl not runnable: ' + e.message);
    process.exit(2);
  }
  console.log(`counterparty: ${version}`);

  checkSm3OfficialVectors();
  checkSm3AgainstOpenssl();
  checkSm4OfficialVector();
  checkSm4AgainstOpenssl();
  checkNegatives();
  writeEvidence(version);

  if (failures) {
    console.error(`\ninterop FAILED (${failures} check(s))`);
    process.exit(1);
  }
  console.log('\ninterop PASSED (scope limited to SM3 and the SM4 core; see report)');
}

main();
