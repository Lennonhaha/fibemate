// SPDX-License-Identifier: GPL-3.0-only
/**
 * The web login's second factor, tested against the contract the server enforces.
 *
 * Context: an account with 2FA enabled gets { twoFARequired, ticket } from
 * /api/auth/login instead of a token. The page ignored it, stored `undefined`,
 * and verify then answered 401 forever -> "flashes three times and throws me out"
 * (2026-11-28, accounts 007 and 009). The old web module also posted
 * { username, code }, which the server rejects with 400 because it keys the
 * ticket, not the username.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Login2FA = require(path.join(__dirname, '..', 'www', 'modules', 'login-2fa.js'));

let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log('PASS ' + name);
  } catch (e) {
    failures += 1;
    console.log('FAIL ' + name + ' :: ' + (e && e.message));
  }
};

const TICKET = 'a'.repeat(64);

const fakeFetch = (status, body) => {
  const calls = [];
  const impl = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  impl.calls = calls;
  return impl;
};

(async () => {
  await check('six digits become { ticket, code }', () => {
    assert.deepStrictEqual(Login2FA.payload(TICKET, ' 123456 '), { ticket: TICKET, code: '123456' });
  });

  await check('the body never carries a username (the old web bug)', () => {
    const body = JSON.stringify(Login2FA.payload(TICKET, '123456'));
    assert.ok(!/username/.test(body), 'payload must not include username: ' + body);
  });

  await check('a recovery code becomes { ticket, recoveryCode } with separators removed', () => {
    assert.deepStrictEqual(
      Login2FA.payload(TICKET, ' abcd-efgh 2345 '),
      { ticket: TICKET, recoveryCode: 'ABCDEFGH2345' }
    );
  });

  await check('five digits are not a TOTP code (treated as recovery input)', () => {
    const body = Login2FA.payload(TICKET, '12345');
    assert.ok(body.recoveryCode === '12345' && !('code' in body), JSON.stringify(body));
  });

  await check('an empty code is refused before the network', () => {
    assert.throws(() => Login2FA.payload(TICKET, '   '), /6 位验证码或恢复码/);
  });

  await check('a missing ticket is refused before the network', () => {
    assert.throws(() => Login2FA.payload('', '123456'), /票据/);
  });

  await check('verify posts to the ticket endpoint and returns the token payload', async () => {
    const f = fakeFetch(200, { token: 'T', refreshToken: 'R', userId: 'u1', deviceId: 'd1' });
    const data = await Login2FA.verify('/api', TICKET, '123456', f);
    assert.strictEqual(data.token, 'T');
    assert.strictEqual(f.calls.length, 1);
    assert.ok(f.calls[0].url.endsWith('/auth/2fa/verify-login'), f.calls[0].url);
    assert.strictEqual(f.calls[0].opts.method, 'POST');
    assert.deepStrictEqual(JSON.parse(f.calls[0].opts.body), { ticket: TICKET, code: '123456' });
  });

  await check('a 200 without a token is a failure, not a silent success', async () => {
    const f = fakeFetch(200, { twoFARequired: true, ticket: 'x' });
    await assert.rejects(() => Login2FA.verify('/api', TICKET, '123456', f), /缺少 token/);
  });

  await check('a wrong code surfaces the server message and its status', async () => {
    const f = fakeFetch(401, { error: '验证码或恢复码错误' });
    let caught = null;
    try { await Login2FA.verify('/api', TICKET, '000000', f); } catch (e) { caught = e; }
    assert.ok(caught, 'should have thrown');
    assert.strictEqual(caught.status, 401);
    assert.strictEqual(caught.message, '验证码或恢复码错误');
  });

  await check('too many attempts (429) keeps its status so the page can say "log in again"', async () => {
    const f = fakeFetch(429, { error: '验证失败次数过多，请重新登录' });
    let caught = null;
    try { await Login2FA.verify('/api', TICKET, '000000', f); } catch (e) { caught = e; }
    assert.strictEqual(caught && caught.status, 429);
  });

  await check('requireToken rejects the ticket response that used to be persisted', () => {
    assert.throws(
      () => Login2FA.requireToken({ twoFARequired: true, ticket: TICKET }),
      (e) => e.code === 'E_NO_TOKEN'
    );
    assert.strictEqual(Login2FA.requireToken({ token: 'T' }).token, 'T');
  });

  // Wiring smoke: the module is only useful if the page actually asks for the
  // code and loads the module. Run this file with a path argument to check any
  // revision (that is how the negative control was produced).
  const appHtmlPath = process.argv[2] || path.join(__dirname, '..', 'www', 'app.html');
  const page = fs.readFileSync(appHtmlPath, 'utf8');
  await check('app.html handles twoFARequired and loads the module (' + path.basename(path.dirname(path.dirname(appHtmlPath))) + ')', () => {
    assert.ok(/data\.twoFARequired/.test(page), 'app.html never checks twoFARequired');
    assert.ok(/modules\/login-2fa\.js/.test(page), 'app.html does not load modules/login-2fa.js');
    assert.ok(/beginTwoFA\(/.test(page), 'no beginTwoFA call');
  });
  await check('app.html refuses to persist a response without a token', () => {
    assert.ok(/requireToken\(data\)/.test(page), 'saveAuth does not call requireToken');
  });

  console.log(failures === 0 ? 'ALL PASS (12 checks)' : failures + ' check(s) failed');
  process.exit(failures === 0 ? 0 : 1);
})();
