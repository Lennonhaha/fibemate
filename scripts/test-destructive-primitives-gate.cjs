#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const gate = path.join(__dirname, 'check-destructive-primitives.cjs');
const repoRoot = path.resolve(__dirname, '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fibemate-dpg-'));
const allowPath = path.join(root, 'allowlist.json');
let pass = 0;
let fail = 0;

function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('PASS ' + name);
  } else {
    fail += 1;
    console.log('FAIL ' + name + (detail ? ' :: ' + detail : ''));
  }
}

function write(rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

function hashFile(rel) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex');
}

function setAllow(entries) {
  fs.writeFileSync(allowPath, JSON.stringify({
    schema: 'fibemate.destructive-primitives-allowlist/v1',
    entries: entries || [],
  }, null, 2) + '\n');
}

function run(args) {
  const r = spawnSync(process.execPath, [gate].concat(args), { encoding: 'utf8' });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* shape error is checked via status */ }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

setAllow([]);
write('scripts/ok.sh', '#!/bin/bash\necho ok\n');

// 1. positive control: a clean script passes.
let r = run(['--root', root, '--allowlist', allowPath, '--files', 'scripts/ok.sh', '--json']);
check('clean script exits 0', r.status === 0 && r.json && r.json.ok === true, r.stderr);
check('shape reports one scanned file', r.json && r.json.scanned === 1 && r.json.allowed.length === 0);

// 2. negative control: an unallowlisted rm fails and names its location/kind.
write('scripts/bad.sh', '#!/bin/bash\nrm -rf "$TMP"\n');
r = run(['--root', root, '--allowlist', allowPath, '--files', 'scripts/bad.sh', '--json']);
check('unallowlisted rm exits 1', r.status === 1 && r.json && r.json.ok === false, r.stderr);
check('rm finding has line and kind', r.json && r.json.violations[0].findings[0].line === 2
  && r.json.violations[0].findings[0].kind === 'rm');

// 3. positive control: an exact reviewed hash is accepted.
setAllow([{ path: 'scripts/bad.sh', sha256: hashFile('scripts/bad.sh'), reason: 'test reviewed use' }]);
r = run(['--root', root, '--allowlist', allowPath, '--files', 'scripts/bad.sh', '--json']);
check('exact allowlist hash exits 0', r.status === 0 && r.json && r.json.allowed.length === 1, r.stderr);

// 4. negative control: changing an allowlisted file invalidates the review.
write('scripts/bad.sh', '#!/bin/bash\nrm -rf "$TMP"\nshred -u "$SECRET"\n');
r = run(['--root', root, '--allowlist', allowPath, '--files', 'scripts/bad.sh', '--json']);
check('modified allowlisted file exits 1', r.status === 1 && r.json && r.json.ok === false, r.stderr);
check('stale hash reason is reported', r.json && /allowlist hash is stale/.test(r.json.violations[0].reason || ''));
check('both rm and shred findings are named', r.json && r.json.violations[0].findings.length === 2
  && r.json.violations[0].findings[1].kind === 'shred');

// 5. negative controls: find -delete, find -exec rm, trap, substitution, and command prefixes.
write('scripts/find-delete.sh', '#!/bin/bash\nfind /tmp/data -name "*.old" -mtime +7 -delete\n');
r = run(['--root', root, '--allowlist', allowPath, '--files', 'scripts/find-delete.sh', '--json']);
check('find -delete exits 1', r.status === 1 && r.json && r.json.violations[0].findings[0].kind === 'find -delete', r.stderr);

write('scripts/find-exec.sh', '#!/bin/bash\nfind /tmp/data -name "*.old" -exec rm -f {} \\;\n');
r = run(['--root', root, '--allowlist', allowPath, '--files', 'scripts/find-exec.sh', '--json']);
check('find -exec rm exits 1', r.status === 1 && r.json && r.json.violations[0].findings[0].kind === 'find -exec', r.stderr);

write('scripts/trap.sh', '#!/bin/bash\ntrap \'rm -rf "$WORK"\' EXIT\n');
r = run(['--root', root, '--allowlist', allowPath, '--files', 'scripts/trap.sh', '--json']);
check('rm inside trap EXIT is caught', r.status === 1 && r.json && r.json.violations[0].findings[0].kind === 'rm', r.stderr);

write('scripts/subst.sh', '#!/bin/bash\nx="$(rm -f /tmp/scratch)"\n');
r = run(['--root', root, '--allowlist', allowPath, '--files', 'scripts/subst.sh', '--json']);
check('rm inside command substitution is caught', r.status === 1 && r.json && r.json.violations[0].findings[0].kind === 'rm', r.stderr);

write('scripts/prefix.sh', '#!/bin/bash\nif true; then rm -f /tmp/scratch; fi\nsudo shred -u /tmp/scratch\nprintf a | xargs unlink\n');
r = run(['--root', root, '--allowlist', allowPath, '--files', 'scripts/prefix.sh', '--json']);
check('then/sudo/xargs command prefixes are caught', r.status === 1 && r.json
  && r.json.violations[0].findings.length === 3, r.stderr);

// 6. negative controls for false positives: comments, quoted strings and git rm.
setAllow([]);
write('scripts/clean.sh', '#!/bin/bash\n# rm -rf /tmp/nope\necho "rm -rf /tmp/nope"\ngit rm -r public/\n');
r = run(['--root', root, '--allowlist', allowPath, '--files', 'scripts/clean.sh', '--json']);
check('comments, quoted strings and git rm are not flagged', r.status === 0 && r.json && r.json.ok === true, r.stderr);

// 7. stale allowlist entry for a clean file fails.
setAllow([{ path: 'scripts/ok.sh', sha256: hashFile('scripts/ok.sh'), reason: 'stale test entry' }]);
r = run(['--root', root, '--allowlist', allowPath, '--files', 'scripts/ok.sh', '--json']);
check('stale allowlist entry exits 1', r.status === 1 && r.json
  && /stale allowlist entry/.test(r.json.violations[0].reason || ''), r.stderr);

// 8. test scripts are skipped, but they do not satisfy the scan shape on their own.
setAllow([]);
write('scripts/test-fixture.sh', '#!/bin/bash\nrm -rf "$T"\n');
r = run(['--root', root, '--allowlist', allowPath, '--files', 'scripts/ok.sh,scripts/test-fixture.sh', '--json']);
check('test shell scripts are skipped next to production files', r.status === 0 && r.json
  && r.json.skippedTests === 1 && r.json.scanned === 1, r.stderr);
r = run(['--root', root, '--allowlist', allowPath, '--files', 'scripts/test-fixture.sh', '--json']);
check('a test-only scan is a shape error (exit 2)', r.status === 2, r.stderr);

// 9. shape errors: missing allowlist and no shell files.
r = run(['--root', root, '--allowlist', path.join(root, 'missing.json'), '--files', 'scripts/ok.sh', '--json']);
check('missing allowlist exits 2', r.status === 2, r.stderr);
const empty = path.join(root, 'empty');
fs.mkdirSync(empty);
r = run(['--root', empty, '--allowlist', allowPath, '--json']);
check('no shell files exits 2', r.status === 2, r.stderr);

// 10. the actual repository is clean under its committed allowlist.
r = run(['--root', repoRoot, '--json']);
check('real repository gate exits 0', r.status === 0 && r.json && r.json.ok === true, r.stderr);

fs.rmSync(root, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
