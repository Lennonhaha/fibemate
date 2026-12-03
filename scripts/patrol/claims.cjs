#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
//
// Claim binding for fibemate-patrol/1.
//
// The patrol exists because a report whose numbers were typed by hand is
// indistinguishable from a claim nobody verified. This module takes evidence
// collected live (see evidence.cjs) and binds each number to the source that
// produced it. Rendering happens elsewhere and is forbidden from inventing a
// number: if a claim is not verified, the digest prints the reason instead.
//
// status semantics:
//   verified  - the sources exist, agree, and the comparison is recorded in cmp
//   drift     - the sources exist and disagree; both values are kept
//   unbound   - no comparable evidence (missing source, no previous value, ...)
//   ambiguous - evidence exists but cannot decide (flaky, conflicting scopes)

'use strict';

const SCHEMA = 'fibemate-patrol/1';

function claim(key, value, opts = {}) {
  return {
    key,
    value: value === undefined ? null : value,
    status: opts.status || 'unbound',
    reason: opts.reason || null,
    sources: opts.sources || [],
    // Every claim states what it is about: which repos, which URL, which file
    // at which commit. A number without a scope is not reviewable.
    scope: opts.scope || null,
    // When the value was fetched, not when the digest was rendered.
    at: opts.at || null,
    cmp: opts.cmp || null,
    note: opts.note || null,
  };
}

function reposOf(ev) {
  if (ev.repos && ev.repos.length) return ev.repos.slice();
  if (ev.repoCounts && ev.repoCounts.per) return Object.keys(ev.repoCounts.per);
  return ev.repo ? [ev.repo] : [];
}

function isSha(s) {
  return typeof s === 'string' && /^[0-9a-f]{7,40}$/i.test(s);
}

// All values present and byte-identical after normalising to lower case.
function sameCommit(a, b) {
  if (!isSha(a) || !isSha(b)) return false;
  const x = String(a).toLowerCase();
  const y = String(b).toLowerCase();
  return x === y || (x.length >= 7 && y.startsWith(x)) || (y.length >= 7 && x.startsWith(y));
}

function allEqual(values) {
  const present = values.filter((v) => v !== null && v !== undefined && v !== '');
  if (present.length !== values.length) return { ok: false, missing: values.length - present.length };
  const norm = present.map((v) => String(v).toLowerCase());
  return { ok: norm.every((v) => sameCommit(v, norm[0])), values: norm };
}

function bindDeployCommit(ev) {
  const h = ev.health && ev.health.json ? ev.health.json : null;
  const b = h && h.build && h.build.commit;
  const s = h && h.served && h.served.commit;
  const v = ev.appVersion && ev.appVersion.sha;
  const src = [];
  if (b) src.push('health.build.commit');
  if (s) src.push('health.served.commit');
  if (v) src.push('x-app-version');
  const eq = allEqual([b || null, s || null, v || null]);
  const scope = { baseUrl: ev.baseUrl || 'https://fibemate.net' };
  const at = (ev.health && ev.health.fetchedAt) || null;
  if (!b && !s) {
    return claim('deploy.commit', null, { reason: 'health_unreachable', sources: src, scope, at });
  }
  if (eq.missing > 0) {
    // Missing evidence is not the same as contradicting evidence: one source
    // being absent must not be reported as if two sources disagreed.
    return claim('deploy.commit', { build: b || null, served: s || null, version: v || null }, {
      status: 'ambiguous',
      reason: 'source_missing',
      sources: src,
      scope,
      at,
      cmp: `build=${b ? 'present' : 'missing'} served=${s ? 'present' : 'missing'} version=${v ? 'present' : 'missing'}`,
    });
  }
  if (!eq.ok) {
    return claim('deploy.commit', { build: b || null, served: s || null, version: v || null }, {
      status: 'drift',
      reason: 'sources_disagree',
      sources: src,
      scope,
      at,
      cmp: 'three-source-exact',
    });
  }
  return claim('deploy.commit', eq.values[0], { status: 'verified', sources: src, scope, at, cmp: 'three-source-exact' });
}

function bindMatchesProcess(ev) {
  const h = ev.health && ev.health.json ? ev.health.json : null;
  const m = h && h.served && h.served.matches_process;
  const scope = { baseUrl: ev.baseUrl || 'https://fibemate.net' };
  const at = (ev.health && ev.health.fetchedAt) || null;
  if (m === undefined || m === null) {
    return claim('deploy.matches_process', null, { reason: 'served_block_missing', sources: ['health.served'], scope, at });
  }
  return m === true
    ? claim('deploy.matches_process', true, { status: 'verified', sources: ['health.served.matches_process'], scope, at })
    : claim('deploy.matches_process', false, { status: 'drift', reason: 'served_tree_differs_from_process', sources: ['health.served.matches_process'], scope, at });
}

function bindAlignment(ev) {
  const a = ev.alignment;
  const scope = { repo: ev.repo || null, servedAt: (a && a.served) || null };
  if (!a || a.error) {
    return claim('deploy.alignment', null, { reason: 'alignment_unavailable', sources: ['check-deploy-alignment'], scope });
  }
  const detail = `served=${a.served || '?'} debt=${a.debt} budget=${a.budget}`;
  const base = { sources: ['check-deploy-alignment'], scope, at: a.fetchedAt || null, cmp: detail };
  if (a.state === 'ALIGNED') {
    return claim('deploy.alignment', a.state, { ...base, status: 'verified' });
  }
  if (a.state === 'DRIFT') {
    return claim('deploy.alignment', a.state, { ...base, status: 'drift', reason: 'debt_over_budget' });
  }
  return claim('deploy.alignment', a.state || null, { ...base, status: 'unbound', reason: 'alignment_unknown' });
}

function bindSbom(ev) {
  const local = ev.sbom && ev.sbom.localSha256;
  const remote = ev.sbom && ev.sbom.remoteSha256;
  const scope = { path: 'www/docs/sbom.cdx.json', at: ev.head || null, url: (ev.sbom && ev.sbom.url) || null };
  const at = (ev.sbom && ev.sbom.fetchedAt) || null;
  if (!local || !remote) {
    return claim('sbom.sha256', { local: local || null, remote: remote || null }, {
      reason: 'sbom_source_missing',
      sources: ['git show', 'https'],
      scope,
      at,
    });
  }
  return local === remote
    ? claim('sbom.sha256', local, { status: 'verified', sources: [`git show ${ev.head || '?'}:www/docs/sbom.cdx.json`, ev.sbom.url], scope, at, cmp: 'byte-identical' })
    : claim('sbom.sha256', { local, remote }, { status: 'drift', reason: 'served_sbom_differs_from_repo', sources: ['git', 'https'], scope, at, cmp: 'byte-identical' });
}

function bindJsCounts(ev) {
  const j = ev.jsCounts;
  if (!j || j.error) {
    return claim('js.iana_hash_count', null, { reason: 'js_unreachable', sources: [j && j.url].filter(Boolean), scope: { url: (j && j.url) || null } });
  }
  return claim('js.iana_hash_count', j.hashCount, {
    status: j.hashCount === 0 && j.plainCount > 0 ? 'verified' : 'ambiguous',
    reason: j.hashCount === 0 && j.plainCount > 0 ? null : 'text_not_observed_in_scope',
    sources: [j.url],
    scope: { url: j.url, scope: j.scope },
    at: j.fetchedAt || null,
    cmp: `scope=${j.scope}; find('IANA #4590')=${j.hashCount}; find('IANA 4590')=${j.plainCount}`,
  });
}

function bindChecks(ev) {
  const c = ev.checks;
  if (!c || c.error) {
    return claim('checks.total', null, { reason: 'check_runs_unavailable', sources: [`gh api commits/${ev.head || '?'}/check-runs`], scope: { repo: ev.repo || null, at: ev.head || null } });
  }
  const failed = c.byConclusion.failure || 0;
  const success = c.byConclusion.success || 0;
  const skipped = c.byConclusion.skipped || 0;
  const allSkipped = success === 0 && skipped > 0 && failed === 0;
  return claim('checks.total', c.total, {
    status: failed === 0 ? (allSkipped ? 'ambiguous' : 'verified') : 'drift',
    reason: failed > 0 ? `${failed} check(s) failed` : (allSkipped ? 'all_checks_skipped' : null),
    sources: [`gh api commits/${ev.head}:check-runs`],
    scope: { repo: ev.repo || null, at: ev.head || null },
    at: c.fetchedAt || null,
    cmp: `${c.dedupe}; success=${success} failure=${failed} skipped=${skipped} cancelled=${c.byConclusion.cancelled || 0}`,
  });
}

function bindDependabot(ev) {
  const d = ev.dependabot;
  if (!d || d.error) {
    return claim('dependabot.open', null, { reason: 'dependabot_unavailable', sources: ['gh api dependabot/alerts?state=open'], scope: { repo: ev.repo || null, state: 'open' } });
  }
  return claim('dependabot.open', d.open, {
    status: 'verified',
    sources: ['gh api dependabot/alerts?state=open'],
    scope: { repo: ev.repo || null, state: 'open' },
    at: d.fetchedAt || null,
    cmp: `fetchedAt=${d.fetchedAt}`,
  });
}

function readUsers(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return { value: v, source: null, error: null, fetchedAt: null };
  if (v && typeof v === 'object') {
    return {
      value: typeof v.users === 'number' ? v.users : null,
      source: v.source || null,
      error: v.error || null,
      fetchedAt: v.fetchedAt || null,
    };
  }
  return { value: null, source: null, error: null, fetchedAt: null };
}

function bindUsers(ev, baseline) {
  const u = readUsers(ev.dbUsers);
  const src = [u.source || 'sqlite3 users'];
  const scope = { db: u.source || null };
  if (u.value === null) {
    return claim('db.users', null, { reason: 'db_not_readable', sources: src, scope });
  }
  const prev = baseline && baseline.claims
    ? (baseline.claims.find((c) => c.key === 'db.users') || {}).value
    : undefined;
  if (prev === undefined || prev === null) {
    return claim('db.users', u.value, { reason: 'no_previous_value', sources: src, scope, at: u.fetchedAt, note: 'pass --baseline to bind a delta' });
  }
  const delta = u.value - prev;
  return claim('db.users', u.value, {
    status: delta === 0 ? 'verified' : 'drift',
    reason: delta === 0 ? null : `delta=${delta}`,
    sources: src,
    scope,
    at: u.fetchedAt,
    cmp: `previous=${prev} delta=${delta}`,
  });
}

function bindFlaky(ev) {
  const f = ev.reruns;
  if (!f || f.error || f.maxAttempt === null) {
    return claim('ci.max_run_attempt', null, { reason: 'run_attempts_unavailable', sources: ['gh api actions/runs?head_sha'], scope: { repo: ev.repo || null, at: ev.head || null } });
  }
  return claim('ci.max_run_attempt', f.maxAttempt, {
    status: f.maxAttempt <= 1 ? 'verified' : 'ambiguous',
    reason: f.maxAttempt <= 1 ? null : 'flaky_signal',
    sources: ['gh api actions/runs?head_sha'],
    scope: { repo: ev.repo || null, at: ev.head || null },
    at: f.fetchedAt || null,
    note: f.attemptedNames.join(', ') || null,
  });
}

function bindIssues(ev) {
  const c = ev.repoCounts;
  const repos = reposOf(ev);
  const scope = { repos, state: 'open' };
  if (!c || c.error) {
    return claim('issues.open', null, { reason: 'repo_counts_unavailable', sources: ['gh api issues?state=open'], scope });
  }
  const errors = Object.entries(c.per || {}).filter(([, v]) => v.error).map(([k]) => k);
  return claim('issues.open', c.issues, {
    status: errors.length ? 'ambiguous' : 'verified',
    reason: errors.length ? `repo_error: ${errors.join(', ')}` : null,
    sources: ['gh api issues?state=open (pull requests excluded)'],
    scope,
    at: c.fetchedAt || null,
    cmp: Object.entries(c.per || {}).map(([k, v]) => `${k.replace('Lennonhaha/', '')}=${v.issues === undefined || v.issues === null ? 'ERR' : v.issues}`).join(' '),
  });
}

function bindPulls(ev) {
  const c = ev.repoCounts;
  const repos = reposOf(ev);
  const scope = { repos, state: 'open' };
  if (!c || c.error) {
    return claim('pulls.open', null, { reason: 'repo_counts_unavailable', sources: ['gh api pulls?state=open'], scope });
  }
  const errors = Object.entries(c.per || {}).filter(([, v]) => v.error || v.pullsError).map(([k]) => k);
  return claim('pulls.open', c.pulls, {
    status: errors.length ? 'ambiguous' : 'verified',
    reason: errors.length ? `repo_error: ${errors.join(', ')}` : null,
    sources: ['gh api pulls?state=open'],
    scope,
    at: c.fetchedAt || null,
    cmp: Object.entries(c.per || {}).map(([k, v]) => `${k.replace('Lennonhaha/', '')}=${v.pulls === undefined || v.pulls === null ? 'ERR' : v.pulls}`).join(' '),
  });
}

function bindNotifications(ev) {
  const n = ev.notifications;
  if (!n || n.error) {
    return claim('notifications.open', null, { reason: 'notifications_unavailable', sources: ['gh api notifications?all=false'], scope: { scope: 'open notifications at fetch time' } });
  }
  return claim('notifications.open', n.open, {
    status: 'verified',
    sources: ['gh api notifications?all=false'],
    scope: { scope: n.scope },
    at: n.fetchedAt || null,
    cmp: `scope=${n.scope}; fetchedAt=${n.fetchedAt}`,
  });
}

function bindScorecard(ev) {
  const s = ev.scorecard;
  if (!s || s.error || s.score === undefined) {
    return claim('scorecard.score', null, { reason: 'scorecard_unavailable', sources: ['api.securityscorecards.dev'], scope: { repo: ev.repo || null } });
  }
  return claim('scorecard.score', s.score, {
    status: 'verified',
    sources: [s.source],
    scope: { repo: ev.repo || null, date: s.date || null },
    at: s.fetchedAt || null,
    cmp: `date=${s.date}; commit=${s.commit}`,
  });
}

function buildClaims(ev, opts = {}) {
  const baseline = opts.baseline || null;
  const claims = [
    // main.head is production's anchor and is always resolved from main.
    // patrol.head records which commit this report audited: with --head they
    // intentionally differ, and silently merging them would make a branch
    // patrol look like a statement about production.
    claim('main.head', ev.mainHead || null, {
      status: isSha(ev.mainHead) ? 'verified' : 'unbound',
      reason: isSha(ev.mainHead) ? null : 'main_head_unavailable',
      sources: [`gh api repos/${ev.repo || '?'}/commits/main`],
      scope: { repo: ev.repo || null, ref: 'main' },
      at: ev.generatedAt || null,
    }),
    claim('patrol.head', ev.head || null, {
      status: isSha(ev.head) ? 'verified' : 'unbound',
      reason: isSha(ev.head)
        ? (ev.headSource === '--head' ? 'pinned_by_flag' : null)
        : 'patrol_head_unavailable',
      sources: [ev.headSource === '--head' ? '--head' : `gh api repos/${ev.repo || '?'}/commits/main`],
      scope: { repo: ev.repo || null, ref: ev.headSource === '--head' ? 'pinned' : 'main' },
      at: ev.generatedAt || null,
    }),
    bindDeployCommit(ev),
    bindMatchesProcess(ev),
    bindAlignment(ev),
    bindSbom(ev),
    bindJsCounts(ev),
    bindChecks(ev),
    bindDependabot(ev),
    bindFlaky(ev),
    bindUsers(ev, baseline),
    bindIssues(ev),
    bindPulls(ev),
    bindNotifications(ev),
    bindScorecard(ev),
  ];
  const counts = { verified: 0, drift: 0, unbound: 0, ambiguous: 0 };
  for (const c of claims) counts[c.status] = (counts[c.status] || 0) + 1;
  return { claims, counts };
}

function cell(v) {
  if (v === null || v === undefined) return '[待补]';
  if (typeof v === 'object') return '`' + JSON.stringify(v) + '`';
  return String(v);
}

// Backslashes first, then pipes: escaping only the pipe leaves a trailing
// backslash that re-opens the cell it was meant to protect.
function mdEscape(s) {
  return String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

// The renderer only formats claims. It never computes a number of its own:
// every digit in the output below comes from a claim value.
function renderDigest(patrol) {
  const L = [];
  L.push(`# FIBEMATE patrol - ${patrol.generatedAt}`);
  L.push('');
  L.push(`schema: \`${patrol.schema}\` | claims: ${patrol.claims.length} | verified ${patrol.counts.verified} / drift ${patrol.counts.drift} / unbound ${patrol.counts.unbound} / ambiguous ${patrol.counts.ambiguous}`);
  L.push('');
  L.push('| claim | value | status | scope | evidence |');
  L.push('|---|---|---|---|---|');
  for (const c of patrol.claims) {
    const ev = c.cmp || (c.sources || []).join('<br>') || c.reason || '';
    const shown = c.status === 'unbound' || c.status === 'ambiguous' ? '[待补]' : cell(c.value);
    L.push(`| ${c.key} | ${shown} | ${c.status}${c.reason ? ` (${c.reason})` : ''} | ${mdEscape(JSON.stringify(c.scope || {}))} | ${mdEscape(ev)} |`);
  }
  L.push('');
  const pending = patrol.claims.filter((c) => c.status !== 'verified');
  L.push('## 待补 / 歧义');
  L.push('');
  if (!pending.length) {
    L.push('- none');
  } else {
    for (const c of pending) L.push(`- ${c.key}: ${c.status}${c.reason ? ` - ${c.reason}` : ''}${c.note ? ` (${c.note})` : ''}`);
  }
  L.push('');
  return L.join('\n');
}

module.exports = { SCHEMA, claim, buildClaims, renderDigest, allEqual, isSha };
