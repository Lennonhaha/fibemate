# TVLA gate: judge an effect floor, not a fixed |t| on a variable sample count

Status: design for review. No implementation in this document.
Issues: #951 (this), #912 (scaffolding), #943 (paired control), #950 (t_welch).
Date: 2026-12-14.

## 1. What broke

The gate fails on code that has not changed. Two runs of the same commit:

| run | trigger | commit | samples x runs | modMul control | ctAdd control | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| 49151093741 | dispatch, 19:06Z | `7553a3dd` | 20000 x 5 | 3.29 | 2.82 | PASSED |
| 49164907607 | schedule, 21:16Z | `7553a3dd` | 20000 x 5 | 6.98 | 4.68 | INCONCLUSIVE |

Same tree, same gate, same sample count, same threshold (4.5). The only variable
is the runner. The signal arm moved too (modMul max 6.76, one of five runs over),
so this is not "the control got worse while the measurement stayed put" — the
whole null distribution moved.

Earlier instance, same pattern on NTT at one commit: `|t|` 78.99 in one run,
9.29 in another (run 48460468842).

And the reverse failure: at 5000 x 3 the modMul control reached 19.62, at
20000 x 5 both arms breached 5/5. Increasing n did not improve the situation,
it made both sides breach together.

## 2. Why a fixed |t| cannot work here

The statistic is

```text
t = delta / (s / sqrt(n)) = sqrt(n) * delta / s
```

Two quantities on the right are not controlled by the code under test:

- `s`, the per-run standard deviation, is a property of the machine at that
  moment (frequency scaling, co-tenant load, cache state).
- `n` is not fixed across the workflow's history; it is a policy input.

Doubling `n` multiplies `t` by 1.41 at an unchanged effect. A noisier machine
inflates `s` and deflates `t` at an unchanged effect. So `|t| > 4.5` answers
"is this effect large relative to this run's noise", which is a different
question from "is this effect large enough to matter", and it answers it with a
number whose scale moves.

The control group was supposed to supply the missing scale. It does not, fully:
signal and control share the runner, so a machine-wide disturbance enters both
arms. That is exactly what #943 recorded (`modMul` control crossing when the
pool sits at 10 us) and what the 12-13 schedule reproduced.

`INCONCLUSIVE is not a pass` stays. The problem is not the three-valued verdict;
it is that the middle value is produced by noise rather than by evidence.

## 3. Proposal

Two floors and one effect size.

Definitions, all in nanoseconds, all from the same run:

```text
effect      = |mean(signal) - mean(control)|
noise_floor = z * se_control, z = 4.5
              se_control = standard error of the A/A' mean difference
delta_min   = the smallest effect this arm claims to detect (policy, per arm)
threshold   = max(noise_floor, delta_min)
resolved    = noise_floor < delta_min
```

`se_control` is computed from the control groups in the same run. For the
paired protocol it is `sd(delta_i) / sqrt(n_pairs)`. For the interleaved
protocol it is `sqrt(var(A) / n_A + var(Ap) / n_Ap)`. When the gate runs the
harness three times, the reported floor is the **maximum** of the three runs:
the pass decision must survive the noisiest replication, not the friendliest
one.

Earlier drafts used `quantile_0.99(|delta_i|)` over the A/A' pairs. That is a
different quantity and the wrong one. `effect` is a mean difference; a
single-pair quantile describes the spread of individual timings, not the
uncertainty of that mean. On a Windows runner the per-pair 0.99 quantile
reached 37,700 ns while the effect was about 95 ns, so every arm became
unresolvable for a reason that had nothing to do with the primitive. A mean
must be bounded by a standard error; `z = 4.5` keeps the same confidence scale
as the t threshold.

Decision (corrected 2026-12-17; both-breach is not sufficient for FAIL):

```text
bothBreach = t.fail and t_welch.fail          # majority of runs, not a median

if bothBreach and effect >= threshold:        FAIL (noisy_control is a flag)
if bothBreach and effect <  noiseFloor:       INCONCLUSIVE (insufficient-resolution)
if bothBreach and noiseFloor <= effect < threshold: PASS (control C1)
if exactly one breaches:                      INCONCLUSIVE (estimator-conflict)
if neither breaches and effect >= threshold:  INCONCLUSIVE (ambiguous-effect)
if neither breaches and control crossed 4.5:  INCONCLUSIVE (control-crossing)
if neither breaches and !resolved:            INCONCLUSIVE (insufficient-resolution)
otherwise:                                    PASS
```

`threshold = max(noiseFloor, deltaMin)`, so `effect >= threshold` implies
`effect >= noiseFloor`. The FAIL rule therefore has two parts, and both are
load-bearing: the two statistics must agree, and the effect must clear the
floor. Two statistics can breach on a sub-noise effect when `n` is large;
calling that a leak would bypass the reason the floor exists.

Truth table:

| both breach | one breach | effect vs floor | control | verdict |
| --- | --- | --- | --- | --- |
| yes | | `effect >= threshold` | noisy or clean | FAIL (noisy_control if noisy) |
| yes | | `effect < noiseFloor` | noisy or clean | INCONCLUSIVE (insufficient-resolution) |
| yes | | `noiseFloor <= effect < threshold` | any | PASS (control C1) |
| | yes | any | any | INCONCLUSIVE (estimator-conflict) |
| no | no | `effect >= threshold` | any | INCONCLUSIVE (ambiguous-effect) |
| no | no | `effect < threshold` | noisy | INCONCLUSIVE (control-crossing) |
| no | no | `effect < threshold` | clean, `!resolved` | INCONCLUSIVE (insufficient-resolution) |
| no | no | `effect < threshold` | clean, `resolved` | PASS |

A noisy control is a **flag**, not a veto, once the effect clears the threshold:
noise must not turn a real FAIL into INCONCLUSIVE any more than it may turn a
sub-noise effect into a FAIL. When neither statistic breaches, a noisy control
is the cause of the inconclusive verdict (`control-crossing`).

Why both statistics: `t` and `t_welch` disagree when trimming changes the
denominator's story (#950, #952). Requiring both keeps the disagreement visible
instead of picking the friendlier one. A disagreement is INCONCLUSIVE, never a
pass.

### Decision when the two statistics disagree

The decision statistic is the trimmed `t`; the untrimmed `t_welch` is a
reference, not an alternative vote. Each statistic is first reduced by the same
majority-of-runs rule across the five runs. If one says fail and the other says
pass, the arm is **INCONCLUSIVE** (exit 3), never FAIL and never PASS. The gate
does not take the larger value, does not silently prefer the trimmed value, and
does not discard the run that disagrees. A control group above 4.5 is also
INCONCLUSIVE and is reported separately.

| `t` verdict | `t_welch` verdict | arm verdict |
| --- | --- | --- |
| fail | fail | FAIL |
| pass | pass | PASS |
| fail | pass | INCONCLUSIVE |
| pass | fail | INCONCLUSIVE |

This is the rule implemented by `scripts/lib/tvla-verdict.cjs` and exercised by
control C5. The log must name the disagreement explicitly; a bare `INCONCLUSIVE`
with a control-only explanation would send the reader to the wrong subsystem.

Why `resolved` gates PASS: a quiet verdict on a machine that could not have
resolved `delta_min` is not a pass, it is an absence of measurement. This is the
same rule as "no SHAPE CHECK, no verdict".

Why `delta_min` at all: without it, a very quiet runner turns a 0.05 ns
allocation artefact into a large `t` and a red gate, which is the current
failure mode with the sign flipped.

## 4. Negative controls (the part that decides whether this is a gate)

The fixture already plants a key-dependent delay (`scripts/tvla-effect-floor-fixture.cjs`,
`--self-test`). The controls below use it; no new mechanism is proposed.

| # | setup | must produce | what it proves |
| --- | --- | --- | --- |
| C1 | planted 0.1 ns, very quiet runner (t may exceed 20) | PASS | magnitude, not significance, decides |
| C2 | planted 2.0 ns, quiet runner (t near 4.6) | FAIL | a real leak is not excused by a modest t |
| C3 | planted 2.0 ns, control noise 5 ns | INCONCLUSIVE | noise larger than signal is not a pass |
| C4 | no plant, quiet runner | PASS | the gate is not red by construction |
| C5 | planted 2.0 ns, t and t_welch on opposite sides of 4.5 | INCONCLUSIVE | disagreement stays visible |

Mutation test, required before merge: delete the `delta_min` term and C1 must go
red. Delete the `resolved` term and C4 must go red on a noisy runner. A control
that cannot be made to fail is not a control.

## 5. Output contract

The verdict line must carry the numbers it was computed from, or it is not a
verdict:

```text
arm=modMul effect=2.31ns noise_floor=0.42ns delta_min=1.00ns t=5.12 t_welch=4.88 resolved=true verdict=FAIL
arm=modMul effect=10.0ns noise_floor=46.2ns delta_min=25ns t=6.0 t_welch=6.0 resolved=false verdict=INCONCLUSIVE reason=insufficient-resolution noisy_control=true
```

If any of `effect`, `noise_floor`, `delta_min`, `t`, `t_welch` is missing, the
gate exits non-zero with `NO CONCLUSION PRODUCED` and prints no verdict. This is
the shape rule applied to a measurement instead of a signature: a tool must not
answer while its own preconditions are unmet.

### Reason codes and exit codes

`reason_code` is machine-readable; the printed sentence is for the reader.
Priority, highest first:

1. `runner-environment` — no verdict: harness failure or shape failure, exit 4.
2. `insufficient-resolution` — both statistics breach but `effect < noise_floor`,
   or a clean signal the host cannot resolve (`resolved=false`).
3. `estimator-conflict` — exactly one of `t` / `t_welch` breaches.
4. `control-crossing` — neither statistics breaches and the control crossed 4.5.
5. `ambiguous-effect` — neither statistics breaches but the effect is already
   above the threshold.

`insufficient-sample` is deliberately **not** a reason code. The gate has no
statistical minimum sample count: `--samples >= 100` is a CLI usage floor, and
missing samples/pairs are a shape failure (exit 4) before a verdict exists. A
bucket that production can never fill is worse than no bucket.

Exit codes: `0` pass / `1` undocumented leak / `2` usage / `3` INCONCLUSIVE /
`4` runner-environment. Callers must keep 4 distinct from 1 and 3; the nightly
gate step names each code in an annotation and re-exits with the same value.

### first_pass

The report carries `run_attempt` (from `GITHUB_RUN_ATTEMPT`) and `first_pass`
(`true` when the attempt is 1, or when running locally). A green attempt 2 is
not a first-pass green. The retry workflow is unchanged; the fact is recorded in
the report instead of being inferred from the run history.

## 6. Open questions for review

1. `delta_min` provenance. A policy number (25 ns for the live gate; the
   fixture's synthetic controls use 1.0 ns) is defensible only if it is
   calibrated against the timer. Proposal: calibrate once per arm from the
   fixture, record the result in `docs/research/tvla-effect-floor.md`, and fail
   the gate if the calibration is older than the last timer change.
2. Per-arm or global `delta_min`. NTT and modMul have different working sets and
   different timer resolutions; one number for both may hide an arm that cannot
   resolve 25 ns.
3. Sample policy. Recommendation: keep `n` fixed for comparability and let
   `noise_floor` carry the machine's state. Variable `n` plus a fixed threshold is
   what produced #951; variable `n` plus a floor is merely harder to compare
   across runs.
4. Effect metric under trimming. `effect` should use untrimmed means, because
   trimming changes the mean as well as the deviation (#952). The live gate
   currently takes `runs[].delta_mean_ns` (untrimmed) and uses the median of
   the three runs; if that ever changes to a trimmed effect, the line must say
   so.
5. Where the controls run. C1-C5 are cheap; running them on the scheduled job
   before the measurement would make "the gate itself is broken" visible as a
   separate failure instead of mixing it into the TVLA verdict.

### 6.1 Resolution (#1050, 2026-12-30)

<!-- verifact: begin disposition=narrative why="#1050 治理记录：实测地板来自 hosted runner 一次运行 run 50621812903（commit 3a09883，20000 样本/组 × 5 次），原始 JSON 仅在 GitHub Actions artifact、未随仓留存，无法独立复核；delta_min 等数字是 scripts/lib/tvla-arm-policy.cjs 的策略声明（不是测量结果）；NTT 字样曾被 verifact 误绑到 tools/cars-scorecard.json 的 ntt_accelerator wns" -->
Issue #1050 measured the open questions above on a hosted runner (run
50621812903, commit 3a09883, 20000 samples/group, 5 runs): floors were NTT
314.14 ns, invNTT 1307.98 ns, modMul (Barrett) 365.82 ns - all above the single
25 ns `delta_min`, so those three arms could never resolve - while ctAdd+ctSub
resolved (floor 5.57 ns) with a crossed control (`|t|` = 11.7444). The
resolution, without widening 4.5, moving `max(noise_floor, delta_min)` or
relabelling PASS / FAIL / INCONCLUSIVE:

1. **Per-arm `delta_min` declaration** (`scripts/lib/tvla-arm-policy.cjs`,
   `tvla-arm-policy/v1`). ctAdd+ctSub 25 ns (route: stabilise the control
   first); NTT 1000 ns and invNTT 2000 ns (a natural microsecond effect);
   modMul (Barrett) 5000 ns = `k` 200 x 25 ns per op, with
   `single_op_equivalent_ns` 25 reported next to it. `delta_min = max(declared,
   2 * timer_granularity)` with the granularity measured at startup, so the
   100 ns Windows tick lifts ctAdd+ctSub to 200 ns. Arms never borrow each
   other's value. These numbers are a policy declaration, not a measurement.
2. **Control belongs to resolution**: `resolved = noise_floor < delta_min AND
   control |t| < 4.5`. A both-breach run below `delta_min` with a crossed
   control is INCONCLUSIVE (`control-crossing`). Fixture control C10 pins it,
   the `ignoreControl` mutation shows C10 flips without the term, and C11
   keeps the old C1 behaviour (clean control, sub-`delta_min` -> PASS).
3. **Calibration record and acceptance** (`scripts/tvla-arm-calibration.cjs`,
   `tvla-arm-calibration/v1`): runner, commit, time, timer granularity, control
   SE at `n_cal` 1200 (separate from `n_run` 20000) and
   `measurement_impl_sha256` over the harness, stats, resolved verdict, policy
   and gate files - any edit to those files makes an older record stale.
   `scripts/tvla-four-arm-acceptance.cjs` judges the #1050 bar: per arm, >= 5
   consecutive passing gate reports on >= 3 distinct commits, each row matching
   the declared `k` / `batch` / `delta_min` at the report's own timer
   granularity with `samples_per_group >= n_run`, plus a non-stale calibration
   for the current implementation. Reports without a commit (local runs) or in
   the old shape are shape failures (exit 4), not runs. Implementation landing
   is not the acceptance: #1050 was closed by PR #1112 on 2026-12-30, but
   closing it does not record ACCEPT; the script must still print ACCEPT for
   all four arms on the stated bar.
<!-- verifact: end -->

## 7. Acceptance criteria for the implementation PR

1. `SHAPE CHECK: OK` (arm, sample counts, pair counts) printed before any number.
2. C1-C9 each produce the verdict in the table, and the PR carries the run output.
3. Mutation tests: removing `delta_min` reddens C1; removing `resolved` reddens C4.
4. Negative controls that prove both-breach is not sufficient:
   `both breach + effect >= floor + noisy control -> FAIL` with
   `noisy_control=true`, and `both breach + effect < floor + noisy control ->
   INCONCLUSIVE (insufficient-resolution)`.
5. Verdict line contains all five numbers plus `reason_code` / `noisy_control`;
   missing input produces `NO CONCLUSION PRODUCED` and exit 4.
6. Exit 4 is distinct from 1 and 3 in the gate and in `nightly-phase2.yml`.
7. `first_pass` is present in the JSON report and false on attempt 2.
8. The old `|t| > 4.5` line is still printed, so the change can be read as a
   delta rather than a rewrite.
9. No change to `clonePool()` or the measurement loop; this is a verdict change.
10. `noise_floor` is a standard error of the mean (`z * se_control`), not a
    per-sample quantile, and the PR states the triplicate aggregation rule
    (maximum of the three runs).
