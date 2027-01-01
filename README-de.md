<div align="center">

# dsh-memento

**Begrenzte, geschichtete, genehmigungspflichtige und prüfbare lokale Sitzungsübergreifende Speicher-Schnittstelle für DeepSeek Harness (`ctx.memory` + SQLite/JSON + MCP)**

Aktuelle Version `v0.7.1` · `DSH >=0.3.0-rc.4 <0.5.0-0` · `Node ^24.22.3 || >=26.13.1` · `SQLite / JSON` · `Apache-2.0`

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · **Deutsch** · [Русский](README-ru.md)

</div>

<p align="center">
  <img src="docs/assets/dsh-memento-shot01-drawer-budgets.png" alt="Echte Aufnahme von dsh-memento mit Budgetbalken und Memory-Drawer" width="100%">
  <br><sub>Echte DSH Web UI: <code>/memory budgets</code>-Ausgabe neben den 4-Ebenen-Zeichenbudgets im Memory-Drawer</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot02-approval-escalation.png" alt="Erzwungene Freigabe unter writePolicy auto" width="100%">
      <br><sub>Erzwungene Freigabe unter <code>writePolicy: auto</code> bei Secrets/Injection (<code>[REDACTED:secret]</code>)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot03-curate-consolidate.png" alt="Workflow /memory curate und /memory consolidate" width="100%">
      <br><sub><code>/memory curate</code> → <code>/memory consolidate</code> → <code>/memory budgets</code> Bereinigung und Budget-Rückgewinn</sub>
    </td>
  </tr>
</table>

<!-- automd:compat -->
> Kompatibilität: DSH `>=0.4.0-rc.1 <0.5.0-0` (abgestimmt auf `0.4.1-alpha.1` Standard-PTC-Modus: schreibgeschütztes `memory_recall` mit `isConcurrencySafe`) · Node `^24.22.3 || >=26.13.1` · `Apache-2.0` · Community-Plugin, nicht mit DeepSeek verbunden
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> Kumulierte npm-Downloads: **32,702** (2026-08-14 bis 2026-12-21, offizielle npm-Statistik)
<!-- /automd:npm-downloads -->

## Problemstellung & Positionierung

In längeren Projekten vergisst das Modell bei jeder neuen Sitzung Projektkonventionen und Präferenzen; unbegrenztes automatisches Schreiben bläht jedoch den System-Prompt auf und führt zu nicht nachvollziehbaren Änderungen. `dsh-memento` bietet eine begrenzte, mehrschichtige `ctx.memory`-Schnittstelle mit internem Genehmigungs-Gate und Audit-Log auf lokalem SQLite (`node:sqlite`, WAL, `0600`, Standard `$DSH_HOME/dsh-memento/memory.db`), optionalem JSON-Backend und standardmäßig schreibgeschütztem stdio-MCP-Server (`dsh-memento-mcp`).

- **Zwei Spuren × zwei Ebenen × harte Zeichenbudgets**: Trennt `user`- / `agent`-Spuren und `user-global`- / `workspace`-Ebenen je `agentPreset` mit strikten Limits (`BUDGET_EXCEEDED`, `AMBIGUOUS_MATCH`).
- **Internes Genehmigungs-Gate & Audit-Spur**: Jeder Schreibvorgang durchläuft `writePolicy` (`ask` / `auto` / `off`); unterstützt `ctx.memory.propose()` sowie `BatchImportApprovalWindow` (seit `0.7.0`) für begrenzte Stapelimporte mit Einzelgenehmigung.
- **Portables Protokoll & mehrere Oberflächen**: Unterstützt `snapshotRefresh` (`frozen` / `live` / `delta`), `recall.taskAware`, `sharedUserGlobals`, den Web-Drawer `shell.overlay` sowie `dsh-memory-protocol` v1 mit Adaptern für `mem0` / `hermes-memory-md` / `claude-code-memory-md`.

## Architektur & Datenfluss

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-memento-flow-v5-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dsh-memento-flow-v5-light.svg">
  <img alt="dsh-memento Diagramm für Schreibgenehmigung, Speicherung und Snapshot-Injektion" src="docs/assets/dsh-memento-flow-v5-light.svg" width="100%">
</picture>

1. **Kontrolliertes Schreiben & Audit**: Aufrufe über das Tool `memory`, `/memory` oder `ctx.memory.propose()` durchlaufen Budgetprüfung und `writePolicy`, bevor sie mit Audit-Eintrag in `$DSH_HOME/dsh-memento/memory.db` (oder `storageBackend: 'json'`) landen.
2. **Snapshot-Injektion & Abruf**: Beim ersten Assemble jeder Sitzung wird ein eingefrorener Snapshot injiziert (optional `live` / `delta`), während das nebenläufigkeitssichere `memory_recall` Stichwortsuche, optionale Vektorsuche und `recall.taskAware` übernimmt.
3. **Schreibgeschützte MCP-Brücke & Web-Drawer**: `dsh-memento-mcp` stellt den lokalen Speicher standardmäßig nur lesend per stdio MCP bereit (`DSH_MEMENTO_MCP_PROPOSE=1` für Vorschläge), und der Web-Drawer `shell.overlay` zeigt Einträge, Budgetbalken und Audit-Logs.

## Schnellstart in 3 Minuten

### 1. Plugin installieren

```bash
dsh plugin --profile web add dsh-memento
```

### 2. Minimale Konfiguration (sofort einsatzbereit)

Profil neu starten für Standardwerte oder Richtlinie und Budgets im Profil-Patch anpassen:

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

### 3. In einer Sitzung prüfen

Führen Sie `/memory budgets` aus, um alle vier Budgetebenen zu prüfen, oder lassen Sie das Modell per `memory_recall` nach gespeicherten Konventionen suchen.

## Konfiguration

| Schlüssel | Standard | Beschreibung |
| --- | --- | --- |
| `enabled` | `true` | Aktiviert den `ctx.memory`-Dienst, Tools und Snapshot-Injektion. |
| `panel.enabled` | `true` | Bindet den Web-UI-Drawer `shell.overlay` für Memory ein. |
| `dbPath` | `""` | Benutzerdefinierter Pfad; leer verwendet `$DSH_HOME/dsh-memento/memory.db`. |
| `budgets.user.userGlobal` | `2000` | Harte Zeichengrenze für Spur `user`, Ebene `user-global` (je Ebene konfigurierbar). |
| `writePolicy` | `ask` | Genehmigungsrichtlinie: `ask` (einzeln bestätigen), `auto` (direkt speichern) oder `off` (nur lesend). |
| `language` | `en` | Sprache für Panel, Befehle und Hinweise (z. B. `en` / `zh`). |
| `retrieval.vector` | `false` | Aktiviert optionale Vektorsuche (erfordert Embedding-Provider wie `./embedding-openai`). |

## Tools, Befehle & Sicherheitsgrenzen

- **Modell-Tools**: `memory` (CRUD, Konsolidierung und Kuratierung unter `writePolicy` und Budgets) sowie `memory_recall` (nur lesend, `isConcurrencySafe`, unterstützt `recall.taskAware`).
- **Slash-Befehl**: `/memory` unterstützt `list`, `query`, `add`, `remove`, `consolidate`, `curate`, `proposals`, `budgets`, `audit`, `export`, `import <path>` und `adapters`.
- **Sicherheit & Datenschutz**: Lokale SQLite-Datei mit Rechten `0600` und null Standard-Netzwerkverkehr; `dsh-memento-mcp` ist standardmäßig schreibgeschützt; Stapelimporte laufen über `BatchImportApprovalWindow` ohne Umgehung von Budgets oder Audit.

## Weiterführende Dokumente & Lizenz

- Architektur & Protokoll: [ARCHITECTURE.md](ARCHITECTURE.md) · [docs/protocol-v1.md](docs/protocol-v1.md) · [docs/adapters-guide.md](docs/adapters-guide.md)
- Details & Änderungsprotokoll: [docs/DETAIL.md](docs/DETAIL.md) · [CHANGELOG.md](CHANGELOG.md) · [PRIVACY.md](PRIVACY.md)
- Lizenz: Veröffentlicht unter [Apache License 2.0](LICENSE).
