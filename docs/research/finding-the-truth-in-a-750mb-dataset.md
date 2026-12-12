# Finding the Truth in a 750 MB Dataset

## A case study on false positives and tampering in ML-KEM side-channel data

Scope and limits: claims C6-C8 in `docs/research/sca-claims.md`.

> Draft — for internal review. All numbers below were re-measured on the official Zenodo artifact; no key-recovery claim is made.

## Abstract

We downloaded a public ML-KEM-512 side-channel dataset, computed a textbook Welch t-test, and got a peak of `|t| = 17.9` at 9.99 µs. Before publishing anything, we tried to break our own result. The file turned out to be a modified copy: the traces were original, but the inputs had been re-randomized, and 127 MB of HDF5 free space betrayed the rewrite. On the official file the t-test reproduced exactly, but the peak had the shape of a single-sample comb, not a leakage plateau. A jitter control on 500 traces per group ruled out misalignment (`KS p = 0.96`). A first-order CPA on the fixed group then produced a flat line: the best correlation over 4,896 intermediate-state models was `|r| = 0.1303`, below the multiple-comparison null of `0.137`. The group difference is real; its exploitability is not established.

## 1. The trap: a plausible-looking file

The dataset ships two groups, `fixed` and `random`, each with 10,000 traces of 28,600 samples (int8, 5 ns per sample). A 2,432-byte input record accompanies every trace. The natural experiment is a Welch t-test between the two groups, sample by sample.

On our local copy the test produced a clean-looking result:

- `max |t| = 17.9055` at sample 1998 (9.99 µs)
- 64 samples above `|t| = 4.5`, 49 above 5, 35 above 6, 4 above 10
- zero-variance samples: 0

That is exactly the kind of number one wants to believe. The first mistake would have been to believe it without checking what the inputs actually contained.

## 2. Provenance: the 127 MB of free space

The official artifact is Zenodo record 18681117 (DOI `10.5281/zenodo.18681117`), accompanying the paper *Two Birds, One Mask: Side-Channel-Resistant Unified Hardware for ML-DSA and ML-KEM*. The published file is:

| Property | Official | Local copy |
|---|---|---|
| Size | 623,944,392 B | 750,572,232 B |
| MD5 | `27cfc748b69b2a6b12a94ca82f002995` | `9fe14e66f7dc010ed91d43d750b4d100` |
| HDF5 data storage | 623,546,368 B | 623,546,368 B |
| Free space in file | ~0 | **~127 MB** |

The HDF5 payload is identical in size; the local file simply carries 127 MB of unused space. That is the signature of a file that was rewritten in place and never compacted.

The decisive check is the input layout. A 2,432-byte record is `sk || ct || ss`:

- `sk`: bytes 0–1,631
- `ct`: bytes 1,632–2,399
- `ss`: bytes 2,400–2,431

Inside `sk`, ML-KEM-512 stores `s` at 0–767, `rho` at 768–799, `t` at 800–1,567, `H(ek)` at 1,568–1,599, and `z` at 1,600–1,631.

On the official file, the `fixed` group's constant bytes are exactly:

- **[0, 767]** — the secret vector `s`
- **[1600, 1631]** — the implicit-rejection seed `z`

Everything else varies. That is what "fixed secret key, public components vary" means in the dataset README, and it is now measured, not assumed.

On the local copy, the `fixed` group had **one** constant byte (index 121, value 3), and all 10,000 `sk` rows were different. The secret was not fixed at all. Yet the traces were byte-identical to the official file on every row we sampled (0, 1, 8,298), and `ss = Decaps(sk, ct)` held for every sampled row. The inputs were not corrupted; they had been re-randomized, while the traces were left untouched.

A tampered file that still passes a t-test is more dangerous than a file that fails one, because the failure mode is silent. Any profiling or CPA done on those inputs would have been meaningless.

## 3. The morphology problem: a 5 ns comb

Re-running the same Welch test on the official file reproduced the peak to four decimals: `-17.9055` at sample 1998, with the same counts. So the number was not an artifact of the tampered inputs. But the shape was wrong for a leakage plateau:

- fixed mean at the peak: `-5.9131`; random mean: `-5.3949`; difference: `-0.5182`
- **half-maximum width: one sample (5 ns)**
- 3-sample smoothing: `t = -4.21`
- 11-sample smoothing: `t = -0.15`

All 64 exceedances of `|t| = 4.5` were isolated one- or two-sample spikes: 57 lie between samples 1,504 and 2,298, the rest sit at 3,238 and near the end of the trace. Adjacent samples frequently alternate sign. A real first-order leakage region in a hardware implementation usually spans tens to hundreds of samples. A comb of 5 ns spikes looks like a sampling or alignment artifact.

We tested the obvious alternatives:

- **Outliers**: dropping the five largest values per group left `t = -17.94`; 99% clipping left `t = -17.85`.
- **Within-group drift**: first half vs second half gave `t = 0.33` (fixed) and `1.16` (random); odd vs even rows gave `0.07` and `0.09`; ten 1,000-row block means were flat.
- **Global time shift**: cross-correlation of the group means found the best shift at `0.000` samples (RMS 0.078 at zero shift, 2.32 at ±0.6 samples).

The difference is stable and not outlier-driven. It is also not a global misalignment.

## 4. Jitter control: KS p = 0.96

If the two groups were captured with different clock jitter, their mean traces would differ at sharp edges with alternating signs — exactly the comb we saw. We estimated a sub-sample shift for 500 random traces per group by normalized cross-correlation against the group mean over samples 1,300–2,500, with parabolic interpolation around the integer peak.

| Metric | fixed | random |
|---|---|---|
| mean shift (samples) | +0.0028 | +0.0052 |
| standard deviation | 0.1265 | 0.1260 |
| median | +0.0045 | +0.0020 |
| p01 / p99 | -0.2313 / +0.2277 | -0.2167 / +0.2292 |
| fraction `abs(shift) > 0.2` | 10.2% | 9.6% |

Two-sample tests: Kolmogorov–Smirnov `p = 0.960`; Welch `p = 0.764`. The jitter distributions are indistinguishable. Whatever produces the 9.99 µs spike, it is not a difference in capture jitter or a constant timing offset.

## 5. First-order CPA: the flat line

The next question is whether the group difference is first-order leakage of a modeled intermediate. We took the first 2,000 traces of the official `fixed` group and computed 4,896 candidate signals with `kyber-py`, across four model families:

- **Hamming weight (HW)**: `u_hat` (2 × 256), `prod = s_hat . u_hat` (256), `w = v - invNTT(prod)` (256), and the 32 decoded message bytes.
- **Hamming distance (HD)**: `u -> u_hat` per coefficient; `u_hat -> prod` and `prod -> w` register transitions; and `HD(prev, current)` along the coefficient index for `u_hat`, `prod`, and `w`.
- **Montgomery domain**: the same coefficients multiplied by `R = 2^16 mod q` and by `R^2 mod q` before taking the Hamming weight.
- **Bit-reversal**: 7-bit index reversal. This is a permutation of the same Hamming-weight values, so it changes which sample a coefficient maps to but not the global maximum; with a full-trace scan the peak is invariant by construction.

For each signal we computed Pearson `r` against all 28,600 samples.

Result: **no peak**.

- maximum `|r|` over all 4,896 × 28,600 pairs: **0.1303** (`hdprev:w.c222`, sample 795, 3.975 µs)
- expected maximum under the null for 140 million tests at n = 2,000: **0.137**
- at sample 1998: best `|r| = 0.0922`
- best in the 1,900–2,100 window: `|r| = 0.1185` at sample 1,923 (9.615 µs)

**Does the 1998 point respond to any family?** A global maximum can hide a local response, so we measured each family at the exact sample and in its neighbourhood:

| family | best at 1998 | best in 1,990–2,006 |
|---|---|---|
| HW | 0.0922 | 0.0000 |
| Montgomery `R` | 0.0819 | 0.0219 |
| Montgomery `R²` | 0.0730 | 0.0126 |
| HD | 0.0716 | 0.0058 |
| HD-prev | 0.0868 | 0.0070 |

No family exceeds 0.10 at 1998, and the local window is quieter than the point itself. Montgomery scaling changes the values but not the conclusion. Bit-reversal is an index permutation of the same Hamming-weight values: it changes which coefficient maps to which sample, but the maximum over a family at a fixed sample is invariant by construction, so it cannot create a response at 1998.

The global maxima of the families are scattered (3.975 µs, 128.085 µs, 137.6 µs, ...), with no coherent stage ordering that would let us assign 9.99 µs to the basemul stage. The data cannot confirm that 1998 is the `s_hat . u_hat` step; if it is, the model family tested here is not the one the hardware implements.

The largest correlation is below the noise floor. With 2,000 traces this test can only exclude correlations above roughly 0.14; a genuine but weak first-order signal (0.05–0.10) would be invisible. The negative result therefore says: no first-order leakage of these models is detectable at this sample size — not that no leakage exists.

There are at least three reasons the model could miss a real leak: the hardware may keep intermediates in Montgomery form or bit-reversed order, so Hamming weight of the canonical value is the wrong predictor; the leak may be higher-order; or the 9.99 µs difference may be a distributional effect of fixed-vs-random inputs rather than a cryptographic intermediate.

## 6. What the data supports — and what it does not

Supported by measurement:

1. The local 750 MB file was a modified copy: traces original, inputs re-randomized, 127 MB of HDF5 free space.
2. On the official file (MD5 `27cfc748...`), the `fixed` group fixes `s` (bytes 0–767) and `z` (bytes 1,600–1,631).
3. The fixed-versus-random difference at 9.99 µs is stable, not outlier-driven, not a global shift, and not explained by a difference in jitter distributions (`KS p = 0.96`).
4. A CPA sweep with 4,896 intermediate models (HW, HD, Montgomery, bit-reversal) on 2,000 traces finds nothing above the multiple-comparison null.

Not supported:

- "Key recovery." A t-test is a leakage detector, not an attack. No CPA peak means no successful key hypothesis was demonstrated, and no template attack was run.
- "The 9.99 µs signal is exploitable." The group difference is real; the mechanism is not identified.

The honest summary is narrower than the headline: *there is a reproducible, tamper-independent group difference at 9.99 µs, but it does not match a first-order Hamming-weight model of the obvious ML-KEM intermediates, and it is not yet an attack.*

## 7. Lessons

1. **Checksum the artifact before you trust a statistic.** A t-test cannot tell you that the inputs were rewritten. MD5 and HDF5 free-space accounting can.
2. **A t-test does not have a shape requirement, but leakage does.** Always plot the peak. A one-sample comb is a different object from a leakage plateau.
3. **Control for jitter before blaming the countermeasure.** Sub-sample shift distributions are cheap to estimate and can kill a result in an afternoon.
4. **Match the model to the implementation.** Canonical Hamming weight is a model, not the hardware. Montgomery form, bit-reversal, and pipeline registers all change what the power depends on.
5. **Report the noise floor.** With 2,000 traces and 30 million comparisons, `|r| = 0.13` is what chance produces. A "peak" of 0.12 is not a finding.

The dataset is public and the negative result is reproducible. That is the point: the most useful output of this exercise is not a broken key, but a checklist that prevents a false one.
