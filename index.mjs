// index.mjs — dsh-memento 插件入口（唯一 host 面文件）。
//
// 三角色 seam：
// - Service Definition：ctx.memory（add/replace/remove/query/seed + budgets），
//   写方法内部强制走审批门（waterfall 审批接缝），模型无论经哪个工具/插件
//   间接调用服务都无法绕过（S3）。
// - Service Provider：lib/store.mjs 本地 SQLite（node:sqlite，零依赖，WAL）。
// - Consumer：memory 工具 + 冻结快照注入（systemPrompt 段，同步提供者）。
//
// 只消费公开服务：tools / systemPrompt / approval（inject 声明）。
// DSH 依赖只出现在本文件；lib/ 零 DSH 依赖。

import { defineTool } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import { KNOWN_SESSION_EVENT_TYPES } from '@deepseek-ai/dsh-session'
import * as dshSettings from '@deepseek-ai/dsh-settings'
import { isFiberLive, registerSafeEffect } from '@perrylink/dsh-core/runtime/lifecycle'
import { existsSync, readFileSync, statSync } from 'node:fs'
import {
  TOOL_NAME,
  DEFAULT_SOURCE,
  SESSION_EVENTS,
  PANEL_AUDIT_CEILING,
  EXPORT_SCHEMA,
  MAX_IMPORT_ENTRIES,
  TRACKS,
  SCOPES,
} from './lib/constants.mjs'
import {
  MemoryError,
  InvalidInputError,
  BudgetExceededError,
  EntryNotFoundError,
  AmbiguousMatchError,
  VersionConflictError,
  WriteDeniedError,
  NoAgentError,
  ProposalNotFoundError,
  AdapterNotFoundError,
  AdapterPayloadError,
} from './lib/errors.mjs'
import { validateBudgets, budgetReport, budgetLimits, checkBudget } from './lib/budget.mjs'
import { buildWriteReason, redactSensitiveText, isMemoryWriteRequest, applyWritePolicy, decideUnattendedWrite, normalizeWritePolicy, resolveWritePolicy, validateWritePolicies, parseWriteReason } from './lib/gate.mjs'
import { inspectMemoryText } from './lib/inspect.mjs'
import { MemoryProtocolCore, PROTOCOL_ID, PROTOCOL_VERSION, PROTOCOL_URI, normalizeTags, validateMemoryEntry, validateExportEnvelope, validateAuditRow, MAX_TAGS_PER_ENTRY, MAX_TAG_LENGTH } from './lib/protocol.mjs'
import { MemoryAdapterRegistry } from './lib/registry.mjs'
import { REFERENCE_ADAPTERS } from './lib/adapters.mjs'
import { renderSnapshot, renderSnapshotDelta, visibleEntries, visibleProposals } from './lib/snapshot.mjs'
import { BatchImportApprovalWindow } from './lib/batch-import.mjs'
import { openMemoryStore, resolveDbPath } from './lib/store.mjs'
import { openJsonMemoryStore } from './lib/store-json.mjs'
import { workspaceKeyOf, agentKeyOf } from './lib/workspace.mjs'
import { analyzeCuration } from './lib/curator.mjs'
import { extractEventText } from './lib/extract.mjs'
import { tokenizeQuery } from './lib/query.mjs'
import { EmbeddingProviderRegistry, FakeEmbeddingProvider } from './lib/embedding.mjs'
import { RetrievalProviderRegistry, SubstringRetriever, VectorRetriever, detectVectorBackend } from './lib/retrieval.mjs'
import { capturePendingProposal } from './lib/proposals.mjs'

/**
 * 当前会话的 agent key。DSH 0.3.0 起 agentPreset 的权威来源是 Session projection
 * （agent-preset/selected 事件），SessionHeader.agentPreset 只是创建时事实；
 * 服务缺席或尚未产出时回退 header。lib/ 仍保持零 DSH 依赖，解析器由 apply 注入。
 * @param {import('@deepseek-ai/cordis').Context | undefined} ctx - Cordis 上下文。
 * @param {MemorySessionLike | null | undefined} session - 会话。
 * @returns {string} 规范化 agent 键（'' = 共享层）。
 */
function resolveAgentKey(ctx, session) {
  if (ctx !== undefined && ctx !== null && typeof ctx.get === 'function') {
    const presets = /** @type {{presetForSession?: (session: unknown) => string | null} | undefined} */ (ctx.get('agentPresets'))
    if (presets !== undefined && presets !== null && typeof presets.presetForSession === 'function') {
      try {
        const current = presets.presetForSession(session)
        if (typeof current === 'string' && current.length > 0) return agentKeyOf(current)
      } catch {
        // projection 尚未就绪（测试/导入会话）时保留 header 回退，绝不因作用域读取让插件失败。
      }
    }
  }
  return agentKeyOf(/** @type {string | undefined} */ (session?.header?.agentPreset))
}

/**
 * 会话的读写作用域键。统一由一处解析，避免快照、写路径、提案、recall 各自读 header 产生漂移。
 * @param {import('@deepseek-ai/cordis').Context | undefined} ctx - Cordis 上下文。
 * @param {MemorySessionLike | null | undefined} session - 会话。
 * @returns {{workspaceKey: string, agentKey: string}} 规范化作用域键。
 */
function sessionScope(ctx, session) {
  return {
    workspaceKey: workspaceKeyOf(/** @type {string | undefined} */ (session?.header?.cwd)),
    agentKey: resolveAgentKey(ctx, session),
  }
}

/**
 * 从写上下文提取 sessionId（未知值统一成 null）。
 * @param {{agent?: {session?: {id?: unknown} | null} | null} | undefined} write - 写上下文。
 * @returns {string | null} sessionId 或 null。
 */
function sessionIdOf(write) {
  const id = write?.agent?.session?.id
  return typeof id === 'string' ? id : null
}

/** 任务感知召回的轻量停用词：只去掉最高频噪声，保留可解释的确定性匹配。 */
const TASK_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'you', 'your', 'are', 'was', 'were', 'have', 'has',
  'please', 'can', 'could', 'would', 'should', 'about', 'from', 'into', 'then', 'than', 'there',
  '我们', '你们', '这个', '那个', '一下', '请问', '可以', '如果', '然后', '因为', '所以', '但是',
  '现在', '需要', '帮我', '请帮', '一个', '如何', '什么', '哪些', '怎么', '就是', '还是',
])

/**
 * 把用户 prompt 切成任务召回用的轻量词项：拉丁词取 >=2 字符并去停用词；
 * 长 CJK 连续段拆成 2-gram（避免整句成一个无法命中的词项）。上限 32 个。
 * @param {string} prompt - 用户消息文本。
 * @returns {string[]} 去重词项。
 */
function taskRecallTerms(prompt) {
  /** @type {string[]} */
  const terms = []
  const seen = new Set()
  const add = (/** @type {string} */ term) => {
    if (terms.length >= 32 || term.length < 2 || TASK_STOP_WORDS.has(term) || seen.has(term)) return
    seen.add(term)
    terms.push(term)
  }
  for (const token of tokenizeQuery(String(prompt).slice(0, 4000))) {
    if (terms.length >= 32) break
    if (/[\u3400-\u9fff]/.test(token)) {
      if (token.length <= 2) add(token)
      else {
        for (let index = 0; index < token.length - 1; index += 1) add(token.slice(index, index + 2))
      }
    } else {
      add(token)
    }
  }
  return terms
}

/**
 * @typedef {import('./types.js').MemoryEntry} MemoryEntry
 * @typedef {import('./types.js').MemoryQueryResult} MemoryQueryResult
 * @typedef {import('./types.js').MemoryWriteContext} MemoryWriteContext
 * @typedef {import('./types.js').MemorySessionLike} MemorySessionLike
 * @typedef {{track: string, scope: string, used: number, limit: number}} MemoryUsage
 * @typedef {{id: string, kind: string, track: 'user'|'agent', scope: 'user-global'|'workspace', workspaceKey: string, agentKey: string, text: string, source: string, sessionId: string | null, tags: string[], action: 'add'|'replace'|'remove', targetId: string | null, targetVersion: number | null, status: string, createdAt: number, decidedAt: number | null}} MemoryProposal
 * @typedef {{user: {userGlobal: number, workspace: number}, agent: {userGlobal: number, workspace: number}}} BudgetsConfig
 * @typedef {import('@deepseek-ai/dsh-user-approval').ApprovalOutcome} ApprovalOutcome - 审批 seam 的裁决结果（字面量联合）。
 * @typedef {object} StoreHandle - ctx.memory 依赖的 Provider 面。
 * @property {(filter?: {track?: string, scope?: string, text?: string, limit?: number, bump?: boolean, tags?: string[]}) => MemoryQueryResult} queryEntries
 * @property {() => MemoryEntry[]} listEntries
 * @property {(ids: string[]) => void} bumpRecall
 * @property {(track: string, scope: string, match: string, opts?: {agentKey?: string, workspaceKey?: string}) => MemoryEntry[]} matchCandidates
 * @property {(track: string, scope: string) => number} usage
 * @property {(input: object) => MemoryEntry} insertEntry
 * @property {(inputs: object[]) => MemoryEntry[]} seedEntries
 * @property {(input: object) => {previous: MemoryEntry, entry: MemoryEntry}} replaceEntry
 * @property {(input: object) => MemoryEntry} removeEntry
 * @property {(input: object) => {removed: MemoryEntry[], entry: MemoryEntry}} consolidateEntries
 * @property {(row: object) => object} auditAppend
 * @property {(limit?: number) => object[]} auditList
 * @property {(input: object) => object | null} proposalUpsert
 * @property {(status?: string, limit?: number) => object[]} proposalList
 * @property {(id: string, status: string) => object} proposalDecide
 * @property {() => void} close
 * @typedef {{request: (req: object) => Promise<string>, overrideOf?: (session: unknown) => string | undefined, config?: {policy?: string}}} ApprovalLike
 * @typedef {object} SettingsServiceLike - 0.1.7-alpha 起 `ctx.settings`（SettingsForms）里本插件用到的面。
 * @property {(presentation: {auto?: boolean}, owner: unknown) => () => void} configure - 声明本实例的呈现策略（本插件自带设置页 ⇒ auto:false），返回 disposer。
 * @typedef {object} ServiceDeps
 * @property {StoreHandle} store
 * @property {BudgetsConfig} budgets
 * @property {string} writePolicy
 * @property {Record<string, 'ask'|'auto'|'off'>} [writePolicies]
 * @property {boolean} [unattendedWrites]
 * @property {boolean} [sharedUserGlobals]
 * @property {number} maxEntriesPerQuery
 * @property {number} commandListLimit
 * @property {number} commandAuditLimit
 * @property {'en'|'zh'} language
 * @property {{enabled: boolean, maxChars: number, maxPending: number, sources: {goal: boolean, teamTask: boolean, workflow: boolean, feedback: boolean}}} proposals
 * @property {ApprovalLike} approval
 * @property {string} [sourceLabel]
 * @property {(session: MemorySessionLike | null | undefined) => string} [resolveAgentKey]
 * @property {(change: import('./types.js').MemoryChangeEvent) => void} [notify] - 成功变更通知（供 ctx.emit('memory/changed') 等消费者接收）。
 * @typedef {object} PluginConfig - apply 的宽松配置形状（cordis loader 已套 schema 默认值）。
 * @property {boolean} [enabled]
 * @property {string} [dbPath]
 * @property {'sqlite'|'json'} [storageBackend]
 * @property {{user?: {userGlobal?: number, workspace?: number}, agent?: {userGlobal?: number, workspace?: number}}} [budgets]
 * @property {string} [writePolicy]
 * @property {Record<string, string>} [writePolicies]
 * @property {boolean} [unattendedWrites]
 * @property {boolean} [sharedUserGlobals]
 * @property {'en'|'zh'} [language]
 * @property {number} [snapshotOrder]
 * @property {'system'|'context'} [snapshotDelivery]
 * @property {'frozen'|'live'|'delta'} [snapshotRefresh]
 * @property {number} [snapshotContextOrder]
 * @property {number} [snapshotDeltaMaxChars]
 * @property {number} [maxEntriesPerQuery]
 * @property {number} [commandListLimit]
 * @property {number} [commandAuditLimit]
 * @property {{historyLimitDefault?: number, snippetCap?: number, snippetChars?: number, windowDays?: number, historyScope?: 'workspace'|'global', historyAgents?: 'all'|'current', taskAware?: boolean, taskRecallLimit?: number, taskRecallMaxChars?: number}} [recall]
 * @property {{vector?: boolean, embeddingId?: string}} [retrieval]
 * @property {number} [panelEntriesLimit]
 * @property {number} [panelAuditLimit]
 * @property {number} [auditRetentionDays]
 * @property {{enabled?: boolean, maxChars?: number, maxPending?: number, sources?: {goal?: boolean, teamTask?: boolean, workflow?: boolean, feedback?: boolean}}} [proposals]
 * @property {{enabled?: boolean}} [panel]
 * @typedef {{action: string, track: string, scope: string, text: string, count?: number, source?: string}} WritePayload
 * @typedef {{agent?: {session?: MemorySessionLike | null} | null, callId?: unknown, signal?: AbortSignal}} AskWrite
 * @typedef {{id: string, track: string, scope: string, text: string, source: string, tags: string[], version: number, sessionId: string | null}} PublicEntry
 * @typedef {object} MemoryToolValue - memory 工具规范结果形状。
 * @property {boolean} ok
 * @property {string} action
 * @property {{message: string}} [error]
 * @property {PublicEntry[]} [entries]
 * @property {boolean} [truncated]
 * @property {number} [total]
 * @property {PublicEntry} [entry]
 * @property {{id: string, kind: string, track: string, scope: string, status: string}} [proposal]
 * @property {Array<{id: string, text: string}>} [removed]
 * @property {{used: number, limit: number}} [usage]
 * @typedef {object} RecallToolValue - memory_recall 工具规范结果形状。
 * @property {{total: number, entries: PublicEntry[], truncated: boolean}} memory
 * @property {{available: boolean, error?: string, sessions: Array<{sessionId: string, matches: number, snippets: string[]}>}} history
 * @typedef {object} PanelResponse - node:http 响应最小面。
 * @property {(status: number, headers?: object) => unknown} writeHead
 * @property {(body: string) => unknown} end
 */

export const name = 'memento'

export const inject = ['tools', 'systemPrompt', 'approval']

/** 默认预算：user 轨 2000 字符/层，agent 轨 4000 字符/层（中文场景按需调大，见 README）。 */
export const DEFAULT_BUDGETS = Object.freeze({
  user: Object.freeze({ userGlobal: 2000, workspace: 2000 }),
  agent: Object.freeze({ userGlobal: 4000, workspace: 4000 }),
})

/** 快照段注入顺序：harness identity(-100) 之后、persona(0) 之前（负数=靠前）。 */
export const DEFAULT_SNAPSHOT_ORDER = -50

/** 快照投递面：system = 现有 systemPrompt.section；context = 0.3.0 runtime context。 */
export const DEFAULT_SNAPSHOT_DELIVERY = 'system'

/** 快照刷新策略：frozen = 会话首次 assemble 冻结（前缀缓存稳定）；live = 每次都重算。 */
export const DEFAULT_SNAPSHOT_REFRESH = 'frozen'

/** runtime context 段的顺序（host 自带 context 在 100..220）。 */
export const DEFAULT_SNAPSHOT_CONTEXT_ORDER = 300

/**
 * 给一个字段 schema 打开「实时引用」（宿主支持 `.volatile()` 时）。
 *
 * `.volatile()` 是 schemastery **3.18.3 起**的运行期方法，而本 schema 在模块
 * 求值期构建：裸调用会让 peer 范围仍声明支持的 0.1.2-rc.1 / 0.1.5-alpha.1 /
 * 0.1.6-0 线在 import 阶段硬崩。探测取用——旧 schemastery 上字段保持普通值，
 * apply 拿到普通 config，设置面走旧线（见 apply 里的形状分派），行为与迁移前一致。
 * @param {object} schema - 字段 schema（Schemastery Schema 实例）。
 * @returns {object} 同一个 schema（宿主支持时已标 volatile）。
 */
function liveField(schema) {
  const builder = /** @type {{volatile?: () => object}} */ (/** @type {unknown} */ (schema))
  return typeof builder.volatile === 'function' ? builder.volatile() : schema
}

/**
 * 插件配置（Schemastery）。Config 是 cordis 组合面（含 enabled 整体开关）。
 *
 * 0.1.7-alpha 起设置面反转：**插件自己的 Config 就是它的设置面**——表单的
 * namespace 是 profile entry id（`cordis.patch.yml` 那行的 id，即
 * {@link SETTINGS_ENTRY_ID}），可编辑字段恰好是标了 `.volatile()` 的字段，编辑由
 * Loader 直接提交进 apply 收到的实时引用（volatile-only 提交不重挂 fiber，只发
 * `loader/volatile-update`）。因此可编辑面**逐字段对齐旧线**：
 * - SHARED_CONFIG_FIELDS 的每个字段与 `panel` 标 volatile——它们本来就是旧面板的
 *   用户面；
 * - `enabled` 保持普通字段：它是组合面开关，旧线同样不在面板里（false 时插件整体
 *   卸载，从面板开不回来）；
 * - 嵌套对象（budgets / recall / retrieval / proposals / panel）整对象标 volatile：
 *   schemastery 拒绝 volatile 套 volatile，只支持固定对象路径。
 *
 * 数值下限（正整数 / 非负整数）同时写进 schema：设置编辑器在**持久化前**用本
 * schema 解析合并后的 config，越界编辑在写入路径即被拒绝，而不是等到下一次加载
 * 才把插件打成非法配置。跨字段规则（writePolicies 的键文法、budgets 形状）在
 * schemastery 3.18.3 里无法表达（没有 `.check()`），仍由 {@link validateMemoryConfig}
 * 在加载期与运行期响亮拒绝。
 * @typedef {object} Config
 * @property {boolean} [enabled] 整体开关；false 时工具/注入/服务/审批 answerer 全部消失。
 * @property {'sqlite'|'json'} [storageBackend] 存储后端（默认 sqlite；json = 单文档 JSON + 内存 SQLite 查询语义；变更时重开 store，即时生效）。
 * @property {string} [dbPath] 记忆库路径；空 = $DSH_HOME/dsh-memento/memory.db（SQLite）或 memory.json（JSON 后端）；变更时重开 store，即时生效。
 * @property {{user: {userGlobal: number, workspace: number}, agent: {userGlobal: number, workspace: number}}} [budgets]
 *   每轨每层硬字符预算（热生效）。
 * @property {'ask'|'auto'|'off'} [writePolicy] 写审批策略；模型不可见、不可改（热生效）。
 * @property {Record<string, 'ask'|'auto'|'off'>} [writePolicies] 粒度写策略（键 `track/scope` 或 `source:<name>`；未命中回退 writePolicy；热生效）。
 * @property {boolean} [unattendedWrites] 无人值守写模式（默认 false；热生效）：true 时记忆写在插件层按 writePolicy 自决（auto→放行、off→拒绝、ask→失败封闭），不经审批 seam，面向 ApprovalPolicy=never（完全权限/headless）部署；模型不可见、不可改。
 * @property {boolean} [sharedUserGlobals] user/user-global 写入是否落到共享层（agentKey=''；默认 false，保持按当前 agentPreset 隔离；热生效）。
 * @property {'en'|'zh'} [language] 模型可见文案与命令输出语言（默认 en；命令/快照/面板热生效，工具描述注册期固定）。
 * @property {number} [snapshotOrder] 快照段注入顺序（默认 -50，靠前负值；重载 DSH 后生效）。
 * @property {'system'|'context'} [snapshotDelivery] 快照投递面：system = systemPrompt 段（默认）；context = runtime context（0.3.0 的 systemPrompt.context；重载后生效）。
 * @property {'frozen'|'live'|'delta'} [snapshotRefresh] 快照刷新策略：frozen = 每会话首次 assemble 冻结（默认）；live = 每次 assemble 重算；delta = 冻结 baseline + runtime-context delta（重载后生效）。
 * @property {number} [snapshotContextOrder] context 投递时的 runtime context 顺序（默认 300；重载后生效）。
 * @property {number} [snapshotDeltaMaxChars] delta 快照文本上限（默认 2000；超出截断；重载后生效）。
 * @property {number} [maxEntriesPerQuery] query 默认返回条目上限（显式 limit 可超出，Provider 硬钳 1000；热生效）。
 * @property {number} [commandListLimit] /memory list|query 单次渲染条目上限（默认 50；热生效）。
 * @property {number} [commandAuditLimit] /memory audit 单次渲染审计行上限（默认 10；热生效）。
 * @property {{historyLimitDefault?: number, snippetCap?: number, snippetChars?: number, windowDays?: number, historyScope?: 'workspace'|'global', historyAgents?: 'all'|'current', taskAware?: boolean, taskRecallLimit?: number, taskRecallMaxChars?: number}} [recall]
 *   memory_recall 历史段默认值（默认 8/5/300/30；historyScope 默认 workspace；historyAgents 默认 all；热生效）。
 * @property {{vector?: boolean, embeddingId?: string}} [retrieval] 语义召回开关与所选 embedding provider id（默认 false / 'fake-hash'；变更时拆旧装新检索器，即时生效）。
 * @property {number} [panelEntriesLimit] 面板条目页上限与钳制（默认 200；热生效）。
 * @property {number} [panelAuditLimit] 面板审计默认条数（默认 20；上限 200 为协议常量；热生效）。
 * @property {number} [auditRetentionDays] 审计保留天数（默认 0 = 不限；变更时随 dbPath 重开 store，即时生效）。
 * @property {{enabled?: boolean, maxChars?: number, maxPending?: number, sources?: {goal?: boolean, teamTask?: boolean, workflow?: boolean, feedback?: boolean}}} [proposals]
 *   auto-capture 压缩记忆提案（默认 true / 2000 / 8；热生效）。
 * @property {{enabled?: boolean}} [panel] Web 面板悬浮窗（热生效；false 时面板入口按钮消失，仅记忆面板，设置卡片不受影响）。
 */
const SHARED_CONFIG_FIELDS = {
  dbPath: liveField(Schema.string().default('')),
  storageBackend: liveField(Schema.union(['sqlite', 'json']).default('sqlite')),
  budgets: liveField(Schema.object({
    user: Schema.object({
      userGlobal: Schema.number().step(1).min(1).default(DEFAULT_BUDGETS.user.userGlobal),
      workspace: Schema.number().step(1).min(1).default(DEFAULT_BUDGETS.user.workspace),
    }),
    agent: Schema.object({
      userGlobal: Schema.number().step(1).min(1).default(DEFAULT_BUDGETS.agent.userGlobal),
      workspace: Schema.number().step(1).min(1).default(DEFAULT_BUDGETS.agent.workspace),
    }),
  })),
  writePolicy: liveField(Schema.union(['ask', 'auto', 'off']).default('ask')),
  writePolicies: liveField(Schema.dict(Schema.union(['ask', 'auto', 'off'])).default({})),
  unattendedWrites: liveField(Schema.boolean().default(false)),
  sharedUserGlobals: liveField(Schema.boolean().default(false)),
  language: liveField(Schema.union(['en', 'zh']).default('en')),
  snapshotOrder: liveField(Schema.number().default(DEFAULT_SNAPSHOT_ORDER)),
  snapshotDelivery: liveField(Schema.union(['system', 'context']).default(DEFAULT_SNAPSHOT_DELIVERY)),
  snapshotRefresh: liveField(Schema.union(['frozen', 'live', 'delta']).default(DEFAULT_SNAPSHOT_REFRESH)),
  snapshotContextOrder: liveField(Schema.number().default(DEFAULT_SNAPSHOT_CONTEXT_ORDER)),
  snapshotDeltaMaxChars: liveField(Schema.number().step(1).min(1).default(2000)),
  maxEntriesPerQuery: liveField(Schema.number().step(1).min(1).default(20)),
  commandListLimit: liveField(Schema.number().step(1).min(1).default(50)),
  commandAuditLimit: liveField(Schema.number().step(1).min(1).default(10)),
  recall: liveField(Schema.object({
    historyLimitDefault: Schema.number().step(1).min(1).default(8),
    snippetCap: Schema.number().step(1).min(1).default(5),
    snippetChars: Schema.number().step(1).min(1).default(300),
    windowDays: Schema.number().step(1).min(1).default(30),
    historyScope: Schema.union(['workspace', 'global']).default('workspace'),
    historyAgents: Schema.union(['all', 'current']).default('all'),
    taskAware: Schema.boolean().default(false),
    taskRecallLimit: Schema.number().step(1).min(1).default(3),
    taskRecallMaxChars: Schema.number().step(1).min(1).default(800),
  })),
  retrieval: liveField(Schema.object({
    vector: Schema.boolean().default(false),
    embeddingId: Schema.string().default('fake-hash'),
  })),
  panelEntriesLimit: liveField(Schema.number().step(1).min(1).default(200)),
  panelAuditLimit: liveField(Schema.number().step(1).min(1).default(20)),
  auditRetentionDays: liveField(Schema.number().step(1).min(0).default(0)),
  proposals: liveField(Schema.object({
    enabled: Schema.boolean().default(true),
    maxChars: Schema.number().step(1).min(1).default(2000),
    maxPending: Schema.number().step(1).min(1).default(8),
    sources: Schema.object({
      goal: Schema.boolean().default(false),
      teamTask: Schema.boolean().default(false),
      workflow: Schema.boolean().default(false),
      feedback: Schema.boolean().default(false),
    }),
  })),
}

/**
 * 悬浮窗开关的字段 schema：`Config` 与旧线 `SettingsSchema` 共用同一形状。
 *
 * 旧线上 `panel.enabled` 只存在于设置 namespace（组合面没有这个键）；0.1.7-alpha
 * 起设置面就是 Config 本身，所以它必须作为 volatile Config 字段存在——否则卡片上
 * 的悬浮窗开关没有任何可写去处（「只对本来就是用户可配置的字段标 volatile」）。
 * @returns {object} panel 字段 schema。
 */
function panelField() {
  return Schema.object({
    enabled: Schema.boolean().default(true),
  })
}

export const Config = Schema.object({
  enabled: Schema.boolean().default(true),
  ...SHARED_CONFIG_FIELDS,
  panel: liveField(panelField()),
})

/**
 * 本插件的 profile entry id（= 宿主设置表单的 namespace）。
 *
 * 0.1.7-alpha 起 namespace 由**组合**决定而不是插件：表单按 profile entry id
 * 取值，插件无从另选名字。本常量因此必须与 `cordis.patch.yml` 的 `id:` 一致
 * （test/settings.test.mjs 直接读那个文件断言），浏览器半也用同一个字面量
 * （client 打包面不跨插件取 value，见 client/client.js 的注释）。
 */
export const SETTINGS_ENTRY_ID = 'memento'

/** 旧线设置 namespace（0.1.2-rc.1 / 0.1.5-alpha.1 / 0.1.6-0 的 installSection 面）。 */
export const SETTINGS_NAMESPACE = 'dsh-memento'

/** 旧线设置面板用户面 schema：共享字段 + 悬浮窗开关；无 enabled（见 Config typedef）。 */
export const SettingsSchema = Schema.object({
  ...SHARED_CONFIG_FIELDS,
  panel: panelField(),
})

/**
 * 记忆写审批请求：service 层强制走 ctx.approval.request（waterfall 接缝）。
 * approval/asked + approval/decided（会话日志已知事件类型）由审批服务自动落盘；
 * reason 携带完整写载荷，S2"变更可自会话日志重建"由此成立。
 * @param {ApprovalLike} approval - ApprovalService。
 * @param {WritePayload} payload - {action, track, scope, text, count?}。
 * @param {AskWrite} write - {agent, callId?, signal?}。
 * @returns {Promise<string>} ApprovalOutcome。
 */
async function askApproval(approval, payload, write) {
  // 会话级 ApprovalPolicy='never'（完全权限预设）在审批服务内部、answerer 之前就拒写，
  // 任何 answerer 都无法绕过（见 lib/gate.mjs 硬不变量）。此处提前探测，给出可执行的
  // 诊断（而非笼统的 rejected）——这是审批姿态友好度的第一层：把"为什么写不进"讲清楚。
  const session = write.agent?.session
  const sessionPolicy = typeof approval?.overrideOf === 'function' && session !== undefined && session !== null
    ? approval.overrideOf(session)
    : undefined
  const effectivePolicy = sessionPolicy ?? approval?.config?.policy
  if (effectivePolicy === 'never') {
    throw new WriteDeniedError('rejected',
      "session approval policy is 'never' (approval prompts disabled); DSH refuses memory writes before any plugin answerer can run. "
      + "Set Config.unattendedWrites:true for headless/never deployments, or switch to the 'auto' permission preset (danger-full-access + approval ask).")
  }
  const request = {
    agent: write.agent,
    toolName: TOOL_NAME,
    reason: buildWriteReason(payload),
    ...(write.callId === undefined ? {} : { callId: write.callId }),
    ...(write.signal === undefined ? {} : { signal: write.signal }),
  }
  try {
    return await approval.request(request)
  } catch (error) {
    if (error instanceof MemoryError) throw error
    const message = error instanceof Error ? error.message : String(error)
    throw new WriteDeniedError('unavailable', `approval ask failed: ${message}`)
  }
}

/** 审计门跳过的一次性告警是否已发出（进程级）。 */
let auditSkipWarned = false

/**
 * 会话审计门：把「是否 append」变成显式三态并让跳过可见。
 *
 * 已发布线上 `KNOWN_SESSION_EVENT_TYPES` 不含 `memory/*`（rc.6 起各线复核结论一致：
 * alpha.5 2026-09-02、rc.1 / 0.1.3-alpha.1 2026-09-04、0.1.6-alpha.2 2026-09-18），
 * 且 `Session.append` 的第三参只承载 surface 类型的 `SurfaceIntent`——非 surface
 * 事件无法盖 `ignorable`，裸 append 会让该会话下次加载被持久化层拒绝（见 AGENTS.md
 * 「会话事件的 alpha.5 约束」）。门保持自适应：未来宿主收录 `memory/*` 后自动开启；
 * 未收录时返回 `'skipped-unknown-type'` 并**恰好告警一次**，审计链由审批 seam
 * （approval/asked + approval/decided）与插件审计表承担。
 * @param {{append?: (type: string, data: object) => unknown} | null | undefined} session - Session。
 * @param {string} type - 事件类型。
 * @param {object} data - 载荷。
 * @returns {'appended' | 'skipped-unknown-type' | 'no-session'} 三态结果。
 */
function maybeAppendSessionEvent(session, type, data) {
  if (session === undefined || session === null) return 'no-session'
  // 逐类型判定：宿主可能只收录了部分 memory/* 词汇，不能用一个开关代替。
  if (!KNOWN_SESSION_EVENT_TYPES.has(type)) {
    if (!auditSkipWarned) {
      auditSkipWarned = true
      console.warn(
        'dsh-memento: 宿主未收录 memory/* 会话事件（KNOWN_SESSION_EVENT_TYPES 不含该词汇，'
        + '且 Session.append 无法为非 surface 类型盖 ignorable 标记），审计事件不落盘；'
        + '审计链由审批 seam（approval/asked + approval/decided）与插件审计表承担。'
        + '（0.2.1-alpha.2 起宿主新增了 plugin:<name>/* 命名空间的 appendPluginRecord 写入器，'
        + '但宿主 README 明文禁止仓外插件调用，且强制 plugin: 前缀无法表达 memory/*，故本门继续关闭。）',
      )
    }
    return 'skipped-unknown-type'
  }
  session.append(type, data)
  return 'appended'
}

/**
 * 写路径的会话审计门是否开启——宿主已知 `memory/added` 才算开启。
 * `/memory audit` 用它决定是否附上「会话日志侧审计缺口」提示（缺口必须可见）；
 * 派发端 `maybeAppendSessionEvent` 仍逐类型判定，二者读同一份已知集合。
 * @returns {boolean} true = 写路径的 append 会真的落盘。
 */
function sessionAuditGateOpen() {
  return KNOWN_SESSION_EVENT_TYPES.has(SESSION_EVENTS.added)
}

/**
 * 从审批载荷中取出「本次写入的新内容」，供 auto 下的指令注入/密钥形态检测。
 * replace/consolidate 的载荷同时携带旧条目全文（approve-what-you-see），只检测
 * 新文本，避免删除或清理已污染条目时被旧内容反复升级审批；remove 不引入新内容。
 * @param {{action: string, text: string}} parsed - parseWriteReason 的结果。
 * @returns {string} 需要检测的文本。
 */
function newContentOfWrite(parsed) {
  if (parsed.action === 'remove') return ''
  const marker = parsed.action === 'replace'
    ? '\n\nto:\n'
    : parsed.action === 'consolidate'
      ? '\nnew text: '
      : null
  if (marker === null) return parsed.text
  const at = parsed.text.lastIndexOf(marker)
  return at === -1 ? parsed.text : parsed.text.slice(at + marker.length)
}

/**
 * ctx.memory 服务（Service Definition 实现）。
 * 协议写语义（预算预检 → 审批 → 预算复审 → 落盘 → 审计）在 lib/protocol.mjs 的
 * MemoryProtocolCore 里——协议与实现分离，协议部分零 DSH 依赖；本类只注入两件
 * DSH 专属物：审批传输（ctx.approval）与会话事件派发（memory/* 词汇的已知类型
 * 自适应门）。读方法无审批；禁用时本服务整体不存在。
 */
export class MemoryService extends MemoryProtocolCore {
  /**
   * @param {ServiceDeps} deps - {store, budgets, writePolicy, writePolicies, unattendedWrites, maxEntriesPerQuery, commandListLimit, commandAuditLimit, language, approval, sourceLabel}。
   */
  constructor(deps) {
    // 无人值守开关与粒度写策略的实时引用：热更新由 onChange 就地对账（见 apply）。
    const unattended = {
      on: deps.unattendedWrites === true,
      writePolicy: deps.writePolicy,
      writePolicies: deps.writePolicies ?? {},
      approval: deps.approval,
    }
    super({
      store: deps.store,
      budgets: deps.budgets,
      writePolicy: deps.writePolicy,
      defaultQueryLimit: deps.maxEntriesPerQuery,
      sourceLabel: deps.sourceLabel,
      ...(deps.resolveAgentKey === undefined ? {} : { resolveAgentKey: deps.resolveAgentKey }),
      // unattendedWrites=true：插件层按 writePolicy 自决（不经审批 seam，面向 never/headless）；
      // 否则沿用审批门（ctx.approval.request，waterfall answerer 按 writePolicy 裁决）。
      gate: (payload, write) => {
        if (!unattended.on) return askApproval(unattended.approval, /** @type {WritePayload} */ (payload), write)
        const p = /** @type {WritePayload} */ (payload)
        const effective = resolveWritePolicy(unattended.writePolicies, unattended.writePolicy, p.track, p.scope, p.source)
        // SEC-2 语义保持：auto 下命中"明显指令注入/密钥形态"时本应升级为人工复核，
        // 而无人值守部署没有人类可问 ⇒ 失败封闭。绝不因为关掉审批 seam 就连内容
        // 形态升级一起关掉（那是审批门不可绕过红线的第二道防线）。
        if (effective === 'auto' && inspectMemoryText(newContentOfWrite(p)).length > 0) {
          return Promise.reject(new WriteDeniedError('rejected',
            'unattendedWrites cannot escalate a suspicious write to human review; content matched the instruction-injection/secret inspection. '
            + 'Rewrite the entry, or approve it interactively with unattendedWrites:false.'))
        }
        return Promise.resolve(decideUnattendedWrite(effective))
      },
      emit: (session, type, data) => maybeAppendSessionEvent(session, type, data),
    })
    this.commandListLimit = deps.commandListLimit
    this.commandAuditLimit = deps.commandAuditLimit
    this.language = deps.language
    this.unattendedState = unattended
    this.proposals = deps.proposals
    this.sharedUserGlobals = deps.sharedUserGlobals === true
    this.notify = deps.notify ?? (() => {})
  }

  /**
   * 成功写后的 Cordis 通知。监听者异常不能反向破坏已经提交的写/审批结果。
   * @param {import('./types.js').MemoryChangeEvent} change - 变更描述。
   * @returns {void}
   */
  #notifyChange(change) {
    try {
      this.notify(change)
    } catch (error) {
      console.warn(`dsh-memento: memory/changed listener failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * user/user-global 的可选共享策略：Config.sharedUserGlobals=true 且调用方没有显式
   * agentKey 时，写入共享层（agentKey=''）而不是当前 preset 层。显式 agentKey 永远优先。
   * @param {any} input - 写/提案输入。
   * @returns {any} 可能带 agentKey:'' 的输入。
   */
  #sharedPolicy(input) {
    if (!this.sharedUserGlobals) return input
    if (input.track !== 'user' || input.scope !== 'user-global') return input
    if (input.agentKey !== undefined) return input
    return { ...input, agentKey: '' }
  }

  /**
   * 成功新增条目（审批门仍由 MemoryProtocolCore 内部强制）。
   * @param {object} input - MemoryEntryInput。
   * @param {import('./types.js').MemoryWriteContext} write - 写上下文。
   * @returns {Promise<{entry: MemoryEntry, usage: {track: string, scope: string, used: number, limit: number}}>}。
   */
  async add(input, write) {
    const result = await super.add(this.#sharedPolicy(input), write)
    this.#notifyChange({ action: 'add', entry: result.entry, sessionId: sessionIdOf(write) })
    return result
  }

  /**
   * 成功替换条目。
   * @param {object} input - replace 输入。
   * @param {import('./types.js').MemoryWriteContext} write - 写上下文。
   * @returns {Promise<{previous: MemoryEntry, entry: MemoryEntry, usage: {track: string, scope: string, used: number, limit: number}}>}。
   */
  async replace(input, write) {
    const result = await super.replace(this.#sharedPolicy(input), write)
    this.#notifyChange({ action: 'replace', previous: result.previous, entry: result.entry, sessionId: sessionIdOf(write) })
    return result
  }

  /**
   * 成功删除条目。
   * @param {object} input - remove 输入。
   * @param {import('./types.js').MemoryWriteContext} write - 写上下文。
   * @returns {Promise<{entry: MemoryEntry, usage: {track: string, scope: string, used: number, limit: number}}>}。
   */
  async remove(input, write) {
    const result = await super.remove(this.#sharedPolicy(input), write)
    this.#notifyChange({ action: 'remove', entry: result.entry, sessionId: sessionIdOf(write) })
    return result
  }

  /**
   * 成功整合条目。
   * @param {object} input - consolidate 输入。
   * @param {import('./types.js').MemoryWriteContext} write - 写上下文。
   * @returns {Promise<{removed: MemoryEntry[], entry: MemoryEntry, usage: {track: string, scope: string, used: number, limit: number}}>}。
   */
  async consolidate(input, write) {
    const result = await super.consolidate(this.#sharedPolicy(input), write)
    this.#notifyChange({ action: 'consolidate', removed: result.removed, entry: result.entry, sessionId: sessionIdOf(write) })
    return result
  }

  /**
   * 成功批量 seed。
   * @param {object[]} inputs - 条目输入。
   * @param {import('./types.js').MemoryWriteContext} write - 写上下文。
   * @returns {Promise<{added: number, entries: MemoryEntry[]}>}。
   */
  async seed(inputs, write) {
    const normalized = Array.isArray(inputs) ? inputs.map((input) => this.#sharedPolicy(input)) : inputs
    const windowOpt = /** @type {{ window?: BatchImportApprovalWindow }} */ (write)?.window
    const batchWindow = windowOpt instanceof BatchImportApprovalWindow
      ? windowOpt
      : (Array.isArray(normalized) && normalized.length > 0
          ? new BatchImportApprovalWindow({ reason: 'seed', confirmed: true, maxEntries: Math.max(normalized.length, 50) })
          : null)
    if (batchWindow !== null && Array.isArray(normalized)) {
      if (batchWindow.rejected) {
        throw new InvalidInputError(`dsh-memento: batch import approval window was rejected${batchWindow.rejectReason ? `: ${batchWindow.rejectReason}` : ''}`)
      }
      if (batchWindow.isExpired() || batchWindow.closed) {
        throw new InvalidInputError('dsh-memento: batch import approval window is closed or expired')
      }
      if (normalized.length > batchWindow.remaining) {
        throw new InvalidInputError(`dsh-memento: batch import count (${normalized.length}) exceeds approval window remaining (${batchWindow.remaining})`)
      }
      for (const item of normalized) {
        batchWindow.enqueue(item)
      }
    }
    const result = await super.seed(normalized, write)
    if (batchWindow !== null && !(windowOpt instanceof BatchImportApprovalWindow)) {
      for (const entry of result.entries) {
        batchWindow.consumeSlot(entry.id)
      }
      batchWindow.close()
    }
    this.#notifyChange({ action: 'seed', entries: result.entries, sessionId: sessionIdOf(write) })
    return result
  }

  /**
   * 公共提案入口：只登记 pending proposal，不写记忆、不走审批门；批准后才走
   * MemoryProtocolCore 的写方法。其它插件（goal/workflow/外部导入器）可以在这里提交候选。
   * 未传 write 时必须显式给 workspaceKey（scope=workspace）或使用 user-global。
   * @param {{track?: 'user'|'agent', scope?: 'user-global'|'workspace', text?: string, source?: string, workspaceKey?: string, agentKey?: string, tags?: string[], action?: 'add'|'replace'|'remove', targetId?: string | null, targetVersion?: number | null}} input - 提案内容；replace/remove 会从目标条目推导/校验 track、scope、workspaceKey、agentKey 与 targetVersion。
   * @param {import('./types.js').MemoryWriteContext} [write] - 可选写上下文（提供会话作用域与时序）。
   * @returns {MemoryProposal}。
   */
  propose(input, write = undefined) {
    const session = write?.agent?.session ?? undefined
    const action = input.action ?? 'add'
    const target = (action === 'replace' || action === 'remove') && typeof input.targetId === 'string'
      ? this.store.entryById(input.targetId)
      : undefined
    if (action === 'replace' || action === 'remove') {
      if (typeof input.targetId !== 'string' || input.targetId.length === 0) {
        throw new InvalidInputError(`proposal action=${action} requires a targetId`)
      }
      if (target === undefined) {
        throw new InvalidInputError(`proposal target entry ${JSON.stringify(input.targetId)} was not found`)
      }
      if (input.track !== undefined && input.track !== target.track) {
        throw new InvalidInputError(`proposal target is ${target.track}/${target.scope}, not ${input.track}/${input.scope ?? target.scope}`)
      }
      if (input.scope !== undefined && input.scope !== target.scope) {
        throw new InvalidInputError(`proposal target is ${target.track}/${target.scope}, not ${target.track}/${input.scope}`)
      }
      if (input.workspaceKey !== undefined && input.workspaceKey !== target.workspaceKey) {
        throw new InvalidInputError('proposal target is in a different workspaceKey')
      }
      if (input.agentKey !== undefined && input.agentKey !== target.agentKey) {
        throw new InvalidInputError('proposal target is in a different agentKey')
      }
      if (input.targetVersion !== undefined && input.targetVersion !== null && input.targetVersion !== target.version) {
        throw new VersionConflictError({ id: target.id, expectedVersion: input.targetVersion, actualVersion: target.version })
      }
    }
    const track = target?.track ?? input.track
    const scope = target?.scope ?? input.scope
    if (track === undefined || scope === undefined) {
      throw new InvalidInputError('propose requires track and scope for action=add')
    }
    let workspaceKey = target?.workspaceKey ?? input.workspaceKey ?? (session === undefined ? undefined : workspaceKeyOf(/** @type {string | undefined} */ (session.header?.cwd)))
    const shared = action === 'add'
      && this.sharedUserGlobals === true
      && track === 'user'
      && scope === 'user-global'
      && input.agentKey === undefined
    let agentKey = input.agentKey
    if (action === 'add' && agentKey === undefined && session !== undefined) {
      if (typeof this.resolveAgentKey === 'function') {
        const resolved = this.resolveAgentKey(session)
        if (typeof resolved === 'string') agentKey = resolved
      }
      if (agentKey === undefined) agentKey = agentKeyOf(/** @type {string | undefined} */ (session.header?.agentPreset))
    }
    if (action === 'add' && scope === 'workspace' && (typeof workspaceKey !== 'string' || workspaceKey.length === 0)) {
      throw new InvalidInputError('propose with scope=workspace requires a session or an explicit workspaceKey')
    }
    if (target !== undefined) {
      workspaceKey = target.workspaceKey
      agentKey = target.agentKey
    }
    if (shared) agentKey = ''
    const proposalText = action === 'remove' && (typeof input.text !== 'string' || input.text.trim().length === 0)
      ? /** @type {string} */ (target?.text ?? '')
      : input.text
    const created = capturePendingProposal(this.store, this.proposals, {
      track,
      scope,
      text: proposalText,
      tags: input.tags,
      action: input.action,
      targetId: input.targetId,
      targetVersion: target === undefined ? input.targetVersion : target.version,
      source: input.source ?? this.sourceLabel,
      ...(workspaceKey === undefined ? {} : { workspaceKey }),
      ...(agentKey === undefined ? {} : { agentKey }),
    })
    this.#notifyChange({ action: 'propose', proposal: created, sessionId: sessionIdOf(write) })
    return created
  }
}

/** 工具结果里的固定错误形状（schema additionalProperties:false 需要显式字段）。 */
function toToolError(/** @type {unknown} */ error) {
  if (error instanceof MemoryError) {
    const { code, message, ...details } = error.toPublic()
    return {
      code,
      message,
      ...(details.outcome === undefined ? {} : { outcome: details.outcome }),
      ...(details.used === undefined ? {} : { usage: { track: details.track, scope: details.scope, used: details.used, limit: details.limit } }),
      ...(details.candidates === undefined ? {} : { candidates: details.candidates }),
      ...(details.sample === undefined ? {} : { sample: details.sample }),
    }
  }
  return { code: 'INTERNAL', message: error instanceof Error ? error.message : String(error) }
}

/** 记忆工具描述：内嵌 Save/Skip 行为指引（学 Hermes 官方 memory.md 清单）。en 为源文，zh 为对应译文。 */
const MEMORY_TOOL_DESCRIPTION = {
  en: [
    'Read and write the bounded, layered, approval-gated cross-session memory store (dsh-memento).',
    '',
    'Tracks: "user" holds facts about the user (preferences, communication style, landmines, corrections); "agent" holds environment facts, project conventions, lessons learned, and completed-work summaries. Layers: "user-global" applies to every workspace; "workspace" applies only to the current working directory.',
    '',
    'Each track/layer pair has a hard character budget (shown in the session memory snapshot header). A write that would exceed it FAILS with a structured error carrying current usage and the limit — consolidate or remove entries, then retry. Never truncate or silently drop content.',
    '',
    'SAVE: user preferences and corrections; environment facts and project conventions; lessons learned from mistakes; summaries of completed work; anything the user explicitly asks you to remember.',
    'SKIP: trivial or re-derivable facts; encyclopedia knowledge a fresh search can answer; large data dumps or logs; one-off file paths; content already available in the current workspace.',
    '',
    'Writes (add/replace/remove/consolidate) require approval under the configured policy and are audited; reads (query) are free. replace/remove target an entry by a UNIQUE case-insensitive substring — an ambiguous match fails with the candidate list, so use a longer substring. consolidate merges 1..20 existing entries (unique substrings) into ONE new entry with a single approval and one atomic write — use it when a layer is over budget. Each session receives a frozen snapshot of current memory at startup; the snapshot never changes mid-session.',
  ].join('\n'),
  zh: [
    '读写有界、分层、带审批门、可审计的跨会话记忆库（dsh-memento）。',
    '',
    '轨道："user" 存用户相关事实（偏好、沟通风格、雷区、纠正）；"agent" 存环境事实、项目约定、教训与已完成工作总结。层："user-global" 对所有工作区生效；"workspace" 只对当前工作目录生效。',
    '',
    '每对轨道/层有硬字符预算（显示在会话记忆快照头部）。会超限的写入以结构化错误失败（携带当前用量与上限）——整合或删除条目后重试。绝不截断、绝不静默丢弃内容。',
    '',
    '应存（SAVE）：用户偏好与纠正；环境事实与项目约定；犯错得到的教训；已完成工作总结；用户明确要求记住的内容。',
    '应跳过（SKIP）：琐碎或可再推导的事实；重新搜索即可回答的百科知识；大数据转储或日志；一次性文件路径；当前工作区已有的内容。',
    '',
    '写（add/replace/remove/consolidate）需按配置策略审批并落审计；读（query）免费。replace/remove 用唯一大小写不敏感子串定位——歧义时报候选清单，请用更长子串。consolidate 以一次审批 + 一次原子写把 1..20 条整合为一条——层超预算时使用。每个会话启动时获得当前记忆的冻结快照；会话内快照不变。',
  ].join('\n'),
}

/** 记忆工具参数描述（双语）。 */
const MEMORY_TOOL_PARAMETERS = {
  en: {
    action: 'add = insert a new entry; replace = rewrite one existing entry; remove = delete one existing entry; consolidate = merge 1..20 existing entries into one new entry (single approval, atomic); query = case-insensitive search: a single term matches as a substring, multiple (whitespace/CJK-separated) terms must ALL appear in any order; propose = queue a pending memory proposal (kind "manual") to be approved/dismissed later — use where native auto-compaction is unavailable.',
    track: 'Memory track. Defaults to "user". user = facts about the user; agent = environment/project facts and conventions.',
    scope: 'Layer. Defaults to "workspace". user-global applies to every workspace; workspace applies only to this working directory.',
    text: 'add/replace: the exact entry text. query: single term = case-insensitive substring; multiple terms = all must appear (order-independent).',
    match: 'replace/remove: a UNIQUE case-insensitive substring of the existing entry to target.',
    id: 'replace/remove: exact entry id to target (takes precedence over match). query: fetch only this id.',
    expectedVersion: 'replace/remove: optimistic concurrency guard; fail with VERSION_CONFLICT if the entry version differs.',
    includeId: 'query: include entry ids and versions in the rendered text for follow-up id/version writes.',
    proposalAction: 'propose: add (default) queues a new entry; replace/remove queue an action targeting id (with optional expectedVersion) for approval.',
    matches: 'consolidate: 1..20 UNIQUE case-insensitive substrings of the entries to merge into the new text.',
    limit: 'query: maximum entries to return (default 20; hard-capped at 1000).',
    tags: 'Optional short labels for the entry (e.g. ["project-x", "decision"]). At most 16 tags, each at most 32 characters; applies to add/replace/consolidate.',
  },
  zh: {
    action: 'add = 新增一条；replace = 改写一条既有条目；remove = 删除一条既有条目；consolidate = 把 1..20 条既有条目整合为一条新条目（单次审批、原子执行）；query = 对既有条目的检索：单词按子串匹配，多词（空格/CJK 分隔）要求全部出现、顺序无关；propose = 登记一条待审批提案（kind "manual"），稍后审批/驳回——用于原生自动压缩不可用的环境。',
    track: '记忆轨道。默认 "user"。user = 用户相关事实；agent = 环境/项目事实与约定。',
    scope: '层。默认 "workspace"。user-global 对所有工作区生效；workspace 只对当前工作目录生效。',
    text: 'add/replace：完整条目文本。query：单词按子串；多词要求全部出现（顺序无关）、大小写不敏感。',
    match: 'replace/remove：目标条目的唯一大小写不敏感子串。',
    id: 'replace/remove：按精确条目 id 定位（优先于 match）；query：只查该 id。',
    expectedVersion: 'replace/remove：乐观并发保护；条目版本不符时以 VERSION_CONFLICT 失败。',
    includeId: 'query：在渲染文本中带上条目 id 与版本，便于后续按 id/version 写入。',
    proposalAction: 'propose：add（默认）登记新条目；replace/remove 登记针对 id（可带 expectedVersion）的待审批动作。',
    matches: 'consolidate：要并入新文本的 1..20 个唯一大小写不敏感子串。',
    limit: 'query：最多返回条数（默认 20；硬钳 1000）。',
    tags: '可选短标签（如 ["project-x", "decision"]）。最多 16 个、每个最多 32 字符；用于 add/replace/consolidate。',
  },
}

/**
 * memory 工具定义（Consumer）。execute 尊重 exec.signal；领域失败返回
 * ok:false + 结构化 error，基础设施失败才抛出（isError）。
 * @param {MemoryService} service - ctx.memory。
 * @param {'en'|'zh'} [language] - 'en' | 'zh'。
 * @param {import('@deepseek-ai/cordis').Context} [ctx] - Cordis 上下文（解析当前 agentPreset projection）。
 * @returns {object} 工具定义。
 */
export function makeMemoryTool(service, language = 'en', ctx = undefined) {
  const parameters = MEMORY_TOOL_PARAMETERS[language] ?? MEMORY_TOOL_PARAMETERS.en
  return defineTool({
    name: 'memory',
    description: MEMORY_TOOL_DESCRIPTION[language] ?? MEMORY_TOOL_DESCRIPTION.en,
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['add', 'replace', 'remove', 'consolidate', 'query', 'propose'],
        description: parameters.action,
      },
      track: {
        type: 'string',
        enum: ['user', 'agent'],
        description: parameters.track,
      },
      scope: {
        type: 'string',
        enum: ['user-global', 'workspace'],
        description: parameters.scope,
      },
      text: {
        type: 'string',
        description: parameters.text,
      },
      match: {
        type: 'string',
        description: parameters.match,
      },
      id: {
        type: 'string',
        description: parameters.id,
      },
      expectedVersion: {
        type: 'integer',
        description: parameters.expectedVersion,
      },
      includeId: {
        type: 'boolean',
        description: parameters.includeId,
      },
      proposalAction: {
        type: 'string',
        enum: ['add', 'replace', 'remove'],
        description: parameters.proposalAction,
      },
      matches: {
        type: 'array',
        items: { type: 'string' },
        description: parameters.matches,
      },
      limit: {
        type: 'integer',
        description: parameters.limit,
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: parameters.tags,
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', required: true, enum: ['add', 'replace', 'remove', 'consolidate', 'query', 'propose'] },
          ok: { type: 'boolean', required: true },
          entry: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true },
              track: { type: 'string', required: true },
              scope: { type: 'string', required: true },
              text: { type: 'string', required: true },
              source: { type: 'string', required: true },
              tags: { type: 'array', items: { type: 'string' }, required: true },
              version: { type: 'integer', required: true },
              sessionId: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
            },
          },
          removed: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                text: { type: 'string', required: true },
              },
            },
          },
          previous: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true },
              text: { type: 'string', required: true },
            },
          },
          proposal: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true },
              kind: { type: 'string', required: true },
              track: { type: 'string', required: true },
              scope: { type: 'string', required: true },
              action: { type: 'string', required: true, enum: ['add', 'replace', 'remove'] },
              tags: { type: 'array', items: { type: 'string' }, required: true },
              status: { type: 'string', required: true },
            },
          },
          entries: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                track: { type: 'string', required: true },
                scope: { type: 'string', required: true },
                text: { type: 'string', required: true },
                source: { type: 'string', required: true },
                tags: { type: 'array', items: { type: 'string' }, required: true },
                version: { type: 'integer', required: true },
                sessionId: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
              },
            },
          },
          total: { type: 'integer' },
          truncated: { type: 'boolean' },
          usage: {
            type: 'object',
            additionalProperties: false,
            properties: {
              track: { type: 'string', required: true },
              scope: { type: 'string', required: true },
              used: { type: 'integer', required: true },
              limit: { type: 'integer', required: true },
            },
          },
          error: {
            type: 'object',
            additionalProperties: false,
            properties: {
              code: { type: 'string', required: true },
              message: { type: 'string', required: true },
              outcome: { type: 'string' },
              usage: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  track: { type: 'string', required: true },
                  scope: { type: 'string', required: true },
                  used: { type: 'integer', required: true },
                  limit: { type: 'integer', required: true },
                },
              },
              candidates: { type: 'integer' },
              sample: { type: 'array', items: { type: 'string' } },
            },
          },
        },
      },
      render: renderMemoryResult,
    },
    isConcurrencySafe: (/** @type {{action?: string}} */ args) => args?.action === 'query',
    execute: /** @type {(args: any, exec: any) => Promise<any>} */ (async (args, exec) => {
      exec.signal.throwIfAborted()
      const write = {
        agent: exec.agent,
        ...(exec.callId === undefined ? {} : { callId: exec.callId }),
        signal: exec.signal,
      }
      try {
        switch (args.action) {
          case 'query': {
            const scope = sessionScope(ctx, exec.agent?.session)
            const result = service.query(
              {
                ...(args.track === undefined ? {} : { track: args.track }),
                ...(args.scope === undefined ? {} : { scope: args.scope }),
                ...(args.text === undefined ? {} : { text: args.text }),
                ...(args.id === undefined ? {} : { id: args.id }),
                ...(args.tags === undefined ? {} : { tags: args.tags }),
                ...(args.limit === undefined ? {} : { limit: args.limit }),
              },
              {
                sessionId: exec.agent?.session?.id,
                session: exec.agent?.session,
                // 会话内读按可见集过滤（共享 + 本 agent + 本 cwd 工作区），与冻结快照同一语义。
                agentKey: scope.agentKey,
                workspaceKey: scope.workspaceKey,
              },
            )
            return {
              action: 'query',
              ok: true,
              entries: result.entries.map(publicEntry),
              total: result.total,
              truncated: result.truncated,
            }
          }
          case 'add': {
            const result = await service.add(
              {
                track: args.track ?? 'user',
                scope: args.scope ?? 'workspace',
                text: args.text,
                source: 'memory-tool',
                ...(args.tags === undefined ? {} : { tags: args.tags }),
              },
              write,
            )
            return { action: 'add', ok: true, entry: publicEntry(result.entry), usage: result.usage }
          }
          case 'replace': {
            const result = await service.replace(
              {
                track: args.track ?? 'user',
                scope: args.scope ?? 'workspace',
                ...(args.id === undefined ? { match: args.match } : { id: args.id }),
                ...(args.expectedVersion === undefined ? {} : { expectedVersion: args.expectedVersion }),
                text: args.text,
                source: 'memory-tool',
                ...(args.tags === undefined ? {} : { tags: args.tags }),
              },
              write,
            )
            return {
              action: 'replace',
              ok: true,
              entry: publicEntry(result.entry),
              previous: { id: result.previous.id, text: result.previous.text },
              usage: result.usage,
            }
          }
          case 'remove': {
            const result = await service.remove(
              {
                track: args.track ?? 'user',
                scope: args.scope ?? 'workspace',
                ...(args.id === undefined ? { match: args.match } : { id: args.id }),
                ...(args.expectedVersion === undefined ? {} : { expectedVersion: args.expectedVersion }),
              },
              write,
            )
            return { action: 'remove', ok: true, entry: publicEntry(result.entry), usage: result.usage }
          }
          case 'consolidate': {
            const result = await service.consolidate(
              {
                track: args.track ?? 'user',
                scope: args.scope ?? 'workspace',
                matches: args.matches,
                text: args.text,
                source: 'memory-tool',
                ...(args.tags === undefined ? {} : { tags: args.tags }),
              },
              write,
            )
            return {
              action: 'consolidate',
              ok: true,
              entry: publicEntry(result.entry),
              removed: result.removed.map((old) => ({ id: old.id, text: old.text })),
              usage: result.usage,
            }
          }
          case 'propose': {
            const proposalAction = args.proposalAction ?? 'add'
            const created = service.propose({
              ...(args.track === undefined ? (proposalAction === 'add' ? { track: 'agent' } : {}) : { track: args.track }),
              ...(args.scope === undefined ? (proposalAction === 'add' ? { scope: 'workspace' } : {}) : { scope: args.scope }),
              text: args.text,
              source: 'memory-tool',
              action: proposalAction,
              targetId: args.id,
              targetVersion: args.expectedVersion,
              ...(args.tags === undefined ? {} : { tags: args.tags }),
            }, write)
            return {
              action: 'propose',
              ok: true,
              proposal: {
                id: created.id,
                kind: created.kind,
                track: created.track,
                scope: created.scope,
                action: created.action,
                tags: created.tags,
                status: created.status,
              },
            }
          }
          default: {
            throw new InvalidInputError(`unknown memory action ${JSON.stringify(args.action)}`)
          }
        }
      } catch (error) {
        if (error instanceof MemoryError) {
          return { action: args.action, ok: false, error: toToolError(error) }
        }
        throw error
      }
    }),
  })
}

/** 工具结果里的公开条目投影（只带声明过的字段）。 */
function publicEntry(/** @type {MemoryEntry} */ entry) {
  return {
    id: entry.id,
    track: entry.track,
    scope: entry.scope,
    text: entry.text,
    source: entry.source,
    tags: entry.tags,
    version: entry.version,
    sessionId: entry.sessionId,
  }
}

/**
 * 工具结果渲染（纯函数）。
 * @param {{includeId?: boolean}} args - 调用参数（includeId 控制是否渲染 id/version）。
 * @param {object} value - 规范 JSON 结果。
 * @returns {Array<{type: 'text', text: string}>} 模型可见文本。
 */
export function renderMemoryResult(/** @type {{includeId?: boolean}} */ args, /** @type {MemoryToolValue} */ value) {
  if (!value.ok) {
    return [{ type: 'text', text: `memory ${value.action} failed: ${value.error.message}` }]
  }
  switch (value.action) {
    case 'query':
      return [{
        type: 'text',
        text: value.entries.length === 0
          ? 'memory query: no entries matched'
          : `memory query: ${value.entries.length} match${value.entries.length === 1 ? '' : 'es'}${value.truncated ? ` (of ${value.total} total; refine the filter for more)` : ''}\n${value.entries.map((entry) => `- [${entry.track}/${entry.scope}]${args?.includeId === true ? ` id=${entry.id} v${entry.version}` : ''} ${entry.text}`).join('\n')}`,
      }]
    case 'add':
      return [{ type: 'text', text: `memory entry added (${value.entry.track}/${value.entry.scope}): ${value.entry.text}\nbudget: ${value.usage.used}/${value.usage.limit} chars used` }]
    case 'replace':
      return [{ type: 'text', text: `memory entry replaced (${value.entry.track}/${value.entry.scope}): ${value.entry.text}\nbudget: ${value.usage.used}/${value.usage.limit} chars used` }]
    case 'remove':
      return [{ type: 'text', text: `memory entry removed (${value.entry.track}/${value.entry.scope}): ${value.entry.text}\nbudget: ${value.usage.used}/${value.usage.limit} chars used` }]
    case 'consolidate':
      return [{ type: 'text', text: `memory entries consolidated (${value.entry.track}/${value.entry.scope}): ${value.removed.length} removed → ${value.entry.text}\nbudget: ${value.usage.used}/${value.usage.limit} chars used` }]
    case 'propose':
      return [{ type: 'text', text: `memory proposal queued (${value.proposal.track}/${value.proposal.scope}) [${value.proposal.id}]: approve with /memory proposals approve ${value.proposal.id} or dismiss with /memory proposals dismiss ${value.proposal.id}` }]
    default:
      return [{ type: 'text', text: `memory ${value.action}: ok` }]
  }
}

/**
 * 按 Config.storageBackend 打开 Store：sqlite 主路径或 JSON 单文档后端。
 * @param {string} dbPath - Config.dbPath。
 * @param {'sqlite'|'json'} backend - Config.storageBackend。
 * @param {{retentionDays?: number}} options - 审计保留天数。
 * @returns {StoreHandle} Store 句柄。
 */
function openStoreForConfig(dbPath, backend, options) {
  const resolved = resolveDbPath(dbPath, process.env.DSH_HOME, backend)
  if (backend === 'json') {
    return /** @type {StoreHandle} */ (openJsonMemoryStore(resolved, options))
  }
  if (resolved !== ':memory:' && existsSync(resolved) && statSync(resolved).isDirectory()) {
    return /** @type {StoreHandle} */ (openJsonMemoryStore(`${resolved}.json`, options))
  }
  try {
    return openMemoryStore(resolved, options)
  } catch (error) {
    const code = error && typeof error === 'object' ? /** @type {{ code?: string }} */ (error).code : ''
    if (code === 'ERR_UNKNOWN_BUILTIN_MODULE') {
      return /** @type {StoreHandle} */ (openJsonMemoryStore(`${resolved}.json`, options))
    }
    throw error
  }
}

/**
 * 插件挂载。enabled:false 时不注册任何东西（工具/注入/服务/审批 answerer
 * 整体消失，不留半残状态）；库损坏/迁移失败/非法配置在加载期响亮抛错（S5）。
 * 缺省字段在此显式补默认（与 Config schema 的默认值同源，DEFAULT_* 常量）。
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis 上下文。
 * @param {object} config - 插件配置（cordis loader 已套 schema 默认值）。
 */
/**
 * 补默认后的运行时配置（组合层与 settings 解析层同形）。
 * @typedef {object} MemoryRuntimeValues
 * @property {boolean} enabled
 * @property {string} dbPath
 * @property {'sqlite'|'json'} storageBackend
 * @property {{user: {userGlobal: number, workspace: number}, agent: {userGlobal: number, workspace: number}}} budgets
 * @property {'ask'|'auto'|'off'} writePolicy
 * @property {Record<string, 'ask'|'auto'|'off'>} writePolicies
 * @property {boolean} unattendedWrites
 * @property {boolean} sharedUserGlobals
 * @property {'en'|'zh'} language
 * @property {number} snapshotOrder
 * @property {'system'|'context'} snapshotDelivery
 * @property {'frozen'|'live'|'delta'} snapshotRefresh
 * @property {number} snapshotContextOrder
 * @property {number} snapshotDeltaMaxChars
 * @property {number} maxEntriesPerQuery
 * @property {number} commandListLimit
 * @property {number} commandAuditLimit
 * @property {{historyLimitDefault: number, snippetCap: number, snippetChars: number, windowDays: number, historyScope: 'workspace'|'global', historyAgents: 'all'|'current', taskAware: boolean, taskRecallLimit: number, taskRecallMaxChars: number}} recall
 * @property {{vector: boolean, embeddingId: string}} retrieval
 * @property {number} panelEntriesLimit
 * @property {number} panelAuditLimit
 * @property {number} auditRetentionDays
 * @property {{enabled: boolean, maxChars: number, maxPending: number, sources: {goal: boolean, teamTask: boolean, workflow: boolean, feedback: boolean}}} proposals
 * @property {{enabled: boolean}} panel
 * @property {import('./lib/retrieval.mjs').RetrievalProvider | null} [retriever] - 当前向量检索器（vector 开启且探测到 embedding 时非空；运行面非配置面）。
 */
/**
 * 组合配置补默认（与 SettingsSchema 默认值同源，SHARED_CONFIG_FIELDS / DEFAULT_*）。
 * @param {PluginConfig} config - cordis loader 传入的插件配置。
 * @returns {MemoryRuntimeValues} 完整配置。
 */
function resolveComposed(config) {
  return {
    enabled: config.enabled ?? true,
    dbPath: config.dbPath ?? '',
    storageBackend: /** @type {'sqlite'|'json'} */ (config.storageBackend ?? 'sqlite'),
    budgets: {
      user: {
        userGlobal: config.budgets?.user?.userGlobal ?? DEFAULT_BUDGETS.user.userGlobal,
        workspace: config.budgets?.user?.workspace ?? DEFAULT_BUDGETS.user.workspace,
      },
      agent: {
        userGlobal: config.budgets?.agent?.userGlobal ?? DEFAULT_BUDGETS.agent.userGlobal,
        workspace: config.budgets?.agent?.workspace ?? DEFAULT_BUDGETS.agent.workspace,
      },
    },
    writePolicy: /** @type {'ask'|'auto'|'off'} */ (config.writePolicy ?? 'ask'),
    writePolicies: /** @type {Record<string, 'ask'|'auto'|'off'>} */ (config.writePolicies ?? {}),
    unattendedWrites: config.unattendedWrites ?? false,
    sharedUserGlobals: config.sharedUserGlobals ?? false,
    language: config.language ?? 'en',
    snapshotOrder: config.snapshotOrder ?? DEFAULT_SNAPSHOT_ORDER,
    snapshotDelivery: /** @type {'system'|'context'} */ (config.snapshotDelivery ?? DEFAULT_SNAPSHOT_DELIVERY),
    snapshotRefresh: /** @type {'frozen'|'live'|'delta'} */ (config.snapshotRefresh ?? DEFAULT_SNAPSHOT_REFRESH),
    snapshotContextOrder: config.snapshotContextOrder ?? DEFAULT_SNAPSHOT_CONTEXT_ORDER,
    snapshotDeltaMaxChars: config.snapshotDeltaMaxChars ?? 2000,
    maxEntriesPerQuery: config.maxEntriesPerQuery ?? 20,
    commandListLimit: config.commandListLimit ?? 50,
    commandAuditLimit: config.commandAuditLimit ?? 10,
    recall: {
      historyLimitDefault: config.recall?.historyLimitDefault ?? 8,
      snippetCap: config.recall?.snippetCap ?? 5,
      snippetChars: config.recall?.snippetChars ?? 300,
      windowDays: config.recall?.windowDays ?? 30,
      historyScope: /** @type {'workspace'|'global'} */ (config.recall?.historyScope ?? 'workspace'),
      historyAgents: /** @type {'all'|'current'} */ (config.recall?.historyAgents ?? 'all'),
      taskAware: config.recall?.taskAware ?? false,
      taskRecallLimit: config.recall?.taskRecallLimit ?? 3,
      taskRecallMaxChars: config.recall?.taskRecallMaxChars ?? 800,
    },
    retrieval: {
      vector: config.retrieval?.vector ?? false,
      embeddingId: config.retrieval?.embeddingId ?? 'fake-hash',
    },
    panelEntriesLimit: config.panelEntriesLimit ?? 200,
    panelAuditLimit: config.panelAuditLimit ?? 20,
    auditRetentionDays: config.auditRetentionDays ?? 0,
    proposals: {
      enabled: config.proposals?.enabled ?? true,
      maxChars: config.proposals?.maxChars ?? 2000,
      maxPending: config.proposals?.maxPending ?? 8,
      sources: {
        goal: config.proposals?.sources?.goal ?? false,
        teamTask: config.proposals?.sources?.teamTask ?? false,
        workflow: config.proposals?.sources?.workflow ?? false,
        feedback: config.proposals?.sources?.feedback ?? false,
      },
    },
    panel: { enabled: config.panel?.enabled ?? true },
  }
}

/**
 * 运行时值的业务校验（schema 之外的整数/枚举约束）。apply 加载期与 settings
 * namespace 的 validate hook 共用同一函数：面板保存非法值在写入路径即被拒绝，
 * 存量非法在注册路径响亮失败——绝不静默收下。
 * @param {MemoryRuntimeValues} values - 补默认后的完整配置。
 */
function validateMemoryConfig(values) {
  const budgetCheck = validateBudgets(values.budgets)
  if (!budgetCheck.ok) throw new InvalidInputError(`dsh-memento config: ${/** @type {{message: string}} */ (budgetCheck).message}`)
  normalizeWritePolicy(values.writePolicy)
  validateWritePolicies(values.writePolicies)
  if (values.language !== 'en' && values.language !== 'zh') {
    throw new InvalidInputError(`dsh-memento config: language must be 'en' or 'zh' (got ${JSON.stringify(values.language)})`)
  }
  if (values.storageBackend !== 'sqlite' && values.storageBackend !== 'json') {
    throw new InvalidInputError(`dsh-memento config: storageBackend must be 'sqlite' or 'json' (got ${JSON.stringify(values.storageBackend)})`)
  }
  if (!Number.isFinite(values.snapshotOrder)) {
    throw new InvalidInputError('dsh-memento config: snapshotOrder must be a finite number')
  }
  if (values.snapshotDelivery !== 'system' && values.snapshotDelivery !== 'context') {
    throw new InvalidInputError(`dsh-memento config: snapshotDelivery must be 'system' or 'context' (got ${JSON.stringify(values.snapshotDelivery)})`)
  }
  if (values.snapshotRefresh !== 'frozen' && values.snapshotRefresh !== 'live' && values.snapshotRefresh !== 'delta') {
    throw new InvalidInputError(`dsh-memento config: snapshotRefresh must be 'frozen', 'live', or 'delta' (got ${JSON.stringify(values.snapshotRefresh)})`)
  }
  if (!Number.isFinite(values.snapshotContextOrder)) {
    throw new InvalidInputError('dsh-memento config: snapshotContextOrder must be a finite number')
  }
  if (!Number.isInteger(values.snapshotDeltaMaxChars) || values.snapshotDeltaMaxChars <= 0) {
    throw new InvalidInputError('dsh-memento config: snapshotDeltaMaxChars must be a positive integer')
  }
  if (!Number.isInteger(values.maxEntriesPerQuery) || values.maxEntriesPerQuery <= 0) {
    throw new InvalidInputError('dsh-memento config: maxEntriesPerQuery must be a positive integer')
  }
  if (!Number.isInteger(values.commandListLimit) || values.commandListLimit <= 0) {
    throw new InvalidInputError('dsh-memento config: commandListLimit must be a positive integer')
  }
  if (!Number.isInteger(values.commandAuditLimit) || values.commandAuditLimit <= 0) {
    throw new InvalidInputError('dsh-memento config: commandAuditLimit must be a positive integer')
  }
  const recallValues = /** @type {Record<string, unknown>} */ (values.recall)
  for (const key of ['historyLimitDefault', 'snippetCap', 'snippetChars', 'windowDays', 'taskRecallLimit', 'taskRecallMaxChars']) {
    const value = recallValues[key]
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      throw new InvalidInputError(`dsh-memento config: recall.${key} must be a positive integer`)
    }
  }
  if (values.recall.historyScope !== 'workspace' && values.recall.historyScope !== 'global') {
    throw new InvalidInputError(`dsh-memento config: recall.historyScope must be 'workspace' or 'global'`)
  }
  if (values.recall.historyAgents !== 'all' && values.recall.historyAgents !== 'current') {
    throw new InvalidInputError(`dsh-memento config: recall.historyAgents must be 'all' or 'current'`)
  }
  if (typeof values.recall.taskAware !== 'boolean') {
    throw new InvalidInputError('dsh-memento config: recall.taskAware must be a boolean')
  }
  if (typeof values.retrieval.embeddingId !== 'string' || values.retrieval.embeddingId.length === 0) {
    throw new InvalidInputError('dsh-memento config: retrieval.embeddingId must be a non-empty string')
  }
  if (!Number.isInteger(values.panelEntriesLimit) || values.panelEntriesLimit <= 0) {
    throw new InvalidInputError('dsh-memento config: panelEntriesLimit must be a positive integer')
  }
  if (!Number.isInteger(values.panelAuditLimit) || values.panelAuditLimit <= 0) {
    throw new InvalidInputError('dsh-memento config: panelAuditLimit must be a positive integer')
  }
  if (!Number.isInteger(values.auditRetentionDays) || values.auditRetentionDays < 0) {
    throw new InvalidInputError('dsh-memento config: auditRetentionDays must be a non-negative integer')
  }
  if (!Number.isInteger(values.proposals.maxChars) || values.proposals.maxChars <= 0) {
    throw new InvalidInputError('dsh-memento config: proposals.maxChars must be a positive integer')
  }
  if (!Number.isInteger(values.proposals.maxPending) || values.proposals.maxPending <= 0) {
    throw new InvalidInputError('dsh-memento config: proposals.maxPending must be a positive integer')
  }
  if (values.panel !== undefined && typeof values.panel.enabled !== 'boolean') {
    throw new InvalidInputError('dsh-memento config: panel.enabled must be a boolean')
  }
}

/**
 * 读取 Loader 交付的实时 config 的普通值。
 *
 * 0.1.7-alpha 线上每个 volatile 字段是一个**实时引用**（`{get()}`）：Loader 把
 * 表单编辑直接提交进这些引用（volatile-only 提交不重挂 fiber），所以每次读都必须
 * 重新解引用——把 config 在 apply 开头冻成一份快照会让此后每一次热编辑都不可见。
 * 旧线（无 `.volatile()`）拿到的是普通对象，原样返回。
 * @param {PluginConfig} config - apply 收到的 config（实时引用或普通值）。
 * @returns {PluginConfig} 普通值 config。
 */
function plainLiveConfig(config) {
  const record = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (config))
  // 只按一个已知的 volatile 字段判定形态：字段集合是本文件自己声明的。
  const anchor = /** @type {{get?: unknown} | undefined} */ (record.language)
  if (typeof anchor?.get !== 'function') return config
  /** @type {Record<string, unknown>} */
  const plain = {}
  for (const [key, value] of Object.entries(record)) {
    plain[key] = typeof (/** @type {{get?: unknown}} */ (value))?.get === 'function'
      ? /** @type {{get: () => unknown}} */ (value).get()
      : value
  }
  return /** @type {PluginConfig} */ (plain)
}

/**
 * 插件挂载。enabled:false 时不注册任何东西（工具/注入/服务/审批 answerer
 * 整体消失，不留半残状态）；库损坏/迁移失败/非法配置在加载期响亮抛错（S5）。
 *
 * 设置面按宿主线形状分派（三条线各自都是官方接口，不自造机制）：
 * - **0.1.7-alpha 起**：注册面消失，namespace = profile entry id，可编辑面 = Config
 *   里标 volatile 的字段。插件只剩一件事——声明「本实例自带设置页」(`auto:false`)，
 *   免得宿主再生成一份重复表单（本插件在 `settings.section` 有自定义卡片）。
 *   形态探测而非版本号：`settings.configure` 在更老的线上不存在。
 * - **0.1.2-rc.1 / 0.1.5-alpha.1 / 0.1.6-0**：`installSection` 是那些宿主上唯一的
 *   注册面，保留原样（模块级 `installSettingsSection` 与类方法 `installSection`
 *   两条发布线的形状分派）。
 *
 * 启动期字段（dbPath/snapshotOrder/auditRetentionDays/retrieval.vector）在 store
 * 打开前就吃到用户层；热字段（writePolicy(s)/language/budgets/proposals/各 limit/
 * panel）随变更即时生效。任何设置服务都不在场（headless）时行为与组合配置一致。
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis 上下文。
 * @param {object} config - 插件配置（cordis loader 已套 schema 默认值）。
 */
export function apply(ctx, /** @type {PluginConfig} */ config = {}) {
  if (!isFiberLive(ctx)) return
  const readLive = () => resolveComposed(plainLiveConfig(config))
  const resolved = readLive()
  if (resolved.enabled === false) return
  validateMemoryConfig(resolved)
  // 运行期可变值容器：设置变更维护；服务缺失时保持组合值。
  /** @type {MemoryRuntimeValues} */
  const live = { ...resolved, retriever: null }
  /** @type {MemoryService | undefined} */
  let service
  let booted = false
  /** 当前 vector 检索器的注册 disposer（null = 未注册）。 */
  /** @type {(() => void) | null} */
  let vectorDisposer = null
  /** 热切换失败的 retrieval 上一次生效值（null = 无失败待回退）。 */
  /** @type {{vector: boolean, embeddingId: string} | null} */
  let rejectedRetrieval = null
  // 自持 disposer 的收尾序列：fiber 卸载时 vector 注册本身随 effect 树回收，本地引用
  // 必须同时清空——否则 HMR 重装或晚到的 settings 回调会二次调用已失效的 disposer。
  ctx.effect(() => () => { vectorDisposer = null }, 'dsh-memento.retrieval.vector.ref')
  /**
   * 当前解析值来源。
   *
   * 0.1.7-alpha 线**恒为实时读**：Loader 把表单编辑提交进 Config 的 volatile 引用，
   * 每次读都重新解引用即可看见（懒读是热生效的全部机制，冻成快照会静默失效）。
   * 旧线在 installSection 接线后改指向 namespace scope（组合层 + 用户层）。
   * @type {() => MemoryRuntimeValues}
   */
  let source = readLive
  const onChange = () => {
    const next = source()
    try {
      validateMemoryConfig(next)
    } catch (error) {
      // 注册路径已挡存量非法；这里是运行期防御：保持旧值并审计留痕。
      if (booted && service !== undefined) {
        service.store.auditAppend({
          action: 'settings-rejected',
          track: null,
          scope: null,
          entryId: null,
          text: error instanceof Error ? error.message : String(error),
          outcome: 'error',
          source: DEFAULT_SOURCE,
          sessionId: null,
        })
      }
      return
    }
    if (!booted) {
      // 真 cordis 下 inject 回调恒为异步 fiber（apply 同步段先完成），此分支
      // 仅在理论同步时序下触达：吸收解析值，启动期字段由下方 booted 路径统一处理。
      Object.assign(live, next)
      return
    }
    // 启动期字段差异逐项检测（比较须在 Object.assign 前，用旧 live 值）。
    /** @type {string[]} */
    const applied = []
    /** @type {string[]} */
    const reloadRequired = []
    if (service !== undefined) {
      if (next.dbPath !== live.dbPath || next.storageBackend !== live.storageBackend || next.auditRetentionDays !== live.auditRetentionDays) {
        // dbPath / auditRetentionDays：重开 store（早期时序=首启应用用户层；运行期=热切换）。
        const reopened = openStoreForConfig(next.dbPath, next.storageBackend, { retentionDays: next.auditRetentionDays })
        const previous = service.store
        service.store = reopened
        store = reopened
        try {
          previous.close()
        } catch {
          // 旧库关闭失败不阻断新库服务：句柄随进程退出释放（WAL 安全）。
        }
        applied.push('dbPath/storageBackend/auditRetentionDays')
      }
      if (next.retrieval.vector !== live.retrieval.vector || next.retrieval.embeddingId !== live.retrieval.embeddingId) {
        // retrieval.vector / embeddingId 热切换：先建新（可能抛），再拆旧，最后登记。
        // 失败时把 live 回退到上一次真正生效的配置，并响亮留痕；不可用则按既定策略
        // 降级回 substring（live.retriever=null），同时记录 retrieval-unavailable。
        try {
          rebuildVectorRetriever(next.retrieval)
          applied.push('retrieval')
        } catch (error) {
          rejectedRetrieval = { vector: live.retrieval.vector, embeddingId: live.retrieval.embeddingId }
          if (service !== undefined) {
            service.store.auditAppend({
              action: 'settings-swap-failed',
              track: null,
              scope: null,
              entryId: null,
              text: `retrieval.vector: ${error instanceof Error ? error.message : String(error)}`,
              outcome: 'error',
              source: DEFAULT_SOURCE,
              sessionId: null,
            })
          }
        }
      }
      if (next.snapshotOrder !== live.snapshotOrder) {
        // snapshotOrder：systemPrompt section 注册期固定，无法热重挂——响亮留痕。
        reloadRequired.push('snapshotOrder')
      }
      if (next.snapshotDelivery !== live.snapshotDelivery) reloadRequired.push('snapshotDelivery')
      if (next.snapshotRefresh !== live.snapshotRefresh) reloadRequired.push('snapshotRefresh')
      if (next.snapshotContextOrder !== live.snapshotContextOrder) reloadRequired.push('snapshotContextOrder')
      if (next.snapshotDeltaMaxChars !== live.snapshotDeltaMaxChars) reloadRequired.push('snapshotDeltaMaxChars')
    }
    if (next.unattendedWrites === true && live.unattendedWrites === false && service !== undefined) {
      // 无人值守写模式开启：这是"关掉审批 seam"的显式 opt-in，必须响亮留痕（审计 + 一次告警）。
      service.store.auditAppend({
        action: 'unattended-writes-enabled',
        track: null,
        scope: null,
        entryId: null,
        text: 'runtime: Config.unattendedWrites=true（插件层按 writePolicy 自决写，不经审批 seam）',
        outcome: 'ok',
        source: DEFAULT_SOURCE,
        sessionId: null,
      })
    }
    Object.assign(live, next)
    if (rejectedRetrieval !== null) {
      // 上一次 retrieval 热切换失败：把字段退回上一次生效值（live 不报告未生效的配置），
      // 检索面按既有语义维持旧模式（降级回 substring）。
      live.retrieval = { ...rejectedRetrieval }
      rejectedRetrieval = null
    }
    if (service !== undefined) {
      service.budgetsConfig = next.budgets
      service.writePolicy = normalizeWritePolicy(next.writePolicy)
      service.defaultQueryLimit = next.maxEntriesPerQuery
      service.commandListLimit = next.commandListLimit
      service.commandAuditLimit = next.commandAuditLimit
      service.language = next.language
      service.sharedUserGlobals = next.sharedUserGlobals === true
      if (service.unattendedState !== undefined) {
        service.unattendedState.on = next.unattendedWrites === true
        service.unattendedState.writePolicy = next.writePolicy
        service.unattendedState.writePolicies = next.writePolicies
      }
      service.proposals = next.proposals
    }
    if ((applied.length > 0 || reloadRequired.length > 0) && service !== undefined) {
      // 启动期字段变更：响亮留痕，绝不静默。
      service.store.auditAppend({
        action: 'settings-startup-fields',
        track: null,
        scope: null,
        entryId: null,
        text: `applied: ${applied.length > 0 ? applied.join(', ') : 'none'}; reload required: ${reloadRequired.length > 0 ? reloadRequired.join(', ') : 'none'}`,
        outcome: 'ok',
        source: DEFAULT_SOURCE,
        sessionId: null,
      })
    }
  }

  // volatile-only 提交不重挂 fiber：Loader 把新值提交进 Config 的实时引用并发本事件
  // （`@deepseek-ai/cordis-plugin-loader` 只作类型面引用，import type 运行期擦除）。
  // 启动期字段的副作用（重开 store / 换检索器 / 留痕）只能在这里对账——见 onChange。
  ctx.on('loader/volatile-update', () => {
    if (!isFiberLive(ctx)) return
    return onChange()
  })

  ctx.inject(['settings'], (sctx) => {
    if (!isFiberLive(ctx) || !isFiberLive(sctx)) return
    const settings = /** @type {SettingsServiceLike | undefined} */ (sctx.get('settings'))
    // 0.1.7-alpha 线：注册面不存在，namespace = profile entry id，插件只剩「本实例
    // 自带设置页」这一条策略（auto:false = 不要生成表单，设置面在 settings.section
    // 的自定义卡片上）。策略必须挂在 effect 上持有 disposer：configure 对同一 fiber
    // 重复调用会抛（服务被替换/回调重跑都会撞），disposer 先跑才谈得上重注册。
    if (typeof settings?.configure === 'function') {
      registerSafeEffect(sctx, () => /** @type {SettingsServiceLike} */ (settings).configure({ auto: false }, ctx.fiber), 'dsh-memento: settings presentation')
      return
    }
    // 旧线（0.1.2-rc.1 / 0.1.5-alpha.1 / 0.1.6-0）：installSection 是那些宿主上唯一的
    // 设置注册面。官方安装 API 的双发布线取用：宿主内置副本（0.1.1-rc.1 形状，npm 未
    // 发布该形状）导出模块级 installSettingsSection；npm 发布线（alpha.3/alpha.4）把同
    // 能力放在 SettingsProvider 类方法 installSection。两条线各自都是官方接口，这里只做
    // 形状分派，不自造机制。
    /** @typedef {{setSource: (fn: () => MemoryRuntimeValues) => void, onChange: () => void, validate: (value: object) => void}} SettingsInstallHooks */
    /** @type {SettingsInstallHooks} */
    const hooks = {
      setSource: (/** @type {() => MemoryRuntimeValues} */ fn) => { source = fn },
      onChange,
      validate: (/** @type {object} */ value) => validateMemoryConfig(/** @type {MemoryRuntimeValues} */ (value)),
    }
    // 两副本的导出面在 checkJs 下类型不全，统一经 unknown 中转读属性。
    const settingsModule = /** @type {Record<string, unknown>} */ (dshSettings)
    const moduleInstall = /** @type {null | ((ctx: object, ns: string, schema: object, entry: object, hooks: SettingsInstallHooks) => void)} */ (settingsModule.installSettingsSection ?? null)
    if (moduleInstall !== null) {
      moduleInstall(sctx, SETTINGS_NAMESPACE, SettingsSchema, resolved, hooks)
      return
    }
    const settingsService = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (settings))
    // 方法须以 settingsService 为 receiver 调用（属性链调用），脱钩会丢 this。
    const providerInstall = /** @type {null | ((owner: object, ns: string, schema: object, entry: object, hooks: SettingsInstallHooks) => void)} */ (settingsService.installSection ?? null)
    if (providerInstall === null) return
    providerInstall.call(settingsService, ctx, SETTINGS_NAMESPACE, SettingsSchema, resolved, hooks)
  })
  let store = openStoreForConfig(resolved.dbPath, resolved.storageBackend, { retentionDays: resolved.auditRetentionDays })
  service = new MemoryService({
    store,
    budgets: live.budgets,
    writePolicy: live.writePolicy,
    writePolicies: live.writePolicies,
    unattendedWrites: live.unattendedWrites,
    sharedUserGlobals: live.sharedUserGlobals,
    maxEntriesPerQuery: live.maxEntriesPerQuery,
    commandListLimit: live.commandListLimit,
    commandAuditLimit: live.commandAuditLimit,
    language: live.language,
    proposals: live.proposals,
    approval: ctx.approval,
    sourceLabel: DEFAULT_SOURCE,
    resolveAgentKey: (session) => resolveAgentKey(ctx, session),
    notify: (change) => ctx.emit('memory/changed', change),
  })
  if (service.unattendedState.on) {
    console.warn('dsh-memento: unattendedWrites is enabled — memory writes are self-approved without the approval seam (recorded in the plugin audit table); intended for ApprovalPolicy=never / headless deployments.')
    service.store.auditAppend({
      action: 'unattended-writes-enabled',
      track: null,
      scope: null,
      entryId: null,
      text: 'boot: Config.unattendedWrites=true（插件层按 writePolicy 自决写，不经审批 seam）',
      outcome: 'ok',
      source: DEFAULT_SOURCE,
      sessionId: null,
    })
  }

  ctx.provide('memory', service)
  ctx.effect(() => () => store.close(), 'dsh-memento.store.close')

  // 协议 v1 适配器注册表（ctx.memoryAdapters）：第三方记忆插件可 register() 自己的
  // 适配器把外部 store 接进协议。注册可逆（register 返回 disposer，经 ctx.effect 随
  // 插件生命周期自动回收）；内置参考适配器（mem0 / Hermes / CLAUDE.md）同生命周期。
  const adapters = new MemoryAdapterRegistry()
  ctx.provide('memoryAdapters', adapters)
  for (const adapter of REFERENCE_ADAPTERS) {
    ctx.effect(() => adapters.register(adapter), `dsh-memento.adapter.${adapter.id}`)
  }

  // embedding Provider seam（ctx.memoryEmbedding）：注册表 + 默认确定性伪嵌入
  // Provider（零依赖，接口级演示；真实嵌入由可选 provider 注册）。register 可逆，
  // 经 ctx.effect 随插件生命周期自动回收。
  const embeddings = new EmbeddingProviderRegistry()
  ctx.provide('memoryEmbedding', embeddings)
  ctx.effect(() => embeddings.register(new FakeEmbeddingProvider()), 'dsh-memento.embedding.fake-hash')

  // retrieval Provider seam（ctx.memoryRetrieval）：内置 substring 检索器（零依赖
  // 主路径）+ 可选 vector 检索器。vector 仅当 Config.retrieval.vector=true 且探测到
  // embedding provider 时启用；否则优雅降级回 substring（live.retriever 保持 null）。
  // 装配走 buildVectorRetriever + 调用方注册：settings 回调可在运行期拆旧装新。
  const retrievers = new RetrievalProviderRegistry()
  ctx.provide('memoryRetrieval', retrievers)
  ctx.effect(() => retrievers.register(new SubstringRetriever()), 'dsh-memento.retrieval.substring')

  /**
   * 按当前 retrieval 配置重建 vector 检索器：先构造新（失败时保留旧），再拆旧、登记新。
   * 选中的 embedding provider 未就绪/缺失时按既定策略降级回 substring，并留审计。
   * @param {{vector: boolean, embeddingId: string}} config - retrieval 配置。
   * @returns {import('./lib/retrieval.mjs').RetrievalProvider | null} 新检索器或 null。
   */
  function rebuildVectorRetriever(config) {
    const nextRetriever = config.vector === true ? buildVectorRetriever(embeddings, config.embeddingId) : null
    const previous = live.retriever
    if (vectorDisposer !== null) {
      vectorDisposer()
      vectorDisposer = null
    }
    if (nextRetriever === null) {
      live.retriever = null
      if (config.vector === true && service !== undefined) {
        service.store.auditAppend({
          action: 'retrieval-unavailable',
          track: null,
          scope: null,
          entryId: null,
          text: `retrieval.vector: embedding provider ${JSON.stringify(config.embeddingId)} unavailable; using substring fallback`,
          outcome: 'error',
          source: DEFAULT_SOURCE,
          sessionId: null,
        })
      }
      return null
    }
    try {
      vectorDisposer = ctx.effect(() => retrievers.register(nextRetriever), 'dsh-memento.retrieval.vector')
      live.retriever = nextRetriever
      return nextRetriever
    } catch (error) {
      live.retriever = null
      vectorDisposer = null
      if (previous !== null) {
        try {
          vectorDisposer = ctx.effect(() => retrievers.register(previous), 'dsh-memento.retrieval.vector')
          live.retriever = previous
        } catch {
          vectorDisposer = null
          live.retriever = null
        }
      }
      throw error
    }
  }

  if (live.retrieval.vector === true) rebuildVectorRetriever(live.retrieval)
  // 第三方 embedding provider 必然在 memento 提供 memoryEmbedding 之后才注册；订阅注册表
  // 变化，让 Config.retrieval.embeddingId 指向的真实 provider 能即时接管（注销时同步降级）。
  ctx.effect(() => embeddings.subscribe((event) => {
    if (live.retrieval.vector !== true) return
    if (event.provider.id !== live.retrieval.embeddingId) return
    try {
      rebuildVectorRetriever(live.retrieval)
    } catch (error) {
      if (service !== undefined) {
        service.store.auditAppend({
          action: 'settings-swap-failed',
          track: null,
          scope: null,
          entryId: null,
          text: `embedding provider ${event.type} (${event.provider.id}): ${error instanceof Error ? error.message : String(error)}`,
          outcome: 'error',
          source: DEFAULT_SOURCE,
          sessionId: null,
        })
      }
    }
  }), 'dsh-memento.embedding.vector-sync')

  // 审批 answerer：认领本插件的记忆写请求并按粒度策略裁决（writePolicies 精确键 >
  // track/scope > 全局 writePolicy；prepend 保证 auto/off 的确定性先于 UI answerer；
  // 会话级 never 策略在审批服务内部先裁决，任何 answerer 都无法绕过）。
  // auto 只对可信来源短路：模型工具（memory-tool）、web/tool、外部适配器来源回退
  // ask；即使解析为 auto，命中明显指令注入/密钥形态也升级为一次人工审批。
  ctx.on('approval/request', /**
    * seam 的 next() 返回带字面量的 ApprovalOutcome，而 lib/gate.mjs（零 DSH 依赖）
    * 只能声明 string——在 seam 边界收口一次，不用 as any 蒙类型门。
    * @param {unknown} req - 审批请求（认领判定见 isMemoryWriteRequest）。
    * @param {() => Promise<ApprovalOutcome>} next - waterfall 续链。
    * @returns {Promise<ApprovalOutcome>} 本次裁决结果。
    */ async function answerer(req, next) {
    if (!isFiberLive(ctx)) return next()
    if (!isMemoryWriteRequest(req)) return next()
    const parsed = parseWriteReason(/** @type {string} */ (/** @type {{reason: string}} */ (req).reason))
    // 无法解析的本插件请求按失败封闭处理：auto 不跳过审批，off 仍然拒绝。
    const failClosed = live.writePolicy === 'auto' ? 'ask' : live.writePolicy
    const effective = parsed === null
      ? failClosed
      : resolveWritePolicy(live.writePolicies, live.writePolicy, parsed.track, parsed.scope, parsed.source)
    const policy = effective === 'auto' && parsed !== null && inspectMemoryText(newContentOfWrite(parsed)).length > 0
      ? 'ask'
      : effective
    return /** @type {ApprovalOutcome} */ (await applyWritePolicy(policy, req, next))
  }, { prepend: true })

  const registerMemoryTool = () => ctx.tools.register(/** @type {import('@deepseek-ai/dsh-tools').ToolDefinition} */ (makeMemoryTool(service, resolved.language, ctx)))
  if (typeof ctx.effect === 'function') {
    ctx.effect(registerMemoryTool, 'dsh-memento: memory tool')
  } else {
    registerMemoryTool()
  }

  // 快照投递：默认沿用 systemPrompt 段 + 每会话冻结（前缀缓存稳定）；0.3.0 可选择
  // runtime context（systemPrompt.context），或 live 刷新。提供者必须同步；SQLite 同步读满足。
  // 渲染文本进入 system/message 或 runtime-context 快照 → 可自会话日志重建（S2）。
  const snapshots = new WeakMap()
  /** @type {WeakMap<object, {entries: any[], proposals: any[]}>} */
  const snapshotBaselines = new WeakMap()
  const snapshotText = (/** @type {unknown} */ assemble) => {
    // AssembleContext 的 agent 由 dsh-agent 扩展；rc 系列在运行时携带。
    const context = /** @type {{agent?: {session?: MemorySessionLike | null} | null} | null | undefined} */ (assemble)
    const agent = context?.agent
    const session = agent?.session
    if (session === undefined || session === null) return ''
    const frozen = snapshots.get(session)
    if ((live.snapshotRefresh === 'frozen' || live.snapshotRefresh === 'delta') && frozen !== undefined) return frozen
    const { workspaceKey, agentKey } = sessionScope(ctx, session)
    const entries = visibleEntries(
      /** @type {Array<{id: string, track: string, scope: string, workspaceKey: string, agentKey: string, text: string, createdAt: number}>} */ (store.listEntries()),
      workspaceKey,
      agentKey,
    )
    const proposals = visibleProposals(
      /** @type {MemoryProposal[]} */ (store.proposalList('pending', live.proposals.maxPending)),
      workspaceKey,
      agentKey,
    )
    /** @type {Record<string, number>} */
    const totalUsage = {}
    for (const track of TRACKS) {
      for (const scope of SCOPES) totalUsage[`${track}/${scope}`] = store.usage(track, scope)
    }
    const text = renderSnapshot(entries, live.budgets, proposals, live.language, totalUsage)
    if (live.snapshotRefresh !== 'live' || frozen !== text) {
      snapshots.set(session, text)
      snapshotBaselines.set(session, { entries, proposals })
      store.auditAppend({
        action: 'snapshot',
        track: null,
        scope: null,
        entryId: null,
        text,
        outcome: 'ok',
        source: DEFAULT_SOURCE,
        sessionId: /** @type {string | null} */ (session.id ?? null),
      })
      maybeAppendSessionEvent(session, SESSION_EVENTS.snapshot, {
        text,
        workspaceKey,
        at: Date.now(),
      })
    }
    return text
  }

  /**
   * delta 快照：冻结 baseline + 自 baseline 以来的可见变化，经 runtime context 投递。
   * 依赖 snapshotText 先建立/读取 baseline；无会话/无变化返回空串。
   * @param {unknown} assemble - AssembleContext。
   * @returns {string} delta 文本（受 snapshotDeltaMaxChars 限制）。
   */
  const snapshotDeltaText = (/** @type {unknown} */ assemble) => {
    snapshotText(assemble)
    const context = /** @type {{agent?: {session?: MemorySessionLike | null} | null} | null | undefined} */ (assemble)
    const session = context?.agent?.session
    if (session === undefined || session === null) return ''
    const baseline = snapshotBaselines.get(session)
    if (baseline === undefined) return ''
    const { workspaceKey, agentKey } = sessionScope(ctx, session)
    const entries = visibleEntries(
      /** @type {Array<{id: string, track: string, scope: string, workspaceKey: string, agentKey: string, text: string, createdAt: number}>} */ (store.listEntries()),
      workspaceKey,
      agentKey,
    )
    const proposals = visibleProposals(
      /** @type {MemoryProposal[]} */ (store.proposalList('pending', live.proposals.maxPending)),
      workspaceKey,
      agentKey,
    )
    const delta = renderSnapshotDelta(baseline.entries, entries, baseline.proposals, proposals, live.language)
    if (delta.length === 0) return ''
    return delta.length > live.snapshotDeltaMaxChars
      ? `${delta.slice(0, live.snapshotDeltaMaxChars)}\n…`
      : delta
  }
  const snapshotRegistration = {
    name: 'dsh-memento:memory',
    // 记忆是数据。host 默认会把 section/context 文本当模板插值；必须关闭，否则记忆里的
    // {{...}} 会被当作变量并可能导致 prompt assembly 失败。
    interpolate: false,
    text: snapshotText,
  }
  const hasPromptContext = typeof ctx.systemPrompt.context === 'function'
  if (live.snapshotDelivery === 'context' && hasPromptContext) {
    ctx.systemPrompt.context({
      ...snapshotRegistration,
      order: live.snapshotContextOrder,
      required: true,
    })
  } else {
    if (live.snapshotDelivery === 'context') {
      console.warn('dsh-memento: snapshotDelivery=context requires ctx.systemPrompt.context; falling back to the system prompt section')
    }
    ctx.systemPrompt.section({
      ...snapshotRegistration,
      order: live.snapshotOrder,
    })
  }
  if (live.snapshotRefresh === 'delta') {
    if (hasPromptContext) {
      ctx.systemPrompt.context({
        name: 'dsh-memento:memory-delta',
        interpolate: false,
        text: snapshotDeltaText,
        order: live.snapshotContextOrder + 1,
        required: true,
      })
    } else {
      console.warn('dsh-memento: snapshotRefresh=delta requires ctx.systemPrompt.context; registering the frozen baseline only')
    }
  }

  // 任务感知召回（opt-in）：agent/pre-step 记录当前用户消息并做确定性词项匹配，
  // systemPrompt.context 只返回本轮建议。它是补充 recall，不替代 memory_recall；
  // 不调模型/网络，只消费同步 SQLite。候选排除 frozen baseline 与已建议过的条目。
  const taskRecallTexts = new WeakMap()
  const taskRecallSeen = new WeakMap()
  /**
   * @param {MemorySessionLike} session - 当前会话。
   * @param {string} prompt - 当前用户消息。
   * @returns {string} 有界建议文本（无候选/无匹配返回空串）。
   */
  const computeTaskRecall = (session, prompt) => {
    try {
      snapshotText({ agent: { session } })
      const baseline = snapshotBaselines.get(session)
      const baselineIds = new Set((baseline?.entries ?? []).map((entry) => entry.id))
      let seen = taskRecallSeen.get(session)
      if (seen === undefined) {
        seen = new Set()
        taskRecallSeen.set(session, seen)
      }
      const { workspaceKey, agentKey } = sessionScope(ctx, session)
      const terms = taskRecallTerms(prompt)
      if (terms.length === 0) return ''
      const candidates = store.listEntries()
        .filter((entry) => (entry.agentKey === '' || entry.agentKey === agentKey)
          && (entry.scope === 'user-global' || entry.workspaceKey === workspaceKey)
          && !baselineIds.has(entry.id) && !seen.has(entry.id))
      const scored = []
      for (const entry of candidates) {
        const lower = entry.text.toLowerCase()
        let hits = 0
        let strong = false
        for (const term of terms) {
          if (!lower.includes(term)) continue
          hits += 1
          if (term.length >= 4) strong = true
        }
        if (hits === 0 || (hits < 2 && !strong)) continue
        scored.push({ entry, score: hits + (strong ? 0.5 : 0) })
      }
      scored.sort((a, b) => b.score - a.score
        || b.entry.recallCount - a.entry.recallCount
        || b.entry.updatedAt - a.entry.updatedAt
        || (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0))
      const selected = scored.slice(0, live.recall.taskRecallLimit).map((item) => item.entry)
      if (selected.length === 0) return ''
      for (const entry of selected) seen.add(entry.id)
      store.bumpRecall(selected.map((entry) => entry.id))
      store.auditAppend({
        action: 'recalled',
        track: null,
        scope: null,
        entryId: null,
        text: prompt.slice(0, 200),
        outcome: 'ok',
        source: 'task-recall',
        sessionId: typeof session.id === 'string' ? session.id : null,
      })
      const header = live.language === 'zh'
        ? '当前任务相关的记忆建议（未在会话基线中）'
        : 'Memory suggestions for the current task (not in the session baseline)'
      const text = `${header}\n${selected.map((entry) => `- [${entry.track}/${entry.scope}] ${entry.text}`).join('\n')}`
      return text.length > live.recall.taskRecallMaxChars
        ? `${text.slice(0, live.recall.taskRecallMaxChars)}\n…`
        : text
    } catch (error) {
      console.warn(`dsh-memento: task recall failed: ${error instanceof Error ? error.message : String(error)}`)
      return ''
    }
  }
  if (hasPromptContext) {
    ctx.systemPrompt.context({
      name: 'dsh-memento:memory-task',
      interpolate: false,
      order: live.snapshotContextOrder + 2,
      text: (/** @type {unknown} */ assemble) => {
        if (live.recall.taskAware !== true) return ''
        const context = /** @type {{agent?: {session?: MemorySessionLike | null} | null} | null | undefined} */ (assemble)
        const session = context?.agent?.session
        return session === undefined || session === null ? '' : (taskRecallTexts.get(session) ?? '')
      },
    })
    const PRE_STEP_RECALL_BUDGET_MS = 80
    const PRE_STEP_CIRCUIT_COOLDOWN_MS = 60_000
    let preStepCircuitUntil = 0
    ctx.on('agent/pre-step', (/** @type {unknown} */ rawPayload, /** @type {() => Promise<any>} */ next) => {
      if (!isFiberLive(ctx)) return next()
      if (live.recall.taskAware === true) {
        const payload = /** @type {{agent?: {session?: MemorySessionLike | null} | null, messages?: unknown[]} | null | undefined} */ (rawPayload)
        const session = payload?.agent?.session
        if (session !== undefined && session !== null) {
          const now = Date.now()
          if (now < preStepCircuitUntil) {
            taskRecallTexts.set(session, '')
          } else {
            let prompt = ''
            for (const message of Array.isArray(payload?.messages) ? payload.messages : []) {
              const record = /** @type {{source?: {kind?: unknown}} | null | undefined} */ (message)
              if (record?.source?.kind !== 'user') continue
              const text = extractEventText({ data: message })
              if (text.trim().length > 0) prompt = text.trim()
            }
            if (prompt.length > 0) {
              const startedAt = performance.now()
              const recalled = computeTaskRecall(session, prompt)
              const elapsedMs = performance.now() - startedAt
              if (elapsedMs > PRE_STEP_RECALL_BUDGET_MS) {
                preStepCircuitUntil = now + PRE_STEP_CIRCUIT_COOLDOWN_MS
                console.warn(`dsh-memento: pre-step task recall took ${Math.round(elapsedMs)}ms (> ${PRE_STEP_RECALL_BUDGET_MS}ms budget); circuit-breaking for 60s`)
              }
              taskRecallTexts.set(session, recalled)
            } else {
              taskRecallTexts.set(session, '')
            }
          }
        }
      }
      return next()
    })
  } else if (live.recall.taskAware === true) {
    console.warn('dsh-memento: recall.taskAware requires ctx.systemPrompt.context; task recall disabled')
  }

  // V2 观察面：/memory 命令（用户触发）、memory_recall 工具、面板 JSON 路由。
  // commands/webServer 为可选服务，缺失（headless）自动跳过。
  registerCommands(ctx, service)
  const registerRecallTool = () => ctx.tools.register(/** @type {import('@deepseek-ai/dsh-tools').ToolDefinition} */ (makeMemoryRecallTool(service, ctx, live)))
  if (typeof ctx.effect === 'function') {
    ctx.effect(registerRecallTool, 'dsh-memento: memory_recall tool')
  } else {
    registerRecallTool()
  }
  registerWebRoutes(ctx, service, live)

  // auto-capture：监听会话事件火线，压缩结束后生成记忆提案（只落提案，不写记忆、不调模型）。
  const summaries = new WeakMap()
  ctx.on('session/event', (session, event) => {
    if (!isFiberLive(ctx)) return
    handleSessionEvent(
      store,
      session,
      event,
      live.proposals,
      summaries,
      (subject) => resolveAgentKey(ctx, subject),
      (change) => ctx.emit('memory/changed', change),
    )
  })

  // 「服务与存储已就绪」标记放在全部注册之后：激活中途抛错时 booted 必须仍为 false，
  // 否则 settings 回调会按就绪状态去改一个并不存在的 service/store（假就绪）。
  booted = true
}

/**
 * 构造 vector 检索器：探测到 embedding provider 才构造并返回；否则返回 null
 * （vector 是可选后端，缺 embedding 不构成配置错误）。注册由调用方经
 * ctx.effect 管理——settings 回调需要在运行期拆旧装新。
 * @param {import('./lib/embedding.mjs').EmbeddingProviderRegistry} embeddings - 嵌入注册表。
 * @param {string} [embeddingId] - 选中的 embedding provider id（默认 'fake-hash'）。
 * @returns {import('./lib/retrieval.mjs').RetrievalProvider | null} vector 检索器或 null（降级）。
 */
function buildVectorRetriever(embeddings, embeddingId = 'fake-hash') {
  const embedding = embeddings.get(embeddingId)
  const probe = detectVectorBackend({ embedding })
  if (!probe.available) return null
  return new VectorRetriever({ embedding })
}

/**
 * auto-capture 提案生成：缓存每会话最近的 compaction/summary 文本，compaction/end
 * 成功时截断落 proposals 表（(session_id, kind) 幂等；pending 满则弃新）。
 * 本函数不调用任何模型、不写任何记忆条目、不触碰审批 seam——提案是待审批数据。
 * @param {StoreHandle} store - Provider。
 * @param {MemorySessionLike | null | undefined} session - 会话。
 * @param {unknown} event - 会话事件（{type, data}）。
 * @param {{enabled: boolean, maxChars: number, maxPending: number, sources?: {goal?: boolean, teamTask?: boolean, workflow?: boolean, feedback?: boolean}}} proposals - Config.proposals。
 * @param {WeakMap<object, string>} summaries - 会话 → 最近 summary 文本缓存。
 * @param {(session: MemorySessionLike | null | undefined) => string} resolveAgentKey - 当前会话 agent 键解析器。
 * @param {(change: import('./types.js').MemoryChangeEvent) => void} [notify] - 成功提案后的 Cordis 变更通知。
 */
function handleSessionEvent(store, session, event, proposals, summaries, resolveAgentKey, notify = () => {}) {
  if (!proposals.enabled || session === null || session === undefined) return
  if (event === null || typeof event !== 'object') return
  const record = /** @type {{type?: unknown, data?: unknown}} */ (event)
  if (record.type === 'compaction/summary') {
    const text = extractEventText(event)
    if (text.length > 0) summaries.set(session, text)
    return
  }
  if (record.type !== 'compaction/end') {
    handleProposalSourceEvent(store, session, record, proposals, resolveAgentKey, notify)
    return
  }
  const data = record.data
  const error = data !== null && typeof data === 'object' ? /** @type {{error?: unknown}} */ (data).error : undefined
  if (typeof error === 'string' && error.length > 0) return
  const text = summaries.get(session)
  summaries.delete(session)
  if (typeof text !== 'string' || text.length === 0) return
  const pending = /** @type {MemoryProposal[]} */ (store.proposalList('pending', proposals.maxPending))
  if (pending.length >= proposals.maxPending) return // 满则弃新
  const truncated = text.length > proposals.maxChars ? text.slice(0, proposals.maxChars) : text
  const proposal = store.proposalUpsert({
    kind: 'compaction-summary',
    track: 'agent',
    scope: 'workspace',
    workspaceKey: workspaceKeyOf(/** @type {string | undefined} */ (session.header?.cwd)),
    agentKey: resolveAgentKey(session),
    text: truncated,
    source: 'compaction',
    sessionId: typeof session.id === 'string' ? session.id : '',
  })
  if (proposal === null) return // 同 session 已提案（幂等）
  const created = /** @type {MemoryProposal} */ (proposal)
  store.auditAppend({
    action: 'proposal',
    track: 'agent',
    scope: 'workspace',
    entryId: created.id,
    text: truncated,
    outcome: 'pending',
    source: 'compaction',
    sessionId: typeof session.id === 'string' ? session.id : null,
  })
  notify({ action: 'propose', proposal: created, sessionId: typeof session.id === 'string' ? session.id : null })
}

/** 每会话的 workflow runId → 名称缓存（run-end 事件只有 runId，名称来自 run-start）。 */
const workflowRunNames = new WeakMap()

/**
 * opt-in 结构事件提案源：goal 完成、team task 完成、workflow 结束、用户 feedback。
 * 只落 pending proposal（kind 幂等；队列满丢弃；文本截断），绝不写记忆、不调模型、
 * 不绕过审批门。默认全部关闭（Config.proposals.sources）。
 * @param {StoreHandle} store - 存储。
 * @param {MemorySessionLike} session - 来源会话。
 * @param {{type?: unknown, data?: unknown}} record - 会话事件。
 * @param {{enabled: boolean, maxChars: number, maxPending: number, sources?: {goal?: boolean, teamTask?: boolean, workflow?: boolean, feedback?: boolean}}} proposals - Config.proposals。
 * @param {(session: MemorySessionLike | null | undefined) => string} resolveAgentKey - 当前 agent 键解析器。
 * @param {(change: import('./types.js').MemoryChangeEvent) => void} notify - Cordis 通知。
 * @returns {void}
 */
function handleProposalSourceEvent(store, session, record, proposals, resolveAgentKey, notify) {
  const sources = proposals.sources ?? {}
  const type = record.type
  const data = record.data !== null && typeof record.data === 'object'
    ? /** @type {Record<string, any>} */ (record.data)
    : null
  if (type === 'tool-workflow/run-start') {
    if (sources.workflow !== true || data === null) return
    const runId = typeof data.runId === 'string' ? data.runId : ''
    if (runId.length === 0) return
    let runs = workflowRunNames.get(session)
    if (runs === undefined) {
      runs = new Map()
      workflowRunNames.set(session, runs)
    }
    runs.set(runId, typeof data.name === 'string' ? data.name : '')
    return
  }
  /** @type {{source: string, kind: string, track: 'user'|'agent', scope: 'user-global'|'workspace', text: string, tags: string[]} | undefined} */
  let spec
  if (type === 'goal/change') {
    if (sources.goal !== true || data === null) return
    const goal = data.goal
    if (data.operation !== 'complete' || goal === null || typeof goal !== 'object' || goal.phase !== 'complete') return
    if (typeof goal.objective !== 'string' || goal.objective.trim().length === 0) return
    spec = {
      source: 'goal',
      kind: `goal:${typeof goal.id === 'string' ? goal.id : 'unknown'}`,
      track: 'agent',
      scope: 'workspace',
      text: `Goal completed: ${goal.objective}`,
      tags: ['goal'],
    }
  } else if (type === 'team/task') {
    if (sources.teamTask !== true || data === null) return
    const task = data.task
    if (task === null || typeof task !== 'object' || task.status !== 'completed') return
    const subject = typeof task.subject === 'string' ? task.subject : ''
    const description = typeof task.description === 'string' ? task.description : ''
    const text = [subject, description].filter((part) => part.trim().length > 0).join(': ')
    if (text.length === 0) return
    spec = {
      source: 'team-task',
      kind: `team-task:${typeof task.id === 'string' ? task.id : 'unknown'}:${Number.isInteger(task.revision) ? task.revision : 0}`,
      track: 'agent',
      scope: 'workspace',
      text,
      tags: ['team-task'],
    }
  } else if (type === 'tool-workflow/run-end') {
    if (sources.workflow !== true || data === null) return
    const runId = typeof data.runId === 'string' ? data.runId : ''
    if (runId.length === 0) return
    const runs = workflowRunNames.get(session)
    const name = runs?.get(runId) ?? ''
    runs?.delete(runId)
    const stopReason = typeof data.stopReason === 'string' ? data.stopReason : 'ended'
    spec = {
      source: 'workflow',
      kind: `workflow:${runId}`,
      track: 'agent',
      scope: 'workspace',
      text: `Workflow run${name.length > 0 ? ` "${name}"` : ''} ended (${stopReason})`,
      tags: ['workflow'],
    }
  } else if (type === 'feedback/record') {
    if (sources.feedback !== true || data === null) return
    if (typeof data.text !== 'string' || data.text.trim().length === 0) return
    const category = typeof data.category === 'string' && data.category.trim().length > 0 ? data.category.trim() : undefined
    spec = {
      source: 'feedback',
      kind: 'feedback',
      track: 'user',
      scope: 'user-global',
      text: data.text.trim(),
      tags: category === undefined ? ['feedback'] : ['feedback', category],
    }
  } else {
    return
  }
  if (spec === undefined) return
  const workspaceKey = workspaceKeyOf(/** @type {string | undefined} */ (session.header?.cwd))
  if (spec.scope === 'workspace' && workspaceKey.length === 0) return
  const pending = /** @type {MemoryProposal[]} */ (store.proposalList('pending', proposals.maxPending))
  if (pending.length >= proposals.maxPending) return
  const text = spec.text.length > proposals.maxChars ? spec.text.slice(0, proposals.maxChars) : spec.text
  /** @type {string[]} */
  let tags = []
  try {
    tags = normalizeTags(spec.tags)
  } catch {
    tags = []
  }
  const proposal = store.proposalUpsert({
    kind: spec.kind,
    track: spec.track,
    scope: spec.scope,
    workspaceKey,
    agentKey: resolveAgentKey(session),
    text,
    source: spec.source,
    sessionId: typeof session.id === 'string' ? session.id : '',
    tags,
    action: 'add',
  })
  if (proposal === null) return
  const created = /** @type {MemoryProposal} */ (proposal)
  store.auditAppend({
    action: 'proposal',
    track: spec.track,
    scope: spec.scope,
    entryId: created.id,
    text,
    outcome: 'pending',
    source: spec.source,
    sessionId: typeof session.id === 'string' ? session.id : null,
  })
  notify({ action: 'propose', proposal: created, sessionId: typeof session.id === 'string' ? session.id : null })
}

// ── V2 观察面 ────────────────────────────────────────────────────────────────

/**
 * turn 外的写审批门（/memory 命令用）。走同一 approval/request waterfall 与
 * 同一 answerer 链（writePolicy 在此应用）；与 turn 内路径的差异：审批服务
 * 的 approval/asked + approval/decided 审计对要求 open turn，turn 外无审计
 * 对可落——审计由插件审计表 + command/done 承担。会话级 never 策略在派发前
 * 由本函数按公开 API 预检（与审批服务同语义）。
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis 上下文。
 * @param {{agent?: {session?: MemorySessionLike | null} | null}} write - {agent}。
 * @returns {(payload: WritePayload) => Promise<ApprovalOutcome>} gate 函数。
 */
function makeCommandGate(ctx, write) {
  return async (payload) => {
    const approval = ctx.approval
    const session = write.agent?.session
    const sessionPolicy = typeof approval?.overrideOf === 'function' && session !== undefined
      // 审批 seam 声明的是具体 Session 类（alpha.2 起成员更全），而插件只需要
      // header/policy 这一小块：结构面在这一处收口，收口点唯一且就地说明。
      ? approval.overrideOf(/** @type {any} */ (session))
      : undefined
    const effective = sessionPolicy ?? approval?.config?.policy ?? 'ask'
    if (effective === 'never') {
      return 'rejected' // 会话级 never 不可绕过（与审批服务同语义的预检）
    }
    // 同上：请求载荷里的 agent/session 是插件的结构窄面，seam 要具体类。
    const request = /** @type {any} */ ({ agent: write.agent, toolName: TOOL_NAME, reason: buildWriteReason(payload) })
    return /** @type {ApprovalOutcome} */ (await ctx.waterfall('approval/request', request, async () => 'unavailable'))
  }
}

/**
 * /memory 命令文案（en 源文 / zh 译文；service.language 选择）。
 * @typedef {object} CommandTextBundle
 * @property {string} usage
 * @property {string} memoryEmpty
 * @property {(total: number, shown: number) => string} entries
 * @property {(total: number) => string} entriesFull
 * @property {string} queryNeedsWord
 * @property {(text: string) => string} noMatch
 * @property {(total: number, shown: number) => string} matches
 * @property {(total: number) => string} matchesFull
 * @property {string} budgets
 * @property {string} proposalsNone
 * @property {(n: number, rows: string) => string} proposalsList
 * @property {string} proposalsUsage
 * @property {(id: string) => string} proposalNotPending
 * @property {(track: string, scope: string, text: string, used: number, limit: number) => string} proposalApproved
 * @property {(id: string) => string} proposalDismissed
 * @property {(track: string, scope: string, id: string) => string} proposalCaptured
 * @property {string} auditEmpty
 * @property {(n: number) => string} audit
 * @property {string} auditGapNotice
 * @property {string} addNeedsText
 * @property {(track: string, scope: string, text: string, used: number, limit: number) => string} added
 * @property {string} removeNeedsSubstring
 * @property {(track: string, scope: string, text: string, used: number, limit: number) => string} removed
 * @property {string} consolidateUsage
 * @property {string} consolidateNeedsMatches
 * @property {string} consolidateNeedsText
 * @property {(track: string, scope: string, removed: number, text: string, used: number, limit: number) => string} consolidated
 * @property {string} exportUsage
 * @property {string} importUsage
 * @property {string} importBadJson
 * @property {(path: string, message: string) => string} importReadFailed
 * @property {(schema: string) => string} importBadSchema
 * @property {string} importNoEntries
 * @property {(max: number) => string} importTooMany
 * @property {string} importBadEntry
 * @property {(n: number) => string} imported
 * @property {string} adaptersEmpty
 * @property {(n: number, rows: string) => string} adaptersList
 * @property {string} adapterExportUsage
 * @property {string} adapterImportUsage
 * @property {string} adapterServiceMissing
 * @property {string} adapterBadFlag
 * @property {(id: string) => string} adapterUnknown
 * @property {(id: string, message: string) => string} adapterPayload
 * @property {(n: number, id: string) => string} adapterImported
 * @property {(verb: string) => string} unknownVerb
 * @property {(message: string) => string} commandFailed
 */
const COMMAND_TEXT = /** @type {{en: CommandTextBundle, zh: CommandTextBundle}} */ ({
  en: {
    usage: 'Usage: /memory list | query <word> | add <text> | remove <substring> | consolidate <substring...> => <new text> | proposals [approve|dismiss <id>|capture <text>] | budgets | curate | audit | adapters | export [--adapter=<id>] | import [--adapter=<id>] <path>',
    memoryEmpty: 'Memory is empty.',
    entries: (total, shown) => `Memory entries (${total} total, showing first ${shown}):`,
    entriesFull: (total) => `Memory entries (${total}):`,
    queryNeedsWord: 'query needs a keyword: /memory query <word>',
    noMatch: (text) => `No entry contains "${text}".`,
    matches: (total, shown) => `Matches (${total} total, showing first ${shown}):`,
    matchesFull: (total) => `Matches (${total}):`,
    budgets: 'Budget usage:',
    proposalsNone: 'No pending memory proposals.',
    proposalsList: (n, rows) => `Pending proposals (${n}):\n${rows}\nApprove: /memory proposals approve <id>; dismiss: /memory proposals dismiss <id>`,
    proposalsUsage: 'proposals usage: /memory proposals | proposals approve <id> | proposals dismiss <id> | proposals capture <text>',
    proposalNotPending: (id) => `proposal ${JSON.stringify(id)} is not a pending proposal (decided or missing)`,
    proposalApproved: (track, scope, text, used, limit) => `Proposal approved and written to memory (${track}/${scope}): ${text}\nLayer usage: ${used}/${limit}`,
    proposalDismissed: (id) => `Proposal ${id} dismissed.`,
    proposalCaptured: (track, scope, id) => `Proposal captured (${track}/${scope}) [${id}]. Approve: /memory proposals approve ${id}; dismiss: /memory proposals dismiss ${id}`,
    auditEmpty: 'Audit is empty.',
    audit: (n) => `Recent audit (${n} rows):`,
    auditGapNotice: 'Note: the session-log side of the audit is NOT currently written — this harness does not know the memory/* session event types, so appending them would make the session unloadable. The audit chain here (approval seam + this ledger) is complete; the session log alone cannot rebuild memory writes.',
    addNeedsText: 'add needs text: /memory add [--track=user|agent] [--scope=user-global|workspace] <text>',
    added: (track, scope, text, used, limit) => `Added (${track}/${scope}): ${text}\nLayer usage: ${used}/${limit}`,
    removeNeedsSubstring: 'remove needs a unique substring: /memory remove [--track=user|agent] [--scope=user-global|workspace] <substring>',
    removed: (track, scope, text, used, limit) => `Removed (${track}/${scope}): ${text}\nLayer usage: ${used}/${limit}`,
    consolidateUsage: 'consolidate usage: /memory consolidate [--track=user|agent] [--scope=user-global|workspace] <substring1> [<substring2> ...] => <new text>',
    consolidateNeedsMatches: 'consolidate needs 1..20 unique substrings (left of =>)',
    consolidateNeedsText: 'consolidate needs new text (right of =>)',
    consolidated: (track, scope, removed, text, used, limit) => `Consolidated (${track}/${scope}): removed ${removed}, added 1.\nNew entry: ${text}\nLayer usage: ${used}/${limit}`,
    exportUsage: 'export dumps all entries + budgets as one JSON document (read-only; redirect it to a file for backup/migration): /memory export',
    importUsage: 'import restores entries from an export document (a file path, or inline JSON starting with {): /memory import <path> | /memory import \'{"plugin":"dsh-memento",...}\'',
    importBadJson: 'import: inline JSON could not be parsed',
    importReadFailed: (path, message) => `import: cannot read ${JSON.stringify(path)}: ${message}`,
    importBadSchema: (schema) => `import: not a dsh-memento export document (expected schema "${schema}")`,
    importNoEntries: 'import: the export document contains no entries',
    importTooMany: (max) => `import: the export document has more than ${max} entries; split it and import in batches`,
    importBadEntry: 'import: every entry needs a string track, scope, and non-empty text',
    imported: (n) => `Imported ${n} entries into memory (single approval; budgets re-checked). Entries get fresh ids and timestamps; proposals, audit rows and recall counts are not migrated.`,
    adaptersEmpty: 'No memory adapters registered.',
    adaptersList: (n, rows) => `Memory adapters (${n}):\n${rows}\nImport: /memory import --adapter=<id> <path|inline JSON>; export: /memory export --adapter=<id>`,
    adapterExportUsage: 'adapter export usage: /memory export --adapter=<id> (read-only conversion to stdout)',
    adapterImportUsage: 'adapter import usage: /memory import --adapter=<id> <file path> (or inline JSON starting with {)',
    adapterServiceMissing: 'memory adapter registry is unavailable in this profile',
    adapterBadFlag: 'adapter id missing or invalid: use --adapter=<id> (lowercase kebab-case)',
    adapterUnknown: (id) => `no memory adapter "${id}" is registered; run /memory adapters`,
    adapterPayload: (id, message) => `adapter ${id} rejected the payload: ${message}`,
    adapterImported: (n, id) => `Imported ${n} entries via adapter ${id} (single approval; budgets re-checked). Entries get fresh ids and timestamps.`,
    unknownVerb: (verb) => `Unknown subcommand "${verb}". Usage: /memory list | query <word> | add <text> | remove <substring> | consolidate <substring...> => <new text> | proposals [approve|dismiss <id>|capture <text>] | budgets | curate | audit | adapters | export [--adapter=<id>] | import [--adapter=<id>] <path>`,
    commandFailed: (message) => `memory command failed: ${message}`,
  },
  zh: {
    usage: '用法：/memory list | query <词> | add <文本> | remove <唯一子串> | consolidate <唯一子串...> => <新文本> | proposals [approve|dismiss <id>|capture <text>] | budgets | curate | audit | adapters | export [--adapter=<id>] | import [--adapter=<id>] <路径>',
    memoryEmpty: '记忆为空。',
    entries: (total, shown) => `记忆条目（共 ${total} 条，显示前 ${shown} 条）：`,
    entriesFull: (total) => `记忆条目（${total} 条）：`,
    queryNeedsWord: 'query 需要一个关键词：/memory query <词>',
    noMatch: (text) => `没有条目包含「${text}」。`,
    matches: (total, shown) => `命中（共 ${total} 条，显示前 ${shown} 条）：`,
    matchesFull: (total) => `命中（${total} 条）：`,
    budgets: '预算用量：',
    proposalsNone: '暂无待审批记忆提案。',
    proposalsList: (n, rows) => `待审批提案（${n} 条）：\n${rows}\n审批：/memory proposals approve <id>；驳回：/memory proposals dismiss <id>`,
    proposalsUsage: 'proposals 用法：/memory proposals | proposals approve <id> | proposals dismiss <id> | proposals capture <文本>',
    proposalNotPending: (id) => `proposal ${JSON.stringify(id)} 不是待审批提案（可能已裁决或不存在）`,
    proposalApproved: (track, scope, text, used, limit) => `已批准提案并写入记忆（${track}/${scope}）：${text}\n该层用量：${used}/${limit}`,
    proposalDismissed: (id) => `已驳回提案 ${id}。`,
    proposalCaptured: (track, scope, id) => `已捕获提案（${track}/${scope}）[${id}]。审批：/memory proposals approve ${id}；驳回：/memory proposals dismiss ${id}`,
    auditEmpty: '审计为空。',
    audit: (n) => `最近审计（${n} 条）：`,
    auditGapNotice: '注意：审计的会话日志侧当前未落盘——本宿主不认识 memory/* 会话事件类型，强行 append 会让该会话无法再加载。此处的审计链（审批 seam + 本账本）是完整的；仅凭会话日志无法重建记忆写入。',
    addNeedsText: 'add 需要文本：/memory add [--track=user|agent] [--scope=user-global|workspace] <文本>',
    added: (track, scope, text, used, limit) => `已添加（${track}/${scope}）：${text}\n该层用量：${used}/${limit}`,
    removeNeedsSubstring: 'remove 需要一个唯一子串：/memory remove [--track=user|agent] [--scope=user-global|workspace] <唯一子串>',
    removed: (track, scope, text, used, limit) => `已删除（${track}/${scope}）：${text}\n该层用量：${used}/${limit}`,
    consolidateUsage: 'consolidate 用法：/memory consolidate [--track=user|agent] [--scope=user-global|workspace] <唯一子串1> [<唯一子串2> ...] => <新文本>',
    consolidateNeedsMatches: 'consolidate 需要 1..20 个唯一子串（=> 左侧）',
    consolidateNeedsText: 'consolidate 需要新文本（=> 右侧）',
    consolidated: (track, scope, removed, text, used, limit) => `已整合（${track}/${scope}）：删除 ${removed} 条，新增 1 条。\n新条目：${text}\n该层用量：${used}/${limit}`,
    exportUsage: 'export 把所有条目 + 预算导出为一份 JSON 文档（只读；可重定向到文件做备份/迁移）：/memory export',
    importUsage: 'import 从导出文档恢复条目（文件路径，或以 { 开头的内联 JSON）：/memory import <路径> | /memory import \'{"plugin":"dsh-memento",...}\'',
    importBadJson: 'import：内联 JSON 无法解析',
    importReadFailed: (path, message) => `import：无法读取 ${JSON.stringify(path)}：${message}`,
    importBadSchema: (schema) => `import：不是 dsh-memento 导出文档（要求 schema "${schema}"）`,
    importNoEntries: 'import：导出文档没有任何条目',
    importTooMany: (max) => `import：导出文档超过 ${max} 条；请拆分后分批导入`,
    importBadEntry: 'import：每条都需要字符串 track、scope 与非空 text',
    imported: (n) => `已导入 ${n} 条记忆（单次审批；预算已复检）。条目获得新 id 与新时间戳；提案、审计行与召回计数不迁移。`,
    adaptersEmpty: '没有已注册的记忆适配器。',
    adaptersList: (n, rows) => `记忆适配器（${n} 个）：\n${rows}\n导入：/memory import --adapter=<id> <路径|内联 JSON>；导出：/memory export --adapter=<id>`,
    adapterExportUsage: '适配器导出用法：/memory export --adapter=<id>（只读转换输出到 stdout）',
    adapterImportUsage: '适配器导入用法：/memory import --adapter=<id> <文件路径>（或以 { 开头的内联 JSON）',
    adapterServiceMissing: '当前 profile 没有记忆适配器注册表',
    adapterBadFlag: '适配器 id 缺失或非法：请用 --adapter=<id>（小写 kebab-case）',
    adapterUnknown: (id) => `没有注册记忆适配器「${id}」；请运行 /memory adapters`,
    adapterPayload: (id, message) => `适配器 ${id} 拒绝了载荷：${message}`,
    adapterImported: (n, id) => `已通过适配器 ${id} 导入 ${n} 条记忆（单次审批；预算已复检）。条目获得新 id 与新时间戳。`,
    unknownVerb: (verb) => `未知子命令「${verb}」。用法：/memory list | query <词> | add <文本> | remove <唯一子串> | consolidate <唯一子串...> => <新文本> | proposals [approve|dismiss <id>|capture <text>] | budgets | curate | audit | adapters | export [--adapter=<id>] | import [--adapter=<id>] <路径>`,
    commandFailed: (message) => `memory 命令失败：${message}`,
  },
})

/** 命令注册描述与输入提示（双语）。 */
const COMMAND_DESCRIPTION = /** @type {{en: {description: string, hint: string}, zh: {description: string, hint: string}}} */ ({
  en: {
    description: 'View/manage dsh-memento memory: list | query <word> | add [--track=user|agent] [--scope=user-global|workspace] <text> | remove <substring> | consolidate <substring...> => <new text> | proposals…',
    hint: 'list | query <word> | add <text> | remove <substring> | consolidate <substring...> => <new text> | proposals [approve|dismiss <id>|capture <text>] | budgets | curate | audit | adapters | export [--adapter=<id>] | import [--adapter=<id>] <path>',
  },
  zh: {
    description: '查看/管理 dsh-memento 记忆：list | query <词> | add [--track=user|agent] [--scope=user-global|workspace] <文本> | remove <唯一子串> | consolidate <唯一子串...> => <新文本> | proposals [approve|dismiss <id>|capture…',
    hint: 'list | query <词> | add <文本> | remove <唯一子串> | consolidate <唯一子串...> => <新文本> | proposals [approve|dismiss <id>|capture <text>] | budgets | curate | audit | adapters | export [--adapter=<id>] | import [--adapter=<id>] <路径>',
  },
})

/**
 * 注册 /memory 命令（用户触发，非模型回合）。列出/查询/预算/审计/导出直接读；
 * add/remove/consolidate 走 turn 外审批门（同一 waterfall + writePolicy）。命令缺失的
 * profile（headless）自动跳过。
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis 上下文。
 * @param {MemoryService} service - ctx.memory。
 */
export function registerCommands(ctx, service) {
  ctx.inject(['commands'], (/** @type {import('@deepseek-ai/cordis').Context} */ sctx) => {
    if (!isFiberLive(ctx) || !isFiberLive(sctx)) return
    const commands = /** @type {{register?: (def: object) => (() => void) | undefined} | null | undefined} */ (sctx.get('commands'))
    if (typeof commands?.register !== 'function') return
    const meta = COMMAND_DESCRIPTION[service.language] ?? COMMAND_DESCRIPTION.en
    // 由子 fiber 持有登记：commands 服务被热替换时旧登记随子 fiber 卸载、新服务到达后再登记。
    sctx.effect(() => commands.register({
        name: 'memory',
        description: meta.description,
        input: { hint: meta.hint },
        handler: async (/** @type {{rawInput?: unknown, agent?: unknown, signal?: AbortSignal}} */ invocation) => handleMemoryCommand(ctx, service, invocation),
      }), 'dsh-memento: /memory command')
  })
}

/**
 * /memory 命令处理器（导出供测试；自身捕获领域错误，返回规范结果）。
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis 上下文。
 * @param {MemoryService} service - ctx.memory。
 * @param {object} invocation - {rawInput, agent, signal}。
 * @returns {Promise<{kind: 'success'|'error', text: string}>}。
 */
export async function handleMemoryCommand(ctx, service, /** @type {{rawInput?: unknown, agent?: {session?: MemorySessionLike | null} | null, signal?: AbortSignal}} */ invocation) {
  try {
    return await runMemoryCommand(ctx, service, invocation)
  } catch (error) {
    const text = COMMAND_TEXT[service.language] ?? COMMAND_TEXT.en
    if (error instanceof MemoryError) return { kind: 'error', text: `memory ${String(error.code)}: ${error.message}` }
    const message = error instanceof Error ? error.message : String(error)
    return { kind: 'error', text: text.commandFailed(message) }
  }
}

/**
 * 渲染整理计划为可读文本（双语），纯函数，不改库。
 * @param {{generatedAt: number, actions: Array<any>, counts: {mergeDuplicates: number, supersede: number, decay: number, budget: number, manual: number}}} plan - analyzeCuration 结果。
 * @param {'en'|'zh'} language - 当前语言。
 * @returns {string} 多行计划文本。
 */
function formatCuration(plan, language) {
  const zh = language === 'zh'
  const clip = (/** @type {string} */ value) => (value.length > 80 ? `${value.slice(0, 80)}…` : value)
  const lines = []
  lines.push(zh
    ? `记忆整理计划（dry-run，未改动；生成于 ${new Date(plan.generatedAt).toISOString()}）`
    : `Memory curation plan (dry-run, no changes; generated ${new Date(plan.generatedAt).toISOString()})`)
  const { counts } = plan
  lines.push(zh
    ? `发现：重复合并 ${counts.mergeDuplicates}｜冲突取代 ${counts.supersede}｜陈旧 ${counts.decay}｜预算压力 ${counts.budget}${counts.manual > 0 ? `｜需人工 ${counts.manual}` : ''}`
    : `Found: merge ${counts.mergeDuplicates} | supersede ${counts.supersede} | stale ${counts.decay} | budget ${counts.budget}${counts.manual > 0 ? ` | manual ${counts.manual}` : ''}`)
  if (plan.actions.length === 0) {
    lines.push(zh ? '没有可整理的条目。' : 'Nothing to curate.')
    return lines.join('\n')
  }
  for (const action of plan.actions) {
    if (action.type === 'merge-duplicates') {
      lines.push(`- ${zh ? '合并重复' : 'merge'} [${action.track}/${action.scope}] ×${action.matches.length} → "${clip(action.keep)}"`)
    } else if (action.type === 'supersede') {
      lines.push(`- ${zh ? '冲突取代' : 'supersede'} [${action.track}/${action.scope}] ×${action.matches.length} → ${zh ? '保留' : 'keep'} "${clip(action.keep)}"`)
    } else if (action.type === 'decay') {
      lines.push(`- ${zh ? '陈旧' : 'stale'} [${action.track}/${action.scope}] ${action.staleDays}d: "${clip(action.match)}"`)
    } else if (action.type === 'budget') {
      lines.push(`- ${zh ? '预算压力' : 'budget'} [${action.track}/${action.scope}] ${action.used}/${action.limit} → ${zh ? '建议并入' : 'merge'} ${action.picks.length} ${zh ? '条' : 'entries'}`)
    }
    if (action.applyable === false) {
      lines.push(zh ? '  ⚠ 需人工（文本重复/无法唯一子串定位）' : '  ⚠ manual (duplicate/ambiguous substring)')
    }
  }
  lines.push(zh
    ? '执行：用 /memory consolidate "<唯一子串>" ... => "<新文本>" 或 /memory remove "<唯一子串>"（走审批门）。本命令不改库。'
    : 'Apply via /memory consolidate "<substring>" ... => "<new text>" or /memory remove "<substring>" (approval-gated). This command never writes.')
  return lines.join('\n')
}

/**
 * handleMemoryCommand 的裸实现（错误由外层包装）。
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis 上下文。
 * @param {MemoryService} service - ctx.memory。
 * @param {{rawInput?: unknown, agent?: {session?: MemorySessionLike | null} | null, signal?: AbortSignal}} invocation - {rawInput, agent, signal}。
 * @returns {Promise<{kind: 'success' | 'error', text: string}>}。
 */
async function runMemoryCommand(ctx, service, invocation) {
  const text = COMMAND_TEXT[service.language] ?? COMMAND_TEXT.en
  const raw = String(invocation?.rawInput ?? '').trim()
  const [verb, ...rest] = raw.split(/\s+/)
  if (verb === undefined || verb.length === 0) {
    return { kind: 'success', text: text.usage }
  }
  switch (verb) {
    case 'list': {
      const { entries, total, truncated } = service.query(
        { limit: service.commandListLimit },
        { sessionId: /** @type {string | undefined} */ (invocation?.agent?.session?.id), session: invocation?.agent?.session },
      )
      if (total === 0) return { kind: 'success', text: text.memoryEmpty }
      const header = truncated ? text.entries(total, entries.length) : text.entriesFull(total)
      return { kind: 'success', text: `${header}\n${entries.map(renderEntryLine).join('\n')}` }
    }
    case 'query': {
      const query = rest.join(' ')
      if (query.length === 0) return { kind: 'error', text: text.queryNeedsWord }
      const { entries, total, truncated } = service.query(
        { text: query, limit: service.commandListLimit },
        { sessionId: /** @type {string | undefined} */ (invocation?.agent?.session?.id), session: invocation?.agent?.session },
      )
      if (total === 0) return { kind: 'success', text: text.noMatch(query) }
      const header = truncated ? text.matches(total, entries.length) : text.matchesFull(total)
      return { kind: 'success', text: `${header}\n${entries.map(renderEntryLine).join('\n')}` }
    }
    case 'budgets': {
      const rows = service.budgets()
      return { kind: 'success', text: `${text.budgets}\n${rows.map((/** @type {{track: string, scope: string, used: number, limit: number}} */ row) => `- ${row.track}/${row.scope}: ${row.used}/${row.limit}`).join('\n')}` }
    }
    case 'curate': {
      const rows = service.budgets()
      /** @type {Record<string, Record<string, number>>} */
      const limits = {}
      for (const row of rows) {
        if (limits[row.track] === undefined) limits[row.track] = {}
        limits[row.track][row.scope] = row.limit
      }
      const plan = analyzeCuration(service.store.listEntries(), { limits })
      return { kind: 'success', text: formatCuration(plan, service.language) }
    }
    case 'proposals': {
      const [sub, id] = rest
      if (sub === 'capture') {
        const proposalText = rest.slice(1).join(' ').trim()
        try {
          const created = service.propose({
            track: 'agent',
            scope: 'workspace',
            text: proposalText,
            source: 'manual',
          }, { agent: invocation?.agent })
          return { kind: 'success', text: text.proposalCaptured(created.track, created.scope, created.id) }
        } catch (error) {
          if (error instanceof MemoryError) return { kind: 'error', text: error.message }
          throw error
        }
      }
      if (sub === undefined) {
        const rows = /** @type {MemoryProposal[]} */ (service.store.proposalList('pending', 50))
        if (rows.length === 0) return { kind: 'success', text: text.proposalsNone }
        const lines = rows.map((proposal) => `- [${proposal.id}] ${proposal.track}/${proposal.scope}: ${proposal.text.length > 120 ? `${proposal.text.slice(0, 120)}…` : proposal.text}`).join('\n')
        return { kind: 'success', text: text.proposalsList(rows.length, lines) }
      }
      if (id === undefined) return { kind: 'error', text: text.proposalsUsage }
      if (sub === 'approve') {
        const proposal = /** @type {MemoryProposal | null} */ (service.store.proposalList('pending', 1000).find((/** @type {MemoryProposal} */ candidate) => candidate.id === id) ?? null)
        if (proposal === null) {
          return { kind: 'error', text: text.proposalNotPending(id) }
        }
        const write = { agent: invocation?.agent, gate: makeCommandGate(ctx, invocation) }
        let result
        if (proposal.action === 'replace') {
          if (proposal.targetId === null) throw new InvalidInputError(`proposal ${proposal.id} has no targetId`)
          result = await service.replace({
            track: proposal.track,
            scope: proposal.scope,
            id: proposal.targetId,
            ...(proposal.targetVersion === null ? {} : { expectedVersion: proposal.targetVersion }),
            text: proposal.text,
            source: 'proposal',
            workspaceKey: proposal.workspaceKey,
            agentKey: proposal.agentKey,
            tags: proposal.tags,
          }, write)
        } else if (proposal.action === 'remove') {
          if (proposal.targetId === null) throw new InvalidInputError(`proposal ${proposal.id} has no targetId`)
          result = await service.remove({
            track: proposal.track,
            scope: proposal.scope,
            id: proposal.targetId,
            ...(proposal.targetVersion === null ? {} : { expectedVersion: proposal.targetVersion }),
            workspaceKey: proposal.workspaceKey,
            agentKey: proposal.agentKey,
          }, write)
        } else {
          result = await service.add(
            {
              track: proposal.track,
              scope: proposal.scope,
              text: proposal.text,
              source: 'proposal',
              workspaceKey: proposal.workspaceKey,
              agentKey: proposal.agentKey,
              tags: proposal.tags,
            },
            write,
          )
        }
        try {
          service.store.proposalDecide(id, 'approved')
        } catch (error) {
          // 并发裁决（面板/另一命令已 approve/dismiss）：写已成功，别用提案状态错误掩盖它。
          if (!(error instanceof ProposalNotFoundError)) throw error
        }
        return { kind: 'success', text: text.proposalApproved(proposal.track, proposal.scope, result.entry.text, result.usage.used, result.usage.limit) }
      }
      if (sub === 'dismiss') {
        service.store.proposalDecide(id, 'dismissed')
        return { kind: 'success', text: text.proposalDismissed(id) }
      }
      return { kind: 'error', text: text.proposalsUsage }
    }
    case 'audit': {
      const rows = service.store.auditList(service.commandAuditLimit)
      // 会话日志侧缺口必须可见：门关闭时把原因与替代审计链一并说清。
      const gap = sessionAuditGateOpen() ? '' : `\n${text.auditGapNotice}`
      if (rows.length === 0) return { kind: 'success', text: `${text.auditEmpty}${gap}` }
      return { kind: 'success', text: `${text.audit(rows.length)}\n${rows.map((/** @type {{ts: number, action: string, track?: string | null, scope?: string | null, outcome?: string | null, source?: string | null}} */ row) => `- ${new Date(row.ts).toISOString()} ${row.action}${row.track ? ` ${row.track}/${row.scope}` : ''} ${row.outcome ?? ''} (${row.source ?? ''})`.trim()).join('\n')}${gap}` }
    }
    case 'adapters': {
      const registry = adapterRegistryOf(ctx)
      if (registry === null) return { kind: 'error', text: text.adapterServiceMissing }
      const list = registry.list()
      if (list.length === 0) return { kind: 'success', text: text.adaptersEmpty }
      const rows = list.map((adapter) => `- ${adapter.id} (${adapter.name}, v${adapter.version}): ${adapter.description}\n  import: ${adapter.importFormats.join(', ')}; export: ${adapter.exportFormat}`)
      return { kind: 'success', text: text.adaptersList(list.length, rows.join('\n')) }
    }
    case 'export': {
      const parsed = parseAdapterFlag(rest)
      if (parsed.flagSeen) {
        if (parsed.adapterId === undefined) return { kind: 'error', text: text.adapterBadFlag }
        const registry = adapterRegistryOf(ctx)
        if (registry === null) return { kind: 'error', text: text.adapterServiceMissing }
        const redactedEntries = service.store.listEntries().map((/** @type {MemoryEntry} */ entry) => ({
          ...entry,
          text: redactSensitiveText(entry.text),
        }))
        const payload = registry.export(parsed.adapterId, redactedEntries)
        return { kind: 'success', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }
      }
      if (rest.length > 0) return { kind: 'error', text: text.exportUsage }
      const entries = service.store.listEntries()
      const payload = {
        plugin: 'dsh-memento',
        schema: EXPORT_SCHEMA,
        exportedAt: new Date().toISOString(),
        budgets: service.budgets(),
        entries: entries.map((/** @type {MemoryEntry} */ entry) => ({
          id: entry.id,
          track: entry.track,
          scope: entry.scope,
          workspaceKey: entry.workspaceKey,
          agentKey: entry.agentKey,
          text: redactSensitiveText(entry.text),
          source: entry.source,
          tags: entry.tags,
          version: entry.version,
          createdAt: entry.createdAt,
          updatedAt: entry.updatedAt,
          lastRecalled: entry.lastRecalled,
          recallCount: entry.recallCount,
        })),
      }
      return { kind: 'success', text: JSON.stringify(payload, null, 2) }
    }
    case 'import': {
      const parsed = parseAdapterFlag(rest)
      if (parsed.flagSeen) {
        if (parsed.adapterId === undefined) return { kind: 'error', text: text.adapterBadFlag }
        return await importViaAdapter(ctx, service, parsed.adapterId, parsed.rest.join(' '), invocation, text)
      }
      const arg = rest.join(' ').trim()
      if (arg.length === 0) return { kind: 'error', text: text.importUsage }
      let payload
      if (arg.startsWith('{')) {
        try {
          payload = JSON.parse(arg)
        } catch {
          return { kind: 'error', text: text.importBadJson }
        }
      } else {
        try {
          payload = JSON.parse(readFileSync(arg, 'utf8'))
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return { kind: 'error', text: text.importReadFailed(arg, message) }
        }
      }
      const shape = payload !== null && typeof payload === 'object' ? /** @type {{plugin?: unknown, schema?: unknown, entries?: unknown}} */ (payload) : undefined
      const valid = shape !== undefined && shape.plugin === 'dsh-memento' && shape.schema === EXPORT_SCHEMA && Array.isArray(shape.entries)
      if (!valid) return { kind: 'error', text: text.importBadSchema(EXPORT_SCHEMA) }
      const rawEntries = /** @type {unknown[]} */ (shape.entries)
      if (rawEntries.length === 0) return { kind: 'error', text: text.importNoEntries }
      if (rawEntries.length > MAX_IMPORT_ENTRIES) return { kind: 'error', text: text.importTooMany(MAX_IMPORT_ENTRIES) }
      const entries = []
      for (const raw of rawEntries) {
        if (raw === null || typeof raw !== 'object') return { kind: 'error', text: text.importBadEntry }
        const entry = /** @type {{track?: unknown, scope?: unknown, text?: unknown, source?: unknown, workspaceKey?: unknown, agentKey?: unknown}} */ (raw)
        if (typeof entry.track !== 'string' || typeof entry.scope !== 'string' || typeof entry.text !== 'string' || entry.text.length === 0) {
          return { kind: 'error', text: text.importBadEntry }
        }
        entries.push({
          track: entry.track,
          scope: entry.scope,
          text: entry.text,
          ...(typeof entry.source === 'string' && entry.source.length > 0 ? { source: entry.source } : {}),
          ...(typeof entry.workspaceKey === 'string' && entry.workspaceKey.length > 0 ? { workspaceKey: entry.workspaceKey } : {}),
          ...(typeof entry.agentKey === 'string' && entry.agentKey.length > 0 ? { agentKey: entry.agentKey } : {}),
        })
      }
      // seed 单次审批 + 全量预算预检 + 单事务原子落盘；条目重获新 id 与新时间戳，召回计数归零。
      const result = await service.seed(entries, { agent: invocation?.agent, gate: makeCommandGate(ctx, invocation) })
      return { kind: 'success', text: text.imported(result.added) }
    }
    case 'add': {
      const parsed = parseCommandWrite(rest, true)
      if (parsed.kind === 'error') {
        return { kind: 'error', text: text.addNeedsText }
      }
      const write = { agent: invocation?.agent, gate: makeCommandGate(ctx, invocation) }
      const result = await service.add(
        { track: parsed.track, scope: parsed.scope, text: parsed.text, source: 'command' },
        write,
      )
      return { kind: 'success', text: text.added(parsed.track, parsed.scope, result.entry.text, result.usage.used, result.usage.limit) }
    }
    case 'remove': {
      const parsed = parseCommandWrite(rest, true)
      if (parsed.kind === 'error') return { kind: 'error', text: text.removeNeedsSubstring }
      const result = await service.remove(
        { track: parsed.track, scope: parsed.scope, match: parsed.text },
        { agent: invocation?.agent, gate: makeCommandGate(ctx, invocation) },
      )
      return { kind: 'success', text: text.removed(parsed.track, parsed.scope, result.entry.text, result.usage.used, result.usage.limit) }
    }
    case 'consolidate': {
      const joined = rest.join(' ')
      const separator = joined.indexOf(' => ')
      if (separator === -1) {
        return { kind: 'error', text: text.consolidateUsage }
      }
      let track = 'user'
      let scope = 'workspace'
      const matches = []
      for (const part of joined.slice(0, separator).split(/\s+/)) {
        const trackMatch = /^--track=(user|agent)$/.exec(part)
        if (trackMatch !== null) { track = trackMatch[1]; continue }
        const scopeMatch = /^--scope=(user-global|workspace)$/.exec(part)
        if (scopeMatch !== null) { scope = scopeMatch[1]; continue }
        if (part.length > 0) matches.push(part)
      }
      const newText = joined.slice(separator + 4).trim()
      if (matches.length === 0 || matches.length > 20) return { kind: 'error', text: text.consolidateNeedsMatches }
      if (newText.length === 0) return { kind: 'error', text: text.consolidateNeedsText }
      const result = await service.consolidate(
        { track, scope, matches, text: newText, source: 'command' },
        { agent: invocation?.agent, gate: makeCommandGate(ctx, invocation) },
      )
      return { kind: 'success', text: text.consolidated(track, scope, result.removed.length, result.entry.text, result.usage.used, result.usage.limit) }
    }
    default:
      return { kind: 'error', text: text.unknownVerb(verb) }
  }
}

/** 读取 ctx.memoryAdapters（命令路径用）；缺失返回 null（headless 未挂载时响亮报缺）。 */
function adapterRegistryOf(/** @type {import('@deepseek-ai/cordis').Context} */ ctx) {
  const registry = ctx.get('memoryAdapters')
  if (registry === null || typeof registry !== 'object' || typeof /** @type {{list?: unknown}} */ (registry).list !== 'function') return null
  return /** @type {MemoryAdapterRegistry} */ (registry)
}

/** 解析 --adapter=<id> 标志（export/import 共用；返回 {adapterId, rest, flagSeen}）。 */
function parseAdapterFlag(/** @type {string[]} */ args) {
  const rest = []
  let adapterId
  let flagSeen = false
  for (const arg of args) {
    const match = /^--adapter=([a-z0-9][a-z0-9-]*)$/.exec(arg)
    if (match !== null) {
      flagSeen = true
      adapterId = match[1]
      continue
    }
    if (arg.startsWith('--adapter')) flagSeen = true
    rest.push(arg)
  }
  return { adapterId, rest, flagSeen }
}

/**
 * 适配器导入：外部载荷（文件或内联 JSON）→ 适配器转换 → service.seed（单次审批 +
 * 全量预算预检 + 单事务原子落盘，逐条落审计）。转换失败/未知适配器响亮报错。
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis 上下文。
 * @param {MemoryService} service - ctx.memory。
 * @param {string} adapterId - 适配器 id。
 * @param {string} rawArg - 文件路径或内联 JSON。
 * @param {{rawInput?: unknown, agent?: {session?: MemorySessionLike | null} | null, signal?: AbortSignal}} invocation - 命令调用。
 * @param {CommandTextBundle} text - 文案包。
 * @returns {Promise<{kind: 'success' | 'error', text: string}>}。
 */
async function importViaAdapter(ctx, service, adapterId, rawArg, invocation, text) {
  const registry = adapterRegistryOf(ctx)
  if (registry === null) return { kind: 'error', text: text.adapterServiceMissing }
  const arg = rawArg.trim()
  if (arg.length === 0) return { kind: 'error', text: text.adapterImportUsage }
  /** @type {unknown} */
  let payload
  if (arg.startsWith('{')) {
    try {
      payload = JSON.parse(arg)
    } catch {
      return { kind: 'error', text: text.importBadJson }
    }
  } else {
    try {
      const rawText = readFileSync(arg, 'utf8')
      try {
        payload = JSON.parse(rawText)
      } catch {
        // markdown 适配器（hermes-memory-md / claude-code-memory-md）直接收原文。
        payload = rawText
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { kind: 'error', text: text.importReadFailed(arg, message) }
    }
  }
  let entries
  try {
    entries = registry.adapt(adapterId, payload).entries
  } catch (error) {
    if (error instanceof AdapterNotFoundError) {
      return { kind: 'error', text: text.adapterUnknown(adapterId) }
    }
    const message = error instanceof Error ? error.message : String(error)
    return { kind: 'error', text: text.adapterPayload(adapterId, message) }
  }
  if (entries.length === 0) return { kind: 'error', text: text.importNoEntries }
  if (entries.length > MAX_IMPORT_ENTRIES) return { kind: 'error', text: text.importTooMany(MAX_IMPORT_ENTRIES) }
  const result = await service.seed(entries, { agent: invocation?.agent, gate: makeCommandGate(ctx, invocation) })
  return { kind: 'success', text: text.adapterImported(result.added, adapterId) }
}

/** 命令写参数解析：--track/--scope 可选（默认 user/workspace，与工具一致），余下为文本。 */
function parseCommandWrite(/** @type {string[]} */ args, /** @type {boolean} */ requireText) {  let track = 'user'
  let scope = 'workspace'
  const textParts = []
  for (const arg of args) {
    const trackMatch = /^--track=(user|agent)$/.exec(arg)
    if (trackMatch !== null) { track = trackMatch[1]; continue }
    const scopeMatch = /^--scope=(user-global|workspace)$/.exec(arg)
    if (scopeMatch !== null) { scope = scopeMatch[1]; continue }
    textParts.push(arg)
  }
  const text = textParts.join(' ')
  if (requireText === true && text.length === 0) {
    return { kind: 'error', text: '需要文本参数' }
  }
  return { kind: 'ok', track, scope, text }
}

/** 条目渲染行（命令/面板共用格式；workspace 条目带 @工作区键，非共享 agent 条目带 #agent 键）。 */
function renderEntryLine(/** @type {{track: string, scope: string, workspaceKey?: string, agentKey?: string, text: string}} */ entry) {
  const workspaceTag = entry.scope === 'workspace' ? ` @${entry.workspaceKey}` : ''
  const agentTag = typeof entry.agentKey === 'string' && entry.agentKey.length > 0 ? ` #${entry.agentKey}` : ''
  return `- [${entry.track}/${entry.scope}${workspaceTag}${agentTag}] ${entry.text}`
}

/**
 * memory_recall 工具（F11）：语义不明确时把记忆 query 与近期会话历史合并
 * 返回两段式召回（"记忆 + 历史会话"）。sessionQuery 服务缺失时降级为纯记忆
 * 结果（history 段为空，绝不报错）。recall 参数、渲染语言与向量检索器读
 * live（热生效，检索器可随 retrieval.vector 变更重装）；工具描述/参数文案
 * 注册期固定（换语言重载后更新）。
 * @param {MemoryService} service - ctx.memory。
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis 上下文（查 sessionQuery）。
 * @param {{recall: {historyLimitDefault: number, snippetCap: number, snippetChars: number, windowDays: number, historyScope: 'workspace'|'global', historyAgents: 'all'|'current', taskAware: boolean, taskRecallLimit: number, taskRecallMaxChars: number}, language: 'en'|'zh', retriever?: import('./lib/retrieval.mjs').RetrievalProvider | null}} live - 运行期可变值容器（onChange 维护）。
 * @returns {object} 工具定义。
 */
export function makeMemoryRecallTool(service, ctx, live) {
  const language = live.language
  const description = language === 'zh'
    ? [
      '对记忆与会话历史的两段式召回：返回 (1) dsh-memento 库中与查询匹配的有界记忆条目，以及 (2) 经 session-query 服务的近期会话历史匹配。',
      '当仅凭记忆查询有歧义、或答案可能在更早的对话而非记忆中时使用。普通记忆查询请优先用 memory 工具的 action=query。',
      '查询对记忆条目：单词按子串、多词要求全部出现（顺序无关）的大小写不敏感匹配；对会话历史是大小写不敏感语义文本扫描。',
    ].join('\n')
    : [
      'Two-part recall over memory and session history: returns (1) bounded memory entries matching the query from the dsh-memento store, and (2) recent session-history matches via the session-query service.',
      'Use when a memory query alone is ambiguous or when the answer may live in an earlier conversation rather than in memory. For plain memory lookup prefer the memory tool with action=query.',
      'The query matches memory entries case-insensitively: a single term as a substring, multiple terms when ALL appear in any order; and is a case-insensitive semantic-text scan for session history.',
    ].join('\n')
  const parameters = language === 'zh'
    ? {
        query: '两个数据源的大小写不敏感检索词。',
        memoryLimit: '最多返回的记忆条目数（默认 10）。',
        historyLimit: '最多扫描的历史会话数（默认 8）。',
        includeId: '在记忆命中文本中带上条目 id 与版本（默认 false，节省 token）。',
      }
    : {
        query: 'Case-insensitive search terms for both sources.',
        memoryLimit: 'Max memory entries to return (default 10).',
        historyLimit: 'Max history sessions to scan (default 8).',
        includeId: 'Include entry ids and versions in the rendered memory matches (default false to save tokens).',
      }
  return defineTool({
    name: 'memory_recall',
    description,
    parameters: {
      query: { type: 'string', required: true, description: parameters.query },
      memoryLimit: { type: 'integer', description: parameters.memoryLimit },
      historyLimit: { type: 'integer', description: parameters.historyLimit },
      includeId: { type: 'boolean', description: parameters.includeId },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          memory: {
            type: 'object',
            additionalProperties: false,
            required: true,
            properties: {
              entries: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    // 必须与 publicEntry() 的返回字段逐一对齐：DSH 对工具输出做
                    // additionalProperties: false 校验，多一个未声明字段即拒绝整次调用。
                    id: { type: 'string', required: true },
                    track: { type: 'string', required: true },
                    scope: { type: 'string', required: true },
                    text: { type: 'string', required: true },
                    source: { type: 'string', required: true },
                    tags: { type: 'array', items: { type: 'string' }, required: true },
                    version: { type: 'integer', required: true },
                    sessionId: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
                  },
                },
              },
              total: { type: 'integer', required: true },
              truncated: { type: 'boolean', required: true },
            },
          },
          history: {
            type: 'object',
            additionalProperties: false,
            required: true,
            properties: {
              available: { type: 'boolean', required: true },
              error: { type: 'string' },
              sessions: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    sessionId: { type: 'string', required: true },
                    matches: { type: 'integer', required: true },
                    snippets: { type: 'array', required: true, items: { type: 'string' } },
                  },
                },
              },
            },
          },
        },
      },
      render: (/** @type {{includeId?: boolean}} */ args, /** @type {RecallToolValue} */ value) => renderMemoryRecallResult(args, value, live.language),
    },
    isConcurrencySafe: () => true,
    execute: /** @type {(args: any, exec: any) => Promise<any>} */ (async (args, exec) => {
      exec.signal.throwIfAborted()
      const sessionId = /** @type {string | undefined} */ (exec.agent?.session?.id)
      const session = /** @type {MemorySessionLike | null | undefined} */ (exec.agent?.session ?? null)
      const { agentKey, workspaceKey } = sessionScope(ctx, exec.agent?.session)
      const limit = args.memoryLimit ?? 10
      const retriever = live.retriever ?? null
      const memory = retriever === null
        ? service.query({ text: args.query, limit }, { sessionId, session, agentKey, workspaceKey })
        : await recallViaRetriever(service, retriever, args.query, limit, { sessionId, session, agentKey, workspaceKey })
      const fiberSignal = /** @type {{signal?: AbortSignal} | undefined} */ (ctx.fiber)?.signal
      const runRecall = (/** @type {AbortSignal} */ recallSignal) => recallHistory(
        ctx,
        args.query,
        args.historyLimit ?? live.recall.historyLimitDefault,
        live.recall.snippetCap,
        live.recall.snippetChars,
        recallSignal,
        /** @type {string | undefined} */ (exec.agent?.session?.header?.cwd),
        live.recall.windowDays,
        live.recall.historyScope,
        live.recall.historyAgents,
        agentKey,
      )
      let history
      if (fiberSignal && fiberSignal !== exec.signal) {
        if (fiberSignal.aborted) {
          history = await runRecall(fiberSignal)
        } else {
          const controller = new AbortController()
          const onExecAbort = () => controller.abort(exec.signal.reason)
          const onFiberAbort = () => controller.abort(fiberSignal.reason)
          exec.signal.addEventListener('abort', onExecAbort, { once: true })
          fiberSignal.addEventListener('abort', onFiberAbort, { once: true })
          try {
            history = await runRecall(controller.signal)
          } finally {
            exec.signal.removeEventListener('abort', onExecAbort)
            fiberSignal.removeEventListener('abort', onFiberAbort)
          }
        }
      } else {
        history = await runRecall(exec.signal)
      }
      return {
        ok: true,
        memory: {
          entries: memory.entries.map(publicEntry),
          total: memory.total,
          truncated: memory.truncated,
        },
        history,
      }
    }),
  })
}

/**
 * 语义召回路径（retrieval seam 的 Consumer 面）：可见条目 → 检索器排序 → 召回计数
 * + 审计。与 service.query 的子串路径对齐：命中页召回计数 +1（bumpRecall）、带
 * sessionId 时记 recalled 审计行。可见集 = 会话 cwd 工作区层 + 共享/本 agent 层
 * （与快照 visibleEntries 同语义）。
 * @param {MemoryService} service - ctx.memory（提供 store）。
 * @param {import('./lib/retrieval.mjs').RetrievalProvider} retriever - 语义检索器。
 * @param {string} query - 检索词。
 * @param {number} limit - 返回上限。
 * @param {{sessionId?: string, session?: MemorySessionLike | null, agentKey: string, workspaceKey: string}} opts - {sessionId, session, agentKey, workspaceKey}。
 * @returns {Promise<MemoryQueryResult>}。
 */
async function recallViaRetriever(service, retriever, query, limit, opts) {
  const entries = visibleEntries(
    /** @type {Array<{id: string, track: string, scope: string, workspaceKey: string, agentKey: string, text: string, createdAt: number}>} */ (service.store.listEntries()),
    opts.workspaceKey,
    opts.agentKey,
  )
  const ranked = /** @type {MemoryEntry[]} */ (await retriever.retrieve(query, entries))
  const shown = ranked.slice(0, limit)
  service.store.bumpRecall(shown.map((entry) => entry.id))
  if (opts.sessionId !== undefined) {
    service.store.auditAppend({
      action: 'recalled',
      text: query,
      outcome: 'ok',
      source: /** @type {string} */ (service.sourceLabel),
      sessionId: opts.sessionId,
    })
  }
  return { entries: shown, total: ranked.length, truncated: ranked.length > shown.length }
}

/**
 * DSH 0.4.0-rc.1 原生 sessionSearch 全文检索服务适配（覆盖标题、正文、思考块与工具调用）。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string} query
 * @param {number} limit
 * @param {number} snippetCap
 * @param {number} snippetChars
 * @param {AbortSignal} signal
 * @param {string | undefined} cwd
 * @param {'workspace'|'global'} historyScope
 * @returns {Promise<{available: boolean, sessions: Array<{sessionId: string, matches: number, snippets: string[]}>} | null>}
 */
async function recallViaSessionSearch(ctx, query, limit, snippetCap, snippetChars, signal, cwd, historyScope) {
  if (signal?.aborted) return null
  const sessionSearch = /** @type {{search?: (req: Record<string, unknown>, opts?: {signal?: AbortSignal}) => Promise<unknown>} | null | undefined} */ (ctx.get('sessionSearch'))
  if (!sessionSearch || typeof sessionSearch.search !== 'function') return null
  const boundedLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 50) : 20
  try {
    const raw = await sessionSearch.search({
      query: String(query ?? '').slice(0, 512),
      limit: boundedLimit,
      ...(historyScope !== 'global' && typeof cwd === 'string' && cwd.length > 0 ? { cwd } : {}),
    }, { signal })
    const items = Array.isArray(raw)
      ? raw
      : (Array.isArray(/** @type {{hits?: unknown[], results?: unknown[], sessions?: unknown[]}} */ (raw)?.hits)
        ? /** @type {{hits: unknown[]}} */ (raw).hits
        : (Array.isArray(/** @type {{results?: unknown[]}} */ (raw)?.results)
          ? /** @type {{results: unknown[]}} */ (raw).results
          : (Array.isArray(/** @type {{sessions?: unknown[]}} */ (raw)?.sessions)
            ? /** @type {{sessions: unknown[]}} */ (raw).sessions
            : [])))
    /** @type {Array<{sessionId: string, matches: number, snippets: string[]}>} */
    const sessions = []
    for (const item of items.slice(0, limit)) {
      const rec = /** @type {Record<string, unknown> | null | undefined} */ (item)
      const sid = typeof rec?.sessionId === 'string' ? rec.sessionId : (typeof rec?.id === 'string' ? rec.id : '')
      if (!sid) continue
      const rawSnippets = Array.isArray(rec?.snippets)
        ? rec.snippets
        : (typeof rec?.snippet === 'string' ? [rec.snippet] : (typeof rec?.excerpt === 'string' ? [rec.excerpt] : []))
      const snippets = rawSnippets
        .filter((s) => typeof s === 'string' && s.trim().length > 0)
        .slice(0, snippetCap)
        .map((s) => (s.length > snippetChars ? `${s.slice(0, snippetChars)}…` : s))
      const matches = typeof rec?.matches === 'number' && rec.matches > 0
        ? Math.floor(rec.matches)
        : Math.max(1, snippets.length)
      sessions.push({ sessionId: sid, matches, snippets })
    }
    return { available: true, sessions }
  } catch {
    return null
  }
}

/**
 * 近期会话历史召回（sessionQuery 可选；rc.6 记录形状 = {header:{id}}，事件为元数据记录）。
 * 服务端下推：filterSessions 按 historyScope（workspace=会话 cwd；global=不限工作区）
 * 与 created-at 时间窗收窄候选，再对前 N 个候选做 filterEvents 定位。historyAgents=current
 * 时用 header.agentPreset 做 opt-in 的当前 agent 隔离（投影变化后的精确过滤留给宿主
 * sessionQuery 的未来能力；默认 all 保持跨 agent 历史召回）。
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis 上下文（查 sessionQuery）。
 * @param {string} query - 检索词。
 * @param {number} limit - 最多扫描的会话数。
 * @param {number} snippetCap - 每个会话最多展示的片段数。
 * @param {number} snippetChars - 每个片段的最大字符数。
 * @param {AbortSignal} signal - 取消信号。
 * @param {string | undefined} cwd - 当前会话 cwd（服务端 cwd 过滤；缺省不加该过滤器）。
 * @param {number} windowDays - 时间窗（天）；>0 时加 created-at 下界。
 * @param {'workspace'|'global'} [historyScope] - 历史会话是否限当前工作区（默认 workspace）。
 * @param {'all'|'current'} [historyAgents] - 是否只召回当前 agentPreset 的历史（默认 all；按 header 近似）。
 * @param {string} [currentAgentKey] - 当前会话规范化 agent 键（historyAgents=current 用）。
 * @returns {Promise<{available: boolean, sessions: Array<{sessionId: string, matches: number, snippets: string[]}>, error?: string}>}。
 */
async function recallHistory(ctx, query, limit, snippetCap, snippetChars, signal, cwd, windowDays, historyScope = 'workspace', historyAgents = 'all', currentAgentKey = '') {
  const sessionQuery = ctx.get('sessionQuery')
  if (sessionQuery === undefined || sessionQuery === null) {
    const native = await recallViaSessionSearch(ctx, query, limit, snippetCap, snippetChars, signal, cwd, historyScope)
    return native ?? { available: false, sessions: [] }
  }
  const queryService = /** @type {{filterSessions: (filters: object[], signal?: AbortSignal) => Promise<Array<{header?: {id?: unknown, agentPreset?: unknown}}>>, filterEvents: (sessionId: string, filters: object[]) => Promise<Array<{seq: number}>>, readSession: (sessionId: string) => Promise<{session?: unknown, events: Array<{seq: number, type?: string, data?: unknown}>}>, readEvent?: (request: {sessionId: string, seq: number, before?: number, after?: number}) => Promise<{target?: {seq: number, type?: string, data?: unknown}, events?: Array<{seq: number, type?: string, data?: unknown}>}>}} */ (sessionQuery)
  try {
    const sessionFilters = []
    if (historyScope !== 'global' && typeof cwd === 'string' && cwd.length > 0) {
      sessionFilters.push({ kind: 'cwd', values: [cwd] })
    }
    if (Number.isInteger(windowDays) && windowDays > 0) {
      sessionFilters.push({ kind: 'created-at', from: Date.now() - windowDays * 86400000 })
    }
    const records = await queryService.filterSessions(sessionFilters, signal)
    /** @type {Array<{sessionId: string, matches: number, snippets: string[]}>} */
    const results = []
    for (const record of records.slice(0, limit)) {
      const sessionId = typeof record?.header?.id === 'string' ? record.header.id : ''
      if (sessionId.length === 0) continue
      if (historyAgents === 'current') {
        const preset = typeof record?.header?.agentPreset === 'string' ? agentKeyOf(record.header.agentPreset) : ''
        if (preset !== currentAgentKey) continue
      }
      const matched = await queryService.filterEvents(sessionId, [{ kind: 'text', text: query }])
      if (matched.length === 0) continue
      // 事件记录是元数据（seq/type/time），片段文本从整段日志按 seq 抽取。
      const snippets = []
      try {
        /** @type {Map<number, {seq: number, type?: string, data?: unknown}> | undefined} */
        let fallbackEvents
        for (const hit of matched.slice(0, snippetCap)) {
          let event
          if (typeof queryService.readEvent === 'function') {
            try {
              const window = await queryService.readEvent({ sessionId, seq: hit.seq, before: 0, after: 0 })
              event = window.target
            } catch {
              // 单条有界读失败时退回整段日志（保持旧宿主/旧 provider 的兼容路径）。
            }
          }
          if (event === undefined && fallbackEvents === undefined) {
            const snapshot = await queryService.readSession(sessionId)
            fallbackEvents = new Map(snapshot.events.map((candidate) => [candidate.seq, candidate]))
          }
          if (event === undefined) event = fallbackEvents?.get(hit.seq)
          if (event === undefined) continue
          const text = extractEventText(event)
          if (text.length > 0) snippets.push(text.length > snippetChars ? `${text.slice(0, snippetChars)}…` : text)
        }
      } catch {
        // 片段提取失败不影响已确认的命中记录；空 catch 语义：只放弃片段装饰。
      }
      results.push({ sessionId, matches: matched.length, snippets })
    }
    if (results.length === 0) {
      const native = await recallViaSessionSearch(ctx, query, limit, snippetCap, snippetChars, signal, cwd, historyScope)
      if (native !== null && native.sessions.length > 0) return native
    }
    return { available: true, sessions: results }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { available: false, sessions: [], error: message }
  }
}

/**
 * memory_recall 结果渲染（纯函数；language 选文案，未知回退 en）。
 * @param {{includeId?: boolean}} args - 调用参数（includeId 控制是否渲染 id/version）。
 * @param {object} value - 规范 JSON 结果。
 * @param {string} [language] - 'en' | 'zh'。
 * @returns {Array<{type: 'text', text: string}>} 模型可见文本。
 */
export function renderMemoryRecallResult(/** @type {{includeId?: boolean}} */ args, /** @type {RecallToolValue} */ value, language = 'en') {
  const zh = language === 'zh'
  const memoryLine = value.memory.total === 0
    ? (zh ? 'memory：没有条目命中' : 'memory: no entries matched')
    : (zh
        ? `memory：${value.memory.entries.length} 条命中${value.memory.truncated ? `（共 ${value.memory.total} 条）` : ''}\n${value.memory.entries.map((entry) => `- [${entry.track}/${entry.scope}]${args?.includeId === true ? ` id=${entry.id} v${entry.version}` : ''} ${entry.text}`).join('\n')}`
        : `memory: ${value.memory.entries.length} match${value.memory.entries.length === 1 ? '' : 'es'}${value.memory.truncated ? ` (of ${value.memory.total})` : ''}\n${value.memory.entries.map((entry) => `- [${entry.track}/${entry.scope}]${args?.includeId === true ? ` id=${entry.id} v${entry.version}` : ''} ${entry.text}`).join('\n')}`)
  const historyLines = []
  if (!value.history.available) {
    historyLines.push(value.history.error === undefined
      ? (zh ? 'history：本 profile 未提供 session-query 服务' : 'history: session-query unavailable in this profile')
      : (zh ? `history：session-query 失败（${value.history.error}）` : `history: session-query failed (${value.history.error})`))
  } else if (value.history.sessions.length === 0) {
    historyLines.push(zh ? 'history：没有匹配的会话' : 'history: no matching sessions')
  } else {
    for (const session of value.history.sessions) {
      historyLines.push(zh
        ? `- 会话 ${session.sessionId}：${session.matches} 条事件命中`
        : `- session ${session.sessionId}: ${session.matches} event match${session.matches === 1 ? '' : 'es'}`)
      for (const snippet of session.snippets) historyLines.push(`    ${snippet.replaceAll('\n', ' ')}`)
    }
  }
  return [{ type: 'text', text: `${memoryLine}\n\n${historyLines.join('\n')}` }]
}

/**
 * 注册面板 JSON 路由（F9，只读；webServer 缺失的 profile 自动跳过）。
 * 写操作（含审批）不进面板路由：审批在 DSH 内置审批 UI 完成，面板只做
 * 条目浏览/搜索/预算条/审计尾。路由随插件生命周期自动撤销。
 * options 传 live（热字段：panelEntriesLimit/panelAuditLimit/panel/language 随
 * 设置变更即时生效）。
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis 上下文。
 * @param {MemoryService} service - ctx.memory。
 * @param {{panelEntriesLimit: number, panelAuditLimit: number, panel: {enabled: boolean}, language: 'en'|'zh'}} options - 运行期可变值容器。
 */
export function registerWebRoutes(ctx, service, options) {
  ctx.inject(['webServer'], (/** @type {import('@deepseek-ai/cordis').Context} */ sctx) => {
    if (!isFiberLive(ctx) || !isFiberLive(sctx)) return
    const webServer = /** @type {{register?: (route: object) => (() => void) | undefined} | null | undefined} */ (sctx.get('webServer'))
    if (typeof webServer?.register !== 'function') return
    // webServer.register 返回的 disposer 是唯一注销途径（重复 exact 路由会抛
    // duplicate route），不随 fiber 自动撤销：逐个收集，末尾挂进一个
    // ctx.effect，fiber 卸载时逆序摘除全部路由。
    /** @type {Array<(() => void) | undefined>} */
    const routeDisposers = []
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: '/api/memento/entries',
      auth: 'required',
      handler: async (/** @type {{url?: string}} */ req, /** @type {PanelResponse} */ res, /** @type {{principal?: {kind?: string}} | undefined} */ peer) => {
        if (!allowPanelPeer(peer, res)) return
        try {
          const url = new URL(req.url ?? '', 'http://localhost')
          const filter = {
            ...(url.searchParams.get('text') ? { text: url.searchParams.get('text') } : {}),
            ...(url.searchParams.get('track') ? { track: url.searchParams.get('track') } : {}),
            ...(url.searchParams.get('scope') ? { scope: url.searchParams.get('scope') } : {}),
          }
          const rawParam = url.searchParams.get('limit')
          const raw = rawParam === null ? undefined : Number(rawParam)
          const limit = raw === undefined ? undefined : (Number.isInteger(raw) && raw > 0 ? Math.min(raw, options.panelEntriesLimit) : undefined)
          const { entries, total, truncated } = service.query({
            ...filter,
            ...(limit === undefined ? {} : { limit }),
          }, { bump: false })
          sendPanelJson(res, 200, { entries, total, truncated, budgets: service.budgets(), language: service.language, panel: { enabled: options.panel.enabled } })
        } catch (error) {
          sendPanelJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    }))
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: '/api/memento/audit',
      auth: 'required',
      handler: async (/** @type {{url?: string}} */ req, /** @type {PanelResponse} */ res, /** @type {{principal?: {kind?: string}} | undefined} */ peer) => {
        if (!allowPanelPeer(peer, res)) return
        try {
          const url = new URL(req.url ?? '', 'http://localhost')
          const raw = Number(url.searchParams.get('limit') ?? String(options.panelAuditLimit))
          const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, PANEL_AUDIT_CEILING) : options.panelAuditLimit
          sendPanelJson(res, 200, { rows: service.store.auditList(limit), language: service.language })
        } catch (error) {
          sendPanelJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    }))
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: '/api/memento/proposals',
      auth: 'required',
      handler: async (/** @type {{url?: string}} */ _req, /** @type {PanelResponse} */ res, /** @type {{principal?: {kind?: string}} | undefined} */ peer) => {
        if (!allowPanelPeer(peer, res)) return
        try {
          // 只读：仅列出 pending 提案；approve/dismiss 走 /memory 命令（用户动作 + 审批门）。
          sendPanelJson(res, 200, { proposals: service.store.proposalList('pending', 50), language: service.language })
        } catch (error) {
          sendPanelJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    }))
    // 路由随插件生命周期撤销：fiber 卸载时逆序执行全部 disposer。
    sctx.effect(() => () => {
      for (const dispose of routeDisposers.splice(0).reverse()) dispose?.()
    }, 'memento: web panel routes')
  })
}

/**
 * 面板是管理面：只允许 owner peer。3.0 路由会传 peer；测试与旧宿主没有
 * 第三个参数时保留 route auth: required 的宿主级保护，不凭空拒绝。
 * @param {{principal?: {kind?: string}} | undefined} peer - 请求 peer。
 * @param {PanelResponse} res - 响应。
 * @returns {boolean} 是否继续处理。
 */
function allowPanelPeer(peer, res) {
  if (peer === undefined || peer === null) return true
  if (peer.principal?.kind === 'owner') return true
  sendPanelJson(res, 403, { error: 'forbidden' })
  return false
}

/** 面板 JSON 响应（node:http）。 */
function sendPanelJson(/** @type {PanelResponse} */ res, /** @type {number} */ status, /** @type {unknown} */ value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

export { MemoryError, InvalidInputError, BudgetExceededError, EntryNotFoundError, AmbiguousMatchError, VersionConflictError, WriteDeniedError, NoAgentError, ProposalNotFoundError, AdapterNotFoundError, AdapterPayloadError }
export { buildWriteReason, isMemoryWriteRequest, applyWritePolicy, normalizeWritePolicy, resolveWritePolicy, validateWritePolicies, parseWriteReason }
export { openMemoryStore, openJsonMemoryStore, resolveDbPath }
export { renderSnapshot, visibleEntries }
export { workspaceKeyOf }
export { validateBudgets, budgetReport, budgetLimits, checkBudget }
export { MemoryProtocolCore, PROTOCOL_ID, PROTOCOL_VERSION, PROTOCOL_URI, normalizeTags, validateMemoryEntry, validateExportEnvelope, validateAuditRow, MAX_TAGS_PER_ENTRY, MAX_TAG_LENGTH }
export { MemoryAdapterRegistry }
export { REFERENCE_ADAPTERS }
