// lib/snapshot.mjs — 冻结快照渲染（零 DSH 依赖，纯函数）。
//
// 会话启动时把当前记忆渲染成带用量头的冻结块，经 systemPrompt 段注入
// （system-prompt/assemble 提供 agent，section order = Config.snapshotOrder，
// 默认 -50：harness identity(-100) 之后、persona(0) 之前）。会话内记忆变更
// 只落盘+落审计，不更新已注入快照（冻结语义 = 前缀缓存稳定）。

import { TRACKS, SCOPES } from './constants.mjs'
import { budgetReport } from './budget.mjs'
import { redactSensitiveText } from './gate.mjs'
import { GROUP_TITLES, SNAPSHOT_HEADER, SNAPSHOT_DATA_BOUNDARY, PROPOSAL_HEADER, pick } from './strings.mjs'

/**
 * @typedef {object} SnapshotEntry - 快照渲染看到的条目面。
 * @property {string} id
 * @property {string} track
 * @property {string} scope
 * @property {string} workspaceKey
 * @property {string} agentKey
 * @property {string} text
 * @property {string} [source]
 * @property {number} [version]
 * @property {number} createdAt
 */

/**
 * 过滤某个会话可见的条目：agentKey 为 ''（共享层）或匹配会话 agentKey；scope
 * user-global 全见；workspace 只匹配该会话的 workspaceKey（会话 cwd 的规范化绝对值）。
 * @param {SnapshotEntry[]} entries - 全部条目。
 * @param {string} workspaceKey - 会话 cwd 的规范化绝对值。
 * @param {string} [agentKey] - 会话 agentPreset 的规范化键；'' = 共享层。
 * @returns {SnapshotEntry[]} 可见条目。
 */
export function visibleEntries(entries, workspaceKey, agentKey = '') {
  return entries.filter((entry) =>
    (entry.agentKey === '' || entry.agentKey === agentKey)
    && (entry.scope === 'user-global' || (entry.scope === 'workspace' && entry.workspaceKey === workspaceKey)))
}

/**
 * 把条目按 (track, scope) 分组并组内按创建时间排序。
 * @param {SnapshotEntry[]} entries - 可见条目。
 * @returns {Map<string, SnapshotEntry[]>} key = 'track/scope'，值按 createdAt,id 升序。
 */
export function groupEntries(entries) {
  const groups = new Map()
  for (const entry of entries) {
    const key = `${entry.track}/${entry.scope}`
    const list = groups.get(key)
    if (list === undefined) groups.set(key, [entry])
    else list.push(entry)
  }
  for (const list of groups.values()) {
    list.sort((/** @type {SnapshotEntry} */ a, /** @type {SnapshotEntry} */ b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }
  return groups
}

/**
 * @typedef {object} SnapshotProposal - 快照渲染看到的提案面。
 * @property {string} id
 * @property {string} track
 * @property {string} scope
 * @property {string} workspaceKey
 * @property {string} agentKey
 * @property {string} text
 * @property {string} [source]
 * @property {'add'|'replace'|'remove'} [action]
 * @property {string | null} [targetId]
 * @property {string[]} [tags]
 */

/**
 * 过滤某个会话可见的提案：与条目可见性同一语义（agentKey 共享/匹配 +
 * scope 规则）。
 * @param {SnapshotProposal[]} proposals - 全部 pending 提案。
 * @param {string} workspaceKey - 会话 cwd 的规范化绝对值。
 * @param {string} [agentKey] - 会话 agentPreset 的规范化键；'' = 共享层。
 * @returns {SnapshotProposal[]} 可见提案。
 */
export function visibleProposals(proposals, workspaceKey, agentKey = '') {
  return proposals.filter((proposal) =>
    (proposal.agentKey === '' || proposal.agentKey === agentKey)
    && (proposal.scope === 'user-global' || (proposal.scope === 'workspace' && proposal.workspaceKey === workspaceKey)))
}

/**
 * 来源标签的安全渲染：来源是外部插件可写的字符串，标签里不能出现换行/方括号，
 * 否则会伪造出额外的「条目」。这里只做形状收敛，不改写条目正文。
 * @param {unknown} source - 来源标注。
 * @returns {string} 可安全嵌入快照标签的来源名。
 */
function sourceTag(source) {
  const raw = typeof source === 'string' && source.length > 0 ? source : 'unknown'
  const compact = raw.replace(/[^A-Za-z0-9._:-]+/g, '-').slice(0, 48)
  return compact.length > 0 ? compact : 'unknown'
}

/**
 * 渲染冻结快照全文（含数据边界声明、每分组用量头与每条来源/范围标签）。无任何
 * 条目时返回空串——空段不进提示词，空记忆零 token 成本。带 pending 提案时追加
 * 提案块（模型可见 ⟺ 随快照文本进入 request/header.system，S2 可重建）。
 * @param {SnapshotEntry[]} entries - 会话可见条目。
 * @param {{user: {userGlobal: number, workspace: number}, agent: {userGlobal: number, workspace: number}}} budgets - Config.budgets。
 * @param {SnapshotProposal[]} [proposals] - 会话可见 pending 提案。
 * @param {string} [language] - 'en' | 'zh'（默认 en）。
 * @param {Record<string, number>} [totalUsage] - 按 track/scope 的全库用量（可见用量与全局不一致时显示）。
 * @returns {string} 快照文本。
 */
export function renderSnapshot(entries, budgets, proposals = [], language = 'en', totalUsage = undefined) {
  const groups = groupEntries(entries)
  const report = budgetReport(entries, budgets)
  const titles = /** @type {Record<string, string>} */ (pick(GROUP_TITLES, language))
  const header = /** @type {string} */ (pick(SNAPSHOT_HEADER, language))
  const boundary = /** @type {string} */ (pick(SNAPSHOT_DATA_BOUNDARY, language))
  const proposalHeader = /** @type {string} */ (pick(PROPOSAL_HEADER, language))
  const usageSuffix = language === 'zh' ? '已用字符' : 'chars used'
  const sections = []
  for (const track of TRACKS) {
    for (const scope of SCOPES) {
      const key = `${track}/${scope}`
      const list = groups.get(key)
      if (list === undefined || list.length === 0) continue
      const row = report.find((candidate) => candidate.track === track && candidate.scope === scope)
      const total = totalUsage?.[key]
      const totalNote = typeof total === 'number' && total !== row.used
        ? (language === 'zh' ? `（全局 ${total}/${row.limit}）` : ` (all agents: ${total}/${row.limit})`)
        : ''
      sections.push(`## ${titles[key]} — ${row.used}/${row.limit} ${usageSuffix}${totalNote}\n${list.map((entry) => `- [source:${sourceTag(entry.source)}] [scope:${entry.scope}] ${redactSensitiveText(entry.text)}`).join('\n')}`)
    }
  }
  if (proposals.length > 0) {
    sections.push([
      `## ${proposalHeader}`,
      proposals.map((proposal) => {
        const action = proposal.action !== undefined && proposal.action !== 'add'
          ? `[${proposal.action}${proposal.targetId ? `:${proposal.targetId}` : ''}] `
          : ''
        const tags = proposal.tags !== undefined && proposal.tags.length > 0
          ? `[tags:${proposal.tags.join(',')}] `
          : ''
        return `- [${proposal.id}] [source:${sourceTag(proposal.source)}] [scope:${proposal.scope}] ${action}${tags}${proposal.track}/${proposal.scope}: ${redactSensitiveText(proposal.text)}`
      }).join('\n'),
    ].join('\n'))
  }
  if (sections.length === 0) return ''
  return [header, boundary, ...sections].join('\n\n')
}

/**
 * 渲染 delta 快照：只输出自冻结 baseline 以来新增/更新/删除的可见条目与新 proposal。
 * 无变化返回空串（runtime context 空段不占 token）。纯函数。
 * @param {SnapshotEntry[]} baselineEntries - 初始可见条目。
 * @param {SnapshotEntry[]} currentEntries - 当前可见条目。
 * @param {SnapshotProposal[]} baselineProposals - 初始待审批提案。
 * @param {SnapshotProposal[]} currentProposals - 当前待审批提案。
 * @param {string} [language] - 'en' | 'zh'。
 * @returns {string} delta 文本或空串。
 */
export function renderSnapshotDelta(baselineEntries, currentEntries, baselineProposals, currentProposals, language = 'en') {
  const zh = language === 'zh'
  const baseById = new Map(baselineEntries.map((entry) => [entry.id, entry]))
  const currentById = new Map(currentEntries.map((entry) => [entry.id, entry]))
  const added = currentEntries.filter((entry) => !baseById.has(entry.id))
  const updated = currentEntries.filter((entry) => {
    const previous = baseById.get(entry.id)
    return previous !== undefined && (previous.version !== entry.version || previous.text !== entry.text)
  })
  const removed = baselineEntries.filter((entry) => !currentById.has(entry.id))
  const proposalIds = new Set(baselineProposals.map((proposal) => proposal.id))
  const newProposals = currentProposals.filter((proposal) => !proposalIds.has(proposal.id))
  if (added.length === 0 && updated.length === 0 && removed.length === 0 && newProposals.length === 0) return ''
  const line = (/** @type {SnapshotEntry} */ entry) => `- [${entry.track}/${entry.scope}] [source:${sourceTag(entry.source)}] ${redactSensitiveText(entry.text)}`
  const proposalLine = (/** @type {SnapshotProposal} */ proposal) => {
    const action = proposal.action !== undefined && proposal.action !== 'add'
      ? `[${proposal.action}${proposal.targetId ? `:${proposal.targetId}` : ''}] `
      : ''
    return `- [${proposal.id}] [scope:${proposal.scope}] ${action}${proposal.track}/${proposal.scope}: ${redactSensitiveText(proposal.text)}`
  }
  const sections = [zh ? '## 会话开始后的记忆变化' : '## Memory changes since session start']
  if (added.length > 0) sections.push([zh ? '### 新增' : '### Added', ...added.map(line)].join('\n'))
  if (updated.length > 0) sections.push([zh ? '### 更新' : '### Updated', ...updated.map(line)].join('\n'))
  if (removed.length > 0) sections.push([zh ? '### 删除' : '### Removed', ...removed.map(line)].join('\n'))
  if (newProposals.length > 0) sections.push([zh ? '### 新待审批提案' : '### New pending proposals', ...newProposals.map(proposalLine)].join('\n'))
  return sections.join('\n\n')
}
