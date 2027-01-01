# ML-KEM-768 跨实现互操作公开报告（2027-01-01）

本目录是 ML-KEM-768 跨实现互操作测试的长期可引用存档，数据与校验值同目录保存，不依赖会过期的 GitHub Actions artifact。

- 结论：`report.json` 的 `verdict` 为 `PASS`，9 条测试腿 `fail=0`。
- 覆盖：NIST ACVP 向量（`packages/pqc-kem/test/vectors/mlkem-keygen.json` 与 `mlkem-encapdecap.json`，共 240 条）；noble 0.8.1 与 liboqs 0.12.0 双向互操作各 10,000 轮；自研 JS 与原生 C 实现坐标。
- 实现：JS `packages/pqc-kem/src/ml-kem-768.js`；C `packages/pqc-kem/native/`。
- 机器可读文件：`report.json`（pin、轮数、每条腿计数）；校验值：`report.sha256`。
- 复现与校验：机器字段见 `report.json`；本地校验运行 `sha256sum -c report.sha256`（在 POSIX 上）或在 Windows 对照 `certutil -hashfile report.json SHA256`。
- 关联：#1140 跟踪 405 条 ACVP 不支持项，与本互操作报告独立。
