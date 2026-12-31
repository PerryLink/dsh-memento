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
   *   pendingEntries?: unknown[],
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
    this.rejected = false
    this.rejectReason = null
    this.closed = false
    /** @type {unknown[]} */
    this.pendingEntries = Array.isArray(options.pendingEntries) ? [...options.pendingEntries] : []
    /** @type {Array<{ index: number, timestamp: number, label: string, status?: string }>} */
    this.auditLog = []
  }

  get pending() {
    this.#syncExpiry()
    return this.pendingEntries
  }

  get remaining() {
    this.#syncExpiry()
    if (this.closed) return 0
    return Math.max(0, this.maxEntries - this.consumed)
  }

  #syncExpiry() {
    if (!this.closed && this._now() >= this.expiresAt) {
      this.closed = true
      this.pendingEntries = []
    }
  }

  isExpired() {
    const expired = this._now() >= this.expiresAt
    if (expired && !this.closed) {
      this.closed = true
      this.pendingEntries = []
    }
    return expired
  }

  /**
   * Enqueue a pending entry awaiting batch approval/consumption.
   * @param {unknown} entry
   */
  enqueue(entry) {
    this.#syncExpiry()
    if (this.closed) {
      throw new Error(`Batch approval window "${this.windowId}" is closed`)
    }
    this.pendingEntries.push(entry)
    return this.pendingEntries.length
  }

  /**
   * Consumes one approved write slot in this batch window.
   * Throws when closed, expired, rejected, or entry cap reached.
   * @param {string} [label]
   */
  consumeSlot(label = 'entry') {
    this.#syncExpiry()
    if (this.rejected) {
      throw new Error(`Batch approval window "${this.windowId}" was rejected${this.rejectReason ? `: ${this.rejectReason}` : ''}`)
    }
    if (this.closed) {
      const expired = this._now() >= this.expiresAt
      throw new Error(`Batch approval window "${this.windowId}" is closed${expired ? ' (expired)' : ''}`)
    }
    if (this.consumed >= this.maxEntries) {
      this.closed = true
      this.pendingEntries = []
      throw new Error(`Batch approval window "${this.windowId}" reached maxEntries (${this.maxEntries})`)
    }
    this.consumed += 1
    if (this.pendingEntries.length > 0) this.pendingEntries.shift()
    const rec = { index: this.consumed, timestamp: this._now(), label: String(label), status: 'approved' }
    this.auditLog.push(rec)
    return {
      windowId: this.windowId,
      approved: true,
      consumed: this.consumed,
      remaining: this.remaining,
    }
  }

  /**
   * Explicitly rejects the batch window, closing it and discarding all pending entries.
   * @param {string} [reason]
   */
  reject(reason = 'rejected by user') {
    this.rejected = true
    this.rejectReason = String(reason)
    this.closed = true
    this.pendingEntries = []
    this.auditLog.push({ index: this.consumed, timestamp: this._now(), label: this.rejectReason, status: 'rejected' })
    return this.summary()
  }

  /** Alias for reject(). */
  deny(reason = 'denied by user') {
    return this.reject(reason)
  }

  close() {
    this.closed = true
    this.pendingEntries = []
    return this.summary()
  }

  summary() {
    const expired = this.isExpired()
    return {
      windowId: this.windowId,
      reason: this.reason,
      maxEntries: this.maxEntries,
      consumed: this.consumed,
      remaining: this.remaining,
      pendingCount: this.pendingEntries.length,
      rejected: this.rejected,
      closed: this.closed,
      expired,
      auditCount: this.auditLog.length,
    }
  }
}
