// test/embedding-openai.test.mjs — 可选真实 embedding provider 工厂（OpenAI-compatible/Ollama 响应）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createOpenAICompatibleEmbeddingProvider } from '../lib/embedding-openai.mjs'

test('OpenAI-compatible provider：异步请求、凭据解析、data index 排序与 Ollama 响应', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, init, body })
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          data: body.input.length === 1
            ? [{ index: 0, embedding: [1, 0] }]
            : [
                { index: 1, embedding: [0, 1] },
                { index: 0, embedding: [1, 0] },
              ],
        })
      },
    }
  }
  const provider = createOpenAICompatibleEmbeddingProvider({
    endpoint: 'https://example.test/v1/embeddings',
    model: 'embed-small',
    dimensions: 2,
    apiKeyRef: 'MY_EMBED_KEY',
    resolveApiKey: async (ref) => ref === 'MY_EMBED_KEY' ? 'secret' : undefined,
    fetchImpl,
  })
  assert.equal(provider.id, 'openai-compatible')
  assert.equal(provider.dimensions, 2)
  const vectors = await provider.embed(['first', 'second'])
  assert.deepEqual(vectors, [[1, 0], [0, 1]])
  assert.equal(calls[0].url, 'https://example.test/v1/embeddings')
  assert.equal(calls[0].init.headers.authorization, 'Bearer secret')
  assert.deepEqual(calls[0].body, { model: 'embed-small', input: ['first', 'second'], dimensions: 2 })

  const ollama = createOpenAICompatibleEmbeddingProvider({
    endpoint: 'http://127.0.0.1:11434/api/embed',
    model: 'nomic-embed-text',
    dimensions: 2,
    fetchImpl: async (_url, init) => ({
      ok: true,
      status: 200,
      async text() {
        assert.equal(init.headers.authorization, undefined, '未配置 key 时不发送 Authorization')
        return JSON.stringify({ embeddings: [[1, 0], [0, 1]] })
      },
    }),
  })
  assert.deepEqual(await ollama.embed(['a', 'b']), [[1, 0], [0, 1]])
  assert.deepEqual(await provider.embedOne('first'), [1, 0])
})

test('OpenAI-compatible provider：缺凭据 / HTTP 错误 / 维度不符都响亮失败', async () => {
  const base = {
    endpoint: 'https://example.test/v1/embeddings',
    model: 'embed-small',
    dimensions: 2,
  }
  const missing = createOpenAICompatibleEmbeddingProvider({ ...base, apiKeyRef: 'MISSING_KEY', resolveApiKey: () => undefined, fetchImpl: async () => { throw new Error('must not fetch') } })
  await assert.rejects(missing.embed(['x']), /MISSING_KEY/)

  const httpError = createOpenAICompatibleEmbeddingProvider({
    ...base,
    fetchImpl: async () => ({ ok: false, status: 429, text: async () => 'rate limited' }),
  })
  await assert.rejects(httpError.embed(['x']), /HTTP 429/)

  const badShape = createOpenAICompatibleEmbeddingProvider({
    ...base,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: [{ index: 0, embedding: [1, 2, 3] }] }) }),
  })
  await assert.rejects(badShape.embed(['x']), /expected 2 finite numbers/)
})

test('OpenAI-compatible provider：构造/响应形状/环境凭据/fetch 缺失的边界分支', async () => {
  assert.throws(() => createOpenAICompatibleEmbeddingProvider(null), /options must be an object/)
  assert.throws(() => createOpenAICompatibleEmbeddingProvider({ endpoint: '', model: 'm' }), /endpoint must be a non-empty string/)
  assert.throws(() => createOpenAICompatibleEmbeddingProvider({ endpoint: 'https://x', model: '' }), /model must be a non-empty string/)
  const base = { endpoint: 'https://example.test/v1/embeddings', model: 'm' }
  const provider = createOpenAICompatibleEmbeddingProvider({ ...base, fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }) })
  assert.deepEqual(await provider.embed([]), [])
  await assert.rejects(provider.embed('x'), /requires an array of strings/)
  const invalid = createOpenAICompatibleEmbeddingProvider({ ...base, fetchImpl: async () => ({ ok: true, status: 200, text: async () => 'not json' }) })
  await assert.rejects(invalid.embed(['x']), /not valid JSON/)
  const noShape = createOpenAICompatibleEmbeddingProvider({ ...base, fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }) })
  await assert.rejects(noShape.embed(['x']), /neither data\[\] nor embeddings\[\]/)
  const nonObject = createOpenAICompatibleEmbeddingProvider({ ...base, fetchImpl: async () => ({ ok: true, status: 200, text: async () => 'null' }) })
  await assert.rejects(nonObject.embed(['x']), /must be a JSON object/)
  const tooMany = createOpenAICompatibleEmbeddingProvider({
    ...base, dimensions: 2,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }, { index: 1, embedding: [0, 1] }] }) }),
  })
  await assert.rejects(tooMany.embed(['only-one']), /returned 2 vectors for 1 inputs/)
  const envKey = 'DSH_MEMENTO_TEST_EMBED_KEY'
  const previous = process.env[envKey]
  process.env[envKey] = 'env-secret'
  try {
    const envProvider = createOpenAICompatibleEmbeddingProvider({
      ...base, dimensions: 2, apiKeyRef: envKey,
      fetchImpl: async (_url, init) => {
        assert.equal(init.headers.authorization, 'Bearer env-secret')
        return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }) }
      },
    })
    assert.deepEqual(await envProvider.embed(['x']), [[1, 0]])
  } finally {
    if (previous === undefined) delete process.env[envKey]
    else process.env[envKey] = previous
  }
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = undefined
    const noFetch = createOpenAICompatibleEmbeddingProvider({ ...base })
    await assert.rejects(noFetch.embed(['x']), /global fetch is unavailable/)
  } finally {
    globalThis.fetch = originalFetch
  }
})
