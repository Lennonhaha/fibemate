#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-only
#
# Cert expiry check for fibemate.net and fibemate.link.
#
# Why this exists: certbot renews twice a day and the renewal configs say
# "renew 30 days before expiry", so the honest question is not "is renewal
# configured" but "did it actually renew". Nothing watched that. certbot does
# not tell anyone when a renewal fails; the site just starts serving an expired
# certificate one morning.
#
# Exit codes: 0 = everything fine, 1 = any cert-expiry failure (at least one
# cert inside the warning or hard window, unreadable/no certificates, or the
# notification channel itself failed). Every failure is written through logger
# and, with --notify, mailed to ALERT_EMAIL_TO.
#
# Usage:
#   check-cert-expiry.sh [--warn-days 30] [--hard-days 7] [--notify] [--test-notify]
#
# --notify mails ALERT_EMAIL_TO over SMTP when the state changes, or every
#          STATE_REPEAT_DAYS days while the state is not "ok".
# --test-notify sends one clearly marked test message and exits.
#
# The channel moved from a DingTalk webhook to SMTP on 2026-12-21 (#1014): the
# webhook token was revoked, and a channel that answers HTTP 200 with an error
# body is the kind of 200 that reads as green while nothing was delivered. SMTP
# returns a reply per recipient instead.
#
# Channel settings come from $ENV_FILE, never from the command line, so the
# password cannot end up in a process list:
#   SMTP_HOST        default smtp.qq.com
#   SMTP_PORT        default 465 (implicit TLS)
#   SMTP_USER        the mailbox that authenticates and appears in From
#   SMTP_PASS        its SMTP authorisation code (not the account password)
#   ALERT_EMAIL_TO   one address, or several separated by commas
# When one of the three required values is missing the script exits 1, writes a
# logger ALERT and names it; it never silently skips an alert.
# MAIL_DRY_RUN=1 prints the message and exits 0 without opening a connection, so
# the wording can be tested without credentials.

set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=scripts/lib/alert-channel.sh
. "$SCRIPT_DIR/lib/alert-channel.sh"

WARN_DAYS=30
HARD_DAYS=7
NOTIFY=0
TEST_NOTIFY=0
STATE_REPEAT_DAYS=3
LIVE_DIR="${LIVE_DIR:-/etc/letsencrypt/live}"
ENV_FILE="${ENV_FILE:-/opt/fibemate/shared/.env}"
STATE_DIR="${STATE_DIR:-/var/lib/fibemate}"
STATE_FILE="$STATE_DIR/cert-expiry.state"

while [ $# -gt 0 ]; do
    case "$1" in
        --warn-days) WARN_DAYS="${2:-30}"; shift 2 ;;
        --hard-days) HARD_DAYS="${2:-7}"; shift 2 ;;
        --notify) NOTIFY=1; shift ;;
        --test-notify) TEST_NOTIFY=1; shift ;;
        -h|--help) sed -n '2,34p' "$0"; exit 0 ;;
        *) echo "unknown argument: $1" >&2; exit 64 ;;
    esac
done

log() { alert_log fibemate-cert-expiry "$*"; }
mail_send() { alert_mail_send "$@"; }

if [ "$TEST_NOTIFY" = "1" ]; then
    if mail_send "FIBEMATE cert-expiry check: test message at $(date '+%Y-%m-%d %H:%M:%S %Z')" "If you can read this, the alert channel works."; then
        log "test notify: delivered"
        echo "test notify: delivered"
        exit 0
    fi
    log "ALERT test notify FAILED"
    echo "test notify: FAILED" >&2
    exit 1
fi

if [ ! -d "$LIVE_DIR" ]; then
    log "ALERT no $LIVE_DIR on this host; cannot check certificates"
    echo "no $LIVE_DIR on this host; cannot check certificates" >&2
    exit 1
fi

now=$(date +%s)
worst=0          # 0 ok, 1 warn, 2 hard
worst_days=99999
lines=""

for dir in "$LIVE_DIR"/*/; do
    name=$(basename "$dir")
    cert="$dir/fullchain.pem"
    [ -f "$cert" ] || continue
    not_after=$(openssl x509 -enddate -noout -in "$cert" 2>/dev/null | cut -d= -f2-)
    if [ -z "$not_after" ]; then
        lines="$lines$name: UNREADABLE"$'\n'
        worst=2
        continue
    fi
    end=$(date -d "$not_after" +%s 2>/dev/null || echo 0)
    if [ "$end" = "0" ]; then
        lines="$lines$name: UNPARSEABLE '$not_after'"$'\n'
        worst=2
        continue
    fi
    days=$(( (end - now) / 86400 ))
    [ "$days" -lt "$worst_days" ] && worst_days=$days
    state="ok"
    if [ "$days" -lt "$HARD_DAYS" ]; then
        state="HARD"
        worst=2
    elif [ "$days" -lt "$WARN_DAYS" ]; then
        state="WARN"
        [ "$worst" -lt 1 ] && worst=1
    fi
    lines="$lines$name: ${days}d left (${state}) expires $not_after"$'\n'
done

if [ -z "$lines" ]; then
    log "ALERT no certificates found under $LIVE_DIR"
    echo "no certificates found under $LIVE_DIR" >&2
    exit 1
fi

printf '%s' "$lines"
echo "worst=$worst worst_days=$worst_days warn=$WARN_DAYS hard=$HARD_DAYS"
[ "$worst" -gt 0 ] && log "ALERT certificate expiry state worst=$worst worst_days=$worst_days"

if [ "$NOTIFY" = "1" ] && [ "$worst" -gt 0 ]; then
    mkdir -p "$STATE_DIR" 2>/dev/null || true
    prev=""
    prev_ts=0
    if [ -f "$STATE_FILE" ]; then
        prev=$(cut -d' ' -f1 "$STATE_FILE" 2>/dev/null || true)
        prev_ts=$(cut -d' ' -f2 "$STATE_FILE" 2>/dev/null || echo 0)
    fi
    age_days=$(( (now - prev_ts) / 86400 ))
    if [ "$prev" != "$worst" ] || [ "$age_days" -ge "$STATE_REPEAT_DAYS" ]; then
        msg="Earliest certificate under $LIVE_DIR has ${worst_days} day(s) left.
$lines
Renewal: certbot.timer runs twice daily; renewal configs renew 30 days before expiry.
This message repeats every ${STATE_REPEAT_DAYS} days while the state is not ok."
        if mail_send "FIBEMATE certificate expiry: ${worst_days} day(s) left" "$msg"; then
            echo "$worst $now" > "$STATE_FILE" 2>/dev/null || true
            echo "notified"
        else
            log "ALERT notify FAILED: certificate expiry state worst=$worst worst_days=$worst_days"
            echo "notify FAILED" >&2
            exit 1
        fi
    else
        echo "not notified (same state, last sent ${age_days}d ago)"
    fi
fi

[ "$worst" -gt 0 ] && exit 1
exit 0
