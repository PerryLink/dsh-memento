// lib/proposals.mjs — 提案入队（零 DSH 依赖）。
//
// 与 compaction 自动捕获共享入队语义：只落 pending proposal，不写记忆、不调模型、
// 不走审批 seam。手动/程序化/外部 MCP 入口都经过这里，避免各自复制校验与队列上限。

import { InvalidInputError } from './errors.mjs'
import { normalizeTags } from './protocol.mjs'

/**
 * 手动/程序化捕获一条待审批提案（与原生压缩解耦——禁用原生压缩的环境也能用）。
 * 与 compaction 自动捕获不同：disabled / 空文本 / 队列满都会**响亮抛错**，绝不静默丢弃。
 * 提案不会直接写入记忆；需经 /memory proposals approve 或面板审批后才落盘。
 * @param {{proposalList: (status?: string, limit?: number) => object[], proposalUpsert: (input: object) => object | null, auditAppend: (row: object) => object}} store - 存储句柄。
 * @param {{enabled: boolean, maxChars: number, maxPending: number}} proposalsConfig - Config.proposals。
 * @param {{track: string, scope: string, text: string, source?: string, workspaceKey?: string, agentKey?: string, tags?: string[], action?: string, targetId?: string | null, targetVersion?: number | null}} input - 提案内容。
 * @returns {import('../types.js').MemoryProposal} 新建的待审批提案。
 */
export function capturePendingProposal(store, proposalsConfig, input) {
  const config = proposalsConfig ?? { enabled: true, maxChars: 2000, maxPending: 8 }
  if (config.enabled === false) {
    throw new InvalidInputError('proposals are disabled (Config.proposals.enabled=false)')
  }
  const raw = typeof input.text === 'string' ? input.text : ''
  if (raw.trim().length === 0) {
    throw new InvalidInputError('proposal text must be a non-empty string')
  }
  const action = input.action ?? 'add'
  if (action !== 'add' && action !== 'replace' && action !== 'remove') {
    throw new InvalidInputError(`proposal action must be add, replace, or remove (got ${JSON.stringify(action)})`)
  }
  if (action === 'add' && (input.targetId !== undefined && input.targetId !== null)) {
    throw new InvalidInputError('proposal action=add must not carry targetId')
  }
  if ((action === 'replace' || action === 'remove') && (typeof input.targetId !== 'string' || input.targetId.length === 0)) {
    throw new InvalidInputError(`proposal action=${action} requires a non-empty targetId`)
  }
  if (input.targetVersion !== undefined && input.targetVersion !== null && (!Number.isInteger(input.targetVersion) || input.targetVersion < 1)) {
    throw new InvalidInputError('proposal targetVersion must be a positive integer')
  }
  const tags = normalizeTags(input.tags)
  const pending = /** @type {Array<object>} */ (store.proposalList('pending', config.maxPending))
  if (pending.length >= config.maxPending) {
    throw new InvalidInputError(`proposal queue is full (maxPending=${config.maxPending}); approve or dismiss existing proposals first`)
  }
  const text = raw.length > config.maxChars ? raw.slice(0, config.maxChars) : raw
  const created = /** @type {import('../types.js').MemoryProposal | null} */ (store.proposalUpsert({
    kind: 'manual',
    track: input.track,
    scope: input.scope,
    workspaceKey: input.workspaceKey,
    agentKey: input.agentKey,
    text,
    tags,
    action,
    targetId: action === 'add' ? null : input.targetId,
    targetVersion: action === 'add' ? null : (input.targetVersion ?? null),
    source: input.source ?? 'manual',
    sessionId: null,
  }))
  if (created === null) {
    throw new InvalidInputError('proposal was not created (idempotency collision); retry')
  }
  try {
    store.auditAppend({
      action: 'proposal',
      track: created.track,
      scope: created.scope,
      entryId: created.id,
      text: created.text,
      outcome: 'pending',
      source: input.source ?? 'manual',
      sessionId: null,
    })
  } catch {
    // 审计失败不影响提案创建（与 compaction 路径一致：best-effort）。
  }
  return created
}
