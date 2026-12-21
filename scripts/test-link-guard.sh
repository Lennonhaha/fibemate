#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-only
# Self-test for scripts/lib/link-guard.sh.
#
# Every case here is a gate that must be able to fail. A guard that only prints
# PASS on good input proves nothing: the 2026-12-20 truncation happened because a
# destructive command ran on a hardlink nobody checked. So the negative controls
# below are the point of this file, not an afterthought.
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=scripts/lib/link-guard.sh
. "$SCRIPT_DIR/lib/link-guard.sh"

PASS=0
FAIL=0
TMP="$(mktemp -d)"
cleanup() { rm -rf -- "$TMP"; }
trap cleanup EXIT

ok()   { PASS=$((PASS + 1)); printf 'PASS %s\n' "$1"; }
bad()  { FAIL=$((FAIL + 1)); printf 'FAIL %s\n' "$1"; }

expect_ok() { # expect_ok <name> <command...>
  local name=$1; shift
  if "$@" >"$TMP/out" 2>&1; then ok "$name"; else bad "$name (expected success, got: $(cat "$TMP/out"))"; fi
}

expect_refuse() { # expect_refuse <name> <needle> <command...>
  local name=$1 needle=$2; shift 2
  if "$@" >"$TMP/out" 2>&1; then
    bad "$name (expected refusal, command passed)"
  elif grep -q -- "$needle" "$TMP/out"; then
    ok "$name"
  else
    bad "$name (refused for the wrong reason: $(cat "$TMP/out"))"
  fi
}

# --- inventory ---------------------------------------------------------------
printf 'secret\n' > "$TMP/single.conf"
expect_ok "inventory prints an existing file" link_inventory "$TMP/single.conf"
grep -q 'links=1' "$TMP/out" && ok "inventory reports links=1" || bad "inventory reports links=1"
expect_ok "inventory tolerates an absent path" link_inventory "$TMP/nope.conf"

# --- the positive control: one name is allowed -------------------------------
expect_ok "single-link file passes guard_nlink_one" guard_nlink_one "$TMP/single.conf" "config"
expect_ok "absent path passes guard_nlink_one" guard_nlink_one "$TMP/nope.conf" "config"

# --- the case that caused the incident: two names, one inode -----------------
ln "$TMP/single.conf" "$TMP/hardlink.conf"
[ "$(stat -c '%h' "$TMP/single.conf")" -eq 2 ] || bad "fixture is not a hardlink"
expect_refuse "hardlinked file is refused" "nlink=2" guard_nlink_one "$TMP/single.conf" "config"
expect_refuse "the other name is refused too" "nlink=2" guard_nlink_one "$TMP/hardlink.conf" "config"
LINK_GUARD_ROOTS="$TMP"
export LINK_GUARD_ROOTS
expect_ok "inventory still works on a hardlinked file" link_inventory "$TMP/single.conf"
grep -q 'ref: ' "$TMP/out" && ok "inventory lists the other name" || bad "inventory lists the other name"

# --- shred guard: refusal must leave the bytes alone -------------------------
printf 'original-bytes\n' > "$TMP/doomed.conf"
ln "$TMP/doomed.conf" "$TMP/doomed-alias.conf"
BEFORE="$(cat "$TMP/doomed.conf")"
expect_refuse "shred target with two names is refused" "nlink=2" guard_shred_target "$TMP/doomed.conf"
expect_refuse "shred target via the alias is refused" "nlink=2" guard_shred_target "$TMP/doomed-alias.conf"
[ "$(cat "$TMP/doomed.conf")" = "$BEFORE" ] && ok "refused shred left the bytes intact" || bad "refused shred changed the bytes"
[ "$(stat -c '%h' "$TMP/doomed.conf")" -eq 2 ] && ok "refused shred left both names in place" || bad "refused shred changed the link count"

# --- shred guard: symlinks and env files -------------------------------------
ln -s "$TMP/doomed.conf" "$TMP/doomed.link"
if [ -L "$TMP/doomed.link" ]; then
  expect_refuse "shred of a symlink is refused" "symlink" guard_shred_target "$TMP/doomed.link"
else
  # Git Bash on Windows may copy instead of linking; the case is unprovable here.
  printf 'SKIP shred of a symlink (this filesystem turned ln -s into a copy; run on Linux)\n'
fi
printf 'JWT_SECRET=%064d\n' 0 > "$TMP/.env"
expect_refuse "shred of an env file is refused by default" "env file" guard_shred_target "$TMP/.env"
if ( ALLOW_SHRED_ENV=1; guard_shred_target "$TMP/.env" ) >"$TMP/out" 2>&1; then
  ok "ALLOW_SHRED_ENV=1 is an explicit override"
else
  bad "ALLOW_SHRED_ENV=1 is an explicit override ($(cat "$TMP/out"))"
fi

# --- deploy script wiring (static) ------------------------------------------
grep -q 'link-guard.sh' "$SCRIPT_DIR/deploy-release.sh" \
  && ok "deploy-release.sh sources the link guard" \
  || bad "deploy-release.sh does not source the link guard"
grep -q 'guard_nlink_one "\$ENV_GUARD_PATH"' "$SCRIPT_DIR/deploy-release.sh" \
  && ok "deploy-release.sh guards the environment file" \
  || bad "deploy-release.sh does not guard the environment file"
# The guard has to run before the symlink is created, otherwise the check is
# cosmetic: a failure there has to stop the deploy, not follow it.
awk '/guard_nlink_one "\$ENV_GUARD_PATH"/{g=NR} /ln -s "\$ENV_SOURCE"/{l=NR} END{exit !(g && l && g < l)}' "$SCRIPT_DIR/deploy-release.sh" \
  && ok "guard runs before the env symlink is created" \
  || bad "guard runs before the env symlink is created"

printf '\nlink-guard self-test: %d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
