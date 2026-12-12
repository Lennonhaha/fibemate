# SPDX-License-Identifier: GPL-3.0-only
# Does the n=2,000 peak survive at n=10,000 at the same coordinate?
# If the 0.1303 were signal, this exact (signal, sample) pair would keep it.
# If it were multiple-comparison noise, it collapses toward zero while some
# other coordinate takes the max.

import json

import h5py
import numpy as np

H5 = r"D:\FIBEMATE\_data\mlkem-sca\ml-kem-512_unprotected.h5"
S = np.load(r"D:\FIBEMATE\_data\mlkem-sca\_signals-10k.npy")
with open(r"D:\FIBEMATE\_data\mlkem-sca\_signals-10k-names.json", encoding="utf-8") as fh:
    NAMES = json.load(fh)
with open(r"D:\FIBEMATE\_data\mlkem-sca\cpa-models-v2-20261212.json", encoding="utf-8") as fh:
    OLD = json.load(fh)

N = 10000
idx = {n: i for i, n in enumerate(NAMES)}
pairs = [(t["signal"], t["sample"], t["abs_r"]) for t in OLD["top20"]]

Y = S[:N].astype(np.float32)
Y -= Y.mean(0)
sy = Y.std(0)
sy[sy == 0] = 1
Y /= sy

with h5py.File(H5, "r") as f:
    tr = f["fixed/traces"][:N, :].astype(np.float32)
    mean = tr.mean(0)
    sd = tr.std(0)
    sd[sd == 0] = 1
    tr -= mean
    tr /= sd
    out = []
    for name, sample, r2k in pairs:
        if name not in idx:
            continue
        r = float((tr[:, sample] @ Y[:, idx[name]]) / N)
        out.append({"signal": name, "sample": sample,
                    "abs_r_n2000": round(r2k, 4),
                    "r_n10000": round(r, 4)})

res = {"n": N, "pairs": out,
       "note": "same coordinate, both sample sizes; identical traces prefix"}
print(json.dumps(res, ensure_ascii=False, indent=1))
with open(r"D:\FIBEMATE\_data\mlkem-sca\cpa-persistence-20261212.json", "w", encoding="utf-8") as fh:
    json.dump(res, fh, ensure_ascii=False, indent=1)
