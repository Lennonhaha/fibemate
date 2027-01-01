# 2027-01-02 — §11.9 integrity baseline re-anchor

PR: #1157 (`release/v3.3.7-packaging`). Token: **lg-120**. TSA: FreeTSA, `Jan  1 22:21:43.564 2027 GMT` (2027-01-02 06:21 CST), serial `0x0B51DA4F`.

## What was wrong

The packaging commit (`a1eec15c`) added JSDoc to `packages/pqc-kem/src/ml-kem-768.js` (42/42,
`strippedEqual=true`, no logic change), and the ct-census bundle rebuild (`f66bc2c3`) regenerated
`www/crypto/ml-kem-768.js` from `f3258f95deb377df…` (52397 B) to `e8edb5b1ba55dc95…` (54861 B).
The committed §11.9 baseline still asserted the pre-rebuild hash, so the integrity gate failed and
the downstream suites cascaded; the coverage floor was never measured.

`lg-119` is **not** broken. Verified against its own request file it returns `Verification: OK`;
against the refreshed manifest its imprint mismatches. The object moved, not the signature. Both
statements are recorded here because collapsing them into "verification failed" would make the next
reader think the signature is bad.

## What this package does

`lg-120` timestamps `test/INTEGRITY-MANIFEST.json` as committed in `ef85081a` (211 B,
`7382c50b858b9fa2…`). The refresh (`node test/test-fibemate.js --update-baseline`) changed only the
hash and timestamp fields; algorithm `SHA-256` and standard `FIPS 140-3 Section 11.9` are unchanged.
It was authorized by the maintainer's break-glass audit line on PR #1157 — scoped to this PR, not an
independent third-party audit; independent review is still owed.

The manifest asserts `www/crypto/ml-kem-768.js` = `e8edb5b1ba55dc95…` (54861 B), so the chain is:
token → manifest bytes → module hash → the file itself, each hop independently checkable. The
rebuilt `www/demo/ml-kem-768.js` is byte-identical to this bundle but is not a separate manifest key.

`SHA256SUMS` lists both objects for convenience and is **not** covered by this token. Nothing here
claims it is.

## Negative control (run before minting)

    openssl ts -verify -in docs/tsa/2026-12-27-integrity-manifest/lg-119-integrity-manifest.tsr \
      -data test/INTEGRITY-MANIFEST.json \
      -CAfile docs/tsa/2026-09-06-vwz-rank2/freetsa-root-ca.pem

    Verification: FAILED
    ts_check_imprints: message imprint mismatch   (exit 1)

Positive control on the same old token, against its own request:

    openssl ts -verify -in docs/tsa/2026-12-27-integrity-manifest/lg-119-integrity-manifest.tsr \
      -queryfile docs/tsa/2026-12-27-integrity-manifest/lg-119-integrity-manifest.tsq \
      -CAfile docs/tsa/2026-09-06-vwz-rank2/freetsa-root-ca.pem

    Verification: OK   (exit 0)

## Positive control (new token)

    openssl ts -verify -in docs/tsa/2027-01-02-integrity-manifest/lg-120-integrity-manifest.tsr \
      -data test/INTEGRITY-MANIFEST.json \
      -CAfile docs/tsa/2026-09-06-vwz-rank2/freetsa-root-ca.pem

    Verification: OK   (exit 0)

`-queryfile` against `lg-120-integrity-manifest.tsq` also returns `OK`, and an independent hexdump
extraction of the reply's message imprint equals `sha256(test/INTEGRITY-MANIFEST.json)`
(`7382c50b858b9fa2…`).

## Issuance

    openssl ts -query -data test/INTEGRITY-MANIFEST.json -sha256 -no_nonce -cert \
      -out docs/tsa/2027-01-02-integrity-manifest/lg-120-integrity-manifest.tsq
    curl -sS -H 'Content-Type: application/timestamp-query' \
      --data-binary @docs/tsa/2027-01-02-integrity-manifest/lg-120-integrity-manifest.tsq \
      https://freetsa.org/tsr -o docs/tsa/2027-01-02-integrity-manifest/lg-120-integrity-manifest.tsr

HTTP 200; the reply (4652 B) parses as a `TimeStampResp` with `Status: Granted`. The request is 59 B.
Following the `lg-118` convention, the token covers the manifest file itself rather than
`SHA256SUMS`: both lines of `SHA256SUMS` are determined by the manifest — one is the manifest's own
hash, the other is the module hash the manifest records — so stamping the manifest binds the same
bytes with one hop fewer, not with less evidence.

## Claim boundary

The token proves the manifest existed in this form at 2027-01-01T22:21:43Z (2027-01-02 06:21 CST).
It does not prove the module hash inside was correct before that, and it does not re-sign `lg-119` or
any earlier token. The baseline refresh is a break-glass re-anchor under the maintainer's audit line,
not an independent audit of the module.
