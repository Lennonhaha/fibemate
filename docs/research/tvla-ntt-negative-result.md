# T12 addendum - the NTT TVLA case cannot separate secrets from footprint on shared runners

Status: **NEGATIVE RESULT - no evidence of value dependence; the case as written
does not measure what it claims to measure.**
Draft: 2026-12-01. Author: FIBEMATE. Supersedes nothing; this is an addendum to T12.

Scope and limits: claim C3 in `docs/research/sca-claims.md`.

## 0. Scope and naming

This addendum is filed under the T12 workstream because it answers the same
question T12 asked - can we tell a real timing effect from an artefact of the
method - but the object measured here is **not** Falcon.

| item | value |
|---|---|
| harness | `packages/fml-dsa/test/tvla-timing.test.js` (ML-DSA, FIPS 204) |
| transform | `packages/fml-dsa/src/core/ntt.js` |
| gate | `scripts/tvla-live-gate.cjs`, wired into `.github/workflows/nightly-phase2.yml` |
| probe | `scripts/tvla-probe.cjs` (measurement only, never fails) |
| threshold | 4.5, unchanged throughout |
| protocol | paired sampling (`TVLA_PROTOCOL=paired`), 3 runs x 5000 pairs |

This file sits in `docs/research/` next to the T12 reports, and its subject is the
ML-DSA NTT harness under `packages/fml-dsa/`. No Falcon code was measured for
this result. The shelf is shared; the object is not. Recorded here so a later
reader does not conclude that Falcon's NTT was measured.

## 1. Summary

The nightly TVLA gate has reported `NTT` at `median |t|` between 3.64 and 33.96
across five runs of the same code family and the same protocol, failing in four
of the five. The question was whether that is a timing leak in `ntt.js` or an
artefact.

Two measurements answer it:

1. **Five runs of the same case span 3.64 to 33.96.** A metric that moves by 9x on
   the same code cannot, by itself, be evidence of a property of that code.
2. **A probe arm that changes only the coefficients, holding the working set
   fixed, reads 0.26 to 1.53 - below its own control in all three runs.** The arm
   that changes only the working set reads 2.25 to 7.50.

Conclusion: on shared runners, the current `NTT` case cannot separate
value-dependence from working-set asymmetry. There is **no evidence** of value
dependence in the forward NTT. That is not the same as evidence of absence, and
this document does not claim the latter.

## 2. What the gate measures, and how it decides

- Case T1 (`NTT`): group A transforms **one fixed polynomial**, group B transforms
  **20 rotating random polynomials**. This is textbook TVLA shape and it changes
  two things at once: the coefficients (secret vs random) and the working set
  (1 KB hot vs ~20 KB rotating).
- Statistic: paired differences, one-sample t on the differences; the gate fails
  when `median |t| > 4.5` in the majority of runs; a control group above 4.5 makes
  the verdict INCONCLUSIVE rather than FAIL.
- Because paired sampling removes drift but not working-set asymmetry, the case
  remains sensitive to footprint. That is the gap this addendum documents.

## 3. Evidence 1 - five runs, same protocol, same case

All five runs are `TVLA_PROTOCOL=paired`, 3 runs x 5000 pairs, node v22.23.5 on
GitHub-hosted Linux. Control is the A vs A' group.

| # | run | commit | NTT median \|t\| | NTT max | control | gate verdict |
|---|---|---|---|---|---|---|
| 1 | 46640058144 | `44cd0e9` | 3.64 | 27.43 | 1.32 | NTT OK; run INCONCLUSIVE (modMul, ctAdd) |
| 2 | 46661226835 | `dcab0fc` | **33.96** | 34.80 | 2.62 | FAIL |
| 3 | 46662946332 | `f0e30e2` | 5.03 | 5.86 | 0.92 | FAIL |
| 4 | 46666794584 | `f0e30e2` | 5.62 | 6.36 | 1.57 | FAIL |
| 5 | 46666831874 | `f0e30e2` | 7.80 | 14.00 | 1.25 | FAIL |

Read the column, not the middle value: **3.64 / 33.96 / 5.03 / 5.62 / 7.80**.
Runs 3, 4 and 5 are the same commit `f0e30e2` on the same runner class and still
span 5.03 to 7.80; run 1 and run 2 differ by 9x on code that differs only by the
removal of a dead binding.

Within-run spread is also large: run 1 reports `max = 27.43` against a median of
3.64. **Single-run max is not evidence; median + control are.**

## 4. Evidence 2 - the probe, three arms

`scripts/tvla-probe.cjs` runs beside the gate and never fails. Each arm isolates
one variable.

| arm | what changes | what it can prove |
|---|---|---|
| `same-inputs` | nothing (no secret exists) | floor of the ruler |
| `value-only` | coefficients only; 20 preallocated arrays on both sides, same addresses, same order | value dependence, with footprint held fixed |
| `cache-asym` | footprint only (1 hot array vs 20 rotating) | footprint sensitivity |

| run | commit | same-inputs | **value-only** | cache-asym |
|---|---|---|---|---|
| 46640058144 | `44cd0e9` | 0.326 (ctrl 1.770) | not present | 2.502 (ctrl 0.826) |
| 46661226835 | `dcab0fc` | 0.571 (ctrl 1.743) | not present | 7.503 (ctrl 0.744) |
| 46662946332 | `f0e30e2` | 0.667 (ctrl 1.174) | **1.528 (ctrl 1.735)** | 2.585 (ctrl 0.527) |
| 46666794584 | `f0e30e2` | 0.716 (ctrl 1.696) | **0.297 (ctrl 1.607)** | 5.725 (ctrl 1.933) |
| 46666831874 | `f0e30e2` | 1.128 (ctrl 0.794) | **0.261 (ctrl 0.794)** | 2.254 (ctrl 1.359) |

`value-only` construction, because the detail matters: A cycles **20 distinct
arrays that all hold the same polynomial**; B cycles 20 distinct arrays holding
different polynomials. Twenty arrays on both sides, same traversal order, same
number of cache lines touched. Writing one buffer twenty times would have
collapsed both groups onto the same lines and changed the experiment; using 20
copies of one value could also have degenerated the transform, so the fixed
polynomial is a full `(i*7919 + 104729) % Q` sequence, not a constant.

## 5. Evidence 3 - does value-only clear the noise floor

| run | value-only median | its control | below control? |
|---|---|---|---|
| 46662946332 | 1.528 | 1.735 | yes |
| 46666794584 | 0.297 | 1.607 | yes |
| 46666831874 | 0.261 | 0.794 | yes |

All three are `<= 2` and all three are below their own control. By the pre-agreed
decision rule this is the "no evidence of value dependence" branch, not the
"clean" branch: the arm did not detect a signal, it also did not prove a signal
is impossible.

Run 46666831874 is the honest counter-example to over-reading this arm: its
`value-only` median is 0.261 while its `max` is 17.69, and its `cache-asym` max is
20.25. Outliers of that size appear inside single runs on shared hosts. Any report
that quotes `max` alone would say "17.69, leak confirmed" about an arm whose
median is 0.26 - which is exactly the error this document exists to prevent.

## 6. What the null says and does not say

Supported:

- The current `NTT` case, as written, is not a reliable value-dependence test on
  shared runners. Its verdict tracks host noise and footprint as much as input.
- With the footprint held fixed, no value-dependence signal appeared above the
  control in three independent runs.
- `ntt.js` does not need to be rewritten on the strength of the gate's red. The
  red is not attributable to the transform.

Not supported, and must not be written anywhere:

- "`ntt.js` has no timing leak." Not measured. The arm covers the forward NTT,
  these input distributions, these hosts.
- "The gate is wrong, remove it." The gate is doing what it was built to do; the
  case it uses is the part that cannot carry the claim.
- "The threshold should be higher." Moving the line would convert an inconclusive
  measurement into a green one without adding information.

## 7. What we will not do

- Do not modify `ntt.js` on the basis of this result.
- Do not change the 4.5 threshold.
- Do not add an allowlist entry for `NTT`.
- Do not describe this as "confirmed no leak" in any external material.
- Do not delete the branch or the probe; the probe is the instrument that produced
  the evidence and has to remain runnable.

`RELEASE_TRAIN_FROZEN` stays `true`; no tag, publish or promote follows from this
document.

## 8. Next step - a symmetric-footprint case, as a second source

The fix is in the case design, not in the cipher and not in the threshold. The
proposed second measurement: a `NTT` case whose two groups traverse the same
number of arrays and the same addresses, differing only in whether the values are
secret-derived - the `value-only` construction promoted from probe to case, with
its own control. It would run **beside** the existing case, not replace it, so a
disagreement between them stays visible.

Success criterion for that case: its control stays below the threshold at the same
time as it reports a signal, on at least three consecutive runs. Until then, this
document stands.

## 9. Reproduce

```bash
# gate as the nightly runs it
node scripts/tvla-live-gate.cjs --runs=3 --samples=5000

# paired protocol, same numbers as above
TVLA_PROTOCOL=paired node scripts/tvla-live-gate.cjs --runs=3 --samples=5000

# the three probe arms
node scripts/tvla-probe.cjs --runs=3 --samples=5000 --json-out=/tmp/tvla-probe.json

# dispatch the same thing on a hosted runner
gh workflow run nightly-phase2.yml --ref main -f probe=true -f paired=true
```

A local developer laptop is not a runner: the same paired probe on Windows
measured `same-inputs` 0.461 and `cache-asym` 4.772, i.e. the footprint arm was
already large before any hosted runner was involved. That is consistent with the
reading above and is why the comparison is always arm-to-arm within one run.

## 10. Change record

| date | change |
|---|---|
| 2026-12-01 | first draft; five gate runs, three probe arms, three value-only replications |
