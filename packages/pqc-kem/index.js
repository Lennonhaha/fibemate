// SPDX-License-Identifier: Apache-2.0
/**
 * @fibemate/pqc-kem - ML-KEM-768 (FIPS 203)
 *
 * Dual-backend: C native addon (preferred) -> pure JS (fallback).
 */

const fs = require('fs');
const path = require('path');
const JS = require('./src/ml-kem-768');

// Native addon detection
//
// The addon is optional, but a silent downgrade is not. A load failure or a
// failed self-test used to be swallowed, so the process ran the pure JS backend
// with no trace of why -- and a transient fault stayed permanent for the life of
// the process. Both backends fail closed on a broken CSPRNG (see #344), so this
// is about diagnosability, not key material (#348).
const NATIVE_ADDON_PATH = './native/build/Release/mlkem.node';
const NATIVE_ADDON_FILE = path.join(__dirname, 'native', 'build', 'Release', 'mlkem.node');

// Opt-in: the operator asked for the native backend and must not silently get
// the JS one. Default stays permissive on purpose -- Windows and JS-only
// installs are supported configurations, and their silence is asserted by
// test/fallback-logging.test.js.
const REQUIRE_NATIVE = process.env.MLKEM_REQUIRE_NATIVE === '1';

function nativeSelfTest(addon) {
    const k = addon.keygen();
    const e = addon.encaps(k[0]);
    const d = addon.decaps(e[0], k[1]);
    if (!Buffer.from(d).equals(e[1])) throw new Error('native self-test failed');
}

function describe(err) {
    if (!err) return { code: null, message: 'unknown error' };
    return { code: err.code || null, message: err.message || String(err) };
}

/**
 * Load and self-test the addon. Returns the addon, or null plus the reason it
 * was rejected. Exported for tests: the two failure branches cannot be reached
 * on a machine where the addon is simply not built.
 */
function detectNative(opts) {
    const requireAddon = (opts && opts.require) || require;
    const addonExists = (opts && opts.exists) || (() => fs.existsSync(NATIVE_ADDON_FILE));

    let native = null;
    let fallback = null;

    try {
        native = requireAddon(NATIVE_ADDON_PATH);
    } catch (err) {
        // A missing addon is a supported configuration (Windows, JS-only
        // installs), so it stays silent by default. It is not silent under
        // MLKEM_REQUIRE_NATIVE=1: an absent file and an unloadable file are the
        // same failure to the caller who required the native backend.
        const stage = addonExists() ? 'load' : 'missing';
        if (stage === 'load' || REQUIRE_NATIVE) fallback = Object.assign({ stage }, describe(err));
    }

    if (native) {
        try {
            nativeSelfTest(native);
        } catch (err) {
            fallback = Object.assign({ stage: 'self-test' }, describe(err));
            native = null;
        }
    }

    return { native, fallback };
}

const detected = detectNative();
const native = detected.native;
const nativeFallback = detected.fallback;

if (nativeFallback && REQUIRE_NATIVE) {
    // Fail closed at load time. A warning is the right signal for a default
    // install; it is the wrong signal for a host that asked for native, where
    // the JS backend is a silent downgrade of the security-relevant path.
    const err = new Error(
        'native ML-KEM addon required (MLKEM_REQUIRE_NATIVE=1) but unavailable (' +
        nativeFallback.stage + ': ' + (nativeFallback.code || nativeFallback.message) + ')'
    );
    err.code = 'FIBEMATE_PQC_KEM_NATIVE_REQUIRED';
    throw err;
}

if (nativeFallback) {
    process.emitWarning(
        'native ML-KEM addon disabled (' + nativeFallback.stage + ': ' +
        (nativeFallback.code || nativeFallback.message) + '); using the pure JS backend',
        { code: 'FIBEMATE_PQC_KEM_JS_FALLBACK' }
    );
}

const usingNative = !!native;

// Bridged API
function generateKeypair() {
    if (!native) return JS.generateKeypair();
    const [pk, sk] = native.keygen();
    return {
        publicKey:  new Uint8Array(pk.buffer, pk.byteOffset, pk.length),
        secretKey:  new Uint8Array(sk.buffer, sk.byteOffset, sk.length),
    };
}

function encapsulate(publicKey) {
    // Boundary validation, before either backend. A non-canonical ek is refused by
    // FIPS 203 §7.2; the native backend would otherwise read whatever the caller
    // passed as if it were a well-formed key.
    if (!(publicKey instanceof Uint8Array)) {
        throw new TypeError(`encapsulate: publicKey must be a Uint8Array, got ${publicKey === null ? 'null' : typeof publicKey}`);
    }
    if (publicKey.length !== JS.PUBLIC_KEY_BYTES) {
        throw new RangeError(`encapsulate: public key must be ${JS.PUBLIC_KEY_BYTES} bytes, got ${publicKey.length}`);
    }
    if (!JS.encapsKeyCheck(publicKey)) {
        throw new Error('encapsulate: public key is not canonical (FIPS 203 7.2)');
    }
    if (!native) return JS.encapsulate(publicKey);
    const [ct, ss] = native.encaps(publicKey);
    return {
        ciphertext:   new Uint8Array(ct.buffer, ct.byteOffset, ct.length),
        sharedSecret: Buffer.from(ss),
    };
}

function decapsulate(secretKey, ciphertext) {
    // Boundary validation, before either backend. The JS backend used to accept a
    // secret key of any length (a 2399- or 2401-byte sk both "decapsulated" into a
    // wrong 32-byte secret), and the native backend receives raw pointers — so a
    // wrong length is not just a wrong answer there, it is out-of-bounds read.
    if (!(secretKey instanceof Uint8Array)) {
        throw new TypeError(`decapsulate: secretKey must be a Uint8Array, got ${secretKey === null ? 'null' : typeof secretKey}`);
    }
    if (!(ciphertext instanceof Uint8Array)) {
        throw new TypeError(`decapsulate: ciphertext must be a Uint8Array, got ${ciphertext === null ? 'null' : typeof ciphertext}`);
    }
    if (secretKey.length !== JS.SECRET_KEY_BYTES) {
        throw new RangeError(`decapsulate: secretKey must be ${JS.SECRET_KEY_BYTES} bytes, got ${secretKey.length}`);
    }
    if (ciphertext.length !== JS.CIPHERTEXT_BYTES) {
        throw new RangeError(`decapsulate: ciphertext must be ${JS.CIPHERTEXT_BYTES} bytes, got ${ciphertext.length}`);
    }
    // FIPS 203 §7.3: the stored H(ek) has to agree with the embedded ek, otherwise
    // the key is inconsistent and decapsulation would silently return a wrong secret.
    if (!JS.decapsKeyCheck(secretKey)) {
        throw new Error('decapsulate: secret key is inconsistent (H(ek) mismatch, FIPS 203 7.3)');
    }
    if (!native) return JS.decapsulate(secretKey, ciphertext);
    const buf = native.decaps(ciphertext, secretKey);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
}

module.exports = {
    usingNative,
    nativeFallback,
    detectNative,
    generateKeypair,
    encapsulate,
    decapsulate,
    // Deterministic variants for KAT / ACVP vectors. Always the JS backend, even when the
    // native addon is present: the native addon takes (z, d) in the opposite order and has
    // its own harness (scripts/test-native-addon.cjs). Do not pass reused entropy.
    generateKeypairDerand: (d, z) => JS.generateKeypairDerand(d, z),
    encapsulateDerand: (publicKey, m) => JS.encapsulateDerand(publicKey, m),
    // Input validation, FIPS 203 §7.2 / §7.3. True means the key is well-formed for
    // the parameter set currently selected by loadParams().
    encapsKeyCheck: (ek) => JS.encapsKeyCheck(ek),
    decapsKeyCheck: (dk) => JS.decapsKeyCheck(dk),
    HybridKeyExchange: require('./src/hybrid').HybridKeyExchange,
    get PUBLIC_KEY_BYTES()   { return JS.PUBLIC_KEY_BYTES; },
    get SECRET_KEY_BYTES()   { return JS.SECRET_KEY_BYTES; },
    get CIPHERTEXT_BYTES()   { return JS.CIPHERTEXT_BYTES; },
    get SHARED_SECRET_BYTES(){ return JS.SHARED_SECRET_BYTES; },
    // Algorithm agility - runtime parameter switching (forwarded from JS backend)
    get currentParamSet()    { return JS.currentParamSet; },
    loadParams:              JS.loadParams,
    listParamSets:           JS.listParamSets,
    getParams:               JS.getParams,
    MLKEM_PARAMS:            JS.MLKEM_PARAMS,
    compress:    JS.compress,
    decompress:  JS.decompress,
    byteEncode:  JS.byteEncode,
    byteDecode:  JS.byteDecode,
    polyMul:     JS.polyMul,
    vecAdd:      JS.vecAdd,
    vecDot:      JS.vecDot,
    matVecMul:   JS.matVecMul,
    modAdd:      JS.modAdd,
    modSub:      JS.modSub,
    modMul:      JS.modMul,
    samplePoly:  JS.samplePoly,
    sha3_256:    JS.sha3_256,
    sha3_512:    JS.sha3_512,
    shake128:    JS.shake128,
    shake256:    JS.shake256,
};
