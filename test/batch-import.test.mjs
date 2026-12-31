import test from 'node:test'
import assert from 'node:assert/strict'
import { BatchImportApprovalWindow } from '../lib/batch-import.mjs'

test('BatchImportApprovalWindow enforces explicit confirmation, entry cap, and TTL expiration', () => {
  assert.throws(
    () => new BatchImportApprovalWindow({ reason: 'import claude', confirmed: false }),
    /explicit user confirmation/
  )

  let clock = 1_000_000
  const win = new BatchImportApprovalWindow({
    reason: 'day-1 claude migration',
    maxEntries: 2,
    ttlMs: 60_000,
    confirmed: true,
    now: () => clock,
    pendingEntries: ['item-a', 'item-b'],
  })

  assert.equal(win.pending.length, 2)
  assert.equal(win.enqueue('item-c'), 3)

  const s1 = win.consumeSlot('pref-1')
  assert.equal(s1.approved, true)
  assert.equal(s1.remaining, 1)
  assert.equal(win.pending.length, 2)

  const s2 = win.consumeSlot('pref-2')
  assert.equal(s2.consumed, 2)
  assert.equal(s2.remaining, 0)

  // Exceeding maxEntries fails closed
  assert.throws(() => win.consumeSlot('pref-3'), /reached maxEntries/)
  assert.throws(() => win.enqueue('item-d'), /is closed/)

  // TTL expiration fails closed and clears pending queue
  const expiring = new BatchImportApprovalWindow({
    reason: 'ttl-test',
    maxEntries: 10,
    ttlMs: 5_000,
    confirmed: true,
    now: () => clock,
    pendingEntries: ['stale-1'],
  })
  clock += 5_001
  assert.equal(expiring.isExpired(), true)
  assert.equal(expiring.remaining, 0)
  assert.equal(expiring.pending.length, 0)
  assert.equal(expiring.summary().closed, true)
  assert.equal(expiring.summary().expired, true)
  assert.throws(() => expiring.consumeSlot('late'), /expired|is closed/)

  // Explicit reject() and deny()
  const rejWin = new BatchImportApprovalWindow({
    reason: 'reject-test',
    maxEntries: 5,
    confirmed: true,
    pendingEntries: ['p1', 'p2'],
  })
  const rejSum = rejWin.reject('operator cancelled')
  assert.equal(rejSum.rejected, true)
  assert.equal(rejSum.closed, true)
  assert.equal(rejSum.pendingCount, 0)
  assert.throws(() => rejWin.consumeSlot('after-reject'), /rejected/)

  const denyWin = new BatchImportApprovalWindow({
    reason: 'deny-test',
    confirmed: true,
  })
  const denySum = denyWin.deny()
  assert.equal(denySum.rejected, true)
  assert.equal(denySum.closed, true)

  // Default options, close(), and summary()
  const defWin = new BatchImportApprovalWindow({ reason: '', confirmed: true })
  assert.equal(defWin.reason, 'bulk-import')
  assert.equal(defWin.maxEntries, 50)
  const first = defWin.consumeSlot()
  assert.equal(first.consumed, 1)
  assert.equal(defWin.auditLog[0].label, 'entry')
  const closedSummary = defWin.close()
  assert.equal(closedSummary.closed, true)
  assert.equal(closedSummary.consumed, 1)
  assert.equal(closedSummary.remaining, 0)
  assert.equal(closedSummary.auditCount, 1)
  assert.throws(() => defWin.consumeSlot('post-close'), /is closed/)
})
