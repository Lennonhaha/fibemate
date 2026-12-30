#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
//
// check-nginx-config.cjs -- feed the tracked deploy/nginx tree to `nginx -t`
// in a throwaway nginx:1.30.1 container, so a config the running server would
// reject never reaches main again.
//
// Why this exists: the CSP hash list is longer than nginx's quoted-parameter
// limit (1.30.1: 4090 B passes, 4095 B fails with "too long parameter").
// check-csp.cjs validates the CSP semantics, not nginx's parser, so #1108 went
// green in CI and then failed `nginx -t` on production. The real config is
// copied into the container at the same /etc/nginx paths; the only test-only
// substitution is `user www-data;` -> `user nginx;` (the container's user).
//
// Two controls:
//   positive: the tracked config must pass `nginx -t`
//   negative: one CSP set fragment padded to 4200 B must fail with
//             "too long parameter" (proves the check can catch a regression)
//
// Usage: node scripts/check-nginx-config.cjs
// Requires docker + openssl on the host (both present on ubuntu-latest).
// Exit codes: 0 pass, 1 control failed, 2 shape/setup/tool failure (no verdict).

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const NGINX_DIR = path.join(REPO, 'deploy', 'nginx');
const IMAGE = 'nginx:1.30.1';
const NGINX_VERSION = 'nginx/1.30.1';
const OVER_BYTES = 4200;
const SOURCE_FILES = [
  'nginx.conf',
  'fibemate.net.conf',
  'fibemate.link.conf',
  'snippets/security-headers.conf',
  'snippets/x-app-version.conf',
];
const SET_LINE = /^([ \t]*)set\s+(\$[A-Za-z0-9_]+)\s+"([^"]*)"[ \t]*;[ \t]*$/m;

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

function main() {
  const lines = [];
  const finish = (exit) => {
    for (const l of lines) console.log(l);
    return exit;
  };

  // 1. Shape: expected tracked files exist and carry the CSP set fragments.
  for (const rel of SOURCE_FILES) {
    const full = path.join(NGINX_DIR, rel);
    if (!fs.existsSync(full)) {
      lines.push('shape: missing ' + path.relative(REPO, full));
      return finish(2);
    }
  }
  const netConf = fs.readFileSync(path.join(NGINX_DIR, 'fibemate.net.conf'), 'utf8');
  const headersConf = fs.readFileSync(path.join(NGINX_DIR, 'snippets', 'security-headers.conf'), 'utf8');
  const mainConf = fs.readFileSync(path.join(NGINX_DIR, 'nginx.conf'), 'utf8');
  if (!/^[ \t]*set\s+\$csp_[A-Za-z0-9_]+\s+"/m.test(netConf)) {
    lines.push('shape: no CSP set fragments in deploy/nginx/fibemate.net.conf - refusing to report a pass');
    return finish(2);
  }
  if (!/^[ \t]*set\s+\$csp_[A-Za-z0-9_]+\s+"/m.test(headersConf)) {
    lines.push('shape: no CSP set fragments in deploy/nginx/snippets/security-headers.conf - refusing to report a pass');
    return finish(2);
  }
  if (!/^user\s+www-data;/m.test(mainConf)) {
    lines.push('shape: deploy/nginx/nginx.conf has no `user www-data;` line to adapt for the container');
    return finish(2);
  }

  const dockerVersion = spawnSync('docker', ['--version'], { encoding: 'utf8', timeout: 30000 });
  if (dockerVersion.error || dockerVersion.status !== 0) {
    lines.push('shape: docker is not available on this host (' + String(dockerVersion.error || dockerVersion.stderr || '').trim() + ')');
    return finish(2);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-nginx-config-'));
  try {
    const fixture = path.join(tmp, 'fixture');
    const good = path.join(fixture, 'good');
    const bad = path.join(fixture, 'bad');
    const certs = path.join(fixture, 'certs');
    fs.mkdirSync(path.join(good, 'sites-enabled'), { recursive: true });
    fs.mkdirSync(path.join(good, 'snippets'), { recursive: true });
    fs.mkdirSync(certs, { recursive: true });

    fs.writeFileSync(path.join(good, 'nginx.conf'), mainConf.replace(/^user\s+www-data;/m, 'user nginx;'), 'utf8');
    fs.copyFileSync(path.join(NGINX_DIR, 'fibemate.net.conf'), path.join(good, 'sites-enabled', 'fibemate.net.conf'));
    fs.copyFileSync(path.join(NGINX_DIR, 'fibemate.link.conf'), path.join(good, 'sites-enabled', 'fibemate.link.conf'));
    fs.copyFileSync(path.join(NGINX_DIR, 'snippets', 'security-headers.conf'), path.join(good, 'snippets', 'security-headers.conf'));
    fs.copyFileSync(path.join(NGINX_DIR, 'snippets', 'x-app-version.conf'), path.join(good, 'snippets', 'x-app-version.conf'));

    const cert = spawnSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=fibemate.net',
      '-keyout', path.join(certs, 'key.pem'), '-out', path.join(certs, 'cert.pem'),
    ], { encoding: 'utf8', timeout: 60000 });
    if (cert.error || cert.status !== 0) {
      lines.push('shape: openssl could not create the throwaway certificate: ' + String(cert.error || cert.stderr || '').trim());
      return finish(2);
    }

    // Negative control: rewrite the first CSP set fragment to 4200 bytes of A.
    copyDir(good, bad);
    const badTarget = path.join(bad, 'sites-enabled', 'fibemate.net.conf');
    const badBefore = fs.readFileSync(badTarget, 'utf8');
    if (!SET_LINE.test(badBefore)) {
      lines.push('shape: no `set $csp_*` line found for the negative control');
      return finish(2);
    }
    const badAfter = badBefore.replace(SET_LINE, (full, indent, name) => indent + 'set ' + name + ' "' + 'A'.repeat(OVER_BYTES) + '";');
    if (badAfter === badBefore) {
      lines.push('shape: negative-control rewrite changed nothing');
      return finish(2);
    }
    fs.writeFileSync(badTarget, badAfter, 'utf8');

    const containerScript = [
      'set -u',
      'setup() {',
      '  name="$1"',
      '  cp "/fixture/$name/nginx.conf" /etc/nginx/nginx.conf',
      '  rm -rf /etc/nginx/sites-enabled /etc/nginx/snippets',
      '  mkdir -p /etc/nginx/sites-enabled /etc/nginx/snippets /etc/nginx/modules-enabled',
      '  cp "/fixture/$name/sites-enabled/"* /etc/nginx/sites-enabled/',
      '  cp "/fixture/$name/snippets/"* /etc/nginx/snippets/',
      '  mkdir -p /etc/letsencrypt/live/fibemate.net /etc/letsencrypt/live/fibemate.link /etc/ssl/certs /etc/ssl/private',
      '  for host in fibemate.net fibemate.link; do',
      '    cp /fixture/certs/cert.pem "/etc/letsencrypt/live/$host/fullchain.pem"',
      '    cp /fixture/certs/key.pem "/etc/letsencrypt/live/$host/privkey.pem"',
      '    cp /fixture/certs/cert.pem "/etc/letsencrypt/live/$host/chain.pem"',
      '  done',
      '  cp /fixture/certs/cert.pem /etc/ssl/certs/ip-selfsigned.crt',
      '  cp /fixture/certs/key.pem /etc/ssl/private/ip-selfsigned.key',
      '}',
      'nginx -v 2>&1 | sed "s/^/VERSION=/"',
      'setup good',
      'if nginx -t > /tmp/good.log 2>&1; then echo GOOD=PASS; else echo GOOD=FAIL; fi',
      'cat /tmp/good.log',
      'setup bad',
      'if nginx -t > /tmp/bad.log 2>&1; then echo BAD=PASS; else echo BAD=FAIL; fi',
      'cat /tmp/bad.log',
    ].join('\n');

    const run = spawnSync(
      'docker',
      ['run', '--rm', '--entrypoint', 'sh', '-v', fixture + ':/fixture:ro', IMAGE, '-c', containerScript],
      { encoding: 'utf8', timeout: 300000, maxBuffer: 4 * 1024 * 1024 }
    );
    const out = String(run.stdout || '') + String(run.stderr || '');
    if (run.error || run.status === null) {
      lines.push('shape: docker run did not finish: ' + String(run.error || 'timeout').trim());
      return finish(2);
    }

    if (!out.includes('VERSION=nginx version: ' + NGINX_VERSION)) {
      lines.push('FAIL: container is not ' + NGINX_VERSION + ' (image ' + IMAGE + ')');
      lines.push(out.trim());
      return finish(1);
    }
    const goodPass = /^GOOD=PASS$/m.test(out) && /test is successful/.test(out);
    const badFail = /^BAD=FAIL$/m.test(out);
    const badTooLong = /too long parameter/.test(out);
    if (!goodPass) {
      lines.push('FAIL: nginx -t rejected the tracked config (positive control)');
      lines.push(out.trim());
      return finish(1);
    }
    if (!badFail || !badTooLong) {
      lines.push('FAIL: negative control (' + OVER_BYTES + ' B set fragment) did not fail with "too long parameter" (BAD=FAIL:' + badFail + ', too long:' + badTooLong + ')');
      lines.push(out.trim());
      return finish(1);
    }
    lines.push('nginx -t (' + IMAGE + ', fixture copy): tracked config passes');
    lines.push('negative control: one CSP set fragment padded to ' + OVER_BYTES + ' B fails with "too long parameter"');
    return finish(0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) process.exit(main());
module.exports = { main };
