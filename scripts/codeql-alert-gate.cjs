#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Decide whether open CodeQL alerts block the analyzed ref (#591 Option B).
//
// Thresholds (approved 2026-11-19, issue #591):
//   - security alerts   -> block at security_severity_level high or critical
//   - non-security      -> block at rule.severity "error" only
//   - dismissed / fixed alerts and non-CodeQL tools are ignored
//
// This is the repo-side companion to the ruleset `code_scanning` rule, which is
// what actually blocks a merge (CodeQL uploads SARIF and exits 0 regardless of
// findings, so a job conclusion cannot express severity blocking). The workflow
// runs scripts/codeql-gate.cjs first, so an analysis that did not complete can
// never be presented as "zero alerts".
//
// Same-PR dismissal path (documented, executable):
//   An alert that is a false positive is dismissed on the alert itself, not by
//   relaxing this script:
//     gh api -X PATCH repos/<owner>/<repo>/code-scanning/alerts/<number> \
//       -f state=dismissed -f dismissed_reason="false positive" \
//       -f dismissed_comment="<why>"
//   The gate reads state=open, so a dismissed alert stops blocking that ref; the
//   dismissal reason/comment stays on the alert record as the audit trail.
//
// Exit codes: 0 pass, 1 blocked, 2 error / no conclusion (shape mismatch, API
// failure, usage). Shape is checked before any verdict is printed.
//
// Usage:
//   node scripts/codeql-alert-gate.cjs --self-test
//   node scripts/codeql-alert-gate.cjs --file <saved-alerts.json>
//   node scripts/codeql-alert-gate.cjs --fetch --repo <owner/repo> --ref <ref>
//
// --fetch reads GH_TOKEN / GITHUB_TOKEN from the environment and never prints it.
'use strict';

const fs = require('fs');
const https = require('https');

const EXIT = { PASS: 0, BLOCK: 1, ERROR: 2 };

function isSecurityAlert(alert) {
  const tags = alert.rule.tags || [];
  return tags.some((t) => String(t).toLowerCase() === 'security') || alert.rule.security_severity_level !== undefined;
}

function validateAlert(a, i) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return 'alert[' + i + '] is not an object';
  if (typeof a.number !== 'number') return 'alert[' + i + '] missing numeric number';
  if (typeof a.state !== 'string') return 'alert[' + i + '] missing state';
  if (!a.tool || typeof a.tool.name !== 'string') return 'alert[' + i + '] missing tool.name';
  if (!a.rule || typeof a.rule.id !== 'string') return 'alert[' + i + '] missing rule.id';
  if (typeof a.rule.severity !== 'string') return 'alert[' + i + '] missing rule.severity';
  if (a.rule.tags !== undefined && !Array.isArray(a.rule.tags)) return 'alert[' + i + '] rule.tags is not an array';
  return null;
}

function classify(a) {
  const secLevel = String(a.rule.security_severity_level || '').toLowerCase();
  const security = isSecurityAlert(a);
  if (security) {
    if (!['low', 'medium', 'high', 'critical'].includes(secLevel)) {
      return { error: 'security alert #' + a.number + ' has no classifiable security_severity_level' };
    }
    return { block: secLevel === 'high' || secLevel === 'critical', why: 'security=' + secLevel };
  }
  return { block: a.rule.severity === 'error', why: 'non-security severity=' + a.rule.severity };
}

function verdict(alerts) {
  if (!Array.isArray(alerts)) return { code: EXIT.ERROR, why: 'shape: alerts payload is not an array' };
  for (let i = 0; i < alerts.length; i++) {
    const err = validateAlert(alerts[i], i);
    if (err) return { code: EXIT.ERROR, why: 'shape: ' + err };
  }
  const blocking = [];
  let checked = 0;
  for (const a of alerts) {
    if (a.tool.name !== 'CodeQL') continue;
    if (a.state !== 'open') continue;
    const c = classify(a);
    if (c.error) return { code: EXIT.ERROR, why: 'shape: ' + c.error };
    checked += 1;
    if (c.block) blocking.push({ number: a.number, rule: a.rule.id, why: c.why, alert: a });
  }
  return { code: blocking.length ? EXIT.BLOCK : EXIT.PASS, checked, blocking };
}

function describe(a) {
  const loc = a && a.most_recent_instance && a.most_recent_instance.location;
  const where = loc && loc.path ? ' ' + loc.path + (loc.start_line ? ':' + loc.start_line : '') : '';
  return '#' + a.number + ' ' + a.rule.id + where;
}

function httpGetJson(url, token) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: 'Bearer ' + token,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'fibemate-codeql-alert-gate',
        },
        timeout: 30000,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          let json;
          try {
            json = JSON.parse(body);
          } catch (_) {
            return reject(new Error('HTTP ' + res.statusCode + ': non-JSON body'));
          }
          resolve({ status: res.statusCode, headers: res.headers, json });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
  });
}

async function fetchAlerts(repo, ref, token) {
  const all = [];
  let url =
    'https://api.github.com/repos/' + repo +
    '/code-scanning/alerts?state=open&tool_name=CodeQL&per_page=100&ref=' + encodeURIComponent(ref);
  for (let page = 0; url && page < 50; page++) {
    const { status, headers, json } = await httpGetJson(url, token);
    if (status !== 200) {
      const msg = json && json.message ? ' (' + json.message + ')' : '';
      throw new Error('GitHub API HTTP ' + status + ' for ' + ref + msg);
    }
    if (!Array.isArray(json)) throw new Error('shape: alerts page is not an array');
    all.push(...json);
    const link = headers.link || '';
    const next = /<([^>]+)>;\s*rel="next"/.exec(link);
    url = next ? next[1] : null;
  }
  if (url) throw new Error('pagination exceeded 50 pages');
  return all;
}

function printVerdict(v, label) {
  if (v.code === EXIT.ERROR) {
    console.log('NO CONCLUSION: ' + v.why);
    return;
  }
  console.log('open CodeQL alerts checked: ' + v.checked + (label ? ' (' + label + ')' : ''));
  for (const b of v.blocking) {
    console.log('BLOCK ' + describe(b.alert) + ' [' + b.why + ']');
  }
  console.log(v.code === EXIT.BLOCK ? 'FAIL: ' + v.blocking.length + ' alert(s) at blocking threshold' : 'OK: no CodeQL alert at blocking threshold');
}

const A = (number, rule, extra) =>
  Object.assign(
    { number, state: 'open', tool: { name: 'CodeQL' }, rule: Object.assign({ id: rule.id, severity: rule.severity, tags: rule.tags || [] }, rule.security_severity_level !== undefined ? { security_severity_level: rule.security_severity_level } : {}), most_recent_instance: { location: { path: 'src/example.js', start_line: 10 } } },
    extra || {}
  );

const SELF_TESTS = [
  ['empty list', [], EXIT.PASS],
  ['open security high blocks', [A(1, { id: 'js/insecure-randomness', severity: 'warning', security_severity_level: 'high', tags: ['security'] })], EXIT.BLOCK],
  ['open security critical blocks', [A(2, { id: 'js/code-injection', severity: 'error', security_severity_level: 'critical', tags: ['security'] })], EXIT.BLOCK],
  ['open security medium passes', [A(3, { id: 'js/log-injection', severity: 'error', security_severity_level: 'medium', tags: ['security'] })], EXIT.PASS],
  ['open security low passes', [A(4, { id: 'js/x', severity: 'warning', security_severity_level: 'low', tags: ['security'] })], EXIT.PASS],
  ['open non-security error blocks', [A(5, { id: 'js/unused-local-variable', severity: 'error', tags: [] })], EXIT.BLOCK],
  ['open non-security warning passes', [A(6, { id: 'js/unused-local-variable', severity: 'warning', tags: [] })], EXIT.PASS],
  ['open non-security note passes', [A(7, { id: 'js/unused-local-variable', severity: 'note', tags: [] })], EXIT.PASS],
  ['dismissed high does not block', [A(8, { id: 'js/insecure-randomness', severity: 'warning', security_severity_level: 'high', tags: ['security'] }, { state: 'dismissed' })], EXIT.PASS],
  ['fixed high does not block', [A(9, { id: 'js/insecure-randomness', severity: 'warning', security_severity_level: 'high', tags: ['security'] }, { state: 'fixed' })], EXIT.PASS],
  ['other tool ignored', [A(10, { id: 'js/insecure-randomness', severity: 'error', security_severity_level: 'high', tags: ['security'] }, { tool: { name: 'ESLint' } })], EXIT.PASS],
  ['not an array -> error', { message: 'Not Found' }, EXIT.ERROR],
  ['item missing rule -> error', [{ number: 1, state: 'open', tool: { name: 'CodeQL' } }], EXIT.ERROR],
  ['security alert without sev level -> error', [A(11, { id: 'js/x', severity: 'error', tags: ['security'] })], EXIT.ERROR],
  ['missing state -> error', [{ number: 12, tool: { name: 'CodeQL' }, rule: { id: 'js/x', severity: 'note' } }], EXIT.ERROR],
];

function selfTest() {
  let pass = 0;
  for (const [name, input, want] of SELF_TESTS) {
    const got = verdict(input).code;
    const ok = got === want;
    if (ok) pass += 1;
    console.log((ok ? 'PASS' : 'FAIL') + ' self-test ' + name + ': exit ' + got + ' (want ' + want + ')');
  }
  console.log(pass + '/' + SELF_TESTS.length + ' self-test cases behaved as expected');
  return pass === SELF_TESTS.length ? 0 : 1;
}

async function main(argv) {
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };

  if (argv.includes('--fetch')) {
    const repo = flag('--repo');
    const ref = flag('--ref');
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
    if (!repo || !ref) {
      console.log('NO CONCLUSION: --fetch needs --repo <owner/repo> and --ref <git-ref>');
      return EXIT.ERROR;
    }
    if (!token) {
      console.log('NO CONCLUSION: --fetch needs GH_TOKEN or GITHUB_TOKEN');
      return EXIT.ERROR;
    }
    let alerts;
    try {
      alerts = await fetchAlerts(repo, ref, token);
    } catch (e) {
      console.log('NO CONCLUSION: ' + (e && e.message ? e.message : String(e)));
      return EXIT.ERROR;
    }
    const v = verdict(alerts);
    printVerdict(v, repo + ' ' + ref);
    return v.code;
  }

  if (argv.includes('--file')) {
    const file = flag('--file');
    if (!file) {
      console.log('NO CONCLUSION: --file needs a path');
      return EXIT.ERROR;
    }
    let alerts;
    try {
      alerts = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      console.log('NO CONCLUSION: cannot read/parse ' + file + ': ' + e.message);
      return EXIT.ERROR;
    }
    const v = verdict(alerts);
    printVerdict(v, file);
    return v.code;
  }

  console.log('usage: node scripts/codeql-alert-gate.cjs --self-test | --file <alerts.json> | --fetch --repo <owner/repo> --ref <ref>');
  return EXIT.ERROR;
}

if (require.main === module) {
  if (process.argv[2] === '--self-test') {
    process.exit(selfTest());
  }
  main(process.argv.slice(2)).then((code) => process.exit(code));
}

module.exports = { verdict };
