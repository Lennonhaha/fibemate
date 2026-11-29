// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const secrets = require('../src/lib/totp-secrets');

function writeKeyFile(dir, doc, mode = 0o600) {
  const file = path.join(dir, 'totp-master.key');
  fs.writeFileSync(file, JSON.stringify(doc), 'utf8');
  if (process.platform !== 'win32') fs.chmodSync(file, mode);
  return file;
}

function keyDoc(active, ids) {
  const keys = {};
  for (const id of ids) keys[id] = crypto.randomBytes(32).toString('hex');
  return { active, keys };
}

function freshKeyring(t, doc, mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fibemate-totp-'));
  const file = writeKeyFile(dir, doc, mode);
  process.env[secrets.KEY_ENV] = file;
  secrets.resetKeyringCache();
  t.after(() => {
    secrets.resetKeyringCache();
    delete process.env[secrets.KEY_ENV];
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return file;
}

test('key file: active must exist and keys must be 32 bytes', () => {
  assert.throws(() => secrets.parseKeyFile(JSON.stringify({ active: 'a', keys: {} })), /active key/);
  assert.throws(
    () => secrets.parseKeyFile(JSON.stringify({ active: 'a', keys: { a: 'abcd' } })),
    /64 hex/
  );
  const ok = secrets.parseKeyFile(JSON.stringify(keyDoc('a', ['a'])));
  assert.strictEqual(ok.active, 'a');
  assert.strictEqual(ok.keys.get('a').length, 32);
});

test('secret: round-trips only for the same user id (AAD)', (t) => {
  freshKeyring(t, keyDoc('k1', ['k1']));
  const plain = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  const stored = secrets.encryptSecret(plain, 'user-1');

  assert.match(stored, /^enc\.v1\.k1\./);
  assert.strictEqual(secrets.decryptSecret(stored, 'user-1'), plain);
  assert.notStrictEqual(stored, plain);
  assert.throws(() => secrets.decryptSecret(stored, 'user-2'), /unable to authenticate|bad decrypt/i);
});

test('secret: a tampered ciphertext fails closed instead of returning garbage', (t) => {
  freshKeyring(t, keyDoc('k1', ['k1']));
  const stored = secrets.encryptSecret('JBSWY3DPEHPK3PXP', 'user-1');
  // Flip a byte of the payload, not a base64url character: changing the final
  // character can leave the decoded bytes untouched when it only carries padding bits.
  const dot = stored.lastIndexOf('.');
  const raw = Buffer.from(stored.slice(dot + 1), 'base64url');
  raw[raw.length - 1] ^= 0x01;
  const tampered = stored.slice(0, dot + 1) + raw.toString('base64url');
  assert.throws(() => secrets.decryptSecret(tampered, 'user-1'));
  const read = secrets.readSecret(tampered, 'user-1');
  assert.strictEqual(read.secret, null);
  assert.strictEqual(read.encrypted, true);
});

test('secret: rotation reads old key ids while writing with the active one', (t) => {
  const doc = keyDoc('k2', ['k1', 'k2']);
  freshKeyring(t, doc);

  const oldKey = Buffer.from(doc.keys.k1, 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', oldKey, iv);
  cipher.setAAD(Buffer.from('user-1', 'utf8'));
  const ct = Buffer.concat([cipher.update('OLDSECRET', 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const oldRow = 'enc.v1.k1.' + Buffer.concat([iv, tag, ct]).toString('base64url');

  assert.strictEqual(secrets.decryptSecret(oldRow, 'user-1'), 'OLDSECRET');
  const fresh = secrets.encryptSecret('NEWSECRET', 'user-1');
  assert.match(fresh, /^enc\.v1\.k2\./);
});

test('key file: 0644 is refused, 0600 is accepted', { skip: process.platform === 'win32' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fibemate-totp-mode-'));
  const file = writeKeyFile(dir, keyDoc('k1', ['k1']), 0o644);
  process.env[secrets.KEY_ENV] = file;
  secrets.resetKeyringCache();
  t.after(() => {
    secrets.resetKeyringCache();
    delete process.env[secrets.KEY_ENV];
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.throws(() => secrets.loadKeyring(), /mode 644, expected 600/);
  fs.chmodSync(file, 0o600);
  secrets.resetKeyringCache();
  assert.strictEqual(secrets.loadKeyring().active, 'k1');
});

test('recovery codes: 64 bits, 10 distinct, hashed at rest, verified by HMAC', (t) => {
  freshKeyring(t, keyDoc('k1', ['k1']));

  const codes = secrets.generateRecoveryCodes(10);
  assert.strictEqual(codes.length, 10);
  assert.strictEqual(new Set(codes).size, 10);
  for (const c of codes) {
    assert.match(c, /^[A-Z2-7]{5}-[A-Z2-7]{5}-[A-Z2-7]{3}$/);
    assert.strictEqual(secrets.normalizeRecoveryCode(c).length, 13);
  }

  const stored = codes.map((c) => secrets.hashRecoveryCode(c));
  for (const s of stored) assert.match(s, /^rc\.v1\.k1\.[0-9a-f]{64}$/);
  for (const c of codes) assert.ok(!stored.includes(c), 'plaintext code must not be stored');

  const hit = secrets.verifyRecoveryCode(codes[3].toLowerCase(), stored);
  assert.deepStrictEqual({ ok: hit.ok, index: hit.index, legacy: hit.legacy }, { ok: true, index: 3, legacy: false });

  assert.strictEqual(secrets.verifyRecoveryCode('AAAAA-AAAAA-AAA', stored).ok, false);
});

test('recovery codes: legacy plaintext still verifies and is flagged for migration', (t) => {
  freshKeyring(t, keyDoc('k1', ['k1']));
  const legacy = ['A1B2C3D4', 'DEADBEEF'];
  const hit = secrets.verifyRecoveryCode('deadbeef', legacy);
  assert.strictEqual(hit.ok, true);
  assert.strictEqual(hit.index, 1);
  assert.strictEqual(hit.legacy, true);

  const missing = secrets.verifyRecoveryCode('00000000', legacy);
  assert.strictEqual(missing.ok, false);
});

test('key file permission policy: 0600 and root, refusals are testable on any OS', () => {
  const ok = { platform: 'linux', mode: 0o600, uid: 0, isRoot: true, file: '/k' };
  assert.doesNotThrow(() => secrets.checkKeyFilePermissions(ok));

  // 0644 lets every local user read the key; 0640 lets the group read it.
  for (const mode of [0o644, 0o640, 0o400, 0o660]) {
    assert.throws(
      () => secrets.checkKeyFilePermissions({ ...ok, mode }),
      /expected 600/,
      `mode ${mode.toString(8)} must be refused`
    );
  }

  // Running as root but the file belongs to someone else means the wrong owner can
  // rewrite it, which is enough to control every TOTP secret.
  assert.throws(
    () => secrets.checkKeyFilePermissions({ ...ok, uid: 1000 }),
    /owned by uid 1000, expected root/
  );

  // A non-root process cannot chown, so ownership is not its policy to enforce.
  assert.doesNotThrow(() => secrets.checkKeyFilePermissions({ ...ok, uid: 1000, isRoot: false }));

  // Windows has no POSIX bits; the real check there is the ACL, which this code cannot read.
  assert.doesNotThrow(() => secrets.checkKeyFilePermissions({ ...ok, platform: 'win32', mode: 0o666 }));
});
