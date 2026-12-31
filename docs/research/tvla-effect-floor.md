# Effect floor for timing TVLA: design note for #912

Design note for #912. Answers the four open questions in the issue with data
already in the tree, and adds the one distinction the issue does not yet make:
being above the measurement floor and being key dependent are different tests.

Follow-up: the gate design that builds on this note is
[tvla-effect-floor-gate-design.md](tvla-effect-floor-gate-design.md) (#951).

## 1. What the floor is for

`|t| > 4.5` is a scale-free test. On a shared runner the same commit produced
NTT `t = 78.99` in one run and `9.29` in another (run 48460468842), so the
threshold alone reports the runner as much as the code. The floor exists to
answer a different question: **is the difference larger than the noise the
measurement can resolve at this sample size?** It does not answer "is this a
leak", and §4 shows why that distinction has to be built into the verdict.

## 2. The formula, and why it is per-primitive

For two equal groups of n samples, the Welch standard error at a given sample
point is

    se_p(n) = sqrt(s2_control,p / n + s2_test,p / n)

and the smallest difference that reaches the threshold z is

    floor_p(n) = z * se_p(n)

`se` is a property of the measurement, not of the threshold: it belongs to the
primitive (`ctAdd` around 60-110 ns per operation with 1 ns quantisation, NTT
around 71-78 us), because the noise scales with how long the operation runs and
how it is batched. A single global floor in nanoseconds would therefore be
either meaningless for `ctAdd` or decorative for NTT. The floor is computed from
the control group's own variance on every run, which makes it self-calibrating;
a fixed constant cannot follow a runner that changed its neighbours.

## 3. Worked numbers from data already in the repository

From `welch-baseline-20261212.json` (ML-KEM-512 public artifact, n = 10,000 per
group, 28,600 sample points, 5 ns per sample). Amplitude units here, not
nanoseconds; the formula is unit-agnostic.

| quantity | value |
|---|---|
| peak sample | 1998 |
| mean difference at peak | -0.5182 |
| standard error at peak | 0.02894 |
| `t = delta / se` | -17.9055 (matches the recorded t exactly) |
| floor at z = 4.5, at the peak | 0.1302 |
| floor at z = 4.5, median over all points | 0.1473 |
| points whose own difference beats their own floor | 64 / 28,600 |

Floor against sample size, holding the median variance fixed (it scales as
`1/sqrt(n)`):

| n per group | floor (z = 4.5) |
|---:|---:|
| 500 | 0.6587 |
| 1,000 | 0.4658 |
| 2,000 | 0.3294 |
| 5,000 | 0.2083 |
| 10,000 | 0.1473 |
| 20,000 | 0.1042 |
| 50,000 | 0.0659 |

Two consequences. First, the peak at sample 1998 is **4.0x its own floor**, so
it is not noise in the measurement sense and no floor at a sane z would have
suppressed it. Second, the floor is cheap to move: quadrupling n halves it,
which means a floor set from a single run's noise is a statement about that
run's n as much as about the hardware.

## 4. The part #912 does not say, and the data does

The peak above is 4x its floor, and the first-order CPA over 4,896 models finds
nothing: at n = 10,000 the maximum |r| is 0.0594 against a six-permutation null
maximum of 0.0599, and every coordinate that looked interesting at n = 2,000
collapses to <= 0.04 or flips sign (C9, §2.1).

So a difference can be **above the measurement floor and still not key
dependent**. A two-tier verdict (`pass` / `fail` above the floor) would fail this
artifact on every run. The floor answers "can we resolve it"; key dependence is a
separate test. That argues for three tiers rather than two:

| condition | verdict |
|---|---|
| `abs(t) <= z` | pass |
| `abs(t) > z`, CI of delta below the floor | inconclusive (below effect floor) |
| `abs(t) > z`, CI above the floor, no model family beats its own null | **inconclusive (no key-dependent model)**, and the run is recorded as a fixture |
| `abs(t) > z`, CI above the floor, a model family beats its null | fail |

The third row is new and it is the one the 0.13 result pays for. Without it the
gate has to choose between calling a known artifact a leak and raising the floor
until real leaks hide under it.

## 5. The four open questions in #912

**Floor from a power argument, or from a positive-control fixture?** Both, in
different roles. The power argument (`floor_p(n) = z * se_p(n)`) sets the number,
because it is the only thing that knows about n and the control variance. The
fixture verifies the implementation, because a formula that is never exercised
against a known answer is a hypothesis. Neither is sufficient: a fixture alone
cannot produce a floor for an untested primitive, and a formula alone cannot show
that the gate reads it correctly.

**What is the positive control?** Not another codebase. Inject a known delay into
the timing harness itself, in nanoseconds, and run the gate against it at two
magnitudes:

- `3 x floor_p(n)` -> the gate must return `fail`. This is the control that issue
  #912 asks for: known to be above the floor, and it must still fail.
- `0.5 x floor_p(n)` -> the gate must return `inconclusive (below effect floor)`.

The pair matters more than either half. A gate that fails the first but also
fails the second is not measuring the floor, it is measuring the threshold.
`fibemate-tools/jit-sc` is the same idea in a different runtime and it already
showed the cost of a fixture that was not balanced: it was rejected by the
engine, correctly.

**Bootstrap or normal approximation?** Bootstrap, BCa, over traces, with the
interval reported rather than the point. The residual at the peak has a comb
shape and a handful of outliers (recorded in
`finding-the-truth-in-a-750mb-dataset.md`), and the per-run medians that #912
proposes to use are few — a t-interval over five or six run medians will be
wrong in the direction that matters (too narrow). A normal interval computed from
`se_p` is fine for a single run at large n and is what §3 uses, but it is not
what should decide the verdict when the runs, not the traces, are the unit of
replication.

**Interaction with #909.** One estimator per gate, asserted, not assumed. If the
gate's statistic is `t_welch` on untrimmed samples, the floor must be built from
the same samples and the same `se`. Trimming changes the variance and therefore
the floor; pairing a trimmed t with an untrimmed floor moves both sides of the
comparison silently. The gate should carry an identifier for the estimator and
refuse to combine a floor computed under a different one.

## 6. What this note does not do (as of the first commit)

- It does not change any threshold, and it does not close #912.
- The worked numbers are from an EM/amplitude dataset, not from the CI runner.
  The formula transfers because it is unit-agnostic; the constants do not, and
  must not be copied into the runner gate.

Sections 7 to 10 were added with the fixture. The delay injection that this
section said was "the next commit" now exists and is described there.

## 7. Finding: a floor derived from the same run makes the middle tier unreachable

This is the part worth more than the fixture.

If the floor is computed from the same sample as the verdict,

    floor = z * se        and        t = delta / se

so

    |t| > z   <=>   delta > z * se   <=>   delta > floor

The second tier ("significant, but the interval sits below the floor") is then
empty: no sample can satisfy both conditions at once. A gate written that way
looks correct, passes review, and has a branch that can never execute - the same
pathology as #903 (a ruler whose required sample count can never be reached) and
as #904 (a retry that can never fire).

Two ways out, and only one of them is honest:

1. Lower `z` for the magnitude test than for the significance test. This creates
   the tier arithmetically but has no physical meaning: the two constants would
   have to be tuned against each other.
2. **Separate the sample sizes.** Calibrate the floor from a campaign at `n_cal`,
   then judge at `n_run > n_cal`. The run resolves differences finer than the
   floor it is compared against (`se_run = se_cal * sqrt(n_cal / n_run)`), so
   "statistically detectable, physically below the floor" becomes a real,
   reachable state.

The fixture implements option 2 with `n_cal = 400` and `n_run = 4000`, a factor
of 10 in variance or about 3.2 in standard error. The consequence for #912 is
that the floor is **pinned per primitive per campaign**, not recomputed inside
the run that it judges; a gate that recomputes it from the run it is judging has
the middle tier permanently switched off.

## 8. `delta_min`: the floor needs a physical lower bound

`z * se_cal` is a statement about the measurement, and a quiet host can make it
absurdly small. If the calibration run is quiet enough, `0.5 x floor` falls below
the clock's own resolution, the injection cannot be delivered, and the middle tier
becomes untestable in a way that looks like a shape failure.

So the floor is

    F_p = max(z * se_cal, delta_min)
    delta_min = max(delta_min_declared, 2 * timer_granularity)

with `delta_min_declared` defaulting to 25 ns and `timer_granularity` **measured**
at startup rather than assumed. The quantum is estimated as the GCD of deltas
from loops of varying small lengths, not as the smallest positive delta between
two consecutive `hrtime` reads: once the real tick is finer than the cost of the
two calls, that minimum reports the overhead (a Linux runner answers 60 ns) and
inflates the floor until the soft arm cannot be measured at all. On the Windows
development host the clock steps in 100 ns, so `delta_min` becomes 200 ns and the
fixture reports the soft arm as `floor-below-resolvable` instead of pretending to
measure a 100 ns difference. That is a conclusion about the host, printed as
such, not a failure.

## 9. The fixture, and why its two halves are graded differently

`scripts/tvla-effect-floor-fixture.cjs` measures three arms as matched pairs,
reusing `scripts/lib/tvla-stats.cjs` for `timeNS`, `pairedT` and `quantile` so the
fixture and the gate cannot disagree about what `t` means. The injection is gated
on a bit, so the measurement is genuinely key dependent and the third verdict is
earned rather than asserted. Because the bits alternate, `diff_i` is in
`{0, inj}`: the series is **bimodal**, its mean is `inj/2`, and its standard
deviation is about `inj/2`, not the jitter. Every tolerance uses the measured sd
of those differences; a tolerance derived from a calm-run standard error is
smaller by more than an order of magnitude and would reject correct runs.

The two halves are graded differently on purpose:

- **Verdict and shape logic** (`--self-test`) is deterministic and keeps real
exit codes (0 as expected, 1 verdict mismatch, 2 shape failure). Its cases include
the negative control that matters: "above the floor, significant, no coherent
model" must return `inconclusive`, not `fail`.
- **Measurement arms** depend on the runner. They exit 0, write a JSON artifact,
  and emit `::warning::` annotations. Nothing is silenced with
  `continue-on-error`; the job simply is not in the required set, so a bad run is
  visible without blocking an unrelated pull request.

Splitting them this way is the point. Making the measurement exit non-zero buys
nothing except a red X that reviewers learn to ignore; making the logic exit zero
would be a gate that cannot fail. Only the deterministic half is allowed to
enforce.

One finding from building it: **open-loop injection under-delivers by roughly an
order of magnitude.** The per-iteration cost measured on a 20,000-iteration block
(17-29 ns) is the interpreted cost; the same loop in a warmed, optimized closure
runs at about 1.3 ns per iteration. A calibration computed from the first number
produced 42 ns of measured difference for a nominal 600 ns. The fixture therefore
calibrates closed-loop: guess, measure the delivered mean, correct, repeat up to
six times. This is also the cheapest possible demonstration of the rule that a
constant which describes a JIT is not a constant.

## 10. Why this runs as an observation, and what would promote it

A new gate that is required before its own false-positive rate is known is how
a project ends up with a permanent red check nobody reads. So:

- `.github/workflows/tvla-effect-floor.yml` runs on `pull_request` and
  `workflow_dispatch`, keeps the report for 90 days, and is **not** in the
  required checks.
- Promotion to required should be argued from the artifact, not from the design:
  a few weeks of reports with the null arm passing, the hard arm failing, and the
  soft arm either qualifying or explicitly reporting `floor-below-resolvable` on
  every runner class in use.
- If the null arm crosses `z` on a shared runner, that is information about the
  runner, not a reason to widen the floor. The floor is calibrated, so the report
  will already say which side of `delta_min` it landed on.

Still not claimed: that the floor detects real leaks in this repository's
primitives. The fixture proves the gate can be driven to all three verdicts by an
injected delay. It does not prove that any primitive actually leaks, and the
fourth column of §4 remains the only honest answer for the artifact measured so
far.

### First measured run on a GitHub runner

Run `49007479255`, ubuntu-latest, n_cal = 400, n_run = 4000, floor 238.5 ns from
the calibration standard error (not clamped):

| arm | target | delivered | t | CI low | model r | verdict |
|---|---:|---:|---:|---:|---:|---|
| null | 0 | 4.7 | 0.29 | 0 | 0.011 | pass |
| soft | 119.2 | 126.0 | 25.16 | 117.5 | 0.396 | inconclusive (below effect floor) |
| hard | 715.4 | 762.9 | 16.62 | 696.5 | 0.262 | fail |

The soft arm is the one that matters: it is 25 standard errors from zero and
still lands below the floor, which is precisely the state the two-tier model
cannot express. Note that its `model_r` (0.396) is above the null (0.071) and
irrelevant - the floor test runs first, and "correlated with a model" is not a
reason to call a difference physically meaningful.

## 11. Case history: one ruler, five findings (#912 to #943)

The floor in §2 answers one question: is this difference larger than this ruler
can resolve. Getting to a night where that answer was usable took five separate
corrections, and every one of them was found by a measurement that contradicted
the explanation before it. They are recorded in order because the sequence is
the argument: at each step the number was real and the interpretation was wrong.

### 11.1 issue #912 - a floor computed inside the judged run makes the middle tier empty

If `floor = z * se` and `t = delta / se` come from the same samples, then
`t > z` and `delta > floor` are the same statement, so "significant but below the
floor" is a branch that can never execute - the same pathology as a gate whose
failure path is never reached. The fix is that the floor comes from a separate
calibration run with `n_cal < n_run`, is computed per primitive, and is frozen
for the campaign instead of being recomputed inside the run it judges. The
fixture in §9 exists to prove the three tiers are reachable; see §10 for the
first measured run.

### 11.2 issue #937 - the first explanation was withdrawn

The initial diagnosis was that the control and test groups were not sampled in
the same window. Three measurements killed it:

- `sampleInterleaved` rotates all six orders, so every group occupies every
  position two times out of six.
- A fixed-phase probe injected inside the timed region produced no false leak:
  signal 1.66 / control 0.19, and in the mirrored variant 0.08 / 1.22.
- Two `paired=true` nightlies still reported NTT 27.22 and 16.51. Pairing does
  not remove it.

Serial correlation is real (lag-1 0.26 to 0.40), but an AR(1) model with
rho = 0.4 gives a median t of 1.19 over 500 simulations and `P(t > 4.5) = 0.4%`.
It cannot turn into 16 to 27.

### 11.3 issue #938 - the arm was measuring a working set

A probe measured three arms in one interleaved pass: A1 (one fixed polynomial,
1 KB), A20 (20 fixed, 20 KB) and B20 (20 random, 20 KB).

| run | A1 - B20 (footprint + values) | A20 - B20 (values only) |
|---|---:|---:|
| 49061888194 | t=5.18, +204.3 ns | t=0.50, +13.4 ns |
| 49061990765 | t=18.45, -436.1 ns | t=0.06, +1.0 ns |
| 49062033708 | t=5.67, -162.9 ns | t=0.32, +6.6 ns |

Aligned to the same 20 polynomials, the t falls to 0.06 to 0.50 and the mean to
within ±13 ns. Unaligned, the mean changes sign between runs and the standard
deviation is 5556 ns against 3811 ns. The arm was measuring which 20 KB pool was
reloaded, not which values were used.

### 11.4 issue #939 - aligning the working sets was necessary and not sufficient

Both arms now cycle 20 polynomials, so the working sets match. NTT stayed red:
4.47, 49.39 and 6.83 across three dispatches. Within a single run the per-run
median differences were +157/+10/+12/+87/+35.5 ns (at most 0.25%) in one
campaign and +55/+198/+312/+1198/+1232 ns (about 2%) in another. An effect whose
magnitude changes by an order of magnitude between runs, and whose sign changes,
is not a location shift.

### 11.5 issue #940 - a control that shares state with the signal is not a control

A' read the same arrays as A, so every address-dependent effect cancelled by
construction: the control was blind to placement and reported 0.62 while the
signal reported 27 to 49. Once the control got its own copy - same values,
different addresses - it read 1.16 and 1.27, meaning that on this runner the
same values at different addresses cost nothing measurable. NTT fell to 1.06 and
0.40.

That fall is not credited to #940. The signal arm (A against B) did not change;
what changed is that the control can now see what it was blind to. Before that
commit, "control 0.62" was not evidence of anything.

### 11.6 issue #941 - the predicted estimator split did not reproduce

The hypothesis was that a red NTT driven by an estimator artefact would show a
wide split between paired and trimmed-Welch. A single-process runner check
gave A1 - B20 at t=13.57 (+247.9 ns), A20 - B20 at t=1.50 (-19.4 ns), trimmed
Welch 0.72 and untrimmed 0.95. The two estimators agreed and the footprint
effect reproduced. The split was recorded as not reproduced rather than dropped.

### 11.7 issue #942 - the ruler could not resolve the object

`modMul` control crossed at 4.75 and 26.97 on identical inputs while the signal
read 3.13 and 22.46. A single Barrett reduction is about 100 ns; after trimming
0.5% of each tail, the control was judging differences it could not resolve.
Each timed sample is now a batch of 200 reductions, about 10 us. The batch size
was chosen after measuring: 100 calls cost 5.2 us, because inside a tight loop a
reduction costs about 52 ns rather than the ~100 ns a single-call measurement
shows.

Interleaved nightly, run `49074047856`, the first full pass since #910:

| test | median t | welch | max | control |
|---|---:|---:|---:|---:|
| NTT | 0.07 | 0.39 | 0.39 | 0.21 |
| modMul (Barrett) | 0.53 | 0.31 | 2.88 | 2.14 |
| ctAdd+ctSub | 2.68 | 0.15 | 4.09 | 2.76 |
| invNTT | 0.63 | 0.95 | 1.72 | 2.07 |

### 11.8 issue #943 - the part left undone, on purpose

The paired variant of the same commit reported `modMul` at t=0.51 with a control
of 7.30: the control was larger than the signal it guards, on identical values.
Each pool is 100 separate two-element arrays and `clonePool()` allocates a second
set, so at a 10 us sample the two copies of the same values sit in different
heap regions and cost measurably different amounts of time. A flat `Int32Array`
per pool would remove most of that variance.

It is not done, because it would be the third change to the measurement object
in this series and nothing red is driving it. An opt-in protocol that refuses to
judge, for a reason it can name, is the behaviour that was designed. The
acceptance criteria are written down in the issue for whoever promotes the
paired variant to a schedule.

### 11.9 The two reds that were not the thing under test

- issue #933: the deploy test picks a random port in `[30000, 49999)`, which
  overlaps the Linux ephemeral range. When the bind fails, `git ls-remote`
  reports "Could not connect ... after 0 ms", which reads exactly like the
  hardened behaviour the case is meant to verify. A test that fails in the shape
  of success.
- issue #934: the action-pin checker fetches 177 pins with no retries. One
  transport blip marks all of them unverifiable and exits 2. That is not a pin
  problem, and no pin had gone away.

### 11.10 What survived

1. A control that shares state with the signal is not a control. The number it
   reports is a property of the shared state, not of the hypothesis.
2. "Significant", "above the floor" and "key-dependent" are three separate
   claims. The first two are cheap; the third needs a model that predicts the
   effect, and #912's third tier exists to keep them apart.
3. An effect that moves by an order of magnitude between runs and changes sign
   is not a location shift. Look at the per-run medians before the median of t.
4. A gate that refuses to judge, for a named reason, is working. INCONCLUSIVE
   with a cause is information; PASS without one is not evidence.
5. Fixing the object is not fixing the threshold. Every change in this series
   touched what was measured - working-set alignment, control-pool independence,
   sample scale - and neither 4.5 nor `classifyRuns` ever moved.

## 12. Four arms, four declarations: #1050 (2026-12-30)

<!-- verifact: begin disposition=narrative why="#1050 研究记录：实测地板来自 hosted runner 一次运行 run 50621812903（commit 3a09883，20000 样本/组 × 5 次），原始 JSON 仅在 GitHub Actions artifact、未随仓留存，无法独立复核；delta_min 等数字是 scripts/lib/tvla-arm-policy.cjs 的策略声明（不是测量结果）；NTT 字样曾被 verifact 误绑到 tools/cars-scorecard.json 的 ntt_accelerator wns" -->
The live gate judged all four fml-dsa arms against one global `delta_min` of
25 ns. Issue #1050 measured what that means on a hosted runner (run 50621812903,
commit 3a09883, 20000 samples/group, 5 runs):

- NTT floor 314.14 ns, invNTT 1307.98 ns, modMul (Barrett) 365.82 ns - each
  above 25 ns, so `noise_floor < delta_min` was false and the arm could only
  answer INCONCLUSIVE.
- ctAdd+ctSub floor 5.57 ns < 25 ns, but its control group crossed 4.5
  (11.7444): the run that claimed resolution was one whose own control said the
  host was not quiet.

The fix keeps the 4.5 threshold, the FAIL floor `max(noise_floor, delta_min)`
and the PASS / FAIL / INCONCLUSIVE labels untouched. It changes three things:

1. **Per-arm declaration** (`scripts/lib/tvla-arm-policy.cjs`,
   `tvla-arm-policy/v1`): ctAdd+ctSub 25 ns (route: stabilise control first,
   batch as fallback), NTT 1000 ns and invNTT 2000 ns (a natural microsecond
   effect; one NTT call is 71-78 us), modMul (Barrett) 5000 ns = 200-call batch
   x 25 ns per op. `single_op_equivalent_ns` (25 ns) is printed next to the
   batched value so the batch cannot hide the per-op claim; an arm never
   borrows another arm's `delta_min`. The effective value is
   `max(delta_min_declared, 2 * timer_granularity)` with the granularity
   measured at startup, so the Windows host (100 ns tick) lifts ctAdd+ctSub to
   200 ns while the declared values of the other arms already exceed it.
2. **Control belongs to resolution**: `resolved = noise_floor < delta_min AND
   control |t| < 4.5`. A both-breach run below `delta_min` with a crossed
   control is INCONCLUSIVE (control-crossing); fixture control C10 pins it and
   the new `ignoreControl` mutation shows C10 would flip to PASS if the term
   were deleted. The old C1 behaviour (both breach, sub-delta_min, clean
   control -> PASS) is unchanged (C11).
3. **Calibration record and acceptance**: `scripts/tvla-arm-calibration.cjs`
   writes `tvla-arm-calibration/v1` per run - runner, commit, time, timer
   granularity, control SE at `n_cal` (1200; `n_run` 20000 stays separate) and
   `measurement_impl_sha256` (`armPolicy.implFingerprint`, covering the harness,
   stats, resolved verdict, policy and gate). Any edit to those files makes an
   older record stale. `scripts/tvla-four-arm-acceptance.cjs` is the only judge
   of the #1050 bar: per arm, >= 5 consecutive passing gate reports across >= 3
   distinct commits, each row showing the declared k / batch / delta_min at the
   report's own timer granularity with samples_per_group >= n_run, plus a
   non-stale calibration for the current implementation. Local reports
   (commit=null) and old-shape reports are shape failures (exit 4), not runs.

The implementation landing is not the acceptance: issue #1050 was closed by
PR #1112 on 2026-12-30, but closing it does not record ACCEPT. The nightly
still has to accumulate five consecutive resolved runs on three commits with a
matching hosted calibration until `tvla-four-arm-acceptance.cjs` says ACCEPT
for all four arms; no ACCEPT output is stored in this tree.
<!-- verifact: end -->

Status summary of #1050, #961 and #960:
[`docs/research/r1-software-measurement-floor.md`](r1-software-measurement-floor.md).
