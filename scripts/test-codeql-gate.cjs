#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Structural check on .github/workflows/codeql.yml: the gate that #582 asks for must exist,
// must be wired to the analyze result, and must run even when the matrix does not.
//
// Every rule here corresponds to a way the gate can be quietly turned into decoration:
//   - the job removed or renamed      -> nothing reports, or the context name changes
//   - `needs: analyze` dropped        -> `needs.analyze.result` evaluates empty
//   - `if: always()` dropped          -> a failed matrix skips the gate and the required
//                                        check never reports (blocked, not green -- still
//                                        a broken merge path)
//   - the verdict script not invoked  -> the step can echo anything and still exit 0
//   - a `paths:` filter added         -> on docs-only PRs the whole workflow is skipped,
//                                        which is exactly what the summary job exists to
//                                        make impossible
//
// F-02 / #591 adds a second job, codeql-alert-gate: same analysis verdict first, then the
// open CodeQL alerts for the analyzed ref at the Option B thresholds. It can be turned into
// decoration in the same ways plus two of its own: a missing security-events read permission
// (the alerts API call fails) and dropping the alert script's --fetch/github.ref wiring.
'use strict';

const fs = require('fs');
const path = require('path');

const WORKFLOW = path.join(__dirname, '..', '.github', 'workflows', 'codeql.yml');
const GATE_JOB = 'codeql-gate';
const ALERT_GATE_JOB = 'codeql-alert-gate';

// A job's own block: from "  <job>:" to the next top-level job key.
function jobBlock(text, job) {
  const start = text.search(new RegExp('^  ' + job + ':\\s*$', 'm'));
  if (start < 0) return null;
  const rest = text.slice(start + 1);
  const next = rest.search(/^ {2}[A-Za-z0-9_-]+:\s*$/m);
  return next < 0 ? rest : rest.slice(0, next);
}

const gateBlock = (s) => jobBlock(s, GATE_JOB);
const alertGateBlock = (s) => jobBlock(s, ALERT_GATE_JOB);

const RULES = [
  {
    id: 'gate-job-exists',
    why: 'without the job there is no context to require, and the analyze matrix keeps reporting a conclusion that satisfies the ruleset',
    test: (s) => gateBlock(s) !== null,
    expect: 'a job named ' + GATE_JOB + ' in codeql.yml',
  },
  {
    id: 'gate-checks-out-repo',
    why: 'the verdict lives in scripts/, so a job without checkout fails with MODULE_NOT_FOUND -- red for the wrong reason, and easy to mistake for the gate working',
    test: (s) => {
      const b = gateBlock(s);
      return b !== null && /uses:\s*actions\/checkout@[0-9a-f]{40}/.test(b);
    },
    expect: 'the gate job to check out the repository before running scripts/codeql-gate.cjs',
  },
  {
    id: 'gate-needs-analyze',
    why: 'needs.analyze.result is empty without the edge, so the verdict would read an empty string',
    test: (s) => {
      const b = gateBlock(s);
      return b !== null && /^\s+needs:\s*(\[[^\]]*\banalyze\b[^\]]*\]|\banalyze\b)\s*$/m.test(b);
    },
    expect: 'the gate job to declare needs: analyze',
  },
  {
    id: 'gate-always-runs',
    why: 'if: always() is what makes the gate report when the matrix fails or is skipped',
    test: (s) => {
      const b = gateBlock(s);
      return b !== null && /^\s+if:\s*always\(\)\s*$/m.test(b);
    },
    expect: 'if: always() on the gate job',
  },
  {
    id: 'gate-invokes-verdict',
    why: 'a step that does not run the tested verdict can print anything and still exit 0',
    test: (s) => {
      const b = gateBlock(s);
      if (b === null) return false;
      return /node scripts\/codeql-gate\.cjs/.test(b) && /needs\.analyze\.result/.test(b);
    },
    expect: 'the gate step to pass needs.analyze.result to scripts/codeql-gate.cjs',
  },
  {
    id: 'no-paths-filter',
    why: 'a paths filter skips the whole workflow, so a docs-only pull request never reports the gate',
    test: (s) => !/^\s+paths(-ignore)?:/m.test(s),
    expect: 'no paths / paths-ignore filter anywhere in codeql.yml',
  },
  {
    id: 'alert-gate-job-exists',
    why: 'without the job the #591 Option B alert thresholds are never evaluated in the PR',
    test: (s) => alertGateBlock(s) !== null,
    expect: 'a job named ' + ALERT_GATE_JOB + ' in codeql.yml',
  },
  {
    id: 'alert-gate-checks-out-repo',
    why: 'the alert verdict script lives in scripts/, so the job needs the repository checked out',
    test: (s) => {
      const b = alertGateBlock(s);
      return b !== null && /uses:\s*actions\/checkout@[0-9a-f]{40}/.test(b);
    },
    expect: 'the alert gate job to check out the repository before running scripts/codeql-alert-gate.cjs',
  },
  {
    id: 'alert-gate-needs-analyze',
    why: 'without the edge the job can read alerts before this ref\'s analysis has uploaded them',
    test: (s) => {
      const b = alertGateBlock(s);
      return b !== null && /^\s+needs:\s*(\[[^\]]*\banalyze\b[^\]]*\]|\banalyze\b)\s*$/m.test(b);
    },
    expect: 'the alert gate job to declare needs: analyze',
  },
  {
    id: 'alert-gate-always-runs',
    why: 'if: always() lets the alert gate run the analysis verdict when the matrix failed, instead of staying silent',
    test: (s) => {
      const b = alertGateBlock(s);
      return b !== null && /^\s+if:\s*always\(\)\s*$/m.test(b);
    },
    expect: 'if: always() on the alert gate job',
  },
  {
    id: 'alert-gate-reads-alerts',
    why: 'the alerts API rejects the call without security-events read, and a per-job permission block overrides the workflow default',
    test: (s) => {
      const b = alertGateBlock(s);
      return b !== null && /^\s+security-events:\s*read\s*$/m.test(b);
    },
    expect: 'security-events: read on the alert gate job',
  },
  {
    id: 'alert-gate-fails-closed-on-analyze',
    why: 'an analysis that did not complete must fail before any alert list is read, or a failed scan reads as zero alerts',
    test: (s) => {
      const b = alertGateBlock(s);
      if (b === null) return false;
      return /node scripts\/codeql-gate\.cjs/.test(b) && /needs\.analyze\.result/.test(b);
    },
    expect: 'the alert gate job to run scripts/codeql-gate.cjs with needs.analyze.result first',
  },
  {
    id: 'alert-gate-invokes-script',
    why: 'a job that does not run the tested alert verdict cannot block on alerts at all',
    test: (s) => {
      const b = alertGateBlock(s);
      if (b === null) return false;
      return /node scripts\/codeql-alert-gate\.cjs --fetch/.test(b) && /github\.ref/.test(b);
    },
    expect: 'the alert gate step to run scripts/codeql-alert-gate.cjs --fetch with github.ref',
  },
];

function findings(text) {
  return RULES.filter((r) => !r.test(text));
}

function report(text, label) {
  const bad = findings(text);
  for (const r of bad) {
    console.log('MISSING ' + r.id + ': expected ' + r.expect);
    console.log('  reason: ' + r.why);
  }
  console.log(
    (bad.length ? 'FAIL' : 'OK') +
      ': ' + (RULES.length - bad.length) + '/' + RULES.length +
      ' codeql gate rules hold' + (label ? ' (' + label + ')' : '')
  );
  return bad.length;
}

function mutateJob(text, job, fn) {
  const b = jobBlock(text, job);
  if (b === null) return text;
  return text.replace(b, () => fn(b));
}

function selfTest() {
  const real = fs.readFileSync(WORKFLOW, 'utf8');
  const cases = [
    ['baseline', real, 0],
    ['codeql-gate: no checkout', mutateJob(real, GATE_JOB, (b) => b.replace(/- uses: actions\/checkout@[^\n]*\n/, '')), 1],
    ['codeql-gate: no needs edge', mutateJob(real, GATE_JOB, (b) => b.replace(/^(\s+)needs:\s*analyze\s*$/m, '$1needs: []')), 1],
    ['codeql-gate: no always()', mutateJob(real, GATE_JOB, (b) => b.replace(/^(\s+)if:\s*always\(\)\s*$/m, '$1if: success()')), 1],
    ['codeql-gate: verdict not invoked', mutateJob(real, GATE_JOB, (b) => b.replace(/node scripts\/codeql-gate\.cjs/g, 'echo gate-skipped')), 1],
    [
      'paths filter added',
      real.replace(/( {2}pull_request:\n {4}branches: \[main\])/, '$1\n    paths:\n      - "**.js"'),
      1,
    ],
    [
      'alert-gate job removed',
      mutateJob(real, ALERT_GATE_JOB, () => ''),
      7,
    ],
    ['alert-gate: no checkout', mutateJob(real, ALERT_GATE_JOB, (b) => b.replace(/- uses: actions\/checkout@[^\n]*\n/, '')), 1],
    ['alert-gate: no needs edge', mutateJob(real, ALERT_GATE_JOB, (b) => b.replace(/^(\s+)needs:\s*analyze\s*$/m, '$1needs: []')), 1],
    ['alert-gate: no always()', mutateJob(real, ALERT_GATE_JOB, (b) => b.replace(/^(\s+)if:\s*always\(\)\s*$/m, '$1if: success()')), 1],
    ['alert-gate: no security-events read', mutateJob(real, ALERT_GATE_JOB, (b) => b.replace(/security-events:\s*read/, 'security-events: none')), 1],
    ['alert-gate: no analysis verdict step', mutateJob(real, ALERT_GATE_JOB, (b) => b.replace(/node scripts\/codeql-gate\.cjs/g, 'echo gate-skipped')), 1],
    ['alert-gate: alert verdict not invoked', mutateJob(real, ALERT_GATE_JOB, (b) => b.replace(/--fetch/g, '--echo')), 1],
  ];
  let pass = 0;
  for (const [name, text, want] of cases) {
    const got = findings(text).length;
    const ok = got === want;
    if (ok) pass += 1;
    console.log((ok ? 'PASS' : 'FAIL') + ' self-test ' + name + ': expected ' + want + ' missing, got ' + got);
  }
  console.log(pass + '/' + cases.length + ' self-test cases behaved as expected');
  return pass === cases.length ? 0 : 1;
}

const arg = process.argv[2];
if (arg === '--self-test') process.exit(selfTest());
if (arg && arg !== '--check') {
  console.log('usage: node scripts/test-codeql-gate.cjs [--check|--self-test]');
  process.exit(2);
}
if (!fs.existsSync(WORKFLOW)) {
  console.log('FAIL: workflow not found at ' + WORKFLOW + ' -- refusing to report success');
  process.exit(2);
}
process.exit(report(fs.readFileSync(WORKFLOW, 'utf8'), 'codeql.yml') ? 1 : 0);
