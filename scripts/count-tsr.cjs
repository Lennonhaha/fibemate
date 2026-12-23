#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 FIBEMATE contributors
//
// Canonical counters for the .tsr evidence files (issue #509, extended by #579).
//
// Why this exists: the website and the README have quoted three different
// numbers ("372 个", "261 个唯一令牌", "200+") because each was counted by hand
// at a different time with a different definition. This script fixes the
// vocabulary, so any number that reaches a document can be reproduced:
//
//   raw       git-tracked *.tsr paths                       <- "N 个 .tsr 文件"
//   invalid   files that are not RFC 3161 tokens            <- "N 个不可采"
//   valid     raw - invalid                                 <- "N 份有效证据"
//   lgNNNTokens distinct `lg-` + exactly three digits,
//               optionally followed by `_` (e.g. `lg-056_v5_3_...`)
//                                                           <- "N 个 lg-NNN 令牌"
//   tokens      loose: any `lg[-_]?digits` in a basename     <- "N 个令牌（宽松口径）"
//   aliases     basenames counted by `tokens` but not by
//               `lgNNNTokens` (no hyphen: lg047.tsr)         <- "N 个别名，不计入 lg-NNN"
//   basenames   distinct basenames (dates stripped)
//
// Vocabulary (2026-12-23): "lg-NNN 令牌" means lgNNNTokens, not tokens.
// The tree holds both spellings: `lg-118.tsr` (an lg-NNN token) and
// `lg047.tsr` (a legacy alias with no hyphen). The loose regex used to count
// both, and the result was published as "95 个 lg-NNN 令牌" -- a number nobody
// could reproduce by counting `lg-\d{3}` basenames (91). Keeping the two counts
// apart makes the difference auditable instead of arguable.
//
// `files` is kept as an alias of `raw` because check-tsr-copy.cjs reads it;
// renaming a field silently turned a working gate into one that compared every
// published number against `undefined`.
//
// basenames/tokens/duplicates keep counting every tracked file so that numbers
// already published stay reproducible; `valid` is the only figure that may be
// called evidence. When a document says "N 份认证 / attestations", it must use
// valid.
//
// The invalid classification is by content, not by name: a saved TSA error page
// with a .tsr extension is still not a token (issue #579 recorded ten of them).
// Treating them as attestations inflates every number quoted downstream.
//
// Usage:
//   node scripts/count-tsr.cjs [--root <dir>] [--rev <git-rev>] [--allow-no-git] [--json] [--list-invalid]
//   node scripts/count-tsr.cjs --write tools/tsr-count.json   # regenerate the anchor
//   node scripts/count-tsr.cjs --check tools/tsr-count.json   # exit 1 if it drifted
//
// --write exists because the three headline numbers (files / basenames / lg-NNN
// tokens) used to live only in prose, where no gate could compare them against
// anything. They now live in a generated JSON file that verifact can bind to and
// that --check compares byte for byte. The file holds counts only -- no timestamp,
// no commit -- so regenerating it on an unchanged tree is a no-op.
//
// Exit codes: 0 ok, 2 IO/git failure. This script does not fail on invalid files:
// it reports them. The gate that refuses to ship a mismatched number is
// check-tsr-copy.cjs.
//
// --allow-no-git exists for the deployed tree. A release directory is copied out
// of git and has no .git, so `git ls-files` fails there and the gate exited 2
// with a stack trace instead of a verdict (2026-12-23: the acceptance run on
// /opt/fibemate/releases/19f20219... could not check the numbers it had just
// published). With the flag, counting falls back to walking the directory and
// prints `SOURCE: filesystem (no .git)`; without it, the failure stays a failure.
// The fallback is opt-in on purpose: a silent switch between "tracked files" and
// "files on disk" would change what the number means without saying so, and the
// deployed tree can also carry files git would have ignored.
//
// Read-only: it only runs `git ls-files` or reads directories, never writes.

'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const SKIP_DIRS = new Set(['.git', 'node_modules']);

// The deployed tree is not a git checkout; walk it instead. Excluding
// node_modules matters: an installed tree can hold fixture .tsr files, and a
// count that includes them is not the number the site publishes.
function walkTsr(root) {
  const out = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        walk(path.join(dir, ent.name));
      } else if (ent.isFile() && /\.tsr$/i.test(ent.name)) {
        out.push(path.relative(root, path.join(dir, ent.name)).split(path.sep).join('/'));
      }
    }
  };
  walk(root);
  return out.sort();
}

// Returns an object with files and source. The source is reported with the
// counts so a number produced from a directory walk is never mistaken for one
// produced from the tracked file list.
function gitFiles(root, allowNoGit) {
  try {
    // stderr is piped on purpose: on a tree without .git, git prints
    // "fatal: not a git repository" and execFileSync would forward it to the
    // caller's stderr, leaving a raw git line above our own diagnosis.
    const files = execFileSync('git', ['-C', root, 'ls-files', '*.tsr'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
      .split('\n')
      .filter(Boolean);
    return { files, source: 'git ls-files' };
  } catch (err) {
    if (!allowNoGit) {
      console.error('count-tsr: git ls-files failed under ' + root + ': ' + err.message);
      process.exit(2);
    }
    console.error('SOURCE: filesystem (no .git) under ' + root);
    return { files: walkTsr(root), source: 'filesystem (no .git)' };
  }
}

// A real RFC 3161 token is DER: it starts with a SEQUENCE tag (0x30). Saving the
// HTTP response body of an error page to a .tsr file keeps the extension and
// loses the token, so extension-only counting is not enough.
function classify(buf) {
  if (!buf || buf.length === 0) return 'empty';
  const head = buf.subarray(0, 512).toString('latin1');
  if (/<!DOCTYPE html|<title>\s*Error!?\s*<\/title>/i.test(head)) return 'html_error_page';
  if (/Bad request format or system error/i.test(head)) return 'tsa_text_error';
  if (buf[0] !== 0x30) return 'not_der';
  if (buf.length < 64) return 'truncated';
  return null; // valid
}

const base = (p) => path.basename(p).replace(/\.tsr$/i, '');
const tokenOf = (s) => {
  const m = s.match(/lg[-_]?(\d{1,4})/i);
  return m ? `lg-${m[1]}` : null;
};
// A real lg-NNN number starts with `lg-`, carries exactly three digits, and is
// not followed by a fourth digit. A `_` suffix is allowed because the two
// 2026-07-07 evidence files are named `lg-056_v5_3_...tsr` / `lg-057_v5_3_...`.
// `lg047.tsr` (no hyphen) is an alias, not an lg-NNN token.
const lgNNNOf = (s) => {
  const m = s.match(/^lg-(\d{3})(?![0-9])/i);
  return m ? `lg-${m[1]}` : null;
};

function summarize(root, files, readFile) {
  const read = readFile || ((rel) => fs.readFileSync(path.join(root, rel)));
  const invalid = [];
  let validCount = 0;
  for (const rel of files) {
    let buf;
    try {
      buf = read(rel);
    } catch (err) {
      invalid.push({ path: rel, reason: 'unreadable', size: 0, error: err.code || 'ERR' });
      continue;
    }
    const reason = classify(buf);
    if (reason) invalid.push({ path: rel, reason, size: buf.length });
    else validCount++;
  }
  const bases = files.map(base);
  const tokens = bases.map(tokenOf).filter(Boolean);
  const lgNNNTokens = bases.map(lgNNNOf).filter(Boolean);
  // The highest number the tree has allocated. A public sentence that names a range
  // ("lg-001~lg-117") is claiming this number, and lgNNNTokens cannot answer for it:
  // 91 tokens can legitimately end at lg-118, because gaps are not reused.
  const lgMaxNumber = lgNNNTokens.reduce((max, t) => Math.max(max, Number(t.slice(3))), 0);
  // Basenames the loose regex counts but that are not lg-NNN (no hyphen).
  const aliasBases = bases.filter((b) => tokenOf(b) && !lgNNNOf(b));
  return {
    root: path.resolve(root),
    files: files.length, // kept: check-tsr-copy.cjs reads this field
    raw: files.length,
    invalid: invalid.length,
    valid: validCount,
    tokens: new Set(tokens).size,
    lgNNNTokens: new Set(lgNNNTokens).size,
    lgMaxNumber,
    aliases: [...new Set(aliasBases)].sort(),
    aliasTokens: new Set(aliasBases.map(tokenOf)).size,
    basenames: new Set(bases).size,
    untokened: bases.filter((b) => !tokenOf(b)).length,
    duplicates: bases.length - new Set(bases).size,
    invalidFiles: invalid,
  };
}

function gitFilesAt(root, rev) {
  try {
    return execFileSync('git', ['-C', root, 'ls-tree', '-r', '--name-only', '--full-tree', rev], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
      .split('\n')
      .filter((p) => p && /\.tsr$/i.test(p));
  } catch (err) {
    console.error(`count-tsr: git ls-tree ${rev} failed under ${root}: ${err.message}`);
    process.exit(2);
  }
}

// Counts only: no clock, no HEAD. A generated file that changes when nothing
// changed turns every gate into a coin flip, so anything volatile stays out.
function stableCounts(r) {
  return {
    $comment: 'Generated by scripts/count-tsr.cjs --write. Do not edit by hand.',
    schema: 1,
    tsr_total: r.raw,
    tsr_invalid: r.invalid,
    tsr_valid: r.valid,
    basenames: r.basenames,
    lgNNN_tokens: r.lgNNNTokens,
    lgNNN_aliases: r.aliasTokens,
    lgNNN_alias_files: r.aliases.slice().sort(),
    loose_tokens: r.tokens,
    duplicates: r.duplicates,
  };
}

function renderCounts(r) {
  return JSON.stringify(stableCounts(r), null, 2) + '\n';
}

// Prose numbers do not survive the extractor: "368 version-controlled .tsr files"
// becomes nothing, while `tsr_total: 368` becomes a key/value claim whose tokens
// match the JSON keys. So the doc block is key/value lines, generated, fenced by
// markers a human can find and a script can replace.
function renderMdBlock(r) {
  const c = stableCounts(r);
  const keys = ['tsr_total', 'tsr_valid', 'basenames', 'lgNNN_tokens', 'lgNNN_aliases', 'loose_tokens', 'duplicates'];
  const out = ['<!-- tsr-count:begin -->', '<!-- generated by scripts/count-tsr.cjs --write-md; do not edit by hand -->'];
  for (const k of keys) out.push(`${k}: ${c[k]}`);
  out.push('<!-- tsr-count:end -->');
  return out.join('\n') + '\n';
}

function replaceBlock(text, block) {
  const re = /<!-- tsr-count:begin -->[\s\S]*?<!-- tsr-count:end -->\n?/;
  if (re.test(text)) return text.replace(re, block);
  return text.replace(/\n*$/, '\n\n') + block;
}

function main(argv) {
  const asJson = argv.includes('--json');
  const writeFlag = argv.indexOf('--write');
  const checkFlag = argv.indexOf('--check');
  const writePath = writeFlag >= 0 ? argv[writeFlag + 1] : null;
  const checkPath = checkFlag >= 0 ? argv[checkFlag + 1] : null;
  const mdFlag = argv.indexOf('--md');
  const mdPath = mdFlag >= 0 ? argv[mdFlag + 1] : null;  if (writeFlag >= 0 && !writePath) throw new Error('--write needs a path');
  if (checkFlag >= 0 && !checkPath) throw new Error('--check needs a path');
  const listInvalid = argv.includes('--list-invalid');
  const allowNoGit = argv.includes('--allow-no-git');
  const rootFlag = argv.indexOf('--root');
  const root = rootFlag >= 0 ? argv[rootFlag + 1] : process.cwd();

  const revFlag = argv.indexOf('--rev');
  const rev = revFlag >= 0 ? argv[revFlag + 1] : null;
  const listed = rev
    ? { files: gitFilesAt(root, rev), source: 'git ls-tree ' + rev }
    : gitFiles(root, allowNoGit);
  const files = listed.files;
  // Reading blobs from the object database keeps the counter honest when the
  // gate scans origin/main while the worktree is a stale checkout (K28/K35).
  const r = rev
    ? summarize(root, files, (rel) =>
        execFileSync('git', ['-C', root, 'show', `${rev}:${rel}`], { maxBuffer: 64 * 1024 * 1024 }))
    : summarize(root, files);
  r.rev = rev || null;
  r.source = listed.source;

  if (writePath) {
    fs.mkdirSync(path.dirname(path.resolve(root, writePath)), { recursive: true });
    fs.writeFileSync(path.resolve(root, writePath), renderCounts(r), 'utf8');
    if (mdPath) {
      const mdFile = path.resolve(root, mdPath);
      const text = fs.existsSync(mdFile) ? fs.readFileSync(mdFile, 'utf8') : '';
      fs.writeFileSync(mdFile, replaceBlock(text, renderMdBlock(r)), 'utf8');
    }
    console.log(`written ${writePath} (${r.raw} files / ${r.basenames} basenames / ${r.lgNNNTokens} lg-NNN tokens)`);
  }

  if (checkPath) {
    const target = path.resolve(root, checkPath);
    const want = renderCounts(r);
    const have = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
    if (have === want) {
      if (mdPath) {
        const mdFile = path.resolve(root, mdPath);
        const text = fs.existsSync(mdFile) ? fs.readFileSync(mdFile, 'utf8') : '';
        const wantMd = renderMdBlock(r);
        if (!text.includes(wantMd)) {
          console.error(`anchor drift ${mdPath}: block missing or stale`);
          process.exit(1);
        }
      }
      console.log(`anchor ok ${checkPath} (${r.raw} files / ${r.basenames} basenames / ${r.lgNNNTokens} lg-NNN tokens)`);
    } else {
      const expected = stableCounts(r);
      let stored = null;
      try { stored = have === null ? null : JSON.parse(have); } catch (e) { stored = null; }
      const fields = Object.keys(expected).filter((k) => !stored || JSON.stringify(stored[k]) !== JSON.stringify(expected[k]));
      console.error(`anchor drift ${checkPath}: ${have === null ? 'file missing' : fields.length + ' field(s) differ'}`);
      for (const k of fields.slice(0, 8)) console.error(`  ${k}: stored=${JSON.stringify(stored ? stored[k] : undefined)} measured=${JSON.stringify(expected[k])}`);
      process.exit(1);
    }
  }

  // A gate that also prints the human table makes its own log ambiguous:
  // `anchor ok` next to nine numbers reads like a report, not a verdict.
  if ((writePath || checkPath) && !asJson) return;

  if (asJson) {
    console.log(JSON.stringify(r, null, 2));
    return;
  }

  console.log(`root            ${r.root}`);
  console.log(`raw             ${r.raw}   (${r.source})`);
  console.log(`invalid         ${r.invalid}   (content is not an RFC 3161 token)`);
  console.log(`valid           ${r.valid}   (raw - invalid; the only figure safe to quote)`);
  console.log(`tokens          ${r.tokens}   (loose: any lg[-_]?digits, includes aliases)`);
  console.log(`lg-NNN tokens   ${r.lgNNNTokens}   (distinct lg-<3 digits>, suffix allowed; quote this as lg-NNN)`);
  console.log(`aliases         ${r.aliasTokens}   (${r.aliases.length} files without the lg- form: ${r.aliases.join(', ') || 'none'})`);
  console.log(`basenames       ${r.basenames}   (distinct, .tsr stripped)`);
  console.log(`duplicates      ${r.duplicates}   (extra copies sharing a basename)`);
  console.log(`without token   ${r.untokened}   (basenames not matching lg-NNN)`);

  if (listInvalid && r.invalidFiles.length) {
    console.log('\ninvalid files');
    for (const f of r.invalidFiles) console.log(`  ${f.reason.padEnd(15)} ${String(f.size).padStart(5)}B ${f.path}`);
  }
}

module.exports = { classify, summarize, lgNNNOf, tokenOf };

if (require.main === module) main(process.argv.slice(2));
