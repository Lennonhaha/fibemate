#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * test/test-all.js — npm test 聚合入口（本地快速全量）
 *
 * 覆盖:
 *   1. Keccak / SHA-3 SHAKE 向量   (test/test-keccak.js)
 *   2. FIPS 140-3 完整性 + KAT 基线 (test/test-fibemate.js, 含 INTEGRITY-MANIFEST 比对)
 *   3. 密码冒烟                     (test/smoke-crypto.js)
 *   4. ML-KEM roundtrip CI          (scripts/ci-mlkem-kat.cjs)
 *   5. Backend load smoke           (test/smoke-backend.js, TDZ/init guard)
 *
 * 任一失败 → 非零退出码。
 */
'use strict';

const { spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');
const suites = [
  ['Keccak/SHA-3', ['node', 'test/test-keccak.js']],
  ['FIPS 140-3 integrity + full harness', ['node', 'test/test-fibemate.js']],
  ['Crypto smoke', ['node', 'test/smoke-crypto.js']],
  ['ML-KEM roundtrip CI', ['node', 'scripts/ci-mlkem-kat.cjs']],
  ['TOTP (RFC 6238)', ['node', '--test', 'test/totp.test.js']],
  ['2FA secrets at rest (#772/#773)', ['node', '--test', 'test/totp-secrets.test.js']],
  ['2FA migration script', ['node', '--test', 'test/totp-migration.test.js']],
  ['2FA integration', ['node', '--test', 'test/2fa-integration.test.js']],
  ['2FA device identity (#707)', ['node', '--test', 'test/2fa-device-id.test.js']],
  ['2FA dialogs mount and wire (www DOM)', ['node', 'scripts/test-2fa-dom.cjs']],
  ['2FA login ticket (web)', ['node', 'scripts/test-2fa-login-flow.cjs']],
  ['Key exchange peer resolution', ['node', '--test', 'test/key-exchange-recipient.test.js']],
  ['Account lockout', ['node', 'test/lockout.test.js']],
  ['Backend load smoke (TDZ/init)', ['node', 'test/smoke-backend.js']],
  ['Offline replay predicate (readBy *)', ['node', '--test', 'test/offline-replay.test.js']],
  ['Conversation unread badge is device-scoped', ['node', '--test', 'test/unread-count.test.js']],
  ['DB readBy write path (negative control)', ['node', '--test', 'test/db-readby.test.js']],
  ['ReadBy device epoch (late devices do not block isRead)', ['node', '--test', 'test/readby-device-epoch.test.js']],
  ['Device identity (UUID + ownership + stale)', ['node', '--test', 'test/device-id.test.js']],
  ['Device login binding end-to-end', ['node', '--test', 'test/device-login.test.js']],
  ['WS read_receipt end-to-end (disk + replay)', ['node', '--test', 'test/ws-read-receipt.test.js']],
  ['Account test-user rule + security-log req wiring', ['node', '--test', 'test/test-user-rule.test.js']],
  ['Client IP source (realClientKey)', ['node', '--test', 'test/client-ip.test.js']],
  ['ML-KEM 500 error redaction (F-05)', ['node', '--test', 'test/http-errors.test.js']],
  ['CORS origin allowlist + batch token guard', ['node', 'test/cors-origin.test.js']],
  ['Legacy unmounted community assets absent (F-08)', ['node', '--test', 'test/legacy-community-assets.test.js']],
  ['ML-KEM-768 oracle interop', ['node', '--test', 'test/ml-kem-768-oracle-interop.test.js']],
  ['ML-KEM-768 WASM artifact (FIPS 203 vs noble)', ['node', '--test', 'test/mlkem-wasm-fips.test.cjs']],
  ['Regression guards', ['node', '--test', 'test/regression-guards.test.js']],
  ['Delivery gate: expected-bytes source (git vs build manifest)', ['node', '--test', 'test/expected-source.test.js']],
  ['Build manifest records symlinks (#602)', ['node', 'scripts/test-build-manifest-symlinks.cjs']],
  ['JWT secret guard (#527)', ['node', 'test/jwt-secret-guard.test.js']],
  ['ML-DSA verify constant-time', ['node', 'packages/fml-dsa/test/verify-constant-time.test.js']],
  ['ML-DSA sk encoding contract', ['node', 'packages/fml-dsa/test/sk-encoding.test.js']],
  ['ML-DSA ACVP full matrix (public API)', ['node', 'packages/fml-dsa/test/acvp-public-api.test.js']],
  ['CI cancellation classifier (#964)', ['node', '--test', 'test/ci-cancel-classifier.test.cjs']],
  ['Backup prune guard (prod dir + count-only)', ['node', '--test', 'test/backup-db-guard.test.cjs']],
  ['OPK state consistency (SQLite authoritative)', ['node', '--test', 'test/opk-consistency.test.js']],
];

let failed = 0;
for (const [name, cmd] of suites) {
  process.stdout.write(`\n━━━ ${name} ━━━\n`);
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd: root, stdio: 'inherit', encoding: 'utf8' });
  const ok = r.status === 0;
  process.stdout.write(ok ? `✅ ${name}: PASS\n` : `❌ ${name}: FAIL (exit ${r.status})\n`);
  if (!ok) failed++;
}

process.stdout.write(`\n${failed === 0 ? '🎉 ALL SUITES PASS' : `💥 ${failed} suite(s) FAILED`}\n`);
process.exit(failed === 0 ? 0 : 1);
