#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE contributors
//
// Negative tests for the two TSR gates.
//
// Both gates exist because a number was believed without being checked. A gate that
// has only ever been seen green is indistinguishable from a gate that cannot go red,
// so every case here is a tree that the gate must reject. The fixtures are throwaway
// git repositories under the OS temp dir; nothing outside temp is written.
//
// Usage: node scripts/test-tsr-gates.cjs
// Exit:  0 all cases behaved as expected, 1 at least one did not.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repo = path.resolve(__dirname, '..');
const BUILD = path.join(repo, 'scripts', 'build-tsr-manifest.cjs');
const COPY = path.join(repo, 'scripts', 'check-tsr-copy.cjs');
const COUNT = path.join(repo, 'scripts', 'count-tsr.cjs');

let failures = 0;
const tmpDirs = [];

function run(script, args, opts = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', ...opts });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

function caseRun(name, want, got) {
  const ok = got.code === want;
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: exit ${got.code} (expected ${want})`);
  if (!ok) console.log(got.out.split('\n').slice(0, 8).map((l) => `      ${l}`).join('\n'));
  return ok;
}

function makeRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsr-gate-'));
  tmpDirs.push(dir);
  const git = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'gate test');
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  git('add', '-A');
  git('commit', '-q', '-m', 'fixture');
  return dir;
}

// Same as run(), but keeps stdout and stderr apart: the no-git fallback has to
// announce itself on stderr while still printing parseable JSON on stdout.
function runSplit(script, args, opts = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', ...opts });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}

// A tree that was copied out of git: no .git, which is what a release
// directory looks like on the server.
function makeTree(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsr-tree-'));
  tmpDirs.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return dir;
}

const manifestWith = (rows) => JSON.stringify(rows, null, 2) + '\n';

// 1. manifest covers one of two tracked files -> drift
{
  const dir = makeRepo({
    'docs/tsa/2026-01-01/lg-001.tsr': 'one',
    'docs/tsa/2026-01-01/lg-002.tsr': 'two',
    'docs/tsa/timestamp-manifest.json': manifestWith([{ tsr: 'lg-001.tsr', dir: 'docs/tsa/2026-01-01' }]),
  });
  const r = run(BUILD, ['--check', '--root', dir], { cwd: dir });
  caseRun('manifest missing a row is rejected', 1, r);
  console.log(`      ${/missing rows\s*: 1/.test(r.out) ? 'reported missing rows: 1' : 'DID NOT report the missing row'}`);
  console.log(`      ${/coverage\s*: 1\/2/.test(r.out) ? 'reported coverage 1/2' : 'DID NOT report coverage'}`);
}

// 2. manifest names a file that is not in the tree -> drift
{
  const dir = makeRepo({
    'docs/tsa/2026-01-01/lg-001.tsr': 'one',
    'docs/tsa/timestamp-manifest.json': manifestWith([
      { tsr: 'lg-001.tsr', dir: 'docs/tsa/2026-01-01' },
      { tsr: 'lg-099.tsr', dir: 'docs/tsa/2026-01-01' },
    ]),
  });
  caseRun('manifest dead row is rejected', 1, run(BUILD, ['--check', '--root', dir], { cwd: dir }));
}

// 3. --write repairs both, and --check then passes
{
  const dir = makeRepo({
    'docs/tsa/2026-01-01/lg-001.tsr': 'one',
    'docs/tsa/2026-01-01/lg-002.tsr': 'two',
    'docs/tsa/timestamp-manifest.json': manifestWith([{ tsr: 'lg-099.tsr', dir: 'docs/tsa/2026-01-01' }]),
  });
  caseRun('--write accepts a drifted manifest', 0, run(BUILD, ['--write', '--root', dir], { cwd: dir }));
  caseRun('--check passes after --write', 0, run(BUILD, ['--check', '--root', dir], { cwd: dir }));
  const rows = JSON.parse(fs.readFileSync(path.join(dir, 'docs/tsa/timestamp-manifest.json'), 'utf8'));
  const ok = rows.length === 2 && rows.every((r) => r.sha256);
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} --write produced 2 rows with sha256 (got ${rows.length})`);
}

// 4. a .tsr edited after the manifest was written -> stale sha256
{
  const dir = makeRepo({
    'docs/tsa/2026-01-01/lg-001.tsr': 'one',
    'docs/tsa/timestamp-manifest.json': manifestWith([{ tsr: 'lg-001.tsr', dir: 'docs/tsa/2026-01-01' }]),
  });
  run(BUILD, ['--write', '--root', dir], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'docs/tsa/2026-01-01/lg-001.tsr'), 'tampered');
  caseRun('tampered .tsr is rejected', 1, run(BUILD, ['--check', '--root', dir], { cwd: dir }));
}

// 5. zero evidence must never pass
{
  const dir = makeRepo({ 'README.md': 'no evidence here' });
  caseRun('empty evidence tree is rejected', 2, run(BUILD, ['--check', '--root', dir], { cwd: dir }));
}

// 5b. evidence exists, manifest describes a different tree -> "covers nothing" (exit 2),
// not a partial gap. This is the 2/241 shape: the scan sees the wrong tree entirely.
{
  const dir = makeRepo({
    'docs/tsa/2026-01-01/lg-001.tsr': 'one',
    'docs/tsa/timestamp-manifest.json': manifestWith([{ tsr: 'lg-099.tsr', dir: 'elsewhere' }]),
  });
  const r = run(BUILD, ['--check', '--root', dir], { cwd: dir });
  caseRun('manifest matching nothing is "cannot measure"', 2, r);
  console.log(`      ${/matches none/.test(r.out) ? 'said it matches none' : 'DID NOT say it matches none'}`);
}

// 5c. a served copy that no longer equals the canonical file is drift
{
  const dir = makeRepo({
    'docs/tsa/2026-01-01/lg-001.tsr': 'one',
    'docs/tsa/timestamp-manifest.json': manifestWith([{ tsr: 'lg-001.tsr', dir: 'docs/tsa/2026-01-01' }]),
  });
  run(BUILD, ['--write', '--root', dir], { cwd: dir });
  caseRun('synced served copies pass', 0, run(BUILD, ['--check', '--root', dir], { cwd: dir }));
  fs.writeFileSync(path.join(dir, 'www/docs/timestamp-manifest.json'), '[]\n');
  caseRun('a stale served copy is rejected', 1, run(BUILD, ['--check', '--root', dir], { cwd: dir }));
}

// 5d. the stamp scripts must record the .tsr they produce, not only the display name,
// and must not hard-code a date directory. This is the upstream of the dead rows.
{
  const bad = [];
  for (const rel of ['docs/tsa/tsa_stamp.sh', 'docs/tsa/tsa_stamp_lg_v24.sh']) {
    const t = fs.readFileSync(path.join(repo, rel), 'utf8');
    if (!/"tsr":/.test(t)) bad.push(`${rel} does not write a tsr field`);
    if (!/"dir":/.test(t)) bad.push(`${rel} does not write a dir field`);
    if (/DIR="\/opt\/fibemate-full\/docs\/tsa\/\d{4}-/.test(t)) bad.push(`${rel} hard-codes a dated directory`);
  }
  if (bad.length > 0) failures += 1;
  console.log(`${bad.length === 0 ? 'PASS' : 'FAIL'} stamp scripts record tsr+dir and take a target dir`);
  for (const b of bad) console.log(`      ${b}`);
}

// 5e. Numbering one edit behind: a public sentence that ends at lg-117 while the tree
// ends at lg-118. This is the shape #1044 fixed by hand; the gate must now catch it
// without a human. The same fixture written with 118 is the positive control, so a gate
// that is red for every reason (a missing target file, a broken counter) cannot pass.
{
  const TARGETS = require('./lib/public-targets.cjs');
  const fixture = (readme, lgNNN, aliasTsr) => {
    const files = {};
    for (let i = 1; i <= lgNNN; i += 1) {
      files[`docs/tsa/2026-01-01/lg-${String(i).padStart(3, '0')}.tsr`] = 'x';
    }
    // Aliases are the hyphen-less spelling the loose counter also accepts (lg047.tsr).
    for (let i = 0; i < aliasTsr; i += 1) files[`docs/tsa/2026-01-01/lg9${String(i).padStart(2, '0')}.tsr`] = 'y';
    for (const rel of TARGETS) files[rel] = '';
    files['README.md'] = `${readme}\n`;
    return makeRepo(files);
  };
  const gate = (dir) => {
    const r = run(COPY, ['--root', dir, '--json'], { cwd: dir });
    let parsed = null;
    try {
      parsed = JSON.parse(r.out);
    } catch {
      /* reported below */
    }
    if (!parsed) console.log(`      copy gate printed no JSON: ${r.out.slice(0, 200)}`);
    return { code: r.code, findings: parsed ? parsed.findings : [], counter: parsed ? parsed.counter : null };
  };

  const stale = gate(fixture('唯一 lg-NNN 编号 117', 118, 0));
  const staleHit = stale.findings.find((f) => f.rule === 'lgNNN-num-after');
  const staleOk =
    stale.counter !== null &&
    stale.counter.lgNNNTokens === 118 &&
    stale.code === 1 &&
    staleHit !== undefined &&
    staleHit.found === 117 &&
    staleHit.expected === 118;
  if (!staleOk) failures += 1;
  console.log(`${staleOk ? 'PASS' : 'FAIL'} stale lg-NNN endpoint (117 while the tree ends at 118) is rejected: exit ${stale.code}`);
  if (!staleOk) console.log(`      counter=${JSON.stringify(stale.counter)} findings=${JSON.stringify(stale.findings.slice(0, 3))}`);

  const fresh = gate(fixture('唯一 lg-NNN 编号 118', 118, 0));
  const freshOk = fresh.code === 0 && fresh.findings.length === 0;
  if (!freshOk) failures += 1;
  console.log(`${freshOk ? 'PASS' : 'FAIL'} correct lg-NNN endpoint (118) passes on the same tree: exit ${fresh.code}`);
  if (!freshOk) console.log(`      findings=${JSON.stringify(fresh.findings.slice(0, 3))}`);

  // 5f. The loose token count wearing the strict label: 95 .tsr files of which 91 are
  // lg-NNN and 4 are aliases. "95 个 lg-NNN 令牌" is the sentence this gate exists for;
  // the corrected sentence on the same tree must pass.
  const loose = gate(fixture('| TSR | 95 个 `lg-NNN` 令牌 |', 91, 4));
  const looseHit = loose.findings.find((f) => f.rule === 'tokens');
  const looseOk =
    loose.counter !== null &&
    loose.counter.lgNNNTokens === 91 &&
    loose.counter.tokens === 95 &&
    loose.code === 1 &&
    looseHit !== undefined &&
    looseHit.found === 95 &&
    looseHit.expected === 91;
  if (!looseOk) failures += 1;
  console.log(`${looseOk ? 'PASS' : 'FAIL'} loose count labelled lg-NNN (95 of 91) is rejected: exit ${loose.code}`);
  if (!looseOk) console.log(`      counter=${JSON.stringify(loose.counter)} findings=${JSON.stringify(loose.findings.slice(0, 3))}`);

  const strict = gate(fixture('| TSR | 91 个 `lg-NNN` 令牌（另有 4 个无连字符别名） |', 91, 4));
  const strictOk = strict.code === 0 && strict.findings.length === 0;
  if (!strictOk) failures += 1;
  console.log(`${strictOk ? 'PASS' : 'FAIL'} strict count with aliases named separately passes: exit ${strict.code}`);
  if (!strictOk) console.log(`      findings=${JSON.stringify(strict.findings.slice(0, 3))}`);

  // 5g. The range endpoint. 118 tokens are allocated, so "lg-001~lg-117" is one edit
  // behind; the endpoint is the highest number, not the token count (91) and not the
  // file count. Both numbers sit next to each other in the fixture on purpose.
  const staleRange = gate(fixture('编号段 lg-001~lg-117，空号不复用', 118, 0));
  const rangeHit = staleRange.findings.find((f) => f.rule === 'lgNNN-range');
  const rangeOk =
    staleRange.counter !== null &&
    staleRange.counter.lgMaxNumber === 118 &&
    staleRange.code === 1 &&
    rangeHit !== undefined &&
    rangeHit.found === 117 &&
    rangeHit.expected === 118;
  if (!rangeOk) failures += 1;
  console.log(`${rangeOk ? 'PASS' : 'FAIL'} stale range endpoint (lg-001~lg-117 of 118) is rejected: exit ${staleRange.code}`);
  if (!rangeOk) console.log(`      counter=${JSON.stringify(staleRange.counter && staleRange.counter.lgMaxNumber)} findings=${JSON.stringify(staleRange.findings.slice(0, 3))}`);

  const freshRange = gate(fixture('编号段 lg-001~lg-118，空号不复用', 118, 0));
  const freshRangeOk = freshRange.code === 0 && freshRange.findings.length === 0;
  if (!freshRangeOk) failures += 1;
  console.log(`${freshRangeOk ? 'PASS' : 'FAIL'} correct range endpoint (lg-001~lg-118) passes: exit ${freshRange.code}`);
  if (!freshRangeOk) console.log(`      findings=${JSON.stringify(freshRange.findings.slice(0, 3))}`);

  // 5h. "N 份 RFC 3161 时间戳", with the number inside <strong>. The tag is the reason
  // the old rules never matched: every rule expected the digits immediately before the
  // unit. This is the architecture.html:175 shape.
  const fenStale = gate(fixture('<p><strong>117</strong> 份 RFC 3161 时间戳</p>', 118, 0));
  const fenHit = fenStale.findings.find((f) => f.rule === 'files-zh-fen-rfc');
  const fenOk =
    fenStale.code === 1 && fenHit !== undefined && fenHit.found === 117 && fenHit.expected === 118;
  if (!fenOk) failures += 1;
  console.log(`${fenOk ? 'PASS' : 'FAIL'} "N 份 RFC 3161 时间戳" behind a tag is rejected when stale: exit ${fenStale.code}`);
  if (!fenOk) console.log(`      findings=${JSON.stringify(fenStale.findings.slice(0, 3))}`);

  const fenFresh = gate(fixture('<p><strong>118</strong> 份 RFC 3161 时间戳</p>', 118, 0));
  const fenFreshOk = fenFresh.code === 0 && fenFresh.findings.length === 0;
  if (!fenFreshOk) failures += 1;
  console.log(`${fenFreshOk ? 'PASS' : 'FAIL'} correct "N 份 RFC 3161 时间戳" behind a tag passes: exit ${fenFresh.code}`);
  if (!fenFreshOk) console.log(`      findings=${JSON.stringify(fenFresh.findings.slice(0, 3))}`);
}

// 6. the copy gate's own matcher: legacy and corrected phrasings
caseRun('copy gate self-test', 0, run(COPY, ['--self-test']));

// 7. the copy gate against the real repository
caseRun('copy gate on the repository', 0, run(COPY, []));

// 8. the deployed tree has no .git: the counter must refuse loudly, not crash
//    with a stack trace, and must only walk when asked to (--allow-no-git).
{
  const tree = makeTree({
    'docs/tsa/2026-01-01/lg-001.tsr': 'one',
    'docs/tsa/2026-01-01/lg-002.tsr': 'two',
    'docs/tsa/2026-01-01/lg047.tsr': 'alias',
  });
  const refused = runSplit(COUNT, ['--json', '--root', tree], { cwd: tree });
  caseRun('no-git tree without --allow-no-git is refused', 2, refused);
  console.log(`      ${/git ls-files failed/.test(refused.err) ? 'said why' : 'DID NOT say why'}`);

  const walked = runSplit(COUNT, ['--json', '--root', tree, '--allow-no-git'], { cwd: tree });
  caseRun('no-git tree with --allow-no-git is counted', 0, walked);
  let parsed = null;
  try { parsed = JSON.parse(walked.out); } catch { parsed = null; }
  const walkOk =
    parsed !== null &&
    parsed.files === 3 &&
    parsed.basenames === 3 &&
    parsed.lgNNNTokens === 2 &&
    parsed.aliases.length === 1 &&
    parsed.source === 'filesystem (no .git)';
  if (!walkOk) failures += 1;
  console.log(`${walkOk ? 'PASS' : 'FAIL'} walked counts are files=3 basenames=3 lg-NNN=2 aliases=1 source=filesystem`);
  if (!walkOk) console.log(`      got ${JSON.stringify(parsed && { files: parsed.files, basenames: parsed.basenames, lg: parsed.lgNNNTokens, aliases: parsed.aliases, source: parsed.source })}`);
  const saidSource = /SOURCE: filesystem \(no \.git\)/.test(walked.err);
  if (!saidSource) failures += 1;
  console.log(`${saidSource ? 'PASS' : 'FAIL'} the walk announces SOURCE: filesystem (no .git)`);
}

// 9. the copy gate on a no-git tree: same verdicts as on a checkout, so the
//    deployed tree can be checked instead of skipped.
{
  const TARGETS = require('./lib/public-targets.cjs');
  const good = { 'docs/tsa/2026-01-01/lg-001.tsr': 'one', 'docs/tsa/2026-01-01/lg-002.tsr': 'two', 'docs/tsa/2026-01-01/lg047.tsr': 'alias' };
  for (const rel of TARGETS) good[rel] = '<p>3 份 RFC 3161 时间戳</p>\n';
  const clean = makeTree(good);
  const pass = runSplit(COPY, ['--root', clean], { cwd: clean });
  caseRun('copy gate on a clean no-git tree passes', 0, pass);
  const announced = /SOURCE: filesystem \(no \.git\)/.test(pass.err);
  if (!announced) failures += 1;
  console.log(`${announced ? 'PASS' : 'FAIL'} copy gate announces it walked instead of reading git`);

  const stale = Object.assign({}, good);
  stale[TARGETS[0]] = '<p>4 份 RFC 3161 时间戳</p>\n';
  const dirty = makeTree(stale);
  const fail = runSplit(COPY, ['--root', dirty], { cwd: dirty });
  caseRun('copy gate on a stale no-git tree still finds drift', 1, fail);
}

for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });

console.log(failures === 0 ? '\nall gate cases behaved as expected' : `\n${failures} case(s) did not behave as expected`);
process.exit(failures === 0 ? 0 : 1);
