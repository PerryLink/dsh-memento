// lib/store-json.mjs — 可选 JSON 单文档存储后端（零 DSH 依赖，仅 node: 内置模块）。
//
// 数据小、天然原子：整库 entries/proposals/audit 作为一个 JSON 文档持久化，写入用
// 「临时文件 + rename」原子替换。查询/事务语义仍由 node:sqlite 的内存连接承担
// （复用 lib/store.mjs 的完整 Store 实现），因此协议/预算/乐观并发/审计行为与
// SQLite 主路径一致；磁盘介质则是可备份、可手查的 JSON，而非 SQLite 文件。
//
// 适用场景：profile 级单文档备份、无 sqlite 文件管理需求的小型部署。不替代默认
// SQLite；每次写后同步落 JSON，适合小语料。并发多进程写不在契约内（与 SQLite
// 单写者主路径一致，JSON 没有跨进程锁）。

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { openMemoryStore, assertScope } from './store.mjs'
import { StoreError } from './errors.mjs'
import { ERROR_CODES } from './constants.mjs'
import { validateMemoryEntry } from './protocol.mjs'

/** JSON 文档格式标识与版本（独立于 SQLite schema_version；本后端只有 v1）。 */
export const JSON_STORE_FORMAT = 'dsh-memento-json-store'
export const JSON_STORE_VERSION = 1

/**
 * 打开（或创建）JSON 后端记忆库。返回与 SQLite Store 同形的同步句柄。
 * @param {string} jsonPath - JSON 文件绝对路径。
 * @param {{retentionDays?: number}} [options] - 审计保留天数（0/缺省 = 不限）。
 * @returns {any} Store 形状句柄（members 与 openMemoryStore 一致）。
 */
export function openJsonMemoryStore(jsonPath, options = {}) {
  mkdirSync(path.dirname(jsonPath), { recursive: true })
  const loaded = readJsonState(jsonPath)
  const inner = openMemoryStore(':memory:')
  try {
    loadIntoDatabase(inner, loaded)
    if (Number.isInteger(options.retentionDays) && options.retentionDays > 0) {
      inner.db.prepare('DELETE FROM audit WHERE ts < ?').run(Date.now() - options.retentionDays * 86400000)
    }
  } catch (error) {
    inner.close()
    if (error instanceof StoreError) throw error
    throw new StoreError(
      ERROR_CODES.STORE_CORRUPT,
      `cannot load JSON memory store at ${jsonPath}: ${error instanceof Error ? error.message : String(error)}`,
      { path: jsonPath },
    )
  }

  /**
   * 把当前内存库写成完整 JSON 文档（临时文件 + rename 原子替换）。
   * @returns {void}
   */
  const persist = () => {
    const document = {
      format: JSON_STORE_FORMAT,
      version: JSON_STORE_VERSION,
      entries: inner.listEntries(),
      proposals: inner.proposalList(undefined, 1_000_000),
      audit: inner.auditList(1_000_000).reverse(),
    }
    const tempPath = `${jsonPath}.tmp`
    try {
      writeFileSync(tempPath, `${JSON.stringify(document, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      renameSync(tempPath, jsonPath)
      if (process.platform !== 'win32') chmodSync(jsonPath, 0o600)
    } catch (error) {
      try { unlinkSync(tempPath) } catch { /* 临时文件可能尚未创建 */ }
      throw new StoreError(
        ERROR_CODES.STORE_CORRUPT,
        `cannot persist JSON memory store at ${jsonPath}: ${error instanceof Error ? error.message : String(error)}`,
        { path: jsonPath },
      )
    }
  }
  try {
    persist()
  } catch (error) {
    inner.close()
    throw error
  }

  /** 写后必须落盘的 Store 方法（queryEntries 的 bumpRecall 也算写）。 */
  const mutating = new Set([
    'insertEntry', 'seedEntries', 'replaceEntry', 'removeEntry', 'consolidateEntries',
    'queryEntries', 'bumpRecall', 'auditAppend', 'proposalUpsert', 'proposalDecide',
  ])
  let closed = false
  return new Proxy(inner, {
    get(target, property) {
      if (property === 'path') return jsonPath
      if (property === 'close') {
        return () => {
          if (closed) return
          try { persist() } finally {
            inner.close()
            closed = true
          }
        }
      }
      const value = Reflect.get(target, property)
      if (typeof value !== 'function') return value
      if (typeof property !== 'string' || !mutating.has(property)) return value.bind(target)
      /** @type {(...args: any[]) => any} */
      const wrapped = (...args) => {
        const result = value.apply(target, args)
        persist()
        return result
      }
      return wrapped
    },
  })
}

/**
 * 读取 JSON 文档（缺失 = 空库；格式损坏/版本不支持响亮失败）。
 * @param {string} jsonPath - JSON 路径。
 * @returns {{entries: import('../types.js').MemoryEntry[], proposals: object[], audit: object[]}} 已校验数据。
 */
function readJsonState(jsonPath) {
  if (!existsSync(jsonPath)) return { entries: [], proposals: [], audit: [] }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(jsonPath, 'utf8'))
  } catch (error) {
    throw new StoreError(
      ERROR_CODES.STORE_CORRUPT,
      `cannot parse JSON memory store at ${jsonPath}: ${error instanceof Error ? error.message : String(error)}`,
      { path: jsonPath },
    )
  }
  if (parsed === null || typeof parsed !== 'object' || parsed.format !== JSON_STORE_FORMAT) {
    throw new StoreError(ERROR_CODES.STORE_CORRUPT, `memory store at ${jsonPath} is not a ${JSON_STORE_FORMAT} document`, { path: jsonPath })
  }
  if (parsed.version !== JSON_STORE_VERSION) {
    throw new StoreError(
      ERROR_CODES.STORE_UNSUPPORTED_VERSION,
      `memory JSON store at ${jsonPath} has version ${JSON.stringify(parsed.version)} > supported ${JSON_STORE_VERSION}`,
      { path: jsonPath },
    )
  }
  if (!Array.isArray(parsed.entries) || !Array.isArray(parsed.proposals) || !Array.isArray(parsed.audit)) {
    throw new StoreError(ERROR_CODES.STORE_CORRUPT, `JSON memory store at ${jsonPath} is missing entries/proposals/audit arrays`, { path: jsonPath })
  }
  let entries
  try {
    entries = parsed.entries.map((/** @type {object} */ entry) => validateMemoryEntry(entry))
  } catch (error) {
    throw new StoreError(
      ERROR_CODES.STORE_CORRUPT,
      `JSON memory store at ${jsonPath} has an invalid entry: ${error instanceof Error ? error.message : String(error)}`,
      { path: jsonPath },
    )
  }
  return { entries, proposals: parsed.proposals, audit: parsed.audit }
}

/**
 * 把 JSON 文档行灌入内存 SQLite（版本/协议统一由参考 Store 校验/查询）。
 * @param {any} store - 内存 Store。
 * @param {{entries: import('../types.js').MemoryEntry[], proposals: object[], audit: object[]}} state - 已读文档。
 * @returns {void}
 */
function loadIntoDatabase(store, state) {
  const db = store.db
  db.exec('BEGIN IMMEDIATE')
  try {
    const insertEntry = db.prepare(`INSERT INTO entries
      (id, track, scope, workspace_key, agent_key, text, source, tags, version, created_at, updated_at, last_recalled, recall_count, session_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const entry of state.entries) {
      insertEntry.run(
        entry.id, entry.track, entry.scope, entry.workspaceKey, entry.agentKey, entry.text, entry.source,
        JSON.stringify(entry.tags), entry.version, entry.createdAt, entry.updatedAt, entry.lastRecalled, entry.recallCount, entry.sessionId,
      )
    }
    const insertProposal = db.prepare(`INSERT INTO proposals
      (id, kind, track, scope, workspace_key, agent_key, text, source, session_id, tags, action, target_id, target_version, status, created_at, decided_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const proposal of state.proposals) {
      const parsed = /** @type {Record<string, any>} */ (proposal)
      if (parsed === null || typeof parsed !== 'object') throw new StoreError(ERROR_CODES.STORE_CORRUPT, 'proposal record must be an object', {})
      const { track, scope } = assertScope(parsed.track, parsed.scope)
      if (typeof parsed.id !== 'string' || typeof parsed.kind !== 'string' || typeof parsed.text !== 'string' || typeof parsed.source !== 'string') {
        throw new StoreError(ERROR_CODES.STORE_CORRUPT, 'proposal record is missing id/kind/text/source', {})
      }
      insertProposal.run(
        parsed.id, parsed.kind, track, scope, parsed.workspaceKey ?? '', parsed.agentKey ?? '', parsed.text, parsed.source,
        parsed.sessionId ?? null, JSON.stringify(Array.isArray(parsed.tags) ? parsed.tags : []), parsed.action ?? 'add',
        parsed.targetId ?? null, parsed.targetVersion ?? null, parsed.status ?? 'pending',
        Number.isInteger(parsed.createdAt) ? parsed.createdAt : Date.now(), parsed.decidedAt ?? null,
      )
    }
    const insertAudit = db.prepare(`INSERT INTO audit
      (seq, ts, action, track, scope, entry_id, text, outcome, source, session_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const row of state.audit) {
      const audit = /** @type {Record<string, any>} */ (row)
      if (audit === null || typeof audit !== 'object' || !Number.isInteger(audit.seq) || typeof audit.action !== 'string') {
        throw new StoreError(ERROR_CODES.STORE_CORRUPT, 'audit record is missing seq/action', {})
      }
      insertAudit.run(
        audit.seq, Number.isInteger(audit.ts) ? audit.ts : Date.now(), audit.action,
        audit.track ?? null, audit.scope ?? null, audit.entryId ?? null, audit.text ?? null,
        audit.outcome ?? null, audit.source ?? null, audit.sessionId ?? null,
      )
    }
    db.exec('COMMIT')
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* 保留原错误 */ }
    throw error
  }
}
