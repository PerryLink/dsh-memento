# Changelog

## [Unreleased]

## [0.7.2] - 2027-01-02

- Docs: standardize the 11-language READMEs, market docs, and documentation gate.
- Release: patch version bump.

## [0.7.1] - 2026-12-31

- Docs: standardize 11-language READMEs with version-sync lines and upgrade `scripts/verify-readmes.mjs` to 11 languages with JSDoc annotations for checkJs.
- Packaging: remove the conflicting `network:egress` permission, add `0.4.1-alpha.1` compatibility, and align `pnpm run check`.

## [0.7.0] - 2026-12-31

- Feature: add zero-DSH-dependency `BatchImportApprovalWindow` (`lib/batch-import.mjs`) for bounded single-approval batch memory imports.

## [0.6.9] - 2026-12-24

- Compatibility: align with DeepSeek Harness 0.4.0-alpha.1 (`dsh-v0.4.0-alpha.1`); refresh devDependencies/toolchain pins, append-only peer/engines clauses, and the five-language README verification stamps.

## [0.6.8] - 2026-12-24

### Changed

- test(compat): reject boolean 3rd arg on ctx.on in mock-ctx for DSH 0.4.0+
- style(theme): adapt client UI to DSH dark mode (--dsw-alias-* tokens)

## [0.6.7] - 2026-12-23

- Maintenance release: sync the latest repository state, metadata and documentation.

## [0.6.6] - 2026-12-21

- Maintenance release: sync the latest repository state, metadata and documentation.

## [0.6.5] - 2026-12-20

- Add v2 modules, tests and main-entry wiring.

## [0.6.4] - 2026-12-19

### Fixed

- Windows CI: the scope/MCP tests now compare the platform-normalized workspace key (`path.resolve` plus lowercase on `win32`) instead of hard-coding POSIX paths, and the MCP test closes its store handles before removing the temp directory.

### Docs

- README: document the bounded, auditable, portable, permissioned positioning and add explicit no-telemetry statements to all five READMEs.

## [0.6.3] - 2026-12-18

- **修复发布锁文件**：同步 `package-lock.json` 至 DSH `0.3.0-rc.4` 依赖（含 `@deepseek-ai/cordis` 4.2.1 等）；上一版本 `0.6.2` 的发布工作流因 `npm ci` 锁文件与 `package.json` 不一致而失败、未发布 npm；本版为修正后的补发版本。

## [0.6.2] - 2026-12-18

- Compatibility: verify against DeepSeek Harness 0.3.0-rc.4 and refresh the README verification stamps; devDependencies/toolchain pins are aligned to 0.3.0-rc.4 (engines.dsh/peers only append >=0.3.0-0 <0.4.0-0 where the previous range did not already admit it).

## [0.6.1] - 2026-12-17

### Changed

- Rebaseline to DeepSeek Harness 0.3.0-rc.3 (Cordis 4.2.1): refresh devDependencies, compatibility list, compat matrix, docs and both lockfiles.
- Declare `system-prompt:write`, `sessions:write` and `network:egress` capabilities plus the `prompt-modification` label; document the injected credential-resolver boundary. No runtime behavior changes.

## [0.6.0] - 2026-12-15

### Added

- **Dynamic memory context.** `snapshotDelivery` (`system` | `context`), `snapshotRefresh` (`frozen` | `live` | `delta`), `snapshotContextOrder` and `snapshotDeltaMaxChars` make the frozen baseline optional and let `delta` mode append runtime-context changes since the baseline. Opt-in `recall.taskAware` records the current user prompt on `agent/pre-step` and injects bounded, deterministic suggestions for entries not in the baseline (`taskRecallLimit` / `taskRecallMaxChars`); suggestions are marked seen per session, bump recall counts and write a `task-recall` audit row.
- **Proposal bus and schema v5.** Public `ctx.memory.propose()` plus the Cordis `memory/changed` event; MCP `memory_propose` (opt-in via `DSH_MEMENTO_MCP_PROPOSE=1`, bounded by `DSH_MEMENTO_MCP_MAX_PENDING` / `DSH_MEMENTO_MCP_MAX_CHARS`); proposals now carry `tags`, `action` (`add` | `replace` | `remove`), `targetId` and `targetVersion`, with approval executing the corresponding gated write; opt-in event sources `proposals.sources.goal` / `teamTask` / `workflow` / `feedback`.
- **Shared and multi-agent scope.** `sharedUserGlobals` writes user/user-global entries to the shared agentKey; `recall.historyScope` (`workspace` | `global`) and `recall.historyAgents` (`all` | `current`) control history recall. Snapshot group headers now show the all-agent total alongside the visible usage when they differ.
- **Retrieval, IDs and provenance.** Embedding and retrieval providers may be async; `VectorRetriever` caches entry vectors by id/version/text; `retrieval.embeddingId` selects the embedding provider (a late-registered provider takes over immediately and degradation on unregister is automatic). `memory` query supports `tags` and `id`; `replace`/`remove` support `id` + `expectedVersion` and return `VERSION_CONFLICT`; query/recall expose `version` and `sessionId`; `includeId` renders IDs/versions on demand. Optional real provider helper: `dsh-memento/embedding-openai` (OpenAI-compatible and Ollama response shapes; credentials resolved by the companion, never stored in memento config).
- **Optional JSON backend.** `storageBackend: 'json'` persists entries/proposals/audit as one JSON document while keeping SQLite query/transaction/version semantics in memory; `dbPath` defaults to `$DSH_HOME/dsh-memento/memory.json`; MCP can search it read-only and queue proposals on it.
- **Client lifecycle and readiness.** The floating panel is mounted through the `shell.overlay` slot with lifecycle cleanup (no permanent `document.body` node or window listeners), uses DSH theme tokens, resolves `/api/memento/*` relative to `document.baseURI`, waits for late settings services and exposes the new config fields. Tool `memory_recall`/`memory` output schemas remain strict.

### Changed

- Compatibility metadata and dev pins move to DSH `0.3.0-rc.2`; engine/peer ranges stay append-only. Five-language READMEs, protocol docs, and `docs/compatibility.md` are updated.
- JSON store schema v5 adds proposal tags/action/target columns; SQLite migration is idempotent and preserves existing rows with `action='add'`.

### Fixed

- Manual/programmatic proposals now carry the current workspace/agent scope; `memory action=propose` and `/memory proposals capture` share the same public service path.
- Client settings focus/read-only races are eliminated by re-resolving settings services; panel fetches work under a mount prefix.

## [0.5.43] - 2026-12-15

### Fixed

- Docs/assets: refreshed README hero and flow-v5 assets for 0.5.43.
- Security, correctness, documentation, and DSH 0.3.x compatibility fixes from the 2026-12-14 audit; peer dependencies and docs aligned to the 0.3 line.

## [0.5.42] - 2026-12-15

- **Read-path isolation: `memory action=query` is scoped by workspace key.** Session-facing reads (`memory` tool and `memory_recall`) now pass both `agentKey` and `workspaceKey`; the provider accepts an optional `workspaceKey` filter with the snapshot visibility rules (`user-global` always visible, `workspace` only for the session cwd). Management views (panel, `/memory` command) remain unfiltered by design.
- **Schema migrations are atomic and self-healing.** New-database creation and every migration step run inside one transaction; a consistent pre-migration backup (`VACUUM INTO` → `memory.db.bak-vN`, WAL frames included) is written first. `CREATE TABLE/INDEX IF NOT EXISTS` plus per-column checks make reruns after a partially applied migration idempotent instead of hitting `duplicate column name` → `STORE_CORRUPT`.
- Marketplace compatibility metadata now declares `0.2.2-rc.5` and `0.2.3-alpha.4`.
- Compatibility: declare DeepSeek Harness 0.2.3-alpha.4 support (>=0.2.3-0 <0.3.0-0 in engines.dsh and every @deepseek-ai/dsh-* peer range) and refresh README verification stamps.
- **The test harness and scripts run on the 0.2.3-alpha.4 service graph.** devDependencies move to `0.2.3-alpha.4`, cordis `4.2.0-alpha.3`, and loader/include `1.2.0-alpha.3`; the real Loader composition mounts the `session-store` / `session-data-persisted` / `session-projection` rows, `@deepseek-ai/dsh-tool-registry-native` replaces the removed `dsh-tool-executor-native`, and the runner publishes a live Session through the R6 `ArraySessionData` → `sessions.prepare` → `enter`/`announce` sequence. `ctx.tools.schemas()` becomes `ctx.tools.getAll()`.

### Fixed

- Docs: add the missing `current version` line to README-es/pt/hi (`0.5.41`, matching `package.json`).

## [0.5.41] - 2026-12-13

### Changed

- **Real screenshot hero.** The five READMEs now show `docs/assets/dsh-memento-hero-real.png` — a real 1440×900 screenshot of the plugin's floating Memory drawer in the DeepSeek Harness `dsh-v0.3.0-rc.1` Web UI (2026-12-13), with five entries written by real `/memory` commands, the per-layer budget bars and the audit tail; the same capture also ships a real settings-section screenshot (`docs/assets/dsh-memento-settings-real.png`). `capture.json`/`screenshots.json` switch to `"real": true` and record the capture command, selectors, assertions and the read-only settings surface; the previous dual-theme webp banners remain archived in `docs/assets/` as illustrative mockups. No code/API change.

## [0.5.40] - 2026-12-13

### Added

- **Unattended writes (opt-in) and approval-posture diagnostics.** New `Config.unattendedWrites` (default `false`) self-approves memory writes at the plugin layer (auto→allow, off→reject, ask→fail closed) without the approval seam, for `ApprovalPolicy=never` / headless runs where no approval prompt can appear. When the session's approval posture is `never` and unattended writes are off, the write now fails with a `WRITE_DENIED` message that names the cause and the exact remedy (`unattendedWrites: true` or the `auto` permission preset) instead of a generic `rejected`. The decision lives in `lib/gate.mjs` (`decideUnattendedWrite`) inside `MemoryProtocolCore`; `writePolicy` still wins, every unattended write is audited (`unattended-writes-enabled` on enable), and SEC-2 content inspection still fails closed on instruction-injection/secret shapes (no human available to escalate to).
- **多词查询匹配（检索升级）。** 新增零依赖 `lib/query.mjs`（`tokenizeQuery` / `countOccurrences` / `matchQuery` / `scoreEntry`）。`store.queryEntries` 与 `SubstringRetriever` 对多词查询改为「全部词项出现（AND，顺序无关）+ 词频/短语相关性排序」，修多词短语词序不同或词不紧邻时的失手；单词/空/纯标点查询仍走原大小写不敏感子串语义（零回归）。CJK 连续段整体作一个词项（避免逐字切分噪声）。不用 FTS5 的理由见 ARCHITECTURE 决策 10 / 18。
- **记忆整理器（curator，只读分析）。** 新增零依赖 `lib/curator.mjs`（`analyzeCuration` / `normalizeText` / `similarity`）：按层分组用字符 bigram Jaccard 识别（近）重复与疑似冲突簇（保留价值最高者为正文、其余取代），标记 `recallCount=0` 且超过 90 天的陈旧条目，并在某层字符用量达预算 90% 时给出预算压力整理建议。新增 `/memory curate` 命令输出**只读**整理计划（dry-run，绝不改库）；真正落盘仍走既有 `/memory consolidate` / `/memory remove`（审批门）。遵守预算不变量「写满必须报错、绝不静默截断、绝不自动压缩」；文本完全相同的重复条目无法用唯一子串定位，标为需人工。见 ARCHITECTURE 决策 19。
- **Manual/programmatic proposal capture, decoupled from native auto-compaction.** The `memory` tool gains a `propose` action and `/memory proposals capture <text>` adds a command path, both queuing a `kind: "manual"` pending proposal that is approved/dismissed through the existing approval gate — usable where native auto-compaction is unavailable (e.g. behind billion-context, which disables it). Unlike the compaction auto-capture path (silent drop when the queue is full), manual capture fails loudly on disabled / empty / full. Proposals are not written to memory until approved.

### Changed

- **Documented the new `unattendedWrites` key** in all five READMEs and added ARCHITECTURE decision 17 explaining the opt-in posture and why the `never`-diagnostic layer is safe to merge independently of the self-approval behaviour.
- `memory` 工具与 `memory_recall` 的 `query` 语义文案（中英）更新：单词=子串；多词=全部出现、顺序无关。
- `/memory` 命令用法文案新增 `curate` 子命令（中英）；`unknownVerb` 提示同步。

## [0.5.39] - 2026-12-13

### Changed

- Image assets are now labelled as **Illustrative mockup** (frames rendered from real command output, not screenshots): README captions/alt text were corrected, and `capture.json`/`screenshots.json` record the illustrative flag. No code/API change.

## [0.5.38] - 2026-12-13

### Changed

- README language filenames switched from `README.<lang>.md` to `README-<lang>.md` so the npm package page selects `README.md` (npm takes the alphabetically last `README*` file). Five-language switch links, `package.json#files`, and packaging checks were updated accordingly. No code/API change.

## [0.5.37] - 2026-12-12

- Compatibility: verify against DeepSeek Harness 0.3.0-rc.1 and refresh the five-language README verification stamps; declared ranges are aligned to 0.3.0-rc.1 (engines.dsh/peers only gain >=0.3.0-0 <0.4.0-0 where the previous range did not already admit it).

## [0.5.36] - 2026-12-12

- Compatibility: verify against DeepSeek Harness 0.3.0-alpha.1 and refresh the five-language README verification stamps; declared ranges are aligned to 0.3.0-alpha.1 (engines.dsh/peers only gain >=0.3.0-0 <0.4.0-0 where the previous range did not already admit it).

### Security

- **SEC-2: memory content is data, not instructions, and `auto` is scoped to trusted sources.** The frozen snapshot now opens with an explicit data-boundary statement and tags every entry and pending proposal with `[source:<id>] [scope:<user-global|workspace>]`; source labels are sanitised so a crafted source cannot forge extra entries. `writePolicy: auto` (global or `track/scope`) now auto-approves only `dsh-memento`, `command`, and `proposal`; `memory-tool`, `web`, `claude`, adapter, and `mixed` sources fall back to `ask`. `writePolicies['source:<name>'] = 'auto'` remains the explicit per-source trust opt-in. `seed` approval payloads now carry the batch source (`source:<id>` or `source:mixed`), so external/mixed batches cannot ride a global `auto`. A new best-effort content check (`lib/inspect.mjs`) escalates obvious instruction-override / role-override / `system:` / chat-template / known-secret shapes from `auto` to human review; it never rewrites or rejects the text. The default `ask` policy is unchanged.

### Changed

- **Systemic release hygiene.** `engines.dsh` is now the single tested range `>=0.2.2-0 <0.3.0` (the old append-only tail admitted the untested 0.3/0.4 lines) and `engines.node` follows the host: `^24.22.3 || >=26.13.1`. `compat.yml` matrix-tests DSH `0.2.2-rc.5` (npm latest) and `0.2.3-alpha.4` (npm alpha) on Node 24. Added `scripts/check-version-sync.mjs` (`check:version`) and `scripts/check-published.mjs` (`check:published`); the README version stamps now match `package.json` 0.5.35. Peer `@deepseek-ai/dsh-*` ranges are intentionally left as-is (the host only gates on `engines.dsh`).

## [0.5.34] - 2026-11-22

### Changed

- Marketplace display metadata: icon, localized title/description, author.

## [0.5.33] - 2026-11-22

- Compatibility: declare DeepSeek Harness 0.2.3-alpha.1 support (>=0.2.3-0 <0.3.0-0 in engines.dsh and every @deepseek-ai/dsh-* peer range) and refresh README verification stamps.

## [0.5.32] - 2026-11-18

### Added

- **The README now carries the video walkthrough.** `docs/assets/dsh-memento-demo.mp4` — a 2 min 23 s narrated run, H.264 (Main @ 4.2) + AAC-LC stereo, 960×544, 1.87 MB — sits behind a click-to-open thumbnail (`docs/assets/dsh-memento-demo-video.png`: the documented terminal still with a play affordance, carrying no language-specific copy so all five READMEs share one asset). All five READMEs carry the block. Neither asset joins the published `files` list: the poster is referenced by absolute `raw.githubusercontent.com` URL, as the PNG and the GIF already were, and the MP4 by both a `github.com/blob` link and a raw direct-download link.

### Changed

- **The video is documented as a file to open, not as inline playback.** Two facts drive the wording, both checked against the hosts rather than assumed: GitHub's HTML sanitizer whitelists no `video`/`source` element, so a `<video>` tag in a README renders as nothing, and `raw.githubusercontent.com` serves `.mp4` as `application/octet-stream`, i.e. a download. The caption therefore says what to do — the thumbnail opens the MP4 file, and *Download raw file* is the fallback if it does not play on the page — rather than promising playback inside the README.
- **The `@alex-debap` credit is restated with the role named.** `0.5.24` introduced the credit; this release names the role (**product manager**), writes out the scope it covers, and drops the version anchor `0.5.24` used. Two claims are narrowed to what the code actually guarantees: the write-approval gate is enforced inside the service so that **no model path** can bypass it — an in-process holder of `ctx.memory` can still reach the store — and the character budgets are hard **per track and per layer**, not per track alone.

## [0.5.30] - 2026-11-05

### Changed

- **Host 0.2.2 line support.** devDependencies move from 0.2.1-rc.2 to 0.2.2-rc.1; cordis `^4.1.0`, cordis-plugin-include `^1.1.0`, cordis-plugin-loader `^1.1.0`, and schemastery `~3.19.0` so one copy resolves against the host vendor set. `pnpm-workspace.yaml`'s load-bearing overrides follow the same line (cordis 4.1.0 / cosmokit 1.9.0 / schemastery 3.19.0). `engines.dsh` appends `>=0.2.2-0 <0.3.0` (append-only timeline) and `engines.node` becomes `^22.19.0 || >=24.9.0`. Both lockfiles are regenerated for the new pins.
- **Composition fixtures mount two services the 0.2.2 line made mandatory.** `@deepseek-ai/dsh-tool-executor-native` (raw batch execution moved behind a pluggable executor) and `@deepseek-ai/dsh-session-projection` (`dsh-user-approval` 0.2.2 injects `sessionProjections`) are added as devDependencies and as rows in the Loader composition fixtures.

### Fixed

- **`scripts/loader-runner.mjs` uses the 0.2.2 batch tool API.** The single `ctx.tools.execute({callId, name, arguments, …})` call becomes `calls: [{type: 'tool-call', id, name, arguments: JSON.stringify(…)}]` with a required `signal`, and the result is read from `batch.results[0]?.result`. The runner now awaits each loaded row with `fiber.await()`: cordis 4.1.0 settles a failed row on the fiber instead of rejecting `loader.await()`, so the invalid-config and default-export negatives keep failing for their real reason.
- **`package-lock.json` regenerated.** CI installs with `npm ci`; the tracked lockfile still described the 0.2.1 line (and an older package version), which no longer matches `package.json` after the bump.

## [0.5.28] - 2026-10-22

### Added

- **The floating entry is draggable and remembers its position (issue #21).** Pointer Events with `setPointerCapture` move `#mem-open`; a drag past 4px persists `{x,y}` in `localStorage` (`dsh.memento.fab.position.v1`), clamps into the viewport with an 8px margin, and re-clamps on `resize` / `orientationchange`. Double-click resets to the CSS default. The click that follows a drag is swallowed, and the suppression clears on the next task so a later click still opens the drawer.

### Fixed

- **Narrow screens no longer put the entry on top of the send button.** Below 640px the default position moves to `bottom: 132px`; once the user drags it, the stored position wins.

## [0.5.27] - 2026-10-18

### Changed

- Add a 1280×720 hero and a 960×540, 4-second terminal GIF rendered from the test run; `screenshots.json` is an object array and `capture.json` records the command.

## [0.5.26] - 2026-10-18

### Changed

- Compatibility: devDependencies to `0.2.1-rc.2`; add `@deepseek-ai/dsh-working-directory`; `dshVersions` includes `0.2.1-rc.2`. The peer range keeps the old-host corridors.

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.25] - 2026-10-12

### Changed

- **Compatibility baseline raised to `0.2.1-alpha.2`** (the newest published host line, `dsh-v0.2.1-alpha.2`, released 2026-10-09). The `@deepseek-ai/dsh-*` dev/test pins move from `0.2.1-alpha.1` to `0.2.1-alpha.2`, `dshWorkshop.compatibility.dshVersions` appends `0.2.1-alpha.2` after `0.2.1-alpha.1`, and `pnpm-workspace.yaml`'s `minimumReleaseAgeExclude` allowlist gains `|| 0.2.1-alpha.2` on 20 package rows — the alpha.2 packages are younger than the release-age window, so pnpm refuses them without the explicit exemption. The declared peer ranges and `engines.dsh` are **unchanged**: the existing `>=0.2.1-0 <0.3.0` clause already admits alpha.2, and nothing was narrowed. Both lockfiles are regenerated for the new pins.
- **No code change was needed, and that is a verified result rather than an assumption.** Every plugin-facing seam this package touches is byte-identical between `dsh-v0.2.1-alpha.1` and `dsh-v0.2.1-alpha.2`: `packages/settings/settings/src/**`, `packages/api/settings-controller/src/**`, `packages/client/ui-settings/src/**` (the whole `configForms` implementation, including `SettingsForms.configure` at `src/index.ts:266` and the write admission at `:377-423`), `packages/client/ui-slots/src/**`, `packages/client/modules/src/**` (the `__ModuleLoader__.load({id, factory})` handshake), `packages/client/store/src/**`, `packages/interaction/user-approval/**` (the approval seam: `request` at `src/index.ts:215`, outcomes at `types.ts:32`, and the `approval/asked` + `approval/decided` audit events at `:225`/`:232`), `packages/core/system-prompt/src/**` (`PromptSection` at `src/index.ts:53`, the synchronous section provider, `SECTION_ORDERS` with order `-50` untouched), `vendor/loader/src/**` (`equalExceptVolatile`, the `loader/volatile-update` commit path), `vendor/schemastery/src/**` (`.volatile()` at `src/index.ts:480-483`), `vendor/cordis/src/**` (`ctx.provide`), `packages/boot/app-boot/src/config-schema/**` and `packages/storage/**` (package.json version bumps only). `SESSION_FORMAT_VERSION` is still 4 and no `v4-to-v5` migration package exists, so a log this package reads is unchanged in shape; `KNOWN_SESSION_EVENT_TYPES` gained exactly one first-party type (`working-directory/change`), so the adaptive audit gate still evaluates `memory/*` as unknown and the audit chain stays on the approval seam plus the plugin's own audit table.
- **Reviewed and deliberately not adopted: alpha.2's `appendPluginRecord`.** It is the first host-side record writer a plugin could use (`appendPluginRecord(session, 'plugin:<name>/*', data)`, self-stamping `ignorable`), but the host's own `packages/core/session/README.md` states that plugins outside the repository must not call it, and the mandatory `plugin:` prefix cannot express this package's declared `memory/added|updated|removed|recalled|snapshot` vocabulary. The once-per-process gate warning in `index.mjs` now names that writer, so the next reader does not conclude the host has no writer at all. Two further non-changes are deliberate: the memory snapshot stays a **`systemPrompt` section** rather than moving to a `PromptContext` — contexts are re-read at every admission refresh (`refreshContext`), which would forfeit the once-per-session freeze — and the loop's removal of the `{{cwd}}` prompt variable cannot bite this package, whose snapshot text resolves no prompt variables and whose `session.header.cwd` read is the sanctioned "original project identity" use.
- Verified on the new line: `npm test` **201/201** (including `composition.test.mjs`, which drives the real vendored Loader through the Include builtin), `npm run typecheck:ci` (published alpha.2 types), `npm run check:coverage`, `npm run verify:artifacts`, `npm run verify:self-contained`, `npm run check:readmes`, `npm run check:lockfile` and `npm run test:conformance` (22/22). Documentation, pins and one console warning string; no behavioural change.

## [0.5.24] - 2026-10-12

### Changed

- **Documentation-only release**, the same shape as `0.5.20`: the package page no longer carries a maintenance-status banner or a rival comparison table — `dsh-memento` is documented as an actively maintained member of the family (34 active of 42), the way every other active plugin is, and the family tables in the sibling repositories state 34 active / 5 frozen / 3 retired with this package's row carrying no status cell. Published deliberately against the usual "release only for an install-breaking defect" rule, because npm serves this README as the package page: a wrong public statement there is a defect of its own. No code, dependency or behaviour change, and existing installs need no migration.
- Credits [@alex-debap](https://github.com/alex-debap) in the Contributors section of all five READMEs, for work that starts at the 0.1.0 conception stage: the seam-not-warehouse thesis, the structurally unbypassable approval gate, the audit guarantee rebuildable from the approval pair plus the plugin audit table, the bounded layered recall model, local-first zero-credential storage, and the public protocol rehearsal with its adapter registry and conformance suite.

  The published tarball differs from 0.5.23 in `README*`, `CHANGELOG.md` and `package.json` only.

## [0.5.23] - 2026-10-10

### Changed

- The README now carries the terminal demo and an animated version of it: the same
  real run, shown assembling line by line. The static image stays as the primary
  one, because a crawler or an assistant can read a PNG and cannot read a GIF.

  Both frames are that plugin's own output — the card is generated by running its
  code over its own fixture, not drawn by hand.

## [0.5.22] - 2026-10-05

### Changed

- Correct the release date in the previous section, which was stamped with the literal string `undefined` by the release stamper. No content or behaviour change; the version is bumped only because npm will not republish an existing version.

## [0.5.21] - 2026-10-05

undefined

## [0.5.20] - 2026-10-05

Adds the versioned five-language **interoperability declaration** to the READMEs: the plugin records, against DSH `0.2.0-rc.2`, every injection point it owns and why none of them collide with another plugin — no tool-name, service-key, slot, HTTP-route, patch-layer or global-mutation overlap, and, for each ordering-sensitive event it listens on, that the listener delegates through `next()` so a shared waterfall chain is never short-circuited. Verified by `dsh-plugin-doctor` K10-K14 (checkset `R0-R8+K1-K14+D0-D3,D9+CC1-CC5/3`). Documentation only; no behaviour change.

## [0.5.19] - 2026-10-04

### Changed

- Host pins move to `0.2.1-alpha.1`; re-verified against that host line. Every `@deepseek-ai/dsh-*` dev/test dependency now pins `0.2.1-alpha.1`, the `dshWorkshop.compatibility.dshVersions` timeline appends `0.2.1-alpha.1`, and the compatibility baseline in every README records the `dsh-v0.2.1-alpha.1` host. The declared host ranges (`engines.dsh` and the `peerDependencies` union) gain the `|| >=0.2.0-0 <0.3.0 || >=0.2.1-0 <0.3.0` clauses: the previous upper bound was `<0.2.0`, which under semver rejects every 0.2.x host, so the probe host itself was not installable. Nothing was narrowed — the `0.1.x` clauses are unchanged, in place and in order.

## [0.5.18] - 2026-09-25

### Changed

- Host pins move to `0.1.7-rc.2`; re-verified against that host line. Every `@deepseek-ai/dsh-*` dev/test dependency now pins `0.1.7-rc.2`, the `dshWorkshop.compatibility.dshVersions` timeline appends `0.1.7-rc.2`, and the compatibility baseline in every README records the `dsh-v0.1.7-rc.2` host. The declared host ranges (`engines.dsh` and the `peerDependencies` union) are deliberately **unchanged** — they already admit `0.1.7-rc.2`, and a range is what the manifest accepts, not what has been tested.

## [0.5.17] - 2026-09-24

### Changed

- Move the `@deepseek-ai/dsh-*` pins from `0.1.7-alpha.2` to `0.1.7-rc.1` and re-verify against that host line. `dshWorkshop.compatibility.dshVersions` records `0.1.7-rc.1` alongside the earlier lines, the five READMEs name `dsh-v0.1.7-rc.1`, and the compat workflow installs the `0.1.7-rc.1` host (`@deepseek-ai/dsh`, `dsh-base`, `dsh-headless`). The declared peer ranges and `engines.dsh` are deliberately **unchanged**: the existing four-clause union already admits `0.1.7-rc.1`, and the family convention keeps the declared range wider than the verified line. `0.1.7-rc.1` carries no plugin-facing seam change over `0.1.7-alpha.2` — the host's core packages differ only in their version fields — so no source or test expectation had to change. `pnpm-workspace.yaml` is deliberately unchanged: its `minimumReleaseAgeExclude` rows are a version-exception list rather than pins, and its `overrides` rows pin `cordis`/`cosmokit`/`schemastery`, not the host line.

## [0.5.16] - 2026-09-23

### Changed

- **Re-verified against the `0.1.7-alpha.2` host; the `@deepseek-ai/dsh-*` host pins move to `0.1.7-alpha.2`.** The `alpha.2` wave removes nothing this plugin consumes: the published type surface of every host package it resolves is either byte-identical to `0.1.7-alpha.1` (`@deepseek-ai/cordis` `4.0.3`≡`4.0.4`, `@deepseek-ai/schemastery` `3.18.3`≡`3.18.4`) or strictly additive (`ToolDefinition.projectContent?`, `ClientModuleLoader.importError()`, six added `dsh-client-locale` keys). The wave's only removals are internals no plugin in this family references — `dsh-subprocess-local` privates and its non-entry `bindManagedProcess`, `dsh-client-web` `assertEntriesActive`, `dsh-app-boot`'s `unhandledRejection` event, `dsh-client-ui-plugin-manager` `apply()`, a refined `dsh-client-ui-primitives` `CodeBlock` signature, and the `diff.files.one`/`diff.files.other` locale key pair. Both rulers therefore stay green on the moved pin: `typecheck` against the checkout, `typecheck:ci` against the published `0.1.7-alpha.2` faces.
- The declared host range is deliberately **unchanged**. It already admits `0.1.7-alpha.2` (`0.1.7-alpha.2` satisfies the `>=0.1.7-0 <0.2.0` clause), and the family convention keeps peer ranges wider than the verified line rather than narrowing them to it; a range is what the manifest accepts, not what has been tested.
- Repo documentation (`AGENTS.md`), the workspace graph pin (`pnpm-workspace.yaml`) and the published-line workflow pins move with the manifest, so no file still claims the previous line.

## [0.5.15] - 2026-09-22

### Changed

- **适配 DeepSeek Harness `dsh-v0.1.7-alpha.1`（设置契约反转）**。`0.1.7` 线删掉了整条 settings 注册面（`installSettingsSection` / `SettingsProvider.installSection` / `SettingsNamespace` / `SettingsScope`，`@deepseek-ai/dsh-settings-file` 整包消失，`dsh-settings` 现在只有 `SettingsForms`），并删掉了客户端的 `ctx.settingsScope` 服务。两半各自迁移：
  - **宿主半**：插件自己的 `Config` 就是设置面——表单 namespace = profile entry id（`cordis.patch.yml` 的 `id: memento`，新导出 `SETTINGS_ENTRY_ID`），可编辑字段 = 标了 `.volatile()` 的字段。可编辑面**逐字段对齐旧线**（`SHARED_CONFIG_FIELDS` + `panel`；`enabled` 保持普通字段，旧线同样不在面板里）；`panel.enabled` 因此第一次成为 `Config` 字段——新契约下它没有别的可写去处。`apply` 改为 `ctx.effect(() => settings.configure({ auto: false }, ctx.fiber))`（自带设置页 ⇒ 不生成重复表单），值来源改为懒读 volatile 引用，启动期字段的副作用在 `loader/volatile-update` 上对账。
  - **浏览器半**：`ctx.settingsScope.bind({ namespace })` 换成 `ctx.configForms.get(entryId)`；`inject` 从 `['slots', 'settingsScope']` 收成 `['slots']`——两条线的服务各只有一个在场，任一个写进 `inject` 都会让对面宿主的 fiber 永久 PENDING（不只设置卡片，只读浮层面板也一起消失）。旧线仍走 `settingsScope` 分支，两者都不在场时卡片降级为只读而不是抛错。
- **行为变更**：volatile 字段经设置面编辑**不再重挂 fiber**（这是新契约的全部意义），因此注册期固定的面——工具描述文案、快照段注入顺序——改为重载后跟随；命令/快照/面板的热字段即时生效不变。数值下限（正整数 / 非负整数）搬进 schema：越界编辑在**持久化前**被宿主拒绝，而不是等到下次加载才把插件打成非法配置。跨字段规则（`writePolicies` 键文法、`budgets` 形状）在 schemastery 3.18.3 里无法表达（没有 `.check()`），仍是加载期/运行期的响亮拒绝——被拒的实时编辑留 `settings-rejected` 审计行。

### Added

- `.volatile()` 的能力探测（`liveField`）：`.volatile()` 是 schemastery 3.18.3 起的**运行期**方法，而 schema 在模块求值期构建，裸调用会让 peer 范围仍声明支持的 `0.1.2-rc.1` / `0.1.5-alpha.1` / `0.1.6-0` 线在 mount 时硬崩。旧宿主上字段保持普通值，设置面走保留下来的 `installSection` 形状分派，行为与迁移前一致。
- `test/client.test.mjs`：用 `node:vm` 提供宿主注入环境（`window.__ModuleLoader__` + 平台 `react` + 最小 DOM），驱动浏览器半并断言 `inject` 只有 `slots`、两条设置线各自解析到正确句柄/namespace、缺席时降级只读、保存经 `ConfigForm.set(field, value)` 的调用形状。
- `scripts/loader-runner.mjs` 装一条 stderr log exporter：cordis 的 logger 默认只**缓冲**，而 Loader 1.0.4 起把「entry 导入失败 / config 解析失败」经 `ctx.logger.error` 报出后**返回**（不再 reject `loader.await()`），没有 sink 时 composition 的两个负例退化成「静默没挂上」。

### Development

- devDependencies 改钉 `0.1.7-alpha.1`（= 验证过的宿主 tag；`0.1.5-rc.3` 经实测否决——它仍是旧 settings 契约且其 schemastery 没有 `volatile()`），`@deepseek-ai/cordis` 到 `^4.0.3`、`@deepseek-ai/schemastery` 到 `^3.18.3`、`@deepseek-ai/cordis-plugin-loader` 到 `^1.0.4`（第一个声明 `loader/volatile-update` 的发布）、`@deepseek-ai/cordis-plugin-include` 到 `^1.0.8`（与宿主 vendor 副本同版）。`pnpm-workspace.yaml` 用**裸包名** overrides 钉住 cordis 4.0.3 / cosmokit 1.8.4 / schemastery 3.18.3 三条下限：名义范围虽覆盖，但已钉旧 patch 的 lockfile 会继续解析到旧版。
- 每个 `@deepseek-ai/dsh-*` peer 范围追加 `|| >=0.1.7-0 <0.2.0`（只加宽）。这一段本身是修 bug：旧范围因 semver 的预发布规则**把目标宿主 0.1.7-alpha.1 排除在外**。`engines.dsh`、`dshWorkshop.compatibility.dshVersions` 与 Compat workflow 同步。
- `test/helpers/mock-ctx.mjs` 的 `inject` 回调改为交付**子 Context**（真 cordis：`inject` = `ctx.plugin({ inject, apply })`，回调拿到子 fiber 的 Context，既有服务属性面也有 `get`/`effect`/`on`），并在服务替换时先卸载旧子 fiber 再重跑回调——`configure` 的重复保护、策略的释放与重注册都靠这一条才量得到。

## [0.5.14] - 2026-09-19

### Added

- `pnpm run check:lockfile` (`scripts/check-lockfile-drift.mjs`) fails fast when `package.json` and `pnpm-lock.yaml` disagree; the probe is read-only and the documented checks chain runs it alongside the other gates.

### Changed

- The release workflow now publishes through **npm trusted publishing** (OIDC) instead of the long-lived `NPM_TOKEN` secret: `setup-node` no longer sets `registry-url` (its empty `_authToken` line made the registry answer 404 on PUT), npm is upgraded to >= 11.5.1 before publishing, and the "NPM_TOKEN is not set -> skip" guard is gone so a missing publisher cannot turn a release into a silent no-op.

## [0.5.13] - 2026-09-18

### Added

- The host checkout's type face is now a real second ruler instead of a duplicate command. `tsconfig.check.json` resolves every `@deepseek-ai/*` import through `paths` into the built `lib/types` of a local `D:\deepseek-harness` checkout (currently `dsh-v0.1.6-alpha.2`), while `tsconfig.check.ci.json` keeps resolving the pinned published line from `node_modules`. Measured counterexamples on this machine: a neutral type error fails both rulers (1/1), an alpha.2-only member (`SessionMessageProjection`) passes the checkout ruler and fails the published one (0/1), and a structural session passed into a class-typed approval seam does the opposite (1/0). `npm run typecheck` runs it through `scripts/typecheck-checkout.mjs`, which prints "not verifiable" and exits 0 when the checkout is absent (CI runners), so the runner never gets a permanently red step.
- `client/client.js` is now inside a type gate of its own: `tsconfig.check.client.json` (DOM lib) plus a new `check:client` script, both wired into `ci.yml` alongside the other two rulers. The browser half previously had no type evidence at all (a same-named `client/client.d.ts` subpath anchor made TypeScript skip the runtime file); 66 `checkJs` findings were resolved with JSDoc annotations only.

### Changed

- The session audit gate reports itself in three states (`'appended' | 'skipped-unknown-type' | 'no-session'`) and warns exactly once per process on the first skip. `/memory audit` now appends a line naming the gap: the session-log side of the audit is not written, because the harness does not know the `memory/*` session event types and appending them would make the session unloadable. The notice disappears on its own once the host knows `memory/added`. The gate stays adaptive; appending is never changed to a bare call.
- `retrieval.vector` hot swaps are transactional: the new retriever is built before the old one is unregistered, so a failure can no longer leave `vector` configured with nothing registered. A failed swap leaves an `settings-swap-failed` audit row, reverts the field to the value that actually took effect, and is retried on the next change of that value. The self-held retriever disposer is also cleared when the fiber unloads, so a late settings callback cannot call a stale disposer twice.

### Docs

- `types.d.ts` states the session-event contract as "vocabulary present, write channel absent" and lists the four host lines the gate was re-checked against (0.1.5-rc.6, 0.1.2-rc.1, 0.1.3-alpha.1, 0.1.6-alpha.2).

## [0.5.12] - 2026-09-12

### Changed

- Rename the four translated READMEs to `README-<lang>.md`. npm selects the package-page readme as the first markdown file matching its `{README,README.*}` glob (`@npmcli/package-json`, publish path), and that glob order puts `README.<lang>.md` ahead of `README.md` — so npm was serving the Simplified-Chinese file for this package too (measured on 15/15 sampled packages of the family). The new names sit outside the glob, so the English source is served again. No content changed apart from the language-switcher link each translation holds to its siblings, and the repo readme gate still passes. Takes effect with the next release; an already-published version cannot gain a corrected readme retroactively.

- The release workflow now creates the GitHub Release itself, with the body taken from this version's CHANGELOG section. Until now a `v*` tag published to npm and stopped there, so every Release page had to be created by hand afterwards.
- Pin the `@deepseek-ai/dsh-*` dev/test dependencies to the published `0.1.5-rc.2` line and record `0.1.5-rc.2` in `dshWorkshop.compatibility.dshVersions`; the monthly Compat workflow now runs against `0.1.5-rc.2`. The peer range `>=0.1.2-rc.1 <0.2.0 || >=0.1.5-alpha.1 <0.2.0` is unchanged, so no supported host line is dropped.

## [0.5.11] - 2026-09-10

### Changed

- Pin the `@deepseek-ai/dsh-*` dev/test dependencies to the published `0.1.5-rc.1` line and record `0.1.5-rc.1` in `dshWorkshop.compatibility.dshVersions`; the monthly Compat workflow now runs against `0.1.5-rc.1`. The peer range `>=0.1.2-rc.1 <0.2.0 || >=0.1.5-alpha.1 <0.2.0` is unchanged, so no supported host line is dropped.

### Docs

- Refresh the five-language README compatibility baseline to `dsh-v0.1.5-rc.1` (verified 2026-09-10).

## [0.5.10] - 2026-09-09

### Changed

- Align the `@deepseek-ai/dsh-*` peer ranges to `>=0.1.2-rc.1 <0.2.0 || >=0.1.5-alpha.1 <0.2.0` and pin the dev/test dependencies to the published `0.1.5-alpha.1` line: adaptation to DeepSeek Harness `dsh-v0.1.5-alpha.1` (session format V3, `ctx.agent` removal, `Inbox` type-only interface); runtime behavior is unchanged for every supported host line.
- Record `0.1.5-alpha.1` in `dshWorkshop.compatibility.dshVersions`.

### Docs

- Refresh the five-language README compatibility baseline to `dsh-v0.1.5-alpha.1` (verified 2026-09-09).

## [0.5.9] - 2026-09-08

### Docs

- Repair GBK mojibake in historical CHANGELOG entries: em dashes, arrows, comparison signs, the multiplication sign, a mangled emoji (U+9983 U+E765), and the mangled Chinese appendix label (U+6D93 U+E15F U+6783) are restored to the clean pre-corruption text; no behavior change.

## [0.5.8] - 2026-09-07

### Docs

- Fix the DSH plugin badge URL: shields.io rejects the four-segment static badge form with "404 badge not found"; the label now uses the documented double-dash form (`dsh--plugin`), rendering identically; no behavior change.

## [0.5.7] - 2026-09-07

### Fixed

- Complete the 0.5.6 peer-range alignment: `@deepseek-ai/dsh-settings` was still on the old `>=0.1.0-rc.1 <0.2.0` band (the same prerelease-tuple flaw that 0.5.6 fixed elsewhere), and `package-lock.json` still carried the stale `>=0.1.0-rc.8` ranges; package.json peers and the lockfile are now uniformly `>=0.1.2-rc.1 <0.2.0` (detected by the `dsh-plugin-doctor` R8 check); no behavior change.

## [0.5.6] - 2026-09-07

### Fixed

- Align the `@deepseek-ai/dsh-*` peer ranges to `>=0.1.2-rc.1 <0.2.0`: the older `>=0.1.0-rc.8 <0.2.0` band resolved to only the `0.1.0-rc.8` prerelease under registry-driven resolution and broke fresh tarball installs; no behavior change.

### Docs

- Refresh the five-language README support-version wording: the verified GitHub tag `dsh-v0.1.3-alpha.1` now leads the compatibility claim, while npm `0.1.2-rc.1` stays the published dependency-pin line (peers `>=0.1.2-rc.1 <0.2.0`); no behavior change.

## [0.5.5] - 2026-09-04

### Changed

- Align the devDependency pins to the published dsh `0.1.2-rc.1` line, move the compat CI probes from `0.1.2-alpha.5` to `0.1.2-rc.1`, and refresh the version notes (the adaptive session-event gate keeps staying closed on rc.1); no behavior change.

## [0.5.4] - 2026-09-03

### Added

- **Host settings panel integration** — when the DSH settings service is mounted, the plugin registers the `dsh-memento` settings namespace (every `Config` field except `enabled`, plus a new `panel.enabled`), and its browser half contributes a **top-level `dsh-memento` entry to the DSH settings sidebar** (via the public `settings.section` slot, like the built-in sections). Edits persist to the settings user layer (`settings.yaml`) with staged-draft save/discard/per-field reset semantics. Nearly everything applies live: write policies, language, budgets, limits, proposals, panel; `dbPath` / `auditRetentionDays` apply by reopening the store (old one closed safely); `retrieval.vector` swaps the retriever in place; only `snapshotOrder` needs a DSH reload (changes are recorded as a `settings-startup-fields` audit row). Without the settings service the plugin behaves exactly as composed.
- **Hideable floating panel button** — new `panel.enabled` config (default `true`); `false` stops the web panel from rendering its 🧠 entry button (addresses upstream issue #7). The panel probes its own `/api/memento/entries` response at startup and falls back to showing the button when the probe fails.

### Changed

- Dev pins `@deepseek-ai/cordis-plugin-loader ^1.0.3` / `@deepseek-ai/cordis-plugin-include ^1.0.7` aligned with the `cordis 4.0.2` peer ranges.

## [0.5.3] - 2026-09-02

### Docs

- Sync the five-language READMEs to the 0.1.2-alpha.5 facts; no behavior change.

## [0.5.2] - 2026-09-02

### Changed

- Compatibility baseline raised to **0.1.2-alpha.5**: the `@deepseek-ai/dsh-session` / `@deepseek-ai/dsh-tools` / `@deepseek-ai/dsh-attachment` dev dependencies are pinned to `0.1.2-alpha.5`, `dshWorkshop.compatibility.dshVersions` lists `0.1.2-alpha.5`, and the compat probe pins are raised to `0.1.2-alpha.5`. The adaptive session-event gate stays closed on `0.1.2-alpha.5` (`KNOWN_SESSION_EVENT_TYPES` still lacks `memory/*` and `Session.append` still cannot stamp the `ignorable` envelope), so behavior is unchanged.

## [0.5.1] - 2026-09-01

### Changed

- Compatibility baseline raised to **0.1.2-alpha.3**: the `@deepseek-ai/dsh-session` / `@deepseek-ai/dsh-tools` / `@deepseek-ai/dsh-attachment` dev dependencies are pinned to `0.1.2-alpha.3`, `cordis`/`schemastery` dev pins move to `^4.0.2`/`^3.18.2` (the `schemastery` peer keeps `>=3.0.0`), `dshWorkshop.compatibility.dshVersions` lists `0.1.2-alpha.3`, and the compat probe pins are raised to `0.1.2-alpha.3`. The adaptive session-event gate stays closed on `0.1.2-alpha.3` (`Session.append` still cannot stamp the `ignorable` envelope), so behavior is unchanged.

## [0.5.0] - 2026-08-26

### Added

- **Embedding Provider seam (`ctx.memoryEmbedding`)** — new `lib/embedding.mjs` registry ships a deterministic fake-hash provider by default, so third-party plugins can register real embedding backends behind the same Service Definition.
- **Retrieval Provider seam (`ctx.memoryRetrieval`)** — new `lib/retrieval.mjs` registry keeps the built-in substring retriever as the zero-dependency main path and adds an optional `VectorRetriever` for semantic recall, enabled when `config.retrieval.vector` is `true` and an embedding provider is detected (graceful fallback to substring otherwise).
- **stdio MCP server export** — new `bin/mcp-server.mjs` and `lib/mcp.mjs` expose the memory seam as an MCP server through the `dsh-memento-mcp` bin.

## [0.4.5] - 2026-08-23

### Changed

- Development docs sync (no functional change): the five-language READMEs now record the current test count (**141**, up from 133) and list the complete gate set (`lint`, `verify:self-contained`, `verify:artifacts`) alongside the existing gates; `AGENTS.md`'s `scripts/` map and command list now include the same three gates plus the `loader-runner.mjs` real-Loader runner.

## [0.4.4] - 2026-08-22

### Changed

- DeepSeek Harness compatibility baseline raised to **0.1.1-rc.2**: `@deepseek-ai/dsh-session` / `@deepseek-ai/dsh-tools` dev dependencies pinned to `0.1.1-rc.2`, `dshWorkshop.compatibility.dshVersions` updated to `["0.1.1-rc.2"]`, and the `compat.yml` probe pins raised to `0.1.1-rc.2`. Peer ranges stay `>=0.1.0-rc.8 <0.2.0` (no rc.2-only API is required).
- Adaptive session-event gate re-verified on rc.2 and kept closed: rc.2 still ships no plugin event registration surface (`KNOWN_SESSION_EVENT_TYPES` has no `memory/*`) and `Session.append` still offers no writer-side `ignorable` marker (its third arg is surface intent only), so appending unregistered types would still make a session unloadable. The two-arg `session.append(type, data)` shape remains correct for non-surface events. Comments in `index.mjs` / `types.d.ts` / `AGENTS.md` and the five-language READMEs now record this rc.2 verification. All gates pass against rc.2 (141 tests, protocol conformance 22/22, typecheck, lint, coverage, five-language README check, self-contained/artifact verification).

## [0.4.3] - 2026-08-21

### Changed

- DeepSeek Harness compatibility baseline raised to **0.1.0-rc.8**: `@deepseek-ai/dsh-session` / `@deepseek-ai/dsh-tools` peer ranges now `>=0.1.0-rc.8 <0.2.0`, dev dependencies pinned to `0.1.0-rc.8`, and `dshWorkshop.compatibility.dshVersions` updated to `["0.1.0-rc.8"]`. All gates (141 tests, protocol conformance 22/22, typecheck, lint, coverage, five-language README check, self-contained/artifact verification) pass against rc.8.
- Adaptive session-event gate re-verified on rc.8 and kept closed: rc.8 still ships no plugin event registration surface (`KNOWN_SESSION_EVENT_TYPES` has no `memory/*`) and `Session.append` still offers no writer-side `ignorable` marker, so appending unregistered types would still make a session unloadable by the persistence layer. Comments in `index.mjs` / `types.d.ts` / `AGENTS.md` now record this rc.8 verification.

## [0.4.2] - 2026-08-19

### Changed

- `package.json#dshWorkshop.lifecycle.activation` upgraded from `restart-profile` to `hot-reload`: with the panel routes riding the plugin fiber since 0.4.1, dispose-and-reactivate is fully clean. Proven by a Loader-level hot-reload composition test that drives `Include.refresh()` — the same transaction the HMR watcher triggers — through a `language` en → zh → en cycle against a duplicate-strict mock `webServer`, asserting the memory seam, the re-applied config, and the routes re-registering without a duplicate route.

## [0.4.1] - 2026-08-19

### Fixed

- The panel routes now unload with the plugin fiber: the three `/api/memento/*` route disposers ride one `ctx.effect`, so a config hot-reload or disable followed by a remount no longer throws `duplicate exact route` (the host route table previously kept handlers closed over the unloaded fiber). Regression covered by a dispose-and-remount lifecycle test against a duplicate-strict route table.

## [0.4.0] - 2026-08-16

### Added

- **dsh-memory-protocol v1** — the community rehearsal of the DSH memory protocol: normative spec in `docs/protocol-v1.md` (+ 中文), machine-readable JSON Schema in `docs/schemas/dsh-memory-protocol-v1.schema.json`, entry spec extended with `tags` (≤16 × ≤32 chars) and a per-entry `version` that increments on every `replace` (store schema v4, forward-migrated).
- **Protocol/implementation separation** — write semantics moved into `lib/protocol.mjs` (`MemoryProtocolCore`, zero DSH dependencies); `MemoryService` is now a thin subclass that only injects the approval transport and the session-event emission gate. Behavior is unchanged.
- **Adapter registry `ctx.memoryAdapters`** — reversible `register()`/`list()`/`adapt()`/`export()` plus three built-in reference adapters: `mem0`, `hermes-memory-md`, `claude-code-memory-md` (pure data converters — never model extraction). New command verbs: `/memory adapters`, `export --adapter=<id>` (read-only), `import --adapter=<id> <path|inline>` (rides the approval-gated `seed`, per-entry audit). Onboarding guide in `docs/adapters-guide.md` (+ 中文).
- **Protocol conformance suite** — `test/protocol-conformance/`: 22 distributable cases (entry model, write semantics, budget model, audit reconstruction, export envelope) with a `--provider` CLI for third parties; CI runs them against dsh-memento's own provider as the golden reference (`npm run test:conformance`).
- **Upstream proposal material** — `docs/upstream-proposal.md` (+ 中文): why the official `ctx.memory` seam should adopt the protocol, differences from the current seam, and the migration path.
- `memory` tool accepts optional `tags` on add/replace/consolidate; tool results and `/memory export` documents carry `tags`/`version`.

### Changed

- Five-language READMEs: protocol section, adapter matrix, conformance suite, new command verbs, and the development gate list (now 133 tests).
- ARCHITECTURE: decisions 13–15 (protocol separation, schema v4, adapter registry + conformance suite).
- npm package now ships the protocol docs and the conformance suite (`files` whitelist).

## [0.3.1] - 2026-08-15

### Fixed

- Boot crash on default Windows setups (reported in [issue #1](https://github.com/PerryLink/dsh-memento/issues/1)): `dsh web` does not write the harness's resolved home back to `process.env.DSH_HOME`, so `resolveDbPath` threw `MISSING_DSH_HOME` and failed the whole profile load. It now falls back to `~/.dsh` — the same documented fallback as the official harness (`resolveDshHome()`), replicated with `os.homedir()` to keep `lib/` zero-DSH-dependency. Relative `dbPath` values resolve against the same fallback home.
- Removed the now-unreachable `MISSING_DSH_HOME` error code.

## [0.3.0] - 2026-08-15

### Added

- `/memory import` subcommand: restores entries from a `/memory export` document (file path or inline JSON starting with `{`). Validates the `dsh-memento` / `memory-export-v1` markers and entry shapes (unknown schema versions fail loudly), caps one import at 1000 entries, then rides `seed` — single approval, full budget pre-check, one atomic transaction. `source`/`workspaceKey`/`agentKey` survive the round-trip; entries get fresh ids/timestamps and reset recall counts. This completes the backup/migration story.
- Approve-what-you-see approval payloads: `replace` carries `from:` (full previous entry) + `to:` (new text), `remove` carries the full text of the entry being deleted (no more bare substrings), and `consolidate` carries each target's resolved text (300-char excerpt cap per target) — the approval reason now holds the complete change being authorized.
- `*-denied` audit rows: every rejected/cancelled/unavailable write (including the turn-outside `/memory` gate path, which has no approval audit pair) lands a denied row with the real decision source — denials now have their own evidence chain.
- Session-visibility isolation for reads and write targeting: `memory` / `memory_recall` queries filter by the session's `agentPreset` (shared + own agent), and `replace`/`remove`/`consolidate` can only target entries visible to the session (shared + own agent, workspace entries only for the session cwd). Management surfaces (`/memory`, the panel) keep the full cross-agent view and now render non-shared entries' agent keys.
- `query` accepts an explicit `agentKey` option (`service.query(filter, { agentKey })`); without it, behavior is unchanged (full view, backward compatible).

### Fixed

- `proposalDecide` now resolves and updates inside one transaction: concurrent approve/dismiss races settle first-writer-wins instead of double-deciding.
- `/memory proposals approve` no longer masks a successful write when the proposal was concurrently decided elsewhere.
- Release workflow is now idempotent: it skips `npm publish` when the tag's version is already on npm, so re-pushing an old tag cannot fail a run.
- Cross-platform test fix: the `resolveDbPath` absolute-path sample now matches the platform's `path.isAbsolute` semantics (a Windows drive path is relative on POSIX) — CI is green on all three platforms instead of red on Linux/macOS.

### Changed

- Five-language READMEs: npm install line (package published since 0.2.0), `import` in the command list, the approval-payload and visibility semantics, and the test count.
- ARCHITECTURE decisions 2/5/6/8/11 updated for the payload, denied-audit, visibility, and import semantics; the readme gate now also enforces the `import` token across all five languages.

## [0.2.0] - 2026-08-14

### Added

- `language` config (`'en'` default / `'zh'`): model-visible text, the frozen snapshot, `/memory` command output, and the web panel all switch languages; invalid values fail loudly at load.
- `/memory export` subcommand: read-only JSON dump of all entries + budgets (backup / migration / transparency).
- Web panel renders `en`/`zh` labels according to the plugin's `language` (the language travels with the `/api/memento/*` responses).
- Bilingual `memory_recall` tool description, parameter descriptions, and result renderer.
- New README section "What we learned from the terminal memories" (Claude Code / Codex / Hermes), mirrored across all five languages.
- `commandListLimit` (default 50) and `commandAuditLimit` (default 10) config fields for the `/memory` command surface.
- Coverage gate (`npm run check:coverage`: lib ≥90%, index.mjs ≥85%, all files ≥90%) and a weekly `next`-rc compatibility probe workflow.
- Peer dependency ranges widened to `>=0.1.0-rc.6` so later harness rc releases resolve without a coordinated release.
- Package metadata (`repository`/`homepage`/`bugs`), `types` conditions on the `exports` map, and this changelog.

### Fixed

- Web panel entries route now honors the `limit` query parameter and renders a truncation notice (previously >20 entries were silently capped).
- `/memory list` / `query` render at most `commandListLimit` entries and label truncation instead of silently dropping rows.
- `seed` inserts run in one SQLite transaction: any mid-batch failure rolls back the whole batch (the documented all-or-nothing promise now holds).
- `replace` re-resolves the target and recomputes the net budget delta after approval, closing the stale-previous race during the approval wait.
- Audit rows record the real decision source (`via approval, writePolicy …` vs `via write gate`) instead of always labeling the configured policy.
- `memory_recall` description now states the true case semantics (case-sensitive for memory entries, case-insensitive for session history).
- `maxEntriesPerQuery` is documented and enforced as the default result cap; explicit `limit` values are hard-capped at 1000 by the provider.

## [0.1.0] - 2026-08-14

### Added

- `ctx.memory` service seam (Service Definition): `budgets` / `add` / `replace` / `remove` / `query` / `seed`, with the approval gate forced inside the write methods.
- Local SQLite provider (`node:sqlite`, WAL, `0600`): entries + audit tables, unique-substring replace/remove, migrations with loud version checks.
- Approval-gated write policy (`ask` / `auto` / `off`, model-invisible) with a prepend answerer on the `approval/request` waterfall.
- `memory` tool with structured results, Save/Skip guidance, and pure renderers.
- Frozen per-session snapshot injection via a `systemPrompt` section (order `-50`), reconstructed verbatim from `request/header.system` plus audit rows.
- `memory_recall` tool: two-part recall over memory and session history with graceful degradation.
- `/memory` command (`list` / `query` / `add` / `remove` / `budgets` / `audit`) with an out-of-turn write gate sharing the same waterfall and policy.
- Read-only web panel (`dsh.client` drawer): browse entries, search, budget bars, audit tail.
- Session-event vocabulary (`memory/added|updated|removed|recalled|snapshot`) merge-declared in `types.d.ts` with rc.6-adaptive dispatch.
- Hard per-track/per-layer character budgets with structured `BUDGET_EXCEEDED` errors — never truncate, never auto-compact.
- CI matrix (three platforms × Node 22.19/24), typecheck gate, and five-language README consistency gate.
