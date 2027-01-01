<div align="center">

# dsh-memento

**Capa de memoria local entre sesiones acotada, por niveles, con puerta de aprobación y auditoría para DeepSeek Harness (`ctx.memory` + SQLite/JSON + MCP)**

Versión actual `v0.7.1` · `DSH >=0.3.0-rc.4 <0.5.0-0` · `Node ^24.22.3 || >=26.13.1` · `SQLite / JSON` · `Apache-2.0`

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · **Español** · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

</div>

<p align="center">
  <img src="docs/assets/dsh-memento-shot01-drawer-budgets.png" alt="Captura real de dsh-memento con barras de presupuesto y panel Memory" width="100%">
  <br><sub>Captura real de DSH Web UI: salida de <code>/memory budgets</code> junto a las barras de presupuesto de 4 capas</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot02-approval-escalation.png" alt="Bloqueo con aprobación forzada bajo writePolicy auto" width="100%">
      <br><sub>Aprobación forzada bajo <code>writePolicy: auto</code> ante secretos/inyección (<code>[REDACTED:secret]</code>)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot03-curate-consolidate.png" alt="Flujo /memory curate y /memory consolidate" width="100%">
      <br><sub><code>/memory curate</code> → <code>/memory consolidate</code> → <code>/memory budgets</code> limpieza y liberación de presupuesto</sub>
    </td>
  </tr>
</table>

<!-- automd:compat -->
> Compatibilidad: DSH `>=0.4.0-rc.1 <0.5.0-0` (alineado con el modo PTC predeterminado de `0.4.1-alpha.1`: `memory_recall` de solo lectura marcado con `isConcurrencySafe`) · Node `^24.22.3 || >=26.13.1` · `Apache-2.0` · Plugin comunitario, no afiliado a DeepSeek
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> Descargas acumuladas en npm: **32,702** (2026-08-14 a 2026-12-21, estadísticas oficiales de npm)
<!-- /automd:npm-downloads -->

## Problema y posicionamiento

En proyectos largos, los modelos olvidan convenciones del espacio de trabajo y preferencias personales en cada nueva sesión; sin embargo, permitir escrituras automáticas sin control infla el prompt del sistema y genera cambios imposibles de rastrear. `dsh-memento` ofrece una interfaz `ctx.memory` acotada, por capas, con puerta de aprobación interna y registro de auditoría sobre SQLite local (`node:sqlite`, WAL, `0600`, por defecto `$DSH_HOME/dsh-memento/memory.db`), backend JSON opcional y servidor MCP stdio de solo lectura por defecto (`dsh-memento-mcp`).

- **Dos pistas × dos ámbitos × presupuestos estrictos de caracteres**: Separa pistas `user` / `agent` y ámbitos `user-global` / `workspace` aislados por `agentPreset`, con topes rígidos (`BUDGET_EXCEEDED`, `AMBIGUOUS_MATCH`).
- **Puerta de aprobación interna y auditoría**: Cada escritura pasa por `writePolicy` (`ask` / `auto` / `off`); admite el bus `ctx.memory.propose()` y `BatchImportApprovalWindow` (desde `0.7.0`) para importaciones por lotes con una sola aprobación acotada.
- **Protocolo portable y múltiples superficies**: Compatible con `snapshotRefresh` (`frozen` / `live` / `delta`), `recall.taskAware`, `sharedUserGlobals`, panel `shell.overlay` en Web y `dsh-memory-protocol` v1 con adaptadores `mem0` / `hermes-memory-md` / `claude-code-memory-md`.

## Arquitectura y flujo de datos

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-memento-flow-v5-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dsh-memento-flow-v5-light.svg">
  <img alt="Diagrama de aprobación de escritura, almacenamiento e inyección de instantáneas de dsh-memento" src="docs/assets/dsh-memento-flow-v5-light.svg" width="100%">
</picture>

1. **Escrituras controladas y auditoría**: Las invocaciones desde la herramienta `memory`, `/memory` o `ctx.memory.propose()` pasan la comprobación de presupuesto y `writePolicy` antes de guardarse en `$DSH_HOME/dsh-memento/memory.db` (o `storageBackend: 'json'`) con entrada de auditoría.
2. **Inyección de instantáneas y recuperación**: El primer assemble de cada sesión inyecta una instantánea congelada (con modos opcionales `live` / `delta`), mientras `memory_recall` (solo lectura, `isConcurrencySafe`) gestiona búsqueda por palabras clave, vectorial opcional y `recall.taskAware`.
3. **Puente MCP de solo lectura y panel Web**: `dsh-memento-mcp` expone el almacén local por stdio MCP en modo solo lectura por defecto (`DSH_MEMENTO_MCP_PROPOSE=1` para proponer) y el panel Web `shell.overlay` muestra entradas, barras de presupuesto y auditoría.

## Inicio rápido en 3 minutos

### 1. Instalar el plugin

```bash
dsh plugin --profile web add dsh-memento
```

### 2. Configuración mínima (funciona de serie)

Reinicia el perfil para usar los valores predeterminados o ajusta la política y presupuestos en el parche del perfil:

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

### 3. Verificar en una sesión

Ejecuta `/memory budgets` para inspeccionar los presupuestos de cuatro capas o pide al modelo que llame a `memory_recall` para consultar convenciones guardadas.

## Configuración

| Clave | Predeterminado | Descripción |
| --- | --- | --- |
| `enabled` | `true` | Activa el servicio `ctx.memory`, las herramientas y la inyección de instantáneas. |
| `panel.enabled` | `true` | Monta el panel `shell.overlay` de Memory en la Web UI. |
| `dbPath` | `""` | Ruta personalizada; vacía usa `$DSH_HOME/dsh-memento/memory.db`. |
| `budgets.user.userGlobal` | `2000` | Límite estricto de caracteres para la pista `user` en ámbito `user-global`. |
| `writePolicy` | `ask` | Política de aprobación: `ask` (consultar cada escritura), `auto` (guardar directo) u `off` (solo lectura). |
| `language` | `en` | Idioma de panel, comandos y avisos (p. ej. `en` / `zh`). |
| `retrieval.vector` | `false` | Activa la recuperación vectorial opcional (requiere proveedor de embeddings como `./embedding-openai`). |

## Herramientas, comandos y límites de seguridad

- **Herramientas del modelo**: `memory` (CRUD, consolidación y curado bajo `writePolicy` y presupuestos) y `memory_recall` (solo lectura, `isConcurrencySafe`, compatible con `recall.taskAware`).
- **Comando slash**: `/memory` admite `list`, `query`, `add`, `remove`, `consolidate`, `curate`, `proposals`, `budgets`, `audit`, `export`, `import <path>` y `adapters`.
- **Seguridad y privacidad**: SQLite local con permisos `0600` y cero tráfico saliente por defecto; `dsh-memento-mcp` es solo lectura por defecto; las importaciones por lotes pasan por `BatchImportApprovalWindow` sin omitir presupuestos ni auditoría.

## Lecturas adicionales y licencia

- Arquitectura y protocolo: [ARCHITECTURE.md](ARCHITECTURE.md) · [docs/protocol-v1.md](docs/protocol-v1.md) · [docs/adapters-guide.md](docs/adapters-guide.md)
- Detalles y cambios: [docs/DETAIL.md](docs/DETAIL.md) · [CHANGELOG.md](CHANGELOG.md) · [PRIVACY.md](PRIVACY.md)
- Licencia: Distribuido bajo [Apache License 2.0](LICENSE).
