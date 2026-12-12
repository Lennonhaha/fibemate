# SPDX-License-Identifier: GPL-3.0-only
# cpa_10k.py - first-order CPA at n=10,000 on the official Zenodo artifact.
#
# Purpose: the n=2,000 sweep (cpa-models-v2-20261212.json) peaked at |r|=0.1303
# against an analytic null of 0.137. The null scales as 1/sqrt(n), so at n=10,000
# it drops to ~0.061 and the same peak either survives (candidate) or decays
# (no first-order recovery). This script decides which.
#
# Contract (AGENTS.md "verifier shape rule"):
#   - print SHAPE CHECK: OK plus every count before any conclusion number
#   - a shape failure exits 1 and prints NO CONCLUSION, never a number
#   - the null is empirical (label permutation) and the analytic value is
#     reported next to it as a cross-check, never instead of it
#
# Run: python cpa_10k.py --traces 10000 --perms 6

import argparse
import json
import os
import time

import h5py
import numpy as np
from kyber_py.ml_kem import ML_KEM_512 as K

P = r"D:\FIBEMATE\_data\mlkem-sca\ml-kem-512_unprotected.h5"
Q = 3329
R = 2285          # 2^16 mod q
R2 = 1353         # R^2 mod q
HW = np.array([bin(i).count("1") for i in range(4096)], dtype=np.int16)
S_CACHE = None   # set in main(), keyed by dataset basename
NAMES_CACHE = None


def hw(x):
    return HW[x & 0xFFF]


def mont(x, f):
    return HW[(x * f) % Q]


def hd(a, b):
    return HW[(a ^ b) & 0xFFF]


def hdprev(x):
    prev = np.empty_like(x)
    prev[0] = 0
    prev[1:] = x[:-1]
    return HW[(x ^ prev) & 0xFFF]


def build(row):
    sk = bytes(row[0:1632])
    ct = bytes(row[1632:2400])
    dk = sk[:384 * K.k]
    n = K.k * K.du * 32
    c1, c2 = ct[:n], ct[n:]
    u = K.M.decode_vector(c1, K.k, K.du).decompress(K.du)
    v = K.R.decode(c2, K.dv).decompress(K.dv)
    s_hat = K.M.decode_vector(dk, K.k, 12, is_ntt=True)
    u_hat = u.to_ntt()
    prod = s_hat.dot(u_hat)
    w = v - prod.from_ntt()
    m = w.compress(1).encode(1)

    up = [np.array(p.coeffs, dtype=np.int64) % Q for p in u._data[0]]
    uh = [np.array(p.coeffs, dtype=np.int64) % Q for p in u_hat._data[0]]
    pr = np.array(prod.coeffs, dtype=np.int64) % Q
    ww = np.array(w.coeffs, dtype=np.int64) % Q
    mb = np.frombuffer(m, dtype=np.uint8).astype(np.int64)

    names = []
    vals = []

    def add(name, v):
        names.append(name)
        vals.append(v)

    for j in range(2):
        for i in range(256):
            add("hw:uhat%d.c%d" % (j, i), hw(uh[j][i]))
        for i in range(256):
            add("mont:uhat%d.c%d" % (j, i), mont(uh[j][i], R))
        for i in range(256):
            add("mont2:uhat%d.c%d" % (j, i), mont(uh[j][i], R2))
        for i in range(256):
            add("hd:u%d->uhat%d.c%d" % (j, j, i), hd(up[j][i], uh[j][i]))
        for i in range(256):
            add("hdprev:uhat%d.c%d" % (j, i), hdprev(uh[j])[i])
    for i in range(256):
        add("hw:prod.c%d" % i, hw(pr[i]))
    for i in range(256):
        add("mont:prod.c%d" % i, mont(pr[i], R))
    for i in range(256):
        add("hdprev:prod.c%d" % i, hdprev(pr)[i])
    for i in range(256):
        add("hw:w.c%d" % i, hw(ww[i]))
    for i in range(256):
        add("mont:w.c%d" % i, mont(ww[i], R))
    for i in range(256):
        add("hdprev:w.c%d" % i, hdprev(ww)[i])
    for i in range(256):
        add("hd:uhat0->prod.c%d" % i, hd(uh[0][i], pr[i]))
    for i in range(256):
        add("hd:uhat1->prod.c%d" % i, hd(uh[1][i], pr[i]))
    for i in range(256):
        add("hd:prod->w.c%d" % i, hd(pr[i], ww[i]))
    for i in range(32):
        add("hw:m.b%d" % i, hw(mb[i]))
    return names, np.array(vals, dtype=np.int16)


def load_signals(f, n):
    if os.path.exists(S_CACHE) and os.path.exists(NAMES_CACHE):
        S = np.load(S_CACHE)
        with open(NAMES_CACHE, "r", encoding="utf-8") as fh:
            names = json.load(fh)
        if S.shape[0] >= n and len(names) == S.shape[1]:
            print("signals: cache hit", S.shape, flush=True)
            return S[:n], names
    inputs = f["fixed/inputs"][0:n]
    t0 = time.time()
    rows = []
    names = None
    for i, row in enumerate(inputs):
        names, v = build(row)
        rows.append(v)
        if (i + 1) % 1000 == 0:
            print("  signals %d/%d  %.1fs" % (i + 1, n, time.time() - t0), flush=True)
    S = np.stack(rows)
    np.save(S_CACHE, S)
    with open(NAMES_CACHE, "w", encoding="utf-8") as fh:
        json.dump(names, fh)
    return S, names


def standardise_traces(f, n, block=500):
    """Two-pass per-sample mean/sd, streamed by row block (memory-safe)."""
    T = f["fixed/traces"].shape[1]
    s1 = np.zeros(T, dtype=np.float64)
    s2 = np.zeros(T, dtype=np.float64)
    done = 0
    while done < n:
        e = min(done + block, n)
        x = f["fixed/traces"][done:e, :].astype(np.float64)
        s1 += x.sum(0)
        s2 += (x * x).sum(0)
        done = e
    mean = s1 / n
    var = s2 / n - mean * mean
    var[var < 0] = 0.0
    sd = np.sqrt(var)
    zero = int((sd == 0).sum())
    sd[sd == 0] = 1.0
    return mean, sd, zero


def sweep(f, n, Y, mean, sd, names, blocksize, track_top, t0):
    T = len(mean)
    C = Y.shape[1]
    pmax = np.full(C, -1.0, dtype=np.float32)
    parg = np.zeros(C, dtype=np.int64)
    tops = []
    gmax = -1.0
    gsample = -1
    gsignal = -1
    for s in range(0, T, blocksize):
        e = min(s + blocksize, T)
        xb = f["fixed/traces"][0:n, s:e].astype(np.float32)
        xb -= mean[s:e].astype(np.float32)
        xb /= sd[s:e].astype(np.float32)
        rb = np.abs((xb.T @ Y) / n)
        m = rb.max(0)
        a = rb.argmax(0)
        upd = m > pmax
        pmax[upd] = m[upd]
        parg[upd] = a[upd] + s
        gi = int(np.argmax(rb))
        bi, bj = np.unravel_index(gi, rb.shape)
        if rb[bi, bj] > gmax:
            gmax = float(rb[bi, bj])
            gsample = int(bi + s)
            gsignal = int(bj)
        if track_top:
            k = min(50, rb.size)
            flat = np.argpartition(rb.ravel(), -k)[-k:]
            for idx in flat:
                i, j = np.unravel_index(idx, rb.shape)
                tops.append((float(rb[i, j]), int(i + s), int(j)))
        print("  block %5d-%5d  %.1fs  max_so_far=%.4f"
              % (s, e, time.time() - t0, gmax), flush=True)
    del pmax, parg, rb
    tops.sort(reverse=True)
    return gmax, gsample, gsignal, tops


def main():
    global P, S_CACHE, NAMES_CACHE
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default=P)
    ap.add_argument("--traces", type=int, default=10000)
    ap.add_argument("--perms", type=int, default=6)
    ap.add_argument("--blocksize", type=int, default=2000)
    ap.add_argument("--seed", type=int, default=20261212)
    ap.add_argument("--out", default=r"D:\FIBEMATE\_data\mlkem-sca\cpa-10k-20261212.json")
    args = ap.parse_args()

    # The signal cache is keyed by dataset file name: a tampered copy must never
    # be able to reuse the official file's cached signals.
    P = args.data
    stem = os.path.splitext(os.path.basename(P))[0]
    S_CACHE = os.path.join(os.path.dirname(P), "_signals-%s.npy" % stem)
    NAMES_CACHE = os.path.join(os.path.dirname(P), "_signals-%s-names.json" % stem)

    t0 = time.time()
    with h5py.File(P, "r") as f:
        shape_tr = f["fixed/traces"].shape
        shape_in = f["fixed/inputs"].shape

        # ---------------------------------------------------------------- shape
        print("=== SHAPE CHECK ===")
        print("traces dataset      :", shape_tr, f["fixed/traces"].dtype)
        print("inputs dataset      :", shape_in, f["fixed/inputs"].dtype)
        if args.traces > shape_tr[0] or args.traces > shape_in[0]:
            print("SHAPE CHECK: FAIL - requested n exceeds dataset rows")
            print("NO CONCLUSION PRODUCED")
            raise SystemExit(1)
        if shape_in[1] != 2432:
            print("SHAPE CHECK: FAIL - input record must be 2432 bytes")
            print("NO CONCLUSION PRODUCED")
            raise SystemExit(1)

        S, names = load_signals(f, args.traces)
        n, C = S.shape
        T = shape_tr[1]
        if n != args.traces or C == 0 or T == 0:
            print("SHAPE CHECK: FAIL - signals matrix %s" % (S.shape,))
            print("NO CONCLUSION PRODUCED")
            raise SystemExit(1)

        mean, sd, zero_var = standardise_traces(f, n)
        print("signals             : %d x %d" % (n, C))
        print("samples per trace   : %d" % T)
        print("zero-variance samples: %d (expected 0)" % zero_var)
        print("analytic null  sqrt(2 ln(T*C)/n) = %.4f" % np.sqrt(2 * np.log(T * C) / n))
        print("SHAPE CHECK: OK")
        print("=== END SHAPE CHECK ===", flush=True)

        Y = S.astype(np.float32)
        Y -= Y.mean(0)
        sy = Y.std(0)
        sy[sy == 0] = 1.0
        Y /= sy

        print("[1/%d] observed sweep" % (args.perms + 1), flush=True)
        obs_max, obs_sample, obs_signal, tops = sweep(
            f, n, Y, mean, sd, names, args.blocksize, True, t0)

        nulls = []
        rng = np.random.default_rng(args.seed)
        for p in range(args.perms):
            perm = rng.permutation(n)
            Yp = Y[perm]
            t1 = time.time()
            print("[%d/%d] permutation null (seed %d)"
                  % (p + 2, args.perms + 1, args.seed), flush=True)
            tp = sweep(f, n, Yp, mean, sd, names, args.blocksize, False, t1)
            nulls.append(float(tp[0]))
            del Yp

        arr = np.array(nulls, dtype=np.float64)
        out = {
            "dataset": os.path.basename(P),
            "n_traces": int(n),
            "n_samples": int(T),
            "n_signals": int(C),
            "seed": int(args.seed),
            "n_permutations": int(args.perms),
            "analytic_null": round(float(np.sqrt(2 * np.log(T * C) / n)), 4),
            "observed_max_abs_r": round(float(obs_max), 4),
            "observed_signal": names[int(obs_signal)],
            "observed_sample": int(obs_sample),
            "observed_time_us": round(obs_sample * 0.005, 3),
            "null_perm_max_abs_r": [round(float(v), 4) for v in arr],
            "null_median": round(float(np.median(arr)), 4),
            "null_p95": round(float(np.percentile(arr, 95)), 4),
            "null_max": round(float(arr.max()), 4),
            "perm_p_value": round(float((arr >= obs_max).sum() + 1) / (len(arr) + 1), 4),
            "resolution_note": "p is bounded below by 1/(perms+1)",
            "top20": [
                {"signal": names[int(j)], "abs_r": round(v, 4), "sample": int(i),
                 "time_us": round(i * 0.005, 3)}
                for v, i, j in tops[:20]
            ],
            "elapsed_s": round(time.time() - t0, 1),
        }
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump(out, fh, ensure_ascii=False, indent=1)
        print(json.dumps(out, ensure_ascii=False, indent=1))
        print("=== VERDICT INPUTS ===")
        print("observed %.4f vs null_max %.4f (analytic %.4f)"
              % (obs_max, arr.max(), out["analytic_null"]))


if __name__ == "__main__":
    main()
