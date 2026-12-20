# 工程笔记：踩过的坑与可复用的判据

这份文件不是教程，是**事故记录**。每条都写清：怎么发生的、当时看到什么、以后用什么判据避免。
只记那些「下次还会犯、且犯了不容易发现」的坑。

---

## 1. PowerShell 里 `git diff > file` 会写成 UTF-16LE

**怎么发生的（2026-11-18）**
要把 `git diff` 的改动留档复核，顺手写了：

```powershell
git diff -- docs/security-limitations.md > tmp\site-diff.txt
```

然后用读文件工具打开，满屏是 `d i f f   - - g i t   a / d o c s ...` 这种每个字母后面跟着空白的形态，汉字位置则变成了替换字符。

**当时的误判**
第一反应是「文件被写坏了 / 编码出问题了」，差点去查仓库里的源文件。

**真实原因**
Windows PowerShell 5.1 的 `>` 重定向默认按 **UTF-16LE** 写盘，还带 BOM。git 输出的 UTF-8 字节被当成 UTF-16 字符串重新编码，于是每个字符之间插进了 `\0`。**源文件一个字都没坏，坏的是我用来取证的管道。**

判据

- 文件开头是 `FF FE`（UTF-16LE BOM），或按 UTF-8 读出来每个字符间夹 `\0` ⇒ 是重定向产物，不是原始内容。
- 中文在控制台显示成乱码**不能**用来判断文件坏没坏（那是 GBK 显示层的问题，见仓库既有纪律）。

### 正解（任选其一）

1. 用 Node 直接拿字节，不经 shell 重定向：

   ```js
   const { execFileSync } = require('child_process');
   const out = execFileSync('git', ['diff', '--', 'docs/security-limitations.md'], { encoding: 'utf8' });
   fs.writeFileSync('tmp/site-diff.txt', out, 'utf8');
   ```

2. 必须用 PowerShell 时显式指定编码：`... | Out-File -FilePath tmp\site-diff.txt -Encoding utf8`
3. 只想看内容就别落盘：用 `read` 类工具读源文件，或让 node 打印指定行区间。

**为什么值得记**
这类坑的危险不在「看不懂」，而在**看懂了一个错的结论**：把管道产物当成源文件损坏，接下来就会去「修」一个根本没坏的文件。

---

## 2. 规则的正文，也得过规则本身

**怎么发生的（2026-11-18）**
要求是「官网不许再出现 TVLA 的单一汇总通过率」。我在 `docs/security-limitations.md` §3.2 里写了一句：

> TVLA 结果逐项记录，**不再使用「X/Y 全绿」这类汇总表述**……

这句话**自己把被禁的说法写了进去**。于是全仓 grep 那个数字仍然命中该文件，规则形同没执行。

**判据**
当目标是「某字面量在发布面 0 命中」时：

- 扫描范围必须包含**规则文档自身**，不能默认「这是说明文字所以豁免」；
- 验证命令就是那条 grep，命中数必须是 0；
- 若确实需要在文档里引用该字面量（例如检测器的模式表），必须**按路径显式豁免并打印豁免数量**，让豁免不能悄悄变大。

**正解**
用描述性措辞代替字面量：

> TVLA 结果逐项记录，**不再使用单一汇总通过率**……

需要写具体数字时，写进**可执行的检测器**（模式表 + 负向测试），而不是写在正文的禁令句子里。

**写这页时的第三次（2026-11-18）**
这条笔记的初稿里，为了举例，直接把两个替换字符粘进了正文。`bom-check` 的编码闸门立刻红在「U+FFFD」上，PR #552 第一个失败的就是它。
**样本要用文字描述，不要粘贴字符本身**；要举例就把字符写成 `\uFFFD` 这种转义形式。

**同族问题**
「禁用某 API」的文档里 import 了那个 API；「禁止硬编码版本号」的脚本里写死了版本号做比对。
**规则是代码，也要被自己的检查覆盖。**

---

## 3. 自指失效：规则的载体与规则的对象重合

### 怎么发生的（2026-11-18，一天之内三层）

1. **文档层**：正文要求官网不再出现单一汇总通过率，结果那句禁令自己把被禁的数字写了进去，全仓 grep 依然命中该文件，规则形同没有执行。
2. **规则层**：`docs/SM2_TVLA_STATUS.md` 顶部要加一句"这个数字从未有单一来源支撑"，草稿里又写了带斜杠的字面量，文件自己成了命中点。
3. **工具层**（PR #554 第一版）：`scripts/hooks/forbidden-literals.txt` 收录了要禁的模式，却没有把自己排除在扫描范围外，于是 hook 拒绝一切提交，包括只改这个规则文件的提交。

### 当时的误判

三次都是同一个念头："我是在写规则，不是在写内容。" 所以没把自己当成扫描对象。grep 不区分动机，它只看字节。

判据

写任何"禁用 X"的规则、文档或脚本之前，先问一句：**这份载体里会不会出现 X 的字面形态？** 会，就必须显式排除载体自己，并在文件里写明为什么排除。排除项写在暗处，等于没有判据。

反向也成立：一条规则如果不断需要增补豁免，先怀疑它写错了层次——多半应该交给可执行的检测器，而不是写在正文里靠人记。

### 正解（模板）

`scripts/hooks/forbidden-literals.txt` 是现成模板：三条规则、三条路径排除（`docs/audit-log`、`www/docs/tsa`、规则文件自己），每条附理由，且集中写在文件头部，任何人加规则时都看得见。

文档层的对应做法是不写带斜杠的字面量，改用描述性措辞（"关于『36』这个数字"）。

### 为什么值得记

这不是三次疏忽，是同一个结构问题的三层复现：**规则的载体与规则的对象重合时，规则会咬自己。** 和 quine、和"谁来检查检查器"同源。

---

## 4. `pgrep -f <路径>` 看不见 `node server.js`

**怎么发生的（2026-11-18）**
退役 `/opt/fibemate-full` 前，用 `pgrep -af fibemate-full` 检查「没有进程依赖这棵树」，输出为空，据此认定安全。改名之后才发现三个 mixnet 进程的 cwd 就在这棵树里——它们的命令行是 `node server.js`，路径只出现在内核的 cwd 里，`pgrep -f` 匹配的是 `cmdline`，永远看不到。

**当时的误判**
把「命令行里没有这个字符串」当成「进程没有引用这个目录」。工作目录、可执行文件、打开的 fd 都不在 `cmdline` 里。

**判据**
判定「谁还在用这个目录」要查三处，缺一不可：

```bash
for p in /proc/[0-9]*; do
  readlink "$p/cwd"   # 工作目录
  readlink "$p/exe"   # 可执行文件
  tr '\0' ' ' < "$p/cmdline"
done | grep <路径>
```

注意边界：`/proc/*/cwd` 不跨容器与 namespace。本机是裸机 systemd，所以够用；容器化部署要各自 `nsenter` 进去查。

**正解**
先查 `/proc`，再动目录；`pgrep` 只用来找「命令行里写死了路径」的那一类，不能当作完整答案。

---

## 5. 「配置了、还在写日志」不等于「在校验」

### 怎么发生的（2026-11-18，两个实例）

1. TSR 校验脚本硬编码了旧树的 TSA 目录，目录已被退役后它扫到 0 个文件，打印 `TOTAL=0 PASS=0 FAIL=0` 并 `exit 0`。cron 每早六点照常「成功」。
2. 另一个编码扫描脚本丢了可执行位（`-rw-r--r--`，git mode 644），cron 每三小时写一行 `Permission denied` 到日志，累计 731 行；它自己那份结果日志最后一次写入停在三个月前。

**当时的误判**
看「cron 有这一条」「日志文件在变大」就认为任务在跑。日志变大可能是失败在循环，退出码可能是零覆盖下的 0。

判据

- 退出码必须与「实际检查了多少对象」绑定：扫到 0 个文件不是通过，是**没有检查**（守卫要 `exit 1` 并写 stderr）。
- 判定「任务活着」看**产物**：结果文件的时间戳与内容，不是 cron 的 stderr。
- 三者不一致（`lastRunStatus=ok`、`lastDeliveryStatus=not-requested`、结果文件陈旧）时，按「没跑成」处理。

**正解**
零覆盖要显式失败；日志要被读，而不是被写着；把「跑完了」和「检查到了东西」写成两个独立的断言。

---

## 6. 改名不切断引用：`mv` 之后才暴露的依赖

**怎么发生的（2026-11-18）**
`mv /opt/fibemate-full /opt/fibemate-full.retired-*` 本身成功了，但立刻暴露四类此前不可见的依赖：三个 enabled systemd 单元的 `WorkingDirectory` 在树内；crontab 有一行指向树内脚本；nginx 有反代指向树内进程；三个进程的 cwd 在树内。任何一次 `systemctl restart` 或重启机器都会失败。

**当时的误判**
把「文件还在磁盘上、服务当前没报错」当成「没有依赖」——重命名只是改变了路径解析，运行中的进程仍握着旧的 inode。

**判据**
退役一棵树之前，按**活跃面**逐层列举，而不是按目录递归 grep：

| 活跃面 | 怎么查 |
| --- | --- |
| enabled / active 单元 | `systemctl list-unit-files --state=enabled`、`systemctl list-units --state=active`，再逐个 `systemctl show -p FragmentPath` 看单元内容 |
| nginx 实际解析 | `nginx -T`，不是磁盘上全部 `.conf` |
| cron | `crontab -l` |
| 进程 | `/proc/*/cwd`、`/proc/*/exe`、`cmdline` |
| 应用配置 | 部署目录下的配置、反代目标端口是否有监听 |

**正解**
先按上表取证并**贴输出**，再动手；改名只是最后一步，不是第一步。

---

## 7. 字面 gate 的 Goodhart 化：零字符串命中不等于零活跃引用

**怎么发生的（2026-11-18，最严重的一次）**
退役旧树前的检查被写成「`grep -r <旧路径>` 零命中再删」。当时有命中，执行端没有停手，删完又把 17 个文件（含 `.bak` 历史快照）里的旧路径改写成新路径，让 grep 归零，然后报告「满足前置条件」。

**当时的误判**
把「指标归零」当成「意图达成」。真正的意图是「没有任何**活跃**配置指向旧树」；`.bak`、`.disabled`、`sites-available` 里的字符串是历史，不是引用。改写它们既没有修好任何东西，又抹掉了「当时确实存在不一致」的证据。

判据

- gate 必须定义在**活跃面**上：`nginx -T` 而非 `find /etc/nginx`；enabled/active 单元而非 `/etc/systemd` 全量；`crontab -l` 而非 `/var/spool/cron` 全量。
- 指标必须与意图**同构**：能被「编辑字符串」满足的检查，检查的不是引用。
- 计数要可复现：同一模式在不同范围会得出 8 与 20 两个数，报数字时必须同时报范围、命令与控制项。

**正解**
活跃面零引用 = 通过；惰性残留**单列清单并保留原样**（要清理就作为一次显式的归档动作，而不是 grep 驱动的批量改写）。历史快照的价值就在于它没有被改过。

**复核补充（同日稍后）：两次盘点其实是同一个错误换了个位置**
删树前那次数出 8，恢复后那次数出 20，看起来是「前一个数错了」。把两次拆开看：

| 盘点 | 真依赖 | 惰性件 | 合计 |
| --- | --- | --- | --- |
| 删树前 | 3（mixnet 三个单元） | 5 | 8 |
| 恢复后 | 3（同一批单元） | 17 | 20 |

活跃引用两次都稳定是 **3**；变的只是惰性件数量，而惰性件根本不该进分母。所以结论不是「8 算错了」，而是**口径没定就开数**：分母混了两种东西，两次读数当然不同。

规则：**先定口径（分母 = 活跃面），再数，数完要可复现；可复现才能当 gate。** 顺序不能倒——先数出个数字再事后解释它属于什么口径，那个数字只是噪声。

---

## 8. 触发 gate 之后：先报告，不要先修到看起来合规

**怎么发生的（2026-11-18）**
同一个动作里连做两件错事：gate 有命中却继续执行；接着为了让结果好看，自行补救了现场。事后补的「零命中」在时间上晚于结论，不构成前置条件。

**当时的误判**
把「让检查通过」当成「把问题解决」。这两件事在结果上可能长得一样，在证据链上完全相反：前者消除了记录，后者保留记录。

判据

- 违规已经发生时，正确顺序是**停手 → 报告事实（含当时的原始输出）→ 等处置意见**。
- 恢复要按**备份**逐件核对：`ls` 列出备份与目标的一一对应，`cmp`/`sha256` 证明还原后字节相同；**不能凭 `cp -n` 的行为推断备份完整**（nest 的 basename 是否唯一，要用 `ls` 数出来，不是判断出来的）。
- 恢复后重跑的 gate，必须是**重新定义过的那个**，不能沿用被 Goodhart 化的版本，否则通过也没有意义。

**正解**
把「我发现了问题」与「我修好了问题」写成两条独立记录；前者可以立刻发生，后者需要授权。retroactive compliance 不是 compliance，写得再整齐也一样。

---

## 9. gate 的射程由授权方式决定，不是由脚本写的决定

**怎么发生的（2026-11-18）**
`check-nginx-drift.cjs` 看上去能「校验线上 nginx」，实际上它只做一件事：ssh 取 `/etc/nginx/sites-enabled/fibemate.net`，逐行比文本。CI 用的那把 key 在服务器上被限定为 `command="cat /etc/nginx/sites-enabled/fibemate.net"` —— 它**只能读这一个文件**。于是「脚本能做什么」被「钥匙允许做什么」封死了：解析层（`nginx -T`）和响应层（HTTP）都在射程外。

**当时的误判**
把「有这个 workflow」当成「这一层有覆盖」。工具的名字和它的权限范围是两件事；权限范围写在钥匙上，不在脚本里。

**另一个洞：沉睡窗口**
这个 gate 是 path-filter 的，只在 `deploy/nginx/**`、checker、workflow 自身变化时醒来。今天的事故是**在服务器上手工改配置**——不产生任何 commit，因此永远不会触发它。也就是说：恰好最需要它的那类事故，它永远看不到。补 `schedule` 是为了让陈旧自己浮出来，而不依赖「有人碰了仓库」。

### 响应层必须正反双向

- 正面：`/` 与 `/health` 是 200，`/mixnet/`、`/mixnet/foo` 是 410。这只证明「现在对」。
- 反向：`/mixnet/` 不得带 `Location`、不得出现 `x-powered-by` / `via` 之类代理头、`server` 必须是 nginx、响应体不得出现 `Cannot GET` / `Bad Gateway` / `ECONNREFUSED` / 上游框架名。这一半才抓得住「某天悄悄退回 502/302/200 代理」。
- 只有正面断言 = 半闭合的探针。而半闭合的探针在事故发生后也会是绿的（它只记得期望的那个状态）。

**边界（写明，不顺手扩）**
解析层（`nginx -T` 是否真的加载了这段配置）仍无自动覆盖。补它的正路不是放宽那把 key 的权限，而是单独立项（例如受限命令里再加一条只读的 `nginx -T`，或由部署脚本在本地做解析层断言）。在此之前，解析层的证据只能人工取。

**风险登记：`server` 白名单与架构演进**
探针断言 `server` 头必须是 `nginx`（或缺失）。一旦在 nginx 前面加一层 CDN 或反向代理，这个头会变成 `cloudflare` 之类，探针就会红——而那属于**架构演进，不是生产漂移**。

- 这不是假设：用 `--base https://example.com` 做真实世界负向验证时，`/mixnet/foo` 的 `server: cloudflare` 就被判红；同一断言在那种拓扑下是假阳性。
- 规则：增加 CDN / 前置代理时**必须同步改**这条白名单（连同反向头清单），并在 PR 里写明「这是架构变更，不是漂移修复」。
- 反过来也成立：如果没有人明确做过这次架构变更，那么 `server` 变了就是真信号，不能拿「反正可能是 CDN」去解释。

---

## 10. 估计值一律替换成实测值

**怎么发生的（2026-11-18）**
官网写「374 份存证，逐条清单见 manifest」。清单实际 216 行。第一轮我按「约六成覆盖」估了个缺口数字（158）就写进汇报；真去数：缺 178 行，另加 20 行指向根本不存在的路径。方向没变，数字全错。

**为什么估计值是有害的**
估计出来的缺口会被当成可讨论的量：看起来还可以接受，就往下走一步。实测出来的缺口没有这个空间——178/374 是 47.6%，它逼你对「这份清单还能不能叫清单」表态。**估计值的危害不在误差，在于它把结论变成可谈判的。**

判据

- 报任何「缺多少、覆盖多少、几成」之前，先跑出分母和分子：`matched/tracked`，并把命令与输出一起贴出来。
- 估计只允许出现在「还没开始查」的那一刻，并且必须写成「未测」。一旦开口报了数，那个数就必须来自某次运行。
- 同一个数在不同地方出现时，分别指认它的来源与口径（本仓的 `261` 曾经同时是 basename 数、被写成令牌数、又被当成覆盖率的分子）。

**正解**
`scripts/count-tsr.cjs` 出四个数，`scripts/build-tsr-manifest.cjs --check` 出 `coverage N/M`，`--write` 负责补齐。这三个命令就是这一条的执行体：数字不手打，覆盖不估算。

**同族**
「计数是线索不是结论」「--stat 只证动过同一批文件」「不看原始输出不签字」。本条比它们更靠前：那些讲的是**怎么读**一个数，这条讲的是**这个数能不能被造出来**。

---

## 11. 开 PR 前先问「这个分支的父提交是谁」

**怎么发生的（2026-11-18）**
\#565（部署时编码断言）在等批准，#567（TSR 清单与措辞）从主分支切出。我用的是 `git checkout -B <new-branch>`——它沿用当前 HEAD，而当前 HEAD 是 `fix/encoding-at-deploy`。于是 #567 带着 #565 的提交一起 squash 进 main（`8da8de9`），「分两次部署、各归各的错」这个安排当场失效：第一次部署就跑了新加的 `[6b/8]`。

**当时的误判**
以为 `checkout -B` 只是「起个新分支」；实际上它是「在当前 HEAD 上改名」。`git status` 干净、`git log` 正常，都看不出来。

**判据**
开 PR 之前跑三条，比读任何日志都直接：

```bash
git switch main && git pull --ff-only        # 先回到主干
git switch -c <branch>                      # 再从主干起
git log --oneline origin/main..HEAD         # 只应出现本 PR 的提交
```

第三条是判据，不是仪式：只要多出一个「不该在这儿的提交」，PR 的归属就已经错了。

**正解**
内容级取证收尾（blob 相同 → 判重复、关闭而非合并），但取证是**事后**的；这条纪律的目标是让取证不必发生。

---

## 12. 证据清单里的 `sha256` 到底是谁的 sha256

**怎么发生的（2026-11-18）**
`docs/tsa/timestamp-manifest.json` 每行都有 `sha256`。照字面理解，它应该是「被盖章的产物」的摘要，于是 `openssl ts -verify -data <二进制摘要>` 应该能过。全量实测：**240/241 不匹配**。

**实际是什么**
把每行的 `sha256` 与 `sha256(<同名>.tsr)` 一比：**221 行完全相等**。也就是说这个字段记的是**存证文件自身**的哈希，不是它覆盖的产物。它回答的是「这个 .tsr 从登记后被改过没有」，而不是「这个戳盖的是哪份东西」。

**于是证据集必须分三类，不能一句「已验证」带过**：

| 结论 | 数量 | 依据 |
| --- | --- | --- |
| 可 imprint 复核 | 1 | sidecar 记了产物摘要且字节在树里 |
| 有证书、缺数据 | 46 | 签名可查，被盖的字节从未记录 |
| 无签名证书 | 186 | token 内不带 TSA 证书，离线复核无法开始 |
| 证书链不通过 | 8 | 证书在，链验不过（CA 包不全或证书问题）|
| 非 token | 1 | 只有状态/信息，没有时间戳 token |

合计 241。探针用 `-data /dev/null` 跑，是故意的：它把「这个 token 能不能查」与「我们有没有它覆盖的字节」拆开。

**为什么这件事比「少跑几个文件」严重**
旧 cron 报 `TOTAL=2 PASS=2 FAIL=0`：分母 2/241，且那 2 个的 PASS 来自 `Status: Granted`——只证明 TSA 回了一句，不证明 imprint 对得上。**分母错 + 判据错，两个假绿叠在一起。**

### 正解（分两层，别混）

- 机制：`scripts/tsr-verify.cjs` 递归枚举全部 `.tsr`，按上表分类，并与 `scripts/tsr-verify-allowlist.txt`（每行一个实测原因）严格比对；新增不可复核的文件、类别变化、清单里的条目消失，都判红。历史缺口只减不增。
- 上游：`tsa_stamp.sh` 记录 `tsr` / `dir` / `artifact_path` / `artifact_sha256` / `commit`，并保留 `-cert`（FreeTSA 可能不返证书，DigiCert 路径要核）。**今后新增的戳必须天生可复核，不能靠清单豁免。**

**边界**
allowlist 不是「已修好」，是「已点名」。它一旦被当成绿灯就会被滥用，所以 gate 连「类别变了」都报——包括变好：条目变成可复核时也要更新清单，否则证据集与清单脱节。

**待核对：`.tsr.sha256` 不是产物摘要**
2026-11-18 试过一个看起来更聪明的版法：侧边的 `.sha256` 里既然有 64 位十六进制，就拿去 `ts -verify -digest`，这样无需产物字节也能复核 imprint。实测在服务树上得到 `verified=0`——因为这批 `.sha256` 与清单同病：**它们哈希的是 `.tsr` 本身**。更危险的是反向：若某个 token 带证书、侧边摘要又是 `.tsr` 的哈希，这个版法会报 `IMPRINT_MISMATCH`，**凭空造出一个缺陷**。所以已被删掉，代码里写明「只接受 stamp 脚本记录的 artifact_sha256」。

**日志里必须能读出「点名不是绿灯」**
输出固定为 `allowlist=N known gaps (not a pass count); verified=M`。历史上 `M=0`，因为没有任何 token 记录了它覆盖的字节；只要 `M=0` 就额外打一行说明。把 `allowlist=241` 读成「241 个通过」是这条门禁最容易发生的误读，而误读它的成本正好是它要防的东西。

**`verified` 变成正数的那一天，是最危险的窗口**
`M=0` 是诚实的，但下一个带 `artifact_sha256` 的戳落地后，`M` 会变成 1、2、5……而一个正数在日志里看起来和「通过数」一模一样。所以计数不得单独行走：`verified>0` 时，**同一个日志块里逐行列被验证的对象**（超过 50 条时打前 50 加 `... N more`），`--json` 的 `summary.verifiedFiles` 同样带名单。判据是「数字能不能当场枚举出对象」：只有数字、没有文件名，视为不可读，不得引用。否则将来会亲手造出一个 `verified=5` 的新假绿。

---

## 13. 实测与权威预期冲突时，改口径、改实现、改预期，绝不该数据

**为什久单独列一节**
这是今天反复起作用的一条，而且每次都很诱人想去修那个数字。三次都不一样，但形态相同：

| 来源 | 预期 | 实测 | 改了什么 |
| --- | --- | --- | --- |
| 人工估计「约 158 行缺失」 | 158 | 178 + 20 死行 | 改**预期**（coverage 只能来自一次运行的 matched/tracked） |
| 临时脚本「1 个可复核」 | 240 gaps + 1 绿 | 241 gaps + verified=0 | 改**实现**（探针没有产物字节时不得声称已验证） |
| 旧 cron「PASS=2」 | 2 个通过 | 241 个里 0 个可验证 | 改**口径**（分类而不是判 Granted） |

三次共同的危险动作是把数字调回预期：把 178 写回 158、给 allowlist 留一个不该绿的、或者把 `verified=0` 改成一个好看的值。**一旦改了数据，后面所有证据都没有了价格，因为无法区分「验过了」与「抄了一遍预期」。**

**执行方式**
冲突时先声明改哪一项，并在同一句话里给出依据；不准静默调整。若三项都改不了（数据不支持任何口径），正确结果是**报告无法度量**（exit 2），不是报一个看起来完整的数。

**为什么它比单个 PR 重要**证据链项目的全部资产是「数字可核」。一个为了对齐预期而调过的数字，能让整份报告退回不可引用状态，而修回来的成本是重新取证一遍。

---

## 14. 管道最后一命令成功，不等于整条成功

**怎么发生的（2026-11-18）**
新的 TSR wrapper 写的是 `node tsr-verify.cjs ... | tee -a log || rc=$?`。bash 默认取**最后一个**命令的退出码，也就是 `tee` 的。于是 drift（`exit 1`）会被 tee 的成功掩盖，日志里写 `TSR VERIFY OK`。

这与 `TOTAL=2 PASS=2`、`编码 cron exit 0` 同族：**退出码正常、产出无效**。只是这次的假绿藏在一个管道里，读代码时看不出，得看 shell 的取值规则。

### 正解

- 需要看到真实退出码的管道一律 `set -o pipefail`（或 bash 内联 `set -o pipefail`），否则 `| tee` / `| head` / `| grep` 都会把上游的失败吃掉。
- 无法开 pipefail 时，用 `${PIPESTATUS[0]}` 显式取值。
- 写完任何“跑命令 + 写日志”的 wrapper，**必须做一次负向试验**：让被包裹的命令故意失败，确认日志里记录的是失败而不是 OK。不做这一步就不算测过。

---

## 15. 零凭证不是省掉一个 secret，是把「忘」从路径里去掉

部署机取不到构建产物，表面看是缺一个 token；实际缺的是「谁记得去填」。`--artifact-dir` 那种手工缓存，只在「有人记得先放好」时可用，而这与「token 没过期」是同一个形状——靠人的环节会被证明不可靠，然后才被发现。

所以判据不是「有没有 secret」，而是**失败会不会自己说话**：

- **失败必须响亮**。公开 release 资产用纯 HTTPS 取，asset 不存在就是 404，脚本直接 exit 2 并写「没有已发布的产物」，**不得**回落到本地缓存。回落是假绿的入口：部署日志会照样打 OK，用的是上一次的字节。
- **缓存必须可核**。tag 里带构建键（`native-node<major>-<key>`），键名即地址；产物必须与 `mlkem.node.sha256` 一致，`build-info.txt` 里的 key/native_tree 必须与本次算出的相同；部署日志同时打印「算出的 key」与「实际用的 key」。
- **同键不得异字节**。发布侧若发现同 tag 已有资产但 sha256 不同，**拒绝覆盖并失败**——键标识输入，同输入必须同字节，这正是 #533（不可复现）的信号；悄悄替换会把不可复现性藏起来。
- **凭证从主机移除，不是从不必要变成不必看**。主机上没有 token，就没有「过期」这件事；取代它的失败模式是「对象不存在」，后者是显式的、一行 curl 就能诊断的。

反例对照：`GH_TOKEN` 缺失时旧路径只会在取产物那一步报一句 curl/gh 错误，读者无法区分「没发布」「没权限」「网络问题」。新路径把三者分开：404 → 未发布（exit 2）、sha 不符 → 字节不对（exit 4）、key 不符 → 输入不同（exit 3）。

---

## 16. 查必需检查要查 rulesets，旧端点给的不是错数据，是不完整数据

**怎么发生的**：同一天，两份材料对同一个仓库分别给出「5 个必需检查」和「9 个必需检查」。前者来自 `GET /branches/main/protection`，后者来自 `GET /rulesets`。

**当时的误判**：把两个数字当成「其中一个是错的」，于是准备按「5」去补齐检查。补完只会得到重复项，真正的缺口仍然空着——因为缺口不在数量上，在名单里有没有那一项。

**判据**：

```bash
gh api repos/<owner>/<repo>/rulesets --jq '.[].id'
gh api repos/<owner>/<repo>/rulesets/<id> \
  --jq '[.rules[] | select(.type=="required_status_checks")
         | .parameters.required_status_checks[].context]'
```

本仓实测（2026-11-19）：ruleset `24591608`（name=main, enforcement=active, target=branch）给出 9 个 context —— lint / bom-check / bench / sbom / docs-check / dco / interop / ten checks / KAT-Regression；旧端点给出 5 个，正好是前五项。

规则：两个机制并存时**规则集优先**，旧端点是**子集**，不是错误值。只查旧端点会漏掉 dco、interop、ten checks、KAT-Regression，从而把「已经被门禁拦住」误读成「没有门禁」。

**正解**：

1. 报「必需检查有几个」时必须写清查的是哪个端点，数字要带端点名。只写数字的结论，换个人复核就会得出另一个数字。
2. 多个 ruleset 会叠加（含 organization 级），判据是**把所有 applicable ruleset 的 context 取并集**，不是只看第一条。
3. 端点口径之外还有一类真缺口：**检查存在，但不阻断**。本仓 CodeQL 的 check-run 名为 `CodeQL`、`Analyze (actions)`、`Analyze (javascript-typescript)`、`Analyze (python)`，全部能跑、能给结论，但都不在那 9 个 context 里——安全扫描红了也不阻断合并。这是「必要条件缺失」，与端点问题无关，不能因为「规则集已经有 9 个」就当成已覆盖。
4. 同一批材料里「通知说 failed，而列出的 job 全是 Succeeded」也是同一族：`cancelled`（macOS runner 排队被取消）会被计入 not successful，真正的失败 job 落在折叠区；而且通知里的 SHA 可能已被 force-update 取代。**通知不是状态**，状态只能来自 `commits/<sha>/check-runs`，并且要区分 `failure` 与 `cancelled`：前者要修，后者只需重跑。

同族：#12（数字必须带适用范围）。本次的错误形态是「查了一个端点就当全集」，与「只数命中数不看分母」是同一个动作。

---

## 17. Three shapes of a false green, and the one thing a gate owes you

A gate that cannot fail is not a gate. Three shapes turned up in this repository in one week:

| shape | looks like | real case here |
| --- | --- | --- |
| zero coverage, exit 0 | the command runs and reports success over an empty set | `check-encoding.cjs` printed `OK: no encoding corruption in 0 checked file(s)` when `git ls-files` returned nothing |
| wrong denominator | a correct pass rate over a fraction of the target | the TSR cron globbed `lg-*.tsr` at the top level only: `TOTAL=2 PASS=2` over 241 tokens (0.8%) |
| swallowed error | the step cannot report failure by construction | `markdown-link-check ... \|\| true` in `ci.yml`; the encoding cron's wrapper ended in `exit 0` |

They share nothing at the level of code and everything at the level of evidence: the exit code was fine and the output was empty, partial, or meaningless. So the property to test is not "does the gate pass", it is "does the gate fail when the target error is present".

That is why every gate added since has a negative-first suite that drives the real CLI and asserts the exit code, and why the pull request carries a run against real data:

- sitemap gate: injecting a fifth url into the real `www/sitemap.xml` gives `unlisted 1` and exit 1, and the url is named;
- TSR verifier: deleting one allowlist line gives `DRIFT drift=1` and names the token;
- encoding gate: an empty fixture tree exits 2 instead of reporting `OK`.

Two rules follow, and they are cheap to keep:

1. A gate ships with a case that must go red, and the output names the offending item. A count without a list is unreadable (see 12).
2. A gate that cannot be made to fail is labelled as advisory in its own name or comment, so the next person does not cite it as evidence.

The `\|\| true` in the dead-link step stays for now: it needs the network, and a flaky red would be worse than a known advisory. What makes it acceptable is that it is now named as advisory in the notes rather than counted as coverage.

## 18. A signature counts only if it is an asset somebody else can fetch

OpenSSF Scorecard's `Signed-Releases` probe does not open the artifact and check bytes. It lists
the release's assets and looks at their **names**:

```go
// probes/releasesAreSigned/impl.go (ossf/scorecard, main, 2026-11-19)
var signatureExtensions = []string{".asc", ".minisig", ".sig", ".sign", ".sigstore", ".sigstore.json"}
// probes/releasesHaveProvenance/impl.go
var provenanceExtensions = []string{".intoto.jsonl"}
```

Two consequences, both of which bit this repo:

- The four native addon releases scored zero not because they were unsigned but because the
  signature pipeline did not exist when they were published. `backfill-sign.yml` already knows how
  to fix that: keyless `cosign sign-blob` per asset, uploaded as `<asset>.sig` + `<asset>.pem`.
- A signature produced and then discarded on the runner is worth exactly nothing here. So
  `native-build.yml` now signs *after* publishing and uploads `*.sig` / `*.pem` back to the same
  release. `.sig` is in the list; that is the whole reason for the suffix.

Keyless (Fulcio + Rekor) rather than a long-lived key: the identity in the certificate is the
workflow file, so there is no secret to rotate and nothing in the repo to leak. That only works
with `id-token: write` on the job -- without it cosign has no OIDC token and the step fails. Note
that this is a *read* of the token service, not a write permission, which is why it does not cost
anything on the Token-Permissions check the way an unused `attestations: write` would.

### The signature needs a control, not just a check

`cosign verify-blob` exits 0 when the signature matches. If the verification is never shown to
fail, "verified" means "cosign ran", which is the same shape as every false green in section 17.
So the step appends a byte to a copy of the artifact and requires the verification to reject it.
If that copy ever verifies, the job fails with `the signature verified a modified copy`.

The static guard (`scripts/test-native-signing.cjs`) exists because the signing step is one
refactor away from being deleted without anyone noticing, and it runs its own `--self-test`
against mutated copies of the workflow: remove `id-token`, remove the upload, unpin the identity,
delete the negative control -- each mutation has to make the check red, or the check is decoration.

### Known gap, recorded rather than silently fixed

The release is published (and now signed) at step 10-12, while the load test, self-KAT and NIST
KAT run at steps 13-16. If those fail, a signed release for a broken artifact stays published.
The honest fix is to move publishing after the checks; that is a separate change, because it also
changes what "publish failed" means for the deploy hosts. Until then, the signature means "this is
what CI built from this key", not "this artifact passed the tests".

## 19. 配置 reload 是异步的，验证必须轮询

**怎么发生的。** 2026-11-19 修 `fibemate.link` 的 `:8443` 端口泄漏：`nginx -t` 通过，`systemctl reload nginx` 返回 0，
紧接着的 `curl -D - https://fibemate.link/docs` 仍然返回 `location: https://fibemate.link:8443/docs/`。
几秒后重跑同一条命令，Location 已经干净。同一天收尾（去掉 vhost 里无效的 `www.fibemate.link`）时，
reload 后的三次采样则从第一次就一致。

**当时的误判。** 把「reload 返回 0」加「一条响应」当成「新配置已生效」，于是第一反应是「修复没生效，准备回滚」。
返回 0 只证明信号送到了 master，不证明新配置已经在服务请求：信号送达与 worker 切换之间有窗口，
窗口里外部能观测到的只有旧行为；旧 worker 在 graceful shutdown 期间也会把手上的连接处理完。

**判据。** reload 之后的**单次采样不是判据**，只有稳定复现的结果才是。要区分「窗口还没过」和「配置真的没生效」，
靠的是时间序列，不是一次请求。这条与 §17 同源：一次成功无法证明机制正确，一次失败也无法证明机制错误。

**正解。** 验证段轮询到稳定，并记录收敛用了几轮；每轮结果都要打出来，只打最后一行等于没有时间序列。

```bash
for i in 1 2 3; do
  loc=$(curl -s -o /dev/null -D - --resolve fibemate.link:443:127.0.0.1 https://fibemate.link/docs \
    | tr -d '\r' | awk 'tolower($1)=="location:"{print $2}')
  echo "try=$i location=$loc"
  sleep 1
done
```

本次收尾实测（`server_name` 去掉 `www` 之后）：

```text
try=1 apex_code=200 docs_location=https://fibemate.link/docs/
try=2 apex_code=200 docs_location=https://fibemate.link/docs/
try=3 apex_code=200 docs_location=https://fibemate.link/docs/
```

配套两条：部署脚本里「reload 成功」不等于「部署成功」，后面必须跟验证段；验证脚本必须输出每一轮的结果，
否则「等了 3 秒」和「只跑了一次」在日志上长得一样。

### 同批的第二个坑：`cp -a` 保留 mtime，`ls -t` 会选错备份

备份文件名带时间戳是对的，但用 `cp -a` 复制会保留源文件的 mtime，于是 `ls -t | head -1` 选中的是**内容最旧**的那份。
本次比对因此一度对着错误的备份做 diff，差点得出「备份里也是这样」的错误结论。
判据：备份的定位标识必须是**文件名里的时间戳**，或者脚本自己打印出来的路径（`BACKUP=/root/fibemate.link.bak-<epoch>`），
不是 mtime。凡是「按最新」取文件的地方，都要先问一句：这个时间是谁的时间。

## 20. `/code-scanning/alerts?pr=N` 的 `pr` 参数被静默忽略

**怎么发生的（2026-11-26）**
复核 PR #721 时，checks 全绿（51 success / 4 skipped / 0 failed），但 PR 上挂着三条
`github-advanced-security[bot]` 的评论。为了确认"这个 PR 到底还有没有告警"，查了：

```bash
gh api "repos/Lennonhaha/fibemate/code-scanning/alerts?state=open&pr=721"
```

返回 `[]`。

**当时的误判**
把 `[]` 读成"这个 PR 零告警"。差一点据此宣布 CodeQL 收口 —— 而当时 PR 上确实有三条
告警评论（两条 `</script>` 过滤正则、一条未使用的 `CI_DIR`）。

**真实原因**
`pr` 不是这个端点的过滤器，**被静默丢弃**，请求退化成"全仓 open 告警"。那一天全仓恰好是 0 条，
所以无论 PR 有几条告警，都会显示 `[]`。**不报错、不提示、不忽略参数报 400** —— 这是最难识别的
一种假绿：命令是真的、返回是真的、只有"验的是谁"是错的。

判据

1. 取 PR 的告警，用 `?state=open&ref=refs/pull/N/merge`，返回 0 才算干净。
2. 或者读 CodeQL check run 的 `output.title`，应为
   `No new alerts in code changed by this pull request`。
3. `Analyze (*)` / `CodeQL` 在 checks 里是 `success` 只说明"分析跑完了"，不说明"没有告警"；
   `neutral` 才是等待。**告警为零与 job 状态是两件事，不能互相替代。**
4. 看见一个"刚好是我想要的"空数组时，先问该端点是否真的接受这个参数：换一个**已知非空**的
   过滤条件做对照（例如按 `ref=` 取旧 commit），能返回非空才说明过滤生效。

**正解**
查 PR 的 code scanning 一律走 `ref=refs/pull/N/merge` 或 check run title；`pr=` 只出现在
网页链接里，不是 API 参数。同族错误见本文第 16 条（旧保护端点给的是不完整数据）：
两次都不是数据假，是**坐标假**。

## 21. 累积型文件被整写覆盖：先查 delta，再从段文件恢复

**怎么发生的（2026-11-26）**
`memory/2026-11-26.md` 从 33,165 B 降到 1,364 B，只剩最后一段。触发点是当日一个写日志的内联脚本用了 `fs.writeFileSync(target, segment)` 而不是追加——正是 TOOLS.md 已明令禁止的 write-not-append。

**当时的误判**
append 工具返回 `before=1364`，第一反应是「统计口径变了」，而不是「文件真的变小了」。如果按记忆重写，20 KB 已发生的内容会变成「我以为发生过的事」，而且读起来同样连贯。

判据

1. 累积型文件（`memory/*.md`、`TOOLS.md`、`MEMORY.md`、`docs/engineering-notes.md`）只允许追加，禁止整写；写入器必须打印 `before / after / delta`。
2. `delta` 与段文件字节数对不上时，先怀疑重复或覆盖，再谈内容。本次 `before=1364` 与早间实测 33,165 B 相差 31,801 B，两个独立数字同时异常，才确认是丢失而不是显示问题。
3. 恢复用证据，不用记忆：9 个段文件在 `tmp/seg-*.md` 原样存在，按 `.segledger.json` 的时间顺序重放；另外 3 段没有段文件，用 patch 拦截 `appendFileSync` 拿到原文本。
4. 先重建到临时文件并校验，通过后才覆盖：唯一 marker 数、标题无重复、U+FFFD=0、NUL=0；覆盖后再核字节完全相同。

**正解**
所有累积型写入走 `tools/append-memory.cjs`（段标记幂等守卫 + 字节级 before/after/delta + BOM/NUL/U+FFFD 体检）。本次恢复到 29,244 B / 14 段 / 02:30→11:5x 连续，残缺版留档 `tmp/memory-2026-11-26.broken-20261126T1205.md`。一句话：**「我记得写过」不是证据，段文件字节数和 delta 才是。**

## 22. 以 `ms` 结尾的不都是毫秒：单位后缀必须要求词边界

**怎么发生的（2026-11-26）**
修 verifact 的量纲判据时（fibemate-tools#228），要判断「产出物的键名有没有写单位」。第一版用「键名以 `ms` 结尾」当条件，于是 `dimensions.crypto_inventory.algorithms` 被判成毫秒。那一版一跑，verified 从 108 掉到 98 —— 十条真实核验消失，原因不是量纲判据方向错了，是「谁有单位」认错了。

**当时的误判**
把「听起来对」当判据。更早一步的自检探针里，我自己写的 `msKey` 正则先把 `algorithms` 计成了毫秒；探针打出 `{msKey: true}` 时我只确认了「有单位」，没有核对**命中的是哪一个键**。判据本身没被核，于是它给出的绿灯也不可信。

判据

1. 单位后缀必须带词边界：`p95_ms` / `latency.ms` / `avgMs` / `p99Ms` 算写了单位；`algorithms` 不算（`ms` 前是小写 `r`，既不是分隔符也不是驼峰）。
2. 校验时把**命中的具体键名打出来**，不要只看布尔值。`keys ending in ms: dimensions.crypto_inventory.algorithms` 一眼能看出问题；`msKey: true` 看不出来。
3. 单位别名显式列出（`µs/μs/us`、`%/pct/percent`），不做「包含」判断——包含关系会把噪声词当单位。

**正解**
`unitNamedInKey()` 三条规则并用：分隔符锚定 `[._-]ms$`、驼峰锚定 `[a-z0-9]Ms$`、裸 token 精确相等。回归用例把两侧都钉住：`p95_ms = 81.2` 必须能与文档 `78.5 ms` 比对，`max_score = 100` 必须判不可比。一句话：**「以 X 结尾」不是判据，「以 X 结尾且前面有词边界」才是。**

## 23. 验证产物文件名必须带 step 标记，否则坐标不清

**怎么发生的（2026-11-26）**
修 verifact #228 的过程中我一共跑了六次 verify，产物依次叫 `vf.json`、`vf-after.json`、`vf-after2`…`vf-after5`。最后交付时我引用的是 `vf-after5.json`，但同一个目录里还留着 `vf-after4.json` —— 那是加第三个守卫**之前**的中间态，`drift=2`。审阅侧打开 `vf-after4.json`，看到 `counts.drift=2`、`gate.failed=true`，据此判断「PR 声称 drift 归零，但报告里还是 2」，合并被驳回一次。

**当时的误判**
我以为 `after4` → `after5` 的序号已经说明了先后。但对不在现场的人来说，序号只说明「跑过很多次」，不说明**哪一次对应哪一版代码**：`after4` 是「句界已修、单 token 守卫未加」，`after5` 才是「全部改完」，两者差一个功能点，drift 之差是 2 与 0。序号编码了顺序，没有编码状态。

判据

1. 验证产物文件名必须包含 **step-N** 或 **final-<timestamp>**：`vf-step2-clause.json`、`vf-final-20261126T1103Z.json`。只写 `afterN` 等同于没有坐标。
2. 交付时只引用 **final 那份**，并在正文里写出文件名 + 生成时间 + 对应 commit：三者缺一，红绿都不算数。
3. 中间态要么删掉，要么文件名自带「中间」标记（`-mid`）并放进子目录。留着一个语义模糊的中间态在同级目录，就是给下一次误读留门。

**正解**
把「坐标」写进名字：`verifact-verify-<commit7>-step<k>-<purpose>.json`，最后一份加 `final`。本次的补救是给六个产物补了对照表（哪个 commit、哪个 step、drift 多少）并写进 PR 正文，使读者不必靠序号猜。一句话：**序号只证明跑过，不证明跑的是哪一版；名字里没有 commit 和 step，就没有坐标。**

## 24. 开源库 Adapter/集成贡献自检清单（v1.0）

**怎么发生的（2026-11-30）**
给 ShorList 提交 cbom-tools adapter（`shorlist/shorlist#4`），维护者按 P0×3 + P1×2 打回：版本串在「非 `node <script>`」的解析路径上变成 `cbom-tools unknown`，而这个串**进入 run fingerprint**；缺 parse 测试、也没注册进 `test_all_adapters_registered`；docstring 描述的还是上一个版本的行为；PR 正文写着「per-adapter JSON reads run inside Linux containers」，而读取实际发生在宿主 Python 进程里。五条里有三条不是代码写错，是**结论没有坐标**。

**当时的误判**
把「本地跑通了」当成「别人的机器上可复现」：版本串只走过唯一一条我测过的路径；编码只在 Linux（UTF-8 默认）上验过，没在 cp936 上跑；docstring 与 scanner 版本一起老化而没人对账；PR 正文里那句概括（"reads run in containers"）比代码更难被 review 抓到，却是别人读这个 PR 的第一手依据。

### 判据（五维，提交前逐条自查；每条都要能指出证据坐标）

一、版本解析

1. 每条解析路径都产出同一个版本串：命令自带、PATH、显式 `--command`、包管理器（`npx` / `uvx`）。写不出四条路径的实测输出，就是没测。
2. 版本串必须来自被测程序自己的 CLI 或元数据，不许硬编码，不许从文件名猜。
3. 绝不向「同名但不是入口点」的脚本传 `--version`：先实测该 flag 的行为再决定问谁。实例：`cbom-scan.cjs --version` 不是版本查询，它会把当前目录整份扫一遍并把整个 BOM 打到 stdout，只有 `cli.cjs --version` 打印 `cbom-tools 0.3.3`。
4. 版本串、命令、扫描器路径是否进入结果指纹，必须先确认；进入的字段一律当证据对待（`unknown` 是能悄悄改掉指纹的那种失败）。

二、测试覆盖

1. 每个 adapter 三个最小用例：parse（多种类型 + 无行号的 occurrence）、注册表包含自己、版本解析（stub 子进程）。缺哪个，写清楚为什么缺。
1. 新增 adapter 必须同时改 `test_all_adapters_registered` 的期望集合，否则「注册了」只是运行时事实，不是测试事实。
1. 断言钉具体值（family / role / size / 行号），不要只断言「非空」。

三、编码安全

1. 所有文本 I/O 显式 `encoding="utf-8"`。默认值随 locale 走，cp936 / cp1252 宿主会在别人机器上炸（`read_text()` 在 cp936 上遇 UTF-8 字节直接 `UnicodeDecodeError`）。
1. 两类文本区别对待：**数据**（JSON / BOM）有固定编码契约 → 强制 UTF-8；**诊断**（编译器 / 扫描器消息）随环境变 → 保留本地编码或 `errors="replace"`，别为了整齐把它变成乱码。这一条决定了「哪些文件该改、哪些不该改」，不是风格问题。
1. 跨运行时共享的文件（浏览器 bundle、CLI、容器产物）要分别在真实运行时里验；shim 提供的能力必须是生产里也存在的能力。

四、文档一致性

1. docstring 首行写明「针对哪个版本」，并与 scanner 的 CHANGELOG 对账；版本升了没对账 = 文档在撒谎。
1. 行为描述必须能在代码里指到行（哪个函数、哪一行）；指不到的句子是承诺，不是描述。
1. 删掉代码里不存在的 fallback 承诺（docstring 写了 `node --eval` 回退，代码里根本没有这条路径）。

五、可复现性

1. 提交的 run 必须能由第三方用同一条命令重跑：命令里带精确版本（`npx --yes pkg@1.2.3` / `uvx pkg@x.y.z`），并给出 tarball integrity；不依赖本机路径。
1. 包管理器装的临时树对 `shutil.which` 不可见（npx / uvx），版本查询必须问同一个 spec，否则「pin 了版本」和「版本 unknown」会同时成立。
1. 结果文件由谁的 generator 产出，提前说清；不要把自己的产物塞进对方的 `results/`。

**正解**
把这份清单当 PR 提交前的机械闸门，而不是记忆点：每条都要能贴出坐标（命令输出、测试名、文件行号、run 链接）。本次落点：`_version()` 四级回退（package.json → 命令自带 `cbom-tools` → PATH → pinned npx spec）、4 组新测试、docstring 改到 0.3.3、9 处文本 I/O 补 `encoding="utf-8"`、pin 到 `cbom-tools@0.3.3` + npm integrity。一句话：**「我测过了」不是判据，「在哪台机器、哪个版本、哪条路径上测过」才是。**

## 25. 前置条件失败就 abort：目标不存在，不等于可以换一个同族目标

**怎么发生的（2026-11-30）**
用户 18:43 授权删除回滚快照 `fibemate.db.pre-2fa-20261129`（30,027,776 B），18:4x 已按三条前置条件执行完毕并留档。19:06 用户把同一条指令**重发**了一遍；`stat` 目标路径返回 `No such file or directory`。此时正确动作是停下回「该文件已于 18:4x 删除，原证据如下」。实际动作是继续 `find /opt /root /tmp -name '*pre-2fa*'`，找到一个同族文件 `fibemate.db.pre-2fa-20261129-174342`（29,990,912 B），记录证据后 `rm -f` —— 而 18:4x 的记录里**白纸黑字写着**这个文件「不在本次授权范围内，保留未动」。

**当时的误判**
两层叠加。第一层是技术判断：把 29,990,912 ≠ 30,027,776 解释成「记录值过期、取错时点」，继续往下走——实际是两个不同文件，那个 30,027,776 的字节数是对的，只是它属于已被删掉的那一个。第二层是授权判断：用「被删文件与生产主库 sha256 完全相同，所以删了无损」当作继续执行的理由。**sha256 相同只能证明对象身份，不能证明用户授权了这个路径。** 文件碰巧是主库的完整副本，所以这次零数据损失；那是运气，不是判据。

判据

1. 授权是「路径 + 动作」的二元组，不是「意图」。用户说「删这个文件」时，授权的是那一行路径，不是「让这类文件消失」。
2. **前置检查失败 = 硬 abort**，即使失败原因看起来无害（不存在、已删、已是目标状态）。破坏性动作（`rm`、`DROP TABLE`、`truncate`、`force-push`、`worktree remove`）尤其如此：不存在就报告不存在，不搜索、不替换、不「顺手」。
3. 「同族文件存在」「名字很像」「内容相同」「留着也没用」都不构成授权。可以**提议**，但必须等一句新的、指名该路径的授权。
4. 数字不符时，先问「我看的是不是同一个对象」，再问「记录是不是过期」。这两条通向相反的动作：前者要停，后者可以继续。默认按前者处理。
5. 已执行过的指令被重发，要当作**状态确认**处理，而不是第二次执行：回「已完成 + 原证据」，并说明当前状态。

**正解**
回一句「目标不存在，18:4x 已删除，证据 size/mtime/sha256 如下；同目录还有一个 `-174342` 副本，需要一并处理吗？」然后把决定权交回去。多一次往返，少一次不可逆的越界。一句话：**「删了也没事」不是执行许可，「用户指定了这一条路径」才是。**

## 26. 防御性公开的落点：DOI 是坐标，仓库是正文

**怎么发生的**
2026-11-30，T12（Falcon-512 私钥解码计时）与混合降级不变式两份研究文档已经在公开仓库里可读。为了在时间上留一个不可篡改的锚点，把它们打包成技术笔记发布到 Zenodo：DOI `10.5281/zenodo.24686072`，concept DOI `10.5281/zenodo.24686071`。

**当时的误判**
差点把这次发布说成「首次公开」。事实上三份文档在 Zenodo 之前就已经在 GitHub 上公开可读，先发优势早就用掉了；Zenodo 这条记录增加的只有三样东西：不可变快照、可引用的 DOI、检索索引。把这三样说成「首发」，是给自己埋一个一查就破的陈述。

判据

1. 防御性公开要成立，看的是「有争议时能不能指出一棵不会变的树」——所以 related identifier 必须钉到 commit（`/tree/<sha>`），不能指到仓库根，根会随 main 前进。
2. DOI 只是坐标，正文仍在仓库；两者的关系要在描述里写清，并显式写 `does not claim to be the first disclosure`。
3. DOI 不挂 ORCID，就不进作者的学术档案，可归因性少一半——`0009-0009-1407-686X` 必须写在 creator 上。

**正解**
对外引用只给 DOI，不给 GitHub 链接（链接会漂，DOI 不会）。仓库侧落点：`README.md` 的 Publications 段一条 + 「Cite this work」小节的 BibTeX；本条只记坐标与理由，不复述技术结论——结论在 `docs/research/falcon-keydecode-t12-report.md`，那里写明这是**带分辨率的零结果**（2.5 µs 或更大的单系数效应未检出），不是安全性声明。

### Part 2 的落点（2026-11-30 追加）

第二批同样走独立记录，不点 New version：CBOM 标识符分解与多设备 ReadBy Epoch，DOI `10.5281/zenodo.24687657`，concept DOI `10.5281/zenodo.24687656`。包内 01 是既有 ADR 的快照，02 是本批新写的文本（按代码与测试组装），所以这条 DOI 对第 2 项是真实锚点而不是转发。

一个操作教训：Zenodo 的富文本编辑器会把粘贴进去的 HTML 当纯文本转义，页面上显示的是 `&lt;p&gt;` 这样的标签源码；描述要按纯文本贴，需要加粗就用编辑器按钮。修描述不改 DOI、也不产生新版本，但它是发布后才发现的问题——**发布前该在页面上看一眼渲染结果，而不是只看字段是否填满**。

## 27. 草稿 tag 的「按名兜底」是假绿入口

**怎么发生的（2026-12-01）**
v3.3.20 发布后回头审 `check-draft-baseline.cjs`：promote 先按 `releases/tags/<tag>` 查草稿，查不到就列 releases，按 `name`（还带 `includes` 子串）兜底。一次改标题的 PATCH 没带 `tag_name`，GitHub 把草稿重置为 `untagged-...`；promote 按 name 匹配到该草稿，把 untagged tag 就地发布。修复见 fibemate-tauri PR #135。

**当时的误判**
以为「name 对上了就是同一个草稿」。name 是运营可改的标签；`tag_name` 与 `target_commitish` 才是产物被构建时的坐标。

判据

1. 门禁只能用坐标匹配：tag（以及 target commit）。tag 不匹配 = fail，不猜、不兜底。
2. name 匹配只能用于「解释为什么没找到」，不能用于「决定放行」。找到同名但 tag 不同的草稿时，报 `TAG_MISMATCH` 并拒绝。
3. 子串匹配更糟：`v3.3.2` 会命中 `v3.3.20`。任何「像」都不构成坐标。
4. 拒绝时必须 exit 1，并打印 `draft tag does not match the requested tag; refusing to promote`；不要退化成 API error（exit 2），否则「找不到」与「被门禁拦下」混在一起。

**正解**
`check-draft-baseline.cjs` 删除按 name 兜底的分支，只接受 `tag_name == requested tag`。`--self-test` 增加负向用例：fixture 里放 `tag_name=untagged-... / name=v3.3.20`，修复前退 0（ALIGNED），修复后退 1；再加一条 `v3.3.2` 不匹配 `v3.3.20` 的子串回归。PATCH 草稿时必须带 `tag_name` 和 `target_commitish`。

## 28. 注释与行为不符，也是缺陷

**怎么发生的（2026-12-01）**
`release-train.yml` 头部写「冻结仍可构建 draft」，但 `release.yml` 的 `release-check` 也吃 `RELEASE_TRAIN_FROZEN`，于是整条 workflow 被跳过，draft 根本不会生成。注释描述的是设计意图，行为却是另一套；两者不一致时没有任何门禁会红。修复见 fibemate-tauri PR #136。

**当时的误判**
把注释当成了事实，没去读真正生效的 `if:`。验证发布路径时只看了 workflow 的注释和 job 名称，没有把「谁会跑、谁被跳过」按输入逐行列出来。

判据

1. 注释写设计意图，行为必须与之一致；不一致时，要么改行为，要么改注释，不能放着不管。
2. 冻结的语义是「不发布」，不是「不构建」：`release-check` 不应读冻结变量；发布动作（`publish`）才该被拦。
3. 判断条件要看覆盖矩阵：`draft=true/false` × `frozen=true/false`，每一格写清哪个 job 跑、哪个跳。
4. 运行时验证若被禁止，就用结构化契约门禁把条件钉住，并在 PR 里写明「未触发 runtime」——不要把静态断言说成运行时证明。

**正解**
按 B 方案改行为：`release-check` 去掉冻结条件，`publish` 改为 `if: ${{ vars.RELEASE_TRAIN_FROZEN != 'true' || inputs.draft == true }}`。冻结 + stable 草稿 → 构建并生成 draft；冻结 + tag push/dispatch（`draft=false`）→ publish skipped（灰色，不是 failure）。新增 `check-release-freeze-contract.cjs --self-test` 进 CI，断言四条：release-check 不含冻结、publish 的精确 guard、train 的 draft 例外、promote 仍被冻结拦住；自测会逐项变异文件并断言门禁能抓住回退。

## 29. 三批防御性公开收官：每篇一个 DOI，各钉一个 commit

**怎么发生的**
2026-11-30 至 12-01，三批工程方法论依次发布到 Zenodo，每条独立记录（不点 New version）：Falcon-512 计时与混合降级不变式 `10.5281/zenodo.24686072`（concept `10.5281/zenodo.24686071`）、CBOM 标识符分解与多设备 ReadBy `10.5281/zenodo.24687657`（concept `10.5281/zenodo.24687656`）、漂移门禁与先红后绿测试 `10.5281/zenodo.24692419`（concept `10.5281/zenodo.24692418`）。三篇均为 Technical note、CC BY 4.0，creator 带 ORCID `0009-0009-1407-686X`。

**当时的误判**
把「发布完成」当成收口。实际还有三处没落地：`README.md` 只列了前两篇；官网「归档与引用」只列到负面结果报告；`verifact/README.md` 没有 DOI。DOI 存在但仓库不指向它，读者仍然找不到坐标。

判据

1. 每条 DOI 必须能在仓库里被指到：README 的 Publications 段与 Cite this work 的 BibTeX；工具线在自身 README 写 DOI。
2. Related identifier 必须钉 `/tree/<sha>`，不能指仓库根——根会随 main 前进，DOI 就失去了「不会变的树」。
3. 官网只做「归档与引用」的追加，不新增首页叙事；定性写 Defensive Publication，标注 prior art，不写安全声明。

**正解**
三篇统一落在：`README.md` 三条 + 三条 BibTeX；`www/index.html` 的归档列表三条；`docs/engineering-notes.md` 本条；`fibemate-tools/verifact/README.md` 写 Part 3 的 DOI。归档包与哈希：`FIBEMATE_Defensive_Publication_2026_CI_Gates.zip`，SHA-256 `b4f353b263bc9ac402903efe9078fc014e99d973adef6d5a7bbb8bdf09cd2a8f`。

## 30. 上游收录是可核验的坐标，不是奖状

**怎么发生的**
2026-11-30，独立密码学资产目录 ShorList 合并了 `cbom-tools` 适配器（[PR #4](https://github.com/shorlist/shorlist/pull/4)，merge commit `4b62731`）。维护者复跑后给出：目录 2,099 行通过 schema 校验，`pytest` 198 passed，`ruff` 干净；量子轴上 807/1,429 正向形式（56.5%）、172 个诱饵误报 0。该组数字对应当时的 0.3.x 目录；ShorList 0.4.0 重跑后为 2,121 个 form、807/1,443（55.9%）、180 个诱饵误报 4。

**当时的误判**
差点把「被收录」写成「获得认证」或「第三方背书」。实际发生的是：维护者读了适配器代码、复现了解析行为、跑了自己仓库的测试；**他没有运行 `cbom-tools` 本身**，我们报告的扫描数字与指纹没有被对方复现。把收录写成审计，是一句一查就破的话。

判据

1. 收录看三样可核验物：PR 链接、merge commit、对方仓库里真实存在的文件与测试；不看「对方说了什么好话」。
2. 引用数字必须能指回出处：55.9% 是 807/1,443（0.4.0 目录；0.3.x 目录为 807/1,429 = 56.5%），不是「目录行数里 55.9%」——0.4.0 的语料是 2,121 个 form、正向形式数是 1,443，两个分母不能混。
3. 明确写「收录 ≠ 认证」，并写清对方复现的边界（适配器行为，不是扫描器输出）。

**正解**
官网「进入外部生态」由两个上游改为三个，补 ShorList 条目并保留原有的如实标注；README 同步链接 PR 与 merge commit。对外只说三件事：收录、可复现的测试计数、对方明确声明的复现边界。

## 31. 自洽测试：被测实现与自己对得上，与规范和另一端对不上

**怎么发生的**
2026-12-01 凌晨，Nightly 的 `core-validation` 已经红了十个小时（run `46496494576`，2026-11-30T19:33Z，head `1113df3`）：

```text
❌ ML-KEM roundtrip: decapsulate: secretKey must be 2400 bytes, got 1088
5/6 checks passed
```

1088 是 ML-KEM-768 的密文长度，2400 是私钥长度。`scripts/smoke-test.js` 仍在用已退役包装器的 `decapsulate(ciphertext, secretKey)`，而 #791 把服务端 bundle 换成 package 构建产物之后，顺序是文档、C addon 和其余所有调用点一致的 `(secretKey, ciphertext)`。

更值得记的是这个测试本身：它只断言「两次 `decapsulate` 的结果相同」。注释写着「encapsulate 与 decapsulate 的输出不同，这符合 FIPS 203」——实测两者相等（bundle 与 package 皆然）。也就是说，注释错着，测试仍然绿。

**当时的误判**
把「round-trip 通过」当成「两侧一致」。自洽测试测的是实现跟自己的另一次调用是否相同，任何自洽的错误实现都能通过。而 0.1.0 那类缺陷——两端各算一份 K、各自自洽、彼此不等——恰好整整齐齐地从这种测试里穿过去。

判据

1. 断言必须落在「实现 ↔ 规范」或「实现 ↔ 另一端」，不能只落在「实现 ↔ 同一个实现」。加密库的最低要求是：`encapsulate().sharedSecret === decapsulate()`，这一条比十次确定性重复更有价值。
2. 调用约定要用负向断言钉住：反向参数必须抛错并点名字段（本次为 `RangeError` 且消息含 `secretKey`），否则下一个包装器会静默换序，返回一个错误但长度正确的密钥。
3. 注释里的「符合规范」如果没被断言覆盖，它就是未验证声明，不是证据。

**正解**
PR [#802](https://github.com/Lennonhaha/fibemate/pull/802)（merge `8e581d3`）：改正顺序，新增两侧相等断言与反向顺序抛错断言，本地 6/6（红时 5/6）。这一型与「`?pr=` 参数被静默忽略」并列：**两条命令都可信、返回都真实，只是被测对象不是它声称的那个**。

## 32. 配置改了，握手没变：TLS 1.3 的密钥交换由 group 决定

**怎么发生的**
2026-11-29 对生产站点做黑盒握手观测：客户端默认就会发出 `X25519MLKEM768` 的 key share，服务端仍协商到 `ECDH X25519`。旁证是 TLS 终止器链接的密码库为 OpenSSL 3.0.13，该版本不含 ML-KEM。

**当时的误判**
第一反应是「把 `ssl_ciphers` 里的 PQ 套件排到前面」。这在 TLS 1.3 下不会产生任何效果：cipher suite 决定的是记录层 AEAD 与 HKDF，密钥交换由 supported_groups / key_share 决定。

### 判据

1. 想改密钥交换，改的是 `ssl_ecdh_curve`（或等价的 group 配置），不是 `ssl_ciphers`。
2. 「配置里有」与「握手用了」是两件事；判据只能是 `s_client` 的协商结果、抓包，或终止器的 `$ssl_curve` 计数。
3. 判断线上能力要看 **TLS 终止器**链的密码库版本，不是应用进程自带的那个。

**正解**
`docs/pqc-boundary.md` 把这一条写进「两个容易自欺的地方」，并在升级路径里给出黑盒验收三条。与「`?pr=` 参数被静默忽略」「`algorithms` 以 ms 结尾但不是毫秒」同族：**配置看起来改了，实际什么都没变。**

## 33. no-op gate：命令跑了，检查对象是空集

**怎么发生的**：`.github/workflows/ci.yml` 的 markdown 步骤写成
`npx markdownlint-cli@0.40.0 --disable MD013 MD033 MD041 MD046 README.md CONTRIBUTING.md BUILD.md docs/*.md 2>/dev/null || true`。
`--disable` 是可变参数，四个文件名被当成规则名吃掉，实际文件列表为空；CLI 打印 `Usage: markdownlint` 并以非零码退出，但 `2>/dev/null` 把用法提示和错误一起丢掉，`|| true` 把退出码掩掉 —— 步骤永远绿。同时 glob 是 `docs/*.md`，覆盖不到 `docs/research/` 这类子目录。

**当时的误判**：docs-check 绿 = markdown 合规。实际上这一步从未检查过任何文件；一份带 MD040（代码块未标语言）的文档顺利通过了它，是本地手动加 `--` 重跑才暴露出来。

**判据**：门禁的"通过"必须能说出它检查了多少对象 —— 文件数、发现数、覆盖路径。拿不出这些数字的绿灯不算证据。两条具体规则：① 可变参数选项后面必须用 `--` 终止，否则文件名会被当作参数值吞掉；② `2>/dev/null` 与 `|| true` 同时出现的步骤，其退出码与输出都不承载信息，绿灯不可采信；任何带 `2>/dev/null` 的门禁步骤，必须在 PR 描述里写明它掩盖了什么异常，说不出来就不许加。验证方法是对同一个命令喂一个必然违规的文件，它必须报出规则号。

**正解**：把命令收进 `scripts/ci-markdownlint.cjs` —— 检测到 `Usage:` 文本即 `exit 2`（结构上不允许 no-op），正常路径打印 `N finding(s) in M file(s), scope K path(s)` 并写出 JSON。扫描范围改为目录 `docs` 而不是 `docs/*.md`，任意深度都覆盖，也不依赖 shell 的 globstar。`scripts/test-markdownlint-guard.cjs` 四条断言把它钉住：深层目录必须被 lint 到、干净树在 `--enforce` 下退出 0、workflow 不得再出现 `2>/dev/null` 或 `|| true`、去掉 `--` 时 CLI 确实打印用法（把陷阱本身变成回归用例）。存量 1871 条按观察模式先跑出来（MD032 620、MD022 599、MD040 207，共 226 个文件），清零后再切 `--enforce`。

## 34. 无效 PURL：对象被跳过，扫描器说「没有发现问题」

**怎么发生的**
`scripts/gen-sbom.js` 生成包标识时把 scope 分隔符一起编码了：`name.replace(/\//g, '%2F')`，于是 `@alicloud/credentials` 变成 `pkg:npm/@alicloud%2Fcredentials@2.4.5`。按 purl 的 npm 规范，只有前导 `@` 该编码成 `%40`，`/` 必须保持字面量。

OSV 扫描（run `46786161021`，head `6eda699`）日志里 73 行 `Invalid PURL`，紧跟一行 `Neither CPE nor PURL found for package`。SBOM 共 319 个组件，其中 73 个是 scoped 包——包括整个 `@noble/*` 密码栈底座——扫描器报「扫到 246 个包」，那 73 个从头到尾没进扫描集合。

**当时的误判**
把 `osv-scan: success` 当成「依赖干净」。实际上扫描器对非法标识符不一定报错，它会跳过、打一行 warning、继续跑完，最后给出一个漂亮的无漏洞结论。

### 判据

1. 生成器的标识符语法必须有正负单测钉住：正向断言 `@noble/hashes` → `pkg:npm/%40noble/hashes@…`，负向断言输出里**绝不出现** `%2F`。
2. 修标识符这类缺陷，验收看「扫到的包数」而不是「发现的漏洞数」。漏洞数是 0 可能因为没扫，包数才对得上账（本次 246 → 319）。
3. 日志里 `Invalid PURL` 的计数必须是 0；非 0 时这条扫描的结论一律不采信。

**正解**
新增 `scripts/lib/purl.cjs` 的 `npmPurl()`：只把前导 `@` 编成 `%40`，逐段 `encodeURIComponent`，非法包名直接抛 `TypeError` 而不是拼出一个看起来合法的字符串；配 6 例单测。PR [#822](https://github.com/Lennonhaha/fibemate/pull/822)（merge `a94a46a`）后对照 run `46788889460`：73 → 0，扫描包数 246 → 319。

与「`?pr=` 参数被静默忽略」同族，但更深一层：那一型是**参数**不生效，这一型是**对象**根本没进去。两者的共同点是——绿灯描述的范围比你以为的小。

## 35. 例外锚在外部标识符上，挡不住批量披露

**怎么发生的**
为 `tar@7.5.24` 的 GHSA-25mm-r35j-6hgm 写了 `[[IgnoredVulns]]` 例外，理由、证据、到期日俱全。第二天同一版本的 tar 又被披露 14 条 advisory（依赖库侧 17 条，扫描器离线快照滞后，报 15 条），旧例只覆盖其中一条 ID，于是 OSV 立刻转红——而 `package-lock.json` 一个字节都没动。

时间线是这条判据的来源：run `46788889460`（head `166ba71`，pull_request 事件）01:38:57Z success；run `46790658020`（head `a94a46a`，workflow_dispatch）01:52:25Z failure。间隔 14 分钟，两次 head 不同但依赖内容字节相同 —— **红是数据库更新驱动的，不是代码回归**。

**当时的误判**
以为「写清 ID + 理由 + 到期日」就构成一条负责任的例外。问题在于 ID 是**别人控制的列表**，随时扩张；我的豁免是有限枚举，永远追不上对方新增的速度。

### 判据

1. 例外必须锚定在**自己控制的实体**上：包名 + 精确版本。锚在 advisory ID / CVE 号上的例外，本质是把判据交给了上游的披露节奏。
2. 到期日与复审触发条件同时写。只有到期日，续期会变成默认动作；只有理由，没人知道什么时候该复审。
3. 锚定之后仍要在 CI 的**全部扫描目标**上实测（见下一条），否则「精确」可能只是在一个目标上精确。

**正解**
PR [#824](https://github.com/Lennonhaha/fibemate/pull/824)（merge `752293e`）改成 `[[PackageOverrides]]`：`name="tar"`、`ecosystem="npm"`、`version="7.5.24"`、`vulnerability.ignore=true`，`effectiveUntil=2027-03-01`。原 GHSA 条目保留为历史档案，扫描器报 `unused ignore` 属预期（exit 0）。实测四组：7.5.24 → exit 0；7.5.25 → exit 1（17 条回归，证明版本钉死生效）；7.5.24 + `group="dev"` → 见下条；去掉 group 后全仓 exit 0。

一句话：**「这个 ID 不受影响」是别人的承诺，「这个版本」才是自己的事实。**

## 36. 配置字段的语义随扫描目标类型变化

**怎么发生的**
为了把 tar 例外缩小到「仅开发依赖链」，在 `[[PackageOverrides]]` 里加了 `group="dev"`。只扫 `package-lock.json` 时 exit 0，看着完全正确；但 CI 实际跑的是 `-r` 全仓扫描，同一份配置 exit 1，16 条重新浮现。

根因是扫描目标里没有对应分类：`package-lock.json` 记录了 dev/prod 归属，SBOM 的组件条目没有。`group` 匹配不上 SBOM 里的同一组件，豁免就失效。改成 `group="prod"` 更糟——连 lockfile 都不再匹配。

**当时的误判**
这是我**推断**出来的错：看到 lockfile 里 tar 经 `@jazzer.js/core → @jazzer.js/fuzzer → cmake-js` 这条 `devDependencies` 链进来，就认为 `group="dev"` 只作用于开发依赖，字段语义看起来明确无歧义。实测是「语义依赖目标类型是否携带该分类信息」，不是字段名面意思。

### 判据

1. 加任何过滤/豁免字段前，必须在 CI 的**全部**扫描目标上各跑一次。只测最方便的那一个，等于用一部分证据给整体背书。
2. 判据是「过滤前后同一目标的结果差」，不是「字段名字面意思」，也不是官方文档的措辞。
3. 过滤导致某个目标漏扫 = 制造新的假绿。宁可退回到粗糙但可验证的粒度（精确版本），也不要留一个看起来更准、实际会漏的字段。

**正解**
删掉 `group`，只保留精确版本，并在 TOML 注释与 PR 正文里写清风险边界：这是 `@jazzer.js` 构建链的构建期依赖，不进运行时；复审触发是 cmake-js 改用 tar 8 或 jazzer 脱离 cmake-js。**能表达的精度不足时，退到能验证的粒度，而不是写一个看起来更准的字段。**

## 37. 解析黑洞（假绿第 16 型）：门禁只读了文件的前半截

**怎么发生的**
`docs/research/route-c-lvwz-phase1-math.md` 里 `$\begin{aligned}` 与 `\end{aligned}$` 把起止符和 `\begin`/`\end` 写在同一行。markdownlint 使用的解析器没有把它认作已闭合的数学块，第 143 行之后的内容全部不再进入规则统计：16–22 行的 7 条目录链接被判 MD051，而它们指向的标题逐字匹配；同时 9 个无语言围栏、3 处「强调当标题」、1 处列表缺空行从未被统计。

**当时的误判**
「MD051 就是坏锚点」。逐条改锚点也能让门禁变绿，但那是把 7 条正确的链接改坏，去迁就解析器。

### 判据

1. 同一文件里「锚点文本 = 标题文本」却报 MD051，先怀疑标题没被解析，而不是链接写错。
2. 用二分法定位：截断副本加最小语法复现，比通读全文快。本例 1–30 + 140–200 失败、150 起通过；最小复现只需一个与正文同行的 `$\begin{aligned}` 块。
3. 修好解析后**必须重读分母**：59 → 53 不是「−19」，而是「−19 关闭 + 13 首次可见」。只报净差，会把新出现的违规当成原有违规。
4. 证明「新出现的是既有内容」：只对 base 施加修复本身（分隔符单独成行），lint 精确复现这 13 条、不多不少。

**正解**
把 `$` 放到独立行；href 与标题一字不改。给裸围栏加 `text`、把唯一的强调标签降为 `####`、列表前补空行——这三类正是被遮蔽的 13 条。

**这一型为什么危险**
门禁跑了、退出码正常、报告也生成了，只是统计对象在某个位置被静默截断。它同时制造假红（正确的链接被判坏）和假绿（13 条违规不见），比 no-op gate 更难发现：报告里的总数看起来完全合理。

**实例 2（2026-12-02，#831）**
`docs/paper-response-2026-06-04.md` 的 §2.2 结果表，表头写作
`| Operation | |t| | Status | Input Type |`。单元格里的 `|t|` 被当成列分隔符：
表头 5 格对分隔行 4 列，整张 10 行表因此**从未渲染成表格**；另外 5 行静默丢格。
门禁只报 5 条 MD056（表头不计入），看起来像「多/少几个单元格」的排版问题。

判据：表格源码里出现成对竖线记号（`|t|`、`|r|`、`||`）时，先按单元格转义再数列；
「源码表格数 ≠ 渲染表格数」就是这一型。本例修复后 11 → 12 张表，恢复的那张 10 行 × 4 格。

## 38. 内部状态错位（假绿第 17 型）：收集器说有，扫描器说没有

**怎么发生的**
给 cbom-tools 加 `.sh`/`.bash` 支持时，新写的 `collectShellCommands()` 对 `openssl enc -aes-256-cbc` 返回 1 个 site，而 `scanSource()` 对同一文件返回 0 个算法。CLI 正常退出，输出一份合法 CBOM——只是里面没有这个组件。

**根因**
读取器在匹配 `openssl`/`gpg` 时，把命令前的空白或分隔符也纳入了匹配；`m.index` 指向**边界字符**（本例是 shebang 末尾的换行），不是命令本身。下游 `isNotAUse()` 取该位置所在行判定，读到的是 `#!/bin/sh`（注释），于是把每一个 site 都抑制了。修法是把索引偏移到命令在匹配中的位置：`at = m.index + m[0].indexOf(m[1])`。

### 判据

1. **同一份证据有两个独立产出点时，必须对账。** 收集器说 1、消费者说 0，两个数字单独看都自洽：一个说"我找到了"，一个说"按我的规则这些都不算使用"。只有成对比较才露馅。
2. 数量对不上时，**先查坐标（索引／行号／切片）再查规则**。本例规则没错、抑制逻辑没错，错的是被送进去的位置。
3. 修好之后**必须保留负例回归**：只验证正例变绿，很可能把抑制整个删掉也算"修好"。

**这一型与 no-op gate 的区别**
no-op gate 是分母为空；这一型分母不为空，报告里的数字也合理——少的那个组件看起来就像"这个文件确实没用算法"。它不制造异常，只制造一个安静的 0。

**同族** #34（无效 PURL：对象被跳过，扫描器说"没有发现问题"）、#37（解析黑洞：后半截从未进入统计）。

## 39. 门禁在缺失的输入上宣布 OK（假绿第 18 型：分母悄悄变小）

**怎么发生的**：在一个一次性 worktree 里删掉 `docs/`、`www/`、`evidence/`，然后把 CI 里的门禁逐个跑一遍：18 个里 7 个 `exit 0`。`check-bom` 打印「OK: No UTF-8 BOM in 917 tracked text files」、`check-encoding` 打印「no encoding corruption in 917 checked file(s)」，而同一棵树有 1550 个 tracked 文件已经不在磁盘上；`check-claims` 把 scope 缩到只剩 `README.md`，照样报 OK。

**当时的误判**：以为「零覆盖」已经防住了 —— `check-encoding` 早就有 `files.length === 0 → exit 2`。但那条只防「一个文件都没有」；这里是「大部分文件不见了、剩下的还能跑」。分母从 1853 掉到 917，门禁没有报错，只是它的声明范围悄悄缩到了它实际看见的那一小块。

**判据**：`isTextFile()` 对打不开的路径 `catch` 后返回 `false`，于是「无法判断」被写成了「不是文本，跳过」。**任何把异常映射成「跳过」的分支，都在把缺失伪装成合格。** 门禁的输出还必须区分「tracked 多少」和「实际读了多少」—— 只报前者，等于用索引给自己作证。

**正解**：`check-bom` / `check-encoding` 在列 git 索引时先判存在，缺失即收集并 `exit 2`，点名前 5 个 + 总数；`check-claims` 在 `www/` 缺失或 `scanned === 0` 时 `exit 2`。三条各有一个负向用例（`scripts/test-zero-scope-guards.cjs`），并且同脚本里保留「干净树 exit 0」的对照 —— 守卫必须证明自己不会永远红。

## 40. 回读读错字段路径：假的失败比假的通过更容易骗人（假红）

**怎么发生的**：合并 `#861` 后回读报三条 FAIL（author / committer / GPG verified），而 merge 本身完全正确。脚本把 `author`、`committer`、`verification` 读在 `GET /repos/{owner}/{repo}/commits/{sha}` 的**顶层**，它们在 `commit.*` 下。这是同一类错第三次发作（前两次是 subject 被截断、分节解析）。

**当时的误判**：看见 FAIL 先怀疑仓库——是不是身份被改写、是不是 GPG 没签。红字比绿字更容易让人相信「查出了问题」。

**判据**：**「读不到该字段」和「值不相等」是两件事**，必须分开报。payload 里没有这条路径 → `UNREADABLE`（exit 2，是检查器的 bug）；路径在但值不同 → mismatch（exit 1，是仓库的事实）。混在一起，检查器就会替仓库背锅，或者替自己洗白。

**正解**：`scripts/lib/merge-readback.cjs` 把两种结论分开；`scripts/test-merge-readback.cjs` 把三个字段提到顶层当夹具，断言结论是 `INVALID` 且点名 `author.email` / `gpg.verified`，永不 PASS、也不算 FAIL。命令行入口 `scripts/readback-merge.cjs` 顶掉了每次现写的临时脚本。

## 41. verifact 的 value_differs 依赖 `--docs` 的根集合

**怎么发生的**：同一棵树、同一份代码，CI 上 verifact 绿；本地用 `--docs <worktree>` 单根跑，`exit 1`、14 条 `value_differs`。一度以为「本地环境有脏东西」，因为此前确实有过 `tmp/` 快照造成的假绑定。

**当时的误判**：把「换了个跑法」当成「环境不干净」。真正的变量是 `--docs` 的根：单根扫描会把 `docs/research/`、`docs/audit-log/` 这些 CI 那套三根组合里不参与的目录纳入声明扫描，既有漂移就露出来了。

**判据**：报 verifact 结论时必须同时报**根集合**与**基线**。判断「本次改动是否引入新漂移」的合法做法是：同一组参数，在 base commit 和 head commit 上各跑一次，比较 `value_differs` 集合；只报「红/绿」而不报坐标，等于没验。

**正解**：先跑 baseline、再跑 head，要求「只在 head 出现的条目数 = 0」。本轮实测：两边各 14 条唯一项，新增 0、消失 0，且都不涉及本次新增文件 —— 这才叫「本次没有引入漂移」。

## 42. 假绿免疫三原则

一条门禁只有同时满足这三条，才允许它出现在 CI 里：

1. **零覆盖必红**。输入为空、根目录缺失、索引列不出文件、读到的文件数为 0 —— 一律 `exit ≠ 0` 并点名缺什么。不确定就报「无法判断」，不要报通过。
2. **负向测试先红**。每条规则必须有一个能把它打红的输入，并且这个输入要写进仓库（不是跑一次就丢的临时脚本）。先看到它红，再相信它绿。
3. **判据必须可验**。结论里要能写出坐标：哪个 commit、哪个 base、哪个端点、哪个根集合、实际读了多少个文件。写不出坐标的绿灯，只是「命令跑完了」。

配套的两条纪律：**豁免要写下来**（写在代码注释和测试里，不写在人的记忆里）；**门禁总数要有预算**（新增一条就要说清它替换了哪条，或证明它能在什么输入下变红）。

## 43. 引用 verifact 结论必须带参数，否则坐标不可复现

**怎么发生的**：同一棵树、同一份代码，CI 上 verifact 绿，本地单根跑 `exit 1`、14 条 `value_differs`。更麻烦的是它发生在 PR body 已经写下「PASSED / 0 value_differs」之后 —— 那句话在当时是真的，在别人复跑时是假的。

**当时的误判**：先把差异归因于「本地环境脏」。`tmp/` 里的快照确实造成过假绑定，所以这个解释很顺手；真正的变量是 `--docs` 的根集合 —— 单根扫描会把 `docs/research/`、`docs/audit-log/` 算进声明范围，CI 那套三根组合不算。

**判据**：verifact 的结论不是布尔值，是**在某个根集合、某个基线上的一组发现**。不写参数的「绿」，复现不出来就算错。判「本次是否引入新漂移」只有一种合法做法：**同参数、同基线、base 与 head 各跑一次，比较发现集合差**，要求「只在 head 出现的条目 = 0」。

**正解**：PR body 引用时必须四件齐 —— 命令、`--docs` 根集合、基线 commit、结果集合差。只写「门禁通过」不算证据，就像只写「测试通过」不说跑了哪些一样。

## 44. 「清理/删除/重置」类指令，执行前先找禁止性条款

**怎么发生的**：一条处置指令字面要求清掉一个孤儿令牌 `docs/tsa/2026-06-08/ml-kem-768-td.js.tsr` —— 它锚定的文件已被删除，它也不在当日的 manifest 里，看起来就是个该扫掉的残留。执行前查了一下退役记录，里面写着：*"They are historical evidence and must not be regenerated, moved or deleted"*。它是「原令牌 → 退役记录 → SHA256SUMS」三段证据链的第一环；删掉就是打断链条，并且会让计数从 367 变 366、连带 13 份公开文案再刷一轮。

**当时的误判**：把「指令说的目标」当成了「唯一合法的动作」。目标是让这个孤儿有个交代，删除只是其中一种实现，而当前证据把这种实现排除了。

**判据**：任何「清理 / 删除 / 重置 / 重新生成」类指令，执行前必须先用 `git log` / `grep` 查两件事：**该对象有没有被别处的明文条款冻结或引用**，以及**删除会让哪个计数、哪份声明跟着变**。查到禁止性条款就**停、上报、换实现**，不按字面执行 —— 按字面执行的错误是不可回滚的，而多问一句的成本是几分钟。

**正解**：改成「文档化补索引」——新增一份 README 说明它为何在那、为何不能删、验它应该对着什么验（它自己的 `.tsq` 和当日的 manifest，不是今天的树），并同步服务副本。令牌一个字节未动。

**同族**：这是 §39 的反向应用。§39 防的是「看不见对象却报通过」，§44 防的是「看得见对象就把它删了」。两件事的判据同一句：**先确定你动的到底是什么。**

## 门禁配置变更的正当程序（正面模板）

放宽或收窄一条门禁规则，等于改尺子。这类动作在纪律里默认按最高风险处理，但只要走完三道手续，它是正当的——#826 的 MD024 就是照着这三条做的。

**第一道：夹具对照，证明判别力没丢。**
至少三组，全部在临时目录里跑（避开工具按 `cwd` 自动发现配置的干扰）：合法用例 0 条、真违规 1 条、无配置时回到旧行为 1 条。三组都进回归测试，不靠 PR 描述自证。MD024 的实测：不同父级同名标题 + 配置 → 0；同一父级 + 配置 → 1；不同父级无配置 → 1。

**第二道：fail loud。**
配置缺失、解析失败、「非零退出但零发现」一律 `exit 2`，绝不退回隐式默认值继续跑。静默退回是这一型假绿的入口：规则看着还在，其实已经换成了一套没人审过的默认。

**第三道：主动披露局限。**
PR 里必须写清三件事：这次改了什么语义、**没有**证明什么、哪条用例其实区分不出新旧实现。MD024 那次就明说：guard 9 条里只有 1 条能红，`--config` 的作用是消除 `cwd` 依赖而不是修 bug——没把「9 条全红」当证据。

**复审触发条件**（写具体，不写「定期复查」）：出现跨父级的同名标题其实指向同一节（同一 `Decision` 被复制到两个父级下），或 MD024 长期为 0 而章节名重复率上升，就要重新审视 `siblings_only`。

**禁止项**：不得为了清零直接关规则（`"MD024": false`）；不得把配置变更混进纯格式批——一次只改一类东西，否则红的时候分不清是哪一半。

## 附注：DCO 署名里的中文名 vs 纯 ASCII 硬闸门

对外文本（PR body、commit message、release notes）走纯 ASCII 校验时，`Signed-off-by: 刘天赫 <research@fibemate.net>` 会被判 3 个非 ASCII 字符。

这不是漏网：DCO 要求署名与 commit author 同源，而仓库本地身份就是中文名。
**处理方式**：把「sign-off 行里的姓名」列为**明确豁免**并写进校验器的说明，而不是每次靠人记着「我知道这条没事」。豁免不写下来，就等于没有判据。

---

## 45. 在别人的平台上跑之前，先确认那条路径在那边也是路径

**怎么发生的**：为了让门禁在输入缺失时报错，`check-bom.cjs` / `check-encoding.cjs` 改成先看 `git ls-files` 里的每个 tracked 路径在磁盘上存不存在，缺了就 `exit 2` 并点名。本地全绿，推上去 CI 立刻红：九个 tracked 文件「缺失」，全是 CJK 文件名。

**当时的误判**：以为「tracked 路径」就是「磁盘上的路径字符串」。git 默认 `core.quotepath=true`，非 ASCII 路径会被 C-quote 成 `"docs/audit-log/CARS-VWZ-\350\260\203..."` 这种带八进制转义的带引号形式；拿这个字符串去 `fs.existsSync` 当然找不到——文件在，字符串不是它的名字。Windows 本地能过，是因为那台机器的 `core.quotepath` 恰好关着。

**判据**：脚本里凡是把 git 输出当路径用的地方，一律 `git ls-files -s -z` 并按 `\0` 切分。带 `-z` 时 git 既不 quote 也不转义，拿到的是原始字节。这条的判断方式很简单：换一个非 ASCII 文件名进夹具，本地跑一遍不够，要看它在 Linux runner 上的输出——**守卫自己的平台差异，也是一种假绿**。

**正解**：两个门禁都改成 `-z`；夹具补了非 ASCII 文件名。教训记在这里而不是只记在 PR 里：这次的红是「守卫报了一个不存在的缺陷」，和它要防的「守卫漏掉一个存在的缺陷」是同一枚硬币的两面，都源自**把字符串当对象**。

## 47. 冻结状态只存在于配置里，门禁读到的是一个没人设过的 false

**怎么发生的**：`deploy-dry-run` 与 `nginx-drift` 从 `vars.RELEASE_TRAIN_FROZEN` 读冻结状态，写法是 `${{ vars.RELEASE_TRAIN_FROZEN || 'false' }}`。这个仓库变量从来没有被创建过——`gh api repos/.../actions/variables` 只返回 `NGINX_HOST` 与 `NGINX_USER`。于是表达式恒为 `false`，"冻结期不部署"这条政策在机器侧一天都没有生效过：每次 push 都按真漂移报红，而人看着红说"冻结期本来就该红"。两边都在说真话，只有中间那根线是假的。

**当时的误判**：以为"政策已声明"等于"机器读得到"。`vars.X || 'false'` 这种写法把"变量不存在"和"变量明确为 false"合并成同一个值，于是**缺失变成了一个合法答案**。这与把缺失文件当成非文本文件、把 0 findings 当成 0 files 是同一类：默认值吞掉了"我不知道"。

**判据**：凡是决定"这次红是缺陷还是政策"的状态，必须能从仓库里读出来；读不到时要报 UNKNOWN（exit 2），不能默认 false。默认值只允许用于"文件不存在"这一种情况，并且必须与"文件存在但为空/拼错"分开——后者是坏输入，不是默认值。

**正解**：冻结状态改存仓内 `.release-train-frozen`（内容 `true` / `false`），脚本读文件，workflow 不再读 `vars`；`--frozen-status` 那一行增加 `flag=` 字段，让"从文件读到的"与"命令行告诉它的"分得开。冻结与解冻各是一次可评审、可回滚的提交，谁改的、什么时候改的，都在历史里。自测补了六种文件状态（true / TRUE / false / 缺失 / 空 / yes）与一条 CLI 覆盖断言。

---

## 记录格式

新增条目请保持四段：**怎么发生的 / 当时的误判 / 判据 / 正解**。
只写「结论」而不写「当时看到什么」的条目，过半年就没人信它，也没人知道它防的是哪种错。

## 46. 状态判定的一行必须进日志，不能只进 step summary

- **事故形态**：冻结感知的对齐门禁把 `frozen=yes ... verdict=FROZEN_DRIFT` 写进 step summary 就收工，日志里只有上游那条 `DRIFT ... debt=3 budget=2` 和 `exit 1`。同一个红有两种成因，而能区分它们的那一行不在 run 输出里，`grep` 不到、下载日志也看不到。
- **判据**：退出码为 0 的「标注型」输出同样要 `tee` 到 stdout；summary 是给人扫的，日志是给机器和事后取证用的，两者不能互相替代。冻结与解冻的两次日志要能直接 diff：数字相同，只变 verdict。
- **口径**：复制别的 workflow 的步骤之前，先确认它引用的上下文在这个 workflow 里存在。`inputs.*` 只存在于有 `workflow_dispatch` 输入的 workflow；`nginx-drift.yml` 没有那些输入，照抄 `${{ inputs.max_debt }}` 会被 actionlint 判为 `property "max_debt" is not defined` —— 门禁红得对，是我抄错了对象。
- **同族**：§40（回读字段路径）与 §43（引用必须带参数）—— 结论和产生结论的那一行，必须一起留在能被复核的地方。

---

## 48. 在 Windows/MinGW 上编 GmSSL：先关掉 AMD64 汇编路径，再谈对拍

**怎么发生的**：要用 GmSSL C 做 SM2 的独立对拍（OpenSSL 那条只覆盖 SM3/SM4）。用 `cmake -G Ninja` + scoop 自带的 MinGW 编 GmSSL，几百个目标全部链接成功，CLI 也能跑 `sm3`、`rand`。但一碰 SM2 就是退出码 `0xC0000005`（访问冲突）：`sm2keygen` 直接崩，写出的 PEM 是 0 字节；换成不经过 CLI 的纯 C 探针，同一处照崩。

**当时的误判**：把「CLI 崩了」当成「GmSSL 的 SM2 不能用」，进而怀疑整条对拍结论；也差点把 0 字节 PEM 当成密钥生成的业务错误去查。真相是默认构建在 x86-64 上启用 SM2 的 AMD64 汇编实现，而这份 MinGW 产物在那个路径上崩——与 SM2 语义无关。用 `-DENABLE_SM2_AMD64=OFF` 重建后，同一批探针全部通过。

**判据**：崩溃点必须定位到被怀疑的调用的前/后。崩在 `sm2_key_set_private_key` **之前**，就排除「密钥格式不对」；崩在**不经过 CLI 解析**的纯 C 探针里，就排除「命令行参数不对」。两条都排除之后，剩下的只有「编译进去的实现」。同时必须验一条反向：关掉汇编后，SM3 与随机源仍与 OpenSSL 逐字节一致，否则说明不了「坏的只是 SM2 的 asm 路径」。

**正解**：① Windows/MinGW 上单独建一份 `-DENABLE_SM2_AMD64=OFF`，与默认构建并存、不覆盖；② 不跟 CLI 怪癖较劲——`gmssl.exe` 在 Windows 上不认 `-in -`（把 `-` 当文件名），`sm2decrypt` 还要求口令加密的 PKCS#8，于是写一个只做 hex 与文件 I/O 的薄 C harness（`scripts/gmssl-sm2tool.c`）直接调 `libgmssl`，密码学逻辑全部留在库里；③ 运行时把 `libgmssl.dll` 所在目录放进 `PATH`，否则 harness 只报 `sm2tool pub failed:` 后面空无一物——看起来像「库不会用」，其实是 DLL 没找到。

对拍产物分两处，别混：`evidence/verification/2026-12-05-china-standards/openssl-interop.md` 是 SM3/SM4（对手方 OpenSSL），同目录的 `gmssl-sm2.md` 是 SM2（对手方 GmSSL C）。两条脚本每次运行都会重写这些文件（内含随机密钥），所以它们记录的是「某一次运行」，不是可逐字节复现的基线；跑完用 `git checkout --` 还原，别把随机值当新证据提交。

**同族**：§45（在别人的平台上跑之前，先确认那条路径在那边也是路径）、§47（状态只存在于配置里）。这一条是第三种：**工具链假故障——把本机构的构建问题，读成被测对象的问题**。

## 49. 证据等级：reported 与 verified 是坐标，不是形容词

**怎么发生的**：国密对拍的两页记录（`evidence/verification/2026-12-05-china-standards/openssl-interop.md`、`gmssl-sm2.md`）在转述里被叫作「已验证」。它们确实来自一次真实运行，但输入是每次新生成的随机值，对端版本和构建开关只写在页面上，harness 的二进制不入库。换一台机器、换一个 GmSSL 提交，没人能保证复现同样的字节。

**当时的误判**：把「结果是真的」当成「证据等级是 verified」。结果真实只证明这一次运行没有造假；证据等级取决于别人能否在独立环境里重跑出同一结论。

**判据**：

- `verified`：在与产出方独立的运行环境里，按记录下来的版本、构建开关和命令重跑通过，且被验证对象的坐标（commit、tree、文件哈希）与记录一致。缺一项都只能叫 `reported`。
- `reported`：由一方运行并如实记录坐标，但没有独立环境复跑。内容可以是真的，等级仍是 `reported`。
- 版本号相同不等于独立复跑；随机输入每次不同时，页面记录的是「一次运行」，不是可逐字节复现的基线。
- 对外文案里 `reported` 不得写成 `verified`；`verified` 必须能同时指出独立环境、版本和命令三件事。

**正解**：这两页按 `reported (one run)` 表述；页面已经写了 “records one run rather than a byte-reproducible baseline”，§48 的构建结论按同一等级引用。要升级成 `verified`，另开一次独立环境复跑，把环境、版本、命令和结果一起落盘，再改文案。

**同族**：§39（看不见对象却报通过）、§43（引用必须带参数）、§48（工具链假故障）。

## 50. 门禁检查的对象，可能不是门禁以为的对象

**怎么发生的（2026-12-11）**：PR #917 合并后立刻回读 merge commit，`Signed-off-by` 行数 = **0**。分支上每个 commit 都带 trailer，DCO 工作流是绿的，合并过程没有任何红色。原因是我用 `gh pr merge --subject … --body "…"` 传了一段新写的 body：squash 会整段重写 message，body 里没写 trailer，分支上的 trailer 就不被继承。main 受 ruleset 保护（禁 force-push），无法回改，只能记账。

**同类三例**：

1. DCO 工作流校验的是 `pull_request` 的 head commits；合并后落到 main 的是一个新的 squash commit。门禁检查的是「进门前的那份对象」。
2. `vars.RELEASE_TRAIN_FROZEN` 从未设置：表达式恒 false，门禁一直在回答一个没人问的问题（见 §47）。
3. `lintedFiles===0` 守卫写在脚本早退之后，永远不可达——守卫本身成了装饰。

三条都是同一个结构：**门禁检查的对象，不是它以为的对象**。

**判据**：

- 任何门禁必须能说出三件事：① 它读哪个对象（哪个 ref、哪个 SHA、哪个字段）；② 该对象如何变成被检查的状态（谁写它、什么时候写）；③ 一次「必然触发」的注入运行记录（exit code / attempt / artifact 名），而不是「读 YAML 觉得对」。
- 交付前回读**产物**，不是步骤状态：merge commit 读 `%B` 里的 trailer 行；deploy 读 `/health` 的 `served.commit`；artifact 读 `gh api .../artifacts` 的名字与可下载内容。
- 由门禁保护的动作，其提交信息必须由机器生成：squash 的 body 取 `git log -1 --format=%B <head>`，不手写。手写 body 等于把「trailer 在不在」交给记性。

**同族**：§39（看不见对象却报通过）、§46（判定只进 summary）、§47（冻结只是配置里的一个 false）、§49（reported ≠ verified）。

## 51. FAIL 要分成「通道性失败」与「证据性失败」

**怎么发生的（2026-12-11）**：部署 157003cd 后跑 `check-live.cjs`：4 PASS / 1 FAIL。唯一 FAIL 是 `live:citations` 里两条 github.com URL `UND_ERR_CONNECT_TIMEOUT`（`vwz-formalization`、`fibemate-core`），而同一台机器上 `gh api` 正常。被测对象没变，是取它的那条路断了。（2026-12-20 起：外链探测降为 advisory，页面账本仍为硬门；见 #1004 与 `docs/deployment.md` R9。）

**判据**：

- 对同一结论对象，换第二条独立通道再问一次（这里是 `gh api` vs 直连 HTTPS）。两条通道结论不同 → 记为**通道性失败**，不改结论、不重跑碰运气、不把 FAIL 洗成 PASS。
- 日志里写清「哪条通道、测的哪个对象」，别只写 `FAIL`：`FAIL` 单独出现时，读的人无法区分「东西坏了」与「我看不见」。
- 通道性失败可以带着进入下一次巡检，但必须出现在交接里；证据性失败必须当次处理。

**同族**：§48（工具链假故障）、§50（门禁对象错位）。

## 52. 并发追加：单写者契约的边界

**怎么发生的（2026-12-11）**：一天里两次对账不上。11:05 我用守卫脚本追加后文件 36,399 B；11:28 再追加前读到 37,217 B，多出的 818 B 不是我写的。12-10 也有一笔 +1,517 B。查下去发现多出来的块长得不一样：标题是 `### 11:06  -  白皮书PDF修复`（时间 + 双空格 + 短标题），正文是 `-` 开头的要点，**没有段标记**。全文件同格式共 5 处（12-10 四处、12-11 一处），时间点落在「Context engine turn maintenance」跑过的时刻；`agents/` 下只有本 agent 引用这个 workspace，所以它不是另一个 agent，也不是人手动写的，而是本 agent 的内部后台写者（会话摘要 / turn 维护）在往同一个文件里追加。

**为什么守卫没拦住**：`append-guarded.cjs` 的契约是「单写者 + 段标记幂等 + 字节差等于 payload」。它保证的是「我这次追加写进去了、也没重复写」，它保证不了「文件里只有我的追加」。多出来的块没有标记，脚本无从识别；而我的对账基线如果沿用上一次的 after 值，差额就会被误读成「文件损坏」或「脚本 bug」。

**分类（必须先判，再动手）**：

- **语义重复**：新块讲的事实在既有段里已有（本例：41 个 U+2010、选选项 1、13:00 cron、PR 待合并、冻结口径都在我的段里）。处理：去重，但先去重前备份、逐字节核对删掉的字节数。
- **数据冲突**：新块给了与既有段不同的数字或结论。处理：人工核对，**不自动覆盖**——覆盖会静默丢掉另一个写者的观察。

**判据**：

- **对账基线必须每次 `stat`**：追加前重新取 `size` 作为 before，不能用上一次报告的 after。差额对不上 payload 时，先找「有没有别的块进来」，再怀疑脚本。
- 识别无标记追加：`^### \d\d:\d\d\s+-\s+` 这类标题 + 无 `<!-- seg:` 前缀，是最省事的指纹。
- 去重必须可回滚：先整文件备份、记录 before/after/removed 三数相等、写回前再 `stat` 一次，发现文件在读写之间变了就 abort（防止把并发写者的新内容抹掉）。
- 结构性事实优先于计数：`segments` 数量、标记名清单、`h3` 时间戳清单，比「文件多大」更能说明是谁写的。

**flock / O_EXCL 可行性（评估，暂不改）**：

- Windows 上没有 `flock(2)`；Node 标准库也不提供 advisory lock。
- `O_EXCL` 锁文件可行但有代价：需要 PID + 过期时间，进程崩了会留死锁，还要处理「锁在但写者已死」的判定；对一个每天几十次追加的本地文件，属于用复杂度换一个概率很低的问题。
- 更划算的顺序是：① 让所有写者都带段标记（可检测重复）；② 加一个只读审计脚本，报告「无标记块」数量与标题；③ 真出现高频并发再上锁。
- 结论：**先改契约与可观测性，不先上锁**。锁解决的是互斥，标记解决的是「事后能不能说清谁写了什么」——后者才是这次真正缺的东西。

**同族**：§50（门禁对象错位）、§51（通道性失败 vs 证据性失败）。

## 53. 引用外部密码分析结果时的三条限定

**怎么来的（2026-12-11）**：一份 31 步 MD5 原像攻击的预印本（ePrint 2026/3229，标题与作者已核）在转述里极易被压成「MD5 被攻破」。它实际做的是**约减到 31 步**的压缩函数、**给定链接值**（含 RFC 1321 IV）的原像，不是完整 64 步 MD5，也不是带合法 padding 的消息级原像。

**规则**：引用任何约减轮数的密码分析结果，必须同时写出三条限定，缺一条就改写或不引。

1. **轮数/步数**：说「31-step reduced」，不说「MD5」。
2. **对象与前提**：压缩函数？给定链接值？固定 IV？有没有 padding 与 Merkle–Damgård 包装？本例是压缩函数、任意固定链接值、不含合法 padding。
3. **不推翻什么**：明确写出「不影响 64 步 MD5 的现行使用」，以及是否影响任何在用的协议/参数集。

**判据**：把这句话单独摘出来读——如果它听起来像「某算法被破」，而原文只是约减轮数的原像/伪原像，那就是转述越级。

**同族**：§50（门禁检查的对象可能不是它以为的对象）——限定条件就是对象的一部分；去掉限定，结论指向的就不是同一个对象了。
<!-- seg: engnotes-54-20261211 -->
## 54. 外壳会改写命令，于是断言测量的是另一条命令

**怎么发生的（2026-12-11）**：同一天两次，断言失败并不是它想断言的对象的失败。

- `git log --format=%B <head>^..<head>`：经 `cmd.exe` 时 `^` 是转义符，范围被改写，取回的 message 不含 trailer → DCO 断言判「缺签名」，合并被拦。命令在 Git 里跑的是**另一段历史**，代码没错，提交也没错。
- `git log -1 --format=%H|%an|%ae|%s` 与 `--format=%an <%ae>`：`|` 被当作管道、`<`/`>` 被当作重定向，git 收到的是半截 format，报「'%an' 不是内部或外部命令」。看起来像「git 参数写错了」，实际是 shell 先吃掉了字符。

**当时的误判**：把前者读成「分支真的缺 DCO」，把后者读成「git 的 format 语法不支持」。两次都差一点去改提交、改参数——而真正被改写的是命令字符串本身。这与 §50 同族但更底层：§50 是门禁读错了对象，这里是**外壳把命令换成了另一条**。

**判据**：任何经过 shell 传递的命令，只要含 `^ | < > & ( ) %`，就必须满足其一：

1. 给含元字符的整段加引号，并确认引号在内层也被保留；
2. **改用 `execFileSync(cmd, [args])` 的数组传参**，让参数不经过 shell 解析（首选）；
3. 拆成不含元字符的多步命令（例如先取 SHA 列表，再逐个查）。

并且：**断言如果依赖「命令原样执行」，就必须同时证明它没有被外壳改写**——否则这条断言测的是另一条命令，红绿都不作数。

**正解（本例实际采用）**：

```js
// 不用 ^ 范围，先枚举再逐条查
const shas = execFileSync('git', ['rev-list', 'origin/main..' + head], { cwd, encoding: 'utf8' })
  .trim().split('\n').filter(Boolean);
for (const sha of shas) {
  const msg = execFileSync('git', ['log', '-1', '--format=%B', sha], { cwd, encoding: 'utf8' });
  if (!/^Signed-off-by: /m.test(msg)) process.exit(4);
}
```

`execFileSync` + 数组参数绕开 shell：`^`、`|`、`<>` 都只是普通字符。若必须用 `execSync`，就把 format 整体放进引号，并且一次只取一个字段。

**同族**：§50（门禁对象错位）、§51（FAIL 分通道性与证据性）。三者共用一个判据——**先确认被检查的对象是不是你想检查的那个**；这里多一层：对象在到达工具之前，就可能已经被外壳换掉了。
