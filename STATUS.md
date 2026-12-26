# FIBEMATE Project Status

> Last updated: 2026-12-26 (previous: 2026-12-24)

## Overview

FIBEMATE is a post-quantum cryptography full-stack engineering demonstration and verification platform. It implements hybrid key exchange (SM2 + ML-KEM-768), post-quantum signatures (ML-DSA-44, SLH-DSA), and GM-compliant cryptography (SM2/SM3/SM4-GCM) across Web, Node.js, FPGA, and STM32 targets.

**License:** GPL-3.0
**Repository:** [github.com/Lennonhaha/fibemate](https://github.com/Lennonhaha/fibemate)
**Current release:** v3.3.5 (tag `v3.3.5`, `CITATION.cff` 3.3.5)

Version fields are aligned on 3.3.5 (`package.json`, `package-lock.json`, `VERSION.json`, SBOM and the site). The tag `v3.3.5` was cut before those fields were updated, so the tagged tree still says 3.3.4; `/health` reports 3.3.5 served from `ec693fc` (checked 2026-12-24).

## Verified state

Measured 2026-12-24 against `main` at `ec693fc8` (CodeQL refreshed 2026-12-26):

| Area | Value | How |
|:---|:---|:---|
| CI on `main` | 74 check runs (as of 2026-12-24; 72 success, 2 skipped, 0 failed) | `commits/ec693fc8/check-runs` |
| CodeQL | 1 open alert (#904, `js/log-injection`, medium; as of 2026-12-26) | `code-scanning/alerts?state=open` |
| Dependabot | 0 open alerts | `dependabot/alerts?state=open` |
| Tracked `.tsr` files | 368 | `git ls-files "*.tsr"` |
| Markdown under `docs/` | 289 | `git ls-files docs \| grep '\.md$'` |
| Open issues | 43 | `gh issue list --state open` (`open_issues_count` 44 includes PR #969) |

## Side-channel evidence

`evidence/tvla/` retains 15 JSON reports (2026-05-30 to 2026-11-25; ML-KEM-768/1024, SM2, SM4 and the Wasm build). They measure reference implementations (JavaScript/Wasm), not the shipped native backend. The ML-KEM-768 9-operation run `evidence/tvla/tvla-mlkem-9ops-3pass-6fail.json` (N=5,000, 2026-06-25) reports **3 of 9 operations below |t| = 4.5**, highest |t| = 64.17 (`decompress`); it measures the **ML-KEM-768 time-domain JavaScript module that was retired in #367** (2026-10-28). None of these is a claim that the platform is side-channel resistant.

`evidence/tvla/tvla-9of9-summary.md` is an earlier interpretive summary (2026-06-04, different run and different |t| values) whose title reads as "9 of 9 passed"; the file now carries a deprecation banner. See also `evidence/tvla/README-rename-20261116.md` for why the JSON was renamed away from `9of9`.

Production ML-KEM runs on the native backend (`/health` reports `mlkem.backend = native`); `docs/SIDE-CHANNEL-RISK.md` lists what is measured, what is not, and which countermeasures are absent.

## Known Limitations

1. **No third-party security audit** — all testing is self-performed. Highest-leverage improvement item.
2. **FPGA physical side-channel** — logic-only verification; no power or EM leakage measurement. The public-dataset probe in `research/tvla-public-baseline-20261207/` (outside this repository) only exercises the statistics, not this implementation.
3. **JS BigInt non-constant-time** — SM2/ML-KEM reference paths use BigInt; k-masking mitigates SPA but is not a constant-time guarantee.

See [docs/security-limitations.md](docs/security-limitations.md) for full disclosure.

## Documentation

- [Security Limitations](docs/security-limitations.md)
- [Side-Channel Risk Register](docs/SIDE-CHANNEL-RISK.md)
- [Threat Model](docs/THREAT_MODEL.md)
- [Risk Rectification](docs/risk-rectification.md)
- [Design Decisions](docs/design-decisions.md)

## Not a Security Product

FIBEMATE is an engineering demonstration platform, not a production-ready security library. Do not use it for classified, financial, government, or critical infrastructure scenarios. It must not be used for any real business or production deployment. See [§11 Mandatory Usage Constraints](docs/security-limitations.md#11-强制使用约束必读) in security-limitations.md.
