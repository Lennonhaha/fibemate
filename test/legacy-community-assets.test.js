#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * F-08: unmounted legacy community assets must not ship in www/.
 *
 * www/community.js (10,854 B) was served at https://fibemate.net/community.js
 * although no page loads it and the main repo has no /api/channels route it
 * talks to. It inserted ids straight into innerHTML / onclick attributes, so
 * it stays a dormant XSS surface as long as it is reachable. The unreferenced
 * siblings (community.css, nexus-community.js, nexus-community.css,
 * nexus-integration.js) are removed in the same change.
 *
 * The path strings inside the four data-snapshot pages (bloom-risk,
 * cbom-viewer, migration-priority, pqc-ecosystem) and the frozen TSA SHA256SUMS are data,
 * not references - only script/link tags are treated as references here.
 *
 * Negative control (executed during authoring): with the five files still in
 * www/, the first test failed and the synthetic-file control below passed.
 *
 * Run: node --test test/legacy-community-assets.test.js
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const WWW = path.join(ROOT, 'www');

const LEGACY = ['community.js', 'community.css', 'nexus-community.js', 'nexus-community.css', 'nexus-integration.js'];
const TAG_REF = /<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*["'][^"']*(?:community\.js|community\.css|nexus-community|nexus-integration)[^"']*["']/gi;

function legacyFilesIn(wwwDir) {
  return LEGACY.filter((name) => fs.existsSync(path.join(wwwDir, name)));
}

function legacyTagRefs(htmlText) {
  return htmlText.match(TAG_REF) || [];
}

test('the five legacy unmounted community assets are not in www/', () => {
  assert.deepEqual(legacyFilesIn(WWW), []);
});

test('no served HTML page loads a legacy community asset', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(p); continue; }
      if (!ent.name.endsWith('.html')) continue;
      if (legacyTagRefs(fs.readFileSync(p, 'utf8')).length > 0) offenders.push(path.relative(ROOT, p));
    }
  };
  walk(WWW);
  assert.deepEqual(offenders, []);
});

test('negative control: both detectors fire on the shape they guard against', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fibemate-f08-'));
  try {
    fs.writeFileSync(path.join(dir, 'community.js'), '// x\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'nexus-integration.js'), '// x\n', 'utf8');
    assert.deepEqual(legacyFilesIn(dir), ['community.js', 'nexus-integration.js']);
    assert.deepEqual(legacyFilesIn(WWW), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  assert.equal(legacyTagRefs('<script src="/community.js"></script>').length, 1);
  assert.equal(legacyTagRefs('<link rel="stylesheet" href="nexus-community.css">').length, 1);
  assert.equal(legacyTagRefs('<script src="/js/nexus-integration.js"></script>').length, 1);
  assert.equal(legacyTagRefs('<script src="/js/app.js"></script>').length, 0);
  // data blob (not a tag) must not be flagged
  assert.equal(legacyTagRefs('<script>var D = {"files":["www/community.js"]};</script>').length, 0);
});
