# Measurement register

Every headline figure in this repository needs three things to be checkable: **what** was
measured, **how much** was measured, and **when**. Numbers that lose one of the three become
unfalsifiable — they cannot be reproduced, and they cannot be retracted either.

This page is the register. It does not introduce new claims: each row points at where the
figure is published and records the scope and the date that the publishing page does or does
not state. When a page quotes a number without a date, that is recorded here as
`not recorded` rather than guessed.

Add a row when a new figure starts appearing in public copy. Keep it to one line; the detail
belongs where the measurement is described.

## Register

| Figure | Value | Scope | Where it is published | As of |
|---|---|---|---|---|
| ML-KEM-768 KAT | 100/100 vectors, 500 assertions | 100-vector sampling set produced in this repository — **not** full NIST ACVP coverage | `README.md` (KAT row) | 2026-11-17 |
| ML-KEM-768 ACVP, per operation | keyGen 25/25 · encapsulation 25/25 · decapsulation 10/10 · key checks 20/20 | Executed through this repo's public entry point; 75 keyGen vectors across three parameter sets | `www/index.html` (hero measurement line) | not recorded |
| TVLA, ML-KEM-768 | 3/9 PASS | N=5,000. The three core operations pass; six non-core operations exceed the \|t\|<4.5 threshold and are self-assessed as not exploitable | `README.md` (engineering-verification note) | not recorded |
| TVLA, ML-KEM-768 (historical) | N=10,000 timing run | Earlier run, shown on the site explicitly labelled as a 2026-06 historical reading — not the current per-item figure | `www/index.html` | 2026-06 |
| TVLA, SM2 (masked) | 5/5 PASS | Statistical, N=5,000; JS `BigInt` is not constant-time, which is a platform limit and stays in the limitations list | `README.md` (verified-components table) | not recorded |
| TVLA, SM4 | timing screen only | A timing screen at 8-bit LUT, **not** a constant-time proof; bit-sliced constant-time implementation is still a P2 item | `docs/tsa/2026-11-25-tvla-sm4/` | 2026-11-25 |
| TVLA, SLH-DSA | not performed | No TVLA result exists for SLH-DSA; absence of a row elsewhere must not be read as a pass | — | — |
| fml-dsa (ML-DSA) ACVP | keyGen 75/75 | 25 vectors per parameter set, produced by the `@noble/post-quantum` backend through the Phase 1 public API. sigGen and sigVer vectors are **not** in the tree, so no signature-vector coverage is claimed | `www/crypto/test-fml-dsa.html`, `www/index.html` | not recorded |
| Rust test suite | count not hand-copied; 0 `#[ignore]` | Count and as-of live in fibemate-tauri CI reports; the site points there instead of quoting a drifting number | `www/index.html` | 2026-12-23 |
| fml-dsa browser suite | 174/175 pass | Browser self-test on the published page (1 known issue: ntt negative-input validation); not ACVP | `www/crypto/test-fml-dsa.html` (badge) | 2026-08-03 |
| FPGA v5 timing (WNS) | 9.755 ns @ 50 MHz | Synthesis timing only, **not silicon**. Six Vivado v.2021.1 reports under `fpga/releases/v4/` read 8.136 / 8.136 / 8.136 / 9.752 / 9.795 / 8.605 ns — none of them is 9.755, so that figure belongs to a build that is not in this repository. It is also **not** comparable to the 0.204 ns place-and-route slack on `www/docs/fpga-report.html`: 50 MHz is a 20.00-nanosecond period and 49.5 MHz is a 20.20-nanosecond period (clock-frequency conversion only, not the XDC constraint), so the looser constraint cannot yield the smaller slack | `README.md`, `README.zh-CN.md`, `ARCHITECTURE.md`, `PROGRESS.md`, `RELEASE.md`, `docs/facts.md`, `docs/platform-matrix.md`, `docs/pqc-readiness.md`, `docs/PRODUCT-ROADMAP.md` | not recorded |
| TVLA fml-dsa per-arm `delta_min` | ctAdd+ctSub 25 ns · NTT 1000 ns · invNTT 2000 ns · modMul (Barrett) 5000 ns (single-op equivalent 25 ns) | Resolution policy declaration (`scripts/lib/tvla-arm-policy.cjs`, `tvla-arm-policy/v1`), **not** a measurement result: `delta_min = max(declared, 2 × timer_granularity)`, arms never borrow each other's value, and `resolved` needs `noise_floor < delta_min` with control \|t\| < 4.5; 4.5 threshold and PASS / FAIL / INCONCLUSIVE labels unchanged (#1050) | `docs/security-limitations.md` §3.5, `www/docs/security-limitations.html`, `docs/research/tvla-effect-floor.md` §12, `docs/research/tvla-effect-floor-gate-design.md` §6.1 | 2026-12-30 <!-- verifact: disposition=narrative why="TVLA fml-dsa per-arm delta_min 是 scripts/lib/tvla-arm-policy.cjs（tvla-arm-policy/v1）的解析策略声明，不是测量结果（#1050/#1112）；实测地板原始 JSON 仅在 GitHub Actions artifact、未随仓留存，无法独立绑定。" --> |

## Rules for this register

1. **A screening is not a proof.** A timing screen that finds nothing has not shown constant-time
   behaviour; it has failed to find evidence against it. Rows say which one they are.
2. **A sample is not the population.** The 100-vector KAT is a sampling set built here. It is not
   NIST's full ACVP vector set, and the row says so.
3. **`not recorded` is a finding, not a placeholder.** It means the publishing page quotes the
   number without the date that would make it reproducible. The fix is to add the date at the
   source, not to fill one in here.
4. **One number, one scope.** When two pages quote different values for the same thing, that is a
   defect in the copy, not two acceptable readings. The register is where the intended scope is
   settled first.
5. **Two flows are two numbers.** A synthesis slack and a place-and-route slack come from
   different stages of different builds. Quoting them side by side invites a comparison the
   numbers cannot support; the register records the flow with the figure, and copy that needs
   both must say they are not comparable.
