<div align="center">

# dsh-memento

**面向 DeepSeek Harness 的有界、分层、带审批门与审计痕的跨会话本地记忆接缝（`ctx.memory` + SQLite/JSON + MCP）**

当前版本 `v0.7.2` · `DSH >=0.3.0-rc.4 <0.5.0-0` · `Node ^24.22.3 || >=26.13.1` · `SQLite / JSON` · `Apache-2.0`

**简体中文** · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

</div>

<p align="center">
  <img src="docs/assets/dsh-memento-shot01-drawer-budgets.png" alt="dsh-memento 四层预算进度条与记忆抽屉同屏实拍" width="100%">
  <br><sub>真实 DSH Web UI 截屏：<code>/memory budgets</code> 输出与右侧 Memory 抽屉四层字符预算进度条同屏</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot02-approval-escalation.png" alt="dsh-memento writePolicy: auto 下防泄密与防注入强制审批拦截" width="100%">
      <br><sub><code>writePolicy: auto</code> 下命中敏感内容仍强制触发审批拦截（敏感值已脱敏为 <code>[REDACTED:secret]</code>）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot03-curate-consolidate.png" alt="dsh-memento /memory curate 诊断与 /memory consolidate 合并释放预算" width="100%">
      <br><sub><code>/memory curate</code> → <code>/memory consolidate</code> → <code>/memory budgets</code> 冗余清理与预算释放闭环</sub>
    </td>
  </tr>
</table>

<!-- automd:compat -->
> 兼容性：DSH `>=0.4.0-rc.1 <0.5.0-0`（已对齐 `0.4.1-alpha.1` PTC 默认模式：只读 `memory_recall` 标注 `isConcurrencySafe`） · Node `^24.22.3 || >=26.13.1` · `Apache-2.0` · 社区插件，与 DeepSeek 官方无关
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> npm 累计下载量：**32,702**（2026-08-14 至 2026-12-21，npm 官方口径）
<!-- /automd:npm-downloads -->

## 痛点与定位

长周期开发任务中，模型每次新开会话都会忘记项目约定与个人偏好；但如果任由模型无节制自动写入记忆，又会迅速导致系统提示词膨胀、脏数据污染与不可追溯的隐蔽篡改。`dsh-memento` 为 DeepSeek Harness 提供有界、分层、带服务内审批门与审计日志的 `ctx.memory` 能力接缝，默认落盘本地 SQLite（`node:sqlite`、WAL、`0600`，`$DSH_HOME/dsh-memento/memory.db`），同时提供可选 JSON 后端与默认只读的 stdio MCP 服务器 `dsh-memento-mcp`。

- **两轨 × 两层 × 硬字符预算**：区分 `user` / `agent` 双轨与 `user-global` / `workspace` 双层，并按 `agentPreset` 隔离；每轨每层均设硬字符上限（超限返回 `BUDGET_EXCEEDED`，歧义更新返回 `AMBIGUOUS_MATCH`），防止提示词失控。
- **服务内审批门与可审计写入**：通过 `writePolicy`（`ask` / `auto` / `off`）统一把关每次落盘；支持 `ctx.memory.propose()` 提案总线与 `0.7.0` 新增的 `BatchImportApprovalWindow` 有界单次审批批量导入。
- **可移植协议与多入口协同**：支持 `snapshotRefresh`（`frozen` / `live` / `delta`）、`recall.taskAware` 任务感知召回、`sharedUserGlobals`、Web `shell.overlay` 抽屉面板，以及 `dsh-memory-protocol` v1 与 `mem0` / `hermes-memory-md` / `claude-code-memory-md` 适配器。

## 架构与数据流

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-memento-flow-v5-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dsh-memento-flow-v5-light.svg">
  <img alt="dsh-memento 写入审批、落盘与冻结快照注入架构图" src="docs/assets/dsh-memento-flow-v5-light.svg" width="100%">
</picture>

1. **受控写入与审批门**：模型调用 `memory` 工具、用户输入 `/memory` 命令或外部触发 `ctx.memory.propose()` 时，先经字符预算预检与服务内审批门（`writePolicy`），通过后写入 `$DSH_HOME/dsh-memento/memory.db`（或 `storageBackend: 'json'`）并记录审计尾部。
2. **快照注入与按需召回**：新会话首次 assemble 时同步注入冻结快照（可选 `live` / `delta` 刷新模式），并发安全的只读工具 `memory_recall` 支持关键词、可选向量检索与 `recall.taskAware` 任务感知召回。
3. **跨客户端只读桥接**：`dsh-memento-mcp` 以 stdio MCP 形式暴露本地记忆库，默认只读，仅在显式设置 `DSH_MEMENTO_MCP_PROPOSE=1` 时允许提交提案；Web 端通过 `shell.overlay` 抽屉直接查看四层条目、预算条与审计记录。

## 3 分钟上手

### 1. 安装插件

```bash
dsh plugin --profile web add dsh-memento
```

### 2. 最小配置（默认开箱可用）

重启对应 profile 即可使用默认设置；如需自定义写策略、存储路径或语言，可在 profile patch 中覆盖：

```yaml
- insert:
    - id: dsh-memento
      name: dsh-memento
      config:
        enabled: true
        writePolicy: ask
        language: zh
        budgets:
          user:
            userGlobal: 2000
```

### 3. 在会话中验证

输入 `/memory budgets` 查看四层字符预算与占用情况，或让模型调用 `memory_recall` 检索近期会话记录的项目约定。

## 配置

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 是否启用 `ctx.memory` 服务、工具与快照注入。 |
| `panel.enabled` | `true` | 是否在 Web UI 挂载 `shell.overlay` Memory 抽屉面板。 |
| `dbPath` | `""` | 自定义存储路径；留空时默认使用 `$DSH_HOME/dsh-memento/memory.db`。 |
| `budgets.user.userGlobal` | `2000` | `user` 轨道 `user-global` 层的硬字符上限；各轨各层均可独立配置。 |
| `writePolicy` | `ask` | 服务内写入审批策略：`ask`（逐次审批）、`auto`（自动落盘）或 `off`（只读禁止写入）。 |
| `language` | `en` | 面板、命令与提示文案语言（如 `en` / `zh`）。 |
| `retrieval.vector` | `false` | 是否启用可选向量检索（需另配嵌入提供方，如 `./embedding-openai`）。 |

## 工具、命令与安全边界

- **模型工具**：`memory`（增删改查、合并与整理，受 `writePolicy` 与硬预算约束）与 `memory_recall`（只读检索，标注 `isConcurrencySafe`，支持 `recall.taskAware`）。
- **斜杠命令**：`/memory` 支持 `list`、`query`、`add`、`remove`、`consolidate`、`curate`、`proposals`、`budgets`、`audit`、`export`、`import <path>` 与 `adapters`。
- **安全与隐私边界**：本地 SQLite 文件默认 `0600` 权限、零默认外网请求；`dsh-memento-mcp` 默认严格只读；所有跨来源批量导入均经 `BatchImportApprovalWindow` 单次有界审批，不绕过字符预算与审计日志。

## 延伸阅读与许可证

- 架构与协议文档：[ARCHITECTURE.md](ARCHITECTURE.md) · [docs/protocol-v1.zh.md](docs/protocol-v1.zh.md) · [docs/adapters-guide.zh.md](docs/adapters-guide.zh.md)
- 细节与变更日志：[docs/DETAIL.zh.md](docs/DETAIL.zh.md) · [CHANGELOG.md](CHANGELOG.md) · [PRIVACY.md](PRIVACY.md)
- 许可证：本项目基于 [Apache License 2.0](LICENSE) 开源。
