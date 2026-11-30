// test-www-kem-browser.cjs — run the served ML-KEM bundle in a real browser.
// SPDX-License-Identifier: GPL-3.0-only
//
// www/crypto/ml-kem-768.js is what the site actually executes, and npm test runs
// Node. The gap is not theoretical: the bundle needed `require('./params')` and a
// SHA-3 backend that Node supplies and a browser does not, and the Node smoke test
// hid both by handing it a require() shim. So this runs the file in Chromium against
// NIST ACVP vectors, which are ground truth that does not care about the runtime.
//
//   node scripts/test-www-kem-browser.cjs            headless
//   node scripts/test-www-kem-browser.cjs --headed   watch it
//
// Needs `npx playwright install chromium` once.
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WWW = path.join(ROOT, 'www');
const VECTORS = path.join(ROOT, 'packages/pqc-kem/test/vectors');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.css': 'text/css' };

function serve() {
    const server = http.createServer((req, res) => {
        const url = decodeURIComponent(req.url.split('?')[0]);
        if (url === '/__kemtest.html' || url === '/__importtest.html') {
            res.writeHead(200, { 'content-type': MIME['.html'] });
            return res.end(pages[url]);
        }
        const file = path.join(WWW, url);
        if (!file.startsWith(WWW) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            res.writeHead(404); return res.end('not found');
        }
        res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// Two harness pages: one that loads the bundle the way <script src> does, one that
// loads it the way the demo page does (import()).
const pages = {
    '/__kemtest.html': `<!doctype html><meta charset="utf-8"><title>kem</title>
<script src="/crypto/ml-kem-768.js"></script>
<script>
window.__result = (function () {
  const M = window.MLKEM768;
  if (!M) return { error: 'window.MLKEM768 missing' };
  const hex = (u8) => Array.from(u8).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const unhex = (h) => new Uint8Array(h.match(/.{1,2}/g).map((x) => parseInt(x, 16)));
  const out = { checks: [] };
  const eq = (a, b) => hex(a) === hex(b);
  for (const v of window.__vectors || []) {
    if (v.kind === 'keygen') {
      const kp = M.generateKeypairDerand(unhex(v.d), unhex(v.z));
      out.checks.push({ name: v.name + ' ek', ok: eq(kp.publicKey, unhex(v.ek)) });
      out.checks.push({ name: v.name + ' dk', ok: eq(kp.secretKey, unhex(v.dk)) });
    } else {
      const e = M.encapsulateDerand(unhex(v.ek), unhex(v.m));
      out.checks.push({ name: v.name + ' ct', ok: eq(e.ciphertext, unhex(v.expectedC)) });
      out.checks.push({ name: v.name + ' ss', ok: eq(e.sharedSecret, unhex(v.expectedK)) });
    }
  }
  // Round trip through the public API, plus implicit rejection on a tampered ct.
  const kp = M.generateKeypair();
  const enc = M.encapsulate(kp.publicKey);
  const dec = M.decapsulate(kp.secretKey, enc.ciphertext);
  out.checks.push({ name: 'round trip', ok: hex(dec.sharedSecret ?? dec) === hex(enc.sharedSecret) });
  out.checks.push({ name: 'sizes 1184/2400/1088/32', ok: kp.publicKey.length === 1184 && kp.secretKey.length === 2400 && enc.ciphertext.length === 1088 && (enc.sharedSecret.length === 32) });
  const bad = new Uint8Array(enc.ciphertext); bad[17] ^= 1;
  let rejected = false, threw = false;
  try { const d2 = M.decapsulate(kp.secretKey, bad); rejected = hex(d2.sharedSecret ?? d2) !== hex(enc.sharedSecret); } catch (_) { threw = true; }
  out.checks.push({ name: 'tampered ct is implicitly rejected (no throw)', ok: rejected && !threw });
  // The old hand-written file exported these; nothing should depend on them now.
  out.checks.push({ name: 'no legacy keygen/encaps/decaps aliases', ok: !M.keygen && !M.encaps && !M.decaps });
  return out;
})();
</script>`,
    '/__importtest.html': `<!doctype html><meta charset="utf-8"><title>kem import</title>
<script type="module">
try {
  await import('/crypto/ml-kem-768.js');
  const M = window.MLKEM768;
  const kp = M && M.generateKeypair();
  document.title = M ? (kp.publicKey.length === 1184 ? 'IMPORT-OK' : 'IMPORT-SIZES') : 'IMPORT-NO-GLOBAL';
} catch (e) {
  document.title = 'IMPORT-THREW ' + e.message;
}
</script>`,
};

function loadVectors() {
    const out = [];
    const keygen = JSON.parse(fs.readFileSync(path.join(VECTORS, 'mlkem-keygen.json'), 'utf8'));
    const g768 = keygen.groups.find((g) => g.parameterSet === 'ML-KEM-768');
    for (const t of g768.tests.slice(0, 2)) {
        out.push({ kind: 'keygen', name: 'ACVP keygen tc' + t.tcId, d: t.d, z: t.z, ek: t.ek, dk: t.dk });
    }
    const enc = JSON.parse(fs.readFileSync(path.join(VECTORS, 'mlkem-encapdecap.json'), 'utf8'));
    const e768 = enc.groups.find((g) => g.parameterSet === 'ML-KEM-768' && g.function === 'encapsulation');
    for (const t of e768.tests.slice(0, 2)) {
        out.push({ kind: 'encaps', name: 'ACVP encap tc' + t.tcId, ek: t.ek, m: t.m, expectedC: t.expectedC, expectedK: t.expectedK });
    }
    return out;
}

(async () => {
    let chromium;
    try { ({ chromium } = require('playwright')); } catch (_) {
        console.error('playwright is not installed — npm install --save-dev playwright && npx playwright install chromium');
        process.exit(2);
    }
    const vectors = loadVectors();
    const server = await serve();
    const base = 'http://127.0.0.1:' + server.address().port;
    const browser = await chromium.launch({ headless: !process.argv.includes('--headed') });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

    let fails = 0;
    const check = (ok, label) => { console.log((ok ? 'PASS' : 'FAIL') + '  ' + label); if (!ok) fails++; };

    // 1. <script src> path, NIST vectors.
    await page.addInitScript((v) => { window.__vectors = v; }, vectors);
    await page.goto(base + '/__kemtest.html', { waitUntil: 'load' });
    const result = await page.evaluate(() => window.__result);
    if (result.error) {
        check(false, '<script src> bundle evaluated: ' + result.error);
    } else {
        check(true, '<script src> bundle evaluated and exposed window.MLKEM768');
        for (const c of result.checks) check(c.ok, c.name);
    }

    // 2. import() path (the demo page's loader).
    const page2 = await browser.newPage();
    await page2.goto(base + '/__importtest.html', { waitUntil: 'load' });
    await page2.waitForFunction(() => document.title.startsWith('IMPORT'), null, { timeout: 20000 }).catch(() => {});
    const title = await page2.title();
    check(title === 'IMPORT-OK', 'import() path: ' + title);

    // 3. A real page on the site that uses the bundle without any harness.
    const page3 = await browser.newPage();
    await page3.goto(base + '/mlkem-quickstart.html', { waitUntil: 'load' });
    const verify = await page3.evaluate(() => (document.getElementById('verify') || {}).textContent || '');
    check(/一致|match/i.test(verify), 'mlkem-quickstart.html reports matching shared secrets (' + verify.trim().slice(0, 40) + ')');

    // 4. The demo page drives the same bundle through import() and a button flow.
    //    It used to read `mod.default || mod` from a classic script and sat on
    //    "Module loaded but missing exports".
    const page4 = await browser.newPage();
    await page4.goto(base + '/demo/index.html', { waitUntil: 'load' });
    await page4.click('#btnInit');
    await page4.waitForFunction(() => /Loaded|❌/.test((document.getElementById('initStatus') || {}).textContent || ''), null, { timeout: 20000 }).catch(() => {});
    const initText = await page4.evaluate(() => (document.getElementById('initStatus') || {}).textContent || '');
    check(/Loaded/.test(initText), 'demo/index.html loads the bundle (' + initText.trim().slice(0, 40) + ')');
    await page4.click('#btnKeygen').catch(() => {});
    await page4.waitForFunction(() => /ms|❌/.test((document.getElementById('keygenStatus') || {}).textContent || ''), null, { timeout: 30000 }).catch(() => {});
    const kgText = await page4.evaluate(() => (document.getElementById('keygenStatus') || {}).textContent || '');
    check(/ms/.test(kgText), 'demo/index.html generates a keypair (' + kgText.trim().slice(0, 40) + ')');

    if (errors.length) {
        for (const e of errors) console.log('  page error: ' + e);
        check(false, 'no page errors (' + errors.length + ')');
    } else {
        check(true, 'no page errors');
    }

    await browser.close();
    server.close();
    console.log(fails ? 'BROWSER KAT: ' + fails + ' failure(s)' : 'BROWSER KAT: all checks passed');
    process.exit(fails ? 1 : 0);
})();
