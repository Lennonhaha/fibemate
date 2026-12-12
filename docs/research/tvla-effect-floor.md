# Effect floor for timing TVLA: design note for #912

Design note for #912. Answers the four open questions in the issue with data
already in the tree, and adds the one distinction the issue does not yet make:
being above the measurement floor and being key dependent are different tests.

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
