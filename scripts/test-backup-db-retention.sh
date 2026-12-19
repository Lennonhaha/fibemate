#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-only
# Retention test for scripts/backup-db.sh.
#
# Runs the real script against a stub sqlite3, so no database and no root are
# needed. Asserts the three tiers, their idempotency (one file per UTC day and
# per ISO week), their rotation, and that rejected-* is never touched.
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
script="$here/backup-db.sh"
[ -f "$script" ] || { echo "FAIL: $script not found"; exit 1; }

T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/backups"
printf 'stub database\n' > "$T/db"

cat > "$T/bin/sqlite3" <<'SHIM'
#!/bin/bash
case "${2:-}" in
  .backup*)
    dest="$(printf '%s' "$2" | sed -e "s/^\.backup '//" -e "s/'$//")"
    cp "$1" "$dest" || exit 1
    exit 0
    ;;
esac
case "${2:-}" in
  *integrity_check*) echo ok; exit 0 ;;
  *count\(\*\)*users*) echo 65; exit 0 ;;
esac
exit 0
SHIM
chmod +x "$T/bin/sqlite3"

pass=0
fail=0
ok()   { pass=$((pass + 1)); printf 'PASS  %s\n' "$1"; }
bad()  { fail=$((fail + 1)); printf 'FAIL  %s\n' "$1"; }
check() { if [ "$2" = "$3" ]; then ok "$1 ($2)"; else bad "$1: expected $3, got $2"; fi; }

run() {
  env PATH="$T/bin:$PATH" \
      DB="$T/db" DIR="$T/backups" LOG="$T/log" \
      PROD_EVIDENCE_DIR="$T/elsewhere" ALLOW_PROD=0 \
      KEEP="${KEEP_OVERRIDE:-72}" DAY="$1" WEEK="$2" \
      bash "$script" >/dev/null 2>&1
}

# --- first run: three tiers appear -------------------------------------------
run 20261219 2026-W51
rc=$?
check "first run exit code" "$rc" "0"
check "hourly files" "$(ls -1 "$T/backups"/fibemate-*.db.gz 2>/dev/null | wc -l | tr -d ' ')" "1"
check "daily file" "$([ -f "$T/backups/daily/fibemate-20261219.db.gz" ] && echo yes || echo no)" "yes"
check "weekly file" "$([ -f "$T/backups/weekly/fibemate-2026-W51.db.gz" ] && echo yes || echo no)" "yes"

hourly="$(ls -1 "$T/backups"/fibemate-*.db.gz | head -1)"
if cmp -s "$hourly" "$T/backups/daily/fibemate-20261219.db.gz"; then
  ok "daily content matches the hourly snapshot"
else
  bad "daily content differs from the hourly snapshot"
fi
if [ "$(stat -c %i "$hourly" 2>/dev/null)" = "$(stat -c %i "$T/backups/daily/fibemate-20261219.db.gz" 2>/dev/null)" ]; then
  ok "daily is a hard link (no extra disk)"
else
  printf 'NOTE  daily is a copy here (filesystem without hard links); content equal\n'
fi

# --- second run, same day and week: idempotent --------------------------------
run 20261219 2026-W51
check "second run exit code" "$?" "0"
check "hourly files after second run" "$(ls -1 "$T/backups"/fibemate-*.db.gz | wc -l | tr -d ' ')" "2"
check "daily files after second run" "$(ls -1 "$T/backups/daily"/fibemate-*.db.gz | wc -l | tr -d ' ')" "1"
check "weekly files after second run" "$(ls -1 "$T/backups/weekly"/fibemate-*.db.gz | wc -l | tr -d ' ')" "1"

# --- rotation: daily keeps 21, weekly keeps 12 --------------------------------
for d in $(seq -w 1 25); do
  : > "$T/backups/daily/fibemate-202601$d.db.gz"
done
for w in $(seq -w 1 15); do
  : > "$T/backups/weekly/fibemate-2025-W$w.db.gz"
done
run 20261220 2026-W52
check "daily rotation keeps KEEP_DAILY" "$(ls -1 "$T/backups/daily"/fibemate-*.db.gz | wc -l | tr -d ' ')" "21"
check "weekly rotation keeps KEEP_WEEKLY" "$(ls -1 "$T/backups/weekly"/fibemate-*.db.gz | wc -l | tr -d ' ')" "12"
check "newest daily survives rotation" "$([ -f "$T/backups/daily/fibemate-20261220.db.gz" ] && echo yes || echo no)" "yes"
check "oldest daily was rotated out" "$([ -f "$T/backups/daily/fibemate-20260101.db.gz" ] && echo yes || echo no)" "no"

# --- rejected-* is never removed ----------------------------------------------
for r in 1 2 3; do
  : > "$T/backups/rejected-2026010$r-T000000Z.db"
done
touch -d '30 days ago' "$T"/backups/rejected-*.db 2>/dev/null || true
run 20261221 2026-W52
check "rejected-* untouched" "$(ls -1 "$T/backups"/rejected-*.db | wc -l | tr -d ' ')" "3"

# --- the guard still refuses the production evidence directory ----------------
env PATH="$T/bin:$PATH" DB="$T/db" DIR="$T/backups" LOG="$T/log" \
    PROD_EVIDENCE_DIR="$T/backups" ALLOW_PROD=0 DAY=20261222 WEEK=2026-W52 \
    bash "$script" >/dev/null 2>&1
guarded=$?
if [ "$guarded" -ne 0 ]; then ok "guard refuses the evidence directory (exit $guarded)"; else bad "guard did not refuse the evidence directory"; fi

# --- log line proves the tiers were applied -----------------------------------
if grep -q 'retention: hourly keep=72 daily keep=21 weekly keep=12' "$T/log"; then
  ok "retention line present in the log"
else
  bad "retention line missing from the log"
fi

# --- tier B survives the hourly prune -----------------------------------------
KEEP_OVERRIDE=72 run 20261223 2026-W52
first_hourly="$(ls -1t "$T/backups"/fibemate-*.db.gz | head -1)"
sleep 1
KEEP_OVERRIDE=1 run 20261223 2026-W52
check "hourly prune removed the older snapshot" "$([ -f "$first_hourly" ] && echo yes || echo no)" "no"
check "daily survived the hourly prune" "$([ -s "$T/backups/daily/fibemate-20261223.db.gz" ] && echo yes || echo no)" "yes"
KEEP_OVERRIDE=72

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
