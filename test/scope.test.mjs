// test/scope.test.mjs — 当前会话作用域（agentPreset projection + 手动提案）回归测试。
//
// 这两个问题都只在真实 DSH 0.3.0 会话上出现：
// - 当前 preset 由 agent-preset/selected projection 决定，SessionHeader 只是创建事实；
// - 手动/程序化提案必须带上当前 workspace/agent 键，否则 pending 快照不可见、
//   approve 后还会写入孤儿层。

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
import { createMockCtx, makeSession, makeAgent, makeExec } from './helpers/mock-ctx.mjs'

function mount(opts = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-scope-'))
  const dbPath = path.join(dir, 'memory.db')
  const mock = createMockCtx()
  const approval = {
    asked: [],
    config: { policy: 'ask' },
    overrideOf() { return undefined },
    async request(req) {
      this.asked.push(req)
      return mock.ctx.waterfall('approval/request', req, async () => 'unavailable')
    },
  }
  mock.ctx.approval = approval
  apply(mock.ctx, {
    enabled: true,
    dbPath,
    budgets: DEFAULT_BUDGETS,
    writePolicy: opts.writePolicy ?? 'auto',
    sharedUserGlobals: opts.sharedUserGlobals ?? false,
    snapshotOrder: -50,
    maxEntriesPerQuery: 20,
    commandListLimit: 50,
    commandAuditLimit: 10,
    language: 'zh',
    recall: { historyLimitDefault: 8, snippetCap: 5, snippetChars: 300, windowDays: 30 },
    panelEntriesLimit: 200,
    panelAuditLimit: 20,
    auditRetentionDays: 0,
    proposals: { enabled: true, maxChars: 2000, maxPending: 8 },
  })
  return { dir, mock, approval }
}

function teardown(mounted) {
  mounted.mock.dispose()
  rmSync(mounted.dir, { recursive: true, force: true })
}

// workspaceKeyOf() resolves the session cwd and lowercases it on Windows;
// expect the same platform-normalized key instead of a raw POSIX literal.
function expectedWorkspaceKey(value) {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function provideAgentPresets(mock, resolve) {
  mock.ctx.provide('agentPresets', { presetForSession: resolve })
}

function sectionText(mock, session) {
  const section = mock.sections.find((candidate) => candidate.name === 'dsh-memento:memory')
  assert.ok(section, 'memory snapshot section 必须已注册')
  return section.text({ agent: { session } })
}

test('agentPreset projection 决定当前 agent 键：写、快照、query、recall 一致', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const session = makeSession({ id: 's-projection', cwd: '/workspace/A', agentPreset: 'old' })
  // 模拟 agent-preset/selected 事件后的 projection 状态；header 仍是创建时的 old。
  session.__currentPreset = 'new'
  provideAgentPresets(mock, (subject) => subject?.__currentPreset ?? null)

  const write = { agent: makeAgent(session) }
  await service.add({ track: 'agent', scope: 'workspace', text: '只属于 new preset 的事实' }, write)
  const entries = service.store.listEntries()
  assert.equal(entries.length, 1)
  assert.equal(entries[0].agentKey, 'new', '写入必须落当前 projection，而不是 header 的 old')
  assert.equal(entries[0].workspaceKey, expectedWorkspaceKey('/workspace/A'))

  const viewNew = makeSession({ id: 's-view-new', cwd: '/workspace/A', agentPreset: 'old' })
  viewNew.__currentPreset = 'new'
  const visible = sectionText(mock, viewNew)
  assert.ok(visible.includes('只属于 new preset 的事实'), '快照使用 projection 的 new 键')
  const viewOld = makeSession({ id: 's-view-old', cwd: '/workspace/A', agentPreset: 'old' })
  viewOld.__currentPreset = 'old'
  const hidden = sectionText(mock, viewOld)
  assert.ok(!hidden.includes('只属于 new preset 的事实'), 'old 层不可见 new 层条目')

  const tool = mock.tools.find((candidate) => candidate.name === 'memory')
  const query = await tool.execute(
    { action: 'query', track: 'agent', scope: 'workspace', text: 'new preset' },
    makeExec({ agent: makeAgent(session) }),
  )
  assert.equal(query.ok, true)
  assert.equal(query.entries.length, 1, 'memory action=query 必须按 projection 过滤')

  const recall = mock.tools.find((candidate) => candidate.name === 'memory_recall')
  const recalled = await recall.execute(
    { query: 'new preset', historyLimit: 1 },
    makeExec({ agent: makeAgent(session) }),
  )
  assert.equal(recalled.ok, true)
  assert.equal(recalled.memory.entries.length, 1, 'memory_recall 记忆段必须按 projection 过滤')
})

test('agentPreset projection 缺失/为空时安全回退 header', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const session = makeSession({ id: 's-fallback', cwd: '/workspace/A', agentPreset: 'legacy' })
  provideAgentPresets(mock, () => null)
  await service.add({ track: 'agent', scope: 'workspace', text: 'fallback' }, { agent: makeAgent(session) })
  const entry = service.store.listEntries()[0]
  assert.equal(entry.agentKey, 'legacy')
})

test('手动 propose：tool 入口写入当前 workspace/agent，快照可见；approve 落同一层', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const session = makeSession({ id: 's-propose', cwd: '/workspace/A' })
  session.__currentPreset = 'coding'
  provideAgentPresets(mock, (subject) => subject?.__currentPreset ?? null)
  const tool = mock.tools.find((candidate) => candidate.name === 'memory')
  const exec = makeExec({ agent: makeAgent(session) })

  const result = await tool.execute(
    { action: 'propose', track: 'agent', scope: 'workspace', text: 'A 工作区的待审批提案' },
    exec,
  )
  assert.equal(result.ok, true)
  const proposal = service.store.proposalList('pending')[0]
  assert.equal(proposal.workspaceKey, expectedWorkspaceKey('/workspace/A'))
  assert.equal(proposal.agentKey, 'coding')

  const viewA = makeSession({ id: 's-a', cwd: '/workspace/A' })
  viewA.__currentPreset = 'coding'
  const viewB = makeSession({ id: 's-b', cwd: '/workspace/B' })
  viewB.__currentPreset = 'coding'
  assert.ok(sectionText(mock, viewA).includes('A 工作区的待审批提案'))
  assert.ok(!sectionText(mock, viewB).includes('A 工作区的待审批提案'))

  const invocation = { agent: makeAgent(session), signal: new AbortController().signal }
  const approved = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: `proposals approve ${proposal.id}` })
  assert.equal(approved.kind, 'success')
  const entry = service.store.listEntries()[0]
  assert.equal(entry.text, 'A 工作区的待审批提案')
  assert.equal(entry.workspaceKey, expectedWorkspaceKey('/workspace/A'))
  assert.equal(entry.agentKey, 'coding')
})

test('手动 propose：/memory proposals capture 也带当前作用域', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const session = makeSession({ id: 's-cmd-propose', cwd: '/workspace/C' })
  session.__currentPreset = 'chat'
  provideAgentPresets(mock, (subject) => subject?.__currentPreset ?? null)
  const invocation = { agent: makeAgent(session), signal: new AbortController().signal }
  const captured = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'proposals capture 命令捕获的提案' })
  assert.equal(captured.kind, 'success')
  const proposal = service.store.proposalList('pending')[0]
  assert.equal(proposal.workspaceKey, expectedWorkspaceKey('/workspace/C'))
  assert.equal(proposal.agentKey, 'chat')
  const viewC = makeSession({ id: 's-c', cwd: '/workspace/C' })
  viewC.__currentPreset = 'chat'
  assert.ok(sectionText(mock, viewC).includes('命令捕获的提案'))
})

test('公共 propose + memory/changed：只产提案、可通知，不绕过审批门', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const session = makeSession({ id: 's-public-propose', cwd: '/workspace/P' })
  session.__currentPreset = 'coding'
  provideAgentPresets(mock, (subject) => subject?.__currentPreset ?? null)
  const changes = []
  mock.ctx.on('memory/changed', (change) => { changes.push(change) })

  const proposal = service.propose(
    { track: 'agent', scope: 'workspace', text: '公共插件提交的提案', source: 'plugin-test' },
    { agent: makeAgent(session) },
  )
  assert.equal(proposal.workspaceKey, expectedWorkspaceKey('/workspace/P'))
  assert.equal(proposal.agentKey, 'coding')
  assert.equal(changes.at(-1).action, 'propose')
  assert.equal(changes.at(-1).proposal.id, proposal.id)

  await service.add({ track: 'agent', scope: 'workspace', text: '公共写入口仍过审批门' }, { agent: makeAgent(session) })
  assert.equal(changes.at(-1).action, 'add')
  assert.equal(changes.at(-1).entry.text, '公共写入口仍过审批门')

  assert.throws(
    () => service.propose({ track: 'agent', scope: 'workspace', text: '缺作用域' }),
    /workspaceKey/,
  )
  assert.equal(service.store.proposalList('pending').length, 1, '失败提案不得入队')
})

test('sharedUserGlobals：user/user-global 写入共享层，跨 preset 可见', async (t) => {
  const mounted = mount({ sharedUserGlobals: true })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const coding = makeSession({ id: 's-shared-coding', cwd: '/workspace/S', agentPreset: 'coding' })
  coding.__currentPreset = 'coding'
  const chat = makeSession({ id: 's-shared-chat', cwd: '/workspace/S', agentPreset: 'chat' })
  chat.__currentPreset = 'chat'
  provideAgentPresets(mock, (subject) => subject?.__currentPreset ?? null)

  await service.add(
    { track: 'user', scope: 'user-global', text: '跨 preset 的用户偏好' },
    { agent: makeAgent(coding) },
  )
  assert.equal(service.store.listEntries()[0].agentKey, '', 'sharedUserGlobals 写共享层')
  const chatView = sectionText(mock, chat)
  assert.ok(chatView.includes('跨 preset 的用户偏好'), '其它 preset 可见共享层')

  await service.add(
    { track: 'user', scope: 'user-global', text: '显式 agentKey 仍优先', agentKey: 'only-coding' },
    { agent: makeAgent(coding) },
  )
  assert.equal(
    service.store.listEntries().find((entry) => entry.text === '显式 agentKey 仍优先').agentKey,
    'only-coding',
  )
})

test('预算可见性：快照组头显示本 agent 可见用量，并在全局用量更高时标出全局', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const coding = makeSession({ id: 's-budget-coding', cwd: '/workspace/B', agentPreset: 'coding' })
  coding.__currentPreset = 'coding'
  provideAgentPresets(mock, (subject) => subject?.__currentPreset ?? null)
  await service.add({ track: 'user', scope: 'user-global', text: '当前 preset 的条目' }, { agent: makeAgent(coding) })
  await service.add(
    { track: 'user', scope: 'user-global', text: '另一个 preset 的长条目内容', agentKey: 'chat' },
    { agent: makeAgent(coding) },
  )
  const total = service.store.usage('user', 'user-global')
  const visible = '当前 preset 的条目'.length
  const text = sectionText(mock, coding)
  assert.ok(text.includes(`全局 ${total}/`), '可见用量与全局不一致时显示全局用量')
  assert.ok(text.includes(`${visible}/`), '仍显示本 agent 可见用量')
})
