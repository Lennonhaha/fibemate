// SPDX-License-Identifier: GPL-3.0-only
// kat-verify-siggen.mjs — cross-check the public-API sigGen vectors against
// the noble ML-DSA bundle (external pure interface: 90 cases, deterministic +
// randomized with context and caller-supplied rnd).

import { readFileSync, readdirSync, writeFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const KAT_DIR = resolve(__dirname, '..', 'kat-vectors');

const bundle = readFileSync(resolve(__dirname, '..', '..', '..', 'www', 'noble-pq-bundle', 'ml-dsa.js'), 'utf8');
eval(bundle.replace('var __NOBLE_PQ__', 'globalThis.__NOBLE_PQ__'));
const noble = globalThis.__NOBLE_PQ__;

function h2b(hex) {
  const b = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) b[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  return b;
}

function cmpb(a, b) {
  if (a.length !== b.length) return { ok: false, la: a.length, lb: b.length };
  for (let i = 0; i < a.length; i++)
    if (a[i] !== b[i]) return { ok: false, off: i, ea: a[i], eb: b[i] };
  return { ok: true };
}

const SIG_LEN = { 4840: 'ML-DSA-44', 6618: 'ML-DSA-65', 9254: 'ML-DSA-87' };
const FN_MAP = { 'ML-DSA-44': noble.ml_dsa44, 'ML-DSA-65': noble.ml_dsa65, 'ML-DSA-87': noble.ml_dsa87 };

let signTotal = 0, signPass = 0, signFail = 0;
const log = [];

for (const file of readdirSync(KAT_DIR).filter(f => f.includes('siggen') && f.endsWith('.json'))) {
  const tests = JSON.parse(readFileSync(resolve(KAT_DIR, file), 'utf8'));
  if (!Array.isArray(tests)) continue;
  const complete = tests.filter(t => t.signature && t.signatureInterface === 'external' && t.preHash === 'pure');
  if (complete.length === 0) continue;
  const ps = SIG_LEN[complete[0].signature.length];
  const fn = FN_MAP[ps];
  if (!ps || !fn) { log.push(`${file}: SKIP (sig hex len=${complete[0].signature.length})`); continue; }

  log.push(`\n=== ${file} — ${complete.length} public-API SigGen vectors (${ps}) ===`);
  for (const t of complete) {
    signTotal++;
    try {
      const opts = { context: h2b(t.context), extraEntropy: t.deterministic ? false : h2b(t.rnd) };
      const gotSig = fn.sign(h2b(t.message), h2b(t.sk), opts);
      const { ok: signOk, off, ea, eb, la, lb } = cmpb(gotSig, h2b(t.signature));
      if (signOk) { signPass++; }
      else {
        signFail++;
        log.push(`  ✗ tcId=${t.tcId} sign ${off >= 0 ? `off=${off} 0x${ea.toString(16)}≠0x${eb.toString(16)}` : `len ${la}≠${lb}`}`);
      }
    } catch (e) {
      signFail++;
      log.push(`  ✗ tcId=${t.tcId} error: ${e.message}`);
    }
  }
  log.push(`  Sign: ${signPass}/${signTotal}`);
}

const summary = `\n${'='.repeat(50)}\nSigGen KAT: Sign ${signPass}/${signTotal} PASS\n${signFail === 0 ? '🎉 ALL public-API SigGen vectors byte-match noble!' : `⚠️ ${signFail} failures`}`;
log.push(summary);
console.log(log.join('\n'));

const out = resolve(__dirname, '..', 'noble-siggen-kat.log');
writeFileSync(out, log.join('\n'), 'utf8');
process.exit(signFail > 0 ? 1 : 0);
