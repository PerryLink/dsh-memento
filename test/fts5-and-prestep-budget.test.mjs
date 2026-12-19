import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { openMemoryStore } from '../lib/store.mjs'

describe('FTS5 trigram index + <=2-char CJK instr fallback', () => {
  it('indexes entries via FTS5 trigram and keeps <=2-char CJK queries working', () => {
    const store = openMemoryStore(':memory:')
    try {
      assert.equal(typeof store.ftsEnabled, 'boolean')
      const inserted = store.insertEntry({
        track: 'user',
        scope: 'user-global',
        text: '偏好：公募基金研究采用复权单位净值与国泰君安研报模板',
        source: 'explicit',
      })
      store.insertEntry({
        track: 'user',
        scope: 'user-global',
        text: 'TypeScript strict mode with Vitest unit tests',
        source: 'explicit',
      })

      // >=3-char Chinese query hits FTS5 trigram
      const zhLong = store.queryEntries({ text: '复权单位净值', bump: false })
      assert.equal(zhLong.total, 1)
      assert.equal(zhLong.entries[0]?.id, inserted.id)

      // <=2-char Chinese query falls back cleanly to instr
      const zhShort = store.queryEntries({ text: '基金', bump: false })
      assert.equal(zhShort.total, 1)
      assert.equal(zhShort.entries[0]?.id, inserted.id)

      // Multi-term query with mixed >=3-char terms
      const multi = store.queryEntries({ text: 'TypeScript Vitest', bump: false })
      assert.equal(multi.total, 1)

      // Update trigger keeps FTS5 in sync
      store.replaceEntry({
        track: 'user',
        scope: 'user-global',
        id: inserted.id,
        expectedVersion: inserted.version,
        text: '偏好：量化因子回测使用复权收盘价',
      })
      assert.equal(store.queryEntries({ text: '国泰君安', bump: false }).total, 0)
      assert.equal(store.queryEntries({ text: '量化因子', bump: false }).total, 1)

      // Delete trigger keeps FTS5 in sync
      store.removeEntry({ track: 'user', scope: 'user-global', id: inserted.id })
      assert.equal(store.queryEntries({ text: '量化因子', bump: false }).total, 0)
    } finally {
      store.close()
    }
  })
})
