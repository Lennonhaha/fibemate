# FIBEMATE 仓库资产与对外形象盘点

探测时点：2026-12-06 16:05–16:25 (+08:00)

---

## 1 范围与方法

| 项 | 内容 |
|---|---|
| 仓库元数据 | GitHub REST `api.github.com`（gh CLI，token scopes: repo/workflow/gist/read:org） |
| CI 与告警 | `actions/runs?per_page=30` × 11 仓、`branches/main/protection` × 10 仓、`dependabot/alerts`、`code-scanning/alerts` |
| 本地副本 | `D:\FIBEMATE\` 下 14 个 git 工作副本（HEAD / 分支 / 脏文件） |
| 发布面 | `registry.npmjs.org`（单包）、`api.npmjs.org/downloads/point/last-month` |
| 官网 | `https://fibemate.net`（响应头、TLS、DNS、robots/sitemap、首页正文与外链） |

未覆盖（沙箱边界，不作推断）：

- `fibemate.net:8443` 后端：经代理 502，直连超时。后端存活度本报告不判定。
- `github.com` 网页层：curl 被 reset（proxy 与直连均失败）。仓库可见性以 API 与元数据为准。
- `registry.npmjs.org` 版本明细：本次请求被审批拦截，只取到下载量与 GitHub release 的交叉印证。

---

## 2 资产矩阵

公开仓库 25 个，其中自有 18、fork 7；自有中归档 4。与 fibemate 相关的活跃仓库 11 个。

| 仓库 | 角色 | License | 最近推送 | 最近 release | Stars |
|---|---|---|---|---|---|
| fibemate | 主仓：PQC 平台 + 站点 + 后端 | GPL-3.0 | 2026-12-06 | v3.3.5 (12-03) | 3 |
| fibemate-tools | 工具集（verifact / cbom-tools / TLA / ledger） | Apache-2.0 | 2026-12-05 | cbom-tools-v0.3.5 (12-04) | 0 |
| fibemate-tauri | 桌面端 | GPL-3.0 | 2026-12-04 | v3.3.20 (11-30) | 0 |
| fibemate-core | ML-KEM-768 纯 JS 参考实现 | Apache-2.0 | 2026-12-03 | v0.1.1 (11-27) | 0 |
| fibemate-mobile | Expo 移动端 | GPL-3.0 | 2026-11-30 | 无 | 0 |
| vwz-formalization | Isabelle/Lean 形式化 | Apache-2.0 | 2026-11-22 | v1.0.1 (10-24) | 0 |
| cbom-scan-action | GitHub Action 封装 | Apache-2.0 | 2026-11-21 | v0.1.0 (11-21) | 0 |
| verifact-action | 声明核验 Action | Apache-2.0 | 2026-10-31 | v1.0.0 (10-31) | 0 |
| pqc-hw-bench | FPGA / TVLA 台架 | MIT | 2026-10-26 | 无 | 0 |
| lookingglass | 研究线 | GPL-3.0 | 2026-10-25 | 无 | 0 |
| lookingglass-v2 | 研究线（Rust 重写） | — | 2026-10-25 | 无 | 0 |
| fibemate-react-native | 已归档 | — | 2026-10-22 | — | 0 (1 fork) |
| fibemate-vwz | 已归档（探索结题） | — | 2026-11-21 | — | 0 |

另有 3 个与项目无关的 2026-03 仓库（`Liu`、`game-sever`、`psychic-octo-lamp`）留在公开列表，无描述、无 license。

---

## 3 分仓评测

评分口径（每维 0–2 分，满分 12）：CI 门禁、分支保护、安全披露、发布版本化、测试覆盖、文档定位。

| 仓库 | CI | 保护 | 披露 | 发布 | 测试 | 文档 | 合计 | 判级 |
|---|---|---|---|---|---|---|---|---|
| fibemate | 2 | 2 | 2 | 2 | 2 | 2 | 12 | 🟢 A |
| fibemate-tools | 2 | 0 | 2 | 2 | 2 | 2 | 10 | 🟢 A- |
| fibemate-tauri | 2 | 2 | 2 | 2 | 1 | 1 | 10 | 🟢 A- |
| fibemate-mobile | 2 | 2 | 0 | 0 | 1 | 1 | 6 | 🟡 B- |
| fibemate-core | 1 | 0 | 0 | 2 | 2 | 1 | 6 | 🟡 B- |
| verifact-action | 1 | 0 | 0 | 2 | 0 | 1 | 4 | ⚠️ C |
| lookingglass | 1 | 1 | 0 | 0 | 1 | 1 | 4 | ⚠️ C |
| pqc-hw-bench | 1 | 1 | 0 | 0 | 0 | 1 | 3 | ⚠️ C |
| vwz-formalization | 1 | 0 | 0 | 2 | 0 | 1 | 4 | ⚠️ C |
| cbom-scan-action | 0 | 0 | 0 | 2 | 0 | 1 | 3 | ❌ D |

证据落在第 4 节。

---

## 4 六条硬发现

### 4.1 fibemate-core 有 3 个未修复的 medium 告警，修复 PR 全红

`dependabot/alerts?state=open` 返回 3 条，全部 created 2026-12-02，均在 `package-lock.json`：

- minimatch —— `escape()` 输出与字面量输入不完全一致
- glob —— `ignore` 模式缺少 `braceExpandMax` 限制
- minimatch —— globparts 放大的 DoS

同期 `actions/runs` 里，Dependabot 的 glob / minimatch 更新 PR 在 12-02、12-03 连续 failure。open PR 数 = 0。告警在、修复门在红、PR 不在，形成闭环阻塞。

同一问题在 fibemate-mobile 已处置：11-15 提交 `chore(deps): pin glob to 14.0.6 so minimatch resolves to the patched line`。core 未跟进。同组织内同一依赖问题两个处理口径。

### 4.2 五个仓库的 main 分支无保护

`branches/main/protection` 返回 404：fibemate-core、fibemate-tools、verifact-action、vwz-formalization、cbom-scan-action。

其中 fibemate-tools 有 23 个 workflow，30 次采样 run 全绿，但没有任何一条强制检查。门禁强度完全依赖自觉。

已保护的三仓：fibemate（strict + 5 checks + enforce_admins）、fibemate-tauri（strict + 5）、fibemate-mobile（strict + 4）。pqc-hw-bench 有 protection 但 `required_status_checks` 为空；lookingglass 要求 1 个 review（单人仓库，实际等效于阻塞）。

### 4.3 生产站落后 34 个提交，版本号仍报 v3.3.4

- 线上 `X-App-Version: v3.3.4 (cee28fc1)`，构建产物 `Last-Modified: 2026-12-04 07:16 GMT`
- `compare/cee28fc1...main` → ahead_by=34, behind_by=0
- 最新 tag `v3.3.5`（2026-12-03），含 `fix(2fa): encrypt TOTP secrets at rest, harden recovery codes`（PR #776）

34 个未上线提交中包含两条修复：`fix(integrity): make the §11.9 baseline check able to fail`（#858）、`fix(sbom): make the drift gate able to see an invalid purl`（#820）。

冻结不是遗忘，12-05 已登记为受控状态：`fix(deploy): label an intentional freeze as frozen drift instead of failing it` 与 `docs(deploy): record the served commit cee28fc, and note why a status line must be in the log`。缺的是冻结期限，日志里没有解冻条件与复核日期。

### 4.4 cbom-scan-action 零 workflow

`actions/workflows` 返回空，`actions/runs` 无记录，`primaryLanguage` 为 null。该仓已发 v0.1.0（11-21）并被下游引用，但自身没有任何自动校验。

对比 verifact-action：有 `selftest` workflow，2 次 run 全绿。

### 4.5 积压 44 个 open issue、5 个 open PR

| 仓库 | open issues | open PR |
|---|---|---|
| fibemate | 26 | 0 |
| fibemate-tools | 8 | 3 |
| fibemate-tauri | 7 | 1 |
| fibemate-core | 2 | 0 |
| vwz-formalization | 1 | 0 |
| 其余 | 0 | 1（mobile） |

最老 open issue：2026-10-04（CI 用 ACVP 向量替换自生成 KAT），已挂 63 天。
优先级分布（主仓）：P1 两条（12-05 integrity baseline；11-19 nginx tracked set 为单文件，`.link` 与 SNI map 对 drift 不可见，标 blocked）、P2 六条、P3 五条、无标签 13 条。

issue 内容质量高（带文件、行号、复现条件）。问题不在质量，在关闭率。

### 4.6 对外账号层几乎空白

- `repos/Lennonhaha/Lennonhaha/readme` → 404。无 profile README，21 个公开仓库没有总入口。
- `users/Lennonhaha` → followers=1、following=5、bio「维号斯言，有伦有迹」、blog=`fibemate.net`。
- stars 合计 3，全部落在 fibemate；forks 2（fibemate 1、已归档的 react-native 1）。

---

## 5 对外形象诊断

### 5.1 正面

- npm 四个包月下载合计 1,514 次（2026-11-06–12-05）：fibemate-core 701、fibemate-xdiff 503、crypto-hallucination-detector 259、fibemate-pqc-kem 51。有真实使用面。
- 官网 HTTP 200，安全头齐全：HSTS（max-age=63072000 + preload）、CSP（`frame-ancestors 'none'`）、X-Frame-Options DENY、Permissions-Policy 收窄至三项为 `()`。
- TLS：Let's Encrypt，notAfter 2027-02-13，剩余 69 天。
- DNS 指向 8.156.77.68，robots.txt 与 sitemap.xml 均 200。
- 学术锚点：首页外链两个 Zenodo DOI（10.5281/zenodo.24793593、23808518）。
- 首页外链结构集中：GitHub 主仓 9 处、`experimental/vwz-lg` 3 处、npm 三包、Zenodo 两处。

### 5.2 缺口

**首页 meta 自指矛盾。** `fibemate.net` 的 description 原文：

> FIBEMATE 对代码做静态密码算法清点，按 GB/T 39786 第三级口径生成国密合规自查报告…… 同名社交软件（Rust · 端到端加密）另见 fibemate.net。

页面就在 fibemate.net，却让访客"另见 fibemate.net"。同一域名承载「密码合规自查」与「加密通讯软件」两条叙事，文案未给出可点击的分流入口，首页也没有 chat/app 子域链接。访客读到的第一句就自相矛盾。

**仓库列表的叙事断裂。** 25 个公开仓库、11 个活跃项目，没有 profile README 串起来。访客只能从仓库名猜关系：`fibemate` / `fibemate-core` / `fibemate-tools` / `verifact-action` / `cbom-scan-action` / `vwz-formalization` 之间的层次无任何总述。

**3 个无关仓库稀释主页。** `Liu`、`game-sever`、`psychic-octo-lamp`（2026-03，无描述、无 license）混在列表里。

**release 与站点版本不一致。** tag 到 v3.3.5、站点报 v3.3.4。对有版本核查习惯的访客，这是第一个可验证的不一致。

---

## 6 行动项

| 优先级 | 事项 | 依据 |
|---|---|---|
| P0 | fibemate-core 处置 3 条 minimatch/glob 告警，对齐 mobile 的 `glob@14.0.6` 口径 | 4.1 |
| P0 | 给生产冻结写解冻条件与复核日期，或部署到 main | 4.3 |
| P1 | 为 tools / core / vwz / cbom-scan-action 加 branch protection，至少 CI 必过 | 4.2 |
| P1 | 建 `Lennonhaha/Lennonhaha` profile README，用一张图串起 11 个活跃仓库 | 4.6 / 5.2 |
| P1 | 改官网 description 的自指句，给两条产品线各一个可点击入口 | 5.2 |
| P2 | cbom-scan-action 补 selftest workflow（对齐 verifact-action） | 4.4 |
| P2 | fibemate-core、fibemate-mobile 补 SECURITY.md | 3 节披露列 |
| P2 | 归档或删除 3 个 2026-03 无关仓库 | 5.2 |
| P2 | 主仓 13 条无标签 issue 补 P 级，按 P1 优先清 | 4.5 |

---

## 7 本地副本状态

`D:\FIBEMATE\` 14 个工作副本中：

- fibemate：HEAD `7e6af432`，与 `origin/main` 一致，无未推送提交；1 处未跟踪 `scripts/tvla/fixtures/`。
- fibemate-core：停在 `test/cbom-standard-20261127`，1 处未跟踪 `tmp/`。工作未回 main，与 4.1 的告警处置相关。
- fibemate-tauri：12 处改动未提交（`docs/migration-doc-tense` 分支）。
- fibemate-tools：1 处未提交。
- `evidence-archive`：本地有 git，**无 origin 远端**。证据仓库只有单点副本。
- 其余 9 个副本干净。

---

## 8 未验证项（明确不判定）

1. `fibemate.net:8443` 后端可达性 —— 沙箱无法探活。
2. npm 各包 provenance 标记 —— registry 版本明细本次被拦截；core 0.1.1 的证明未取到。
3. 线上 v3.3.4 是否实际包含 v3.3.5 的 2FA 修复 —— 构建时间（12-04）晚于 tag（12-03），但版本号未提升，代码映射未逐行核。
4. GitHub 仓库网页层实际渲染（README 图片、Release 附件、Profile 卡片）—— github.com HTML 不可达。

---

## 9 归档后的复核与下一步（2026-12-06 16:45 +08:00）

### 9.1 对 4.3 的更正：2FA 修复已在生产

4.3 由「v3.3.5 含 TOTP 修复、生产停在 cee28fc」推出「生产缺该修复」。回读后这个推论不成立：

- `git merge-base --is-ancestor v3.3.5 cee28fc` → exit 0，即 v3.3.5 是生产提交的祖先。
- `git log cee28fc --grep='2fa' -i` 含 `99c256f2 fix(2fa): encrypt TOTP secrets at rest, harden recovery codes (#776)`。
- `git grep encryptSecret cee28fc -- src` 命中 `src/index.js` 与 `src/lib/totp-secrets.js`。

所以生产**已经**在加密存储 TOTP 密钥，4.3 的「明文风险」判断作废。真实缺陷是版本号口径：`package.json` 在 tag v3.3.5 之后仍是 `3.3.4`，导致 `/health` 与页面版本落后于 tag。

### 9.2 下一步（按优先级）

| 优先级 | 事项 | 状态 |
|---|---|---|
| P0 | fibemate-core 三条 minimatch/glob 告警：glob 14.0.6 + minimatch 11.0.10 | PR #25 已合并；`state=open` 回读为 0 |
| P0 | 生产冻结：补解冻条件与复核日期，或部署到 main | 解冻 PR 与 `deploy-apply` 按 L3 授权单独执行 |
| P1 | 四个仓库 main 分支保护（core / tools / verifact-action / vwz-formalization） | 已加，各要求 1 个 CI context；cbom-scan-action 先补 workflow 再加 |
| P1 | cbom-scan-action 补 selftest | PR #1；首次运行即发现默认 `version: 0.3.1` 不含 `cbom-compliance`，已改为 0.3.5 |
| P1 | 官网 meta 的「另见 fibemate.net」自指句 | 本 PR 删除（无对应聊天子域，故不造链接） |
| P1 | Profile README 与 3 个无关仓库降级 | 待执行，属账号层改动 |
| P2 | 主仓 13 条无标签 issue 补 P 级 | 未开始 |

### 9.3 仍未验证（不因归档而改变）

- `fibemate.net:8443` 后端可达性：本轮未探活。
- npm provenance 明细：未取到。
- GitHub 网页层渲染：未验证。

本文件记录的是 2026-12-06 16:05–16:25 的探测结果；第 9 节是归档时的复核，两者冲突时以第 9 节为准。
