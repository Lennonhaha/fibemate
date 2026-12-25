#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-only
#
# Positive controls for alerting: a cert-expiry or backup failure must exit 1,
# write a logger line, and hand an alert to the configured recipient. Healthy
# runs and a failed mail transport are checked in the opposite direction so a
# broken channel cannot look green.
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/capture" "$T/state"

cat > "$T/bin/logger" <<'SHIM'
#!/bin/bash
printf '%s\n' "$*" >> "$FAKE_CAPTURE_DIR/logger.txt"
exit 0
SHIM
chmod +x "$T/bin/logger"

cat > "$T/bin/python3" <<'SHIM'
#!/bin/bash
cat >/dev/null
if [ "${FAKE_SMTP_FAIL:-0}" = "1" ]; then
  echo "fake smtp failure" >&2
  exit 1
fi
printf 'to=%s\nsubject=%s\n' "${ALERT_EMAIL_TO:-}" "${FIBE_SUBJECT:-}" >> "$FAKE_CAPTURE_DIR/mail.txt"
exit 0
SHIM
chmod +x "$T/bin/python3"

cat > "$T/alert.env" <<'ENV'
SMTP_HOST=smtp.invalid
SMTP_PORT=465
SMTP_USER=alerts@example.invalid
SMTP_PASS=test-only
ALERT_EMAIL_TO=oncall@example.invalid
ENV

if ! ( cd "$T" && openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout key-good.pem -out good.pem -days 90 -subj "//CN=fibemate-test" >/dev/null 2>&1 ); then
  echo "FAIL: openssl cannot create the healthy test certificate" >&2
  exit 1
fi
if ! ( cd "$T" && openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout key-bad.pem -out bad.pem -days 2 -subj "//CN=fibemate-test" >/dev/null 2>&1 ); then
  echo "FAIL: openssl cannot create the expiring test certificate" >&2
  exit 1
fi

pass=0
fail=0
ok()  { pass=$((pass + 1)); printf 'PASS  %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL  %s\n' "$1"; }
check_eq() { if [ "$2" = "$3" ]; then ok "$1 ($2)"; else bad "$1: expected $3, got $2"; fi; }
check_grep() {
  if grep -qF -- "$3" "$2" 2>/dev/null; then ok "$1"; else bad "$1 (missing '$3' in $2)"; fi
}

export FAKE_CAPTURE_DIR="$T/capture"

reset_capture() {
  rm -f "$T/capture/logger.txt" "$T/capture/mail.txt"
}

run_cert() {
  local live="$1" state="$2"
  shift 2
  env PATH="$T/bin:$PATH" HOME="$T" \
      LIVE_DIR="$live" STATE_DIR="$state" ENV_FILE="$T/alert.env" \
      FAKE_CAPTURE_DIR="$T/capture" FAKE_SMTP_FAIL="${FAKE_SMTP_FAIL:-0}" \
      bash "$here/cert-expiry-check.sh" "$@"
}

run_backup() {
  env PATH="$T/bin:$PATH" HOME="$T" \
      DB="$1" DIR="$2" LOG="$3" PROD_EVIDENCE_DIR="$T/elsewhere" ALLOW_PROD=0 \
      ENV_FILE="$T/alert.env" FAKE_CAPTURE_DIR="$T/capture" \
      FAKE_SMTP_FAIL="${FAKE_SMTP_FAIL:-0}" FAKE_USERS="${FAKE_USERS:-65}" \
      bash "$here/backup-db.sh"
}

# --- cert-expiry: expiring cert must exit 1 + logger + mail -------------------
mkdir -p "$T/live-bad/bad" "$T/state-bad"
cp "$T/bad.pem" "$T/live-bad/bad/fullchain.pem"
reset_capture
out="$(run_cert "$T/live-bad" "$T/state-bad" --warn-days 30 --hard-days 7 --notify 2>&1)"
rc=$?
check_eq "cert-expiry failure exit code" "$rc" "1"
case "$out" in *"worst=2"*) ok "cert-expiry failure reports worst=2" ;; *) bad "cert-expiry failure did not report worst=2: $out" ;; esac
case "$out" in *"notified"*) ok "cert-expiry failure notified" ;; *) bad "cert-expiry failure did not notify: $out" ;; esac
check_grep "cert-expiry failure writes logger ALERT" "$T/capture/logger.txt" "ALERT certificate expiry"
check_grep "cert-expiry failure mails the recipient" "$T/capture/mail.txt" "to=oncall@example.invalid"
check_grep "cert-expiry failure mail subject names expiry" "$T/capture/mail.txt" "FIBEMATE certificate expiry"

# --- cert-expiry negative control: healthy cert is green and silent ----------
mkdir -p "$T/live-good/good" "$T/state-good"
cp "$T/good.pem" "$T/live-good/good/fullchain.pem"
reset_capture
out="$(run_cert "$T/live-good" "$T/state-good" --warn-days 30 --hard-days 7 --notify 2>&1)"
rc=$?
check_eq "cert-expiry healthy exit code" "$rc" "0"
if [ ! -f "$T/capture/mail.txt" ] && [ ! -f "$T/capture/logger.txt" ]; then
  ok "cert-expiry healthy run sends no alert"
else
  bad "cert-expiry healthy run sent an alert"
fi

# --- cert-expiry: notify failure is still exit 1 and logged -------------------
mkdir -p "$T/state-mailfail"
reset_capture
out="$(FAKE_SMTP_FAIL=1 run_cert "$T/live-bad" "$T/state-mailfail" --warn-days 30 --hard-days 7 --notify 2>&1)"
rc=$?
check_eq "cert-expiry notify failure exit code" "$rc" "1"
check_grep "cert-expiry notify failure writes logger ALERT" "$T/capture/logger.txt" "notify FAILED"
if [ ! -f "$T/state-mailfail/cert-expiry.state" ]; then
  ok "cert-expiry notify failure does not record a delivered state"
else
  bad "cert-expiry notify failure wrote the delivered state"
fi

# --- cert-expiry: missing live dir and empty dir are failures ----------------
reset_capture
out="$(run_cert "$T/no-such-live" "$T/state-nodir" --notify 2>&1)"
check_eq "cert-expiry missing live dir exit code" "$?" "1"
check_grep "cert-expiry missing live dir writes logger ALERT" "$T/capture/logger.txt" "ALERT no "

mkdir -p "$T/live-empty" "$T/state-empty"
reset_capture
out="$(run_cert "$T/live-empty" "$T/state-empty" --notify 2>&1)"
check_eq "cert-expiry empty live dir exit code" "$?" "1"
check_grep "cert-expiry empty live dir writes logger ALERT" "$T/capture/logger.txt" "ALERT no certificates found"

# --- cert-expiry: channel verification before retiring an old channel ---------
reset_capture
out="$(run_cert "$T/live-good" "$T/state-test" --test-notify 2>&1)"
check_eq "cert-expiry --test-notify exit code" "$?" "0"
check_grep "cert-expiry --test-notify mails the recipient" "$T/capture/mail.txt" "FIBEMATE cert-expiry check: test message"

reset_capture
out="$(FAKE_SMTP_FAIL=1 run_cert "$T/live-good" "$T/state-test" --test-notify 2>&1)"
check_eq "cert-expiry --test-notify failure exit code" "$?" "1"
check_grep "cert-expiry --test-notify failure writes logger ALERT" "$T/capture/logger.txt" "test notify FAILED"

# --- backup: missing database must exit 1 + logger + mail --------------------
reset_capture
out="$(run_backup "$T/missing.db" "$T/backups-missing" "$T/backup-missing.log" 2>&1)"
rc=$?
check_eq "backup failure exit code" "$rc" "1"
check_grep "backup failure writes its log" "$T/backup-missing.log" "ALERT database missing"
check_grep "backup failure writes logger ALERT" "$T/capture/logger.txt" "ALERT database missing"
check_grep "backup failure mails the recipient" "$T/capture/mail.txt" "to=oncall@example.invalid"
check_grep "backup failure mail subject names backup" "$T/capture/mail.txt" "FIBEMATE backup FAILED"

# --- backup: mail failure still exit 1 + logger, never green ------------------
reset_capture
out="$(FAKE_SMTP_FAIL=1 run_backup "$T/missing.db" "$T/backups-mailfail" "$T/backup-mailfail.log" 2>&1)"
rc=$?
check_eq "backup mail-failure exit code" "$rc" "1"
check_grep "backup mail failure is logged" "$T/backup-mailfail.log" "ALERT mail channel failed"
check_grep "backup mail failure writes logger ALERT" "$T/capture/logger.txt" "ALERT database missing"

# --- backup negative control: a healthy snapshot stays exit 0 and silent -----
cat > "$T/bin/sqlite3" <<'SHIM'
#!/bin/bash
case "${2:-}" in
  .backup*)
    dest="$(printf '%s' "$2" | sed -e "s/^\.backup '//" -e "s/'$//")"
    cp "$1" "$dest" || exit 1
    exit 0
    ;;
  *integrity_check*) echo ok; exit 0 ;;
  *count\(\*\)*users*) echo "${FAKE_USERS:-65}"; exit 0 ;;
esac
exit 0
SHIM
chmod +x "$T/bin/sqlite3"
printf 'stub database\n' > "$T/db"

# --- backup: rejected snapshot keeps the file and still alerts ---------------
reset_capture
out="$(FAKE_USERS=64 run_backup "$T/db" "$T/backups-reject" "$T/backup-reject.log" 2>&1)"
rc=$?
check_eq "backup rejection exit code" "$rc" "1"
check_grep "backup rejection writes its log" "$T/backup-reject.log" "ALERT user count 64 < minimum 65"
check_grep "backup rejection writes logger ALERT" "$T/capture/logger.txt" "ALERT user count 64 < minimum 65"
check_grep "backup rejection mails the recipient" "$T/capture/mail.txt" "FIBEMATE backup FAILED: user count 64 < minimum 65"
if ls "$T/backups-reject"/rejected-*.db >/dev/null 2>&1; then
  ok "backup rejection keeps the snapshot as rejected-*.db"
else
  bad "backup rejection did not keep rejected-*.db"
fi
reset_capture
out="$(run_backup "$T/db" "$T/backups-good" "$T/backup-good.log" 2>&1)"
rc=$?
check_eq "healthy backup exit code" "$rc" "0"
if [ ! -f "$T/capture/mail.txt" ] && [ ! -f "$T/capture/logger.txt" ]; then
  ok "healthy backup sends no alert"
else
  bad "healthy backup sent an alert"
fi
check_grep "healthy backup logs ok" "$T/backup-good.log" "ok:"

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
