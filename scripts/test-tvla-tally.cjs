// SPDX-License-Identifier: GPL-3.0-only
// Tests for scripts/tvla-inconclusive-tally.cjs (#970 D-02 visibility).
// The tally is the countable half of the decision: if INCONCLUSIVE stops failing
// the nightly it must still be countable, and the counter must not silently
// mislabel an ambiguous log as a pass.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const {
  verdictFromLog,
  noiseFromLog,
  reasonsFromLog,
  parseArgs,
  tally,
  assertNumericIds,
} = require(path.join(__dirname, 'tvla-inconclusive-tally.cjs'));

test('reads the machine token the workflow prints', () => {
  assert.strictEqual(verdictFromLog('...\ntvla-verdict=pass\n...'), 'pass');
  assert.strictEqual(verdictFromLog('::warning::TVLA: INCONCLUSIVE (advisory)\ntvla-verdict=inconclusive'), 'inconclusive');
  assert.strictEqual(verdictFromLog('::error::TVLA gate exit 1: undocumented timing leak\ntvla-verdict=leak'), 'leak');
  assert.strictEqual(verdictFromLog('tvla-verdict=usage'), 'usage');
  assert.strictEqual(verdictFromLog('tvla-verdict=environment'), 'environment');
});

// #960 candidate 4: the noise label rides on its own token so a noisy host is
// countable without touching the verdict. Absence is `unknown`, never `clean`:
// a run recorded before the token existed must not be counted as a quiet host.
test('reads the noise label from its own token', () => {
  assert.strictEqual(noiseFromLog('...\n[TVLA] tvla-noise=control-noisy\n...'), 'control-noisy');
  assert.strictEqual(noiseFromLog('tvla-noise=clean'), 'clean');
  assert.strictEqual(noiseFromLog('tvla-verdict=inconclusive'), 'unknown');
  assert.strictEqual(noiseFromLog(''), 'unknown');
  assert.strictEqual(noiseFromLog('tvla-noise=clean\ntvla-noise=control-noisy'), 'unknown');
});

test('the gate source echoed into the log is not a noise label', () => {
  const p = 'tvla-summary\tTVLA live gate\t2026-12-22T09:00:00.0000000Z ';
  const echo = p + '\u001b[36;1m  console.log(`[TVLA] tvla-noise=${noiseLabel}`);\u001b[0m';
  assert.strictEqual(noiseFromLog(echo), 'unknown');
  // The runtime token, with the same prefix, does count.
  assert.strictEqual(noiseFromLog(p + '[TVLA] tvla-noise=control-noisy'), 'control-noisy');
});

test('falls back to the legacy prose for runs older than the token', () => {
  assert.strictEqual(verdictFromLog('TVLA: PASS'), 'pass');
  assert.strictEqual(verdictFromLog('TVLA: INCONCLUSIVE (advisory) - unresolved, not a pass; see #970'), 'inconclusive');
  assert.strictEqual(verdictFromLog('::error::TVLA gate exit 1: undocumented timing leak'), 'leak');
  // Pre-#999 nightly runs (2026-12-16..12-19) print this exit-3 form.
  assert.strictEqual(verdictFromLog('tvla-summary\tUNKNOWN STEP\t2026-12-19T11:53:17.9119525Z TVLA LIVE GATE: INCONCLUSIVE'), 'inconclusive');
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

// --- the two bugs that the first real nightly exposed (run 50621812903) -----

test('the workflow source echoed into the log is not a verdict', () => {
  // `gh run view --log` prefixes every line with `job\tstep\t<ISO>Z ` and also
  // echoes the `case` branches the workflow runs. Before the strict pattern the
  // run produced six distinct tokens and every verdict collapsed to `unknown`.
  const p = 'tvla-summary\tTVLA live gate (current code)\t2026-12-20T11:59:20.3067713Z ';
  const echo = [
    p + '\u001b[36;1m  0) echo "TVLA: PASS"; echo "[TVLA] tvla-verdict=pass" ;;\u001b[0m',
    p + '\u001b[36;1m  1) echo "::error::TVLA gate exit 1: undocumented timing leak"; echo "[TVLA] tvla-verdict=leak" ;;\u001b[0m',
    p + '\u001b[36;1m  3) echo "[TVLA] tvla-verdict=inconclusive"\u001b[0m',
    'tvla-summary\tTVLA live gate (current code)\t2026-12-20T12:00:15.6803647Z [TVLA] tvla-verdict=inconclusive',
  ].join('\n');
  assert.strictEqual(verdictFromLog(echo), 'inconclusive');
});

test('a runtime token without the [TVLA] marker still counts', () => {
  // Runs recorded before the marker existed must stay countable.
  const log = 'tvla-summary\tTVLA live gate (current code)\t2026-12-19T11:50:00.0000000Z tvla-verdict=inconclusive';
  assert.strictEqual(verdictFromLog(log), 'inconclusive');
});

test('echo-only logs are unknown, never inferred from prose', () => {
  const log = [
    'tvla-summary\tTVLA live gate\t2026-12-20T11:59:20.3067713Z \u001b[36;1m  1) echo "tvla-verdict=leak" ;;\u001b[0m',
    'tvla-summary\tTVLA live gate\t2026-12-20T11:59:20.3068445Z \u001b[36;1m  0) echo "tvla-verdict=pass" ;;\u001b[0m',
  ].join('\n');
  assert.strictEqual(verdictFromLog(log), 'unknown');
});

test('legacy prose ignores the workflow source echoed into the log', () => {
  // 2026-12-18 run 50294961825: the case branches echo "TVLA gate exit 1" and
  // the runtime line says INCONCLUSIVE. Counting the echo made it ambiguous.
  const log = [
    'tvla-summary\tUNKNOWN STEP\t2026-12-18T12:30:31.5584065Z \u001b[36;1m  1) echo "::error::TVLA gate exit 1: undocumented timing leak" ;;\u001b[0m',
    'tvla-summary\tUNKNOWN STEP\t2026-12-18T12:30:31.5584831Z \u001b[36;1m  3) echo "::warning::TVLA gate exit 3: INCONCLUSIVE - not a pass" ;;\u001b[0m',
    'tvla-summary\tUNKNOWN STEP\t2026-12-18T12:31:19.7071558Z TVLA LIVE GATE: INCONCLUSIVE',
  ].join('\n');
  assert.strictEqual(verdictFromLog(log), 'inconclusive');
});

test('the run list shape check refuses ids that are not numbers', () => {
  assert.deepStrictEqual(assertNumericIds([{ id: 1 }, { id: 2 }]), { ok: true, bad: 0, total: 2 });
  assert.deepStrictEqual(assertNumericIds([{ id: NaN }, { id: 2 }]), { ok: false, bad: 1, total: 2 });
  // The old REST bug in one line: `.databaseId` is absent, so the field parses
  // to null and `Number(null)` is NaN for every run.
  assert.strictEqual(assertNumericIds([{ id: Number('null') }]).ok, false);
});

test('--limit accepts both the documented forms', () => {
  assert.strictEqual(parseArgs(['--limit', '7']).limit, 7);
  assert.strictEqual(parseArgs(['--limit=7']).limit, 7);
  assert.strictEqual(parseArgs(['--limit']).error, true);
  assert.strictEqual(parseArgs(['--limit', '--fail-if-all-inconclusive']).error, true);
});

// #960 candidate 4 follow-up: the advisory INCONCLUSIVE verdict is countable
// by reason_code, and the workflow source echoed into the log is not a token.
test('reads reason_code tokens and ignores echoed workflow source', () => {
  assert.deepStrictEqual(reasonsFromLog('[TVLA] tvla-reason=control-crossing'), ['control-crossing']);
  assert.deepStrictEqual(
    reasonsFromLog('tvla-summary\tTVLA live gate\t2026-12-25T12:00:00.0000000Z [TVLA] tvla-reason=estimator-conflict,control-crossing'),
    ['control-crossing', 'estimator-conflict'],
  );
  const p = 'tvla-summary\tTVLA live gate\t2026-12-25T12:00:00.0000000Z ';
  const echo = p + '\u001b[36;1m  console.log(`[TVLA] tvla-reason=control-crossing`);\u001b[0m';
  assert.deepStrictEqual(reasonsFromLog(echo), []);
  assert.deepStrictEqual(reasonsFromLog('nothing here'), []);
  assert.deepStrictEqual(reasonsFromLog('tvla-reason=made-up-code'), ['unknown']);
});

test('tally counts advisory reason_code without changing verdict counts', () => {
  const logs = {
    1: 'tvla-verdict=pass\ntvla-noise=clean',
    2: 'tvla-verdict=inconclusive\n[TVLA] tvla-noise=control-noisy\n[TVLA] tvla-reason=control-crossing',
    3: 'tvla-verdict=inconclusive\n[TVLA] tvla-noise=clean\n[TVLA] tvla-reason=insufficient-resolution,control-crossing',
    4: 'TVLA LIVE GATE: INCONCLUSIVE\n[TVLA] tvla-noise=clean',
  };
  const runs = Object.keys(logs).map((id) => ({ id: Number(id), createdAt: '2026-12-25T00:00:00Z', conclusion: 'success', branch: 'main' }));
  const out = tally(runs, (id) => logs[id]);
  assert.deepStrictEqual(out.counts, { pass: 1, inconclusive: 3, leak: 0, usage: 0, environment: 0, unknown: 0 });
  assert.strictEqual(out.reasonCounts['control-crossing'], 2);
  assert.strictEqual(out.reasonCounts['insufficient-resolution'], 1);
  assert.strictEqual(out.reasonCounts.unknown, 1);
  assert.deepStrictEqual(out.rows[1].reasons, ['control-crossing']);
  assert.deepStrictEqual(out.rows[3].reasons, []);
});
