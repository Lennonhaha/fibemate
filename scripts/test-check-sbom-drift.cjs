#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * scripts/test-check-sbom-drift.cjs — check-sbom-drift 的行为测试
 *
 * 重点是第 3 层（purl 合法性，#820）。旧门禁只比对两份文件的 name@version
 * 集合，生成器与 committed 文件用同一个错编码时永远相等，于是 73 个 scoped
 * 组件被 osv-scanner 跳过而门禁全绿。下面的用例把那个场景做成红/绿判据。
 *
 * 用法: node --test scripts/test-check-sbom-drift.cjs
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const gate = path.join(__dirname, 'check-sbom-drift.cjs');

const SCOPE_OK = { name: '@noble/hashes', version: '1.3.2', purl: 'pkg:npm/%40noble/hashes@1.3.2' };
const PLAIN_OK = { name: 'left-pad', version: '1.0.0', purl: 'pkg:npm/left-pad@1.0.0' };

function writeSbom(dir, file, components, rootVersion = '1.0.0') {
  const sbom = {
    bomFormat: 'CycloneDX',
    specVersion: '1.4',
    serialNumber: 'urn:uuid:00000000-0000-5000-8000-000000000000',
    version: 1,
    metadata: {
      timestamp: '1970-01-01T00:00:00.000Z',
      component: {
        type: 'application',
        'bom-ref': 'proj@' + rootVersion,
        name: 'proj',
        version: rootVersion,
        purl: 'pkg:npm/proj@' + rootVersion,
      },
    },
    components,
  };
  const p = path.join(dir, file);
  fs.writeFileSync(p, JSON.stringify(sbom, null, 2) + '\n', 'utf8');
  return p;
}

function runGate(dir, gen, committed) {
  try {
    const stdout = execFileSync(process.execPath, [gate, gen, committed, '--package-json', path.join(dir, 'package.json')], {
      cwd: dir,
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return { code: 0, stdout, stderr: '' };
  } catch (e) {
    return { code: e.status, stdout: String(e.stdout || ''), stderr: String(e.stderr || '') };
  }
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbom-drift-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'proj', version: '1.0.0' }), 'utf8');
  return dir;
}

test('identical SBOMs pass', () => {
  const dir = setup();
  const a = writeSbom(dir, 'a.json', [SCOPE_OK, PLAIN_OK]);
  const b = writeSbom(dir, 'b.json', [SCOPE_OK, PLAIN_OK]);
  const r = runGate(dir, a, b);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /purl checked 6/); // 2 files x (root + 2 components)
});

test('scope separator encoded as %2F fails and names the purl (#820)', () => {
  const dir = setup();
  const gen = writeSbom(dir, 'gen.json', [SCOPE_OK]);
  const committed = writeSbom(dir, 'committed.json', [
    { name: '@noble/hashes', version: '1.3.2', purl: 'pkg:npm/@noble%2Fhashes@1.3.2' },
  ]);
  const r = runGate(dir, gen, committed);
  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /%2F/);
  assert.match(r.stderr, /@noble\/hashes/);
});

test('literal leading at-sign fails even without %2F', () => {
  const dir = setup();
  const gen = writeSbom(dir, 'gen.json', [SCOPE_OK]);
  const committed = writeSbom(dir, 'committed.json', [
    { name: '@noble/hashes', version: '1.3.2', purl: 'pkg:npm/@noble/hashes@1.3.2' },
  ]);
  const r = runGate(dir, gen, committed);
  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /%40/);
});

test('missing purl fails', () => {
  const dir = setup();
  const gen = writeSbom(dir, 'gen.json', [SCOPE_OK]);
  const committed = writeSbom(dir, 'committed.json', [{ name: '@noble/hashes', version: '1.3.2' }]);
  const r = runGate(dir, gen, committed);
  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /缺 purl/);
});

test('purl that decodes to a different name fails', () => {
  const dir = setup();
  const gen = writeSbom(dir, 'gen.json', [PLAIN_OK]);
  const committed = writeSbom(dir, 'committed.json', [
    { name: 'left-pad', version: '1.0.0', purl: 'pkg:npm/right-pad@1.0.0' },
  ]);
  const r = runGate(dir, gen, committed);
  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /与 name 不一致/);
});

test('version drift still fails (layer 1)', () => {
  const dir = setup();
  const gen = writeSbom(dir, 'gen.json', [PLAIN_OK]);
  const committed = writeSbom(dir, 'committed.json', [{ name: 'left-pad', version: '9.9.9', purl: 'pkg:npm/left-pad@9.9.9' }]);
  const r = runGate(dir, gen, committed);
  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /drift detected|缺少|多余/);
});

test('root version drift still fails (layer 2)', () => {
  const dir = setup();
  const gen = writeSbom(dir, 'gen.json', [PLAIN_OK], '1.0.0');
  const committed = writeSbom(dir, 'committed.json', [PLAIN_OK], '0.9.0');
  const r = runGate(dir, gen, committed);
  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /metadata\.component\.version/);
});
