# INTEGRITY-MANIFEST — Software/Firmware Integrity Baseline

> FIPS 140-3 Section 11.9 — software/firmware integrity check
> Last updated: 2026-12-05

## What This Is

`test/INTEGRITY-MANIFEST.json` is the **committed integrity baseline** for the
ML-KEM-768 module that the test suite anchors against. It is **not** a runtime
file and it is **never overwritten by tests**.

```json
{
  "www/crypto/ml-kem-768.js": "a0a042b6b442e529b4e558910cdfba7b79af895cb0ddeb78c7dbd9828daa9999",
  "timestamp": "2026-12-05T11:50:48.890Z",
  "algorithm": "SHA-256",
  "standard": "FIPS 140-3 Section 11.9"
}
```

- **Key**: repository-relative path of the anchored module
- **Hash**: SHA-256 of the module file
- **Standard**: FIPS 140-3 §11.9 (software/firmware integrity)

## Why a Baseline (and not an Overwrite)

An earlier version of the test **rewrote** the manifest on every run — which
corrupted a timestamped evidence record and produced a "self-deceiving" success.
The correct FIPS semantics:

- Tests **compare** the live module hash against the committed baseline.
- On match → `完整性基线匹配: 模块未被篡改` (PASS).
- On mismatch → the test **fails** and prints both hashes. It does not write.
  Updating the baseline is a separate, explicit act (`--update-baseline`) whose
  diff a human reviews and commits — never a silent overwrite that counts
  itself as a pass.

The earlier version of Track 3b rewrote the baseline on mismatch and then
incremented `stats.passed`, so it could not report tampering: any module change
re-blessed itself. `scripts/check-integrity-manifest.cjs` now performs the same
comparison read-only, and CI runs it on every pull request (job
`integrity-manifest`, no path filter). See #858.

## Evidence Chain (RFC 3161 Timestamps)

The manifest is anchored by DigiCert RFC 3161 timestamps, stored in
`docs/tsa/`:

| Evidence | Location |
|---|---|
| Manifest TSR | `docs/tsa/2026-06-08/test_INTEGRITY-MANIFEST.json.tsr` |
| Manifest TSQ | `docs/tsa/2026-06-08/test_INTEGRITY-MANIFEST.json.tsq` |
| Module TSR (ML-KEM-768) | `docs/tsa/2026-06-08/ml-kem-768-td.js.tsr` |
| Test harness TSR | `docs/tsa/2026-06-08/test_test-fibemate.js.tsr` |
| Timestamp index | `docs/tsa/timestamp-manifest.json` (entry [142]) |

When the baseline hash legitimately changes (e.g. the module was upgraded to a
canonical NTT-domain implementation), a **new** timestamped evidence pair should
be generated for the updated manifest — the old evidence remains as history.

## How the Check Works

`test/test-fibemate.js` — Track 3b:

1. Reads `test/INTEGRITY-MANIFEST.json` (baseline)
2. Computes SHA-256 of `www/crypto/ml-kem-768.js`
3. Matches → PASS; mismatch → **FAIL** (exit 1), printing committed vs actual
   (compat fallback: legacy key `ml-kem-768-td.js` is honoured)

The same comparison runs without the test harness:

```bash
node scripts/check-integrity-manifest.cjs
```

Exit codes: `0` match, `1` drift, `2` the question could not be asked
(unreadable manifest, missing key, missing module, bad arguments). A `2` is not
a pass.

Run it:

```bash
node test/test-fibemate.js
```

Expected output (relevant lines):

```text
[INTEGRITY] Module hash:
  www/crypto/ml-kem-768.js SHA-256: a0a042b6b442e529...
完整性基线匹配: 模块未被篡改
Software/Firmware Integrity: ✓
```

## Updating the Baseline (Conscious Change Only)

1. Modify the module (`www/crypto/ml-kem-768.js`)
2. Run `node test/test-fibemate.js` → it now **fails** on the drift; that red is
   the point of the check
3. Run `node test/test-fibemate.js --update-baseline` → rewrites
   `test/INTEGRITY-MANIFEST.json` with the new hash + timestamp
4. Review the diff — the hash change must correspond to your intended change
5. Commit the module change and the manifest update, with the baseline update
   as its own commit so it stays auditable
6. Re-anchor with a new RFC 3161 timestamp pair via the TSA tooling — required,
   not optional: the existing pair describes the previous manifest bytes

## Related

- Production integrity monitoring: `scripts/integrity-check.sh` was retired on
  2026-12-21 (#1014). Its scan root `/opt/fibemate-full/www` no longer exists and
  its alert path only reached a revoked webhook, so it could not detect or
  report a change. Release artefacts are verified by the deploy assertions
  (`/health`, `check-live`, `check-site-versions`) and by this manifest plus its
  TSR pairs.
- TSR verification: `scripts/tsr-verify.sh`, `tools/tsr-verify/`
- Full test harness: `test/test-fibemate.js` (36 checks: KAT, round-trip,
  pairwise consistency, continuous RNG, bypass, integrity)
