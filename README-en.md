<div align="center">

# dsh-memento

**Bounded, layered, approval-gated, and auditable cross-session local memory seam for DeepSeek Harness (`ctx.memory` + SQLite/JSON + MCP)**

Current version `v0.7.2` · `DSH >=0.3.0-rc.4 <0.5.0-0` · `Node ^24.22.3 || >=26.13.1` · `SQLite / JSON` · `Apache-2.0`

[简体中文](README.md) · **English** · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

</div>

<p align="center">
  <img src="docs/assets/dsh-memento-shot01-drawer-budgets.png" alt="dsh-memento four-layer budget bars and Memory drawer real capture" width="100%">
  <br><sub>Real DSH Web UI capture: <code>/memory budgets</code> output alongside the Memory drawer's four-layer character budget bars</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot02-approval-escalation.png" alt="dsh-memento forced approval escalation under writePolicy auto" width="100%">
      <br><sub>Forced approval gate under <code>writePolicy: auto</code> on secret/injection patterns (redacted as <code>[REDACTED:secret]</code>)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot03-curate-consolidate.png" alt="dsh-memento /memory curate and /memory consolidate workflow" width="100%">
      <br><sub><code>/memory curate</code> → <code>/memory consolidate</code> → <code>/memory budgets</code> deduplication and budget recovery</sub>
    </td>
  </tr>
</table>

<!-- automd:compat -->
> Compatibility: DSH `>=0.4.0-rc.1 <0.5.0-0` (aligned with `0.4.1-alpha.1` default PTC mode: read-only `memory_recall` marked `isConcurrencySafe`) · Node `^24.22.3 || >=26.13.1` · `Apache-2.0` · Community plugin, not affiliated with DeepSeek
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> Cumulative npm downloads: **32,702** (2026-08-14 to 2026-12-21, official npm stats)
<!-- /automd:npm-downloads -->

## Problem & Positioning

Across long-running projects, models forget workspace conventions and user preferences as soon as a new session starts; yet unrestricted auto-writes quickly cause prompt bloat, stale data, and untraceable silent edits. `dsh-memento` provides a bounded, layered, approval-gated, and auditable `ctx.memory` seam for DeepSeek Harness backed by local SQLite (`node:sqlite`, WAL, `0600`, default `$DSH_HOME/dsh-memento/memory.db`), an optional JSON backend, and a read-only-by-default stdio MCP server (`dsh-memento-mcp`).

- **Two tracks × two scopes × hard char budgets**: Separates `user` / `agent` tracks and `user-global` / `workspace` scopes with `agentPreset` isolation and strict character limits (`BUDGET_EXCEEDED`, `AMBIGUOUS_MATCH`).
- **In-service approval gate & audit trail**: Every write passes through `writePolicy` (`ask` / `auto` / `off`); supports the `ctx.memory.propose()` proposal bus and `BatchImportApprovalWindow` (added in `0.7.0`) for bounded single-approval batch imports.
- **Portable protocol & multi-surface access**: Supports `snapshotRefresh` (`frozen` / `live` / `delta`), `recall.taskAware`, `sharedUserGlobals`, Web `shell.overlay` drawer, and `dsh-memory-protocol` v1 with `mem0` / `hermes-memory-md` / `claude-code-memory-md` adapters.

## Architecture & Data Flow

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-memento-flow-v5-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dsh-memento-flow-v5-light.svg">
  <img alt="dsh-memento write approval, storage, and frozen snapshot injection diagram" src="docs/assets/dsh-memento-flow-v5-light.svg" width="100%">
</picture>

1. **Gated writes & audit trail**: Calls via the `memory` tool, `/memory` slash commands, or `ctx.memory.propose()` pass character-budget prechecks and the in-service approval gate (`writePolicy`) before persisting to `$DSH_HOME/dsh-memento/memory.db` (or `storageBackend: 'json'`) with an audit log entry.
2. **Snapshot injection & recall**: The first session assemble injects a frozen snapshot (with optional `live` / `delta` refresh modes), while the concurrency-safe read-only `memory_recall` tool supports keyword search, optional vector search, and `recall.taskAware` recall.
3. **Read-only MCP bridge & Web drawer**: `dsh-memento-mcp` exposes the local store over stdio MCP in read-only mode by default (proposals require `DSH_MEMENTO_MCP_PROPOSE=1`), and the Web `shell.overlay` drawer displays entries, budget bars, and recent audit events.

## Quick Start in 3 Minutes

### 1. Install the plugin

```bash
dsh plugin --profile web add dsh-memento
```

### 2. Minimal configuration (works out of the box)

Restart the profile to use defaults, or override write policy, budgets, or language in your profile patch:

```yaml
- insert:
    - id: dsh-memento
      name: dsh-memento
      config:
        enabled: true
        writePolicy: ask
        language: en
        budgets:
          user:
            userGlobal: 2000
```

### 3. Verify in a session

Run `/memory budgets` to inspect the four-layer character budgets, or ask the model to call `memory_recall` to retrieve saved project conventions.

## Configuration

| Key | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | Enables the `ctx.memory` service, tools, and snapshot injection. |
| `panel.enabled` | `true` | Mounts the Web UI `shell.overlay` Memory drawer. |
| `dbPath` | `""` | Custom store path; defaults to `$DSH_HOME/dsh-memento/memory.db` when empty. |
| `budgets.user.userGlobal` | `2000` | Hard character cap for the `user` track `user-global` scope (configurable per track/scope). |
| `writePolicy` | `ask` | In-service approval policy: `ask` (prompt per write), `auto` (persist directly), or `off` (read-only). |
| `language` | `en` | UI, command, and prompt locale (e.g. `en` / `zh`). |
| `retrieval.vector` | `false` | Enables optional vector retrieval (requires an embedding provider such as `./embedding-openai`). |

## Tools, Commands & Safety Boundaries

- **Model tools**: `memory` (create, update, remove, consolidate, curate under `writePolicy` and hard budgets) and `memory_recall` (read-only, marked `isConcurrencySafe`, supports `recall.taskAware`).
- **Slash command**: `/memory` supports `list`, `query`, `add`, `remove`, `consolidate`, `curate`, `proposals`, `budgets`, `audit`, `export`, `import <path>`, and `adapters`.
- **Security & privacy**: Local SQLite store uses `0600` permissions with zero default network egress; `dsh-memento-mcp` is read-only by default; batch imports run through `BatchImportApprovalWindow` without bypassing budgets or audit logs.

## Further Reading & License

- Architecture & protocol: [ARCHITECTURE.md](ARCHITECTURE.md) · [docs/protocol-v1.md](docs/protocol-v1.md) · [docs/adapters-guide.md](docs/adapters-guide.md)
- Details & changelog: [docs/DETAIL.md](docs/DETAIL.md) · [CHANGELOG.md](CHANGELOG.md) · [PRIVACY.md](PRIVACY.md)
- License: Released under the [Apache License 2.0](LICENSE).
