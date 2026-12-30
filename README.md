> [!WARNING]
> **本项目为开源验证平台，无第三方安全审计，不可作为商业/生产环境的直接密码依赖。**
> This is an open-source verification platform. It has not had an independent security audit and must not be used as a direct cryptographic dependency in commercial or production systems.

# FIBEMATE — PQC 工程验证平台 · 可执行教科书 / A PQC Engineering Verification Platform

> **一句话定位 / One line.** FIBEMATE 把 FIPS 203/204/205 与 SM2/SM3/SM4 的数学、参考实现、硬件加速和证据链放进同一棵可复现的树 —— 它不是密码库，是"能被第三方重跑"的公开验证平台。同名端到端加密聊天服务是另一个项目（Rust 实现，不在本仓）；[fibemate.net](https://fibemate.net) 同时承载本平台官网与看板。
>
> **This repo is the FIBEMATE PQC engineering verification platform.** The math, the reference code, the FPGA accelerator and a timestamped evidence chain live in one reproducible tree: not a crypto library, a platform you can re-run. The chat service of the same name is a separate project (Rust, outside this repo). fibemate.net hosts this platform’s site and dashboards.

## 三个锚点 / Three anchors

Every number below can be re-measured with the command next to it. If it does not reproduce, that is our bug.

| 锚点 | 值 | 测量时间 | 复核命令 |
| :-- | :-- | :-- | :-- |
| ML-KEM-768 KAT | **100/100 向量（本仓 100 向量抽样集、500 断言；非 NIST 全量 ACVP 覆盖）** | 2026-11-17 | `node scripts/ci-mlkem-kat.cjs` |
| 时间戳证据链 | **370 个 `.tsr`**（259 个不同 basename，92 个 `lg-NNN` 令牌（另有 4 个无连字符别名 lg047–lg050）；机器可读：`tools/tsr-count.json`） | 2026-12-22 | `node scripts/count-tsr.cjs --check tools/tsr-count.json` |
| 文档-证据一致 | **该快照已绑定项 drift 0**（当次 denied 10） | 2026-11-27 · fibemate-tools `38d469a` | `verifact verify --no-cache --format json` |

> 第三个锚点的意思：**2026-11-27 那次快照**里，仓库 1,410 条“文档声称的代码数字”被逐条评估，105 条已绑定到真实产物（该快照 drift 0，denied 10）。被拒绑的每条“真值在哪、候选为什么不算”都写在 `verifact.json` 的 `note` 里。
>
> **核验率按真实口径写，但只写“截至某次运行”**：上面 105 / 1,410 = 7.45% 是 **2026-11-27 的历史快照**（同日 135 ambiguous + 1,160 unbound + 10 denied = 1,305 条待补）。**2026-12-28 修复配置后的隔离全量权威读数**：固定配置 `stage-verifact-fixed.json`（基于 `fibemate-tools#334` / `105cc616`，已合入 tools main `e638af7a`；`cache.enabled=false`）+ 快照 fibemate `2ced404a`、fibemate-tools `8349389c`、fibemate-core `3dfa0775`、pqc-hw-bench `ed5756ab` + `--no-cache`，**docs 316 / artifacts 2,132 / claims 1,859 / verified 121 / drift 0 / EXIT 0**（ambiguous 177、unbound 1,546、ignored 11、denied 20）；其中 verified 121 是去掉 coverage 假绑定后的诚实读数——修复前 122 里含 `fibemate/evidence/README.md:L14:kv:c-2` 被 `lookingglass/coverage/coverage-final.json` 假 bound 的一条，排除 coverage 后转 ambiguous，不是核验退步；该读数依赖配置内列出的本机 roots 及其固定 root 路径标签（本地根文档及 lookingglass/TSA/KAT 等；root 路径标签本身是读数的一部分，换工作树名会改 `claim.file` 标签与 deny 匹配），权威 = 固定配置 + 固定 roots 路径 + 固定 root 路径标签 + 固定 commit + 本机路径，不能仅由仓库 checkout 复现；`sentinel.yml` 三仓 CI 窄口径为 docs 314 / artifacts 1,561 / claims 1,803 / verified 112 / drift 0（#334 合入后重测），两套数字不合并计算。2026-12-23 `0e7ee928` 的 code-artifact 1,697 / verified 101–110 / drift 6–11 为历史区间记录；跨仓快照 `fibemate-tools/verifact/evidence-latest.json` 已于 2026-12-28 刷新为上方全量读数；2026-12-11 旧值（generated 2026-12-11、source commit 1804b5bc，claims 1,665 / verified 109 / drift 0）属历史。不当作已完成，也不靠换分母把它做高。
>
> 🧭 **安全左移 / Shift-left security.** 侧信道威胁模型不是"以后补"的文档，是架构资产：[Falcon 侧信道威胁模型](docs/research/falcon-sidechannel-threat-model.md)。每条威胁都带可复现的判据与测量记录；测不出的写 `unquantified`，不写"安全"。
>
> 🔎 **人话 / Plainly.** FIBEMATE 检查文档里写的密码声明与代码实际是否一致，并生成国密合规自查报告；说不清的项写「未评估」，不写「安全」。
>
> ⚠️ **安全声明 / Security Notice**
>
> - **工程验证组件**（ML-KEM-768、SLH-DSA、SM2/SM3/SM4）通过了功能验证与 KAT；软件 TVLA 为分项自测：ML-KEM-768 **3/9 PASS**（N=5,000，as of 2026-06-25，evidence/tvla/tvla-mlkem-9ops-3pass-6fail.json；核心 keygen/encapsulate/decapsulate 通过；6 项非核心操作超 |t|<4.5 阈值，自评不可利用）、SM2 掩码版 5/5；SM3 的 TVLA 只覆盖 HMAC-SM3，SM4 目前只做 8-bit S-box 查表计时筛查（非恒定时间证明），二者均不主张 TVLA 通过；以上均为自测、**非独立侧信道审计**，且**尚未经过第三方安全审计**。
> - **实验组件**（VWZ、LookingGlass）**不提供任何密码学安全保证**，默认关闭，需手动启用；源码已迁至 [experimental/vwz-lg](https://github.com/Lennonhaha/fibemate/tree/experimental/vwz-lg) 分支，main 只保留文档引用。
> - 威胁模型与已知边界见 [SECURITY.md](SECURITY.md)、[Security Model](#security-model)、[Known Limitations](#known-limitations)。
> - **FIBEMATE is an engineering demonstration platform, not a certified product.** Full assessment: [SECURITY.md](SECURITY.md).
>
> **Status, known gaps, and how to contribute:** [English announcement](docs/ANNOUNCEMENT-EN.md) · [Contributor guide](docs/CONTRIBUTORS-GUIDE.md)

[![CI](https://github.com/Lennonhaha/fibemate/actions/workflows/ci.yml/badge.svg)](https://github.com/Lennonhaha/fibemate/actions/workflows/ci.yml)
[![Nightly](https://github.com/Lennonhaha/fibemate/actions/workflows/nightly-phase1.yml/badge.svg)](https://github.com/Lennonhaha/fibemate/actions/workflows/nightly-phase1.yml)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/Lennonhaha/fibemate/badge)](https://securityscorecards.dev/viewer/?uri=github.com/Lennonhaha/fibemate)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)
[![Version](https://img.shields.io/badge/version-3.3.5-brightgreen.svg)](https://fibemate.net)
[![CITATION.cff](https://img.shields.io/badge/cite-CITATION.cff-orange.svg)](./CITATION.cff)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/13695/badge)](https://www.bestpractices.dev/projects/13695)

> 🥈 **OpenSSF Best Practices Silver** — 44/44 MUST criteria, achieved 2026-11-09. Statement coverage 80.53% on CI (run `42682613340`, measured 2026-11-10), 81.27% locally; the CI floor is 80%.
> 📊 **OpenSSF Scorecard 8.1 / 10** across 18 checks, as of the latest published record (source: `https://api.securityscorecards.dev/projects/github.com/Lennonhaha/fibemate`). The badge endpoint itself is the flaky part: repeated probes time out about one run in five while the underlying JSON keeps answering. A blank badge usually means the CDN missed. A red "invalid repo path" badge usually means the CDN cached an outdated negative lookup, not necessarily that the repo path is invalid; confirm the URL in the source link and append a cache-busting query parameter (for example `?v=<timestamp>`) before concluding anything.
> ⚠️ **Silver is a self-certification of engineering hygiene (CI, docs, licence, release process, governance), not cryptographic correctness or a security audit.**
> ⚠️ **Every badge above reports build status, repository activity or self-assessment. None of them is a cryptographic assurance, and none implies an audit. Where a number depends on a measurement, the date it was measured is in [MEASUREMENTS.md](docs/MEASUREMENTS.md).**

[![ORCID](https://img.shields.io/badge/ORCID-0009--0009--1407--686X-a6ce39?logo=orcid&logoColor=white)](https://orcid.org/0009-0009-1407-686X)
[![Zenodo](https://img.shields.io/badge/Zenodo-4%20records-1682D4)](https://zenodo.org/search?q=%220009-0009-1407-686X%22)
[![CycloneDX](https://img.shields.io/badge/CycloneDX-spec%20PR%20%231176-informational)](https://github.com/CycloneDX/specification/pull/1176)

> **五条设计原则** → [不假装完整 · 证据链优先 · 边界公开 · 发布前预检 · 诚实纠错](PRINCIPLES.md)

**v3.3.5** · 2026-12-03 · TSR 令牌 `lg-001`~`lg-119`（空号不回收；92 个 `lg-NNN` 令牌（另有 4 个无连字符别名 lg047–lg050）、259 个 basename，口径见 `scripts/count-tsr.cjs`，2026-12-22 复测）· [fibemate.net](https://fibemate.net) · [PQC Readiness](https://fibemate.net/docs/pqc-readiness.html) · [TSR Manifest 2026-10-29](docs/TSR-MANIFEST-20261029.md)（冻结快照；更早的 [TSR-MANIFEST.md](docs/TSR-MANIFEST.md) 是 2026-09-04 快照，其摘要被封存在时间戳包内）

> **Engineering evaluation platform — not production ready**: 🟢 Verified (default-on, self-tested) | 🔬 Experimental (default-off, no security guarantees). Experimental components are **never in the production encryption path**. See [Security Model](#security-model).
>
> **Cite this work**: [CITATION.cff](./CITATION.cff) — Liu, T. *FIBEMATE: Post-Quantum Cryptography Full-Stack Engineering Platform*. v3.3.5, 2026.

---

## 📋 Quick Navigation

| If you are... | Jump to |
| :--- | :--- |
| 🔒 **Engineering evaluation** | → [🟢 Verified Components](#-verified-components-default-on--self-tested) · [Security Model](#security-model) · [Known Limitations](#known-limitations) |
| 📊 **Scorecards & Dashboards** | → [CARS/IBM 评分](https://fibemate.net/docs/cars-radar.html) · [PQC Dashboard](https://fibemate.net/docs/pqc-dashboard.html) · [All Visualizations](#-visualization-dashboards) |
| 🔬 **Researching VWZ / LookingGlass** | → [🔬 Experimental Research Components](#-experimental-research-components-default-off--no-security-guarantees) · [VWZ ePrint](#-publications) |
| 🛠️ **Building / running** | → [Quick Start](#quick-start) · [BUILD.md](BUILD.md) |
| 🤔 **Questioning ML-KEM interoperability** | → [ML-KEM-768 Wire Format](#ml-kem-768-implementation) |
| 📊 **Verifying claims** | → [Test Scripts](#test-scripts) · [TSR Evidence](#-publications) |
| 🏅 **OpenSSF & Project Health** | → [OpenSSF Roadmap](docs/openssf-roadmap.md) · [Best Practices (13695)](https://bestpractices.dev/projects/13695) |

---

## Project Background & Industry Pain Points

### 1. The Critical Moment of Post-Quantum Migration

As fault-tolerant quantum computing continues to advance, traditional public-key cryptosystems based on integer factorization and elliptic curve discrete logarithms (RSA, ECC) face systematic compromise. This real-world threat is driving the most fundamental upgrade of global cryptographic infrastructure since the birth of the internet.

In response, NIST formally released FIPS 203 (ML-KEM) and FIPS 205 (SLH-DSA) in 2024, marking the transition of post-quantum cryptography from theoretical research into engineering deployment. Meanwhile, China's commercial cryptographic standards (SM2/SM3/SM4) are deeply embedded in financial, governmental, and critical infrastructure systems. Achieving **compatible coexistence and synergy between international PQC standards and national cryptographic algorithms** has become a critical challenge for future cryptographic architecture evolution.

Against the backdrop of TLS protocol migration, endpoint encryption, and hardware-accelerated cryptographic upgrades, the industry urgently needs an **end-to-end, deployable, and verifiable** full-stack PQC engineering prototype to guide real-world migration strategy design.

### 2. Three Structural Gaps in Existing Engineering Solutions

Despite rapid progress in academic PQC research, the engineering-to-deployment pipeline exhibits **three layers of structural fragmentation**:

1. **Platform Fragmentation (Endpoint ↔ Server)**
   Most PQC algorithm libraries focus on server-side integration, with limited adaptation for browser (WebAssembly) and mobile environments. This leaves developers and security teams unable to verify cryptographic logic in realistic multi-endpoint business scenarios.

2. **Implementation Fragmentation (Software ↔ Hardware)**
   PQC hardware acceleration efforts typically focus on optimizing individual NTT modules on FPGAs, with implementations decoupled from upper-layer software applications and business logic. This prevents the construction of a complete chain from cryptographic operations to business-level end-to-end communication, and makes it difficult to evaluate system-level performance of hardware-software co-design.

3. **Standards Fragmentation (International ↔ Regional)**
   The vast majority of solutions independently support either NIST standards or China's SM national cryptographic suite. Few open projects publish a **re-runnable evidence chain that fuses both**; dual-stack implementations already exist (e.g. Tongsuo, OpenHiTLS). FIBEMATE's contribution is the verifiable evidence chain, particularly one that verifies hybrid key agreement protocols (e.g., application-layer SM2+ML-KEM-768) and offers direct guidance for hybrid cryptographic architectures meeting domestic compliance requirements.

### 3. Project Positioning: Closing the "Last Kilometer" of Engineering Verification

FIBEMATE emerged in response to these gaps. Its core objective is to construct a complete cryptographic pipeline spanning **browser–server–FPGA hardware**, integrating standardized algorithms, national cryptographic compatibility, hardware acceleration, and formal verification into a single engineering system — providing an **open, auditable, and reproducible engineering reference** for the secure migration to post-quantum cryptography.

### 4. Differentiated Approach

FIBEMATE brings together several engineering dimensions that are typically addressed in isolation:

- **Full-Stack Architecture: Crossing Hardware and Software**
  The project constructs a "Web Frontend ↔ Node Server ↔ Artix-7 FPGA" cross-layer full-stack architecture. It is not merely a stack of algorithm libraries, but an **integrated engineering verification vehicle** that bridges endpoints, services, and hardware accelerators, addressing the long-standing gap between software implementation and hardware design within a single project.

- **Dual-Standard Integration: PQC Standards and National Cryptography**
  The platform natively integrates NIST FIPS 203/205 standard algorithms with China's SM2/SM3/SM4 commercial cryptographic suite, and implements an application-layer hybrid key exchange protocol based on **SM2+ML-KEM-768** (IANA 4590, a code point assigned to draft-yang; not a FIBEMATE registration). This provides a genuine engineering reference for exploring **viable schemes where international PQC and national cryptographic algorithms work in concert**.

- **Verifiable Systems Engineering**
  Beyond functional delivery, the project runs **engineering verification grade L4**: a TLA+ model check of the protocol layer (7 invariants + 1 liveness property, 26,115 distinct states, TLC exit 0). This is an engineering grade, **not a security certification** — it is not an operator-level formal proof and is not a production-readiness claim. The project also establishes clear module boundaries, strictly distinguishing **engineering-verified standardized components** from **experimental research modules**, complemented by timestamp evidence (TSR, RFC 3161 records) for the trustworthiness and reproducibility of open-source cryptographic engineering.

---

## 🎯 Target Application Scenarios & Audience

**Who is FIBEMATE for?**

- **Cryptographic Engineers & Security Architects:** Evaluating PQC migration strategies, TLS hybrid key exchange, and performance trade-offs.
- **Hardware & Embedded Developers:** Exploring FPGA acceleration for lattice-based cryptography and NTT optimizations.
- **Academic Researchers & Students:** A tangible platform for studying PQC integration, side-channel analysis, and formal verification.
- **Compliance & Standards Bodies:** A reference implementation for evaluating hybrid schemes (e.g., SM2+ML-KEM, IANA 4590 draft-yang reference).

**Key Application Scenarios:**

- **Educational Platform:** A demonstrative tool for teaching modern cryptography and hardware-software co-design.
- **TLS 1.3 Migration Testbed:** A sandbox environment for testing and verifying hybrid PQC handshake protocols.
- **Hardware-Software Co-Design Research:** A platform for optimizing NTT and lattice-based operations on programmable logic.
- **Hybrid Cryptography Verification:** An engineering validation of integrating national crypto standards (SM series) with NIST-PQC.

---

## 🖥️ Full-Stack System Architecture

```text
┌───────────────────────────────────────────────────────────────────────────────────┐
│ 1. Browser Frontend (www/)                                                         │
│    Implements ML-KEM, SLH-DSA, SM2/SM3/SM4 via WASM packages.                      │
│    Serves as the user interface for testing and demonstration.                     │
└────────────────────────────────────┬──────────────────────────────────────────────┘
                                     │ HTTPS (Hybrid KEX)
                                     ▼
┌───────────────────────────────────────────────────────────────────────────────────┐
│ 2. Backend Server (src/)                                                           │
│    Node.js + Express Application.                                                  │
│    HTTPS uses X25519; SM2+ML-KEM-768 hybrid KEX is application-layer (Path C-2).   │
│    Manages OPK (One-Time Pre-Key) protocol for X3DH-like handshakes.               │
└────────────────────────────────────┬──────────────────────────────────────────────┘
                                     │ Native Addon (N-API)
                                     ▼
┌───────────────────────────────────────────────────────────────────────────────────┐
│ 3. Native Crypto Core (packages/pqc-kem/)                                          │
│    High-performance C implementation of ML-KEM-768 core primitives.                │
│    Functions as the primary cryptographic engine for the server.                   │
└────────────────────────────────────┬──────────────────────────────────────────────┘
                                     │ PCIe / JTAG (Hardware Offload)
                                     ▼
┌───────────────────────────────────────────────────────────────────────────────────┐
│ 4. FPGA NTT Accelerator (rtl/)                                                     │
│    Hardware implementation of the NTT pipeline.                                    │
│    WNS 9.755ns (synthesis; no in-repo report matches - see docs/MEASUREMENTS.md).  │
│    Fault protection + ILA integrity; 43/43 = behavioural model, not on-hardware.   │
└────────────────────────────────────┬──────────────────────────────────────────────┘
                                     │
                                     ▼
┌───────────────────────────────────────────────────────────────────────────────────┐
│ 5. Formal Verification Layer (engineering grade L4)                                │
│    TLA+ state machine (7 invariants) verifying the hybrid handshake.               │
│    Model-checks critical Path C-2 logic; not a security certification.             │
└───────────────────────────────────────────────────────────────────────────────────┘
```

---

## Project Overview

FIBEMATE is a full-stack post-quantum cryptography engineering platform covering three tracks:

| Track | Content | Status |
|-------|---------|--------|
| **Standard PQC** | ML-KEM-768 (FIPS 203) + SLH-DSA (FIPS 205) - KAT, WASM, application-layer hybrid KEX | ✅ Engineering Ready (Audit Pending) |
| **National Crypto Hybrid** | SM2/SM3/SM4 + ML-KEM - IANA 4590 Application-Layer Verification (draft-yang reference) | ✅ Dual-Track Verified |
| **Research** | LookingGlass v2 (algebraic group experiment), VWZ lattice-tensor signature, FPGA v5 hardware protection | 🔬 Experimental Branch |

> **PQC 边界 / PQC boundary**: the application layer already uses ML-KEM-768 (KAT 100/100, interop and mutation gates passed), while the **public TLS transport is still X25519** — ML-KEM hybrid key exchange is not negotiated in the handshake, and the certificate chain remains classical (hybrid KEX is not PQ authentication). 关于应用层与传输层的 PQC 启用边界，详见 [docs/pqc-boundary.md](docs/pqc-boundary.md)。
>
> **Note**: All research components (LookingGlass, VWZ) are **default-off** and do not provide cryptographic security guarantees. See [Security Model](#security-model) for details.

### Engineering Verification

This section states what has been verified and how to re-run it. It is **not** a claim of production readiness: FIBEMATE is an engineering-verification and evidence-generation project, not a hosted cryptographic service.

- **Application-layer hybrid KEX (Path C-2)** - SM2 + ML-KEM-768 at the application layer (IANA 4590 reference; not a TLS group) ✅ 5/5 E2E, timestamped as lg-053/lg-057
- **Dual-track graceful degradation** - verified behaviour: standard clients fall back to classical ECDH; tested, not operated as a production endpoint

---

## 🟢 Verified Components (Default-On · Self-Tested)

These components form the **trusted security foundation** of FIBEMATE. All claims backed by runnable test scripts.

| Module | Description | Verification |
|--------|-------------|-------------|
| **ML-KEM-768** | C Native + WASM dual implementation, FIPS 203 compliant | 100-vector KAT (`packages/pqc-kem/test/kat/mlkem-768-KAT.rsp`) + 10,000-round round-trip (`scripts/kat-quick.js`) ✅ |
| **SLH-DSA** | pqc_sphincsplus WASM (FIPS 205), signature 7,856B | WASM integration; **TVLA not performed** (docs/MEASUREMENTS.md) |
| **SM2 ECDH** | BigInt scalar masking + projective randomization · **⚠️ JS BigInt not constant-time (platform limit)** | TVLA 5/5 PASS (v1.2 masked, statistical, N=5,000, as of 2026-06-18) · see [Security Model](#security-model) |
| **SM4-αGCM** | α=7.5 authenticated encryption, auto-select M2C or SM4 | 10/10 PASS |
| **SM3 Hash** | GB/T 32905 compliant | KAT PASS |
| **Application-layer hybrid KEX** | Path C-2 (SM2+ML-KEM-768); not a TLS group | Path C-2 5/5 |
| **OPK Pre-Keys** | X3DH async handshake, 7/7 PASS | E2E closed |

It is worth being explicit about what is **not** in the table above, because a heading that says "verified" invites the assumption that everything adjacent to it is verified too:

| Module | Status |
|--------|--------|
| **fml-dsa** (FIPS 204 / ML-DSA-44/65/87) | Phase 1 on the `@noble` backend, cross-Noble interop verified against an oracle, **unaudited and not on the production path**. Benchmarks: [bench/BENCHMARK-2026-07-31.md](packages/fml-dsa/bench/BENCHMARK-2026-07-31.md), p50 within 30% of `@noble/post-quantum`. ACVP coverage is keyGen 75/75 through the `@noble` backend (3 parameter sets, 25 each); sigGen and sigVer vectors are not in the tree, so nothing here claims signature-vector coverage. See [docs/MEASUREMENTS.md](docs/MEASUREMENTS.md). |
| **FPGA v5** — NTT pipeline + LFSR PRNG + fault protection | [43/43](scripts/fpga-l8l9-43-test.js) ✅ **behavioural model, not on-hardware** ([evidence](evidence/fpga-l8l9-43/2026-11-14.json)) · WNS=9.755ns（综合时序 MET @ 50 MHz；仓内六份 Vivado 报告为 8.136–9.795 ns，见 [测量登记](docs/MEASUREMENTS.md)）· ILA+L4 |
| **L4 Formal Verification** — TLA+ state machine · Path C-2 (SM2+ML-KEM-768) · 7 invariants + 1 liveness property · 26,115 distinct states (133,891 generated, measured 2026-11-14) · TLC EXIT 0 ([evidence](evidence/tla-c2/2026-11-14.json)) · TSR lg-069 覆盖的是 2026-07-14 版 C2.tla（sha256 8e1a6d40…），当前模型（e07cf5e3…）尚未单独存证 | ✅ Engineering grade L4 — not a security certification |

---

## 🔬 Experimental Research Components (Default-Off · No Security Guarantees)

> ⚠️ These components **provide no cryptographic security guarantees** and are **never in the production encryption path**. They must be manually enabled.

| Module | Description | Status |
|--------|-------------|--------|
| **VWZ Signature** | Vandermonde-Wronskian-Zariski tensor scheme (k=16, NIST-1 128-bit) | 148/148 ✅ (experimental/vwz-lg branch)<br>VMQ-SPARSE hardness assumption · No reduction to standard LWE · Pending peer review |
| **LookingGlass v2** | Algebraic group representation binary obfuscation tool 🔬 | v2.1 WASM 77/77 (**historical**; current research line v2.4.0 per site footer) · No security claims |

---

### Physical Security Verification Status

| Level | Status | Detail |
|-------|--------|--------|
| Software TVLA | ⚠️ 3 of 9 PASS | core ops (keygen/encapsulate/decapsulate) PASS at N=5,000, threshold \|t\|<4.5; 6 non-core ops exceed it and are argued non-exploitable — [evidence](evidence/tvla/tvla-mlkem-9ops-3pass-6fail.json) |
| SM2 v1.2 masked TVLA | ✅ tested | 5/5 PASS, N=5,000, max \|t\|=2.06 (decrypt), as of 2026-06-18 (tvla-sm2-masked-report.json) |
| SM2 v1.3 Ladder (**archived**) TVLA | ✅ tested | 20/20 PASS orders 1–4, N=10,000, max \|t\|=1.8151, as of 2026-06-20 (tvla-sm2-high-order-report.json, 489.7s) |
| SM2 v1.4 (current source) | ⚠️ pending | verify-blinding post-fix JSON missing (P2, docs/SM2_TVLA_STATUS.md) |
| FPGA ILA+L4 Timing | ✅ Complete | WNS=9.755ns（综合口径，非硅片实测；见 docs/MEASUREMENTS.md 登记行） |
| Hardware ChipWhisperer | ⚠️ Pending | CH340G 5V level mismatch; pending CP2102/FT232 replacement |
| Target Completion | **no committed date** | blocked on level-shifter / capture-board replacement |

---

## 📄 Publications

- **VWZ: A Vandermonde-Wronskian-Zariski Tensor Trapdoor for Compact Post-Quantum Signatures.**
  Tianhe Liu. IACR Cryptology ePrint Archive, Report 2026/110618, 2026 *(submission returned after editorial review)*.
  NIST Security Level 1 parameters: signature 80 bytes, public key 1.76 KB.
  43 cross-validation tests passed (paper implementation); 148 extended functional tests passed (external suite).
  [PDF](papers/vwz-eprint-2026.pdf) · [ePrint](https://eprint.iacr.org/2026/110618) *(submission returned after editorial review)* · [VWZ Challenge](https://fibemate.net/vwz-challenge) · [Hardness: VMQ-SPARSE](docs/research/route-c-lvwz-phase1-math.md) · [Cryptanalysis simulation](docs/research/phase2_lvwz_simulation.py) · [Code](https://github.com/Lennonhaha/fibemate) · [148-Test Report](docs/vwz-148-test-report.md)

  Underlying assumption: VMQ-SPARSE (Vandermonde Multivariate Quadratic tensor orbit pseudorandomness), a novel tensor-based hardness assumption distinct from lattice assumptions such as LWE. The paper does not contain a security reduction to any standard well-studied problem.

> TSR vwz-076 — FreeTSA RFC 3161 timestamp (2026-07-17 11:30:15 GMT, serial 0x06497CB4): [vwz-076-main-20260717.tsr](papers/vwz-076-main-20260717.tsr)

**Preprint — Zenodo, 2026-12-10.** *Measuring What the Gate Cannot See: Constant-Time JavaScript and the Limits of Shared-Runner TVLA.* Tianhe Liu. DOI [10.5281/zenodo.25044207](https://doi.org/10.5281/zenodo.25044207) · concept DOI [10.5281/zenodo.25044206](https://doi.org/10.5281/zenodo.25044206). Earlier deposit (2026-12-03, carries the reproducibility archive): 10.5281/zenodo.24793593.
Four measurements, each tied to an as-of commit: hardened ML-DSA/ML-KEM field and NTT layers validated with no-secret control groups; a shared-CI-runner methodology whose five NTT TVLA runs span median |t| from 3.64 to 33.96 (a negative result); 73 of 319 SBOM components with invalid PURLs silently skipped while the gate reported success; and a black-box audit of a multi-instance transparency log whose verifier prints verdicts about objects it never identified. CC BY 4.0.

**Preprint — Zenodo, 2026-10-30.** *Engineering Verification of PQC: A Case Study on Formalizing VWZ in Isabelle/HOL and Supply Chain Integration (CBOM).* Tianhe Liu. DOI [10.5281/zenodo.23808518](https://doi.org/10.5281/zenodo.23808518) · concept DOI [10.5281/zenodo.23808517](https://doi.org/10.5281/zenodo.23808517).
A literal-first formalisation case study: VWZ obligations machine-checked in Isabelle/HOL, plus CBOM supply-chain integration. CC BY 4.0.

**Defensive publication — Zenodo, 2026-11-30.** *Side-Channel Evaluation of Falcon-512 Key Decoding and Hybrid PQC Downgrade Invariants.* Tianhe Liu. DOI [10.5281/zenodo.24686072](https://doi.org/10.5281/zenodo.24686072) · concept DOI [10.5281/zenodo.24686071](https://doi.org/10.5281/zenodo.24686071).
Two independent disclosures: (1) a timing evaluation of Falcon-512 secret-key decoding in a JavaScript/JIT runtime, which reports a null result at a stated resolution — no single-coefficient effect of 2.5 µs or larger, 500,000 samples per class over three runs, 1,536 coefficients with FDR control over 3,072 tests; (2) the version-pinning and capability-stickiness invariants a shipped desktop client enforces against hybrid-to-classical downgrade, each paired with the negative test that fails on the pre-fix build. The source documents are also readable in this repository; the archive adds an immutable snapshot and a single citation target, and does not claim to be the first disclosure.

**Defensive publication — Zenodo, 2026-11-30.** *CBOM Identifier Decomposition and Multi-Device Read By Epoch Invariants.* Tianhe Liu. DOI [10.5281/zenodo.24687657](https://doi.org/10.5281/zenodo.24687657) · concept DOI [10.5281/zenodo.24687656](https://doi.org/10.5281/zenodo.24687656).
Two mechanisms: (1) a CycloneDX BOM builder that parses registered identifiers — TLS cipher suites, supported groups, FFDHE groups, signature schemes, JWA values — into their constituent algorithms instead of enumerating whole strings, plus a suppression rule set that omits mentions rather than annotating them, because CycloneDX has no "not a use" marker; measured on the ShorList catalogue, recognition rose from 203 to 807 of 1,429 positive forms, wrong-family rows fell from 4 to 0 and false alarms on 172 decoys from 16 to 0. (2) The multi-device ReadBy epoch invariants that keep an unread badge and a sender's read state consistent when each is computed from a different device set, with seven tests, two of them controls. Code is quoted from pinned public commits; a third candidate with no implementation behind it was excluded, not written up.

**Defensive publication — Zenodo, 2026-12-01.** *Fail-Closed Drift Gates and Red-Then-Green Gate Tests.* Tianhe Liu. DOI [10.5281/zenodo.24692419](https://doi.org/10.5281/zenodo.24692419) · concept DOI [10.5281/zenodo.24692418](https://doi.org/10.5281/zenodo.24692418).
Two mechanisms: (1) a documentation-to-artefact drift gate with a six-state decision table that separates signal from verdict — incomparable shapes become `ambiguous`, unbacked claims become `unbound`, and only a bound out-of-tolerance pair becomes `drift`; the policy is explicit (`drift` / `review` / `none`), so missing evidence is never silently counted as agreement. (2) A red-then-green test discipline for the gate itself: the same corpus must fail before the document is corrected and pass after, because a green-only test also passes when the gate never fails. Code is quoted from a pinned public commit; measured output is red `drift=1 exit=1`, green `drift=0 exit=0`, suite 96/96.

**Upstream inclusion — ShorList, 2026-11-30.** The `cbom-tools` adapter was merged into [ShorList](https://github.com/shorlist/shorlist), an independent cryptographic-asset catalogue ([PR #4](https://github.com/shorlist/shorlist/pull/4), merge commit [`4b62731`](https://github.com/shorlist/shorlist/commit/4b62731)). The catalogue validated its 2,099 rows against the schema; on the quantum axis the adapter recognised 807 of 1,429 positive forms (56.5%) with 0 false alarms across 172 decoys, and the suite passed 198 tests at the merge head. Inclusion is not an audit: the maintainer reproduced the adapter's behaviour, not the scanner's output.

**Technical report — in-repo, 2026-12-12.** *Finding the Truth in a 750 MB Dataset: A Case Study on False Positives and Tampering in ML-KEM Side-Channel Data.* Tianhe Liu. [Full text](docs/research/finding-the-truth-in-a-750mb-dataset.md).
A public ML-KEM-512 side-channel dataset was found rewritten at the input layer (traces preserved, 127 MB of HDF5 free space). On the official artifact a stable fixed-vs-random difference (t = 17.9 at 9.99 µs) survives jitter control (KS p = 0.96), but a 4,896-model HW/HD/Montgomery/bit-reversal CPA sweep peaks at |r| = 0.1303, below the multiple-comparison null of 0.137. No key-recovery claim.

---

## ⚡ Performance Benchmarks

### Benchmarking Environment

To ensure reproducibility, all performance data is captured under the following standardized environment. **To replicate these results, follow the setup in `BUILD.md`.**

| **Component** | **Specification** |
| :--- | :--- |
| **CPU** | Intel Xeon Platinum 8369B (2 vCPUs allocated) |
| **Memory** | 4 GB RAM |
| **Software** | Node.js v22.22.0 (Pure JavaScript, no native bindings for benchmarks) |
| **WASM Build** | `wasm-opt -O4` (aggressive optimization) |
| **FPGA** | Artix-7 XC7A35T-2 FGG484 (shipped timing reports); sys_clk constrained **50 MHz** (period 20.000 ns, fpga/constraints/a7lite_35t.xdc); e.g. timing_v5_3_bpfix.rpt 2026-07-10, WNS 9.752 ns |
| **Network** | Localhost loopback (to eliminate network latency variables) |
| **Test Duration** | 10,000 operational rounds per benchmark, single-threaded |

### End‑to‑End Performance (Engineering Baseline)

All measurements on the above environment. Single-run average over 10,000 rounds.

[📊 Full Report + Charts](www/docs/performance-benchmarks-2026-07-18.md)

| Algorithm | Operation | Throughput | Latency (avg) | Notes |
|-----------|----------|------------|---------------|-------|
| **ML-KEM-768** | Full KEM | **107/s** | 9.4 ms | Pure JavaScript, KAT 10K ✅ |
| **ML-KEM-768 (C)** | Full KEM | **~3,200/s** | 0.308 ms | C Native Addon (AVX2), 9.6× vs JS |
| **RSA-2048** | KeyGen | 17/s | 60 ms | Node.js native |
| **ECDSA P-256** | Sign | **578/s** | 1.73 ms | Node.js native |
| **SM2** | Sign | 205/s | 4.87 ms | BigInt ECC v1.3 |
| **VWZ** (C) | Sign | ⚠️ Experimental | — | ⚠️ EPrint submission returned · Default‑Off |
| **FPGA NTT v5** | 256 **benchmark samples (not a test count)** | — | — | WNS 9.755ns（综合；见 docs/MEASUREMENTS.md 登记行） |

---

## Quick Start

### Prerequisites

| Requirement | Version | Notes |
|-------------|---------|-------|
| Node.js | ≥ 18 | 20 or 22 recommended |
| npm | ≥ 9 | — |
| Git | ≥ 2.30 | — |
| C++ compiler | C++17 | Required for native addon (gcc/clang/MSVC 2019+) |
| Python | ≥ 3.8 | Required by node-gyp |

Optional but tested:

- Rust ≥ 1.70 (WebAssembly / wasm-pack)
- OpenSSL ≥ 3.0
- Vivado 2023+ (FPGA RTL)

### Build

```bash
git clone https://github.com/Lennonhaha/fibemate.git
cd fibemate
npm install
```

#### Native Addon (C, ML-KEM-768 NTT)

The C native addon provides high-performance ML-KEM-768 (keygen ~103 µs, vs. ~1.19 ms pure JS).
It is automatically built when the prerequisite toolchain is available.

The addon is verified in CI across Ubuntu 22.04 with Node 20 and 22, passing
roundtrip, Self-KAT (100/100), and the repo's 100-vector NIST-derived KAT sample (500 assertions; not full ACVP coverage) checks. See
[`.github/workflows/native-build.yml`](.github/workflows/native-build.yml).

```bash
# The addon builds automatically:
cd packages/pqc-kem && npm install

# Manual rebuild (release mode):
npm run build:native:release

# Verify the native backend loaded:
node -e "const pk = require('.'); console.log('Backend:', pk.usingNative ? 'C NATIVE' : 'JS (no addon)'); const kp = pk.generateKeypair(); console.log('ML-KEM-768 OK:', kp.publicKey.length + 'B pk')"
```

**Troubleshooting:** If `usingNative` is `false`, confirm:

- C++17 compiler is in `PATH`
- Python 3.x is in `PATH` (node-gyp requirement)
- On Windows: Visual Studio Build Tools or MSVC 2019+
- Re-run `npm install` in `packages/pqc-kem/`

The system falls back to pure JS automatically — all KAT vectors pass on both backends.

**Core verification (pure JS, no native dependency):**

```bash
node -e "const m=require('./packages/pqc-kem/src/ml-kem-768.js'); const kp=m.generateKeypair(); console.log('ML-KEM-768 JS:', kp.publicKey.length+'B pk')"
```

### Run

```bash
# Development
npm start

# Production
pm2 start ecosystem.config.template.js

# Service listens at http://localhost:3001 by default
# Nginx reverse proxy example: see BUILD.md
```

---

## Test Scripts

All claims in Core Features are backed by runnable test scripts in `scripts/`:

| Script | Purpose | Tests |
|--------|---------|-------|
| [`ci-gm-sm2.cjs`](scripts/ci-gm-sm2.cjs) | SM2 sign/verify + encrypt/decrypt CI (JS↔Python) | 100 + 100 |
| [`ci-gm-sm3.cjs`](scripts/ci-gm-sm3.cjs) | SM3 hash CI | 30 |
| [`ci-gm-sm4.cjs`](scripts/ci-gm-sm4.cjs) | SM4-GCM AEAD CI | 30 |
| [`ci-mlkem-kat.cjs`](scripts/ci-mlkem-kat.cjs) | ML-KEM-768 roundtrip CI | 100 |
| [`vwz-148-test.js`](https://github.com/Lennonhaha/fibemate/blob/experimental/vwz-lg/scripts/vwz-148-test.js) | VWZ 148 extended functional tests (in experimental/vwz-lg branch) | 15 groups, 148 tests |
| [`fpga-l8l9-43-test.js`](scripts/fpga-l8l9-43-test.js) | FPGA L8+L9 cross-validation behavioral model | 43/43 PASS |
| [`kat-quick.js`](scripts/kat-quick.js) | ML-KEM-768 KAT quick sampling (supports --samples 10000) | 100/10,000 encap/decap roundtrips |
| [`kat-bench.js`](scripts/kat-bench.js) | KAT performance benchmark | Throughput & latency |
| [`tsr-verify.sh`](scripts/tsr-verify.sh) | RFC 3161 TSR verification | DigiCert / FreeTSA |
| [`stress-test.js`](scripts/stress-test.js) | Load/stress endurance testing | Sustained load |

### Test

```bash
# All core tests
node test/test-fibemate.js

# Per-module tests
node test/test-fibemate.js       # ML-KEM KAT (fixed-seed + vector + round-trip)
node scripts/kat-diag.js         # KAT diagnostic
node test/test-cross-lang.js     # Cross-language verification
```

> **Software/Firmware Integrity** (FIPS 140-3 §11.9): `test/test-fibemate.js` Track 3b compares the ML-KEM-768 module SHA-256 against the committed baseline in [`test/INTEGRITY-MANIFEST.json`](./test/INTEGRITY-MANIFEST.json) — see [docs/INTEGRITY-MANIFEST.md](./docs/INTEGRITY-MANIFEST.md) for the evidence chain and update procedure.

---

## Project Structure

```text
fibemate/
├── src/                 # Server source
│   ├── index.js         # Express entry
│   ├── pqc-hybrid-server.js  # Path C-2 hybrid KEX
│   ├── opk-server.js    # X3DH pre-key protocol
│   └── crypto/          # Obfuscation / padding / filters
├── packages/pqc-kem/    # PQC KEM package (ML-KEM-768 WASM + C bindings)
│   └── src/             # KEM implementation
├── www/                 # Frontend resources
│   ├── index.html       # Main site
│   ├── crypto/          # Browser crypto modules (ML-KEM, SM2, SM3, SM4, PQC hybrid)
│   └── docs/            # Documentation + TSR evidence (lg-001~lg-119, gaps not reused)
├── fpga/rtl/            # FPGA RTL (Verilog) — 26 modules, published in full
│   └── (bitstreams: release fpga-bitstreams-v4, SHA-256 in README.md)
├── c-stm32/             # STM32 C framework
├── scripts/             # CI / build / TVLA cross-verify
├── papers/              # Publications: VWZ ePrint 2026/110618
├── package.json
├── LICENSE              # GPLv3
├── README.md            # This file
├── CITATION.cff         # Citation metadata
├── BUILD.md             # Build and deployment guide
├── .pre-commit-config.yaml   # Multi-language pre-commit hooks
├── docs/
│   ├── testing.md              # 4-layer CI pipeline + functional + compatibility tests
│   ├── quality-assurance.md    # 7-layer QA architecture blueprint
│   ├── security-limitations.md # Security boundaries & stability weighting
│   ├── audit-package-2026-07-22.md  # Third-party audit package
│   ├── platform-matrix.md      # Multi-platform test matrix
│   └── VULNERABILITIES.md      # Vulnerability tracking (FIB-001~)
```

---

## Formal verification

The Isabelle models prove properties of a model under stated assumptions, with explicit `sorry`
holes. Measured list and what each assumption hides:
[docs/FORMAL-VERIFICATION-LIMITS.md](docs/FORMAL-VERIFICATION-LIMITS.md).

## Security Model

FIBEMATE implements a **defense-in-depth** architecture across three layers (research components excluded):

| Layer | Content | Security Level |
|-------|---------|----------------|
| **L1-L7** | Standard ML-KEM-768 + SLH-DSA + SM2 ECDH | 128-bit classical + 128-bit PQC |
| **L8** | Runtime integrity detectors (43/43 PASS) | Logical integrity |
| **L9** | Hardware fault protection (FPGA v5) | Physical attack surface |

> **Important**: LookingGlass (v1 archived, v2 algebraic group experiment) and VWZ are **experimental, default-off research components**. They are purely lossless linear-transform binary obfuscation experiments with **no cryptographic security guarantees**. Neither improves LWE lattice hardness. Default-closed, never in the production encryption path.

### Signature interoperability — measured against an independent implementation

Two implementations can each pass their own tests and still disagree with each other, so
this is measured on the pair, not on either side alone:

```bash
node scripts/interop/dsa-matrix.mjs        # writes docs/interop-matrix.json
```

| suite | cells | result |
|---|---:|---|
| ML-DSA-44 | 21/21 | PASS |
| ML-DSA-65 | 21/21 | PASS |
| ML-DSA-87 | 21/21 | PASS |

Run against `@noble/post-quantum@0.7.1` (oracle), `fml-dsa@0.1.1`, Node 22. Report
sha256 `9cbe13b560d0c2fb729043616b25efc2baa5b62ca394a317294d0cfb87d94e81`
(`docs/interop-matrix.json`, canonical JSON, no timestamps).

What the cells actually say:

- **seeded keygen is byte-identical** — same 32-byte seed produces the same public *and*
  secret key on both sides, for three seeds per suite;
- **deterministic signing is byte-identical** — with `extraEntropy: false` the signature
  bytes match, so the disagreement is not hiding inside randomisation;
- **cross-verification holds in both directions** — our signature verifies in the oracle,
  and the oracle's randomised signature verifies here;
- **the negatives fail** — a signature with one flipped byte and a signature checked
  against a different message are both rejected by both sides. Without these two cells
  the four above would be a round trip proving only self-consistency.

Signatures from *randomised* signing differ byte-wise by design (different `rnd`); that
is why the deterministic cell exists and why the cross-verify cells use fresh signatures
rather than comparing bytes.

### Research Components — Honest Characterization

| Component | What it is | What it is NOT |
|-----------|-----------|----------------|
| **LookingGlass v2** | Binary obfuscation via algebraic group representations (wreath product recursion); educational / hardware self-test aid | Not a cryptographic security primitive; does not enhance LWE hardness |
| **VWZ** | Tensor-based signature scheme (Vandermonde-Wronskian-Zariski); research exploration | Not production-ready; relies on VMQ-SPARSE (novel tensor-based hardness assumption); no reduction to standard LWE; pending peer review |

### Lattice Security Analysis — ML-KEM Concrete Hardness

The security of ML-KEM rests on the hardness of the Module-Learning With Errors (MLWE) problem.
FIBEMATE provides a **two-part evidence chain** validating this assumption:

**Part 1 — Experimental (Negative Results):** Hand-crafted LLL/BKZ attacks against small-scale LWE instances all fail, confirming that even trivial LWE lattices resist basic lattice reduction.

| Experiment | Parameters | Result |
|------------|-----------|--------|
| LLL (pure Python) | n=40, q=1009, rank ≈120 | ❌ No abnormally short vector found |
| BKZ Kannan Embedding (SageCell) | n=5/10/15, q=101, β=2~20 | ❌ All FAIL — BKZ-β≤20 insufficient |

> 📄 Full experiment records: `lwe-experiment-v2.py` + `lwe-lll-experiment-notes_2026-07-31.md`

**Part 2 — Standard Analysis (lattice-estimator):** Using malb/lattice-estimator, the industry-standard tool for concrete LWE security estimation.

```text
>>> LWE.primal_usvp(schemes.Kyber512)
rop: ≈2^143.8, red: ≈2^143.8, δ: 1.003941, β: 406, d: 998, tag: usvp
```

| Parameter Set | BKZ Block Size β | Classical Security | Quantum Security | NIST Category |
|---------------|-------------------|---------------------|-------------------|---------------|
| ML-KEM-512 | ≈406 | ~143.8-bit | ~131-bit | **Category 1** |
| ML-KEM-768 | ≈583* | ~185-bit | ~168-bit | **Category 3** |
| ML-KEM-1024 | ≈772* | ~233-bit | ~212-bit | **Category 5** |

> *ML-KEM-768/1024 BKZ-β values extrapolated from NIST category levels. Precise values require SageMath ≥9.4. See [ML-KEM Security Estimate](www/docs/ml-kem-security-estimate.md) for full methodology and attack breakdown (usvp, bdd, dual, dual_hybrid, bkw).

**Key Insight:** BKZ-β=406 represents a computation far beyond any known classical or quantum capability (Core-SVP cost: 2^143.8 classical, 2^131.0 quantum). The gap between our experimental β≤20 and the required β≥406 demonstrates **exactly why LWE is hard** — not as an abstract claim, but as a measurable, reproducible fact.

> 📄 Full analysis: [docs/ml-kem-security-estimate.md](www/docs/ml-kem-security-estimate.md)

### Known Limitations

- No formal security reduction to standard lattice assumptions
- Physical TVLA (oscilloscope/ChipWhisperer) not yet performed
- Third-party audit not yet completed
- This is an engineering demonstration, not a certified product

---

## Project Boundaries & Roadmap

### Known Constraints & Boundaries

- **Security Audits:** This project has not undergone a formal, third-party security audit. It is an engineering demonstration.
- **Cryptographic Reductions:** Research components (VWZ) are experimental and lack a formal reduction to standard lattice assumptions. Its Isabelle/HOL corpus currently contains **41 `sorry` placeholders** (4 in the obligation ledger, 37 scaffolding) and is built with `quick_and_dirty`, so it is **not a complete formal proof**.
- **Physical Side-Channel:** Hardware TVLA (ChipWhisperer) is pending due to a level shifter issue (no committed date; blocked on capture-board replacement).
- **Hardware Provisioning:** The FPGA source is published in this repository: 26 Verilog modules under `fpga/rtl/` (23 of them the NTT pipeline under `fpga/rtl/ntt/`), plus 13 prebuilt bitstreams published as the [`fpga-bitstreams-v4` release asset](https://github.com/Lennonhaha/fibemate/releases/tag/fpga-bitstreams-v4) (not in the source tree; SHA-256 in `fpga/releases/README.md`). Nothing in it is held back: the whole design is buildable from source in the tree. What the RTL has **not** had is independent review: per `SECURITY.md` it is In Development, not Signoff, and the physical TVLA run is still pending, so it is published without a security claim attached to it. The same sources are also preserved as timestamped evidence in the TSR archive (`docs/tsa/2026-06-25/hardware/`, e.g. `ntt_core.v`, `ntt_core_pipe.v`). One exception, so this is not read as a blanket claim: the VWZ research-line BRAM solver RTL is a separate artifact and remains withheld pending an internal readiness assessment (see `SECURITY.md`).

### Future Roadmap

| Timeline | Milestone | Status |
| :--- | :--- | :--- |
| **Q3 2026** | **Public Launch & Outreach** — 8/31 open-source launch, extensive documentation, community engagement | 🟢 In Progress |
| **TBD (blocked)** | **Hardware Security Audit** — Complete physical TVLA evaluation of FPGA implementation | ⏳ Planned |
| **Q1 2027** | **Cross-Platform Expansion** — Expand native bindings to Python/Rust for broader accessibility | 📋 Planned |
| **Q2 2027** | **Formal Security Audit** — Engage a third-party firm for comprehensive cryptographic audit | 📋 Planned |
| **2027-2028** | **Community Growth** — Build developer community, support additional PQC standards (e.g., FALCON) | 📋 Planned |

---

## Implementation Notes

### ML-KEM-768 Implementation

FIBEMATE's ML-KEM-768 implementation uses **NTT-domain** coefficient representation, fully compliant with NIST FIPS 203 (§4.3). All cryptographic primitives (NTT, BaseCaseMultiply, compress/decompress, byteEncode/Decode, cbd2, sampleNTT) have been byte-level verified against independent reference implementations.

**Verification status:**

- ✅ NIST FIPS 203 compatible (NTT domain)
- ✅ Cross-validated with independent implementations: 200/200 both directions
- ✅ Cross-validated against FIPS 203 reference: 10,000/10,000 both directions
- ✅ 10,000-round encaps→decaps round-trip consistency passed (not a NIST vector comparison)
- ✅ KEM 1,000 stress: 1,000/1,000 (8.9s)
- ✅ All primitives byte-level verified

**Interoperability:**

- ✅ Compatible wire format with NIST FIPS 203 reference implementation
- ✅ Cross-validated with multiple independent implementations

**Design decisions:**

- NTT domain throughout (aligns with FIPS 203 standard)
- polyMulNTT uses BaseCaseMultiply with `ZETAS[64+⌊i/2⌋]`
- s and t stored in NTT domain (byteEncoded₁₂), reducing repeated transforms
- compress uses `rnd = floor(Q/2) = 1664` matching standard reference

**History:** Originally implemented in time domain; migrated to NTT domain on 2026-07-21. See [docs/design-decisions.md](./docs/design-decisions.md) for migration rationale.

### Nonce Truncation Bug (Fixed 2026-07-18)

A 16-to-8-bit nonce truncation in `samplePoly` caused the ML-KEM A matrix to degenerate (all rows identical). Discovered via external KAT cross-verification on 2026-07-18, fixed in commit `fb8a73c`. Internal round-trip tests still pass (6/6). The bug survived ~2 months before being caught because purely internal tests cannot detect degenerate matrices — only external KAT comparison exposes this class of error. See [docs/design-decisions.md](./docs/design-decisions.md) for details.

---

## IANA 4590 (reference, not a FIBEMATE registration)

IANA's TLS Supported Groups registry lists code point **4590** as `curveSM2MLKEM768`, defined by [`draft-yang-tls-hybrid-sm2-mlkem-04`](https://datatracker.ietf.org/doc/draft-yang-tls-hybrid-sm2-mlkem/) (revision -04, 2026-12-21; same wire format). -04 applies to (D)TLS 1.3 and asks IANA to update the existing 4590 entry by changing DTLS-OK from N to Y and pointing the reference at -04; as of 2026-12-30 the registry still lists `[draft-yang-tls-hybrid-sm2-mlkem-03]` with `DTLS-OK=N`. It carries `Recommended=N` and is not an RFC. The assignment belongs to the draft's authors; FIBEMATE does not own or hold it. FIBEMATE is an implementation that references the code point for engineering verification.

FIBEMATE implements engineering verification of the SM2+ML-KEM-768 hybrid scheme:

- **TLS Layer** (Path A): X25519MLKEM768 — shelved (permanently closed 2026-08-25; hybrid TLS requires OpenSSL ≥ 3.5 or a replacement TLS terminator — 2027 backlog); build artifacts retained for reference
- **Application Layer** (Path C-2): SM2+ML-KEM-768 HTTP-layer hybrid KEX, TSR lg-053/lg-057

See [draft-yang-tls-hybrid-sm2-mlkem](https://datatracker.ietf.org/doc/draft-yang-tls-hybrid-sm2-mlkem/).

---

## Contributing

FIBEMATE welcomes contributions from the PQC community. Here's how to get involved:

- **Good First Issues** — See [Good First Issues](./docs/good-first-issues.md) for tagged tasks suitable for new contributors
- **Discussions** — Join the conversation on [GitHub Discussions](https://github.com/Lennonhaha/fibemate/discussions)
- **Security** — Report vulnerabilities privately via [SECURITY.md](./SECURITY.md)
- **Citation** — If you use FIBEMATE in your work, cite via [CITATION.cff](./CITATION.cff)

---

## 📖 Cite this work

Referencing the platform or the defensive publications:

```bibtex
@techreport{liu_fibemate_defensive_2026,
  author      = {Liu, Tianhe},
  title       = {Defensive Publication: Side-Channel Evaluation of Falcon-512 Key
                 Decoding and Hybrid PQC Downgrade Invariants},
  institution = {Zenodo},
  year        = {2026},
  month       = nov,
  doi         = {10.5281/zenodo.24686072},
  url         = {https://doi.org/10.5281/zenodo.24686072},
  note        = {Concept DOI: 10.5281/zenodo.24686071}
}

@techreport{liu_fibemate_defensive_cbom_2026,
  author      = {Liu, Tianhe},
  title       = {Defensive Publication: CBOM Identifier Decomposition and
                 Multi-Device Read By Epoch Invariants},
  institution = {Zenodo},
  year        = {2026},
  month       = nov,
  doi         = {10.5281/zenodo.24687657},
  url         = {https://doi.org/10.5281/zenodo.24687657},
  note        = {Concept DOI: 10.5281/zenodo.24687656}
}

@techreport{liu_fibemate_defensive_gates_2026,
  author      = {Liu, Tianhe},
  title       = {Defensive Publication: Fail-Closed Drift Gates and
                 Red-Then-Green Gate Tests},
  institution = {Zenodo},
  year        = {2026},
  month       = dec,
  doi         = {10.5281/zenodo.24692419},
  url         = {https://doi.org/10.5281/zenodo.24692419},
  note        = {Concept DOI: 10.5281/zenodo.24692418}
}

@software{liu_fibemate_platform_2026,
  author = {Liu, Tianhe},
  title  = {FIBEMATE: a PQC engineering verification platform},
  year   = {2026},
  url    = {https://github.com/Lennonhaha/fibemate}
}
```

Machine-readable metadata lives in [CITATION.cff](./CITATION.cff).

---

## 🎨 Visualization Dashboards

All dashboards live at **[fibemate.net/docs/](https://fibemate.net/docs/)** — no install, just a browser.

| Category | Dashboard | Description |
|:---|:---|:---|
| 🎯 Scorecard | `cars-radar.html` | CARS 5-dimension 3D radar (keyboard controls: 1-5, S, R, E) |
| 🎯 Scorecard | `ibm-seven-radar.html` | IBM 7-dimension 3D radar with weighted scoring |
| 🎯 Scorecard | `cars-vs-ibm.html` | Dual-framework side-by-side 3D comparison |
| 📊 Dashboard | `pqc-dashboard.html` | PQC readiness — coverage, KAT, TVLA, risk matrix |
| 📊 Dashboard | `pqc-benchmark.html` | Performance benchmark (log scale, 4 backends) |
| 📊 Dashboard | `backend-benchmark.html` | C Native vs Pure JS comparison |
| 📊 Dashboard | `classic-vs-pqc.html` | Classic vs PQC 8-dimension side-by-side |
| 🔬 Analysis | `tvla-dashboard.html` | TVLA side-channel test status (5 algos, 31/36 PASS) |
| 🔬 Analysis | `supply-chain-risk.html` | Supply chain dependency risk graph (12 nodes, 370 files) |
| 🔬 Analysis | `dependency-drilldown.html` | Click → full detail panel per algorithm |
| 🔬 Analysis | `fpga-heatmap.html` | FPGA resource heatmap (LUT/FF/BRAM/DSP, A7-35T) |
| 📈 Trend | `cars-ibm-trend.html` | CARS/IBM score trend 3D timeline |
| 📈 Trend | `project-timeline.html` | Project evolution spiral (25 milestones, 4 phases) |
| 🗺️ Overview | `algo-family-tree.html` | 3D algorithm family tree (18 nodes, 6 branches) |
| 🗺️ Overview | `pqc-security-levels.html` | PQC security level comparison (10 algos, 4 metrics) |

**Current scores**: CARS **77.30** · IBM **63.70 HIGH** — [see scoring details](https://fibemate.net/docs/cars-radar.html)

> ⚠️ **These two numbers are self-assessed with custom rubrics defined in this repository. They are not an external rating, not a certification, and not comparable to scores from other projects that use different weights.** The rubric and its weights are in [docs/ENGINEERING-DISCIPLINE.md](docs/ENGINEERING-DISCIPLINE.md); the measurement date is recorded in [docs/MEASUREMENTS.md](docs/MEASUREMENTS.md).

---

## License

GNU General Public License v3.0 — see [LICENSE](./LICENSE)

### License map

The repository is not under a single license. This table is the authoritative overview; every
row matches a file that states the same thing.

| Scope | License | Notes |
|---|---|---|
| Repository default: web application, protocol implementations, tools | `GPL-3.0-only` | `LICENSE`; root `package.json`; 15 sub-packages |
| `packages/pqc-kem/` (including `native/`) | `Apache-2.0` | Single-package exception. The vendored Kyber sources and their provenance are documented in [`NOTICE`](./NOTICE) |
| `mixnet/` (mixnet service) | `AGPL-3.0` | Network copyleft: running a modified mixnet as a service obliges you to offer its source |
| `mixnet/{entry,exit,middle}/` | `ISC` | Per-node packages |
| Documentation and non-code content (`www/`, `docs/`) | `CC BY-SA 4.0` | See [Documentation License](#documentation-license) below |

Two companion repositories are Apache-2.0 and can be embedded in closed products:
[`fibemate-core`](https://github.com/Lennonhaha/fibemate-core) (pure-JS ML-KEM-768) and
[`fibemate-tools`](https://github.com/Lennonhaha/fibemate-tools) (verifact and the CBOM toolset).

`fibemate-core` is published on npm as
[`fibemate-core@0.1.2`](https://www.npmjs.com/package/fibemate-core) — `npm install fibemate-core@0.1.2`,
released from GitHub Actions with Sigstore provenance, so the tarball can be tied to the commit and
workflow that built it. `0.1.0` is deprecated: it is not FIPS 203 and fails silently against standard
ML-KEM implementations; use `>=0.1.1`. The CBOM toolset ships as `cbom-tools`, `verifact` and `fibemate-xdiff`;
[`docs/cbom-tools-tutorial.md`](https://github.com/Lennonhaha/fibemate-tools/blob/main/docs/cbom-tools-tutorial.md)
in `fibemate-tools` walks through a full ECDH/SM2 → ML-KEM migration with real output at every step.

The five-line version, run against the published tarball rather than the source tree:

```js
const { generateKeypair, encapsulate, decapsulate } = require('fibemate-core');
const { publicKey, secretKey } = generateKeypair();
const { ciphertext, sharedSecret } = encapsulate(publicKey);
const recovered = decapsulate(secretKey, ciphertext);
console.log(Buffer.from(recovered).equals(Buffer.from(sharedSecret))); // true
```

`true` on Node 22. `decapsulate` takes `(secretKey, ciphertext)`, the reverse of some libraries.

Integration guidance: use the Apache-2.0 packages and repositories as the embedding surface, and run
the GPL-3.0 / AGPL-3.0 components as separately deployed services. Network copyleft applies to
`mixnet/` only; nothing else in this repository is affected by it.

### SPDX Policy

All tracked source files (JS/CJS/MJS/TS/C/H/PY/SH) carry an SPDX-License-Identifier header:

```js
// SPDX-License-Identifier: GPL-3.0-only
```

- **Default license**: `GPL-3.0-only` (consistent with `LICENSE` and `package.json`)
- **Enforcement**: CI runs `node tools/add-spdx-headers.cjs check --root .` in the `lint` job — a missing header fails the build
- **Tooling**: `tools/add-spdx-headers.cjs` adds headers idempotently (`add`) or verifies (`check`)
- **Exempt files** (third-party / public-domain / generated, never re-licensed):
  - `packages/pqc-kem/native/` — vendored pq-crystals Kyber reference implementation (upstream `CC0-1.0 OR Apache-2.0`, used here as `Apache-2.0`; see `NOTICE`)
  - `fips205/` — NIST SPHINCS+ reference implementation (public domain)
  - `**/vendor/` — Three.js and other MIT upstream code
  - `www/noble-pq-bundle/` — bundled noble code
  - `*.wasm.d.ts`, `*.min.js`, `sm2-browser.bundle.js` — generated/bundled artifacts
  - `archives/`, `c-stm32/`, `wasm-sm2/` — historical/experimental with separate licensing
- **When to maintain manually**: new source files added without a header will fail CI; run `node tools/add-spdx-headers.cjs add --root .` before committing

## Documentation License

Documentation and non-code content are licensed under [Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)](https://creativecommons.org/licenses/by-sa/4.0/).

The ML-KEM-768 and SLH-DSA implementations are based on NIST FIPS 203/205. The SM2/SM3/SM4 implementations reference Chinese national standards GB/T 32918/32905/32907.

---

## Related Research

- **Jianting Ning et al.** — *Pine: Enabling Privacy-Preserving Deep Packet Inspection on TLS with Rule-Hiding and Fast Connection Establishment.* ESORICS 2020 (**Best Paper Award**). Directly relevant to FIBEMATE's traffic-obfuscation strategies (StaticPad / PerPhase / BudgetPooling) — see [traffic-obfuscation-analysis](docs/traffic-obfuscation-vs-privdpi.md).
- **Jianting Ning et al.** — *LEAP: Leakage-Abuse Attack on Efficiently Deployable, Efficiently Searchable Encryption with Partially Known Dataset.* ACM CCS 2021. Framework for evaluating leakage tolerance if FIBEMATE ever extends to server-side encrypted search.
- **Jianting Ning et al.** — *PrivDPI: Privacy-Preserving Encrypted Traffic Inspection with Reusable Obfuscated Rules.* ACM CCS 2019.
- **Yuchen Xiao, Lei Zhang, Yafang Yang, Wei Wu, Jianting Ning, Xinyi Huang** — *Provably Secure Multi-Signature Scheme Based on the Standard SM2 Signature Scheme.* Computer Standards & Interfaces 89 (2024). Basis of the [sm2-multisig](packages/sm2-multisig/) teaching package.
- **Jianting Ning et al.** — *Anonymous Authentication and Key Agreement, Revisited.* IACR ePrint 2025/1986. Security-model reference for FIBEMATE's X3DH handshake — see [x3dh-anonymity-review](docs/x3dh-anonymity-review.md).
- **Xuelian Cao, Zheng Yang, Daniël Reijsbergen, Jianting Ning, et al.** — *HHGS: Forward-secure Dynamic Group Signatures from Symmetric Primitives.* IACR ePrint 2025/2270. Reference for future group-chat extension of the double ratchet.

---

## Acknowledgments

- **NIST PQC Standardization Project** — ML-KEM (FIPS 203), SLH-DSA (FIPS 205)
- **Open Quantum Safe** — Cross-validation infrastructure
- **OSCCA (Office of Commercial Cryptography Administration)** — SM2/SM3/SM4 national standards (GB/T 32918, GB/T 32905, GB/T 32907)
- **FreeTSA / UnionTrust** — Timestamp Authority for evidence sealing

---

*FIBEMATE — Post-Quantum Cryptography, Engineered.*
