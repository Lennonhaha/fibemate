# SCA calibration baseline: statistical engine

**Date.** 2026-12-12
**Data.** Zenodo record [18681117](https://zenodo.org/records/18681117), `ml-kem-512_unprotected.h5`, MD5 `27cfc748b69b2a6b12a94ca82f002995`. Public dataset; no physical acquisition was performed for this baseline.
**Status.** Calibration of the analysis engine only. The acquisition pipeline is not calibrated here.

Scope and limits: claims C7-C8 in `docs/research/sca-claims.md`.

## Positive capture

The fixed-vs-random Welch t-test on the official artifact reproduces a stable group difference:

- window: samples 1840-2159 (9.20-10.80 µs), 320 points, n = 10,000 per group
- `t = -17.91` at sample 1998 (9.99 µs); `|t| = 17.91` is the maximum over the window
- `Δ mean = -0.5182 a.u.` (fixed is lower), with a +/-2 SE band drawn in the lower panel; Δ is 3.8% of the 13.5 a.u. window peak-to-peak range
- 64 samples above 4.5, 49 above 5, 35 above 6, 4 above 10
- zero-variance samples: 0
- the peak is a single-sample comb (half-max width 1 sample), not a plateau

![Welch t over samples 1840-2159 and the difference with a two-standard-error band](sca-calibration-t-peak-1998.png)

This demonstrates that the engine can detect a difference of this magnitude at n = 10,000 per group. The effect itself is small in amplitude: 0.52 a.u. against a 13.5 a.u. window range.

## Negative control

A jitter control on 500 traces per group estimates each trace's sub-sample shift against its group mean (normalized cross-correlation, integer lags plus parabolic interpolation):

- fixed: mean +0.0028, sd 0.1265, median +0.0045, p01/p99 -0.2313/+0.2277
- random: mean +0.0052, sd 0.1260, median +0.0020, p01/p99 -0.2167/+0.2292
- Kolmogorov-Smirnov `p = 0.960`; Welch `p = 0.764`
- median difference: 0.0025 samples, about 12.6 ps

![ECDF of per-trace timing shifts for both groups](sca-calibration-jitter-ks.png)

The two distributions are indistinguishable, so capture jitter and constant timing offset do not explain the t-peak. The horizontal axis is the per-trace shift against the group-mean waveform. The +/-0.25 sample span is the estimator's range, not a physical jitter bound.

KS and Welch are two summaries of the same 500+500 shifts; they are not independent replications, and neither is a second experiment.

## Permutation null

A label-permutation test answers the question the jitter histogram only gestures at: how large can `max |t|` get when the group labels carry no information?

- 200 permutations, 2,000 traces per group, same 320-sample window
- null `max |t|`: median 2.62, 95th percentile 3.41, 99th percentile 3.74, maximum 3.92
- observed 17.91 exceeds every permutation; `p = 1/201`, the resolution limit of 200 permutations

So the peak is not a plausible draw from the no-difference null: it is more than four times the largest value seen under label shuffling.

## Scaling check at 10,000 traces

The same 4,896-model sweep at n = 10,000 (`cpa-10k-20261212.json`) is the
discriminating test for the CPA null:

- observed `max |r| = 0.0594` (`mont2:uhat1.c188`, sample 8014)
- analytic null 0.0612; six-permutation null median 0.0570, maximum 0.0599
- the value at the n = 2,000 top coordinates collapses to `|r| <= 0.04`, one of
them with a sign flip (`cpa-persistence-20261212.json`)

A real effect of size 0.13 would have stayed at 0.13 and cleared the 0.061 null
by a factor of two. Instead the statistic scales as `1/sqrt(n)`, which is what
the null does. See claim C9.

## What this establishes, and what it does not

- The engine detects a real between-group difference of this size and is not driven by jitter or misalignment.
- The difference is not explained by first-order HW, HD, Montgomery, or bit-reversal models: a 4,896-model CPA sweep peaks at `|r| = 0.1303`, below the multiple-comparison null of 0.137 (see the [case study](finding-the-truth-in-a-750mb-dataset.md)).
- No key-recovery claim is made, and no statement is made about other datasets, devices, or implementations.
- The physical acquisition environment (oscilloscope, target board, probe, alignment) is not characterized by this baseline.

## Reproduce

```python
python docs/research/sca_calibration.py --data /path/to/ml-kem-512_unprotected.h5
```

The script regenerates both figures and `sca-calibration-20261212.json` from the official artifact (h5py, numpy, scipy, matplotlib). It uses seed 20261212 for the jitter sample and seed 20261213 for the permutation null.

## CPA preprocessing control baseline (ePrint 2026/3601)

This dataset line includes the Wavelet Scattering Transform (WST) from ePrint
2026/3601 as a CPA preprocessing control baseline: a non-profiled preprocessing
comparison to test whether WST recovers correlation where the existing
first-order models do not. The external claim is that WST survives random delay
and clock jitter where re-alignment and spectral baselines fail (see
`docs/SIDE-CHANNEL-RISK.md` section 3). It is author-reported and not reproduced
here; no WST result is claimed and no trace experiment has been run against this
repository.

The object is limited to the official Zenodo artifact: record 18681117,
`ml-kem-512_unprotected.h5`, MD5 `27cfc748b69b2a6b12a94ca82f002995`, official
size 623,944,392 B per C6. The tampered local copy (750,572,232 B, MD5
`9fe14e66f7dc010ed91d43d750b4d100`) is not an allowed object for this baseline.

## Boundary for external use

> 本次为公开数据集的基线标定（Calibration）；物理自采环境标定原计划 Q4 2026，因 CH340G 5V 电平不匹配阻塞，已延期，待更换 CP2102/FT232 后重排。
>
> This is a calibration on a public dataset. Calibration of the physical acquisition environment, originally scheduled for Q4 2026, is deferred: the CH340G 5V level mismatch blocks the target link, pending CP2102/FT232 replacement.
