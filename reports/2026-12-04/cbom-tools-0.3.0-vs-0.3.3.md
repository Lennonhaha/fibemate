# Moving the scheduled CBOM scan pin to cbom-tools 0.3.3

`.github/workflows/cbom-scheduled-scan.yml` pins `cbom-tools@0.3.0`, while
`www/tools/index.html` already advertises 0.3.3 and `docs/CBOM-OMISSION-SEMANTICS.md`
still names 0.2.6. A pin exists so week-over-week inventories stay comparable, which
means moving it is a decision, not a version bump: the artifact changes shape once,
and that step change has to be expected rather than discovered later.

This note records what actually differs before the pin moves.

Date: 2026-12-04. Packages: `cbom-tools@0.3.0` (pinned) and `cbom-tools@0.3.3`
(published 2026-11-28T07:39:00Z, npm `latest`).

## Method

Both versions scanned the same tree with the same flags.

| | |
|---|---|
| Target | full tracked tree of `fibemate` at `3601b07`, 2,471 files |
| How obtained | `git clone --depth 1 --no-tags` — the tree `actions/checkout` gives this workflow: tracked files only, no `node_modules`, no local edits |
| 0.3.0 | `npm install cbom-tools@0.3.0` in a scratch directory |
| 0.3.3 | `npm install cbom-tools@0.3.3` in a scratch directory |
| Command | `node cli.cjs scan --dir <tree> --out <report>.json --spec 1.7` |
| Determinism | each version run twice; SHA-256 of the report with `metadata.timestamp` normalised is identical across runs (`346ddc19249ac509` for 0.3.0, `4de26567d9f6729f` for 0.3.3), so every difference below is version-driven |

```console
$ node <cli-0.3.0> scan --dir tree --out r030.json --spec 1.7
cbom-scan: warning: occurrence cap 50 reached (dropped: ML-KEM+1251, SHA-256+529, ...)
cbom-scan: wrote 40 algorithms to r030.json (CycloneDX 1.7)

$ node <cli-0.3.3> scan --dir tree --out r033.json --spec 1.7
cbom-scan: warning: skipped sbom.cdx.json: CycloneDX document, not source
cbom-scan: warning: skipped test/fixtures/bom-1.4.schema.json: CycloneDX document, not source
... (6 documents skipped in total)
cbom-scan: warning: occurrence cap 50 reached (dropped: SHA-256+1839, ML-KEM+1292, ...)
cbom-scan: wrote 54 algorithms to r033.json (CycloneDX 1.7)
```

## 1. Components: 40 to 54, seventeen added, three removed

```
0.3.0   40 components   197,966 B
0.3.3   54 components   218,925 B
added 17, removed 3, shared 37
```

| Group added in 0.3.3 | Components | Occurrences |
|---|---|---|
| Block ciphers and modes (4) | `AES` `AES-ECB` `SM4-CBC` `SM4-GCM` | 2 / 6 / 2 / 35 |
| AEAD and MAC (2) | `ChaCha20` `Poly1305` | 1 / 3 |
| Elliptic curves (8) | `EC-P-256` `EC-P-384` `EC-P-521` `EC-prime256v1` `EC-secp256k1` `EC-secp256r1` `ECDH-P-256` `ECDH-secp256r1` | up to the 50 cap |
| EdDSA family (3) | `EdDSA` `EdDSA-Ed25519` `EdDSA-Ed448` | 8 / 50 / 9 |

These are not new discoveries about the tree. They are curve spellings and mode-level
names 0.3.0 had no rules for, plus `EdDSA` as the standardized family name. The rule
set explains the difference: `cbom-scan.cjs` is 34,777 B in 0.3.0 and 61,434 B in
0.3.3 (+76.6%), and 0.3.3 additionally ships `registry-identifiers.cjs` (15,024 B) and
`cbom-compliance.cjs` (27,908 B).

All 37 shared components compare equal on `primitive` and
`cryptoProperties.algorithmProperties.nistQuantumSecurityLevel`. No shared component
changed its security classification.

## 2. The three removals, individually

A removal matters more than an addition: an addition can be a rule somebody wrote, a
removal can be an asset that silently stops being inventoried. Each one is accounted
for.

**`Ed25519` → `EdDSA-Ed25519` (rename).** 0.3.3 emits the standardized family spelling.
The evidence sets overlap completely: all 7 files that carried `Ed25519` under 0.3.0
carry `EdDSA-Ed25519` under 0.3.3, and the occurrence count rises 48 → 50. Nothing is
lost.

**`Falcon-1024` → suppressed (the one occurrence is inside a code example).** The single
occurrence is `www/noble-pq/index.js:26` (`symbol: falcon1024`), a line inside the JSDoc
`@example` import block of the noble wrapper, not a call. Under the not-a-use pass an
example in a comment is a mention, so the parameterised component disappears; the
family entry `Falcon` remains, drawn from real call sites. The same pass trims `Falcon`'s
own evidence from 6 files to 4: the two dropped files
(`packages/fml-dsa/test/tvla-timing.test.js:59`, `scripts/lib/tvla-stats.cjs:7`) name
Falcon only in comments explaining where the statistics live.

**`Dilithium` → suppressed (all 20 occurrences are not-a-use contexts).** 0.3.3 adds a
not-a-use pass: a name inside a comment, a log call, a deny-list or a negated sentence
is a mention, not a use. All 20 `Dilithium` occurrences are such mentions:

```
packages/fml-dsa/src/core/ntt.js:8        // noble's genCrystals NTT, whose Dilithium field is
packages/fml-dsa/src/core/reduce.js:22    // Algorithm 2 (and the Dilithium reference) keep t0 = +4096
packages/fml-dsa/src/core/sign.js:143     //  r0_transformed = LowBits(w - cs2) + ct0
scripts/cross-validate-pqclean.cjs:44     * (SIKE, Dilithium, SLH-DSA, ML-KEM), which makes them an outside anchor
www/noble-pq/ml-dsa.js:11                 * [FIPS-204](...). A.k.a. CRYSTALS-Dilithium.
```

20/20 match the comment/prose shape; none is a code reference. The scanner's own comment cites the reason: mentions in comments and deny-lists
produced 9 of the 16 false alarms in the ShorList measured run. The same pass explains part of the size of
the 0.3.3 artifact reduction pressure, together with 6 CycloneDX documents now skipped
as "CycloneDX document, not source" — a CBOM that counts another SBOM's contents as
source code inflates itself.

## 3. Occurrence accounting is richer, not just larger

Both versions cap evidence at 50 occurrences per component. 0.3.3 records the size of
what it dropped: `ML-KEM-768` carries `fibemate:occurrencesTruncated=793` and
`fibemate:occurrenceCountAtLeast=843` under 0.3.3, versus 667 and 717 under 0.3.0. The
inventory therefore states a lower bound instead of implying the 50 listed lines are
the whole story.

## 4. What this means for the pin

- Moving the pin produces a **one-time step change of +14 components** (40 → 54) on the
  first scheduled run, not week-over-week drift. The weekly diff will show 17 additions
  and 3 removals once; the following week it returns to noise.
- Nothing is silently dropped: one rename with full file overlap, two suppressions whose
  every occurrence was a comment or a code example. Shared components keep their
  classification, though their evidence sets can shrink where the mentions were prose
  (`Falcon` 6 → 4 files).
- The artifact grows 197,966 → 218,925 B (+10.6%).
- No threshold, allowlist or validator input changes: the workflow's validator reads
  components and quantum levels, and both are unchanged for the 37 shared entries.

Recommendation: move the pin to 0.3.3 in a separate PR, and in the same PR correct the
two documents that still name 0.2.6 (`docs/CBOM-OMISSION-SEMANTICS.md:48,65`). Expect
the first scheduled diff to be the step change described above and label it as such in
the run summary rather than investigating it as an anomaly.
