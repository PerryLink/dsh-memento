# dsh-memento

[![npm version](https://img.shields.io/npm/v/dsh-memento?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-memento)
[![CI status](https://img.shields.io/github/actions/workflow/status/PerryLink/dsh-memento/ci.yml?branch=main&label=CI&style=flat-square&labelColor=2B3245)](https://github.com/PerryLink/dsh-memento/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-3366CC?style=flat-square&labelColor=2B3245)](LICENSE)
[![npm downloads](https://img.shields.io/npm/dm/dsh-memento?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-memento)
[![dshfind downloads](https://dshfind.com/api/badge/PerryLink/dsh-memento?metric=downloads)](https://dshfind.com/plugins/PerryLink/dsh-memento?ref=badge)

**Permite que los modelos recuerden lo importante entre sesiones mientras cada escritura pasa por una compuerta de aprobación y deja un rastro de auditoría reconstruible.**

Una costura de capacidad `ctx.memory` con tipado seguro y proveedor SQLite local (`node:sqlite`, WAL, `0600`, predeterminado `$DSH_HOME/dsh-memento/memory.db`) para DeepSeek Harness: incluye las herramientas `memory` y `memory_recall`, inyección de instantáneas congeladas en el system prompt, presupuestos estrictos de caracteres por capa en 2 pistas × 2 capas × `agentPreset`, y un servidor MCP stdio de solo lectura (con propuesta opcional) `dsh-memento-mcp`.

<!-- automd:compat -->
> Compatibilidad: DSH `>=0.4.0-rc.1 <0.5.0-0` · Node `^24.22.3 || >=26.13.1` · Licencia `Apache-2.0` · Última verificación `dsh-v0.4.0-rc.1` (2026-12-24)
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> Descargas acumuladas en npm: **32,702** (2026-08-14 a 2026-12-21, [API oficial](https://api.npmjs.org/downloads/point/2026-08-14:2026-12-21/dsh-memento); conteo bruto de npm incl. CI/espejos/bots)
<!-- /automd:npm-downloads -->

[简体中文](README.md) · [English](README-en.md) · [Español](README-es.md) · [Português](README-pt.md) · [हिन्दी](README-hi.md)

```sh
dsh plugin --profile web add dsh-memento
```

![Real screenshot of dsh-memento Memory drawer in DeepSeek Harness Web UI showing entries across four layers, character budget bars, and audit tail](docs/assets/dsh-memento-hero-real.png)

*Captura real (2026-12-13, DSH `dsh-v0.3.0-rc.1` Web UI, 1440×900): cajón de Memoria mostrando 5 entradas escritas vía `/memory`, barras de presupuesto por capa y cola de auditoría; captura de la página de ajustes en [docs/assets/dsh-memento-settings-real.png](docs/assets/dsh-memento-settings-real.png).*

*Plugin comunitario, sin afiliación con DeepSeek. Repositorio canónico: <https://github.com/PerryLink/dsh-memento> ([espejo en Gitee](https://gitee.com/perrylink/dsh-memento)).*

## Qué es

`dsh-memento` proporciona una costura de memoria local **acotada, auditable, portátil y con permisos** para DeepSeek Harness: pistas `user` y `agent` × capas `user-global` y `workspace` × aislamiento por `agentPreset`, cada una con presupuestos estrictos de caracteres. La línea 0.6.x añade `snapshotRefresh` (`frozen` / `live` / `delta`), `recall.taskAware`, el bus `ctx.memory.propose()`, `sharedUserGlobals`, `storageBackend: 'json'` opcional y un cajón `shell.overlay`; 0.7.0 añade `BatchImportApprovalWindow` (`lib/batch-import.mjs`) para importaciones por lotes con aprobación única acotada. Su diseño recoge lecciones de [Claude Code `CLAUDE.md`](https://code.claude.com/docs/en/memory) (transparencia en texto plano por capas), [Codex `AGENTS.md`](https://developers.openai.com/codex/cli/agents-md) (inyección automática por espacio de trabajo) y Hermes `memory.md` (aplicar aprobación de escritura dentro del servicio en lugar de la capa de herramienta).

![dsh-memento architecture diagram showing session writes passing budget checks and the in-service approval gate into memory.db, frozen snapshot injection on next session assemble, and read-only MCP access](docs/assets/dsh-memento-flow-v5-light.svg)

*Arquitectura: las escrituras pasan comprobaciones de presupuesto y la compuerta de aprobación en servicio (`writePolicy` `ask`/`auto`/`off`) hacia `$DSH_HOME/dsh-memento/memory.db`; el primer ensamblado de la siguiente sesión inyecta una instantánea congelada (`order: -50`); el endpoint MCP es de solo lectura por defecto.*

## Inicio rápido

1. **Instalar** (se recomienda npm; sin paso de compilación; reinicia el perfil para activar):

   ```sh
   # Canal npm (recomendado)
   dsh plugin --profile web add dsh-memento
   # Canal git (último main; equivalente a git+https://github.com/PerryLink/dsh-memento.git)
   dsh plugin --profile web add github:PerryLink/dsh-memento
   ```

2. **Configuración mínima** (funciona de inmediato; el ejemplo explicita política de escritura y presupuestos):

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

3. **Verificar y desinstalar**:

   ```sh
   dsh --profile web --dump-config | grep -A3 'id: memento'
   # Windows PowerShell
   dsh --profile web --dump-config | Select-String 'id: memento'
   # En sesión: /memory budgets y /memory list
   # Desinstalar: dsh plugin --profile web remove dsh-memento (conserva la BD local y los logs de sesión)
   ```

### Sobrecarga en tiempo de ejecución y resumen de permisos

| Dimensión | Detalles |
|---|---|
| Superficies montadas | Herramientas `memory` y `memory_recall`, comando `/memory`, cajón de solo lectura `shell.overlay`, sección Settings y servidor stdio `dsh-memento-mcp` |
| Permisos declarados | `harness:tool`, `filesystem:read`, `filesystem:write`, `network:none`, `subprocess:none`, `credentials:none` |
| Rutas y límite | Tres rutas de panel de solo lectura (`/api/memento/entries\|audit\|proposals`) exigen `auth: 'required'`; cada escritura pasa por la compuerta de aprobación en servicio |
| Red y dependencias | El plugin principal tiene cero red, cero credenciales y cero telemetría (`dsh-memento/embedding-openai` opcional solo lo importan complementos externos); usa `node:sqlite` integrado sin compilación nativa |

### Instalar desde DSH Desktop Market

Explora todos los plugins de PerryLink en DSH Desktop Market: **Market → Sources → Add Source → pega** `https://perrylink-dsh-catalog.perrylink.workers.dev/catalog-source.json` **→ Select**. La instalación sigue pasando por la verificación de identidad de npm y tu confirmación.

## Capacidades principales

- **Compuerta de aprobación ineludible en servicio**: Toda ruta de escritura (`add` / `replace` / `remove` / `seed`) pasa por la cascada de aprobación dentro de `ctx.memory`; `writePolicy` (`ask` / `auto` / `off`) queda oculto al modelo, las cargas llevan el texto completo modificado y las escrituras denegadas se auditan.
- **La memoria son datos, no instrucciones**: Las instantáneas congeladas declaran límites de datos explícitos y renderizan etiquetas `[source:...] [scope:...]`; `writePolicy: auto` confía solo en `dsh-memento`, `command` y `proposal` por defecto, escalando escrituras externas/de herramientas o patrones de inyección/secretos a aprobación humana.
- **Presupuestos estrictos de caracteres y errores explícitos**: Aplica límites rígidos por pista y capa y devuelve errores estructurados `BUDGET_EXCEEDED` o `AMBIGUOUS_MATCH` en lugar de truncar silenciosamente.
- **Rastro de auditoría adaptativo**: Las instantáneas entran literalmente en `system/message`; las escrituras son reconstruibles a partir de `approval/asked` + `approval/decided` más la tabla `audit` del plugin, con `/memory audit` informando el estado de eventos de sesión del host.

### Herramientas, comandos y servidor MCP

| Superficie | Tipo | Descripción |
|---|---|---|
| `memory` | Herramienta | `add` / `replace` / `remove` / `consolidate` / `query` / `propose` con guía Save/Skip |
| `memory_recall` | Herramienta | Búsqueda acotada en memoria más fragmentos recientes visibles del historial de sesión (excluye cadena de pensamiento) |
| `/memory` | Comando | `list` · `query` · `add` · `remove` · `consolidate` · `curate` · `proposals` · `budgets` · `audit` · `export` · `import <path>` · `adapters` |
| `dsh-memento-mcp` | stdio MCP | NDJSON JSON-RPC 2.0; solo lectura `memory_search` / `memory_stats` por defecto; `DSH_MEMENTO_MCP_PROPOSE=1` habilita `memory_propose` |
| Cajón Web y Settings | Cliente | Cajón de solo lectura `shell.overlay` (navegar/buscar/presupuestos/auditoría) + ajustes `.volatile()` en vivo |

Los clientes MCP externos (como Claude Desktop o Codex) pueden ejecutar `npx -y dsh-memento-mcp` con `DSH_MEMENTO_DB_PATH` (predeterminado `$DSH_HOME/dsh-memento/memory.db`) para búsqueda de solo lectura.

### `dsh-memory-protocol` v1 y adaptadores

Implementa el contrato abierto entre plugins [docs/protocol-v1.md](docs/protocol-v1.md) y su suite de conformidad, además de adaptadores de datos puros integrados (`mem0`, `hermes-memory-md`, `claude-code-memory-md`) vía `ctx.memoryAdapters` — consulta [docs/adapters-guide.md](docs/adapters-guide.md).

### Ejemplos

Éxito observado (`memory_stats` en `dsh-memento-mcp`):

```json
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"memory_stats","arguments":{}}}
```

```json
{"total":3,"namespaces":[{"track":"agent","scope":"user-global","count":1},{"track":"agent","scope":"workspace","count":1},{"track":"user","scope":"workspace","count":1}]}
```

Rama de fallo observada (`memory_search` sin `query`):

```text
{"jsonrpc":"2.0","id":10,"result":{"content":[{"type":"text","text":"invalid arguments: query must be a non-empty string"}],"isError":true}}
```

## Configuración

Todos los ajustes son campos `Config` de Schemastery que fallan explícitamente al cargar si son inválidos. Todas las claves excepto `enabled` son `.volatile()` y editables en vivo en DSH Settings (espacio de nombres `memento`).

Claves más usadas:

| Clave | Predeterminado | Significado |
|---|---|---|
| `enabled` | `true` | Interruptor principal; `false` retira todos los servicios, herramientas, instantáneas, comandos y panel |
| `panel.enabled` | `true` | Muestra u oculta el botón flotante del panel Web |
| `dbPath` | `''` → `$DSH_HOME/dsh-memento/memory.db` | Ruta SQLite local (absoluta o relativa a `$DSH_HOME`) |
| `budgets.user.userGlobal` | `2000` | Presupuesto estricto de caracteres para `user` / `user-global` |
| `writePolicy` | `'ask'` | Política de escritura predeterminada: `ask` / `auto` / `off` (oculta al modelo) |
| `language` | `'en'` | Idioma del texto visible para el modelo y salida de comandos: `en` / `zh` |
| `retrieval.vector` | `false` | Activa recuperación semántica; degrada limpiamente a subcadena sin proveedor |

Consulta [docs/configuration.md](docs/configuration.md) para ver todas las **26 claves base + adiciones de 0.6.0** (incluidas `commandListLimit`, `commandAuditLimit`, `snapshotRefresh` y `storageBackend`) y ejemplos de parches de perfil.

## Preguntas frecuentes (FAQ)

### ¿Dónde se almacenan las memorias y se filtran a los logs de sesión?

Las memorias viven localmente en `$DSH_HOME/dsh-memento/memory.db` (`node:sqlite`, WAL, POSIX `0600`) con cero red y cero credenciales. Solo el texto de la instantánea congelada inyectada en el prompt entra en `system/message` para auditabilidad; la base de datos nunca sale de tu máquina y desinstalar la conserva.

### ¿Se rompe la auditoría cuando el host no reconoce eventos de sesión `memory/*`?

No. La compuerta adaptativa permanece cerrada para que las sesiones sigan siendo cargables, mientras que los pares `approval/asked` + `approval/decided` y la tabla `audit` del plugin mantienen auditabilidad completa de escrituras y `/memory audit` indica el estado del host explícitamente.

### ¿Entrará en conflicto con otros plugins?

No. Las herramientas tienen espacio de nombres propio, las cuatro claves de servicio (`memory`, `memoryAdapters`, `memoryEmbedding`, `memoryRetrieval`) no son del núcleo, el cajón se monta en el slot público `shell.overlay` y no se mutan globales ni filas integradas.

### ¿Trunca silenciosamente cuando se llena y cuál es la sobrecarga?

Nunca. Las capas llenas lanzan errores estructurados `BUDGET_EXCEEDED`. El proveedor es un almacén SQLite local síncrono de una sola conexión con cero llamadas a modelos, y las instantáneas congeladas se renderizan una vez por sesión para estabilidad de la caché de prompts.

## Límites de seguridad

- **Solo costuras públicas**: Consume `tools`, `systemPrompt` y la costura oficial de aprobación sin parchear internos del host.
- **Cero red y cero credenciales en el núcleo**: Almacén SQLite local `0600`; la fábrica opcional `dsh-memento/embedding-openai` nunca es importada por el plugin núcleo y solo se ejecuta si el usuario instala un complemento y define `retrieval.embeddingId`.
- **Fallo explícito**: Bases corruptas, esquemas más nuevos o ediciones fuera de rango fallan de inmediato.
- **Un proceso, una BD**: Procesos concurrentes compartiendo `$DSH_HOME` siguen bloqueo SQLite de último escritor gana.
- **Defensas contra envenenamiento**: Cabeceras explícitas de límite de datos, etiquetas `[source:...] [scope:...]`, lista blanca de fuentes confiables en `auto` y escalado best-effort de inyecciones/secretos a aprobación humana.

## Permisos y datos

- **Permisos declarados**: `harness:tool`, `filesystem:read`, `filesystem:write`, `network:none`, `subprocess:none`, `shell:none`, `python:none`, `credentials:none`.
- **Almacenamiento**: Local `$DSH_HOME/dsh-memento/memory.db` (o `memory.json` opcional).
- **Telemetría**: Ninguna. Sin analítica, cuentas ni transmisión de datos a PerryLink — consulta [PRIVACY.md](PRIVACY.md).

## Limitaciones conocidas

- **Los eventos de sesión `memory/*` esperan soporte del registro del host**: Cuando estén soportados, la compuerta adaptativa activa su emisión automáticamente.
- **`ask` requiere un interlocutor**: Sin interlocutor UI/ACP, las escrituras fallan de forma cerrada (usa `unattendedWrites` explícitamente en entornos headless).
- **Detección de inyección best-effort**: Escala patrones obvios en `auto`, pero no es un saneador; las listas blancas de fuentes y la compuerta de aprobación siguen siendo el límite.
- **Sin índice FTS5**: La búsqueda predeterminada usa coincidencia de subcadenas `instr` sin distinción de mayúsculas (compatible con CJK).

## Interoperabilidad

- **Cero colisiones de espacio de nombres**: Provee solo `memory`, `memoryAdapters`, `memoryEmbedding` y `memoryRetrieval`; las rutas del panel usan un prefijo dedicado con `auth: 'required'`.
- **Delegación en cascada de aprobación**: Escucha `approval/request` delegando estrictamente vía `next()` para no bloquear plugins hermanos.
- **Verificación estática**: Verificado contra DSH `0.4.0-rc.1`; `dsh-plugin-doctor` K10–K13 todos en `pass`.

## Compatibilidad

| Dimensión | Estado |
|---|---|
| Harness | DeepSeek Harness `>=0.4.0-rc.1 <0.5.0-0` (última verificación `dsh-v0.4.0-rc.1`, 2026-12-24; consulta [docs/compatibility.md](docs/compatibility.md)) |
| Node | `^24.22.3 \|\| >=26.13.1` (`node:sqlite` integrado) |
| Plataforma | Windows / macOS / Linux (cero compilación nativa) |
| Modelo | Cualquiera |

## Desarrollo y ecosistema

```sh
npm install
npm test
npm run lint && npm run test:conformance
npm run typecheck:ci && npm run check:client
npm run check:coverage && npm run check:readmes
npm run verify:self-contained && npm run verify:artifacts
```

Temas: `dsh`, `dsh-plugin`, `deepseek-harness`, `memory`, `agent-memory`, `approval`, `audit`, `sqlite`, `cordis`

- Espejos y distribución: [Espejo Gitee](https://gitee.com/perrylink/dsh-memento) · [Página dshfind](https://dshfind.com/plugins/PerryLink/dsh-memento) · [DSH Market](https://dsh.market/) · `dsh1024` ([deepseek1024.com](https://deepseek1024.com))
- Calidad y guía: [OpenSSF Scorecard](https://securityscorecards.dev/viewer/?uri=github.com/PerryLink/dsh-memento) · [dsh-plugin-doctor](https://github.com/PerryLink/dsh-plugin-doctor#verified-徽章) · [Guía de campo del ecosistema](https://perrylink.github.io/dsh-plugin-guide/)

## Familia y créditos

Parte de la familia de plugins DeepSeek Harness de [PerryLink](https://github.com/PerryLink) — consulta [docs/family.md](docs/family.md) para el catálogo completo. Gracias a [@alone-tree](https://github.com/alone-tree), [@zzproc](https://github.com/zzproc), [@Niuniu-Sir](https://github.com/Niuniu-Sir) y [@alex-debap](https://github.com/alex-debap) por diseño de producto, UX de ajustes y correcciones de errores.

Licenciado bajo [Apache License 2.0](LICENSE).
