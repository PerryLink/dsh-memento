// lib/embedding-openai.mjs — 可选真实 embedding provider 工厂（零 DSH 依赖）。
//
// 供 companion 插件注册到 ctx.memoryEmbedding：支持 OpenAI-compatible
// /v1/embeddings（data[].embedding）与 Ollama-style /api/embed（embeddings[]）。
// 核心插件不 import 本文件；只有显式安装 companion 并配置 retrieval.embeddingId
// 才会发生网络请求。API key 由 companion 从 ctx.credentials / 环境变量解析后传入，
// 不写入 dsh-memento 配置。

import { InvalidInputError } from './errors.mjs'

/**
 * 构造 OpenAI-compatible embedding provider（异步 embed）。
 * @param {object} options - provider 设置。
 * @param {string} [options.id] - provider id（默认 'openai-compatible'）。
 * @param {string} [options.name] - 名称。
 * @param {string} [options.description] - 描述。
 * @param {string} options.endpoint - 完整请求 URL（如 https://api.openai.com/v1/embeddings）。
 * @param {string} options.model - 模型名。
 * @param {number} [options.dimensions] - 期望向量维度（默认 1536；响应维度不一致会失败）。
 * @param {string} [options.apiKeyRef] - 凭据引用/环境变量名（可选；本地 Ollama 可不设）。
 * @param {string} [options.apiKey] - 直接给的 key（测试/本地用；优先于 apiKeyRef）。
 * @param {(ref: string) => string | undefined | Promise<string | undefined>} [options.resolveApiKey] - 自定义解析器（companion 用它接 ctx.credentials）。
 * @param {number} [options.timeoutMs] - 请求超时（默认 15000）。
 * @param {typeof fetch} [options.fetchImpl] - 注入 fetch（测试用）。
 * @param {Record<string, string>} [options.headers] - 额外请求头。
 * @returns {import('./embedding.mjs').EmbeddingProvider} provider。
 */
export function createOpenAICompatibleEmbeddingProvider(options) {
  if (options === null || typeof options !== 'object') {
    throw new InvalidInputError('OpenAI-compatible embedding options must be an object')
  }
  if (typeof options.endpoint !== 'string' || options.endpoint.length === 0) {
    throw new InvalidInputError('OpenAI-compatible embedding endpoint must be a non-empty string')
  }
  if (typeof options.model !== 'string' || options.model.length === 0) {
    throw new InvalidInputError('OpenAI-compatible embedding model must be a non-empty string')
  }
  const dimensions = Number.isInteger(options.dimensions) && options.dimensions > 0 ? options.dimensions : 1536
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 15000
  const provider = {
    id: options.id ?? 'openai-compatible',
    name: options.name ?? 'OpenAI-compatible embedding',
    description: options.description ?? `OpenAI-compatible embeddings (${options.model})`,
    dimensions,
    /**
     * @param {string[]} texts - 文本数组。
     * @returns {Promise<number[][]>} 等长向量数组。
     */
    async embed(texts) {
      if (!Array.isArray(texts)) {
        throw new InvalidInputError('embedding embed() requires an array of strings')
      }
      if (texts.length === 0) return []
      const key = await resolveKey(options)
      const fetcher = options.fetchImpl ?? globalThis.fetch
      if (typeof fetcher !== 'function') {
        throw new InvalidInputError('global fetch is unavailable in this runtime; pass fetchImpl or use Node 24+')
      }
      const headers = {
        'content-type': 'application/json',
        ...(key === undefined ? {} : { authorization: `Bearer ${key}` }),
        ...(options.headers ?? {}),
      }
      const response = await fetcher(options.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: options.model,
          input: texts,
          ...(options.dimensions === undefined ? {} : { dimensions }),
        }),
        ...(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? { signal: AbortSignal.timeout(timeoutMs) }
          : {}),
      })
      const bodyText = await response.text()
      if (!response.ok) {
        throw new InvalidInputError(`embedding request failed with HTTP ${response.status}: ${bodyText.slice(0, 300)}`)
      }
      let payload
      try {
        payload = JSON.parse(bodyText)
      } catch {
        throw new InvalidInputError('embedding response was not valid JSON')
      }
      const vectors = extractVectors(payload)
      if (vectors.length !== texts.length) {
        throw new InvalidInputError(`embedding response returned ${vectors.length} vectors for ${texts.length} inputs`)
      }
      for (const vector of vectors) {
        if (!Array.isArray(vector) || vector.length !== dimensions || vector.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
          throw new InvalidInputError(`embedding response vector has wrong shape (expected ${dimensions} finite numbers)`)
        }
      }
      return vectors
    },
    /**
     * @param {string} text - 单条文本。
     * @returns {Promise<number[]>} 向量。
     */
    async embedOne(text) {
      const vectors = await provider.embed([text])
      return vectors[0]
    },
  }
  return provider
}

/**
 * 解析 API key：直接值 > resolveApiKey/环境。未配置时返回 undefined（本地服务免鉴权）。
 * @param {{apiKey?: string, apiKeyRef?: string, resolveApiKey?: (ref: string) => string | undefined | Promise<string | undefined>}} options - provider 选项。
 * @returns {Promise<string | undefined>} key 或 undefined。
 */
async function resolveKey(options) {
  if (typeof options.apiKey === 'string' && options.apiKey.length > 0) return options.apiKey
  if (typeof options.apiKeyRef !== 'string' || options.apiKeyRef.length === 0) return undefined
  let value
  if (typeof options.resolveApiKey === 'function') {
    value = await options.resolveApiKey(options.apiKeyRef)
  } else {
    value = process.env[options.apiKeyRef]
  }
  if (typeof value !== 'string' || value.length === 0) {
    throw new InvalidInputError(`embedding credential ${JSON.stringify(options.apiKeyRef)} is not configured`)
  }
  return value
}

/**
 * 从 OpenAI（data[]）或 Ollama（embeddings[]）响应提取向量，保留 index 顺序。
 * @param {unknown} payload - 解析后的 JSON。
 * @returns {number[][]} 向量数组。
 */
function extractVectors(payload) {
  if (payload === null || typeof payload !== 'object') {
    throw new InvalidInputError('embedding response must be a JSON object')
  }
  const record = /** @type {{data?: unknown, embeddings?: unknown}} */ (payload)
  if (Array.isArray(record.data)) {
    const items = record.data
      .map((item, index) => ({ item, index }))
      .map(({ item, index }) => {
        if (item === null || typeof item !== 'object') throw new InvalidInputError('embedding response data item must be an object')
        const entry = /** @type {{embedding?: unknown, index?: unknown}} */ (item)
        return {
          embedding: entry.embedding,
          index: Number.isInteger(entry.index) ? /** @type {number} */ (entry.index) : index,
        }
      })
      .sort((a, b) => a.index - b.index)
    return items.map(({ embedding }) => {
      if (!Array.isArray(embedding)) throw new InvalidInputError('embedding response data[].embedding must be an array')
      return /** @type {number[]} */ (embedding)
    })
  }
  if (Array.isArray(record.embeddings)) {
    return record.embeddings.map((embedding) => {
      if (!Array.isArray(embedding)) throw new InvalidInputError('embedding response embeddings[] must be arrays')
      return /** @type {number[]} */ (embedding)
    })
  }
  throw new InvalidInputError('embedding response has neither data[] nor embeddings[]')
}
