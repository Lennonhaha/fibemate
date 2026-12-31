# FIBEMATE 安全限制与诚实声明

> 版本: v3.3.0 | 最后更新: 2026-08-31

## 本文目的

本文档明确陈述 FIBEMATE 的安全边界、已知限制和不适用范围。**诚实的工程必须声明自己做不到什么**，而不是靠模糊措辞暗示安全增益。

---

## 1. 平台定位

FIBEMATE 是一个 **后量子密码全栈工程演示与验证平台**，不是安全产品。

| 是 | 不是 |
|:---|:---|
| 密码工程参考实现 | 生产就绪的安全库 |
| 多算法互操作性验证 | 商用密码产品 |
| 侧信道缓解技术演示 | 通过认证的安全模块 |
| 开源社区项目 | 企业级安全解决方案 |

---

### 2.0 发布物的版本前提（2026-12-24 实测）

npm 上的 `fibemate-core` 有三个已发布版本：`0.1.0`（2026-11-15）、`0.1.1`（2026-11-27）与 `0.1.2`（2026-12-18）；
`npm view fibemate-core version` 当前返回 **0.1.2**（dist-tags.latest = 0.1.2），2026-12-24 实测。

- **`0.1.0` 的示例密钥已作废**：只作历史留档，不得用于任何新系统或任何“已通过验证”的表述。
- **引用时写版本号，不写“最新版”**：`0.1.2` 之后若再发版，本文的结论只覆盖 0.1.2 及以前。
- 仓库内不存在 `0.12.0` 这个版本（`npm view` 的 `time` 字段只有 0.0.0-stage / 0.1.0 / 0.1.1 / 0.1.2）；
  若在别的材料里看到 `0.12.0`，那是笔误或与 `liboqs 0.12.0`（pin 的 C 库版本）混淆，须逐处更正。

判据（可复跑）：`npm view fibemate-core version`、`npm view fibemate-core time --json`。

## 2. 核心安全短板（P0 高危）

### 2.1 密码理论安全证明缺失

项目自研 VWZ 签名方案基于全新 VMQ-SPARSE 张量困难假设，无标准 LWE 格问题安全归约证明，未经过学术界广泛密码分析验证，安全性未形成共识。该组件仅为实验研究用途，默认关闭，严禁用于安全可信场景。

### 2.2 硬件物理安全验证不完整

FPGA v5 硬件仅完成逻辑时序、ILA 仿真、L8/L9 完整性测试（43/43 PASS），无真实芯片功耗、电磁泄漏侧信道实测数据。当前硬件安全层级仅为**逻辑安全**，不具备物理抗攻击能力，L9 硬件防护安全模型论证存在断层。阻塞原因为 CH340G 5V 电平不匹配，待更换 CP2102/FT232 设备后补全测试（物理 TVLA 原计划 Q4 2026，已标记延期）。
<!-- verifact: begin disposition=narrative why="转述 ePrint 2026/3527 论文在 STM32F303 + ChipWhisperer-Lite 上的时钟毛刺故障注入实验结果，不是 FIBEMATE 产测读数；本段只声明该攻击面不在当前平台验证范围并给出未来 MCU 部署时的防护要求" -->
**故障注入（时钟毛刺）不在当前平台验证范围**：ML-KEM 密钥生成已知可被单指令跳过型时钟毛刺攻击恢复私钥（ePrint 2026/3527：STM32F303 + ChipWhisperer-Lite，2,041 次试验 4.07% 完整恢复，易受攻击窗口约在 keygen 的 82.3%）。该攻击需物理接触与毛刺注入硬件、针对微控制器上的实现；FIBEMATE 的 ML-KEM 运行于 Node（C native）与浏览器（WASM），不在可故障注入 MCU 上运行，故无此威胁面。若未来在 STM32 等 MCU 部署密钥生成，需加入故障注入防护（冗余计算/指令跳过检测）并重新评估。
<!-- verifact: end -->

### 2.3 实验组件隔离存在工程漏洞

VWZ、LookingGlass 等实验组件通过**运行时 Feature Flag** 关闭（`FIBEMATE_EXPERIMENTAL=0` 默认生产模式），所有 `require('experimental/...')` 调用均在 `if (flags.XXX)` 条件块或 `try/catch` 防御块内。

> **整改完成 (P0-01)**：2026-08-25 新增 `scripts/check-experimental-isolation.cjs` CI 门禁脚本，自动化验证 `src/` 目录下所有对 `experimental/` 的 require 均为条件引用（非无条件加载）。CI bom-check job 中已集成此检查。实验代码物理隔离于 `experimental/` 目录，生产入口 `src/index.js` 在 `FIBEMATE_EXPERIMENTAL=0` 下不会加载任何实验模块。

### 2.4 ML-KEM 自定义实现的固有风险

项目早期采用时域多项式实现 ML-KEM-768，与 NIST 标准 NTT 域格式不原生互通，虽已完成全量交叉验证修复历史漏洞（nonce 截断、A 矩阵退化、decapsulate 参数顺序），但自定义实现脱离标准范式，相比原生 liboqs 实现存在更高的隐蔽性实现漏洞风险。内部自测无法完全覆盖标准兼容类缺陷，依赖外部交叉验证兜底。

> 当前状态：2026-07-21 已重写为 NTT 域实现（FIPS 203 §4.3），noble + liboqs 双向 10,000 轮全量通过。长期风险已降低但未消除。

---

## 3. 工程安全局限（P1 中高风险）

### 3.1 形式化验证覆盖范围有限

TLA+ 形式化验证仅覆盖 SM2+ML-KEM C-2 混合握手协议逻辑（7 条不变式 + 1 条时序性质，26,115 distinct 状态 / 133,891 generated，2026-11-14 实测，EXIT 0），未覆盖 ML-KEM 底层运算、SM2 签名加密、Double Ratchet 密钥更新等核心算法模块。无法从数学层面证明算法逻辑在所有攻击模型下均安全，仅能依靠黑盒测试验证功能正确性。

**FO 转换未形式化验证**：Fujisaki–Okamoto 转换，以及 EasyCrypt / Coq 侧的原语级证明，**均未完成**——仓内 `.ec` = 0、Coq `.v` = 0（仓内 38 个 `.v` 均为 Verilog 硬件文件）。这是已知缺口，生产部署前需委托第三方审计（ROADMAP 2027-Q2），对外不得表述为「已形式化验证」。

### 3.2 软硬件安全防护不统一

软件层 SM2、ML-KEM 已完成掩码随机化与常量时间运算；TVLA 结果逐项记录，**不再使用单一汇总通过率**——纯 JS 路径的 NTT / invNTT / modMul 曾在 2026-11 实测出间歇性时序差异（旧协议 NTT |t| 16–86、invNTT 0.92–25.12，见 §3.5 历史段），**已于 2026-11-30 改为无分支实现并复测通过**（新协议中位数 < 1.7，allowlist 清空，见 §3.5）。ML-KEM-768 另完成 ADLA 双统计量测试，未检出输入值依赖时序泄露（PASS）。但 FPGA 硬件 NTT、椭圆运算模块未同步实现同等防护逻辑，硬件层存在独立侧信道攻击面，软硬件安全防护体系不一致。

> 当前硬件仅完成逻辑时序验证（WNS=+9.755ns，综合口径，50 MHz；非硅片实测）。**预硅功耗侧信道评估能力已于 2026-09-07 具备**：预硅功耗 TVLA 流水线（B1/B2/B3 阶段）开发完成并推送，NTT 核双模式 TVLA PASS、ADLA 双统计量 PASS，配套 CI 门禁与方法论文档；这标志着「仿真/预硅层面的功耗侧信道评估能力」已落地。但**芯片级物理侧信道实测（ChipWhisperer 电流钳/EM 探针）原计划 Q4 2026，因 CH340G 5V 电平不匹配已标记延期**，待更换 CP2102/FT232 后补齐，属于「测量」缺口，而非「评估能力」缺口。

### 3.3 无第三方权威安全审计

所有生产组件仅完成自研自测、TVLA 测试、KAT 合规、形式化协议验证，未通过外部第三方密码安全审计、渗透测试、代码审计，无法规避单人开发的思维盲区与实现漏洞。这是生产信任就绪的最大杠杆项。

### 3.4 模糊测试 (Fuzzing) 缺口（P1）

`SECURITY.md` 明确承认 "C native addon has not undergone fuzzing"。实际 C 原生插件位于 `packages/pqc-kem/native/`（binding.gyp + fips202.c / cbd.c / indcpa.c / kem.c），承载 ML-KEM-768 的 C 端口，目前**未经任何模糊测试**，畸形/边界输入下的内存安全（越界读写、整数溢出、堆残留）未被覆盖。

> 检测方式对照（见 §10.2）：KAT 仅验证合法输入；fuzz 才覆盖恶意输入。C 原生插件缺少 fuzz 覆盖，是静默高危漏洞的潜在来源（类比历史 ML-KEM nonce 截断、decapsulate 参数顺序错误——均靠交叉验证而非 fuzz 发现）。

**计划（待启动）**：

- 引入 `libFuzzer` / `AFL++` 针对 `native/` 的边界与异常输入构造 harness（encaps / decaps / keygen 入口）
- 接入 `OSS-Fuzz` 持续模糊测试工作流（CI 门禁，long-running 覆盖）
- 与现有 liboqs C 交叉验证互补：cross-validation 验证正确性，fuzz 验证鲁棒性

状态：⚠️ **未启动** — 当前为官方承认的待办项，尚无专门工作流或已完成报告。

---

### 3.5 纯 JS NTT / invNTT / modMul 的时序测量（2026-11-30 更新：已修复）

`packages/fml-dsa` 的 NTT、invNTT、modMul 曾是纯 JS 路径上的三个泄漏点。2026-11-30 起三者都改为无分支、全 Smi 的实现，测量协议也改成「交错采样 + 同输入对照组 + 三连跑」：

- `modMul`：23 次固定迭代移位-加法梯子，无乘法、无除法、无分支（#781）。
- `NTT` / `invNTT`：自实现 butterfly，`add`/`sub` 用掩码修正、`mul` 走同一梯子、索引只来自循环计数器；不再委托 `@noble/post-quantum` 的 `NTT.encode`/`decode`（其 `mod()` 含 `result >= 0` 分支，并在 46 位乘积上做 `%`）。
- 输出仍与 noble 逐字节一致：2,004 个多项式（边界、负数、随机）对拍相同；`test:all` 33 passed / 0 failed。

新协议实测（每组 5,000 样本，3 次独立 run，阈值 4.5，对照组 |t| 必须 < 4.5）：

| 被测函数 | 中位数 \|t\| | 最大 \|t\| | 对照 \|t\| | 判定 |
|---|---:|---:|---:|---|
| NTT | 0.89 – 0.95 | 2.17 | ≤ 0.42 | OK |
| invNTT | 0.48 – 1.69 | 2.16 | ≤ 0.59 | OK |
| modMul (Barrett) | 0.48 – 1.45 | 2.41 | ≤ 1.30 | OK |
| ctAdd + ctSub | 0.77 – 0.89 | 1.73 | ≤ 0.94 | OK |

**历史数据（2026-11-18，旧协议，作废但保留）**：NTT 51.68 – 85.65；invNTT 0.92 – 25.12（CI 25.79 / 83.15）；modMul 0.37 – 5.25；ctAdd+ctSub 3.32 – 6.55。旧数字的主因不是这些原语「本质上做不到」，而是**块状采样把 CPU 频率漂移当成了信号**：同输入对照组在旧协议下就有 |t| = 8–16。交错采样后对照组降到 0.3–3.3，泄漏才被稳定测出来，修复也才有可验证的判据（#780）。

- **门禁现状（2026-11-30）**：`scripts/tvla-live-gate.cjs` 的允许清单为**空**；任原语中位数 |t| ≥ 4.5（3 次里至少 2 次越线）判 FAIL，对照组越线判 INCONCLUSIVE（exit 3，不得当通过）。`scripts/tvla-summary.js` 与 nightly 已同步去掉 `--allow-leak`。
- **INCONCLUSIVE 不是通过（#970 D-02，2026-12-19）**：verdict 分三种——`PASS`、`FAIL`（效应在泄露方向且越过噪声地板）、`INCONCLUSIVE`（对照组本身越 4.5，或两个统计量给出相反结论）。`INCONCLUSIVE` 的语义是 **unresolved**：读数照常产出、照常打印 `TVLA: INCONCLUSIVE (advisory)`、照常进月度统计，但**不判定代码失败**，nightly 的该 job 按 advisory 处理（`exit 3` → job success；`exit 1` 泄露与 `exit 4` 环境失败仍然红）。阈值、样本量、泄露定义三者未改动。反转条件写在 #970：连续 10 次 nightly 中对照组 |t| < 4.5、噪声地板低于可分辨效应、且注入的正控被检出，才把它改回必需失败门。
- **四臂 `delta_min` 与可分辨性（#1050，2026-12-30）**：旧门禁对四条臂统一使用 25 ns 的 `delta_min`。hosted runner 上 20000 样本/组的噪声地板实测为 NTT 314.14 ns、invNTT 1307.98 ns、modMul (Barrett) 365.82 ns，均不低于 25 ns，这三条臂的 `noise_floor < delta_min` 永不成立；ctAdd+ctSub 的地板 5.57 ns < 25 ns，但其对照组 |t| = 11.7444 越 4.5。现在每条臂在 `scripts/lib/tvla-arm-policy.cjs` 各自声明 `delta_min`（ctAdd+ctSub 25 ns、NTT 1000 ns、invNTT 2000 ns、modMul (Barrett) 5000 ns = 200 次批量 × 单次 25 ns，报告同时列出单次等效 25 ns），实际取值 `delta_min = max(delta_min_declared, 2 × timer_granularity)`，臂之间不互借；`resolved` 必须同时满足 `noise_floor < delta_min` 与对照组 |t| < 4.5，两个统计量都越线但低于 `delta_min` 而对照组越线的运行判 INCONCLUSIVE（control-crossing）。4.5 阈值、FAIL 门限 `max(noise_floor, delta_min)` 与 PASS / FAIL / INCONCLUSIVE 标签均未改动。这些 `delta_min` 是**策略声明**，不是测量结果；验收标准（#1050）为每臂在 ≥3 个不同提交上连续 ≥5 次运行 `resolved=true`，并附与测量实现指纹一致的校准记录（`scripts/tvla-arm-calibration.cjs`），由 `scripts/tvla-four-arm-acceptance.cjs` 判定。 <!-- verifact: disposition=narrative why="hosted runner 一次运行 run 50621812903（commit 3a09883，20000 样本/组 × 5 次）的实测地板转述 + scripts/lib/tvla-arm-policy.cjs 的策略声明；原始 JSON 仅在 GitHub Actions artifact、未随仓留存，delta_min 是声明值不是测量结果；其中 NTT 字样曾被 verifact 误绑到 tools/cars-scorecard.json 的 ntt_accelerator wns" -->
- **残留风险**：纯 JS 仍无法给出「机器码级恒定时间」的证明；本节结论是**在新协议下三个原语都落在噪声带内**，且对照组证明量尺本身可用。V8 版本或 CPU 架构变化后需重测。
- **元数据**：`constant_time: false` / `production_ready: false` 保持不变，直到有外部审计复核（见 `docs/ai-context-primer.md`）。

### 3.6 六项未通过 TVLA 的原语：输入分类与缺口（2026-11-26 更正）

2026-06-04 的 `paper-response-2026-06-04.md` 曾把 6 项未通过 TVLA 的原语统一描述为「只处理公开数据，不要求恒定时间」。按代码调用点复核（`packages/fml-dsa/src/core/sign.js`、`packages/pqc-kem/src/ml-kem-768.js`），该前提不成立；本节取代该说法。

| 原语（实测 \|t\|） | TVLA 夹具的输入 | 生产调用点中的输入 | 能否按「公开数据」豁免 |
|---|---:|---|---|
| byteEncode (60.58) | 密文字节（公开） | `keygen` 用 `byteEncode(s,12)` 编码私钥向量 `s` | ❌ 含 secret |
| byteDecode (67.46) | 密文字节（公开） | `decaps` 用 `byteDecode(sk,…)` 解私钥 | ❌ 含 secret |
| compress (89.36) | 公钥 / 密文（公开） | `encaps` 压缩即将公开的 `u,v`；`decaps` 重加密路径的 `u2,v2` 由秘密 `r'` 派生 | ⚠️ 主要公开，重加密路径为 secret 派生 |
| decompress (98.41) | 密文（公开） | `decaps` 解压公开密文 `u,v` | ✅ 可豁免（公开输入） |
| polyMul (63.77) | 随机多项式 | `sign` 的 `polyMul(cNtt, s1Ntt/s2Ntt/t0Ntt)`；ML-KEM 经 `matVecMulNTT` 传入 `s` / `rr` | ❌ 含 secret |
| matVecMul (8.43) | 随机矩阵 / 向量 | `fml-dsa` 的 `matVecMulNtt(A, s1)` / `matVecMulNtt(A, y)`；ML-KEM 的 `matVecMulNTT(A, s)` / `matVecMulNTT(AT, rr)` | ❌ 含 secret |

**结论**：`polyMul` 与 `matVecMul` 的输入包含 secret，属**已知缺口**；受限于 V8 的 value-dependent 乘法，当前未做恒定时间重构。`byteEncode`（keygen 编码私钥向量 `s`）、`byteDecode`（decaps 解私钥）与 `compress`（decaps 重加密路径由秘密 r′ 派生）同样存在 secret 或 secret 派生输入，不能按「公开数据」豁免。六项中只有 `decompress` 可以按公开输入豁免：它只在 decaps 中解压公开密文。

**判定依据**：`AUDIT.md` §7.1 已把 `polyMul` / `matVecMul` 标为 `secret`，并明确写下「结论不是『公开数据所以没问题』，而是『实测不可利用』的一次实验结果」。门禁允许清单自 2026-11-30 起为空（NTT / invNTT / modMul 均已修复，见 §3.5）。

## 4. 协议与生态局限（P2 低风险）

- **TLS Path A（X25519MLKEM768）永久搁置** — 因浏览器/Nginx 生态兼容问题无法用于标准 TLS 层后量子迁移，仅保留代码归档
- **仅 C-2 应用层混合 KEX 可用** — 协议适配场景单一（IANA 4590），通用性受限
- **无标准化跨平台适配规范** — 多端（Web/Node/FPGA/STM32）接口存在隐性差异

### 4.1 X3DH 握手匿名性审查

基于宁建廷等（2025）匿名认证框架对 FIBEMATE X3DH + SPK 独立化握手的审查结论：

> Jianting Ning et al., *Anonymous Authentication and Key Agreement, Revisited*. ePrint 2025/1986.

- **匿名性**：握手为**认证型**（IK 明文传输），非匿名握手——设计取舍而非缺陷；未来需匿名场景走 HHGS 群签名路线
- **密钥确认**：隐式确认（Double Ratchet AEAD），建议首次解密失败时提示重新握手
- **DoS 面**：bundle 获取端点需 rate-limit（与 login 一致）；shared_secrets 需 TTL + 容量上限
- **PQC 对齐**：签名层 ML-DSA-65 ✅；DH 层仍经典 X25519（应用层 SM2+ML-KEM-768 混合 KEX 补充）

详见：[x3dh-anonymity-review.md](./x3dh-anonymity-review.md)

### 4.2 流量混淆对抗评估

基于 PrivDPI（CCS'19）/ Pine（ESORICS'20 最佳论文）对照评估 FIBEMATE 三策略（StaticPad / PerPhase / BudgetPool）：

> Jianting Ning et al., *PrivDPI*, CCS 2019; *Pine*, ESORICS 2020 Best Paper.

- BudgetPool(J=3000) 压至 53.3%≈随机 ✅
- 已知缺口：① BudgetPool 耗尽态回退泄漏 ② 填充规则无轮换 ③ 发包时序未混淆
- 改进建议已列入 P1/P2（详见评估文档）

详见：[traffic-obfuscation-vs-privdpi.md](./traffic-obfuscation-vs-privdpi.md)

---

## 5. 部署与运维安全局限

| 局限 | 影响 |
|:---|:---|
| 默认依赖 Nginx 反向代理暴露 | 无内置 mTLS 双向认证、自动证书签发 |
| PM2 部署模板未加固 | 无日志脱敏、崩溃转储、内存溢出防护 |
| Mixnet 仿真模块无强隔离 | 存在误加载风险 |

---

## 6. ML-KEM-768 安全边界

### ✅ 已实现

- FIPS 203 标准 NTT 域完整实现
- Barrett reduction (K=24, MU=20159) — 比 BigInt 快 14×
- CCS 安全 (继承 ML-KEM-768 安全归约)
- noble + liboqs 双向 10,000 轮交叉验证通过
- KAT 向量逐字节验证通过
- `byteEncode`/`byteDecode`/`compress`/`decompress` 自环验证通过

### ❌ 已知限制

| 限制 | 影响 | 计划 |
|:---|:---|:---|
| **纯 JavaScript** — 无原生 ASAN/UBSAN 覆盖 | 内存安全问题无法自动检测 | liboqs C 交叉验证作为补偿 |
| **非恒定时间** — BigInt/展开循环可能有分支 | 存在时序侧信道泄漏风险（`polyMul` / `matVecMul` 输入含 secret，见 §3.6） | Barrett reduction 已减少风险; C 端口远期 |
| **JS 引擎 GC** — 密钥可能残留在堆中 | 冷启动攻击面较大 | v4 探索 WebAssembly GC 或手动擦除 |
| **预硅功耗 TVLA 流水线** | ✅ 2026-09-07 完成（B1/B2/B3，NTT 核双模式 TVLA + ADLA 双统计量 PASS） | 评估能力已具备 |
| **芯片级物理 TVLA（ChipWhisperer）** | 仍无法实测功耗/EM 侧信道 | 原 Q4 2026，已延期（CH340G 5V 阻塞，待换 CP2102/FT232） |
| **无形式化证明** | ML-KEM 本身未经形式化验证 | TLA+ 模型覆盖 Path C-2 K3 强密钥独立性 |

---

## 7. SM2 安全边界

| 限制 | 影响 |
|:---|:---|
| BigInt 实现，非恒定时间 | 存在时序侧信道泄漏 |
| k-masking (k' = k + r·N) 缓解了 SPA，但未消除 | 需要硬件 TVLA 验证 |
| JS 平台限制 ⚠️ | 详见 SM2 TVLA 分析 |

### 7.1 SM2 多签名教学包

`packages/sm2-multisig/` 实现了基于宁建廷等（2024）方案的广播多签名教学示例——共享 nonce + 线性响应聚合 + 聚合公钥验证。

> Yuchen Xiao, Lei Zhang, Yafang Yang, Wei Wu, **Jianting Ning**, Xinyi Huang. *Provably Secure Multi-Signature Scheme Based on the Standard SM2 Signature Scheme*. CSI 89:103819, 2024.

**边界声明**：教学版演示聚合原理；完整可证明安全构造含 `(1+d)⁻¹` 因子（EUF-CMA / bijective ROM / ECDLP），请参照论文。测试覆盖：SM3 KAT、3 方聚合、n=1 退化、2 方 ID 绑定、篡改拒绝。

---

## 8. 实验模块: 不构成安全声明

| 模块 | 状态 | 安全声明 |
|:---|:---|:---|
| **LookingGlass v2** (Rust/WASM) | 默认关闭 | ⚠️ 仅逆向工程难度屏障，不提升 LWE 安全强度 |
| **VWZ 签名** (Rust/WASM) | 默认关闭 | ⚠️ 仅代数构造原型，未经过密码分析社区审查 |
| **DMTH** (已归档) | 纯研究 | ⚠️ 硬度主张已撤回（2026-10-25）：DMH 被代数论证否定；“陷门结构复杂度”无归约、指标非测量、解密正确性未证 → [负面结果报告 DOI 10.5281/zenodo.23638522](https://doi.org/10.5281/zenodo.23638522)；不作安全声称 |
| **Cheshire Cat** (已归档) | 纯研究 | ⚠️ 理论原型，无工程实现 |

**默认关闭策略** (2026-06-28 四层理由):

1. 安全隔离 — 实验模块不应污染 ML-KEM+SLH-DSA 通信链路
2. 工程稳定 — WASM 体积/多层张量延迟未穷尽
3. 文档自洽 — 官网始终只展示默认启用的 FIPS 标准链路
4. 兼容性兜底 — 老旧浏览器/防火墙可能不适应复杂张量运算

---

## 9. 依赖 & 供应链

| 依赖 | 用途 | 风险 |
|:---|:---|:---|
| `@noble/hashes` | SHA3/SHAKE fallback | 文档完备 · PG/OCB |
| `crypto.subtle` (browser) | WebCrypto SHA3 | 浏览器原生 |
| `crypto` (Node.js) | Node 内置 SHA3 | 标准 Node API |

所有依赖均可通过 `keccak` 内联实现兜底，无外部强制依赖链。

供应链与资产校验现在有可执行的门禁：`falcon-gate` 把资产扫描（`cbom-tools scan`）与文档数字核对（`verifact verify`）串进同一个退出码，任一阶段无法运行即判失败，不允许「跳过即通过」；实现见 fibemate-tools 仓 `falcon/falcon-gate.cjs`。它覆盖的是供应链与资产一致性，**不包含侧信道分析**——侧信道结论仍受 `docs/research/falcon-sidechannel-threat-model.md` 的判据约束，其中 T2 记为 `unquantified`（墙钟无法分辨，周期计数留待 native 阶段），T1/T3 仅为第三方实现的首次测量，不能外推为本仓实现的性质。

---

## 10. 代码安全与运行稳定性优先级声明

对于 FIBEMATE 这类后量子密码全栈工程平台，**代码安全与运行稳定性属于最高优先级核心约束**，优先级高于新功能迭代、研究模块拓展。

### 10.1 量化对比

普通业务软件中安全与稳定性占比约 10-25%；在 FIBEMATE 中，**代码安全 + 稳定性占据项目可信度的 65%**。其余 35% 为架构设计、文档体系、硬件原型等非代码资产。

> 即使架构思路先进、文档完善、硬件原型亮眼，底层代码安全与稳定性存在硬伤，项目直接丧失可信基础。

### 10.2 稳定性与代码安全的区别

| 维度 | 稳定性 | 代码安全 |
|:---|:---|:---|
| **定义** | 合法输入下持续正确运行，无随机崩溃、无偶发失败、跨平台一致 | 抵御恶意输入，无漏洞泄漏密钥，无密码逻辑缺陷 |
| **典型事故** | 偶发 KEM 往返失败、WASM Safari 随机报错 | 畸形密文触发越界读取、时序侧信道泄漏、nonce 截断 |
| **检测方式** | KAT、多环境回归、压力测试 | fuzz、ASAN/UBSAN、TVLA、交叉验证 |
| **失败后果** | 通信中断（良性）或加密失效（恶性） | 加密被破解、密钥泄漏（多为静默发生） |
| **权重** | 0.6 | 0.4 |

### 10.3 风险传导

密码库的安全缺陷具备**强传染性**：任何人基于 FIBEMATE 搭建上层系统，**自动继承底层全部缺陷**。即使明确声明"仅工程演示"，公开代码必然被复用。

历史案例:

- ML-KEM nonce 截断 (旧时域版本): 自测往返正常，但密码安全性完全破坏——**静默高危逻辑漏洞**，仅靠外部交叉验证发现
- `decapsulate` 参数顺序错误: 自测试全部通过，但 liboqs 交叉验证全 fail

### 10.4 工程推论

1. **KAT 测试不充分** — 只能证明"合法输入下正常运行"，无法验证恶意输入和边界条件
2. **实验代码严格隔离** — Feature flag 控制，不让 VWZ/LookingGlass 污染可信密码路径
3. **所有修改必须全量回归** — 一行 `modMul` 或压缩函数修改可能引入静默逻辑缺陷
4. **跨库交叉验证为强制门禁** — 任何密码核心逻辑变更必须通过 noble + liboqs 双端交叉验证
5. **稳定性优先于安全性** — 当二者冲突时，优先保证稳定性（权重 0.6），安全性次之（0.4）

---

## 11. 强制使用约束（必读）

任何使用者必须遵守以下约束，违规使用产生的安全风险由使用者自行承担：

1. **禁止将本项目用于涉密、金融、政务、核心基础设施等安全关键场景**
2. **禁止手动开启 VWZ、LookingGlass 实验组件用于正式加密通信**
3. **禁止直接基于自定义 ML-KEM 实现搭建商用系统**
4. **所有测试数据、安全结论仅适用于当前 v3.3-preview 版本**，后续迭代未核验前不做复用

---

## 12. 未来改进路线图

| 项目 | 时间 | 说明 |
|:---|:---|:---|
| ~~编译期 Feature Flag 隔离~~ | ~~2026-08-20~~ | ✅ 2026-08-25 完成：CI 门禁脚本 + 条件 require 验证（P0-01） |
| ML-KEM 标准对齐固化 | 2026-08-25 | 跨库交叉验证 CI 门禁（P0） |
| ~~废弃 TLS Path A 清理~~ | ~~2026-08-20~~ | ✅ 2026-08-25 完成：代码已清除 + 复盘文档 `docs/path-a-postmortem.md`（P0-03） |
| 第三方安全审计 | 待定 | 最大杠杆项（见 §3.3） |
| Bus Factor ≥ 2 | 8.31 后 | 开源招募 |
| ~~预硅功耗 TVLA 流水线~~ | ~~—~~ | ✅ 2026-09-07 完成（B1/B2/B3，双模式 TVLA + ADLA PASS，CI 门禁 + 方法论文档） |
| 物理 TVLA (ChipWhisperer) | 延期（原 Q4 2026） | 硬件侧信道实测（P0）；CH340G 5V 电平不匹配阻塞，待换 CP2102/FT232 |
| C 原生插件模糊测试 (libFuzzer/AFL++/OSS-Fuzz) | 待启动 | P1 缺口（SECURITY.md 已承认） |
| 恒定时间实现 | Q1 2027 | 可能 C/Rust 重写核心 |
| HSM 集成 | 远期 | PKCS#11 / TPM 支持 |

---

> **核心原则**: 诚实陈述安全边界。不夸大、不暗示、不隐藏。  
> 配套文件: [风险分级整改清单](./risk-rectification.md) · [THREAT_MODEL.md](./THREAT_MODEL.md) · [design-decisions.md](./design-decisions.md)

---

## 13. 第三方依赖被动暴露（image-size · 无上游补丁）

> 诚实声明：本节记录一个**已知、已记录、无上游补丁**的第三方依赖暴露。它不是 FIBEMATE 的密码学实现缺陷，而是构建链传递依赖的被动暴露。按「不静默绕过」纪律显式记录，不通过 override 隐藏。

### 13.1 事实（2026-09 现场核验）

| 项 | 值 |
|---|---|
| 受影响包 | `image-size`（传递依赖） |
| 引入路径 | `expo` / `react-native` / `@react-native/eslint-config` → `metro` → `image-size@^1.0.2`；`fibemate-mobile/package-lock.json` 实际锁定 `image-size@1.2.1` |
| 漏洞区间 | `<= 2.0.2`（`1.2.1` 在范围内） |
| 上游补丁 | **无**（`first_patched_version = null`）——所有 `<=2.0.2` 版本均受影响，无安全版本可 pin |
| 严重度 | `high` |
| 漏洞类型 | 解析器无限循环 → 拒绝服务（DoS） |
| 关联 GHSA | **GHSA-5p2g-fcmc-qvqq**（JXL / HEIF 解析器无限循环）、**GHSA-w3rx-r6r6-pgpr**（ICNS 解析器无限循环） |
| 仓库位置 | `Lennonhaha/fibemate-mobile`（Expo/React Native 构建链） |

### 13.2 对 FIBEMATE 的真实风险（诚实分级）

- **攻击面**：`image-size` 由 `metro`（React Native 打包器）引入，属于**构建期 / 开发期依赖**，**不进入** FIBEMATE 的密码学运行时（ML-KEM / ML-DSA / SM2 / X3DH / Double Ratchet 路径完全不涉及该包）。
- **可达性**：仅当攻击者能向 `metro` 打包流程投喂恶意构造的 ICNS/JXL/HEIF 文件时才触发无限循环 DoS——属**构建管道内部**风险，非面向用户的服务暴露。
- **结论**：对 FIBEMATE「后量子密码工程演示与验证平台」的**产品级风险为低 / 间接**；但作为安全卫生问题，必须记录而非忽略（见 §13.3）。

### 13.3 处理方式（不静默绕过）

- **Dependabot 显式压制**：在 `fibemate-mobile/.github/dependabot.yml` 的 `ignore:` 中以 YAML 注释记录理由（不使用 `reason:` 字段——Dependabot v2 schema 不支持）。`image-size` 的 major bump 被忽略，避免 Dependabot 反复开无效 PR。
- **不通过 override 隐藏**：`package.json` 的 `overrides` 无法把 `image-size` pin 到安全版本（安全版本不存在），故不采用 override。
- **告警保留**：GitHub `image-size` 两个 Dependabot 告警保持 `open`，作为「已知、已记录、无补丁」的可见证据，不 dismiss、不 close。
- **跟踪**：待上游发布 `>2.0.2` 补丁版本后，移除 `dependabot.yml` 中的 `image-size` ignore 规则，并升级 lockfile。

### 13.4 交叉引用与闭环

- 本暴露已在技术能力说明 dossier **§7（教训记录）** 登记（第 8 条：`first_patched_version: null` 实为「所有版本中招」，须查 lockfile 父链）。
- 与本文档「诚实工程须声明做不到什么」原则一致：此处声明的是**依赖供应链的被动暴露**，而非掩盖。
- **未做**：未改 `package-lock.json`、未 dismiss 任何告警、未编辑 `mobile-ci.yml`。

> **交叉引用（闭环）**：dossier §7 已反向链接本节（双向追溯）——两文档互相引用，审计时可双向追踪。

---

## 14. 传递依赖告警总表（有补丁 · 等升级）

> 诚实声明：本节记录 `fibemate-mobile` 与 `fibemate-react-native` 仓库中 Dependabot 告警涉及的**有上游补丁但受父包约束暂未升级**的传递依赖。与 §13（image-size · 无补丁 · 已 ignore）不同，这些包**不应 ignore**——待父包升级后 Dependabot 可自动修复。

### 14.1 告警清单（2026-09-12 现场核验）

| 包 | 仓库 | 当前版本 | 漏洞区间 | 补丁版本 | GHSA | 严重度 | 引入路径（父包） |
|---|---|---|---|---|---|---|---|
| `browserslist` | mobile / RN | 4.28.5 | `<= 4.28.6` | **4.28.7** | — *(alert API 未返回 GHSA)* | high | `expo` / `@react-native/eslint-config` / `react-native` |
| `browserslist` | mobile / RN | 4.28.5 | `<= 4.28.6` | **4.28.7** | — *(alert API 未返回 GHSA)* | high | 同上（不同漏洞，同补丁） |
| `brace-expansion` | mobile / RN | 5.0.7 | `>= 3.0.0, < 5.0.7` | **5.0.7** | — *(alert API 未返回 GHSA)* | high | `@react-native/eslint-config` / `expo` |
| `brace-expansion` | mobile / RN | 5.0.7 | `< 1.1.16` | **1.1.16** | — *(alert API 未返回 GHSA)* | high | 同上（v1.x 系列，间接依赖；项目实际使用 v3-v4，第二条不触发） |

### 14.2 为什么还没修

这些是**传递依赖**——它们的版本由父包（`expo`、`@react-native/eslint-config`、`react-native`）的 lockfile 间接决定。Dependabot 已在两仓激活（`fibemate-mobile` 于 2026-09-12 部署 dependabot.yml，`fibemate-react-native` 于同日更新 ignore 规则），但父包未升级时 Dependabot 可能无法独立 bump 传递依赖。

### 14.3 处置方式

- **不 ignore**：有补丁版本存在，ignore 会隐藏告警、阻碍后续自动修复。
- **不手动 override**：`package.json` overrides 会破坏 lockfile 一致性、增加维护负担。
- **等 Dependabot 自动升级**：已配置 `groups` + `automerge` 标签，待父包发布新版本或 Dependabot 解析传递依赖后自动开 PR。
- **告警保持 open**：作为可见跟踪凭证，不 dismiss、不 close。
- **定期复核**：每周检查 Dependabot 是否已开升级 PR；若 30 天内仍未自动修复，评估手动 `npm update <package>` 的可行性。

### 14.4 与 §13 的区别

| 维度 | §13（image-size） | §14（browserslist / brace-expansion） |
|---|---|---|
| 上游补丁 | **无**（first_patched=null） | **有**（4.28.7 / 5.0.7 / 1.1.16） |
| 处置 | Dependabot ignore | 不 ignore，等自动升级 |
| 告警 | 保持 open（无补丁铁证） | 保持 open（待升级跟踪） |
| 风险 | 构建期 DoS，无缓解 | 构建期 DoS，升版本即修复 |

### 14.5 交叉引用

- 两仓 dependabot.yml 配置详见各自仓库 `.github/dependabot.yml`。
- auto-merge workflow 详见各自仓库 `.github/workflows/dependabot-auto-merge.yml`。
- dossier §7 lesson #8（`first_patched_version: null` 判定逻辑）适用于 §13，§14 为其反面（有补丁的场景）。
