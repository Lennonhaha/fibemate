# INSPECTION-BASELINE — 巡检取数基线

> 用途：供巡检 / 日报 / 周报的产出方在取数与措辞前对照。**与现场实测冲突时，以实测为准，并回来改本文件。**
> 维护：任何一条事实被证伪，都应在本文件里改掉旧写法，而不是在报告里"再加一句更正"。
> 时区：本文件所有时间默认 +08:00（CST），标注 Z 的为 UTC。
> 最近更新：2026-12-21。

---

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
| fibemate | 50 | 2 | **48** |
| fibemate-tools | 16 | 1 | **15** |
| fibemate-tauri | 13 | 1 | **12** |

- 写法：`open issue 48（不含 PR）｜open_issues_count 50（含 2 个 open PR）`。只写一个数字不注明口径，就是在制造差异。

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

- 状态（2026-12-21）：`open`、无 assignee、6 条评论。
- 关闭条件建议：轮换完成 + #1018 合并 + 备份清理完成 + restore 演练记录入档，四项齐则可关。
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
