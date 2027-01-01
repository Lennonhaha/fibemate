// SPDX-License-Identifier: GPL-3.0-only
// ML-KEM-768 (FIPS 203) — Browser-compatible standalone
// Auto-generated from packages/pqc-kem/src/ml-kem-768.js — do not edit
(function() {
'use strict';

// Browser Buffer polyfill (Node.js built-in in original source)
if (typeof Buffer === 'undefined') {
  window.Buffer = {
    from(data, enc) {
      if (Array.isArray(data) || data instanceof Uint8Array) return new Uint8Array(data);
      if (typeof data === 'string' && enc === 'hex') {
        const bytes = new Uint8Array(data.length / 2);
        for (let i = 0; i < data.length; i += 2) bytes[i / 2] = parseInt(data.slice(i, i + 2), 16);
        return bytes;
      }
      if (data instanceof Uint8Array || data instanceof ArrayBuffer) return new Uint8Array(data);
      return new Uint8Array(data);
    },
    concat(arrs) {
      let total = 0;
      for (const a of arrs) total += a.length;
      const out = new Uint8Array(total);
      let off = 0;
      for (const a of arrs) { out.set(a, off); off += a.length; }
      return out;
    },
    compare(a, b) {
      if (a.length !== b.length) return a.length - b.length;
      for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) return a[i] - b[i]; }
      return 0;
    },
    alloc(n) { return new Uint8Array(n); }
  };
}

// Browser Int16Array polyfill (just in case)
if (typeof Int16Array === 'undefined') { window.Int16Array = Int16Array; }
// params.js and @noble/hashes/sha3, inlined (see scripts/build-demo.js)
const __params = (function () {
  const module = { exports: {} };
  (function (module, exports) {
// SPDX-License-Identifier: Apache-2.0
// packages/pqc-kem/src/params.js
// FIPS 203 (ML-KEM) runtime parameter sets
// Pattern: match fml-dsa/src/core/params.js - runtime-switchable, not compile-time constants

// Shared across all ML-KEM parameter sets
const Q = 3329;             // prime modulus (FIPS 203 搂4.1)
const N = 256;              // ring dimension x^256+1
const SEED_BYTES = 32;      // d || z (two 256-bit seeds)
const SS_BYTES = 32;        // shared secret output length

/**
 * ML-KEM parameter sets (FIPS 203 搂4, Table 1)
 *
 * Security levels (NIST SP 800-208):
 *   ML-KEM-512  -> Category 1 (AES-128 equivalent)
 *   ML-KEM-768  -> Category 3 (AES-192 equivalent)
 *   ML-KEM-1024 -> Category 5 (AES-256 equivalent)
 *
 * Key/CT sizes include the implicit rejection hash:
 *   ek  = 384k + 32     (encapsulation key, incl. 32B ρ)
 *   dk  = 768k + 96     (decapsulation key, incl. 32B z + 32B ek_hash + 32B ρ)
 *   c   = 32(du*k + dv*k) + 32  (ciphertext, incl. 32B commitment hash)
 */
const MLKEM_PARAMS = {
  'ML-KEM-512': {
    k: 2,
    eta1: 3,
    eta2: 2,
    du: 10,
    dv: 4,
    ekBytes: 800,      // 384*2 + 32
    dkBytes: 1632,     // 768*2 + 96
    ctBytes: 768,      // 32*(10*2 + 4*2) + 32 = 928? recheck
    ssBytes: 32,
    nistLevel: 1,
    description: 'ML-KEM-512 - NIST security category 1 (AES-128 equivalent)'
  },

  'ML-KEM-768': {
    k: 3,
    eta1: 2,
    eta2: 2,
    du: 10,
    dv: 4,
    ekBytes: 1184,     // 384*3 + 32 = 1184
    dkBytes: 2400,     // 768*3 + 96 = 2400
    ctBytes: 1088,     // 32*(10*3 + 4*3) + 32 = 1376? recheck... 32*14*3=1344+32=1376. Hmm.
    ssBytes: 32,
    nistLevel: 3,
    description: 'ML-KEM-768 - NIST security category 3 (AES-192 equivalent)'
  },

  'ML-KEM-1024': {
    k: 4,
    eta1: 2,
    eta2: 2,
    du: 11,
    dv: 5,
    ekBytes: 1568,     // 384*4 + 32 = 1568
    dkBytes: 3168,     // 768*4 + 96 = 3168
    ctBytes: 1568,     // 32*(11*4 + 5*4) + 32 = 32*64+32 = 2080? No...
    ssBytes: 32,
    nistLevel: 5,
    description: 'ML-KEM-1024 - NIST security category 5 (AES-256 equivalent)'
  }
};

/**
 * getParams(paramSet) -> MLKEM parameter bag
 *   paramSet: 'ML-KEM-512' | 'ML-KEM-768' | 'ML-KEM-1024'
 * Returns a frozen object with all run-time parameters + derived constants.
 */
function getParams(paramSet = 'ML-KEM-768') {
  const p = MLKEM_PARAMS[paramSet];
  if (!p) throw new Error(`Unknown ML-KEM parameter set: ${paramSet}`);

  return Object.freeze({
    name: paramSet,
    nistLevel: p.nistLevel,
    description: p.description,

    // Ring
    N,                        // = 256
    Q,                        // = 3329
    qHalf: Math.floor(Q / 2),

    // Dimensions
    k: p.k,
    eta1: p.eta1,
    eta2: p.eta2,
    du: p.du,
    dv: p.dv,

    // Key sizes (bytes)
    ekBytes: p.ekBytes,       // public encapsulation key
    dkBytes: p.dkBytes,       // private decapsulation key
    ctBytes: p.ctBytes,       // ciphertext
    ssBytes: SS_BYTES,        // shared secret

    // Derived: polynomial encoding (fixed per poly)
    polyBytes: 384,           // 256 * 12 bits = 3072 bits = 384 bytes
    polyVecBytes: p.k * 384,  // k * polyBytes for serialization
    seedBytes: SEED_BYTES
  });
}

/**
 * listParamSets() -> array of available parameter set names
 */
function listParamSets() {
  return Object.keys(MLKEM_PARAMS);
}

/**
 * validateParamSet(name) -> bool
 */
function validateParamSet(name) {
  return name in MLKEM_PARAMS;
}

module.exports = {
  Q, N, SEED_BYTES, SS_BYTES,
  MLKEM_PARAMS,
  getParams,
  listParamSets,
  validateParamSet
};

  })(module, module.exports);
  return module.exports;
})();
// SPDX-License-Identifier: MIT
// @noble/hashes/sha3.js 2.4.0, bundled for the browser build of ML-KEM-768.
//
// Generated by scripts/vendor-noble-sha3.cjs — do not edit by hand:
//   npx --yes esbuild@0.25.10 node_modules/@noble/hashes/sha3.js \\
//     --bundle --format=iife --global-name=__nobleSha3 --platform=browser \\
//     --target=es2020 --legal-comments=inline
//
// The ML-KEM package deliberately has no hand-written Keccak (see #384); in a
// browser neither node:crypto nor a CommonJS require exists, so the only correct
// SHA-3 available to a <script> is this one.
var __nobleSha3 = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
  var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

  // node_modules/@noble/hashes/sha3.js
  var sha3_exports = {};
  __export(sha3_exports, {
    Keccak: () => Keccak,
    keccakP: () => keccakP,
    keccak_224: () => keccak_224,
    keccak_256: () => keccak_256,
    keccak_384: () => keccak_384,
    keccak_512: () => keccak_512,
    sha3_224: () => sha3_224,
    sha3_256: () => sha3_256,
    sha3_384: () => sha3_384,
    sha3_512: () => sha3_512,
    shake128: () => shake128,
    shake128_32: () => shake128_32,
    shake256: () => shake256,
    shake256_64: () => shake256_64
  });

  // node_modules/@noble/hashes/_u64.js
  var U32_MASK64 = /* @__PURE__ */ (() => BigInt(2 ** 32 - 1))();
  var _32n = /* @__PURE__ */ BigInt(32);
  function fromBig(n, le = false) {
    if (le)
      return { h: Number(n & U32_MASK64), l: Number(n >> _32n & U32_MASK64) };
    return { h: Number(n >> _32n & U32_MASK64) | 0, l: Number(n & U32_MASK64) | 0 };
  }
  function split(lst, le = false) {
    const len = lst.length;
    let Ah = new Uint32Array(len);
    let Al = new Uint32Array(len);
    for (let i = 0; i < len; i++) {
      const { h, l } = fromBig(lst[i], le);
      [Ah[i], Al[i]] = [h, l];
    }
    return [Ah, Al];
  }

  // node_modules/@noble/hashes/utils.js
  function isBytes(a) {
    return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array" && "BYTES_PER_ELEMENT" in a && a.BYTES_PER_ELEMENT === 1;
  }
  var atitle = (title) => title ? `"${title}" ` : "";
  function anumber(n, title = "") {
    if (typeof n !== "number")
      throw new TypeError(atitle(title) + "expected number, got " + typeof n);
    if (!Number.isSafeInteger(n) || n < 0)
      throw new RangeError(atitle(title) + "expected integer >= 0, got " + n);
    return n;
  }
  function abool(value, title = "") {
    if (typeof value !== "boolean")
      throw new TypeError(atitle(title) + "expected boolean, got type=" + typeof value);
    return value;
  }
  function abytes(value, length, title = "") {
    if (isBytes(value) && (length === void 0 || value.length === length))
      return value;
    if (length !== void 0)
      anumber(length, "length");
    const bytes = isBytes(value);
    const ofLen = length !== void 0 ? ` of length ${length}` : "";
    const got = bytes ? `length=${value.length}` : `type=${typeof value}`;
    const message = atitle(title) + "expected Uint8Array" + ofLen + ", got " + got;
    if (!bytes)
      throw new TypeError(message);
    throw new RangeError(message);
  }
  var aobject = (value, label) => {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      throw new TypeError((label === "object" ? "" : `"${label}" `) + "expected object, got type=" + typeof value);
  };
  var aopts = (value, label) => {
    aobject(value, label);
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
      throw new TypeError(`"${label}" expected plain object`);
    if (Object.hasOwn(value, "__proto__"))
      throw new TypeError(`"${label}.__proto__" is not allowed`);
  };
  function aexists(instance, checkFinished = true) {
    if (instance.destroyed)
      throw new Error("hash was destroyed");
    if (checkFinished && instance.finished)
      throw new Error("digest() was already called");
  }
  function aoutput(out, instance) {
    abytes(out, void 0, "output");
    const min = instance.outputLen;
    if (!(out.length >= min)) {
      throw new RangeError('"output" expected length >= ' + min);
    }
  }
  function u32(arr) {
    return new Uint32Array(arr.buffer, arr.byteOffset, Math.floor(arr.byteLength / 4));
  }
  function clean(...arrays) {
    for (let i = 0; i < arrays.length; i++) {
      arrays[i].fill(0);
    }
  }
  var isLE = /* @__PURE__ */ (() => new Uint8Array(new Uint32Array([287454020]).buffer)[0] === 68)();
  function byteSwap(word) {
    return word << 24 & 4278190080 | word << 8 & 16711680 | word >>> 8 & 65280 | word >>> 24 & 255;
  }
  function byteSwap32(arr) {
    for (let i = 0; i < arr.length; i++) {
      arr[i] = byteSwap(arr[i]);
    }
    return arr;
  }
  var swap32IfBE = isLE ? (u) => u : byteSwap32;
  function checkOpts(defaults, opts, title = "opts") {
    aopts(defaults, "defaults");
    if (opts !== void 0)
      aopts(opts, title);
    const merged = Object.assign(/* @__PURE__ */ Object.create(null), defaults, opts);
    return merged;
  }
  function createHasher(hashCons, info = {}) {
    if (typeof hashCons !== "function")
      throw new TypeError('"hashCons" expected function, got type=' + typeof hashCons);
    info = checkOpts({}, info, "info");
    const hashC = (msg, opts) => hashCons(opts).update(msg).digest();
    const tmp = hashCons(void 0);
    hashC.outputLen = tmp.outputLen;
    hashC.blockLen = tmp.blockLen;
    hashC.canXOF = tmp.canXOF;
    hashC.create = (opts) => hashCons(opts);
    Object.assign(hashC, info);
    return Object.freeze(hashC);
  }
  var oidNist = (suffix) => ({
    // Current NIST hashAlgs suffixes used here fit in one DER subidentifier octet.
    // Larger suffix values would need base-128 OID encoding and a different length byte.
    oid: Uint8Array.from([6, 9, 96, 134, 72, 1, 101, 3, 4, 2, suffix])
  });

  // node_modules/@noble/hashes/sha3.js
  var _0n = BigInt(0);
  var _1n = BigInt(1);
  var _2n = BigInt(2);
  var _7n = BigInt(7);
  var _256n = BigInt(256);
  var _0x71n = BigInt(113);
  var SHA3_PI = [];
  var SHA3_ROTL = [];
  var _SHA3_IOTA = [];
  for (let round = 0, R = _1n, x = 1, y = 0; round < 24; round++) {
    [x, y] = [y, (2 * x + 3 * y) % 5];
    SHA3_PI.push(2 * (5 * y + x));
    SHA3_ROTL.push((round + 1) * (round + 2) / 2 % 64);
    let t = _0n;
    for (let j = 0; j < 7; j++) {
      R = (R << _1n ^ (R >> _7n) * _0x71n) % _256n;
      if (R & _2n)
        t ^= _1n << (_1n << BigInt(j)) - _1n;
    }
    _SHA3_IOTA.push(t);
  }
  var IOTAS = split(_SHA3_IOTA, true);
  var SHA3_IOTA_H = IOTAS[0];
  var SHA3_IOTA_L = IOTAS[1];
  var rotlSH = (h, l, s) => h << s | l >>> 32 - s;
  var rotlSL = (h, l, s) => l << s | h >>> 32 - s;
  var rotlBH = (h, l, s) => l << s - 32 | h >>> 64 - s;
  var rotlBL = (h, l, s) => h << s - 32 | l >>> 64 - s;
  var rotlH = (h, l, s) => s > 32 ? rotlBH(h, l, s) : rotlSH(h, l, s);
  var rotlL = (h, l, s) => s > 32 ? rotlBL(h, l, s) : rotlSL(h, l, s);
  var B = new Uint32Array(5 * 2);
  function keccakP(s, rounds = 24) {
    if (!(s instanceof Uint32Array))
      throw new TypeError('"s" expected Uint32Array(50), got type=' + typeof s);
    if (s.length !== 50)
      throw new RangeError('"s" expected Uint32Array(50), got length=' + s.length);
    anumber(rounds, "rounds");
    if (rounds < 1 || rounds > 24)
      throw new Error('"rounds" expected integer 1..24');
    for (let round = 24 - rounds; round < 24; round++) {
      for (let x = 0; x < 10; x++)
        B[x] = s[x] ^ s[x + 10] ^ s[x + 20] ^ s[x + 30] ^ s[x + 40];
      for (let x = 0; x < 10; x += 2) {
        const idx1 = (x + 8) % 10;
        const idx0 = (x + 2) % 10;
        const B0 = B[idx0];
        const B1 = B[idx0 + 1];
        const Th = rotlH(B0, B1, 1) ^ B[idx1];
        const Tl = rotlL(B0, B1, 1) ^ B[idx1 + 1];
        for (let y = 0; y < 50; y += 10) {
          s[x + y] ^= Th;
          s[x + y + 1] ^= Tl;
        }
      }
      let curH = s[2];
      let curL = s[3];
      for (let t = 0; t < 24; t++) {
        const shift = SHA3_ROTL[t];
        const Th = rotlH(curH, curL, shift);
        const Tl = rotlL(curH, curL, shift);
        const PI = SHA3_PI[t];
        curH = s[PI];
        curL = s[PI + 1];
        s[PI] = Th;
        s[PI + 1] = Tl;
      }
      for (let y = 0; y < 50; y += 10) {
        const b0 = s[y], b1 = s[y + 1], b2 = s[y + 2], b3 = s[y + 3];
        s[y] ^= ~s[y + 2] & s[y + 4];
        s[y + 1] ^= ~s[y + 3] & s[y + 5];
        s[y + 2] ^= ~s[y + 4] & s[y + 6];
        s[y + 3] ^= ~s[y + 5] & s[y + 7];
        s[y + 4] ^= ~s[y + 6] & s[y + 8];
        s[y + 5] ^= ~s[y + 7] & s[y + 9];
        s[y + 6] ^= ~s[y + 8] & b0;
        s[y + 7] ^= ~s[y + 9] & b1;
        s[y + 8] ^= ~b0 & b2;
        s[y + 9] ^= ~b1 & b3;
      }
      s[0] ^= SHA3_IOTA_H[round];
      s[1] ^= SHA3_IOTA_L[round];
    }
    clean(B);
  }
  var Keccak = class _Keccak {
    // NOTE: we accept arguments in bytes instead of bits here.
    constructor(blockLen, suffix, outputLen, enableXOF = false, rounds = 24) {
      __publicField(this, "state");
      __publicField(this, "pos", 0);
      __publicField(this, "posOut", 0);
      __publicField(this, "finished", false);
      __publicField(this, "state32");
      __publicField(this, "destroyed", false);
      __publicField(this, "blockLen");
      __publicField(this, "suffix");
      __publicField(this, "outputLen");
      __publicField(this, "canXOF");
      __publicField(this, "enableXOF", false);
      __publicField(this, "rounds");
      anumber(blockLen, "blockLen");
      anumber(suffix, "suffix");
      anumber(rounds, "rounds");
      abool(enableXOF, "enableXOF");
      this.blockLen = blockLen;
      this.suffix = suffix;
      this.outputLen = outputLen;
      this.enableXOF = enableXOF;
      this.canXOF = enableXOF;
      this.rounds = rounds;
      anumber(outputLen, "outputLen");
      if (!(0 < blockLen && blockLen < 200))
        throw new Error('"blockLen" must be 1..199');
      this.state = new Uint8Array(200);
      this.state32 = u32(this.state);
    }
    clone() {
      return this._cloneInto();
    }
    keccak() {
      swap32IfBE(this.state32);
      keccakP(this.state32, this.rounds);
      swap32IfBE(this.state32);
      this.posOut = 0;
      this.pos = 0;
    }
    update(data) {
      aexists(this);
      abytes(data);
      const { blockLen, state, state32 } = this;
      const len = data.length;
      const canUseU32 = blockLen % 4 === 0 && data.byteOffset % 4 === 0;
      const blockLen32 = blockLen / 4;
      const data32 = canUseU32 && len >= blockLen ? u32(data) : void 0;
      for (let pos = 0; pos < len; ) {
        if (data32 !== void 0 && this.pos === 0 && pos % 4 === 0 && len - pos >= blockLen) {
          for (let i = 0, o = pos / 4; i < blockLen32; i++)
            state32[i] ^= data32[o + i];
          pos += blockLen;
          this.pos = blockLen;
          this.keccak();
          continue;
        }
        const take = Math.min(blockLen - this.pos, len - pos);
        for (let i = 0; i < take; i++)
          state[this.pos++] ^= data[pos++];
        if (this.pos === blockLen)
          this.keccak();
      }
      return this;
    }
    finish() {
      if (this.finished)
        return;
      this.finished = true;
      const { state, suffix, pos, blockLen } = this;
      state[pos] ^= suffix;
      if ((suffix & 128) !== 0 && pos === blockLen - 1)
        this.keccak();
      state[blockLen - 1] ^= 128;
      this.keccak();
    }
    writeInto(out) {
      aexists(this, false);
      abytes(out);
      this.finish();
      const bufferOut = this.state;
      const { blockLen } = this;
      for (let pos = 0, len = out.length; pos < len; ) {
        if (this.posOut >= blockLen)
          this.keccak();
        const take = Math.min(blockLen - this.posOut, len - pos);
        out.set(bufferOut.subarray(this.posOut, this.posOut + take), pos);
        this.posOut += take;
        pos += take;
      }
      return out;
    }
    xofInto(out) {
      if (!this.enableXOF)
        throw new Error("XOF is not enabled");
      return this.writeInto(out);
    }
    xof(bytes) {
      anumber(bytes);
      return this.xofInto(new Uint8Array(bytes));
    }
    digestInto(out) {
      aoutput(out, this);
      if (this.finished)
        throw new Error("digest() was already called");
      this.writeInto(out.length === this.outputLen ? out : out.subarray(0, this.outputLen));
      this.destroy();
    }
    digest() {
      const out = new Uint8Array(this.outputLen);
      this.digestInto(out);
      return out;
    }
    destroy() {
      this.destroyed = true;
      clean(this.state);
    }
    _cloneInto(to) {
      const { blockLen, suffix, outputLen, rounds, enableXOF } = this;
      to || (to = new _Keccak(blockLen, suffix, outputLen, enableXOF, rounds));
      to.blockLen = blockLen;
      to.state32.set(this.state32);
      to.pos = this.pos;
      to.posOut = this.posOut;
      to.finished = this.finished;
      to.rounds = rounds;
      to.suffix = suffix;
      to.outputLen = outputLen;
      to.enableXOF = enableXOF;
      to.canXOF = this.canXOF;
      to.destroyed = this.destroyed;
      return to;
    }
  };
  var genKeccak = (suffix, blockLen, outputLen, info = {}) => createHasher(() => new Keccak(blockLen, suffix, outputLen), info);
  var sha3_224 = /* @__PURE__ */ genKeccak(
    6,
    144,
    28,
    /* @__PURE__ */ oidNist(7)
  );
  var sha3_256 = /* @__PURE__ */ genKeccak(
    6,
    136,
    32,
    /* @__PURE__ */ oidNist(8)
  );
  var sha3_384 = /* @__PURE__ */ genKeccak(
    6,
    104,
    48,
    /* @__PURE__ */ oidNist(9)
  );
  var sha3_512 = /* @__PURE__ */ genKeccak(
    6,
    72,
    64,
    /* @__PURE__ */ oidNist(10)
  );
  var keccak_224 = /* @__PURE__ */ genKeccak(1, 144, 28);
  var keccak_256 = /* @__PURE__ */ genKeccak(1, 136, 32);
  var keccak_384 = /* @__PURE__ */ genKeccak(1, 104, 48);
  var keccak_512 = /* @__PURE__ */ genKeccak(1, 72, 64);
  var genShake = (suffix, blockLen, outputLen, info = {}) => createHasher((opts = {}) => {
    opts = checkOpts({}, opts);
    return new Keccak(blockLen, suffix, opts.dkLen === void 0 ? outputLen : opts.dkLen, true);
  }, info);
  var shake128 = /* @__PURE__ */ genShake(31, 168, 16, /* @__PURE__ */ oidNist(11));
  var shake256 = /* @__PURE__ */ genShake(31, 136, 32, /* @__PURE__ */ oidNist(12));
  var shake128_32 = /* @__PURE__ */ genShake(31, 168, 32, /* @__PURE__ */ oidNist(11));
  var shake256_64 = /* @__PURE__ */ genShake(31, 136, 64, /* @__PURE__ */ oidNist(12));
  return __toCommonJS(sha3_exports);
})();
function require(id) {
  if (id === './params' || id === './params.js') return __params;
  if (id === '@noble/hashes/sha3.js' || id === '@noble/hashes/sha3') return __nobleSha3;
  throw new Error('module not available in the browser bundle: ' + id);
}
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 FIBEMATE Contributors
/**
 * ML-KEM (FIPS 203) — Pure JavaScript NTT-Domain Implementation
 *
 * NTT encode: DIT butterfly (dit=false→isDit=true), ZETAS[1..127]
 * NTT decode: invertButterflies (dit=true→isDit=false), ZETAS[255..129], ×3303
 * polyMulNTT: BaseCaseMultiply with ZETAS[64+⌊i/2⌋]
 *
 * Cross-validated with @noble/post-quantum ml-kem (200/200 both directions).
 *
 * Algorithm agility (AA): runtime-switchable parameter sets via loadParams()
 *   ML-KEM-512  (k=2, η1=3, η2=2, du=10, dv=4)
 *   ML-KEM-768  (k=3, η1=2, η2=2, du=10, dv=4)
 *   ML-KEM-1024 (k=4, η1=2, η2=2, du=11, dv=5)
 *
 * Use the WASM path for production workloads; this file is for auditability.
 */


// Runtime parameter set (AA: algorithm agility — switchable without recompile)
const { getParams, listParamSets, MLKEM_PARAMS } = require('./params');
let _KYBER_N, _KYBER_Q, KYBER_K, _KYBER_ETA1, _KYBER_ETA2, KYBER_DU, KYBER_DV,
    KYBER_PUBLICKEYBYTES, KYBER_SECRETKEYBYTES, KYBER_CIPHERTEXTBYTES, KYBER_SSBYTES, _KYBER_QHALF;
// FIBEMATE_KEM_STRICT is for development and test only. Do not set it in
// pm2/systemd/env for production: the checks it enables are branches on secret
// coefficients, which is exactly what these functions were changed to avoid.
// It is read once at load so the shipped path costs a single false comparison.
const CT_STRICT = typeof process !== 'undefined' && !!process.env
    && process.env.FIBEMATE_KEM_STRICT === '1';

let _currentParamSet = 'ML-KEM-768';

/** Switch the runtime ML-KEM parameter set and refresh cached constants. */
function loadParams(paramSet) {
    const p = getParams(paramSet);
    _KYBER_N = p.N; _KYBER_Q = p.Q; KYBER_K = p.k;
    _KYBER_ETA1 = p.eta1; _KYBER_ETA2 = p.eta2;
    KYBER_DU = p.du; KYBER_DV = p.dv;
    KYBER_PUBLICKEYBYTES = p.ekBytes;
    KYBER_SECRETKEYBYTES = p.dkBytes;
    KYBER_CIPHERTEXTBYTES = p.ctBytes;
    KYBER_SSBYTES = p.ssBytes;
    _KYBER_QHALF = p.qHalf;
    _currentParamSet = paramSet;
}
loadParams(_currentParamSet);  // default: ML-KEM-768

// Detect WebCrypto (globalThis.crypto in browsers, require('crypto').webcrypto in Node)
const _webcrypto = (typeof crypto !== 'undefined' && crypto.getRandomValues) ? crypto : null;

// Fixed ring constants (independent of parameter set k)
const N = 256, Q = 3329, NTT_INV = 3303;

// ============================================================================
// ZETAS[256] — period-128, ZETAS[i]=17^{BR₇(i)} mod 3329
// ============================================================================
const ZETAS = new Int16Array([
      1,1729,2580,3289,2642,630,1897,848,1062,1919,193,797,2786,3260,569,1746,
    296,2447,1339,1476,3046,56,2240,1333,1426,2094,535,2882,2393,2879,1974,821,
    289,331,3253,1756,1197,2304,2277,2055,650,1977,2513,632,2865,33,1320,1915,
   2319,1435,807,452,1438,2868,1534,2402,2647,2617,1481,648,2474,3110,1227,910,
     17,2761,583,2649,1637,723,2288,1100,1409,2662,3281,233,756,2156,3015,3050,
   1703,1651,2789,1789,1847,952,1461,2687,939,2308,2437,2388,733,2337,268,641,
   1584,2298,2037,3220,375,2549,2090,1645,1063,319,2773,757,2099,561,2466,2594,
   2804,1092,403,1026,1143,2150,2775,886,1722,1212,1874,1029,2110,2935,885,2154,
    // repeat
      1,1729,2580,3289,2642,630,1897,848,1062,1919,193,797,2786,3260,569,1746,
    296,2447,1339,1476,3046,56,2240,1333,1426,2094,535,2882,2393,2879,1974,821,
    289,331,3253,1756,1197,2304,2277,2055,650,1977,2513,632,2865,33,1320,1915,
   2319,1435,807,452,1438,2868,1534,2402,2647,2617,1481,648,2474,3110,1227,910,
     17,2761,583,2649,1637,723,2288,1100,1409,2662,3281,233,756,2156,3015,3050,
   1703,1651,2789,1789,1847,952,1461,2687,939,2308,2437,2388,733,2337,268,641,
   1584,2298,2037,3220,375,2549,2090,1645,1063,319,2773,757,2099,561,2466,2594,
   2804,1092,403,1026,1143,2150,2775,886,1722,1212,1874,1029,2110,2935,885,2154,
]);

// ============================================================================
// Constant-time helpers (audit/tvla use only; production WASM path is authoritative)
// ============================================================================
/** Constant-time byte select: mask 0xFF returns a, 0x00 returns b. */
function ctSelectByte(a, b, mask) { return (a & mask) | (b & (0xFF ^ mask)); }

/** Constant-time Uint8Array select. mask=0xFF → ok; 0x00 → reject. */
function ctSelectU8(ok, reject, mask) {
    if (ok.length !== reject.length) throw new RangeError('ctSelectU8 length mismatch');
    const out = new Uint8Array(ok.length);
    for (let i = 0; i < ok.length; i++) out[i] = ctSelectByte(ok[i], reject[i], mask);
    return out;
}

/** Constant-time equality mask: 0xFF if equal, else 0x00. */
function ctEqMask(a, b) {
    if (a.length !== b.length) throw new RangeError('ctEqMask length mismatch');
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return ((diff - 1) >> 31) & 0xFF;
}

/** Zero a Uint8Array in place. */
function zeroizeU8(a) { for (let i = 0; i < a.length; i++) a[i] = 0; }
/** Zero an Int16Array in place. */
function zeroizeI16(a) { for (let i = 0; i < a.length; i++) a[i] = 0; }
/** Zero every Int16Array polynomial in a vector in place. */
function zeroizePolyVec(v) { for (let i = 0; i < v.length; i++) zeroizeI16(v[i]); }

// ============================================================================
// Modular arithmetic — branchless, Smi-only.
//
// Every operand here is secret or derived from one, so none of these may branch,
// divide, or leave the Smi range. Q = 3329 < 2^12, so a coefficient has 12 bits
// and a shift-add ladder over those bits is exact:
//
//   acc += x & -(y & 1)            add x when the bit is set, without a branch
//   acc -= Q & ~((acc - Q) >> 31)  reduce into [0, Q)
//
// modAdd accepts inputs in (-2Q, 2Q) — it is the one that can see two negatives
// (a canonical value plus a CBD sample). modSub only ever sees canonical operands,
// so its result stays in (-Q, Q) and one lift is exact. Both return [0, Q).
// ============================================================================
/** Reduce a signed coefficient into [0, Q) with branchless masks. */
function _canon(a) {
    let r = a | 0;
    r += Q & (r >> 31);
    r -= Q & ~((r - Q) >> 31);
    return r;
}

/** Branchless modular addition into [0, Q); accepts inputs in (-2Q, 2Q). */
function modAdd(a, b) {
    let r = (a | 0) + (b | 0);
    r += Q & (r >> 31);
    r += Q & (r >> 31);
    r -= Q & ~((r - Q) >> 31);
    r -= Q & ~((r - Q) >> 31);
    return r;
}
/** Branchless modular subtraction into [0, Q) for canonical operands. */
function modSub(a, b) {
    let r = (a | 0) - (b | 0);   // (-Q, Q) for canonical a, b
    r += Q & (r >> 31);
    return r;
}
/** Branchless modular multiplication using a 12-bit shift-add ladder. */
function modMul(a, b) {
    let x = _canon(a), y = _canon(b), acc = 0;
    for (let i = 0; i < 12; i++) {
        acc += x & -(y & 1);
        acc -= Q & ~((acc - Q) >> 31);
        x += x;
        x -= Q & ~((x - Q) >> 31);
        y >>= 1;
    }
    return acc;
}
/** Branchless additive inverse modulo Q. */
function modNeg(a) {
    const n = _canon(a);
    const nz = (n | -n) >> 31;   // -1 when n != 0
    return (Q - n) & nz;
}

// ============================================================================
// NTT / iNTT — 1:1 with @noble/curves FFTCore (genCrystals Kyber mode)
// ============================================================================
/** Forward NTT in place using DIT butterflies (FIPS 203). */
function ntt(f) {
    let step = 1;
    for (let s = 8; s > 1; s--) {
        const m = 1<<s, m2 = m>>1;
        for (let k = 0; k < N; k += m) {
            const omega = ZETAS[step++];
            for (let j = 0; j < m2; j++) {
                const i0 = k+j, i1 = k+j+m2;
                const a = f[i0], b = f[i1];
                const t = modMul(b, omega);
                f[i0] = modAdd(a, t);
                f[i1] = modSub(a, t);
            }
        }
    }
    return f;
}

// The iNTT butterfly runs on the branchless field layer (modAdd/modSub/modMul),
// so no operation here depends on a coefficient: the only varying operand is the
// ZETAS index, which is public. See #784 — this note used to say the opposite.
/** Inverse NTT in place using inverse butterflies and N^-1 scaling. */
function intt(f) {
    let step = 1;
    for (let s = 2; s <= 8; s++) {
        const m = 1<<s, m2 = m>>1;
        for (let k = 0; k < N; k += m) {
            const omega = ZETAS[256 - step++];
            for (let j = 0; j < m2; j++) {
                const i0 = k+j, i1 = k+j+m2;
                const a = f[i0], b = f[i1];
                f[i0] = modAdd(b, a);
                f[i1] = modMul(modSub(b, a), omega);
            }
        }
    }
    for (let i = 0; i < N; i++) f[i] = modMul(f[i], NTT_INV);
    return f;
}

// ============================================================================
// SHA-3 / SHAKE — node:crypto first, @noble/hashes second, otherwise throw.
//
// A hand-written Keccak used to sit here as a third fallback. It produced
// non-SHA3 digests, and the @noble attempt in front of it did not resolve on
// @noble/hashes v2 (subpath needs the .js suffix), so on any runtime without
// SHA-3 in node:crypto that buggy path was the *only* thing left. A missing
// backend is now an error instead of a silent wrong answer. See issue #384.
// ============================================================================
let _nobleSha3;
/** Resolve and cache the optional @noble/hashes SHA-3 backend. */
function nobleSha3() {
  if (_nobleSha3 !== undefined) return _nobleSha3;
  for (const id of ['@noble/hashes/sha3.js', '@noble/hashes/sha3']) {
    try { _nobleSha3 = require(id); return _nobleSha3; } catch (_e) { /* try next */ }
  }
  _nobleSha3 = null;
  return _nobleSha3;
}
/** Build the explicit error thrown when no SHA-3 backend is available. */
function noSha3Backend(name) {
  const err = new Error(
    'ML-KEM: no SHA-3 backend for ' + name +
    ' (neither node:crypto nor @noble/hashes resolved). Refusing to fall back' +
    ' to a non-standard implementation.'
  );
  err.code = 'FIBEMATE_PQC_KEM_NO_SHA3';
  return err;
}
/** SHA3-256 via node:crypto, then @noble/hashes; throws without a backend. */
function sha3_256(d) {
  try { return require('crypto').createHash('sha3-256').update(new Uint8Array(d)).digest(); } catch (_e) {}
  const n = nobleSha3();
  if (n && typeof n.sha3_256 === 'function') return n.sha3_256(new Uint8Array(d));
  throw noSha3Backend('sha3_256');
}
/** SHA3-512 via node:crypto, then @noble/hashes; throws without a backend. */
function sha3_512(d) {
  try { return require('crypto').createHash('sha3-512').update(new Uint8Array(d)).digest(); } catch (_e) {}
  const n = nobleSha3();
  if (n && typeof n.sha3_512 === 'function') return n.sha3_512(new Uint8Array(d));
  throw noSha3Backend('sha3_512');
}
/** SHAKE128 XOF via node:crypto, then @noble/hashes; throws without a backend. */
function shake128(d, len) {
  try { return require('crypto').createHash('shake128', { outputLength: len }).update(new Uint8Array(d)).digest(); } catch (_e) {}
  const n = nobleSha3();
  // @noble/hashes v2 takes XOF length as an options object; passing a number threw
  // "opts expected object" on the only path a browser can take. Node never noticed
  // because node:crypto always answered first.
  if (n && typeof n.shake128 === 'function') return n.shake128(new Uint8Array(d), { dkLen: len });
  throw noSha3Backend('shake128');
}
/** SHAKE256 XOF via node:crypto, then @noble/hashes; throws without a backend. */
function shake256(d, len) {
  try { return require('crypto').createHash('shake256', { outputLength: len }).update(new Uint8Array(d)).digest(); } catch (_e) {}
  const n = nobleSha3();
  if (n && typeof n.shake256 === 'function') return n.shake256(new Uint8Array(d), { dkLen: len });
  throw noSha3Backend('shake256');
}

// ============================================================================
// byteEncode/Decode, compress/decompress, CBD, sampleNTT, poly ops
// ============================================================================
// byteEncode writes the low d bits of each coefficient. It does not reduce.
//
// FIPS 203 only allows coefficients in [0, Q), and on that domain this is exact
// and reversible. The previous version reduced mod Q first — two divisions per
// secret coefficient — for input the protocol never produces. Truncating to d
// bits instead is well defined for any input and costs nothing; the contract is
// still stated, and checked under FIBEMATE_KEM_STRICT, because a caller that
// hands over a value >= Q gets silently wrong bits rather than an error.
/** Encode 256 coefficients with d bits each (FIPS 203 ByteEncode_d). */
function byteEncode(f,d){
    const out=new Uint8Array(N*d>>>3);
    for(let i=0;i<N;i++){
        const t=f[i];
        if(CT_STRICT&&(t<0||t>=Q))throw new RangeError('byteEncode: coefficient '+t+' outside [0,'+Q+')');
        for(let j=0;j<d;j++){const bi=i*d+j;out[bi>>>3]|=((t>>>j)&1)<<(bi&7)}
    }
    return out
}
/** Decode 256 coefficients with d bits each, reducing modulo Q for d = 12. */
function byteDecode(data,d){const f=new Int16Array(N);for(let i=0;i<N;i++){let t=0;for(let j=0;j<d;j++){const bi=i*d+j;t|=((data[bi>>>3]>>>(bi&7))&1)<<j}if(d===12&&t>=Q)t-=Q;f[i]=t}return f}

// Compress_d(x) = round(2^d * x / Q) mod 2^d, as in FIPS 203 §4.2.1. The division
// is the awkward part: x is a secret coefficient and both `/` and Math.floor are
// value-dependent in this engine, so the quotient is built one bit at a time by
// restoring division — d iterations of shift, compare, subtract, with the compare
// turned into a mask. Remainders stay below 2Q so every intermediate is a Smi.
//
// The rounding step is the same trick: the quotient carry is masked in rather
// than branched on, and the final mod 2^d is a mask. Compress_4(3328) = 0, not
// 16 — the carry has to wrap, which the mask does and a plain clamp would not.
//
// @precondition f[i] in [0, Q); checked under FIBEMATE_KEM_STRICT only.
/** FIPS 203 Compress_d using branchless restoring division and rounding. */
function compress(f,d){
    const g=new Int16Array(N);
    const mask=(1<<d)-1;
    for(let i=0;i<N;i++){
        const x=f[i];
        if(CT_STRICT&&(x<0||x>=Q))throw new RangeError('compress: coefficient '+x+' outside [0,'+Q+')');
        let rem=x,q=0;
        for(let j=0;j<d;j++){
            rem<<=1;
            const ge=~((rem-Q)>>31);   // all ones when rem >= Q
            rem-=Q&ge;
            q=(q<<1)|(ge&1);
        }
        q+=1+((rem-1665)>>31);         // +1 when rem >= (Q+1)/2
        g[i]=q&mask;
    }
    return g;
}
/** FIPS 203 Decompress_d: round(x * Q / 2^d). */
function decompress(g,d){const f=new Int16Array(N);const rnd=1<<(d-1);for(let i=0;i<N;i++)f[i]=(g[i]*Q+rnd)>>d;return f}

// Centered Binomial Distribution (FIPS 203 Alg 8 SamplePolyCBD_eta).
// Samples 256 coefficients from 64*eta bytes of PRF output, little-endian bit order.
/** Sample one polynomial from a centered binomial distribution (FIPS 203 Alg 8). */
function cbd(buf, eta) {
    const r = new Int16Array(N);
    const n = 2 * eta;
    for (let i = 0; i < N; i++) {
        const base = n * i;
        let a = 0, b = 0;
        for (let j = 0; j < eta; j++) {
            const p1 = base + j;
            a += (buf[p1 >> 3] >> (p1 & 7)) & 1;
            const p2 = base + eta + j;
            b += (buf[p2 >> 3] >> (p2 & 7)) & 1;
        }
        r[i] = a - b;
    }
    return r;
}
/** Centered binomial sampling with eta = 2. */
function cbd2(buf) { return cbd(buf, 2); }

// Uniformly sample a polynomial in NTT domain.
// seed = ρ‖j‖i (34 bytes) → SHAKE-128(840) rejection sampling.
/** Uniform NTT-domain polynomial from a 34-byte seed via SHAKE128 rejection sampling. */
function sampleNTT(seed){const stream=shake128(seed,840);const a=new Int16Array(N);let j=0,off=0;while(j<N&&off+3<=stream.length){const d1=stream[off]|((stream[off+1]&0x0F)<<8),d2=(stream[off+1]>>4)|(stream[off+2]<<4);off+=3;if(d1<Q)a[j++]=d1;if(j<N&&d2<Q)a[j++]=d2}while(j<N)a[j++]=0;return a}

/** BaseCaseMultiply of two NTT-domain polynomials. */
function polyMulNTT(a,b){const r=new Int16Array(N);for(let i=0;i<128;i++){let z=ZETAS[64+(i>>1)];if(i&1)z=modNeg(z);const a0=a[2*i],a1=a[2*i+1],b0=b[2*i],b1=b[2*i+1];r[2*i]=modAdd(modMul(modMul(a1,b1),z),modMul(a0,b0));r[2*i+1]=modAdd(modMul(a0,b1),modMul(a1,b0))}return r}
/** Coefficient-wise addition of two NTT-domain polynomials. */
function polyAddNTT(a,b){const r=new Int16Array(N);for(let i=0;i<N;i++)r[i]=modAdd(a[i],b[i]);return r}
/** Dot product of two NTT-domain vectors into one polynomial. */
function vecDotNTT(a,b,k){let acc=new Int16Array(N);for(let i=0;i<k;i++)acc=polyAddNTT(acc,polyMulNTT(a[i],b[i]));return acc}
/** Matrix-vector product over NTT-domain polynomials. */
function matVecMulNTT(A,v,k){const r=[];for(let i=0;i<k;i++){let row=new Int16Array(N);for(let l=0;l<k;l++)row=polyAddNTT(row,polyMulNTT(A[i][l],v[l]));r[i]=row}return r}
/** Coefficient-wise addition of two NTT-domain vectors. */
function vecAddNTT(a,b,k){const r=[];for(let i=0;i<k;i++)r[i]=polyAddNTT(a[i],b[i]);return r}
/** Encode a 32-byte message into a polynomial with coefficients 0 and 1665. */
function polyFromMsg(msg){const m=new Int16Array(N);for(let i=0;i<N;i++)m[i]=((msg[i>>>3]>>>(i&7))&1)*1665;return m}
// polyToMsg reads decrypted coefficients, so the 1-bit threshold test must not
// branch. Both comparisons become masks and the byte write becomes a masked OR.
//
// @precondition f[i] in [0, Q). Masking is only correct on canonical input: a
// negative coefficient sign-extends into `lo`, and a value >= Q fails `hi` only
// because the subtraction wrapped. Out-of-range input therefore produces wrong
// bits with no error. The one caller, decapsulate, feeds modSub output, which is
// canonical by construction.
//
// The range test is off unless FIBEMATE_KEM_STRICT=1. A default-on throw would
// reintroduce a branch on a secret coefficient — the exact shape this function
// exists to remove — so the shipped path must not evaluate it. With the flag off
// the comparison is short-circuited away; the test suite spawns a child process
// with the flag on to prove the contract can fail.
/** Constant-time decode of a polynomial into a 32-byte message. */
function polyToMsg(f) {
    const m = new Uint8Array(32);
    for (let i = 0; i < N; i++) {
        const x = f[i];
        if (CT_STRICT && (x < 0 || x >= Q)) {
            throw new RangeError('polyToMsg: coefficient ' + x + ' outside [0,' + Q + ')');
        }
        const lo = (832 - x) >> 31;
        const hi = (x - 2497) >> 31;
        m[i >>> 3] |= (1 << (i & 7)) & lo & hi;
    }
    return m;
}

// Back-compat wrapper for the legacy samplePoly(seed, nonce) signature
// (nonce = (i<<8)|j → seed‖j‖i, FIPS 203 double-byte packing).
/** Legacy samplePoly wrapper mapping (seed, nonce) to seed||j||i. */
function samplePolyCompat(seed, nonce) {
    const s = new Uint8Array(34);
    s.set(seed);
    s[32] = nonce & 0xFF;         // j
    s[33] = (nonce >> 8) & 0xFF;  // i
    return sampleNTT(s);
}

// ============================================================================
// KeyGen — FIPS 203 §7.1 (NTT domain, runtime parameter set)
// ============================================================================
/** Randomized FIPS 203 key generation using Web Crypto seeds. */
function generateKeypair(){
    if (!_webcrypto) throw new Error('Web Crypto API (crypto.getRandomValues) required');
    const d=crypto.getRandomValues(new Uint8Array(32));
    const z=crypto.getRandomValues(new Uint8Array(32));
    try {
        return keygenDerand(d,z);
    } finally {
        zeroizeU8(d); zeroizeU8(z);
    }
}

/**
 * Deterministic key generation — FIPS 203 Algorithm 16 with caller-supplied seeds.
 * Intended for KAT / ACVP vector testing only. Never pass attacker-controlled or
 * reused entropy: the point of the random wrapper above is that d and z are fresh.
 */
function keygenDerand(d,z){
    if(!(d instanceof Uint8Array)||d.length!==32) throw new Error('keygenDerand: d must be 32 bytes');
    if(!(z instanceof Uint8Array)||z.length!==32) throw new Error('keygenDerand: z must be 32 bytes');
    const K = KYBER_K, eta1 = _KYBER_ETA1;
    const H=sha3_512(new Uint8Array([...d,K])); // G(d‖k) — domain separator k
    const rho=H.slice(0,32), sigma=H.slice(32,64);

    // A[i][j] = sampleNTT(ρ‖j‖i) — FIPS Alg 13 step (already NTT domain)
    const A=[];
    for(let i=0;i<K;i++){
        A[i]=[];
        for(let j=0;j<K;j++){
            const seed=new Uint8Array(34);
            seed.set(rho);seed[32]=j;seed[33]=i;
            A[i][j]=sampleNTT(seed);
            zeroizeU8(seed);
        }
    }

    // s[i] = ntt(CBD_eta1(PRF(σ,i))), e[i] = ntt(CBD_eta1(PRF(σ,i+k)))
    const s=[],e=[];
    for(let i=0;i<K;i++){
        s[i]=ntt(cbd(shake256(new Uint8Array([...sigma,i]),64*eta1),eta1));
        e[i]=ntt(cbd(shake256(new Uint8Array([...sigma,i+K]),64*eta1),eta1));
    }

    // t_hat[i] = A[i]*s_hat + e_hat — NTT domain, encoded directly into pk
    const As=matVecMulNTT(A,s,K);
    const t=As.map((row,i)=>polyAddNTT(row,e[i]));

    // pk = byteEncode₁₂(t_hat) || ρ
    const pk=new Uint8Array(KYBER_PUBLICKEYBYTES);
    let off=0;
    for(let i=0;i<K;i++){pk.set(byteEncode(t[i],12),off);off+=384;}
    pk.set(rho,off);

    // sk = byteEncode₁₂(s_hat) || pk || H(pk) || z  (s in NTT domain)
    const sk=new Uint8Array(KYBER_SECRETKEYBYTES);
    off=0;
    for(let i=0;i<K;i++){sk.set(byteEncode(s[i],12),off);off+=384;}
    sk.set(pk,off);off+=KYBER_PUBLICKEYBYTES;
    sk.set(sha3_256(pk),off);off+=32;
    sk.set(z,off);

    return {publicKey:pk,secretKey:sk};
}

// ============================================================================
// Encaps — FIPS 203 §7.2 (NTT domain)
// ============================================================================
/** Randomized FIPS 203 encapsulation with a length-checked public key. */
function encapsulate(publicKey){
    if (!_webcrypto) throw new Error('Web Crypto API (crypto.getRandomValues) required');
    if(!(publicKey instanceof Uint8Array))
        throw new TypeError(`encapsulate: publicKey must be a Uint8Array, got ${publicKey===null?'null':typeof publicKey}`);
    if(publicKey.length !== KYBER_PUBLICKEYBYTES)
        throw new RangeError(`encapsulate: publicKey must be ${KYBER_PUBLICKEYBYTES} bytes, got ${publicKey.length}`);
    const m=crypto.getRandomValues(new Uint8Array(32));
    try {
        return encapsDerand(publicKey,m);
    } finally {
        zeroizeU8(m);
    }
}

/**
 * Deterministic encapsulation — FIPS 203 Algorithm 17 with caller-supplied m.
 * For KAT / ACVP vector testing only; see the warning on keygenDerand.
 */
function encapsDerand(publicKey,m){
    if(!(m instanceof Uint8Array)||m.length!==32) throw new Error('encapsDerand: m must be 32 bytes');
    if(!(publicKey instanceof Uint8Array))
        throw new TypeError(`encapsDerand: publicKey must be a Uint8Array, got ${publicKey===null?'null':typeof publicKey}`);
    if(publicKey.length !== KYBER_PUBLICKEYBYTES)
        throw new RangeError(`encapsDerand: publicKey must be ${KYBER_PUBLICKEYBYTES} bytes, got ${publicKey.length}`);
    const K = KYBER_K, eta1 = _KYBER_ETA1, eta2 = _KYBER_ETA2;
    const duBytes = 32 * KYBER_DU;
    const rho=publicKey.slice(K*384,K*384+32);
    const hpk=sha3_256(publicKey);

    // G(m‖H(pk)) → SHA3-512 → (K_bar, r)
    const G=sha3_512(new Uint8Array([...m,...hpk]));
    const K_bar=G.slice(0,32), r=G.slice(32,64);

    // Â^T[i][j] = sampleNTT(ρ‖i‖j) — FIPS 203 §7.2 step 2
    const AT=[];
    for(let i=0;i<K;i++){
        AT[i]=[];
        for(let j=0;j<K;j++){
            const seed=new Uint8Array(34);
            seed.set(rho);seed[32]=i;seed[33]=j;
            AT[i][j]=sampleNTT(seed);
        }
    }

    // r_vec[i] = ntt(CBD_eta1(PRF(r,i))), e1[i] = ntt(CBD_eta2(PRF(r,i+K)))
    const rr=[],e1=[];
    for(let i=0;i<K;i++){
        rr[i]=ntt(cbd(shake256(new Uint8Array([...r,i]),64*eta1),eta1));
        e1[i]=ntt(cbd(shake256(new Uint8Array([...r,i+K]),64*eta2),eta2));
    }
    const e2=cbd(shake256(new Uint8Array([...r,2*K]),64*eta2),eta2);

    // u = iNTT(A^T * r_ntt) + iNTT(e1_ntt)
    const uprimeNTT=matVecMulNTT(AT,rr,K);
    const u=[];
    for(let i=0;i<K;i++){
        const ut=intt(new Int16Array(uprimeNTT[i]));
        const e1t=intt(new Int16Array(e1[i]));
        const ui=new Int16Array(N);
        for(let j=0;j<N;j++)ui[j]=modAdd(ut[j],e1t[j]);
        u[i]=ui;
    }

    // t_hat = byteDecode₁₂ from pk (NTT domain)
    const t_hat=[];
    let off=0;
    for(let i=0;i<K;i++){t_hat[i]=byteDecode(publicKey.slice(off,off+384),12);off+=384;}

    // v = iNTT(t_hat^T * r_ntt) + e2 + Decompress₁(m)
    const vprime=intt(vecDotNTT(t_hat,rr,K));
    const mu=polyFromMsg(m);
    const v=new Int16Array(N);
    for(let i=0;i<N;i++)v[i]=modAdd(modAdd(vprime[i],e2[i]),mu[i]);

    // ct = byteEncode_du(compress_du(u)) || byteEncode_dv(compress_dv(v))
    const ct=new Uint8Array(KYBER_CIPHERTEXTBYTES);
    off=0;
    for(let i=0;i<K;i++){ct.set(byteEncode(compress(u[i],KYBER_DU),KYBER_DU),off);off+=duBytes;}
    ct.set(byteEncode(compress(v,KYBER_DV),KYBER_DV),off);

    return {ciphertext:ct,sharedSecret:K_bar};  // return raw K_bar for noble compat
}

// ============================================================================
// Decaps — FIPS 203 §7.3 (NTT domain)
// ============================================================================
/** FIPS 203 decapsulation with implicit rejection and input length checks. */
function decapsulate(secretKey,ciphertext){
    const K = KYBER_K, eta1 = _KYBER_ETA1, eta2 = _KYBER_ETA2;
    const duBytes = 32 * KYBER_DU;

    // Explicit length checks. Without them, byteDecode() happily reads a short
    // buffer as zeros and a long one as trailing garbage, so a 2399-byte sk or a
    // sk with one extra byte decapsulated "successfully" into a wrong shared
    // secret. Ciphertext mismatches used to surface as an internal
    // `ctEqMask length mismatch` from deep inside the FO re-encryption instead of
    // an error that names the parameter.
    if(!(secretKey instanceof Uint8Array))
        throw new TypeError(`decapsulate: secretKey must be a Uint8Array, got ${secretKey===null?'null':typeof secretKey}`);
    if(!(ciphertext instanceof Uint8Array))
        throw new TypeError(`decapsulate: ciphertext must be a Uint8Array, got ${ciphertext===null?'null':typeof ciphertext}`);
    if(secretKey.length !== KYBER_SECRETKEYBYTES)
        throw new RangeError(`decapsulate: secretKey must be ${KYBER_SECRETKEYBYTES} bytes, got ${secretKey.length}`);
    if(ciphertext.length !== KYBER_CIPHERTEXTBYTES)
        throw new RangeError(`decapsulate: ciphertext must be ${KYBER_CIPHERTEXTBYTES} bytes, got ${ciphertext.length}`);

    // sk = byteEncode₁₂(s_hat) || pk || H(pk) || z
    const s=[];
    let off=0;
    for(let i=0;i<K;i++){s[i]=byteDecode(secretKey.slice(off,off+384),12);off+=384;}
    const pk=secretKey.slice(off,off+KYBER_PUBLICKEYBYTES);off+=KYBER_PUBLICKEYBYTES;
    const _h=secretKey.slice(off,off+32);off+=32;  // H(pk) — implicit-rejection check field
    const z=secretKey.slice(off,off+32);

    // ct = … || compress_du(u) || compress_dv(v)
    const u=[];
    off=0;
    for(let i=0;i<K;i++){u[i]=decompress(byteDecode(ciphertext.slice(off,off+duBytes),KYBER_DU),KYBER_DU);off+=duBytes;}
    const v=decompress(byteDecode(ciphertext.slice(off,off+32*KYBER_DV),KYBER_DV),KYBER_DV);

    // u → NTT, s_hat · NTT(u) → iNTT = s·u
    const uNTT=u.map(ui=>ntt(new Int16Array(ui)));
    const su=intt(vecDotNTT(s,uNTT,K));

    // v - s·u → m'
    const mp=new Int16Array(N);
    for(let i=0;i<N;i++)mp[i]=modSub(v[i],su[i]);
    const mPrime=polyToMsg(mp);

    // G(m'‖H(pk)) → (K_bar', r')
    const hpk=sha3_256(pk);
    const G2=sha3_512(new Uint8Array([...mPrime,...hpk]));
    const K_bar_prime=G2.slice(0,32), r2seed=G2.slice(32,64);
    const rho=new Uint8Array(pk.slice(K*384,K*384+32));

    // Re-encrypt: Â^T[i][j] = sampleNTT(ρ‖i‖j)
    const AT=[];
    for(let i=0;i<K;i++){
        AT[i]=[];
        for(let j=0;j<K;j++){
            const seed=new Uint8Array(34);
            seed.set(rho);seed[32]=i;seed[33]=j;
            AT[i][j]=sampleNTT(seed);
        }
    }

    const r2=[],e1_2=[];
    for(let i=0;i<K;i++){
        r2[i]=ntt(cbd(shake256(new Uint8Array([...r2seed,i]),64*eta1),eta1));
        e1_2[i]=ntt(cbd(shake256(new Uint8Array([...r2seed,i+K]),64*eta2),eta2));
    }
    const e2_2=cbd(shake256(new Uint8Array([...r2seed,2*K]),64*eta2),eta2);

    const uprime2NTT=matVecMulNTT(AT,r2,K);
    const u2=[];
    for(let i=0;i<K;i++){
        const ut=intt(new Int16Array(uprime2NTT[i]));
        const e1t=intt(new Int16Array(e1_2[i]));
        const ui=new Int16Array(N);
        for(let j=0;j<N;j++)ui[j]=modAdd(ut[j],e1t[j]);
        u2[i]=ui;
    }

    const t_hat2=[];
    let toff=0;
    for(let i=0;i<K;i++){t_hat2[i]=byteDecode(pk.slice(toff,toff+384),12);toff+=384;}
    const v2prime=intt(vecDotNTT(t_hat2,r2,K));
    const mu2=polyFromMsg(mPrime);
    const v2=new Int16Array(N);
    for(let i=0;i<N;i++)v2[i]=modAdd(modAdd(v2prime[i],e2_2[i]),mu2[i]);

    const ct2=new Uint8Array(KYBER_CIPHERTEXTBYTES);
    off=0;
    for(let i=0;i<K;i++){ct2.set(byteEncode(compress(u2[i],KYBER_DU),KYBER_DU),off);off+=duBytes;}
    ct2.set(byteEncode(compress(v2,KYBER_DV),KYBER_DV),off);

    // Constant-time FO implicit-rejection selection (FIPS 203 §7.3 step 8-10)
    const eqMask = ctEqMask(ciphertext, ct2);
    const K_ok = K_bar_prime;                       // matches → return K̂'
    const K_rej = shake256(new Uint8Array([...z,...ciphertext]),32);  // J(z‖c)
    const sharedSecret = ctSelectU8(K_ok, K_rej, eqMask);

    zeroizeU8(K_ok); zeroizeU8(K_rej);
    return sharedSecret;
}

// ============================================================================
// Key checks — FIPS 203 §7.2 (encapsulation key) / §7.3 (decapsulation key)
// ============================================================================

/**
 * Encapsulation key check — FIPS 203 §7.2.
 * Two conditions: length matches the active parameter set, and the 12-bit encoded
 * t̂ is canonical (byteEncode12 ∘ byteDecode12 is the identity). Values ≥ q survive
 * decoding but not re-encoding, which is exactly what the modulus check catches.
 * Returns a boolean; the ACVP keyCheck groups expect nothing else.
 */
function encapsKeyCheck(ek){
    if(!(ek instanceof Uint8Array)) return false;
    if(ek.length!==KYBER_PUBLICKEYBYTES) return false;
    const K=KYBER_K;
    for(let i=0;i<K;i++){
        const slice=ek.subarray(i*384,(i+1)*384);
        const reenc=byteEncode(byteDecode(slice,12),12);
        for(let j=0;j<reenc.length;j++) if(reenc[j]!==slice[j]) return false;
    }
    return true;
}

/**
 * Decapsulation key check — FIPS 203 §7.3.
 * Two conditions: length matches the active parameter set, and the stored H(ek)
 * agrees with a fresh hash of the embedded ek. The embedded ek is deliberately
 * not modulus-checked: FIPS 203 does not require it here, and ACVP marks keys as
 * valid when only the hash agrees.
 */
function decapsKeyCheck(dk){
    if(!(dk instanceof Uint8Array)) return false;
    if(dk.length!==KYBER_SECRETKEYBYTES) return false;
    const K=KYBER_K;
    const ekOff=K*384;
    const ek=dk.subarray(ekOff,ekOff+KYBER_PUBLICKEYBYTES);
    const stored=dk.subarray(ekOff+KYBER_PUBLICKEYBYTES,ekOff+KYBER_PUBLICKEYBYTES+32);
    const fresh=sha3_256(ek);
    for(let i=0;i<32;i++) if(stored[i]!==fresh[i]) return false;
    return true;
}

// ============================================================================
// Module export
// ============================================================================
const MLKEM768 = {
    generateKeypair,encapsulate,decapsulate,
    // Deterministic variants — KAT/ACVP only (see keygenDerand doc comment)
    generateKeypairDerand: keygenDerand, encapsulateDerand: encapsDerand,
    // Input validation — FIPS 203 §7.2 / §7.3
    encapsKeyCheck, decapsKeyCheck,
    get PUBLIC_KEY_BYTES() { return KYBER_PUBLICKEYBYTES; },
    get SECRET_KEY_BYTES() { return KYBER_SECRETKEYBYTES; },
    get CIPHERTEXT_BYTES() { return KYBER_CIPHERTEXTBYTES; },
    get SHARED_SECRET_BYTES() { return KYBER_SSBYTES; },
    // NTT core helpers
    ntt,intt,NTT:ntt,iNTT:intt,
    polyMulNTT,polyAddNTT,vecDotNTT,matVecMulNTT,vecAddNTT,
    compress,decompress,byteEncode,byteDecode,
    modAdd,modSub,modMul,modNeg,sampleNTT,cbd,cbd2,
    polyFromMsg,polyToMsg,
    sha3_256,sha3_512,shake128,shake256,
    ZETAS,
    // Constant-time helpers (audit/tvla)
    ctSelectU8,ctEqMask,zeroizeU8,zeroizeI16,zeroizePolyVec,
    // Algorithm agility — runtime parameter switching
    get currentParamSet() { return _currentParamSet; },
    loadParams,listParamSets,getParams,MLKEM_PARAMS,
    // Back-compat aliases (legacy time-domain names → NTT semantics)
    polyMul:polyMulNTT,
    vecDot:vecDotNTT,
    matVecMul:matVecMulNTT,
    vecAdd:vecAddNTT,
    samplePoly:samplePolyCompat,
};

if(typeof module!=='undefined'&&module.exports)module.exports=MLKEM768;
if (typeof window !== 'undefined') window.MLKEM768 = MLKEM768;
if (typeof module !== 'undefined' && module.exports) module.exports = MLKEM768;
})();
