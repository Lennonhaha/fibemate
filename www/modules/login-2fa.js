// SPDX-License-Identifier: GPL-3.0-only
/**
 * www/modules/login-2fa.js — the second factor of the password login.
 *
 * The server answers a 2FA-enabled account with
 *   { twoFARequired: true, ticket }
 * instead of a token. The web page used to ignore that answer, store `undefined`
 * as the token, and then bounce between app.html and main-tiled.html until the
 * fk_bounce guard gave up - "after login it flashes three times and throws me
 * out" (2026-11-28). This module owns the one contract that was wrong:
 * /api/auth/2fa/verify-login takes { ticket, code } or { ticket, recoveryCode }.
 *
 * It is deliberately free of DOM and fetch globals so scripts/test-2fa-login-flow.cjs
 * can drive every branch.
 */
(function (root) {
  'use strict';

  var ENDPOINT = '/auth/2fa/verify-login';

  /**
   * Build the request body. A six-digit string is a TOTP code; anything else is
   * treated as a recovery code (dashes and spaces are cosmetic and stripped).
   * `username` is intentionally absent: the ticket already identifies the user,
   * and sending a username is what made the older web module fail with 400.
   */
  function payload(ticket, input) {
    var id = String(ticket == null ? '' : ticket).trim();
    if (!id) throw new Error('缺少两步验证票据，请重新登录');
    var raw = String(input == null ? '' : input).trim();
    if (/^[0-9]{6}$/.test(raw)) return { ticket: id, code: raw };
    var recovery = raw.toUpperCase().replace(/[\s-]/g, '');
    if (!recovery) throw new Error('请输入 6 位验证码或恢复码');
    return { ticket: id, recoveryCode: recovery };
  }

  /**
   * Refuse to persist anything that is not a token. Saving `undefined` here is
   * what turned a missing second factor into a login loop.
   */
  function requireToken(data) {
    if (!data || typeof data.token !== 'string' || !data.token) {
      var err = new Error('登录响应缺少 token');
      err.code = 'E_NO_TOKEN';
      throw err;
    }
    return data;
  }

  async function verify(apiBase, ticket, input, fetchImpl) {
    var f = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!f) throw new Error('no fetch implementation');
    var res = await f(String(apiBase) + ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload(ticket, input))
    });
    var data = {};
    try { data = await res.json(); } catch (_) { data = {}; }
    if (res.ok) return requireToken(data);
    var err = new Error(data.error || ('两步验证失败 (' + res.status + ')'));
    err.status = res.status;
    err.code = data.code || '';
    throw err;
  }

  var api = { endpoint: ENDPOINT, payload: payload, requireToken: requireToken, verify: verify };
  root.Login2FA = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
