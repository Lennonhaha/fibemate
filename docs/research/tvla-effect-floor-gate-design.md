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

Decision:

```text
if effect > threshold:
    if t > 4.5 and t_welch > 4.5:   FAIL          # a leak we can see
    else:                           INCONCLUSIVE  # visible, not yet significant
else:
    if resolved:                    PASS          # small, and we could have seen it
    else:                           INCONCLUSIVE  # we cannot resolve delta_min here
```

Truth table:

| effect vs threshold | t and t_welch | resolved | verdict |
| --- | --- | --- | --- |
| above | both > 4.5 | any | FAIL |
| above | one or both <= 4.5 | any | INCONCLUSIVE |
| below | any | yes | PASS |
| below | any | no | INCONCLUSIVE |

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
```

If any of `effect`, `noise_floor`, `delta_min`, `t`, `t_welch` is missing, the
gate exits non-zero with `NO CONCLUSION PRODUCED` and prints no verdict. This is
the shape rule applied to a measurement instead of a signature: a tool must not
answer while its own preconditions are unmet.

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

## 7. Acceptance criteria for the implementation PR

1. `SHAPE CHECK: OK` (arm, sample counts, pair counts) printed before any number.
2. C1-C5 each produce the verdict in the table, and the PR carries the run output.
3. Mutation tests: removing `delta_min` reddens C1; removing `resolved` reddens C4.
4. Verdict line contains all five numbers; missing input produces
   `NO CONCLUSION PRODUCED` and a non-zero exit.
5. The old `|t| > 4.5` line is still printed, so the change can be read as a
   delta rather than a rewrite.
6. No change to `clonePool()` or the measurement loop; this is a verdict change.
7. `noise_floor` is a standard error of the mean (`z * se_control`), not a
   per-sample quantile, and the PR states the triplicate aggregation rule
   (maximum of the three runs).
