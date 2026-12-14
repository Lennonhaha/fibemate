# Release train is frozen

State: **frozen** (`.release-train-frozen` = `true`).

The flag is machine-read by `scripts/check-deploy-alignment.cjs`. The parser accepts
exactly `true` or `false` (trimmed, case-insensitive) and reports anything else as
UNKNOWN, so this file carries the reason instead of the flag.

## Why

Production is served from `157003c`. On 2026-12-13 the deploy-path debt reached 6
commits (budget 2), which turned every push to `main` red with `DRIFT`. The changes
in that window include a native-module rebuild and dependency upgrades, and the TVLA
measurement gate (#951) is still being reworked. Shipping now would move the
production measurement baseline while the measurement itself is being redefined.

## Thaw conditions (all of them)

1. #951 merged: the gate judges an effect floor, not a fixed `|t| > 4.5` on a variable
   sample count.
2. One scheduled nightly at `PASSED` on a commit that includes #951, with the `t` and
   `welch` columns distinct.
3. `scripts/deploy-release.sh` has produced at least one real red for each of its four
   `[2b/8]` assertions in a rehearsal — an untested guard is not a guard.
4. A rehearsal deploy against a scratch release, then rollback, then `/health`
   reporting the release commit.

## What this changes in CI

`DRIFT` becomes `FROZEN_DRIFT` and exits 0; the debt number is still printed, so
"was it the freeze?" is answered by comparing debt, not labels:

```text
FROZEN DRIFT served=157003c R=... debt=6 budget=2 (release train frozen; undeployed, not a failure)
```

## Thaw procedure

1. Set `.release-train-frozen` to `false` in its own commit, with the debt number in
   the message.
2. Deploy. Verify `/health` reports the new `served.commit` and `matches_process=true`.
3. Confirm `node scripts/check-deploy-alignment.cjs --repo . --ref origin/main --max-debt 2`
   prints `ALIGNED`, not `FROZEN DRIFT`.
