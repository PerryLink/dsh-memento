# Compatibility

Declared compatibility for this plugin, quoted verbatim from `package.json`.
This file keeps no separate version matrix of its own.

## Host (`@deepseek-ai/dsh`) and Node

- `engines.dsh`: `>=0.2.2-0 <0.4.0-0`
- `engines.node`: `^24.22.3 || >=26.13.1`
- `peerDependencies` for DSH packages (grouped by identical range):
  - `>=0.1.2-rc.1 <0.2.0 || >=0.1.5-alpha.1 <0.2.0 || >=0.1.6-0 <0.2.0 || >=0.1.7-0 <0.2.0 || >=0.2.0-0 <0.4.0-0 || >=0.2.1-0 <0.4.0-0 || >=0.2.2-0 <0.4.0-0 || >=0.2.3-0 <0.4.0-0 || >=0.3.0-0 <0.4.0-0` — `@deepseek-ai/dsh-session`, `@deepseek-ai/dsh-settings`, `@deepseek-ai/dsh-tools`
- Other peers (not DSH releases): `@deepseek-ai/cordis` `^4.0.3 || ~4.2.0-alpha.3`, `@deepseek-ai/schemastery` `^3.18.3 || ~3.20.0-alpha.3`

## Client / host shape

- `dsh.client`: present → dual shape: host plugin plus web client (`platform: "web"`; no `inject` entries; no `immediately`). The client registers a `settings.section` card and a `shell.overlay` panel host; it waits for late settings services and resolves panel API URLs against `document.baseURI`.

## Upgrade policy

- Minor follows the host: this plugin minor tracks the DSH minor line it targets.
- Patch = fixes: patch releases fix bugs/docs and never change the declared host ranges.
- Widening or narrowing a host range ships as a plugin minor.

## Verification

- `pnpm install`
- `pnpm run check` — aggregate gate, declared in `package.json`.
- `pnpm test` — `node --test "test/*.test.mjs"`
- Host line verified in this pass: DeepSeek Harness `0.3.0-rc.2` (2026-12-15), including the real-Loader composition suite, typecheck, client check, conformance, coverage and artifact gates.

## Known limitations

- Manifest declarations only: no DSH release was installed, upgraded or downgraded
  and run against this plugin in this pass.
- No CI matrix tests every release admitted by the declared ranges.
- The browser client slot mount is covered by mock/unit tests, not a live Web UI end-to-end capture in this pass (the reference screenshots in `docs/assets/` were captured earlier against 0.3.0-rc.1).
- The optional JSON backend is single-writer and uses an in-memory SQLite engine for query/transaction semantics; it is not a DSH `ctx.storageDomain` integration. MCP supports both backends (point `DSH_MEMENTO_DB_PATH` at `memory.json` for JSON).
