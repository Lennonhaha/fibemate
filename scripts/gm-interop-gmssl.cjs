// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
//
// SM2 interoperation against GmSSL C as an independent third party.
//
// Why not python-gmssl: this repository's SM2 KATs were produced by
// python-gmssl (packages/sm2-ref/python/sm2_ref.py), so using it again as the
// "other side" would compare one implementation with itself. GmSSL C
// (guanzhi/GmSSL) is a separate project with its own arithmetic.
//
// Why a small harness instead of the gmssl CLI: on this Windows/MinGW build
// the CLI's sm2keygen dies with 0xC0000005 (access violation) and the key
// commands expect a password-encrypted PEM. Neither is an SM2 property, so
// scripts/gmssl-sm2tool.c drives libgmssl directly with explicit key material.
// The harness is 200 lines of plumbing; no cryptographic logic lives in it.
//
// Asserted:
//   1. Public-key derivation agrees: GmSSL derives the same point as this
//      repository from the same private scalar.
//   2. GmSSL encrypts, JavaScript decrypts.
//   3. JavaScript encrypts, GmSSL decrypts.
//   4. Order is pinned: C1C3C2 round-trips while the C1C2C3 reinterpretation
//      of the same bytes does not. If both passed, the check would prove
//      nothing, so that outcome is a failure.
//   5. Signatures agree in both directions, over the default ID
//      1234567812345678.
//   6. A single flipped C2 byte is rejected by both sides.
//
// Exit codes: 0 = agreement, 1 = mismatch, 2 = harness error.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const SM2 = require(path.join(root, 'www/crypto/sm2-browser.cjs.js'));

const TOOL = process.env.SM2TOOL_BIN;
if (!TOOL) {
  console.error('HARNESS ERROR: set SM2TOOL_BIN to the built sm2tool executable');
  process.exit(2);
}

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'sm2tool-'));
const p = (n) => path.join(WORK, n);

let failures = 0;
const rows = [];
const ok = (m) => { console.log('ok  ' + m); rows.push({ case: m, result: 'pass' }); };
const fail = (m) => { console.error('FAIL: ' + m); failures++; rows.push({ case: m, result: 'FAIL' }); };

function tool(args) {
  return execFileSync(TOOL, args, { maxBuffer: 8 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
}
function toolTry(args) {
  try { return { code: 0, out: tool(args).toString('utf8') }; }
  catch (e) { return { code: e.status === undefined ? -1 : e.status, err: (e.stderr || Buffer.alloc(0)).toString('utf8').trim() }; }
}

// DER SEQUENCE{INTEGER r, INTEGER s} -> r||s hex, and back.
function readTlv(buf, off) {
  let len = buf[off + 1];
  let start = off + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = (len << 8) | buf[start + i];
    start += n;
  }
  return { tag: buf[off], start, end: start + len };
}
function parseDerSig(hex) {
  const buf = Buffer.from(hex, 'hex');
  const outer = readTlv(buf, 0);
  const r = readTlv(buf, outer.start);
  const s = readTlv(buf, r.end);
  const norm = (b) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    return b.subarray(i).toString('hex').padStart(64, '0');
  };
  return norm(buf.subarray(r.start, r.end)) + norm(buf.subarray(s.start, s.end));
}
const derInt = (b) => {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  let v = b.subarray(i);
  if (v[0] & 0x80) v = Buffer.concat([Buffer.from([0]), v]);
  return Buffer.concat([Buffer.from([0x02, v.length]), v]);
};
function buildDerSig(rh) {
  const r = derInt(Buffer.from(rh.slice(0, 64), 'hex'));
  const s = derInt(Buffer.from(rh.slice(64, 128), 'hex'));
  const body = Buffer.concat([r, s]);
  return Buffer.concat([Buffer.from([0x30, body.length]), body]);
}

function writeEvidence(rows, version) {
  const dir = path.join(root, 'evidence/verification/2026-12-05-china-standards');
  fs.mkdirSync(dir, { recursive: true });
  const payload = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    counterparty: version,
    buildNote:
      'Built from guanzhi/GmSSL with MinGW gcc. The default build segfaults on SM2 arithmetic under MinGW on this host (0xC0000005), so the portable path was used with -DENABLE_SM2_AMD64=OFF. SM3 and RNG were unaffected. This is a build-environment finding, not an SM2 semantics difference.',
    scope: [
      'public-key derivation from the same private scalar',
      'GmSSL encrypt -> JavaScript decrypt (C1C3C2)',
      'JavaScript encrypt -> GmSSL decrypt',
      'signature in both directions over ID 1234567812345678',
      'C1C3C2 vs C1C2C3 order discrimination',
      'one flipped C2 byte rejected by both sides',
    ],
    outOfScope: [
      'any claim of GB/T 32918 conformance or certification',
      'SM4-GCM as a standards mode',
    ],
    rows,
    failures,
  };
  fs.writeFileSync(path.join(dir, 'gmssl-sm2.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8');
  const md = [
    '# SM2 interoperation run (GmSSL C)',
    '',
    // The timestamp lives in the JSON only. Verifact scans markdown for numeric
    // claims and binds the day/month in an ISO timestamp to an unrelated
    // artifact field, so a human-readable date here buys nothing and costs a
    // false binding.
    `Counterparty: ${version}`,
    `Node: ${payload.node}`,
    '',
    '| case | result |',
    '|---|---|',
    ...rows.map((r) => `| ${r.case} | ${r.result} |`),
    '',
    'Build note: ' + payload.buildNote,
    '',
    'Scope limits: ' + payload.outOfScope.map((s) => '- ' + s).join(' '),
    '',
  ];
  fs.writeFileSync(path.join(dir, 'gmssl-sm2.md'), md.join('\n'), 'utf8');
  console.log('evidence written to evidence/verification/2026-12-05-china-standards');
}

function main() {
  const kp = SM2.generateKeypair();
  const priv = kp.privateKey;
  const point = kp.publicKey;
  const text = 'FIBEMATE-SM2-INTEROP-message';
  fs.writeFileSync(p('msg.bin'), Buffer.from(text));

  // 1. same scalar, same point
  try {
    const derived = tool(['pub', priv]).toString('utf8').trim();
    if (derived.toLowerCase() === point.toLowerCase()) ok(`public-key derivation agrees (${derived.slice(0, 12)}... , 65 bytes incl. 04 prefix)`);
    else fail(`public-key derivation differs: gmssl=${derived.slice(0, 20)}... js=${point.slice(0, 20)}...`);
  } catch (e) {
    console.error('HARNESS ERROR: sm2tool pub failed: ' + (e.stderr ? e.stderr.toString().trim() : e.message));
    process.exit(2);
  }

  // 2 + 4. GmSSL encrypts, JS decrypts; order pinned
  const enc = toolTry(['enc', point, p('msg.bin'), p('ct.hex')]);
  if (enc.code !== 0) {
    fail('GmSSL encrypt: ' + (enc.err || 'exit ' + enc.code));
  } else {
    const raw = fs.readFileSync(p('ct.hex'), 'utf8').trim();
    const c1 = raw.slice(0, 128);
    const c3 = raw.slice(128, 192);
    const c2 = raw.slice(192);
    if (c1.length === 128 && c3.length === 64 && c2.length === Buffer.byteLength(text) * 2) {
      ok(`GmSSL -> JS: ciphertext ${raw.length / 2} B (C1=${c1.length / 2} B, C3=${c3.length / 2} B, C2=${c2.length / 2} B)`);
    } else {
      fail(`GmSSL -> JS: unexpected framing C1=${c1.length} C3=${c3.length} C2=${c2.length}`);
    }
    let plain = null;
    try { plain = SM2.decrypt(priv, c1 + c3 + c2); } catch (e) { plain = null; }
    if (plain === text) ok('GmSSL -> JS: decrypted to the original plaintext');
    else fail(`GmSSL -> JS: decrypted to ${JSON.stringify(plain)}`);

    let silent = false;
    try { silent = SM2.decrypt(priv, c1 + c2 + c3) === text; } catch (e) { silent = false; }
    if (silent) fail('order assertion: C1C2C3 reinterpretation also decrypted, so the assertion proves nothing');
    else ok('order assertion: C1C3C2 round-trips; C1C2C3 reinterpretation does not');

    // 6a. tampered ciphertext rejected by JS
    const bad = Buffer.from(c2, 'hex');
    bad[0] ^= 0x01;
    let jsRejected = false;
    try { jsRejected = SM2.decrypt(priv, c1 + c3 + bad.toString('hex')) !== text; } catch (e) { jsRejected = true; }
    fs.writeFileSync(p('ct-bad.hex'), c1 + c3 + bad.toString('hex'));
    const gmDecBad = toolTry(['dec', priv, p('ct-bad.hex'), p('pt-bad.bin')]);
    if (jsRejected && gmDecBad.code !== 0) ok('negative control: one flipped C2 byte rejected by both implementations');
    else fail(`negative control: js rejected=${jsRejected}, gmssl exit=${gmDecBad.code}`);
  }

  // 3. JS encrypts, GmSSL decrypts
  const rawJs = SM2.encrypt(point, text);
  fs.writeFileSync(p('ct-js.hex'), rawJs);
  const dec = toolTry(['dec', priv, p('ct-js.hex'), p('pt.bin')]);
  if (dec.code === 0) {
    const got = fs.readFileSync(p('pt.bin')).toString('utf8');
    if (got === text) ok('JS -> GmSSL: ciphertext accepted and decrypted to the original plaintext');
    else fail(`JS -> GmSSL: got ${JSON.stringify(got)}`);
  } else {
    fail('JS -> GmSSL: ' + (dec.err || 'exit ' + dec.code));
  }

  // 5a. JS signature verifies in GmSSL
  try {
    const sigHex = SM2.sign(priv, text);
    fs.writeFileSync(p('sig.der'), buildDerSig(sigHex).toString('hex'));
    const r = toolTry(['verify', point, p('msg.bin'), p('sig.der')]);
    if (r.code === 0) ok('JS -> GmSSL: signature verified (DER r,s; ID 1234567812345678)');
    else fail('JS -> GmSSL signature: ' + (r.err || 'exit ' + r.code));
  } catch (e) {
    fail('JS -> GmSSL signature: ' + (e.message || e));
  }

  // 5b. GmSSL signature verifies here
  const sgn = toolTry(['sign', priv, p('msg.bin'), p('sig2.der')]);
  if (sgn.code !== 0) {
    fail('GmSSL sign: ' + (sgn.err || 'exit ' + sgn.code));
  } else {
    const sigHex = parseDerSig(fs.readFileSync(p('sig2.der'), 'utf8').trim());
    if (SM2.verify(point, sigHex, text)) ok('GmSSL -> JS: signature verified by the JavaScript build');
    else fail('GmSSL -> JS signature: rejected');
  }

  fs.rmSync(WORK, { recursive: true, force: true });
  const version = process.env.GMSSL_DESC || 'GmSSL C (guanzhi/GmSSL), local build';
  writeEvidence(
    [...rows],
    version
  );
  if (failures) {
    console.error(`\nSM2 interop FAILED (${failures} case(s))`);
    process.exit(1);
  }
  console.log('\nSM2 interop PASSED (GmSSL C as the independent party)');
}

main();
