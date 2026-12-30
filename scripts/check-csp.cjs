#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
//
// check-csp.cjs -- keep the nginx Content-Security-Policy equal to what www/
// actually needs (F-04).
//
// F-04: script-src allowed 'unsafe-inline' and connect-src allowed every https:
// and wss: host. Inline <script> blocks are now allowed one by one through
// sha256 hashes, event-handler attributes stay on script-src-attr
// 'unsafe-inline' (inline on* handlers are not migrated yet), and connect-src
// is limited to the endpoints the pages call.
//
// The CSP is a static nginx add_header. nginx 1.30.1 rejects any single quoted
// parameter once it reaches 4095 bytes, and the hash list is longer than that.
// Each CSP value is therefore split across `set $csp_*_N "..."` fragments
// (each < 4094 bytes) and concatenated in add_header "$csp_*_1$csp_*_2...".
// This script expands the variables and checks the concatenated value, not the
// fragments; it also rejects a fragment at or over the nginx limit.
//
// Editing an inline <script> in www/ without regenerating the hashes silently
// blocks that script in every browser (fail-closed), so this check turns that
// drift red:
//   - a script block whose hash is not in script-src (missing hash)
//   - a hash in script-src that matches no block (extra hash)
//   - 'unsafe-inline' back in script-src, or script-src-attr dropped
//   - a bare https:/wss:/ws:/http: scheme token back in connect-src
//
// Usage:
//   node scripts/check-csp.cjs --check      gate: exit 0 / 1 / 2
//   node scripts/check-csp.cjs --write      regenerate the hash tokens in place
//   node scripts/check-csp.cjs --selftest   negative controls on a temp tree
//   (--root <dir> and repeatable --conf <file> override the default paths)
//
// Exit codes: 0 pass, 1 drift, 2 nothing checked / bad shape / bad usage.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const DEFAULT_ROOT = path.join(REPO, 'www');
const DEFAULT_FILES = [
  path.join(REPO, 'deploy', 'nginx', 'snippets', 'security-headers.conf'),
  path.join(REPO, 'deploy', 'nginx', 'fibemate.net.conf'),
];

// Data blocks: not executed, so CSP does not hash them. importmap is NOT here:
// the browser treats an import map as an inline script and checks script-src.
const NON_JS_TYPE = /application\/(ld\+)?json|text\/(template|html|plain)|x-template/i;
const CSP_LINE = /^([ \t]*add_header\s+Content-Security-Policy\s+)"([^"]*)"((?:[ \t]+always)?[ \t]*;)[ \t]*$/gm;
const SET_LINE = /^([ \t]*)set\s+\$([A-Za-z_][A-Za-z0-9_]*)\s+"([^"\\$]*)"[ \t]*;[ \t]*$/gm;
const SET_REF = /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g;
const HASH_TOKEN = /^'sha256-([A-Za-z0-9+/=]+)'$/;
const BARE_SCHEMES = ['https:', 'http:', 'wss:', 'ws:'];
// Measured on nginx 1.30.1: a quoted parameter passes at 4090 bytes and fails
// at 4095 ("too long parameter"). Fragments stay strictly below 4094 bytes.
const MAX_CSP_FRAGMENT_BYTES = 4094;
const MAX_CSP_FRAGMENT_TARGET = MAX_CSP_FRAGMENT_BYTES - 1;

// Same linear end-tag scan as scripts/check-site-scripts.cjs: regexes missed
// `</script >` and `</script\t\n bar>`, and a linear scan cannot swallow the rest
// of the page. `</scripty>` is a different tag name and does not close a block.
const END = '</script';

function isNameChar(c) {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 45 || c === 95;
}

function findScriptEnd(html, from) {
  for (let i = from; i + END.length <= html.length; i++) {
    if (html.charCodeAt(i) !== 60) continue; // '<'
    let k = 1;
    let same = true;
    for (; k < END.length; k++) {
      const c = html.charCodeAt(i + k) | 0x20;
      if (c !== END.charCodeAt(k)) { same = false; break; }
    }
    if (!same) continue;
    const after = i + END.length;
    if (after < html.length && isNameChar(html.charCodeAt(after))) continue;
    const gt = html.indexOf('>', after);
    if (gt < 0) return null;
    return { endStart: i, after: gt + 1 };
  }
  return null;
}

function attrValue(attrs, name) {
  const m = attrs.match(new RegExp('\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i'));
  if (!m) return '';
  if (m[1] !== undefined) return m[1];
  if (m[2] !== undefined) return m[2];
  return m[3] || '';
}

function walkHtml(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') walkHtml(full, acc);
    } else if (/\.html?$/i.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

// Executable inline blocks, plus import maps. The sliced text is what the HTML
// parser hands to the browser (script data state does not decode entities);
// repo files are LF, so no newline normalisation is needed.
function inlineScripts(html) {
  const blocks = [];
  let dataBlocks = 0;
  let unterminated = false;
  const openRe = /<script\b([^>]*)>/gi;
  let m;
  while ((m = openRe.exec(html)) !== null) {
    const attrs = m[1] || '';
    const bodyStart = m.index + m[0].length;
    const line = html.slice(0, bodyStart).split('\n').length;
    const end = findScriptEnd(html, bodyStart);
    if (end === null) {
      unterminated = true;
      break;
    }
    openRe.lastIndex = end.after;
    if (attrValue(attrs, 'src') !== '') continue;
    const type = attrValue(attrs, 'type').trim();
    if (/^importmap$/i.test(type)) {
      blocks.push({ line, kind: 'importmap', code: html.slice(bodyStart, end.endStart) });
      continue;
    }
    if (type && NON_JS_TYPE.test(type)) {
      dataBlocks += 1;
      continue;
    }
    const isModule = /^module$/i.test(type) || /(^|\s)module(\s|$)/i.test(attrs);
    blocks.push({ line, kind: isModule ? 'module' : 'classic', code: html.slice(bodyStart, end.endStart) });
  }
  return { blocks, dataBlocks, unterminated };
}

function hashOf(code) {
  return crypto.createHash('sha256').update(code, 'utf8').digest('base64');
}

function compute(root) {
  const files = walkHtml(root);
  const byHash = new Map();
  let blocks = 0;
  let js = 0;
  let importmap = 0;
  let dataBlocks = 0;
  let unterminated = 0;
  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    const found = inlineScripts(fs.readFileSync(file, 'utf8'));
    dataBlocks += found.dataBlocks;
    if (found.unterminated) unterminated += 1;
    for (const b of found.blocks) {
      blocks += 1;
      if (b.kind === 'importmap') importmap += 1;
      else js += 1;
      const h = hashOf(b.code);
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h).push(rel + ':' + b.line + ' [' + b.kind + ']');
    }
  }
  return {
    pages: files.length,
    blocks,
    js,
    importmap,
    dataBlocks,
    unterminated,
    hashes: [...byHash.keys()].sort(),
    byHash,
  };
}

function cspSites(text) {
  const out = [];
  CSP_LINE.lastIndex = 0;
  let m;
  while ((m = CSP_LINE.exec(text)) !== null) {
    out.push({
      index: m.index,
      length: m[0].length,
      lineNo: text.slice(0, m.index).split('\n').length,
      prefix: m[1],
      template: m[2],
      suffix: m[3],
    });
  }
  return out;
}

function setSites(text) {
  const out = [];
  SET_LINE.lastIndex = 0;
  let m;
  while ((m = SET_LINE.exec(text)) !== null) {
    out.push({
      index: m.index,
      length: m[0].length,
      lineNo: text.slice(0, m.index).split('\n').length,
      indent: m[1],
      name: m[2],
      value: m[3],
    });
  }
  return out;
}

function expandTemplate(template, setMap) {
  const refs = [];
  const missing = [];
  const value = template.replace(SET_REF, (full, name) => {
    refs.push(name);
    if (!setMap.has(name)) {
      missing.push(name);
      return '';
    }
    return setMap.get(name).value;
  });
  return { value, refs, missing };
}

// Split a CSP value into `parts` fragments at single-space token boundaries.
// The join is checked to be byte-identical; each fragment must stay below the
// nginx quoted-parameter limit.
function splitCspValue(value, parts, maxBytes = MAX_CSP_FRAGMENT_TARGET) {
  if (!Number.isInteger(parts) || parts < 1) throw new Error('invalid CSP fragment count: ' + parts);
  const total = Buffer.byteLength(value, 'utf8');
  if (total > parts * maxBytes) {
    throw new Error('CSP value (' + total + ' B) does not fit in ' + parts + ' fragment(s) below ' + MAX_CSP_FRAGMENT_BYTES + ' B; add more set fragments');
  }
  if (parts === 1) return [value];
  const boundaries = [];
  for (let i = 0; i < value.length - 1; i++) {
    if (value[i] === ' ') boundaries.push(i + 1);
  }
  if (boundaries.length < parts - 1) {
    throw new Error('CSP value has too few token boundaries to split into ' + parts + ' fragment(s)');
  }
  const cuts = [];
  let start = 0;
  for (let i = 1; i < parts; i++) {
    const chunksLeft = parts - i + 1;
    const remainingBytes = total - Buffer.byteLength(value.slice(0, start), 'utf8');
    const ideal = start + Math.floor(remainingBytes / chunksLeft);
    const avail = boundaries.filter((b) => b > start && b < value.length);
    if (avail.length < parts - i) throw new Error('not enough token boundaries for ' + parts + ' fragments');
    let chosen = null;
    for (let idx = 0; idx < avail.length; idx++) {
      const b = avail[idx];
      const left = avail.length - idx - 1;
      if (left < chunksLeft - 2) break;
      if (b <= ideal) {
        chosen = b;
      } else {
        if (chosen === null) chosen = b;
        break;
      }
    }
    if (chosen === null) throw new Error('could not split CSP value into ' + parts + ' fragments');
    cuts.push(chosen);
    start = chosen;
  }
  const chunks = [];
  let prev = 0;
  for (const c of cuts) {
    chunks.push(value.slice(prev, c));
    prev = c;
  }
  chunks.push(value.slice(prev));
  if (chunks.length !== parts || chunks.some((c) => c.length === 0)) throw new Error('CSP split produced an empty fragment');
  if (chunks.join('') !== value) throw new Error('CSP split is not byte-identical');
  for (const c of chunks) {
    if (Buffer.byteLength(c, 'utf8') > maxBytes) {
      throw new Error('CSP fragment is ' + Buffer.byteLength(c, 'utf8') + ' B, over the ' + maxBytes + ' B target');
    }
  }
  return chunks;
}

function directivesOf(value) {
  return value
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const i = part.search(/\s/);
      const name = (i < 0 ? part : part.slice(0, i)).toLowerCase();
      const tokens = i < 0 ? [] : part.slice(i + 1).trim().split(/\s+/).filter(Boolean);
      return { name, tokens };
    });
}

function checkSite(value, expected) {
  const dirs = directivesOf(value);
  const script = dirs.find((d) => d.name === 'script-src');
  const attr = dirs.find((d) => d.name === 'script-src-attr');
  const connect = dirs.find((d) => d.name === 'connect-src');
  const problems = [];

  if (!script) {
    problems.push('no script-src directive');
  } else {
    if (script.tokens.includes("'unsafe-inline'")) problems.push("script-src still allows 'unsafe-inline'");
    const got = new Map();
    for (const t of script.tokens) {
      const hm = HASH_TOKEN.exec(t);
      if (hm) got.set(hm[1], t);
    }
    for (const h of expected.hashes) {
      if (!got.has(h)) problems.push('missing hash for ' + expected.byHash.get(h)[0] + " ('sha256-" + h + "')");
    }
    for (const h of got.keys()) {
      if (!expected.byHash.has(h)) problems.push('extra hash in CSP that matches no www script: ' + got.get(h));
    }
  }

  if (!attr || !attr.tokens.includes("'unsafe-inline'")) {
    problems.push("script-src-attr 'unsafe-inline' missing (inline on* handlers would stop working)");
  }

  if (!connect) {
    problems.push('no connect-src directive');
  } else {
    for (const scheme of BARE_SCHEMES) {
      if (connect.tokens.includes(scheme)) problems.push('connect-src allows every ' + scheme + ' host');
    }
  }
  return { problems };
}

function rewriteValue(value, hashes) {
  return (
    directivesOf(value)
      .map((d) => {
        if (d.name !== 'script-src') return d.tokens.length ? d.name + ' ' + d.tokens.join(' ') : d.name;
        const keep = d.tokens.filter((t) => !HASH_TOKEN.test(t));
        const all = keep.concat(hashes.map((h) => "'sha256-" + h + "'"));
        return 'script-src ' + all.join(' ');
      })
      .join('; ') + ';'
  );
}

function updateText(text, hashes) {
  const setMap = new Map();
  for (const s of setSites(text)) {
    if (setMap.has(s.name)) throw new Error('duplicate set variable $' + s.name + ' (line ' + s.lineNo + ')');
    setMap.set(s.name, s);
  }
  const found = cspSites(text);
  const replacements = [];
  let changes = 0;
  for (const site of found) {
    const exp = expandTemplate(site.template, setMap);
    if (exp.missing.length) throw new Error('unknown CSP variable $' + [...new Set(exp.missing)].join(', $'));
    const next = rewriteValue(exp.value, hashes);
    if (next === exp.value) continue;
    changes += 1;
    if (exp.refs.length === 0) {
      replacements.push({ start: site.index, end: site.index + site.length, text: site.prefix + '"' + next + '"' + site.suffix });
    } else {
      const names = [...new Set(exp.refs)];
      if (names.length !== exp.refs.length) throw new Error('shared variable between CSP directives is not supported');
      const chunks = splitCspValue(next, names.length);
      names.forEach((name, i) => {
        const s = setMap.get(name);
        replacements.push({ start: s.index, end: s.index + s.length, text: s.indent + 'set $' + s.name + ' "' + chunks[i] + '";' });
      });
    }
  }
  replacements.sort((a, b) => b.start - a.start);
  let out = text;
  let lastStart = Infinity;
  for (const r of replacements) {
    if (r.end > lastStart) throw new Error('overlapping CSP rewrite ranges');
    out = out.slice(0, r.start) + r.text + out.slice(r.end);
    lastStart = r.start;
  }
  return { text: out, changes };
}

function label(file) {
  const rel = path.relative(REPO, file);
  return rel && !rel.startsWith('..') ? rel.split(path.sep).join('/') : file;
}

function verify(opts) {
  const { root, files } = opts;
  const lines = [];
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return { exit: 2, lines: ['shape: www root not found: ' + root] };
  }
  const expected = compute(root);
  if (expected.pages === 0) return { exit: 2, lines: ['shape: no HTML under ' + root + ' - refusing to report a pass'] };
  if (expected.unterminated) {
    return { exit: 2, lines: ['shape: ' + expected.unterminated + ' page(s) have an unterminated <script> tag'] };
  }
  if (expected.blocks === 0) return { exit: 2, lines: ['shape: 0 inline script blocks - refusing to report a pass'] };
  lines.push(
    'csp: ' + expected.pages + ' page(s), ' + expected.blocks + ' inline block(s) (' + expected.js +
      ' script, ' + expected.importmap + ' importmap), ' + expected.hashes.length + ' unique hash(es)'
  );
  let sites = 0;
  let bad = 0;
  for (const file of files) {
    if (!fs.existsSync(file)) return { exit: 2, lines: lines.concat(['shape: conf not found: ' + file]) };
    const text = fs.readFileSync(file, 'utf8');
    const setMap = new Map();
    for (const s of setSites(text)) {
      if (setMap.has(s.name)) {
        return { exit: 2, lines: lines.concat(['shape: duplicate set variable $' + s.name + ' in ' + label(file) + ':' + s.lineNo]) };
      }
      setMap.set(s.name, s);
    }
    const found = cspSites(text);
    if (found.length === 0) {
      return { exit: 2, lines: lines.concat(['shape: no add_header Content-Security-Policy in ' + label(file)]) };
    }
    for (const site of found) {
      sites += 1;
      const where = label(file) + ':' + site.lineNo;
      const exp = expandTemplate(site.template, setMap);
      const problems = [];
      for (const name of new Set(exp.missing)) problems.push('unknown CSP variable $' + name);
      const frags = [...new Set(exp.refs)].filter((n) => setMap.has(n)).map((n) => ({
        name: n,
        bytes: Buffer.byteLength(setMap.get(n).value, 'utf8'),
      }));
      for (const fr of frags) {
        if (fr.bytes >= MAX_CSP_FRAGMENT_BYTES) {
          problems.push('set $' + fr.name + ' value is ' + fr.bytes + ' B (limit: < ' + MAX_CSP_FRAGMENT_BYTES + ' B, nginx 1.30.1 quoted parameter)');
        }
      }
      const r = checkSite(exp.value, expected);
      problems.push(...r.problems);
      if (problems.length) {
        bad += 1;
        lines.push('FAIL ' + where + ' (' + problems.length + ' problem(s))');
        for (const p of problems) lines.push('  - ' + p);
      } else {
        const fragNote = frags.length
          ? ', ' + frags.length + ' set fragment(s), max ' + Math.max(...frags.map((f) => f.bytes)) + ' B'
          : '';
        lines.push('OK ' + where + ' (' + expected.hashes.length + '/' + expected.hashes.length + ' hashes' + fragNote + ')');
      }
    }
  }
  lines.push((bad ? 'FAIL' : 'OK') + ': ' + (sites - bad) + '/' + sites + ' CSP directive(s) match www/');
  return { exit: bad ? 1 : 0, lines };
}

function write(opts) {
  const { root, files } = opts;
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return { exit: 2, lines: ['shape: www root not found: ' + root] };
  }
  const expected = compute(root);
  if (expected.blocks === 0) return { exit: 2, lines: ['shape: 0 inline script blocks - refusing to rewrite'] };
  const lines = [
    'csp: ' + expected.pages + ' page(s), ' + expected.blocks + ' inline block(s), ' + expected.hashes.length + ' unique hash(es)',
  ];
  let sites = 0;
  for (const file of files) {
    if (!fs.existsSync(file)) return { exit: 2, lines: lines.concat(['shape: conf not found: ' + file]) };
    const before = fs.readFileSync(file, 'utf8');
    const found = cspSites(before);
    if (found.length === 0) {
      return { exit: 2, lines: lines.concat(['shape: no add_header Content-Security-Policy in ' + label(file)]) };
    }
    sites += found.length;
    let r;
    try {
      r = updateText(before, expected.hashes);
    } catch (e) {
      return { exit: 2, lines: lines.concat(['shape: ' + label(file) + ': ' + e.message]) };
    }
    if (r.changes > 0) fs.writeFileSync(file, r.text, 'utf8');
    lines.push((r.changes > 0 ? 'updated ' : 'unchanged ') + label(file) + ' (' + r.changes + '/' + found.length + ' directive(s) rewritten)');
  }
  lines.push('wrote ' + expected.hashes.length + ' hash(es) across ' + sites + ' CSP directive(s)');
  return { exit: 0, lines };
}

const SELFTEST_PAGE =
  '<!doctype html><meta charset="utf-8">\n' +
  '<script>window.__a = 1;</script>\n' +
  '<script type="importmap">{ "imports": { "x": "/x.js" } }</script>\n' +
  '<script type="application/ld+json">{ "@context": "https://schema.org" }</script>\n' +
  '<script src="/ext.js"></script>\n';

const SELFTEST_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; script-src-attr 'unsafe-inline'; " +
  "style-src 'self' 'unsafe-inline'; connect-src 'self' https://raw.githubusercontent.com; frame-ancestors 'none';";

function selftest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-csp-selftest-'));
  const cases = [];
  const writeFile = (rel, s) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, s, 'utf8');
    return full;
  };
  const runCli = (args) => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [__filename, ...args], { encoding: 'utf8', stdio: 'pipe' }) };
    } catch (e) {
      return { code: Number(e.status), out: String((e.stdout || '') + (e.stderr || '')) };
    }
  };
  const check = (name, pass, detail) => cases.push({ name, pass: !!pass, detail });

  try {
    const www = path.join(root, 'www');
    writeFile('www/page.html', SELFTEST_PAGE);
    const conf = writeFile('conf/site.conf', 'server {\n    add_header Content-Security-Policy "' + SELFTEST_CSP + '" always;\n}\n');

    // 1. compute: two hashed blocks (script + importmap), ld+json and src skipped
    const expected = compute(www);
    check('compute: 1 page, 2 blocks (1 script + 1 importmap), ld+json not hashed',
      expected.pages === 1 && expected.blocks === 2 && expected.js === 1 && expected.importmap === 1 && expected.dataBlocks === 1 && expected.hashes.length === 2,
      'pages=' + expected.pages + ' blocks=' + expected.blocks + ' js=' + expected.js + ' importmap=' + expected.importmap + ' data=' + expected.dataBlocks);

    // 2. before --write the skeleton CSP is missing both hashes
    const before = verify({ root: www, files: [conf] });
    check('verify: skeleton CSP with no hashes exits 1 and reports both missing',
      before.exit === 1 && /missing hash/.test(before.lines.join('\n')) && before.lines.filter((l) => /missing hash/.test(l)).length === 2,
      'exit=' + before.exit);

    // 3. --write inserts the hashes and is idempotent; keeps non-hash tokens
    const w1 = write({ root: www, files: [conf] });
    const text1 = fs.readFileSync(conf, 'utf8');
    const w2 = write({ root: www, files: [conf] });
    const text2 = fs.readFileSync(conf, 'utf8');
    check('write: adds hashes once, second run is unchanged',
      w1.exit === 0 && w2.exit === 0 && /unchanged/.test(w2.lines.join('\n')) && text1 === text2 && /'self' 'wasm-unsafe-eval' 'sha256-/.test(text1) && /script-src-attr 'unsafe-inline'/.test(text1),
      'w1=' + w1.lines[w1.lines.length - 2] + ' w2=' + w2.lines[w2.lines.length - 2]);

    // 4. the written tree verifies green through the real CLI
    const ok = runCli(['--check', '--root', www, '--conf', conf]);
    check('cli: written CSP passes --check (exit 0)', ok.code === 0 && /2\/2 hashes/.test(ok.out), 'exit=' + ok.code + ' ' + ok.out.split('\n').pop());

    // 5. negative: drop one hash token -> exit 1, named block
    const full = fs.readFileSync(conf, 'utf8');
    const h1 = expected.hashes[0];
    const dropped = full.replace(" 'sha256-" + h1 + "'", '');
    check('verify: one missing hash flips the verdict to 1 and names the block',
      verify({ root: www, files: [writeFile('conf/drop.conf', dropped)] }).exit === 1 &&
        new RegExp('missing hash for page\\.html:\\d+').test(verify({ root: www, files: [writeFile('conf/drop.conf', dropped)] }).lines.join('\n')),
      'dropped sha256-' + h1);

    // 6. negative: extra hash that matches no script -> exit 1
    const extra = full.replace("'sha256-" + h1 + "'", "'sha256-" + h1 + "' 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='");
    check('verify: an extra hash flips the verdict to 1',
      verify({ root: www, files: [writeFile('conf/extra.conf', extra)] }).exit === 1,
      'extra hash added');

    // 7. negative: 'unsafe-inline' back in script-src -> exit 1 even with hashes intact
    const inl = full.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'");
    const inlRun = verify({ root: www, files: [writeFile('conf/inline.conf', inl)] });
    check("verify: 'unsafe-inline' in script-src flips the verdict to 1",
      inlRun.exit === 1 && /unsafe-inline/.test(inlRun.lines.join('\n')), 'exit=' + inlRun.exit);

    // 8. negative: script-src-attr dropped -> exit 1
    const noAttr = full.replace(/; script-src-attr 'unsafe-inline'/, '');
    check('verify: dropped script-src-attr flips the verdict to 1',
      verify({ root: www, files: [writeFile('conf/noattr.conf', noAttr)] }).exit === 1, 'script-src-attr removed');

    // 9. negative: bare wss:/https: back in connect-src -> exit 1
    const wide = full.replace("connect-src 'self' https://raw.githubusercontent.com", "connect-src 'self' wss: https:");
    const wideRun = verify({ root: www, files: [writeFile('conf/wide.conf', wide)] });
    check('verify: bare wss:/https: in connect-src flips the verdict to 1',
      wideRun.exit === 1 && /allows every https:/.test(wideRun.lines.join('\n')) && /allows every wss:/.test(wideRun.lines.join('\n')),
      'exit=' + wideRun.exit);

    // 10. negative: flip one base64 char of a hash -> exit 1 with both missing and extra
    const flipChar = h1[0] === 'A' ? 'B' : 'A';
    const flipped = full.replace("'sha256-" + h1 + "'", "'sha256-" + flipChar + h1.slice(1) + "'");
    const flipRun = verify({ root: www, files: [writeFile('conf/flip.conf', flipped)] });
    check('verify: one flipped hash character is caught (missing + extra)',
      flipRun.exit === 1 && /missing hash/.test(flipRun.lines.join('\n')) && /extra hash/.test(flipRun.lines.join('\n')), 'exit=' + flipRun.exit);

    // 11. shape: empty www -> exit 2, never a pass
    fs.mkdirSync(path.join(root, 'empty-www'), { recursive: true });
    const emptyRun = runCli(['--check', '--root', path.join(root, 'empty-www'), '--conf', conf]);
    check('shape: no HTML is exit 2', emptyRun.code === 2 && /no HTML/.test(emptyRun.out), 'exit=' + emptyRun.code);

    // 12. shape: conf without CSP -> exit 2
    const noCsp = writeFile('conf/nocsp.conf', 'server {\n    listen 80;\n}\n');
    const noCspRun = runCli(['--check', '--root', www, '--conf', noCsp]);
    check('shape: conf without a CSP line is exit 2', noCspRun.code === 2 && /no add_header Content-Security-Policy/.test(noCspRun.out), 'exit=' + noCspRun.code);

    // 13. shape: missing conf -> exit 2
    const missingRun = runCli(['--check', '--root', www, '--conf', path.join(root, 'conf', 'nope.conf')]);
    check('shape: missing conf is exit 2', missingRun.code === 2 && /conf not found/.test(missingRun.out), 'exit=' + missingRun.code);

    // 14. CLI drift exit code: the dropped-hash conf through the real process -> 1
    const driftRun = runCli(['--check', '--root', www, '--conf', path.join(root, 'conf', 'drop.conf')]);
    check('cli: drifted CSP exits 1', driftRun.code === 1 && /FAIL: 0\/1 CSP directive/.test(driftRun.out), 'exit=' + driftRun.code);

    // 15. variable form: fragments are concatenated before validation
    const vparts = splitCspValue(SELFTEST_CSP, 2);
    if (vparts.join('') !== SELFTEST_CSP) throw new Error('selftest split is not byte-identical');
    const varConf = writeFile('conf/vars.conf',
      'server {\n' +
      '    set $csp_v1 "' + vparts[0] + '";\n' +
      '    set $csp_v2 "' + vparts[1] + '";\n' +
      '    add_header Content-Security-Policy "$csp_v1$csp_v2" always;\n' +
      '}\n');
    const varBefore = verify({ root: www, files: [varConf] });
    check('verify: variable CSP fragments are expanded and both missing hashes are reported',
      varBefore.exit === 1 && varBefore.lines.filter((l) => /missing hash/.test(l)).length === 2,
      'exit=' + varBefore.exit);

    // 16. --write keeps the variable form, re-splits on token boundaries, full value byte-identical
    const vw1 = write({ root: www, files: [varConf] });
    const vtext1 = fs.readFileSync(varConf, 'utf8');
    const vw2 = write({ root: www, files: [varConf] });
    const vtext2 = fs.readFileSync(varConf, 'utf8');
    const vmap = new Map(setSites(vtext1).map((s) => [s.name, s]));
    const vsite = cspSites(vtext1)[0];
    const vexp = expandTemplate(vsite.template, vmap);
    const wantFull = rewriteValue(SELFTEST_CSP, expected.hashes);
    const vfragBytes = [...vmap.values()].map((s) => Buffer.byteLength(s.value, 'utf8'));
    const vcli = runCli(['--check', '--root', www, '--conf', varConf]);
    check('write: variable CSP keeps the full value byte-identical and re-split fragments stay valid',
      vw1.exit === 0 && vw2.exit === 0 && vtext1 === vtext2 && /unchanged/.test(vw2.lines.join('\n')) &&
        vexp.value === wantFull && vfragBytes.length === 2 && vfragBytes.every((n) => n < MAX_CSP_FRAGMENT_BYTES) &&
        vtext1.includes('set $csp_v1 "') && vtext1.includes('set $csp_v2 "') && vcli.code === 0,
      'full=' + Buffer.byteLength(vexp.value) + 'B fragments=' + vfragBytes.join('/') + 'B cli=' + vcli.code);

    // 17. negative: a set fragment at the nginx limit (4094 B) -> exit 1
    const overLines = vtext1.split('\n');
    const setIdx = overLines.findIndex((l) => /set \$csp_v1 "/.test(l));
    const sm = /^(.*set \$csp_v1 ")([^"]*)(";.*)$/.exec(overLines[setIdx]);
    if (!sm) throw new Error('selftest could not locate set $csp_v1');
    const padTo = MAX_CSP_FRAGMENT_BYTES - Buffer.byteLength(sm[2], 'utf8');
    if (padTo <= 0) throw new Error('selftest fragment too large to pad');
    overLines[setIdx] = sm[1] + sm[2] + ' '.repeat(padTo) + sm[3];
    const overText = overLines.join('\n');
    const overConf = writeFile('conf/vars-over.conf', overText);
    const overRun = verify({ root: www, files: [overConf] });
    check('verify: set fragment at 4094 bytes flips the verdict to 1 (nginx limit negative control)',
      overRun.exit === 1 && /set \$csp_v1 value is 4094 B/.test(overRun.lines.join('\n')),
      'exit=' + overRun.exit + ' len=' + Buffer.byteLength(setSites(overText).find((s) => s.name === 'csp_v1').value));

    // 18. negative: unknown CSP variable -> exit 1
    const unknown = vtext1.replace('"$csp_v1$csp_v2"', '"$csp_v1$csp_missing"');
    const unknownRun = verify({ root: www, files: [writeFile('conf/vars-unknown.conf', unknown)] });
    check('verify: unknown CSP variable flips the verdict to 1',
      unknownRun.exit === 1 && /unknown CSP variable \$csp_missing/.test(unknownRun.lines.join('\n')),
      'exit=' + unknownRun.exit);

    // 19. negative: duplicate set variable -> exit 2 shape error
    const dupVar = vtext1.replace('add_header Content-Security-Policy', 'set $csp_v1 "x";\n    add_header Content-Security-Policy');
    const dupRun = verify({ root: www, files: [writeFile('conf/vars-dup.conf', dupVar)] });
    check('shape: duplicate set variable is exit 2',
      dupRun.exit === 2 && /duplicate set variable \$csp_v1/.test(dupRun.lines.join('\n')),
      'exit=' + dupRun.exit);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  let failed = 0;
  for (const c of cases) {
    if (!c.pass) failed += 1;
    console.log((c.pass ? 'PASS' : 'FAIL') + '  ' + c.name + '  (' + c.detail + ')');
  }
  console.log(failed ? 'selftest: ' + failed + '/' + cases.length + ' failed' : 'selftest: ' + cases.length + '/' + cases.length + ' passed');
  return failed ? 1 : 0;
}

function parseArgs(argv) {
  const opts = { mode: 'check', root: DEFAULT_ROOT, files: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check') opts.mode = 'check';
    else if (a === '--write') opts.mode = 'write';
    else if (a === '--selftest') opts.mode = 'selftest';
    else if (a === '--root') opts.root = path.resolve(argv[++i] || '');
    else if (a === '--conf') opts.files.push(path.resolve(argv[++i] || ''));
    else if (a === '--help' || a === '-h') {
      console.log('usage: node scripts/check-csp.cjs [--check|--write|--selftest] [--root <dir>] [--conf <file>]...');
      return null;
    } else {
      console.error('check-csp: unknown argument: ' + a);
      return null;
    }
  }
  if (opts.files.length === 0) opts.files = DEFAULT_FILES;
  return opts;
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts === null) return 2;
  if (opts.mode === 'selftest') return selftest();
  const result = opts.mode === 'write' ? write(opts) : verify(opts);
  for (const line of result.lines) console.log(line);
  return result.exit;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = {
  compute,
  verify,
  write,
  checkSite,
  inlineScripts,
  splitCspValue,
  setSites,
  expandTemplate,
  MAX_CSP_FRAGMENT_BYTES,
};
