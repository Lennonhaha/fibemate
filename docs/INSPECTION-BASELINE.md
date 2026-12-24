# INSPECTION-BASELINE — 巡检取数基线

> 用途：供巡检 / 日报 / 周报的产出方在取数与措辞前对照。**与现场实测冲突时，以实测为准，并回来改本文件。**
> 维护：任何一条事实被证伪，都应在本文件里改掉旧写法，而不是在报告里"再加一句更正"。
> 时区：本文件所有时间默认 +08:00（CST），标注 Z 的为 UTC。
> 最近更新：2026-12-24。

---

## 0. 现取快照（as-of 2026-12-24，取数窗口 03:11–03:25Z）

> 时点读数，不是恒等式；与现场实测冲突时以实测为准并回改本节。

| 项 | 读数 | 取证 |
|---|---|---|
| main | `b559fb61`（#1058 squash，2026-12-24T02:57:42Z） | `gh api repos/Lennonhaha/fibemate/commits/main` |
| 线上 | `b559fb6`；`build.commit == served.commit`、`matches_process=true` | `/health`；deploy run 51496152484 success @03:11:35Z |
| 对齐债 | 0（main 与线上无 RUNTIME_PATHS 差） | compare + `/health` |
| packages hash | `c499ca402f459b4f578cb454c9f13414efd333d64daa6a704dbc3c2706d16bd2`（count 135、malformed 0） | `/health` |
| open（含 PR 口径） | fibemate 43 = 42 issue + 1 PR（#969 draft）；tools 16 = 15 + 1；tauri 13 = 12 + 1 | `open_issues_count` + `/pulls?state=open` |
| 近 100 次 run failure | 2：DCO / pr-body-gate @`d036a193`（旧 head，已被 `8042a111` 绿跑取代）；ci-macos-advisory 自 #1056（12-23T16:04Z）后零新增 | `actions/runs?per_page=100` |
| 收口 | #1000 / #970 / #1017 closed completed（#1017 @12-23T11:10:41Z）；#997 not_planned；#1051 / #1055 closed completed（12-24） | issue API |
| 在办 | #1050 **P1**、assignee Lennonhaha（底噪 300–1300ns ≫ delta_min 25ns，连 #960 测量重构） | issue API |
| 本批 | #1057 merged `04976bd7`；#1058 merged `b559fb61` + 同批部署，五条验收全过 | run 51496152484 |

注：此日「线上 = main」是**时点相等**（`b559fb6` 即 `b559fb61`），按第 6 节仍禁作恒等式写。

## 1. `GHSA-qvjc-8rvp-6777` — 已定论，无需行动

| 项 | 值 |
|---|---|
| 位置 | `Lennonhaha/fibemate-core` 的 **repo-level** advisory（不在全局 advisory 库） |
| 状态 | `published`、`high`、published_at `2026-11-29T05:05:51Z` |
| 修复 | `patched_versions = ["0.1.1"]`；npm `fibemate-core` 已发布 `0.1.1` / `0.1.2`，`dist-tags.latest = 0.1.2` |
| 结论 | **修复版本已发布并被 latest 覆盖 ⇒ 无需行动** |

- 全局 `GET /advisories/<id>` 返回 **404** —— 该接口只覆盖部分生态，**404 不代表对象不存在**。
- 对照：`fibemate` 与 `fibemate-tools` 的 repo advisories 各 **0** 条（证明查询路径本身有效）。
- **正确写法**：`core 1 条已发布 high advisory，patched 0.1.1，npm latest 0.1.2 ⇒ 无需行动`。
- **禁止写法**：「存量高危待办」「404 无待办」「建议核对公告状态」。
- 取证：`gh api repos/Lennonhaha/fibemate-core/security-advisories`

## 2. tauri security issue：5 条 open（不是 6 条）

| 编号 | 状态 |
|---|---|
| #146 G5 补 fuzz targets | open |
| #147 G6 内存转储证明密钥擦除 | open |
| #148 G7 把 `fk_token` 移出 localStorage | open |
| #149 G8 评估密钥粘贴的剪贴板读取权限 | open |
| #150 G9 论证或移除 style-src CSP 覆盖 | open |
| #151 G10 Linux 打包签名或明确仅 Windows | **closed/completed，2026-12-19T13:30:16Z** |

- 取证：`gh api "repos/Lennonhaha/fibemate-tauri/issues?state=open&labels=security&per_page=100"` → 5

## 3. open issue 必须标「含不含 PR」

`open_issues_count` 与 `/issues` 分页**都含 open PR**（带 `pull_request` 字段）。

| 仓库 | `open_issues_count` | 其中 PR | 纯 issue |
|---|---|---|---|
| fibemate | 43 | 1 | **42** |
| fibemate-tools | 16 | 1 | **15** |
| fibemate-tauri | 13 | 1 | **12** |

- 写法：`open issue 42（不含 PR）｜open_issues_count 43（含 1 个 open PR）`。只写一个数字不注明口径，就是在制造差异。

## 4. CI 不能说「全绿」除非真全绿

- **required 21/21 绿 ≠ 全绿**。非 required 项 pending 时 `mergeStateStatus = UNSTABLE`。
- 实例：#1019 曾长期是 `UNSTABLE` + `60 SUCCESS / 5 SKIPPED / 1 PENDING`（`node-test (macos-latest, 22, advisory)`），转 `CLEAN` 后才 `61 SUCCESS / 5 SKIPPED / 0 PENDING`。
- 写法：分别写 `required 21/21 绿` 与 `非 required 项状态`。
- 取证：`gh pr view <n> -R <repo> --json mergeStateStatus,statusCheckRollup`

## 5. 生产事故时间线（勿压缩）

`#1017`（`.env` 硬链接截断事故）的时间顺序：

```text
12-20 21:00:57  shred -u 归档 .env，与 shared/.env 同 inode，被截断为 0 B
12-20 21:08:14  写回新 .env（install -m 600，2 键）
12-20 21:11     pm2 restart，验收 /health、users=66
12-20 21:18     删除归档目录
12-21 03:01:58  二次邀请码轮换（JWT 未变，仅换 admin 邀请码）
```

- 状态（2026-12-24 现取）：**closed/completed，2026-12-23T11:10:41Z**。
- 原关闭条件建议（历史留档）：轮换完成 + #1018 合并 + 备份清理完成 + restore 演练记录入档，四项齐则可关。
- 文中出现的 `8a20c4eb`、`71b095d4` 之类是 **sha256 前 16 位哈希前缀，不是密钥值**，不可逆、不可当值使用。

## 6. 版本与部署边界

- **禁止写「线上 = main」**：main 随合并前进，线上由 release 决定。
- 线上判据看 `/health`：`build.commit` 与 `served.commit` 相等、`matches_process=true`，再看 `version`。
- `/etc/cron.d/fibemate-cert-expiry` 每日 08:10 执行 `current/scripts/cert-expiry-check.sh`；在邮件告警 PR 合并并完成一次部署前，该副本仍是旧通道，缺凭据时 **exit 3 静默**——「合并 ≠ 生效」。

## 7. 新闻判读（已核实原文）

**结论：已发布的 ML-KEM / ML-DSA / SLH-DSA 没有被攻破的证据。** 原文自述：

> 「这些论文也没有证明 NIST 已发布的格密码标准可以被攻破。」
> 「……要把理论上的优势转化为现实中的攻击，还远未达到所需的参数和计算条件。」

被压退 / 被破解的对象与已发布标准不重叠：

| 对象 | 性质 |
|---|---|
| HAWK | NIST「额外签名方案」**候选**（第三轮），设计团队退出评选 |
| MiniMax 94 实例 / LOCKER | TII McEliece 公开挑战、编码密码方案 |
| Anthropic 四篇格密码论文 | 底层数学问题 + Lean 4 形式化；原文明确未攻破已发布标准 |
| 微软 IIS/ASP.NET、Infrawatch 入侵 | 软件漏洞 / 攻击面新闻，与 PQC 算法无关 |

- 正确写法要带全半句：「**原文明确未证明 ML-KEM/ML-DSA/SLH-DSA 可被攻破**」。
- 禁止写法：「PQC 已破」「ML-KEM 被攻破」「HAWK 事件说明标准不安全」。
- 真实信号是**迁移时间表收紧**（监管敦促、厂商把自身迁移提前），不是算法有效性变化。

## 8. crypto agility 观察（info，无行动项）

- 选型标准除性能/成本/安全性外，还要看「数学假设受挑战时有无可替换方案」。
- 本仓现有布局已符合：格（ML-KEM/ML-DSA）+ 哈希（SLH-DSA）+ 编码（HQC 备份）多路线并存。
- **不因此新增 issue、不改参数、不改算法选择**；若将来引入算法/参数替换抽象层，再按当时证据开单。
- 风险边界：现有 KAT / bench / TVLA 验证的是**算法正确性与侧信道**，不是「数学假设仍成立」——后者属外部密码分析范畴。

## 9. 取证与解析三原则

1. **回显 ≠ 运行时**：`##[group]Run` 段是脚本源码回显；`/var/log/fibemate-deploy.log` 只记请求 sha 与 running，不记结果。「日志里没有 X」不能推「X 失败」。
2. **唯一标记 + 整行匹配**：找运行时结论用唯一前缀（如 `[TVLA]` 后紧跟一个空格）或严格整消息体，剔除 `echo "`、`;;`、ANSI 转义造成的重复 token；跨行 `includes` 不作主判据。
3. **形状不成立就不出结论**：解析失败 / 对象不匹配 → 非零退出 + `NO CONCLUSION PRODUCED`，绝不输出 `0/N` 或 `N/N`。

## 10. 边界幽灵清单（repo 之外的检查面）

`git tracked` 只是「体」；历史上先出事的是「表面层」：

- 服务器侧脚本与副本：`/opt/**`、`/usr/local/bin/**`、`/root/**`
- 调度源**三处都要查**：`crontab -l`、`/etc/cron.d/**`、systemd timer（只查一处会得出「没有调度」的错误结论）
- 本地未跟踪项与明文：桌面/下载目录里的凭据、`tmp/` 下的密钥口令文件
- 跨仓同号对象：`tools#315` ≠ `fibemate#315`；引用 issue 必须带仓名
- core 的 repo-level advisory 不进全局 advisory 库

## 11. 报告字段（防口径漂移）

- issue 数：注明含不含 PR
- CI：`required` 与 `非 required` 分开写；`UNSTABLE` 不得写成全绿
- 哈希：注明「hash 前缀 / 非值」
- 时间：注明时区
- AI 辅助：注明「AI 产出层 / 人工核验层 / 无法核验项」

## 12. 路径一致性：多源不一致就是 bug，不得择一

同一事实的多个来源必须一致，不一致时**定位到哪一源错**，不允许「取多数 / 取最新 / 取看起来合理的那个」。

| 事实 | 来源 A | 来源 B | 不一致时的正确结论 |
|---|---|---|---|
| 页面内容 | `git blob@commit` | 线上 `curl` / 磁盘 `current` | 改动未部署（不是「漂移」，也不是「以线上为准」） |
| issue 数 | `open_issues_count` | 分页 `/issues` | 前者含 open PR，属口径差 |
| 安全公告 | 全局 `/advisories/<id>` | `repos/<owner>/<repo>/security-advisories` | 前者 404 只说明接口范围，不代表对象不存在 |

一句话：能说出「这一源错在哪、为什么」，而不是「以谁为准」。

## 13. 有限清单 + 边界标注（禁外推）

开放/无穷的情形先压成有限清单，再逐条排除。每条结论必须带三项：

- **适用范围**：repo / 环境 / 版本 / commit
- **已验证边界**：跑到哪一步为止（未跑的部分写「未验证」）
- **外推禁令**：`crontab -l` 一处成立 ≠ 调度三源；单仓巡检 ≠ 7 仓 + 归档；一次通过 ≠ 永远通过

## 14. 双不变量分层：拓扑层 vs 光滑层

| 层 | 典型读数 | 能说明什么 |
|---|---|---|
| 拓扑层 | CI 绿、run 绿、文件在 git 里、PR `MERGED`、分支已合 | 形状对了 |
| 光滑层 | `/health` 的 `build.commit == served.commit`、`matches_process`、`current` symlink、pm2 cwd、inode/nlink、真实投递 + 回读 | 生产真的变了 |

规则：关键状态只认光滑层。拓扑层绿只能写「已合并 / 已通过」，**不得写成「已生效」**。

实例：2026-12-20 硬链接事故时仓库侧全绿而生产 `.env` 已被截断；#1019 合并后 08:10 的 cron 仍跑 `current/` 里的 DingTalk 版。

## 15. 条件命题边界：归约 ≠ 闭环

报告必须标结论层级，四档选一：

1. `归约`（把问题化到另一命题）
2. `条件结论`（在某前提下成立）
3. `局部已验`（某一段实测通过，其余未跑）
4. `完整闭环`（全链路都有读数且一致）

并写出「范围之外未建立的步骤」。优选写法是把待验条件改写成可执行断言（形状守卫、`NO CONCLUSION PRODUCED`、负控）。

## 16. 全参数 / 边界采样：只测正常点会漏障碍

每个门禁都要列出「必须测的边界态」，不许只测 happy path：

- `.env`：缺失 / 0 字节 / 悬空 symlink / 无 `JWT_SECRET` 行 / 长度不足（#1013 已 fail-closed）
- 文件系统：`links > 1`、同 inode 反查（`find -samefile`）、符号链接
- 运行环境：Windows 路径、缺 `sqlite3`、runner 上没有某个 CLI
- CI / 注册表：`startup_failure`、`advisory` pending、`UNSTABLE`
- 阈值：没有显式数值时写「存在阈值但未给数值」，不编造。

## 17. 多维独立采样：不要停在单一维度

每个结论至少两个互相独立的维度：

- 调度：`crontab -l` + `/etc/cron.d/**` + `systemctl list-timers`
- 安全公告：全局库 + repo-level + 具体 ID 三级
- 计数：`open_issues_count` + 分页（并注明含不含 PR）
- 部署：`/health` + `X-App-Version` + `current` symlink + pm2 cwd
- 实现：native 与 WASM 互操作、双统计量（trimmed 与 untrimmed）

## 18. 紧化 / 汇总口径显式化

同一对象不同口径会得出不同结论，报告必须写清「取哪一层、含什么、挖去什么」：

- 层级：raw log / step summary / tally / 本文件
- 计数：含不含 PR、含不含 skipped、`required` 还是全量
- 边界剔除：见第 10 节清单（服务器脚本、`/root` 残留、桌面明文、归档仓、未跟踪文件）
- 一正一反都要有读数：先 `UNSTABLE` 后 `CLEAN`、tally 先 `0/5` 后 `5/5`

## 19. 编译 / run 绿 ≠ 语义忠实

机器接受（编译通过、测试绿、CI 绿）与「语义忠实于原命题」是两件事，而且**忠实性不可自动判定**。三类误译对应三类假绿：

1. 输入本身有错 → 工具悄悄补掉缺陷（把回显当运行时、`gh pr create` 假失败后改道）
2. 输入正确 → 论证路径变了（dry-run 只验措辞不验执行路径，`SMTP_USER` 未 export）
3. 强命题 → 只证了弱版本（「CI 全绿」实为 required 绿 + advisory pending；「线上 = main」实为 served 落后）

规则：报告写清「这是形式通过，还是语义忠实」；形状不成立时**拒绝给结论**比给错结论诚实——`SHAPE CHECK: FAIL` + `NO CONCLUSION PRODUCED` + 非零退出。

## 20. 退化点特判 + 例外集刻画

已知退化点不是「技术债」，是该配置点上的结构奇异，常规路径在这里必然碰壁，要单列并刻画例外集：

| 退化点 | 表现 | 处置 |
|---|---|---|
| Windows 下 `gh pr create` | 报「'merge' 不是内部或外部命令」 | 走 `gh api -F body=@file` |
| `MAIL_DRY_RUN=1` | 在起 python 之前 return | 测不出 `SMTP_USER` 未 export |
| `sqlite3 ... mode=ro` | 仍会生成 `-wal` / `-shm` | 判历史残留要记核验前基线 |
| 硬链接同 inode | `shred` 连带截断正本 | `stat -c '%h'` + `find -samefile` |
| `crontab -l` | 看不到 `/etc/cron.d` | 三源都要查 |

写法：「此点不可按常规路径论证，必须绕开或特判」，并写清例外集之外仍成立的结论。

## 21. 大聚合要换「连续版」不变量

试图「全量审计」时，规模会让信号自己归零（全仓 grep、`open_issues_count`、照抄上轮清单）。**加采样救不了，要换框架**：

- 用唯一标记 + 整行匹配替代加总：`[TVLA]` 前缀、`assertNumericIds`
- 用单一事实源替代每轮人工否认：本文件一次写入、长期有效
- 判据：能说「这个聚合是逐项可列的，还是必须局部化定义」

## 22. 假设必要性 + 充分 vs 充要

每条门禁前提都要能回答「去掉它会怎样」：

- `MIN_USERS=65`（余量 1）——去掉就等于允许空库通过
- `ENV_ALLOW_MISSING=1` 只豁免「文件不存在」，不豁免内容不合规
- `--inconclusive=warn` 只降级 inconclusive，不降级 breach / thin
- 隐性前提也算：runner 有 `sqlite3`、npm CLI ≥ 11.21.0、产出方会读本文件

标注每条是**充分**还是**充要**；做不到充要时写清例外集。拿不出反例的假设，写「未证必要，当前保留因为…」，不冒充已证。

## 23. 「简化 / 加速 / 隔离」省掉了什么

每个 dry-run、staging、隔离 worktree、提前 return 都要列「省掉了什么」；被省掉的若含真实路径的关键效应，该验证无效：

- `DRY=1` 省掉 python 启动 → 抓不到 export 缺失
- `crontab -l` 省掉 `/etc/cron.d` → 误判两路告警都哑
- staging 保树不保数据与账号；dry-run 保措辞不保凭据读取

近似必须**保结构**（执行路径、群关系），不是逐个输出近似。

## 24. 有限清单 + 可复核枚举

- 无穷情形先压成有限清单，再枚举
- 计算机辅助必须「误差受控 + 独立验证脚本随码入库 + 可复跑」，不能只报「我跑过了」
- 判据要成「杀手词」：可直接判定的字符串/数值（`[TVLA]`、`SHAPE CHECK: FAIL`、`nlink=1`、`matches_process=true`），不需要人工解读
- 小样本全绿 ≠ 大样本成立（5 轮 tally 不能替代 30 轮）

## 25. 研究线口径：可以研究，不可以宣称

`experimental/vwz-lg` 与 LookingGlass 是孤立研究线（默认关闭、无安全保证、不与生产混合），对外表述只有一种正确写法：

| 线 | 现状 | 允许的写法 | 禁止的写法 |
|---|---|---|---|
| LookingGlass | 七层 wreath product 代数混淆；黑盒表重建已破全部变体 | 「代数混淆实验 / 纵深防御演示」 | 「安全层」「后量子防御」 |
| VWZ | rank-1 已被多项式时间完全攻破（36/36 伪造被接受）；rank-2 仅证「打破 rank-1 的那层攻击未生效」；无第三方密码学审计；VMQ-SPARSE 无标准归约；ePrint 被退 | 「实验签名方案 + 明确攻击边界」 | 「可部署签名」「已证安全」 |

另附两条硬纪律：

- **KAT 锚定**：实现验证一律以标准 KAT 为锚。LookGlass v2.4.0 的 Keccak-f 12 轮（应 24）、`RC[22]` 单 bit 错、pi 索引转置，35 个内部一致性测试全绿也没抓住，只有 NIST KAT 抓住——**行为测试全绿 ≠ 结构正确**。
- **literal-first**：形式化先照原文写，机器否证后才允许改述；与第 19 节同源。
