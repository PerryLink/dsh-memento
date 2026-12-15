// test/v2.test.mjs — V2 观察面集成测试：/memory 命令（turn 外审批门）、
// memory_recall 工具（记忆+历史两段式）、面板只读路由、禁用全撤回。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  apply,
  handleMemoryCommand,
  renderMemoryRecallResult,
  renderMemoryResult,
  MemoryService,
  WriteDeniedError,
  ProposalNotFoundError,
  DEFAULT_BUDGETS,
} from '../index.mjs'
import { createMockCtx, makeSession, makeAgent, makeExec } from './helpers/mock-ctx.mjs'
import { KNOWN_SESSION_EVENT_TYPES } from '@deepseek-ai/dsh-session'

/** 经 mock 事件总线裁决的审批服务（同 V1 集成测试）。 */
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
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-v2-'))
  const dbPath = path.join(dir, 'memory.db')
  const mock = createMockCtx()
  const approval = opts.approval ?? makeBusApproval(mock.ctx)
  mock.ctx.approval = approval
  const commands = []
  mock.ctx.provide('commands', { register(def) { commands.push(def); return () => {} } })
  if (opts.webServer) mock.ctx.provide('webServer', opts.webServer)
  if (opts.sessionQuery) mock.ctx.provide('sessionQuery', opts.sessionQuery)
  apply(mock.ctx, {
    enabled: opts.enabled ?? true,
    dbPath,
    budgets: opts.budgets ?? DEFAULT_BUDGETS,
    writePolicy: opts.writePolicy ?? 'auto',
    writePolicies: opts.writePolicies ?? {},
    snapshotOrder: -50,
    maxEntriesPerQuery: opts.maxEntriesPerQuery ?? 20,
    commandListLimit: opts.commandListLimit ?? 50,
    commandAuditLimit: opts.commandAuditLimit ?? 10,
    language: opts.language ?? 'zh',
    recall: opts.recall ?? { historyLimitDefault: 8, snippetCap: 5, snippetChars: 300, windowDays: 30 },
    panelEntriesLimit: 200,
    panelAuditLimit: 20,
    auditRetentionDays: 0,
  })
  return { dir, dbPath, mock, approval, commands }
}

function teardown(mounted) {
  mounted.mock.dispose()
  rmSync(mounted.dir, { recursive: true, force: true })
}

test('F10：/memory 命令注册；list/query/budgets/audit 直接读', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock, commands } = mounted
  assert.equal(commands.length, 1)
  assert.equal(commands[0].name, 'memory')
  const service = mock.services.get('memory')
  await service.add(
    { track: 'agent', scope: 'workspace', text: '项目约定：测试先于实现' },
    { agent: makeAgent(makeSession({ id: 's-cmd' })) },
  )
  const invocation = { rawInput: '', agent: makeAgent(makeSession()), signal: new AbortController().signal }
  const list = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'list' })
  assert.equal(list.kind, 'success')
  assert.ok(list.text.includes('项目约定：测试先于实现'))
  const query = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'query 测试' })
  assert.ok(query.text.includes('命中（1 条）'))
  const budgets = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'budgets' })
  assert.ok(budgets.text.includes('agent/workspace'))
  const audit = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'audit' })
  assert.ok(audit.text.includes('add'))
})

test('F10：memory query 可按 tags 过滤（多个 tag 为 AND）', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const agent = makeAgent(makeSession())
  await service.add({ track: 'user', scope: 'user-global', text: '带标签一', tags: ['preference', 'zh'] }, { agent })
  await service.add({ track: 'user', scope: 'user-global', text: '带标签二', tags: ['preference'] }, { agent })
  await service.add({ track: 'user', scope: 'user-global', text: '无标签' }, { agent })
  assert.equal(service.query({ tags: ['preference'] }).total, 2)
  assert.equal(service.query({ tags: ['preference', 'zh'] }).total, 1)
  const tool = mock.tools.find((candidate) => candidate.name === 'memory')
  const result = await tool.execute(
    { action: 'query', tags: ['preference', 'zh'] },
    makeExec({ agent }),
  )
  assert.equal(result.ok, true)
  assert.equal(result.entries.length, 1)
  assert.equal(result.entries[0].text, '带标签一')
})

test('F10：按 id + expectedVersion 读写（乐观并发）；query 可按 id 取；includeId 渲染版本', async (t) => {
  const mounted = mount({ writePolicies: { 'source:memory-tool': 'auto' } })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const agent = makeAgent(makeSession({ id: 's-id-version' }))
  const added = await service.add({ track: 'user', scope: 'user-global', text: '版本一', tags: ['idtest'] }, { agent })
  const id = added.entry.id
  assert.equal(added.entry.version, 1)
  assert.equal(service.query({ id }).total, 1)
  assert.equal(service.store.entryById(id).text, '版本一')
  assert.equal(service.store.entryById('missing-id'), undefined)

  await assert.rejects(
    service.replace({ track: 'user', scope: 'user-global', id, expectedVersion: 9, text: '冲突写入' }, { agent }),
    (error) => error.code === 'VERSION_CONFLICT',
  )
  assert.equal(service.store.entryById(id).text, '版本一', '版本冲突不得落盘')
  assert.equal(service.store.entryById(id).version, 1)

  const replaced = await service.replace(
    { track: 'user', scope: 'user-global', id, expectedVersion: 1, text: '版本二', tags: ['idtest'] },
    { agent },
  )
  assert.equal(replaced.previous.version, 1)
  assert.equal(replaced.entry.version, 2)
  assert.equal(replaced.entry.text, '版本二')

  const tool = mock.tools.find((candidate) => candidate.name === 'memory')
  const queryResult = await tool.execute({ action: 'query', id, includeId: true }, makeExec({ agent }))
  const rendered = renderMemoryResult({ action: 'query', includeId: true }, queryResult)[0].text
  assert.ok(rendered.includes(`id=${id} v2`), 'includeId 渲染 id/version')
  const replacedByTool = await tool.execute(
    { action: 'replace', track: 'user', scope: 'user-global', id, expectedVersion: 2, text: '版本三', tags: ['idtest'] },
    makeExec({ agent }),
  )
  assert.equal(replacedByTool.ok, true)
  assert.equal(replacedByTool.entry.version, 3)
  const removed = await service.remove({ track: 'user', scope: 'user-global', id, expectedVersion: 3 }, { agent })
  assert.equal(removed.entry.text, '版本三')
  assert.equal(service.query({ id }).total, 0)
})

test('F10：/memory audit 在会话日志侧缺口存在时明示缺口；宿主收录后自适应消失', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const invocation = { agent: makeAgent(makeSession({ id: 's-gap' })), signal: new AbortController().signal }

  // 空账本 + 缺口关闭：空审计也要说清「会话日志侧没落盘」，不能让用户以为审计只有这一份
  const wasKnown = KNOWN_SESSION_EVENT_TYPES.has('memory/added')
  t.after(() => {
    if (wasKnown) KNOWN_SESSION_EVENT_TYPES.add('memory/added')
    else KNOWN_SESSION_EVENT_TYPES.delete('memory/added')
  })
  KNOWN_SESSION_EVENT_TYPES.delete('memory/added')
  const empty = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'audit' })
  assert.equal(empty.kind, 'success')
  assert.ok(empty.text.includes('审计为空。'))
  assert.ok(empty.text.includes('会话日志侧当前未落盘'), '空账本也要明示会话日志侧缺口')

  // 有行时缺口提示同样附在尾部，且不影响行本身
  await service.add({ track: 'agent', scope: 'workspace', text: '缺口提示验证' }, { agent: makeAgent(makeSession({ id: 's-gap' })) })
  const withRows = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'audit' })
  assert.ok(withRows.text.includes('最近审计（1 条）'))
  assert.ok(withRows.text.includes('会话日志侧当前未落盘'))

  // 宿主收录 memory/added（门开启）：append 会真落盘，缺口提示必须消失
  KNOWN_SESSION_EVENT_TYPES.add('memory/added')
  const open = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'audit' })
  assert.equal(open.text.includes('会话日志侧当前未落盘'), false, '门开启后不得再报缺口')
})

test('F10：命令 add/remove 走 turn 外审批门（同一 waterfall + writePolicy）', async (t) => {
  const mounted = mount({ writePolicy: 'auto' })
  t.after(() => teardown(mounted))
  const { mock, approval } = mounted
  const service = mock.services.get('memory')
  const invocation = { agent: makeAgent(makeSession({ id: 's-cmdw' })), signal: new AbortController().signal }
  const added = await handleMemoryCommand(mock.ctx, service, {
    ...invocation,
    rawInput: 'add --track=agent --scope=workspace 手动添加的约定',
  })
  assert.equal(added.kind, 'success')
  assert.equal(service.query({ track: 'agent', scope: 'workspace' }).total, 1)
  const audit = service.store.auditList()
  assert.equal(audit[0].action, 'add')
  assert.equal(audit[0].source, 'command')
  assert.equal(audit[0].outcome, 'allowed-once (via write gate)', '命令路径审计标注 gate 来源，不张冠李戴为策略标签')
  const removed = await handleMemoryCommand(mock.ctx, service, {
    ...invocation,
    rawInput: 'remove --track=agent --scope=workspace 手动添加',
  })
  assert.equal(removed.kind, 'success')
  assert.equal(service.query({ track: 'agent', scope: 'workspace' }).total, 0)
  // 无 agent 的命令写失败封闭
  const noAgent = await handleMemoryCommand(mock.ctx, service, { rawInput: 'add x', signal: new AbortController().signal })
  assert.equal(noAgent.kind, 'error')
  assert.ok(noAgent.text.includes('WRITE_REQUIRES_AGENT'))
  assert.equal(approval.asked.length, 0, '命令路径不产生 turn 内审批对（turn 外），审计走审计表')
})

test('审计：turn 外 gate 被拒写落 denied 审计行（无审批审计对的拒绝证据链）', async (t) => {
  const mounted = mount({ writePolicy: 'off' })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const invocation = { agent: makeAgent(makeSession({ id: 's-gate-deny' })), signal: new AbortController().signal }
  const denied = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'add 被拒的写' })
  assert.equal(denied.kind, 'error')
  assert.ok(denied.text.includes('WRITE_DENIED'))
  const audit = service.store.auditList()
  assert.equal(audit.length, 1, 'gate 被拒也落审计（零条目落盘）')
  assert.equal(audit[0].action, 'add-denied')
  assert.equal(audit[0].outcome, 'rejected (via write gate)')
  assert.equal(audit[0].text, '被拒的写')
})

test('F10：ask 策略下命令写无 answerer 时失败封闭；会话 never 策略拒绝且不派发', async (t) => {
  const askMounted = mount({ writePolicy: 'ask' })
  t.after(() => teardown(askMounted))
  const service = askMounted.mock.services.get('memory')
  const invocation = { agent: makeAgent(makeSession()), signal: new AbortController().signal }
  const denied = await handleMemoryCommand(askMounted.mock.ctx, service, { ...invocation, rawInput: 'add 无审批人' })
  assert.equal(denied.kind, 'error')
  assert.ok(denied.text.includes('WRITE_DENIED'))
  assert.equal(service.query({}).total, 0)

  const neverMounted = mount({
    writePolicy: 'ask',
    approval: {
      config: { policy: 'ask' },
      overrideOf() { return 'never' },
      async request() { throw new Error('never 策略下审批服务不应被派发') },
    },
  })
  t.after(() => teardown(neverMounted))
  const neverDenied = await handleMemoryCommand(neverMounted.mock.ctx, neverMounted.mock.services.get('memory'), {
    ...invocation,
    rawInput: 'add 永不通过',
  })
  assert.equal(neverDenied.kind, 'error')
  assert.ok(neverDenied.text.includes('WRITE_DENIED'))
  assert.equal(neverMounted.mock.services.get('memory').query({}).total, 0)
})

test('F11：memory_recall 合并记忆与近期会话历史（两段式）', async (t) => {
  // rc.6 sessionQuery 形状：SessionRecord = {header:{id}}；filterEvents 返回元数据记录；readSession 返回整段日志。
  const fakeSessionQuery = {
    async filterSessions() {
      return [{ header: { id: 's-old-1' } }, { header: { id: 's-old-2' } }]
    },
    async filterEvents(sessionId) {
      if (sessionId === 's-old-1') {
        return [
          { seq: 0, type: 'user/message', time: 1, surface: 'current' },
          { seq: 1, type: 'assistant/message', time: 2, surface: 'current' },
        ]
      }
      return []
    },
    async readSession(sessionId) {
      return {
        session: { id: sessionId },
        events: [
          { seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: '历史片段甲：曾讨论过验证饮料' }] } },
          { seq: 1, type: 'assistant/message', data: { content: [{ type: 'text', text: '历史片段乙' }] } },
        ],
      }
    },
  }
  const mounted = mount({ sessionQuery: fakeSessionQuery })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  await service.add(
    { track: 'user', scope: 'user-global', text: '验证饮料是 lapsang' },
    { agent: makeAgent(makeSession()) },
  )
  const tool = mock.tools.find((t) => t.name === 'memory_recall')
  assert.ok(tool, 'memory_recall 工具已注册')
  const result = await tool.execute({ query: '饮料' }, makeExec({ agent: makeAgent(makeSession()) }))
  assert.equal(result.ok, true)
  assert.equal(result.memory.entries.length, 1)
  assert.equal(result.memory.total, 1)
  assert.equal(result.history.available, true)
  assert.equal(result.history.sessions.length, 1)
  assert.equal(result.history.sessions[0].sessionId, 's-old-1')
  assert.equal(result.history.sessions[0].matches, 2)
  assert.ok(result.history.sessions[0].snippets[0].includes('历史片段甲'))
  const rendered = renderMemoryRecallResult({}, result)
  assert.deepEqual(rendered, renderMemoryRecallResult({}, structuredClone(result)))
  assert.ok(rendered[0].text.includes('memory: 1 match'))
  assert.ok(rendered[0].text.includes('s-old-1'))
})

test('F11：sessionQuery 缺失时 memory_recall 降级为纯记忆结果（不报错）', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const tool = mock.tools.find((t) => t.name === 'memory_recall')
  const result = await tool.execute({ query: '任何词' }, makeExec())
  assert.equal(result.ok, true)
  assert.equal(result.history.available, false)
  assert.deepEqual(result.history.sessions, [])
})

test('F10：/memory export 只读 JSON 导出全部条目 + 预算（备份/迁移用）', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  await service.add(
    { track: 'agent', scope: 'workspace', text: '导出条目甲' },
    { agent: makeAgent(makeSession({ id: 's-exp' })) },
  )
  const invocation = { agent: makeAgent(makeSession()), signal: new AbortController().signal }
  const exported = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'export' })
  assert.equal(exported.kind, 'success')
  const payload = JSON.parse(exported.text)
  assert.equal(payload.plugin, 'dsh-memento')
  assert.equal(payload.schema, 'memory-export-v1')
  assert.equal(payload.entries.length, 1)
  assert.equal(payload.entries[0].text, '导出条目甲')
  assert.equal(payload.entries[0].track, 'agent')
  assert.equal(payload.entries[0].source, 'dsh-memento')
  assert.ok(Array.isArray(payload.budgets))
  assert.equal(payload.budgets.length, 4)
  // export 是只读路径：不产生任何审计行
  const audit = service.store.auditList()
  assert.equal(audit.length, 1, '仅写入本身有审计；export 不落审计')
  assert.equal(audit[0].action, 'add')
  // 带多余参数时报用法
  const usage = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'export extra' })
  assert.equal(usage.kind, 'error')
})

test('F10：/memory import——export 回程（文件路径与内联 JSON；seed 单审批）', async (t) => {
  const mounted = mount({ writePolicy: 'auto' })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const session = makeSession({ id: 's-imp', cwd: 'C:\\work\\imp' })
  await service.add(
    { track: 'agent', scope: 'workspace', text: '导出条目甲' },
    { agent: makeAgent(session) },
  )
  const exported = await handleMemoryCommand(mock.ctx, service, {
    agent: makeAgent(session), signal: new AbortController().signal, rawInput: 'export',
  })
  const document = exported.text

  // 文件路径导入到独立库（备份恢复/迁移场景）
  const target = mount({ writePolicy: 'auto' })
  t.after(() => teardown(target))
  const targetService = target.mock.services.get('memory')
  const file = path.join(target.dir, 'memory-export.json')
  writeFileSync(file, document, 'utf8')
  const viaFile = await handleMemoryCommand(target.mock.ctx, targetService, {
    agent: makeAgent(makeSession({ id: 's-imp2', cwd: 'C:\\work\\imp' })),
    signal: new AbortController().signal,
    rawInput: `import ${file}`,
  })
  assert.equal(viaFile.kind, 'success')
  assert.ok(viaFile.text.includes('已导入 1 条'))
  const imported = targetService.query({}).entries[0]
  assert.equal(imported.text, '导出条目甲')
  assert.equal(imported.track, 'agent')
  assert.equal(imported.scope, 'workspace')
  assert.equal(imported.source, 'dsh-memento', 'source 随导出保留')
  assert.ok(imported.id !== JSON.parse(document).entries[0].id, '导入条目获得新 id（审计归属导入会话）')

  // 内联 JSON 导入（以 { 开头）
  const inline = await handleMemoryCommand(target.mock.ctx, targetService, {
    agent: makeAgent(makeSession({ id: 's-imp3' })),
    signal: new AbortController().signal,
    rawInput: 'import {"plugin":"dsh-memento","schema":"memory-export-v1","entries":[{"track":"user","scope":"user-global","text":"内联偏好"}]}',
  })
  assert.equal(inline.kind, 'success')
  assert.equal(targetService.query({ track: 'user', scope: 'user-global' }).total, 1)
})

test('F10：/memory import 校验——坏 JSON/坏 schema/超上限/坏条目响亮失败，零落盘', async (t) => {
  const mounted = mount({ writePolicy: 'auto' })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const invocation = { agent: makeAgent(makeSession()), signal: new AbortController().signal }

  const noArg = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'import' })
  assert.equal(noArg.kind, 'error')
  assert.ok(noArg.text.includes('import 从导出文档恢复条目'))
  const badJson = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'import {oops' })
  assert.equal(badJson.kind, 'error')
  assert.ok(badJson.text.includes('内联 JSON 无法解析'))
  const badSchema = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'import {"plugin":"other","schema":"memory-export-v1","entries":[]}' })
  assert.equal(badSchema.kind, 'error')
  assert.ok(badSchema.text.includes('不是 dsh-memento 导出文档'))
  const unknownSchema = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'import {"plugin":"dsh-memento","schema":"memory-export-v2","entries":[]}' })
  assert.equal(unknownSchema.kind, 'error')
  assert.ok(unknownSchema.text.includes('不是 dsh-memento 导出文档'), '未来 schema 版本响亮拒绝')
  const noEntries = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'import {"plugin":"dsh-memento","schema":"memory-export-v1","entries":[]}' })
  assert.equal(noEntries.kind, 'error')
  assert.ok(noEntries.text.includes('没有任何条目'))
  const tooMany = await handleMemoryCommand(mock.ctx, service, {
    ...invocation,
    rawInput: `import {"plugin":"dsh-memento","schema":"memory-export-v1","entries":[${Array.from({ length: 1001 }, (_, i) => `{"track":"user","scope":"user-global","text":"e${i}"}`).join(',')}]}`,
  })
  assert.equal(tooMany.kind, 'error')
  assert.ok(tooMany.text.includes('超过 1000 条'))
  const badEntry = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'import {"plugin":"dsh-memento","schema":"memory-export-v1","entries":[{"track":"user"}]}' })
  assert.equal(badEntry.kind, 'error')
  assert.ok(badEntry.text.includes('需要字符串 track、scope'))
  const missingFile = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'import /no/such/file.json' })
  assert.equal(missingFile.kind, 'error')
  assert.ok(missingFile.text.includes('无法读取'))
  assert.equal(service.query({}).total, 0, '所有失败路径零落盘')
})

test('F10：proposals approve 写入成功后提案被并发裁决 → 仍报成功（不掩盖成功写）', async (t) => {
  const mounted = mount({ writePolicy: 'auto' })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const session = makeSession({ id: 's-prop' })
  const proposal = service.store.proposalUpsert({
    kind: 'compaction-summary', track: 'agent', scope: 'workspace',
    workspaceKey: '', agentKey: '', text: '提案内容', source: 'compaction', sessionId: session.id,
  })
  assert.ok(proposal, '提案已落库')
  const original = service.store.proposalDecide
  service.store.proposalDecide = () => { throw new ProposalNotFoundError(proposal.id, 'already approved') }
  const invocation = { agent: makeAgent(session), signal: new AbortController().signal }
  const result = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: `proposals approve ${proposal.id}` })
  service.store.proposalDecide = original
  assert.equal(result.kind, 'success', '写已成功：提案被并发裁决不算命令失败')
  assert.equal(service.query({ track: 'agent', scope: 'workspace', text: '提案内容' }).total, 1, '条目已写入')
})

test('F10 语言面：language=en 命令输出英文（默认），zh 输出中文；recall 渲染随语言', async (t) => {
  const en = mount({ language: 'en' })
  t.after(() => teardown(en))
  const enService = en.mock.services.get('memory')
  await enService.add(
    { track: 'agent', scope: 'workspace', text: '项目约定：测试先于实现' },
    { agent: makeAgent(makeSession({ id: 's-en' })) },
  )
  const invocation = { agent: makeAgent(makeSession()), signal: new AbortController().signal }
  const list = await handleMemoryCommand(en.mock.ctx, enService, { ...invocation, rawInput: 'list' })
  assert.ok(list.text.includes('Memory entries (1):'), 'en 命令输出')
  const query = await handleMemoryCommand(en.mock.ctx, enService, { ...invocation, rawInput: 'query 测试' })
  assert.ok(query.text.includes('Matches (1):'))
  const zh = mount({ language: 'zh' })
  t.after(() => teardown(zh))
  const zhService = zh.mock.services.get('memory')
  await zhService.add(
    { track: 'agent', scope: 'workspace', text: '项目约定：测试先于实现' },
    { agent: makeAgent(makeSession({ id: 's-zh' })) },
  )
  const zhList = await handleMemoryCommand(zh.mock.ctx, zhService, { ...invocation, rawInput: 'list' })
  assert.ok(zhList.text.includes('记忆条目（1 条）：'), 'zh 命令输出')
  // memory_recall 工具描述与渲染随语言
  const enRecall = en.mock.tools.find((t) => t.name === 'memory_recall')
  const zhRecall = zh.mock.tools.find((t) => t.name === 'memory_recall')
  assert.ok(enRecall.description.includes('Two-part recall over memory and session history'))
  assert.ok(zhRecall.description.includes('两段式召回'))
  assert.ok(enRecall.parameters.properties.query.description.includes('Case-insensitive search terms'))
  assert.ok(zhRecall.parameters.properties.query.description.includes('大小写不敏感检索词'))
  const value = {
    ok: true,
    memory: { entries: [{ id: 'x', track: 'user', scope: 'workspace', text: '条目' }], total: 1, truncated: false },
    history: { available: false, sessions: [] },
  }
  const enRendered = renderMemoryRecallResult({}, value, 'en')
  const zhRendered = renderMemoryRecallResult({}, value, 'zh')
  assert.ok(enRendered[0].text.includes('memory: 1 match'))
  assert.ok(enRendered[0].text.includes('session-query unavailable in this profile'))
  assert.ok(zhRendered[0].text.includes('memory：1 条命中'))
  assert.ok(zhRendered[0].text.includes('未提供 session-query 服务'))
  // 未知语言回退 en
  assert.deepEqual(renderMemoryRecallResult({}, value, 'fr'), enRendered)
  // 命令注册的 description/hint 也随语言
  assert.ok(en.commands[0].description.includes('View/manage dsh-memento memory'))
  assert.ok(zh.commands[0].description.includes('查看/管理 dsh-memento 记忆'))
  assert.ok(zh.commands[0].input.hint.includes('export'))
})

test('F9：面板路由只读——entries（含预算）与 audit（上限钳制）', async (t) => {
  const routes = []
  const mounted = mount({ webServer: { register(route) { routes.push(route); return () => {} } } })
  t.after(() => teardown(mounted))
  const service = mounted.mock.services.get('memory')
  await service.add(
    { track: 'user', scope: 'user-global', text: '面板可见条目' },
    { agent: makeAgent(makeSession()) },
  )
  assert.equal(routes.length, 3)
  assert.deepEqual(routes.map((route) => route.path).sort(), ['/api/memento/audit', '/api/memento/entries', '/api/memento/proposals'])

  const entriesRoute = routes.find((route) => route.path === '/api/memento/entries')
  let captured = ''
  await entriesRoute.handler(
    { url: '/api/memento/entries?text=面板', method: 'GET' },
    { writeHead() {}, end(body) { captured = body } },
  )
  const entriesData = JSON.parse(captured)
  assert.equal(entriesData.total, 1)
  assert.ok(Array.isArray(entriesData.budgets))
  assert.equal(entriesData.budgets.length, 4)
  assert.equal(entriesData.language, 'zh', '面板路由携带 language 供客户端选文案')

  const auditRoute = routes.find((route) => route.path === '/api/memento/audit')
  captured = ''
  await auditRoute.handler(
    { url: '/api/memento/audit?limit=500', method: 'GET' },
    { writeHead() {}, end(body) { captured = body } },
  )
  const auditData = JSON.parse(captured)
  assert.ok(Array.isArray(auditData.rows))
  assert.ok(auditData.rows.length <= 20, 'limit 钳制到 20')
})

test('F9：面板路由只允许 owner peer；无 peer 的旧宿主/测试保持兼容', async (t) => {
  const routes = []
  const mounted = mount({ webServer: { register(route) { routes.push(route); return () => {} } } })
  t.after(() => teardown(mounted))
  const peer = { principal: { kind: 'guest' } }
  for (const route of routes) {
    let status = 0
    let captured = ''
    await route.handler(
      { url: route.path, method: 'GET' },
      { writeHead(code) { status = code }, end(body) { captured = body } },
      peer,
    )
    assert.equal(status, 403, `${route.path} 非 owner 必须 403`)
    assert.equal(JSON.parse(captured).error, 'forbidden')
  }
  const entriesRoute = routes.find((route) => route.path === '/api/memento/entries')
  let ownerStatus = 0
  await entriesRoute.handler(
    { url: '/api/memento/entries', method: 'GET' },
    { writeHead(code) { ownerStatus = code }, end() {} },
    { principal: { kind: 'owner' } },
  )
  assert.equal(ownerStatus, 200, 'owner peer 放行')
})

test('F9：面板 entries 只读浏览不污染 recall_count；工具 query 仍会累计召回', async (t) => {
  const routes = []
  const mounted = mount({ webServer: { register(route) { routes.push(route); return () => {} } } })
  t.after(() => teardown(mounted))
  const service = mounted.mock.services.get('memory')
  await service.add(
    { track: 'user', scope: 'user-global', text: '只读浏览不应增加召回次数' },
    { agent: makeAgent(makeSession()) },
  )
  const entriesRoute = routes.find((route) => route.path === '/api/memento/entries')
  await entriesRoute.handler(
    { url: '/api/memento/entries?text=只读浏览', method: 'GET' },
    { writeHead() {}, end() {} },
  )
  assert.equal(service.store.listEntries()[0].recallCount, 0, '面板浏览不得 bump')

  const tool = mounted.mock.tools.find((candidate) => candidate.name === 'memory')
  const result = await tool.execute(
    { action: 'query', track: 'user', scope: 'user-global', text: '只读浏览' },
    makeExec({ agent: makeAgent(makeSession()) }),
  )
  assert.equal(result.ok, true)
  assert.equal(service.store.listEntries()[0].recallCount, 1, '模型 query 仍累计召回')
})

test('F9：面板 entries 路由解析 limit——显式大页返回全部，缺省/非法值回退默认并报 truncated', async (t) => {
  const routes = []
  const mounted = mount({ webServer: { register(route) { routes.push(route); return () => {} } } })
  t.after(() => teardown(mounted))
  const service = mounted.mock.services.get('memory')
  const agent = makeAgent(makeSession())
  for (let i = 0; i < 25; i += 1) {
    await service.add({ track: 'agent', scope: 'workspace', text: `批量条目 ${i}` }, { agent })
  }
  const entriesRoute = routes.find((route) => route.path === '/api/memento/entries')

  const fetchPage = async (query) => {
    let captured = ''
    await entriesRoute.handler({ url: `/api/memento/entries${query}`, method: 'GET' }, { writeHead() {}, end(body) { captured = body } })
    return JSON.parse(captured)
  }

  const full = await fetchPage('?limit=200')
  assert.equal(full.total, 25)
  assert.equal(full.entries.length, 25)
  assert.equal(full.truncated, false)

  const defaulted = await fetchPage('')
  assert.equal(defaulted.total, 25)
  assert.equal(defaulted.entries.length, 20, '缺省 limit 回退 maxEntriesPerQuery=20')
  assert.equal(defaulted.truncated, true)

  const invalid = await fetchPage('?limit=abc')
  assert.equal(invalid.entries.length, 20, '非法 limit 同样回退默认')
  assert.equal(invalid.truncated, true)

  const oversized = await fetchPage('?limit=500')
  assert.equal(oversized.entries.length, 25, '超大 limit 钳制到 200 后仍足以覆盖 25 条')
})

test('F10：list/query 超过 commandListLimit 时标注截断且行数受控；audit 上限可配置', async (t) => {
  const mounted = mount({ commandListLimit: 5, commandAuditLimit: 3 })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const agent = makeAgent(makeSession())
  for (let i = 0; i < 7; i += 1) {
    await service.add({ track: 'agent', scope: 'workspace', text: `条目编号 ${i}` }, { agent })
  }
  const invocation = { rawInput: '', agent: makeAgent(makeSession()), signal: new AbortController().signal }

  const list = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'list' })
  assert.equal(list.kind, 'success')
  assert.ok(list.text.includes('共 7 条，显示前 5 条'), 'list 标注截断')
  const listLines = list.text.split('\n').filter((line) => line.startsWith('- '))
  assert.equal(listLines.length, 5)

  const query = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'query 条目' })
  assert.ok(query.text.includes('共 7 条，显示前 5 条'), 'query 标注截断')
  assert.equal(query.text.split('\n').filter((line) => line.startsWith('- ')).length, 5)

  const audit = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'audit' })
  assert.ok(audit.text.includes('最近审计（3 条）'), 'audit 上限取 commandAuditLimit')
})

test('F11：recall 默认值可配置——historyLimitDefault 控制未传参时的会话扫描数', async (t) => {
  const fakeSessionQuery = {
    async filterSessions() {
      return [{ header: { id: 's-1' } }, { header: { id: 's-2' } }, { header: { id: 's-3' } }]
    },
    async filterEvents() { return [{ seq: 0 }] },
    async readSession(sessionId) {
      return { session: { id: sessionId }, events: [{ seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: 'x' }] } }] }
    },
  }
  const mounted = mount({ sessionQuery: fakeSessionQuery, recall: { historyLimitDefault: 2, snippetCap: 5, snippetChars: 300 } })
  t.after(() => teardown(mounted))
  const tool = mounted.mock.tools.find((t) => t.name === 'memory_recall')
  const result = await tool.execute({ query: 'x' }, makeExec({ agent: makeAgent(makeSession()) }))
  assert.equal(result.history.available, true)
  assert.equal(result.history.sessions.length, 2, '默认 historyLimitDefault=2 生效')
})

test('F10：命令 consolidate 走 turn 外审批门并单事务整合', async (t) => {
  const mounted = mount({ writePolicy: 'auto' })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const agent = makeAgent(makeSession())
  await service.add({ track: 'agent', scope: 'workspace', text: '约定一' }, { agent })
  await service.add({ track: 'agent', scope: 'workspace', text: '约定二' }, { agent })
  const invocation = { agent: makeAgent(makeSession()), signal: new AbortController().signal }
  const done = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'consolidate --track=agent --scope=workspace 约定一 约定二 => 约定一二（整合）' })
  assert.equal(done.kind, 'success')
  assert.ok(done.text.includes('删除 2 条'))
  assert.equal(service.query({ track: 'agent', scope: 'workspace' }).total, 1)
  assert.equal(service.query({ track: 'agent', scope: 'workspace' }).entries[0].text, '约定一二（整合）')
  const audit = service.store.auditList()
  assert.equal(audit[0].action, 'consolidate-add')
  assert.equal(audit[0].outcome, 'allowed-once (via write gate)', '命令路径 audit 标注 gate 来源')
  const malformed = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'consolidate 无分隔符' })
  assert.equal(malformed.kind, 'error')
})

test('F11：recall 下推——filterSessions 收到 cwd + created-at 窗口过滤与信号', async (t) => {
  const calls = []
  const fakeSessionQuery = {
    async filterSessions(filters, signal) {
      calls.push({ filters, hasSignal: signal !== undefined })
      return []
    },
    async filterEvents() { return [] },
    async readSession() { throw new Error('无候选时不应读取') },
  }
  const mounted = mount({ sessionQuery: fakeSessionQuery })
  t.after(() => teardown(mounted))
  const tool = mounted.mock.tools.find((t) => t.name === 'memory_recall')
  await tool.execute({ query: 'x' }, makeExec({ agent: makeAgent(makeSession({ cwd: 'C:\\work\\proj' })) }))
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].filters[0], { kind: 'cwd', values: ['C:\\work\\proj'] })
  assert.equal(calls[0].filters[1].kind, 'created-at', '时间窗下界')
  assert.ok(calls[0].filters[1].from <= Date.now())
  assert.equal(calls[0].hasSignal, true, 'signal 透传')
})

test('F11：historyScope=global 时不下推 cwd；historyAgents=current 过滤其它 preset；readEvent 取有界片段', async (t) => {
  const calls = []
  const readEventCalls = []
  const fakeSessionQuery = {
    async filterSessions(filters) {
      calls.push(filters)
      return [
        { header: { id: 's-coding', agentPreset: 'coding' } },
        { header: { id: 's-chat', agentPreset: 'chat' } },
      ]
    },
    async filterEvents(sessionId) { return sessionId === 's-coding' || sessionId === 's-chat' ? [{ seq: 1 }] : [] },
    async readEvent(request) {
      readEventCalls.push(request)
      return { target: { seq: request.seq, type: 'user/message', data: { content: [{ type: 'text', text: '全局历史片段' }] } } }
    },
    async readSession() { throw new Error('readEvent 可用时不应整段读取') },
  }
  const mounted = mount({
    sessionQuery: fakeSessionQuery,
    recall: { historyLimitDefault: 8, snippetCap: 5, snippetChars: 300, windowDays: 30, historyScope: 'global', historyAgents: 'current' },
  })
  t.after(() => teardown(mounted))
  const tool = mounted.mock.tools.find((t) => t.name === 'memory_recall')
  const result = await tool.execute(
    { query: '全局历史片段' },
    makeExec({ agent: makeAgent(makeSession({ id: 's-now', cwd: '/workspace/A', agentPreset: 'coding' })) }),
  )
  assert.equal(result.history.available, true)
  assert.equal(result.history.sessions.length, 1)
  assert.equal(result.history.sessions[0].sessionId, 's-coding', 'current agent 过滤掉 chat')
  assert.equal(calls[0].some((filter) => filter.kind === 'cwd'), false, 'global 模式不加 cwd 过滤')
  assert.equal(readEventCalls.length, 1, '片段按 seq 做有界读取')
  assert.deepEqual(result.history.sessions[0].snippets, ['全局历史片段'])
})

test('S3：enabled:false 时 V2 观察面一并消失', (t) => {
  const mounted = mount({ enabled: false })
  t.after(() => teardown(mounted))
  const { mock, commands } = mounted
  assert.equal(commands.length, 0, '命令未注册')
  assert.equal(mock.tools.some((tool) => tool.name === 'memory_recall'), false)
  assert.equal(mock.tools.some((tool) => tool.name === 'memory'), false)
  assert.equal(mock.services.get('memory'), undefined)
})

test('F10：/memory curate 输出只读整理计划（不落库）', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const agent = makeAgent(makeSession({ id: 's-curate' }))
  await service.add({ track: 'agent', scope: 'workspace', text: '重复的记忆条目' }, { agent })
  await service.add({ track: 'agent', scope: 'workspace', text: '重复的记忆条目' }, { agent })
  const before = service.store.listEntries().length
  const invocation = { agent, signal: new AbortController().signal }
  const result = await handleMemoryCommand(mock.ctx, service, { ...invocation, rawInput: 'curate' })
  assert.equal(result.kind, 'success')
  assert.ok(result.text.includes('记忆整理计划'))
  assert.ok(result.text.includes('需人工'), 'exact duplicate should be flagged manual')
  assert.equal(service.store.listEntries().length, before, 'curate must not mutate the store')
})
