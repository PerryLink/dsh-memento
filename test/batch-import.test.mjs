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
  })

  const s1 = win.consumeSlot('pref-1')
  assert.equal(s1.approved, true)
  assert.equal(s1.remaining, 1)

  const s2 = win.consumeSlot('pref-2')
  assert.equal(s2.consumed, 2)
  assert.equal(s2.remaining, 0)

  // Exceeding maxEntries fails closed
  assert.throws(() => win.consumeSlot('pref-3'), /reached maxEntries/)

  // TTL expiration fails closed
  const expiring = new BatchImportApprovalWindow({
    reason: 'ttl-test',
    maxEntries: 10,
    ttlMs: 5_000,
    confirmed: true,
    now: () => clock,
  })
  clock += 5_001
  assert.equal(expiring.isExpired(), true)
  assert.throws(() => expiring.consumeSlot('late'), /expired/)
})
