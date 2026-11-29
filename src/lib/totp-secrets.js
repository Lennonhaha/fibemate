// SPDX-License-Identifier: GPL-3.0-only
/**
 * FIBEMATE 2FA secret storage — TOTP secrets at rest, recovery codes as keyed hashes.
 *
 * Why this file exists (#773, #772):
 *   `twoFASecret` used to be a base32 string in the users row. Anyone who could read
 *   the database (backup, replica, a SQL injection, a stolen disk) could mint valid
 *   TOTP codes forever. Recovery codes were 8 hex chars — 32 bits — and stored in
 *   plaintext, so the same reader could brute-force them offline.
 *
 * Shape:
 *   TOTP secret   enc.v1.<key-id>.<base64url(iv || tag || ciphertext)>
 *                 AES-256-GCM, AAD = user id, so a ciphertext moved to another user
 *                 does not decrypt.
 *   Recovery code rc.v1.<key-id>.<hex hmac>   HMAC-SHA256 over the normalised code.
 *                 The key never enters the database, so a stolen row cannot be
 *                 verified offline. The plaintext code is returned once, at
 *                 confirm-enable, and never stored.
 *
 * Key file (default /opt/fibemate/shared/secrets/totp-master.key):
 *   {"active":"2026-11","keys":{"2026-11":"<64 hex chars = 32 bytes>"}}
 *   - file mode must be exactly 0600; when the process runs as root the owner must be 0
 *   - several keys may be present at once: decryption picks by the id in the ciphertext,
 *     encryption always uses `active`. That is what makes rotation possible without a
 *     flag day (write the new key, make it active, old rows keep decrypting).
 *
 * Fail closed: a ciphertext we cannot decrypt is never treated as a plaintext secret.
 * Callers get `null`/`false`, and the route refuses the login instead of comparing a
 * code against the ciphertext (which would have "worked" for nobody and silently locked
 * the account out, or worse, matched if the ciphertext happened to look like base32).
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');

const KEY_ENV = 'FIBEMATE_TOTP_KEY_FILE';
const REQUIRE_ENV = 'FIBEMATE_REQUIRE_TOTP_KEY';
const DEFAULT_KEY_FILE = '/opt/fibemate/shared/secrets/totp-master.key';

const KEY_ID_RE = /^[A-Za-z0-9._-]{1,32}$/;
const ENC_PREFIX = 'enc.v1.';
const RC_PREFIX = 'rc.v1.';
const IV_BYTES = 12;
const TAG_BYTES = 16;

const RECOVERY_DOMAIN = 'fibemate-recovery-code:v1:';

let cache = null;

function isProduction() {
  return process.env.NODE_ENV === 'production' || process.env[REQUIRE_ENV] === '1';
}

function keyFilePath(explicit) {
  return explicit || process.env[KEY_ENV] || DEFAULT_KEY_FILE;
}

function parseKeyFile(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error(`key file is not valid JSON: ${e.message}`);
  }
  if (!doc || typeof doc !== 'object') throw new Error('key file must contain an object');
  if (typeof doc.active !== 'string' || !KEY_ID_RE.test(doc.active)) {
    throw new Error('key file "active" must be a key id ([A-Za-z0-9._-]{1,32})');
  }
  if (!doc.keys || typeof doc.keys !== 'object' || Array.isArray(doc.keys)) {
    throw new Error('key file "keys" must be an object of key-id -> 64 hex chars');
  }
  const keys = new Map();
  for (const [id, hex] of Object.entries(doc.keys)) {
    if (!KEY_ID_RE.test(id)) throw new Error(`invalid key id: ${JSON.stringify(id)}`);
    if (typeof hex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(hex)) {
      throw new Error(`key ${id} must be 64 hex characters (32 bytes)`);
    }
    keys.set(id, Buffer.from(hex, 'hex'));
  }
  if (!keys.has(doc.active)) throw new Error(`active key ${doc.active} is not in "keys"`);
  return { active: doc.active, keys };
}

/**
 * Pure permission policy, so the refusal can be tested on every platform.
 * `mode` is the permission bits only (stat.mode & 0o777).
 */
function checkKeyFilePermissions({ platform, mode, uid, isRoot, file }) {
  if (platform === 'win32') return;
  if (mode !== 0o600) {
    throw new Error(`${file} has mode ${mode.toString(8)}, expected 600 (chmod 600 ${file})`);
  }
  if (isRoot && uid !== 0) {
    throw new Error(`${file} is owned by uid ${uid}, expected root (0)`);
  }
}

function assertKeyFilePermissions(file) {
  const st = fs.statSync(file); // follows a symlink on purpose: the target is what is read
  if (!st.isFile()) throw new Error(`${file} is not a regular file`);
  checkKeyFilePermissions({
    platform: process.platform,
    mode: st.mode & 0o777,
    uid: st.uid,
    isRoot: typeof process.getuid === 'function' && process.getuid() === 0,
    file,
  });
}

/**
 * Load (and cache) the keyring.
 *
 * `allowEphemeral` is for tests and local development only. Production never gets an
 * ephemeral key: a restart would then make every existing secret undecryptable, which
 * is indistinguishable from data loss.
 */
function loadKeyring(opts = {}) {
  const file = keyFilePath(opts.file);
  if (cache && cache.file === file && !opts.force) return cache;

  if (!fs.existsSync(file)) {
    if (!opts.allowEphemeral && isProduction()) {
      throw new Error(
        `TOTP master key file is missing: ${file}. ` +
        `Create it with: install -d -m 700 $(dirname ${file}) && ` +
        `printf '{"active":"k1","keys":{"k1":"%s"}}' "$(openssl rand -hex 32)" > ${file} && chmod 600 ${file}`
      );
    }
    const id = 'ephemeral';
    cache = {
      file,
      active: id,
      keys: new Map([[id, crypto.randomBytes(32)]]),
      ephemeral: true,
    };
    console.warn(
      '[2FA] WARN: TOTP master key file is absent; using an ephemeral in-memory key. ' +
      'Secrets written now cannot be read after a restart. Set ' + KEY_ENV + ' to a 0600 file.'
    );
    return cache;
  }

  assertKeyFilePermissions(file);
  const parsed = parseKeyFile(fs.readFileSync(file, 'utf8'));
  cache = { file, active: parsed.active, keys: parsed.keys, ephemeral: false };
  return cache;
}

function resetKeyringCache() {
  cache = null;
}

function activeKey() {
  const ring = loadKeyring();
  return { ring, id: ring.active, key: ring.keys.get(ring.active) };
}

function encryptSecret(plaintext, userId) {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new TypeError('plaintext TOTP secret must be a non-empty string');
  }
  const { id, key } = activeKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(userId), 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ENC_PREFIX + id + '.' + Buffer.concat([iv, tag, ct]).toString('base64url');
}

function parseCiphertext(stored) {
  if (typeof stored !== 'string' || !stored.startsWith(ENC_PREFIX)) return null;
  const rest = stored.slice(ENC_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0) throw new Error('malformed ciphertext: missing key id');
  const keyId = rest.slice(0, dot);
  if (!KEY_ID_RE.test(keyId)) throw new Error('malformed ciphertext: invalid key id');
  const raw = Buffer.from(rest.slice(dot + 1), 'base64url');
  if (raw.length < IV_BYTES + TAG_BYTES + 1) throw new Error('malformed ciphertext: too short');
  return {
    keyId,
    iv: raw.subarray(0, IV_BYTES),
    tag: raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES),
    ct: raw.subarray(IV_BYTES + TAG_BYTES),
  };
}

function decryptSecret(stored, userId) {
  const parsed = parseCiphertext(stored);
  if (!parsed) throw new Error('not an encrypted TOTP secret');
  const ring = loadKeyring();
  const key = ring.keys.get(parsed.keyId);
  if (!key) throw new Error(`no key material for key id ${parsed.keyId}`);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, parsed.iv);
  decipher.setAAD(Buffer.from(String(userId), 'utf8'));
  decipher.setAuthTag(parsed.tag);
  // Auth failure throws; do not catch and fall back to ciphertext.
  return Buffer.concat([decipher.update(parsed.ct), decipher.final()]).toString('utf8');
}

function isEncryptedSecret(stored) {
  return typeof stored === 'string' && stored.startsWith(ENC_PREFIX);
}

/**
 * Return the plaintext secret, or null when it cannot be read.
 *
 * Legacy rows (plaintext base32) are returned as-is *and* flagged so the caller can
 * re-encrypt after a successful verification. Callers must treat `null` as "refuse".
 */
function readSecret(stored, userId) {
  if (!stored) return null;
  if (!isEncryptedSecret(stored)) {
    return { secret: stored, encrypted: false };
  }
  try {
    return { secret: decryptSecret(stored, userId), encrypted: true };
  } catch (e) {
    return { secret: null, encrypted: true, error: e };
  }
}

// ── Recovery codes ──

function base32Encode(buffer) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, value = 0, out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

function normalizeRecoveryCode(code) {
  return String(code == null ? '' : code).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * 8 random bytes = 64 bits, base32 = 13 chars, printed as XXXXX-XXXXX-XXX.
 * The old format was 4 bytes (32 bits), which is brute-forceable offline.
 */
function generateRecoveryCodes(count = 10) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    const raw = base32Encode(crypto.randomBytes(8)); // 13 chars
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5, 10)}-${raw.slice(10, 13)}`);
  }
  return codes;
}

function recoveryMac(key, normalized) {
  return crypto.createHmac('sha256', key).update(RECOVERY_DOMAIN + normalized).digest('hex');
}

function hashRecoveryCode(code) {
  const ring = loadKeyring();
  const key = ring.keys.get(ring.active);
  const normalized = normalizeRecoveryCode(code);
  if (!normalized) throw new TypeError('recovery code must contain at least one alphanumeric character');
  return RC_PREFIX + ring.active + '.' + recoveryMac(key, normalized);
}

function isHashedRecoveryCode(entry) {
  return typeof entry === 'string' && entry.startsWith(RC_PREFIX);
}

/**
 * Constant-time scan over every stored entry (no early return).
 * Returns { ok, index, legacy } where `legacy` means that entry is still plaintext
 * and should be replaced with hashRecoveryCode(code) after the login succeeds.
 */
function verifyRecoveryCode(code, stored) {
  const normalized = normalizeRecoveryCode(code);
  if (!normalized) return { ok: false, index: -1, legacy: false };
  const list = Array.isArray(stored) ? stored : [];
  const ring = loadKeyring();
  let matchIdx = -1;
  let legacy = false;

  for (let i = 0; i < list.length; i++) {
    const entry = String(list[i]);
    if (isHashedRecoveryCode(entry)) {
      const rest = entry.slice(RC_PREFIX.length);
      const dot = rest.indexOf('.');
      if (dot <= 0) continue;
      const keyId = rest.slice(0, dot);
      const macHex = rest.slice(dot + 1);
      const key = ring.keys.get(keyId);
      if (!key) continue;
      const expected = Buffer.from(recoveryMac(key, normalized), 'hex');
      const actual = Buffer.from(macHex, 'hex');
      if (actual.length === expected.length && crypto.timingSafeEqual(actual, expected)) {
        matchIdx = i;
        legacy = false;
      }
    } else {
      const candidate = normalizeRecoveryCode(entry);
      if (candidate.length !== normalized.length) continue;
      const a = Buffer.from(candidate, 'utf8');
      const b = Buffer.from(normalized, 'utf8');
      if (crypto.timingSafeEqual(a, b)) {
        matchIdx = i;
        legacy = true;
      }
    }
  }

  if (matchIdx < 0) return { ok: false, index: -1, legacy: false };
  return { ok: true, index: matchIdx, legacy };
}

/**
 * Startup gate: a production process must not serve 2FA with a missing or
 * world-readable key. Throws with a message the operator can act on.
 */
function assertKeyringReady() {
  const ring = loadKeyring({ allowEphemeral: false });
  if (ring.ephemeral && isProduction()) {
    throw new Error('refusing to start: TOTP master key is ephemeral in production');
  }
  return ring;
}

module.exports = {
  KEY_ENV,
  DEFAULT_KEY_FILE,
  loadKeyring,
  resetKeyringCache,
  checkKeyFilePermissions,
  assertKeyringReady,
  encryptSecret,
  decryptSecret,
  isEncryptedSecret,
  readSecret,
  generateRecoveryCodes,
  hashRecoveryCode,
  isHashedRecoveryCode,
  verifyRecoveryCode,
  normalizeRecoveryCode,
  parseKeyFile,
};
