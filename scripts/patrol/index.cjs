#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
//
// fibemate-patrol/1 - collect live evidence, bind it to claims, render a digest.
//
//   node scripts/patrol/index.cjs [--head SHA] [--out patrol.json] [--render digest.md]
//                                 [--baseline previous-patrol.json] [--db PATH]
//                                 [--repo owner/name] [--base-url URL]
//
// The digest is a projection of the claims file, never a second opinion. If a
// number has no source, the renderer prints the reason instead of a value.
//
// Exit: 0 no drift, 1 drift found, 2 usage/collection failure.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { collect } = require('./evidence.cjs');
const { buildClaims, renderDigest, SCHEMA } = require('./claims.cjs');

function usage() {
  process.stdout.write('usage: index.cjs [--head SHA] [--out FILE] [--render FILE] [--baseline FILE] [--db PATH]\n');
}

function parseArgs(argv) {
  const out = { head: null, out: null, render: null, baseline: null, db: null, repo: 'Lennonhaha/fibemate', baseUrl: 'https://fibemate.net', maxDebt: null };
  out.repos = ['Lennonhaha/fibemate', 'Lennonhaha/fibemate-tools', 'Lennonhaha/fibemate-tauri', 'Lennonhaha/fibemate-core'];
  out.excluded = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--head') out.head = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--render') out.render = argv[++i];
    else if (a === '--baseline') out.baseline = argv[++i];
    else if (a === '--db') out.db = argv[++i];
    else if (a === '--repo') out.repo = argv[++i];
    else if (a === '--base-url') out.baseUrl = argv[++i];
    else if (a === '--max-debt') {
      const raw = argv[++i];
      if (raw === undefined || !/^\d+$/.test(String(raw).trim())) {
        console.error(`invalid --max-debt: ${raw === undefined ? 'missing value' : JSON.stringify(raw)}`);
        process.exit(2);
      }
      out.maxDebt = Number(String(raw).trim());
    }
    else if (a === '--help' || a === '-h') { usage(); process.exit(0); }
    else { console.error(`unknown argument: ${a}`); usage(); process.exit(2); }
  }
  return out;
}

function resolveHead(repo) {
  try {
    const raw = execFileSync('gh', ['api', `repos/${repo}/commits/main`, '--jq', '.sha'], { encoding: 'utf8' }).trim();
    if (raw) return { head: raw, source: `gh api repos/${repo}/commits/main` };
  } catch { /* fall through to git */ }
  try {
    const raw = execFileSync('git', ['rev-parse', 'origin/main'], { encoding: 'utf8' }).trim();
    return { head: raw, source: 'git rev-parse origin/main' };
  } catch {
    return { head: null, source: 'git rev-parse origin/main' };
  }
}

function readBaseline(file) {
  if (!file) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`baseline unreadable: ${e.message}`);
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  // The main anchor and the audited head are two different facts. `--head`
  // pins what the checks/sbom claims describe; it must never move main.head,
  // or a patrol of a branch would report that branch as production.
  const mainRef = resolveHead(args.repo);
  const resolved = args.head ? { head: args.head, source: '--head' } : mainRef;
  if (!resolved.head) {
    console.error('cannot resolve head');
    process.exit(2);
  }
  if (!mainRef.head) {
    console.error('cannot resolve main head');
    process.exit(2);
  }

  const evidence = await collect({
    repo: args.repo,
    // fibemate-core is in scope: it ships the crypto module the site serves.
    // A repo we release from but do not watch is a default absence, not a scope.
    repos: args.repos,
    head: resolved.head,
    mainHead: mainRef.head,
    repoRoot: process.cwd(),
    baseUrl: args.baseUrl,
    db: args.db,
    maxDebt: args.maxDebt,
  });
  evidence.headSource = resolved.source;
  evidence.mainHeadSource = mainRef.source;

  const baseline = readBaseline(args.baseline);
  const built = buildClaims(evidence, { baseline });
  const patrol = {
    schema: SCHEMA,
    generatedAt: evidence.generatedAt,
    repo: args.repo,
    scope: { repos: args.repos, excluded: args.excluded },
    head: resolved.head,
    headSource: resolved.source,
    mainHead: mainRef.head,
    mainHeadSource: mainRef.source,
    sources: {
      health: evidence.health,
      appVersion: evidence.appVersion,
      sbom: evidence.sbom,
      jsCounts: evidence.jsCounts,
      checks: evidence.checks,
      dependabot: evidence.dependabot,
      reruns: evidence.reruns,
      alignment: evidence.alignment,
      dbUsers: evidence.dbUsers,
      repoCounts: evidence.repoCounts,
      notifications: evidence.notifications,
      scorecard: evidence.scorecard,
    },
    claims: built.claims,
    counts: built.counts,
  };

  const json = JSON.stringify(patrol, null, 2) + '\n';
  if (args.out) {
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    fs.writeFileSync(args.out, json, 'utf8');
    const back = fs.readFileSync(args.out, 'utf8');
    if (back !== json) {
      console.error('write-back mismatch');
      process.exit(2);
    }
  } else {
    process.stdout.write(json);
  }

  const md = renderDigest(patrol);
  if (args.render) {
    fs.mkdirSync(path.dirname(path.resolve(args.render)), { recursive: true });
    fs.writeFileSync(args.render, md + '\n', 'utf8');
  }

  const failed = Object.entries(patrol.sources)
    .filter(([, v]) => v && v.error)
    .map(([k, v]) => `${k}: ${v.error}`);
  process.stderr.write(`patrol ${patrol.head.slice(0, 8)} verified=${built.counts.verified} drift=${built.counts.drift} unbound=${built.counts.unbound} ambiguous=${built.counts.ambiguous}\n`);
  for (const f of failed) process.stderr.write(`  source-error ${f}\n`);
  process.exit(built.counts.drift > 0 ? 1 : 0);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exit(2);
  });
}

module.exports = { parseArgs, resolveHead };
