# nexus-community.js overwritten-property 订正（2026-12-30）

## 背景

`docs/audit-log/` 下两份 2026-08-14 记录对 `www/js/nexus-community.js` 的
`js/overwritten-property` 告警给出相反结论，需要以代码事实订正。两份原件及冻结清单
（`SHA256SUMS` / `.tsr` / `.tsq`）保持不改，本文件为追加订正。

## 事实核对

- `docs/audit-log/codeql-alerts-zero_2026-08-14.md` 第 3 节将 nexus 的 2 条
  `overwritten-property` 告警判为误报，并称「逐行核查 `sendMessage` 方法无重复属性」。
- `docs/audit-log/link-drop-codescan-classify_2026-08-14.md` 第 2.1 节将同一告警归为
  真 bug。
- 以 `main@8c27db09` 的 `www/js/nexus-community.js` 复核：
  - L200 定义 `async sendMessage(channelId, content, options = {})`，L215-218 包含
    `if (this.isChannelEncrypted(channelId))` 的加密分支。
  - L660 再定义 `async sendMessage(content)`，覆盖 L200 的同名方法。
  - L989 与 L999 的调用点均为 `NexusCommunity.sendMessage(content)`，实际执行 L660，
    L200 及其加密分支不可达。
- 因此 `codeql-alerts-zero_2026-08-14.md` 的「无重复属性」结论与代码不符；
  `js/overwritten-property` 告警对应真实重复定义与死代码。

## 处置

- v3.3.7 打包整份下线 `www/js/nexus-community.js` 与 `www/js/nexus-integration.js`。
- `test/legacy-community-assets.test.js` 的 `LEGACY` 增加 `nexus-integration.js`，
  `TAG_REF` 扩展到 `nexus-integration`。
- 两份 2026-08-14 原件与 `docs/tsa/` 冻结清单不改。

## 结论

`js/overwritten-property` 在 nexus 处的历史告警不是误报；重复方法已随文件下线一并移除。
