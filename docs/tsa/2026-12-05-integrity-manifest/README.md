# 2026-12-05 — §11.9 integrity baseline re-anchor

Issue: #860 (follows #858). Token: **lg-118**. TSA: FreeTSA, `Dec  5 13:58:43 2026 GMT`, serial `0x0B1547EE`.

## What was wrong

`docs/tsa/2026-06-08/test_INTEGRITY-MANIFEST.json.tsr` anchors a manifest that no longer exists at that path. Its imprint is
`72db0116cf15ee0187ad6b58753aca0931827d16b13adc9fc62f672aad91225b`, which matches **none** of the tracked versions
(`835fa421` 2026-07-06, `9944506e` 2026-09-05..2026-10-28, `f65aa6ae` current). The 2026-06-08 bytes were therefore
never committed on this path, and cannot be reconstructed from history.

The old token is **not** broken. Verified against its own request file, it returns `Verification: OK`. It simply points at
a different object. Both statements are recorded here because collapsing them into "verification failed" would make the
next reader think the signature is bad.

## What this package does

`lg-118` timestamps `test/INTEGRITY-MANIFEST.json` as committed in `aa7d60d` (211 B, `f65aa6aeaa082e90…`).
The manifest in that commit asserts `www/crypto/ml-kem-768.js` = `a0a042b6b442e529…` (51562 B),
so the chain is: token → manifest bytes → module hash → the file itself, each hop independently checkable.

`SHA256SUMS` lists both objects for convenience and is **not** covered by this token. Nothing here claims it is.

## Negative control (run before minting)

    openssl ts -verify -in docs/tsa/2026-06-08/test_INTEGRITY-MANIFEST.json.tsr \
      -data test/INTEGRITY-MANIFEST.json \
      -CAfile docs/tsa/2026-09-06-vwz-rank2/freetsa-root-ca.pem

    Verification: FAILED
    ts_check_imprints: message imprint mismatch   (exit 1)

Positive control on the same old token, against its own request:

    openssl ts -verify -in docs/tsa/2026-06-08/test_INTEGRITY-MANIFEST.json.tsr \
      -queryfile docs/tsa/2026-06-08/test_INTEGRITY-MANIFEST.json.tsq \
      -CAfile docs/tsa/2026-09-06-vwz-rank2/freetsa-root-ca.pem

    Verification: OK   (exit 0)

## Transfer note (why the token is over the object, not over SHA256SUMS)

Two requests were sent to `http://freetsa.org/tsr` for `SHA256SUMS`. The first returned HTTP 200 with a body truncated at
1,098 B; the second stalled and returned 0 B. A truncated token verifies as `FAILED`, which is indistinguishable from a
real mismatch unless the body length is checked — `openssl ts -reply` on a 1,098-byte file parses nothing.

The token kept here is the earlier, complete one (4,644 B) over the manifest file itself, which verifies `OK`. The
house convention stamps `SHA256SUMS`; this package departs from it for that reason, and says so here instead of
pretending the two shapes are equivalent.

## Discarded requests (deleted, recorded here)

Two requests for a token over `SHA256SUMS` were sent to the same TSA and then discarded. Neither is part of this
package; both were removed from the tree, and these are their hashes:

| file | bytes | sha256 | why discarded |
|---|---:|---|---|
| `lg-118-integrity-manifest-SHA256SUMS.tsq` | 70 | `d4a5ea0815606833234bace6675bf22c0dd9e2c71d8033859c68b9904850ad3a` | request whose reply never arrived intact |
| `lg-118-integrity-manifest-SHA256SUMS.tsr` | 1098 | `40b456fe03d3713b280d85024a26dcd67908ebcdaa7ee588d364cf648e138502` | truncated reply (HTTP 200, body cut at 1,098 B); `openssl ts -verify` reports FAILED on it |

A truncated token fails verification the same way a forged one would, so the byte count has to be checked before the
result is believed.

## Claim boundary

The token proves the manifest existed in this form at 2026-12-05T13:58:43Z. It does not prove the module hash inside was
correct before that, and it does not re-sign the 2026-06-08 token.
