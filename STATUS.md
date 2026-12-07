# FIBEMATE Project Status

> Last updated: 2026-12-07 (previous: 2026-08-31)

## Overview

FIBEMATE is a post-quantum cryptography full-stack engineering demonstration and verification platform. It implements hybrid key exchange (SM2 + ML-KEM-768), post-quantum signatures (ML-DSA-44, SLH-DSA), and GM-compliant cryptography (SM2/SM3/SM4-GCM) across Web, Node.js, FPGA, and STM32 targets.

**License:** GPL-3.0
**Repository:** [github.com/Lennonhaha/fibemate](https://github.com/Lennonhaha/fibemate)
**Current release:** v3.3.5 (tag `v3.3.5`, `CITATION.cff` 3.3.5)

The served build still reports 3.3.4 until the next deploy: `package.json` and `VERSION.json` were left at 3.3.4 when the tag was cut, so `/health` and the release disagree. The version-alignment change and the deploy that follows it close that gap; until then, treat v3.3.5 as the release identifier and 3.3.4 as the served build.

## Verified state

Measured 2026-12-07 against `main` at `74f94370`:

| Area | Value | How |
|:---|:---|:---|
| CI on `main` | 52/52 checks success | `commits/74f94370/check-runs` |
| CodeQL | 0 open alerts | `code-scanning/alerts?state=open` |
| Dependabot | 0 open alerts | `dependabot/alerts?state=open` |
| Tracked `.tsr` files | 367 | `git ls-files "*.tsr"` |
| Markdown under `docs/` | 278 | `git ls-files docs \| grep '\.md$'` |
| Open issues | 26 | repository metadata |

## Side-channel evidence

The only timing TVLA run retained in the repository is `evidence/tvla/tvla-mlkem-9ops-3pass-6fail.json`: N=5,000, 2026-06-25, **3 of 9 operations below |t| = 4.5**, highest |t| = 64.17 (`decompress`). It measures the **ML-KEM-768 time-domain JavaScript module that was retired in #367** (2026-10-28); it is not a measurement of the shipped native backend, and it is not a claim that the platform is side-channel resistant.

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
