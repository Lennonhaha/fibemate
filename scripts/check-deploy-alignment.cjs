#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// D26 draft. Reads the deployed commit from /health and compares it with the newest
// commit on the deploy branch that touched the same paths deploy-release.sh verifies.
// Three outcomes only: ALIGNED, DRIFT, UNKNOWN. Transport failures are UNKNOWN and
// must not block anything.
//
// exit 0 aligned (debt within budget) | 1 drift | 2 unknown
//
// The deploy-debt budget has one home: DEFAULTS.maxDebt below. Callers that
// intentionally need a different policy must pass --max-debt explicitly; an
// empty or non-numeric value is UNKNOWN (exit 2), never coerced to 0.
//
// While the release train is frozen, "not deployed" is a policy, not a defect. The
// same measurement is kept, but the verdict is labelled FROZEN_DRIFT and does not
// fail the run -- otherwise a deliberate freeze paints every push red and the gate
// teaches people to ignore it. The numbers are not changed by the label:
//
//   frozen + debt over budget -> FROZEN DRIFT, exit 0
//   thawed + debt over budget -> DRIFT,        exit 1
//
// So the same command before and after the thaw answers "was it the freeze?" by
// comparing debt, not labels. `--frozen-status` prints that comparison on one line.
// The baseline is the served commit -- the last object actually deployed -- with a
// tag name attached when one points at it; deployments here are commit-addressed.
//
// The freeze state is a tracked file, `.release-train-frozen`, not a repository
// variable. It was a variable (`vars.RELEASE_TRAIN_FROZEN`) until 2026-12-06, and
// that variable did not exist: every workflow read `false`, so the gate reported
// DRIFT on a freeze that everyone believed was in force. A state that decides
// whether a red is a defect has to live where it can be reviewed, diffed and
// re-run -- in git, next to the code it governs. Missing file means false;
// a file whose contents are neither `true` nor `false` is UNKNOWN (exit 2), not
// false, because "I could not read the freeze state" is not "not frozen".

'use strict';

const { execFileSync } = require('child_process');
const { RUNTIME_PATHS } = require('./runtime-paths.cjs');
const https = require('https');
const http = require('http');

const DEFAULTS = {
  url: 'https://fibemate.net/health',
  repo: process.cwd(),
  ref: 'origin/main',
  paths: [...RUNTIME_PATHS],
  maxDebt: 4,
  timeoutMs: 8000,
};

const FREEZE_FLAG = '.release-train-frozen';

// The flag is the only machine-readable source of the freeze state. `--frozen` and
// `--thawed` exist for the self-test and for a one-off question ("what would this
// say after the thaw?"); they are not how CI decides.
function readFreezeFlag(repo) {
  const fs = require('fs');
  const path = require('path');
  const file = path.join(repo, FREEZE_FLAG);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { frozen: false, source: 'absent', value: null };
    return { error: `cannot read ${FREEZE_FLAG}: ${e.code || e.message}` };
  }
  const value = raw.trim().toLowerCase();
  if (value === 'true') return { frozen: true, source: 'file', value };
  if (value === 'false') return { frozen: false, source: 'file', value };
  const shown = raw.trim() === '' ? '<empty>' : JSON.stringify(raw.trim().slice(0, 40));
  return { error: `${FREEZE_FLAG} holds ${shown}; expected true or false` };
}

function resolveFrozen(opts) {
  if (opts.frozen !== undefined) return { frozen: opts.frozen, source: 'cli', value: String(opts.frozen) };
  return readFreezeFlag(opts.repo);
}

function parseMaxDebt(raw) {
  if (raw === undefined) throw new Error('invalid --max-debt: missing value');
  const shown = JSON.stringify(raw);
  const value = String(raw).trim();
  if (value === '') throw new Error(`invalid --max-debt: empty value (${shown})`);
  if (!/^\d+$/.test(value)) {
    throw new Error(`invalid --max-debt: ${shown} is not a non-negative integer`);
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`invalid --max-debt: ${shown} is out of range`);
  }
  return n;
}

function parseArgs(argv) {
  const out = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--self-test') out.selfTest = true;
    else if (a === '--json') out.json = true;
    else if (a === '--url') out.url = argv[++i];
    else if (a === '--repo') out.repo = argv[++i];
    else if (a === '--ref') out.ref = argv[++i];
    else if (a === '--paths') out.paths = argv[++i].split(/[,\s]+/).filter(Boolean);
    else if (a === '--max-debt') out.maxDebt = parseMaxDebt(argv[++i]);
    else if (a === '--frozen') out.frozen = true;
    else if (a === '--thawed') out.frozen = false;
    else if (a === '--frozen-status') out.frozenStatus = true;
    else if (a === '--served-override') out.servedOverride = argv[++i];
    else if (a === '--help') out.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

function git(repo, args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function tryGit(repo, args) {
  try {
    return { ok: true, out: git(repo, args) };
  } catch (e) {
    return { ok: false, out: '' };
  }
}

// The commit a deploy should have produced: the newest one on the ref that touched a
// path the deploy verifies. Same set as deploy-release.sh's --tree arguments.
function deployTarget(repo, ref, paths) {
  const rev = git(repo, ['rev-parse', '--verify', `${ref}^{commit}`]);
  const r = tryGit(repo, ['log', '-1', '--format=%H', rev, '--', ...paths]);
  if (!r.ok || !r.out) return { rev, r: null };
  return { rev, r: r.out };
}

function isAncestor(repo, a, b) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: repo });
    return true;
  } catch (e) {
    return false;
  }
}

function debt(repo, from, to, paths) {
  const out = tryGit(repo, ['rev-list', '--count', `${from}..${to}`, '--', ...paths]);
  return out.ok ? Number(out.out) : null;
}

function fetchHealth(url, timeoutMs) {
  return new Promise((resolve) => {
    const bust = `${url}${url.includes('?') ? '&' : '?'}v=${Date.now()}`;
    const mod = bust.startsWith('https:') ? https : http;
    const req = mod.get(bust, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          cache: String(res.headers['x-cache'] || ''),
          age: res.headers.age,
          body,
        });
      });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (e) => resolve({ error: e.message }));
  });
}

function classify({ repo, ref, paths, maxDebt, served, frozen = false }) {
  const { rev, r } = deployTarget(repo, ref, paths);
  if (!r) return { state: 'UNKNOWN', reason: 'no commit touches the deploy paths', ref: rev };
  const hasServed = tryGit(repo, ['cat-file', '-e', `${served}^{commit}`]).ok;
  if (!hasServed) return { state: 'UNKNOWN', reason: `served ${served} is not a commit in this repository`, r, ref: rev };

  if (isAncestor(repo, r, served)) return { state: 'ALIGNED', r, served, debt: 0, maxDebt, ref: rev, frozen };
  if (isAncestor(repo, served, r)) {
    const d = debt(repo, served, r, paths);
    if (d === null) return { state: 'UNKNOWN', reason: 'could not count the debt', r, served, ref: rev, frozen };
    // debt 0 means the deployed commit already contains R; anything above the budget
    // is a drift, and anything inside it is a debt that the log still shows.
    let state = d === 0 ? 'ALIGNED' : d <= maxDebt ? 'BEHIND' : 'DRIFT';
    // Under a deliberate freeze the undeployed commits are expected. Label it, keep
    // the numbers identical, and let the exit code differ so the run stays usable.
    if (state === 'DRIFT' && frozen) state = 'FROZEN_DRIFT';
    return { state, r, served, debt: d, maxDebt, ref: rev, frozen };
  }
  // Deployed from a branch that has diverged from the deploy branch: the ancestry
  // question has no answer, and guessing would be the defect D24 describes.
  return { state: 'UNKNOWN', reason: 'served and the deploy branch have diverged', r, served, ref: rev, frozen };
}

async function run(opts) {
  let served = opts.servedOverride;
  let servedNote = 'override';
  const freeze = resolveFrozen(opts);
  if (freeze.error) return { state: 'UNKNOWN', reason: freeze.error, frozen: false, freezeError: true };
  const frozen = freeze.frozen;
  if (!served) {
    const h = await fetchHealth(opts.url, opts.timeoutMs);
    if (h.error) return { state: 'UNKNOWN', reason: `health unreachable: ${h.error}`, frozen };
    if (h.cache.toUpperCase().includes('HIT')) return { state: 'UNKNOWN', reason: 'response came from cache (X-Cache: HIT)', frozen };
    if (h.age !== undefined) return { state: 'UNKNOWN', reason: `response has Age: ${h.age}, treat as cached`, frozen };
    let parsed;
    try {
      parsed = JSON.parse(h.body);
    } catch (e) {
      return { state: 'UNKNOWN', reason: 'health is not JSON', frozen };
    }
    served = (parsed.build && parsed.build.commit) || null;
    servedNote = 'health';
    if (!served) return { state: 'UNKNOWN', reason: 'health has no build.commit', frozen };
  }
  const result = classify({ repo: opts.repo, ref: opts.ref, paths: opts.paths, maxDebt: opts.maxDebt, served, frozen });
  // A tag at the served commit names the baseline; without one the commit is the
  // baseline, and saying "no tag" is more honest than inventing a version string.
  const tag = tryGit(opts.repo, ['tag', '--points-at', served]).out.split('\n').filter(Boolean)[0] || null;
  return { ...result, servedNote, tag, freezeSource: freeze.source };
}

function line(r) {
  if (r.state === 'ALIGNED') return `ALIGNED served=${r.served} R=${r.r} debt=0`;
  if (r.state === 'BEHIND') return `BEHIND served=${r.served} R=${r.r} debt=${r.debt} budget=${r.maxDebt}`;
  if (r.state === 'FROZEN_DRIFT') {
    return `FROZEN DRIFT served=${r.served} R=${r.r} debt=${r.debt} budget=${r.maxDebt} (release train frozen; undeployed, not a failure)`;
  }
  if (r.state === 'DRIFT') return `DRIFT served=${r.served} R=${r.r} debt=${r.debt} budget=${r.maxDebt}`;
  return `UNKNOWN ${r.reason}`;
}

// One line that can be diffed across a thaw: the verdict changes, the numbers do not.
// `flag=` names where the freeze state came from, so a run that read the file can be
// told apart from one that was told the answer on the command line.
function statusLine(r) {
  const frozen = r.frozen ? 'yes' : 'no';
  const baseline = r.tag ? `tag=${r.tag}` : 'tag=<none>(commit-addressed)';
  const flag = r.freezeSource === 'absent' ? `${FREEZE_FLAG}=<absent>` : `${FREEZE_FLAG}=${r.frozen ? 'true' : 'false'}`;
  const verdict = r.state === 'FROZEN_DRIFT' ? 'FROZEN_DRIFT' : r.state;
  return `frozen=${frozen} flag=${flag} baseline=${r.served || '<unknown>'} ${baseline} R=${r.r || '<unknown>'} debt=${r.debt === undefined ? '<unknown>' : r.debt} budget=${r.maxDebt} verdict=${verdict}`;
}

// Negative control: the classifier must produce DRIFT on a tree that is behind, and
// UNKNOWN where ancestry cannot be decided. A gate nobody has seen fail is decoration.
function selfTest() {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd26-'));
  const sh = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  sh(['init', '-q']);
  sh(['config', 'user.email', 'test@example.com']);
  sh(['config', 'user.name', 'test']);
  const commit = (file, body, msg) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), body);
    sh(['add', file]);
    sh(['commit', '-q', '-m', msg]);
    return sh(['rev-parse', 'HEAD']);
  };
  const c1 = commit('src/a.js', '1\n', 'src one');
  const c2 = commit('docs/b.md', '2\n', 'docs only');
  const c3 = commit('src/c.js', '3\n', 'src two');
  const c4 = commit('src/d.js', '4\n', 'src three');
  const cases = [
    ['served equals R', { served: c4 }, 'ALIGNED', 0],
    ['served one runtime commit behind, inside budget', { served: c3 }, 'BEHIND', 1],
    // c2 is a docs commit: the range c2..c4 contains three commits but only two touch
    // the deploy paths, so the debt must be 2 and not 3.
    ['a docs commit is not counted as runtime debt', { served: c2 }, 'DRIFT', 2],
    ['served two runtime commits behind, over budget', { served: c1 }, 'DRIFT', 2],
    ['served unknown to this repo', { served: 'deadbeef'.repeat(5) }, 'UNKNOWN', null],
    // Freeze must change the label and the exit code, never the numbers: same tree,
    // same debt, and the pair (FROZEN_DRIFT then DRIFT) is what answers "was it the
    // freeze?" after a thaw.
    ['frozen, over budget -> labelled, same debt', { served: c1, frozen: true }, 'FROZEN_DRIFT', 2],
    ['frozen but within budget -> still BEHIND', { served: c3, frozen: true }, 'BEHIND', 1],
    ['frozen and aligned -> ALIGNED', { served: c4, frozen: true }, 'ALIGNED', 0],
  ];
  let fail = 0;
  for (const [name, o, want, wantDebt] of cases) {
    const got = classify({ repo: dir, ref: 'HEAD', paths: ['src', 'packages', 'www'], maxDebt: 1, served: o.served, frozen: o.frozen });
    const debtOk = wantDebt === null ? true : got.debt === wantDebt;
    const ok = got.state === want && debtOk;
    if (!ok) fail += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name} -> ${got.state} debt=${got.debt}${ok ? '' : ` expected ${want} debt=${wantDebt}`}`);
  }

  // The budget default lives here and only here. An explicit flag may override it;
  // missing, empty or non-numeric values must be rejected as UNKNOWN (exit 2),
  // not silently coerced to 0.
  const cliCases = [
    ['default budget', [], 4],
    ['explicit override', ['--max-debt', '7'], 7],
    ['explicit zero override', ['--max-debt', '0'], 0],
  ];
  for (const [name, argv, want] of cliCases) {
    let got = null;
    let err = null;
    try { got = parseArgs(argv).maxDebt; } catch (e) { err = e; }
    const ok = !err && got === want;
    if (!ok) fail += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} cli max-debt: ${name} -> ${err ? `error(${err.message})` : got}${ok ? '' : ` expected ${want}`}`);
  }
  const rejectedCases = [
    ['missing value', ['--max-debt']],
    ['empty value', ['--max-debt', '']],
    ['non-numeric value', ['--max-debt', 'abc']],
    ['negative value', ['--max-debt', '-1']],
    ['fractional value', ['--max-debt', '1.5']],
  ];
  for (const [name, argv] of rejectedCases) {
    let err = null;
    try { parseArgs(argv); } catch (e) { err = e; }
    const ok = Boolean(err);
    if (!ok) fail += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} cli max-debt rejects ${name} -> ${err ? err.message : 'accepted'}`);
  }

  // The freeze state is read from a file. Its three readable states, and the one
  // unreadable state, are asserted here: an empty or misspelled flag must not be
  // mistaken for "not frozen", which is the same failure that made the variable
  // useless -- a gate answering a question nobody asked.
  const flagDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd26-flag-'));
  const flagPath = path.join(flagDir, FREEZE_FLAG);
  const flagCase = (name, body, wantFrozen, wantError) => {
    if (body === null) fs.rmSync(flagPath, { force: true });
    else fs.writeFileSync(flagPath, body, 'utf8');
    const got = readFreezeFlag(flagDir);
    const ok = wantError ? Boolean(got.error) : got.frozen === wantFrozen && !got.error;
    if (!ok) fail += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} freeze flag: ${name} -> ${got.error ? `error(${got.error.slice(0, 60)})` : `frozen=${got.frozen} source=${got.source}`}`);
  };
  flagCase('file says true', 'true\n', true, false);
  flagCase('file says TRUE with spaces', '  TRUE  \n', true, false);
  flagCase('file says false', 'false\n', false, false);
  flagCase('file absent defaults to false', null, false, false);
  flagCase('file empty is unreadable, not false', '\n', null, true);
  flagCase('file says yes is unreadable, not false', 'yes\n', null, true);

  // CLI overrides exist for the self-test and one-off questions; they must win over
  // the file, and the source must say so.
  fs.writeFileSync(flagPath, 'true\n', 'utf8');
  const cli = resolveFrozen({ repo: flagDir, frozen: false });
  const cliOk = cli.frozen === false && cli.source === 'cli';
  if (!cliOk) fail += 1;
  console.log(`${cliOk ? 'PASS' : 'FAIL'} freeze flag: --thawed overrides a true file -> frozen=${cli.frozen} source=${cli.source}`);
  fs.rmSync(flagDir, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(fail === 0 ? 'self-test: all cases behaved' : `self-test: ${fail} unexpected`);
  return fail === 0 ? 0 : 1;
}

(async () => {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exit(2);
  }
  if (opts.help) {
    process.stdout.write('usage: check-deploy-alignment.cjs [--url U] [--repo P] [--ref R] [--paths a,b] [--max-debt N] [--frozen|--thawed] [--frozen-status] [--json] [--self-test]\n');
    process.exit(0);
  }
  if (opts.selfTest) process.exit(selfTest());
  const r = await run(opts);
  if (r.freezeError) {
    // An unreadable flag is a fact about the check, not about the deployment. It must
    // not be reported as "not frozen" and it must not pass, even in query mode.
    process.stderr.write(`${opts.json ? JSON.stringify(r) : line(r)}\n`);
    process.exit(2);
  }
  if (opts.frozenStatus) {
    // Query mode: always exit 0 and let the caller read the verdict. It is meant to
    // be run at freeze time and again after the thaw, and diffed.
    process.stdout.write(opts.json ? `${JSON.stringify(r)}\n` : `${statusLine(r)}\n`);
    process.exit(0);
  }
  if (opts.json) process.stdout.write(`${JSON.stringify(r)}\n`);
  else process.stdout.write(`${line(r)}\n`);
  const ok = r.state === 'ALIGNED' || r.state === 'BEHIND' || r.state === 'FROZEN_DRIFT';
  process.exit(ok ? 0 : r.state === 'DRIFT' ? 1 : 2);
})();
