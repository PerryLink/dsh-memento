# dsh-memento

为 DeepSeek Harness 提供有界、分层、每次写入都过审批门且可审计的跨会话记忆——这是一个能力接缝，不是又一个记忆仓库。

## 它提供什么

- 一个类型安全的 `ctx.memory` 服务，后端为本地 SQLite（可选单文档 JSON 后端）。
- 一个 `memory` 工具与 `/memory` 命令，用于读取、提交提案或写入条目。
- 会话开始时注入的冻结记忆快照；可选 runtime-context 投递、live 刷新，以及冻结 baseline 的 delta 模式。
- 服务内部的写审批门；审计链保存在插件数据库与 DSH 审批事件中。

## 记忆模型

两条轨道（`user`、`agent`）× 两个作用域（`user-global`、`workspace`）× 按 `agentPreset` 区分。条目受每轨每层硬字符预算约束，写入绝不静默截断。

共享条目（`agentKey: ''`）对所有 preset 可见。设置 `sharedUserGlobals: true` 可把 user/user-global 写入共享层。`recall.historyScope` 与 `recall.historyAgents` 控制历史会话召回是否跨越工作区或 preset。

## 模型看到什么

默认在系统提示段落中注入冻结快照。`snapshotDelivery: "context"` 改用 runtime context；`snapshotRefresh: "live"` 每次重算；`snapshotRefresh: "delta"` 保留冻结 baseline，并由额外 runtime context 列出 baseline 之后的新增、更新、删除。`recall.taskAware` 可选地开启有界 pre-step 建议，只推荐 baseline 之外的条目。

## 审批与审计

每次记忆写入都经过服务内部审批门。`writePolicy: ask | auto | off` 与 `writePolicies` 对模型不可见；`auto` 只信任 `dsh-memento`、`command` 与 `proposal` 来源，模型工具与外部来源默认回退 `ask`，除非显式信任。被拒写入也有审计。`unattendedWrites` 是面向 headless 部署的显式 opt-in。

## 提案

压缩摘要、`memory` 工具的 `propose` 动作、`/memory proposals capture`、其他插件经 `ctx.memory.propose()`，以及可选的 MCP / goal / team / workflow / feedback 来源都可以排队待审批提案。提案不是记忆；批准后仍走正常审批写。提案支持 `tags`、`action`（`add`、`replace`、`remove`）、目标 id 与目标版本。

## 检索

默认路径是大小写不敏感子串检索，多词为全部词项命中并按词频排序。可选向量检索消费 embedding provider；provider 可为异步，条目向量会缓存。用 `retrieval.embeddingId` 选择 provider；companion 插件可用 `dsh-memento/embedding-openai` 注册真实 provider。查询支持 `tags` 过滤；写入支持 `id` + `expectedVersion`。

## MCP

`dsh-memento-mcp` 通过 stdio MCP 提供 `memory_search` 与 `memory_stats`。`memory_propose` 需 `DSH_MEMENTO_MCP_PROPOSE=1` opt-in，且只排队待审批提案。SQLite 与 JSON 后端都支持只读检索；把 `DSH_MEMENTO_DB_PATH` 指向当前存储文件。

## 兼容性

已在 DeepSeek Harness 0.3.0-rc.2 上核验。核心插件不需要网络或凭据；真实 embedding provider 是可选 companion。
