# Side-channel claims registry

**Status.** Single source of truth for what this project claims about side
channels, and for what it explicitly does not claim. Every other document that
touches timing, TVLA, masking or key recovery points here instead of restating a
boundary.

**Why this file exists.** Five separate documents described the boundary between
July and December 2026, and by 2026-12-12 two of them contradicted the evidence:
one said no DPA/CPA had been attempted, while a first-order CPA had in fact been
run on a public dataset. That is the same failure mode as issue #332
(contradictory constant-time claims across four documents). A registry with
as-of commits is the fix; a sixth narrative document is not.

## 1. Rules

1. Every claim carries **as-of commit**, **evidence path**, and **what it does
   not establish**. A claim without all three is a hypothesis.
2. A number may appear in at most one document as a claim. Elsewhere it is
   referenced by claim id, not restated, so that one edit can retire it.
3. The scope of every measurement names the **object measured**: this
   repository's code, a third-party dataset, or a simulation. "We did a CPA"
   without an object is not a claim.
4. Negative results are claims. They are listed with the same rigour as
   positive ones, because they are the ones most likely to be quietly upgraded
   later.
5. Nothing here is a certification, an evaluation report, or an assertion of
   resistance. See §4.

## 2. Claims

| Id | Claim | Object | As of | Evidence | Does not establish |
|---|---|---|---|---|---|
| C1 | The JS field and NTT layers are branchless for secret-dependent paths: fixed 23-iteration modMul ladder, Smi-only field layer, masked secret branches, constant-time select and FO implicit rejection | this repo | `09f99aa`, `727102e`, `d5763a2`, `0cfd01f` (2026-11-30) | `packages/fml-dsa/src/core/ntt.js:14-17`; `packages/pqc-kem/src/ml-kem-768.js:81-93,277-298,599-603`; `docs/security-limitations.md:84-86` | That the implementation is constant-time under a JIT adversary; that no leak exists at any order |
| C2 | TVLA (paired protocol, 3 runs x 5,000 pairs, threshold 4.5, control < 4.5) reports NTT median 0.89-3.95 (max 2.17), invNTT 0.48-1.69 (max 2.16), modMul 0.48-2.45 (max 2.41), ctAdd+ctSub 0.77-1.89 (max 1.73) | this repo, native path | `c1b3983` (2026-12-02) | `docs/security-limitations.md:88-97`; `paper-2026-js-ct/CLAIMS.md` | Any statement about power or EM; any bound on second-order analysis; anything about a different machine |
| C3 | Negative result: the NTT statistic is not stable across five runs of identical code (span 3.64-73.96, 4/5 runs above threshold), while a coefficients-only probe arm stays at 0.26-2.53 | this repo, shared CI runner | `c1b3983` (2026-12-02) | `docs/research/tvla-ntt-negative-result.md:20-40,61-70` | That the NTT leaks; that it does not leak. It establishes that the harness could not separate the two on that host |
| C4 | A static census of secret-dependent control flow exists and fails on drift: four classes (inherent / fixable / public / envelope), declared counts, exit 1 on a new or reclassified hit, exit 2 on self-test failure | this repo | `727102e8` (2026-11-30) | `scripts/audit-ct-paths.cjs` | A proof of constant-time behaviour. It is a census with hand-classified rules, not a verifier |
| C5 | *(design, not implemented)* The TVLA gate will require a per-primitive effect floor in ns in addition to `\|t\|`, with a confidence interval, and will report `inconclusive (below effect floor)` rather than `pass` when a sub-floor leak cannot be excluded | this repo | issue #912, open | issue #912; depends on #909, #911 | That a floor has been chosen, validated, or is enforced. No code exists for it |
| C6 | A local copy of the public ML-KEM-512 dataset was identified as tampered: inputs re-randomised, traces byte-identical, 127 MB of HDF5 free space in a rewritten file. Official artifact is 623,944,392 B, MD5 `27cfc748b69b2a6b12a94ca82f002995`; the local copy is 750,572,232 B, MD5 `9fe14e66f7dc010ed91d43d750b4d100` | third-party dataset (Zenodo 18681117) | `5dcd87fb` (2026-12-12) | `docs/research/finding-the-truth-in-a-750mb-dataset.md`; provenance assertions in §6 | Anything about this repository's implementation; anything about the dataset authors' intent |
| C7 | On the official artifact, a fixed-vs-random Welch test gives `\|t\| = 17.9055` at sample 1998 (9.99 us), 64 samples above 4.5, half-maximum width one sample; a jitter control gives KS `p = 0.960`; a 200-permutation label-shuffle null gives `max \|t\|` up to 3.92, so the observed value is `p = 1/201` | third-party dataset, analysis engine | `84f1b5a2` (2026-12-12) | `docs/research/sca-calibration-baseline.md`; `sca-calibration-20261212.json` | That the difference is exploitable; that it is first-order leakage. The morphology (a one-sample comb) points the other way |
| C8 | A first-order CPA over 4,896 intermediate-state models (HW, HD, HD-prev, Montgomery x2) on 2,000 traces peaks at `\|r\| = 0.1303`, below the multiple-comparison null of 0.137, so no first-order model in that set explains the group difference | third-party dataset, analysis engine | 2026-12-12 | `cpa-models-v2-20261212.json`; `cpa-alignment-20261212.json` | That the dataset is safe; that no model would work; anything about any other implementation, device or sample size |
| C9 | The same sweep at 10,000 traces peaks at `\|r\| = 0.0594` (`mont2:uhat1.c188`, sample 8014, 40.07 us), below both the six-permutation null maximum (0.0599) and the analytic null (0.0612). The value scales as `1/sqrt(n)` (0.1303 x sqrt(2000/10000) = 0.0582 against 0.0594 observed), and every coordinate in the n=2,000 top ten collapses to `\|r\| <= 0.04`, one of them flipping sign. No first-order recovery at n=10,000; the n=2,000 near-null value was multiple-comparison noise | third-party dataset, analysis engine | 2026-12-12 | `docs/research/cpa-10k-20261212.json`, `docs/research/cpa-persistence-20261212.json`, `docs/research/cpa_10k.py` | That the device has no leakage; that another leakage model or another intermediate would also fail; anything about any implementation in this repository |
| C10 | A Falcon (FN-DSA) threat model enumerates T1-T13 with a per-threat verdict template, an explicit non-claim section (§7) and an open-verification list (§8) | this repo, third-party implementation where stated | 2026-12-11 | `docs/research/falcon-sidechannel-threat-model.md` | That any listed threat is mitigated. §8 items are open by construction |
| C11 | No physical measurement has been performed: no power trace, no EM trace, no clock or voltage glitch, no hardware TVLA. The FPGA line has functional vectors and a toggle-rate simulation only | this repo | 2026-12-12 | `docs/SIDE-CHANNEL-RISK.md` §1; `pqc-hw-bench/hardware/` | Nothing positive. This is the boundary that the external review correctly identified |
| C12 | SM4 is a table-lookup 8-bit S-box in the JS path and is declared `backend: 'js-reference'`; no timing claim is made for it | this repo | `5feb5402` (2026-12-11) | `docs/SIDE-CHANNEL-RISK.md` §1 | Constant-time behaviour, at any order, on any backend |

## 2.1 C9 in detail: the near-null value was noise

Two sample sizes, same prefix of the same file, same 4,896 models:

| n | observed `max |r|` | analytic null | permutation null max | verdict |
|---:|---:|---:|---:|---|
| 2,000 | 0.1303 | 0.137 | not run | below null, unremarkable |
| 10,000 | 0.0594 | 0.0612 | 0.0599 (6 permutations) | below null |

The ratio between the two observed values is 0.456; pure `1/sqrt(n)` scaling
predicts 0.447. A real effect of that size would have stayed at ~0.13 and
cleared the 0.061 null by a factor of two.

The sharper test is coordinate persistence. If the 2,000-trace peak were a weak
real effect, the same `(signal, sample)` pair would keep its correlation when
the sample grows. It does not:

| coordinate | `|r|` at n=2,000 | `r` at n=10,000 |
|---|---:|---:|
| `hdprev:w.c222` @ 795 | 0.1303 | **-0.0255** |
| `hdprev:w.c222` @ 488 | 0.1275 | -0.0258 |
| `hdprev:w.c222` @ 375 | 0.1263 | -0.0394 |
| `hw:uhat1.c173` @ 25,617 | 0.1257 | +0.0326 |
| `hw:uhat1.c173` @ 25,705 | 0.1247 | +0.0281 |
| `hdprev:w.c222` @ 670 | 0.1247 | -0.0261 |
| `hw:uhat1.c173` @ 25,717 | 0.1220 | +0.0233 |
| `mont:w.c33` / `hw:w.c33` @ 27,520 | 0.1205 | +0.0152 |

A sign flip at five times the sample size is the signature of sampling noise, not
of a weak leak. With 4,896 models x 28,600 samples, a 5.8-sigma single
coordinate is exactly what the null produces: the expected maximum under the null
is `sqrt(2 ln(T*C)/n)`, which is 0.137 at n=2,000.

This gives issue #912 its first calibrated **noise** fixture: a statistic at
`|r| = 0.13` that any floor tuned near that value would have called a leak, and
that is now known to be noise. It does not supply the other half that #912 asks
for (a fixture known to sit above the floor and still fail) - that still needs a
real leak.

## 3. Controls (what makes the above credible)

A gate that never fires is not a gate. Each measurement above is paired with an
input whose outcome is known in advance. They are not the same kind of control,
so they are labelled:

| Kind | Control | Fixture | Expected | Where |
|---|---|---|---|---|
| artifact | Dataset provenance | `ml-kem-512_unprotected_tampered.h5` (750,572,232 B, ~127 MB free space, `fixed` group variance destroyed) | reject, exit 2 | `scripts/assert-sca-dataset-provenance.py --self-test` |
| artifact | Jitter / alignment | per-trace shift against group mean, 500 traces per group | indistinguishable, KS `p = 0.960` | `sca-calibration-baseline.md` |
| null | Label shuffle (t) | 200 permutations, same window | `max abs(t) <= 3.92` | `sca-calibration-baseline.md` |
| null | Label shuffle (r) | 6 permutations at n = 10,000 | `max abs(r) <= 0.0599` | `cpa-10k-20261212.json` |
| noise fixture | Known-noise coordinate | the n = 2,000 top ten, re-measured at n = 10,000 | collapse to `abs(r) <= 0.04`, one sign flip | `cpa-persistence-20261212.json` |
| drift | Static census | one reclassified or new hit | exit 1 naming the rule id | `scripts/audit-ct-paths.cjs` |
| control (built) | JIT positive control | `jit-sc/positive-control.cjs` in `fibemate-tools`: a deliberate secret-dependent loop count, next to a bit-independent instruction stream and an idle arm | leaky arm fires (`abs(t)` 26-28), both quiet arms stay inside the null (`abs(t) <= 0.87`) at n = 2,000 over three seeds | `fibemate-tools/jit-sc/README.md` |

The first six only prove that the engine rejects things it should reject. The
JIT arm is the first control that proves it can **see** a leak that is really
there, and it exists because the six were not enough. Two limits are recorded on
purpose: it qualifies the harness for effects of roughly 4 us and larger at
n = 2,000 (the detection floor below that has not been characterised), and it is
a JavaScript branch, not a cache line, so it says nothing about Wasm, ML-KEM or
hardware. It also does not supply the fixture #912 needs, which is a known leak
that sits above a proposed effect floor and still fails the gate.

## 4. Non-claims

- **N1** No security evaluation, certification, or compliance report is claimed
  or implied, in any scheme (national or international). A formal evaluation
  requires a physically isolated platform and key-recovery experiments, and is
  outside this project's capability today.
- **N2** No resistance to physical side channels (power, EM), fault injection,
  or a laboratory adversary is claimed.
- **N3** **No key recovery against this repository's implementation has been
  performed.** The CPA in C8 and C9 is run against a third-party public dataset,
  to calibrate the analysis engine. That distinction is the whole point of the
  claim.
- **N4** The JS path is not claimed constant-time against a JIT adversary. See
  `docs/SIDE-CHANNEL-RISK.md` §2, row 1.
- **N5** First-order evidence says nothing about second-order or chosen-input
  attacks.
- **N6** "Native backend" describes which code ran, not how strong it is.
- **N7** A pointer to external work is not a reproduction of it. Section 3 and 4
  of `SIDE-CHANNEL-RISK.md` list artifacts that have not been read or run here.
- **N8** The ePrint 2026/3601 WST baseline is a planned CPA preprocessing
  control on the public-dataset analysis line, not a reproduction: its object
  is limited to the official Zenodo record 18681117 artifact, the author claim
  is not reproduced here, and no WST result is claimed.

## 5. Sentences that must not appear elsewhere

The following were true at some point and are now false, or were never true.
They may appear in this file only, as corrections:

| Retired sentence | Why it is wrong now |
|---|---|
| "DPA/CPA has not been attempted" | C8: a first-order CPA was run on 2026-12-12 (on a third-party dataset) |
| "First-order TVLA passing means the implementation is constant-time" | C2 does not establish C1, and neither establishes anything about a JIT adversary (N4) |
| "Physical SCA is not covered, therefore the software gate covers the same ground" | C11 is a capability boundary, not a substitute. The gate filters statistics; it does not evaluate an implementation |
| "The dataset is a trained model" | It is an HDF5 dataset: 2 groups x (10,000 x 2,432) uint8 inputs and (10,000 x 28,600) int8 traces, plus a settings group. There are no layers and no weights |

`scripts/check-sca-claims.cjs` enforces this table: the retired phrases are
permitted only in this file, and the check exits non-zero when one appears in
another tracked document.

## 6. Orphan documents (not under version control)

`D:\FIBEMATE\docs\tvla-limitation.md` (2026-07-26) states "DPA/CPA: not done,
no acquisition equipment". It sits in a directory that is **not a git
repository**, so it is not part of any shipped artifact and cannot be corrected
by a commit. It must not be cited as a project claim. Either archive it under
`docs/research/archive/` with a superseded banner, or leave it where it is and
treat it as personal notes.

## 7. Reproduction

```bash
# dataset provenance (official passes, tampered copy is rejected)
python scripts/assert-sca-dataset-provenance.py --data <official.h5>
python scripts/assert-sca-dataset-provenance.py --data <tampered.h5> --expect reject

# calibration baseline (figures + json)
python docs/research/sca_calibration.py --data <official.h5>

# first-order CPA, n=10,000 (C9): writes cpa-10k-<date>.json next to the script
python docs/research/cpa_10k.py --data <official.h5> --traces 10000 --perms 6

# coordinate persistence between the two sample sizes (C9)
python docs/research/cpa_persistence.py   # expects the signals cache in the data directory

# static constant-time census
node scripts/audit-ct-paths.cjs
```

## 8. Response to review: the key-recovery boundary (draft)

Draft text for a maintainer to edit and send. Every sentence is backed by a row
in §2; nothing here exceeds §4.

> Thank you for the point about key recovery. It was fair, and here is where
> that boundary now stands.
>
> We ran a first-order CPA over 4,896 intermediate-state models (HW, HD,
> HD-previous, and two Montgomery variants) on the public ML-KEM-512 artifact
> from Zenodo 18681117. That is a third-party dataset, not our implementation,
> and we do not claim otherwise.
>
> At n = 2,000 the peak was abs(r) = 0.1303 against an analytic null of 0.137.
> That is a near-miss which is easy to over-read, so we repeated the sweep at
> n = 10,000, where the null scales to 0.061.
>
> The peak did not survive. At n = 10,000 the maximum is abs(r) = 0.0594, below
> the six-permutation null maximum of 0.0599. The more decisive test is
> coordinate persistence: every coordinate in the n = 2,000 top ten collapses to
> abs(r) <= 0.04 as the sample grows, and one of them flips sign, from +0.1303 to
> -0.0255. A real effect of that size would have stayed near 0.13 and cleared the
> null by a factor of two. Instead the statistic scales as 1/sqrt(n), which is
> what noise does.
>
> We record this as a deterministic negative result for first-order models on
> that dataset (C9). We also keep a claims registry whose purpose is to make
> overclaiming a build failure rather than a judgement call.
>
> Related but distinct: on the same artifact the fixed-versus-random Welch test
> gives abs(t) = 17.91 at 10,000 traces per group, with a permutation null
> maximum of 3.92. That is a real between-group difference which no first-order
> model in our set explains. Statistically significant, cryptographically
> unexploited.
>
> Still not claimed: key recovery against our implementation, any power or EM
> measurement, and any second-order analysis.

## 9. Change log

| Date | Change |
|---|---|
| 2026-12-12 | File created. C1-C4, C6-C8, C10-C12 recorded from existing evidence; C5 recorded as design-only; C9 opened as pending; §6 added after finding that `tvla-limitation.md` is outside version control |
| 2026-12-12 | C9 completed: 10,000-trace sweep peaks at 0.0594, below the permutation null; every n=2,000 top coordinate collapses or flips sign. §2.1 added |
| 2026-12-12 | §3 relabelled by control kind (artifact / null / noise fixture / drift / positive). The JIT positive control in `fibemate-tools/jit-sc` moves the last row from "missing" to "built", with its limits stated |
| 2026-12-12 | The retired-sentence gate was found to flag itself: clean before commit, 9 hits after, because an untracked file is invisible to `git ls-files`. Phrase list moved to `scripts/sca-claims-retired.json`; two paths excluded by exact name only |
| 2026-12-12 | The engine rejected its own first specificity fixture: `balanced` fired at t = 2.98 from a real 180 ns loop-structure difference. Fixture rewritten with one loop body; see §9.1 |
| 2026-12-13 | C9's measurement line is written up as a case history in `docs/research/tvla-effect-floor.md` §11 (issues #912, #937 to #943). Nothing in this registry changes: no key-recovery claim exists, and none is added |

### 9.1 Two controls that failed on their first run

Both are kept because the failure is the evidence that the check works.

**The gate scanned its own source.** `check-sca-claims.cjs` reported `clean`
when run before `git add`, then 9 hits immediately after, all of them its own
phrase table and its own self-test fixture. An untracked file is not in
`git ls-files`, so a scanner built on that set is blind to anything not yet
staged. "Passed locally" and "will pass in CI" are different claims, and only
the second one is worth writing down. Fix: the literals live in
`scripts/sca-claims-retired.json`, exactly two paths are excluded (the registry
and that file), and the self-test fixture is assembled from the loaded list so
that the script contains no retired sentence itself. A checker that contains
what it forbids will always either flag itself or be excluded too broadly.

**The engine caught an unbalanced fixture.** The first `balanced` arm split its
work as `work(U + extra) + work(U - extra)`: 300 iterations either way, on paper
identical. It fired at `t = 2.98` against a null p99 of 2.34. That was not a
false positive. One long loop plus one zero-iteration loop does not cost the
same as two medium loops; the gap was about 180 ns and it was reproducible. The
arm now has a single loop body and selects its result arithmetically, giving
`abs(t) <= 0.87` across three seeds. A specificity fixture that has never been
rejected by the engine has not been shown to be specific, and an engine that has
never rejected anything has not been shown to work.
