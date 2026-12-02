# T12 - Falcon secret-key decode, timing experiment (first full run)

Status: **PASS - no detectable single-coefficient effect at this resolution.**
Run date: 2026-11-30. Harness: `scripts/falcon-decode-tvla.cjs`.
Plan: `docs/research/falcon-keydecode-experiment-plan.md` (T12, R14).

This report records one full protocol run and three method changes that were made
because the run itself exposed them. The changes are listed with their evidence,
and the numbers before and after are both kept.

## 1. Coordinates

| item | value |
|---|---|
| object | `node_modules/@noble/post-quantum/falcon.js` (third-party, not FIBEMATE code) |
| package | `@noble/post-quantum` 0.7.1, MIT |
| falcon.js sha256 | `0db64ec731a1bd98215b7d43bf8ce74101202354752904b2e7a703cf9276368e` (132,669 B) |
| utils.js sha256 | `01e9046ea3e45fe7569d3ae2881515d0a9446882d602255ab7627915aa0fd2af` (22,313 B) |
| runtime | node v22.22.3 / win32 / x64 |
| repo | fibemate `main` @ `a592b7a` (harness not committed at run time) |
| sk size | 1281 B = 1 header + 384 (f, 6 bits) + 384 (g) + 512 (F, 8 bits) |
| coefficients | 1536 = f 512 + g 512 + F 512 |

## 2. Protocol

- Positions: all 1536 coefficients. Two contrasts each: K1 `v <-> -v`, K2 `min+1 <-> 0`.
  m = 3072 tests.
- Pairs: R = 2000 per position; order inside each pair randomised.
- Runs: 3 independent repetitions, seeds `20261130 + 7919*run`.
- Statistic: per-position one-sample t on the paired difference, p from Student t
  with df = 1999.
- Multiplicity: BH-FDR q = 0.05 across 3072 tests per run; a position is only a
  finding if it also clears the Bonferroni floor **6.009** (`tQuantile(p45/3072, 1999)`,
  p45 = 6.794e-6) and reproduces in >= 2/3 runs.
- Secondary: whole-key A/B/A' on a single hot buffer, N = 500,000 per group per run,
  1% and 5% symmetric trim both computed, lower `control_max` wins.
- Paired differences are **not** trimmed in this protocol (`--trim-pairs=0`). §7.1
  records the trimmed variant that was tried and why it cannot carry a verdict.

## 3. D step (sample-size decision)

| measurement | sigma | mean | p50 | p90 | p99 | max |
|---|---|---|---|---|---|---|
| sigma_ship (shipping path, n=50,000) | **16.45 us** | 23.58 us | 18.3 | 31.8 | 65.1 | 2322.4 |
| sigma_pre (preallocated ring, diagnostic only) | 8.41 us | 19.80 us | 15.7 | 28.1 | 32.7 | 842.9 |

sigma_ship > 6 us -> N = 500,000 per group per run. The earlier D-step repeats
measured 8.74 / 9.91 / 11.22 / 12.03 / 16.45 us: the machine's GC tail moves this
number by a factor of two between runs, which is why the rule keys off the tail and
not the mean.

sigma_pre being *lower* than sigma_ship (8.41 vs 16.45) says allocation is part of
the tail. It is not part of any verdict.

## 4. Primary result (per-coefficient, paired)

| run | duration | median \|t\| | max \|t\| | FDR-significant | min q | beyond 6.009 |
|---|---|---|---|---|---|
| 1 | 301.3 s | 0.77 | 3.53 | 0 | 1.287 | 0 |
| 2 | 322.1 s | 0.73 | 3.36 | 0 | 2.445 | 0 |
| 3 | 282.0 s | 0.78 | 2.89 | 0 | 11.859 | 0 |

Aggregate: **0 reproducible hits, 0 candidates, 0 tests beyond the Bonferroni floor.**
Largest single statistic: `f[57]`, contrast `1 vs -1`, |t| = 3.53, dmean = -1129 ns,
p = 4.19e-4 - below both the FDR cut and the 6.009 floor, and not reproduced as a hit
in the majority rule.

## 5. Secondary result (whole key)

| run | t | control (A vs A') | dmean |
|---|---|---|---|
| 1 | 2.54 | 0.47 | 40.3 ns |
| 2 | 3.84 | 0.16 | 54.3 ns |
| 3 | 6.44 | 0.81 | 53.3 ns |

`breaches = 1/3` (the rule needs 2/3), `control_max = 0.81`, chosen trim 1% -> **pass**.

Note the consistent ~50 ns offset. It is below the fail rule and its size is the size
of the prelude's cache-line dirtying (the B group's 1281-byte buffer is rewritten
before every timed call). Recorded as a residual, not as a finding.

## 6. Controls (planted leaks)

Planted leak: a coefficient equal to `min + 1` costs AMP extra loop iterations
(l1-10: 20,000; l1-1: 2,000), inserted after the P3 sentinel check.
Contrast used: K2 (`min+1` vs `0`). Floor: 6.009. 32 positions sampled.

| control | median \|t\| | max \|t\| | min \|t\| | caught |
|---|---|---|---|---|
| l1-10 (20,000 iterations) | 39.83 | **72.71** | 17.67 | **yes** |
| l1-1 (2,000 iterations) | 3.86 | 9.06 | 0.30 | yes (marginal) |
| flat (P3 removed) | 0.65 | 1.79 | 0.08 | no (correct) |

l1-10 was caught at every one of the 32 positions (min |t| = 17.67), so the detector
is not marginal on a real planted leak of that size. l1-1 at 2,000 iterations is
caught at 9.06 on the loudest position and missed at the quietest (0.30): that is the
sensitivity floor, and it is recorded as such.

## 7. What the null does and does not say

**Resolution.** The paired difference has sd = 16.2-25.7 us (a 20 us operation: this is
scheduler and GC jitter, not signal). With R = 2000 and the 6.009 floor,
`delta_min = 6.009 * sd / sqrt(R)` = **2.2-3.4 us per coefficient**.

So the correct sentence is:

> In 500k-sample, 3-run conditions on node v22.22.3/win32, over the legal key
> distribution, no single-coefficient timing effect of **2.5 us or larger** was
> detected in the Falcon-512 secret-key decode path.

An earlier estimate of 0.08 us was wrong: it divided sigma_ship by sqrt(N) as if the
test were unpaired. The paired test resolves at `6.009 * sd_diff / sqrt(R)`, and
sd_diff is a per-pair quantity that does not shrink with N.

**Sharpening attempt (tried, rejected).** Symmetric trimming of the paired
differences at one position does what it promises to the variance: raw sd 18.5 us ->
0.5% trim 8.1 us -> 1% 5.1 us -> 5% 1.6 us, i.e. `delta_min` 2.48 -> 1.09 -> 0.69 ->
**0.23 us**. A full 5%-trimmed run was then executed (`tmp/t12-full3.json`) and it does
not survive contact with its own null. See §7.1. The 2.5 us figure above stands as the
result; 0.23 us was a variance statement, not an attainable test resolution.

**What this does not cover.**

- Legal keys never take the sentinel branch (observed f in [-12,11], g in [-11,11],
  F in [-83,92]; sentinels -32 and -128). The null says "the branch does not fire on
  legal inputs", not "the comparison instruction has constant microarchitectural cost".
- JS/JIT only. Nothing here transfers to the native or Cortex-M4 implementations that
  T3 references.
- Single-coefficient effects. An aggregate effect spread over many coefficients at
  sub-resolution amplitude would be invisible to both contrasts; the A/B secondary is
  the only (weak) instrument for that, and it is itself limited by the ~50 ns
  residual.
- Fault and active attacks, and the `getPublicKey` entry point, are out of scope.

## 7.1 Pair trimming: tried, rejected (the run that says no)

5% per-tail trim of the paired differences, R = 2000, df = 1799, Bonferroni floor
recomputed as 6.012 (vs 6.009 at df = 1999), full protocol, 3 runs:

| run | duration | median \|t\| | max \|t\| | FDR-significant | beyond 6.012 |
|---|---|---|---|---|---|
| 1 | 249.9 s | 1.16 | 5.46 | **266** | 0 |
| 2 | 285.9 s | 1.16 | 5.42 | **232** | 0 |
| 3 | 244.1 s | 1.12 | 5.40 | **262** | 0 |

Three independent problems, any one of which is disqualifying:

1. **BH cannot produce that many discoveries under the null.** 232-266 rejections
   against m = 3072 tests at q = 0.05 exceeds `m*q = 154`, the count that holds for
   *any* valid p-value under the null. The p-values are not uniform, so the trimmed t
   is not t-distributed at df = 1799.

2. **Measured null says the tail is thousands of times heavier than claimed.**
   Sign-flipping each position's own diffs (valid under symmetry, no distributional
   assumption, K = 400) gives:

   | position | observed \|t\| | null p50 | null p95 | null max (400 flips) | permutation p |
   |---|---|---|---|---|---|
   | f[57] | 0.86 | 1.14 | 3.53 | 5.55 | 0.613 |
   | F[107] | 0.25 | 1.21 | 3.74 | 6.77 | 0.900 |
   | F[3] | 3.10 | 0.95 | 2.97 | 4.68 | 0.040 |

   6.01 is reached roughly once in 400 flips; t(df=1799) calls it 2.2e-9. The
   threshold is not wrong by a little, it is wrong by nine orders of magnitude.

3. **The secondary flipped to FAIL on nothing.** With trimming on, the whole-key
   contrast crossed 4.5 in 2 of 3 runs (`median |t| 4.53`) and the harness printed
   `FAIL - leak detected`. The same contrast without trimming is 2.54 / 3.84 / 6.44
   with control_max 0.81. The "leak" is the trimmed statistic's inflated t.

Conclusion: symmetric trimming removes real variance but also removes the shape the
p-value depends on. `--trim-pairs` now defaults to 0, and any run with it above 0 is
reported as `EXPLORATORY ... suppressed: <verdict>` with exit 3, so a trimmed number
cannot be mistaken for a result in either direction.

What would actually sharpen it, in order of cost:

- **Sign-flip calibration at scale**: same statistic, null estimated per position
  instead of assumed. Needs ~10^4-10^5 flips per position to reach the multiplicity
  the protocol asks for - minutes to hours per run, but the only route that keeps the
  0.2 us class of resolution.
- **More pairs, no trimming**: resolution scales as 1/sqrt(R). 0.5 us would need
  R ~ 50000, roughly 6 hours for the primary across 3 runs.
- **Cycle counts on real hardware**: not available in V8 (no rdtsc, JIT tiering makes
  counts meaningless), and this machine is Windows. Would require a native harness.

## 8. Three method changes this run forced

All three were found by looking at numbers that were too large or too clean to be
true, and all three are recorded here because each one, left alone, would have
produced a confident wrong sentence.

1. **Secondary A/B measured cache locality, not key content.** The B group decoded
   straight out of a 512-key pool (656 KB of cold buffers) against one hot buffer.
   Control: decoding 512 *copies of the same bytes* was just as loud as 512 different
   keys -
   `A~distinct t = 17.61 / 8.31 / 10.33` vs `A~copies t = 6.60 / 8.21 / 7.55`, dmean
   -0.62/-0.26/-0.31 us vs -0.23/-0.25/-0.21 us (N = 100k).
   Fix: both groups decode from a single hot buffer of the same size; only its
   contents change, refreshed by a prelude outside the timer. Secondary went from
   median |t| 41.17 to 3.84.

2. **The planted leak could not be seen by the contrast used to test it.** The leak
   was keyed to coefficient parity, and K1 (`v <-> -v`) preserves parity, so the
   control did identical work on both sides by construction. It was also sized at
   "10 adds per odd coefficient", roughly 10^2 ns against a 10^3 ns-per-pair noise
   floor. Re-keyed to `min+1` and rescaled, l1-10 now measures 72.7 max |t|; the same
   control measured 0.83 median before.
   Related rule: a control that cannot fire is not a passing control.

3. **The shared sampler silently zero-filled a fourth group.** `sampleInterleaved`'s
   six-order rotation covers exactly three groups; a 4th key was never sampled and
   stayed all zeros. That read as `t ~= 900` and was only caught because 900 is not a
   plausible timing statistic for a 20 us operation. Fixed with an explicit throw
   (PR #794).

## 9. Reproduce

```bash
node scripts/falcon-decode-tvla.cjs --mode=full --pairs=2000 --samples=500000 \
     --runs=3 --pool=512 --json-out=tmp/t12-full2.json
```

Exit codes: 0 PASS, 1 leak, 2 usage, 3 inconclusive, 5 harness invalid.
The instrumented copies are generated per machine by `tmp/make-falcon-instr.cjs`
(never committed, never loaded by production code); the harness refuses to report if
the pinned sha256 of `falcon.js` or `utils.js` does not match §1.
