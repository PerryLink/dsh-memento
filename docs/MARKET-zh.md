# 跨会话记忆（dsh-memento）

把 DeepSeek Harness 的长期偏好与项目事实沉淀为**有预算上限、写前审批、可审计、不破 KV Cache**的本地记忆层。

## 信任与资源边界

| 维度 | 当前规格 |
| :--- | :--- |
| 模型工具占用 | 仅注册 2 个工具（`memory`、`memory_recall`） |
| 缓存友好性 | 默认 `frozen` 快照注入，会话内不扰动系统提示前缀缓存 |
| 本地存储 | 默认 Node 内置 `node:sqlite`（WAL、`0600` 权限，路径 `$DSH_HOME/dsh-memento/memory.db`） |
| 权限声明 | 无外网请求、无子进程、无 Shell、无凭证读取；热重载生效 |
| 适用端 | Web 端（内置右侧记忆抽屉）与 CLI 端共用同一本地库 |

![dsh-memento 真实界面预览](docs/assets/dsh-memento-hero-real.png)

## 为什么不只靠内置笔记或临时提示词

- **硬预算防膨胀**：按双轨（`user` / `agent`）× 双层（`user-global` / `workspace`）分桶并按 `agentPreset` 隔离，默认上限为 `user` 每层 2000 字符、`agent` 每层 4000 字符；超出即返回 `BUDGET_EXCEEDED`，逼迫合并整理而不是把系统提示撑爆。
- **写前审批与防投毒升级**：支持 `writePolicy`（`ask` / `auto` / `off`）。即使切到 `auto`，内置静态检查器一旦识别出疑似提示词注入指令或密钥凭据（私钥、`AKIA...`、`ghp_...`、`sk-...`、`AIza...`、JWT），仍会自动升级为人工审批，且不篡改原文。
- **前缀缓存与按需召回分离**：会话首次装配时冻结注入摘要快照，避免每轮改写 system prompt 导致 KV Cache 失效；需要回溯长尾细节时再由并发安全的只读工具 `memory_recall` 按需检索。
- **可审计与可迁移**：每次增删改与合并均写入可重建审计记录，并内置 `dsh-memory-protocol` v1 导出/导入及 `mem0`、`hermes-memory-md`、`claude-code-memory-md` 适配器。

![dsh-memento 数据流与双轨隔离架构](docs/assets/dsh-memento-flow-v5-light.svg)

## 快速安装

### 方式一：DSH 官方市场（推荐）

在 DeepSeek Harness 客户端打开 **Discover（插件市场）**，搜索 `dsh-memento` 或 `跨会话记忆`，点击 **Install** 即可热重载启用，无需重启宿主。

### 方式二：CLI 命令安装

```bash
dsh plugin --profile web add dsh-memento
```

安装后在对话中直接输入 `/memory budgets` 即可确认四层预算与本地数据库已就绪：

```text
预算用量：
- user/user-global: 412/2000
- user/workspace: 680/2000
- agent/user-global: 920/4000
- agent/workspace: 1450/4000
```

## 常用能力一览

### 斜杠命令（`/memory`）

- `/memory list` 与 `/memory query <词>`：按轨道与关键字查看当前已沉淀记忆。
- `/memory add <文本>` 与 `/memory remove <唯一子串>`：人工增删条目（匹配不唯一时返回 `AMBIGUOUS_MATCH` 防止误删）。
- `/memory consolidate <唯一子串...> => <新文本>`：把多条零散记忆合并为一条高密度结论，释放字符预算。
- `/memory proposals`、`curate`、`budgets`、`audit`：审批待定提案、获取整理建议、查看四层用量与审计流水。
- `/memory export`、`/memory import <路径>`、`/memory adapters`：导出整库 JSON 备份，或从外部记忆格式单次批量审批导入。

### Web 端抽屉与只读 MCP

- **Web 侧边抽屉**：在 Web 端通过 `shell.overlay` 直观查看 4 层记忆、预算进度条与审计日志。
- **跨工具只读 MCP**：随包提供 `dsh-memento-mcp`（stdio），默认严格只读；仅在显式设置 `DSH_MEMENTO_MCP_PROPOSE=1` 时开放提案写入。

## 最小配置示例

大多数场景零配置即可使用。如需调整写入审批策略或快照刷新模式，可在 `cordis.patch.yml` 中配置：

```yaml
plugins:
  dsh-memento:
    writePolicy: ask          # ask | auto | off
    snapshotRefresh: frozen   # frozen | live | delta
    language: zh
    budgets:
      user:
        userGlobal: 2000
        workspace: 2000
      agent:
        userGlobal: 4000
        workspace: 4000
```

## 安全与隐私边界

- 所有记忆数据默认仅存于本机 `$DSH_HOME/dsh-memento/memory.db`（权限 `0600`），不向任何第三方服务上传。
- 仅申请 `tools:register`、`system-prompt:write`、`sessions:write` 三项宿主能力，不触碰网络出口、系统命令或外部凭证。
