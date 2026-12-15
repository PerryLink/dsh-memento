// test/proposals.test.mjs — auto-capture 提案集成测试：session/event 火线 → 提案落库、
// 快照提案块、/memory proposals 命令、面板只读路由、enabled/maxPending 边界。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  apply,
  handleMemoryCommand,
  DEFAULT_BUDGETS,
} from '../index.mjs'
import { capturePendingProposal } from '../lib/proposals.mjs'
import { createMockCtx, makeSession, makeAgent, makeExec } from './helpers/mock-ctx.mjs'

/** 经 mock 事件总线裁决的审批服务（与 v2 集成测试同款）。 */
function makeBusApproval(ctx) {
  return {
    asked: [],
    config: { policy: 'ask' },
    overrideOf() { return undefined },
    async request(req) {
      this.asked.push(req)
      return ctx.waterfall('approval/request', req, async () => 'unavailable')
    },
  }
}

function mount(opts = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-prop-'))
  const dbPath = path.join(dir, 'memory.db')
  const mock = createMockCtx()
  const approval = makeBusApproval(mock.ctx)
  mock.ctx.approval = approval
  const commands = []
  mock.ctx.provide('commands', { register(def) { commands.push(def); return () => {} } })
  if (opts.webServer) mock.ctx.provide('webServer', opts.webServer)
  apply(mock.ctx, {
    enabled: opts.enabled ?? true,
    dbPath,
    budgets: DEFAULT_BUDGETS,
    writePolicy: opts.writePolicy ?? 'auto',
    snapshotOrder: -50,
    maxEntriesPerQuery: 20,
    commandListLimit: 50,
    commandAuditLimit: 10,
    language: 'zh',
    recall: { historyLimitDefault: 8, snippetCap: 5, snippetChars: 300 },
    panelEntriesLimit: 200,
    panelAuditLimit: 20,
    auditRetentionDays: 0,
    proposals: opts.proposals ?? { enabled: true, maxChars: 2000, maxPending: 8 },
  })
  return { dir, dbPath, mock, approval, commands }
}

function teardown(mounted) {
  mounted.mock.dispose()
  rmSync(mounted.dir, { recursive: true, force: true })
}

/** 触发一次成功压缩：summary → end（error 缺省）。 */
function emitCompaction(ctx, session, summary = '压缩摘要文本') {
  ctx.emit('session/event', session, { type: 'compaction/summary', data: { summary: [{ type: 'text', text: summary }] } })
  ctx.emit('session/event', session, { type: 'compaction/end', data: { error: undefined } })
}

test('auto-capture：压缩成功后生成 pending 提案并落审计；同会话幂等；error 不生成', (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const session = makeSession({ id: 's-compact' })
  emitCompaction(mock.ctx, session, '压缩摘要甲')
  const pending = service.store.proposalList('pending')
  assert.equal(pending.length, 1)
  assert.equal(pending[0].kind, 'compaction-summary')
  assert.equal(pending[0].track, 'agent')
  assert.equal(pending[0].scope, 'workspace')
  assert.equal(pending[0].text, '压缩摘要甲')
  assert.equal(pending[0].sessionId, 's-compact')

  emitCompaction(mock.ctx, session, '压缩摘要乙')
  assert.equal(service.store.proposalList('pending').length, 1, '(session_id, kind) 幂等')

  const sessionErr = makeSession({ id: 's-err' })
  mock.ctx.emit('session/event', sessionErr, { type: 'compaction/summary', data: { summary: [{ type: 'text', text: '失败摘要' }] } })
  mock.ctx.emit('session/event', sessionErr, { type: 'compaction/end', data: { error: 'boom' } })
  assert.equal(service.store.proposalList('pending').length, 1, 'error 压缩不生成提案')

  const audit = service.store.auditList().filter((row) => row.action === 'proposal')
  assert.equal(audit.length, 1)
  assert.equal(audit[0].text, '压缩摘要甲')
  assert.equal(audit[0].sessionId, 's-compact')
})

test('opt-in 提案源：goal/team/workflow/feedback 默认关闭；开启后只产 pending proposal', (t) => {
  const off = mount()
  t.after(() => teardown(off))
  const offService = off.mock.services.get('memory')
  const session = makeSession({ id: 's-sources', cwd: '/workspace/A', agentPreset: 'coding' })
  off.mock.ctx.emit('session/event', session, {
    type: 'goal/change',
    data: { operation: 'complete', goal: { id: 'goal-1', objective: '完成文档', phase: 'complete' } },
  })
  off.mock.ctx.emit('session/event', session, {
    type: 'feedback/record',
    data: { text: '以后用中文回复', category: 'style' },
  })
  assert.equal(offService.store.proposalList('pending').length, 0, '默认全部关闭')

  const mounted = mount({
    proposals: {
      enabled: true,
      maxChars: 2000,
      maxPending: 8,
      sources: { goal: true, teamTask: true, workflow: true, feedback: true },
    },
  })
  t.after(() => teardown(mounted))
  const service = mounted.mock.services.get('memory')
  mounted.mock.ctx.emit('session/event', session, {
    type: 'goal/change',
    data: { operation: 'complete', goal: { id: 'goal-1', objective: '完成文档', phase: 'complete' } },
  })
  mounted.mock.ctx.emit('session/event', session, {
    type: 'team/task',
    data: { version: 2, teamId: 'team-1', task: { id: 'task-1', revision: 2, subject: '审阅迁移', description: '检查全部迁移步骤', status: 'completed' } },
  })
  mounted.mock.ctx.emit('session/event', session, { type: 'tool-workflow/run-start', data: { runId: 'run-1', name: 'audit' } })
  mounted.mock.ctx.emit('session/event', session, { type: 'tool-workflow/run-end', data: { runId: 'run-1', stopReason: 'completed' } })
  mounted.mock.ctx.emit('session/event', session, {
    type: 'feedback/record',
    data: { text: '以后用中文回复', category: 'style' },
  })
  const pending = service.store.proposalList('pending')
  assert.equal(pending.length, 4)
  const bySource = new Map(pending.map((proposal) => [proposal.source, proposal]))
  assert.equal(bySource.get('goal').kind, 'goal:goal-1')
  assert.ok(bySource.get('goal').text.includes('完成文档'))
  assert.deepEqual(bySource.get('goal').tags, ['goal'])
  assert.equal(bySource.get('goal').action, 'add')
  assert.ok(bySource.get('team-task').text.includes('审阅迁移'))
  assert.ok(bySource.get('team-task').text.includes('检查全部迁移步骤'))
  assert.ok(bySource.get('workflow').text.includes('audit'))
  assert.ok(bySource.get('workflow').text.includes('completed'))
  assert.equal(bySource.get('feedback').track, 'user')
  assert.equal(bySource.get('feedback').scope, 'user-global')
  assert.deepEqual(bySource.get('feedback').tags, ['feedback', 'style'])
  assert.equal(service.store.listEntries().length, 0, '提案源绝不直接写记忆')
})

test('提案 action/tags：replace/remove 带 targetId/version；批准后走同一写审批门', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const agent = makeAgent(makeSession({ id: 's-action', cwd: '/workspace/A', agentPreset: 'coding' }))
  const created = await service.add(
    { track: 'user', scope: 'user-global', text: '旧偏好：英文注释', tags: ['style'] },
    { agent },
  )
  const replaceProposal = service.propose(
    { action: 'replace', targetId: created.entry.id, text: '新偏好：中文注释', tags: ['style', 'pref'] },
    { agent },
  )
  assert.equal(replaceProposal.action, 'replace')
  assert.equal(replaceProposal.targetId, created.entry.id)
  assert.equal(replaceProposal.targetVersion, created.entry.version)
  assert.deepEqual(replaceProposal.tags, ['style', 'pref'])
  assert.equal(replaceProposal.track, 'user')
  assert.equal(replaceProposal.scope, 'user-global')

  const approved = await handleMemoryCommand(mock.ctx, service, {
    rawInput: `proposals approve ${replaceProposal.id}`,
    agent,
    signal: new AbortController().signal,
  })
  assert.equal(approved.kind, 'success')
  const replaced = service.store.entryById(created.entry.id)
  assert.equal(replaced.text, '新偏好：中文注释')
  assert.equal(replaced.version, created.entry.version + 1)
  assert.deepEqual(replaced.tags, ['style', 'pref'])

  const removeProposal = service.propose(
    { action: 'remove', targetId: replaced.id },
    { agent },
  )
  assert.equal(removeProposal.action, 'remove')
  assert.equal(removeProposal.text, '新偏好：中文注释', 'remove 未给 text 时使用目标条目文本')
  const removed = await handleMemoryCommand(mock.ctx, service, {
    rawInput: `proposals approve ${removeProposal.id}`,
    agent,
    signal: new AbortController().signal,
  })
  assert.equal(removed.kind, 'success')
  assert.equal(service.store.entryById(replaced.id), undefined)

  assert.throws(
    () => service.propose({ action: 'replace', targetId: 'missing-target', text: 'x' }, { agent }),
    (error) => error.code === 'INVALID_INPUT',
  )
  assert.throws(
    () => service.propose({ action: 'replace', targetId: 'missing-target', text: 'x', tags: [''] }, { agent }),
    (error) => error.code === 'INVALID_INPUT',
  )
})

test('capturePendingProposal 校验：非法 action/target/version 提前失败；幂等碰撞与审计失败语义', () => {
  const storeWith = (overrides = {}) => ({
    proposalList: () => [],
    proposalUpsert: () => ({ id: 'p1', kind: 'manual', track: 'user', scope: 'user-global', text: 'x', source: 'manual', status: 'pending' }),
    auditAppend: () => {},
    ...overrides,
  })
  const config = { enabled: true, maxChars: 100, maxPending: 8 }
  const base = { track: 'user', scope: 'user-global', text: '候选' }
  assert.throws(() => capturePendingProposal(storeWith(), config, { ...base, action: 'merge' }), /action must be add/)
  assert.throws(() => capturePendingProposal(storeWith(), config, { ...base, targetId: 'x' }), /action=add must not carry targetId/)
  assert.throws(() => capturePendingProposal(storeWith(), config, { ...base, action: 'replace' }), /requires a non-empty targetId/)
  assert.throws(() => capturePendingProposal(storeWith(), config, { ...base, action: 'remove', targetId: 't', targetVersion: 0 }), /targetVersion must be a positive integer/)
  assert.throws(() => capturePendingProposal(storeWith({ proposalUpsert: () => null }), config, base), /not created/)
  let auditCalls = 0
  const bestEffort = capturePendingProposal(storeWith({ auditAppend: () => { auditCalls += 1; throw new Error('audit down') } }), config, base)
  assert.equal(bestEffort.id, 'p1')
  assert.equal(auditCalls, 1, '审计失败不得吞掉提案创建，也不得跳过审计调用')
})

test('memory 工具 propose：proposalAction/targetId/targetVersion 映射到提案', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const agent = makeAgent(makeSession({ id: 's-tool-propose' }))
  const entry = await service.add({ track: 'user', scope: 'user-global', text: '工具提案目标' }, { agent })
  const tool = mock.tools.find((candidate) => candidate.name === 'memory')
  const result = await tool.execute({
    action: 'propose',
    proposalAction: 'replace',
    id: entry.entry.id,
    expectedVersion: entry.entry.version,
    text: '工具提案的新文本',
    tags: ['tool'],
  }, makeExec({ agent }))
  assert.equal(result.ok, true)
  assert.equal(result.proposal.action, 'replace')
  assert.deepEqual(result.proposal.tags, ['tool'])
  const pending = service.store.proposalList('pending', 10)
  assert.equal(pending[0].targetId, entry.entry.id)
  assert.equal(pending[0].targetVersion, entry.entry.version)
  const remove = await tool.execute({
    action: 'propose',
    proposalAction: 'remove',
    id: entry.entry.id,
  }, makeExec({ agent }))
  assert.equal(remove.ok, true)
  assert.equal(remove.proposal.action, 'remove')
})

test('auto-capture：maxPending 满则弃新；proposals.enabled=false 整体关闭', (t) => {
  const capped = mount({ proposals: { enabled: true, maxChars: 2000, maxPending: 1 } })
  t.after(() => teardown(capped))
  emitCompaction(capped.mock.ctx, makeSession({ id: 's-a' }), '甲')
  emitCompaction(capped.mock.ctx, makeSession({ id: 's-b' }), '乙')
  const pending = capped.mock.services.get('memory').store.proposalList('pending')
  assert.equal(pending.length, 1, '满则弃新')
  assert.equal(pending[0].text, '甲')

  const off = mount({ proposals: { enabled: false, maxChars: 2000, maxPending: 8 } })
  t.after(() => teardown(off))
  emitCompaction(off.mock.ctx, makeSession({ id: 's-off' }), '丙')
  assert.equal(off.mock.services.get('memory').store.proposalList('pending').length, 0, 'enabled:false 不生成提案')
})

test('maxChars 截断：超长摘要按 proposals.maxChars 截断落库', (t) => {
  const mounted = mount({ proposals: { enabled: true, maxChars: 5, maxPending: 8 } })
  t.after(() => teardown(mounted))
  emitCompaction(mounted.mock.ctx, makeSession({ id: 's-long' }), '1234567890')
  const pending = mounted.mock.services.get('memory').store.proposalList('pending')
  assert.equal(pending.length, 1)
  assert.equal(pending[0].text, '12345')
})

test('快照包含 pending 提案块（模型可见 ⟺ 随快照文本进入 request/header.system 可重建）', (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  emitCompaction(mock.ctx, makeSession({ id: 's-src' }), '跨会话建议')
  const section = mock.sections.find((s) => s.name === 'dsh-memento:memory')
  const text = section.text({ agent: { session: makeSession({ id: 's-view' }) } })
  assert.ok(text.includes('待审批记忆提案'), '提案块进入冻结快照')
  assert.ok(text.includes('跨会话建议'))
  // 冻结语义：同一会话第二次 assemble 逐字一致
  const frozenSession = makeSession({ id: 's-view' })
  const first = section.text({ agent: { session: frozenSession } })
  assert.equal(section.text({ agent: { session: frozenSession } }), first)
})

test('/memory proposals：list / approve（写入走审批门）/ dismiss / 重复裁决响亮', async (t) => {
  const mounted = mount({ writePolicy: 'auto' })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  emitCompaction(mock.ctx, makeSession({ id: 's-p1' }), '提案条目一')
  const invocation = { agent: makeAgent(makeSession()), signal: new AbortController().signal }

  const list = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'proposals' })
  assert.equal(list.kind, 'success')
  assert.ok(list.text.includes('待审批提案（1 条）'))

  const id = service.store.proposalList('pending')[0].id
  const approved = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: `proposals approve ${id}` })
  assert.ok(approved.text.includes('已批准提案'))
  const entries = service.query({ track: 'agent', scope: 'workspace' })
  assert.equal(entries.total, 1)
  assert.equal(entries.entries[0].text, '提案条目一')
  assert.equal(entries.entries[0].source, 'proposal')
  const audit = service.store.auditList()
  assert.equal(audit[0].outcome, 'allowed-once (via write gate)', 'approve 写入走命令审批门')

  const again = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: `proposals approve ${id}` })
  assert.equal(again.kind, 'error', '已裁决提案再 approve 响亮报错')

  emitCompaction(mock.ctx, makeSession({ id: 's-p2' }), '提案条目二')
  const id2 = service.store.proposalList('pending')[0].id
  const dismissed = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: `proposals dismiss ${id2}` })
  assert.ok(dismissed.text.includes('已驳回'))
  assert.equal(service.store.proposalList('pending').length, 0)
  assert.equal(service.query({}).total, 1, 'dismiss 不写任何条目')
})

test('面板 proposals 路由只读返回 pending 列表', async (t) => {
  const routes = []
  const mounted = mount({ webServer: { register(route) { routes.push(route); return () => {} } } })
  t.after(() => teardown(mounted))
  emitCompaction(mounted.mock.ctx, makeSession({ id: 's-panel' }), '面板可见提案')
  const route = routes.find((r) => r.path === '/api/memento/proposals')
  assert.ok(route)
  let captured = ''
  await route.handler({ url: '/api/memento/proposals', method: 'GET' }, { writeHead() {}, end(body) { captured = body } })
  const data = JSON.parse(captured)
  assert.equal(data.proposals.length, 1)
  assert.equal(data.proposals[0].text, '面板可见提案')
})

// ——— PR3：手动/程序化捕获（与原生压缩解耦，bili 下可用） ———

test('manual capture via memory tool：不依赖任何 compaction 事件，登记 kind=manual 的 pending 提案且不写记忆', async (t) => {
  const mounted = mount({ writePolicy: 'auto' })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const tool = mock.tools.find((candidate) => candidate.name === 'memory')
  const exec = makeExec({ agent: makeAgent(makeSession({ id: 's-tool' })) })

  const result = await tool.execute({ action: 'propose', track: 'agent', scope: 'workspace', text: '无压缩环境下的手动建议' }, exec)
  assert.equal(result.ok, true)
  assert.equal(result.action, 'propose')
  assert.equal(result.proposal.kind, 'manual')
  assert.equal(result.proposal.status, 'pending')
  assert.equal(result.proposal.track, 'agent')
  assert.equal(result.proposal.scope, 'workspace')

  const pending = service.store.proposalList('pending')
  assert.equal(pending.length, 1)
  assert.equal(pending[0].sessionId, null, '手动提案无会话归属 → 同 kind 可多条')
  assert.equal(service.query({}).total, 0, 'propose 不直接写记忆')

  // 再来一条同 kind=manual：因 session NULL 在唯一索引里互不相等，仍可多条
  const second = await tool.execute({ action: 'propose', text: '第二条手动建议' }, exec)
  assert.equal(second.ok, true)
  assert.equal(service.store.proposalList('pending').length, 2)

  const audit = service.store.auditList().filter((row) => row.action === 'proposal')
  assert.equal(audit.length, 2)
  assert.equal(audit.every((row) => row.outcome === 'pending'), true)
})

test('manual capture：空文本 / 队列满 / enabled=false 都响亮失败（不静默丢弃）', async (t) => {
  const capped = mount({ proposals: { enabled: true, maxChars: 2000, maxPending: 1 } })
  t.after(() => teardown(capped))
  const tool = capped.mock.tools.find((candidate) => candidate.name === 'memory')
  const exec = makeExec({ agent: makeAgent(makeSession()) })

  const empty = await tool.execute({ action: 'propose', text: '   ' }, exec)
  assert.equal(empty.ok, false)
  assert.ok(empty.error.message.includes('non-empty'))

  assert.equal((await tool.execute({ action: 'propose', text: '甲' }, exec)).ok, true)
  const full = await tool.execute({ action: 'propose', text: '乙' }, exec)
  assert.equal(full.ok, false)
  assert.ok(full.error.message.includes('full'))

  const off = mount({ proposals: { enabled: false, maxChars: 2000, maxPending: 8 } })
  t.after(() => teardown(off))
  const offTool = off.mock.tools.find((candidate) => candidate.name === 'memory')
  const disabled = await offTool.execute({ action: 'propose', text: '丙' }, makeExec({ agent: makeAgent(makeSession()) }))
  assert.equal(disabled.ok, false)
  assert.ok(disabled.error.message.includes('disabled'))
})

test('/memory proposals capture <text>：人工捕获 → approve 经审批门写入（source=proposal）', async (t) => {
  const mounted = mount({ writePolicy: 'auto' })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const invocation = { agent: makeAgent(makeSession()), signal: new AbortController().signal }

  const captured = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'proposals capture 人工捕获的整理建议' })
  assert.equal(captured.kind, 'success')
  assert.ok(captured.text.includes('已捕获提案'))
  const pending = service.store.proposalList('pending')
  assert.equal(pending.length, 1)
  assert.equal(pending[0].kind, 'manual')
  assert.equal(pending[0].text, '人工捕获的整理建议')
  assert.equal(pending[0].sessionId, null)

  const approved = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: `proposals approve ${pending[0].id}` })
  assert.ok(approved.text.includes('已批准提案'))
  const entries = service.query({ track: 'agent', scope: 'workspace' })
  assert.equal(entries.total, 1)
  assert.equal(entries.entries[0].text, '人工捕获的整理建议')
  assert.equal(entries.entries[0].source, 'proposal')
})
