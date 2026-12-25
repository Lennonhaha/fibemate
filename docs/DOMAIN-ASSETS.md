# Domain assets

Status: current as of 2026-11-26.

## What we hold

| Domain | Role | Where it points | Certificate |
|---|---|---|---|
| `fibemate.net` | primary site | this host (A record `<server-ip>`) | Let's Encrypt, `fibemate.net` + `www.fibemate.net`, valid to 2027-02-13 |
| `fibemate.link` | brand asset, **redirect only** | same host (A record `<server-ip>`) | Let's Encrypt, `fibemate.link`, valid to 2027-01-07 |

`fibemate.link` is kept for two reasons: it is cheap to keep, and it preserves the
option of switching to it if `.net` ever becomes unusable (DNS, filing, or access
problems). Keeping the name is an option, not a deployment.

## What `.link` does today

`/etc/nginx/sites-enabled/fibemate.link` is redirect-only, for both HTTP and HTTPS:

```text
server_name fibemate.link www.fibemate.link;
listen 80            -> return 301 https://fibemate.net$request_uri
listen 8443 ssl ...  -> return 301 https://fibemate.net$request_uri
```

No site content is served from `.link`. It is not a mirror, has no separate
document root, and is not a second copy of the release tree.

A probe that reports "200, 215 KB" for `https://fibemate.link` has followed the
301 and is describing `fibemate.net`. The `.link` response itself is a 301 with
an empty body. This matters because "there is a second live copy" and "there is a
redirect" call for opposite kinds of work: the first needs a sync pipeline and a
second certificate lifecycle, the second needs nothing.

## What we deliberately do not do

- No second server block serving content, no shared-root mirror.
- No `canonical` tag work: there is no duplicate to disambiguate while `.link`
  redirects.
- No double deploy. One release tree, one deployment, both names covered.

If `.net` ever needs to be replaced, `.link` becomes a real site at that point:
add a content server block against the same release tree, add `canonical`, and
only then worry about cross-domain SEO. Doing it now buys nothing and adds a
second thing that can silently fall out of date.

## Re-evaluate when

- `.net` resolution fails, or the certificate for `.net` cannot be renewed.
- `.net` becomes unreachable in a region that matters to users.
- The domain is needed for something other than a redirect.

## Renewal

Both certificates renew through `certbot.timer` (twice daily). `.link` uses the
DNS-01 challenge with the `dns-aliyun` plugin and `/etc/letsencrypt/aliyun.ini`;
`.net` renews separately. Both renewal configs use `renew_before_expiry = 30 days`.

A dry run on 2026-11-26 succeeded end to end:

```text
certbot renew --cert-name fibemate.link --dry-run
Congratulations, all simulated renewals succeeded
```

That is the check that matters: not "renewal is configured", but "renewal works
today". Configuration that has never been exercised is a guess.

## Expiry monitoring

`scripts/cert-expiry-check.sh` reads every certificate under
`/etc/letsencrypt/live`, reports the days left, and exits non-zero inside the
warning window (30 days by default, 7 days hard). It is meant to run daily from
cron with `--notify`.

The notification path moved from a DingTalk webhook to SMTP on 2026-12-21
(#1014). The old channel answered **HTTP 200 even when it rejected the message**,
with `{"errcode":300005,"errmsg":"token is not exist"}` in the body, so a sender
that checked only the status code reported success for a dead channel — and
after the token was revoked that is exactly what it would have done. SMTP
replaces it because the reply is per recipient: an unreachable server, a rejected
login or a refused address each surface as an error.

The script reads its channel settings from `/opt/fibemate/shared/.env`:
`SMTP_HOST` (default `smtp.qq.com`), `SMTP_PORT` (default `465`),
`SMTP_USER`, `SMTP_PASS` (the SMTP authorisation code, not the account
password) and `ALERT_EMAIL_TO`. Credentials are never passed on the command
line, so they cannot leak into a process list.

**Current state (2026-12-21):** those three values are not in the file yet, so
`--notify` prints `mail channel not configured ... missing SMTP_USER SMTP_PASS
ALERT_EMAIL_TO`, writes a logger ALERT and exits 1. That is the honest state — an
alert channel that is known to be down must not look green. The 30-day window for `fibemate.net` opens
on 2027-01-14, so the values need to be in place before then.
