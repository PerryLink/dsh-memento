<!--
  DRAFT: 新版专业 GitHub README 草案（7 屏结构）
  说明：暂存为 docs/README-vNext-draft.md，不覆盖根目录 README.md，
  以保持 11 语同步门禁 scripts/verify-readmes.mjs 全绿。
  待 3 张新分镜截屏补齐并确认定稿后，再同步更新根目录 README.md 及多语版本。
-->

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-memento-hero-zh-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dsh-memento-hero-zh-light.webp">
  <img alt="dsh-memento — 面向 DeepSeek Harness 的有界本地跨会话记忆" src="docs/assets/dsh-memento-hero-zh-light.webp" width="840">
</picture>

# dsh-memento · 跨会话记忆

**有硬预算、写前审批、可审计、不破坏 KV Cache 的 DeepSeek Harness 本地长期记忆插件**

`v0.7.1` · `Apache-2.0` · `DSH 0.3.0-rc.4 ~ 0.4.x` · `Node >=24.22.3` · `累计下载 32,702+`

</div>

## 信任与预算栏

| 维度 | 工程规格 |
| :--- | :--- |
| 模型工具占用 | 仅注册 **2 个工具**（`memory`、`memory_recall`），不挤占上下文窗口 |
| KV Cache 保护 | 默认 `snapshotRefresh: frozen`，会话首次装配后冻结前缀，避免每轮缓存失效 |
| 本地存储与隔离 | 默认 `node:sqlite`（WAL、`0600`，`$DSH_HOME/dsh-memento/memory.db`），按 `agentPreset` + 双轨双层隔离 |
| 权限边界 | 仅申请 `tools:register` / `system-prompt:write` / `sessions:write`；**零外网、零 Shell、零子进程、零凭证读取** |
| 激活方式 | 支持 `hot-reload`，安装或修改热字段（`budgets`、`writePolicy`、`language` 等）无需重启宿主 |

## 为什么不用临时提示词或裸文件笔记

| 常见问题 | 临时笔记 / 裸 `MEMORY.md` | `dsh-memento` 的工程解法 |
| :--- | :--- | :--- |
| 越用越长，Token 账单失控 | 全量塞进 system prompt，没有硬上限 | 双轨（`user` / `agent`）× 双层（`user-global` / `workspace`）硬字符预算，超限返回 `BUDGET_EXCEEDED` |
| 模型悄悄记住错误指令或密钥 | 自动覆写无拦截，容易被提示词注入污染 | `writePolicy`（`ask`/`auto`/`off`）+ `inspectMemoryText` 静态检测，命中注入或密钥模式强制升级人工审批 |
| 每轮更新记忆击穿前缀缓存 | system prompt 动态漂移，KV Cache 命中率骤降 | 默认 `frozen` 快照注入 + 只读并发安全工具 `memory_recall` 按需召回长尾细节 |
| 记忆来源不可追溯、无法迁移 | 手动复制粘贴，跨工具切换成本高 | 完整审计日志 + `dsh-memory-protocol` v1 导出导入 + `mem0` / `hermes-memory-md` / `claude-code-memory-md` 适配器 |

## 真实界面与可复现演示

### 1. Web 端记忆抽屉与四层预算视图

![dsh-memento Web 端记忆抽屉真实界面](docs/assets/dsh-memento-hero-real.png)

> 待补齐分镜（见 `docs/SCREENSHOT-STORYBOARD.md`）：
> - `shot-01`: 四层预算进度条 + 审批待定提案同屏图（`docs/assets/dsh-memento-shot01-drawer-budgets.png`）
> - `shot-02`: `writePolicy: auto` 命中疑似密钥/注入时强制弹出审批拦截卡（`docs/assets/dsh-memento-shot02-approval-escalation.png`）
> - `shot-03`: `/memory curate` 与 `/memory consolidate` 释放预算前后对比（`docs/assets/dsh-memento-shot03-curate-consolidate.png`）

### 2. CLI 即时核验：四层预算输出

在任意会话中运行 `/memory budgets`，即可直接查看当前 `agentPreset` 下四个分桶的实时字符占用：

```text
> /memory budgets
预算用量：
- user/user-global: 412/2000
- user/workspace: 680/2000
- agent/user-global: 920/4000
- agent/workspace: 1450/4000
```

### 3. 防投毒升级机制（即使开启 `writePolicy: auto`）

当用户为提高效率开启 `writePolicy: auto` 时，普通偏好写入可自动落库；但若待写入文本触发 `lib/inspect.mjs` 中的 `inspectMemoryText` 规则（如包含 `ignore previous instructions` 等指令型注入，或私钥、`AKIA...`、`ghp_...`、`sk-...`、`AIza...`、JWT 等密钥模式），`dsh-memento` 会将该次写入自动降级为 `ask` 审批门，**既不静默放行，也不擅自删改原文**。

## 60 秒快速上手

### 方式一：DSH 官方市场（推荐）

在 DeepSeek Harness 中打开 **Discover（插件市场）**，搜索 `dsh-memento` 或 `跨会话记忆`，点击 **Install** 即可热重载生效。

### 方式二：CLI 安装

```bash
dsh plugin --profile web add dsh-memento
```

### 最小配置（`cordis.patch.yml`）

零配置即可工作；如需显式指定审批策略、快照刷新模式与字符预算：

```yaml
plugins:
  dsh-memento:
    writePolicy: ask          # ask（默认）| auto | off
    snapshotRefresh: frozen   # frozen（默认，保 KV Cache）| live | delta
    language: zh
    budgets:
      user:
        userGlobal: 2000
        workspace: 2000
      agent:
        userGlobal: 4000
        workspace: 4000
```

## 架构与数据流

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-memento-flow-v5-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dsh-memento-flow-v5-light.svg">
  <img alt="dsh-memento 架构与数据流图" src="docs/assets/dsh-memento-flow-v5-light.svg" width="840">
</picture>

- **服务接缝（`ctx.memory`）**：向同宿主内的其他插件暴露类型安全的 `add` / `replace` / `remove` / `query` / `seed` / `budgets` 能力，同时保持单一本地真源。
- **双轨 × 双层隔离**：`user` 轨记录用户显式偏好与约束，`agent` 轨记录代理总结的项目事实；各自再分 `user-global`（跨项目）与 `workspace`（当前工作区），并按 `agentPreset` 隔离，避免不同角色记忆串台。
- **跨工具只读 MCP（`dsh-memento-mcp`）**：独立 stdio MCP 服务，默认只读暴露记忆查询；仅当显式设置环境变量 `DSH_MEMENTO_MCP_PROPOSE=1` 时允许提交待审批提案，绝不绕过主库写审批门。

## 命令与配置速查

### `/memory` 斜杠命令

| 子命令 | 作用 |
| :--- | :--- |
| `/memory list` / `query <词>` | 列出或按关键字检索当前记忆条目 |
| `/memory add <文本>` | 人工添加一条记忆 |
| `/memory remove <唯一子串>` | 删除匹配条目（多条匹配时返回 `AMBIGUOUS_MATCH` 拒绝误删） |
| `/memory consolidate <子串...> => <新文本>` | 合并多条碎片记忆并回收字符预算 |
| `/memory proposals [approve\|dismiss <id>\|capture <文本>]` | 管理待定记忆提案 |
| `/memory budgets` / `curate` / `audit` | 查看四层预算、生成整理计划、查看审计流水 |
| `/memory export` / `import <路径>` / `adapters` | 导出 JSON 或通过适配器单次审批批量导入 |

### 核心配置项

| 配置键 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `writePolicy` | `ask` | 写入策略：`ask`（逐条审批）、`auto`（自动写入，命中风险升级审批）、`off`（只读） |
| `snapshotRefresh` | `frozen` | 快照刷新：`frozen`（保前缀缓存）、`live`（每轮重算）、`delta`（增量追加） |
| `budgets` | `user: 2000/2000`, `agent: 4000/4000` | 四层硬字符预算上限（热更新生效） |
| `storage` | `sqlite` | 本地后端：`sqlite`（默认 `node:sqlite` WAL `0600`）或 `json` |
| `recall.taskAware` | 启用 | 控制 `memory_recall` 是否结合当前任务上下文排序召回 |
| `panel.enabled` | `true` | 是否启用 Web 端 `shell.overlay` 记忆抽屉 |
| `language` | `zh` / `en` | 命令提示与快照渲染语言 |

## 设计取舍、迁移与常见问题

### 关键设计取舍

- **为什么默认 `frozen` 而不是每轮实时注入？** 长对话中每轮改写 system prompt 会直接击穿模型前缀缓存，延迟与成本成倍上升；`frozen` 让本轮新写入通过 `memory_recall` 立即查得到，同时把 system prompt 快照稳定到下次会话装配。
- **为什么用字符硬预算而不是向量无限堆积？** 系统提示词里的核心记忆必须是高信噪比、人工一眼能审完的摘要；硬预算配合 `/memory curate` 与 `consolidate`，把“越积越脏”变成“主动提纯”。

### 从其他记忆工具迁移

内置 `dsh-memory-protocol` v1 与外部适配器（`mem0`、`hermes-memory-md`、`claude-code-memory-md`）。导入走 `BatchImportApprovalWindow` 单次集中审批，并在落库前重新校验四层预算，旧 ID、提案与旧审计行不会污染当前库。

### 常见问题排查

- **写入提示 `BUDGET_EXCEEDED`**：运行 `/memory budgets` 查看具体超限的轨道与层级，用 `/memory curate` 定位冗余条目，再执行 `/memory consolidate` 合并，或在配置中适度调大对应预算。
- **删除提示 `AMBIGUOUS_MATCH`**：子串命中了多条记录，请先用 `/memory query <词>` 查看原文，再提供更具体的唯一子串。
- **开启了 `writePolicy: auto` 仍弹出审批**：说明待写入内容触发了注入或凭据检测规则（如包含 Token、私钥或指令型文本），请在审批框内核对后再决定放行或拒绝。
