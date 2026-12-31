// types.d.ts — dsh-memento 类型契约（声明合并）。
//
// 本插件入口是纯 ESM JavaScript；类型契约集中在本文件：
// - `declare module '@deepseek-ai/cordis'`：ctx.memory 服务（F1，三角色 seam 的
//   Service Definition 面）。
// - `declare module '@deepseek-ai/dsh-session'`：memory/* 会话事件词汇（F7）。
//   口径（F3 裁定）：**词汇在、写入通道不在**——已知类型清单仍不含 memory/*，
//   Session.append 的第三参只承载 surface 类型的 SurfaceIntent（非 surface 事件
//   无法盖 ignorable 标记），因此本文件声明的词汇是"harness 收录后即自动启用"的
//   契约面，不是当前会落盘的事实。运行时按已知集合自适应派发：未被收录时
//   返回 'skipped-unknown-type' 并在进程内告警一次，审计由审批审计对
//   （approval/asked + approval/decided）与插件审计表承担。
//   已复核的线：0.1.5-rc.6（2026-09-02）、0.1.2-rc.1 / 0.1.3-alpha.1（2026-09-04）、
//   0.1.6-alpha.2（2026-09-18）——四条结论一致，词汇与载荷形状在本文件定死。

/**
 * Loader 事件面：`loader/volatile-update`（volatile-only 提交，不重挂 fiber）。
 *
 * 类型面来自 devDependency `@deepseek-ai/cordis-plugin-loader`——Loader 由宿主组
 * 装，本包只在**类型**上引用它（`import type` 运行期擦除），1.0.4 是第一个声明该
 * 事件的发布；旧 Loader 永不发这个事件，本插件那时也没有需要对账的实时引用。
 * 放在本文件是因为它是三把类型尺子都会加载的契约面（`scripts/loader-runner.mjs`
 * 也 import 同一个包，所以删掉本行并不会让事件失去类型——实测；本行是「本包依赖
 * Loader 事件面」这条依赖关系的声明处，不靠尺子里的巧合成立）。
 */
import type {} from '@deepseek-ai/cordis-plugin-loader'

export type MemoryTrack = 'user' | 'agent'

export type MemoryScope = 'user-global' | 'workspace'

export type MemoryWritePolicy = 'ask' | 'auto' | 'off'

export type MemoryAction = 'add' | 'replace' | 'remove' | 'consolidate' | 'query' | 'propose' | 'seed'

/** 待审批提案（compaction 摘要或手动/程序化捕获；批准前不是记忆条目）。 */
export interface MemoryProposal {
  id: string
  kind: string
  track: MemoryTrack
  scope: MemoryScope
  workspaceKey: string
  agentKey: string
  text: string
  source: string
  sessionId: string | null
  tags: string[]
  action: 'add' | 'replace' | 'remove'
  targetId: string | null
  targetVersion: number | null
  status: string
  createdAt: number
  decidedAt: number | null
}

/** 成功变更后的 Cordis memory/changed 事件载荷。 */
export interface MemoryChangeEvent {
  action: 'add' | 'replace' | 'remove' | 'consolidate' | 'seed' | 'propose'
  entry?: MemoryEntry
  previous?: MemoryEntry
  entries?: MemoryEntry[]
  removed?: MemoryEntry[]
  proposal?: MemoryProposal
  sessionId: string | null
}

/** 落盘条目（审计/会话事件的载荷形状）。 */
export interface MemoryEntry {
  /** 条目 id（本插件生成，UUID v4，跨会话稳定）。 */
  id: string
  /** 轨道：user=用户画像，agent=环境事实/约定/教训。 */
  track: MemoryTrack
  /** 作用域：user-global 跨工作区，workspace 按会话 cwd。 */
  scope: MemoryScope
  /** workspace 条目的规范化 cwd 键；user-global 条目为空串。 */
  workspaceKey: string
  /** 规范化 agentPreset 键；'' = 共享层（所有 preset 可见）。 */
  agentKey: string
  /** 条目文本（预算计数字符 = JS 字符串长度）。 */
  text: string
  /** 来源标注（dsh-memento / memory-tool / claude 等）。 */
  source: string
  /** 短标签（协议 v1：最多 16 个、每个 ≤32 字符；顺序 = 首次出现序）。 */
  tags: string[]
  /** 条目版本（协议 v1：新条目 = 1；每次 replace 自增）。 */
  version: number
  /** 创建时间（epoch ms）。 */
  createdAt: number
  /** 最近更新时间（epoch ms）。 */
  updatedAt: number
  /** 最近召回时间（epoch ms）；从未命中为 null。 */
  lastRecalled: number | null
  /** 召回次数（query 排序用：高频即重要）。 */
  recallCount: number
  /** 最近一次写它的会话 id；无则 null。 */
  sessionId: string | null
}

/** 写入输入（add/seed 用）。 */
export interface MemoryEntryInput {
  track: MemoryTrack
  scope: MemoryScope
  text: string
  source?: string
  /** 显式 workspaceKey；省略时取写方会话 cwd。 */
  workspaceKey?: string
  /** 显式 agentKey；省略时取写方会话 agentPreset。 */
  agentKey?: string
  /** 短标签（协议 v1 条目规范；缺省 = 无标签）。 */
  tags?: string[]
}

/** 会话最小形状（插件只读这些面；字段宽类型以兼容真实 Session/Agent）。 */
export interface MemorySessionLike {
  id?: unknown
  header?: { cwd?: unknown; agentPreset?: unknown }
  append?: (type: string, data: unknown) => unknown
}

/** 审批服务最小形状（插件消费的 seam 面）。 */
export interface MemoryApprovalLike {
  request(req: { agent?: unknown; toolName?: string; reason?: string; callId?: unknown; signal?: AbortSignal }): Promise<string>
  overrideOf?(session: unknown): string | undefined
  config?: { policy?: string }
}

/** 写上下文：审批路由与审计归属所必需。agent 缺失时写失败封闭。 */
export interface MemoryWriteContext {
  /** 发起写的 agent（其 session 承载审批审计对）。 */
  agent: { session?: MemorySessionLike | null } | null | undefined
  /** 发起写的工具 callId（供 UI answerer 挂靠已流式化的工具调用）。 */
  callId?: unknown
  /** 取消信号：中止即 cancelled，不写任何东西。 */
  signal?: AbortSignal
  /** 可选自定义审批传输（turn 外命令路径注入；payload 携带完整写载荷）。 */
  gate?: (payload: { action: string; track: string; scope: string; text: string; count?: number }, write: MemoryWriteContext) => Promise<string>
  /** 可选批量导入审批窗口（BatchImportApprovalWindow）；seed 路径复用来跟踪额度与关闭状态。 */
  window?: unknown
}

/** query 结果。 */
export interface MemoryQueryResult {
  entries: MemoryEntry[]
  total: number
  truncated: boolean
}

/** 预算行。 */
export interface MemoryBudgetRow {
  track: MemoryTrack
  scope: MemoryScope
  used: number
  limit: number
}

/** 写成功后的用量（模型据此整合/删除后重试）。 */
export interface MemoryUsage {
  track: MemoryTrack
  scope: MemoryScope
  used: number
  limit: number
}

/** ctx.memory 服务：写方法内部强制过审批门，读方法无审批。 */
export interface MemoryService {
  /** 模型可见文案与命令输出的语言（Config.language，'en' | 'zh'）。 */
  language: 'en' | 'zh'

  /** 每轨每层当前用量与上限。 */
  budgets(): MemoryBudgetRow[]

  /** 子串查询（无审批）；带 sessionId 时记 recalled 审计，带 session 时按已知事件类型自适应派发 memory/recalled。
   *  opts.agentKey/opts.workspaceKey 给定时按会话可见集过滤（共享层 + 指定 agent 键 + 指定 cwd 的
   *  workspace 层；user-global 全见）；缺省不过滤（管理面全量视图）。 */
  query(filter?: { track?: MemoryTrack; scope?: MemoryScope; text?: string; id?: string; limit?: number; tags?: string[] }, opts?: { sessionId?: string; session?: MemorySessionLike | null; agentKey?: string; workspaceKey?: string; bump?: boolean }): MemoryQueryResult

  /** 新增条目（审批门 + 预算门）。 */
  add(input: MemoryEntryInput, write: MemoryWriteContext): Promise<{ entry: MemoryEntry; usage: MemoryUsage }>

  /** 按唯一子串替换（审批门 + 预算门；零/多命中报错）。写定位 = 会话可见集：
   *  agentKey/workspaceKey 显式给定则覆盖写方会话的推导值。审批载荷携带将被改写的旧条目全文。 */
  replace(input: { track: MemoryTrack; scope: MemoryScope; match?: string; id?: string; expectedVersion?: number; text: string; source?: string; agentKey?: string; workspaceKey?: string; tags?: string[] }, write: MemoryWriteContext): Promise<{ previous: MemoryEntry; entry: MemoryEntry; usage: MemoryUsage }>

  /** 按唯一子串删除（审批门；零/多命中报错）。写定位 = 会话可见集；审批载荷携带将被删除的条目全文。 */
  remove(input: { track: MemoryTrack; scope: MemoryScope; match?: string; id?: string; expectedVersion?: number; agentKey?: string; workspaceKey?: string }, write: MemoryWriteContext): Promise<{ entry: MemoryEntry; usage: MemoryUsage }>

  /** 整合多条为一条（一次审批 + Provider 单事务原子执行；零/多命中或超预算响亮失败）。 */
  consolidate(input: { track: MemoryTrack; scope: MemoryScope; matches: string[]; text: string; source?: string; workspaceKey?: string; agentKey?: string; tags?: string[] }, write: MemoryWriteContext): Promise<{ removed: MemoryEntry[]; entry: MemoryEntry; usage: MemoryUsage }>

  /** 批量种子（一次 ask 审批整批；任一条超预算整批拒绝）。 */
  seed(inputs: MemoryEntryInput[], write: MemoryWriteContext): Promise<{ added: number; entries: MemoryEntry[] }>

  /** 登记一条待审批提案（不写记忆、不走审批门；批准后才经写方法落盘）。 */
  propose(input: { track?: MemoryTrack; scope?: MemoryScope; text?: string; source?: string; workspaceKey?: string; agentKey?: string; tags?: string[]; action?: 'add' | 'replace' | 'remove'; targetId?: string | null; targetVersion?: number | null }, write?: MemoryWriteContext): MemoryProposal
}

/** 适配器描述（/memory adapters 与接入指南展示面）。 */
export interface MemoryAdapterDescriptor {
  /** 唯一适配器 id（小写 kebab-case）。 */
  id: string
  /** 人类可读名称。 */
  name: string
  /** 一句话说明转换方向与适用格式。 */
  description: string
  /** 适配器自身版本。 */
  version: string
  /** 可导入的外部格式标签。 */
  importFormats: string[]
  /** 导出产出的外部格式标签。 */
  exportFormat: string
}

/** 适配器契约（第三方记忆插件实现面）：外部格式 ⇄ 协议条目。 */
export interface MemoryAdapter extends MemoryAdapterDescriptor {
  /** 外部载荷 → 协议条目输入（只转换，绝不调模型抽取）。 */
  adapt(payload: unknown): { entries: MemoryEntryInput[] }
  /** 协议条目 → 外部载荷（JSON 安全，只读转换）。 */
  export(entries: MemoryEntry[]): unknown
}

/** ctx.memoryAdapters 服务（dsh-memory-protocol v1 适配器注册表）。 */
export interface MemoryAdaptersService {
  /** 注册适配器（返回 disposer；id 冲突响亮失败）。 */
  register(adapter: MemoryAdapter): () => void
  /** 已注册适配器描述（按 id 排序）。 */
  list(): MemoryAdapterDescriptor[]
  /** 外部载荷 → 协议条目输入（未知 id / 非法载荷结构化报错）。 */
  adapt(adapterId: string, payload: unknown): { entries: MemoryEntryInput[] }
  /** 协议条目 → 外部格式载荷（只读）。 */
  export(adapterId: string, entries: MemoryEntry[]): unknown
}

/** 嵌入 Provider 契约（embedding seam 的 Provider 面；第三方插件实现）。 */
export interface EmbeddingProvider {
  /** 唯一 provider id（小写 kebab-case）。 */
  id: string
  /** 人类可读名称。 */
  name: string
  /** 一句话说明嵌入来源与适用场景。 */
  description: string
  /** 固定向量维度（正整数）。 */
  dimensions: number
  /** 文本数组 → 等长向量数组（每向量长 dimensions）。 */
  embed(texts: string[]): number[][] | Promise<number[][]>
}

/** 嵌入 Provider 描述（/introspection 展示面）。 */
export interface EmbeddingProviderDescriptor {
  id: string
  name: string
  description: string
  dimensions: number
}

/** ctx.memoryEmbedding 服务（embedding seam 的 Service Definition 面）。 */
export interface MemoryEmbeddingService {
  /** 注册 provider（返回 disposer；id 冲突响亮失败）。 */
  register(provider: EmbeddingProvider): () => void
  /** 订阅注册/注销变化（返回 disposer）。 */
  subscribe(listener: (event: { type: 'register' | 'unregister'; provider: EmbeddingProvider }) => void): () => void
  /** 已注册 provider 描述（按 id 排序）。 */
  list(): EmbeddingProviderDescriptor[]
  /** 按 id 取 provider（缺省 undefined；调用方据此优雅降级）。 */
  get(id: string): EmbeddingProvider | undefined
  /** 按 id 取 provider（缺失响亮失败）。 */
  resolve(id: string): EmbeddingProvider
}

/** 检索 Provider 契约（retrieval seam 的 Provider 面；第三方插件实现）。 */
export interface RetrievalProvider {
  /** 唯一 id（'substring' | 'vector' | 第三方自定义，小写 kebab-case）。 */
  id: string
  /** 人类可读名称。 */
  name: string
  /** 一句话说明检索方式与适用场景。 */
  description: string
  /** 检索类别（'vector' = 语义检索）。 */
  kind: 'substring' | 'vector'
  /** 检索：返回按相关度降序的全部命中（不截断）。 */
  retrieve(query: string, entries: Array<{ id: string; text: string; recallCount?: number; updatedAt?: number; version?: number }>): Array<{ id: string; text: string; recallCount?: number; updatedAt?: number; version?: number }> | Promise<Array<{ id: string; text: string; recallCount?: number; updatedAt?: number; version?: number }>>
}

/** 检索 Provider 描述（/introspection 展示面）。 */
export interface RetrievalProviderDescriptor {
  id: string
  name: string
  description: string
  kind: 'substring' | 'vector'
}

/** ctx.memoryRetrieval 服务（retrieval seam 的 Service Definition 面）。 */
export interface MemoryRetrievalService {
  /** 注册 provider（返回 disposer；id 冲突响亮失败）。 */
  register(provider: RetrievalProvider): () => void
  /** 已注册 provider 描述（按 id 排序）。 */
  list(): RetrievalProviderDescriptor[]
  /** 按 id 取 provider（缺省 undefined；调用方据此优雅降级）。 */
  get(id: string): RetrievalProvider | undefined
  /** 按 id 取 provider（缺失响亮失败）。 */
  resolve(id: string): RetrievalProvider
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** dsh-memento 记忆服务（本插件提供；其它插件可读写同一 store）。 */
    memory: MemoryService
    /** dsh-memory-protocol v1 适配器注册表（本插件提供；第三方记忆插件注册自己的适配器）。 */
    memoryAdapters: MemoryAdaptersService
    /** embedding seam 注册表（本插件提供；第三方插件可注册真实嵌入 Provider）。 */
    memoryEmbedding: MemoryEmbeddingService
    /** retrieval seam 注册表（本插件提供；第三方插件可注册自定义检索 Provider）。 */
    memoryRetrieval: MemoryRetrievalService
    /** 审批 seam（本插件消费的最小面；由 DSH interaction 能力提供）。 */
    approval: MemoryApprovalLike
  }
  interface Events {
    /** 审批 waterfall（本插件 answerer 挂链）。 */
    'approval/request'(req: unknown, next: () => Promise<string>): Promise<string>
    /** 可选服务就绪通知（withService 用）。 */
    'internal/service'(name: string): void
    /** 记忆成功变更或产生提案后的进程内通知（不持久化；消费者可据此刷新索引/UI）。 */
    'memory/changed'(change: MemoryChangeEvent): void
    /** 会话事件桥（auto-capture 等观察面用）。 */
    'session/event'(session: unknown, event: unknown): void
  }
}

declare module '@deepseek-ai/dsh-session' {
  interface SessionEventMap {
    /**
     * 一条记忆条目已落盘（审批通过后的写成功）。日志只读事件，非 surface；
     * 审计链 = approval/asked + approval/decided + 本事件 + 插件审计表。
     * alpha.3 无插件事件注册面时运行时跳过 append（见 types.d.ts 头注）。
     */
    'memory/added': {
      entry: MemoryEntry
      source: string
      sessionId: string
    }
    /** 一条记忆条目被 replace 改写（previous 为改写前内容）。 */
    'memory/updated': {
      previous: MemoryEntry
      entry: MemoryEntry
      source: string
      sessionId: string
    }
    /** 一条记忆条目被 remove 删除。 */
    'memory/removed': {
      entry: MemoryEntry
      source: string
      sessionId: string
    }
    /** 一次 query 召回（记录过滤条件与命中数）。 */
    'memory/recalled': {
      query: string
      matches: number
      sessionId: string
    }
    /** 会话启动时注入的冻结快照（text 与模型所见 systemPrompt 段逐字一致，S2）。 */
    'memory/snapshot': {
      text: string
      workspaceKey: string
      at: number
    }
  }
}
