#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-only
# Link-count helpers for destructive file operations.
#
# Why this exists: a hardlink is a second name for the same inode, so a
# path-based delete or overwrite changes every name at once. On 2026-12-20 a
# `shred -u` ran on an archived copy of the environment file; the copy was a
# hardlink of /opt/fibemate/shared/.env, so the production file was truncated to
# 0 bytes. The running process still had the value in memory, /health stayed
# green, and the outage was waiting for the next restart.
#
# Nothing here deletes anything. These functions only say yes or no.

# guard_nlink_one <path> [what]
#   Return 1 (and print why) when an existing path has more than one link.
#   Absent paths pass: a caller about to create a file has nothing to protect.
guard_nlink_one() {
  local path=${1:-}
  local what=${2:-file}
  local links inode
  [ -n "$path" ] || { echo "link-guard: REFUSED empty path" >&2; return 1; }
  [ -e "$path" ] || return 0
  links=$(stat -c '%h' "$path" 2>/dev/null) || { echo "link-guard: REFUSED cannot stat $path" >&2; return 1; }
  inode=$(stat -c '%i' "$path" 2>/dev/null || echo '?')
  if [ "${links:-1}" -gt 1 ]; then
    echo "link-guard: REFUSED $what $path (nlink=$links inode=$inode)" >&2
    echo "link-guard: another name points at the same data; run: find -xdev -samefile '$path' -print" >&2
    return 1
  fi
  return 0
}

# link_inventory <path>
#   Print inode, link count, size, mode and mtime. With LINK_GUARD_ROOTS set to a
#   space-separated list of directories, also list every other name of the same
#   inode. Read-only; used as the dry-run before a bulk cleanup.
link_inventory() {
  local path=${1:-} root
  [ -n "$path" ] || return 1
  if [ ! -e "$path" ]; then
    echo "link-inventory: $path absent"
    return 0
  fi
  printf 'link-inventory: %s inode=%s links=%s size=%s mode=%s mtime=%s\n' \
    "$path" \
    "$(stat -c '%i' "$path")" \
    "$(stat -c '%h' "$path")" \
    "$(stat -c '%s' "$path")" \
    "$(stat -c '%a' "$path")" \
    "$(stat -c '%y' "$path")"
  for root in ${LINK_GUARD_ROOTS:-}; do
    [ -d "$root" ] || continue
    find "$root" -xdev -samefile "$path" -print 2>/dev/null | sed 's/^/link-inventory:   ref: /'
  done
  return 0
}

# guard_shred_target <path>
#   shred overwrites in place, so nlink>1 means the write lands on every name.
#   Also refuses symlinks (shred would replace the link, not the target) and env
#   files unless ALLOW_SHRED_ENV=1 is set deliberately.
guard_shred_target() {
  local path=${1:-}
  [ -n "$path" ] || { echo "link-guard: REFUSED empty shred target" >&2; return 1; }
  if [ -L "$path" ]; then
    echo "link-guard: REFUSED shred of symlink $path (remove the link, not the target)" >&2
    return 1
  fi
  guard_nlink_one "$path" "shred target" || return 1
  case "$(basename "$path")" in
    .env|.env.*)
      if [ "${ALLOW_SHRED_ENV:-0}" != "1" ]; then
        echo "link-guard: REFUSED shred of env file $path; move it aside instead (ALLOW_SHRED_ENV=1 overrides)" >&2
        return 1
      fi
      ;;
  esac
  return 0
}
