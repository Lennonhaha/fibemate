// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
//
// #820 was a scanner blind spot: 73 scoped packages carried an invalid purl and
// OSV-Scanner skipped every one of them while the job stayed green. The fix made
// the purls valid, and `check-sbom-drift` now validates them. Neither check can
// see the other half of the loop: that the scanner actually visited every
// component. A purl can be valid and still be dropped (unsupported type, parse
// failure, a file it decided not to read), and the report would say "No issues
// found" over a smaller object than the reader assumes.
//
// This gate closes that half. It reads the OSV-Scanner log, finds the line
//   "Scanned <path> file and found N packages"
// for each SBOM we ship, and requires N to equal the number of components in
// that file. Anything else fails, including "the line is absent", because an
// unscanned file and a clean file look identical from the outside.
//
// Usage: node scripts/check-osv-scan-coverage.cjs <osv-log> [sbom ...]
// Exit: 0 coverage holds, 1 coverage broken, 2 usage or IO error.

'use strict';

const fs = require('fs');

const DEFAULT_SBOM = 'www/docs/sbom.cdx.json';
const SCANNED = 'Scanned ';
const FOUND = ' file and found ';

function normalizePath(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '');
}

// Parses every "Scanned <path> file and found <N> packages" line. The path may
// carry a CI log prefix, so we anchor on the literal marker instead of ^.
function parseScannedLines(logText) {
  const out = [];
  for (const raw of String(logText).split('\n')) {
    const i = raw.indexOf(SCANNED);
    if (i < 0) continue;
    const rest = raw.slice(i + SCANNED.length);
    const j = rest.indexOf(FOUND);
    if (j < 0) continue;
    const count = /^(\d+) packages?\b/.exec(rest.slice(j + FOUND.length));
    if (!count) continue;
    out.push({ path: normalizePath(rest.slice(0, j).trim()), count: Number(count[1]) });
  }
  return out;
}

function countInvalidPurls(logText) {
  let n = 0;
  for (const line of String(logText).split('\n')) if (line.includes('Invalid PURL')) n += 1;
  return n;
}

// A scanned path matches a target when it is the target or ends at a segment
// boundary. Without the boundary, "dist/sbom.cdx.json" would match
// "www/docs/sbom.cdx.json" and report the wrong file's count.
function matchesTarget(scannedPath, target) {
  const t = normalizePath(target);
  return scannedPath === t || scannedPath.endsWith('/' + t);
}

function componentsOf(file) {
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(json.components)) throw new Error('no components array in ' + file);
  return json.components.length;
}

// Pure form: caller supplies the component lookups so tests need no fixtures.
function checkCoverage(logText, targets, lookupComponents) {
  const scanned = parseScannedLines(logText);
  const errors = [];
  const details = [];

  const invalid = countInvalidPurls(logText);
  if (invalid > 0) errors.push('log contains ' + invalid + ' "Invalid PURL" line(s); scoped components were skipped');

  for (const target of targets) {
    const hits = scanned.filter((s) => matchesTarget(s.path, target));
    if (hits.length === 0) {
      errors.push('not scanned: ' + target + ' (no "Scanned ... file and found N packages" line)');
      continue;
    }
    const counts = [...new Set(hits.map((h) => h.count))];
    if (counts.length > 1) {
      errors.push('ambiguous scan counts for ' + target + ': ' + counts.join(', '));
      continue;
    }
    let expected;
    try {
      expected = lookupComponents(target);
    } catch (err) {
      errors.push('cannot read components from ' + target + ': ' + err.message);
      continue;
    }
    const got = counts[0];
    if (got !== expected) {
      errors.push('coverage gap: ' + target + ' scanned=' + got + ' components=' + expected + ' (' + (expected - got) + ' unseen)');
      continue;
    }
    details.push({ target, scanned: got, components: expected });
  }

  return { ok: errors.length === 0, errors, details, entries: scanned.length, invalidPurlLines: invalid };
}

function main(argv) {
  const args = argv.slice(2);
  if (args.length === 0) {
    console.error('usage: node scripts/check-osv-scan-coverage.cjs <osv-log> [sbom ...]');
    return 2;
  }
  const logPath = args[0];
  const targets = args.length > 1 ? args.slice(1) : [DEFAULT_SBOM];

  let logText;
  try {
    logText = fs.readFileSync(logPath, 'utf8');
  } catch (err) {
    console.error('cannot read log ' + logPath + ': ' + err.message);
    return 2;
  }
  if (logText.trim().length === 0) {
    console.error('log is empty: ' + logPath);
    return 2;
  }

  const result = checkCoverage(logText, targets, componentsOf);
  console.log('OSV coverage: scanned-lines=' + result.entries + ' invalid-purl=' + result.invalidPurlLines);
  for (const d of result.details) {
    console.log('  OK ' + d.target + ' scanned=' + d.scanned + ' components=' + d.components);
  }
  for (const e of result.errors) console.error('  FAIL ' + e);
  if (!result.ok) {
    console.error('OSV coverage gate: FAIL (' + result.errors.length + ' problem(s))');
    return 1;
  }
  console.log('OSV coverage gate: PASS');
  return 0;
}

module.exports = { parseScannedLines, countInvalidPurls, matchesTarget, checkCoverage, componentsOf, DEFAULT_SBOM };

if (require.main === module) {
  process.exitCode = main(process.argv);
}
