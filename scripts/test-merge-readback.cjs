#!/usr/bin/env node
'use strict';
// SPDX-License-Identifier: Apache-2.0
//
// Negative test for the readback field-path trap (2026-12-05).
//
// A readback script read `author`, `committer` and `verification` at the top
// level of GET /repos/{owner}/{repo}/commits/{sha}. They are not there; they are
// under `commit.*`. The merge was correct, the script said three fields FAILed.
// A wrong path and a wrong repository look identical in the output, so the
// payload must be probed before the verdict:
//
//   1. correct payload            -> PASS
//   2. wrong value                -> FAIL (the check still has teeth)
//   3. fields hoisted to top level -> INVALID (never PASS, never "mismatch")

const { evaluate, pick } = require('./lib/merge-readback.cjs');

let failed = 0;
const ok = (n) => console.log('PASS ' + n);
const bad = (n, d) => { failed += 1; console.log('FAIL ' + n + (d ? ' :: ' + d : '')); };

const expect = {
  parent: 'aa7d60d8',
  tree: 'b53f26d4',
  files: 2,
  additions: 44,
  deletions: 0,
  authorEmail: 'research@fibemate.net',
  committerEmail: 'noreply@github.com',
};
const message = 'docs(tsa): x\n\nbody\n\nSigned-off-by: 刘天赫 <research@fibemate.net>\n';

const goodCommit = {
  parents: [{ sha: 'aa7d60d8' }],
  commit: {
    tree: { sha: 'b53f26d4' },
    verification: { verified: true, reason: 'valid' },
    author: { email: 'research@fibemate.net' },
    committer: { email: 'noreply@github.com' },
    message,
  },
};
const goodPull = { merged: true, state: 'closed', changed_files: 2, additions: 44, deletions: 0 };

// 1
{
  const r = evaluate(goodCommit, goodPull, expect);
  if (r.verdict === 'PASS') ok('correct payload -> PASS');
  else bad('correct payload -> PASS', r.verdict + ' ' + JSON.stringify(r.rows.filter((x) => !x.ok)));
}

// 2: the check must still be able to fail.
{
  const wrong = JSON.parse(JSON.stringify(goodCommit));
  wrong.commit.tree.sha = 'deadbeef';
  const r = evaluate(wrong, goodPull, expect);
  if (r.verdict === 'FAIL' && r.rows.some((x) => x.name.startsWith('tree ==') && !x.ok)) ok('wrong tree -> FAIL on that field');
  else bad('wrong tree -> FAIL on that field', r.verdict);
}

// 3: the exact bug. Hoist the three fields out of `commit`.
{
  const hoisted = { parents: goodCommit.parents, tree: { sha: 'b53f26d4' }, verification: { verified: true, reason: 'valid' }, author: { email: 'research@fibemate.net' }, committer: { email: 'noreply@github.com' }, message };
  const r = evaluate(hoisted, goodPull, expect);
  const names = r.missingPaths.join(' | ');
  if (r.verdict === 'INVALID' && /author\.email/.test(names) && /gpg\.verified/.test(names)) ok('hoisted fields -> INVALID, paths named');
  else bad('hoisted fields -> INVALID, paths named', r.verdict + ' :: ' + names);
  if (!r.rows.some((x) => x.name === 'author email' && x.ok)) ok('hoisted payload is never reported as PASS');
  else bad('hoisted payload is never reported as PASS', 'author email passed');
}

// 4: pick() itself
{
  if (pick(goodCommit, 'commit.author.email') === 'research@fibemate.net') ok('pick reads the dotted path');
  else bad('pick reads the dotted path');
  if (pick(goodCommit, 'author.email') === undefined) ok('pick returns undefined for the wrong path');
  else bad('pick returns undefined for the wrong path');
}

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
