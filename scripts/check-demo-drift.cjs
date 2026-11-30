// check-demo-drift.cjs — the browser bundle must be a function of the source.
// SPDX-License-Identifier: GPL-3.0-only
//
// www/demo/ml-kem-768.js is generated from packages/pqc-kem/src/ml-kem-768.js.
// Nothing stopped it from going stale: #786 changed the field layer and the
// bundle kept the old Barrett reducer until this gate existed. A stale bundle is
// not a build artifact problem, it is a shipped copy of the crypto with the
// previous generation of bugs.
//
//   node scripts/check-demo-drift.cjs          exit 1 on drift
//   node scripts/check-demo-drift.cjs --fix    rewrite the bundle, then exit 0
//   node scripts/check-demo-drift.cjs --smoke  also run a keygen/encaps/decaps
//                                              round-trip through the bundle
const fs = require('fs');
const path = require('path');
const { buildBrowserSource, SOURCE } = require('./build-demo.js');

const OUT = path.join(__dirname, '..', 'www', 'demo', 'ml-kem-768.js');

function firstDiff(a, b) {    const la = a.split('\n'), lb = b.split('\n');
    for (let i = 0; i < Math.max(la.length, lb.length); i++) {
        if (la[i] !== lb[i]) return { line: i + 1, committed: (la[i] || '<none>').slice(0, 100), fresh: (lb[i] || '<none>').slice(0, 100) };
    }
    return null;
}

const fresh = buildBrowserSource();if (!fs.existsSync(OUT)) {
    console.error('MISSING www/demo/ml-kem-768.js — run node scripts/build-demo.js');
    process.exit(1);
}
const committed = fs.readFileSync(OUT, 'utf8');

if (committed === fresh) {
    console.log('OK   www/demo/ml-kem-768.js matches packages/pqc-kem/src/ml-kem-768.js (' + Buffer.byteLength(fresh, 'utf8') + ' bytes)');
    if (process.argv.includes('--smoke')) smoke(committed);
    process.exit(0);
}

// Run the bundle the way the page does — an IIFE with no module system — and check
// that a keypair actually round-trips. Drift tells you the file is stale; this
// tells you it works.
function smoke(code) {
    const vm = require('vm');
    const pkgDir = path.dirname(SOURCE);
    const shim = (id) => require(id.startsWith('.') ? path.resolve(pkgDir, id) : id);
    const sandbox = {
        console, require: shim, crypto: require('crypto').webcrypto,
        Uint8Array, Int16Array, Uint16Array, Array, Math, Number, String, BigInt,
        TextEncoder, TextDecoder,
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'www/demo/ml-kem-768.js' });
    const M = sandbox.window.MLKEM768;
    if (!M) throw new Error('bundle did not expose window.MLKEM768');
    const kp = M.generateKeypair();
    const e = M.encapsulate(kp.publicKey);
    const got = M.decapsulate(kp.secretKey, e.ciphertext);
    const a = Buffer.from(got.sharedSecret ?? got);
    const b = Buffer.from(e.sharedSecret ?? e.ss);
    if (a.length !== 32 || a.length !== b.length || Buffer.compare(a, b) !== 0) {
        throw new Error('bundle round-trip mismatch');
    }
    console.log('OK   bundle round-trip: pk ' + kp.publicKey.length + ' / sk ' + kp.secretKey.length +
        ' / ct ' + e.ciphertext.length + ' / ss ' + a.length);
}
const d = firstDiff(committed, fresh);
console.error('DRIFT www/demo/ml-kem-768.js is not the current source');
if (d) {
    console.error('  first difference at line ' + d.line);
    console.error('  committed: ' + d.committed);
    console.error('  from source: ' + d.fresh);
}
if (process.argv.includes('--fix')) {
    fs.writeFileSync(OUT, fresh);
    console.log('rewrote www/demo/ml-kem-768.js');
    process.exit(0);
}
console.error('  fix: node scripts/build-demo.js');
process.exit(1);
