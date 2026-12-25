#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-only
# FIBEMATE daily backup — runs at 03:00 via cron
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SAFE_DESTRUCTIVE="$SCRIPT_DIR/safe-destructive.cjs"
TRASH_DIR="/opt/backups/code/.trash"
SRC="${SRC:-/opt/fibemate/current}"
DST="/opt/backups/code/fibemate-full_$(date +%Y%m%d_030001).tar.gz"
LOG="/var/log/fibemate/backup.log"

mkdir -p "$(dirname "$LOG")" "$(dirname "$DST")"

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Starting backup..." >> "$LOG"

tar --exclude='node_modules' \
    --exclude='.git' \
    --exclude='target' \
    --exclude='*.o' \
    --exclude='*.node' \
    --exclude='shared/secrets' \
    --exclude='totp-master.key' \
    -czf "$DST" \
    -C "$SRC" .

# The key lives outside SRC today (/opt/fibemate/shared/secrets), so the two excludes
# above are belt-and-braces. If this archive ever starts including that tree, the
# database and the key would travel together and the encryption would mean nothing.
# Full list: scripts/backup-exclude.txt

SIZE=$(du -h "$DST" | cut -f1)
SHA=$(sha256sum "$DST" | awk '{print $1}')

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Done: $DST ($SIZE) SHA256=$SHA" >> "$LOG"

# Keep only last 30 days; old archives move to the trash through the wrapper.
while IFS= read -r old; do
  [ -n "$old" ] || continue
  node "$SAFE_DESTRUCTIVE" --apply --trash-dir "$TRASH_DIR" "$old" >/dev/null \
    || echo "[$(date '+%Y-%m-%d %H:%M:%S')] WARN cleanup refused: $old" >> "$LOG"
done < <(find /opt/backups/code/ -name 'fibemate-full_*.tar.gz' -mtime +30 2>/dev/null)

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Cleanup complete." >> "$LOG"
