# dsh-memento

[![npm version](https://img.shields.io/npm/v/dsh-memento?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-memento)
[![CI status](https://img.shields.io/github/actions/workflow/status/PerryLink/dsh-memento/ci.yml?branch=main&label=CI&style=flat-square&labelColor=2B3245)](https://github.com/PerryLink/dsh-memento/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-3366CC?style=flat-square&labelColor=2B3245)](LICENSE)
[![npm downloads](https://img.shields.io/npm/dm/dsh-memento?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-memento)
[![dshfind downloads](https://dshfind.com/api/badge/PerryLink/dsh-memento?metric=downloads)](https://dshfind.com/plugins/PerryLink/dsh-memento?ref=badge)

**Let models remember what matters across sessions while every write passes an approval gate and leaves a reconstructible audit trail.**

A type-safe `ctx.memory` capability seam and local SQLite provider (`node:sqlite`, WAL, `0600`, default `$DSH_HOME/dsh-memento/memory.db`) for DeepSeek Harness: ships `memory` and `memory_recall` tools, frozen system-prompt snapshot injection, hard per-layer character budgets across 2 tracks × 2 layers × `agentPreset`, and a read-only (opt-in propose) stdio MCP server `dsh-memento-mcp`.

<!-- automd:compat -->
> Compatibility: DSH `>=0.4.0-rc.1 <0.5.0-0` · Node `^24.22.3 || >=26.13.1` · License `Apache-2.0` · Last verified `dsh-v0.4.0-rc.1` (2026-12-24)
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> npm total downloads: **32,702** (2026-08-14 to 2026-12-21, [official API](https://api.npmjs.org/downloads/point/2026-08-14:2026-12-21/dsh-memento); raw npm count incl. CI/mirrors/bots)
<!-- /automd:npm-downloads -->

[简体中文](README.md) · [English](README-en.md)

```sh
dsh plugin --profile web add dsh-memento
```

![Real screenshot of dsh-memento Memory drawer in DeepSeek Harness Web UI showing entries across four layers, character budget bars, and audit tail](docs/assets/dsh-memento-hero-real.png)

*Real screenshot (2026-12-13, DSH `dsh-v0.3.0-rc.1` Web UI, 1440×900): Memory drawer displaying 5 entries written via `/memory`, layer budget bars, and audit tail; settings page screenshot at [docs/assets/dsh-memento-settings-real.png](docs/assets/dsh-memento-settings-real.png).*

*Community plugin, not affiliated with DeepSeek. Canonical repository: <https://github.com/PerryLink/dsh-memento> ([Gitee mirror](https://gitee.com/perrylink/dsh-memento)).*

## What it is

`dsh-memento` provides a **bounded, auditable, portable, permissioned** local memory seam for DeepSeek Harness: `user` and `agent` tracks × `user-global` and `workspace` layers × `agentPreset` isolation, each enforced with hard character budgets. The 0.6.x line adds `snapshotRefresh` (`frozen` / `live` / `delta`), `recall.taskAware`, the `ctx.memory.propose()` bus, `sharedUserGlobals`, optional `storageBackend: 'json'`, and a `shell.overlay` drawer; 0.7.0 adds a zero-DSH-dependency `BatchImportApprovalWindow` (`lib/batch-import.mjs`) for bounded single-approval batch imports. Its design draws lessons from [Claude Code `CLAUDE.md`](https://code.claude.com/docs/en/memory) (layered plain-text transparency), [Codex `AGENTS.md`](https://developers.openai.com/codex/cli/agents-md) (workspace-scoped automatic injection), and Hermes `memory.md` (enforcing write approval inside the service rather than at the tool layer).

![dsh-memento architecture diagram showing session writes passing budget checks and the in-service approval gate into memory.db, frozen snapshot injection on next session assemble, and read-only MCP access](docs/assets/dsh-memento-flow-v5-light.svg)

*Architecture: writes pass budget checks and the in-service approval gate (`writePolicy` `ask`/`auto`/`off`) into `$DSH_HOME/dsh-memento/memory.db`; the next session's first assemble injects a frozen snapshot (`order: -50`); the MCP endpoint is read-only by default.*

## Quick start

1. **Install** (npm recommended; zero build step; restart profile to activate):

   ```sh
   # npm channel (recommended)
   dsh plugin --profile web add dsh-memento
   # git channel (latest main; equivalent to git+https://github.com/PerryLink/dsh-memento.git)
   dsh plugin --profile web add github:PerryLink/dsh-memento
   ```

2. **Minimal configuration** (works out of the box; example makes write policy and budgets explicit):

   ```yaml
   - insert:
       - id: memento
         name: dsh-memento
         config:
           writePolicy: ask
           budgets:
             user:
               userGlobal: 2000
               workspace: 2000
             agent:
               userGlobal: 4000
               workspace: 4000
   ```

3. **Verify and uninstall**:

   ```sh
   # macOS / Linux
   dsh --profile web --dump-config | grep -A3 'id: memento'
   # Windows PowerShell
   dsh --profile web --dump-config | Select-String 'id: memento' -Context 0,3
   # In session: /memory budgets and /memory list
   # Uninstall: dsh plugin --profile web remove dsh-memento (keeps local DB and session logs)
   ```

### Runtime overhead and permissions snapshot

| Dimension | Details |
|---|---|
| Mounted surfaces | `memory` and `memory_recall` tools, `/memory` command, `shell.overlay` read-only drawer, Settings section, and `dsh-memento-mcp` stdio server |
| Declared permissions | `harness:tool`, `filesystem:read`, `filesystem:write`, `network:none`, `subprocess:none`, `credentials:none` |
| Routes and boundary | Three read-only panel routes (`/api/memento/entries\|audit\|proposals`) enforce `auth: 'required'`; every write passes the in-service approval gate |
| Network and deps | Core plugin has zero network, zero credentials, and zero telemetry (optional `dsh-memento/embedding-openai` is only imported by external companions); uses built-in `node:sqlite` with zero native compilation |

### Install from DSH Desktop Market

Browse all PerryLink plugins in DSH Desktop Market: **Market → Sources → Add Source → paste** `https://perrylink-dsh-catalog.perrylink.workers.dev/catalog-source.json` **→ Select**. Installation still goes through npm identity verification and your confirmation.

## Core capabilities

- **Unbypassable in-service approval gate**: Every write path (`add` / `replace` / `remove` / `seed`) runs through the approval waterfall inside `ctx.memory`; `writePolicy` (`ask` / `auto` / `off`) is hidden from the model, payloads carry the full text being modified, and denied writes are audited.
- **Memory is data, not instructions**: Frozen snapshots declare explicit data boundaries and render `[source:...] [scope:...]` tags; `writePolicy: auto` trusts only `dsh-memento`, `command`, and `proposal` by default while escalating tool/external writes or injection/secret patterns to human approval.
- **Hard character budgets and loud errors**: Enforces strict per-track, per-layer caps and returns structured `BUDGET_EXCEEDED` or `AMBIGUOUS_MATCH` errors rather than silently truncating.
- **Adaptive audit trail**: Snapshots enter `system/message` verbatim; writes are reconstructible from `approval/asked` + `approval/decided` plus the plugin audit table, with `/memory audit` reporting host session-event status.

### Tools, commands, and MCP server

| Surface | Type | Description |
|---|---|---|
| `memory` | Tool | `add` / `replace` / `remove` / `consolidate` / `query` / `propose` with Save/Skip guidance |
| `memory_recall` | Tool | Bounded memory search plus recent visible session-history snippets (excludes chain-of-thought) |
| `/memory` | Command | `list` · `query` · `add` · `remove` · `consolidate` · `curate` · `proposals` · `budgets` · `audit` · `export` · `import <path>` · `adapters` |
| `dsh-memento-mcp` | stdio MCP | NDJSON JSON-RPC 2.0; read-only `memory_search` / `memory_stats` by default; `DSH_MEMENTO_MCP_PROPOSE=1` enables `memory_propose` |
| Web drawer & Settings | Client | `shell.overlay` read-only drawer (browse/search/budgets/audit) + live `.volatile()` settings |

External MCP clients (such as Claude Desktop or Codex) can run `npx -y dsh-memento-mcp` with `DSH_MEMENTO_DB_PATH` (default `$DSH_HOME/dsh-memento/memory.db`) for read-only search.

### `dsh-memory-protocol` v1 and adapters

Implements the open [docs/protocol-v1.md](docs/protocol-v1.md) cross-plugin contract and conformance suite, plus built-in pure-data adapters (`mem0`, `hermes-memory-md`, `claude-code-memory-md`) via `ctx.memoryAdapters` — see [docs/adapters-guide.md](docs/adapters-guide.md).

### Examples

Observed success (`memory_stats` on `dsh-memento-mcp`):

```json
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"memory_stats","arguments":{}}}
```

```json
{"total":3,"namespaces":[{"track":"agent","scope":"user-global","count":1},{"track":"agent","scope":"workspace","count":1},{"track":"user","scope":"workspace","count":1}]}
```

Observed failure branch (`memory_search` without `query`):

```text
{"jsonrpc":"2.0","id":10,"result":{"content":[{"type":"text","text":"invalid arguments: query must be a non-empty string"}],"isError":true}}
```

## Configuration

All settings are Schemastery `Config` fields that fail loud on load when invalid. Every key except `enabled` is `.volatile()` and editable live in DSH Settings (namespace `memento`).

Most-used keys:

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master toggle; `false` removes all services, tools, snapshots, commands, and panel |
| `panel.enabled` | `true` | Show or hide the floating Web panel button |
| `dbPath` | `''` → `$DSH_HOME/dsh-memento/memory.db` | Local SQLite path (absolute or relative to `$DSH_HOME`) |
| `budgets.user.userGlobal` | `2000` | Hard character budget for `user` / `user-global` |
| `writePolicy` | `'ask'` | Default write policy: `ask` / `auto` / `off` (hidden from model) |
| `language` | `'en'` | Language for model-visible text and command output: `en` / `zh` |
| `retrieval.vector` | `false` | Semantic recall toggle; degrades gracefully to substring when no provider is present |

See [docs/configuration.md](docs/configuration.md) for all **26 baseline keys + 0.6.0 additions** (including `commandListLimit`, `commandAuditLimit`, `snapshotRefresh`, and `storageBackend`) and profile patch examples.

## FAQ

### Where are memories stored, and do they leak into session logs?

Memories live locally in `$DSH_HOME/dsh-memento/memory.db` (`node:sqlite`, WAL, POSIX `0600`) with zero network and zero credentials. Only the frozen snapshot text injected into the prompt enters `system/message` for auditability; the database itself never leaves your machine, and uninstalling preserves it.

### Does auditing break when the host does not recognize `memory/*` session events?

No. The adaptive gate stays closed so sessions remain loadable, while `approval/asked` + `approval/decided` pairs and the plugin `audit` table carry full write auditability and `/memory audit` notes the host status explicitly.

### Will it conflict with other plugins?

No. Tools are namespaced, the four service keys (`memory`, `memoryAdapters`, `memoryEmbedding`, `memoryRetrieval`) are non-core, the drawer mounts in the public `shell.overlay` slot, and no globals or built-in rows are mutated.

### Does it silently truncate when full, and what is the overhead?

Never. Full layers throw structured `BUDGET_EXCEEDED` errors. The provider is a single-connection local synchronous SQLite store with zero model calls, and frozen snapshots render once per session for prompt-cache stability.

## Security boundaries

- **Public seams only**: Consumes `tools`, `systemPrompt`, and the official approval seam without patching host internals.
- **Zero network and zero credentials in core**: Local `0600` SQLite store; the optional `dsh-memento/embedding-openai` factory is never imported by the core plugin and only runs if a user installs a companion and sets `retrieval.embeddingId`.
- **Fail loud**: Corrupt DBs, newer schemas, or out-of-range edits fail immediately.
- **One process, one DB**: Concurrent processes sharing `$DSH_HOME` follow SQLite last-writer-wins locking.
- **Poisoning defenses**: Explicit data-boundary headers, `[source:...] [scope:...]` tags, `auto` trusted-source allowlist, and best-effort injection/secret escalation to human approval.

## Permissions & data

- **Declared permissions**: `harness:tool`, `filesystem:read`, `filesystem:write`, `network:none`, `subprocess:none`, `shell:none`, `python:none`, `credentials:none`.
- **Storage**: Local `$DSH_HOME/dsh-memento/memory.db` (or optional `memory.json`).
- **Telemetry**: None. No analytics, accounts, or data transmission to PerryLink — see [PRIVACY.md](PRIVACY.md).

## Known limitations

- **`memory/*` session events await host registry support**: Once supported, the adaptive gate enables emission automatically.
- **`ask` requires an answerer**: Without a UI/ACP answerer, writes fail closed (use `unattendedWrites` explicitly for headless setups).
- **Best-effort injection detection**: Escalates obvious patterns under `auto` but is not a sanitizer; source allowlists and the approval gate remain the boundary.
- **No FTS5 index**: Default search uses case-insensitive `instr` substring matching (CJK-safe).

## Interoperability

- **Zero namespace collisions**: Provides only `memory`, `memoryAdapters`, `memoryEmbedding`, and `memoryRetrieval`; panel routes use a dedicated prefix with `auth: 'required'`.
- **Approval waterfall delegation**: Listens on `approval/request` with strict `next()` delegation so sibling plugins are never starved.
- **Static verification**: Verified against DSH `0.4.0-rc.1`; `dsh-plugin-doctor` K10–K13 all `pass`.

## Compatibility

| Dimension | Status |
|---|---|
| Harness | DeepSeek Harness `>=0.4.0-rc.1 <0.5.0-0` (last verified `dsh-v0.4.0-rc.1`, 2026-12-24; see [docs/compatibility.md](docs/compatibility.md)) |
| Node | `^24.22.3 \|\| >=26.13.1` (built-in `node:sqlite`) |
| Platform | Windows / macOS / Linux (zero native compilation) |
| Model | Any |

## Development & ecosystem

```sh
npm install
npm test
npm run lint && npm run test:conformance
npm run typecheck:ci && npm run check:client
npm run check:coverage && npm run check:readmes
npm run verify:self-contained && npm run verify:artifacts
```

Topics: `dsh`, `dsh-plugin`, `deepseek-harness`, `memory`, `agent-memory`, `approval`, `audit`, `sqlite`, `cordis`

- Mirrors & distribution: [Gitee mirror](https://gitee.com/perrylink/dsh-memento) · [dshfind page](https://dshfind.com/plugins/PerryLink/dsh-memento) · [DSH Market](https://dsh.market/) · `dsh1024` ([deepseek1024.com](https://deepseek1024.com))
- Quality & guide: [OpenSSF Scorecard](https://securityscorecards.dev/viewer/?uri=github.com/PerryLink/dsh-memento) · [dsh-plugin-doctor](https://github.com/PerryLink/dsh-plugin-doctor#verified-徽章) · [Ecosystem Field Guide](https://perrylink.github.io/dsh-plugin-guide/)

## Family & credits

Part of the [PerryLink](https://github.com/PerryLink) DeepSeek Harness plugin family — see [docs/family.md](docs/family.md) for the full catalog. Thanks to [@alone-tree](https://github.com/alone-tree), [@zzproc](https://github.com/zzproc), [@Niuniu-Sir](https://github.com/Niuniu-Sir), and [@alex-debap](https://github.com/alex-debap) for product design, settings UX, and bug fixes.

Licensed under [Apache License 2.0](LICENSE).
