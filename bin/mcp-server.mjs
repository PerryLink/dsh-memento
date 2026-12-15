#!/usr/bin/env node
// dsh-memento stdio MCP server launcher. Reads the memory database read-only
// and serves memory_search / memory_stats over newline-delimited JSON-RPC 2.0
// on stdio. No harness, no network. The database is opened with node:sqlite
// readOnly:true and a missing file yields empty results.
//
// Opt-in proposal intake: set DSH_MEMENTO_MCP_PROPOSE=1 to expose
// memory_propose. It only queues a pending proposal (still subject to DSH-side
// human approval); it never writes an entry. Optional DSH_MEMENTO_MCP_MAX_PENDING
// and DSH_MEMENTO_MCP_MAX_CHARS bound the queue/payload.
//
// Database path: $DSH_MEMENTO_DB_PATH (absolute, or relative to $DSH_HOME);
// defaults to $DSH_HOME/dsh-memento/memory.db (falls back to ~/.dsh).
import { readFileSync } from 'node:fs'
import { resolveDbPath } from '../lib/store.mjs'
import { createMcpServer, ReadOnlyMemoryStore, runStdioServer } from '../lib/mcp.mjs'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const dbPath = resolveDbPath(process.env.DSH_MEMENTO_DB_PATH ?? '')
const store = new ReadOnlyMemoryStore(dbPath)
const positiveInteger = (/** @type {string | undefined} */ raw, /** @type {number} */ fallback) => {
  const value = Number(raw)
  return Number.isInteger(value) && value > 0 ? value : fallback
}
const proposeEnabled = /^(1|true|yes|on)$/iu.test(process.env.DSH_MEMENTO_MCP_PROPOSE ?? '')
const server = createMcpServer({
  store,
  version: pkg.version,
  ...(proposeEnabled ? {
    propose: {
      enabled: true,
      maxPending: positiveInteger(process.env.DSH_MEMENTO_MCP_MAX_PENDING, 8),
      maxChars: positiveInteger(process.env.DSH_MEMENTO_MCP_MAX_CHARS, 2000),
      source: 'mcp',
    },
  } : {}),
})

runStdioServer(server)
