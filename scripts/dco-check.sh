#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# Verify that every commit in a range carries a Signed-off-by trailer whose
# email matches the commit author or committer (internal same-identity rule).
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
skipped=0

check_commit() {
  local commit="$1"
  local parents committer trailers author line email ok=0 bad=0
  # All commits in the PR range must carry a Signed-off-by trailer,
  # with one exception: merge commits created by GitHub itself when a
  # maintainer clicks "Update branch".  Those carry
  # committer = GitHub <noreply@github.com> and no trailer, and they
  # cannot be signed in place -- amending one would rewrite the branch
  # and destroy the DCO trailers of everything behind it.
  #
  # The exception is deliberately narrow: it requires BOTH
  #   (a) the commit has more than one parent (it is a merge commit), and
  #   (b) its committer is GitHub's noreply address.
  # Dependabot's own commits are single-parent and are still checked --
  # they do carry a trailer, so they pass on their merits rather than by
  # being skipped.  Hand-made merge commits by contributors keep a real
  # committer address and are still checked, which is the behaviour we
  # want: signing your own merges is the correct practice.
  #
  # rev-list --parents prints the commit itself plus its parents,
  # so a root commit gives 1 word and a merge commit gives 3+.
  #
  # ⚠️ RED LINE: keep the test below as `-gt 2`. Never rewrite it as
  # `-eq 3`, and never compare against a real parent count here.
  # `wc -w` counts the commit ITSELF plus its parents, so the numbers
  # are offset by one:
  #   root commit    -> 1 word  = 0 parents
  #   normal commit  -> 2 words = 1 parent
  #   2-parent merge -> 3 words = 2 parents   (the common GitHub case)
  #   octopus merge  -> 4+ words = 3+ parents
  # `-gt 2` therefore means "2 or more parents", i.e. ANY merge.
  # Writing `-eq 3` would silently stop exempting octopus merges and
  # writing `-gt 1` would exempt ordinary single-parent commits.
  parents=$(git rev-list --parents -n 1 "$commit" | wc -w)
  committer=$(git log -1 --format='%ce' "$commit")
  if [ "$parents" -gt 2 ] && [ "$committer" = "noreply@github.com" ]; then
    echo "Skipping GitHub-generated merge commit ${commit:0:12} (no trailer possible)"
    skipped=$((skipped + 1))
    return 0
  fi
  trailers=$(git log -1 --format='%(trailers:key=Signed-off-by,valueonly)' "$commit" | tr -d '\r')
  author=$(git log -1 --format='%ae' "$commit")
  if [ -z "$trailers" ]; then
    echo "❌ Commit ${commit:0:12} is missing Signed-off-by"
    git log -1 --format='   %s' "$commit"
    return 1
  fi
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    email=$(printf '%s\n' "$line" | sed -n 's/.*<\([^>]*\)>.*/\1/p')
    if [ -z "$email" ]; then
      echo "❌ Commit ${commit:0:12} has a malformed Signed-off-by: $line"
      bad=1
      continue
    fi
    if [ "$email" = "$author" ] || [ "$email" = "$committer" ]; then
      ok=1
    else
      echo "❌ Commit ${commit:0:12} sign-off <$email> does not match author <$author> or committer <$committer>"
      git log -1 --format='   %s' "$commit"
      bad=1
    fi
  done <<< "$trailers"
  if [ "$ok" -ne 1 ] || [ "$bad" -ne 0 ]; then
    return 1
  fi
  return 0
}

check_range() {
  local base="$1"
  local head="$2"
  local commit total=0 failed=0
  skipped=0
  while IFS= read -r commit; do
    [ -n "$commit" ] || continue
    total=$((total + 1))
    if ! check_commit "$commit"; then
      failed=$((failed + 1))
    fi
  done < <(git rev-list "$base..$head")
  if [ "$failed" -ne 0 ]; then
    echo ""
    echo "Every commit must be signed off by its author or committer:"
    echo "  git config user.email research@fibemate.net"
    echo "  git commit -s   (or:  git commit --signoff)"
    echo "See .github/DCO and CONTRIBUTING.md -> Developer Certificate of Origin."
    return 1
  fi
  echo "✅ All $total commits checked (${skipped} GitHub-generated merge commit(s) skipped)"
  return 0
}

self_test() {
  local tmp trash_dir base prev branch failures=0 cases=0
  tmp=$(mktemp -d)
  trash_dir=$(mktemp -d)
  cleanup() {
    node "$SCRIPT_DIR/safe-destructive.cjs" --apply --trash-dir "$trash_dir" "$tmp" >/dev/null 2>&1 \
      || echo "warning: could not move self-test temp dir to trash: $tmp" >&2
    trap - EXIT
  }
  trap cleanup EXIT
  git -C "$tmp" init -q
  git -C "$tmp" config user.name "DCO Self Test"
  git -C "$tmp" config user.email "base@example.com"
  git -C "$tmp" commit -q --allow-empty -m "base"
  base=$(git -C "$tmp" rev-parse HEAD)
  prev=$base
  branch=$(git -C "$tmp" symbolic-ref --short HEAD)
  cd "$tmp"

  run_case() {
    local name="$1" expect="$2" author="$3" committer="$4" trailer="${5:-}"
    local cur status
    if [ -n "$trailer" ]; then
      GIT_AUTHOR_NAME="DCO Self Test" GIT_AUTHOR_EMAIL="$author" \
      GIT_COMMITTER_NAME="DCO Self Test" GIT_COMMITTER_EMAIL="$committer" \
      git -c commit.gpgsign=false commit -q --allow-empty -m "$name" -m "Signed-off-by: $trailer"
    else
      GIT_AUTHOR_NAME="DCO Self Test" GIT_AUTHOR_EMAIL="$author" \
      GIT_COMMITTER_NAME="DCO Self Test" GIT_COMMITTER_EMAIL="$committer" \
      git -c commit.gpgsign=false commit -q --allow-empty -m "$name"
    fi
    cur=$(git rev-parse HEAD)
    if check_range "$prev" "$cur" >/dev/null 2>&1; then status=0; else status=1; fi
    prev=$cur
    cases=$((cases + 1))
    if [ "$status" -eq "$expect" ]; then
      echo "  PASS $name (exit $status)"
    else
      failures=$((failures + 1))
      echo "  FAIL $name (expected exit $expect, got $status)"
    fi
  }

  echo "DCO checker self-test"
  run_case "matching author with squash-like committer" 0 "author@example.com" "noreply@github.com" "Test <author@example.com>"
  run_case "matching committer" 0 "author@example.com" "committer@example.com" "Test <committer@example.com>"
  run_case "sign-off email differs from author and committer" 1 "qq@example.com" "noreply@github.com" "Test <research@example.com>"
  run_case "missing sign-off" 1 "author@example.com" "noreply@github.com" ""
  run_case "malformed sign-off email" 1 "author@example.com" "noreply@github.com" "Test"

  # GitHub-generated merge without a trailer: the side commit is signed and
  # checked, the merge itself is skipped.
  git checkout -q -b dco-side
  GIT_AUTHOR_NAME="DCO Self Test" GIT_AUTHOR_EMAIL="author@example.com" \
  GIT_COMMITTER_NAME="DCO Self Test" GIT_COMMITTER_EMAIL="author@example.com" \
  git -c commit.gpgsign=false commit -q --allow-empty -m "side work" -m "Signed-off-by: Test <author@example.com>"
  git checkout -q "$branch"
  GIT_AUTHOR_NAME="GitHub" GIT_AUTHOR_EMAIL="noreply@github.com" \
  GIT_COMMITTER_NAME="GitHub" GIT_COMMITTER_EMAIL="noreply@github.com" \
  git -c commit.gpgsign=false merge -q --no-ff -m "Merge branch dco-side" dco-side
  local merge_commit status=0
  merge_commit=$(git rev-parse HEAD)
  if ! check_range "$prev" "$merge_commit" >/dev/null 2>&1; then status=1; fi
  prev=$merge_commit
  cases=$((cases + 1))
  if [ "$status" -eq 0 ]; then
    echo "  PASS GitHub-generated merge commit is skipped (exit $status)"
  else
    failures=$((failures + 1))
    echo "  FAIL GitHub-generated merge commit is skipped (expected exit 0, got $status)"
  fi

  cd - >/dev/null || true
  cleanup
  if [ "$failures" -ne 0 ]; then
    echo "$((cases - failures))/$cases cases passed"
    return 1
  fi
  echo "$cases/$cases cases passed"
  return 0
}

main() {
  if [ "${1:-}" = "--self-test" ]; then
    self_test
    return $?
  fi
  local base="${BASE_SHA:-${1:-}}"
  local head="${HEAD_SHA:-${2:-}}"
  if [ -z "$base" ] || [ -z "$head" ]; then
    echo "usage: BASE_SHA=<sha> HEAD_SHA=<sha> $0 | $0 --self-test" >&2
    return 2
  fi
  check_range "$base" "$head"
}

main "$@"
