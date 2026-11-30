// build-demo.js — Generate browser-compatible ml-kem-768.js for /demo
// SPDX-License-Identifier: GPL-3.0-only
const fs = require('fs');
const path = require('path');

const SOURCE = path.join(__dirname, '..', 'packages/pqc-kem/src/ml-kem-768.js');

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
    // The source opens with 'use strict'. Copying it as-is puts that string after
    // the polyfill block, where it is no longer a directive and does nothing —
    // CodeQL flagged exactly that (js/useless-expression) on the generated file.
    // Hoist it to the top of the IIFE so the bundle actually runs strict.
    const body = src.replace(/^[\s\S]*?(['"])use strict\1;?\n/m, (m) => m.replace(/(['"])use strict\1;?\n/, ''));
    const out = ''
        + '// SPDX-License-Identifier: GPL-3.0-only\n'
        + '// ML-KEM-768 (FIPS 203) — Browser-compatible standalone\n'
        + '// Auto-generated from packages/pqc-kem/src/ml-kem-768.js\n'
        + '(function() {\n'
        + "'use strict';\n"
        + polyfill
        + body
            .replace('if(typeof module!==\'undefined\'&&module.exports)module.exports=MLKEM768;', '')
        + '\nwindow.MLKEM768 = MLKEM768;\n'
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
    const outDir = path.join(__dirname, '..', 'www', 'demo');
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'ml-kem-768.js'), browserSrc);
    console.log(`built www/demo/ml-kem-768.js (${browserSrc.length} bytes)`);
}

module.exports = { buildBrowserSource, assertStrictShape, SOURCE };
if (require.main === module) main();
