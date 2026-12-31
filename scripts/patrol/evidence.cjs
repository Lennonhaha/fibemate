#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
//
// Live evidence collection for fibemate-patrol/1.
//
// Every value this module returns carries the command or URL that produced it
// plus the moment it was fetched. Nothing is read from a cached digest: the
// whole point is that the patrol and the thing it describes cannot drift apart
// silently. A source that fails is recorded as an error, never as a zero.

'use strict';

const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const DEFAULTS = {
  repo: 'Lennonhaha/fibemate',
  baseUrl: 'https://fibemate.net',
  healthUrl: 'https://fibemate.net/health',
  timeoutMs: 20000,
  maxDebt: null,
};

function now() {
  return new Date().toISOString();
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function httpGet(url, opts = {}) {
  const res = await fetch(url, {
    method: opts.method || 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(opts.timeoutMs || DEFAULTS.timeoutMs),
  });
  return res;
}

function ghLines(args) {
  const out = execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  return out.split('\n').filter(Boolean);
}

// ---------------------------------------------------------------- collectors

async function collectHealth(url) {
  const fetchedAt = now();
  const res = await httpGet(url);
  const body = await res.text();
  let json = null;
  try { json = JSON.parse(body); } catch { /* recorded below */ }
  return {
    source: `GET ${url}`,
    fetchedAt,
    status: res.status,
    json,
    error: json ? null : 'health is not JSON',
  };
}

async function collectAppVersion(baseUrl) {
  const fetchedAt = now();
  const res = await httpGet(baseUrl, { method: 'HEAD' });
  const raw = res.headers.get('x-app-version') || '';
  const m = /\(([0-9a-f]{7,40})\)/i.exec(raw);
  return { source: `HEAD ${baseUrl}`, fetchedAt, raw, sha: m ? m[1] : null };
}

// Byte comparison, not text: a re-encoded body hashes differently and would
// report drift that does not exist.
async function collectSbom(url, repoRoot, head) {
  const fetchedAt = now();
  const res = await httpGet(url);
  const remote = Buffer.from(await res.arrayBuffer());
  let local = null;
  let localError = null;
  try {
    local = execFileSync('git', ['show', `${head}:www/docs/sbom.cdx.json`], {
      cwd: repoRoot, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    localError = 'git show failed';
  }
  return {
    source: `GET ${url} + git show ${head}:www/docs/sbom.cdx.json`,
    fetchedAt,
    url,
    remoteSha256: sha256(remote),
    localSha256: local ? sha256(local) : null,
    remoteBytes: remote.length,
    localBytes: local ? local.length : null,
    error: localError,
  };
}

async function collectJsCounts(url) {
  const fetchedAt = now();
  const res = await httpGet(url);
  const body = await res.text();
  const count = (needle) => body.split(needle).length - 1;
  return {
    source: `GET ${url}`,
    fetchedAt,
    url,
    scope: 'served file at this URL (single file, whole body)',
    hashCount: count('IANA #4590'),
    plainCount: count('IANA 4590'),
  };
}

function collectChecks(repo, head) {
  const fetchedAt = now();
  const lines = ghLines([
    'api', `repos/${repo}/commits/${head}/check-runs?per_page=100`, '--paginate', '--jq',
    '.check_runs[] | [.name, .status, (.conclusion // ""), (.started_at // "")] | @tsv',
  ]);
  const best = new Map();
  for (const line of lines) {
    const [name, status, conclusion, startedAt] = line.split('\t');
    const prev = best.get(name);
    if (!prev || String(startedAt) > String(prev.startedAt)) best.set(name, { name, status, conclusion, startedAt });
  }
  const byConclusion = {};
  for (const c of best.values()) {
    const k = c.conclusion || c.status;
    byConclusion[k] = (byConclusion[k] || 0) + 1;
  }
  return {
    source: `gh api repos/${repo}/commits/${head}/check-runs`,
    fetchedAt,
    total: best.size,
    dedupe: 'per check name, keep the run with the latest started_at',
    byConclusion,
  };
}

function collectDependabot(repo) {
  const fetchedAt = now();
  const lines = ghLines([
    'api', `repos/${repo}/dependabot/alerts?state=open&per_page=100`, '--paginate', '--jq', '.[].number',
  ]);
  return { source: `gh api repos/${repo}/dependabot/alerts?state=open`, fetchedAt, open: lines.length };
}

function collectReruns(repo, head) {
  const fetchedAt = now();
  const lines = ghLines([
    'api', `repos/${repo}/actions/runs?head_sha=${head}&per_page=100`, '--paginate', '--jq',
    '.workflow_runs[] | [.name, (.run_attempt|tostring)] | @tsv',
  ]);
  let max = 0;
  const names = new Set();
  for (const line of lines) {
    const [name, attempt] = line.split('\t');
    const n = Number(attempt);
    if (Number.isFinite(n) && n > max) max = n;
    if (n > 1) names.add(`${name || '?'}#${attempt}`);
  }
  return { source: `gh api repos/${repo}/actions/runs?head_sha=${head}`, fetchedAt, maxAttempt: max || null, attemptedNames: [...names] };
}

function collectAlignment(repoRoot, head, maxDebt) {
  const fetchedAt = now();
  const args = ['scripts/check-deploy-alignment.cjs', '--repo', '.', '--ref', head];
  if (maxDebt !== null && maxDebt !== undefined) args.push('--max-debt', String(maxDebt));
  args.push('--json');
  try {
    const out = execFileSync('node', args, {
      cwd: repoRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const parsed = JSON.parse(out.trim().split('\n').pop());
    return { source: 'scripts/check-deploy-alignment.cjs', fetchedAt, ...parsed, budget: parsed.maxDebt !== undefined ? parsed.maxDebt : maxDebt };
  } catch (e) {
    // exit 1 is DRIFT and still carries JSON on stdout; exit 2 is UNKNOWN.
    try {
      const parsed = JSON.parse(String(e.stdout || '').trim().split('\n').pop());
      return { source: 'scripts/check-deploy-alignment.cjs', fetchedAt, ...parsed, budget: parsed.maxDebt !== undefined ? parsed.maxDebt : maxDebt };
    } catch {
      return { source: 'scripts/check-deploy-alignment.cjs', fetchedAt, error: (e.stderr || e.message || '').toString().slice(0, 200) };
    }
  }
}

function collectDbUsers(dbPath) {
  const fetchedAt = now();
  if (!dbPath) return { source: 'sqlite3 fibemate.db', fetchedAt, users: null, error: 'no --db path' };
  try {
    const Database = require('better-sqlite3');
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const row = db.prepare('select count(*) as c from users').get();
    db.close();
    return { source: `sqlite3 ${dbPath}`, fetchedAt, users: row.c, error: null };
  } catch (e) {
    return { source: `sqlite3 ${dbPath}`, fetchedAt, users: null, error: e.message.slice(0, 200) };
  }
}

function collectRepoCounts(repos, deps = {}) {
  const run = deps.ghLines || ghLines;
  const fetchedAt = now();
  const per = {};
  let issues = 0;
  let pulls = 0;
  for (const repo of repos) {
    const row = { issues: null, pulls: null };
    per[repo] = row;
    // Two independent reads: a pull failure must not discard a good issue count.
    try {
      const issueLines = run(['api', `repos/${repo}/issues?state=open&per_page=100`, '--paginate', '--jq',
        '.[] | [(.number|tostring), (if .pull_request then "pr" else "issue" end)] | @tsv']);
      row.issues = issueLines.filter((l) => l.endsWith('\tissue')).length;
      row.pullsSeenInIssues = issueLines.filter((l) => l.endsWith('\tpr')).length;
      issues += row.issues;
    } catch (e) {
      row.issuesError = (e.stderr || e.message || '').toString().slice(0, 200);
    }
    try {
      const pullLines = run(['api', `repos/${repo}/pulls?state=open&per_page=100`, '--paginate', '--jq', '.[].number']);
      row.pulls = pullLines.length;
      pulls += row.pulls;
    } catch (e) {
      row.pullsError = (e.stderr || e.message || '').toString().slice(0, 200);
    }
  }
  return { source: 'gh api issues/pulls state=open (per repo)', fetchedAt, issues, pulls, per };
}

function collectNotifications() {
  const fetchedAt = now();
  const lines = ghLines(['api', 'notifications?all=false&per_page=100', '--paginate', '--jq', '.[].id']);
  return {
    source: 'gh api notifications?all=false',
    fetchedAt,
    open: lines.length,
    scope: 'open notifications at fetch time; not windowed, not grouped by reason',
  };
}

async function collectScorecard(repo) {
  const fetchedAt = now();
  const url = `https://api.securityscorecards.dev/projects/github.com/${repo}`;
  const res = await httpGet(url);
  const body = await res.text();
  const json = JSON.parse(body);
  return { source: `GET ${url}`, fetchedAt, score: json.score, date: json.date, commit: json.commit ? String(json.commit).slice(0, 12) : null };
}

async function collect(opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const out = {
    schema: 'fibemate-patrol/1',
    generatedAt: now(),
    repo: o.repo,
    repos: o.repos || [o.repo],
    baseUrl: o.baseUrl,
    head: o.head || null,
    mainHead: o.mainHead || o.head || null,
    health: null,
    appVersion: null,
    sbom: null,
    jsCounts: null,
    checks: null,
    dependabot: null,
    reruns: null,
    alignment: null,
    dbUsers: null,
    repoCounts: null,
    notifications: null,
    scorecard: null,
  };

  const attempts = [
    ['health', () => collectHealth(o.healthUrl)],
    ['appVersion', () => collectAppVersion(o.baseUrl)],
    ['sbom', () => collectSbom(`${o.baseUrl}/docs/sbom.cdx.json`, o.repoRoot, o.head)],
    ['jsCounts', () => collectJsCounts(`${o.baseUrl}/crypto/hybrid-kem-client.js`)],
    ['checks', async () => collectChecks(o.repo, o.head)],
    ['dependabot', async () => collectDependabot(o.repo)],
    ['reruns', async () => collectReruns(o.repo, o.head)],
    ['alignment', async () => collectAlignment(o.repoRoot, o.head, o.maxDebt)],
    ['dbUsers', async () => collectDbUsers(o.db)],
    ['repoCounts', async () => collectRepoCounts(o.repos || [o.repo])],
    ['notifications', async () => collectNotifications()],
    ['scorecard', async () => collectScorecard(o.repo)],
  ];
  for (const [key, fn] of attempts) {
    try {
      out[key] = await fn();
    } catch (e) {
      out[key] = { source: key, error: (e.stderr || e.message || '').toString().slice(0, 300), fetchedAt: now() };
    }
  }
  return out;
}

module.exports = { DEFAULTS, collect, collectHealth, collectSbom, collectChecks, collectRepoCounts, sha256 };
