# Qdrant Desktop

简体中文 · [English](README.en.md)

Qdrant Desktop 是面向 Windows 的社区桌面客户端，支持简体中文和英语。连接本地、自建或云端的 Qdrant 后，你可以像浏览表格一样查看 Point、Payload 和向量，运行相似度查询，再用分布图或近邻图探索结果。

**Rust 编写的客户端核心**负责连接 Qdrant、执行数据库请求、导入导出和快照操作。**TypeScript 和 React 编写的界面**提供数据表格、查询编辑器和向量可视化。Tauri 将两者集成为 Windows 桌面应用，界面通过 Tauri 命令调用 Rust。

![工作区详情示例，左侧切换连接和集合，右侧显示集合规模、向量配置和连接状态](docs/images/workspace.png)

## 安装与启动

- **使用安装包**：打开 [GitHub Releases](https://github.com/liu-px/qdrant-desktop/releases)，在版本的 **Assets** 中下载 Windows x64 的 `*-setup.exe` 并运行。
- **从源码启动**：在 Windows x64 上准备 Node.js 26、Rust MSVC 工具链（项目验证版本为 1.100.0）、Visual Studio C++ Build Tools 的「使用 C++ 的桌面开发」工作负载、Windows SDK 和 WebView2 Runtime。[Tauri 环境配置](https://v2.tauri.app/start/prerequisites/)

克隆或下载本仓库，在包含 `package.json` 的目录运行：

```powershell
npm ci
npm run tauri -- dev
```

第二条命令会打开桌面窗口。制作 Windows 安装包用 `npm run tauri -- build`，默认输出在 `src-tauri/target/release/bundle/nsis/`。

## 首次连接，查看一个 Point

1. **准备数据库。** 已有 Qdrant 实例可直接使用。要在本机体验，先启动 Docker，然后运行以下命令。数据保存在命名卷中，两个端口仅绑定本机。

   ```powershell
   docker run -d --name qdrant-desktop-demo -p 127.0.0.1:6333:6333 -p 127.0.0.1:6334:6334 -v qdrant-desktop-data:/qdrant/storage qdrant/qdrant:v1.20.2
   ```

2. **新建连接。** 点击「新建连接」，名称可填 `本地开发`。上面的实例可以直接使用默认 REST 地址 `http://127.0.0.1:6333` 和 gRPC 地址 `http://127.0.0.1:6334`，API Key 留空。远程实例填写部署提供的地址和数据库 API Key。点击「测试连接」，成功后「保存」。
3. **选择集合。** 在左侧「集合」选择要浏览的数据。空数据库可打开「数据管理 → 示例数据 → 合成数据」，保留默认集合名 `desktop_sample`，点击「创建」并确认。完成后点击「打开集合」。
4. **查看数据。** 打开「集合查询 → 数据浏览」。在合成数据中输入 Point ID `1` 并点击「查找」，即可查看它的 Payload。点击向量列可按需读取向量。浏览已有集合时，使用该集合中的 Point ID。

## 功能入口

| 想做什么 | 从哪里进入 |
| --- | --- |
| 看集合规模、向量维度、距离算法、内存和索引 | **工作区详情** |
| 按 ID 或 Payload 查找，查看、编辑 Point | **集合查询 → 数据浏览** |
| 运行向量查询、保存查询模板、按 Point ID 比较两次结果 | **集合查询 → 向量查询** |
| 查看向量分布、探索近邻、评估 Recall@K | **集合查询 → 向量分布 / 近邻图 / 召回率评估** |
| 创建集合、导入示例、查看分片、调试 REST 请求 | **数据管理 / 集群 / API 调试** |
| 导入导出 JSONL、CSV 或 Parquet，跨连接复制集合数据 | **任务** |
| 创建或恢复集合快照，下载或删除已有快照 | **系统 → 快照**，下载入口在「快照列表」 |
| 查看优化任务和实例配额，管理数据库访问令牌 | **系统** |
| 管理云账户、集群、数据库密钥和账单 | **Cloud → Cloud 管理**，使用账户 ID 和 Cloud 管理密钥 |

**连接与权限。** 浏览集合使用数据库 API Key；管理云账户使用 Cloud 管理密钥。客户端将两类密钥分别存入 Windows 凭据管理器。只做查询时，可勾选「只读连接」并使用服务端签发的只读密钥。内置 REST 操作目录以 Qdrant 1.20.2 为基线，可用操作取决于服务端版本、部署方式和密钥权限。

## 本地数据保存在哪里？

打开 **设置 → 客户端数据目录** 可查看当前路径。点击 **更改目录** 并选择文件夹，客户端会迁移已有数据，立即使用新位置。Windows 默认路径是 `%APPDATA%\app.qdrant-desktop.workbench`，可以直接粘贴到文件资源管理器的地址栏。

| 文件 | 内容 |
| --- | --- |
| `connections.json` | 已保存的连接名称、地址、图标和连接选项。首次保存连接后生成。 |
| `preferences.json` | 查询模板、每个连接最近 30 条 API 请求历史、API 工作台文档，以及语言、主题和列宽等界面偏好。 |

首次从旧版升级时，客户端自动导入原先保存在 WebView 中的偏好和模板。目标目录如已有同名数据文件，客户端会提示另选目录。点击 **恢复默认目录** 可将当前数据迁回。记录所选路径的 `data-directory.json` 与协调读写的 `storage.lock` 使用默认目录。

数据库 API Key 和 Cloud 管理密钥由 Windows 凭据管理器保存。换电脑时需要重新输入密钥。集合、Point、向量和 Payload 保存在所连接的 Qdrant 服务端。

## 开发与反馈

前端位于 `src/`，桌面命令和系统凭据接入位于 `src-tauri/`，数据库连接与传输逻辑位于 `crates/qdrant-core/`。提交问题时，请附上客户端和 Qdrant 版本、复现步骤及已脱敏的错误信息。[贡献与测试指南](CONTRIBUTING.md)

项目采用 [Apache License 2.0](LICENSE)。仓库内随附的第三方代码和接口定义保留各自的许可及署名，详见[第三方来源](vendor/README.md)。
