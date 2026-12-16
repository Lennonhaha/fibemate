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
PROD_EVIDENCE_DIR="${PROD_EVIDENCE_DIR:-/opt/backups/db}"
ALLOW_PROD="${ALLOW_PROD:-0}"           # reaching the evidence directory requires an explicit opt-in
KEEP_REJECTED="${KEEP_REJECTED:-1}"     # 1 = retain and count; 0 = retain and warn. Neither deletes.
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

# The default DIR is the directory that holds production evidence. Paths are
# normalised before comparing, so "$DIR/", "$DIR/.", "$DIR/../db" and a symlink
# to the same inode all count as the same directory. Normalisation is lexical
# when the path does not exist yet: the guard runs before mkdir, and on a first
# run there is nothing to readlink.
norm_path() {
  local p="${1:-}" r
  [ -n "$p" ] || return 0
  if command -v readlink >/dev/null 2>&1; then
    r="$(readlink -f -- "$p" 2>/dev/null || true)"
    if [ -n "$r" ]; then
      printf '%s' "$r"
      return 0
    fi
  fi
  p="$(printf '%s' "$p" | sed -e 's#//*#/#g' -e 's#/\./#/#g')"
  while printf '%s' "$p" | grep -q '/[^/]*/\.\./'; do
    p="$(printf '%s' "$p" | sed -e 's#/[^/]*/\.\./#/#')"
  done
  while [ "$p" != "/" ] && [ "${p%/}" != "$p" ]; do p="${p%/}"; done
  printf '%s' "$p"
}

guard_dir() {
  local dir prod
  dir="$(norm_path "$DIR")"
  prod="$(norm_path "$PROD_EVIDENCE_DIR")"
  if [ "$dir" = "$prod" ] && [ "$ALLOW_PROD" != "1" ]; then
    fail "refusing DIR=$dir: production evidence directory (set ALLOW_PROD=1 to override)"
  fi
}

guard_dir
mkdir -p "$DIR" "$(dirname "$LOG")"
log "start -> $OUT"

[ -f "$DB" ] || fail "database missing: $DB"
[ -r "$DB" ] || fail "database not readable: $DB"
command -v sqlite3 >/dev/null || fail "sqlite3 not installed"

TMP="$(mktemp "$DIR/.tmp-$STAMP-XXXXXX.db")"

# A snapshot that fails verification is evidence, not garbage: it is kept under
# a name that says what it is, and an operator decides what happens next.
# Nothing here deletes: there is no -delete, no rm, no unlink. A stray call can
# therefore only produce log lines, never remove the record it is meant to keep.
# Transient failures (no sqlite3, backup failed) still clean up after themselves.
prune_rejected() {
  local days="${1:-7}" n=0 f
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    n=$((n + 1))
    [ "$KEEP_REJECTED" = "0" ] && log "WARN rejected-* retained: $f (mtime > ${days}d)"
  done < <(find "$DIR" -maxdepth 1 -name 'rejected-*.db' -mtime +"$days" 2>/dev/null)
  [ "$n" -gt 0 ] && log "rejected-* retained: $n file(s) older than ${days}d (never auto-deleted)"
  return 0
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
