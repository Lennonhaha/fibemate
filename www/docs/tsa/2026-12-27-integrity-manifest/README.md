# 2026-12-27 — §11.9 integrity baseline re-anchor

Issue: #1093 (PR #1094). Token: **lg-119**. TSA: FreeTSA, `Dec 27 08:36:41.865 2026 GMT`, serial `0x0B2C5A1B`.

## What was wrong

The encapsulate publicKey length guard (`2d57a19f`) changed `packages/pqc-kem/src/ml-kem-768.js`, and the
ct-census bundle rebuild (`acd41b66`) regenerated `www/crypto/ml-kem-768.js` from `a0a042b6b442e529…` (51562 B)
to `f3258f95deb377df…` (52397 B). The committed §11.9 baseline still asserted the pre-rebuild hash, so the
integrity gate failed and the downstream suites cascaded; the coverage floor was never measured.

`lg-118` is **not** broken. Verified against its own request file it returns `Verification: OK`; against the
refreshed manifest its imprint mismatches. The object moved, not the signature. Both statements are recorded
here because collapsing them into "verification failed" would make the next reader think the signature is bad.

## What this package does

`lg-119` timestamps `test/INTEGRITY-MANIFEST.json` as committed in `b3c3572f` (211 B, `ad216d9cc5d51e13…`).
The refresh (`node test/test-fibemate.js --update-baseline`) changed only the hash and timestamp fields;
algorithm `SHA-256` and standard `FIPS 140-3 Section 11.9` are unchanged. It was authorized by the maintainer's
break-glass audit line on PR #1094 — scoped to this PR, not an independent third-party audit; independent
review is still owed.

The manifest asserts `www/crypto/ml-kem-768.js` = `f3258f95deb377df…` (52397 B), so the chain is:
token → manifest bytes → module hash → the file itself, each hop independently checkable.

`SHA256SUMS` lists both objects for convenience and is **not** covered by this token. Nothing here claims it is.

## Negative control (run before minting)

    openssl ts -verify -in docs/tsa/2026-12-05-integrity-manifest/lg-118-integrity-manifest.tsr \
      -data test/INTEGRITY-MANIFEST.json \
      -CAfile docs/tsa/2026-09-06-vwz-rank2/freetsa-root-ca.pem

    Verification: FAILED
    ts_check_imprints: message imprint mismatch   (exit 1)

Positive control on the same old token, against its own request:

    openssl ts -verify -in docs/tsa/2026-12-05-integrity-manifest/lg-118-integrity-manifest.tsr \
      -queryfile docs/tsa/2026-12-05-integrity-manifest/lg-118-integrity-manifest.tsq \
      -CAfile docs/tsa/2026-09-06-vwz-rank2/freetsa-root-ca.pem

    Verification: OK   (exit 0)

## Positive control (new token)

    openssl ts -verify -in docs/tsa/2026-12-27-integrity-manifest/lg-119-integrity-manifest.tsr \
      -data test/INTEGRITY-MANIFEST.json \
      -CAfile docs/tsa/2026-09-06-vwz-rank2/freetsa-root-ca.pem

    Verification: OK   (exit 0)

`-queryfile` against `lg-119-integrity-manifest.tsq` also returns `OK`, and an independent hexdump extraction of
the reply's message imprint equals `sha256(test/INTEGRITY-MANIFEST.json)` (`ad216d9cc5d51e13…`).

## Issuance

    openssl ts -query -data test/INTEGRITY-MANIFEST.json -sha256 -no_nonce -cert \
      -out docs/tsa/2026-12-27-integrity-manifest/lg-119-integrity-manifest.tsq
    curl -sS -H 'Content-Type: application/timestamp-query' \
      --data-binary @docs/tsa/2026-12-27-integrity-manifest/lg-119-integrity-manifest.tsq \
      https://freetsa.org/tsr -o docs/tsa/2026-12-27-integrity-manifest/lg-119-integrity-manifest.tsr

HTTP 200; the reply (4651 B) parses as a `TimeStampResp` with `Status: Granted`. The request is 59 B.
Following the `lg-118` convention, the token covers the manifest file itself rather than `SHA256SUMS`: both
lines of `SHA256SUMS` are determined by the manifest — one is the manifest's own hash, the other is the module
hash the manifest records — so stamping the manifest binds the same bytes with one hop fewer, not with less
evidence.

## Claim boundary

The token proves the manifest existed in this form at 2026-12-27T08:36:41Z. It does not prove the module hash
inside was correct before that, and it does not re-sign `lg-118` or the 2026-06-08 token. The baseline refresh
is a break-glass re-anchor under the maintainer's audit line, not an independent audit of the module.
