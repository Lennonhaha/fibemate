#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// scripts/codeql-suppression-ledger.cjs
//
// Turn CodeQL's AlertSuppression.bqrs into a controlled suppression ledger.
// The BQRS result does not carry approver or acceptance metadata, so join every
// row with .github/codeql-suppressions.json and fail on either side drifting:
// an uncovered suppression is a policy error, a stale metadata entry is a policy
// error, and a malformed BQRS row is no conclusion at all (exit 2).
//
// Usage:
//   node scripts/codeql-suppression-ledger.cjs \
//     --bqrs <AlertSuppression.bqrs> \
//     --metadata .github/codeql-suppressions.json \
//     --repo-root . \
//     --out codeql-suppression-ledger.json
//   node scripts/codeql-suppression-ledger.cjs --self-test

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const SCHEMA_METADATA = 'fibemate.codeql-suppression-metadata/1';
const SCHEMA_LEDGER = 'fibemate.codeql-suppression-ledger/1';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

class ShapeError extends Error {}

function assert(condition, message) {
  if (!condition) throw new ShapeError(message);
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function toPosix(p) {
  return String(p).replace(/\\/g, '/');
}

function fileUriToPath(uri) {
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new ShapeError('invalid file URI: ' + uri);
  }
  assert(parsed.protocol === 'file:', 'not a file URI: ' + uri);
  let p = decodeURIComponent(parsed.pathname);
  if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
  return toPosix(p);
}

function validateMetadata(metadata) {
  assert(metadata && typeof metadata === 'object' && !Array.isArray(metadata), 'metadata: expected an object');
  assert(metadata.schema === SCHEMA_METADATA, 'metadata: schema must be ' + SCHEMA_METADATA);
  assert(Array.isArray(metadata.entries), 'metadata: entries must be an array');
  const seen = new Set();
  for (let i = 0; i < metadata.entries.length; i += 1) {
    const entry = metadata.entries[i];
    assert(entry && typeof entry === 'object' && !Array.isArray(entry), 'metadata entry[' + i + ']: expected an object');
    for (const field of ['file', 'rule', 'reason', 'approver', 'accepted_at', 'acceptance_ref']) {
      assert(
        typeof entry[field] === 'string' && entry[field].trim().length > 0,
        'metadata entry[' + i + '].' + field + ': expected a non-empty string'
      );
    }
    assert(Number.isInteger(entry.line) && entry.line > 0, 'metadata entry[' + i + '].line: expected a positive integer');
    assert(DATE_RE.test(entry.accepted_at), 'metadata entry[' + i + '].accepted_at: expected YYYY-MM-DD');
    assert(
      !entry.file.startsWith('/') && !entry.file.includes('\\') && !entry.file.split('/').includes('..'),
      'metadata entry[' + i + '].file: expected a repo-relative POSIX path'
    );
    const key = entry.file + ':' + entry.line + ':' + entry.rule;
    assert(!seen.has(key), 'metadata: duplicate entry ' + key);
    seen.add(key);
  }
}

function parseTuple(tuple, index) {
  assert(Array.isArray(tuple) && tuple.length === 4, 'bqrs row ' + index + ': expected 4 columns, got ' + (Array.isArray(tuple) ? tuple.length : typeof tuple));
  const [entity, text, annotation, scope] = tuple;
  assert(entity && entity.url && typeof entity.url.uri === 'string', 'bqrs row ' + index + ': missing entity url');
  assert(Number.isInteger(entity.url.startLine) && entity.url.startLine > 0, 'bqrs row ' + index + ': missing entity startLine');
  assert(typeof text === 'string' && text.trim().length > 0, 'bqrs row ' + index + ': missing comment text');
  assert(typeof annotation === 'string' && annotation.trim().length > 0, 'bqrs row ' + index + ': missing annotation');
  const annMatch = /^lgtm\[([^\]]+)\]$/.exec(annotation.trim());
  assert(annMatch, 'bqrs row ' + index + ': unrecognised annotation ' + JSON.stringify(annotation));
  const textMatch = /codeql\[([^\]]+)\]/.exec(text);
  assert(textMatch, 'bqrs row ' + index + ': comment text has no codeql[...] rule');
  assert(
    annMatch[1] === textMatch[1],
    'bqrs row ' + index + ': annotation rule ' + annMatch[1] + ' does not match comment rule ' + textMatch[1]
  );
  const scopeUrl = scope && scope.url && typeof scope.url === 'object' ? scope.url : null;
  return {
    uri: entity.url.uri,
    line: entity.url.startLine,
    column: Number.isInteger(entity.url.startColumn) ? entity.url.startColumn : null,
    end_line: Number.isInteger(entity.url.endLine) ? entity.url.endLine : null,
    end_column: Number.isInteger(entity.url.endColumn) ? entity.url.endColumn : null,
    scope_line: scopeUrl && Number.isInteger(scopeUrl.startLine) ? scopeUrl.startLine : null,
    text: text.trim(),
    annotation: annotation.trim(),
    rule: annMatch[1],
  };
}

function resolveRepoFile(row, metadata, options) {
  const abs = fileUriToPath(row.uri);
  if (options.repoRoot) {
    const root = toPosix(path.resolve(options.repoRoot)).replace(/\/$/, '');
    const same = process.platform === 'win32' ? (a, b) => a.toLowerCase() === b.toLowerCase() : (a, b) => a === b;
    if (same(abs.slice(0, root.length), root) && abs[root.length] === '/') {
      return { file: abs.slice(root.length + 1) };
    }
  }
  const suffixMatches = (entry) => abs === entry.file || abs.endsWith('/' + entry.file);
  const sameLine = metadata.entries.filter((e) => e.line === row.line && suffixMatches(e));
  if (sameLine.length === 1) return { file: sameLine[0].file };
  if (sameLine.length > 1) {
    const byRule = sameLine.filter((e) => e.rule === row.rule);
    if (byRule.length === 1) return { file: byRule[0].file };
    return { error: 'ambiguous metadata file for ' + abs + ':' + row.line };
  }
  const byFile = metadata.entries.filter(suffixMatches);
  if (byFile.length === 1) return { file: byFile[0].file };
  const byRule = byFile.filter((e) => e.rule === row.rule);
  if (byRule.length >= 1) return { file: byRule[0].file };
  return { error: 'unmapped suppression file ' + abs + ':' + row.line + ' rule ' + row.rule };
}

function buildLedger(decoded, metadata, options = {}) {
  validateMetadata(metadata);
  assert(decoded && Array.isArray(decoded.columns) && Array.isArray(decoded.tuples), 'bqrs: expected columns and tuples arrays');
  const rows = decoded.tuples.map(parseTuple);
  const errors = [];
  const entries = [];
  const used = new Set();
  const seen = new Set();
  for (const row of rows) {
    const resolved = resolveRepoFile(row, metadata, options);
    if (resolved.error) {
      errors.push(resolved.error);
      continue;
    }
    const file = resolved.file;
    if (options.repoRoot) {
      const sourcePath = path.join(path.resolve(options.repoRoot), ...file.split('/'));
      if (!fs.existsSync(sourcePath)) {
        errors.push('metadata file does not exist: ' + file);
        continue;
      }
    }
    const key = file + ':' + row.line + ':' + row.rule;
    if (seen.has(key)) {
      errors.push('duplicate suppression row: ' + key);
      continue;
    }
    seen.add(key);
    const meta = metadata.entries.find((e) => e.file === file && e.line === row.line && e.rule === row.rule);
    if (!meta) {
      const sameSite = metadata.entries.find((e) => e.file === file && e.line === row.line);
      if (sameSite) {
        errors.push('rule mismatch at ' + file + ':' + row.line + ': bqrs=' + row.rule + ' metadata=' + sameSite.rule);
      } else {
        const sameRule = metadata.entries.find((e) => e.file === file && e.rule === row.rule);
        if (sameRule) {
          errors.push('line mismatch at ' + file + ':' + row.line + ': bqrs line=' + row.line + ' metadata line=' + sameRule.line);
        } else {
          errors.push('uncovered suppression at ' + file + ':' + row.line + ' rule ' + row.rule);
        }
      }
      continue;
    }
    used.add(meta);
    entries.push({
      file,
      line: row.line,
      column: row.column,
      end_line: row.end_line,
      end_column: row.end_column,
      scope_line: row.scope_line,
      rule: row.rule,
      annotation: row.annotation,
      comment: row.text,
      reason: meta.reason,
      approver: meta.approver,
      accepted_at: meta.accepted_at,
      acceptance_ref: meta.acceptance_ref,
    });
  }
  for (const meta of metadata.entries) {
    if (!used.has(meta)) {
      errors.push('stale metadata entry: ' + meta.file + ':' + meta.line + ' ' + meta.rule);
    }
  }
  entries.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0)));
  if (errors.length > 0) return { code: 1, errors, entries: null };
  return { code: 0, errors: [], entries };
}

function decodeBqrs(codeql, bqrsPath) {
  const result = spawnSync(
    codeql,
    ['bqrs', 'decode', '--result-set=suppressions', '--entities=url,string', '--format=json', bqrsPath],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  if (result.error) throw new ShapeError('could not run ' + codeql + ': ' + result.error.message);
  if (result.status !== 0) {
    throw new ShapeError('codeql bqrs decode failed (exit ' + result.status + '): ' + String(result.stderr || '').trim());
  }
  let decoded;
  try {
    decoded = JSON.parse(result.stdout);
  } catch (error) {
    throw new ShapeError('codeql bqrs decode did not return JSON: ' + error.message);
  }
  assert(decoded && Array.isArray(decoded.columns) && Array.isArray(decoded.tuples), 'bqrs decode output has no columns/tuples');
  return decoded;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--self-test') {
      args.selfTest = true;
      continue;
    }
    if (!arg.startsWith('--')) throw new ShapeError('unexpected argument: ' + arg);
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new ShapeError('missing value for ' + arg);
    args[arg.slice(2)] = value;
    i += 1;
  }
  return args;
}

function makeFixture() {
  const metadata = {
    schema: SCHEMA_METADATA,
    entries: [
      {
        file: 'src/a.js',
        line: 10,
        rule: 'js/rule-one',
        reason: 'reason one',
        approver: 'maintainer',
        accepted_at: '2027-01-01',
        acceptance_ref: 'commit aaa',
      },
      {
        file: 'src/b.js',
        line: 20,
        rule: 'js/rule-two',
        reason: 'reason two',
        approver: 'maintainer',
        accepted_at: '2027-01-02',
        acceptance_ref: 'commit bbb',
      },
      {
        file: 'src/c.js',
        line: 30,
        rule: 'js/rule-three',
        reason: 'reason three',
        approver: 'maintainer',
        accepted_at: '2027-01-02',
        acceptance_ref: 'commit ccc',
      },
    ],
  };
  const row = (file, line, rule) => [
    { label: '// code ...', url: { uri: 'file:///work/tree/' + file, startLine: line, startColumn: 1, endLine: line, endColumn: 40 } },
    ' codeql[' + rule + '] reason',
    'lgtm[' + rule + ']',
    { label: 'suppression range', url: { uri: 'file:///work/tree/' + file, startLine: line + 1, startColumn: 0, endLine: line + 1, endColumn: 0 } },
  ];
  const decoded = {
    columns: [
      { name: 'c', kind: 'Entity' },
      { name: 'text', kind: 'String' },
      { name: 'annotation', kind: 'String' },
      { name: 'scope', kind: 'Entity' },
    ],
    tuples: [row('src/a.js', 10, 'js/rule-one'), row('src/b.js', 20, 'js/rule-two'), row('src/c.js', 30, 'js/rule-three')],
  };
  return { metadata, decoded, row };
}

function selfTest() {
  const cases = [];
  const add = (name, mutate, want) => cases.push({ name, mutate, want });
  const fixture = () => makeFixture();
  add('valid 3-row ledger', (f) => f, 0);
  add('extra metadata entry is stale', (f) => {
    f.metadata.entries.push({
      file: 'src/d.js', line: 40, rule: 'js/rule-four', reason: 'r', approver: 'a', accepted_at: '2027-01-02', acceptance_ref: 'c',
    });
    return f;
  }, 1);
  add('flipped bqrs rule is uncovered', (f) => {
    f.decoded.tuples[0] = f.row('src/a.js', 10, 'js/other-rule');
    return f;
  }, 1);
  add('shifted bqrs line is line mismatch', (f) => {
    f.decoded.tuples[0] = f.row('src/a.js', 11, 'js/rule-one');
    return f;
  }, 1);
  add('missing metadata reason is shape error', (f) => {
    delete f.metadata.entries[0].reason;
    return f;
  }, 2);
  add('wrong metadata schema is shape error', (f) => {
    f.metadata.schema = 'other/1';
    return f;
  }, 2);
  add('short bqrs tuple is shape error', (f) => {
    f.decoded.tuples[0] = f.decoded.tuples[0].slice(0, 3);
    return f;
  }, 2);
  add('annotation/comment rule mismatch is shape error', (f) => {
    f.decoded.tuples[0][2] = 'lgtm[js/different]';
    return f;
  }, 2);
  add('duplicate bqrs row is policy error', (f) => {
    f.decoded.tuples.push(f.row('src/a.js', 10, 'js/rule-one'));
    return f;
  }, 1);

  let pass = 0;
  for (const c of cases) {
    const f = c.mutate(fixture());
    let got;
    let detail = '';
    try {
      const result = buildLedger(f.decoded, f.metadata, {});
      got = result.code;
      detail = result.code === 0 ? result.entries.length + ' entries' : result.errors[0];
      if (c.want === 0) {
        const e = result.entries && result.entries[0];
        const ok = result.entries && result.entries.length === 3 && e.reason && e.approver && e.accepted_at && e.acceptance_ref;
        if (!ok) {
          got = 1;
          detail = 'ledger entry missing required fields';
        }
      }
    } catch (error) {
      got = error instanceof ShapeError ? 2 : 99;
      detail = error.message;
    }
    const ok = got === c.want;
    if (ok) pass += 1;
    console.log((ok ? 'PASS' : 'FAIL') + ' self-test ' + c.name + ' -> exit ' + got + ' (want ' + c.want + ')' + (detail ? ': ' + detail : ''));
  }
  console.log(pass + '/' + cases.length + ' self-test cases behaved as expected');
  return pass === cases.length ? 0 : 1;
}

function main(argv) {
  try {
    const args = parseArgs(argv);
    const bqrsPath = args.bqrs;
    const metadataPath = args.metadata;
    const outPath = args.out;
    assert(bqrsPath, 'missing --bqrs');
    assert(metadataPath, 'missing --metadata');
    assert(outPath, 'missing --out');
    const repoRoot = path.resolve(args['repo-root'] || process.cwd());
    const codeql = args.codeql || process.env.CODEQL || 'codeql';
    let bqrsBytes;
    let metadataBytes;
    try {
      bqrsBytes = fs.readFileSync(bqrsPath);
    } catch (error) {
      throw new ShapeError('cannot read bqrs file: ' + error.message);
    }
    try {
      metadataBytes = fs.readFileSync(metadataPath);
    } catch (error) {
      throw new ShapeError('cannot read metadata file: ' + error.message);
    }
    let metadata;
    try {
      metadata = JSON.parse(metadataBytes.toString('utf8'));
    } catch (error) {
      throw new ShapeError('metadata is not valid JSON: ' + error.message);
    }
    const decoded = decodeBqrs(codeql, bqrsPath);
    const result = buildLedger(decoded, metadata, { repoRoot });
    if (result.code !== 0) {
      for (const error of result.errors) console.error('FAIL: ' + error);
      console.error('FAIL: ' + result.errors.length + ' suppression-ledger mismatch(es); no ledger written');
      return 1;
    }
    const ledger = {
      schema: SCHEMA_LEDGER,
      source: {
        result_set: 'suppressions',
        bqrs_sha256: sha256(bqrsBytes),
        metadata_sha256: sha256(metadataBytes),
      },
      count: result.entries.length,
      entries: result.entries,
    };
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
    console.log('OK: ' + result.entries.length + '/' + metadata.entries.length + ' suppressions covered; wrote ' + outPath);
    return 0;
  } catch (error) {
    if (error instanceof ShapeError) {
      console.error('ERROR: ' + error.message);
      console.error('ERROR: no conclusion produced');
      return 2;
    }
    console.error('ERROR: ' + error.stack);
    console.error('ERROR: no conclusion produced');
    return 2;
  }
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  process.exit(argv.includes('--self-test') ? selfTest() : main(argv));
}

module.exports = { buildLedger, ShapeError, SCHEMA_METADATA, SCHEMA_LEDGER };
