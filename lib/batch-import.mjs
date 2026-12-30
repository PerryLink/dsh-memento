/**
 * Bounded, single-confirmation batch-import approval window for `dsh-memento`.
 * Reduces Day-1 bulk migration friction (Claude/Hermes/Cursor memory import)
 * from N separate `writePolicy: ask` prompts to 1 auditable confirmation window
 * bounded by `maxEntries` and `ttlMs`. Zero DSH runtime dependencies.
 */

import { randomUUID } from 'node:crypto'

export class BatchImportApprovalWindow {
  /**
   * @param {{
   *   reason: string,
   *   maxEntries?: number,
   *   ttlMs?: number,
   *   confirmed: boolean,
   *   now?: () => number,
   * }} options
   */
  constructor(options) {
    if (!options || options.confirmed !== true) {
      throw new Error('BatchImportApprovalWindow requires explicit user confirmation (confirmed: true)')
    }
    this.windowId = `memento_batch_${randomUUID()}`
    this.reason = String(options.reason || 'bulk-import')
    this.maxEntries = Math.max(1, Math.min(500, Number(options.maxEntries) || 50))
    this.ttlMs = Math.max(1000, Math.min(30 * 60_000, Number(options.ttlMs) || 5 * 60_000))
    this._now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.openedAt = this._now()
    this.expiresAt = this.openedAt + this.ttlMs
    this.consumed = 0
    this.closed = false
    /** @type {Array<{ index: number, timestamp: number, label: string }>} */
    this.auditLog = []
  }

  get remaining() {
    if (this.closed || this.isExpired()) return 0
    return Math.max(0, this.maxEntries - this.consumed)
  }

  isExpired() {
    return this._now() >= this.expiresAt
  }

  /**
   * Consumes one approved write slot in this batch window.
   * Throws when closed, expired, or entry cap reached.
   * @param {string} [label]
   */
  consumeSlot(label = 'entry') {
    if (this.closed) {
      throw new Error(`Batch approval window "${this.windowId}" is closed`)
    }
    if (this.isExpired()) {
      this.closed = true
      throw new Error(`Batch approval window "${this.windowId}" expired`)
    }
    if (this.consumed >= this.maxEntries) {
      this.closed = true
      throw new Error(`Batch approval window "${this.windowId}" reached maxEntries (${this.maxEntries})`)
    }
    this.consumed += 1
    const rec = { index: this.consumed, timestamp: this._now(), label: String(label) }
    this.auditLog.push(rec)
    return {
      windowId: this.windowId,
      approved: true,
      consumed: this.consumed,
      remaining: this.remaining,
    }
  }

  close() {
    this.closed = true
    return this.summary()
  }

  summary() {
    return {
      windowId: this.windowId,
      reason: this.reason,
      maxEntries: this.maxEntries,
      consumed: this.consumed,
      remaining: this.remaining,
      closed: this.closed,
      expired: this.isExpired(),
      auditCount: this.auditLog.length,
    }
  }
}
