# Memento (`dsh-memento`)

Cross-session local memory for DeepSeek Harness with **hard character budgets, approval-gated writes, full auditability, and KV-cache-safe snapshot injection**.

## Trust & Resource Footprint

| Dimension | Specification |
| :--- | :--- |
| Model tool overhead | Only 2 tools registered (`memory`, `memory_recall`) |
| Prompt cache behavior | Default `frozen` snapshot injection preserves system-prompt KV Cache |
| Local storage | Built-in `node:sqlite` (WAL, `0600`, `$DSH_HOME/dsh-memento/memory.db`) or optional JSON |
| Permissions | No network egress, no subprocess/shell, no credential access; hot-reload ready |
| Surfaces | Web overlay drawer + CLI `/memory` commands + read-only stdio MCP (`dsh-memento-mcp`) |

![dsh-memento interface preview](docs/assets/dsh-memento-hero-real.png)

## Why Memento Instead of Ad-Hoc Notes

- **Hard character budgets prevent prompt bloat**: Entries are partitioned across two tracks (`user` / `agent`) and two scopes (`user-global` / `workspace`), isolated by `agentPreset`. Default limits are 2,000 chars per `user` scope and 4,000 chars per `agent` scope; writes beyond the cap fail with `BUDGET_EXCEEDED` instead of silently bloating every turn.
- **Approval gate with prompt-injection & secret escalation**: Supports `writePolicy` (`ask` / `auto` / `off`). Even under `auto`, built-in static inspection automatically escalates writes containing instruction-like prompt injections or credential patterns (private keys, `AKIA...`, `ghp_...`, `sk-...`, `AIza...`, JWTs) to human approval without mutating the text.
- **Cache-friendly snapshots + on-demand recall**: The initial session assembly freezes a bounded summary snapshot so prefix caches stay warm; long-tail details are fetched only when needed via the concurrency-safe read-only `memory_recall` tool.
- **Auditable and portable**: Every mutation is logged for replay/audit, and `dsh-memory-protocol` v1 supports JSON export/import plus adapters for `mem0`, `hermes-memory-md`, and `claude-code-memory-md`.

![dsh-memento architecture and data flow](docs/assets/dsh-memento-flow-v5-light.svg)

## Quick Install

### Option 1: DSH Official Market (Recommended)

Open **Discover** in DeepSeek Harness, search for `dsh-memento` or `Memento`, and click **Install**. The plugin activates via hot-reload without restarting the host.

### Option 2: CLI

```bash
dsh plugin --profile web add dsh-memento
```

Run `/memory budgets` in any session to verify the local store and four-bucket limits:

```text
Budget usage:
- user/user-global: 412/2000
- user/workspace: 680/2000
- agent/user-global: 920/4000
- agent/workspace: 1450/4000
```

## Core Capabilities

### Slash Commands (`/memory`)

- `/memory list` and `/memory query <word>`: Inspect stored memories across tracks and scopes.
- `/memory add <text>` and `/memory remove <substring>`: Manually add or remove entries (`AMBIGUOUS_MATCH` blocks accidental deletion when multiple entries match).
- `/memory consolidate <substring...> => <new text>`: Merge fragmented entries into one concise fact to reclaim budget.
- `/memory proposals`, `curate`, `budgets`, `audit`: Review queued proposals, run curation analysis, inspect budget usage, and read the audit trail.
- `/memory export`, `/memory import <path>`, `/memory adapters`: Back up to JSON or import from external memory formats under a single batch approval window.

### Web Drawer & Read-Only MCP

- **Web Memory Drawer**: Built-in `shell.overlay` panel showing all four scopes, budget bars, and audit entries.
- **Stdio MCP Server**: Ships `dsh-memento-mcp` in strict read-only mode by default; opt into proposal writes only by setting `DSH_MEMENTO_MCP_PROPOSE=1`.

## Minimal Configuration

Works out of the box with zero configuration. Customize `cordis.patch.yml` when needed:

```yaml
plugins:
  dsh-memento:
    writePolicy: ask          # ask | auto | off
    snapshotRefresh: frozen   # frozen | live | delta
    language: en
    budgets:
      user:
        userGlobal: 2000
        workspace: 2000
      agent:
        userGlobal: 4000
        workspace: 4000
```

## Security & Privacy Boundary

- All memory data stays local in `$DSH_HOME/dsh-memento/memory.db` (`0600` permissions); nothing is sent over the network.
- Declares only `tools:register`, `system-prompt:write`, and `sessions:write`—no network egress, no shell/subprocess execution, and no credential reads.
