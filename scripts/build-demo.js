// build-demo.js — Generate the browser builds of ML-KEM-768.
// SPDX-License-Identifier: GPL-3.0-only
//
// One source (packages/pqc-kem/src/ml-kem-768.js), two served copies:
//
//   www/demo/ml-kem-768.js    loaded by www/demo/index.html via import()
//   www/crypto/ml-kem-768.js  loaded by <script src> on mlkem-quickstart.html and
//                             pqc-hybrid-e2e.html, by window.MLKEM768 inside
//                             hybrid-kem-client.js, and by import() in the bench
//
// www/crypto/ml-kem-768.js used to be a hand-written third implementation: its own
// Keccak, its own Barrett reducer, its own byteEncode with two `% Q` per coefficient.
// Every constant-time fix in #786-#788 applied to a file the site did not serve on
// that path, and nothing compared the two. Both copies are now generated, and
// check-demo-drift.cjs fails if either drifts from this source.
//
// Both copies are classic scripts that assign window.MLKEM768. `await import(...)`
// of such a file evaluates it (so the global appears) but yields an empty module
// namespace — importers must read window.MLKEM768, not the namespace.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SOURCE = path.join(__dirname, '..', 'packages/pqc-kem/src/ml-kem-768.js');
const PARAMS = path.join(__dirname, '..', 'packages/pqc-kem/src/params.js');
const NOBLE_SHA3 = path.join(__dirname, 'vendor', 'noble-sha3.browser.js');

// Every path that is served. Order is the order the drift gate reports in.
const TARGETS = [
    path.join(__dirname, '..', 'www', 'demo', 'ml-kem-768.js'),
    path.join(__dirname, '..', 'www', 'crypto', 'ml-kem-768.js'),
];

// The bundle is served with `Cache-Control: public, max-age=2592000, immutable`, so
// the URL is the cache key: if the query string does not change, a returning visitor
// keeps the old bytes for a month and never even revalidates. A hard-coded ?v= is
// therefore the same defect as no ?v= at all — it just hides longer. Every reference
// gets the content hash of the file it loads, and scripts/check-demo-drift.cjs fails
// when one of them is stale.
const REF_TARGETS = [
    { file: 'www/mlkem-quickstart.html', bundle: 'www/crypto/ml-kem-768.js' },
    { file: 'www/pqc-hybrid-e2e.html', bundle: 'www/crypto/ml-kem-768.js' },
    { file: 'www/crypto/test-ml-kem-kat.html', bundle: 'www/crypto/ml-kem-768.js' },
    { file: 'www/demo/index.html', bundle: 'www/demo/ml-kem-768.js' },
    { file: 'www/bench/wasm-bench.html', bundle: 'www/crypto/ml-kem-768.js' },
];

// Only <script src> and import() load the bundle; a sentence that mentions the file
// name (the homepage evidence list does) must never be rewritten.
const REF_PATTERNS = [
    /(src=["'])([^"']*?ml-kem-768\.js)(\?v=[0-9a-f]+)?(["'])/g,
    /(import\(\s*['"])([^"']*?ml-kem-768\.js)(\?v=[0-9a-f]+)?(['"]\s*\))/g,
];

// The homepage evidence list is a 2026-05-29 snapshot. Its hashes are history and must
// stay that way; the current bytes are stamped between the markers so the two do not
// share one string that is read as "current evidence" and is wrong.
const STAMP_TARGETS = [{ file: 'www/index.html', bundle: 'www/crypto/ml-kem-768.js' }];
const STAMP_RE = /(<!--kem-bundle-hash-->)[0-9a-f]*(<!--\/kem-bundle-hash-->)/g;

function hash12(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
}

function rewriteVersionRefs(html, hash) {
    let count = 0;
    let out = html;
    for (const source of REF_PATTERNS) {
        out = out.replace(new RegExp(source.source, 'g'), (m, head, ref, _v, tail) => {
            count++;
            return head + ref + '?v=' + hash + tail;
        });
    }
    return { html: out, count };
}

function stampToken(html, hash) {
    let count = 0;
    const out = html.replace(STAMP_RE, (m, open, close) => { count++; return open + hash + close; });
    return { html: out, count };
}

function checkToken(html, hash) {
    const problems = [];
    html.split('\n').forEach((line, i) => {
        const rx = new RegExp(STAMP_RE.source, 'g');
        let m;
        while ((m = rx.exec(line)) !== null) {
            const found = line.slice(m.index + m[1].length, m.index + m[0].length - m[2].length);
            if (found !== hash) problems.push({ line: i + 1, found: found || '(empty)' });
        }
    });
    return problems;
}

// Pure so --self-test can prove it fails on a stale reference.
function checkVersionRefs(html, hash) {
    const problems = [];
    html.split('\n').forEach((line, i) => {
        for (const source of REF_PATTERNS) {
            const rx = new RegExp(source.source, 'g');
            let m;
            while ((m = rx.exec(line)) !== null) {
                if (m[3] !== '?v=' + hash) {
                    problems.push({ line: i + 1, ref: m[2], found: m[3] || '(none)' });
                }
            }
        }
    });
    return problems;
}

// Browser Buffer polyfill
const polyfill = `
// Browser Buffer polyfill (Node.js built-in in original source)
if (typeof Buffer === 'undefined') {
  window.Buffer = {
    from(data, enc) {
      if (Array.isArray(data) || data instanceof Uint8Array) return new Uint8Array(data);
      if (typeof data === 'string' && enc === 'hex') {
        const bytes = new Uint8Array(data.length / 2);
        for (let i = 0; i < data.length; i += 2) bytes[i / 2] = parseInt(data.slice(i, i + 2), 16);
        return bytes;
      }
      if (data instanceof Uint8Array || data instanceof ArrayBuffer) return new Uint8Array(data);
      return new Uint8Array(data);
    },
    concat(arrs) {
      let total = 0;
      for (const a of arrs) total += a.length;
      const out = new Uint8Array(total);
      let off = 0;
      for (const a of arrs) { out.set(a, off); off += a.length; }
      return out;
    },
    compare(a, b) {
      if (a.length !== b.length) return a.length - b.length;
      for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) return a[i] - b[i]; }
      return 0;
    },
    alloc(n) { return new Uint8Array(n); }
  };
}

// Browser Int16Array polyfill (just in case)
if (typeof Int16Array === 'undefined') { window.Int16Array = Int16Array; }
`;

// Pure: same input always yields the same string, so the drift gate can compare
// the committed file against it without writing anything.
function buildBrowserSource() {
    const src = fs.readFileSync(SOURCE, 'utf8');
    // The source opens with `const { getParams, ... } = require('./params')`, which
    // is a ReferenceError in a browser. Nothing noticed, because the smoke test used
    // to hand the bundle a require() shim — it was testing Node with a browser
    // costume. params.js is self-contained, so inline it and make require() resolve
    // exactly that one specifier; every other id throws, which is what the source's
    // own guarded try/catch around crypto/@noble expects.
    const params = fs.readFileSync(PARAMS, 'utf8');
    // ...and there is no SHA-3 in a browser at all, which is why the package refuses
    // to fall back and why a third hand-written Keccak existed in www/. The vendored
    // @noble/hashes/sha3 IIFE (scripts/vendor-noble-sha3.cjs) is the backend the
    // shim resolves.
    const nobleSha3 = fs.readFileSync(NOBLE_SHA3, 'utf8');
    // The source opens with 'use strict'. Copying it as-is puts that string after
    // the polyfill block, where it is no longer a directive and does nothing —
    // CodeQL flagged exactly that (js/useless-expression) on the generated file.
    // Hoist it to the top of the IIFE so the bundle actually runs strict.
    const body = src.replace(/^[\s\S]*?(['"])use strict\1;?\n/m, (m) => m.replace(/(['"])use strict\1;?\n/, ''));
    const out = ''
        + '// SPDX-License-Identifier: GPL-3.0-only\n'
        + '// ML-KEM-768 (FIPS 203) — Browser-compatible standalone\n'
        + '// Auto-generated from packages/pqc-kem/src/ml-kem-768.js — do not edit\n'
        + '(function() {\n'
        + "'use strict';\n"
        + polyfill
        + '// params.js and @noble/hashes/sha3, inlined (see scripts/build-demo.js)\n'
        + 'const __params = (function () {\n'
        + '  const module = { exports: {} };\n'
        + '  (function (module, exports) {\n'
        + params
        + '\n  })(module, module.exports);\n'
        + '  return module.exports;\n'
        + '})();\n'
        + nobleSha3
        + 'function require(id) {\n'
        + "  if (id === './params' || id === './params.js') return __params;\n"
        + "  if (id === '@noble/hashes/sha3.js' || id === '@noble/hashes/sha3') return __nobleSha3;\n"
        + '  throw new Error(\'module not available in the browser bundle: \' + id);\n'
        + '}\n'
        + body
        // Guarded: scripts/kat-quick.js does require('www/crypto/ml-kem-768.js') in
        // Node and reads the module exports, and an unguarded window assignment was
        // a ReferenceError there (KAT-Regression caught it on the first PR that
        // generated the file). A browser bundle that cannot be required is still a
        // browser bundle; one that cannot be read by the KAT harness is a dead gate.
        + 'if (typeof window !== \'undefined\') window.MLKEM768 = MLKEM768;\n'
        + 'if (typeof module !== \'undefined\' && module.exports) module.exports = MLKEM768;\n'
        + '})();\n';

    // Check the shape, not the intent. Reordering the polyfill is a one-line edit
    // that silently demotes 'use strict' to a dead expression, and the last time
    // it happened CodeQL found it on a PR hours later — after the bundle had been
    // shipping non-strict. So: build fails here instead.
    assertStrictShape(out);
    return out;
}

// Exported so the drift gate can prove this check can fail (--self-test).
function assertStrictShape(out) {
    const lines = out.split('\n');
    const open = lines.findIndex((l) => l.startsWith('(function()'));
    const directives = lines.filter((l) => /^(['"])use strict\1;?$/.test(l)).length;
    if (open < 0 || lines[open + 1] !== "'use strict';") {
        throw new Error('demo bundle: first statement of the IIFE must be \'use strict\'');
    }
    if (directives !== 1) {
        throw new Error('demo bundle: expected exactly one \'use strict\' directive, found ' + directives);
    }
}

function main() {
    const browserSrc = buildBrowserSource();
    for (const target of TARGETS) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, browserSrc);
        console.log(`built ${path.relative(path.join(__dirname, '..'), target)} (${browserSrc.length} bytes)`);
    }

    // Stamp every reference with the hash of the file it actually loads.
    const root = path.join(__dirname, '..');
    const hashes = new Map();
    for (const t of TARGETS) hashes.set(path.relative(root, t).split(path.sep).join('/'), hash12(fs.readFileSync(t)));
    for (const ref of REF_TARGETS) {
        const file = path.join(root, ref.file);
        const hash = hashes.get(ref.bundle);
        if (!hash) { console.error('no hash for ' + ref.bundle); process.exitCode = 1; continue; }
        const before = fs.readFileSync(file, 'utf8');
        const { html, count } = rewriteVersionRefs(before, hash);
        if (count === 0) { console.error('WARN no bundle reference found in ' + ref.file); continue; }
        if (html !== before) fs.writeFileSync(file, html);
        console.log(`stamped ${count} reference(s) in ${ref.file} with ?v=${hash}`);
    }

    for (const stamp of STAMP_TARGETS) {
        const file = path.join(root, stamp.file);
        const hash = hashes.get(stamp.bundle);
        if (!hash) { console.error('no hash for ' + stamp.bundle); process.exitCode = 1; continue; }
        const before = fs.readFileSync(file, 'utf8');
        const { html, count } = stampToken(before, hash);
        if (count === 0) { console.error('WARN no hash marker found in ' + stamp.file); continue; }
        if (html !== before) fs.writeFileSync(file, html);
        console.log(`stamped ${count} current-hash marker(s) in ${stamp.file} with ${hash}`);
    }
}

module.exports = { buildBrowserSource, assertStrictShape, SOURCE, TARGETS, REF_TARGETS, STAMP_TARGETS, hash12, rewriteVersionRefs, checkVersionRefs, stampToken, checkToken };
if (require.main === module) main();
