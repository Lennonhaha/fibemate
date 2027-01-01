# RELEASE tag 命名空间规范

> 适用范围：`Lennonhaha/fibemate` 主仓及其子包。状态：规范（2027-01-02，Refs #1149）。

## 1. 命名规则

| 对象 | 规范 | 说明 |
|---|---|---|
| 主仓发布 | `vX.Y.Z` | 主仓独占；仅主仓版本发布使用纯 `v<major>.<minor>.<patch>` tag |
| 子包发布 | `<pkg>-vX.Y.Z` | 包名前缀 + `-v` + 语义版本；`<pkg>` 与发布包名一致，例如 `fml-dsa-vX.Y.Z`、`fibemate-pqc-kem-vX.Y.Z` |

- 主仓 `vX.Y.Z` 命名空间由主仓独占：子包不得再使用纯 `vX.Y.Z` 或 `vX.Y.Z-<pkg>` 形式。
- 子包 tag 使用包名前缀，与主仓 `vX.Y.Z` 及 `release.yml` 的 `v[0-9]+.[0-9]+.[0-9]+` 触发过滤隔离，不会触发主仓 Release 工作流。

## 2. 历史 tag 与 Release 保留

以下历史 tag 及其历史 Release 记录保持原样，不重命名、不重新打 tag、不改写 Release 正文：

- 子包历史后缀 tag：`v0.1.0-fml-dsa`、`v0.1.1-fibemate-pqc-kem`、`v0.1.1-fml-dsa`、`v0.1.2-fibemate-pqc-kem`、`v0.1.2-fml-dsa`
- 历史 legacy tag：`pqc-kem-v0.1.0`（采用包名前缀，保留原名，不迁移）

新规范只约束后续新增的子包 tag。任何整理不得删除、重命名既有 tag 或改动历史 Release。

## 3. 与工作流的关系

- 主仓 `.github/workflows/release.yml` 只匹配 `v[0-9]+.[0-9]+.[0-9]+` 并排除 `v*-*`，子包 tag 不触发主仓 Release。
- 本规范仅定义命名约定；不修改现有 tag、Release 或工作流。
