import test from 'node:test'
import assert from 'node:assert/strict'
import { queryHostSessionSearch } from '../lib/retrieval.mjs'

test('queryHostSessionSearch handles empty, aborted, missing, normalized, and failing host services', async () => {
  assert.deepEqual(await queryHostSessionSearch(null, ''), [])
  assert.deepEqual(await queryHostSessionSearch(null, '   '), [])

  const ac = new AbortController()
  ac.abort()
  assert.deepEqual(await queryHostSessionSearch({ get: () => ({ search: async () => [] }) }, 'abc', { signal: ac.signal }), [])

  assert.deepEqual(await queryHostSessionSearch({}, 'abc'), [])
  assert.deepEqual(await queryHostSessionSearch({ get: () => null }, 'abc'), [])

  const hitsArray = await queryHostSessionSearch(
    {
      get: (name) =>
        name === 'sessionSearch'
          ? {
              search: async (req) => {
                assert.equal(req.query, 'hello')
                assert.equal(req.scope, 'global')
                assert.equal(req.workspaceId, 'ws-1')
                assert.equal(req.limit, 50)
                return [
                  { sessionId: 's1', snippet: 'hit one', score: 0.9 },
                  { id: 's2', text: 'hit two' },
                  { excerpt: 'hit three' },
                  { sessionId: '', snippet: '' },
                  null,
                ]
              },
            }
          : undefined,
    },
    '  hello  ',
    { scope: 'global', workspaceId: 'ws-1', limit: 999 },
  )
  assert.deepEqual(hitsArray, [
    { sessionId: 's1', snippet: 'hit one', score: 0.9 },
    { sessionId: 's2', snippet: 'hit two' },
    { sessionId: '', snippet: 'hit three' },
  ])

  const hitsObj = await queryHostSessionSearch(
    { get: () => ({ search: async () => ({ hits: [{ sessionId: 's3', snippet: 'from hits' }] }) }) },
    'query',
  )
  assert.deepEqual(hitsObj, [{ sessionId: 's3', snippet: 'from hits' }])

  const resultsObj = await queryHostSessionSearch(
    { get: () => ({ search: async () => ({ results: [{ sessionId: 's4', snippet: 'from results' }] }) }) },
    'query',
  )
  assert.deepEqual(resultsObj, [{ sessionId: 's4', snippet: 'from results' }])

  const throwing = await queryHostSessionSearch(
    {
      get: () => ({
        search: async () => {
          throw new Error('sqlite busy')
        },
      }),
    },
    'query',
  )
  assert.deepEqual(throwing, [])
})
