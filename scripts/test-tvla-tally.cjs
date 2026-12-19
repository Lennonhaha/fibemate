// SPDX-License-Identifier: GPL-3.0-only
// Tests for scripts/tvla-inconclusive-tally.cjs (#970 D-02 visibility).
// The tally is the countable half of the decision: if INCONCLUSIVE stops failing
// the nightly it must still be countable, and the counter must not silently
// mislabel an ambiguous log as a pass.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { verdictFromLog, parseArgs } = require(path.join(__dirname, 'tvla-inconclusive-tally.cjs'));

test('reads the machine token the workflow prints', () => {
  assert.strictEqual(verdictFromLog('...\ntvla-verdict=pass\n...'), 'pass');
  assert.strictEqual(verdictFromLog('::warning::TVLA: INCONCLUSIVE (advisory)\ntvla-verdict=inconclusive'), 'inconclusive');
  assert.strictEqual(verdictFromLog('::error::TVLA gate exit 1: undocumented timing leak\ntvla-verdict=leak'), 'leak');
  assert.strictEqual(verdictFromLog('tvla-verdict=usage'), 'usage');
  assert.strictEqual(verdictFromLog('tvla-verdict=environment'), 'environment');
});

test('falls back to the legacy prose for runs older than the token', () => {
  assert.strictEqual(verdictFromLog('TVLA: PASS'), 'pass');
  assert.strictEqual(verdictFromLog('TVLA: INCONCLUSIVE (advisory) - unresolved, not a pass; see #970'), 'inconclusive');
  assert.strictEqual(verdictFromLog('::error::TVLA gate exit 1: undocumented timing leak'), 'leak');
});

test('ambiguous or empty logs are unknown, never a guessed pass', () => {
  assert.strictEqual(verdictFromLog(''), 'unknown');
  assert.strictEqual(verdictFromLog('nothing about tvla here'), 'unknown');
  assert.strictEqual(verdictFromLog('tvla-verdict=pass\ntvla-verdict=inconclusive'), 'unknown');
  assert.strictEqual(verdictFromLog('tvla-verdict=bogus'), 'unknown');
  // Two legacy markers at once: the log is not one verdict.
  assert.strictEqual(verdictFromLog('TVLA: PASS\nTVLA LIVE GATE: FAIL'), 'unknown');
});

test('a log containing the inconclusive advice text still counts as inconclusive', () => {
  const log = [
    'TVLA: INCONCLUSIVE (advisory) - unresolved, not a pass; see #970',
    '  INCONCLUSIVE is not a pass: fix the cause named above, then re-run.',
    'tvla-verdict=inconclusive',
  ].join('\n');
  assert.strictEqual(verdictFromLog(log), 'inconclusive');
});

test('argument handling rejects a non-positive limit', () => {
  const bad = parseArgs(['--limit=0']);
  assert.strictEqual(bad.error, true);
  const good = parseArgs(['--limit=7']);
  assert.strictEqual(good.limit, 7);
  assert.strictEqual(good.failIfAllInconclusive, false);
  const flagged = parseArgs(['--limit=5', '--fail-if-all-inconclusive']);
  assert.strictEqual(flagged.failIfAllInconclusive, true);
});
