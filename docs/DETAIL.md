# dsh-memento

Bounded, layered, approval-gated, auditable cross-session memory for DeepSeek Harness — a capability seam, not another memory warehouse.

## What it adds

- A typed `ctx.memory` service backed by a local SQLite store (optional single-document JSON backend).
- A `memory` tool plus `/memory` commands for reading and proposing or writing entries.
- A frozen memory snapshot injected at the start of a session; optional runtime-context delivery, live refresh, and a frozen-baseline delta mode.
- An approval gate inside the service for every write, with an audit chain stored in the plugin database and in DSH approval events.

## Memory model

Two tracks (`user`, `agent`) × two scopes (`user-global`, `workspace`) × a per-`agentPreset` key. Entries are bounded by hard per-track/per-layer character budgets; writes never silently truncate.

Shared entries (`agentKey: ''`) are visible to every preset. Set `sharedUserGlobals: true` to write user/user-global entries into that shared layer. `recall.historyScope` and `recall.historyAgents` control whether session-history recall crosses workspaces or presets.

## What the model sees

By default the model receives a frozen snapshot in a system-prompt section. `snapshotDelivery: "context"` uses runtime context instead, `snapshotRefresh: "live"` recomputes it, and `snapshotRefresh: "delta"` keeps the frozen baseline while an additional runtime context lists entries added, updated, or removed since the baseline. `recall.taskAware` adds opt-in, bounded pre-step suggestions for entries not in the baseline.

## Approval and audit

Every memory write passes through the service's approval gate. `writePolicy: ask | auto | off` and `writePolicies` are invisible to the model. `auto` trusts only `dsh-memento`, `command`, and `proposal` sources; model-tool and external sources fall back to `ask` unless explicitly trusted. Rejected writes are audited. `unattendedWrites` is an explicit opt-in for headless deployments.

## Proposals

Compaction summaries, the `memory` tool's `propose` action, `/memory proposals capture`, other plugins via `ctx.memory.propose()`, and optional MCP / goal / team / workflow / feedback sources can queue pending proposals. Proposals are not memories; approval runs the normal gated write. Proposals carry `tags`, `action` (`add`, `replace`, `remove`), target id, and target version.

## Search and retrieval

The default path is case-insensitive substring matching, with multi-term AND matching and term-frequency ranking. Optional vector retrieval consumes an embedding provider; providers may be asynchronous and entry vectors are cached. Set `retrieval.embeddingId` to choose a provider; a companion plugin can register a real provider using `dsh-memento/embedding-openai`. Optional filters include `tags`; writes support `id` + `expectedVersion`.

## MCP

`dsh-memento-mcp` serves `memory_search` and `memory_stats` over stdio MCP. `memory_propose` is opt-in via `DSH_MEMENTO_MCP_PROPOSE=1` and only queues pending proposals. Both SQLite and JSON backends are supported for reading; set `DSH_MEMENTO_DB_PATH` to the active store file.

## Compatibility

Verified against DeepSeek Harness 0.3.0-rc.3. The core plugin has no network or credential requirements; a real embedding provider is an optional companion.
