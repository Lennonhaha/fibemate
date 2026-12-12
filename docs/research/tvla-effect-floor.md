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

- `3 x floor_p(n)` -> the gate must return `fail`. This is the control that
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

## 6. What this note does not do

- It does not change any threshold, and it does not close #912.
- It does not produce the harness-side delay injection; that is the next commit.
- The worked numbers are from an EM/amplitude dataset, not from the CI runner.
  The formula transfers because it is unit-agnostic; the constants do not, and
  must not be copied into the runner gate.
