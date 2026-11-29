// SPDX-License-Identifier: GPL-3.0-only
// ---- Feature Flags (P0: compile-time-equivalent isolation) ----
// All experimental code is gated behind flags.EXPERIMENTAL.
// Production:      FIBEMATE_EXPERIMENTAL=0  (default, no experimental code runs)
// Development:     FIBEMATE_EXPERIMENTAL=1  node src/index.js
// Subsystem off:   FIBEMATE_EXPERIMENTAL=1 FIBEMATE_NO_MIXNET=1 node src/index.js
// Load .env into process.env (zero-dependency; PM2 ecosystem.config.js does not auto-load .env)
// FIBEMATE_ENV_FILE optionally points at a different file; default stays <repo>/.env.
(function loadDotenv() {
  const envFs = require("fs");
  const envPath = process.env.FIBEMATE_ENV_FILE
    ? require("path").resolve(process.env.FIBEMATE_ENV_FILE)
    : require("path").join(__dirname, "..", ".env");
  if (!envFs.existsSync(envPath)) return;
  const raw = envFs.readFileSync(envPath, "utf8");
  for (const line of raw.split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const key = m[1];
    let val = m[2];
    if (val.startsWith('"') && val.endsWith('"') || val.startsWith("'") && val.endsWith("'")) val = val.slice(1, -1);
    if (!(key in process.env)) process.env[key] = val;
  }
})();
const flags = require('./flags');

const { safeCompare, safeCompareHex, safeFind, safeFindByField, timingSafe404 } = require('./lib/constant-time');
const { isUnreadForDevice } = require('./lib/offline-replay');
const { countUnreadForDevice } = require('./lib/unread-count');
const { classify: classifyUser, isTestUsername } = require('./lib/test-user');
const { realClientKey } = require('./lib/client-ip');
const { normalizeDeviceId, staleCutoff } = require('./device-id');

/**
 * FIBEMATE Backend - 端到端加密社交服务器
 * 架构: 服务器零知识 - 只转发密文，不解密、不存储消息内容
 */

const express = require('express');
const http = require('http');
const https = require('https');
const WebSocket = require('ws');
const { WsPadding } = require('./crypto/ws-padding');
const { UnifiedTrafficObfuscator } = require('./crypto/unified-traffic-obfuscator');

const Database = require('./db-sqlite');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const uuidv4 = crypto.randomUUID;
const path = require('path');
const fs = require('fs');
// ML-KEM-768 dual backend (FIPS 203): C native addon preferred -> bridged JS fallback
// Fix 2026-09-02: previously required the JS source file (which exports MLKEM768 and has
// NO keygen/encaps/decaps) as the "C addon", causing "mlkem.keygen is not a function".
// Now loads native/build/Release/mlkem.node and falls back through packages/pqc-kem (bridged API).
//
// 2026-11-16 (#520): the fallback used to be silent. One console.warn in error.log was
// the only trace, /health said "ok", and production ran pure JS for ~75 days while the
// addon directory did not even exist. The backend is now a named state: printed as a
// banner on every boot, exposed at /health, and fatal when MLKEM_REQUIRE_NATIVE=1.
const MLKEM_ADDON_PATH = '../packages/pqc-kem/native/build/Release/mlkem.node';
let mlkem;
let mlkemBackend = 'native';
let mlkemBackendDetail = '';
try {
  mlkem = require(MLKEM_ADDON_PATH);
  mlkem.keygen(); // self-test: verify the addon actually works
} catch (err) {
  mlkem = null;
  mlkemBackendDetail = (err && (err.code || err.message)) || String(err);
}
if (!mlkem || typeof mlkem.keygen !== 'function') {
  mlkemBackend = 'pure-js';
  const PQC = require('../packages/pqc-kem'); // bridged API: generateKeypair/encapsulate/decapsulate
  mlkem = {
    keygen: () => {
      const { publicKey, secretKey } = PQC.generateKeypair();
      return [Buffer.from(publicKey), Buffer.from(secretKey)];
    },
    encaps: (pk) => {
      const { ciphertext, sharedSecret } = PQC.encapsulate(pk);
      return [Buffer.from(ciphertext), Buffer.from(sharedSecret)];
    },
    decaps: (ct, sk) => Buffer.from(PQC.decapsulate(sk, ct)),
  };
  console.warn('====================================================================');
  console.warn('[mlkem] WARNING: C addon unavailable, running the bridged JS backend');
  console.warn('[mlkem] addon path: ' + MLKEM_ADDON_PATH);
  console.warn('[mlkem] reason:     ' + (mlkemBackendDetail || 'unknown'));
  console.warn('[mlkem] /health will report mlkem.backend = "pure-js"');
  console.warn('====================================================================');
  if (process.env.MLKEM_REQUIRE_NATIVE === '1') {
    console.error('[mlkem] FATAL: MLKEM_REQUIRE_NATIVE=1 but the native addon is not loadable');
    console.error('[mlkem] build it with: cd packages/pqc-kem/native && node-gyp rebuild');
    process.exit(1);
  }
} else {
  console.log('[mlkem] backend: native (' + require.resolve(MLKEM_ADDON_PATH) + ')');
}
const mlkemPureJS = require('../packages/pqc-kem/src/ml-kem-768.js');

// ---- ML-KEM-768 request validation (FIPS 203, Table 2) --------------------
// Buffer.from(x, 'hex') never throws: it stops at the first non-hex nibble and
// truncates, so a 4-byte "ciphertext" became a decapsulation against zero
// padding that returned 200 with a shared secret nobody else could reproduce.
// The library-level guard added in 2026-11 only helps when the pure-JS backend
// runs; the native addon's own guard only fires after it is loaded. Refuse the
// request here, where the parameter set is known (#520, #503).
const MLKEM768_BYTES = Object.freeze({
  publicKey: 1184,
  secretKey: 2400,
  ciphertext: 1088,
});

function parseHexBytes(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 2 !== 0) return null;
  if (!/^[0-9a-fA-F]+$/.test(value)) return null;
  return Buffer.from(value, 'hex');
}
const PQRatchet = require('../double-ratchet-pq');
const pqSessions = new Map();

const url = require('url');
const cors = require('cors');
const helmet = require('helmet');

// ========================
// 配置
// ========================
// JWT_SECRET 持久化：环境变量 > 文件缓存 > 随机生成并写入文件
// Data directory override: integration tests point this at a throwaway directory so
// they never touch a developer's local store. Default is unchanged.
const DATA_DIR = process.env.FIBEMATE_DATA_DIR
  ? path.resolve(process.env.FIBEMATE_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const JWT_SECRET_FILE = path.join(DATA_DIR, '.jwt-secret');
function resolveJwtSecret() {
  if (process.env.JWT_SECRET) {
    // The file path below enforces >= 32 chars; the env path used to skip that check
    // entirely, which is how a 10-character production secret went unnoticed (#527).
    const fromEnv = String(process.env.JWT_SECRET).trim();
    if (fromEnv.length < 32) {
      throw new Error(
        '[JWT] JWT_SECRET is only ' + fromEnv.length + ' characters; at least 32 required. ' +
        'Set a 64-hex value in .env (or the environment) before starting.',
      );
    }
    return fromEnv;
  }
  try {
    if (fs.existsSync(JWT_SECRET_FILE)) {
      const secret = fs.readFileSync(JWT_SECRET_FILE, 'utf-8').trim();
      if (secret.length >= 32) return secret;
    }
  } catch (_) { /* ignore */ }
  const secret = crypto.randomBytes(64).toString('hex');
  try {
    const dir = path.dirname(JWT_SECRET_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(JWT_SECRET_FILE, secret, 'utf-8');
    console.log('[JWT] ✓ 密钥已持久化到文件，重启不再失效');
  } catch (e) {
    console.warn('[JWT] ⚠ 无法持久化密钥，重启后所有token将失效:', e.message);
  }
  return secret;
}

const CONFIG = {
  PORT: process.env.PORT || 3001,
  JWT_SECRET: resolveJwtSecret(),
  JWT_EXPIRES: '2h',
  JWT_REFRESH_EXPIRES: '7d',
  DB_PATH: path.join(DATA_DIR, 'noir-db.json'),
};

// 暴露 JWT_SECRET 给子模块

// ========================
// 数据库
// ========================
console.log('[DB] ✓ JSON数据库已加载:', CONFIG.DB_PATH);

// ========================
// Mixnet 元数据隐藏层 (Phase 3 & 4) — EXPERIMENTAL, gated by flags.MIXNET
// ========================
const MixnetTransport = flags.MIXNET ? require('../experimental/mixnet/mixnet-transport').MixnetTransport : null;
const MIXNET_CONFIG = flags.MIXNET ? require('../experimental/mixnet/mixnet-transport').MIXNET_CONFIG : null;
const Phase4Transport = flags.PHASE4 ? require('../experimental/phase4/integrate-phase4').Phase4Transport : null;
let mixnetTransport = null;
let phase4Transport = null;


// ========================
// Express
// ========================
const app = express();

// --- Build identity ---------------------------------------------------------
// This header has to name the code that is actually answering. Until 2026-11-16 it
// was emitted by the nginx side and kept reporting the previous deploy ("v3.3.3
// (331e1a10)" while the process ran 54f7bad) - a version header served by a
// different component than the code it describes is decoration, not a version.
// Resolution order: the build manifest written into an immutable release, then an
// explicit override, then package.json alone (a source checkout has no manifest).
//
// #507: the manifest also carries a sha256 for every tracked file, so the process can
// state one digest for `packages/` and let a black-box check compare it to the commit.
// That is the only way drift becomes visible without ssh: a deploy verifies the tree
// once, and after that nobody looks.
const { treeHash } = require('./lib/tree-hash');
const BUILD_IDENTITY = (() => {
  const fsp = require('fs');
  const p = require('path');
  try {
    const m = JSON.parse(fsp.readFileSync(p.join(__dirname, '..', 'BUILD-MANIFEST.json'), 'utf8'));
    if (m && typeof m.commitShort === 'string' && /^[0-9a-f]{7,40}$/.test(m.commitShort)) {
      const packages = treeHash(m.files, 'packages');
      return {
        commit: m.commitShort,
        source: 'build-manifest',
        files: typeof m.fileCount === 'number' ? m.fileCount : Object.keys(m.files || {}).length,
        packages,
      };
    }
  } catch (_) {
    // No manifest: normal when running straight from a git checkout.
  }
  const fromEnv = process.env.FIBEMATE_BUILD_COMMIT;
  if (fromEnv && /^[0-9a-f]{7,40}$/.test(fromEnv)) {
    return { commit: fromEnv, source: 'env', packages: { hash: null, count: 0, skipped: [] } };
  }
  return { commit: 'unknown', source: 'none', packages: { hash: null, count: 0, skipped: [] } };
})();
// One shape for /health and /api/health: a monitor that has to read two endpoints
// differently will read neither. `packages.hash` is null when no manifest exists,
// which is a fact the caller must be able to see, not an omitted field.
const BUILD_REPORT = {
  commit: BUILD_IDENTITY.commit,
  source: BUILD_IDENTITY.source,
  files: BUILD_IDENTITY.files,
  packages: {
    hash: BUILD_IDENTITY.packages.hash,
    count: BUILD_IDENTITY.packages.count,
    malformed: BUILD_IDENTITY.packages.skipped.length,
  },
};
// #603: what the web server is handing out, as opposed to what this process is. The two
// disagreed for four hours after a static-only deploy (686131c from the API, c8d3dfb from
// nginx). Neither number was wrong. Reporting only one of them made the pair look like a
// bug in whichever one the reader happened to check first. FIBEMATE_STATIC_ROOT names the
// tree the web server serves; unset means "not configured", which is a distinguishable
// answer, not a silent zero.
// The comparison lives in served-tree.js so a test can assert it without booting the
// server. It is three-valued (true / false / null) and the three values are asserted
// in scripts/test-health-same-source.cjs.
const { servedReport } = require('./lib/served-tree');
// The version itself stays the single-source file from #501; package.json is the fallback
// for a checkout where VERSION.json has not been generated yet.
const APP_VERSION = (() => {
  try {
    const v = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'VERSION.json'), 'utf8')).version;
    if (typeof v === 'string' && v) return v;
  } catch (_) { /* fall through */ }
  return require('../package.json').version;
})();
const APP_VERSION_HEADER = 'v' + APP_VERSION + ' (' + BUILD_IDENTITY.commit + ')';
app.use((req, res, next) => {
  res.setHeader('X-App-Version', APP_VERSION_HEADER);
  if (BUILD_IDENTITY.source !== 'build-manifest') res.setHeader('X-Build-Manifest', 'absent');
  next();
});
// --- FIBEMATE Static Frontend ---
var staticPath = require("path").join(__dirname, "..", "www");
app.use(require("express").static(staticPath));
app.get("/", function(req, res) { res.sendFile(require("path").join(staticPath, "index.html")); });
// --- END Static ---
;
const db = new Database(CONFIG.DB_PATH);
app.set('db', db);
const zkAnonAuth = flags.ZK_AUTH ? require("../experimental/zk-auth/zk-anonymous-auth") : { router: (req,res,next)=>next(), setDatabase: ()=>{} };
const cryptoProxy = flags.EXPERIMENTAL ? require("../experimental/proxy/crypto-proxy") : (app) => {};
const sm2Proxy = flags.EXPERIMENTAL ? require("../experimental/sm2/sm2-proxy") : (app) => {};
if (flags.ZK_AUTH) zkAnonAuth.setDatabase(db);
const opkServer = require('./opk-server'); // init moved after authMiddleware
const sm34Proxy = flags.EXPERIMENTAL ? require("../experimental/sm2/sm34-proxy") : (app) => {};
// Account lockout — in-memory, 5 attempts / 15 min (security-hotfix 2026-06-09)
const { checkAccountLockout, recordFailedLogin, resetLoginAttempts } = require('./lib/lockout');
// 会话对端解析 — key_exchange 只带 conversationId 时用（2026-10-25 fix）
const { resolvePeerId } = require('./lib/conversation-peer');
// 2FA TOTP (RFC 6238) — in-memory ticket Map, 60s TTL
const { generateSecret, totpUri, verify: totpVerify } = require('./lib/totp');
const {
  assertKeyringReady,
  encryptSecret,
  readSecret,
  generateRecoveryCodes,
  hashRecoveryCode,
  verifyRecoveryCode
} = require('./lib/totp-secrets');
const twoFATickets = new Map(); // ticket → { userId, expiresAt, attempts }

// 2FA ticket cleanup — remove expired entries every 60s
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of twoFATickets) {
    if (v.expiresAt < now) twoFATickets.delete(k);
  }
}, 60000).unref();

global.noirDb = db;
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws' });

app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true }
}));
// CORS: 限制为本地来源（Electron 内嵌页 + 本地开发）
const ALLOWED_ORIGINS = [
  'app://-',           // Electron app:// 协议
  'tauri://localhost',  // Tauri 协议
  'http://tauri.localhost',  // Tauri v2 WebView (Windows)
  'https://tauri.localhost', // Tauri HTTPS
  'file://',           // 本地文件
  'http://localhost',
  'http://localhost:',
  'http://127.0.0.1:',
  'http://127.0.0.1',
  'http://fibemate.net',
  'https://fibemate.net',
  'https://localhost',   // Capacitor Android WebView origin
  'https://localhost:',
];
// 生产环境专属 origin 通过环境变量注入，避免将生产服务器 IP 硬编码进公开仓库
// (制度 2: 生产配置外置。开发/通用 origin 保留在上方常量，生产 IP 由部署侧 .env 提供)
if (process.env.ALLOWED_ORIGINS_EXTRA) {
  for (const o of process.env.ALLOWED_ORIGINS_EXTRA.split(',')) {
    const t = o.trim();
    if (t) ALLOWED_ORIGINS.push(t);
  }
}
app.use(cors({

  origin: (origin, callback) => {
    // Electron/Tauri 内嵌页面 origin 为 undefined，允许通过
    if (!origin || ALLOWED_ORIGINS.some(allowed => origin.startsWith(allowed))) {
      callback(null, true);
    } else {
      // 开发模式下宽松处理，生产环境可改为 callback(new Error('CORS blocked'))
      console.error('[CORS] 拒绝未识别的 origin:', origin);
      callback(new Error('CORS blocked: origin not allowed'));
    }
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  credentials: true
}));
// SM2 公钥短指纹（与前端 _fingerprintOf 算法一致，用于客户端缓存主动失效）
function simpleFingerprint(pk) {
  if (typeof pk !== 'string' || pk.length < 8) return null;
  let h = 5381;
  for (let i = 0; i < pk.length; i++) h = ((h << 5) + h + pk.charCodeAt(i)) | 0;
  return ('00000000' + (h >>> 0).toString(16)).slice(-8);
}

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// API response header: build timestamp for auditors and developers
app.use((req, res, next) => {
  res.setHeader('Last-Modified', '2026-06-09T00:00:00Z');
  next();
});


// 语音文件存储目录
const VOICE_DIR = path.join(__dirname, '..', 'data', 'voice');
if (!fs.existsSync(VOICE_DIR)) fs.mkdirSync(VOICE_DIR, { recursive: true });

// 语音文件加密密钥（每实例随机生成，重启后旧语音无法解密，符合阅后即焚理念）
const VOICE_ENCRYPT_KEY = crypto.randomBytes(32);

// AES-256-GCM 加密语音文件
function encryptBuffer(plaintext) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', VOICE_ENCRYPT_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag(); // 16 bytes
  // 存储格式: [authTag(16)] [iv(16)] [ciphertext]
  return Buffer.concat([authTag, iv, encrypted]);
}

// AES-256-GCM 解密语音文件
function decryptBuffer(encData) {
  const authTag = encData.subarray(0, 16);
  const iv = encData.subarray(16, 32);
  const ciphertext = encData.subarray(32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', VOICE_ENCRYPT_KEY, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

// 语音文件路由占位（在 authMiddleware 定义后注册）
let voiceRouteHandler = null;

// 静态文件服务（前端）
const frontendPath = path.join(__dirname, '..');
app.use(express.static(frontendPath, {
  index: false,  // 禁用默认 index.html，由路由控制
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.json')) res.setHeader('Content-Type', 'application/json');
    if (filePath.endsWith('manifest.json')) res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (filePath.endsWith('sw.js')) {
      res.setHeader('Content-Type', 'application/javascript');
      res.setHeader('Service-Worker-Allowed', '/');
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    if (filePath.endsWith('index.html') || filePath.endsWith('install.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
}));

// 根路径 → 安装引导页
app.get('/', (req, res) => {
  res.sendFile(path.join(frontendPath, 'install.html'));
});

// SPA fallback

// A2A Agent-to-Agent 接口 (2026-06-09 添加)
// VWZ Research API — gated by flags.VWZ
// VWZ Research API — moved to experimental/vwz-lg branch (2026-07-22)
const a2aCore = require('../api/a2a/a2a-core');
app.use('/a2a', a2aCore.router);
app.use((req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/voice') || req.path.startsWith('/research') || req.path === '/health') return next();
  if (req.path === '/app' || req.path === '/index') {
    return res.sendFile(path.join(frontendPath, 'index.html'));
  }
  res.sendFile(path.join(frontendPath, 'install.html'));
});

app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    if (req.path !== '/health') {
      console.log(`[${new Date().toISOString()}] ${req.method} ${req.path} → ${res.statusCode} (${ms}ms)`);
    }
  });
  next();
});


const pqcHybrid = require("./pqc-hybrid-server");
// ========================
// 工具
// ========================

/**
 * Sanitize a value before embedding it into a console/log line.
 * User-controlled ids (usernames, device ids, message ids) may carry
 * newlines or control characters that would let a caller forge log
 * entries (log injection). Replace control chars with a visible escape.
 */
/* eslint-disable no-control-regex */
function sanitizeLog(value) {
  if (value === undefined || value === null) return String(value);
  return String(value).replace(/[\x00-\x1f\x7f]/g, (ch) => {
    if (ch === '\n') return '\\n';
    if (ch === '\r') return '\\r';
    const code = ch.codePointAt(0).toString(16).padStart(2, '0');
    return `\\x${code}`;
  });
}
const logSecurity = (event, userId, details = {}, req = null) => {
  db.addSecurityLog({
    event,
    userId,
    // Must be realClientKey, not req.ip: behind the nginx stream hop req.ip is
    // the proxy socket (127.0.0.1) for every client, so req.ip turned this
    // column into a constant (see src/lib/client-ip.js).
    ip: req ? realClientKey(req) : null,
    userAgent: req?.headers?.['user-agent'] || null,
    details
  });
};

// ===== 用户限制配置 =====
// 注：必须定义在使用点（/api/users/count）之前（no-use-before-define 修复 2026-09-18）
const MAX_USERS = 200;
const RESERVED_IDS = ['id88888888', 'id1111111', 'id66666666', 'id99999999', 'id00000001'];
const ADMIN_INVITE_CODE = process.env.ADMIN_INVITE_CODE || null;  // 无 env 时禁止保留ID注册（fail-closed）
if (!ADMIN_INVITE_CODE) {
  console.error('[Admin] WARNING: ADMIN_INVITE_CODE not set in .env');
}  // 建议通过环境变量设置，避免源码泄露

const authMiddleware = (req, res, next) => {
  const header = req.headers['authorization'];
  if (!header?.startsWith('Bearer ')) return res.status(401).json({ error: '未授权' });
  try {
    req.user = jwt.verify(header.slice(7), CONFIG.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Token无效' });
  }
};

const genToken = (user) => jwt.sign(
  { userId: user.id, username: user.username, deviceId: user.deviceId },
  CONFIG.JWT_SECRET,
  { expiresIn: CONFIG.JWT_EXPIRES }
);

const genRefreshToken = (user) => jwt.sign(
  { userId: user.id, username: user.username, deviceId: user.deviceId, type: 'refresh' },
  CONFIG.JWT_SECRET,
  { expiresIn: CONFIG.JWT_REFRESH_EXPIRES }
);


// ========================
// 频率限制 — security 2026-08-13 / updated 2026-09-08 to express-rate-limit
// 使用 express-rate-limit（CodeQL js/missing-rate-limiting 识别的规范化限流库）
// 三档独立限流：
//   1) 登录/注册/刷新 token：30 次 / 15 分钟（防爆破；成功请求不计数）
//   2) 探活 /api/auth/verify：240 次 / 15 分钟（每次开页面都会调用，不能与登录共用桶）
//   3) 全局 API：600 次 / 15 分钟（防滥用，不误伤正常流量）
// 内存计数器（单实例部署足够；多实例需外接 store，如 Redis）。
// 注：限流按真实客户端 IP 计数。直接用 req.ip 会在反代下退化成同一个桶，
// 故 keyGenerator 只认 nginx 注入的 X-Real-IP（$remote_addr），不信任 X-Forwarded-For。
// ========================
const rateLimit = require('express-rate-limit');
const RATE_LIMIT_WINDOW = 15 * 60_000; // 窗口期 15 分钟（三档共用）
// 真实客户端 IP：只取 nginx 注入的 X-Real-IP（$remote_addr）。
// 实现与背景（2026-11-15 限流事故）见 src/lib/client-ip.js —— 限流器与
// 安全日志共用同一份判定，避免"同一事实两种取法"（2026-11-23 教训：日志
// 曾用 req.ip，反代下把 ip 记成常量 127.0.0.1）。
// require 放在文件顶部的 lib 区，避免 logSecurity 先定义、后绑定造成的 TDZ 隐患。
const rateLimitMiddleware = rateLimit({
  keyGenerator: realClientKey,
  windowMs: RATE_LIMIT_WINDOW,
  limit: 30,                                 // 登录/注册防爆破
  skipSuccessfulRequests: true,              // 登录成功不消耗额度：正常使用不该被锁
  standardHeaders: 'draft-7',               // 返回 RateLimit-* 头
  legacyHeaders: false,                     // 不返回 X-RateLimit-*（已弃用）
  message: { error: '请求过于频繁，请稍后再试', code: 'RATE_LIMITED' },
});
const globalRateLimitMiddleware = rateLimit({
  keyGenerator: realClientKey,
  windowMs: RATE_LIMIT_WINDOW,
  limit: 600,                                // 全局 API 防滥用
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: '请求过于频繁，请稍后再试', code: 'RATE_LIMITED' },
});
// 探活档：GET /api/auth/verify 是「每次打开页面」都会调用的请求，与登录口令共用同一个桶时，
// 多刷新几次页面就会把登录额度烧光（2026-11-15 实测：故障时单分钟 130 次 verify，
// 160+ 次 429，用户被自己刷进 15 分钟封锁）。单独一档，只防滥用、不参与防爆破。
const verifyRateLimitMiddleware = rateLimit({
  keyGenerator: realClientKey,
  windowMs: RATE_LIMIT_WINDOW,
  limit: 240,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: '请求过于频繁，请稍后再试', code: 'RATE_LIMITED' },
});

// ========================
// 重放保护（phase 2，校验式）— REMINDER §4 / THREAT_MODEL.md
// 客户端每条请求带唯一 X-Request-Id（UUID）；服务端在 TTL 窗口内记录已见 ID，
// 重复即返回 425 REPLAY_DETECTED。无该头的请求放行（前端未接入时不影响现有调用）。
// 内存 LRU 近似：Map(id -> ts)，惰性过期 + FIFO 上限，避免无限增长。
// ========================
const REPLAY_TTL = 5 * 60_000;       // 已见 ID 保留窗口 5 分钟
const REPLAY_MAX = 100_000;          // 内存上限（超出 FIFO 淘汰最旧）
const seenRequestIds = new Map();    // id -> timestamp(ms)
function replayGuardMiddleware(req, res, next) {
  const id = req.get('X-Request-Id');
  if (!id) return next();            // 无头 -> 不保护（优雅放行）
  const now = Date.now();
  if (seenRequestIds.has(id)) {
    return res.status(425).json({ error: 'REPLAY_DETECTED', message: '重复的 X-Request-Id，疑似重放攻击' });
  }
  seenRequestIds.set(id, now);
  if (seenRequestIds.size > REPLAY_MAX) {
    seenRequestIds.delete(seenRequestIds.keys().next().value); // 淘汰最旧（插入序）
  }
  if (seenRequestIds.size > REPLAY_MAX * 0.8) { // 惰性过期：仅超阈值时整表扫一遍
    for (const [k, ts] of seenRequestIds) {
      if (now - ts > REPLAY_TTL) seenRequestIds.delete(k);
    }
  }
  next();
}

// OPK routes: must be registered after authMiddleware is defined
opkServer.init(app, db, authMiddleware);

// 全局 API 限流（挂载在所有 /api 路由之前生效）
app.use('/api', globalRateLimitMiddleware);

// 重放保护（校验式）：挂载在全局限流之后，对所有 /api 请求生效
app.use('/api', replayGuardMiddleware);

// ========================
// GET /api/auth/verify — verify token validity (frontend init call)
// 注：必须注册在 rateLimitMiddleware / globalRateLimitMiddleware 声明之后（TDZ 修复 2026-09-18）
// ========================
app.get('/api/auth/verify', verifyRateLimitMiddleware, authMiddleware, (req, res) => {
  res.json({ ok: true, userId: req.user.userId, username: req.user.username });
});

// ========================
// POST /api/auth/refresh - 刷新 access token
// ========================
app.post('/api/auth/refresh', rateLimitMiddleware, (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) return res.status(400).json({ error: '缺少 refresh token' });
    
    const decoded = jwt.verify(refreshToken, CONFIG.JWT_SECRET);
    if (decoded.type !== 'refresh') {
      return res.status(401).json({ error: '无效的 refresh token' });
    }
    
    const user = db.getUserById(decoded.userId);
    if (!user) { timingSafe404(res, false, {}, '用户不存在'); return; }
    
    // Issue new access token + new refresh token (rotation)
    const newToken = genToken({ id: user.id, username: user.username, deviceId: decoded.deviceId || '' });
    const newRefreshToken = genRefreshToken({ id: user.id, username: user.username, deviceId: decoded.deviceId || '' });
    
    res.json({
      token: newToken,
      refreshToken: newRefreshToken,
      userId: user.id,
      username: user.username
    });
  } catch (e) {
    return res.status(401).json({ error: 'Refresh token 已过期，请重新登录' });
  }
});

// 语音文件路由（在 authMiddleware 定义后注册）
app.get('/voice/:fileId', authMiddleware, (req, res) => {
  const filePath = path.join(VOICE_DIR, req.params.fileId);
  if (!filePath.startsWith(VOICE_DIR)) return res.status(403).json({ error: '非法路径' });
  if (!fs.existsSync(filePath)) { timingSafe404(res, false, {}, '文件不存在'); return; }
  try {
    const encrypted = fs.readFileSync(filePath);
    const decrypted = decryptBuffer(encrypted);
    const ext = path.extname(req.params.fileId).slice(1);
    const mimeMap = { webm: 'audio/webm', ogg: 'audio/ogg', mp3: 'audio/mpeg' };
    res.setHeader('Content-Type', mimeMap[ext] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.send(decrypted);
  } catch (e) {
    console.error('[Voice] 解密失败:', e.message);
    res.status(500).json({ error: '文件读取失败' });
  }
});

// 在线用户映射
const onlineUsers = new Map(); // userId -> Set<ws>
const wsMeta = new Map();     // ws -> {userId, deviceId}

function broadcastPresence(userId, online) {
  const payload = JSON.stringify({ type: 'presence', userId, online, timestamp: Date.now() });
  onlineUsers.forEach(sockets => sockets.forEach(ws => {
    if (ws.readyState === WebSocket.OPEN) ws.send(payload);
  }));
}

// 根据 wsMeta（WebSocket->{userId,deviceId}）找到该用户的 WebSocket（按 userId 路由）
function _findUserWs(userId, excludeWs) {
  let found = null;
  for (const [ws, meta] of wsMeta.entries()) {
    if (ws === excludeWs) continue; // 避免回环：发给其他人时不发回自己
    if (meta.userId === userId) {
      if (ws.readyState === 1) { found = ws; break; }
    }
  }
  return found;
}

function sendToUser(userId, payload, senderWs) {
  const sockets = onlineUsers.get(userId);
  // Buffer（WsPadding 二进制帧，如 cover traffic）直通为 WS 二进制帧。
  // 修复：此前 JSON.stringify(Buffer) 会把它放大 ~5.25 倍成 {"0":2,"1":14,...}
  // 数字键文本帧（8K Buffer → 42K 文本），isCover 标志丢失，客户端无法识别盖板
  //（2026-10-09 SEND-LEN sample 破案：len 聚类 9.7K/20.5K/42K ≈ 2K/4K/8K 填充 × 5.25）。
  if (Buffer.isBuffer(payload)) {
    if (!sockets || sockets.size === 0) return false;
    let sent = false;
    sockets.forEach(ws => {
      if (ws !== senderWs && ws.readyState === 1) { ws.send(payload); sent = true; }
    });
    return sent;
  }
  const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const payloadType = typeof payload;
  const nativeType = payloadType === 'object' && payload ? payload.type : undefined;
  const parsedType = JSON.parse(data).type;
  console.log('[SEND-LEN] user=' + (userId ? 'yes' : 'no') + ' payload=' + payloadType + ' native=' + (nativeType === undefined ? 'absent' : typeof nativeType) + ' parsed=' + (typeof parsedType) + ' lenBucket=' + (data.length > 4096 ? 'gt4k' : 'le4k'));

  if (!sockets || sockets.size === 0) {
    // 收方 WebSocket 已断开——通知发送方不要重试（会浪费 X3DH 握手）
    if (senderWs && senderWs.readyState === 1) {
      const fromId = wsMeta.get(senderWs)?.userId;
      console.log('[ROUTE] OFFLINE from=' + (fromId ? 'yes' : 'no') + ' to=' + (userId ? 'yes' : 'no') + ' (type=' + (typeof parsedType) + ', recipient WebSocket disconnected)');
      senderWs.send(JSON.stringify({ type: 'recipient_offline', userId: userId, timestamp: Date.now() }));
    }
    return false;
  }

  // 用 wsMeta 精确路由：找到该用户的 WebSocket，发给那个具体 socket
  const targetWs = _findUserWs(userId, senderWs || null);
  if (targetWs) {
    targetWs.send(data);
    return true;
  }
  // 降级：发给该用户的所有 socket
  let ok = false;
  sockets.forEach(ws => {
    if (ws !== senderWs && ws.readyState === 1) { ws.send(data); ok = true; }
  });
  return ok;
}
// 初始化 Mixnet
// 初始化 Mixnet 传输层 (Phase 3) — gated by flags.MIXNET
if (flags.MIXNET) {
  mixnetTransport = new MixnetTransport(db, onlineUsers, sendToUser);
  console.log('[Mixnet] ✓ Phase 3 元数据隐藏层已启动 (padding: ' + MIXNET_CONFIG.PAD_MESSAGE_SIZE + 'B, cover: ' + Math.round(MIXNET_CONFIG.COVER_TRAFFIC_RATE * 100) + '%)');
} else {
  console.log('[Mixnet] Skipped (MIXNET flag off)');
}

// 初始化 Phase 4 抗流量分析层 — gated by flags.PHASE4
if (flags.PHASE4) {
  phase4Transport = new Phase4Transport(db, onlineUsers, sendToUser);
  console.log('[Phase4] ✓ 抗流量分析层已启动 (Sphinx packets + Nym Mixnet)');
} else {
  console.log('[Phase4] Skipped (PHASE4 flag off)');
}

// 初始化统一流量混淆层 (TLS 1.3 + Poisson Cover Traffic + Random Padding)
const trafficObfuscator = new UnifiedTrafficObfuscator(db, onlineUsers, sendToUser);
trafficObfuscator.start();
console.log('[TrafficObfuscator] Unified traffic obfuscation started (Poisson + Padding)');



// ========================
// WebSocket
// ========================
wss.on('connection', (ws, req) => {

  // ===== Traffic Obfuscation Layer =====
  // Transparent ws.send interceptor: all outgoing messages auto-padded
  const _origSend = ws.send.bind(ws);
  ws.send = function(data) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(typeof data === 'string' ? data : JSON.stringify(data), 'utf8');
    return _origSend(WsPadding.pad(buf));
  };
  // ===== End Traffic Obfuscation Layer =====

  let authed = false;

  let userId = null;
  let deviceId = null;

  console.log(`[WS] 新连接 from ${req.socket.remoteAddress}`);

  ws.on('message', async (raw, isBinary) => {
try {
      // 帧格式由 WsPadding.decodeFrame 统一判定（二进制填充帧 / 裸文本帧 / 填充但未置标志的旧客户端帧）。
      // TODO: Remove the text-frame fallback once all clients are >= v3.3.3.
      const frame = WsPadding.decodeFrame(raw, isBinary);
      if (frame.skip === 'cover') return; // Discard cover traffic
      if (frame.skip === 'malformed') return; // 长度字段与实收字节不自洽：丢弃，不解析残包
      const msg = JSON.parse(frame.text);

      // 认证
      if (!authed) {
        if (msg.type !== 'auth') {
          ws.send(JSON.stringify({ type: 'error', code: 'AUTH_REQUIRED' }));
          return;
        }
        try {
          const decoded = jwt.verify(msg.token, CONFIG.JWT_SECRET);
          userId = decoded.userId;
          deviceId = decoded.deviceId;

          // G-06: deviceId is a required claim for device-scoped read receipts.
          // Log only the fact, never the value -- the claim is client-controlled
          // and would be a log-injection surface (CodeQL 851).
          if (typeof deviceId !== 'string' || deviceId.length === 0) {
            console.warn('[ws] auth token carries no deviceId claim; device-scoped read receipts will be rejected');
          }

          db.updateUser(userId, { isOnline: 1, lastSeen: Date.now() });
          db.setPresence(userId, true);

          if (!onlineUsers.has(userId)) onlineUsers.set(userId, new Set());
          onlineUsers.get(userId).add(ws);
          wsMeta.set(ws, { userId, deviceId });

          authed = true;
          ws.send(JSON.stringify({ type: 'auth_ok', userId, timestamp: Date.now() }));
          broadcastPresence(userId, true);

          // 发送离线消息
          const convs = db.getConversationsByUserId(userId);
          const offline = [];
          convs.forEach(c => {
            const msgs = c.messages || [];
            msgs.forEach(m => {
              // readBy 存的是「已读的 deviceId 列表」；'*' 是 2026-11-22 批量写入的
              // “全员已读”标记，真实 deviceId 永远不会等于它。谓词见
              // src/lib/offline-replay.js —— 单用 includes(deviceId) 会把带 '*'
              // 的消息永久判成未读（实测每次 WS 认证重放 498 条）。
              if (isUnreadForDevice(m, userId, deviceId)) {
                offline.push(m);
              }
            });
          });
          if (offline.length > 0) {
            ws.send(JSON.stringify({ type: 'offline_messages', messages: offline.slice(-50), count: offline.length }));
          }

          logSecurity('ws_connect', userId, { deviceId });
          console.log(`[WS] 用户 ${sanitizeLog(userId)} 认证成功`);
        } catch {
          ws.send(JSON.stringify({ type: 'auth_failed' }));
          ws.close();
        }
        return;
      }

      // 消息处理
      switch (msg.type) {
        case 'ping':
          ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
          break;

        case 'message': {
          const { to, ciphertext, envelope, messageType, burnAfterRead, messageId, voiceDuration } = msg;
          const effectiveCiphertext = ciphertext || envelope;
          if (!to || !effectiveCiphertext) { ws.send(JSON.stringify({ type: 'error', code: 'INVALID' })); return; }

          const conv = db.getOrCreateConversation(userId, to);
          const msgId = messageId || uuidv4();
          const now = Date.now();
          const expiresAt = burnAfterRead ? now + 30_000 : null;

          const msgObj = {
            id: msgId,
            conversationId: conv.id,
            senderUserId: userId,
            senderDeviceId: deviceId,
            recipientUserId: to,
            ciphertext: effectiveCiphertext,
            envelope: envelope || null,
            messageType: messageType || 'text',
            voiceDuration: voiceDuration || null,
            isBurnAfterRead: !!burnAfterRead,
            expiresAt,
            isRead: false,
            readBy: [],
            createdAt: now
          };

          // 真正落库到 messages 表（之前只用内存 push + 空 save，消息丢失）
          db.createMessage(msgObj);

          // 通过 Mixnet 传输层发送（带延迟、填充、假消息）
          const outgoingMsg = {
            type: 'new_message',
            messageId: msgId,
            conversationId: conv.id,
            from: userId,
            fromDevice: deviceId,
            ciphertext: effectiveCiphertext,
            envelope: envelope || null,
            messageType: messageType || 'text',
            voiceDuration: voiceDuration || null,
            burnAfterRead,
            createdAt: now
          };
          
          // Mixnet 处理：填充、延迟、生成假消息
          console.log('[MSG-FLOW] Calling phase4Transport.sendMessage to=' + to + ' msgType=' + (outgoingMsg ? outgoingMsg.type : 'undefined'));

          let forwarded = false;
          if (phase4Transport) {
            phase4Transport.sendMessage(to, outgoingMsg, true);
            forwarded = true;
          } else if (mixnetTransport) {
            mixnetTransport.sendMessage(to, outgoingMsg, false);
            forwarded = true;
          }
          // 兜底：生产环境 phase4/mixnet 均关闭（EXPERIMENTAL=OFF），必须直接 sendToUser 转发，
          // 否则消息只落库不转发，在线接收方实时收不到。
          if (!forwarded) {
            sendToUser(to, outgoingMsg, ws);
          }
          const delivered = onlineUsers.has(to); // 假设最终会送达

          ws.send(JSON.stringify({ type: 'message_sent', messageId: msgId, delivered, timestamp: now }));
          break;
        }

        case 'key_exchange': {
          // 支持前端发送的格式 { ikPub, ekPub, kemCt }
          // 也支持后端格式 { payload }
          const { conversationId, ikPub, ekPub, kemCt, payload, to } = msg;
          if (!to && !conversationId) break;
          
          // 如果传了 conversationId，找出对方用户
          // fix 2026-10-25: 会话存的是 userAId/userBId，不是 participantUserId/ownerUserId。
          // 旧写法算出 undefined，被下面 `if (!recipientUserId) break;` 静默丢弃，
          // 发起方会永远停在 "establishing secure session"。
          let recipientUserId = to;
          if (!recipientUserId && conversationId) {
            recipientUserId = resolvePeerId(db.getConversationById(conversationId), userId);
          }
          if (!recipientUserId) break;
          
          const exchangeId = msg.exchangeId || uuidv4();
          const exchangePayload = payload || { ikPub, ekPub, kemCt };
          const exchange = {
            id: exchangeId,
            fromUserId: userId,
            toUserId: recipientUserId,
            fromDeviceId: deviceId,
            exchangeType: 'x3dh',
            payload: exchangePayload,
            createdAt: Date.now(),
            expiresAt: Date.now() + 5 * 60_000
          };
          db.addPendingKey(exchange);
          sendToUser(recipientUserId, {
            type: 'key_exchange_request',
            exchangeId,
            from: userId,
            fromDevice: deviceId,
            exchangeType: 'x3dh',
            conversationId,
            payload: exchangePayload,
            timestamp: Date.now()
          });
          ws.send(JSON.stringify({ type: 'key_exchange_sent', exchangeId }));
          break;
        }

        case 'key_exchange_response': {
          const { conversationId, ratchetKey, to, responsePayload, exchangeId } = msg;
          
          // 支持前端发送的 { ratchetKey }
          const payload = responsePayload || { ratchetKey };
          
          // 如果有 conversationId，找出对方（同 key_exchange：userAId/userBId，2026-10-25 fix）
          let recipientUserId = to;
          if (!recipientUserId && conversationId) {
            recipientUserId = resolvePeerId(db.getConversationById(conversationId), userId);
          }
          
          if (recipientUserId) {
            sendToUser(recipientUserId, {
              type: 'key_exchange_response',
              exchangeId,
              from: userId,
              payload,
              timestamp: Date.now()
            });
          }
          break;
        }

        case 'read_receipt': {
          // 两种载荷都收：新客户端逐条发 messageId，旧客户端发 messageIds 数组。
          const ackIds = [];
          if (typeof msg.messageId === 'string' && msg.messageId) ackIds.push(msg.messageId);
          if (Array.isArray(msg.messageIds)) {
            for (const id of msg.messageIds) {
              if (typeof id === 'string' && id) ackIds.push(id);
            }
          }
          if (ackIds.length === 0) break;
          // G-06: with no deviceId claim there is nothing to attribute the ack to.
          // Reject the batch once instead of throwing per message, so the failure
          // is visible in the log without spamming one line per acked id.
          if (typeof deviceId !== 'string' || deviceId.length === 0) {
            console.warn('[read_receipt] rejected: no deviceId claim in token');
            break;
          }
          // 旧实现改的是 getConversationsByUserId() 返回的 JSON.parse 副本，save() 又是空实现，
          // 写入被静默丢弃：生产库 readBy 至今只有 [] 与 ['*']（2026-11-24 实测）。
          const acked = [];
          // 日志不带 messageId：它是客户端给的字符串，进日志就是 log injection 面。
          // 序号只用于把同一次批量的失败对上号，不含用户数据。
          for (const [ackIndex, id] of [...new Set(ackIds)].entries()) {
            try {
              const m = db.markMessageReadByDevice(id, userId, deviceId);
              if (m) acked.push(m);
            } catch (e) {
              console.error(`[read_receipt] persist failed on ack #${ackIndex}:`, e && e.code);
            }
          }
          // 逐条回给发件人，并同时带 messageId 与 messageIds——旧客户端只读 messageIds。
          // 用 markMessageReadByDevice 返回的实体（含 senderUserId），不再扫全部会话。
          for (const m of acked) {
            sendToUser(m.senderUserId, {
              type: 'read_receipt',
              messageId: m.id,
              messageIds: [m.id],
              readBy: Array.isArray(m.readBy) ? m.readBy : [],
              readAt: Date.now(),
              isRead: !!m.isRead
            });
          }
          break;
        }

        case 'typing': {
          const { to } = msg;
          if (!to) break;
          sendToUser(to, { type: 'typing', from: userId, timestamp: Date.now() });
          break;
        }

        case 'screenshot_alert': {
          const { conversationId, messageId } = msg;
          const conv = Object.values(db.data.conversations || {}).find(c => c.id === conversationId);
          if (!conv) break;
          const toUserId = conv.userAId === userId ? conv.userBId : conv.userAId;
          const recipient = db.getUserById(toUserId);
          if (recipient?.screenshotAlert) {
            db.addScreenshotAlert({ conversationId, fromUserId: userId, toUserId, messageId });
            sendToUser(toUserId, {
              type: 'screenshot_alert',
              conversationId,
              from: userId,
              messageId,
              timestamp: Date.now()
            });
          }
          break;
        }

        case 'call_offer':
        case 'call_answer':
        case 'call_ice':
        case 'call_end': {
          const { to, ...rest } = msg;
          if (!to) break;
          sendToUser(to, { type: msg.type, from: userId, ...rest, timestamp: Date.now() });
          break;
        }

        default:
          ws.send(JSON.stringify({ type: 'error', code: 'UNKNOWN' }));
      }
    } catch (e) {
      console.error('[WS] 错误:', e.message);
      ws.send(JSON.stringify({ type: 'error' }));
    }
  });

  ws.on('close', () => {
    if (userId) {
      const sockets = onlineUsers.get(userId);
      if (sockets) {
        sockets.delete(ws);
        if (sockets.size === 0) {
          onlineUsers.delete(userId);
          db.updateUser(userId, { isOnline: 0 });
          db.setPresence(userId, false);
          broadcastPresence(userId, false);
        }
      }
      wsMeta.delete(ws);
      logSecurity('ws_disconnect', userId);
      console.log(`[WS] 用户 ${sanitizeLog(userId)} 断开`);
    }
  });
});

// ========================
// REST API
// ========================

// 健康检查
app.get('/health', (req, res) => {
  res.json({
    status: 'ok', service: 'FIBEMATE',
    version: APP_VERSION, architecture: 'zero-knowledge',
    mlkem: { backend: mlkemBackend, detail: mlkemBackendDetail || undefined },
    build: BUILD_REPORT,
    served: servedReport(BUILD_IDENTITY.commit, process.env.FIBEMATE_STATIC_ROOT),
    phases: { p1: 'zk-identity', p2: 'pir-search', p3: 'mixnet', p4: 'sphinx-nym' },
    uptime: Math.floor(process.uptime())
  });
});

// API 健康检查别名（兼容监控脚本）
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok', service: 'FIBEMATE',
    version: APP_VERSION, timestamp: new Date().toISOString(),
    mlkem: { backend: mlkemBackend, detail: mlkemBackendDetail || undefined },
    build: BUILD_REPORT,
    served: servedReport(BUILD_IDENTITY.commit, process.env.FIBEMATE_STATIC_ROOT),
    uptime: Math.floor(process.uptime())
  });
});

// 用户计数API - 公开访问（测试用户管理）
app.get('/api/users/count', authMiddleware, (req, res) => {
  try {
    const users = db.data.users || {};
    const totalUsers = Object.keys(users).length;
    // Counted by rule, not by the stored flag: every account created before
    // this rule existed was written with the flag forced on by the registration
    // handler, so reading the flag back would report testUsers === totalUsers
    // regardless of what the accounts actually are. See src/lib/test-user.js.
    const testUsers = Object.values(users).filter(u => isTestUsername(u.username)).length;
    res.json({
      totalUsers,
      testUsers,
      realUsers: totalUsers - testUsers,
      classifiedBy: 'username-rule',
      maxUsers: MAX_USERS,
      remainingSlots: Math.max(0, MAX_USERS - totalUsers),
      isFull: totalUsers >= MAX_USERS
    });
  } catch (e) {
    res.status(500).json({ error: '服务器错误' });
  }
});


// Phase 4 配置端点 — gated by flags.PHASE4
app.get('/api/nym/config', authMiddleware, (req, res) => {
  if (!flags.PHASE4) return res.status(404).json({ error: 'phase4 not available' });
  if (!phase4Transport) {
    return res.status(503).json({ error: 'Phase 4 transport not initialized' });
  }
  res.json({
    enabled: true,
    config: phase4Transport.getClientConfig(),
    stats: phase4Transport.getStats()
  });
});

// Phase 4 统计端点（管理员/调试）
app.get('/api/nym/stats', authMiddleware, (req, res) => {
  if (!phase4Transport) {
    return res.json({ enabled: false });
  }
  res.json({
    enabled: true,
    stats: phase4Transport.getStats(),
    timestamp: Date.now()
  });
});

// 获取或创建会话（发第一条消息前调用）
app.post('/api/conversations/find-or-create', authMiddleware, (req, res) => {
  const { userId } = req.body;
  if (!userId) return res.status(400).json({ error: '缺少 userId' });
  if (userId === req.user.userId) return res.status(400).json({ error: '不能和自己聊天' });
  const other = db.getUserById(userId);
  if (!other) { timingSafe404(res, false, {}, '用户不存在'); return; }
  const conv = db.getOrCreateConversation(req.user.userId, userId);
  res.json({ conversationId: conv.id, otherUser: { id: other.id, username: other.username, displayName: other.displayName, isOnline: !!other.isOnline } });
});

// ZK 匿名认证端点 (必须在标准注册之前, 防止路径前缀匹配冲突)
app.use('/api/auth', zkAnonAuth.router);
cryptoProxy(app);
sm2Proxy(app);
sm34Proxy(app);

// 注册
app.post('/api/auth/register', rateLimitMiddleware, async (req, res) => {
  try {
    const { username, password, displayName, publicKey, signedPrekey, prekeySignature } = req.body;
    if (!username || !password || !publicKey) {
      return res.status(400).json({ error: '缺少必填字段' });
    }

    // 人数限制
    const currentUsers = Object.keys(db.data.users || {}).length;
    if (currentUsers >= MAX_USERS) {
      return res.status(403).json({ error: '注册人数已达上限，暂不接受新用户' });
    }

    // 保留ID检查 - 需要邀请码
    if (RESERVED_IDS.includes(username)) {
      // fail-closed：未配置邀请码时一律拒绝保留ID注册（否则 undefined !== undefined 会放行）
      if (!ADMIN_INVITE_CODE) {
        return res.status(403).json({ error: '保留 ID 注册需要有效邀请码（未配置）' });
      }
      const inviteCode = req.body.inviteCode;
      if (inviteCode !== ADMIN_INVITE_CODE) {
        return res.status(403).json({ error: '该用户名为保留ID，需要邀请码' });
      }
    }

    if (db.getUserByUsername(username)) {
      return res.status(409).json({ error: '用户名已存在' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: '密码至少8位' });
    }

    const userId = uuidv4();
    const deviceId = uuidv4();
    const now = Date.now();

    db.createUser({
      id: userId,
      username,
      displayName: displayName || username,
      passwordHash: await bcrypt.hash(password, 12),
      publicKey,
      signedPrekey: signedPrekey || publicKey,
      prekeySignature: prekeySignature || '',
      isOnline: 0,
      hideOnlineStatus: 0,
      hideReadReceipts: 0,
      screenshotAlert: 0,
      burnAfterRead: 0,
      securityScore: 60,
      lastSeen: null,
      createdAt: now,
      isTestUser: classifyUser(username).isTest,
      updatedAt: now
    });

    db.createDevice({
      id: deviceId,
      userId,
      deviceName: req.headers['x-device-name'] || '默认设备',
      registrationId: crypto.randomInt(1, 65535),
      publicKey,
      isActive: true,
      createdAt: now,
      isTestUser: classifyUser(username).isTest,
      lastActive: now
    });

    db.setPresence(userId, false);

    const token = genToken({ id: userId, username, deviceId });
    const refreshToken = genRefreshToken({ id: userId, username, deviceId });
    logSecurity('register', userId, { username, isTestUser: classifyUser(username).isTest }, req);

    res.status(201).json({ userId, deviceId, token, refreshToken, message: '注册成功' });
  } catch (e) {
    console.error('[Auth] 注册错误:', e.message);
    res.status(500).json({ error: '服务器错误' });
  }
});

// 登录
app.post('/api/auth/login', rateLimitMiddleware, async (req, res) => {
  try {
    const { username, password, devicePublicKey } = req.body;
    if (!username || !password) return res.status(400).json({ error: '缺少用户名或密码' });

    // 账户锁定检查 (security-hotfix 2026-06-09)
    const lockStatus = checkAccountLockout(username);
    if (lockStatus.locked) {
      const min = Math.floor(lockStatus.remainingSec / 60);
      const sec = lockStatus.remainingSec % 60;
      logSecurity('login_blocked', null, { username, remainingSec: lockStatus.remainingSec }, req);
      return res.status(429).json({
        error: `账户已锁定，请 ${min} 分 ${sec} 秒后重试`,
        lockoutRemaining: (lockStatus && lockStatus.remainingSec) || 0
      });
    }

    const user = db.getUserByUsername(username);
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      recordFailedLogin(username, req.ip);
      logSecurity('login_fail', null, { username }, req);
      return res.status(401).json({ error: '用户名或密码错误' });
    }

    const parsedDevice = normalizeDeviceId(req.body.deviceId);
    if (!parsedDevice.ok) {
      return res.status(400).json({ error: 'deviceId 格式无效', code: 'E_DEVICE_ID' });
    }
    let deviceId = parsedDevice.value;

    if (deviceId) {
      const existing = db.getDeviceById(deviceId);
      if (existing && existing.userId !== user.id) {
        logSecurity('login_device_owned', user.id, { reason: 'device_owned' }, req);
        return res.status(400).json({ error: 'deviceId 已被其他账号使用', code: 'E_DEVICE_OWNED' });
      }
      if (!existing) {
        const created = db.createDeviceIfAbsent({
          id: deviceId,
          userId: user.id,
          deviceName: req.headers['x-device-name'] || '新设备',
          registrationId: crypto.randomInt(1, 65535),
          publicKey: devicePublicKey || null,
          isActive: true,
          createdAt: Date.now(),
          lastActive: Date.now()
        });
        if (!created) {
          const raced = db.getDeviceById(deviceId);
          if (!raced || raced.userId !== user.id) {
            logSecurity('login_device_owned', user.id, { reason: 'device_race' }, req);
            return res.status(400).json({ error: 'deviceId 已被其他账号使用', code: 'E_DEVICE_OWNED' });
          }
          db.touchDevice(deviceId, user.id, devicePublicKey ? { publicKey: devicePublicKey } : {});
        }
      } else {
        db.touchDevice(deviceId, user.id, devicePublicKey ? { publicKey: devicePublicKey } : {});
      }
      // Devices last seen before the cutoff are no longer counted for isRead;
      // otherwise the two 2026-08 rows would block isRead forever.
      db.deactivateStaleDevices(user.id, staleCutoff());
    } else if (devicePublicKey) {
      deviceId = uuidv4();
      db.createDevice({
        id: deviceId,
        userId: user.id,
        deviceName: req.headers['x-device-name'] || '新设备',
        registrationId: crypto.randomInt(1, 65535),
        publicKey: devicePublicKey,
        isActive: true,
        createdAt: Date.now(),
        lastActive: Date.now()
      });
    }

    // One account, one live device. Reinstalling used to leave the previous
    // rows active for 30 days; since isRead requires every active device to
    // ack, those orphan rows blocked read receipts forever (#752).
    if (deviceId) db.deactivateOtherDevices(user.id, deviceId);

    // 2FA: if user has 2FA enabled, return ticket instead of token
    if (user.twoFAEnabled) {
      const ticket = crypto.randomBytes(32).toString('hex');
      twoFATickets.set(ticket, { userId: user.id, deviceId: deviceId || '', expiresAt: Date.now() + 60000, attempts: 0 });
      resetLoginAttempts(username);
      logSecurity('login_2fa_required', user.id, { ticket: ticket.slice(0, 8) + '...' });
      return res.json({ twoFARequired: true, ticket });
    }

    const token = genToken({ id: user.id, username: user.username, deviceId: deviceId || '' });
    const refreshToken = genRefreshToken({ id: user.id, username: user.username, deviceId: deviceId || '' });
    db.updateUser(user.id, { isOnline: 1, lastSeen: Date.now() });
    db.setPresence(user.id, true);
    resetLoginAttempts(username);
    logSecurity('login', user.id, { deviceId }, req);

    res.json({
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      publicKey: user.publicKey,
      deviceId,
      token,
      refreshToken,
      securityScore: user.securityScore,
      privacySettings: {
        hideOnlineStatus: !!user.hideOnlineStatus,
        hideReadReceipts: !!user.hideReadReceipts,
        screenshotAlert: !!user.screenshotAlert,
        burnAfterRead: !!user.burnAfterRead
      }
    });
  } catch (e) {
    console.error('[Auth] 登录错误:', e.message);
    res.status(500).json({ error: '服务器错误' });
  }
});

// 更新公钥（登录后客户端生成密钥对并上传）
app.post('/api/auth/update-keys', authMiddleware, rateLimitMiddleware, (req, res) => {
  const { publicKey, signedPrekey, signedPreKey, prekeySignature, signedPreKeySignature, identitySigningKey, gmPublicKey, hybridKeyId, hybridBundleHex, hybridMode } = req.body;
  const updates = {};
  if (publicKey) {
    updates.publicKey = publicKey;
    const spk = signedPreKey || signedPrekey;
    updates.signedPrekey = spk || publicKey;
    updates.prekeySignature = prekeySignature || signedPreKeySignature || '';
  }
  if (identitySigningKey) updates.identitySigningKey = identitySigningKey;
  if (signedPreKeySignature) updates.signedPreKeySignature = signedPreKeySignature;
  if (gmPublicKey) updates.gmPublicKey = gmPublicKey;
  // Hybrid PQ advertisement (X25519 + ML-KEM-768 responder bundle) — additive
  if (hybridKeyId) updates.hybridKeyId = hybridKeyId;
  if (hybridBundleHex) updates.hybridBundleHex = hybridBundleHex;
  if (hybridMode) updates.hybridMode = hybridMode;
  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ error: '缺少公钥字段（publicKey 或 gmPublicKey）' });
  }
  db.updateUser(req.user.userId, updates);
  // 同步更新设备公钥
  if (req.user.deviceId && db.data.devices[req.user.userId]) {
    const dev = db.data.devices[req.user.userId][req.user.deviceId];
    if (dev) { dev.publicKey = publicKey; db.save(); }
  }
  logSecurity('update_keys', req.user.userId);
  res.json({ success: true, message: '公钥已更新' });
});

// ═══════════════════════════════════════════════════════
//  2FA — TOTP (RFC 6238) routes
// ═══════════════════════════════════════════════════════

// Enrolment is open: /api/auth/2fa/verify-login carries the deviceId that
// the first factor validated and registered, so a 2FA account keeps device
// scoped read receipts. See test/2fa-device-id.test.js for the end-to-end proof.

// Verify 2FA credential without performing sensitive operations.
// Returns { ok: true, consumeRecovery?: number } on success, { ok: false } on failure.
// Caller is responsible for consuming the recovery code index and performing db.updateUser.
function verify2FACredential(user, code, recoveryCode) {
  if (typeof recoveryCode === 'string' && recoveryCode.length > 0) {
    // Keyed HMAC over every stored entry, constant-time, no early return. Legacy
    // plaintext entries still verify; `recoveryWasLegacy` tells the caller to
    // replace that one with a hash after the login succeeds (#772).
    const result = verifyRecoveryCode(recoveryCode, user.twoFARecoveryCodes || []);
    if (!result.ok) return { ok: false };
    return { ok: true, consumeRecovery: result.index, recoveryWasLegacy: result.legacy };
  }
  if (typeof code === 'string' && code.length > 0) {
    const stored = readSecret(user.twoFASecret, user.id);
    // codeql[js/user-controlled-bypass] The value in the condition is the stored key material read back from the database, not the request body: readSecret returns null on any decrypt failure and the branch refuses. Reporting this as a user-controlled bypass is a taint artefact of reading the row inside the same function that later calls db.updateUser.
    if (!stored || !stored.secret) {
      // Never compare the code against a ciphertext. A row we cannot decrypt is a
      // refusal, not a secret.
      logSecurity('2fa_secret_unreadable', user.id, { reason: stored ? 'decrypt' : 'missing' });
      return { ok: false };
    }
    // codeql[js/user-controlled-bypass] This condition IS the TOTP check: verify() compares the expected and supplied HOTP with crypto.timingSafeEqual over a 30s window, so it cannot be satisfied without the current code. The suppression covers the interprocedural taint that reaches the caller's db.updateUser, not a real bypass.
    if (!totpVerify(stored.secret, code, { window: 1 })) return { ok: false };
    return {
      ok: true,
      upgradeSecret: stored.encrypted ? null : encryptSecret(stored.secret, user.id)
    };
  }
  return { ok: false };
}

// GET /api/auth/2fa/status — check if 2FA is enabled
app.get('/api/auth/2fa/status', authMiddleware, rateLimitMiddleware, (req, res) => {
  const user = db.getUserById(req.user.userId);
  res.json({ enabled: !!(user && user.twoFAEnabled) });
});

// POST /api/auth/2fa/enable — step 1: generate secret, return for QR
app.post('/api/auth/2fa/enable', authMiddleware, rateLimitMiddleware, (req, res) => {
  const user = db.getUserById(req.user.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  if (user.twoFAEnabled) return res.status(409).json({ error: '2FA 已启用' });

  const secret = generateSecret();
  const uri = totpUri(secret, user.username || 'user', 'FIBEMATE');
  // Store the secret encrypted at rest (not yet enabled — confirm-enable flips the
  // flag). The plaintext goes to the caller once, for the QR code (#773).
  db.updateUser(user.id, { twoFASecret: encryptSecret(secret, user.id), twoFAEnabled: false });

  logSecurity('2fa_enable_init', user.id);
  res.json({ secret, uri });
});

// POST /api/auth/2fa/confirm-enable — step 2: verify first code, enable 2FA
app.post('/api/auth/2fa/confirm-enable', authMiddleware, rateLimitMiddleware, (req, res) => {
  const { code } = req.body;
  if (!code) return res.status(400).json({ error: '请输入验证码' });

  const user = db.getUserById(req.user.userId);
  if (!user || !user.twoFASecret) return res.status(400).json({ error: '请先调用 enable 获取密钥' });
  if (user.twoFAEnabled) return res.status(409).json({ error: '2FA 已启用' });

  const result = verify2FACredential(user, code, null);
  if (!result.ok) {
    logSecurity('2fa_confirm_fail', user.id);
    return res.status(401).json({ error: '验证码错误' });
  }

  // Verification succeeded, so the row decrypts. Re-seal it anyway: enable() may have
  // written a legacy plaintext secret on a host that predates this code.
  const stored = readSecret(user.twoFASecret, user.id);
  const sealed = stored && stored.secret ? encryptSecret(stored.secret, user.id) : user.twoFASecret;

  const recoveryCodes = generateRecoveryCodes(10);
  db.updateUser(user.id, {
    twoFAEnabled: true,
    twoFASecret: sealed,
    twoFARecoveryCodes: recoveryCodes.map((c) => hashRecoveryCode(c))
  });

  logSecurity('2fa_enabled', user.id);
  res.json({ enabled: true, recoveryCodes });
});

// POST /api/auth/2fa/disable — disable 2FA (requires TOTP code or recovery code)
app.post('/api/auth/2fa/disable', authMiddleware, rateLimitMiddleware, (req, res) => {
  const { code, recoveryCode } = req.body;
  const user = db.getUserById(req.user.userId);
  if (!user || !user.twoFAEnabled) return res.status(400).json({ error: '2FA 未启用' });

  // verify2FACredential performs constant-time matching and TOTP verification internally.
  const result = verify2FACredential(user, code, recoveryCode);
  if (!result.ok) {
    logSecurity('2fa_disable_fail', user.id);
    return res.status(401).json({ error: '验证码或恢复码错误' });
  }

  if (result.consumeRecovery !== undefined) {
    const codes = [...(user.twoFARecoveryCodes || [])];
    if (result.recoveryWasLegacy) codes[result.consumeRecovery] = hashRecoveryCode(recoveryCode);
    codes.splice(result.consumeRecovery, 1);
    db.updateUser(user.id, { twoFARecoveryCodes: codes });
  }

  db.updateUser(user.id, { twoFAEnabled: false, twoFASecret: null, twoFARecoveryCodes: [] });
  logSecurity('2fa_disabled', user.id);
  res.json({ enabled: false });
});

// POST /api/auth/2fa/verify-login — verify TOTP during login (no authMiddleware)
app.post('/api/auth/2fa/verify-login', rateLimitMiddleware, (req, res) => {
  const { ticket, code, recoveryCode } = req.body;
  if (!ticket || (!code && !recoveryCode)) {
    return res.status(400).json({ error: '缺少 ticket 或验证码' });
  }

  const ticketData = twoFATickets.get(ticket);
  if (!ticketData || ticketData.expiresAt < Date.now()) {
    twoFATickets.delete(ticket);
    return res.status(401).json({ error: 'ticket 已过期，请重新登录' });
  }

  const user = db.getUserById(ticketData.userId);
  if (!user || !user.twoFAEnabled) {
    twoFATickets.delete(ticket);
    return res.status(400).json({ error: '2FA 未启用' });
  }

  // verify2FACredential performs constant-time matching and TOTP verification internally.
  const result = verify2FACredential(user, code, recoveryCode);
  if (!result.ok) {
    ticketData.attempts++;
    if (ticketData.attempts >= 3) {
      twoFATickets.delete(ticket);
      logSecurity('2fa_verify_fail_locked', user.id, { attempts: ticketData.attempts });
      return res.status(429).json({ error: '验证失败次数过多，请重新登录' });
    }
    logSecurity('2fa_verify_fail', user.id, { attempts: ticketData.attempts });
    return res.status(401).json({ error: '验证码或恢复码错误' });
  }

  if (result.consumeRecovery !== undefined) {
    const codes = [...(user.twoFARecoveryCodes || [])];
    if (result.recoveryWasLegacy) codes[result.consumeRecovery] = hashRecoveryCode(recoveryCode);
    codes.splice(result.consumeRecovery, 1);
    db.updateUser(user.id, { twoFARecoveryCodes: codes });
  }

  if (result.upgradeSecret) {
    db.updateUser(user.id, { twoFASecret: result.upgradeSecret });
  }

  // Success — issue real tokens
  twoFATickets.delete(ticket);
  // The first factor already validated and registered the device, and the
  // ticket carries that id. A client may also resend it here; ownership is
  // re-checked because the row could have changed hands between the two steps.
  let resolvedDeviceId = ticketData.deviceId || '';
  const bodyDevice = normalizeDeviceId(req.body.deviceId);
  if (!bodyDevice.ok) {
    logSecurity('2fa_login_device_invalid', user.id, { reason: 'device_id_format' }, req);
    return res.status(400).json({ error: 'deviceId 格式无效', code: 'E_DEVICE_ID' });
  }
  if (bodyDevice.value) {
    const existing = db.getDeviceById(bodyDevice.value);
    if (existing && existing.userId !== user.id) {
      logSecurity('2fa_login_device_owned', user.id, { reason: 'device_owned' }, req);
      return res.status(400).json({ error: 'deviceId 已被其他账号使用', code: 'E_DEVICE_OWNED' });
    }
    if (!existing) {
      db.createDeviceIfAbsent({
        id: bodyDevice.value,
        userId: user.id,
        deviceName: req.headers['x-device-name'] || '新设备',
        registrationId: crypto.randomInt(1, 65535),
        publicKey: null,
        isActive: true,
        createdAt: Date.now(),
        lastActive: Date.now()
      });
    } else {
      db.touchDevice(bodyDevice.value, user.id, {});
    }
    resolvedDeviceId = bodyDevice.value;
  }
  if (!resolvedDeviceId) {
    // Neither step supplied a device. Mint one rather than issue a device-less
    // token: the client receives it in the response and uses it from then on.
    resolvedDeviceId = uuidv4();
    db.createDeviceIfAbsent({
      id: resolvedDeviceId,
      userId: user.id,
      deviceName: req.headers['x-device-name'] || '新设备',
      registrationId: crypto.randomInt(1, 65535),
      publicKey: null,
      isActive: true,
      createdAt: Date.now(),
      lastActive: Date.now()
    });
  }
  const token = genToken({ id: user.id, username: user.username, deviceId: resolvedDeviceId });
  const refreshToken = genRefreshToken({ id: user.id, username: user.username, deviceId: resolvedDeviceId });
  db.updateUser(user.id, { isOnline: 1, lastSeen: Date.now() });
  db.setPresence(user.id, true);
  logSecurity('2fa_login', user.id, { deviceId: resolvedDeviceId });

  res.json({
    userId: user.id,
    username: user.username,
    displayName: user.displayName,
    publicKey: user.publicKey,
    deviceId: resolvedDeviceId,
    token,
    refreshToken,
    securityScore: user.securityScore,
    privacySettings: {
      hideOnlineStatus: !!user.hideOnlineStatus,
      hideReadReceipts: !!user.hideReadReceipts,
      screenshotAlert: !!user.screenshotAlert,
      burnAfterRead: !!user.burnAfterRead
    }
  });
});

// 搜索用户（必须放在 /:userId 前面，避免被误匹配）
app.get('/api/users/search', authMiddleware, (req, res) => {
  try {
    const { q } = req.query;
    if (!q || q.length < 2) return res.status(400).json({ error: '搜索词至少2字符' });
    const users = Object.values(db.data.users)
      .filter(u => {
        if (u.id === req.user.userId) return false;
        const uname = u.username || '';
        const dname = u.displayName || '';
        return uname.includes(q) || dname.includes(q);
      })
      .slice(0, 20)
      .map(u => ({ id: u.id, username: u.username || '', displayName: u.displayName || '', isAnonymous: !!u.isAnonymous, isOnline: !!u.isOnline }));
    res.json({ users });
  } catch (e) {
    console.error('[Search] 错误:', e.message);
    res.status(500).json({ error: '搜索失败' });
  }
});

// 获取用户信息
app.get('/api/users/:userId', authMiddleware, (req, res) => {
  const user = db.getUserById(req.params.userId);
  if (!user) { timingSafe404(res, false, {}, '用户不存在'); return; }
  res.json({
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    publicKey: user.publicKey,
    isOnline: !!user.isOnline,
    lastSeen: user.lastSeen
  });
});

// 获取公钥
// 异步 X3DH 预密钥 bundle — Alice 离线时从服务器获取 Bob 的密钥
app.get('/api/users/:userId/keys', authMiddleware, (req, res) => {
  const user = db.getUserById(req.params.userId);
  if (!user) { timingSafe404(res, false, {}, '用户不存在'); return; }

  // 消耗一个 OPK（如果有的话）
  let oneTimePreKey = null;
  try {
    const { opkCache } = require('./opk-server');
    const cache = opkCache[req.params.userId] || [];
    const opk = cache.find(k => k.status === 'available');
    if (opk) {
      opk.status = 'used';
      opk.usedBy = req.user.userId;
      opk.usedAt = Date.now();
      oneTimePreKey = { keyId: opk.keyId, publicKey: opk.publicKey };
      // 持久化
      try {
        db._db.prepare(`UPDATE one_time_prekeys SET status='used', used_by=?, used_at=? WHERE id=?`)
          .run(req.user.userId, Date.now(), `${req.params.userId}_${opk.keyId}`);
      } catch (_) {}
    }
  } catch (e) {
    console.warn('[keys] OPK consume failed:', e.message);
  }

  res.json({
    userId: user.id,
    username: user.username,
    displayName: user.displayName,
    identityKey: user.publicKey,
    identitySigningKey: user.identitySigningKey || null,
    signedPrekey: user.signedPrekey,
    signedPrekeySignature: user.prekeySignature,
    signedPreKeySignature: user.signedPreKeySignature || user.prekeySignature || null,
    oneTimePreKey,          //  { keyId, publicKey } 或 null
    gmPublicKey: user.gmPublicKey || null,
    gmKeyFingerprint: user.gmPublicKey ? simpleFingerprint(user.gmPublicKey) : null,
    // Hybrid PQ advertisement (if responder uploaded one)
    hybridKeyId: user.hybridKeyId || null,
    hybridBundleHex: user.hybridBundleHex || null,
    hybridMode: user.hybridMode || null,
    isOnline: !!user.isOnline
  });
});

// 联系人列表（含 pending 状态）
app.get('/api/contacts', authMiddleware, (req, res) => {
  const contacts = db.getContacts(req.user.userId, true).map(c => {
    const otherId = c.userId === req.user.userId ? c.contactUserId : c.userId;
    const other = db.getUserById(otherId);
    return other ? { id: other.id, username: other.username, displayName: other.displayName, isOnline: !!other.isOnline, contactStatus: c.status } : null;
  }).filter(Boolean);
  res.json({ contacts });
});

// 添加联系人
app.post('/api/contacts', authMiddleware, (req, res) => {
  const { userId } = req.body;
  if (!userId || userId === req.user.userId) return res.status(400).json({ error: '无效ID' });
  if (!db.getUserById(userId)) { timingSafe404(res, false, {}, '用户不存在'); return; }
  const existing = db.getContacts(req.user.userId, true).find(c => c.contactUserId === userId || c.userId === userId);
  if (existing) return res.status(409).json({ error: '已是联系人或已发送请求' });
  // 请求者: pending；被请求者: pending
  db.addContact(req.user.userId, userId, 'pending');
  db.addContact(userId, req.user.userId, 'pending');
  logSecurity('contact_add', req.user.userId, { addedUserId: userId });
  res.json({ success: true, status: 'pending' });
});

// 接受/拒绝联系人请求
app.put('/api/contacts/:userId', authMiddleware, (req, res) => {
  const { status } = req.body; // 'accepted' | 'rejected'
  if (!['accepted', 'rejected'].includes(status)) return res.status(400).json({ error: '无效状态' });
  const otherId = req.params.userId;
  const contact = db.getContacts(req.user.userId, true).find(c => c.contactUserId === otherId || c.userId === otherId);
  if (!contact) { timingSafe404(res, false, {}, '联系人请求不存在'); return; }
  if (contact.status !== 'pending') return res.status(400).json({ error: '联系人状态不是 pending' });
  db.updateContactStatus(req.user.userId, otherId, status);
  db.updateContactStatus(otherId, req.user.userId, status);
  logSecurity('contact_' + status, req.user.userId, { otherUserId: otherId });
  res.json({ success: true, status });
});

// 会话列表
app.get('/api/conversations', authMiddleware, (req, res) => {
  const convs = db.getConversationsByUserId(req.user.userId);
  const result = convs.map(conv => {
    const otherId = conv.userAId === req.user.userId ? conv.userBId : conv.userAId;
    const other = db.getUserById(otherId);
    const msgs = conv.messages || [];
    const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
    const legacyUnread = conv.userAId === req.user.userId ? (conv.unreadCountA || 0) : (conv.unreadCountB || 0);
    // Device-scoped on purpose: the stored counters only go up, and isRead waits
    // for every device inside the 30-day window. A reinstalled app leaves the old
    // device "active", so a badge derived from isRead or the counter would never
    // clear. The count is what *this* device still has to ack.
    const device = req.user.deviceId ? db.getDeviceById(req.user.deviceId) : null;
    const unreadCount = countUnreadForDevice(
      msgs, req.user.userId, req.user.deviceId, legacyUnread,
      device ? device.createdAt : 0
    );
    return {
      id: conv.id,
      otherUser: other ? { id: other.id, username: other.username, displayName: other.displayName, isOnline: !!other.isOnline } : null,
      lastMessage: lastMsg ? { id: lastMsg.id, ciphertext: lastMsg.ciphertext, type: lastMsg.messageType, createdAt: lastMsg.createdAt, burnAfterRead: !!lastMsg.isBurnAfterRead } : null,
      lastMessageAt: conv.lastMessageAt,
      unreadCount,
      createdAt: conv.createdAt
    };
  });
  res.json({ conversations: result.filter(c => c.otherUser !== null) });
});

// 消息历史
app.get('/api/conversations/:conversationId/messages', authMiddleware, (req, res) => {
  const conv = Object.values(db.data.conversations || {}).find(c => c.id === req.params.conversationId);
  if (!conv || (conv.userAId !== req.user.userId && conv.userBId !== req.user.userId)) {
    return res.status(403).json({ error: '无权访问' });
  }
  const { before, limit = 50 } = req.query;
  let msgs = [...(conv.messages || [])].sort((a, b) => a.createdAt - b.createdAt);
  if (before) msgs = msgs.filter(m => m.createdAt < parseInt(before));
  const result = msgs.slice(-parseInt(limit));
  db.markMessagesRead(req.params.conversationId, req.user.userId, req.user.deviceId || '');
  res.json({ messages: result });
});

// 语音文件上传（加密存储）
app.post('/api/upload/voice', authMiddleware, (req, res) => {
  const { audio, mimeType } = req.body;
  if (!audio) return res.status(400).json({ error: '缺少音频数据' });
  try {
    // 解析 data URL: data:audio/webm;base64,...
    const matches = audio.match(/^data:([^;]+);base64,(.+)$/);
    if (!matches) return res.status(400).json({ error: '格式无效' });
    const ext = matches[1].includes('webm') ? 'webm' : matches[1].includes('ogg') ? 'ogg' : 'mp3';
    const buffer = Buffer.from(matches[2], 'base64');
    const fileId = uuidv4() + '.' + ext;
    const encrypted = encryptBuffer(buffer);
    fs.writeFileSync(path.join(VOICE_DIR, fileId), encrypted);
    const voiceUrl = `/voice/${fileId}`;
    console.log(`[Voice] 上传并加密成功: ${fileId} (${(buffer.length/1024).toFixed(1)}KB)`);
    res.json({ url: voiceUrl, size: buffer.length });
  } catch (e) {
    console.error('[Voice] 上传失败:', e.message);
    res.status(500).json({ error: '上传失败' });
  }
});

// 发送消息 (REST备选)
app.post('/api/messages', authMiddleware, rateLimitMiddleware, (req, res) => {
  const { conversationId, ciphertext, content, envelope, messageType, burnAfterRead } = req.body;
  const conv = Object.values(db.data.conversations || {}).find(c => c.id === conversationId);
  if (!conv || (conv.userAId !== req.user.userId && conv.userBId !== req.user.userId)) {
    return res.status(403).json({ error: '无权访问' });
  }
  const effectiveCiphertext = ciphertext || content || envelope;
  const toUserId = conv.userAId === req.user.userId ? conv.userBId : conv.userAId;
  const msgId = uuidv4();
  const now = Date.now();
  const msgObj = {
    id: msgId,
    conversationId,
    senderUserId: req.user.userId,
    senderDeviceId: req.user.deviceId,
    recipientUserId: toUserId,
    ciphertext: effectiveCiphertext,
    envelope: envelope || null,
    messageType: messageType || 'text',
    isBurnAfterRead: !!burnAfterRead,
    expiresAt: burnAfterRead ? now + 30_000 : null,
    isRead: false,
    readBy: [],
    createdAt: now
  };
  // 真正落库到 messages 表
  db.createMessage(msgObj);

  sendToUser(toUserId, {
    type: 'new_message',
    messageId: msgId,
    conversationId,
    from: req.user.userId,
    ciphertext: effectiveCiphertext,
    envelope: envelope || null,
    messageType: messageType || 'text',
    burnAfterRead,
    createdAt: now
  }, null);

  // 观察项：在线用户命中（仅日志用，不改变投递路径；实际投递见 sendToUser）
  const pushed = onlineUsers && onlineUsers.has(toUserId);
  console.log('[Messages] POST /api/messages pushed=' + pushed);

  res.status(201).json({ messageId: msgId, createdAt: now });
});

// 隐私设置
app.get('/api/privacy', authMiddleware, (req, res) => {
  const user = db.getUserById(req.user.userId);
  res.json({
    hideOnlineStatus: !!user?.hideOnlineStatus,
    hideReadReceipts: !!user?.hideReadReceipts,
    screenshotAlert: !!user?.screenshotAlert,
    burnAfterRead: !!user?.burnAfterRead,
    securityScore: user?.securityScore || 0
  });
});

app.put('/api/privacy', authMiddleware, (req, res) => {
  const { hideOnlineStatus, hideReadReceipts, screenshotAlert, burnAfterRead } = req.body;
  let score = 50;
  if (hideOnlineStatus) score += 15;
  if (hideReadReceipts) score += 10;
  if (screenshotAlert) score += 15;
  if (burnAfterRead) score += 10;
  db.updateUser(req.user.userId, {
    hideOnlineStatus: !!hideOnlineStatus,
    hideReadReceipts: !!hideReadReceipts,
    screenshotAlert: !!screenshotAlert,
    burnAfterRead: !!burnAfterRead,
    securityScore: score,
    updatedAt: Date.now()
  });
  logSecurity('privacy_change', req.user.userId, { hideOnlineStatus, hideReadReceipts, screenshotAlert, burnAfterRead });
  res.json({ success: true, securityScore: score });
});

// 安全仪表盘
app.get('/api/security/dashboard', authMiddleware, (req, res) => {
  const user = db.getUserById(req.user.userId);
  const devices = db.getDevicesByUserId(req.user.userId);
  const logs = db.getSecurityLogs(req.user.userId, 10);

  const scoreItems = [
    { label: '端到端加密', value: '已开启', status: 'good' },
    { label: '生物识别解锁', value: '已开启', status: 'good' },
    { label: '隐私面具', value: user?.hideOnlineStatus ? '已开启' : '未开启', status: user?.hideOnlineStatus ? 'good' : 'warn' },
    { label: '阅后即焚', value: user?.burnAfterRead ? '已开启' : '未开启', status: user?.burnAfterRead ? 'good' : 'warn' },
    { label: '截图告警', value: user?.screenshotAlert ? '已开启' : '未开启', status: user?.screenshotAlert ? 'good' : 'warn' },
    { label: '活跃设备', value: devices.length + ' 个', status: devices.length <= 3 ? 'good' : 'warn' },
  ];

  res.json({
    securityScore: user?.securityScore || 0,
    scoreItems,
    activeSessions: onlineUsers.has(req.user.userId) ? onlineUsers.get(req.user.userId).size : 0,
    deviceCount: devices.length,
    recentActivity: logs.map(l => ({ event: l.event, ip: l.ip, time: new Date(l.createdAt).toLocaleString('zh-CN') }))
  });
});

// 删除账户
app.delete('/api/account', authMiddleware, async (req, res) => {
  const { password } = req.body;
  const user = db.getUserById(req.user.userId);
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return res.status(401).json({ error: '密码错误' });
  }
  // SQLite 真实删除 + 内存缓存同步清理（修复历史 bug：此前只删内存缓存，
  // 未执行 SQLite DELETE，导致用户「删不掉」重新登录又读回）
  db.deleteUser(req.user.userId);
  logSecurity('account_delete', req.user.userId, { permanent: true });
  res.json({ success: true, message: '所有数据已永久删除' });
});

// 待处理密钥交换
app.get('/api/keys/pending', authMiddleware, (req, res) => {
  const keys = db.getPendingKeys(req.user.userId);
  res.json({ exchanges: keys });
});

// ========================
// 定期清理
// ========================
setInterval(() => {
  const now = Date.now();
  const THRESHOLD = 30 * 1000; // 30秒以上的阅后即焚消息删除

  Object.values(db.data.conversations || {}).forEach(conv => {
    const before = conv.messages?.length;
    conv.messages = (conv.messages || []).filter(m => {
      if (m.isBurnAfterRead && m.expiresAt && m.expiresAt < now) return false;
      return true;
    });
    if (conv.messages?.length !== before) db.save();
  });

  // 删除过期密钥交换
  const keys = db.data.pendingKeys || {};
  let changed = false;
  Object.keys(keys).forEach(k => {
    if (keys[k].expiresAt < now) { delete keys[k]; changed = true; }
  });
  if (changed) db.save();

}, 30_000);

// ========================
// ZK 匿名身份认证路由
// ========================
// ZK Auth v2 routes — gated by flags.ZK_AUTH
if (flags.ZK_AUTH) {
  const zkRegV2Routes = require('../experimental/zk-auth/zk-register-v2');
  app.use('/api/auth', zkRegV2Routes);
}
const smsRoutes = require('./sms-routes')(CONFIG.JWT_SECRET);
app.use('/api/sms', smsRoutes);

// ========================
// Phase 2: 私密发现路由 (Bloom Filter PIR) — gated by flags.PIR
// ========================
const pirSearchRoutes = flags.PIR ? require('../experimental/pir/pir-search') : null;

// ========================
// Mixnet 配置 API
// ========================
// Mixnet 配置 API — gated by flags.MIXNET
app.get('/api/mixnet/config', authMiddleware, (req, res) => {
  if (!flags.MIXNET) return res.status(404).json({ error: 'mixnet not available' });
  res.json({
    padding: {
      enabled: true,
      messageSize: MIXNET_CONFIG.PAD_MESSAGE_SIZE,
      blockSize: MIXNET_CONFIG.PAD_BLOCK_SIZE,
    },
    coverTraffic: {
      enabled: true,
      rate: MIXNET_CONFIG.COVER_TRAFFIC_RATE,
    },
    delay: {
      minMs: MIXNET_CONFIG.DELAY_MIN_MS,
      maxMs: MIXNET_CONFIG.DELAY_MAX_MS,
    },
    batching: {
      enabled: true,
      windowMs: MIXNET_CONFIG.BATCH_WINDOW_MS,
      maxSize: MIXNET_CONFIG.BATCH_MAX_SIZE,
    },
  });
});

// PIR search routes — gated by flags.PIR
if (flags.PIR) {
  app.use('/api/search', authMiddleware, pirSearchRoutes(db));
}

// Nexus Community API — gated by flags.NEXUS
if (flags.NEXUS) {
  const integrateNexus = require("../experimental/nexus/nexus-integration");
  app.use('/api/nexus', authMiddleware);
  integrateNexus(app);
}

// ========================
// 启动
// ========================

// ========================
// ML-KEM-768 API (FIPS 203 verified C code via native addon)
// ========================

app.post('/api/mlkem/keygen', authMiddleware, (req, res) => {
  try {
    const [pk, sk] = mlkem.keygen();
    res.json({ publicKey: pk.toString('hex'), secretKey: sk.toString('hex') });
  } catch (err) {
    res.status(500).json({ error: 'keygen failed: ' + err.message });
  }
});

app.post('/api/mlkem/encaps', authMiddleware, (req, res) => {
  try {
    const { publicKey } = req.body;
    if (!publicKey) return res.status(400).json({ error: 'missing publicKey' });
    const pk = parseHexBytes(publicKey);
    if (!pk) return res.status(400).json({ error: 'publicKey must be a hex string' });
    if (pk.length !== MLKEM768_BYTES.publicKey) {
      return res.status(400).json({ error: `publicKey must be ${MLKEM768_BYTES.publicKey} bytes, got ${pk.length}` });
    }
    const [ct, ss] = mlkem.encaps(pk);
    res.json({ ciphertext: ct.toString('hex'), sharedSecret: ss.toString('hex') });
  } catch (err) {
    res.status(500).json({ error: 'encaps failed: ' + err.message });
  }
});

app.post('/api/mlkem/decaps', authMiddleware, (req, res) => {
  try {
    const { ciphertext, secretKey } = req.body;
    if (!ciphertext || !secretKey) return res.status(400).json({ error: 'missing ciphertext or secretKey' });
    const ct = parseHexBytes(ciphertext);
    if (!ct) return res.status(400).json({ error: 'ciphertext must be a hex string' });
    if (ct.length !== MLKEM768_BYTES.ciphertext) {
      return res.status(400).json({ error: `ciphertext must be ${MLKEM768_BYTES.ciphertext} bytes, got ${ct.length}` });
    }
    const sk = parseHexBytes(secretKey);
    if (!sk) return res.status(400).json({ error: 'secretKey must be a hex string' });
    if (sk.length !== MLKEM768_BYTES.secretKey) {
      return res.status(400).json({ error: `secretKey must be ${MLKEM768_BYTES.secretKey} bytes, got ${sk.length}` });
    }
    const ss = mlkem.decaps(ct, sk);
    res.json({ sharedSecret: ss.toString('hex') });
  } catch (err) {
    res.status(500).json({ error: 'decaps failed: ' + err.message });
  }
});

// Test endpoint (no auth required for quick testing)
app.post('/api/mlkem/register', authMiddleware, (req, res) => {
  try {
    var pk = req.body.publicKeyHex, uid = req.user.userId || req.user.sub;
    if (!pk || pk.length !== 2368) return res.status(400).json({error:'Invalid key'});
    db.updateUser(uid, {mlkemPublicKey: pk});
    console.log('[ML-KEM] Registered key for', uid);
    res.json({status:'ok', userId: uid});
  } catch(e) { res.status(500).json({error:e.message}); }
});

app.get('/api/mlkem/public-key/:userId', authMiddleware, (req, res) => {
  const u = db.getUserById(req.params.userId);
  timingSafe404(res, !!(u && u.mlkemPublicKey),
    {userId: req.params.userId, mlkemPublicKey: u?.mlkemPublicKey},
    'No key');
});

app.get('/api/mlkem/test', (req, res) => {
  try {
    const [pk, sk] = mlkem.keygen();
    const [ct, ss1] = mlkem.encaps(pk);
    const ss2 = mlkem.decaps(ct, sk);
    res.json({
      status: 'ok',
      pk_bytes: pk.length,
      sk_bytes: sk.length,
      ct_bytes: ct.length,
      ss_bytes: ss1.length,
      backend: mlkemBackend,
      roundTrip: Buffer.compare(ss1, ss2) === 0
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Auth guard for CPU-intensive batch test endpoints
// Fix 2026-09-02: token moved from query string to header — query tokens leak into
// access logs / referrers. Accepts `x-batch-test-token` or `Authorization: Bearer <token>`.
const batchTestAuth = (req, res, next) => {
  const token = req.headers['x-batch-test-token'] ||
    (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim() : null);
  if (!token || token !== process.env.BATCH_TEST_TOKEN) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
};

// Batch KAT test endpoint — processes multiple rounds server-side
// Avoids client-side concurrency overload and Nginx rate limiting
app.get('/api/mlkem/test-batch', batchTestAuth, (req, res) => {
  try {
    const count = Math.min(parseInt(req.query.count) || 20, 50000);
    const results = [];
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < count; i++) {
      const [pk, sk] = mlkem.keygen();
      const [ct, ss1] = mlkem.encaps(pk);
      const ss2 = mlkem.decaps(ct, sk);
      results.push({
        round: req.query.offset ? parseInt(req.query.offset) + i : i,
        pass: Buffer.compare(ss1, ss2) === 0
      });
    }
    const totalNs = Number(process.hrtime.bigint() - t0);
    const totalMs = parseFloat((totalNs / 1e6).toFixed(1));
    const avgMsPerRound = parseFloat((totalMs / count).toFixed(2));
    res.json({ status: 'ok', count, totalMs, avgMsPerRound, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
// Pure JS (ml-kem-768.js) test-batch endpoint — same logic, no C addon dependency
app.get('/api/mlkem/test-batch-purejs', batchTestAuth, (req, res) => {
  try {
    const count = Math.min(parseInt(req.query.count) || 100, 50000);
    const results = [];
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < count; i++) {
      const { publicKey, secretKey } = mlkemPureJS.generateKeypair();
      const { ciphertext, sharedSecret: ss1 } = mlkemPureJS.encapsulate(publicKey);
      const ss2 = mlkemPureJS.decapsulate(secretKey, ciphertext);
      const ss1Buf = Buffer.from(ss1);
      const ss2Buf = Buffer.from(ss2);
      results.push({
        round: req.query.offset ? parseInt(req.query.offset) + i : i,
        pass: Buffer.compare(ss1Buf, ss2Buf) === 0
      });
    }
    const totalNs = Number(process.hrtime.bigint() - t0);
    const totalMs = parseFloat((totalNs / 1e6).toFixed(1));
    const avgMsPerRound = parseFloat((totalMs / count).toFixed(2));
    res.json({ status: 'ok', count, totalMs, avgMsPerRound, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// A production process must not start with a missing or 0644 TOTP master key: it would
// either fail every 2FA login later or silently use an ephemeral key that vanishes on
// restart. Assert here, before the port opens, so pm2 marks the release as failed (#773).
try {
  assertKeyringReady();
} catch (e) {
  console.error(`[FATAL] 2FA keyring: ${e.message}`);
  process.exit(1);
}

server.listen(CONFIG.PORT, '127.0.0.1', () => {
  console.log('');
  console.log('═══════════════════════════════════════════════');
  console.log('  🔒  FIBEMATE Backend Server');
  console.log('═══════════════════════════════════════════════');
  console.log(`  HTTP:      http://127.0.0.1:${CONFIG.PORT}`);
  console.log(`  WebSocket: ws://127.0.0.1:${CONFIG.PORT}/ws`);
  console.log(`  Health:    http://127.0.0.1:${CONFIG.PORT}/health`);
  console.log(`  架构:      服务器零知识`);
  console.log('═══════════════════════════════════════════════');
  console.log('');
  console.log('[Init] REST API:');
  console.log('  POST   /api/auth/register       注册');
  console.log('  POST   /api/auth/login          登录');
  console.log('  GET    /api/users/:id/keys      获取公钥');
  console.log('  GET    /api/users/search?q=     搜索用户');
  console.log('  GET    /api/contacts           联系人列表');
  console.log('  POST   /api/contacts           添加联系人');
  console.log('  GET    /api/conversations      会话列表');
  console.log('  GET    /api/conversations/:id  消息历史');
  console.log('  POST   /api/messages            发送消息');
  console.log('  GET    /api/privacy            隐私设置');
  console.log('  PUT    /api/privacy            更新隐私');
  console.log('  GET    /api/security/dashboard 安全仪表盘');
  console.log('  DELETE /api/account            注销账户');
  console.log('');
  console.log('[Init] ✓ 服务器启动成功！');
  console.log('');
});

process.on('SIGTERM', () => { console.log('关闭中...'); process.exit(0); });
process.on('SIGINT', () => { console.log('关闭中...'); process.exit(0); });

// ZK-SNARKs Groth16 路由 (2026-05-14 添加) — gated by flags.ZK_AUTH
if (flags.ZK_AUTH) {
  const zkSnarksGroth16Routes = require('../experimental/zk-auth/zk-snarks-groth16');
  app.use('/api/auth', zkSnarksGroth16Routes);
}
// PQC Hybrid TLS Session Key Exchange
pqcHybrid.mount(app);


