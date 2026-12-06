#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# Copyright (c) 2026 FIBEMATE Contributors
#
# Keep the current release plus the N most recent ones, delete the rest.
#
# Why: every deploy writes a full tree (~116 MB). By 2026-12-06 there were 63
# of them (7.4 GB) on a 40 GB disk, which is how the root filesystem reached
# 99% with the site still healthy. Retention is a deploy-time invariant, not a
# cleanup job someone remembers to run.
#
# Safety rules, in order:
#   - the directory named by `current` is never deleted, whatever the sort says
#   - only directories whose name is a 40-hex commit id are candidates
#   - symlinks are never candidates (a symlink here is a bug, not a release)
#   - dry-run is the default; --apply is required to delete
#   - if `current` is missing or points outside releases, abort with no changes
#
# Usage: prune-releases.sh [--keep N] [--root DIR] [--apply]

set -euo pipefail

KEEP=3
ROOT="/opt/fibemate"
APPLY=0

while [ $# -gt 0 ]; do
  case "$1" in
    --keep) KEEP="${2:?--keep needs a number}"; shift 2 ;;
    --root) ROOT="${2:?--root needs a path}"; shift 2 ;;
    --apply) APPLY=1; shift ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

case "$KEEP" in ''|*[!0-9]*) echo "FAIL: --keep must be a non-negative integer" >&2; exit 2 ;; esac

RELEASES="$ROOT/releases"
[ -d "$RELEASES" ] || { echo "FAIL: $RELEASES does not exist" >&2; exit 3; }

CURRENT="$(readlink -f "$ROOT/current" 2>/dev/null || true)"
[ -n "$CURRENT" ] && [ -d "$CURRENT" ] || { echo "FAIL: $ROOT/current does not resolve to a directory" >&2; exit 4; }
case "$CURRENT" in
  "$RELEASES"/*) ;;
  *) echo "FAIL: current resolves outside $RELEASES: $CURRENT" >&2; exit 5 ;;
esac

# Newest first. `ls -1dt` sorts by mtime, which is what "recent" means here:
# commit topology can say a release is newer while it was built earlier.
mapfile -t ALL < <(ls -1dt "$RELEASES"/*/ 2>/dev/null | sed 's:/$::' || true)

KEPT=("$CURRENT")
CANDIDATES=()
for d in "${ALL[@]}"; do
  [ "$d" = "$CURRENT" ] && continue
  base="$(basename "$d")"
  if [ -L "$d" ]; then
    echo "WARN: skipping symlink in releases: $d" >&2
    continue
  fi
  case "$base" in
    *[!0-9a-f]*|'') echo "WARN: skipping non-commit directory: $d" >&2; continue ;;
  esac
  [ ${#base} -eq 40 ] || { echo "WARN: skipping non-commit directory: $d" >&2; continue; }
  if [ ${#KEPT[@]} -le "$KEEP" ]; then
    KEPT+=("$d")
  else
    CANDIDATES+=("$d")
  fi
done

echo "releases: ${#ALL[@]}  keep: ${#KEPT[@]} (current + $KEEP)  delete: ${#CANDIDATES[@]}"
for k in "${KEPT[@]}"; do echo "  keep   $k"; done
for c in "${CANDIDATES[@]}"; do echo "  delete $c"; done

if [ "$APPLY" -eq 0 ]; then
  echo "dry-run: nothing deleted (pass --apply)"
  exit 0
fi

for c in "${CANDIDATES[@]}"; do
  case "$c" in "$RELEASES"/*) ;; *) echo "FAIL: refusing path outside releases: $c" >&2; exit 6 ;; esac
  [ "$c" = "$CURRENT" ] && { echo "FAIL: current in delete list" >&2; exit 7; }
  rm -rf -- "$c"
done

echo "deleted ${#CANDIDATES[@]} release(s); remaining: $(ls -1 "$RELEASES" | wc -l)"
