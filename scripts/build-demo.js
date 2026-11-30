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

const SOURCE = path.join(__dirname, '..', 'packages/pqc-kem/src/ml-kem-768.js');
const PARAMS = path.join(__dirname, '..', 'packages/pqc-kem/src/params.js');
const NOBLE_SHA3 = path.join(__dirname, 'vendor', 'noble-sha3.browser.js');

// Every path that is served. Order is the order the drift gate reports in.
const TARGETS = [
    path.join(__dirname, '..', 'www', 'demo', 'ml-kem-768.js'),
    path.join(__dirname, '..', 'www', 'crypto', 'ml-kem-768.js'),
];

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
}

module.exports = { buildBrowserSource, assertStrictShape, SOURCE, TARGETS };
if (require.main === module) main();
