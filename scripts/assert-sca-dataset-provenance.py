#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
# assert-sca-dataset-provenance.py - reject a side-channel dataset whose inputs
# were rewritten, before any statistic is computed on it.
#
# Why: a local copy of the Zenodo 18681117 artifact had its inputs re-randomised
# while the traces were left intact. Every statistic computed on those inputs
# (profiling, CPA, key ranking) is meaningless, yet nothing in the file fails to
# open. The only cheap signal is provenance: file size, MD5, and which input
# bytes are actually constant inside the `fixed` group.
#
# Exit codes
#   0  dataset matches the published artifact
#   2  dataset is rejected (provenance mismatch)
#   1  shape/IO failure, or the assertion itself is malformed: no conclusion
#   3  self-test failed (the gate did not reject what it must reject)
#
# Shape rule: counts are printed before the verdict, and a shape failure prints
# NO CONCLUSION rather than a number.

import argparse
import hashlib
import sys

EXPECT_SIZE = 623_944_392
EXPECT_MD5 = "27cfc748b69b2a6b12a94ca82f002995"
INPUT_BYTES = 2432
GROUPS = ("fixed", "random")
TRACES = 10_000
SAMPLES = 28_600
# In the published artifact the `fixed` group holds a constant ML-KEM-512 secret
# vector s at bytes 0..767 and the implicit-rejection seed z at 1600..1631.
EXPECT_CONSTANT = ((0, 767), (1600, 1631))


def md5_of(path):
    h = hashlib.md5()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def ranges(idx):
    out = []
    for i in idx:
        if out and i == out[-1][1] + 1:
            out[-1] = (out[-1][0], i)
        else:
            out.append((i, i))
    return tuple(out)


def constant_ranges(path):
    import h5py
    import numpy as np

    with h5py.File(path, "r") as f:
        if "fixed/inputs" not in f:
            return None, "missing dataset fixed/inputs"
        d = f["fixed/inputs"]
        if d.shape[1] != INPUT_BYTES:
            return None, "fixed/inputs has %d columns, expected %d" % (
                d.shape[1], INPUT_BYTES)
        x = d[:].astype(np.float64)
    var = x.var(0)
    return ranges([i for i, v in enumerate(var) if v == 0.0]), None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data")
    ap.add_argument("--expect", choices=("pass", "reject"), default="pass")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--self-test-tampered", help="path to the tampered copy")
    args = ap.parse_args()

    if args.self_test:
        if not args.data or not args.self_test_tampered:
            print("self-test needs --data <official> and --self-test-tampered <file>")
            return 3
        import subprocess
        base = [sys.executable, __file__]
        r1 = subprocess.run(base + ["--data", args.data, "--expect", "pass"])
        r2 = subprocess.run(base + ["--data", args.self_test_tampered,
                                    "--expect", "reject"])
        ok = (r1.returncode == 0 and r2.returncode == 2)
        print("SELF-TEST: official=%d tampered=%d -> %s"
              % (r1.returncode, r2.returncode, "OK" if ok else "FAILED"))
        return 0 if ok else 3

    if not args.data:
        print("usage: --data <file.h5> [--expect pass|reject]")
        return 1

    import os
    size = os.path.getsize(args.data)
    print("=== SHAPE CHECK ===")
    print("file      :", args.data)
    print("size      : %d (published %d)" % (size, EXPECT_SIZE))

    # Cheap provenance signal first: a rewritten file grows before it lies.
    # This is a finding, not a shape failure, so the run continues and the
    # verdict stays a verdict.
    if size != EXPECT_SIZE:
        print("provenance: size differs from the published artifact")

    digest = md5_of(args.data)
    print("md5       : %s (published %s)" % (digest, EXPECT_MD5))

    got, err = constant_ranges(args.data)
    if err:
        print("SHAPE CHECK: FAIL -", err)
        print("NO CONCLUSION PRODUCED")
        return 1
    print("constant input-byte ranges in `fixed`: %s (expected %s)"
          % (list(got), list(EXPECT_CONSTANT)))
    print("=== END SHAPE CHECK ===")

    reasons = []
    if size != EXPECT_SIZE:
        reasons.append("size %d != %d" % (size, EXPECT_SIZE))
    if digest != EXPECT_MD5:
        reasons.append("md5 %s != %s" % (digest, EXPECT_MD5))
    if got != EXPECT_CONSTANT:
        reasons.append("fixed-group constant bytes %s != %s"
                       % (list(got), list(EXPECT_CONSTANT)))

    verdict = "pass" if not reasons else "reject"
    for r in reasons:
        print("  reason:", r)
    print("verdict: %s" % verdict)

    want = args.expect
    if want == "pass":
        return 0 if verdict == "pass" else 2
    return 2 if verdict == "reject" else 3


if __name__ == "__main__":
    sys.exit(main())
