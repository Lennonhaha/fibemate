'use strict';
// SPDX-License-Identifier: Apache-2.0
//
// Read back a squash merge against the values it was supposed to produce.
//
// Every field is read from the path the API actually uses. That is the whole
// point: on 2026-12-05 a readback script read `author`, `committer` and
// `verification` at the top level of GET /repos/{owner}/{repo}/commits/{sha},
// where they do not exist (they live under `commit.*`), and reported three
// FALSE failures on a merge that was in fact correct. A wrong field path looks
// exactly like a wrong repository, so the path is asserted before the verdict:
// a missing path is reported as UNREADABLE, never as a mismatch.

function pick(obj, dotted) {
  let cur = obj;
  for (const key of dotted.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object' || !(key in cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

// paths must exist in the payload; if one does not, the verdict is INVALID, not PASS/FAIL.
function evaluate(commit, pull, expect) {
  const rows = [];
  const missingPaths = [];
  const read = (label, path) => {
    const v = pick(commit, path);
    if (v === undefined) missingPaths.push(`${label} <- ${path}`);
    return v;
  };

  const parents = read('parents', 'parents');
  const tree = read('tree', 'commit.tree.sha');
  const gpgVerified = read('gpg.verified', 'commit.verification.verified');
  const gpgReason = read('gpg.reason', 'commit.verification.reason');
  const authorEmail = read('author.email', 'commit.author.email');
  const committerEmail = read('committer.email', 'commit.committer.email');
  const message = read('message', 'commit.message');
  const prMerged = pick(pull, 'merged');
  const prState = pick(pull, 'state');
  const files = pick(pull, 'changed_files');
  const additions = pick(pull, 'additions');
  const deletions = pick(pull, 'deletions');

  const check = (name, ok, actual) => rows.push({ name, ok: !!ok, actual });

  check('single parent', Array.isArray(parents) && parents.length === 1, Array.isArray(parents) ? parents.length : parents);
  check(`parent == ${expect.parent}`, Array.isArray(parents) && parents[0] && parents[0].sha === expect.parent, Array.isArray(parents) && parents[0] ? parents[0].sha : parents);
  check(`tree == ${expect.tree}`, tree === expect.tree, tree);
  check('gpg verified', gpgVerified === true && gpgReason === 'valid', `${gpgVerified}/${gpgReason}`);
  check('author email', authorEmail === expect.authorEmail, authorEmail);
  check('committer email', committerEmail === expect.committerEmail, committerEmail);
  check('trailers == 1', typeof message === 'string' && (message.match(/^Signed-off-by: .+$/gm) || []).length === 1, typeof message === 'string' ? (message.match(/^Signed-off-by: .+$/gm) || []).length : message);
  check('no BOM', typeof message === 'string' && message.charCodeAt(0) !== 0xfeff, typeof message === 'string' ? message.charCodeAt(0) : message);
  check('no U+FFFD', typeof message === 'string' && !message.includes('\uFFFD'), typeof message === 'string' ? (message.match(/\uFFFD/g) || []).length : message);
  check('pr merged', prMerged === true && prState === 'closed', `${prMerged}/${prState}`);
  check(`files ${expect.files} +${expect.additions}/-${expect.deletions}`, files === expect.files && additions === expect.additions && deletions === expect.deletions, `${files} +${additions}/-${deletions}`);

  if (missingPaths.length > 0) return { verdict: 'INVALID', rows, missingPaths };
  return { verdict: rows.every((r) => r.ok) ? 'PASS' : 'FAIL', rows, missingPaths };
}

module.exports = { pick, evaluate };
