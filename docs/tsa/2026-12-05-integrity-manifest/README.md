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

Two requests were sent to `http://freetsa.org/tsr` for `SHA256SUMS`. The first returned HTTP 200 with a 1,098 B body
that does not parse as a `TimeStampResp`: `openssl ts -reply` printed nothing and exited non-zero. Cutting the 4,644 B
token below at 1,098 B reproduces that failure with `asn1_d2i_read_bio: not enough data`, which means the DER
declares more bytes than the body carries. The second request returned 0 B and the connection reset.

Length is not the test. 219 of the 367 tokens in this tree are smaller than 1,100 B (the smallest is 941 B) and every
one of them parses; a cut body and a short complete one can have the same size. Parsing separates "not a token" from
"a token", and verification against the covered bytes is what turns a parse into a verdict.

The token kept here is the earlier, complete one (4,644 B) over the manifest file itself, which verifies `OK`. The
house convention stamps `SHA256SUMS`; this package departs from it because both lines of `SHA256SUMS` are determined by
the manifest — one is the manifest's own hash, the other is the module hash the manifest records — so stamping the
manifest binds the same bytes with one hop fewer, not with less evidence.

## Discarded requests (deleted, recorded here)

Two requests for a token over `SHA256SUMS` were sent to the same TSA and then discarded. Neither is part of this
package; both were removed from the tree, and these are their hashes:

| file | bytes | sha256 | why discarded |
|---|---:|---|---|
| `lg-118-integrity-manifest-SHA256SUMS.tsq` | 70 | `d4a5ea0815606833234bace6675bf22c0dd9e2c71d8033859c68b9904850ad3a` | request whose reply never arrived intact |
| `lg-118-integrity-manifest-SHA256SUMS.tsr` | 1098 | `40b456fe03d3713b280d85024a26dcd67908ebcdaa7ee588d364cf648e138502` | reply that does not parse as a `TimeStampResp` (HTTP 200, 1,098 B); `openssl ts -verify` reports FAILED on it |

A body that does not parse is not a token, and a failing verification cannot by itself say whether the bytes are wrong
or the object is; that is why the parse comes first here and the hash comparison second.

## Claim boundary

The token proves the manifest existed in this form at 2026-12-05T13:58:43Z. It does not prove the module hash inside was
correct before that, and it does not re-sign the 2026-06-08 token.
