// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
//
// Tests for the OSV coverage gate (#820 follow-up). The gate exists because a
// valid purl can still be skipped; the failures below are the three ways that
// shows up in a log: no line at all, a smaller N than the component count, and
// an "Invalid PURL" line that proves a whole scope was dropped.

'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  parseScannedLines,
  countInvalidPurls,
  matchesTarget,
  checkCoverage,
} = require('./check-osv-scan-coverage.cjs');

const TARGET = 'www/docs/sbom.cdx.json';

function logWith(count, file = '/github/workspace/' + TARGET) {
  return [
    'osv-scan\tUNKNOWN STEP\t2026-12-10T03:18:41.6816016Z Scanned ' + file + ' file and found ' + count + ' packages',
    'osv-scan\tUNKNOWN STEP\t2026-12-10T03:18:42.8490023Z No issues found',
  ].join('\n');
}

function lookup(n) {
  return () => n;
}

test('parses a CI-prefixed scan line', () => {
  const rows = parseScannedLines(logWith(314));
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].count, 314);
  assert.strictEqual(rows[0].path, '/github/workspace/' + TARGET);
});

test('ignores lines that only mention the file', () => {
  const rows = parseScannedLines('Scanned ./package-lock.json file and found 5 packages\nsome other text about sbom.cdx.json');
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].count, 5);
});

test('matches at a segment boundary only', () => {
  assert.strictEqual(matchesTarget('/w/' + TARGET, TARGET), true);
  assert.strictEqual(matchesTarget(TARGET, TARGET), true);
  assert.strictEqual(matchesTarget('/w/dist/sbom.cdx.json', TARGET), false);
});

test('passes when scanned equals components', () => {
  const r = checkCoverage(logWith(314), [TARGET], lookup(314));
  assert.strictEqual(r.ok, true, r.errors.join('; '));
  assert.deepStrictEqual(r.details[0], { target: TARGET, scanned: 314, components: 314 });
});

test('fails when the scanner saw fewer packages than the file declares', () => {
  const r = checkCoverage(logWith(246), [TARGET], lookup(314));
  assert.strictEqual(r.ok, false);
  assert.match(r.errors[0], /coverage gap/);
  assert.match(r.errors[0], /scanned=246 components=314/);
  assert.match(r.errors[0], /68 unseen/);
});

test('fails when the file is absent from the log', () => {
  const r = checkCoverage(logWith(314, '/w/other/sbom.cdx.json'), [TARGET], lookup(314));
  assert.strictEqual(r.ok, false);
  assert.match(r.errors[0], /not scanned/);
});

test('fails on any Invalid PURL line', () => {
  const log = logWith(314) + '\nInvalid PURL "pkg:npm/@alicloud%2Fcredentials@2.4.5" for package ref';
  const r = checkCoverage(log, [TARGET], lookup(314));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.invalidPurlLines, 1);
  assert.match(r.errors[0], /Invalid PURL/);
});

test('fails when the same file reports two different counts', () => {
  const log = logWith(314) + '\n' + logWith(246);
  const r = checkCoverage(log, [TARGET], lookup(314));
  assert.strictEqual(r.ok, false);
  assert.match(r.errors[0], /ambiguous scan counts/);
});

test('fails when the SBOM cannot be read', () => {
  const r = checkCoverage(logWith(314), [TARGET], () => {
    throw new Error('ENOENT');
  });
  assert.strictEqual(r.ok, false);
  assert.match(r.errors[0], /cannot read components/);
});

test('counts Invalid PURL occurrences, not just their presence', () => {
  const log = ['Invalid PURL "a"', 'noise', 'Invalid PURL "b"'].join('\n');
  assert.strictEqual(countInvalidPurls(log), 2);
});
