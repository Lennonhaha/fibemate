#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * Generate instrumented copies of @noble/post-quantum falcon.js for the T12
 * key-decode experiment. Nothing here is ever written into node_modules or into
 * the repo: the copies live in a scratch directory, each one gets its own
 * sha256, and every patch asserts that it applied exactly once.
 *
 * Variants (all derived from the same pinned source):
 *   stock  - verbatim copy, only import specifiers rewritten (control for
 *            "does copying/rewriting change anything?")
 *   d1     - preallocated ring for the three per-decode polynomial arrays.
 *            Diagnostic only: measures how much of the long tail is allocation.
 *            NEVER a conclusion object.
 *   l1-1   - known leak: one coefficient equal to min+1 costs 300 extra
 *            iterations. Sensitivity floor of the detector.
 *   l1-10  - same leak at 3000 iterations (10x). The negative control that must
 *            be caught; if it is not, the harness is broken.
 *   flat   - P3 branch removed entirely. Structural-flat control: any |t| > 4.5
 *            here means the detector is measuring noise.
 *
 * The leak is keyed to the sentinel-adjacent value, not to coefficient parity.
 * The earlier parity version was invisible to K1 (v <-> -v keeps parity) and only
 * moved 10 adds per coefficient, which is orders of magnitude below the noise
 * floor at R=2000. A control has to be big enough and keyed to the right value,
 * or "not caught" says nothing about the detector.
 *
 * Usage: node tmp/make-falcon-instr.cjs [--out=<dir>]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const REPO = path.resolve(__dirname, '..', '..');
const PKG = path.join(REPO, 'node_modules', '@noble', 'post-quantum');

// Pinned by docs/research/falcon-keydecode-experiment-plan.md §1. If upstream
// moves, the line numbers in the plan are stale and this must be re-derived.
const PINNED = {
  'falcon.js': '0db64ec731a1bd98215b7d43bf8ce74101202354752904b2e7a703cf9276368e',
  'utils.js': '01e9046ea3e45fe7569d3ae2881515d0a9446882d602255ab7627915aa0fd2af',
};

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readPinned(name) {
  const p = path.join(PKG, name);
  const buf = fs.readFileSync(p);
  const got = sha256(buf);
  if (PINNED[name] && got !== PINNED[name]) {
    throw new Error(`${name}: sha256 ${got} does not match pinned ${PINNED[name]}`);
  }
  return buf.toString('utf8');
}

/** Rewrite bare/relative imports to absolute file URLs so the copy resolves anywhere. */
function absolutize(src, fromDir) {
  const map = {
    './utils.js': path.join(PKG, 'utils.js'),
    './_crystals.js': path.join(PKG, '_crystals.js'),
  };
  let rewrites = 0;
  const out = src.replace(/(from\s+['"])([^'"]+)(['"])/g, (m, a, spec, b) => {
    let abs = map[spec];
    if (!abs && !spec.startsWith('.') && !spec.startsWith('/') && !spec.startsWith('file:')) {
      // bare specifier such as '@noble/hashes/sha3.js' resolves from the repo's node_modules
      abs = path.join(REPO, 'node_modules', spec);
    }
    if (!abs) return m;
    if (!fs.existsSync(abs)) throw new Error(`cannot resolve ${spec} from ${fromDir}`);
    rewrites++;
    return a + pathToFileURL(abs).href + b;
  });
  return { out, rewrites };
}

function patchOnce(src, needle, replacement, label) {
  const parts = src.split(needle);
  if (parts.length !== 2) {
    throw new Error(`${label}: expected exactly 1 match, got ${parts.length - 1}`);
  }
  return parts.join(replacement);
}

const ANCHOR_FACTORY = 'const bitsCoderMSB = (newPoly, N, d, c) => {\n    const mask = getMask(d);\n    const bytesLen = d * (N / 8);\n';
const D1_DECL = `${ANCHOR_FACTORY}    // [INSTR-D1] preallocated ring. Three arrays are live per secret-key decode
    // (f, g, F); the 4th slot absorbs a caller that retains one more, so reuse can
    // never alias a live result. Diagnostic variant only - never a conclusion object.
    let __instrSlot = 0;
    const __instrRing = [newPoly(N), newPoly(N), newPoly(N), newPoly(N)];
`;
const ALLOC_LINE = '        decode: (bytes) => {\n            const r = newPoly(N);\n';
const POOL_LINE = '        decode: (bytes) => {\n            const r = __instrRing[__instrSlot++ & 3];\n';

const ANCHOR_SENTINEL = `                const min = -(1 << (bits - 1));
                for (let i = 0; i < poly.length; i++)
                    if (poly[i] === min)
                        throw new Error('forbidden private key coeff');
                return poly;
`;
const L1_TEMPLATE = (amp) => `                const min = -(1 << (bits - 1));
                for (let i = 0; i < poly.length; i++)
                    if (poly[i] === min)
                        throw new Error('forbidden private key coeff');
                // [INSTR-L1] known leak: a coefficient equal to min+1 costs ${amp} extra
                // iterations. Negative control; the harness has to catch this.
                let __instrAcc = 0;
                for (let i = 0; i < poly.length; i++)
                    if (poly[i] === min + 1) {
                        let __spin = 0;
                        for (let k = 0; k < ${amp}; k++)
                            __spin = (__spin + k) | 0;
                        __instrAcc += __spin;
                    }
                globalThis.__falconInstrAcc = (globalThis.__falconInstrAcc | 0) + __instrAcc;
                return poly;
`;
const FLAT_TEMPLATE = `                const min = -(1 << (bits - 1));
                // [INSTR-FLAT] P3 sentinel check removed on purpose. Structural-flat
                // control: a signal here means the harness is measuring noise.
                return poly;
`;

function build() {
  const outIdx = process.argv.findIndex((a) => a.startsWith('--out='));
  const outDir = outIdx >= 0 ? process.argv[outIdx].slice(6) : path.join(REPO, 'tmp', 'falcon-instr');
  fs.mkdirSync(outDir, { recursive: true });
  // Scratch dir: keep it out of `git status` without touching the repo .gitignore.
  if (path.resolve(outDir).startsWith(path.resolve(REPO) + path.sep)) {
    fs.writeFileSync(path.join(outDir, '.gitignore'), '*\n', 'utf8');
  }

  const falconSrc = readPinned('falcon.js');
  const utilsSrc = readPinned('utils.js');
  const manifest = {
    generated_at: new Date().toISOString(),
    node: process.version,
    source: {
      package: '@noble/post-quantum',
      dir: PKG,
      files: { 'falcon.js': PINNED['falcon.js'], 'utils.js': PINNED['utils.js'] },
    },
    note: 'Instrumented copies for T12. Not part of the repo, never loaded in production.',
    variants: {},
  };

  const variants = {
    stock: (s) => s,
    d1: (s) => patchOnce(patchOnce(s, ANCHOR_FACTORY, D1_DECL, 'd1-ring-decl'), ALLOC_LINE, POOL_LINE, 'd1-alloc'),
    'l1-1': (s) => patchOnce(s, ANCHOR_SENTINEL, L1_TEMPLATE(2000), 'l1-1'),
    'l1-10': (s) => patchOnce(s, ANCHOR_SENTINEL, L1_TEMPLATE(20000), 'l1-10'),
    flat: (s) => patchOnce(s, ANCHOR_SENTINEL, FLAT_TEMPLATE, 'flat'),
  };

  for (const [name, apply] of Object.entries(variants)) {
    const patched = apply(falconSrc);
    const { out, rewrites } = absolutize(patched, PKG);
    const file = path.join(outDir, `falcon.${name}.js`);
    fs.writeFileSync(file, out, 'utf8');
    manifest.variants[name] = {
      file: path.basename(file),
      sha256: sha256(Buffer.from(out, 'utf8')),
      bytes: Buffer.byteLength(out),
      import_rewrites: rewrites,
      patched: name !== 'stock',
    };
  }

  // utils.js is copied verbatim so nothing silently tracks an upstream edit.
  const utilsCopy = path.join(outDir, 'utils.snapshot.js');
  fs.writeFileSync(utilsCopy, utilsSrc, 'utf8');
  manifest.source.files['utils.snapshot.js'] = sha256(Buffer.from(utilsSrc, 'utf8'));

  fs.writeFileSync(path.join(outDir, 'INSTRUMENTATION.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`wrote ${Object.keys(manifest.variants).length} variants to ${outDir}`);
  for (const [n, v] of Object.entries(manifest.variants)) console.log(`  ${n.padEnd(6)} ${v.sha256.slice(0, 16)}  ${v.bytes} B  rewrites=${v.import_rewrites}`);
  return manifest;
}

if (require.main === module) build();
module.exports = { build, PINNED };
