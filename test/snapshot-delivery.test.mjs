// test/snapshot-delivery.test.mjs — 快照投递面（system/context）与刷新策略（frozen/live）。
//
// 默认仍是 systemPrompt.section + 每会话冻结；0.3.0 可选 runtime context 或 live。
// 无论哪种投递，记忆文本都是数据：interpolate:false，不能把 {{...}} 当模板变量。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { apply, DEFAULT_BUDGETS } from '../index.mjs'
import { createMockCtx, makeSession, makeAgent } from './helpers/mock-ctx.mjs'

function mount(opts = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-snapshot-'))
  const mock = createMockCtx()
  const approval = {
    config: { policy: 'ask' },
    overrideOf() { return undefined },
    async request(req) { return mock.ctx.waterfall('approval/request', req, async () => 'unavailable') },
  }
  mock.ctx.approval = approval
  apply(mock.ctx, {
    enabled: true,
    dbPath: path.join(dir, 'memory.db'),
    budgets: DEFAULT_BUDGETS,
    writePolicy: 'auto',
    snapshotOrder: -50,
    snapshotDelivery: opts.snapshotDelivery ?? 'system',
    snapshotRefresh: opts.snapshotRefresh ?? 'frozen',
    snapshotContextOrder: opts.snapshotContextOrder ?? 300,
    snapshotDeltaMaxChars: opts.snapshotDeltaMaxChars ?? 2000,
    maxEntriesPerQuery: 20,
    commandListLimit: 50,
    commandAuditLimit: 10,
    language: 'en',
    recall: { historyLimitDefault: 8, snippetCap: 5, snippetChars: 300, windowDays: 30, ...(opts.recall ?? {}) },
    panelEntriesLimit: 200,
    panelAuditLimit: 20,
    auditRetentionDays: 0,
    proposals: { enabled: true, maxChars: 2000, maxPending: 8 },
  })
  return { dir, mock }
}

function teardown(mounted) {
  mounted.mock.dispose()
  rmSync(mounted.dir, { recursive: true, force: true })
}

async function addEntry(mock, session, text) {
  const service = mock.services.get('memory')
  return service.add(
    { track: 'user', scope: 'workspace', text },
    { agent: makeAgent(session) },
  )
}

test('默认投递：systemPrompt.section，interpolate:false，不注册 runtime context', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const section = mounted.mock.sections.find((candidate) => candidate.name === 'dsh-memento:memory')
  assert.ok(section)
  assert.equal(section.interpolate, false, '记忆文本不能被宿主当模板插值')
  assert.equal(section.order, -50)
  assert.equal(mounted.mock.contexts.some((candidate) => candidate.name === 'dsh-memento:memory'), false)
})

test('context 投递：runtime context + required + 字面 {{...}} 文本', async (t) => {
  const mounted = mount({ snapshotDelivery: 'context', snapshotContextOrder: 310 })
  t.after(() => teardown(mounted))
  const context = mounted.mock.contexts.find((candidate) => candidate.name === 'dsh-memento:memory')
  assert.ok(context)
  assert.equal(context.required, true, '记忆快照不随可选 runtime context 被抑制')
  assert.equal(context.interpolate, false, '记忆文本不能被当模板插值')
  assert.equal(context.order, 310)

  const session = makeSession({ id: 's-literal', cwd: '/workspace/A', agentPreset: 'coding' })
  await addEntry(mounted.mock, session, '字面模板 {{cwd}} 不应被替换')
  const text = context.text({ agent: { session } })
  assert.ok(text.includes('字面模板 {{cwd}} 不应被替换'))
  assert.ok(!text.includes('Your working directory'))
  assert.equal(mounted.mock.sections.length, 0)
})

test('frozen：首次 assemble 后新增写入不改变快照', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const section = mounted.mock.sections.find((candidate) => candidate.name === 'dsh-memento:memory')
  const session = makeSession({ id: 's-frozen', cwd: '/workspace/F', agentPreset: 'coding' })
  await addEntry(mounted.mock, session, '第一条')
  const first = section.text({ agent: { session } })
  assert.ok(first.includes('第一条'))
  await addEntry(mounted.mock, session, '第二条')
  const second = section.text({ agent: { session } })
  assert.equal(second, first, 'frozen 必须逐字保持')
})

test('live：下一次 assemble 读到新增写入', async (t) => {
  const mounted = mount({ snapshotRefresh: 'live' })
  t.after(() => teardown(mounted))
  const section = mounted.mock.sections.find((candidate) => candidate.name === 'dsh-memento:memory')
  const session = makeSession({ id: 's-live', cwd: '/workspace/L', agentPreset: 'coding' })
  await addEntry(mounted.mock, session, '第一条')
  const first = section.text({ agent: { session } })
  assert.ok(first.includes('第一条'))
  await addEntry(mounted.mock, session, '第二条')
  const second = section.text({ agent: { session } })
  assert.ok(second.includes('第二条'), 'live 必须能读到会话内新增条目')
  assert.notEqual(second, first)
})

test('delta：baseline 冻结在 section，runtime context 只追加自 baseline 以来的变化', async (t) => {
  const mounted = mount({ snapshotRefresh: 'delta' })
  t.after(() => teardown(mounted))
  const section = mounted.mock.sections.find((candidate) => candidate.name === 'dsh-memento:memory')
  const deltaContext = mounted.mock.contexts.find((candidate) => candidate.name === 'dsh-memento:memory-delta')
  assert.ok(section, 'delta 仍保留冻结 baseline section')
  assert.ok(deltaContext, 'delta 注册独立 runtime context')
  assert.equal(deltaContext.required, true)
  assert.equal(deltaContext.interpolate, false)
  const session = makeSession({ id: 's-delta', cwd: '/workspace/D', agentPreset: 'coding' })
  await addEntry(mounted.mock, session, 'baseline 条目')
  const baseline = section.text({ agent: { session } })
  assert.ok(baseline.includes('baseline 条目'))
  assert.equal(deltaContext.text({ agent: { session } }), '', 'baseline 不变时 delta 为空')

  await addEntry(mounted.mock, session, '会话内新增条目')
  const delta = deltaContext.text({ agent: { session } })
  assert.ok(delta.includes('会话内新增条目'))
  assert.ok(delta.includes('Added'))
  assert.equal(section.text({ agent: { session } }), baseline, 'baseline 逐字不变')

  await mounted.mock.services.get('memory').replace(
    { track: 'user', scope: 'workspace', match: 'baseline 条目', text: 'baseline 已更新' },
    { agent: makeAgent(session) },
  )
  const updated = deltaContext.text({ agent: { session } })
  assert.ok(updated.includes('baseline 已更新'))
  assert.ok(updated.includes('Updated'))
  await mounted.mock.services.get('memory').remove(
    { track: 'user', scope: 'workspace', match: 'baseline 已更新' },
    { agent: makeAgent(session) },
  )
  const removed = deltaContext.text({ agent: { session } })
  assert.ok(removed.includes('Removed'))
  assert.ok(removed.includes('baseline 条目'))
})

test('delta：snapshotDeltaMaxChars 截断 runtime-context delta', async (t) => {
  const mounted = mount({ snapshotRefresh: 'delta', snapshotDeltaMaxChars: 40 })
  t.after(() => teardown(mounted))
  const deltaContext = mounted.mock.contexts.find((candidate) => candidate.name === 'dsh-memento:memory-delta')
  const session = makeSession({ id: 's-delta-cap', cwd: '/workspace/D2', agentPreset: 'coding' })
  await addEntry(mounted.mock, session, 'baseline')
  deltaContext.text({ agent: { session } })
  await addEntry(mounted.mock, session, 'x'.repeat(200))
  const delta = deltaContext.text({ agent: { session } })
  assert.ok(delta.length >= 40)
  assert.ok(delta.length <= 42, 'delta 超长时截断到配置上限（加省略号）')
  assert.ok(delta.endsWith('…'))
})

test('任务感知召回：pre-step 记录用户消息，只注入基线外的新匹配；默认关闭', async (t) => {
  const off = mount()
  t.after(() => teardown(off))
  const sessionOff = makeSession({ id: 's-task-off', cwd: '/workspace/T', agentPreset: 'coding' })
  await addEntry(off.mock, sessionOff, '数据库迁移需要先备份', 'old')
  const taskOff = off.mock.contexts.find((candidate) => candidate.name === 'dsh-memento:memory-task')
  await off.mock.ctx.waterfall('agent/pre-step', {
    agent: { session: sessionOff },
    messages: [{ id: 'm-off', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '请检查数据库迁移的备份步骤' }] }],
  }, async () => ({ messages: [] }))
  assert.equal(taskOff.text({ agent: { session: sessionOff } }), '', 'taskAware 默认关闭')

  const mounted = mount({ recall: { taskAware: true, taskRecallLimit: 2, taskRecallMaxChars: 500 }, snapshotRefresh: 'frozen' })
  t.after(() => teardown(mounted))
  const section = mounted.mock.sections.find((candidate) => candidate.name === 'dsh-memento:memory')
  const taskContext = mounted.mock.contexts.find((candidate) => candidate.name === 'dsh-memento:memory-task')
  assert.ok(taskContext)
  const session = makeSession({ id: 's-task', cwd: '/workspace/T', agentPreset: 'coding' })
  await addEntry(mounted.mock, session, '暗色主题基线条目')
  section.text({ agent: { session } })
  await addEntry(mounted.mock, session, '数据库迁移需要先备份')
  await addEntry(mounted.mock, session, '前端样式使用暗色主题')
  await mounted.mock.ctx.waterfall('agent/pre-step', {
    agent: { session },
    messages: [{ id: 'm-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '请检查数据库迁移的备份步骤' }] }],
  }, async () => ({ messages: [] }))
  const suggestion = taskContext.text({ agent: { session } })
  assert.ok(suggestion.includes('数据库迁移需要先备份'), '只匹配任务相关条目')
  assert.ok(!suggestion.includes('暗色主题基线条目'), '排除 baseline 条目')
  assert.ok(!suggestion.includes('前端样式使用暗色主题'))
  assert.equal(mounted.mock.services.get('memory').store.listEntries().find((entry) => entry.text === '数据库迁移需要先备份').recallCount, 1, '任务召回记录 recalled')
  assert.ok(mounted.mock.services.get('memory').store.auditList(20).some((row) => row.source === 'task-recall'))

  await mounted.mock.ctx.waterfall('agent/pre-step', { agent: { session }, messages: [] }, async () => ({ messages: [] }))
  assert.equal(taskContext.text({ agent: { session } }), '', '无新用户消息的 pre-step 清空建议，避免重复注入')
})
