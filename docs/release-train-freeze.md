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

## Window record (2026-12-30)

The 2026-12-28..30 window for conditions 3 and 4 closed without a rehearsal.

- **Window not executed.** The execution environment had no scratch host and no host
  deploy credentials: the deploy credentials live only in GitHub Actions secrets, and
  the only path to the host is the production `deploy-apply` workflow behind its human
  approval gate, which cannot be used for a rehearsal.
- **Status:** conditions 3 and 4 remain **untested, not waived**. The thaw record above
  is not revised.
- **Approver record (2026-12-30, maintainer):** option A — keep the untested record and
  write down why the window expired (this section). Option C — add the missing sandbox
  negative case for a `data/` symlink pointing elsewhere to `scripts/test-deploy-release.sh`;
  unit coverage of the four `[2b/8]` assertions (step `[2b/9]` in today's script) goes
  from 3/4 to 4/4, and that sandbox test is not a rehearsal, so condition 3 stays open. <!-- verifact: disposition=narrative why="3/4 to 4/4 是 scripts/test-deploy-release.sh 单元断言（[2b/8] 四条）的沙箱覆盖率数字描述，属治理记录、非实测；该测试不是演练，condition 3 保持 open。" -->
  Option B — an independent scratch-host rehearsal (each of the four assertions producing
  a real red, then deploy, rollback and `/health` reporting the release commit) — is
  recorded as a long-term open item and needs a scratch host and credential authorization.

## Deploy record and condition 3/4 status (2027-01-01)

- **Deploy (real, not a rehearsal):** `deploy-apply` run `53134331472` (`workflow_dispatch`, head `df6ce1f68557bf40db57dcb77ecf80076393407f`) completed **success** (2027-01-01T11:49:57Z to 12:12:29Z). Live `/health`: `build.commit=df6ce1f`, `served.commit=df6ce1f`, `matches_process=true`. `node scripts/check-deploy-alignment.cjs` against `origin/main` `df6ce1f68557bf40db57dcb77ecf80076393407f` printed `ALIGNED served=df6ce1f R=f2360b39df68e55b66e15fc6b935f154634f74b3 debt=0` (origin/main script default `maxDebt=4`; old local branch script default `maxDebt=1`). No scratch-release rehearsal or rollback was performed.
- **Condition 3: untested, not waived.** No rehearsal record shows `scripts/deploy-release.sh` producing a real red for each of its four `[2b/8]` assertions (the shared-data guards are now emitted under `[2b/9]`). `scripts/test-deploy-release.sh` carries sandbox cases 15-19 for the shared-data branches, including case 19 (a `data/` symlink pointing elsewhere) added after the 12-30 window; unit/sandbox cases are not a rehearsal and are not counted here. Evidence of the four real-red rehearsal assertions: 0/4.
- **Condition 4: untested, not waived.** No evidence of a rehearsal deploy against a scratch release followed by a rollback. The `/health` reporting half is evidenced on production by the 01-01 deploy above (`served.commit=df6ce1f`, `matches_process=true`), but a production deploy is not the scratch-release rehearsal the condition requires; the condition as a whole remains untested.
