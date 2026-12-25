#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-only
#
# Shared alert delivery for cron scripts: journal through logger and SMTP mail
# to a person. Callers set ENV_FILE (default /opt/fibemate/shared/.env) and may
# set MAIL_DRY_RUN=1 to render the message without opening a connection.
#
# alert_mail_send returns 0 only when the message was accepted by SMTP (or
# rendered by MAIL_DRY_RUN=1); a missing env file, missing credential, missing
# python3 or failed transport returns 1. An unconfigured channel is never
# reported as delivered.

alert_log() {
    local tag="${1:-fibemate-alert}"
    shift || true
    logger -t "$tag" "$*" 2>/dev/null || true
}

alert_mail_send() {
    local subject="${1:-}" body="${2:-}"
    local env_file="${ENV_FILE:-/opt/fibemate/shared/.env}"
    if [ ! -f "$env_file" ]; then
        echo "no env file at $env_file" >&2
        return 1
    fi
    local SMTP_HOST="${SMTP_HOST:-}" SMTP_PORT="${SMTP_PORT:-}"
    local SMTP_USER="${SMTP_USER:-}" SMTP_PASS="${SMTP_PASS:-}"
    local ALERT_EMAIL_TO="${ALERT_EMAIL_TO:-}" MAIL_DRY_RUN="${MAIL_DRY_RUN:-0}"
    # shellcheck disable=SC1090
    . "$env_file" >/dev/null 2>&1 || true
    SMTP_HOST="${SMTP_HOST:-smtp.qq.com}"
    SMTP_PORT="${SMTP_PORT:-465}"
    local missing=""
    [ -n "${SMTP_USER:-}" ] || missing="$missing SMTP_USER"
    [ -n "${SMTP_PASS:-}" ] || missing="$missing SMTP_PASS"
    [ -n "${ALERT_EMAIL_TO:-}" ] || missing="$missing ALERT_EMAIL_TO"
    if [ -n "$missing" ]; then
        echo "mail channel not configured in $env_file:$missing" >&2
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
