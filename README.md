# dsh-memento

[![npm version](https://img.shields.io/npm/v/dsh-memento?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-memento)
[![CI status](https://img.shields.io/github/actions/workflow/status/PerryLink/dsh-memento/ci.yml?branch=main&label=CI&style=flat-square&labelColor=2B3245)](https://github.com/PerryLink/dsh-memento/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-3366CC?style=flat-square&labelColor=2B3245)](LICENSE)
[![npm downloads](https://img.shields.io/npm/dm/dsh-memento?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-memento)
[![dshfind downloads](https://dshfind.com/api/badge/PerryLink/dsh-memento?metric=downloads)](https://dshfind.com/plugins/PerryLink/dsh-memento?ref=badge)

**让模型跨会话记住该记的事，同时每一次写入都过审批门、留审计痕。**

面向 DeepSeek Harness 的类型安全 `ctx.memory` 能力接缝与本地 SQLite 提供方（`node:sqlite`、WAL、`0600`，默认 `$DSH_HOME/dsh-memento/memory.db`）：内置 `memory` / `memory_recall` 工具、冻结快照系统提示注入、两轨 × 两层 × 按 `agentPreset` 隔离的硬字符预算，以及默认只读、可选 propose 的 stdio MCP 服务器 `dsh-memento-mcp`。

<!-- automd:compat -->
> 兼容性：DSH `>=0.4.0-rc.1 <0.5.0-0`（已对齐 `0.4.1-alpha.1` PTC 默认模式：只读 `memory_recall` 标注 `isConcurrencySafe`）· Node `^24.22.3 || >=26.13.1` · 协议 `Apache-2.0` · 最近核验 `dsh-v0.4.1-alpha.1`（2026-12-29）
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> npm 累计下载量：**32,702**（2026-08-14 至 2026-12-21，[官方 API 核验](https://api.npmjs.org/downloads/point/2026-08-14:2026-12-21/dsh-memento)；npm 官方口径，含 CI/镜像/爬虫）
<!-- /automd:npm-downloads -->

[简体中文](README.md) · [English](README-en.md)

```sh
dsh plugin --profile web add dsh-memento
```

![dsh-memento 真实截图：DeepSeek Harness Web UI 中 dsh-memento 自挂的 Memory 抽屉，展示四层条目、字符预算条与审计尾部](docs/assets/dsh-memento-hero-real.png)

*真实截图（2026-12-13，DSH `dsh-v0.3.0-rc.1` Web UI，1440×900）：Memory 抽屉展示 5 条由 `/memory` 写入的四层条目、预算条与审计尾部；设置页实拍见 [docs/assets/dsh-memento-settings-real.png](docs/assets/dsh-memento-settings-real.png)。*

*社区插件，与 DeepSeek 官方无关。唯一仓库：<https://github.com/PerryLink/dsh-memento>（[Gitee 镜像](https://gitee.com/perrylink/dsh-memento)）。*


### 装完后第一句试试

> 输入 `/memory budgets` 查看四层记忆字符预算，或调用 `memory_recall` 检索近期会话中的关键架构约定。

## 它是什么

`dsh-memento` 为 DeepSeek Harness 提供**有界、可审计、可移植、需权限**的本地记忆能力接缝：`user` / `agent` 两条轨道 × `user-global` / `workspace` 两个层级 × 按 `agentPreset` 隔离，每轨每层均设硬字符预算。0.6.x 线支持 `snapshotRefresh`（`frozen` / `live` / `delta`）、`recall.taskAware` 任务感知召回、提案总线 `ctx.memory.propose()`、`sharedUserGlobals`、可选 JSON 后端（`storageBackend: 'json'`）与 `shell.overlay` 抽屉面板；0.7.0 起新增零 DSH 依赖的 `BatchImportApprovalWindow`（`lib/batch-import.mjs`）以支持有界单次审批批量导入。设计吸收了 [Claude Code `CLAUDE.md`](https://code.claude.com/docs/en/memory) 的分层透明性、[Codex `AGENTS.md`](https://developers.openai.com/codex/cli/agents-md) 的目录作用域自动注入与 Hermes `memory.md` 的服务内审批门教训。

![dsh-memento 结构图：会话 S1 写入经预算预检与服务内审批门落盘 memory.db，下一次会话首次 assemble 同步注入冻结快照，MCP 入口默认只读](docs/assets/dsh-memento-flow-v5-light.svg)

*结构：会话写入经预算预检与服务内审批门（`writePolicy` `ask`/`auto`/`off`）落盘 `$DSH_HOME/dsh-memento/memory.db`，下一次会话首次 assemble 同步注入冻结快照（`order: -50`）；外部 MCP 入口默认只读。*

## 三步上手

1. **安装**（推荐 npm 渠道，无构建步骤，重启生效）：

   ```sh
   # npm 渠道（推荐）
   dsh plugin --profile web add dsh-memento
   # git 渠道（最新 main；等价于 git+https://github.com/PerryLink/dsh-memento.git）
   dsh plugin --profile web add github:PerryLink/dsh-memento
   ```

2. **最小配置**（默认开箱可用；以下显式指定写策略与字符预算）：

   ```yaml
   - insert:
       - id: memento
         name: dsh-memento
         config:
           writePolicy: ask
           budgets:
             user:
               userGlobal: 2000
               workspace: 2000
             agent:
               userGlobal: 4000
               workspace: 4000
   ```

3. **验证与卸载**：

   ```sh
   # macOS / Linux
   dsh --profile web --dump-config | grep -A3 'id: memento'
   # Windows PowerShell
   dsh --profile web --dump-config | Select-String 'id: memento' -Context 0,3
   # 会话内运行 /memory budgets 与 /memory list
   # 卸载：dsh plugin --profile web remove dsh-memento（保留本地记忆库与会话日志）
   ```

### 运行时开销与权限速览

| 维度 | 说明 |
|---|---|
| 挂载组件 | `memory` 与 `memory_recall` 工具、`/memory` 命令、`shell.overlay` 只读面板、设置页与 `dsh-memento-mcp` stdio 服务器 |
| 声明权限 | `harness:tool`、`filesystem:read`、`filesystem:write`、`network:none`、`subprocess:none`、`credentials:none` |
| 路由与边界 | 3 条面板只读路由（`/api/memento/entries\|audit\|proposals`）均显式 `auth: 'required'`；所有写入强制经服务内审批门 |
| 外联与依赖 | 核心插件零网络、零凭据、零遥测（可选 `dsh-memento/embedding-openai` 仅由外部 companion 显式导入）；基于 `node:sqlite`，零原生编译 |

### 从 DSH Desktop 市场安装

所有 PerryLink 插件均可在 DSH Desktop 内置市场中浏览：**市场 → 来源 → 添加来源 → 粘贴** `https://perrylink-dsh-catalog.perrylink.workers.dev/catalog-source.json` **→ 选中**。安装仍需通过市场的 npm 身份校验与你的确认。

## 核心能力

- **服务内审批门不可绕过**：所有写路径（`add` / `replace` / `remove` / `seed`）均在 `ctx.memory` 服务内部经过审批 waterfall；`writePolicy`（`ask` / `auto` / `off`）对模型不可见，`replace`/`remove`/`consolidate` 审批载荷展示将被改动的全文，被拒写入同样记入审计表。
- **记忆是数据，不是指令**：注入快照显式声明数据边界并为条目附带 `[source:...] [scope:...]` 来源标签；`writePolicy: auto` 默认仅自动放行 `dsh-memento`、`command` 与 `proposal`，模型工具与外部来源回退 `ask`，命中指令注入或密钥形态时自动升级人工审批。
- **硬字符预算与透明错误**：每轨每层严格按字符上限校验，写满返回结构化 `BUDGET_EXCEEDED`、子串歧义返回 `AMBIGUOUS_MATCH`，绝不静默截断或压缩。
- **自适应审计链**：快照逐字进入 `system/message`，写入由 `approval/asked` + `approval/decided` 与插件审计表共同保证；`/memory audit` 明确标注宿主会话事件状态。

### 工具、命令与 MCP 服务器

| 表面 | 类型 | 说明 |
|---|---|---|
| `memory` | 工具 | `add` / `replace` / `remove` / `consolidate` / `query` / `propose`（带 Save/Skip 指引） |
| `memory_recall` | 工具 | 有界记忆检索与近期会话可见文本召回（不含思维链） |
| `/memory` | 命令 | `list` · `query` · `add` · `remove` · `consolidate` · `curate` · `proposals` · `budgets` · `audit` · `export` · `import <path>` · `adapters` |
| `dsh-memento-mcp` | stdio MCP | NDJSON JSON-RPC 2.0，默认只读 `memory_search` / `memory_stats`，设置 `DSH_MEMENTO_MCP_PROPOSE=1` 启用 `memory_propose` |
| Web 面板与设置页 | 客户端 | `shell.overlay` 只读抽屉（浏览/搜索/预算/审计）+ live `.volatile()` 设置页 |

外部 MCP 客户端（如 Claude Desktop / Codex）可通过 `npx -y dsh-memento-mcp` 并设置 `DSH_MEMENTO_DB_PATH`（默认 `$DSH_HOME/dsh-memento/memory.db`）以只读模式检索记忆库。

### `dsh-memory-protocol` v1 与适配器

本插件实现了公开的 [docs/protocol-v1.md](docs/protocol-v1.md)（中文 [docs/protocol-v1.zh.md](docs/protocol-v1.zh.md)）跨插件契约与一致性测试套件，并通过 `ctx.memoryAdapters` 内置 `mem0`、`hermes-memory-md` 与 `claude-code-memory-md` 三个纯数据适配器，接入指南见 [docs/adapters-guide.md](docs/adapters-guide.md)。

### 示例

成功调用（`dsh-memento-mcp` 的 `memory_stats`）：

```json
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"memory_stats","arguments":{}}}
```

```json
{"total":3,"namespaces":[{"track":"agent","scope":"user-global","count":1},{"track":"agent","scope":"workspace","count":1},{"track":"user","scope":"workspace","count":1}]}
```

失败分支（`memory_search` 缺少 `query` 参数）：

```text
{"jsonrpc":"2.0","id":10,"result":{"content":[{"type":"text","text":"invalid arguments: query must be a non-empty string"}],"isError":true}}
```

## 配置

所有可调项均为 Schemastery `Config` 字段，非法值在加载期响亮失败；除 `enabled` 外均声明 `.volatile()`，可在 DSH 设置页（namespace 为 `memento`）实时编辑。

最常用键：

| 键 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 总开关；`false` 移除全部服务、工具、快照、命令与面板 |
| `panel.enabled` | `true` | 显示或隐藏 Web 面板悬浮入口按钮 |
| `dbPath` | `''` → `$DSH_HOME/dsh-memento/memory.db` | 本地 SQLite 路径（绝对路径或相对 `$DSH_HOME`） |
| `budgets.user.userGlobal` | `2000` | `user` 轨 `user-global` 层的硬字符预算 |
| `writePolicy` | `'ask'` | 默认写策略：`ask` / `auto` / `off`（模型不可见） |
| `language` | `'en'` | 模型可见文本与命令输出语言：`en` / `zh` |
| `retrieval.vector` | `false` | 语义召回开关；无嵌入 provider 时优雅降级为子串检索 |

完整的 **26 个基线键 + 0.6.0 新增键**（包括 `commandListLimit`、`commandAuditLimit`、`snapshotRefresh`、`storageBackend` 等）及 profile patch 覆盖示例见 [docs/configuration.md](docs/configuration.md)。

## FAQ

### 记忆存在哪里？会跟着会话日志外传吗？

默认落在本地 `$DSH_HOME/dsh-memento/memory.db`（`node:sqlite`，WAL，POSIX `0600`），核心插件零网络、零凭据。仅注入模型的冻结快照文本进入 `system/message` 满足可审计要求，数据库文件本身始终留在本地；卸载不会删除记忆库。

### 宿主不认识 `memory/*` 会话事件类型时审计会断吗？

不会。运行时门保持自适应关闭，避免写入未注册事件导致会话加载失败；写入审计由 `approval/asked` + `approval/decided` 审批对与插件自有 `audit` 表完整承担，`/memory audit` 会显式说明。

### 会和其他插件冲突吗？

不会。工具均带命名空间，提供 `memory`、`memoryAdapters`、`memoryEmbedding`、`memoryRetrieval` 四个非内置服务键，面板挂载公开 `shell.overlay` 槽位，不覆盖全局对象或内置行配置。

### 写满了会悄悄截断吗？性能开销多大？

不会截断，写满直接返回 `BUDGET_EXCEEDED`（含用量与上限）。提供方为单连接本地同步 SQLite，无模型调用；冻结快照每个会话仅渲染一次，对提示词前缀缓存友好。

## 安全边界

- **仅公开接缝**：只消费 `tools`、`systemPrompt` 与官方审批接缝，不改写内核。
- **核心零网络、零凭据**：本地 SQLite 文件权限 `0600`；可选 `dsh-memento/embedding-openai` 仅作为独立 helper 导出，核心插件不导入，只有用户显式安装 companion 并配置 `retrieval.embeddingId` 时才会发起网络请求。
- **失败大声**：库损坏、schema 过新或越界配置在加载/写入期直接抛错。
- **一进程一库**：多进程共享同一 `$DSH_HOME` 时按 SQLite 锁后写覆盖。
- **记忆投毒防护**：数据边界声明 + `[source:...] [scope:...]` 来源标签 + `auto` 来源白名单 + 启发式指令/密钥升级人工审批。

## 权限与数据

- **声明权限**：`harness:tool`、`filesystem:read`、`filesystem:write`、`network:none`、`subprocess:none`、`shell:none`、`python:none`、`credentials:none`。
- **数据存储**：本地 `$DSH_HOME/dsh-memento/memory.db`（或可选 `memory.json`）。
- **遥测**：无。不含统计分析，也不向 PerryLink 发送任何数据，详见 [PRIVACY.md](PRIVACY.md)。

## 已知限制

- **`memory/*` 会话事件待宿主收录**：宿主收录后自适应审计门自动开启，无需改代码。
- **`ask` 策略依赖 answerer**：未挂载 UI/ACP answerer 时写入失败关闭（无人值守场景需显式配置 `unattendedWrites`）。
- **注入检测为尽力而为**：仅用于决定 `auto` 是否升级人工审批，核心边界仍是来源白名单与审批门。
- **无 FTS5 索引**：默认走大小写不敏感 `instr` 子串匹配（对 CJK 友好）。

## 与其他 DSH 插件的互操作性

- **无命名与服务冲突**：仅提供 `memory`、`memoryAdapters`、`memoryEmbedding`、`memoryRetrieval` 四个服务键；工具与面板只读路由均带独立前缀且要求鉴权。
- **审批链礼让**：监听 `approval/request` 严格通过 `next()` 委托，绝不短路其他插件。
- **静态体检**：已对照 DSH `0.4.0-rc.1` 验证，`dsh-plugin-doctor` K10–K13 全部 `pass`。

## 兼容性

| 维度 | 状态 |
|---|---|
| Harness | DeepSeek Harness `>=0.4.0-rc.1 <0.5.0-0`（最近核验 `dsh-v0.4.0-rc.1`，2026-12-24；详见 [docs/compatibility.md](docs/compatibility.md)） |
| Node | `^24.22.3 \|\| >=26.13.1`（内置 `node:sqlite`） |
| 平台 | Windows / macOS / Linux（无原生编译依赖） |
| 模型 | 任意 |

## 开发与生态

```sh
npm install
npm test
npm run lint && npm run test:conformance
npm run typecheck:ci && npm run check:client
npm run check:coverage && npm run check:readmes
npm run verify:self-contained && npm run verify:artifacts
```

Topics：`dsh`、`dsh-plugin`、`deepseek-harness`、`memory`、`agent-memory`、`approval`、`audit`、`sqlite`、`cordis`

- 镜像与分发：[Gitee 镜像](https://gitee.com/perrylink/dsh-memento) · [dshfind 插件页](https://dshfind.com/plugins/PerryLink/dsh-memento) · [DSH Market](https://dsh.market/) · `dsh1024`（[deepseek1024.com](https://deepseek1024.com)）
- 质量与文档：[OpenSSF Scorecard](https://securityscorecards.dev/viewer/?uri=github.com/PerryLink/dsh-memento) · [dsh-plugin-doctor](https://github.com/PerryLink/dsh-plugin-doctor#verified-徽章) · [生态实测知识库](https://perrylink.github.io/dsh-plugin-guide/)

## 家族与致谢

本项目是 [PerryLink](https://github.com/PerryLink) 维护的 DeepSeek Harness 插件家族成员，完整列表见 [docs/family.md](docs/family.md)。感谢 [@alone-tree](https://github.com/alone-tree)、[@zzproc](https://github.com/zzproc)、[@Niuniu-Sir](https://github.com/Niuniu-Sir) 与 [@alex-debap](https://github.com/alex-debap) 对产品设计、设置面板与缺陷修复的贡献。

基于 [Apache License 2.0](LICENSE) 开源。
