// test/json-store.test.mjs — 可选 JSON 单文档后端：持久化、查询/版本/提案、损坏检测与 apply 接线。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { apply, DEFAULT_BUDGETS, openJsonMemoryStore, resolveDbPath } from '../index.mjs'
import { StoreError } from '../lib/errors.mjs'
import { ERROR_CODES } from '../lib/constants.mjs'
import { createMockCtx, makeSession, makeAgent } from './helpers/mock-ctx.mjs'

function temp() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-json-'))
  return { dir, dbPath: path.join(dir, 'memory.json') }
}

test('JSON 后端：条目/审计/提案落单文档，重开后完整恢复（含版本与召回计数）', (t) => {
  const { dir, dbPath } = temp()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openJsonMemoryStore(dbPath)
  const first = store.insertEntry({
    track: 'user', scope: 'user-global', text: 'JSON 后端记住的第一条', source: 'test', tags: ['json'],
  })
  const second = store.insertEntry({
    track: 'agent', scope: 'workspace', text: 'JSON 后端 workspace 条目', source: 'test', workspaceKey: '/workspace/J',
  })
  store.queryEntries({ text: 'JSON 后端' })
  store.auditAppend({ action: 'add', track: 'user', scope: 'user-global', entryId: first.id, text: first.text, outcome: 'ok', source: 'test' })
  store.proposalUpsert({
    kind: 'manual', track: 'agent', scope: 'workspace', workspaceKey: '/workspace/J', agentKey: 'coding',
    text: '待审批提案', source: 'test', sessionId: 's-json', tags: ['json'], action: 'add',
  })
  assert.equal(store.path, dbPath)
  store.close()

  const document = JSON.parse(readFileSync(dbPath, 'utf8'))
  assert.equal(document.format, 'dsh-memento-json-store')
  assert.equal(document.entries.length, 2)
  assert.deepEqual(document.entries.find((entry) => entry.id === first.id).tags, ['json'])

  const reopened = openJsonMemoryStore(dbPath)
  assert.equal(reopened.listEntries().length, 2)
  assert.equal(reopened.entryById(first.id).recallCount, 1)
  assert.equal(reopened.auditList().length, 1)
  const proposal = reopened.proposalList('pending')[0]
  assert.equal(proposal.text, '待审批提案')
  assert.deepEqual(proposal.tags, ['json'])
  assert.equal(proposal.action, 'add')
  assert.equal(reopened.entryById(second.id).workspaceKey, '/workspace/J')
  reopened.close()
})

test('JSON 后端：按 id + expectedVersion 写；版本冲突/损坏文档响亮失败', (t) => {
  const { dir, dbPath } = temp()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openJsonMemoryStore(dbPath)
  const entry = store.insertEntry({ track: 'user', scope: 'user-global', text: '版本一', source: 'test' })
  assert.throws(
    () => store.replaceEntry({ track: 'user', scope: 'user-global', id: entry.id, expectedVersion: 9, text: '冲突' }),
    (error) => error.code === 'VERSION_CONFLICT',
  )
  const replaced = store.replaceEntry({ track: 'user', scope: 'user-global', id: entry.id, expectedVersion: 1, text: '版本二' })
  assert.equal(replaced.entry.version, 2)
  const removed = store.removeEntry({ track: 'user', scope: 'user-global', id: entry.id, expectedVersion: 2 })
  assert.equal(removed.id, entry.id)
  store.close()

  writeFileSync(dbPath, '{not valid json', 'utf8')
  assert.throws(
    () => openJsonMemoryStore(dbPath),
    (error) => error instanceof StoreError && error.code === ERROR_CODES.STORE_CORRUPT,
  )
  writeFileSync(dbPath, JSON.stringify({ format: 'wrong' }), 'utf8')
  assert.throws(
    () => openJsonMemoryStore(dbPath),
    (error) => error instanceof StoreError && error.code === ERROR_CODES.STORE_CORRUPT,
  )
})

test('JSON 后端：resolveDbPath 默认文件名随 backend 变化；apply 接线可读写', async (t) => {
  const { dir, dbPath } = temp()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.equal(resolveDbPath('', dir, 'json'), path.join(dir, 'dsh-memento', 'memory.json'))
  assert.equal(resolveDbPath('', dir, 'sqlite'), path.join(dir, 'dsh-memento', 'memory.db'))

  const mock = createMockCtx()
  mock.ctx.approval = {
    config: { policy: 'ask' },
    overrideOf() { return undefined },
    async request(req) { return mock.ctx.waterfall('approval/request', req, async () => 'allowed-once') },
  }
  mock.ctx.provide('commands', { register() { return () => {} } })
  apply(mock.ctx, {
    enabled: true,
    dbPath,
    storageBackend: 'json',
    budgets: DEFAULT_BUDGETS,
    writePolicy: 'auto',
    language: 'zh',
    recall: { historyLimitDefault: 8, snippetCap: 5, snippetChars: 300, windowDays: 30 },
    proposals: { enabled: true, maxChars: 2000, maxPending: 8 },
  })
  const service = mock.services.get('memory')
  const agent = makeAgent(makeSession({ id: 's-json-apply' }))
  await service.add({ track: 'user', scope: 'user-global', text: '经 apply 写入 JSON 后端' }, { agent })
  assert.equal(service.query({ text: 'apply 写入' }).total, 1)
  mock.dispose()

  const reopened = openJsonMemoryStore(dbPath)
  assert.equal(reopened.listEntries()[0].text, '经 apply 写入 JSON 后端')
  reopened.close()
})

test('JSON 后端：保留天数清理审计；损坏/版本/缺数组/坏条目/坏记录都响亮失败', (t) => {
  const { dir, dbPath } = temp()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openJsonMemoryStore(dbPath)
  store.auditAppend({ action: 'old', text: '旧审计' })
  store.close()
  const document = JSON.parse(readFileSync(dbPath, 'utf8'))
  document.audit[0].ts = 0
  writeFileSync(dbPath, JSON.stringify(document), 'utf8')
  const pruned = openJsonMemoryStore(dbPath, { retentionDays: 1 })
  assert.equal(pruned.auditList().length, 0, 'retentionDays 清理过期审计')
  pruned.close()

  const invalid = [
    [{ format: 'dsh-memento-json-store', version: 2, entries: [], proposals: [], audit: [] }, ERROR_CODES.STORE_UNSUPPORTED_VERSION],
    [{ format: 'dsh-memento-json-store', version: 1, entries: [], proposals: [] }, ERROR_CODES.STORE_CORRUPT],
    [{ format: 'dsh-memento-json-store', version: 1, entries: [{}], proposals: [], audit: [] }, ERROR_CODES.STORE_CORRUPT],
    [{ format: 'dsh-memento-json-store', version: 1, entries: [], proposals: [{ track: 'user', scope: 'workspace' }], audit: [] }, ERROR_CODES.STORE_CORRUPT],
    [{ format: 'dsh-memento-json-store', version: 1, entries: [], proposals: [], audit: [{ seq: 1 }] }, ERROR_CODES.STORE_CORRUPT],
  ]
  for (const [payload, code] of invalid) {
    writeFileSync(dbPath, JSON.stringify(payload), 'utf8')
    assert.throws(
      () => openJsonMemoryStore(dbPath),
      (error) => error instanceof StoreError && error.code === code,
      `expected ${code}`,
    )
  }
})
