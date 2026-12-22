# FIBEMATE 部署指南与生产规则

> 版本: v3.5 | 最后更新: 2026-10-17
> 本文档是生产部署的**唯一权威来源**。任何生产操作必须遵守下方六条规则（R1–R6）。

---

## 一、生产架构（真实现状）

```text
                         ┌─────────────────────────────────────────┐
  Internet ──443──► nginx │  root: /opt/fibemate-repo/www (静态站点) │
                         │  /api/  → proxy 127.0.0.1:3001 (API)     │
                         │  /ws    → proxy 127.0.0.1:3001 (WS)      │
                         │  /api/v1/probe → 9004                    │
                         └─────────────────────────────────────────┘
                                          │
                          ┌───────────────▼────────────────┐
                          │  API 进程 (pm2: fibemate)        │
                          │  /opt/fibemate-repo/src/index.js│
                          │  监听 127.0.0.1:3001             │
                          └───────────────┬────────────────┘
                                          │
                          ┌───────────────▼────────────────┐
                          │  数据目录 /opt/fibemate-repo/data│
                          │  fibemate.db (SQLite) + .jwt-secret│
                          └────────────────────────────────┘
```

**关键点**：

- 静态站点 document root = `/opt/fibemate-repo/www`
- API 服务 = pm2 进程 `fibemate`，跑 `/opt/fibemate-repo/src/index.js`（端口 3001，仅回环监听）
- 数据（SQLite db + JWT secret）= `/opt/fibemate-repo/data/`

> ⚠️ **历史债务（2026-09-02 已止血，待彻底废弃）**：曾存在独立副本 `/opt/fibemate-full`，
> pm2 指向它而非 repo，导致"代码修了但生产没生效"（mlkem.keygen 报错）。已就地修复，
> 但**最终目标是把 pm2 切到 repo、废弃 full**（见 R1）。

---

## 二、七条生产规则（R1–R7）

### R1 — 生产环境只跑 Git 仓库代码（P0）

生产 API 进程**必须**从 `/opt/fibemate-repo/src/index.js` 启动，**禁止**出现第二个独立目录。

```bash
# 正确启动方式
pm2 delete fibemate 2>/dev/null || true
cd /opt/fibemate-repo
pm2 start src/index.js --name fibemate --cwd /opt/fibemate-repo
pm2 save
pm2 startup
```

> 违反本规则导致的直接后果见 2026-09-02 事故（`/opt/fibemate-full` 与 repo 分叉）。

### R2 — 部署脚本必须覆盖全部代码（P0）

部署脚本必须解锁/同步**所有**代码目录（`src` + `packages` + `www` + `scripts`），不能只解 `www/`。`scripts/` 一并计入的理由不是“它是代码”，而是主机 cron 与部署过程直接执行 release 树里的脚本：`backup-daily.sh`、`backup-db.sh`、`tsr-verify.sh`、`cert-expiry-check.sh`、`fetch-native-artifact.sh`。脚本没换，服务就在跑旧逻辑（2026-12-22 的 #1027 / #1023 都踩过这一点）。

```bash
#!/bin/bash
set -e
REPO_DIR="/opt/fibemate-repo"

# 1. 解锁全部内容目录与文件（不能只解 www；也不能只解目录）
#    生产实际对「目录 + 目录内文件」都设了 +i（内容级防篡改）；只解目录不够：
#    git 写盘要 unlink 旧 inode，文件级 +i 会报 Operation not permitted（2026-10-17 实测）
for d in www docs viz src packages; do
  find "$REPO_DIR/$d" -type d -exec chattr -i {} \; 2>/dev/null || true
  find "$REPO_DIR/$d" -type f -exec chattr -i {} \; 2>/dev/null || true
done

# 2. 检查工作区干净（R4）
cd "$REPO_DIR"
if [ -n "$(git status --porcelain)" ]; then
  echo "❌ 工作区有未提交改动，停止部署" >&2
  exit 1
fi

# 3. 拉取代码
git fetch origin main
git reset --hard origin/main

# 4. 重新上锁（目录 + 文件两层都恢复）
for d in www docs viz src packages; do
  find "$REPO_DIR/$d" -type d -exec chattr +i {} \; 2>/dev/null || true
  find "$REPO_DIR/$d" -type f -exec chattr +i {} \; 2>/dev/null || true
done

# 5. 重启服务
pm2 restart fibemate --update-env || pm2 start src/index.js --name fibemate --cwd "$REPO_DIR"

# 6. 健康检查（R3）
curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3001/api/mlkem/test | grep -q 200 \
  || echo "⚠️ /api/mlkem/test 异常"
```

### R3 — 每次推送后自动验证关键端点（P1）

CI 或部署脚本末尾必须验证关键端点，API 挂掉立即可见，不等用户发现。

```yaml
# .github/workflows/deploy-verify.yml
name: Deploy Verify
on:
  push:
    branches: [main]
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - run: sleep 15   # 等部署
      - run: |
          curl -s -o /dev/null -w "%{http_code}\n" https://fibemate.net/health | grep -q 200
          curl -s -o /dev/null -w "%{http_code}\n" https://fibemate.net/api/mlkem/test | grep -q 200
```

### R4 — 服务器禁止本地未提交改动（P1）

生产目录 `/opt/fibemate-repo` 必须保持 `git status` 干净。任何调试/临时改动必须走 Git 流程，不允许在服务器上直接改代码。

```bash
cd /opt/fibemate-repo
if [ -n "$(git status --porcelain)" ]; then echo "❌ 脏工作区"; exit 1; fi
```

> 紧急 hotfix 也必须 `git commit -m "hotfix: ..." && git push`，而非就地改。

### R5 — main 分支受保护，所有变更走 PR（P1）

- 要求 PR 审查通过后才能合并
- 要求状态检查（CI）通过
- 禁止强制推送
- 禁止管理员绕过

### R6 — 每季度做一次"生产-代码库一致性审计"（P2）

```bash
echo "=== 生产一致性检查 ==="
echo "服务器 HEAD:   $(cd /opt/fibemate-repo && git log -1 --oneline)"
echo "GitHub HEAD:   $(git ls-remote origin main | cut -f1 | cut -c1-8)"
echo "pm2 指向:      $(pm2 describe fibemate | grep 'script path')"
echo "脏工作区文件:  $(cd /opt/fibemate-repo && git status --porcelain | wc -l)"
```

纳入每月维护清单。

### R7 — 部署以黑盒核验收尾（P0）

“脚本跑完没报错”不是交付成功的证据。`scripts/check-live.cjs` 从公网侧断言三件事：

| # | 断言 | 失败含义 |
|:--|:---|:---|
| 1 | `/docs/TSR-MANIFEST-20261029.md` 返回 200 且与仓库 committed blob 逐字节相同 | 清单没上站或版本落后 |
| 2 | `/docs/tsa/2026-10-28-interop-matrix/lg-116-interop-matrix-SHA256SUMS.tsr` 返回 200 且逐字节相同 | 证据令牌没同步 |
| 3 | `/docs/tsa/` 可浏览，且 `docs/tsa/` 下每个被跟踪文件在线上都逐字节命中 | 镜像漏文件 / 被 EOL 规范化改写 |

三条判据的设计要点（踩过才知道）：

- **比对基准是 `git cat-file` 的 blob，不是工作区文件**。Windows 检出会按
  `.gitattributes` 改写换行，拿磁盘文件做基准会报出线上没有的“漂移”。
- **第 3 条断言“不缺 + 逐字节相同”，不是“文件数相等”**。`www/docs/tsa` 按设计是
  `docs/tsa` 的**超集**（线上另有直接签发进 www 的令牌），数量相等永远红且证明不了什么。
- **`.sh` 等扩展名被 nginx 显式 `deny all`**，对这些文件要求的是 **403 而不是 200**；
  若返回 200，说明 deny 规则失效，同样判红。

配套：`docs/tsa/**` 与 `www/docs/tsa/**` 都必须在 `.gitattributes` 里 `-text`——
证据是字节，不是文本；少了这条，镜像里的 Python 见证脚本被规范化成 LF，
线上字节就和 `SHA256SUMS` 里封的摘要对不上（2026-10-30 由本门禁首次抓出）。

### R8 — release 保留 current + 3（P1，2026-12-06 新增）

每次部署会写一棵完整树（约 116 MB）。到 2026-12-06 时 `/opt/fibemate/releases/`
积了 **63 棵（7.4 GB）**，根分区到 **99%（剩 477 MB）**，而站点、`/health`、pm2 全绿——
没有任何门禁会发现“健康但快满了”。

规则：`scripts/deploy-release.sh` 在 `DEPLOY OK`（健康 + 对齐都通过）之后调用
`scripts/prune-releases.sh --keep 3 --apply`，只保留 `current` 指向的树与最近 3 棵。

判据与边界：

- 保留数按 **mtime 排序**，不按提交拓扑——“最近部署的”才是可能要回滚的。
- `current` 永不进删除列表；只删名字是 40 位十六进制 commit id 的**普通目录**；
  symlink 与其他命名一律跳过并告警。
- `current` 缺失或解析到 `releases/` 之外 → 直接中止，零改动。
- 默认 dry-run 打印清单，`--apply` 才删；删除失败**不**让一次已经上线的部署变成失败，只告警。
- journald 同步设了 `SystemMaxUse=500M`（`/etc/systemd/journald.conf`，2026-12-06），
  否则日志会以同样方式再涨回来。

人工复核口径：`df -h /` + `ls -1 /opt/fibemate/releases | wc -l`，两个数一起看；
只看 `df` 会因为别的目录变动而误判，只看数量会漏掉单棵树变大。

### R9 — release 路径必须带公网交付核验（P1，2026-12-19 新增，issue #1000）

`/health` 与 commit 对齐只说明**进程**跑的是这棵树，不说明**站点**在交付它。旧的六步
部署把 `check-live.cjs` 作为第 [6/6] 步硬门禁；换成 release 化路径后这一步丢了，于是
`live:manifest` 连红五天，而每次部署都打印 `DEPLOY OK`。

规则：`scripts/deploy-release.sh` 的第 `[9/9]` 步跑
`check-live.cjs --repo <新 release> --base $BASE_URL --expect-commit <sha>`，非 0 即部署失败。

- 跑的是**新树自带**的 `scripts/check-live.cjs`，不是部署脚本旁边那份：它 `require` 同树的
  `../src/lib/tree-hash`，放在树外会直接加载失败；这也让判断某个 commit 的是该 commit 自己的检查器；
- `--repo` 指向新 release 目录：那里没有 `.git`，权威是构建清单，逐文件重新哈希；
- `--expect-commit` 防止清单属于另一次部署（`$REPO_DIR` 是可能已前进的 checkout）；
- 失败**不自动回滚**，只打印 `rollback-release.sh --to <上一棵> --apply`：从服务器这一侧
  看，“期望值过期”和“这次发布真坏了”长得一样，按过期期望回滚会掩盖这道门要抓的漂移；
- `live:citations` 分两半计分：**页面账本**（`<section id="citation">` 在、每个条目的
  `href` 与 `anchor` 仍在首页）是硬门，缺失即失败并点名；**外部探针**（DOI handle、resolve、
  identity）失败只推入 `advisories`，打印一行 `[WARN] live:citations: …`（带 stage 与 reason），
  保留在 `--json` 结果与部署日志里，但不再让 `[9/9]` 失败。理由见 2026-12-11（github.com
  连不通而 `gh api` 正常）与 2026-12-20（orcid.org 对本站返回 Cloudflare 403，旧树自带检查器
  同样红）：**外部不可达不等于账本损坏**，而不能因此把账本也一起降级；
- 网络出口抖动导致的外链探测失败可用 `--no-external`，但那是需要单独说明的降级，默认不开。

### R10 — 人工复核也必须给 `--expect-commit`（P3，2026-12-22 新增）

`--expect-commit` 从 #916 起就在（`scripts/check-live.cjs` 的 USAGE 与 `lib/expected-source.cjs`
的 `openSource({ expectCommit })`），部署脚本第 `[9/9]` 步每次都传。漏的通常是**人工复核**：
不带参数直接跑，`expected-source` 就回落到 `gitSource()` 的 `HEAD`。

squash 合并的仓库里 tree 相同、SHA 不同：PR 分支的 head 不等于 merge commit。拿 head 当期望值，
线上报回来的 commit 自然"对不上"，门禁必假红。2026-12-22 #1026 实测：在分支 worktree
（HEAD `6611ccaf`）里跑，`live:tree` 报 `0e8ab8f != 6611cca`；换到 `origin/main` 的 detached
worktree 立刻 5/5 PASS，两棵树的 tree 本来就相等。

人工验收按这个顺序走：

```bash
# 1) 在被验收的 commit 上开只读 worktree —— 不要用 PR 分支的 worktree
git -C /path/to/fibemate fetch origin main
git -C /path/to/fibemate worktree add --detach /tmp/verify origin/main

# 2) 显式给出期望 commit，跑这棵树自带的检查器
EXPECT="$(git -C /tmp/verify rev-parse HEAD)"
node /tmp/verify/scripts/check-live.cjs --repo /tmp/verify \
  --base https://fibemate.net --expect-commit "$EXPECT"

# 3) 清掉
git -C /path/to/fibemate worktree remove --force /tmp/verify
```

也可以直接指着线上那棵树（部署脚本自己就是这么调）：

```bash
node /opt/fibemate/current/scripts/check-live.cjs --repo /opt/fibemate/current \
  --base https://fibemate.net --expect-commit "$(readlink -f /opt/fibemate/current | xargs basename)"
```

两条硬要求：

- **不传 `--expect-commit` 不会报错**，脚本照旧以 `HEAD` 为期望。默认值不替你证明对象对不对，
  验收的人要自己证明「cwd 在哪、期望值是哪个 commit」。
- `check-deploy-alignment.cjs` 在非 git 目录里 `git rev-parse --verify origin/main^{commit}`
  直接 `exit 128`。那个非零退出是"量具摆错位置"，不是数据，别当结论读。

红的时候先问「期望值是不是指错了对象」，不要为了让门禁变绿去改脚本里的期望值。

---

## 三、部署流程（deploy-fibemate.sh）

脚本随仓库走：`scripts/deploy-fibemate.sh`（`docs/deployment.md` 与 `/root/deploy-fibemate.sh`
保持一致；以仓库版本为准）。默认只做 dry run，必须显式 `--apply` 才会改动生产。

```bash
# 服务器上
git -C /opt/fibemate-repo pull --ff-only 2>/dev/null || true   # 只为拿到最新脚本
bash /opt/fibemate-repo/scripts/deploy-fibemate.sh            # 先看计划
export BASE_URL=https://fibemate.net
bash /opt/fibemate-repo/scripts/deploy-fibemate.sh --apply    # 真部署（末步：黑盒核验）
```

六步：检查干净 → 解锁 → fetch/reset → 回锁 → 重启 + 健康检查 → **黑盒交付核验**。
第 [6/6] 步是硬门禁：`scripts/check-live.cjs` 从公网侧核验三件事，任一不达标即 `exit 1`，
整个部署判红。

```bash
# 六步流程（伪代码，完整实现见 scripts/deploy-fibemate.sh）
#!/bin/bash
# FIBEMATE 生产部署 —— 三明治流程（检查干净 → 解锁 → pull → 恢复锁 → 验证）
set -e
REPO_DIR="/opt/fibemate-repo"
LOCK_DIRS="www docs viz src packages"

# [1/6] 检查工作区干净（R4）
# [2/6] 解锁内容目录与文件（目录 + 文件两层）
# [3/6] git fetch origin main && git reset --hard origin/main
# [4/6] 重新上锁（目录 + 文件），核验 lsattr 未锁数 = 0
# [5/6] pm2 restart fibemate --update-env；curl /api/mlkem/test 必须 200
# [6/6] 黑盒交付核验（不可跳过）
node "$REPO_DIR/scripts/check-live.cjs" --repo "$REPO_DIR" --base \
  "${BASE_URL:-https://fibemate.net}"   # 非 0 即部署失败
```

判据、三张断言与设计要点见 §二 R7。

---

## 四、关键端点清单（验证用）

| 端点 | 方法 | 鉴权 | 说明 |
|:---|:---|:---|:---|
| `/health` | GET | 无 | 健康检查 |
| `/api/health` | GET | 无 | API 健康 |
| `/api/mlkem/test` | GET | 无 | ML-KEM round-trip 自测（**部署必验**） |
| `/api/mlkem/test-batch` | GET | `X-Batch-Token` header | 批量 KAT |
| `/api/auth/register` | POST | 无 | 注册 |
| `/api/auth/login` | POST | 无 | 登录 |
| `/api/auth/verify` | **GET** | Bearer | 校验 token（注意是 GET） |
| `/api/conversations` | GET | Bearer | 会话列表 |
| `/api/messages` | POST | Bearer | 发消息 |
| `/api/users/:id/keys` | GET | Bearer | 获取公钥（消耗 OPK） |

---

## 五、环境变量

| 变量 | 说明 | 状态 |
|:---|:---|:---|
| `NODE_ENV` | production | ✅ pm2 env 已设 |
| `JWT_SECRET` | 持久化于 `data/.jwt-secret` 文件（自动生成） | ✅ |
| `BATCH_TEST_TOKEN` | test-batch 鉴权 token | ⚠️ **未配置（待设）** |
| `ADMIN_INVITE_CODE` | 保留 ID 注册邀请码 | ⚠️ **未配置（待设）** |
| `PORT` | API 端口（默认 3001） | ✅ |

---

## 六、只读锁（chattr +i）正确用法

> **2026-10-17 订正**：生产实际对 `www/`、`docs/`、`packages/` 的**目录与目录内文件都设了 `+i`**
> （内容级防篡改），不是旧版本写的「锁目录而非文件」。实测后果：`git pull` / `git merge` 写盘时
> 要 `unlink` 旧 inode，文件级 `+i` 会直接失败：`error: unable to unlink ...: Operation not permitted`
> （2026-10-17 部署事故，已按本节方式修复）。

**规则：部署前必须同时解锁「目录」与「目录内文件」；部署完成后按原状重新上锁。**

```bash
# 解锁（目录 + 文件，两层都要跑）
for d in /opt/fibemate-repo/www /opt/fibemate-repo/docs /opt/fibemate-repo/packages; do
  find "$d" -type d -exec chattr -i {} \; 2>/dev/null || true
  find "$d" -type f -exec chattr -i {} \; 2>/dev/null || true
done

# 核验解锁干净（期望 0）
lsattr -R /opt/fibemate-repo/www /opt/fibemate-repo/docs /opt/fibemate-repo/packages 2>/dev/null \
  | grep -v ':$' | grep -v '^$' | grep -v -- '----i' | wc -l

# 重新上锁（目录 + 文件）
for d in /opt/fibemate-repo/www /opt/fibemate-repo/docs /opt/fibemate-repo/packages; do
  find "$d" -type d -exec chattr +i {} \; 2>/dev/null || true
  find "$d" -type f -exec chattr +i {} \; 2>/dev/null || true
done
```

⚠️ `trap` 必须在第一条 `chattr -i` **之前**注册：任何失败（含 pull 失败）都要回到 `+i`；
锚点实现见 fibemate-tools `scripts/server-sync.sh`。
⚠️ 统计「未锁文件数」时，`lsattr -R` 的输出里既有**空行**也有**目录头行**（`xxx:`），
两者都必须剔除，否则会得到假数字。

### 6.1 两种锁策略的取舍（结论：保持现状）

- **只锁目录**（旧文档口味）：`git pull` 顺滑，但目录内文件内容可被就地改写，防篡改弱一层。
- **目录 + 文件都锁**（现状）：防篡改更强，但每次部署都要多走「文件解锁」这一步，
  且**脚本必须同时解锁两层**，否则部署必然失败。

2026-10-17 决定：**保持现状（目录 + 文件都锁）**，配套脚本按此升级
（本文 §R2 / §三，以及服务器 `/root/deploy-fibemate.sh`）。

### 6.2 同期复核发现（未改行为，待决策）

- R4 与 §三 的「工作区必须干净」门禁，与「磁盘先行会留 WIP」的现实冲突：2026-10-17 部署前
  `www/main-tiled.html` 就有未提交改动，按现脚本会被直接拒绝部署。
- R2 与 §三 用 `git reset --hard origin/main` 会**静默丢弃**上述 WIP；安全等价写法是
  `git merge --ff-only origin/main`（前提 HEAD 是 main 的祖先），本次实际部署采用后者。
- R1 写「已就地修复、pm2 跑 repo 的 `src/index.js`」，但 2026-10-17 实测 pm2 `fibemate` 仍指向
  `/opt/fibemate-full/src/index.js`（与 CONTRIBUTING.md 一致，与本文件 R1 不一致）。

---

## 七、备份与回滚

```bash
# 生产改动备份（改动前必做）
cd /opt/fibemate-repo
git diff > /root/fibemate-repo-local-$(date +%Y%m%d).patch

# 回滚到指定 commit
git fetch origin
git reset --hard <commit-sha>
pm2 restart fibemate
```

---

## 八、生产配置外置（ALLOWED_ORIGINS 等敏感配置）

> 新增于 2026-09-09。根因：生产服务器 `/opt/fibemate-full`（历史债务目录）的 `src/index.js`
> 曾硬编码生产公网 IP `<SERVER_IP>` 的三个 origin 变体，导致：① 服务器 `git pull` 会冲掉该配置；
> ② 生产 IP 暴露在公开仓库。现通过环境变量外置解决。

### 规则

1. **生产专属 origin 必须走环境变量，禁止硬编码**
   - 代码（`src/index.js`）只保留开发/通用 origin（localhost、tauri、fibemate.net 等）
   - 生产 IP / 域名 / 端口通过 `ALLOWED_ORIGINS_EXTRA` 注入：

     ```js
     if (process.env.ALLOWED_ORIGINS_EXTRA) {
       for (const o of process.env.ALLOWED_ORIGINS_EXTRA.split(',')) {
         const t = o.trim();
         if (t) ALLOWED_ORIGINS.push(t);
       }
     }
     ```

   - 部署侧 `.env`：`ALLOWED_ORIGINS_EXTRA=http://<SERVER_IP>,http://<SERVER_IP>:3001,https://<SERVER_IP>`
   - `.env` 不进 Git，仅存于服务器并备份至 E 盘备份目录（见 AGENTS.md 备份纪律）

2. **任何环境相关配置（端口、域名、生产 IP、密钥路径）一律外置为 `.env`**
   - 判断标准：配置是否随代码逻辑变化？环境相关 → `.env`；逻辑相关 → 代码常量

3. **`git reset --hard origin/main`（R2）的前置条件**
   - 仅当**生产配置已外置**（本规则第 1 条）后，代码文件才能 `reset --hard` 与 main 对齐
   - `.env` 不进 Git，不受 `reset --hard` 影响，配置零丢失
   - 若仍有代码内硬编码的生产配置未外置，`reset --hard` 会冲掉它 → **必须先完成外置再 reset**

4. **公开仓库禁止含生产敏感信息**
   - 不得在代码中硬编码生产服务器 IP / 域名 / AccessKey / 数据库连接串
   - 公开文档示例用占位符（如 `PRODUCTION_IP` / `example.com`）
   - 发版前用 `git grep -n '<SERVER_IP>'` 扫描是否存在误提交的生产 IP

### 迁移步骤（清历史脏树用，非日常）

```bash
# 1. 部署侧写 .env
echo 'ALLOWED_ORIGINS_EXTRA=http://<SERVER_IP>,http://<SERVER_IP>:3001,https://<SERVER_IP>' >> /opt/fibemate-repo/.env
# 2. 清代码内硬编码（git checkout 会用 main 的干净版本覆盖）
cd /opt/fibemate-repo && git checkout -- src/index.js
# 3. 拉取含 env 扩展能力的 main
git fetch origin main && git reset --hard origin/main
# 4. 重启（--update-env 让 .env 生效）
pm2 restart fibemate --update-env
```

---

## 八、Tauri 桌面端 + 移动端（独立仓库）

- Tauri 桌面端：独立仓库 `Lennonhaha/fibemate-tauri`（与 main 生产线**严格分离**）
- 移动端（Capacitor Android）：独立仓库，P3 排期
- **红线**：main 生产线与研究线（experimental/vwz-lg）、tauri 仓库严格分离，禁止混用

---

> 当前生产环境: Alibaba Cloud ECS (fibemate.net, <SERVER_IP>) | Ubuntu 22.04 | Nginx 1.24 | pm2
