#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ALLOWLIST_SCHEMA = 'fibemate.destructive-primitives-allowlist/v1';
const RESULT_SCHEMA = 'fibemate.destructive-primitives-gate/v1';
const DEFAULT_ALLOWLIST = path.join(__dirname, 'destructive-primitives-allowlist.json');
const TEST_SHELL = /^scripts\/test-[^/]+\.sh$/;
const PREFIX = /^(?:then|do|else|elif|!|time|sudo|env|command|nohup|builtin|exec|xargs)(?:\s+|$)/;

function matchAssignment(s) {
  let i = 0;
  if (!/[A-Za-z_]/.test(s[i] || '')) return 0;
  i += 1;
  while (i < s.length && /[A-Za-z0-9_]/.test(s[i])) i += 1;
  if (s[i] !== '=') return 0;
  i += 1;
  const quote = s[i];
  if (quote === "'" || quote === '"') {
    i += 1;
    if (quote === "'") {
      const end = s.indexOf("'", i);
      if (end === -1) return 0;
      i = end + 1;
    } else {
      let closed = false;
      while (i < s.length) {
        if (s[i] === '\\' && i + 1 < s.length) { i += 2; continue; }
        if (s[i] === '"') { i += 1; closed = true; break; }
        i += 1;
      }
      if (!closed) return 0;
    }
    if (!/\s/.test(s[i] || '')) return 0;
    while (i < s.length && /\s/.test(s[i])) i += 1;
    return i;
  }
  const start = i;
  while (i < s.length && !/\s/.test(s[i])) i += 1;
  if (i === start || i >= s.length) return 0;
  while (i < s.length && /\s/.test(s[i])) i += 1;
  return i;
}

function extractQuoted(text) {
  const out = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== "'" && ch !== '"') continue;
    if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      if (end === -1) break;
      out.push(text.slice(i + 1, end));
      i = end;
      continue;
    }
    let j = i + 1;
    let value = '';
    while (j < text.length) {
      if (text[j] === '\\' && j + 1 < text.length) {
        value += text[j] + text[j + 1];
        j += 2;
        continue;
      }
      if (text[j] === '"') break;
      value += text[j];
      j += 1;
    }
    if (j < text.length && text[j] === '"') {
      out.push(value);
      i = j;
    } else {
      break;
    }
  }
  return out;
}

function usage() {
  return (
    'usage: node scripts/check-destructive-primitives.cjs [--root <dir>] [--allowlist <file>] [--files a.sh,b.sh] [--json]\n' +
    '  scans tracked/non-ignored shell scripts for command-position rm, shred, unlink and find -delete/-exec\n' +
    '  allowlisted files must match the reviewed sha256; stale entries fail\n' +
    '  exit 0 clean, 1 violation/stale, 2 usage or shape error\n'
  );
}

function parse(argv) {
  const opts = { root: process.cwd(), allowlist: DEFAULT_ALLOWLIST, files: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return { help: true };
    if (a === '--json') opts.json = true;
    else if (a === '--root') opts.root = argv[(i += 1)];
    else if (a === '--allowlist') opts.allowlist = argv[(i += 1)];
    else if (a === '--files') {
      const v = argv[(i += 1)] || '';
      opts.files = v.split(',').map((s) => s.trim()).filter(Boolean);
    } else {
      throw new Error('unknown argument: ' + a);
    }
  }
  if (!opts.root) throw new Error('--root needs a value');
  if (!opts.allowlist) throw new Error('--allowlist needs a value');
  if (opts.files && opts.files.length === 0) throw new Error('--files needs a non-empty list');
  return opts;
}

function trackedShellFiles(root) {
  const out = execFileSync(
    'git',
    ['-c', 'core.quotepath=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.sh'],
    { cwd: root, encoding: 'utf8' },
  );
  return out.split('\0').filter(Boolean).sort();
}

function stripCommentAndSplit(line) {
  const segments = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      cur += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      cur += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      cur += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) break;
      if (';|&()'.indexOf(ch) !== -1) {
        if (cur.trim()) segments.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

function stripPrefixes(segment) {
  let s = segment.trim();
  for (;;) {
    const n = matchAssignment(s);
    if (n) {
      s = s.slice(n).trim();
      continue;
    }
    const p = s.match(PREFIX);
    if (p) {
      s = s.slice(p[0].length).trim();
      continue;
    }
    return s;
  }
}

function firstToken(segment) {
  const s = stripPrefixes(segment);
  if (!s) return '';
  return s.split(/\s+/)[0].replace(/^['"]|['"]$/g, '');
}

function scanSegment(segment) {
  const command = stripPrefixes(segment);
  if (!command) return null;
  const token = firstToken(segment);
  const base = path.posix.basename(token);
  if (base === 'rm' || base === 'shred' || base === 'unlink') return { kind: base, command };
  if (base === 'find') {
    if (/(^|\s)-delete(\s|$)/.test(command)) return { kind: 'find -delete', command };
    if (/(^|\s)-(?:exec|ok)(?:dir)?\s+(?:\S*\/)?(rm|shred|unlink)(\s|$)/.test(command)) {
      return { kind: 'find -exec', command };
    }
  }
  return null;
}

function scanTextForCommands(text, lineNo, findings, depth) {
  if (depth > 3) return;
  for (const segment of stripCommentAndSplit(text)) {
    const hit = scanSegment(segment);
    if (hit) findings.push({ line: lineNo, kind: hit.kind, command: hit.command });
    const token = path.posix.basename(firstToken(segment));
    if (token === 'trap' || token === 'eval') {
      for (const quoted of extractQuoted(segment)) {
        scanTextForCommands(quoted, lineNo, findings, depth + 1);
      }
    }
    let m;
    const sub = /\$\(([^()]*)\)|`([^`]*)`/g;
    while ((m = sub.exec(segment)) !== null) {
      scanTextForCommands(m[1] || m[2] || '', lineNo, findings, depth + 1);
    }
  }
}

function scanLine(line, lineNo, findings) {
  scanTextForCommands(line, lineNo, findings, 0);
}

function scanSource(text) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    scanLine(lines[i], i + 1, findings);
  }
  return findings;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function loadAllowlist(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (err) {
    throw new Error('allowlist unreadable: ' + (err.code || err.message));
  }
  let doc;
  try { doc = JSON.parse(raw); } catch (err) {
    throw new Error('allowlist is not valid JSON: ' + err.message);
  }
  if (!doc || doc.schema !== ALLOWLIST_SCHEMA) throw new Error('allowlist schema must be ' + ALLOWLIST_SCHEMA);
  if (!Array.isArray(doc.entries)) throw new Error('allowlist entries must be an array');
  const map = new Map();
  for (const entry of doc.entries) {
    if (!entry || typeof entry.path !== 'string' || !entry.path) throw new Error('allowlist entry needs path');
    const hashes = Array.isArray(entry.sha256) ? entry.sha256 : [entry.sha256];
    if (hashes.length === 0 || hashes.some((h) => typeof h !== 'string' || !/^[0-9a-f]{64}$/.test(h))) {
      throw new Error('allowlist entry has invalid sha256: ' + entry.path);
    }
    if (typeof entry.reason !== 'string' || !entry.reason.trim()) {
      throw new Error('allowlist entry needs reason: ' + entry.path);
    }
    if (map.has(entry.path)) throw new Error('duplicate allowlist path: ' + entry.path);
    map.set(entry.path, { path: entry.path, hashes, reason: entry.reason });
  }
  return map;
}

function main(argv) {
  let opts;
  try {
    opts = parse(argv);
  } catch (err) {
    process.stderr.write('destructive-primitives: ' + err.message + '\n' + usage());
    return 2;
  }
  if (opts.help) {
    process.stdout.write(usage());
    return 0;
  }

  const root = path.resolve(opts.root);
  let files;
  try {
    files = opts.files || trackedShellFiles(root);
  } catch (err) {
    process.stderr.write('destructive-primitives: cannot list shell files: ' + (err.code || err.message) + '\n');
    return 2;
  }
  if (!Array.isArray(files) || files.length === 0) {
    process.stderr.write('destructive-primitives: shape check failed: no shell files to scan\n');
    return 2;
  }

  let allow;
  try {
    allow = loadAllowlist(path.resolve(opts.allowlist));
  } catch (err) {
    process.stderr.write('destructive-primitives: shape check failed: ' + err.message + '\n');
    return 2;
  }

  const scanned = [];
  const skippedTests = [];
  const allowed = [];
  const violations = [];
  const seen = new Set();

  for (const rel of files) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    if (TEST_SHELL.test(rel)) {
      skippedTests.push(rel);
      continue;
    }
    const abs = path.join(root, rel);
    let buf;
    try {
      buf = fs.readFileSync(abs);
    } catch (err) {
      violations.push({ path: rel, reason: 'file unreadable: ' + (err.code || err.message), findings: [] });
      continue;
    }
    scanned.push(rel);
    const findings = scanSource(buf.toString('utf8'));
    const entry = allow.get(rel);
    if (findings.length === 0) {
      if (entry) {
        violations.push({ path: rel, reason: 'stale allowlist entry: no destructive primitive found; remove it', findings });
      }
      continue;
    }
    if (!entry) {
      violations.push({ path: rel, reason: 'not allowlisted; migrate to safe-destructive.cjs or add a reviewed allowlist entry', findings });
      continue;
    }
    const actual = sha256(buf);
    if (!entry.hashes.includes(actual)) {
      violations.push({
        path: rel,
        reason: 'allowlist hash is stale: file changed since review (expected ' + entry.hashes.join(' or ') + ', got ' + actual + ')',
        findings,
      });
      continue;
    }
    allowed.push({ path: rel, sha256: actual, findings: findings.length });
  }

  for (const rel of allow.keys()) {
    if (!seen.has(rel)) {
      violations.push({ path: rel, reason: 'stale allowlist entry: file is not in the scanned set', findings: [] });
    }
  }

  if (scanned.length === 0) {
    process.stderr.write('destructive-primitives: shape check failed: zero non-test shell files scanned\n');
    return 2;
  }

  const result = {
    schema: RESULT_SCHEMA,
    ok: violations.length === 0,
    root,
    scanned: scanned.length,
    skippedTests: skippedTests.length,
    allowed,
    violations,
  };
  if (opts.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else if (result.ok) {
    process.stdout.write(`destructive-primitives: OK (${scanned.length} shell files scanned, ${allowed.length} reviewed allowlist entries, ${skippedTests.length} test scripts skipped)\n`);
  } else {
    process.stderr.write(`destructive-primitives: FAIL (${violations.length} violation(s))\n`);
    for (const v of violations) {
      process.stderr.write(`  ${v.path}: ${v.reason}\n`);
      for (const f of v.findings) process.stderr.write(`    line ${f.line} [${f.kind}]: ${f.command}\n`);
    }
  }
  return result.ok ? 0 : 1;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { scanSource, stripCommentAndSplit, scanSegment };
