# SCA calibration baseline: statistical engine

**Date.** 2026-12-12
**Data.** Zenodo record [18681117](https://zenodo.org/records/18681117), `ml-kem-512_unprotected.h5`, MD5 `27cfc748b69b2a6b12a94ca82f002995`. Public dataset; no physical acquisition was performed for this baseline.
**Status.** Calibration of the analysis engine only. The acquisition pipeline is not calibrated here.

## Positive capture

The fixed-vs-random Welch t-test on the official artifact reproduces a stable group difference:

- max `|t| = 17.91` at sample 1998 (9.99 µs)
- 64 samples above 4.5, 49 above 5, 35 above 6, 4 above 10
- zero-variance samples: 0
- the peak is a single-sample comb (half-max width 1 sample), not a plateau

![Welch t across the trace, with the 9.99 µs peak](sca-calibration-t-peak-1998.png)

This demonstrates that the engine can detect a difference of this magnitude at n = 10,000 per group.

## Negative control

A jitter control on 500 traces per group estimates each trace's sub-sample shift against its group mean (normalized cross-correlation, integer lags plus parabolic interpolation):

- fixed: mean +0.0028, sd 0.1265, p01/p99 -0.2313/+0.2277
- random: mean +0.0052, sd 0.1260, p01/p99 -0.2167/+0.2292
- Kolmogorov-Smirnov `p = 0.960`; Welch `p = 0.764`

![Distribution of per-trace timing shifts](sca-calibration-jitter-ks.png)

The two distributions are indistinguishable, so capture jitter and constant timing offset do not explain the t-peak.

## What this establishes, and what it does not

- The engine detects a real between-group difference of this size and is not driven by jitter or misalignment.
- The difference is not explained by first-order HW, HD, Montgomery, or bit-reversal models: a 4,896-model CPA sweep peaks at `|r| = 0.1303`, below the multiple-comparison null of 0.137 (see the [case study](finding-the-truth-in-a-750mb-dataset.md)).
- No key-recovery claim is made, and no statement is made about other datasets, devices, or implementations.
- The physical acquisition environment (oscilloscope, target board, probe, alignment) is not characterized by this baseline.

## Boundary for external use

> 本次为公开数据集的基线标定（Calibration），物理自采环境标定待 Q4 2026 执行。
>
> This is a calibration on a public dataset. Calibration of the physical acquisition environment is scheduled for Q4 2026.
