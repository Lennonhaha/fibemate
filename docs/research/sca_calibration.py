#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Reproduce the two SCA calibration figures from the public ML-KEM-512 dataset.

Usage:
    python docs/research/sca_calibration.py --data /path/to/ml-kem-512_unprotected.h5

The dataset is Zenodo record 18681117, file md5 27cfc748b69b2a6b12a94ca82f002995.
Requires h5py, numpy, scipy and matplotlib.
"""

import argparse
import json
import os

import h5py
import matplotlib
import numpy as np

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from scipy import stats as st

WIN = (1840, 2160)          # 320 samples around the 9.99 us peak
JIT_WIN = (1300, 2500)      # window used for the jitter estimate
LAGS = range(-4, 5)
SEED = 20261212
PERM_SEED = 20261213
N_PERM = 200
N_PERM_TRACES = 2000

BLUE = "#1f6feb"
ORANGE = "#d29922"


def window_stats(f, group, a, b):
    x = f[f"{group}/traces"][:, a:b].astype(np.float64)
    return x.mean(axis=0), x.var(axis=0, ddof=1)


def shift_of(x, ref):
    """Sub-sample shift of one trace against a reference waveform."""
    x = x.astype(np.float64)
    x = x - x.mean()
    r = ref - ref.mean()
    n = len(x)
    cs = []
    for lag in LAGS:
        if lag >= 0:
            a, b = x[lag:], r[: n - lag]
        else:
            a, b = x[: n + lag], r[-lag:]
        denom = np.sqrt((a * a).sum() * (b * b).sum())
        cs.append(float((a * b).sum() / denom) if denom > 0 else 0.0)
    cs = np.array(cs)
    k = int(np.argmax(cs))
    if k == 0 or k == len(cs) - 1:
        return float(list(LAGS)[k]), float(cs[k])
    y0, y1, y2 = cs[k - 1], cs[k], cs[k + 1]
    den = y0 - 2 * y1 + y2
    delta = 0.5 * (y0 - y2) / den if den != 0 else 0.0
    delta = float(np.clip(delta, -0.5, 0.5))
    return float(list(LAGS)[k] + delta), float(cs[k])


def ecdf(ax, arr, label, color):
    xs = np.sort(arr)
    ys = np.arange(1, len(xs) + 1) / len(xs)
    ax.step(xs, ys, where="post", color=color, lw=1.6, label=label)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default=os.environ.get("SCA_DATA", ""), help="path to ml-kem-512_unprotected.h5")
    ap.add_argument("--out-dir", default=os.path.dirname(os.path.abspath(__file__)))
    args = ap.parse_args()
    if not args.data or not os.path.exists(args.data):
        raise SystemExit("pass --data /path/to/ml-kem-512_unprotected.h5")

    out = {}
    with h5py.File(args.data, "r") as f:
        n_f = f["fixed/traces"].shape[0]
        n_r = f["random/traces"].shape[0]
        mf, vf = window_stats(f, "fixed", *WIN)
        mr, vr = window_stats(f, "random", *WIN)
    n = np.array([n_f, n_r], dtype=np.float64)
    se = np.sqrt(vf / n[0] + vr / n[1])
    t = (mf - mr) / se
    k = int(np.argmax(np.abs(t)))
    sample = WIN[0] + k
    t_us = np.arange(WIN[0], WIN[1]) * 0.005
    delta = mf - mr
    pp = float(mf.max() - mf.min())
    out["window"] = {"first": WIN[0], "last": WIN[1] - 1, "points": WIN[1] - WIN[0],
                     "time_us": [WIN[0] * 0.005, (WIN[1] - 1) * 0.005]}
    out["n_per_group"] = [int(n_f), int(n_r)]
    out["max_abs_t"] = float(np.abs(t[k]))
    out["max_t_sample"] = int(sample)
    out["max_t_time_us"] = round(sample * 0.005, 4)
    out["delta_at_peak"] = float(delta[k])
    out["se_at_peak"] = float(se[k])
    out["window_peak_to_peak"] = pp
    out["delta_fraction_of_pp"] = float(abs(delta[k]) / pp)

    # Jitter control: 500 traces per group, same seed as the archived run.
    with h5py.File(args.data, "r") as f:
        fx = f["fixed/traces"][:, JIT_WIN[0]:JIT_WIN[1]]
        rn = f["random/traces"][:, JIT_WIN[0]:JIT_WIN[1]]
    ref_f = fx.mean(axis=0).astype(np.float64)
    ref_r = rn.mean(axis=0).astype(np.float64)
    rng = np.random.default_rng(SEED)
    idx_f = rng.choice(fx.shape[0], 500, replace=False)
    idx_r = rng.choice(rn.shape[0], 500, replace=False)
    af = np.array([shift_of(fx[i], ref_f)[0] for i in idx_f])
    ar = np.array([shift_of(rn[i], ref_r)[0] for i in idx_r])
    ks = st.ks_2samp(af, ar)
    welch = st.ttest_ind(af, ar, equal_var=False)
    med_diff = float(np.median(af) - np.median(ar))
    out["jitter"] = {
        "sample": "500 traces per group, seed 20261212",
        "fixed_mean": float(af.mean()), "fixed_sd": float(af.std(ddof=1)),
        "random_mean": float(ar.mean()), "random_sd": float(ar.std(ddof=1)),
        "fixed_median": float(np.median(af)), "random_median": float(np.median(ar)),
        "median_diff_samples": med_diff,
        "median_diff_ps": med_diff * 5.0 * 1000.0,
        "ks_p": float(ks.pvalue), "ks_stat": float(ks.statistic),
        "welch_p": float(welch.pvalue), "welch_t": float(welch.statistic),
    }

    # Label-permutation null for max |t| in the same window.
    rng2 = np.random.default_rng(PERM_SEED)
    with h5py.File(args.data, "r") as f:
        xf = f["fixed/traces"][:, WIN[0]:WIN[1]].astype(np.float32)
        xr = f["random/traces"][:, WIN[0]:WIN[1]].astype(np.float32)
    sel_f = rng2.choice(xf.shape[0], N_PERM_TRACES, replace=False)
    sel_r = rng2.choice(xr.shape[0], N_PERM_TRACES, replace=False)
    pooled = np.vstack([xf[sel_f], xr[sel_r]]).astype(np.float64)
    null = np.empty(N_PERM)
    m = N_PERM_TRACES
    for b in range(N_PERM):
        perm = rng2.permutation(2 * m)
        a = pooled[perm[:m]]
        c = pooled[perm[m:]]
        ma, va = a.mean(axis=0), a.var(axis=0, ddof=1)
        mc, vc = c.mean(axis=0), c.var(axis=0, ddof=1)
        tt = (ma - mc) / np.sqrt(va / m + vc / m)
        null[b] = np.abs(tt).max()
    p_perm = (1.0 + float((null >= out["max_abs_t"]).sum())) / (N_PERM + 1)
    out["permutation"] = {
        "permutations": N_PERM, "traces_per_group": N_PERM_TRACES,
        "null_median": float(np.median(null)),
        "null_p95": float(np.percentile(null, 95)),
        "null_p99": float(np.percentile(null, 99)),
        "null_max": float(null.max()),
        "p_value": p_perm,
    }

    # Figure 1: t above, difference with a two-standard-error band below.
    fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(10, 6.6), sharex=True,
                                   gridspec_kw={"height_ratios": [2, 1]})
    ax1.plot(t_us, t, color=BLUE, lw=1.2)
    ax1.axhline(4.5, color="0.45", ls="--", lw=0.9)
    ax1.axhline(-4.5, color="0.45", ls="--", lw=0.9)
    ax1.text(t_us[3], 5.1, "|t| = 4.5", color="0.35", fontsize=8)
    ax1.axvline(sample * 0.005, color=ORANGE, ls=":", lw=1.0)
    ax1.annotate("t = %.2f at %.2f us\n(max |t|)" % (t[k], out["max_t_time_us"]),
                 xy=(sample * 0.005, t[k]), xytext=(sample * 0.005 - 0.62, t[k] * 0.42),
                 fontsize=8, color="0.2",
                 arrowprops={"arrowstyle": "->", "lw": 0.8, "color": "0.3"})
    ax1.set_ylim(-20, 20)
    ax1.set_ylabel("Welch t (fixed vs random)")
    ax1.set_title("Welch t over samples 1840-2159 (9.20-10.80 us), 320 points, n = 10,000/group", fontsize=10)
    ax2.fill_between(t_us, delta - 2 * se, delta + 2 * se, color=BLUE, alpha=0.22, lw=0, label="+/-2 SE")
    ax2.plot(t_us, delta, color=BLUE, lw=1.2)
    ax2.axhline(0, color="0.6", lw=0.8)
    ax2.set_xlabel("time (us)")
    ax2.set_ylabel("delta mean (a.u.)")
    ax2.legend(loc="upper right", fontsize=7, frameon=False)
    ax2.set_xlim(t_us[0], t_us[-1])
    ax2.text(0.01, 0.10,
             "peak delta = %.2f a.u. (%.1f%% of %.1f a.u. window range)"
             % (out["delta_at_peak"], 100 * out["delta_fraction_of_pp"], pp),
             transform=ax2.transAxes, fontsize=8, color="0.15",
             bbox={"facecolor": "white", "alpha": 0.75, "edgecolor": "none", "pad": 1.5})
    fig.tight_layout()
    f1 = os.path.join(args.out_dir, "sca-calibration-t-peak-1998.png")
    fig.savefig(f1, dpi=160)
    plt.close(fig)

    # Figure 2: ECDF overlay of the two shift distributions.
    fig, ax = plt.subplots(figsize=(8, 5.2))
    ecdf(ax, af, "fixed (n = 500)", BLUE)
    ecdf(ax, ar, "random (n = 500)", ORANGE)
    ax.set_xlabel("per-trace shift vs group-mean waveform (samples)")
    ax.set_ylabel("ECDF")
    ax.set_xlim(-0.5, 0.5)
    ax.set_ylim(0, 1.02)
    ax.grid(alpha=0.25, lw=0.6)
    ax.legend(loc="upper left", fontsize=8, frameon=False)
    ax.text(0.98, 0.05,
            "KS p = %.3f\nWelch p = %.3f\nmedian diff = %.4f samples (%.0f ps)"
            % (out["jitter"]["ks_p"], out["jitter"]["welch_p"],
               out["jitter"]["median_diff_samples"], out["jitter"]["median_diff_ps"]),
            transform=ax.transAxes, ha="right", fontsize=8, color="0.2")
    fig.text(0.01, 0.01, "+/-0.25 samples is the estimator range, not a physical jitter bound.",
             fontsize=7, color="0.4")
    fig.tight_layout(rect=(0, 0.03, 1, 1))
    f2 = os.path.join(args.out_dir, "sca-calibration-jitter-ks.png")
    fig.savefig(f2, dpi=160)
    plt.close(fig)

    with open(os.path.join(args.out_dir, "sca-calibration-20261212.json"), "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=1)
    print(json.dumps({k: out[k] for k in ("max_abs_t", "max_t_sample", "delta_at_peak",
                                          "delta_fraction_of_pp", "jitter", "permutation")},
                     ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
