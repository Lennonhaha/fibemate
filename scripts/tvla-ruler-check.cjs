#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * Apply the ruler gate to a TVLA run.
 *
 *   node scripts/tvla-ruler-check.cjs --target=live-tvla.json --ruler=ruler.json
 *   node scripts/tvla-ruler-check.cjs --target=... --ruler=... --json-out=verdict.json
 *   node scripts/tvla-ruler-check.cjs --target=... --ruler=... --k=2 --enforce-ruler
 *
 * Shadow (default): prints the verdict, writes it, exits 0. The 4.5 decision and
 * every exit code stay exactly as they are - the shadow period exists to collect
 * runner-side data, not to gate on it.
 *
 * --enforce-ruler: 'new-leak' and 'inconclusive' both exit 1. "Cannot measure"
 * must not become the new green channel; the fix for a noisy host is an isolated
 * runner, not a looser semantic.
 *
 * Exit: 0 ok / shadow, 1 new-leak or inconclusive under --enforce-ruler, 2 usage.
 */

'use strict';

const fs = require('fs');
const { evaluate } = require('./lib/tvla-ruler.cjs');

function arg(name) {
  const f = process.argv.find((a) => a.startsWith(`--${name}=`));
  return f ? f.slice(name.length + 3) : null;
}

function readJson(file, label) {
  if (!file) {
    console.error(`missing --${label}=<file>`);
    process.exit(2);
  }
  if (!fs.existsSync(file)) {
    console.error(`${label} report not found: ${file}`);
    process.exit(2);
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`${label} report is not JSON: ${e.message}`);
    process.exit(2);
  }
}

const target = readJson(arg('target'), 'target');
const ruler = readJson(arg('ruler'), 'ruler');
const kRaw = arg('k');
const k = kRaw === null ? null : Number(kRaw);
if (kRaw !== null && !Number.isFinite(k)) {
  console.error('--k must be a number when given; leave it out to keep the verdict inconclusive above 4.5');
  process.exit(2);
}
const enforce = process.argv.includes('--enforce-ruler');
const jsonOut = arg('json-out');

const report = evaluate({ target, ruler, k, enforce });

console.log('TVLA ruler gate\n');
console.log(`  mode:    ${report.mode}`);
console.log(`  ruler:   |t| = ${report.ruler.t}, control = ${report.ruler.control_max}, samples = ${report.ruler.samples} (need >= ${report.ruler.need_samples})`);
console.log(`  valid:   ${report.ruler.valid}${report.ruler.valid ? '' : ' - ' + report.ruler.reasons.join(', ')}`);
console.log(`  N:       ${report.N === null ? '(none)' : report.N}`);
console.log(`  k:       ${report.k === null ? '(unset)' : report.k}`);
for (const t of report.tests) {
  console.log(`  ${t.verdict.toUpperCase().padEnd(13)} ${String(t.name).padEnd(10)} |t| = ${t.t === null ? '?' : t.t}  (${t.why})`);
}
console.log(`\n  verdict: ${report.verdict} (source: ${report.verdict_source})`);

if (jsonOut) {
  fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`  report:  ${jsonOut}`);
}

if (enforce && report.verdict !== 'ok') {
  console.error(`\nRULER GATE: ${report.verdict.toUpperCase()}`);
  process.exit(1);
}
process.exit(0);
