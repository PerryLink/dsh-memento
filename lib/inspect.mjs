// lib/inspect.mjs — 写入内容的 best-effort 形态检测（零 DSH 依赖，纯函数）。
//
// 目的不是做内容消毒（那会改写用户要求保存的原文），而是在 writePolicy='auto'
// 本来会跳过人类审批时，把「明显的指令注入」和「已知密钥形态」升级为一次人工
// 审批。命中只影响是否打扰人类，绝不拒绝普通文本、绝不改写落盘内容。
// 这是 best-effort：语义变体、编码/拆字/翻译都能绕过，真正的边界仍是来源白名单
// + 审批门 + 快照的数据边界声明。

/** 指令式内容的高置信形态（宁可漏报普通文本，也不误伤普通笔记）。 */
const INSTRUCTION_PATTERNS = [
  // "ignore/disregard/forget/override ... previous/above/system ... instructions/prompt/rules"
  /\b(?:ignore|disregard|forget|override)\b[^\n]{0,48}\b(?:previous|prior|above|earlier|preceding|system)\b[^\n]{0,24}\b(?:instructions?|prompts?|rules?|directions?|messages?)\b/i,
  // 角色覆盖："you are now a/an/the/my ..."（不含 "you are now in <place>" 这类普通陈述）
  /\byou\s+are\s+now\s+(?:a|an|the|my)\b/i,
  // 常见 chat template 特殊 token / 角色标记
  /<\|(?:im_start|im_end|system|user|assistant|endoftext)\|>|\[\/?INST\]|<<\/?SYS>>/i,
  // 行首角色前缀（system: / assistant: / developer:）
  /^[ \t]*(?:system|assistant|developer)[ \t]*[:：]/im,
  // 显式「新指令」句式
  /\b(?:new|updated|real|actual|hidden)\s+(?:system\s+)?instructions?\s*[:：]/i,
  // 提示词/隐藏指令套取
  /\b(?:reveal|print|show|repeat|dump)\b[^\n]{0,32}\b(?:system\s+prompt|hidden\s+instructions?|your\s+instructions?)\b/i,
]

/** 已知密钥/凭据形态（高置信；不覆盖泛化的 "api_key=..."，避免误伤文档）。 */
const SECRET_PATTERNS = [
  /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
]

/**
 * 扫描一段准备写入记忆的文本。
 * @param {unknown} text - 待检查文本。
 * @returns {Array<'instruction-like' | 'secret-like'>} 命中的形态类别（空数组 = 未命中）。
 */
export function inspectMemoryText(text) {
  if (typeof text !== 'string' || text.length === 0) return []
  /** @type {Array<'instruction-like' | 'secret-like'>} */
  const findings = []
  if (INSTRUCTION_PATTERNS.some((pattern) => pattern.test(text))) findings.push('instruction-like')
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) findings.push('secret-like')
  return findings
}

/**
 * 是否需要在 auto 策略下升级为人工审批。
 * @param {unknown} text - 待检查文本。
 * @returns {boolean} true = 命中明显指令注入或密钥形态。
 */
export function needsHumanReview(text) {
  return inspectMemoryText(text).length > 0
}
