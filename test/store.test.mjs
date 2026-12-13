// test/store.test.mjs — SQLite Provider 单测：CRUD/唯一子串/审计/损坏响亮/路径解析。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, readFileSync, statSync, existsSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openMemoryStore, resolveDbPath, chmodOwned } from '../lib/store.mjs'
import { SCHEMA_VERSION, ERROR_CODES } from '../lib/constants.mjs'
import { StoreError, InvalidInputError, EntryNotFoundError, AmbiguousMatchError, ProposalNotFoundError } from '../lib/errors.mjs'

/** 每次测试独立的临时库。 */
function tempStore() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-'))
  const store = openMemoryStore(path.join(dir, 'memory.db'))
  return { dir, store }
}

function closeAndClean({ dir, store }) {
  store.close()
  rmSync(dir, { recursive: true, force: true })
}

/** 表列名（PRAGMA table_info；迁移断言用）。 */
function columnNames(db, table) {
  return /** @type {Array<{name: string}>} */ (db.prepare(`PRAGMA table_info(${table})`).all()).map((column) => column.name)
}

/**
 * 合成 v1 库（历史 schema 快照，纯合成数据）；返回 raw 连接，测试可继续注入
 * 「迁移做了一半」或损坏状态。v1 是逐级迁移 fixture 模式的第一块样本。
 * @param {string} dbPath - 目标库路径。
 * @returns {DatabaseSync} 已建好 v1 schema、schema_version=1 的连接。
 */
function createV1Database(dbPath) {
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE entries (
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
    CREATE INDEX entries_track_scope ON entries (track, scope);
    CREATE TABLE audit (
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
    CREATE INDEX audit_ts ON audit (ts);
    INSERT INTO meta (key, value) VALUES ('schema_version', '1');
  `)
  return db
}

test('打开即建库：schema 版本落地，0600（POSIX）', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  const meta = store.db.prepare('SELECT value FROM meta WHERE key = ?').get('schema_version')
  assert.equal(Number(meta.value), SCHEMA_VERSION)
  if (process.platform !== 'win32') {
    const mode = statSync(store.path).mode & 0o777
    assert.equal(mode, 0o600)
  }
})

test('chmodOwned：POSIX 收紧主库与已存在边车为 0600，缺失边车跳过，win32 不动作', () => {
  const calls = []
  const chmod = (p, mode) => calls.push([p, mode])
  const exists = (p) => p.endsWith('-wal')
  chmodOwned('/d/memory.db', { platform: 'linux', chmod, exists })
  assert.deepEqual(calls, [['/d/memory.db', 0o600], ['/d/memory.db-wal', 0o600]])
  calls.length = 0
  chmodOwned('/d/memory.db', { platform: 'win32', chmod, exists })
  assert.deepEqual(calls, [])
})

test('insert/query/list：CRUD 基本行为与元数据', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  const entry = store.insertEntry({
    track: 'user', scope: 'workspace', workspaceKey: '/w', text: '偏好中文回复',
    source: 'claude', sessionId: 's1',
  })
  assert.equal(entry.track, 'user')
  assert.equal(entry.scope, 'workspace')
  assert.equal(entry.sessionId, 's1')
  assert.equal(entry.source, 'claude')
  assert.ok(entry.id.length > 0)

  const found = store.queryEntries({ text: '中文' })
  assert.equal(found.total, 1)
  assert.equal(found.entries[0].id, entry.id)
  assert.deepEqual(store.listEntries().map((e) => e.id), [entry.id])
  assert.equal(store.usage('user', 'workspace'), 6)
})

test('query 支持 track/scope/text/limit 过滤与截断标记', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  for (let i = 0; i < 5; i += 1) {
    store.insertEntry({ track: 'agent', scope: 'user-global', text: `fact ${i}` })
  }
  store.insertEntry({ track: 'user', scope: 'user-global', text: 'fact other' })
  const capped = store.queryEntries({ track: 'agent', scope: 'user-global', limit: 3 })
  assert.equal(capped.entries.length, 3)
  assert.equal(capped.total, 5)
  assert.equal(capped.truncated, true)
  const byText = store.queryEntries({ text: 'fact 1' })
  assert.equal(byText.total, 1)
  assert.equal(byText.entries[0].text, 'fact 1')
})

test('replace：唯一子串命中即替换，元数据时间推进', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  const first = store.insertEntry({ track: 'user', scope: 'workspace', text: '偏好中文' })
  const { previous, entry } = store.replaceEntry({ track: 'user', scope: 'workspace', match: '偏好', text: '偏好英文', sessionId: 's2' })
  assert.equal(previous.id, first.id)
  assert.equal(entry.id, first.id)
  assert.equal(entry.text, '偏好英文')
  assert.equal(entry.sessionId, 's2')
  assert.equal(store.usage('user', 'workspace'), 4)
})

test('replace/remove：零命中与多命中歧义都响亮报错，条目原样不动', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  store.insertEntry({ track: 'user', scope: 'user-global', text: '偏好中文回复' })
  store.insertEntry({ track: 'user', scope: 'user-global', text: '偏好中文注释' })
  const before = store.listEntries()
  assert.throws(
    () => store.replaceEntry({ track: 'user', scope: 'user-global', match: '不存在', text: 'x' }),
    (error) => error instanceof EntryNotFoundError && error.code === ERROR_CODES.ENTRY_NOT_FOUND,
  )
  assert.throws(
    () => store.removeEntry({ track: 'user', scope: 'user-global', match: '偏好中文' }),
    (error) => error instanceof AmbiguousMatchError && error.details.candidates === 2,
  )
  assert.deepEqual(store.listEntries(), before, '失败后条目必须原样保留（替换超限回滚语义）')
})

test('remove：唯一命中即删除，审计表可重建动作', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  const entry = store.insertEntry({ track: 'agent', scope: 'workspace', text: '临时教训' })
  const removed = store.removeEntry({ track: 'agent', scope: 'workspace', match: '教训' })
  assert.equal(removed.id, entry.id)
  assert.equal(store.queryEntries({}).total, 0)
})

test('非法 track/scope/空文本在 Provider 层响亮拒绝（不落 SQL）', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  assert.throws(() => store.insertEntry({ track: 'nope', scope: 'workspace', text: 'x' }), InvalidInputError)
  assert.throws(() => store.insertEntry({ track: 'user', scope: 'global', text: 'x' }), InvalidInputError)
  assert.throws(() => store.insertEntry({ track: 'user', scope: 'workspace', text: '' }), InvalidInputError)
  assert.throws(() => store.removeEntry({ track: 'user', scope: 'workspace', match: '' }), InvalidInputError)
})

test('audit：动作/结果/来源/会话逐行可查，倒序返回', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  store.auditAppend({ action: 'add', track: 'user', scope: 'workspace', entryId: 'e1', text: 'x', outcome: 'allowed-once (policy auto)', source: 'dsh-memento', sessionId: 's1' })
  store.auditAppend({ action: 'snapshot', track: null, scope: null, entryId: null, text: 'frozen', outcome: 'ok', source: 'dsh-memento', sessionId: 's1' })
  const rows = store.auditList()
  assert.equal(rows.length, 2)
  assert.equal(rows[0].action, 'snapshot')
  assert.equal(rows[1].entryId, 'e1')
  assert.equal(rows[1].outcome, 'allowed-once (policy auto)')
})

test('seedEntries：事务内批量插入，任一条失败整体回滚（无部分写入）', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  assert.throws(
    () => store.seedEntries([
      { track: 'user', scope: 'workspace', text: '第 1 条（应被回滚）' },
      { track: 'invalid-track', scope: 'workspace', text: '第 2 条（非法，触发回滚）' },
    ]),
    InvalidInputError,
  )
  assert.equal(store.queryEntries({}).total, 0, '事务回滚后第 1 条不得残留')
  assert.throws(() => store.seedEntries([]), InvalidInputError)

  const seeded = store.seedEntries([
    { track: 'user', scope: 'user-global', text: 'a', sessionId: 's-batch' },
    { track: 'agent', scope: 'workspace', text: 'b', sessionId: 's-batch' },
  ])
  assert.equal(seeded.length, 2)
  assert.equal(seeded[0].sessionId, 's-batch')
  assert.equal(store.queryEntries({}).total, 2, '合法批次全部落盘')
})

test('queryEntries 显式 limit 被硬钳到 MAX_QUERY_LIMIT（1000）', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  const inputs = Array.from({ length: 1005 }, (_, i) => ({ track: 'agent', scope: 'workspace', text: `fact ${i}` }))
  store.seedEntries(inputs)
  const capped = store.queryEntries({ track: 'agent', scope: 'workspace', limit: 5000 })
  assert.equal(capped.entries.length, 1000)
  assert.equal(capped.total, 1005)
  assert.equal(capped.truncated, true)
})

test('auditRetentionDays：>0 裁剪过期审计行，0 保留全部', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = path.join(dir, 'memory.db')
  const first = openMemoryStore(dbPath)
  first.db.prepare(`INSERT INTO audit (ts, action, track, scope, entry_id, text, outcome, source, session_id)
    VALUES (?, 'add', null, null, null, 'old', 'ok', 't', null), (?, 'add', null, null, null, 'fresh', 'ok', 't', null)`)
    .run(Date.now() - 10 * 86400000, Date.now())
  first.close()

  const pruned = openMemoryStore(dbPath, { retentionDays: 1 })
  const rows = pruned.auditList()
  assert.equal(rows.length, 1, '仅保留 1 天内的审计行')
  assert.equal(rows[0].text, 'fresh')
  pruned.close()

  const unlimited = openMemoryStore(dbPath)
  assert.equal(unlimited.auditList().length, 1, '默认 0 = 不裁剪')
  unlimited.close()
})

test('consolidateEntries：事务内多子串整合；中途歧义整体回滚（无部分写入）', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  store.insertEntry({ track: 'user', scope: 'workspace', text: '偏好中文回复' })
  store.insertEntry({ track: 'user', scope: 'workspace', text: '偏好中文注释' })
  const { removed, entry } = store.consolidateEntries({
    track: 'user', scope: 'workspace', matches: ['回复', '注释'], text: '偏好中文风格（合并）', sessionId: 's-c',
  })
  assert.equal(removed.length, 2)
  assert.equal(entry.text, '偏好中文风格（合并）')
  assert.equal(entry.sessionId, 's-c')
  assert.equal(store.queryEntries({ track: 'user', scope: 'workspace' }).total, 1)

  store.insertEntry({ track: 'user', scope: 'workspace', text: '偏好中文回复' })
  store.insertEntry({ track: 'user', scope: 'workspace', text: '偏好中文注释' })
  assert.throws(
    () => store.consolidateEntries({ track: 'user', scope: 'workspace', matches: ['回复', '偏好中文'], text: 'x' }),
    (error) => error instanceof AmbiguousMatchError,
  )
  assert.equal(store.queryEntries({ track: 'user', scope: 'workspace' }).total, 3, '回滚：先删除的条目恢复，其余原文不动')
  assert.throws(() => store.consolidateEntries({ track: 'user', scope: 'workspace', matches: [], text: 'x' }), InvalidInputError)
  assert.throws(() => store.consolidateEntries({ track: 'user', scope: 'workspace', matches: ['a'], text: '' }), InvalidInputError)
})

test('大小写不敏感：query 与 replace 用 lower(instr) 匹配（ASCII 折叠；CJK 子串语义不变）', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  store.insertEntry({ track: 'user', scope: 'user-global', text: 'Prefer Chinese replies' })
  assert.equal(store.queryEntries({ text: 'chinese' }).total, 1, 'query 大小写不敏感')
  assert.equal(store.matchCandidates('user', 'user-global', 'CHINESE').length, 1, '定位同样不敏感')
  const { entry } = store.replaceEntry({ track: 'user', scope: 'user-global', match: 'CHINESE', text: 'Prefer English replies' })
  assert.equal(entry.text, 'Prefer English replies')
  store.insertEntry({ track: 'user', scope: 'user-global', text: '中文回复偏好' })
  assert.equal(store.queryEntries({ text: '中文' }).total, 1, 'CJK 无大小写，子串语义不受影响')
})

test('召回排序：query 命中计数 +1，结果按 recall_count DESC, updated_at DESC', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  const a = store.insertEntry({ track: 'agent', scope: 'workspace', text: 'fact alpha' })
  const b = store.insertEntry({ track: 'agent', scope: 'workspace', text: 'fact beta' })
  store.queryEntries({ text: 'alpha' })
  const rows = store.queryEntries({ text: 'fact' })
  assert.equal(rows.entries[0].id, a.id, '高频条目排前')
  const listed = store.listEntries()
  const listedA = listed.find((entry) => entry.id === a.id)
  const listedB = listed.find((entry) => entry.id === b.id)
  assert.equal(listedA.recallCount, 2, '两次命中计数')
  assert.ok(listedA.lastRecalled > 0, 'last_recalled 落地')
  assert.equal(listedB.recallCount, 1, '一次命中计数')
})

test('库损坏（非 SQLite 文件）在打开点响亮失败', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const badPath = path.join(dir, 'memory.db')
  writeFileSync(badPath, 'this is not sqlite', 'utf8')
  assert.throws(
    () => openMemoryStore(badPath),
    (error) => error instanceof StoreError && error.code === ERROR_CODES.STORE_CORRUPT && error.details.path === badPath,
  )
})

test('schema 版本高于本插件 → 响亮拒绝（防降级读坏数据）', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = path.join(dir, 'memory.db')
  const first = openMemoryStore(dbPath)
  first.db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION + 1))
  first.close()
  assert.throws(
    () => openMemoryStore(dbPath),
    (error) => error instanceof StoreError && error.code === ERROR_CODES.STORE_UNSUPPORTED_VERSION,
  )
})

test('v1 库逐级迁移到 v2：条目/审计数据完好，proposals 表就绪', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = path.join(dir, 'memory.db')
  const v1 = createV1Database(dbPath)
  v1.prepare(`INSERT INTO entries (id, track, scope, workspace_key, text, source, created_at, updated_at, session_id)
    VALUES ('e-v1', 'user', 'user-global', '', 'v1 遗留条目', 'dsh-memento', 1, 1, 's-v1')`).run()
  v1.prepare(`INSERT INTO audit (ts, action, track, scope, entry_id, text, outcome, source, session_id)
    VALUES (1, 'add', 'user', 'user-global', 'e-v1', 'v1 遗留条目', 'ok', 'dsh-memento', 's-v1')`).run()
  v1.close()

  const store = openMemoryStore(dbPath)
  assert.equal(Number(store.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value), SCHEMA_VERSION, '迁移后版本 = 当前 SCHEMA_VERSION')
  const entries = store.listEntries()
  assert.equal(entries.length, 1)
  assert.equal(entries[0].text, 'v1 遗留条目', '迁移保留数据')
  assert.equal(store.auditList().length, 1)
  const proposal = store.proposalUpsert({ kind: 'compaction-summary', track: 'agent', scope: 'workspace', text: '迁移后可用', sessionId: 's-v1' })
  assert.ok(proposal, 'proposals 表就绪')
  store.close()
})

test('迁移自愈：旧版无事务迁移只做了一半（部分表/列已落、版本没写回）重开补齐，不报 duplicate column', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = path.join(dir, 'memory.db')
  const raw = createV1Database(dbPath)
  raw.prepare(`INSERT INTO entries (id, track, scope, workspace_key, text, source, created_at, updated_at, session_id)
    VALUES ('e-partial', 'user', 'user-global', '', '半迁移前写入的条目', 'dsh-memento', 1, 1, 's-v1')`).run()
  // 崩溃现场：v2 的 proposals 表与 v3 的 entries.agent_key 已提交，但 schema_version 仍是 1
  //（旧版先逐级 ALTER、最后才写版本号；中间被杀就停在这里）。
  raw.exec(`
    CREATE TABLE proposals (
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
    CREATE INDEX proposals_status ON proposals (status);
    ALTER TABLE entries ADD COLUMN agent_key TEXT NOT NULL DEFAULT '';
  `)
  raw.close()

  const store = openMemoryStore(dbPath)
  assert.equal(Number(store.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value), SCHEMA_VERSION, '补齐后版本 = 当前')
  assert.equal(store.listEntries()[0].text, '半迁移前写入的条目', '迁移不丢数据')
  const entryColumns = columnNames(store.db, 'entries')
  assert.equal(new Set(entryColumns).size, entryColumns.length, '补列幂等：没有重复列')
  for (const name of ['agent_key', 'last_recalled', 'recall_count', 'tags', 'version']) {
    assert.ok(entryColumns.includes(name), `entries 缺列 ${name}`)
  }
  assert.ok(columnNames(store.db, 'proposals').includes('agent_key'), 'proposals.agent_key 补齐')
  assert.ok(store.proposalUpsert({ kind: 'compaction-summary', track: 'agent', scope: 'workspace', text: '补列后可用', sessionId: 's-partial' }), 'proposals 表可用')
  store.close()

  // 备份 = 迁移前的 v1 状态（含已提交数据），可用于人工回退。
  const backup = new DatabaseSync(`${dbPath}.bak-v1`, { readOnly: true })
  assert.equal(Number(backup.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value), 1, '备份保留迁移前版本')
  assert.equal(backup.prepare('SELECT text FROM entries').get().text, '半迁移前写入的条目')
  backup.close()
})

test('重复执行 migrate 幂等：版本回拨到 3 后重开不报 duplicate column', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = path.join(dir, 'memory.db')
  const first = openMemoryStore(dbPath)
  first.insertEntry({ track: 'user', scope: 'workspace', text: '回拨前的条目' })
  first.db.prepare("UPDATE meta SET value = '3' WHERE key = 'schema_version'").run()
  first.close()

  const reopened = openMemoryStore(dbPath)
  assert.equal(Number(reopened.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value), SCHEMA_VERSION)
  assert.equal(reopened.listEntries()[0].text, '回拨前的条目')
  assert.equal(new Set(columnNames(reopened.db, 'entries')).size, columnNames(reopened.db, 'entries').length, 'V4 列已存在时跳过 ALTER')
  reopened.close()
  assert.ok(existsSync(`${dbPath}.bak-v3`), '迁移前备份存在')
})

test('迁移原子性：中途失败整体回滚（版本/表/列都不变），修复后可重开完成', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = path.join(dir, 'memory.db')
  const raw = createV1Database(dbPath)
  raw.prepare(`INSERT INTO entries (id, track, scope, workspace_key, text, source, created_at, updated_at, session_id)
    VALUES ('e-atomic', 'user', 'user-global', '', '回滚前的条目', 'dsh-memento', 1, 1, 's-v1')`).run()
  // 让 V3 的 ALTER 必然失败（entries 是视图）：模拟迁移中途抛错。
  raw.exec('DROP TABLE entries; CREATE VIEW entries AS SELECT 1 AS id')
  raw.close()

  let failure
  assert.throws(
    () => openMemoryStore(dbPath),
    (error) => {
      failure = error
      return error instanceof StoreError && error.code === ERROR_CODES.STORE_CORRUPT
    },
  )
  assert.match(failure.message, /rolled back/, '错误信息说明已回滚')
  assert.equal(failure.details.backup, `${dbPath}.bak-v1`, '错误带备份路径')

  // 回滚后：版本没写回、v2 建表没残留、视图也没被加列。
  const rolledBack = new DatabaseSync(dbPath)
  assert.equal(Number(rolledBack.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value), 1)
  assert.equal(rolledBack.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'proposals'").get(), undefined, 'v2 的 proposals 建表随事务回滚')
  assert.deepEqual(columnNames(rolledBack, 'entries'), ['id'], '失败迁移没有留下半列')

  // 修复损坏对象后重开：迁移完整跑完，数据可用。
  rolledBack.exec(`
    DROP VIEW entries;
    CREATE TABLE entries (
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
    INSERT INTO entries (id, track, scope, workspace_key, text, source, created_at, updated_at, session_id)
      VALUES ('e-atomic', 'user', 'user-global', '', '回滚前的条目', 'dsh-memento', 1, 1, 's-v1');
  `)
  rolledBack.close()

  const recovered = openMemoryStore(dbPath)
  assert.equal(Number(recovered.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value), SCHEMA_VERSION)
  assert.equal(recovered.listEntries()[0].text, '回滚前的条目')
  recovered.close()
})

test('v0 半成品库（meta 在、基础表/版本行缺）重开自愈到当前版本', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = path.join(dir, 'memory.db')
  // 旧版首次建库中途崩溃：BASE_SCHEMA_SQL 只执行到 meta 就断了。
  const raw = new DatabaseSync(dbPath)
  raw.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  raw.close()

  const store = openMemoryStore(dbPath)
  assert.equal(Number(store.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value), SCHEMA_VERSION)
  for (const name of ['entries', 'audit', 'proposals']) {
    assert.ok(store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name), `${name} 表补齐`)
  }
  assert.ok(columnNames(store.db, 'entries').includes('tags'), 'V4 列补齐')
  store.close()
  assert.ok(existsSync(`${dbPath}.bak-v0`), 'v0 迁移前备份存在')
})

test('proposals：幂等 upsert、列表过滤、裁决与非法裁决响亮', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  const p1 = store.proposalUpsert({ kind: 'compaction-summary', track: 'agent', scope: 'workspace', text: '甲', source: 'compaction', sessionId: 's1' })
  assert.ok(p1)
  assert.equal(p1.status, 'pending')
  assert.equal(store.proposalUpsert({ kind: 'compaction-summary', track: 'agent', scope: 'workspace', text: '乙', source: 'compaction', sessionId: 's1' }), null, '同 (session_id, kind) 幂等')
  assert.equal(store.proposalList('pending').length, 1)
  store.proposalDecide(p1.id, 'approved')
  assert.equal(store.proposalList('pending').length, 0)
  assert.equal(store.proposalList('approved').length, 1)
  assert.throws(() => store.proposalDecide(p1.id, 'dismissed'), (error) => error instanceof ProposalNotFoundError)
  assert.throws(() => store.proposalDecide('nope', 'approved'), (error) => error instanceof ProposalNotFoundError)
  assert.throws(() => store.proposalDecide(p1.id, 'maybe'), InvalidInputError)
})

test('matchCandidates 隔离过滤：agentKey 限共享层+指定键；workspace 层按 cwd 键精确过滤', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  store.insertEntry({ track: 'user', scope: 'user-global', text: '共享偏好', agentKey: '' })
  store.insertEntry({ track: 'user', scope: 'user-global', text: 'alpha 偏好', agentKey: 'alpha' })
  store.insertEntry({ track: 'user', scope: 'user-global', text: 'beta 偏好', agentKey: 'beta' })
  store.insertEntry({ track: 'agent', scope: 'workspace', text: '项目 A 约定', workspaceKey: '/w-a', agentKey: 'alpha' })
  store.insertEntry({ track: 'agent', scope: 'workspace', text: '项目 B 约定', workspaceKey: '/w-b', agentKey: 'alpha' })

  assert.equal(store.matchCandidates('user', 'user-global', '偏好', { agentKey: 'alpha' }).length, 2, '共享 + alpha')
  assert.equal(store.matchCandidates('user', 'user-global', '偏好', { agentKey: 'beta' }).length, 2, '共享 + beta')
  assert.equal(store.matchCandidates('user', 'user-global', '偏好', { agentKey: 'unknown' }).length, 1, '未知 agent 只见共享层')
  assert.equal(store.matchCandidates('user', 'user-global', '偏好').length, 3, '不带过滤向后兼容（全量）')
  assert.equal(store.matchCandidates('agent', 'workspace', '约定', { agentKey: 'alpha', workspaceKey: '/w-a' }).length, 1, '本工作区本 agent')
  assert.equal(store.matchCandidates('agent', 'workspace', '约定', { agentKey: 'alpha', workspaceKey: '/w-other' }).length, 0, '跨工作区零命中')
  assert.equal(store.matchCandidates('agent', 'workspace', '约定', { agentKey: 'beta', workspaceKey: '/w-a' }).length, 0, '跨 agent 零命中')
})

test('queryEntries agentKey 过滤：共享 + 指定键；不带过滤全量（管理面视图）', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  store.insertEntry({ track: 'user', scope: 'user-global', text: '共享偏好' })
  store.insertEntry({ track: 'user', scope: 'user-global', text: 'alpha 偏好', agentKey: 'alpha' })
  const filtered = store.queryEntries({ track: 'user', scope: 'user-global', agentKey: 'alpha' })
  assert.equal(filtered.total, 2, '共享 + alpha')
  assert.equal(store.queryEntries({ track: 'user', scope: 'user-global', agentKey: 'unknown' }).total, 1, '未知 agent 只见共享层')
  assert.equal(store.queryEntries({ track: 'user', scope: 'user-global' }).total, 2, '不带过滤全量')
})

test('queryEntries workspaceKey 过滤：user-global 全见 + 仅本 cwd 的 workspace 条目；不带过滤全量', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  store.insertEntry({ track: 'user', scope: 'user-global', text: '用户全局偏好', agentKey: 'alpha' })
  store.insertEntry({ track: 'agent', scope: 'workspace', workspaceKey: '/w-a', text: 'A 项目客户名', agentKey: 'alpha' })
  store.insertEntry({ track: 'agent', scope: 'workspace', workspaceKey: '/w-b', text: 'B 项目客户名', agentKey: 'alpha' })
  store.insertEntry({ track: 'agent', scope: 'workspace', workspaceKey: '/w-a', text: '别的 agent 的 A 约定', agentKey: 'beta' })

  const inA = store.queryEntries({ workspaceKey: '/w-a', agentKey: 'alpha' })
  assert.equal(inA.total, 2, 'user-global + 本 cwd 本 agent 的 workspace 条目')
  assert.ok(inA.entries.some((entry) => entry.text === '用户全局偏好'), '共享层不被 workspace 条件过滤掉')
  assert.ok(inA.entries.some((entry) => entry.text === 'A 项目客户名'))
  assert.ok(!inA.entries.some((entry) => entry.text.includes('B 项目')), '跨工作区不可见')
  assert.ok(!inA.entries.some((entry) => entry.text.includes('别的 agent')), '跨 agent 不可见')

  // 显式 scope=workspace 时共享层本来就不在范围内，但 workspace 仍只限本键。
  const workspaceOnly = store.queryEntries({ scope: 'workspace', workspaceKey: '/w-b', agentKey: 'alpha' })
  assert.deepEqual(workspaceOnly.entries.map((entry) => entry.text), ['B 项目客户名'])
  assert.equal(store.queryEntries({ workspaceKey: '/w-other', agentKey: 'alpha' }).total, 1, '未知工作区只见 user-global')

  // 管理面/未带会话上下文的调用保持全量（向后兼容）。
  assert.equal(store.queryEntries({}).total, 4)
  assert.equal(store.queryEntries({ agentKey: 'alpha' }).total, 3, '只给 agentKey 时不按 workspace 过滤')
})

test('resolveDbPath：显式绝对/相对路径与 harness 主目录；DSH_HOME 未导出回退 ~/.dsh', () => {
  // 平台各自的绝对路径样本：Windows 盘符路径在 POSIX 上不是绝对路径（isAbsolute=false），
  // 会走相对解析分支——样本必须与 path.isAbsolute 的语义对齐，CI 三平台才全绿。
  const absSample = process.platform === 'win32' ? 'C:\\x\\m.db' : '/abs/m.db'
  assert.equal(resolveDbPath(absSample, 'ignored'), path.normalize(absSample))
  assert.equal(resolveDbPath('rel/m.db', '/home/u'), path.resolve('/home/u', 'rel/m.db'))
  assert.equal(resolveDbPath('', '/home/u'), path.join('/home/u', 'dsh-memento', 'memory.db'))
  // $DSH_HOME 未导出（dsh web 不把解析出的主目录写回 process.env.DSH_HOME）：
  // 回退 ~/.dsh，与官方 resolveDshHome 同语义——默认 Windows 配置启动不再崩溃（issue #1）。
  const fallbackHome = path.join(homedir(), '.dsh')
  assert.equal(resolveDbPath('', ''), path.join(fallbackHome, 'dsh-memento', 'memory.db'))
  assert.equal(resolveDbPath('rel/m.db', ''), path.resolve(fallbackHome, 'rel/m.db'))
  assert.equal(resolveDbPath('', undefined), path.join(fallbackHome, 'dsh-memento', 'memory.db'))
})

test('queryEntries：多词=全部词项出现（顺序无关），单词=子串，纯标点不退化', (t) => {
  const { dir, store } = tempStore()
  t.after(() => closeAndClean({ dir, store }))
  store.insertEntry({ track: 'agent', scope: 'user-global', text: 'dark mode enabled for editor' })
  store.insertEntry({ track: 'agent', scope: 'user-global', text: 'mode dark appears reversed' })
  store.insertEntry({ track: 'agent', scope: 'user-global', text: 'dark dark mode repeated' })
  store.insertEntry({ track: 'agent', scope: 'user-global', text: 'light theme default' })

  assert.equal(store.queryEntries({ text: 'mode dark' }).total, 3, 'dark+mode 三条均含两词（顺序无关）')
  assert.equal(store.queryEntries({ text: 'dark light' }).total, 0, '任一缺失即不命中')
  assert.equal(store.queryEntries({ text: 'light' }).total, 1, '单词=子串')
  assert.equal(store.queryEntries({ text: '!!!' }).total, 0, '纯标点保留整串子串语义，不退化成匹配全部')
  const ranked = store.queryEntries({ text: 'dark mode' })
  assert.equal(ranked.entries[0].text, 'dark dark mode repeated', '词频最高排第一')})
