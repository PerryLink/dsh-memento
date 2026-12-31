// lib/gate.mjs — 审批门策略（零 DSH 依赖，纯逻辑）。
//
// 写策略（Config.writePolicy，模型不可见、不可改）：
// - ask：委托审批链上其余 answerer（Web UI 人类审批 / ACP 一次性决策），无
//   answerer 时审批服务按失败封闭给出 unavailable → 写被拒。
// - auto：本插件 answerer 直接放行（allowed-once），但仅限可信来源——全局/轨层
//   auto 对下列来源回退 ask：memory-tool（模型工具）、web、claude、compaction 等
//   外部/模型来源。`writePolicies['source:<name>'] = 'auto'` 是显式信任，仍然生效。
//   审批来源仍随 approval/asked + approval/decided 审计对与审计表记录。
// - off：本插件 answerer 直接拒绝（rejected），写报结构化错误。
// 注意：会话级 ApprovalPolicy='never'（用户全局姿态）在审批服务内部、answerer
// 之前裁决，任何 answerer（含 prepend 注册的本插件）都无法绕过——这是 DSH
// 审批 seam 的硬不变量，本插件设计上遵从它。

import { TOOL_NAME, REQUEST_MARKER, WRITE_POLICIES, AUTO_TRUSTED_SOURCES } from './constants.mjs'
import { InvalidInputError } from './errors.mjs'

/**
 * 判断一条审批请求是否为本插件发出的记忆写请求。
 * 认领条件：toolName === 'memory' 且 reason 带 [dsh-memento] 前缀——防止误伤
 * 其它插件以同名工具身份发出的审批请求。
 * @param {unknown} req - ApprovalRequest 形状（防御性解析）。
 * @returns {boolean} 是否本插件的记忆写请求。
 */
export function isMemoryWriteRequest(req) {
  if (req === null || typeof req !== 'object') return false
  const candidate = /** @type {{toolName?: unknown, reason?: unknown}} */ (req)
  return candidate.toolName === TOOL_NAME
    && typeof candidate.reason === 'string'
    && candidate.reason.startsWith(REQUEST_MARKER)
}

/**
 * 对审批 reason/审计文本中的敏感凭据做脱敏。
 * @param {string} text - 原始文本。
 * @returns {string} 脱敏后的文本。
 */
export function redactSensitiveText(text) {
  if (typeof text !== 'string' || text.length === 0) return ''
  return text
    .replace(/\b(sk-(?:live-|proj-|test-)?[A-Za-z0-9_-]{8,})\b/gi, '[REDACTED:secret]')
    .replace(/\b(gh[pousr]_[A-Za-z0-9_]{12,})\b/g, '[REDACTED:secret]')
    .replace(/\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '[REDACTED:secret]')
    .replace(/\b(AKIA[0-9A-Z]{16})\b/g, '[REDACTED:secret]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED:secret]')
    .replace(/\b[A-Za-z0-9_-]*bearer-[A-Za-z0-9._~+/-]{6,}/gi, '[REDACTED:secret]')
    .replace(/(https?:\/\/)([^/@\s]+):([^/@\s]+)@/gi, '$1[REDACTED]@')
    .replace(/((?:DEEPSEEK_API_KEY|OPENAI_API_KEY|API_KEY|SECRET_TOKEN|PASSWORD|PASSWD|PWD|TOKEN|SECRET)["']?\s*(?:[:=]|\bis\b)\s*["']?)([^"'\s,&;}\]]+)/gi, '$1[REDACTED:secret]')
    .replace(/\b[A-Za-z0-9]*Passw[0o]rd[A-Za-z0-9._-]*\b/g, '[REDACTED:secret]')
}

/**
 * 构造审批 reason：第一行人类可读摘要，随后是完整载荷文本。
 * reason 随 approval/asked 进入会话日志（已知事件类型、可持久化），
 * S2 的"变更可自会话日志重建"由此成立。
 * @param {{action: string, track: string, scope: string, text: string, count?: number, source?: string}} input - {action, track, scope, text, count?, source?}；count 用于 seed 批量，source 供粒度策略裁决。
 * @returns {string} 审批 reason。
 */
export function buildWriteReason({ action, track, scope, text, count, source }) {
  const batch = count === undefined ? '' : ` (${count} entries)`
  const sourceTag = source === undefined ? '' : ` [source:${source}]`
  const safeText = redactSensitiveText(String(text ?? ''))
  return `${REQUEST_MARKER} ${action}${batch} ${track}/${scope}${sourceTag}\n${safeText}`
}

/**
 * 从审批 reason 解析回结构化载荷（审计/重建用）。
 * @param {string} reason - buildWriteReason 的产物。
 * @returns {{action: string, track: string, scope: string, text: string, count?: number, source?: string} | null}
 *   无法解析返回 null（调用方据此响亮报错）。
 */
export function parseWriteReason(reason) {
  const match = /^\[dsh-memento\] ([a-z]+)(?: \((\d+) entries\))? ([a-z]+)\/([a-z-]+)(?: \[source:([^\]]+)\])?\n([\s\S]*)$/.exec(reason)
  if (match === null) return null
  return {
    action: match[1],
    ...(match[2] === undefined ? {} : { count: Number(match[2]) }),
    track: match[3],
    scope: match[4],
    ...(match[5] === undefined ? {} : { source: match[5] }),
    text: match[6],
  }
}

/**
 * 粒度写策略解析：`source:<source>` 精确键 > `track/scope` 键 > 全局 writePolicy。
 * 未命中回退全局——旧 Config 形状（只有 writePolicy 字符串）向后兼容。
 *
 * 安全收紧（SEC-2）：当解析结果为 `auto` 且该 auto 不是由显式的
 * `source:<source>` 键给出时，只有 {@link AUTO_TRUSTED_SOURCES} 里的来源能自动
 * 放行；其余来源（模型工具 `memory-tool`、web/tool、外部适配器）回退 `ask`。
 * 显式 `source:<name>: 'auto'` 是运维对该来源的信任声明，优先于默认白名单。
 * @param {Record<string, string>} writePolicies - Config.writePolicies（可空）。
 * @param {string} fallback - 全局 writePolicy。
 * @param {string} track - 轨道。
 * @param {string} scope - 作用域。
 * @param {string} [source] - 来源标注。
 * @param {readonly string[]} [trustedSources] - auto 默认可信来源（测试/未来配置可覆盖）。
 * @returns {string} 生效策略。
 */
export function resolveWritePolicy(writePolicies, fallback, track, scope, source, trustedSources = AUTO_TRUSTED_SOURCES) {
  if (source !== undefined) {
    const bySource = writePolicies[`source:${source}`]
    // 显式 source 键是运维的逐来源裁决：auto 表示显式信任，ask/off 也照此执行。
    if (bySource !== undefined) return bySource
  }
  const byScope = writePolicies[`${track}/${scope}`]
  const policy = byScope ?? fallback
  // 来源未知同样失败封闭：只有能证明来源可信时才让 auto 跳过人类。
  if (policy === 'auto' && !isTrustedAutoSource(source, trustedSources)) return 'ask'
  return policy
}

/**
 * 来源是否在 auto 的可信集合内。
 * @param {string | undefined} source - 来源标注。
 * @param {readonly string[]} [trustedSources] - 可信来源集合。
 * @returns {boolean} true = 可信。
 */
export function isTrustedAutoSource(source, trustedSources = AUTO_TRUSTED_SOURCES) {
  return typeof source === 'string' && trustedSources.includes(source)
}

/**
 * 校验粒度策略表：值必须是 ask/auto/off，键必须是 `track/scope` 或 `source:<name>`。
 * 非法键/值在加载期响亮失败（绝不静默忽略错误配置）。
 * @param {unknown} writePolicies - 原始配置值。
 * @returns {Record<string, string>} 合法策略表。
 */
export function validateWritePolicies(writePolicies) {
  if (writePolicies === null || typeof writePolicies !== 'object') {
    throw new InvalidInputError('writePolicies must be an object with keys like "user/workspace" or "source:claude"')
  }
  const table = /** @type {Record<string, string>} */ (writePolicies)
  for (const [key, value] of Object.entries(table)) {
    const validKey = /^(user|agent)\/(user-global|workspace)$/.test(key) || /^source:[a-z0-9-]+$/.test(key)
    if (!validKey) {
      throw new InvalidInputError(`invalid writePolicies key ${JSON.stringify(key)} (expected "track/scope" or "source:<name>")`)
    }
    if (!WRITE_POLICIES.includes(value)) {
      throw new InvalidInputError(`invalid writePolicies value for ${JSON.stringify(key)}: ${JSON.stringify(value)} (one of ${WRITE_POLICIES.join('|')})`)
    }
  }
  return table
}

/**
 * 对记忆写请求应用写策略（answerer 本体）。
 * @param {string} policy - writePolicy。
 * @param {unknown} req - ApprovalRequest（已通过 isMemoryWriteRequest 认领）。
 * @param {() => Promise<string>} next - waterfall 续链（ask 时委托人类 answerer）。
 * @returns {Promise<string>} ApprovalOutcome 之一。
 */
export async function applyWritePolicy(policy, req, next) {
  if (!WRITE_POLICIES.includes(policy)) {
    throw new InvalidInputError(`invalid writePolicy ${JSON.stringify(policy)} (one of ${WRITE_POLICIES.join('|')})`)
  }
  if (policy === 'auto') return 'allowed-once'
  if (policy === 'off') return 'rejected'
  return next()
}

/**
 * 无人值守模式下的写裁决（不经审批 seam）：auto 放行、off 拒绝、ask 因无人可问而失败封闭。
 * 仅在 Config.unattendedWrites=true 时由 MemoryService 的 gate 调用；这是显式 opt-in
 * （默认 false，行为与旧版完全一致），面向 ApprovalPolicy=never 的 headless/无人值守部署。
 * 注意：本函数不产生 approval/asked+decided 审计对（不打扰审批 seam），审计由插件审计表承担。
 * @param {string} policy - 生效写策略（已由 resolveWritePolicy 解析粒度表）。
 * @returns {string} ApprovalOutcome（allowed-once / rejected / unavailable）。
 */
export function decideUnattendedWrite(policy) {
  if (!WRITE_POLICIES.includes(policy)) {
    throw new InvalidInputError(`invalid writePolicy ${JSON.stringify(policy)} (one of ${WRITE_POLICIES.join('|')})`)
  }
  if (policy === 'auto') return 'allowed-once'
  if (policy === 'off') return 'rejected'
  return 'unavailable'
}

/**
 * 校验并归一化写策略（加载期响亮失败）。
 * @param {unknown} policy - 原始配置值。
 * @returns {string} 合法策略原值。 */
export function normalizeWritePolicy(policy) {
  if (!WRITE_POLICIES.includes(/** @type {string} */ (policy))) {
    throw new InvalidInputError(`invalid writePolicy ${JSON.stringify(policy)} (one of ${WRITE_POLICIES.join('|')})`)
  }
  return /** @type {string} */ (policy)
}
