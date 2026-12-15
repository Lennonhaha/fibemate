#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-only
# FIBEMATE hourly database backup.
#
# Why this exists separately from backup-daily.sh: that job tars the code tree,
# which can be rebuilt from GitHub. The database cannot. On 2026-11-18 a deploy
# regression left twelve releases each running a 4 KB empty database and the only
# copy of the real one was a single file nobody had a second copy of. Code
# backups are worthless against that class of failure.
#
# Method: `sqlite3 .backup` copies a live database under a read lock, producing a
# consistent snapshot even while the API is writing. `cp` on a live SQLite file
# can capture a torn page and is not used here.
set -euo pipefail

DB="${DB:-/opt/fibemate/shared/data/fibemate.db}"
DIR="${DIR:-/opt/backups/db}"
LOG="${LOG:-/var/log/fibemate-backup-db.log}"
KEEP="${KEEP:-72}"                      # 72 hourly snapshots = 3 days
MIN_USERS="${MIN_USERS:-65}"            # tripwire: fail closed on empty or truncated databases
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$DIR/fibemate-$STAMP.db.gz"
TMP=""

log() { printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >> "$LOG"; }

fail() {
  log "ALERT $*"
  logger -t fibemate-backup-db "ALERT $*" 2>/dev/null || true
  [ -n "$TMP" ] && rm -f "$TMP" "$OUT.part" 2>/dev/null || true
  exit 1
}

mkdir -p "$DIR" "$(dirname "$LOG")"
log "start -> $OUT"

[ -f "$DB" ] || fail "database missing: $DB"
[ -r "$DB" ] || fail "database not readable: $DB"
command -v sqlite3 >/dev/null || fail "sqlite3 not installed"

TMP="$(mktemp "$DIR/.tmp-$STAMP-XXXXXX.db")"

# A snapshot that fails verification is evidence, not garbage: keep it under a
# name that says what it is, and let an operator read the count that was wrong.
# Transient failures (no sqlite3, backup failed) still clean up after themselves.
prune_rejected() {
  find "$DIR" -maxdepth 1 -name 'rejected-*.db' -mtime +7 -delete 2>/dev/null || true
}

reject() {
  local why="$1" dest="$DIR/rejected-$STAMP.db"
  if mv "$TMP" "$dest" 2>/dev/null; then
    TMP=""
    log "ALERT $why (snapshot kept at $dest)"
    logger -t fibemate-backup-db "ALERT $why" 2>/dev/null || true
    exit 1
  fi
  fail "$why"
}

sqlite3 "$DB" ".backup '$TMP'" || fail "sqlite3 .backup failed"

# Prove the snapshot before trusting it. A 4 KB empty file passes neither check,
# which is exactly the 2026-11-18 failure this job is here to catch.
INTEG="$(sqlite3 "$TMP" 'pragma integrity_check;' 2>&1)" || fail "integrity_check could not run"
[ "$INTEG" = "ok" ] || fail "integrity_check: $INTEG"

COUNT="$(sqlite3 "$TMP" 'select count(*) from users;' 2>&1)" || fail "snapshot count failed: $COUNT"
LIVE="$(sqlite3 "$DB" 'select count(*) from users;' 2>&1)" || fail "live count failed: $LIVE"

case "$COUNT" in
  ''|*[!0-9]*) reject "snapshot count is not numeric: $COUNT" ;;
esac

[ "$COUNT" -ge "$MIN_USERS" ] || reject "user count $COUNT < minimum $MIN_USERS"
[ "$COUNT" = "$LIVE" ] || reject "snapshot has $COUNT users, live database has $LIVE"

gzip -6 -c "$TMP" > "$OUT.part" || fail "gzip failed"
gzip -t "$OUT.part" || fail "gzip -t failed"
mv "$OUT.part" "$OUT"
rm -f "$TMP"

SIZE="$(du -h "$OUT" | cut -f1)"
SHA="$(sha256sum "$OUT" | awk '{print $1}')"

REMOVED=0
while IFS= read -r old; do
  [ -n "$old" ] || continue
  rm -f "$old"
  REMOVED=$((REMOVED + 1))
done < <(ls -1t "$DIR"/fibemate-*.db.gz 2>/dev/null | tail -n +$((KEEP + 1)))

log "ok: $OUT ($SIZE, sha256=$SHA, users=$COUNT, pruned=$REMOVED)"
