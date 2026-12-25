#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-only
# Deploy one commit as an immutable release directory and switch `current` to it.
#
#   usage: bash scripts/deploy-release.sh --sha <commit> [--artifact-dir <dir>]
#                                         [--dry-run] [--no-restart] [--skip-npm]
#                                         [--apply]
#
# --apply is required when stdin is not a terminal. A job that publishes a release has
# nobody to answer a question, so it must say out loud that it means to publish: without
# the flag the script refuses instead of guessing. --dry-run never needs it.
#
# Why this exists: the API runs from /opt/fibemate/releases/<sha> (pm2 cwd) and
# nginx serves /opt/fibemate/current/www. The in-place tree (/opt/fibemate-full)
# still receives files from scripts/deploy-fibemate.sh, but nothing serves it - a
# deploy there prints OK while the live code does not change (2026-11-17).
#
# The order matters and is deliberate:
#   archive -> env link -> npm ci -> native artifact -> manifest -> tree gate ->
#   load test -> rename -> switch -> restart -> health -> live acceptance
#
# The last step is check-live for a reason: /health agreeing with the commit says the
# process runs this tree, not that the site delivers it. The legacy six-step deploy
# ended with that check; the release path dropped it, and live:manifest stayed red for
# five days while every deploy printed DEPLOY OK (#1000). A failure there does not roll
# back on its own: a stale expectation and a bad release look identical from here, and
# rolling back on a stale expectation would hide the drift this check exists to find.
# Everything that can fail runs before the symlink moves, so a failure leaves the
# previous release serving. The switch itself is one rename(2).
#
# The repository is only read (git archive), so the chattr +i locks stay in place:
# this path never unlocks 4.5k files and therefore cannot leave them unlocked.
#
# Overridable: FIBEMATE_ROOT (default /opt/fibemate), REPO_DIR, ENV_SOURCE,
#              SHARED_DATA, MIN_USERS (default 1; 0 only on a genuinely new host),
#              PM2_APP, PM2_CMD, HEALTH_JSON_URL, MLKEM_REQUIRE_NATIVE (default 1).
#              LIVE_CHECK_SCRIPT (override only; default is the deployed tree's own
#              scripts/check-live.cjs - the test harness points it at a stub).
#
# Exit: 0 deployed, healthy and delivered; 1 failed - a health or alignment failure
# restores the previous release, a live-acceptance failure leaves the new tree current
# and prints the rollback command; 2 usage, or check-live exit 2 UNKNOWN (channel or
# evidence failure: delivery is not PASS and the release is left current).
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=scripts/lib/release-common.sh
. "$SCRIPT_DIR/lib/release-common.sh"
# shellcheck source=scripts/lib/link-guard.sh
. "$SCRIPT_DIR/lib/link-guard.sh"

ROOT="${FIBEMATE_ROOT:-/opt/fibemate}"
RELEASES="$ROOT/releases"
CURRENT_LINK="$ROOT/current"
REPO_DIR="${REPO_DIR:-/opt/fibemate-repo}"
ENV_SOURCE="${ENV_SOURCE:-$ROOT/shared/.env}"
PM2_APP="${PM2_APP:-fibemate}"
PM2_CMD="${PM2_CMD:-pm2}"
HEALTH_JSON_URL="${HEALTH_JSON_URL:-http://127.0.0.1:3001/health}"
MLKEM_REQUIRE_NATIVE="${MLKEM_REQUIRE_NATIVE:-1}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-60}"
LIVE_CHECK_SCRIPT="${LIVE_CHECK_SCRIPT:-}"

harden_noninteractive

# An override that points at nothing is a broken gate, not a skipped one. Checked here,
# before a single byte is extracted: failing at step 9 would leave the new tree current
# and make the operator roll back a deploy that never had a chance. The default resolves
# later, against the tree being deployed.
if [ -n "$LIVE_CHECK_SCRIPT" ] && [ ! -f "$LIVE_CHECK_SCRIPT" ]; then
  die "LIVE_CHECK_SCRIPT=$LIVE_CHECK_SCRIPT does not exist; refusing to deploy unverified"
fi

SHA=""
ARTIFACT_DIR=""
DRY_RUN=0
NO_RESTART=0
SKIP_NPM=0
APPLY=0

usage() {
  printf 'usage: bash scripts/deploy-release.sh --sha <commit> [--artifact-dir <dir>]\n'
  printf '                                      [--dry-run] [--no-restart] [--skip-npm]\n'
  printf '                                      [--apply]\n'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --sha) SHA="${2:?--sha needs a commit}"; shift 2 ;;
    --artifact-dir) ARTIFACT_DIR="${2:?--artifact-dir needs a path}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --no-restart) NO_RESTART=1; shift ;;
    --skip-npm) SKIP_NPM=1; shift ;;
    --apply) APPLY=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done

[ -n "$SHA" ] || { usage >&2; exit 2; }

# Refuse before doing anything at all when nobody is there to answer: --dry-run is the
# safe way to preview, and automation says --apply. Failing here keeps the previous
# release untouched and the reason in the log, instead of discovering the problem three
# steps later in the middle of a build.
if [ "$DRY_RUN" -eq 0 ] && [ "$APPLY" -ne 1 ] && [ ! -t 0 ]; then
  die "stdin is not a terminal and --apply was not given; refusing to publish (preview with --dry-run, or pass --apply from automation)"
fi

echo "=== FIBEMATE release deploy ==="
echo "root:    $ROOT"
echo "repo:    $REPO_DIR"
echo "target:  $SHA"

# Resolve the commit through the repository, never through the served tree: a short
# sha, a tag or a branch all have to name one object before anything is built.
FULL_SHA="$(git -C "$REPO_DIR" rev-parse --verify --quiet "$SHA^{commit}" || true)"
if [ -z "$FULL_SHA" ]; then
  die "$SHA is not a commit in $REPO_DIR; fetch it first (the repository is read-only here)"
fi
echo "resolved: $FULL_SHA"
TARGET="$RELEASES/$FULL_SHA"

CURRENT_BEFORE="$(readlink "$CURRENT_LINK" 2>/dev/null || true)"
echo "current:  ${CURRENT_BEFORE:-<none>}"

if [ "$CURRENT_BEFORE" = "$TARGET" ] && [ -f "$TARGET/BUILD-MANIFEST.json" ]; then
  echo "already deployed; nothing to do"
  exit 0
fi

# A release directory is only trusted if it carries its manifest. A directory without
# one is an interrupted build; refuse instead of renaming it aside, because a failed
# rename would leave the release path missing rather than stale.
if [ -d "$TARGET" ] && [ ! -f "$TARGET/BUILD-MANIFEST.json" ]; then
  die "$TARGET exists without BUILD-MANIFEST.json (interrupted build); remove it and rerun"
fi

if [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] would:"
  echo "  1. git archive $FULL_SHA -> $RELEASES/.$FULL_SHA.tmp"
  echo "  2. link .env from $ENV_SOURCE"
  [ "$SKIP_NPM" -eq 1 ] || echo "  3. npm ci --omit=dev in the release tree"
  if [ -n "$ARTIFACT_DIR" ]; then
    echo "  4. place mlkem.node from $ARTIFACT_DIR (offline, verified against its manifest)"
    echo "     the directory must contain mlkem.node, mlkem.node.sha256 and build-info.txt"
  else
    echo "  4. place mlkem.node from the published release asset for its build key (no credentials)"
  fi
  echo "  5. write BUILD-MANIFEST.json and verify every tracked file against $FULL_SHA"
  echo "  5b. check encoding of every tracked file in the new tree (fails the deploy)"
  echo "  6. require() the addon from the new tree and run a KEM roundtrip"
  echo "  7. rename into $TARGET, switch $CURRENT_LINK, restart $PM2_APP"
  echo "  8. wait for $HEALTH_JSON_URL to report mlkem.backend=native"
  echo "     on failure: switch back to ${CURRENT_BEFORE:-<none>} and restart"
  if [ -n "$ARTIFACT_DIR" ]; then
    missing=""
    for f in mlkem.node mlkem.node.sha256 build-info.txt; do
      [ -f "$ARTIFACT_DIR/$f" ] || missing="$missing $f"
    done
    if [ -z "$missing" ]; then
      echo "artifact dir: present (mlkem.node + sha256 + build-info)"
    else
      echo "artifact dir: INCOMPLETE, missing:$missing" >&2
      exit 1
    fi
  fi
  if [ -d "$TARGET" ]; then
    echo "target dir: already built; the existing tree will be verified and reused"
  fi
  exit 0
fi

[ "$(id -u)" -eq 0 ] || [ "${ALLOW_NON_ROOT:-0}" = "1" ] || die "run as root: pm2 runs as root and $ROOT is root-owned"
[ -d "$RELEASES" ] || die "$RELEASES does not exist"
mkdir -p "$RELEASES"

TMP="$RELEASES/.$FULL_SHA.tmp.$$"
CLEANED=0
cleanup() {
  if [ "$CLEANED" -eq 0 ] && [ -d "$TMP" ]; then
    rm -rf "$TMP"
  fi
}

restore_previous() {
  [ -n "$CURRENT_BEFORE" ] || {
    printf 'FAIL: no previous release to restore\n' >&2
    return 1
  }
  log "restoring $CURRENT_BEFORE"
  switch_current "$CURRENT_BEFORE" || printf 'FAIL: could not point current back at %s\n' "$CURRENT_BEFORE" >&2
  stamp_version_header "$CURRENT_BEFORE" "$(basename "$CURRENT_BEFORE")" || true
  start_app "$CURRENT_BEFORE" || {
    printf 'FAIL: could not restart %s from %s\n' "$PM2_APP" "$CURRENT_BEFORE" >&2
    return 1
  }
  local seen
  seen="$(wait_for_health "${EXPECT_BACKEND:-native}" "$HEALTH_TIMEOUT")" || {
    printf 'FAIL: restored release does not report %s (saw %s)\n' "${EXPECT_BACKEND:-native}" "$seen" >&2
    return 1
  }
  log "restored; backend: $seen"
}

# Before the switch, an exit is harmless: the previous release is still current.
# After the switch, the failure paths below restore it explicitly.
on_error() {
  local rc=$?
  trap - ERR
  cleanup
  if [ "$(readlink "$CURRENT_LINK" 2>/dev/null || true)" = "$TARGET" ]; then
    printf 'FAIL: release %s is current and the deploy did not finish; rolling back\n' "$FULL_SHA" >&2
    restore_previous
  fi
  exit "$rc"
}
trap on_error ERR

# ---------------------------------------------------------------- build the tree
if [ -d "$TARGET" ]; then
  echo "[1/9] reusing the existing release tree"
  NEW_DIR="$TARGET"
else
  echo "[1/9] extracting $FULL_SHA from the repository"
  rm -rf "$TMP"
  mkdir -p "$TMP"
  git -C "$REPO_DIR" archive "$FULL_SHA" | tar -x -C "$TMP"
  NEW_DIR="$TMP"
fi

echo "[2/9] linking the environment file"
if [ -e "$ENV_SOURCE" ]; then
  # A hardlink is a second name for the same inode, so a delete or an overwrite
  # through any name changes all of them. On 2026-12-20 a shred ran on an archived
  # copy of this file, the copy was a hardlink of the production one, and the live
  # .env went to 0 bytes. The process kept the value in memory, so /health stayed
  # green and the boot failure waited for the next restart. Refuse a second name.
  ENV_GUARD_PATH="$(readlink -f "$ENV_SOURCE" 2>/dev/null || printf '%s' "$ENV_SOURCE")"
  guard_nlink_one "$ENV_GUARD_PATH" "environment file" \
    || die "environment file $ENV_GUARD_PATH has more than one hard link; break the extra name first (find -xdev -samefile '$ENV_GUARD_PATH')"
  [ -e "$NEW_DIR/.env" ] || ln -s "$ENV_SOURCE" "$NEW_DIR/.env"
  log ".env -> $(readlink "$NEW_DIR/.env" 2>/dev/null || echo "$ENV_SOURCE")"
elif [ "${ENV_ALLOW_MISSING:-0}" = "1" ]; then
  log "WARN: $ENV_SOURCE is absent and ENV_ALLOW_MISSING=1; the API will start without it" >&2
else
  die "environment file is missing: $ENV_SOURCE (src/index.js cannot boot without JWT_SECRET; set ENV_ALLOW_MISSING=1 only on a genuinely new host)"
fi

# An empty .env is worse than a missing one: the release looks deployed, the process
# starts, and src/index.js throws on "JWT_SECRET is only N characters" a second later.
# On 2026-12-20 a hard-linked copy of this file was shredded; the link's other name
# (/opt/fibemate/shared/.env) went to 0 bytes while the running process kept the value
# in memory, so /health stayed green and the next restart would have been the outage.
# A deploy must therefore refuse an env file it cannot hand to a cold start.
ENV_FILE="$NEW_DIR/.env"
if [ -L "$ENV_FILE" ] && [ ! -e "$ENV_FILE" ]; then
  die "$ENV_FILE is a dangling symlink (points at '$(readlink "$ENV_FILE" 2>/dev/null)')"
fi
if [ -e "$ENV_FILE" ]; then
  ENV_BYTES="$(wc -c < "$ENV_FILE" | tr -d ' ')"
  [ "${ENV_BYTES:-0}" -gt 0 ] || die "environment file $ENV_FILE is 0 bytes; refusing to deploy a release that cannot boot"
  JWT_LINE="$(grep -E '^JWT_SECRET=' "$ENV_FILE" | tail -1 || true)"
  [ -n "$JWT_LINE" ] || die "$ENV_FILE has no JWT_SECRET line; src/index.js refuses to boot without one"
  JWT_LEN="$(printf '%s' "$JWT_LINE" | wc -c | tr -d ' ')"
  JWT_LEN=$(( JWT_LEN - 11 ))
  [ "$JWT_LEN" -ge 32 ] || die "JWT_SECRET in $ENV_FILE is only $JWT_LEN characters; src/index.js requires at least 32"
  log ".env ok: ${ENV_BYTES} bytes, JWT_SECRET ${JWT_LEN} chars"
fi

# The database lives outside the release tree on purpose. Every release is a fresh
# directory, so a data/ inside it starts empty — and that is not hypothetical: between
# 2026-11-18 and 2026-11-22 every release booted its own empty database, so
# /api/auth/login answered 401 in 1 ms (before bcrypt ever ran) for all 65 existing
# accounts. A deploy that creates an empty database looks completely healthy; only the
# login is broken. So the link is not an optimisation, it is part of being deployed.
echo "[2b/9] linking the shared data directory"
SHARED_DATA="${SHARED_DATA:-$ROOT/shared/data}"
if [ ! -d "$SHARED_DATA" ]; then
  die "shared data directory is missing: $SHARED_DATA (a release must never create its own empty one; set SHARED_DATA=... only if it was moved on purpose)"
fi
if [ -L "$NEW_DIR/data" ]; then
  log "data already linked"
elif [ -e "$NEW_DIR/data" ]; then
  die "$NEW_DIR/data is a real directory, not a symlink; refusing to deploy (it may hold rows written while the link was missing). Move it aside and retry."
else
  ln -s "$SHARED_DATA" "$NEW_DIR/data"
fi
DATA_LINK="$(readlink "$NEW_DIR/data" || true)"
[ "$DATA_LINK" = "$SHARED_DATA" ] || die "data/ points at '$DATA_LINK', expected '$SHARED_DATA'"

# Second net, and advisory where it has to be: without sqlite3 we cannot count rows, so we
# say so out loud instead of printing a pass we did not earn.
MIN_USERS="${MIN_USERS:-1}"
if [ "$MIN_USERS" -gt 0 ]; then
  if command -v sqlite3 >/dev/null 2>&1; then
    USER_COUNT="$(sqlite3 "$SHARED_DATA/fibemate.db" 'select count(*) from users;' 2>/dev/null || true)"
    [ -n "$USER_COUNT" ] || die "cannot read table users in $SHARED_DATA/fibemate.db"
    [ "$USER_COUNT" -ge "$MIN_USERS" ] || die "shared database holds $USER_COUNT user(s), expected at least $MIN_USERS (set MIN_USERS=0 only on a genuinely new host)"
    log "data -> $DATA_LINK (users: $USER_COUNT)"
  else
    log "WARN advisory: sqlite3 not installed, user-count check SKIPPED (symlink check still enforced)" >&2
  fi
else
  log "data -> $DATA_LINK (user-count check disabled by MIN_USERS=0)"
fi

# 2FA secrets are AES-256-GCM with the key outside the database. A release that starts
# without that key answers every TOTP login with a refusal, so the key is a deploy
# precondition, not a runtime detail. Mode 0644 or a non-root owner is refused here for
# the same reason the API refuses to boot with it (#773).
echo "[2c/9] asserting the 2FA master key"
TOTP_KEY_FILE="${TOTP_KEY_FILE:-$ROOT/shared/secrets/totp-master.key}"
TOTP_KEY_DIR="$(dirname "$TOTP_KEY_FILE")"
if [ ! -f "$TOTP_KEY_FILE" ]; then
  die "2FA master key is missing: $TOTP_KEY_FILE. Create it once per host: install -d -m 700 $TOTP_KEY_DIR && printf '{\"active\":\"k1\",\"keys\":{\"k1\":\"%s\"}}' \"$(openssl rand -hex 32)\" > $TOTP_KEY_FILE && chmod 600 $TOTP_KEY_FILE"
fi
TOTP_MODE="$(stat -c '%a' "$TOTP_KEY_FILE" 2>/dev/null || true)"
TOTP_OWNER="$(stat -c '%U' "$TOTP_KEY_FILE" 2>/dev/null || true)"
[ "$TOTP_MODE" = "600" ] || die "2FA master key $TOTP_KEY_FILE has mode ${TOTP_MODE:-unknown}, expected 600"
if [ "$(id -u)" = "0" ]; then
  [ "$TOTP_OWNER" = "root" ] || die "2FA master key $TOTP_KEY_FILE is owned by ${TOTP_OWNER:-unknown}, expected root (only enforced when deploying as root)"
fi
log "2FA key -> $TOTP_KEY_FILE (0600 root)"

echo "[3/9] installing production dependencies"
if [ "$SKIP_NPM" -eq 1 ]; then
  log "skipped (--skip-npm)"
elif [ -d "$NEW_DIR/node_modules" ]; then
  log "node_modules already present; skipped"
else
  (cd "$NEW_DIR" && npm ci --omit=dev --no-audit --no-fund)
fi

echo "[4/9] placing the native ML-KEM addon"
NATIVE_REL="packages/pqc-kem/native/build/Release"
if [ "$MLKEM_REQUIRE_NATIVE" = "1" ]; then
  if [ ! -f "$NEW_DIR/$NATIVE_REL/mlkem.node" ]; then
    if [ -n "$ARTIFACT_DIR" ]; then
      log "native channel: operator cache $ARTIFACT_DIR (explicit, and only as good as the last human who filled it)"
      bash "$SCRIPT_DIR/fetch-native-artifact.sh" --artifact-dir "$ARTIFACT_DIR" --dest "$NEW_DIR"
    else
      BUILD_KEY="$(node "$SCRIPT_DIR/native-artifact-key.cjs" --repo "$REPO_DIR" --commit "$FULL_SHA")"
      log "build key: $BUILD_KEY"
      # Issue #570: the key is the address. It is printed here and again by the fetch, so a
      # reader can see the key that was computed and the artifact that was actually used.
      log "native channel: release asset (no credential on this host)"
      bash "$SCRIPT_DIR/fetch-native-artifact.sh" --release --key "$BUILD_KEY" --dest "$NEW_DIR"
    fi
  else
    log "addon already present in the tree"
  fi
  MANIFEST="$NEW_DIR/$NATIVE_REL/mlkem.node.sha256"
  [ -f "$MANIFEST" ] || die "no mlkem.node.sha256 next to the addon; provenance is not verifiable"
  ACTUAL="$(sha256sum "$NEW_DIR/$NATIVE_REL/mlkem.node" | cut -d' ' -f1)"
  EXPECTED="$(head -1 "$MANIFEST" | awk '{print $1}')"
  [ "$ACTUAL" = "$EXPECTED" ] || die "addon sha256 $ACTUAL does not match its manifest $EXPECTED"
  log "addon verified: ${ACTUAL:0:12}"
  if [ -f "$NEW_DIR/$NATIVE_REL/build-info.txt" ]; then
    node -e '
const fs = require("fs");
const info = {};
for (const line of fs.readFileSync(process.argv[1], "utf8").trim().split("\n")) {
  const i = line.indexOf(": ");
  if (i > 0) info[line.slice(0, i)] = line.slice(i + 2);
}
const out = { sha256: process.argv[2], commit: info.commit || null, key: info.artifact_key || null,
              nativeTree: info.native_tree || null, march: info.march || null };
fs.writeFileSync(process.argv[3], JSON.stringify(out, null, 1) + "\n");
console.log("provenance:", JSON.stringify(out));
' "$NEW_DIR/$NATIVE_REL/build-info.txt" "$ACTUAL" "$NEW_DIR/BUILD-NATIVE.json"
  else
    log "WARN: the addon carries no build-info.txt; only its sha256 is verifiable" >&2
  fi
else
  log "skipped (MLKEM_REQUIRE_NATIVE=0): the JS backend will be used"
fi

echo "[5/9] writing and verifying the build manifest"
node "$SCRIPT_DIR/write-build-manifest.cjs" --repo "$REPO_DIR" --commit "$FULL_SHA" --out "$NEW_DIR" --verify

echo "[5b/9] asserting backup install and TSA manifest shape"
node "$SCRIPT_DIR/check-backup-install.cjs" --repo "$NEW_DIR" --json

echo "[6/9] verifying every tracked file against $FULL_SHA"
node "$SCRIPT_DIR/verify-tree-sha.cjs" --repo "$REPO_DIR" --commit "$FULL_SHA" \
  --tree src --tree packages --tree www --tree scripts --target "$NEW_DIR"

# Encoding is checked on the tree that is about to become current, not on the
# repository checkout. The old cron job scanned /opt/fibemate-repo every three
# hours: a checkout that stopped serving traffic (nginx root and pm2 cwd moved
# to /opt/fibemate/releases/<sha>), so it reported on files nobody downloads.
# The file list comes from the commit itself, which is the same source of truth
# as the build manifest; the scanner raises if the list is empty.
echo "[6b/9] checking encoding in the new tree"
ENC_LIST="$NEW_DIR/.encoding-filelist.$$"
git -C "$REPO_DIR" ls-tree -r -z --name-only "$FULL_SHA" | tr '\0' '\n' > "$ENC_LIST"
mapfile -t ENC_FILES < "$ENC_LIST"
rm -f "$ENC_LIST"
[ "${#ENC_FILES[@]}" -gt 0 ] || die "no tracked files for $FULL_SHA; refusing to deploy an unverified tree"
ENC_OUT="$(cd "$NEW_DIR" && node "$SCRIPT_DIR/check-encoding.cjs" "${ENC_FILES[@]}" 2>&1)" \
  || die "encoding check failed in the new tree: $ENC_OUT"
log "$ENC_OUT"

echo "[7/9] loading the addon from the new tree"
if [ "$MLKEM_REQUIRE_NATIVE" = "1" ]; then
  LOAD_OUT="$(node -e '
const pk = require(process.argv[1]);
if (!pk.usingNative) { console.error("usingNative=false"); process.exit(2); }
const k = pk.generateKeypair();
const e = pk.encapsulate(k.publicKey);
const d = pk.decapsulate(k.secretKey, e.ciphertext);
if (!Buffer.from(e.sharedSecret).equals(Buffer.from(d))) { console.error("roundtrip failed"); process.exit(3); }
console.log("usingNative=true, roundtrip PASS");
' "$NEW_DIR/packages/pqc-kem" 2>&1)" || die "the addon does not load in the new tree: $LOAD_OUT"
  log "$LOAD_OUT"
else
  log "skipped"
fi

# ---------------------------------------------------------------- make it current
if [ "$NEW_DIR" = "$TMP" ]; then
  mv "$TMP" "$TARGET"
  CLEANED=1
fi

echo "[8/9] switching current and restarting $PM2_APP"
switch_current "$TARGET"
log "current -> $TARGET"

if [ "$NO_RESTART" -eq 1 ]; then
  echo "WARNING: --no-restart leaves the API on the previous release while nginx serves" >&2
  echo "WARNING: the new www. Debugging only; run rollback-release.sh or restart pm2." >&2
  exit 0
fi

EXPECT_BACKEND="${MLKEM_EXPECT_BACKEND:-}"
if [ -z "$EXPECT_BACKEND" ]; then
  EXPECT_BACKEND="native"
  [ "$MLKEM_REQUIRE_NATIVE" = "1" ] || EXPECT_BACKEND="any"
fi
stamp_version_header "$TARGET" "$FULL_SHA"
start_app "$TARGET"
if ! SEEN="$(wait_for_health "$EXPECT_BACKEND" "$HEALTH_TIMEOUT")"; then
  printf 'FAIL: %s reports %s after the restart, expected %s\n' "$HEALTH_JSON_URL" "$SEEN" "$EXPECT_BACKEND" >&2
  restore_previous
  exit 1
fi

# "Deployed" used to mean "pm2 started". It now means "/health says the tree nginx serves
# is this commit", which is the only statement a monitor can check. --no-restart exits
# above on purpose: there the skew is expected and must stay visible.
if ! ALIGN="$(wait_for_alignment "${FULL_SHA:0:7}" "$HEALTH_TIMEOUT")"; then
  printf 'FAIL: %s does not agree with %s (%s); rolling back\n' "$HEALTH_JSON_URL" "${FULL_SHA:0:7}" "$ALIGN" >&2
  restore_previous
  exit 1
fi

# Delivery is checked from outside, against the tree just switched to. --repo points at
# the release directory (the build manifest is the authority there, and every file is
# re-hashed); --expect-commit makes sure the manifest is the commit this run deployed,
# because $REPO_DIR is a checkout that may already have moved on.
echo "[9/9] checking the delivered site"
BASE_URL="${BASE_URL:-https://fibemate.net}"
# Run the copy that ships inside the tree being deployed, not the copy next to this
# script: check-live requires ../src/lib/tree-hash, so a script sitting outside a tree
# cannot load, and the gate should judge a commit with that commit's own checker.
CHECK_SCRIPT="${LIVE_CHECK_SCRIPT:-$TARGET/scripts/check-live.cjs}"
if LIVE_OUT="$(node "$CHECK_SCRIPT" --repo "$TARGET" --base "$BASE_URL" \
      --expect-commit "$FULL_SHA" 2>&1)"; then
  LIVE_RC=0
else
  LIVE_RC=$?
fi
if [ "$LIVE_RC" -eq 2 ]; then
  printf '%s\n' "$LIVE_OUT" >&2
  printf 'UNKNOWN: check-live could not obtain delivery evidence (exit 2): channel/evidence failure.\n' >&2
  printf 'delivery of %s is NOT PASS; this is not a byte mismatch; the new tree remains current.\n' "${FULL_SHA:0:7}" >&2
  printf 'not rolling back automatically. Re-run when the channel is healthy:\n' >&2
  printf '  node %s --repo %s --base %s --expect-commit %s\n' "$CHECK_SCRIPT" "$TARGET" "$BASE_URL" "$FULL_SHA" >&2
  printf 'roll back only if you decide the release itself is bad:  bash scripts/rollback-release.sh --to %s --apply\n' "${CURRENT_BEFORE:-<sha>}" >&2
  exit 2
elif [ "$LIVE_RC" -ne 0 ]; then
  printf '%s\n' "$LIVE_OUT" >&2
  printf 'FAIL: check-live did not confirm %s at %s\n' "${FULL_SHA:0:7}" "$BASE_URL" >&2
  printf 'the new tree is current and nginx is serving it; not rolling back automatically.\n' >&2
  printf 'decide: roll back with  bash scripts/rollback-release.sh --to %s --apply\n' "${CURRENT_BEFORE:-<sha>}" >&2
  printf 'or keep it, if the failing assertion is a stale expectation rather than the release.\n' >&2
  exit 1
fi
log "$LIVE_OUT"

echo
echo "DEPLOY OK: $FULL_SHA is current, mlkem.backend=$SEEN, $ALIGN"
log "previous: ${CURRENT_BEFORE:-<none>}"

# Retention is part of a successful deploy, not a chore for later. On 2026-12-06 the
# host held 63 release trees (7.4 GB) and the root filesystem was at 99% while the
# site stayed healthy; nothing in the deploy path had ever pruned. Keep current + 3
# (override with PRUNE_KEEP). A pruning failure must not fail a deploy that is
# already serving, so it warns and leaves the trees in place.
PRUNE_KEEP="${PRUNE_KEEP:-3}"
if bash "$(dirname "$0")/prune-releases.sh" --keep "$PRUNE_KEEP" --root "$ROOT" --apply; then
  log "retention: kept current + $PRUNE_KEEP"
else
  printf 'WARNING: release pruning failed; old trees are still on disk\n' >&2
fi

log "roll back with: bash scripts/rollback-release.sh --to ${CURRENT_BEFORE:-<sha>} --apply"
