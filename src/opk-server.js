// SPDX-License-Identifier: GPL-3.0-only
/**
 * FIBEMATE OPK Server — One-Time Pre-Key 服务端
 * ==============================================
 * 职责:
 * 1. POST /api/keys/opk/upload       — 上传 OPK 公钥批次
 * 2. GET  /api/keys/opk/count        — 查询可用 OPK 数量
 * 3. POST /api/keys/opk/consume      — 消耗一个 OPK（返回 peer 的公钥）
 * 4. GET  /api/keys/opk/check-expiry — 管理员端点: 清理过期 OPK
 *
 * X3DH 协议: 每个 OPK 一次性使用，消耗后标记 used 不可复用
 * 存储: SQLite one_time_prekeys 表 + 内存缓存
 *
 * 生命周期:
 *   - OPK TTL = 7 天 (OPK_TTL_MS)
 *   - 过期自动清理: 启动时 + 每隔 1 小时
 *   - 低供应触发: OPK 数量 < 20 时通知客户端补充
 */

// OPK TTL: 7 天，覆盖标准 OPK 批次生命周期
const OPK_TTL_MS = 7 * 86400000;
// 低供应阈值
const LOW_SUPPLY_THRESHOLD = 20;


// SQLite one_time_prekeys 是权威状态；缓存仅作镜像，读取与发放都以数据库为准。
// 用 Map 保存键值，避免把请求里的 userId 作为普通对象属性名写入（原型污染/属性注入）。
const opkCacheStore = new Map();

// 兼容旧调用方的下标读写（opkCache[userId] / Object.keys / delete），
// 内部一律走 Map，避免动态对象属性写入。
const opkCache = new Proxy(opkCacheStore, {
  get(target, prop) {
    if (typeof prop === 'string') {
      switch (prop) {
        case 'get': return target.get.bind(target);
        case 'set': return target.set.bind(target);
        case 'delete': return target.delete.bind(target);
        case 'has': return target.has.bind(target);
        case 'clear': return target.clear.bind(target);
        case 'keys': return target.keys.bind(target);
        case 'values': return target.values.bind(target);
        case 'entries': return target.entries.bind(target);
        case 'size': return target.size;
        default: return target.get(prop);
      }
    }
    if (prop === Symbol.iterator) return target.entries.bind(target);
    return Reflect.get(target, prop, target);
  },
  set(target, prop, value) {
    if (typeof prop === 'string') {
      target.set(prop, value);
      return true;
    }
    return Reflect.set(target, prop, value, target);
  },
  deleteProperty(target, prop) {
    if (typeof prop === 'string') {
      target.delete(prop);
      return true;
    }
    return Reflect.deleteProperty(target, prop);
  },
  has(target, prop) {
    if (typeof prop === 'string') return target.has(prop);
    return Reflect.has(target, prop);
  },
  ownKeys(target) {
    return Array.from(target.keys());
  },
  getOwnPropertyDescriptor(target, prop) {
    if (typeof prop === 'string' && target.has(prop)) {
      return { value: target.get(prop), writable: true, enumerable: true, configurable: true };
    }
    return undefined;
  }
});

function opkStoreError(message, cause) {
  const err = new Error(message);
  err.code = 'E_OPK_STORE';
  if (cause) err.cause = cause;
  return err;
}

function requireOpkDb(db) {
  if (!db || !db._db || typeof db._db.prepare !== 'function' || typeof db._db.transaction !== 'function') {
    throw opkStoreError('一次性密钥存储不可用');
  }
  return db._db;
}

function countAvailableOpks(db, userId, now = Date.now()) {
  const conn = requireOpkDb(db);
  try {
    return conn.prepare(`
      SELECT COUNT(*) AS count FROM one_time_prekeys
      WHERE userId = ? AND status = 'available' AND created_at >= ?
    `).get(userId, now - OPK_TTL_MS).count;
  } catch (e) {
    throw opkStoreError('一次性密钥计数失败', e);
  }
}

function refreshOpkCache(db, cache, userId) {
  if (!cache) return;
  const conn = requireOpkDb(db);
  const rows = conn.prepare(`
    SELECT keyId, publicKey, status, created_at FROM one_time_prekeys
    WHERE userId = ? ORDER BY created_at ASC, keyId ASC
  `).all(userId);
  const entries = rows.map((r) => ({
    keyId: r.keyId,
    publicKey: r.publicKey,
    status: r.status,
    createdAt: r.created_at
  }));
  if (cache instanceof Map) {
    cache.set(userId, entries);
    return;
  }
  if (typeof userId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(userId)) {
    Object.defineProperty(cache, userId, {
      value: entries,
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
}

function cacheHasUser(cache, userId) {
  if (!cache || typeof userId !== 'string') return false;
  if (cache instanceof Map) return cache.has(userId);
  return Object.prototype.hasOwnProperty.call(cache, userId);
}

function consumeOneTimePreKey(db, cache, ownerUserId, consumerUserId) {
  const conn = requireOpkDb(db);
  const now = Date.now();
  const cutoff = now - OPK_TTL_MS;
  let result;
  try {
    const run = conn.transaction(() => {
      const row = conn.prepare(`
        SELECT id, keyId, publicKey FROM one_time_prekeys
        WHERE userId = ? AND status = 'available' AND created_at >= ?
        ORDER BY created_at ASC, keyId ASC LIMIT 1
      `).get(ownerUserId, cutoff);
      if (!row) return { available: false, reason: 'pool_empty' };

      const info = conn.prepare(`
        UPDATE one_time_prekeys SET status = 'used', used_by = ?, used_at = ?
        WHERE id = ? AND status = 'available'
      `).run(consumerUserId, now, row.id);
      if (info.changes !== 1) {
        const err = new Error('OPK 条件更新未命中');
        err.code = 'E_OPK_CAS';
        throw err;
      }

      const remaining = conn.prepare(`
        SELECT COUNT(*) AS count FROM one_time_prekeys
        WHERE userId = ? AND status = 'available' AND created_at >= ?
      `).get(ownerUserId, cutoff).count;
      return { available: true, keyId: row.keyId, publicKey: row.publicKey, remaining };
    });
    result = run.immediate();
  } catch (e) {
    if (e && e.code === 'E_OPK_CAS') throw e;
    throw opkStoreError('一次性密钥消费失败', e);
  }

  if (result.available || cacheHasUser(cache, ownerUserId)) {
    try {
      refreshOpkCache(db, cache, ownerUserId);
    } catch (e) {
      console.warn('[OPK-Server] 缓存刷新失败 (数据库已提交):', e.message);
    }
  }
  return result;
}

function storeUploadedOpks(db, cache, userId, entries, now) {
  const conn = requireOpkDb(db);
  let result;
  try {
    const run = conn.transaction((items) => {
      const insert = conn.prepare(`
        INSERT OR IGNORE INTO one_time_prekeys (id, userId, keyId,
          publicKey, status, created_at)
        VALUES (?, ?, ?, ?, 'available', ?)
      `);
      let inserted = 0;
      for (const k of items) {
        const id = `${userId}_${k.keyId}`;
        inserted += insert.run(id, userId, k.keyId, k.publicKey, now).changes;
      }
      const available = conn.prepare(`
        SELECT COUNT(*) AS count FROM one_time_prekeys
        WHERE userId = ? AND status = 'available' AND created_at >= ?
      `).get(userId, now - OPK_TTL_MS).count;
      return { inserted, available };
    });
    result = run.immediate(entries);
  } catch (e) {
    throw opkStoreError('一次性密钥上传失败', e);
  }

  try {
    refreshOpkCache(db, cache, userId);
  } catch (e) {
    console.warn('[OPK-Server] 缓存刷新失败 (数据库已提交):', e.message);
  }
  return result;
}

function init(expressApp, db, authMiddleware) {
  const router = require('express').Router();
  // All OPK routes require authentication
  router.use(authMiddleware);

  // ============================================================
  // POST /upload — 上传 OPK 公钥批次
  // ============================================================
  router.post('/upload', (req, res) => {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: '未认证' });

    const { oneTimePreKeys } = req.body || {};
    if (!Array.isArray(oneTimePreKeys) || oneTimePreKeys.length === 0) {
      return res.status(400).json({ error: '需要 oneTimePreKeys 数组' });
    }

    const seenKeyIds = new Set();
    for (const k of oneTimePreKeys) {
      if (!k || typeof k.keyId !== 'string' || typeof k.publicKey !== 'string' ||
          k.keyId.length < 4 || k.publicKey.length < 32) {
        return res.status(400).json({ error: `格式错误: keyId=${k && k.keyId}` });
      }
      if (seenKeyIds.has(k.keyId)) {
        return res.status(400).json({ error: `重复 keyId: ${k.keyId}`, code: 'E_OPK_DUPLICATE_KEY_ID' });
      }
      seenKeyIds.add(k.keyId);
    }

    try {
      const { inserted, available } = storeUploadedOpks(db, opkCache, userId, oneTimePreKeys, Date.now());
      console.log(`[OPK-Server] uploaded ${inserted} OPK(s), available ${available}`);
      res.json({ success: true, uploaded: inserted, available });
    } catch (e) {
      console.error('[OPK-Server] upload error:', e);
      res.status(503).json({ error: '一次性密钥存储不可用', code: 'E_OPK_STORE' });
    }
  });

  // ============================================================
  // GET /count — 查询可用 OPK 数量
  // ============================================================
  router.get('/count', (req, res) => {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: '未认证' });

    try {
      const available = countAvailableOpks(db, userId);
      res.json({ available, needsRefill: available < LOW_SUPPLY_THRESHOLD });
    } catch (e) {
      console.error('[OPK-Server] count error:', e);
      res.status(503).json({ error: '一次性密钥存储不可用', code: 'E_OPK_STORE' });
    }
  });

  // ============================================================
  // POST /consume — 消耗一个 OPK (返回 peer 公钥)
  // ============================================================
  // 调用: { peerUserId: "xxx" }
  // 返回: { keyId, publicKey } 或 { error: 'pool_empty' }
  // ============================================================
  router.post('/consume', (req, res) => {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: '未认证' });

    const { peerUserId } = req.body || {};
    if (typeof peerUserId !== 'string' || peerUserId.length === 0) {
      return res.status(400).json({ error: '需要 peerUserId' });
    }

    try {
      const result = consumeOneTimePreKey(db, opkCache, peerUserId, userId);
      if (!result.available) {
        return res.json({ available: false, reason: result.reason || 'pool_empty' });
      }
      console.log(`[OPK-Server] consumed one OPK, remaining ${result.remaining}`);
      res.json(result);
    } catch (e) {
      console.error('[OPK-Server] consume error:', e);
      res.status(503).json({ error: '一次性密钥存储不可用', code: 'E_OPK_STORE' });
    }
  });

  // ============================================================
  // GET /check-expiry — 清理过期 OPK
  // ============================================================
  router.get('/check-expiry', (req, res) => {
    try {
      const result = expireOldOPKs(db, opkCache);
      res.json({ success: true, ...result });
    } catch (e) {
      console.error('[OPK-Server] check-expiry error:', e);
      if (e && e.code === 'E_OPK_STORE') {
        return res.status(503).json({ error: '一次性密钥存储不可用', code: 'E_OPK_STORE' });
      }
      res.status(500).json({ error: e.message });
    }
  });

  // ============================================================
  // 从 SQLite 恢复 OPK 缓存 (启动时调用)
  // ============================================================
  try {

    const rows = db._db.prepare(`
      SELECT userId, keyId, publicKey, status, created_at
      FROM one_time_prekeys ORDER BY created_at ASC
    `).all();

    for (const r of rows) {
      const list = opkCache.get(r.userId) || [];
      list.push({
        keyId: r.keyId,
        publicKey: r.publicKey,
        status: r.status,
        createdAt: r.created_at
      });
      opkCache.set(r.userId, list);
    }

    const total = rows.length;
    const available = rows.filter(r => r.status === 'available').length;
    console.log(`[OPK-Server] 恢复 ${total} 个 OPK (${available} available, ${total - available} used)`);
  } catch (e) {
    console.warn('[OPK-Server] SQLite 恢复失败:', e.message);
  }

  // 注册路由
  expressApp.use('/api/keys/opk', router);
  console.log('[OPK-Server] 路由已注册: /api/keys/opk/{upload,count,consume,check-expiry}');

  // 启动定时过期检查
  startExpiryCron(db, opkCache);
}

// ============================================================
// 过期清理函数
// ============================================================
function expireOldOPKs(db, cache) {
  const now = Date.now();
  const cutoff = now - OPK_TTL_MS;
  const hasDb = !!(db && db._db);
  let expired = 0;

  if (hasDb) {
    try {
      const info = db._db.prepare(`
        DELETE FROM one_time_prekeys
        WHERE status = 'available' AND created_at < ?
      `).run(cutoff);
      expired = info.changes;
    } catch (e) {
      throw opkStoreError('一次性密钥过期清理失败', e);
    }
  }

  if (cache instanceof Map) {
    for (const [userId, entries] of cache) {
      cache.set(userId, entries.filter(k => {
        // 保留 used (历史记录) 和未过期的 available
        if (k.status === 'available' && k.createdAt < cutoff) {
          if (!hasDb) expired++;
          return false;
        }
        return true;
      }));
    }
  } else {
    for (const userId of Object.keys(cache)) {
      cache[userId] = cache[userId].filter(k => {
        // 保留 used (历史记录) 和未过期的 available
        if (k.status === 'available' && k.createdAt < cutoff) {
          if (!hasDb) expired++;
          return false;
        }
        return true;
      });
    }
  }

  if (expired > 0) {
    console.log(`[OPK-Server] 过期清理: ${expired} 个 OPK`);
  }

  return { expired, cutoff: new Date(cutoff).toISOString() };
}

// 定时过期检查 (每小时)
function startExpiryCron(db, cache) {
  // 启动时清理一次
  try {
    expireOldOPKs(db, cache);
  } catch (e) {
    console.warn('[OPK-Server] 启动时过期清理失败:', e.message);
  }
  // 每小时自动清理
  setInterval(() => {
    try {
      expireOldOPKs(db, cache);
    } catch (e) {
      console.warn('[OPK-Server] 定时过期清理失败:', e.message);
    }
  }, 3600000);
  console.log('[OPK-Server] 过期检查已启动 (每 1 小时)');
}

module.exports = { init, opkCache, expireOldOPKs, startExpiryCron, consumeOneTimePreKey };
