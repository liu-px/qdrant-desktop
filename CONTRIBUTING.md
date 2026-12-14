# Contributing to Qdrant Desktop · 贡献指南

[中文项目说明](README.md) · [English overview](README.en.md)

## Report a problem · 反馈问题

在 Issues 中写明客户端、Windows 和 Qdrant 版本、最短复现步骤、预期结果以及实际结果。布局问题请附上窗口尺寸、语言和截图。示例请求使用虚构的地址、密钥和 Payload。

For bug reports, include the client, Windows and Qdrant versions, steps to reproduce, and the expected and actual results. For layout issues, include the window size, language and a screenshot. Replace credentials, private endpoints and customer data with examples.

## Repository layout · 目录

| Path | Contents |
| --- | --- |
| `src/` | React UI, translations, query tools and visualization workers |
| `src-tauri/` | Windows desktop shell, IPC commands, credentials, icons and installer configuration |
| `crates/qdrant-core/` | Rust sessions, Qdrant requests, transfers and snapshots |
| `tests/` | Frontend tests and scripts for disposable Qdrant instances |
| `vendor/` | Pinned graph layout dependency and upstream notices |
| `docs/` | README screenshot and recorded benchmark results |

请随代码提交可重复运行的测试及其样例。一次测试生成的报告、矩阵和截图放在 `tests/artifacts/`，本机调试资料放在 `.local/`。这两个目录都由 Git 忽略。文档引用的截图和基准结果保存在 `docs/`，随仓库发布。

Commit reproducible tests and their fixtures with the code. Put generated reports, matrices and screenshots in `tests/artifacts/` and local debugging files in `.local/`. Git ignores both directories. Screenshots and benchmark results referenced in the documentation belong in `docs/`.

## Local checks · 本地验证

使用 README 中的 Windows 开发环境，在仓库根目录运行以下命令。常规测试使用本地样例；需要独立 Qdrant 实例的测试按条件跳过。

With the Windows prerequisites from the README installed, run these commands at the repository root. The default suite skips tests that require an external Qdrant instance or precomputed matrices.

```powershell
npm ci
npm test
npm run build
cargo test --locked
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

The frontend build checks both languages and runs TypeScript before bundling. The root Cargo workspace covers the core library. The second Cargo manifest covers the desktop application. GitHub Actions uses these checks for pushes and pull requests.

### Live Qdrant test · 真实数据库联调

下面的测试会写入集合、Point 和快照。请使用独立的测试实例。以下端口假设你为测试实例映射了 REST `16333` 和 gRPC `16334`。

This test writes collections, points and snapshots. Use a disposable instance. The example assumes its REST and gRPC ports are mapped to `16333` and `16334` on the host.

```powershell
$env:QDRANT_TEST_REST = "http://127.0.0.1:16333"
$env:QDRANT_TEST_GRPC = "http://127.0.0.1:16334"
cargo test --locked --test qdrant_live -- --ignored
```

To reproduce the recorded Rust benchmark on a disposable instance, set the same two variables and run `cargo run --locked --release --example benchmark -- --disposable-instance 1000000`. The recorded run used one million 8-dimensional vectors and exact scans with HNSW disabled. [Benchmark results](docs/benchmarks/benchmark-results.json)

## Pull requests · 提交改动

使用 UTF-8，保持改动集中。新增接口请在代码中说明用途、入参、响应和错误行为。涉及并发请求时，请说明切换集合、取消操作或迟到的响应如何影响结果。界面改动同时更新中英文，并在 PR 中附上适用的验证步骤或截图。

Use UTF-8 and keep changes focused. Document the purpose, inputs, response and errors of new interfaces. For concurrent requests, explain how cancellation, a collection switch or a late response affects state. Update both languages for UI changes, and include the checks you ran or screenshots of the affected view.
