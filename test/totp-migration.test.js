// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const secrets = require('../src/lib/totp-secrets');

const ROOT = path.join(__dirname, '..');

function keyFile(dir) {
  const file = path.join(dir, 'totp-master.key');
  const doc = { active: 'k1', keys: { k1: crypto.randomBytes(32).toString('hex') } };
  fs.writeFileSync(file, JSON.stringify(doc), 'utf8');
  if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
  return file;
}

test('migration: plaintext secret and recovery codes become ciphertext and HMACs', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fibemate-migrate-'));
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  const key = keyFile(dir);

  process.env.FIBEMATE_TOTP_KEY_FILE = key;
  process.env.FIBEMATE_DATA_DIR = dataDir;
  secrets.resetKeyringCache();
  let dbHandle = null;
  let reopenedHandle = null;
  t.after(() => {
    try { if (dbHandle) dbHandle.close(); } catch { /* already closed */ }
    try { if (reopenedHandle) reopenedHandle.close(); } catch { /* already closed */ }
    secrets.resetKeyringCache();
    delete process.env.FIBEMATE_TOTP_KEY_FILE;
    delete process.env.FIBEMATE_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const SqliteDB = require('../src/db-sqlite');
  const db = new SqliteDB(path.join(dataDir, 'fibemate.db'));
  dbHandle = db;
  const plainSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  const legacyCodes = ['A1B2C3D4', 'DEADBEEF'];
  db.createUser({
    id: 'user-1',
    username: 'alice',
    twoFAEnabled: true,
    twoFASecret: plainSecret,
    twoFARecoveryCodes: [...legacyCodes],
  });

  const run = (extra) => spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'migrate-2fa-secrets.cjs'), '--data-dir', dataDir, ...extra],
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env } }
  );

  const dry = run([]);
  assert.strictEqual(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /secrets: plain=1 encrypted=0/);
  assert.match(dry.stdout, /dry run/);

  const applied = run(['--apply']);
  assert.strictEqual(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /updated 1 user/);
  assert.match(applied.stdout, /no plaintext 2FA material remains/);

  const reopened = new SqliteDB(path.join(dataDir, 'fibemate.db'));
  reopenedHandle = reopened;
  const after = reopened.getUserById('user-1');
  assert.ok(secrets.isEncryptedSecret(after.twoFASecret), 'secret is encrypted');
  assert.strictEqual(secrets.decryptSecret(after.twoFASecret, 'user-1'), plainSecret);
  for (const c of after.twoFARecoveryCodes) assert.ok(secrets.isHashedRecoveryCode(c));
  assert.strictEqual(secrets.verifyRecoveryCode('deadbeef', after.twoFARecoveryCodes).index, 1);

  const again = run(['--apply']);
  assert.strictEqual(again.status, 0, again.stderr);
  assert.match(again.stdout, /nothing to do/);
});

test('migration: refuses to run when the key file is missing', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fibemate-migrate-nokey-'));
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);

  process.env.FIBEMATE_TOTP_KEY_FILE = path.join(dir, 'absent.key');
  process.env.FIBEMATE_DATA_DIR = dataDir;
  process.env.FIBEMATE_REQUIRE_TOTP_KEY = '1';
  secrets.resetKeyringCache();
  t.after(() => {
    secrets.resetKeyringCache();
    delete process.env.FIBEMATE_TOTP_KEY_FILE;
    delete process.env.FIBEMATE_DATA_DIR;
    delete process.env.FIBEMATE_REQUIRE_TOTP_KEY;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const r = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'migrate-2fa-secrets.cjs'), '--data-dir', dataDir, '--apply'],
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env } }
  );
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /master key file is missing/);
});
