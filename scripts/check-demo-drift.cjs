// check-demo-drift.cjs — the served browser bundles must be a function of the source.
// SPDX-License-Identifier: GPL-3.0-only
//
// Two files are served from packages/pqc-kem/src/ml-kem-768.js:
//
//   www/demo/ml-kem-768.js    (demo page, import())
//   www/crypto/ml-kem-768.js  (<script src> on the quickstart and hybrid pages,
//                              window.MLKEM768 in hybrid-kem-client.js, bench import())
//
// Both are checked. The crypto one used to be hand-maintained and had drifted into a
// third implementation with its own Barrett reducer — a stale bundle is not a build
// artifact problem, it is a shipped copy of the crypto with the previous generation
// of bugs.
//
//   node scripts/check-demo-drift.cjs          exit 1 on drift
//   node scripts/check-demo-drift.cjs --fix    rewrite both bundles, then exit 0
//   node scripts/check-demo-drift.cjs --smoke  also run a keygen/encaps/decaps
//                                              round-trip through the bundle
//   node scripts/check-demo-drift.cjs --self-test  prove the gate can fail
const fs = require('fs');
const path = require('path');
const { buildBrowserSource, assertStrictShape, SOURCE, TARGETS, REF_TARGETS, STAMP_TARGETS, hash12, rewriteVersionRefs, checkVersionRefs, stampToken, checkToken } = require('./build-demo.js');

function rel(p) { return path.relative(path.join(__dirname, '..'), p).split(path.sep).join('/'); }

// A gate that cannot be shown to fail is decoration. Both checks below are negative
// first: feed them the exact defect they exist for and require a throw.
if (process.argv.includes('--self-test')) {
    const good = buildBrowserSource();
    assertStrictShape(good);
    let fails = 0;
    const report = (conditional, label) => { console.log((conditional ? 'PASS' : 'FAIL') + '  ' + label); if (!conditional) fails++; };

    // 1. The strict-shape guard catches a demoted directive (the #787 defect).
    const demoted = good.replace("(function() {\n'use strict';\n", '(function() {\n');
    if (demoted === good) { console.error('SELF-TEST FAIL: could not build a demoted bundle'); process.exit(1); }
    let caught = false;
    try { assertStrictShape(demoted); } catch (_) { caught = true; }
    report(caught, 'strict-shape guard rejects a demoted directive');

    // 2. The guard also catches a second directive (means the source was not
    //    stripped cleanly, so one of them is inert).
    const doubled = good.replace("(function() {\n'use strict';\n", "(function() {\n'use strict';\n'use strict';\n");
    caught = false;
    try { assertStrictShape(doubled); } catch (_) { caught = true; }
    report(caught, 'strict-shape guard rejects a duplicate directive');

    // 3. The drift detector is not blind: one byte of difference must be reported,
    //    and at the right line.
    const mutated = good.replace('function byteEncode', 'function byteEncodeX');
    const d = firstDiff(good, mutated);
    const wantLine = good.split('\n').findIndex((l) => l.includes('function byteEncode')) + 1;
    report(!!d && d.line === wantLine, 'drift detector reports the first differing line (' + (d ? d.line : 'none') + ' vs ' + wantLine + ')');

    // 4. Every served copy is covered. If someone adds a third path to TARGETS and
    //    forgets the gate, this notices the gate is checking the ones it knows.
    report(TARGETS.length >= 2 && TARGETS.every((t) => fs.existsSync(t)),
        'the gate covers every served copy (' + TARGETS.map(rel).join(', ') + ')');

    // 5. A reference with no ?v= is the cache bug this gate exists for: immutable +
    //    unchanged URL means a month of old bytes. It must be reported, not fixed silently.
    const noV = '<script src="./crypto/ml-kem-768.js"></script>';
    report(checkVersionRefs(noV, 'abcdef123456').length === 1, 'version gate reports a reference with no ?v=');

    // 6. A reference still carrying the previous hard-coded hash is the same defect
    //    wearing a disguise.
    const staleV = '<script src="https://fibemate.net/crypto/ml-kem-768.js?v=1780170397"></script>';
    report(checkVersionRefs(staleV, 'abcdef123456').length === 1, 'version gate reports a stale ?v=');

    // 7. The current hash passes, and a sentence that merely names the file (the
    //    homepage evidence list) is not a reference and must not be flagged.
    const okV = '<script src="/crypto/ml-kem-768.js?v=abcdef123456"></script>' +
        '\n<li>ml-kem-768.js &mdash; 4ee3d9b3...</li>';
    report(checkVersionRefs(okV, 'abcdef123456').length === 0, 'version gate accepts the current hash and ignores prose');

    // 8. The homepage stamps only the current-hash region. A marker still holding the
    //    previous build's hash is exactly the "historical record read as current" bug.
    const staleToken = '存证快照 4ee3d9b3… · 当前 <!--kem-bundle-hash-->111111111111<!--/kem-bundle-hash-->';
    report(checkToken(staleToken, 'abcdef123456').length === 1, 'hash marker gate reports a stale current-hash');
    const okToken = '存证快照 4ee3d9b3… · 当前 <!--kem-bundle-hash-->abcdef123456<!--/kem-bundle-hash-->';
    report(checkToken(okToken, 'abcdef123456').length === 0, 'hash marker gate accepts the current hash');

    process.exit(fails ? 1 : 0);
}

function firstDiff(a, b) {
    const la = a.split('\n'), lb = b.split('\n');
    for (let i = 0; i < Math.max(la.length, lb.length); i++) {
        if (la[i] !== lb[i]) return { line: i + 1, committed: (la[i] || '<none>').slice(0, 100), fresh: (lb[i] || '<none>').slice(0, 100) };
    }
    return null;
}

// Run the bundle the way the page does — an IIFE with no module system — and check
// that a keypair actually round-trips. Drift tells you the file is stale; this
// tells you it works. No require() shim: a browser has none, and handing one over
// is how the bundle's `require('./params')` stayed invisible.
function smoke(code) {
    const vm = require('vm');
    const sandbox = {
        console, crypto: require('crypto').webcrypto,
        Uint8Array, Int16Array, Uint16Array, Array, Math, Number, String, BigInt,
        TextEncoder, TextDecoder,
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'bundle' });
    const M = sandbox.window.MLKEM768;
    if (!M) throw new Error('bundle did not expose window.MLKEM768');
    if (typeof M.keygen === 'function') throw new Error('bundle still exports the legacy keygen alias');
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

    // The round-trip above only proves the bundle agrees with itself. Compare it to
    // the package on the same deterministic inputs: in this sandbox there is no
    // require('crypto'), so the bundle must be reaching SHA-3 through @noble — the
    // path a browser takes and the one that was broken before.
    const pkg = require(SOURCE);
    const d = new Uint8Array(32).fill(1), z = new Uint8Array(32).fill(2), m = new Uint8Array(32).fill(3);
    const kb = M.generateKeypairDerand(d, z), kpkg = pkg.generateKeypairDerand(d, z);
    if (Buffer.compare(Buffer.from(kb.publicKey), Buffer.from(kpkg.publicKey)) !== 0) throw new Error('bundle pk != package pk');
    if (Buffer.compare(Buffer.from(kb.secretKey), Buffer.from(kpkg.secretKey)) !== 0) throw new Error('bundle sk != package sk');
    const eb = M.encapsulateDerand(kb.publicKey, m), ep = pkg.encapsulateDerand(kb.publicKey, m);
    if (Buffer.compare(Buffer.from(eb.ciphertext), Buffer.from(ep.ciphertext)) !== 0) throw new Error('bundle ct != package ct');
    if (Buffer.compare(Buffer.from(eb.sharedSecret), Buffer.from(ep.sharedSecret)) !== 0) throw new Error('bundle ss != package ss');
    console.log('OK   bundle == package on a deterministic vector (pk/sk/ct/ss byte-identical, @noble SHA-3 path)');
}

const fresh = buildBrowserSource();
let drifted = 0;
const ROOT = path.join(__dirname, '..');

for (const target of TARGETS) {
    const name = rel(target);
    if (!fs.existsSync(target)) {
        console.error('MISSING ' + name + ' — run node scripts/build-demo.js');
        drifted++;
        continue;
    }
    const committed = fs.readFileSync(target, 'utf8');
    if (committed === fresh) {
        console.log('OK   ' + name + ' matches packages/pqc-kem/src/ml-kem-768.js (' + Buffer.byteLength(fresh, 'utf8') + ' bytes)');
        if (process.argv.includes('--smoke')) smoke(committed);
        continue;
    }
    drifted++;
    const d = firstDiff(committed, fresh);
    console.error('DRIFT ' + name + ' is not the current source');
    if (d) {
        console.error('  first difference at line ' + d.line);
        console.error('  committed: ' + d.committed);
        console.error('  from source: ' + d.fresh);
    }
}

// The bytes can be current and the URL stale: `Cache-Control: immutable` keys on the
// URL, so a returning visitor keeps whatever ?v= pointed at a month ago. Check the
// references, not just the files.
for (const ref of REF_TARGETS) {
    const file = path.join(ROOT, ref.file);
    const bundle = path.join(ROOT, ref.bundle);
    if (!fs.existsSync(file) || !fs.existsSync(bundle)) {
        console.error('MISSING ' + (fs.existsSync(file) ? rel(bundle) : ref.file));
        drifted++;
        continue;
    }
    const hash = hash12(fs.readFileSync(bundle));
    const problems = checkVersionRefs(fs.readFileSync(file, 'utf8'), hash);
    if (!problems.length) {
        console.log('OK   ' + ref.file + ' -> ' + ref.bundle + '?v=' + hash);
        continue;
    }
    drifted++;
    for (const p of problems) {
        console.error('DRIFT ' + ref.file + ':' + p.line + ' loads ' + p.ref + ' as ' + p.found + ', content hash is ?v=' + hash);
    }
}

for (const stamp of STAMP_TARGETS) {
    const file = path.join(ROOT, stamp.file);
    const bundle = path.join(ROOT, stamp.bundle);
    if (!fs.existsSync(file) || !fs.existsSync(bundle)) {
        console.error('MISSING ' + stamp.file);
        drifted++;
        continue;
    }
    const hash = hash12(fs.readFileSync(bundle));
    const problems = checkToken(fs.readFileSync(file, 'utf8'), hash);
    if (!problems.length) {
        console.log('OK   ' + stamp.file + ' current-hash marker == ' + hash);
        continue;
    }
    drifted++;
    for (const p of problems) {
        console.error('DRIFT ' + stamp.file + ':' + p.line + ' shows current hash ' + p.found + ', actual is ' + hash);
    }
}

if (!drifted) process.exit(0);

if (process.argv.includes('--fix')) {
    for (const target of TARGETS) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, fresh);
        console.log('rewrote ' + rel(target));
    }
    // Second pass: the hashes above are only correct after the bytes are on disk.
    const freshHash = new Map();
    for (const target of TARGETS) freshHash.set(rel(target), hash12(fs.readFileSync(target)));
    for (const ref of REF_TARGETS) {
        const file = path.join(ROOT, ref.file);
        const { html, count } = rewriteVersionRefs(fs.readFileSync(file, 'utf8'), freshHash.get(ref.bundle));
        if (count) fs.writeFileSync(file, html);
        console.log('stamped ' + count + ' reference(s) in ' + ref.file);
    }
    for (const stamp of STAMP_TARGETS) {
        const file = path.join(ROOT, stamp.file);
        const { html, count } = stampToken(fs.readFileSync(file, 'utf8'), freshHash.get(stamp.bundle));
        if (count) fs.writeFileSync(file, html);
        console.log('stamped ' + count + ' current-hash marker(s) in ' + stamp.file);
    }
    process.exit(0);
}
console.error('  fix: node scripts/build-demo.js');
process.exit(1);
