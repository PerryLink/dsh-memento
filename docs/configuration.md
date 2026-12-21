# dsh-memento 完整配置指南

所有可调项均为 Schemastery `Config` 字段，可在 `cordis.patch.yml` 中覆盖；非法值在加载期响亮失败。除 `enabled` 外全部声明 `.volatile()`，可在 DSH 设置页（namespace `memento`）实时编辑。

## 0.5 基线配置键（26 项）

| 键 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 总开关；`false` 移除服务、工具、快照、命令、面板与 answerer |
| `panel.enabled` | `true` | 显示 Web 面板悬浮入口按钮 |
| `dbPath` | `''` → `$DSH_HOME/dsh-memento/memory.db` | 绝对路径或相对 `$DSH_HOME`（Windows 回退 `~/.dsh`） |
| `budgets.user.userGlobal` | `2000` | `user` 轨 `user-global` 层的硬字符预算 |
| `budgets.user.workspace` | `2000` | `user` 轨 `workspace` 层的硬字符预算 |
| `budgets.agent.userGlobal` | `4000` | `agent` 轨 `user-global` 层的硬字符预算 |
| `budgets.agent.workspace` | `4000` | `agent` 轨 `workspace` 层的硬字符预算 |
| `writePolicy` | `'ask'` | 默认写策略：`ask` / `auto` / `off`（模型不可见） |
| `writePolicies` | `{}` | 按轨/作用域或来源覆盖（如 `source:<name>: auto`） |
| `unattendedWrites` | `false` | 无人值守模式：按 `writePolicy` 自决，面向 `ApprovalPolicy=never` |
| `language` | `'en'` | 模型可见文本与命令输出语言：`en` / `zh` |
| `snapshotOrder` | `-50` | 快照系统提示段顺序（在 harness 身份之后、persona 之前） |
| `maxEntriesPerQuery` | `20` | 每次查询默认结果上限（硬上限 `1000`） |
| `commandListLimit` | `50` | 每次 `/memory list` / `query` 渲染的条目数 |
| `commandAuditLimit` | `10` | 每次 `/memory audit` 渲染的审计行数 |
| `recall.historyLimitDefault` | `8` | `memory_recall` 默认扫描的会话数 |
| `recall.snippetCap` | `5` | `memory_recall` 每个会话的片段数 |
| `recall.snippetChars` | `300` | `memory_recall` 片段字符数 |
| `recall.windowDays` | `30` | `memory_recall` 近期窗口天数 |
| `retrieval.vector` | `false` | 语义召回开关；无嵌入 provider 时降级回子串检索 |
| `panelEntriesLimit` | `200` | Web 面板条目分页大小 |
| `panelAuditLimit` | `20` | Web 面板默认审计行数 |
| `auditRetentionDays` | `0` | 审计保留天数（`0` = 永久保留） |
| `proposals.enabled` | `true` | 每次成功压缩后自动捕获一条记忆提案 |
| `proposals.maxChars` | `2000` | 提案字符上限 |
| `proposals.maxPending` | `8` | 待处理提案上限 |

## 0.6.x 新增配置键

- **可见记忆与刷新**：`snapshotDelivery`（`system` 段或 runtime context）、`snapshotRefresh`（`frozen` / `live` / `delta`）、`recall.taskAware`、`taskRecallLimit`、`taskRecallMaxChars`。
- **共享与多 Agent**：`sharedUserGlobals`（`user/user-global` 跨 preset 共享）、`recall.historyScope`、`recall.historyAgents`。
- **检索与存储**：`retrieval.embeddingId`（选择真实 embedding provider，配合可选 `dsh-memento/embedding-openai` companion 使用）、`storageBackend`（默认 SQLite，可选 `'json'` 单 JSON 文件持久化）、`proposals.sources.*`（opt-in 来源 `goal` / `teamTask` / `workflow` / `feedback`）。

## Profile Patch 覆盖示例

```yaml
- insert:
    - id: memento
      name: dsh-memento
      config:
        writePolicy: auto
        retrieval:
          vector: true
        language: zh
```

返回 [README.md](../README.md) · [README-en.md](../README-en.md)
