// lib/store.mjs — 本地 SQLite Provider（零 DSH 依赖，仅 node: 内置模块）。
//
// 单文件库（WAL），表结构支撑 双轨 × 双层 × 条目文本 + 元数据（来源、创建/更新
// 时间、会话 id）。replace/remove 用唯一子串匹配（instr，绕开 LIKE 转义问题），
// 不唯一/零命中时报错要求更具体。另有插件自有审计表 audit：每条记忆变更/快照
// 落一行（动作、结果、审批来源、会话 id），与审批 seam 的 approval/asked +
// approval/decided 审计对一起构成完整审计链。
//
// Provider 不做预算裁决（那是 Service 层职责），也绝不静默截断。

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync, existsSync, renameSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { SCHEMA_VERSION, DEFAULT_DB_NAME, DEFAULT_JSON_DB_NAME, TRACKS, SCOPES, ERROR_CODES, MAX_QUERY_LIMIT, MAX_CONSOLIDATE_MATCHES } from './constants.mjs'
import { findUniqueMatch, requireUniqueMatch } from './match.mjs'
import { tokenizeQuery, scoreEntry } from './query.mjs'
import { redactSensitiveText } from './gate.mjs'
import { StoreError, InvalidInputError, EntryNotFoundError, AmbiguousMatchError, VersionConflictError, ProposalNotFoundError } from './errors.mjs'

/**
 * @typedef {object} EntryRow - entries 表 SELECT 行（toEntry 输入）。
 * @property {string} id
 * @property {'user' | 'agent'} track
 * @property {'user-global' | 'workspace'} scope
 * @property {string} workspace_key
 * @property {string} agent_key
 * @property {string} text
 * @property {string} source
 * @property {string} tags
 * @property {number} version
 * @property {number} created_at
 * @property {number} updated_at
 * @property {number | null} last_recalled
 * @property {number} recall_count
 * @property {string | null} session_id
 * @typedef {object} StoreInsertInput
 * @property {string} track
 * @property {string} scope
 * @property {string} [workspaceKey]
 * @property {string} [agentKey]
 * @property {string} text
 * @property {string[]} [tags]
 * @property {number} [version]
 * @property {string} [source]
 * @property {string | null} [sessionId]
 * @typedef {object} StoreMatchInput
 * @property {string} track
 * @property {string} scope
 * @property {string} [match]
 * @property {string} [id]
 * @property {number} [expectedVersion]
 * @property {string} [agentKey]
 * @property {string} [workspaceKey]
 * @typedef {object} StoreReplaceInput
 * @property {string} track
 * @property {string} scope
 * @property {string} [match]
 * @property {string} [id]
 * @property {string} text
 * @property {string[]} [tags]
 * @property {number} [expectedVersion]
 * @property {string | null} [sessionId]
 * @property {string} [agentKey]
 * @property {string} [workspaceKey]
 * @typedef {object} StoreQueryFilter
 * @property {string} [track]
 * @property {string} [scope]
 * @property {string} [text]
 * @property {string} [id]
 * @property {number} [limit]
 * @property {string} [agentKey]
 * @property {string} [workspaceKey]
 * @property {boolean} [bump] - false = 只读浏览，不更新 recall_count/last_recalled。
 * @property {string[]} [tags] - 需全部命中的标签（JSON 精确值匹配）。
 * @typedef {object} AuditInput
 * @property {string} action
 * @property {string | null} [track]
 * @property {string | null} [scope]
 * @property {string | null} [entryId]
 * @property {string | null} [text]
 * @property {string | null} [outcome]
 * @property {string | null} [source]
 * @property {string | null} [sessionId]
 * @typedef {object} AuditRow - audit 表 SELECT 行。
 * @property {number} seq
 * @property {number} ts
 * @property {string} action
 * @property {string | null} track
 * @property {string | null} scope
 * @property {string | null} entry_id
 * @property {string | null} text
 * @property {string | null} outcome
 * @property {string | null} source
 * @property {string | null} session_id
 * @typedef {object} ProposalRow - proposals 表 SELECT 行。
 * @property {string} id
 * @property {string} kind
 * @property {string} track
 * @property {string} scope
 * @property {string} workspace_key
 * @property {string} agent_key
 * @property {string} text
 * @property {string} source
 * @property {string | null} session_id
 * @property {string} tags
 * @property {string} action
 * @property {string | null} target_id
 * @property {number | null} target_version
 * @property {string} status
 * @property {number} created_at
 * @property {number | null} decided_at
 * @typedef {import('node:sqlite').DatabaseSync} Db
 * @typedef {import('../types.js').MemoryEntry} MemoryEntry
 * @typedef {import('../types.js').MemoryQueryResult} MemoryQueryResult
 * @typedef {object} Store - openMemoryStore 返回的 Provider 句柄。
 * @property {Db} db
 * @property {string} path
 * @property {boolean} ftsEnabled
 * @property {(input: StoreInsertInput) => MemoryEntry} insertEntry
 * @property {(inputs: StoreInsertInput[]) => MemoryEntry[]} seedEntries
 * @property {(input: StoreReplaceInput) => {previous: MemoryEntry, entry: MemoryEntry}} replaceEntry
 * @property {(input: StoreMatchInput) => MemoryEntry} removeEntry
 * @property {(input: {track: string, scope: string, matches: string[], text: string, source?: string, workspaceKey?: string, sessionId?: string | null}) => {removed: MemoryEntry[], entry: MemoryEntry}} consolidateEntries
 * @property {(filter?: StoreQueryFilter) => MemoryQueryResult} queryEntries
 * @property {() => MemoryEntry[]} listEntries
 * @property {(id: string) => MemoryEntry | undefined} entryById
 * @property {(ids: string[]) => void} bumpRecall
 * @property {(track: string, scope: string, match: string, opts?: {agentKey?: string, workspaceKey?: string}) => MemoryEntry[]} matchCandidates
 * @property {(track: string, scope: string) => number} usage
 * @property {(row: AuditInput) => object} auditAppend
 * @property {(limit?: number) => object[]} auditList
 * @property {(input: object) => object | null} proposalUpsert
 * @property {(status?: string, limit?: number) => object[]} proposalList
 * @property {(id: string, status: 'approved' | 'dismissed') => object} proposalDecide
 * @property {() => void} close
 */

/** WAL 之外的 PRAGMA：串行写 + 等待锁上限。 */
const PRAGMAS = 'PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;'

/**
 * POSIX 上把记忆库主文件与已存在的 WAL/-shm 边车收紧为属主读写（0600）。
 * 边车由 SQLite 惰性创建，因此在 PRAGMA WAL 生效之后调用、只 chmod 已存在的
 * 文件（尽力而为，避免为 chmod 触发边车创建）；Windows 无 POSIX 权限位，跳过。
 * @param {string} dbPath - 主库绝对路径。
 * @param {{platform?: string, chmod?: (path: string, mode: number) => void, exists?: (path: string) => boolean}} [io] - 测试注入用。
 */
export function chmodOwned(dbPath, io = {}) {
  const platform = io.platform ?? process.platform
  const chmod = io.chmod ?? chmodSync
  const exists = io.exists ?? existsSync
  if (platform === 'win32') return
  chmod(dbPath, 0o600)
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${dbPath}${suffix}`
    if (exists(sidecar)) chmod(sidecar, 0o600)
  }
}

/**
 * 解析记忆库绝对路径。
 * - 显式绝对路径：原样规范化。
 * - 显式相对路径：相对 harness 主目录（$DSH_HOME；未导出时回退 ~/.dsh）。
 * - 空值：<harness 主目录>/dsh-memento/memory.db。
 * $DSH_HOME 未导出时回退 ~/.dsh——与官方 harness 的 resolveDshHome() 文档化回退
 * 同语义。dsh 启动不会把解析出的主目录写回 process.env.DSH_HOME，插件自己兜底
 * 才能避免默认 Windows 配置在真实 boot 时整体崩溃（issue #1）。
 * @param {string} [dbPath] - Config.dbPath。
 * @param {string|undefined} [dshHome] - 环境 $DSH_HOME（测试注入）。
 * @param {'sqlite'|'json'} [backend] - 存储后端（决定默认文件名）。
 * @returns {string} 绝对路径。
 */
export function resolveDbPath(dbPath, dshHome = process.env.DSH_HOME, backend = 'sqlite') {
  const home = typeof dshHome === 'string' && dshHome.length > 0 ? dshHome : path.join(homedir(), '.dsh')
  if (dbPath) {
    return path.isAbsolute(dbPath) ? path.normalize(dbPath) : path.resolve(home, dbPath)
  }
  return path.join(home, 'dsh-memento', backend === 'json' ? DEFAULT_JSON_DB_NAME : DEFAULT_DB_NAME)
}

/**
 * 校验 track/scope 词汇（写路径入口）。非法值响亮失败，绝不落到 SQL。
 * @param {string} track - 轨道。
 * @param {string} scope - 作用域。
 * @returns {{track: 'user' | 'agent', scope: 'user-global' | 'workspace'}} 原值（已校验）。
 */
export function assertScope(track, scope) {
  if (!/** @type {readonly string[]} */ (TRACKS).includes(track) || !/** @type {readonly string[]} */ (SCOPES).includes(scope)) {
    throw new InvalidInputError(`invalid memory scope: track=${JSON.stringify(track)} scope=${JSON.stringify(scope)} (track ∈ ${TRACKS.join('|')}, scope ∈ ${SCOPES.join('|')})`)
  }
  return { track: /** @type {'user' | 'agent'} */ (track), scope: /** @type {'user-global' | 'workspace'} */ (scope) }
}

/** 把 SELECT 行映射为稳定条目形状。 */
function toEntry(/** @type {EntryRow} */ row) {
  return {
    id: row.id,
    track: row.track,
    scope: row.scope,
    workspaceKey: row.workspace_key,
    agentKey: row.agent_key,
    text: row.text,
    source: row.source,
    tags: parseTags(row.tags),
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastRecalled: row.last_recalled,
    recallCount: row.recall_count,
    sessionId: row.session_id,
  }
}

/** 解析 tags 列（JSON 数组；列是 Provider 自写，损坏即 STORE_CORRUPT 响亮失败）。 */
function parseTags(/** @type {string} */ raw) {
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.some((tag) => typeof tag !== 'string')) {
      throw new Error(`tags column is not a string array: ${raw}`)
    }
    return /** @type {string[]} */ (parsed)
  } catch (error) {
    throw new StoreError(ERROR_CODES.STORE_CORRUPT, `memory database has a corrupt tags column: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 把 proposals SELECT 行映射为稳定提案形状。 */
function toProposal(/** @type {ProposalRow} */ row) {
  return {
    id: row.id,
    kind: row.kind,
    track: row.track,
    scope: row.scope,
    workspaceKey: row.workspace_key,
    agentKey: row.agent_key,
    text: row.text,
    source: row.source,
    sessionId: row.session_id,
    tags: parseTags(row.tags),
    action: row.action,
    targetId: row.target_id,
    targetVersion: row.target_version,
    status: row.status,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  }
}

/**
 * 打开（或创建）记忆库并迁移到当前 schema。库损坏/版本过新在打开点响亮抛出。
 * @param {string} dbPath - 绝对路径。
 * @param {{retentionDays?: number}} [options] - {retentionDays}：>0 时裁剪超过保留天数的审计行。
 * @returns {Store} store：插入/更新/删除/查询/审计/关闭。
 */
export function openMemoryStore(dbPath, options = {}) {
  const inMemory = dbPath === ':memory:'
  if (!inMemory) mkdirSync(path.dirname(dbPath), { recursive: true })
  let db
  try {
    db = new DatabaseSync(dbPath)
  } catch (error) {
    throw new StoreError(
      ERROR_CODES.STORE_CORRUPT,
      `cannot open memory database at ${dbPath}: ${error instanceof Error ? error.message : String(error)}`,
      { path: dbPath },
    )
  }
  let ftsEnabled = false
  try {
    db.exec(PRAGMAS)
    // S4：边车（-wal/-shm）在 PRAGMA 生效后才被惰性创建，此处统一收紧权限。
    if (!inMemory) chmodOwned(dbPath)
    migrate(db, inMemory ? ':memory:' : dbPath)
    ftsEnabled = ensureFts5TrigramIndex(db)
    pruneAudit(db, options.retentionDays ?? 0)
  } catch (error) {
    closeDb(db)
    if (error instanceof StoreError) throw error
    throw new StoreError(
      ERROR_CODES.STORE_CORRUPT,
      `memory database at ${dbPath} failed schema validation: ${error instanceof Error ? error.message : String(error)}`,
      { path: dbPath },
    )
  }

  const store = {
    db,
    path: dbPath,
    ftsEnabled,

    /**
     * 新增一条记忆。
     * @param {StoreInsertInput} input - {track, scope, workspaceKey, text, source, sessionId}。
     * @returns {MemoryEntry} 已落盘条目。
     */
    insertEntry(input) {
      return insertOne(db, input)
    },

    /**
     * 批量插入（事务内原子：任一条失败整体回滚，绝无部分写入）。
     * @param {StoreInsertInput[]} inputs - 与 insertEntry 相同的输入数组。
     * @returns {MemoryEntry[]} 已落盘条目（与输入同序）。
     */
    seedEntries(inputs) {
      if (!Array.isArray(inputs) || inputs.length === 0) {
        throw new InvalidInputError('seed requires a non-empty entry list')
      }
      return withTransaction(db, () => inputs.map((input) => insertOne(db, input)))
    },

    /**
     * 按 id 或唯一子串匹配并替换文本（事务内匹配+更新，原子）。版本自增（协议 v1：
     * 每次替换 version = previous.version + 1，审计链据此重建演进史）。id 优先于 match；
     * expectedVersion 若不匹配则抛 VersionConflictError（乐观并发）。
     * @param {StoreReplaceInput} input - {track, scope, id?|match, expectedVersion?, text, tags?, sessionId}。
     * @returns {{previous: MemoryEntry, entry: MemoryEntry}} 旧条目与更新后的条目。
     */
    replaceEntry(input) {
      const { track, scope } = assertScope(input.track, input.scope)
      assertTargetInput(input)
      if (typeof input.text !== 'string' || input.text.length === 0) {
        throw new InvalidInputError('entry text must be a non-empty string')
      }
      return withTransaction(db, () => {
        const target = resolveEntryForWrite(db, input, track, scope)
        assertExpectedVersion(target, input.expectedVersion)
        const tags = input.tags === undefined ? target.tags : input.tags
        db.prepare('UPDATE entries SET text = ?, tags = ?, version = version + 1, updated_at = ?, session_id = ? WHERE id = ?')
          .run(input.text, JSON.stringify(tags), Date.now(), input.sessionId ?? null, target.id)
        return { previous: target, entry: getEntry(db, target.id) }
      })
    },

    /**
     * 按唯一子串匹配并删除（事务内匹配+删除，原子）。
     * @param {StoreMatchInput} input - {track, scope, id?|match, expectedVersion?}。
     * @returns {MemoryEntry} 被删除的条目。
     */
    removeEntry(input) {
      const { track, scope } = assertScope(input.track, input.scope)
      assertTargetInput(input)
      return withTransaction(db, () => {
        const target = resolveEntryForWrite(db, input, track, scope)
        assertExpectedVersion(target, input.expectedVersion)
        db.prepare('DELETE FROM entries WHERE id = ?').run(target.id)
        return target
      })
    },

    /**
     * 事务内按多个唯一子串整合：逐一定位（零/多命中响亮报错）→ 全部删除 → 插入新条目。
     * 任一步失败整体回滚（原子，绝无部分写入）。新条目 version 从 1 开始（全新条目）。
     * @param {{track: string, scope: string, matches: string[], text: string, source?: string, workspaceKey?: string, agentKey?: string, tags?: string[], sessionId?: string | null}} input - 整合方案。
     * @returns {{removed: MemoryEntry[], entry: MemoryEntry}} 被删除的旧条目与新条目。
     */
    consolidateEntries(input) {
      const { track, scope } = assertScope(input.track, input.scope)
      if (!Array.isArray(input.matches) || input.matches.length === 0 || input.matches.length > MAX_CONSOLIDATE_MATCHES) {
        throw new InvalidInputError(`consolidate matches must be an array of 1..${MAX_CONSOLIDATE_MATCHES} non-empty strings`)
      }
      if (typeof input.text !== 'string' || input.text.length === 0) {
        throw new InvalidInputError('entry text must be a non-empty string')
      }
      for (const match of input.matches) {
        if (typeof match !== 'string' || match.length === 0) {
          throw new InvalidInputError(`consolidate matches must be an array of 1..${MAX_CONSOLIDATE_MATCHES} non-empty strings`)
        }
      }
      return withTransaction(db, () => {
        const removed = []
        for (const match of input.matches) {
          const found = matchEntries(db, track, scope, match)
          const target = requireUniqueMatch(findUniqueMatch(found, match), { track, scope, match }, { EntryNotFoundError, AmbiguousMatchError })
          db.prepare('DELETE FROM entries WHERE id = ?').run(target.id)
          removed.push(target)
        }
        const entry = insertOne(db, {
          track, scope, text: input.text,
          workspaceKey: input.workspaceKey,
          agentKey: input.agentKey,
          tags: input.tags,
          source: input.source,
          sessionId: input.sessionId ?? null,
        })
        return { removed, entry }
      })
    },

    /**
     * 查询条目：单词/空查询走大小写不敏感子串过滤（instr，ASCII 折叠；CJK 无大小写
     * 不受影响）；多词查询先按词项切分，要求所有词项出现（AND，顺序无关）并按词频/短语
     * 打分排序——修多词短语与词序不同失手。数量上限与召回计数自增不变。
     * 排序按召回频次（高频即重要）：recall_count DESC, updated_at DESC, id；命中页的条目
     * 召回计数 +1（last_recalled 同步）。快照用 listEntries 保持创建序（冻结块稳定优先）。
     *
     * 两个可选隔离过滤与会话可见集（lib/snapshot.mjs 的 visibleEntries）同语义：
     * agentKey 限「共享层 + 本键」；workspaceKey 限「user-global 全见 + workspace 仅本键」。
     * 缺省不过滤（管理面/面板/命令全量视图，向后兼容）。
     * @param {StoreQueryFilter} [filter] - {track, scope, text, limit, agentKey, workspaceKey, bump}。
     * @returns {MemoryQueryResult}。
     */
    queryEntries(filter = {}) {
      const conditions = []
      const params = []
      if (filter.track !== undefined) { conditions.push('track = ?'); params.push(filter.track) }
      if (filter.scope !== undefined) { conditions.push('scope = ?'); params.push(filter.scope) }
      if (typeof filter.id === 'string' && filter.id.length > 0) { conditions.push('id = ?'); params.push(filter.id) }
      if (typeof filter.agentKey === 'string') {
        // 会话内读过滤：共享层 + 指定 agent 键（管理面不传该过滤，保持全量视图）。
        conditions.push("(agent_key = '' OR agent_key = ?)"); params.push(filter.agentKey)
      }
      if (typeof filter.workspaceKey === 'string') {
        // 会话内读过滤：user-global 全见；workspace 层只匹配本会话 cwd 键。
        // 不能简化成 workspace_key = ? 的单条件——那会连共享层一起过滤掉。
        conditions.push("(scope = 'user-global' OR (scope = 'workspace' AND workspace_key = ?))")
        params.push(filter.workspaceKey)
      }
      for (const tag of filter.tags ?? []) {
        conditions.push('instr(tags, ?) > 0')
        params.push(JSON.stringify(tag))
      }
      const requested = Number.isInteger(filter.limit) && filter.limit > 0 ? filter.limit : MAX_QUERY_LIMIT
      const limit = Math.min(requested, MAX_QUERY_LIMIT)

      // 查询词项化：多词（≥2 词项）走"全部词项命中（AND，顺序无关）+ 词频/短语
      // 打分"路径，修多词短语/词序不同失手；单词/空/纯标点查询保持原 instr
      // 整串子串语义，确保既有行为零回归。
      const baseConditions = [...conditions]
      const baseParams = [...params]
      const terms = typeof filter.text === 'string' && filter.text.length > 0 ? tokenizeQuery(filter.text) : []
      if (terms.length >= 2) {
        if (ftsEnabled) {
          // FTS5 trigram 候选预筛（仅对 >=3 字符的词项启用；<=2 字中文/短词由后续 scoreEntry + instr 精确兜底）。
          const ftsTerms = terms.filter((term) => [...term].length >= 3)
          if (ftsTerms.length > 0) {
            conditions.push('rowid IN (SELECT rowid FROM entries_fts WHERE entries_fts MATCH ?)')
            params.push(ftsTerms.map(escapeFts5Phrase).join(' AND '))
          }
        }
        const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
        let all = /** @type {EntryRow[]} */ (db.prepare(`SELECT * FROM entries ${where}`).all(...params))
        let scored = []
        for (const row of all) {
          const score = scoreEntry(row.text, terms, filter.text)
          if (score !== null) scored.push({ row, score })
        }
        if (scored.length === 0) {
          // Only fall back to NFKC-normalized scan when direct matching found nothing
          const baseWhere = baseConditions.length > 0 ? `WHERE ${baseConditions.join(' AND ')}` : ''
          const fallbackRows = conditions.length > baseConditions.length
            ? /** @type {EntryRow[]} */ (db.prepare(`SELECT * FROM entries ${baseWhere}`).all(...baseParams))
            : all
          for (const row of fallbackRows) {
            const score = scoreEntry(row.text.normalize('NFKC'), terms, filter.text)
            if (score !== null) scored.push({ row, score })
          }
        }
        scored.sort((a, b) => b.score - a.score
          || b.row.recall_count - a.row.recall_count
          || b.row.updated_at - a.row.updated_at
          || (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0))
        const total = scored.length
        const page = scored.slice(0, limit).map((item) => item.row)
        if (filter.bump !== false && page.length > 0) {
          const placeholders = page.map(() => '?').join(', ')
          db.prepare(`UPDATE entries SET recall_count = recall_count + 1, last_recalled = ? WHERE id IN (${placeholders})`)
            .run(Date.now(), ...page.map((row) => row.id))
        }
        return { entries: page.map(toEntry), total, truncated: total > page.length }
      }
      if (terms.length === 1) {
        const singleTerm = /** @type {string} */ (terms[0])
        if (ftsEnabled && [...singleTerm].length >= 3) {
          conditions.push('rowid IN (SELECT rowid FROM entries_fts WHERE entries_fts MATCH ?)')
          params.push(escapeFts5Phrase(singleTerm))
        }
        // <=2 字中文/短词自动走 instr 回退；>=3 字词项叠加 instr 保持精确子串语义。
        conditions.push('instr(lower(text), lower(?)) > 0'); params.push(singleTerm)
        const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
        const directTotal = /** @type {number} */ (db.prepare(`SELECT COUNT(*) AS n FROM entries ${where}`).get(...params).n)
        if (directTotal === 0) {
          // NFKC fallback for full-width/half-width alphanumeric matching (e.g. ＡＢＣ vs ABC, １２３ vs 123)
          const baseWhere = baseConditions.length > 0 ? `WHERE ${baseConditions.join(' AND ')}` : ''
          const candidates = /** @type {EntryRow[]} */ (db.prepare(`SELECT * FROM entries ${baseWhere} ORDER BY recall_count DESC, updated_at DESC, id`).all(...baseParams))
          const needle = singleTerm.normalize('NFKC').toLowerCase()
          const matched = candidates.filter((row) => row.text.normalize('NFKC').toLowerCase().includes(needle))
          const page = matched.slice(0, limit)
          if (filter.bump !== false && page.length > 0) {
            const placeholders = page.map(() => '?').join(', ')
            db.prepare(`UPDATE entries SET recall_count = recall_count + 1, last_recalled = ? WHERE id IN (${placeholders})`)
              .run(Date.now(), ...page.map((row) => row.id))
          }
          return { entries: page.map(toEntry), total: matched.length, truncated: matched.length > page.length }
        }
      } else if (typeof filter.text === 'string' && filter.text.length > 0) {
        // 纯标点/无词项：保留原整串子串语义（避免退化成"匹配全部"）。
        conditions.push('instr(lower(text), lower(?)) > 0'); params.push(filter.text)
      }
      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
      const total = /** @type {number} */ (db.prepare(`SELECT COUNT(*) AS n FROM entries ${where}`).get(...params).n)
      const rows = /** @type {EntryRow[]} */ (db.prepare(`SELECT * FROM entries ${where} ORDER BY recall_count DESC, updated_at DESC, id LIMIT ?`)
        .all(...params, limit))
      if (filter.bump !== false && rows.length > 0) {
        const placeholders = rows.map(() => '?').join(', ')
        db.prepare(`UPDATE entries SET recall_count = recall_count + 1, last_recalled = ? WHERE id IN (${placeholders})`)
          .run(Date.now(), ...rows.map((row) => row.id))
      }
      return { entries: rows.map(toEntry), total, truncated: total > rows.length }
    },

    /** @returns {MemoryEntry[]} 全部条目（快照/报表用）。 */
    listEntries() {
      return /** @type {EntryRow[]} */ (db.prepare('SELECT * FROM entries ORDER BY created_at, id').all()).map(toEntry)
    },

    /**
     * 按 id 读取条目（未找到返回 undefined；写路径的可见性/作用域校验由协议层负责）。
     * @param {string} id - 条目 id。
     * @returns {MemoryEntry | undefined}。
     */
    entryById(id) {
      if (typeof id !== 'string' || id.length === 0) return undefined
      const row = /** @type {EntryRow | undefined} */ (db.prepare('SELECT * FROM entries WHERE id = ?').get(id))
      return row === undefined ? undefined : toEntry(row)
    },

    /**
     * 给指定条目召回计数 +1（last_recalled 同步落地）。语义召回路径
     * （memory_recall 走 vector 检索器）复用此面，与 queryEntries 的命中页计数一致。
     * @param {string[]} ids - 命中条目 id 列表（空数组为无操作）。
     * @returns {void}。
     */
    bumpRecall(ids) {
      if (ids.length === 0) return
      const placeholders = ids.map(() => '?').join(', ')
      db.prepare(`UPDATE entries SET recall_count = recall_count + 1, last_recalled = ? WHERE id IN (${placeholders})`)
        .run(Date.now(), ...ids)
    },

    /**
     * 无界候选匹配（replace/remove/consolidate 的定位语义；大小写不敏感）。
     * 可选隔离过滤（写定位 = 会话可见集）：agentKey 限制共享层 + 指定键；
     * scope='workspace' 且给出 workspaceKey 时按会话 cwd 键精确过滤。
     * 不带 limit——定位必须覆盖该层全部可见条目，绝不静默截断。
     * @param {string} track - 轨道。
     * @param {string} scope - 作用域。
     * @param {string} match - 目标子串。
     * @param {{agentKey?: string, workspaceKey?: string}} [opts] - 隔离过滤（缺省不过滤，向后兼容）。
     * @returns {MemoryEntry[]} 候选条目（创建序）。
     */
    matchCandidates(track, scope, match, opts = {}) {
      return matchEntries(db, track, scope, match, opts)
    },

    /**
     * (track, scope) 当前字符用量（JS 字符数，与 lib/budget.mjs 一致）。
     * @param {string} track - 轨道。
     * @param {string} scope - 作用域。
     * @returns {number} 用量。
     */
    usage(track, scope) {
      let used = 0
      const rows = /** @type {Array<{text: string}>} */ (db.prepare('SELECT text FROM entries WHERE track = ? AND scope = ?').all(track, scope))
      for (const row of rows) {
        used += row.text.length
      }
      return used
    },

    /**
     * 追加一条审计记录（插件自有审计账本，独立于会话日志）。
     * @param {AuditInput} row - {action, track, scope, entryId, text, outcome, source, sessionId}。
     * @returns {object} 审计行（含 seq 与 ts）。
     */
    auditAppend(row) {
      const ts = Date.now()
      const safeText = typeof row.text === 'string' ? redactSensitiveText(row.text) : (row.text ?? null)
      db.prepare(`INSERT INTO audit (ts, action, track, scope, entry_id, text, outcome, source, session_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(ts, row.action, row.track ?? null, row.scope ?? null, row.entryId ?? null,
          safeText, row.outcome ?? null, row.source ?? null, row.sessionId ?? null)
      return { seq: Number(db.prepare('SELECT last_insert_rowid() AS seq').get().seq), ts, ...row, text: safeText }
    },

    /**
     * 最近审计行（面板/审计用）。
     * @param {number} [limit] - 上限。
     * @returns {object[]} 按时间倒序。
     */
    auditList(limit = 100) {
      return /** @type {AuditRow[]} */ (db.prepare('SELECT * FROM audit ORDER BY seq DESC LIMIT ?').all(limit))
        .map((row) => ({
          seq: row.seq,
          ts: row.ts,
          action: row.action,
          track: row.track,
          scope: row.scope,
          entryId: row.entry_id,
          text: row.text,
          outcome: row.outcome,
          source: row.source,
          sessionId: row.session_id,
        }))
    },

    /** 关闭连接（幂等）。 */
    close() {
      closeDb(db)
    },

    /**
     * 幂等插入提案：同 (session_id, kind) 已存在则跳过并返回 null（INSERT OR IGNORE）。
     * @param {{kind: string, track: string, scope: string, workspaceKey?: string, agentKey?: string, text: string, source?: string, sessionId?: string | null, tags?: string[], action?: string, targetId?: string | null, targetVersion?: number | null}} input - 提案内容。
     * @returns {object | null} 已落盘提案；幂等命中返回 null。
     */
    proposalUpsert(input) {
      const { track, scope } = assertScope(input.track, input.scope)
      if (typeof input.text !== 'string' || input.text.length === 0) {
        throw new InvalidInputError('proposal text must be a non-empty string')
      }
      const id = randomUUID()
      const ts = Date.now()
      const result = db.prepare(`INSERT OR IGNORE INTO proposals
        (id, kind, track, scope, workspace_key, agent_key, text, source, session_id, tags, action, target_id, target_version, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`)
        .run(id, input.kind, track, scope, input.workspaceKey ?? '', input.agentKey ?? '', input.text,
          input.source ?? 'dsh-memento', input.sessionId ?? null, JSON.stringify(input.tags ?? []),
          input.action ?? 'add', input.targetId ?? null, input.targetVersion ?? null, ts)
      if (result.changes === 0) return null
      return toProposal(/** @type {ProposalRow} */ (db.prepare('SELECT * FROM proposals WHERE id = ?').get(id)))
    },

    /**
     * 提案列表（按创建时间升序；可按状态过滤）。
     * @param {string} [status] - pending/approved/dismissed；省略返回全部。
     * @param {number} [limit] - 上限（默认 100）。
     * @returns {object[]} 提案数组。
     */
    proposalList(status, limit = 100) {
      const where = status === undefined ? '' : 'WHERE status = ?'
      const params = status === undefined ? [limit] : [status, limit]
      const rows = /** @type {ProposalRow[]} */ (db.prepare(`SELECT * FROM proposals ${where} ORDER BY created_at, id LIMIT ?`).all(...params))
      return rows.map(toProposal)
    },

    /**
     * 裁决提案：pending → approved/dismissed（事务内定位+更新原子执行；
     * 非 pending 响亮报错，approve 与 dismiss 并发时先到者赢、后到者报错）。
     * @param {string} id - 提案 id。
     * @param {'approved' | 'dismissed'} status - 目标状态。
     * @returns {object} 已裁决提案。
     */
    proposalDecide(id, status) {
      if (status !== 'approved' && status !== 'dismissed') {
        throw new InvalidInputError(`proposal decision must be approved or dismissed, got ${JSON.stringify(status)}`)
      }
      return withTransaction(db, () => {
        const row = /** @type {ProposalRow | undefined} */ (db.prepare('SELECT * FROM proposals WHERE id = ?').get(id))
        if (row === undefined) throw new ProposalNotFoundError(id)
        if (row.status !== 'pending') throw new ProposalNotFoundError(id, `already ${row.status}`)
        db.prepare('UPDATE proposals SET status = ?, decided_at = ? WHERE id = ?').run(status, Date.now(), id)
        return toProposal(/** @type {ProposalRow} */ (db.prepare('SELECT * FROM proposals WHERE id = ?').get(id)))
      })
    },
  }
  return store
}

/** 按 id 读取单条。 */
function getEntry(/** @type {Db} */ db, /** @type {string} */ id) {
  const row = /** @type {EntryRow | undefined} */ (db.prepare('SELECT * FROM entries WHERE id = ?').get(id))
  if (row === undefined) throw new StoreError(ERROR_CODES.STORE_CORRUPT, `entry ${id} vanished mid-transaction`)
  return toEntry(row)
}

/** 校验并插入单条（insertEntry 与 seedEntries 共用；调用方决定是否在事务内）。version 缺省从 1 开始。 */
function insertOne(/** @type {Db} */ db, /** @type {StoreInsertInput} */ input) {
  const { track, scope } = assertScope(input.track, input.scope)
  if (typeof input.text !== 'string' || input.text.length === 0) {
    throw new InvalidInputError('entry text must be a non-empty string')
  }
  if (input.tags !== undefined && !Array.isArray(input.tags)) {
    throw new InvalidInputError('entry tags must be an array of strings')
  }
  const tags = input.tags ?? []
  const version = input.version ?? 1
  if (!Number.isInteger(version) || version < 1) {
    throw new InvalidInputError('entry version must be an integer >= 1')
  }
  const entry = {
    id: randomUUID(),
    track,
    scope,
    workspaceKey: input.workspaceKey ?? '',
    agentKey: input.agentKey ?? '',
    text: input.text,
    source: input.source ?? 'dsh-memento',
    tags,
    version,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    lastRecalled: /** @type {number | null} */ (null),
    recallCount: 0,
    sessionId: input.sessionId ?? null,
  }
  db.prepare(`INSERT INTO entries (id, track, scope, workspace_key, agent_key, text, source, tags, version, created_at, updated_at, session_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(entry.id, entry.track, entry.scope, entry.workspaceKey, entry.agentKey, entry.text, entry.source,
      JSON.stringify(tags), version, entry.createdAt, entry.updatedAt, entry.sessionId)
  return entry
}

/** 子串匹配候选（instr + lower，大小写不敏感；CJK 无大小写不受影响；可选隔离过滤）。 */
function matchEntries(/** @type {Db} */ db, /** @type {string} */ track, /** @type {string} */ scope, /** @type {string} */ match, /** @type {{agentKey?: string, workspaceKey?: string}} */ opts = {}) {
  const conditions = ['track = ?', 'scope = ?', 'instr(lower(text), lower(?)) > 0']
  const params = /** @type {Array<string | number>} */ ([track, scope, match])
  if (typeof opts.agentKey === 'string') {
    conditions.push("(agent_key = '' OR agent_key = ?)")
    params.push(opts.agentKey)
  }
  if (scope === 'workspace' && typeof opts.workspaceKey === 'string') {
    conditions.push('workspace_key = ?')
    params.push(opts.workspaceKey)
  }
  return /** @type {EntryRow[]} */ (db.prepare(`SELECT * FROM entries WHERE ${conditions.join(' AND ')} ORDER BY created_at, id`)
    .all(...params))
    .map(toEntry)
}

/**
 * 写定位输入校验：id 或 match 至少一个；expectedVersion 必须是正整数。
 * @param {StoreReplaceInput | StoreMatchInput} input - 写定位输入。
 */
function assertTargetInput(input) {
  if (input.id !== undefined && typeof input.id !== 'string') {
    throw new InvalidInputError('replace/remove id must be a non-empty string')
  }
  const hasId = typeof input.id === 'string' && input.id.length > 0
  if (!hasId && (typeof input.match !== 'string' || input.match.length === 0)) {
    throw new InvalidInputError('replace/remove match must be a non-empty string')
  }
  if (input.expectedVersion !== undefined && (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1)) {
    throw new InvalidInputError('expectedVersion must be a positive integer')
  }
}

/**
 * 事务内定位目标：id 优先（校验 track/scope），否则唯一子串匹配。
 * @param {Db} db - 连接。
 * @param {StoreReplaceInput | StoreMatchInput} input - 写定位输入。
 * @param {string} track - 轨道。
 * @param {string} scope - 作用域。
 * @returns {MemoryEntry} 目标条目。
 */
function resolveEntryForWrite(db, input, track, scope) {
  if (typeof input.id === 'string' && input.id.length > 0) {
    const target = getEntry(db, input.id)
    if (target === undefined || target.track !== track || target.scope !== scope) {
      throw new EntryNotFoundError({ track, scope, match: input.id })
    }
    return target
  }
  const match = /** @type {string} */ (input.match)
  const found = matchEntries(db, track, scope, match, { agentKey: input.agentKey, workspaceKey: input.workspaceKey })
  return /** @type {MemoryEntry} */ (requireUniqueMatch(findUniqueMatch(found, match), { track, scope, match }, { EntryNotFoundError, AmbiguousMatchError }))
}

/**
 * 乐观并发检查：expectedVersion 给定且不匹配时抛 VersionConflictError。
 * @param {MemoryEntry} entry - 目标条目。
 * @param {number | undefined} expectedVersion - 期望版本。
 */
function assertExpectedVersion(entry, expectedVersion) {
  if (expectedVersion === undefined) return
  if (entry.version !== expectedVersion) {
    throw new VersionConflictError({ id: entry.id, expectedVersion, actualVersion: entry.version })
  }
}

/** 事务包装：失败回滚并原样重抛（空 catch 语义：只回滚，不回吞）。 */
function withTransaction(/** @type {Db} */ db, /** @type {() => any} */ fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* 连接已坏时 ROLLBACK 无意义，保留原错误 */ }
    throw error
  }
}

/**
 * 建表 + 版本迁移。新库直接建当前版本；旧库逐级迁移；版本高于当前 → 响亮拒绝（防降级读坏数据）。
 *
 * 原子性：建库与每一轮迁移都在一个事务里——SQLite 的 DDL 可事务化，ALTER/CREATE
 * 与 schema_version 写回要么全部生效、要么全部回滚；中途崩溃只会留下旧版本库，
 * 下次打开重跑即可。幂等性：建表用 IF NOT EXISTS、加列先查 PRAGMA table_info，
 * 所以「旧版无事务迁移只做了一半」的库（ALTER 已落、版本号没写回）重跑
 * migrate 也不会撞 duplicate column name，而是补齐剩余步骤。
 * 回退路径：迁移前用 VACUUM INTO 生成含 WAL 已提交帧的一致性备份。
 * @param {Db} db - 已打开的连接。
 * @param {string} dbPath - 主库绝对路径（备份命名与错误信息用）。
 */
function migrate(/** @type {Db} */ db, /** @type {string} */ dbPath) {
  // 新库先探测表存在性再 prepare：对不存在的表 prepare 会直接抛错。
  const hasMeta = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get() !== undefined
  if (!hasMeta) {
    withTransaction(db, () => {
      db.exec(BASE_SCHEMA_SQL)
      db.exec(PROPOSALS_SCHEMA_SQL)
      ensureColumns(db, 'entries', V3_ENTRY_COLUMNS)
      ensureColumns(db, 'proposals', V3_PROPOSAL_COLUMNS)
      ensureColumns(db, 'entries', V4_ENTRY_COLUMNS)
      ensureColumns(db, 'proposals', V5_PROPOSAL_COLUMNS)
      db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('schema_version', String(SCHEMA_VERSION))
    })
    return
  }
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('schema_version')
  const version = row === undefined ? 0 : Number(row.value)
  if (!Number.isInteger(version) || version < 0) {
    throw new StoreError(ERROR_CODES.STORE_CORRUPT, `memory database at ${dbPath} has invalid schema_version ${JSON.stringify(row?.value)}`, { path: dbPath })
  }
  if (version > SCHEMA_VERSION) {
    throw new StoreError(
      ERROR_CODES.STORE_UNSUPPORTED_VERSION,
      `memory database at ${dbPath} has schema_version ${version} > supported ${SCHEMA_VERSION}; upgrade dsh-memento instead of downgrading`,
      { path: dbPath },
    )
  }
  if (version === SCHEMA_VERSION) return
  const backupPath = backupBeforeMigration(db, dbPath, version)
  try {
    withTransaction(db, () => {
      let current = version
      if (current < 1) {
        // 旧版首建库中途崩溃：meta 已存在但基础表可能缺。BASE 全部 IF NOT EXISTS，
        // 补齐后继续走梯子（幂等）。
        db.exec(BASE_SCHEMA_SQL)
        current = 1
      }
      if (current < 2) {
        db.exec(PROPOSALS_SCHEMA_SQL)
        current = 2
      }
      if (current < 3) {
        ensureColumns(db, 'entries', V3_ENTRY_COLUMNS)
        ensureColumns(db, 'proposals', V3_PROPOSAL_COLUMNS)
        current = 3
      }
      if (current < 4) {
        ensureColumns(db, 'entries', V4_ENTRY_COLUMNS)
        current = 4
      }
      if (current < 5) {
        ensureColumns(db, 'proposals', V5_PROPOSAL_COLUMNS)
        current = 5
      }
      // upsert：meta 存在但缺 schema_version 行（version=0）时也要写回，
      // 单条 UPDATE 在这种情况下影响 0 行、版本永远停在 0。
      db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('schema_version', String(current))
    })
  } catch (error) {
    throw new StoreError(
      ERROR_CODES.STORE_CORRUPT,
      `memory database at ${dbPath} failed migrating schema v${version} -> v${SCHEMA_VERSION}: ${error instanceof Error ? error.message : String(error)} (migration transaction rolled back; pre-migration backup: ${backupPath})`,
      { path: dbPath, backup: backupPath },
    )
  }
}

/**
 * 迁移前一致性备份：VACUUM INTO 生成快照（直接 copyFile 主库会漏掉尚未 checkpoint
 * 的 WAL 页），先写 .tmp 再原子替换既有备份，POSIX 收紧 0600。备份失败拒绝继续
 * 迁移——没有回退路径的升级不静默进行。
 * @param {Db} db - 主库连接（此时不在事务中）。
 * @param {string} dbPath - 主库绝对路径。
 * @param {number} version - 迁移前版本（备份文件名的一部分）。
 * @returns {string} 备份绝对路径。
 */
function backupBeforeMigration(/** @type {Db} */ db, /** @type {string} */ dbPath, /** @type {number} */ version) {
  const backupPath = `${dbPath}.bak-v${version}`
  const tempPath = `${backupPath}.tmp`
  try {
    unlinkSync(tempPath)
  } catch {
    // 上次备份中断残留的 .tmp：清掉重建（不存在是常态）。
  }
  try {
    // VACUUM INTO 的目标是 SQL 表达式，绑定参数即可，不必拼接/转义 Windows 路径。
    db.prepare('VACUUM INTO ?').run(tempPath)
    chmodOwned(tempPath)
    renameSync(tempPath, backupPath)
    chmodOwned(backupPath)
    return backupPath
  } catch (error) {
    throw new StoreError(
      ERROR_CODES.STORE_CORRUPT,
      `cannot create pre-migration backup at ${backupPath}: ${error instanceof Error ? error.message : String(error)}`,
      { path: dbPath, backup: backupPath },
    )
  }
}

/**
 * 幂等补列：先读 PRAGMA table_info，只对缺失列执行 ALTER。
 * 崩溃后重跑旧版迁移会撞 `duplicate column name`；按列存在性判断让重跑自愈，
 * 同时不吞掉真正的 ALTER 失败（类型冲突/视图/缺表仍然响亮报错）。
 * @param {Db} db - 连接。
 * @param {string} table - 表名（内部常量，非用户输入）。
 * @param {ReadonlyArray<readonly [string, string]>} columns - [列名, 列定义] 列表。
 * @returns {void}。
 */
function ensureColumns(/** @type {Db} */ db, /** @type {string} */ table, /** @type {ReadonlyArray<readonly [string, string]>} */ columns) {
  const existing = new Set(/** @type {Array<{name: string}>} */ (db.prepare(`PRAGMA table_info(${table})`).all()).map((column) => column.name))
  for (const [name, ddl] of columns) {
    if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`)
  }
}

/**
 * v1 基础表（meta/entries/audit）——新库建库与 v0 修复路径共用；全部 IF NOT EXISTS，
 * 首次建库中途崩溃后重开可以补齐而不是撞「table already exists」。
 */
const BASE_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS entries (
    id TEXT PRIMARY KEY,
    track TEXT NOT NULL CHECK (track IN ('user', 'agent')),
    scope TEXT NOT NULL CHECK (scope IN ('user-global', 'workspace')),
    workspace_key TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    session_id TEXT
  );
  CREATE INDEX IF NOT EXISTS entries_track_scope ON entries (track, scope);
  CREATE TABLE IF NOT EXISTS audit (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    action TEXT NOT NULL,
    track TEXT,
    scope TEXT,
    entry_id TEXT,
    text TEXT,
    outcome TEXT,
    source TEXT,
    session_id TEXT
  );
  CREATE INDEX IF NOT EXISTS audit_ts ON audit (ts);
`

/** v2 proposals 提案表（auto-capture 的压缩记忆提案；(session_id, kind) 幂等；v2 形状无 agent_key）。 */
const PROPOSALS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS proposals (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    track TEXT NOT NULL,
    scope TEXT NOT NULL,
    workspace_key TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL,
    source TEXT NOT NULL,
    session_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'dismissed')),
    created_at INTEGER NOT NULL,
    decided_at INTEGER,
    UNIQUE (session_id, kind)
  );
  CREATE INDEX IF NOT EXISTS proposals_status ON proposals (status);
`

/** v3 增量列：entries 的 per-agent 作用域与召回排序列（新库建库时也走这一段）。 */
const V3_ENTRY_COLUMNS = /** @type {const} */ ([
  ['agent_key', "TEXT NOT NULL DEFAULT ''"],
  ['last_recalled', 'INTEGER'],
  ['recall_count', 'INTEGER NOT NULL DEFAULT 0'],
])

/** v3 增量列：proposals 的 per-agent 作用域键。 */
const V3_PROPOSAL_COLUMNS = /** @type {const} */ ([
  ['agent_key', "TEXT NOT NULL DEFAULT ''"],
])

/** v4 增量列：协议 v1 条目规范——tags（JSON 数组）与 version（每次替换自增）。 */
const V4_ENTRY_COLUMNS = /** @type {const} */ ([
  ['tags', "TEXT NOT NULL DEFAULT '[]'"],
  ['version', 'INTEGER NOT NULL DEFAULT 1'],
])

/** v5 增量列：proposal 可执行动作与 tags（保留旧库 add 默认）。 */
const V5_PROPOSAL_COLUMNS = /** @type {const} */ ([
  ['tags', "TEXT NOT NULL DEFAULT '[]'"],
  ['action', "TEXT NOT NULL DEFAULT 'add'"],
  ['target_id', 'TEXT'],
  ['target_version', 'INTEGER'],
])

/** 转义 FTS5 短语字面量，防止用户输入引号或运算符触发语法错误。 */
function escapeFts5Phrase(/** @type {string} */ term) {
  return `"${term.replaceAll('"', '""')}"`
}

/**
 * 初始化外部内容 FTS5 trigram 虚拟表与增删改同步触发器。
 * 若底层 SQLite 构建不支持 FTS5 trigram，返回 false 并静默回退到 instr 扫描。
 * @param {Db} db - SQLite 连接。
 * @returns {boolean} 是否成功启用 FTS5 trigram。
 */
function ensureFts5TrigramIndex(db) {
  try {
    const existed = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'entries_fts'").get() !== undefined
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
        text,
        content='entries',
        content_rowid='rowid',
        tokenize='trigram'
      );
      CREATE TRIGGER IF NOT EXISTS entries_fts_ai AFTER INSERT ON entries BEGIN
        INSERT INTO entries_fts(rowid, text) VALUES (new.rowid, new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS entries_fts_ad AFTER DELETE ON entries BEGIN
        INSERT INTO entries_fts(entries_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
      END;
      CREATE TRIGGER IF NOT EXISTS entries_fts_au AFTER UPDATE OF text ON entries BEGIN
        INSERT INTO entries_fts(entries_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
        INSERT INTO entries_fts(rowid, text) VALUES (new.rowid, new.text);
      END;
    `)
    if (!existed) {
      db.exec("INSERT INTO entries_fts(entries_fts) VALUES ('rebuild');")
    }
    return true
  } catch {
    return false
  }
}

/** 关闭连接（幂等，吞掉二次关闭的报错）。 */
function closeDb(/** @type {Db} */ db) {
  try { db.close() } catch { /* 已关闭或关闭失败：disposer 里不抛出，避免遮蔽卸载主错误 */ }
}

/** 审计保留裁剪：retentionDays > 0 时删除早于截止时间的审计行（audit_ts 索引已存在）。 */
function pruneAudit(/** @type {Db} */ db, /** @type {number} */ retentionDays) {
  if (!Number.isInteger(retentionDays) || retentionDays <= 0) return
  const cutoff = Date.now() - retentionDays * 86400000
  db.prepare('DELETE FROM audit WHERE ts < ?').run(cutoff)
}
