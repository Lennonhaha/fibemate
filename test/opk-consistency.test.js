#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
/**
 * test/opk-consistency.test.js — PR-A OPK state consistency (three-test contract)
 *
 * Shape checks run before any count is asserted. Negative controls either break
 * the one_time_prekeys table or poison the in-memory mirror; the flip restores
 * the table and requires the same operation to go green.
 *
 * Run: node --test test/opk-consistency.test.js
 */
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const PASSWORD = 'correct horse battery';
const BROKEN_TABLE = 'one_time_prekeys_fault';
const REQUIRED_COLUMNS = ['id', 'userId', 'keyId', 'publicKey', 'status', 'used_by', 'used_at', 'created_at'];

let base = '';
let dataDir = '';
let seq = 0;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return true;
    } catch (_) { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function call(method, route, { token, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(base + route, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { json = null; }
  return { status: res.status, json, text };
}

async function register(prefix) {
  seq += 1;
  const username = `${prefix}_${Date.now().toString(36)}_${seq}`;
  const res = await call('POST', '/api/auth/register', {
    body: { username, password: PASSWORD, publicKey: `pk-${username}` },
  });
  assert.equal(res.status, 201, res.text);
  assert.equal(typeof res.json?.userId, 'string', 'register shape: userId');
  assert.equal(typeof res.json?.token, 'string', 'register shape: token');
  return { username, userId: res.json.userId, token: res.json.token };
}

function openSqlite() {
  const db = new Database(path.join(dataDir, 'fibemate.db'));
  db.pragma('busy_timeout = 5000');
  return db;
}

function assertOpkTableShape() {
  const db = openSqlite();
  try {
    const cols = db.prepare('PRAGMA table_info(one_time_prekeys)').all().map((c) => c.name);
    assert.ok(cols.length > 0, 'shape: one_time_prekeys table must exist');
    for (const name of REQUIRED_COLUMNS) {
      assert.ok(cols.includes(name), `shape: one_time_prekeys.${name} missing`);
    }
  } finally {
    db.close();
  }
}

function readOpkRow(userId, keyId) {
  const db = openSqlite();
  try {
    return db.prepare(`
      SELECT id, userId, keyId, publicKey, status, used_by, used_at, created_at
      FROM one_time_prekeys WHERE id = ?
    `).get(`${userId}_${keyId}`);
  } finally {
    db.close();
  }
}

function breakOpkTable() {
  const db = openSqlite();
  try {
    db.exec(`ALTER TABLE one_time_prekeys RENAME TO ${BROKEN_TABLE}`);
  } finally {
    db.close();
  }
}

function restoreOpkTable() {
  const db = openSqlite();
  try {
    const broken = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(BROKEN_TABLE);
    const current = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='one_time_prekeys'").get();
    if (broken && !current) {
      db.exec(`ALTER TABLE ${BROKEN_TABLE} RENAME TO one_time_prekeys`);
    }
  } finally {
    db.close();
  }
}

async function uploadKey(token, keyId, publicKey = 'ab'.repeat(40)) {
  return call('POST', '/api/keys/opk/upload', {
    token,
    body: { oneTimePreKeys: [{ keyId, publicKey }] },
  });
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fibemate-opk-'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  process.env.PORT = String(port);
  process.env.FIBEMATE_DATA_DIR = dataDir;
  process.env.FIBEMATE_EXPERIMENTAL = '0';
  process.env.JWT_SECRET = 'opk-consistency-secret-0123456789abcdef0123456789';
  process.env.NODE_ENV = 'test';
  require('../src/index.js');
  const up = await waitForServer(`${base}/health`);
  if (!up) throw new Error('server did not become ready');
  const health = await call('GET', '/health');
  assert.equal(health.status, 200, health.text);
  assert.ok(health.json && health.json.mlkem, 'shape: /health must expose mlkem');
});

after(() => {
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* open WAL handle */ }
  setTimeout(() => process.exit(0), 300);
});

test('shape: server health and one_time_prekeys schema are present', async () => {
  assertOpkTableShape();
  const health = await call('GET', '/health');
  assert.equal(health.status, 200, health.text);
  assert.ok(health.json && health.json.mlkem, 'shape: /health JSON');
});

test('upload and consume: SQLite is authoritative and each key is one-time', async () => {
  assertOpkTableShape();
  const owner = await register('opk_owner');
  const consumer = await register('opk_consumer');

  const before = await call('GET', '/api/keys/opk/count', { token: owner.token });
  assert.equal(before.status, 200, before.text);
  assert.equal(before.json.available, 0);
  assert.equal(before.json.needsRefill, true);

  const pub = 'ab'.repeat(40);
  const uploaded = await uploadKey(owner.token, 'k_0001', pub);
  assert.equal(uploaded.status, 200, uploaded.text);
  assert.equal(uploaded.json.success, true);
  assert.equal(uploaded.json.uploaded, 1);
  assert.equal(uploaded.json.available, 1);
  let row = readOpkRow(owner.userId, 'k_0001');
  assert.equal(row.status, 'available');

  const counted = await call('GET', '/api/keys/opk/count', { token: owner.token });
  assert.equal(counted.json.available, 1);

  const consumed = await call('POST', '/api/keys/opk/consume', {
    token: consumer.token,
    body: { peerUserId: owner.userId },
  });
  assert.equal(consumed.status, 200, consumed.text);
  assert.equal(consumed.json.available, true);
  assert.equal(consumed.json.keyId, 'k_0001');
  assert.equal(consumed.json.publicKey, pub);
  assert.equal(consumed.json.remaining, 0);
  row = readOpkRow(owner.userId, 'k_0001');
  assert.equal(row.status, 'used');
  assert.equal(row.used_by, consumer.userId);

  const empty = await call('POST', '/api/keys/opk/consume', {
    token: consumer.token,
    body: { peerUserId: owner.userId },
  });
  assert.equal(empty.status, 200, empty.text);
  assert.equal(empty.json.available, false);
  assert.equal(empty.json.reason, 'pool_empty');
});

test('duplicate keyId uploads do not duplicate cache entries or reissue a key', async () => {
  assertOpkTableShape();
  const OPK = require('../src/opk-server');
  const owner = await register('opk_dup');
  const consumer = await register('opk_dup_consumer');
  const pub = 'cd'.repeat(40);

  const first = await uploadKey(owner.token, 'dup_0001', pub);
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.uploaded, 1);
  assert.equal(first.json.available, 1);

  const second = await uploadKey(owner.token, 'dup_0001', pub);
  assert.equal(second.status, 200, second.text);
  assert.equal(second.json.success, true);
  assert.equal(second.json.uploaded, 0);
  assert.equal(second.json.available, 1);

  const cached = (OPK.opkCache[owner.userId] || []).filter((k) => k.status === 'available');
  assert.equal(cached.length, 1, 'cache must mirror the single persisted row');

  const consume1 = await call('POST', '/api/keys/opk/consume', {
    token: consumer.token,
    body: { peerUserId: owner.userId },
  });
  assert.equal(consume1.status, 200, consume1.text);
  assert.equal(consume1.json.available, true);
  assert.equal(consume1.json.keyId, 'dup_0001');

  const consume2 = await call('POST', '/api/keys/opk/consume', {
    token: consumer.token,
    body: { peerUserId: owner.userId },
  });
  assert.equal(consume2.json.available, false);
  assert.equal(consume2.json.reason, 'pool_empty');

  const sameBatch = await call('POST', '/api/keys/opk/upload', {
    token: owner.token,
    body: {
      oneTimePreKeys: [
        { keyId: 'dup_batch', publicKey: pub },
        { keyId: 'dup_batch', publicKey: pub },
      ],
    },
  });
  assert.equal(sameBatch.status, 400, sameBatch.text);
  assert.equal(sameBatch.json.code, 'E_OPK_DUPLICATE_KEY_ID');
  assert.equal(readOpkRow(owner.userId, 'dup_batch'), undefined);
});

test('a phantom in-memory cache entry cannot be counted, consumed, or handed out', async () => {
  assertOpkTableShape();
  const OPK = require('../src/opk-server');
  const owner = await register('opk_phantom');
  const consumer = await register('opk_phantom_consumer');
  OPK.opkCache[owner.userId] = [{
    keyId: 'phantom_0001',
    publicKey: 'ef'.repeat(40),
    status: 'available',
    createdAt: Date.now(),
  }];

  try {
    const counted = await call('GET', '/api/keys/opk/count', { token: owner.token });
    assert.equal(counted.status, 200, counted.text);
    assert.equal(counted.json.available, 0, 'count must come from SQLite, not opkCache');

    const consumed = await call('POST', '/api/keys/opk/consume', {
      token: consumer.token,
      body: { peerUserId: owner.userId },
    });
    assert.equal(consumed.status, 200, consumed.text);
    assert.equal(consumed.json.available, false);
    assert.equal(consumed.json.reason, 'pool_empty');

    const bundle = await call('GET', `/api/users/${owner.userId}/keys`, { token: consumer.token });
    assert.equal(bundle.status, 200, bundle.text);
    assert.equal(bundle.json.oneTimePreKey, null);
  } finally {
    delete OPK.opkCache[owner.userId];
  }
});

test('GET /api/users/:userId/keys hands out an OPK once and persists used state', async () => {
  assertOpkTableShape();
  const owner = await register('opk_keys');
  const consumer = await register('opk_keys_consumer');
  const pub = '12'.repeat(40);
  const uploaded = await uploadKey(owner.token, 'keys_0001', pub);
  assert.equal(uploaded.status, 200, uploaded.text);

  const first = await call('GET', `/api/users/${owner.userId}/keys`, { token: consumer.token });
  assert.equal(first.status, 200, first.text);
  assert.deepEqual(first.json.oneTimePreKey, { keyId: 'keys_0001', publicKey: pub });
  const row = readOpkRow(owner.userId, 'keys_0001');
  assert.equal(row.status, 'used');
  assert.equal(row.used_by, consumer.userId);

  const second = await call('GET', `/api/users/${owner.userId}/keys`, { token: consumer.token });
  assert.equal(second.status, 200, second.text);
  assert.equal(second.json.oneTimePreKey, null);
});

test('consume storage failure returns 503 E_OPK_STORE without key material, then flips green', async () => {
  assertOpkTableShape();
  const owner = await register('opk_fault_consume_owner');
  const consumer = await register('opk_fault_consume_actor');
  const loaded = await uploadKey(owner.token, 'fault_consume_1');
  assert.equal(loaded.status, 200, loaded.text);

  try {
    breakOpkTable();
    const failed = await call('POST', '/api/keys/opk/consume', {
      token: consumer.token,
      body: { peerUserId: owner.userId },
    });
    assert.equal(failed.status, 503, failed.text);
    assert.equal(failed.json.code, 'E_OPK_STORE');
    assert.equal('publicKey' in failed.json, false, 'failure must not return publicKey');
    assert.equal('keyId' in failed.json, false, 'failure must not return keyId');
    assert.notEqual(failed.json.available, true);
  } finally {
    restoreOpkTable();
  }

  assertOpkTableShape();
  assert.equal(readOpkRow(owner.userId, 'fault_consume_1').status, 'available');
  const retried = await call('POST', '/api/keys/opk/consume', {
    token: consumer.token,
    body: { peerUserId: owner.userId },
  });
  assert.equal(retried.status, 200, retried.text);
  assert.equal(retried.json.available, true);
  assert.equal(retried.json.keyId, 'fault_consume_1');
  assert.equal(readOpkRow(owner.userId, 'fault_consume_1').status, 'used');

  const again = await call('POST', '/api/keys/opk/consume', {
    token: consumer.token,
    body: { peerUserId: owner.userId },
  });
  assert.equal(again.json.available, false);
});

test('upload storage failure returns 503 E_OPK_STORE and leaves cache untouched', async () => {
  assertOpkTableShape();
  const OPK = require('../src/opk-server');
  const owner = await register('opk_fault_upload');
  try {
    breakOpkTable();
    const failed = await uploadKey(owner.token, 'fault_upload_1');
    assert.equal(failed.status, 503, failed.text);
    assert.equal(failed.json.code, 'E_OPK_STORE');
    assert.equal(failed.json.success, undefined);
    const cached = (OPK.opkCache[owner.userId] || []).some((k) => k.keyId === 'fault_upload_1');
    assert.equal(cached, false, 'failed upload must not add a cache entry');
  } finally {
    restoreOpkTable();
  }

  assertOpkTableShape();
  const counted = await call('GET', '/api/keys/opk/count', { token: owner.token });
  assert.equal(counted.status, 200, counted.text);
  assert.equal(counted.json.available, 0);

  const flipped = await uploadKey(owner.token, 'fault_upload_1');
  assert.equal(flipped.status, 200, flipped.text);
  assert.equal(flipped.json.uploaded, 1);
  assert.equal(flipped.json.available, 1);
  assert.equal(readOpkRow(owner.userId, 'fault_upload_1').status, 'available');
});

test('count storage failure returns 503 E_OPK_STORE, then flips green', async () => {
  assertOpkTableShape();
  const owner = await register('opk_fault_count');
  try {
    breakOpkTable();
    const failed = await call('GET', '/api/keys/opk/count', { token: owner.token });
    assert.equal(failed.status, 503, failed.text);
    assert.equal(failed.json.code, 'E_OPK_STORE');
    assert.equal(failed.json.available, undefined);
  } finally {
    restoreOpkTable();
  }

  assertOpkTableShape();
  const flipped = await call('GET', '/api/keys/opk/count', { token: owner.token });
  assert.equal(flipped.status, 200, flipped.text);
  assert.equal(flipped.json.available, 0);
});

test('GET /api/users/:userId/keys fails closed with 503 E_OPK_STORE on storage fault', async () => {
  assertOpkTableShape();
  const owner = await register('opk_fault_keys_owner');
  const consumer = await register('opk_fault_keys_consumer');
  const pub = '34'.repeat(40);
  const loaded = await uploadKey(owner.token, 'fault_keys_1', pub);
  assert.equal(loaded.status, 200, loaded.text);

  try {
    breakOpkTable();
    const failed = await call('GET', `/api/users/${owner.userId}/keys`, { token: consumer.token });
    assert.equal(failed.status, 503, failed.text);
    assert.equal(failed.json.code, 'E_OPK_STORE');
    assert.equal('oneTimePreKey' in failed.json, false, 'failure must not return oneTimePreKey');
  } finally {
    restoreOpkTable();
  }

  assertOpkTableShape();
  assert.equal(readOpkRow(owner.userId, 'fault_keys_1').status, 'available');
  const retried = await call('GET', `/api/users/${owner.userId}/keys`, { token: consumer.token });
  assert.equal(retried.status, 200, retried.text);
  assert.deepEqual(retried.json.oneTimePreKey, { keyId: 'fault_keys_1', publicKey: pub });
  assert.equal(readOpkRow(owner.userId, 'fault_keys_1').status, 'used');

  const again = await call('GET', `/api/users/${owner.userId}/keys`, { token: consumer.token });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.oneTimePreKey, null);
});

test('remote peerUserId cannot pollute opkCache or add arbitrary cache entries', async () => {
  assertOpkTableShape();
  const OPK = require('../src/opk-server');
  const consumer = await register('opk_remote_actor');
  const before = Object.keys(OPK.opkCache).length;

  for (const peerUserId of ['__proto__', 'constructor', 'arbitrary_unknown_peer']) {
    const res = await call('POST', '/api/keys/opk/consume', {
      token: consumer.token,
      body: { peerUserId },
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.available, false);
    assert.equal(res.json.reason, 'pool_empty');
  }

  assert.equal(OPK.opkCache['__proto__'], undefined);
  assert.equal(OPK.opkCache.has('__proto__'), false);
  assert.equal(OPK.opkCache.has('constructor'), false);
  assert.equal(OPK.opkCache.has('arbitrary_unknown_peer'), false);
  assert.equal(Object.getPrototypeOf(OPK.opkCache), Map.prototype);
  assert.equal(Object.keys(OPK.opkCache).length, before, 'unknown peers must not grow opkCache');
});

test('consumeOneTimePreKey maps a lost conditional update to E_OPK_CAS', () => {
  const { consumeOneTimePreKey } = require('../src/opk-server');
  const fakeDb = {
    _db: {
      prepare(sql) {
        if (sql.includes('SELECT id, keyId, publicKey')) {
          return { get: () => ({ id: 'u_k1', keyId: 'k1', publicKey: 'pk1' }) };
        }
        if (sql.includes('UPDATE one_time_prekeys')) {
          return { run: () => ({ changes: 0 }) };
        }
        throw new Error(`unexpected SQL: ${sql}`);
      },
      transaction(fn) {
        const wrapped = (...args) => fn(...args);
        wrapped.immediate = (...args) => fn(...args);
        return wrapped;
      },
    },
  };

  assert.throws(
    () => consumeOneTimePreKey(fakeDb, {}, 'u', 'c'),
    (err) => err && err.code === 'E_OPK_CAS',
  );
  assert.throws(
    () => consumeOneTimePreKey(null, {}, 'u', 'c'),
    (err) => err && err.code === 'E_OPK_STORE',
  );
});
