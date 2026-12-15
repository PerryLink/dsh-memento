// test/retrieval.test.mjs — retrieval Provider seam 单测 + memory_recall 语义召回
// 集成测试：substring 内置检索器、vector 检索器（伪嵌入余弦召回）、注册表、
// 探测降级、以及 Config.retrieval.vector 开关接线的端到端路径。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  rankOrder,
  SubstringRetriever,
  VectorRetriever,
  RetrievalProviderRegistry,
  detectVectorBackend,
} from '../lib/retrieval.mjs'
import { EmbeddingProviderRegistry, FakeEmbeddingProvider } from '../lib/embedding.mjs'
import { InvalidInputError, RetrievalNotFoundError } from '../lib/errors.mjs'
import { apply, DEFAULT_BUDGETS } from '../index.mjs'
import { createMockCtx, makeSession, makeAgent, makeExec } from './helpers/mock-ctx.mjs'

function entry(id, text, recallCount = 0, updatedAt = 0) {
  return { id, text, recallCount, updatedAt }
}

test('rankOrder：召回频次降序 → 更新时间降序 → id 升序', () => {
  const ordered = [entry('a', '', 0, 0), entry('b', '', 5, 0), entry('c', '', 5, 9), entry('d', '', 5, 9)]
  assert.deepEqual(ordered.sort(rankOrder).map((e) => e.id), ['c', 'd', 'b', 'a'])
})

test('SubstringRetriever：大小写不敏感子串过滤 + 召回频次排序（不截断）', () => {
  const retriever = new SubstringRetriever()
  assert.equal(retriever.id, 'substring')
  assert.equal(retriever.kind, 'substring')
  const entries = [
    entry('a', '用户偏好：回复用中文', 0, 1),
    entry('b', '用户偏好：代码注释用英文', 9, 0),
    entry('c', '项目约定：测试先于实现', 0, 0),
  ]
  const hits = retriever.retrieve('用户偏好', entries)
  assert.deepEqual(hits.map((e) => e.id), ['b', 'a'])
  assert.deepEqual(retriever.retrieve('不存在', entries), [])
  assert.deepEqual(retriever.retrieve('用户偏好', entries).length, 2)
})

test('SubstringRetriever：多词查询=全部词项(顺序无关)+词频打分排序', () => {
  const retriever = new SubstringRetriever()
  const entries = [
    entry('a', 'dark mode enabled'),
    entry('b', 'mode dark reversed'),
    entry('c', 'light theme'),
    entry('d', 'dark dark mode repeated'),
  ]
  const hits = retriever.retrieve('dark mode', entries)
  assert.deepEqual(hits.map((e) => e.id).sort(), ['a', 'b', 'd'], '两词都出现即命中（b 为倒序也命中，证明顺序无关）')
  assert.equal(hits[0].id, 'd', '词频最高排前')
  assert.deepEqual(retriever.retrieve('dark light', entries), [], '缺词项不命中')
  assert.deepEqual(retriever.retrieve('light', entries).map((e) => e.id), ['c'], '单词=子串')
})

test('VectorRetriever：按余弦相似度召回（伪嵌入 token 重叠）', async () => {
  const embedding = new FakeEmbeddingProvider()
  const retriever = new VectorRetriever({ embedding })
  assert.equal(retriever.id, 'vector')
  assert.equal(retriever.kind, 'vector')
  const entries = [
    entry('q', 'quantum gravity is hard'),
    entry('l', 'favorite drink is lapsang souchong'),
  ]
  const ranked = await retriever.retrieve('tea lapsang', entries)
  assert.deepEqual(ranked.map((e) => e.id), ['l'])
  assert.deepEqual(await retriever.retrieve('zebra', entries), [], 'zero-similarity entries are not hits')
})

test('VectorRetriever：空候选直接返回空；缺 embedding 响亮失败', async () => {
  const embedding = new FakeEmbeddingProvider()
  assert.deepEqual(await new VectorRetriever({ embedding }).retrieve('x', []), [])
  assert.throws(() => new VectorRetriever({}), (error) => error instanceof InvalidInputError)
  assert.throws(() => new VectorRetriever({ embedding: null }), (error) => error instanceof InvalidInputError)
})

test('VectorRetriever：异步 embedding provider + 条目向量缓存（query 每次嵌入，条目按 id/version/text 复用）', async () => {
  const batches = []
  const base = new FakeEmbeddingProvider()
  const embedding = {
    id: 'async-test',
    name: 'Async test',
    description: 'async wrapper around fake embedding',
    dimensions: base.dimensions,
    async embed(texts) {
      batches.push(texts.slice())
      return base.embed(texts)
    },
  }
  const retriever = new VectorRetriever({ embedding })
  const entries = [{ id: 'a', text: 'favorite drink is lapsang souchong', version: 1 }]
  await retriever.retrieve('lapsang', entries)
  await retriever.retrieve('lapsang', entries)
  assert.deepEqual(batches[0], ['lapsang', 'favorite drink is lapsang souchong'])
  assert.deepEqual(batches[1], ['lapsang'], '条目向量命中缓存，只嵌入 query')
  await retriever.retrieve('lapsang', [{ id: 'a', text: 'favorite drink is lapsang souchong', version: 2 }])
  assert.equal(batches[2].length, 2, 'version 变化使缓存失效')
  await retriever.retrieve('lapsang', [{ id: 'a', text: 'changed text', version: 2 }])
  assert.equal(batches[3].length, 2, 'text 变化使缓存失效')
})

test('EmbeddingProviderRegistry：subscribe 观察注册/注销（观察者异常隔离）', () => {
  const registry = new EmbeddingProviderRegistry()
  const events = []
  const unsubscribe = registry.subscribe((event) => {
    events.push(`${event.type}:${event.provider.id}`)
    throw new Error('observer must not break registration')
  })
  const provider = new FakeEmbeddingProvider({ id: 'observed' })
  const dispose = registry.register(provider)
  dispose()
  unsubscribe()
  registry.register(new FakeEmbeddingProvider({ id: 'after-unsubscribe' }))
  assert.deepEqual(events, ['register:observed', 'unregister:observed'])
  assert.equal(registry.get('observed'), undefined)
  assert.ok(registry.get('after-unsubscribe'))
})

test('detectVectorBackend：无 embedding 不可用（降级），有 embedding 可用', () => {
  assert.deepEqual(detectVectorBackend(), { available: false, sqliteVec: false, reason: 'no embedding provider available' })
  assert.deepEqual(detectVectorBackend({ embedding: new FakeEmbeddingProvider() }), { available: true, sqliteVec: false })
})

test('RetrievalProviderRegistry：register 可逆 / list 排序 / get / resolve / 冲突', () => {
  const registry = new RetrievalProviderRegistry()
  const substring = new SubstringRetriever()
  const disposer = registry.register(substring)
  assert.deepEqual(registry.list().map((p) => p.id), ['substring'])
  assert.equal(registry.get('substring'), substring)
  assert.equal(registry.resolve('substring'), substring)
  assert.throws(() => registry.register(new SubstringRetriever()), (error) => error instanceof InvalidInputError)
  assert.throws(() => registry.resolve('nope'), (error) => error instanceof RetrievalNotFoundError)
  disposer()
  assert.equal(registry.get('substring'), undefined)
})

test('RetrievalProviderRegistry：非法契约响亮失败', () => {
  const registry = new RetrievalProviderRegistry()
  assert.throws(() => registry.register(null), (error) => error instanceof InvalidInputError)
  assert.throws(() => registry.register({ id: 'Bad_Id', name: 'x', description: 'x', kind: 'vector', retrieve: () => [] }), (error) => error instanceof InvalidInputError)
  assert.throws(() => registry.register({ id: 'ok', name: '', description: 'x', kind: 'vector', retrieve: () => [] }), (error) => error instanceof InvalidInputError)
  assert.throws(() => registry.register({ id: 'ok', name: 'x', description: '', kind: 'vector', retrieve: () => [] }), (error) => error instanceof InvalidInputError)
  assert.throws(() => registry.register({ id: 'ok', name: 'x', description: 'x', kind: 'fuzzy', retrieve: () => [] }), (error) => error instanceof InvalidInputError)
  assert.throws(() => registry.register({ id: 'ok', name: 'x', description: 'x', kind: 'vector' }), (error) => error instanceof InvalidInputError)
})

/** 集成挂载：临时库 + 自动放行审批 + 可选 retrieval 配置。 */
function mount(opts = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-memento-retrieval-'))
  const dbPath = path.join(dir, 'memory.db')
  const mock = createMockCtx()
  mock.ctx.approval = { request: async () => 'allowed-once', overrideOf: () => undefined, config: { policy: 'auto' } }
  mock.ctx.provide('commands', { register() { return () => {} } })
  apply(mock.ctx, {
    enabled: true,
    dbPath,
    budgets: DEFAULT_BUDGETS,
    writePolicy: 'auto',
    language: 'en',
    recall: { historyLimitDefault: 8, snippetCap: 5, snippetChars: 300, windowDays: 30 },
    retrieval: opts.retrieval ?? { vector: false },
  })
  return { dir, mock }
}

function teardown(mounted) {
  mounted.mock.dispose()
  rmSync(mounted.dir, { recursive: true, force: true })
}

test('retrieval 接线：vector 开关控制 memoryRetrieval/memoryEmbedding 注册面', (t) => {
  const mounted = mount({ retrieval: { vector: true } })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const embeddings = mock.services.get('memoryEmbedding')
  const retrievers = mock.services.get('memoryRetrieval')
  assert.ok(embeddings, 'memoryEmbedding 服务已提供')
  assert.ok(retrievers, 'memoryRetrieval 服务已提供')
  assert.ok(embeddings.get('fake-hash'), '默认伪嵌入 provider 已注册')
  assert.ok(retrievers.get('substring'), '内置 substring 检索器已注册')
  assert.ok(retrievers.get('vector'), 'vector=true 时 vector 检索器已注册')
})

test('retrieval 接线：vector=false（默认）不注册 vector 检索器', (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const retrievers = mounted.mock.services.get('memoryRetrieval')
  assert.equal(retrievers.get('vector'), undefined)
})

test('memory_recall：vector=true 语义召回（无精确子串仍命中 token 重叠条目）', async (t) => {
  const mounted = mount({ retrieval: { vector: true } })
  t.after(() => teardown(mounted))
  const service = mounted.mock.services.get('memory')
  const session = makeSession()
  const write = { agent: makeAgent(session) }
  await service.add({ track: 'user', scope: 'user-global', text: 'favorite drink is lapsang souchong' }, write)
  await service.add({ track: 'user', scope: 'user-global', text: 'quantum gravity is hard' }, write)
  const tool = mounted.mock.tools.find((t) => t.name === 'memory_recall')
  const result = await tool.execute({ query: 'tea lapsang' }, makeExec({ agent: makeAgent(session) }))
  assert.equal(result.ok, true)
  assert.equal(result.memory.total, 1, '语义召回只计 token 重叠条目')
  assert.equal(result.memory.entries[0].text, 'favorite drink is lapsang souchong')
})

test('retrieval.embeddingId：晚到的异步 embedding provider 注册即接管，注销即降级', async (t) => {
  const mounted = mount({ retrieval: { vector: true, embeddingId: 'late-async' } })
  t.after(() => teardown(mounted))
  const { mock } = mounted
  const service = mock.services.get('memory')
  const embeddings = mock.services.get('memoryEmbedding')
  const retrievers = mock.services.get('memoryRetrieval')
  const session = makeSession()
  const write = { agent: makeAgent(session) }
  await service.add({ track: 'user', scope: 'user-global', text: 'favorite drink is lapsang souchong' }, write)
  await service.add({ track: 'user', scope: 'user-global', text: 'quantum gravity is hard' }, write)
  const tool = mock.tools.find((candidate) => candidate.name === 'memory_recall')
  const matching = await tool.execute({ query: 'tea lapsang' }, makeExec({ agent: makeAgent(session) }))
  assert.equal(matching.memory.total, 0, 'provider 未注册时降级 substring')
  assert.ok(service.store.auditList(20).some((row) => row.action === 'retrieval-unavailable'))
  assert.equal(retrievers.get('vector'), undefined)

  const base = new FakeEmbeddingProvider()
  const dispose = embeddings.register({
    id: 'late-async',
    name: 'Late async',
    description: 'async provider registered after memento started',
    dimensions: base.dimensions,
    async embed(texts) { return base.embed(texts) },
  })
  assert.ok(retrievers.get('vector'), 'provider 注册事件驱动 vector 检索器重建')
  const tookOver = await tool.execute({ query: 'tea lapsang' }, makeExec({ agent: makeAgent(session) }))
  assert.equal(tookOver.memory.total, 1, '异步 provider 接管后语义召回生效')

  dispose()
  assert.equal(retrievers.get('vector'), undefined, 'provider 注销后 vector 检索器同步移除')
  const degraded = await tool.execute({ query: 'tea lapsang' }, makeExec({ agent: makeAgent(session) }))
  assert.equal(degraded.memory.total, 0, '注销后优雅降级回 substring')
})

test('memory_recall：默认主路径单词=子串、多词=全部词项（顺序无关）', async (t) => {
  const mounted = mount()
  t.after(() => teardown(mounted))
  const service = mounted.mock.services.get('memory')
  const session = makeSession()
  await service.add({ track: 'user', scope: 'user-global', text: 'favorite drink is lapsang souchong' }, { agent: makeAgent(session) })
  const tool = mounted.mock.tools.find((t) => t.name === 'memory_recall')
  const hit = await tool.execute({ query: 'lapsang' }, makeExec({ agent: makeAgent(session) }))
  assert.equal(hit.memory.total, 1)
  const multi = await tool.execute({ query: 'lapsang drink' }, makeExec({ agent: makeAgent(session) }))
  assert.equal(multi.memory.total, 1, '多词顺序无关命中')
  const miss = await tool.execute({ query: 'tea lapsang' }, makeExec({ agent: makeAgent(session) }))
  assert.equal(miss.memory.total, 0, '缺 tea 词项不命中')
})
