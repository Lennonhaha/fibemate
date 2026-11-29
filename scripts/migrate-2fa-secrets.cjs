#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * Migrate 2FA material written before #772/#773.
 *
 *   node scripts/migrate-2fa-secrets.cjs                 # dry run, writes nothing
 *   node scripts/migrate-2fa-secrets.cjs --apply         # encrypt + hash
 *   node scripts/migrate-2fa-secrets.cjs --data-dir /opt/fibemate/shared/data --apply
 *
 * What it changes, per user:
 *   twoFASecret        plaintext base32  ->  enc.v1.<key-id>.<...>   (AES-256-GCM, AAD=user id)
 *   twoFARecoveryCodes plaintext strings ->  rc.v1.<key-id>.<hmac>   (HMAC-SHA256)
 *
 * Hard requirements (they are the reason this is a script and not a one-liner):
 *   1. The key file must already exist, be mode 0600, owned by root when this runs as
 *      root. The process asserts the same thing at boot; a bad key is a refusal, not a
 *      warning. See src/lib/totp-secrets.js.
 *   2. Ciphertexts carry the key id, so rotation is: add the new key, set it active,
 *      run normally. Old rows keep decrypting; this script re-encrypts lazily, not in a
 *      flag day. Re-running is safe: encrypted rows and hashed codes are left alone.
 *   3. The key path (/opt/fibemate/shared/secrets) is excluded from backups
 *      (scripts/backup-exclude.txt) and asserted by scripts/deploy-release.sh. A backup
 *      that contains both the database and the key defeats the encryption.
 *
 * Exit codes: 0 ok (including nothing to do), 1 refusal precondition, 2 usage/DB error.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const secrets = require('../src/lib/totp-secrets');

function usage() {
  process.stdout.write(
    'usage: node scripts/migrate-2fa-secrets.cjs [--apply] [--data-dir <dir>]\n' +
    '  --apply           write changes (default: dry run)\n' +
    '  --data-dir <dir>  directory holding fibemate.db (default: FIBEMATE_DATA_DIR or ./data)\n'
  );
}

function die(code, message) {
  console.error(`[migrate-2fa] REFUSED: ${message}`);
  process.exit(code);
}

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  usage();
  process.exit(0);
}

let apply = false;
let dataDir = process.env.FIBEMATE_DATA_DIR
  ? path.resolve(process.env.FIBEMATE_DATA_DIR)
  : path.join(__dirname, '..', 'data');

for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--apply') {
    apply = true;
  } else if (a === '--data-dir') {
    const v = argv[++i];
    if (!v) die(2, '--data-dir needs a value');
    dataDir = path.resolve(v);
  } else {
    die(2, `unknown argument: ${a}`);
  }
}

// 1. Key gate first: never read or rewrite the database without a usable key.
let ring;
try {
  ring = secrets.assertKeyringReady();
} catch (e) {
  die(1, e.message);
}
if (ring.ephemeral) {
  die(1, 'the keyring is ephemeral; refusing to write rows that would not survive a restart');
}
console.log(`[migrate-2fa] key file: ${ring.file} (active key id: ${ring.active})`);

const dbPath = path.join(dataDir, 'fibemate.db');
if (!fs.existsSync(dbPath)) die(2, `database not found: ${dbPath}`);

// SqliteDB resolves the data directory from the environment; honour --data-dir here so
// the script and the server read the same file.
process.env.FIBEMATE_DATA_DIR = dataDir;
const SqliteDB = require('../src/db-sqlite');
const db = new SqliteDB(dbPath);

const users = Object.values(db.data.users || {});
if (users.length === 0) die(2, `no users in ${dbPath}`);

const counts = {
  users: users.length,
  secretsPlain: 0,
  secretsEncrypted: 0,
  codesPlain: 0,
  codesHashed: 0,
};

for (const u of users) {
  const s = u.twoFASecret;
  if (s) {
    if (secrets.isEncryptedSecret(s)) counts.secretsEncrypted++;
    else counts.secretsPlain++;
  }
  const codes = Array.isArray(u.twoFARecoveryCodes) ? u.twoFARecoveryCodes : [];
  for (const c of codes) {
    if (secrets.isHashedRecoveryCode(c)) counts.codesHashed++;
    else counts.codesPlain++;
  }
}

console.log(
  `[migrate-2fa] users=${counts.users} ` +
  `secrets: plain=${counts.secretsPlain} encrypted=${counts.secretsEncrypted} | ` +
  `recovery codes: plain=${counts.codesPlain} hashed=${counts.codesHashed}`
);

const todo = counts.secretsPlain > 0 || counts.codesPlain > 0;
if (!todo) {
  console.log('[migrate-2fa] nothing to do');
  process.exit(0);
}
if (!apply) {
  console.log('[migrate-2fa] dry run; re-run with --apply to write');
  process.exit(0);
}

let changed = 0;
for (const u of users) {
  const updates = {};
  if (u.twoFASecret && !secrets.isEncryptedSecret(u.twoFASecret)) {
    updates.twoFASecret = secrets.encryptSecret(u.twoFASecret, u.id);
  }
  const codes = Array.isArray(u.twoFARecoveryCodes) ? u.twoFARecoveryCodes : [];
  if (codes.some((c) => !secrets.isHashedRecoveryCode(c))) {
    updates.twoFARecoveryCodes = codes.map((c) =>
      secrets.isHashedRecoveryCode(c) ? c : secrets.hashRecoveryCode(c)
    );
  }
  if (Object.keys(updates).length === 0) continue;
  db.updateUser(u.id, updates);
  changed++;
}

// Re-read from disk, not from the in-memory cache: the point is to prove the write.
const after = new SqliteDB(dbPath);
const remaining = Object.values(after.data.users || {}).filter((u) => {
  if (u.twoFASecret && !secrets.isEncryptedSecret(u.twoFASecret)) return true;
  return (u.twoFARecoveryCodes || []).some((c) => !secrets.isHashedRecoveryCode(c));
});

console.log(`[migrate-2fa] updated ${changed} user(s)`);
if (remaining.length !== 0) {
  console.error(`[migrate-2fa] FAILED: ${remaining.length} user(s) still hold plaintext material`);
  process.exit(1);
}
console.log('[migrate-2fa] OK: no plaintext 2FA material remains');
