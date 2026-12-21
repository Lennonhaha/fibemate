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
# Exit codes: 0 = everything fine, 1 = at least one cert inside the warning
# window, 2 = at least one cert inside the hard window (or unreadable),
# 3 = the notification channel itself failed.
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
# When one of the three required values is missing the script exits 3 and names
# it; it never silently skips an alert.
# MAIL_DRY_RUN=1 prints the message and exits 0 without opening a connection, so
# the wording can be tested without credentials.

set -u

WARN_DAYS=30
HARD_DAYS=7
NOTIFY=0
TEST_NOTIFY=0
STATE_REPEAT_DAYS=3
LIVE_DIR="/etc/letsencrypt/live"
ENV_FILE="${ENV_FILE:-/opt/fibemate/shared/.env}"
STATE_DIR="/var/lib/fibemate"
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

mail_send() {
    subject=$1
    body=$2
    if [ ! -f "$ENV_FILE" ]; then
        echo "no env file at $ENV_FILE" >&2
        return 1
    fi
    # shellcheck disable=SC1090
    . "$ENV_FILE" >/dev/null 2>&1 || true
    SMTP_HOST="${SMTP_HOST:-smtp.qq.com}"
    SMTP_PORT="${SMTP_PORT:-465}"
    missing=""
    [ -n "${SMTP_USER:-}" ] || missing="$missing SMTP_USER"
    [ -n "${SMTP_PASS:-}" ] || missing="$missing SMTP_PASS"
    [ -n "${ALERT_EMAIL_TO:-}" ] || missing="$missing ALERT_EMAIL_TO"
    if [ -n "$missing" ]; then
        echo "mail channel not configured in $ENV_FILE:$missing" >&2
        return 1
    fi
    if ! command -v python3 >/dev/null 2>&1; then
        echo "python3 is required to speak SMTP; not found" >&2
        return 1
    fi
    if [ "${MAIL_DRY_RUN:-0}" = "1" ]; then
        printf 'dry run: would mail %s via %s:%s\nsubject: %s\n---\n%s\n' \
            "$ALERT_EMAIL_TO" "$SMTP_HOST" "$SMTP_PORT" "$subject" "$body"
        return 0
    fi
    export FIBE_SUBJECT="$subject" FIBE_BODY="$body"
    # the python child reads these from the environment, so they must be exported
    export SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS ALERT_EMAIL_TO
    python3 - <<'PY'
import os
import smtplib
import ssl
import sys
from email.message import EmailMessage

host = os.environ.get("SMTP_HOST", "smtp.qq.com")
port = int(os.environ.get("SMTP_PORT", "465"))
user = os.environ["SMTP_USER"]
password = os.environ["SMTP_PASS"]
to = [a.strip() for a in os.environ["ALERT_EMAIL_TO"].split(",") if a.strip()]

msg = EmailMessage()
msg["From"] = user
msg["To"] = ", ".join(to)
msg["Subject"] = os.environ["FIBE_SUBJECT"]
msg.set_content(os.environ["FIBE_BODY"])

try:
    if port == 465:
        client = smtplib.SMTP_SSL(host, port, timeout=20, context=ssl.create_default_context())
    else:
        client = smtplib.SMTP(host, port, timeout=20)
        client.starttls(context=ssl.create_default_context())
    with client:
        client.login(user, password)
        refused = client.send_message(msg)
except Exception as exc:  # noqa: BLE001 - any failure means the channel is down
    print("mail failed: %s: %s" % (type(exc).__name__, exc), file=sys.stderr)
    sys.exit(1)

if refused:
    print("mail partially refused: %s" % ", ".join(refused), file=sys.stderr)
    sys.exit(1)
print("mail sent to %d recipient(s)" % len(to))
PY
}

if [ "$TEST_NOTIFY" = "1" ]; then
    if mail_send "FIBEMATE cert-expiry check: test message at $(date '+%Y-%m-%d %H:%M:%S %Z')" "If you can read this, the alert channel works."; then
        echo "test notify: delivered"
        exit 0
    fi
    echo "test notify: FAILED" >&2
    exit 3
fi

if [ ! -d "$LIVE_DIR" ]; then
    echo "no $LIVE_DIR on this host; nothing to check" >&2
    exit 0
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
    echo "no certificates found under $LIVE_DIR" >&2
    exit 2
fi

printf '%s' "$lines"
echo "worst=$worst worst_days=$worst_days warn=$WARN_DAYS hard=$HARD_DAYS"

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
            echo "notify FAILED" >&2
            exit 3
        fi
    else
        echo "not notified (same state, last sent ${age_days}d ago)"
    fi
fi

exit "$worst"
