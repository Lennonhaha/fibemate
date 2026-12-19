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
 *   node scripts/tvla-inconclusive-tally.cjs --limit 30
 *   node scripts/tvla-inconclusive-tally.cjs --limit 30 --fail-if-all-inconclusive
 *
 * Exit codes: 0 report printed; 1 --fail-if-all-inconclusive and every counted
 * run was INCONCLUSIVE (n >= 5); 2 usage or API failure. It never exits non-zero
 * merely because some runs were inconclusive - that is information, not a gate.
 */
'use strict';

const { spawnSync } = require('child_process');

const VERDICTS = ['pass', 'inconclusive', 'leak', 'usage', 'environment'];

// Primary source: the workflow prints exactly one `tvla-verdict=<v>` token per
// run, from the case branch it actually took. Counting anything else would mean
// inferring the verdict from prose that other steps also print.
const TOKEN = /tvla-verdict=([a-z]+)/g;

// Fallback for runs recorded before that token existed, so an older 30-run
// window still yields a number instead of 30 unknowns.
const LEGACY = [
  { verdict: 'inconclusive', re: /TVLA: INCONCLUSIVE \(advisory\)/ },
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

  const hits = LEGACY.filter((m) => m.re.test(body)).map((m) => m.verdict);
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
  for (const arg of argv) {
    if (arg.startsWith('--limit=')) opts.limit = Number(arg.slice('--limit='.length));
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
    '.workflow_runs[] | "\\(.databaseId)\\t\\(.created_at)\\t\\(.conclusion // .status)\\t\\(.head_branch // "")"',
  ]);
  return raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [id, createdAt, conclusion, branch] = line.split('\t');
      return { id: Number(id), createdAt, conclusion, branch };
    });
}

function tally(runs, logFor) {
  const counts = { pass: 0, inconclusive: 0, leak: 0, usage: 0, environment: 0, unknown: 0 };
  const rows = [];
  for (const run of runs) {
    // CodeQL flagged the initialiser as dead: both paths below assign before
    // the value is read. Leave it undefined and let the try/catch decide.
    let verdict;
    try {
      verdict = verdictFromLog(logFor(run.id));
    } catch (e) {
      verdict = 'unknown';
    }
    counts[verdict] += 1;
    rows.push({ ...run, verdict });
  }
  return { counts, rows };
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
    return 2;
  }
  const { counts, rows } = tally(runs, (id) => gh(['run', 'view', String(id), '--repo', opts.repo, '--log']));

  const total = rows.length;
  const pct = (n) => `${((100 * n) / total).toFixed(1)}%`;
  for (const r of rows) {
    console.log(`${r.createdAt}  ${String(r.id).padEnd(12)} ${r.verdict.padEnd(13)} ${r.conclusion}  ${r.branch}`);
  }
  console.log(`\nTVLA verdict tally (last ${total} nightly runs)`);
  for (const k of ['pass', 'inconclusive', 'leak', 'usage', 'environment', 'unknown']) {
    console.log(`  ${k.padEnd(13)} ${String(counts[k]).padStart(3)}  ${pct(counts[k])}`);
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

module.exports = { verdictFromLog, parseArgs, tally, main, VERDICTS };

if (require.main === module) process.exit(main(process.argv.slice(2)));
