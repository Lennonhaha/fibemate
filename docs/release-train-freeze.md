# Release train

State: **thawed** (`.release-train-frozen` = `false`). Thawed 2026-12-24.

## Thaw record (2026-12-24)

- **Decision:** thaw, approved by the maintainer on 2026-12-24.
- **Actual served:** `ec693fc` (`/health` `build.commit`; `served.commit` `ec693fc`, `matches_process` true), not `157003c` named at freeze time. Two deploys (`b559fb61`, `ec693fc8`) ran while the flag still read `true`; `deploy-release.sh` never reads the flag.
- **Debt:** 0 — no runtime-path commit (`src`, `packages`, `www`, `scripts`) is undeployed; `node scripts/check-deploy-alignment.cjs --max-debt 0` prints `ALIGNED served=ec693fc R=... debt=0`.
- **Thaw conditions, item by item (as recorded at freeze time):**
  1. #951 merged — **satisfied** (issue #951 closed 2026-12-15).
  2. One scheduled nightly at `PASSED` on a commit that includes #951 — **not applicable**: #970 moved the TVLA gate to advisory and closed it, so there is no `PASSED` requirement left to meet.
  3. `deploy-release.sh` produced a real red for each of its four `[2b/8]` assertions in a rehearsal — **not done** (recorded as untested, not claimed).
  4. Rehearsal deploy against a scratch release, then rollback, then `/health` reporting the release commit — **not done** as a rehearsal; two real deploys (`b559fb61`, `ec693fc8`) landed while frozen and `/health` reported the deployed commit both times.
- **Residual:** conditions 3 and 4 remain untested; they are recorded here as untested, not waived.

The flag is machine-read by `scripts/check-deploy-alignment.cjs`. The parser accepts
exactly `true` or `false` (trimmed, case-insensitive) and reports anything else as
UNKNOWN, so this file carries the reason instead of the flag.

## Why (freeze, 2026-12-13 — historical)

Production is served from `157003c`. On 2026-12-13 the deploy-path debt reached 6
commits (budget 2), which turned every push to `main` red with `DRIFT`. The changes
in that window include a native-module rebuild and dependency upgrades, and the TVLA
measurement gate (#951) is still being reworked. Shipping now would move the
production measurement baseline while the measurement itself is being redefined.

## Thaw conditions (as recorded at freeze time)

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
