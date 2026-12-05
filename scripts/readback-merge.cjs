#!/usr/bin/env node
'use strict';
// SPDX-License-Identifier: Apache-2.0
//
// Read back a squash merge: node scripts/readback-merge.cjs <pr> --parent <sha> --tree <sha> \
//   --files N --additions N --deletions N [--author research@fibemate.net]
//
// Prints PASS/FAIL per field and exits 0 only when every field matches.
// Exit 2 means the payload did not contain a field this script reads — that is a
// bug in the check, not a bad merge, and it must not be reported as a failure.

const { execFileSync } = require('node:child_process');
const { evaluate } = require('./lib/merge-readback.cjs');

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

const pr = process.argv[2];
if (!pr || !/^\d+$/.test(pr)) {
  console.error('usage: readback-merge.cjs <pr> --parent <sha> --tree <sha> --files N --additions N --deletions N');
  process.exit(2);
}

const repo = arg('repo', 'LennonHaha/fibemate');
const gh = (...a) => execFileSync('gh', a, { encoding: 'utf8', maxBuffer: 32 << 20 });

let pull, commit;
try {
  pull = JSON.parse(gh('api', `repos/${repo}/pulls/${pr}`));
  if (!pull.merge_commit_sha) throw new Error('PR has no merge_commit_sha (not merged?)');
  commit = JSON.parse(gh('api', `repos/${repo}/commits/${pull.merge_commit_sha}`));
} catch (e) {
  console.error('cannot read from the API: ' + e.message);
  process.exit(2);
}

const expect = {
  parent: arg('parent'),
  tree: arg('tree'),
  files: Number(arg('files', 'NaN')),
  additions: Number(arg('additions', 'NaN')),
  deletions: Number(arg('deletions', 'NaN')),
  authorEmail: arg('author', 'research@fibemate.net'),
  committerEmail: arg('committer', 'noreply@github.com'),
};
for (const [k, v] of Object.entries(expect)) {
  if (v === undefined || Number.isNaN(v)) {
    console.error(`missing expected value: ${k} (pass --parent/--tree/--files/--additions/--deletions)`);
    process.exit(2);
  }
}

const res = evaluate(commit, pull, expect);
console.log(`PR #${pr} merge ${pull.merge_commit_sha}`);
for (const r of res.rows) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : '  actual=' + r.actual}`);
if (res.verdict === 'INVALID') {
  console.error('\nUNREADABLE field path(s) — the response does not have them where this script reads:');
  for (const m of res.missingPaths) console.error('  ' + m);
  console.error('Fix the path, do not "fix" the repository.');
  process.exit(2);
}
console.log('\nREADBACK ' + res.verdict);
process.exit(res.verdict === 'PASS' ? 0 : 1);
