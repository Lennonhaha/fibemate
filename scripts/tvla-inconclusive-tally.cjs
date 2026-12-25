#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * tvla-inconclusive-tally - count the TVLA verdicts of recent nightly runs.
 *
 * Why this exists (#970 D-02): once INCONCLUSIVE stops failing the nightly it
 * also stops being visible in the run list. A red run is self-announcing; a
 * green run that says "unresolved, not a pass" is not. Without a count the
 * verdict quietly becomes the default and nobody notices it is always that.
 * This tool produces the number the decision requires:
 *
 *   - the monthly rollup is "share of nightly runs that were INCONCLUSIVE";
 *   - 100% INCONCLUSIVE is a redesign trigger, not a pass streak;
 *   - reversal needs 10 consecutive runs with control |t| < 4.5.
 *
 * Usage (needs a token: GITHUB_TOKEN or an authenticated `gh`):
 *   node scripts/tvla-inconclusive-tally.cjs --limit=30
 *   node scripts/tvla-inconclusive-tally.cjs --limit 30 --fail-if-all-inconclusive
 *
 * Two things this file got wrong on its first real run (#970 follow-up,
 * nightly 50621812903):
 *
 *   1. it asked the REST API for `.databaseId`, which only exists in GraphQL.
 *      The field came back null, `Number(null)` became NaN, `gh run view NaN`
 *      answered 404, and every run was caught and counted as `unknown`. The id
 *      is now `.id`, and a run list without numeric ids stops the report
 *      instead of printing a share derived from nothing.
 *   2. `tvla-verdict=` was matched anywhere in the log. `gh run view --log`
 *      also echoes the workflow's own `case` branches, so one run produced six
 *      different tokens and every verdict became `unknown`. A runtime token is
 *      now only the whole message body (optionally behind `[TVLA] `).
 *
 * Exit codes: 0 report printed; 1 --fail-if-all-inconclusive and every counted
 * run was INCONCLUSIVE (n >= 5); 2 usage, API failure, or a shape check that
 * could not produce a conclusion (no numeric id / no runs). It never exits
 * non-zero merely because some runs were inconclusive - that is information,
 * not a gate.
 */
'use strict';

const { spawnSync } = require('child_process');
const { REASON } = require('./lib/tvla-resolved.cjs');

const VERDICTS = ['pass', 'inconclusive', 'leak', 'usage', 'environment'];
const REASON_CODES = Object.values(REASON);

// Primary source: the workflow prints exactly one `tvla-verdict=<v>` token per
// run, from the case branch it actually took. Counting anything else would mean
// inferring the verdict from prose that other steps also print.
//
// A runtime token is the entire message body: either at the start of the line or
// right after the `gh run view --log` prefix (job, step, ISO timestamp, space),
// optionally behind the `[TVLA]` marker, and nothing else on the rest of the
// line. The workflow's own source is echoed into the same log, and those lines
// look like `... ^[[36;1m  0) echo "TVLA: PASS"; echo "tvla-verdict=pass" ;;` -
// a token in the middle of a shell source line is not a verdict.
const TOKEN = /(?:^|\t\d{4}-\d\d-\d\dT[\d:.]+Z )(?:\[TVLA\] )?tvla-verdict=([a-z]+)[ \t\r]*$/gm;

// #960 candidate 4: the gate prints one run-level noise token so "the host was
// too noisy to resolve delta_min" is countable apart from "we could not tell".
// Same whole-message-body rule as the verdict token: a token inside an echoed
// `case` branch is source, not a result.
const NOISE_TOKEN = /(?:^|\t\d{4}-\d\d-\d\dT[\d:.]+Z )(?:\[TVLA\] )?tvla-noise=(clean|control-noisy|unknown)[ \t\r]*$/gm;

/** The run-level noise label, or `unknown` when the log carries none/several. */
function noiseFromLog(text) {
  const body = String(text == null ? '' : text);
  const seen = new Set();
  for (const m of body.matchAll(NOISE_TOKEN)) seen.add(m[1]);
  if (seen.size === 1) return [...seen][0];
  return 'unknown';
}

// INCONCLUSIVE advisory reason_code (#960 candidate 4 follow-up). The gate
// prints one [TVLA] tvla-reason=<code[,code...]> line on the exit-3 branch, so
// the advisory verdict is countable by cause and a redesign can tell a noisy
// host from a sub-resolution or conflicting-estimator run.
const REASON_TOKEN = /(?:^|\t\d{4}-\d\d-\d\dT[\d:.]+Z )(?:\[TVLA\] )?tvla-reason=([a-z0-9,-]+)[ \t\r]*$/gm;

/** Reason codes named by the run's token(s); empty when no valid token exists. */
function reasonsFromLog(text) {
  const body = String(text == null ? '' : text);
  const found = new Set();
  for (const m of body.matchAll(REASON_TOKEN)) {
    for (const raw of m[1].split(',')) {
      if (!raw) continue;
      found.add(REASON_CODES.includes(raw) ? raw : 'unknown');
    }
  }
  return [...found].sort();
}

// Fallback for runs recorded before that token existed, so an older 30-run
// window still yields a number instead of 30 unknowns.
const LEGACY = [
  { verdict: 'inconclusive', re: /TVLA: INCONCLUSIVE \(advisory\)/ },
  // Pre-#999 runs printed this form and failed the job with exit code 3. Without
  // it the whole window before the token existed counts as `unknown`, and an
  // 80%-unknown window is not a measurement either.
  { verdict: 'inconclusive', re: /TVLA LIVE GATE: INCONCLUSIVE/ },
  { verdict: 'leak', re: /TVLA gate exit 1|TVLA LIVE GATE: FAIL/ },
  { verdict: 'usage', re: /TVLA gate exit 2/ },
  { verdict: 'environment', re: /TVLA gate exit 4|HARNESS FAILURE \(runner-environment/ },
  { verdict: 'pass', re: /TVLA: PASS|TVLA LIVE GATE PASSED/ },
];

/** Classify one run's log text. Pure, so it can be tested without the network. */
function verdictFromLog(text) {
  const body = String(text == null ? '' : text);
  const seen = new Set();
  for (const m of body.matchAll(TOKEN)) seen.add(m[1]);
  if (seen.size === 1) {
    const only = [...seen][0];
    return VERDICTS.includes(only) ? only : 'unknown';
  }
  if (seen.size > 1) return 'unknown';

  // The legacy patterns have the same echo problem as the token: `gh run view
  // --log` prints the workflow's own `case` branches, so "TVLA gate exit 1"
  // appears in the source even when the run took the exit-3 branch. Rank only
  // prose lines, and let two markers that agree count as one verdict instead of
  // declaring the log ambiguous.
  const runtime = body
    .split(/\r?\n/)
    .filter((line) => !line.includes('echo "') && !line.includes(';;') && !/\u001b\[36;1m/.test(line))
    .join('\n');
  const hits = [...new Set(LEGACY.filter((m) => m.re.test(runtime)).map((m) => m.verdict))];
  if (hits.length === 1) return hits[0];
  // When several legacy markers fire, the log is not one unambiguous verdict -
  // "unknown" is more honest than picking one.
  return 'unknown';
}

function parseArgs(argv) {
  const opts = {
    limit: 30,
    failIfAllInconclusive: false,
    repo: process.env.GITHUB_REPOSITORY || 'Lennonhaha/fibemate',
    workflow: 'nightly-phase2.yml',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--limit=')) opts.limit = Number(arg.slice('--limit='.length));
    // The usage line documented `--limit 30` while only `--limit=30` parsed, so
    // the documented command exited 2. Accept both.
    else if (arg === '--limit') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        console.error('--limit needs a value');
        return { error: true };
      }
      opts.limit = Number(next);
      i += 1;
    }
    else if (arg === '--fail-if-all-inconclusive') opts.failIfAllInconclusive = true;
    else if (arg.startsWith('--repo=')) opts.repo = arg.slice('--repo='.length);
    else if (arg.startsWith('--workflow=')) opts.workflow = arg.slice('--workflow='.length);
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: tvla-inconclusive-tally.cjs [--limit=N] [--repo=owner/repo] [--workflow=file.yml] [--fail-if-all-inconclusive]');
      return { help: true };
    } else {
      console.error(`unknown argument: ${arg}`);
      return { error: true };
    }
  }
  if (!Number.isInteger(opts.limit) || opts.limit < 1) {
    console.error('--limit must be a positive integer');
    return { error: true };
  }
  return opts;
}

function gh(args) {
  const r = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) {
    throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${(r.stderr || '').trim().slice(0, 300)}`);
  }
  return r.stdout;
}

function listRuns(opts) {
  const raw = gh([
    'api',
    `repos/${opts.repo}/actions/workflows/${opts.workflow}/runs?per_page=${opts.limit}`,
    '--jq',
    '.workflow_runs[] | "\\(.id)\\t\\(.created_at)\\t\\(.conclusion // .status)\\t\\(.head_branch // "")"',
  ]);
  return raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [id, createdAt, conclusion, branch] = line.split('\t');
      return { id: id === undefined ? NaN : Number(id), createdAt, conclusion, branch };
    });
}

/**
 * Shape check for the run list. A NaN id used to travel into `gh run view`,
 * fail with 404 and be counted as `unknown` - after which the report still
 * printed a 0.0% share that read like a measurement.
 */
function assertNumericIds(runs) {
  const bad = runs.filter((r) => !Number.isFinite(r.id));
  return { ok: bad.length === 0, bad: bad.length, total: runs.length };
}

function tally(runs, logFor) {
  const counts = { pass: 0, inconclusive: 0, leak: 0, usage: 0, environment: 0, unknown: 0 };
  // Label counter (#960 candidate 4). Never feeds the exit code.
  const noiseCounts = { clean: 0, 'control-noisy': 0, unknown: 0 };
  const reasonCounts = { unknown: 0 };
  for (const code of REASON_CODES) reasonCounts[code] = 0;
  const rows = [];
  for (const run of runs) {
    // CodeQL flagged the initialiser as dead: both paths below assign before
    // the value is read. Leave it undefined and let the try/catch decide.
    let verdict;
    let noise;
    let reasons = [];
    try {
      const log = logFor(run.id);
      verdict = verdictFromLog(log);
      noise = noiseFromLog(log);
      reasons = reasonsFromLog(log);
    } catch (e) {
      verdict = 'unknown';
      noise = 'unknown';
      reasons = [];
    }
    counts[verdict] += 1;
    // An unexpected value must land in `unknown`, not create a NaN bucket.
    if (!Object.prototype.hasOwnProperty.call(noiseCounts, noise)) noise = 'unknown';
    noiseCounts[noise] += 1;
    if (verdict === 'inconclusive') {
      if (reasons.length === 0) reasonCounts.unknown += 1;
      else for (const code of reasons) reasonCounts[code] = (reasonCounts[code] || 0) + 1;
    }
    rows.push({ ...run, verdict, noise, reasons });
  }
  return { counts, rows, noiseCounts, reasonCounts };
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) return 0;
  if (opts.error) return 2;

  let runs;
  try {
    runs = listRuns(opts);
  } catch (e) {
    console.error(String(e.message));
    return 2;
  }
  if (runs.length === 0) {
    console.error(`no runs found for ${opts.workflow} in ${opts.repo}`);
    console.error('NO CONCLUSION PRODUCED');
    return 2;
  }
  const shape = assertNumericIds(runs);
  if (!shape.ok) {
    console.error(`SHAPE CHECK: FAIL - ${shape.bad}/${shape.total} run(s) carry no numeric id`);
    console.error('NO CONCLUSION PRODUCED (run list is not usable; refusing to print a share)');
    return 2;
  }
  console.error(`SHAPE CHECK: OK runs=${shape.total} ids=numeric`);
  const { counts, rows, noiseCounts, reasonCounts } = tally(runs, (id) => gh(['run', 'view', String(id), '--repo', opts.repo, '--log']));

  const total = rows.length;
  const pct = (n) => `${((100 * n) / total).toFixed(1)}%`;
  for (const r of rows) {
    console.log(`${r.createdAt}  ${String(r.id).padEnd(12)} ${r.verdict.padEnd(13)} ${r.conclusion}  ${r.branch}`);
  }
  console.log(`\nTVLA verdict tally (last ${total} nightly runs)`);
  for (const k of ['pass', 'inconclusive', 'leak', 'usage', 'environment', 'unknown']) {
    console.log(`  ${k.padEnd(13)} ${String(counts[k]).padStart(3)}  ${pct(counts[k])}`);
  }
  console.log('\nNoise label (#960 candidate 4 - label only, verdict unchanged):');
  for (const k of ['clean', 'control-noisy', 'unknown']) {
    console.log(`  ${k.padEnd(13)} ${String(noiseCounts[k]).padStart(3)}  ${pct(noiseCounts[k])}`);
  }
  console.log('\nInconclusive reason_code counts (advisory; one run may name several):');
  for (const k of [...REASON_CODES, 'unknown']) {
    console.log(`  ${k.padEnd(26)} ${String(reasonCounts[k] || 0).padStart(3)}  ${pct(reasonCounts[k] || 0)}`);
  }
  console.log('\n#970 D-02 triggers:');
  console.log(`  INCONCLUSIVE share: ${pct(counts.inconclusive)}${counts.inconclusive === total ? '  <-- 100%: redesign trigger, not a pass streak' : ''}`);
  console.log('  reversal needs 10 consecutive runs with control |t| < 4.5 (docs/security-limitations.md 3.5)');

  if (opts.failIfAllInconclusive && counts.inconclusive === total && total >= 5) {
    console.error('\nFAIL: every counted run was INCONCLUSIVE - the gate is green and uninformative.');
    return 1;
  }
  return 0;
}

module.exports = {
  verdictFromLog,
  noiseFromLog,
  reasonsFromLog,
  parseArgs,
  tally,
  main,
  assertNumericIds,
  VERDICTS,
  REASON_CODES,
};

if (require.main === module) process.exit(main(process.argv.slice(2)));
