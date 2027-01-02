<div align="center">

# dsh-memento

**Couche de mémoire locale inter-sessions bornée, hiérarchisée, soumise à approbation et auditable pour DeepSeek Harness (`ctx.memory` + SQLite/JSON + MCP)**

Version actuelle `v0.7.2` · `DSH >=0.3.0-rc.4 <0.5.0-0` · `Node ^24.22.3 || >=26.13.1` · `SQLite / JSON` · `Apache-2.0`

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · **Français** · [Deutsch](README-de.md) · [Русский](README-ru.md)

</div>

<p align="center">
  <img src="docs/assets/dsh-memento-shot01-drawer-budgets.png" alt="Capture réelle de dsh-memento avec barres de budget et tiroir Memory" width="100%">
  <br><sub>Capture réelle de DSH Web UI : sortie <code>/memory budgets</code> et barres de budget à 4 couches du tiroir Memory</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot02-approval-escalation.png" alt="Validation forcée sous writePolicy auto" width="100%">
      <br><sub>Validation forcée sous <code>writePolicy: auto</code> sur secret/injection (masqué en <code>[REDACTED:secret]</code>)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot03-curate-consolidate.png" alt="Flux /memory curate et /memory consolidate" width="100%">
      <br><sub><code>/memory curate</code> → <code>/memory consolidate</code> → <code>/memory budgets</code> consolidation et gain de budget</sub>
    </td>
  </tr>
</table>

<!-- automd:compat -->
> Compatibilité : DSH `>=0.4.0-rc.1 <0.5.0-0` (aligné sur le mode PTC par défaut de `0.4.1-alpha.1` : `memory_recall` en lecture seule annoté `isConcurrencySafe`) · Node `^24.22.3 || >=26.13.1` · `Apache-2.0` · Plugin communautaire, non affilié à DeepSeek
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> Téléchargements npm cumulés : **32,702** (2026-08-14 au 2026-12-21, statistiques officielles npm)
<!-- /automd:npm-downloads -->

## Problème et positionnement

Sur des projets longs, le modèle oublie les conventions du dépôt et vos préférences à chaque nouvelle session ; à l'inverse, des écritures automatiques sans garde-fou font gonfler le prompt système et introduisent des modifications opaques. `dsh-memento` fournit à DeepSeek Harness une interface `ctx.memory` bornée, stratifiée, protégée par une porte d'approbation interne et un journal d'audit sur SQLite local (`node:sqlite`, WAL, `0600`, par défaut `$DSH_HOME/dsh-memento/memory.db`), avec backend JSON optionnel et serveur MCP stdio en lecture seule par défaut (`dsh-memento-mcp`).

- **Deux pistes × deux portées × budgets stricts** : Sépare les pistes `user` / `agent` et les portées `user-global` / `workspace` isolées par `agentPreset`, avec plafonds de caractères stricts (`BUDGET_EXCEEDED`, `AMBIGUOUS_MATCH`).
- **Porte d'approbation interne et audit** : Chaque écriture passe par `writePolicy` (`ask` / `auto` / `off`) ; prend en charge le bus `ctx.memory.propose()` et `BatchImportApprovalWindow` (ajouté en `0.7.0`) pour l'importation par lots avec approbation unique bornée.
- **Protocole portable et surfaces multiples** : Supporte `snapshotRefresh` (`frozen` / `live` / `delta`), `recall.taskAware`, `sharedUserGlobals`, le tiroir Web `shell.overlay` et `dsh-memory-protocol` v1 avec adaptateurs `mem0` / `hermes-memory-md` / `claude-code-memory-md`.

## Architecture et flux de données

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-memento-flow-v5-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dsh-memento-flow-v5-light.svg">
  <img alt="Schéma d'approbation d'écriture, stockage et injection d'instantané de dsh-memento" src="docs/assets/dsh-memento-flow-v5-light.svg" width="100%">
</picture>

1. **Écritures contrôlées et audit** : Les appels via l'outil `memory`, `/memory` ou `ctx.memory.propose()` passent la vérification de budget et `writePolicy` avant d'être enregistrés dans `$DSH_HOME/dsh-memento/memory.db` (ou `storageBackend: 'json'`) avec trace d'audit.
2. **Injection d'instantané et rappel** : Le premier assemble de session injecte un instantané figé (modes optionnels `live` / `delta`), tandis que `memory_recall` (lecture seule, `isConcurrencySafe`) gère la recherche par mots-clés, vectorielle optionnelle et `recall.taskAware`.
3. **Pont MCP en lecture seule et tiroir Web** : `dsh-memento-mcp` expose le stockage local en MCP stdio en lecture seule par défaut (`DSH_MEMENTO_MCP_PROPOSE=1` pour proposer), et le tiroir Web `shell.overlay` affiche entrées, barres de budget et audit.

## Démarrage rapide en 3 minutes

### 1. Installer le plugin

```bash
dsh plugin --profile web add dsh-memento
```

### 2. Configuration minimale (prêt à l'emploi)

Redémarrez le profil pour utiliser les valeurs par défaut, ou surchargez la politique et les budgets dans votre patch de profil :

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

### 3. Vérifier dans une session

Exécutez `/memory budgets` pour consulter les budgets des quatre couches ou demandez au modèle d'appeler `memory_recall` pour retrouver vos conventions.

## Configuration

| Clé | Défaut | Description |
| --- | --- | --- |
| `enabled` | `true` | Active le service `ctx.memory`, les outils et l'injection d'instantané. |
| `panel.enabled` | `true` | Monte le tiroir Web UI `shell.overlay` Memory. |
| `dbPath` | `""` | Chemin personnalisé ; vide utilise `$DSH_HOME/dsh-memento/memory.db`. |
| `budgets.user.userGlobal` | `2000` | Plafond strict de caractères pour la piste `user`, portée `user-global`. |
| `writePolicy` | `ask` | Politique d'approbation : `ask` (chaque écriture), `auto` (automatique) ou `off` (lecture seule). |
| `language` | `en` | Langue du panneau, des commandes et des libellés (ex. `en` / `zh`). |
| `retrieval.vector` | `false` | Active la recherche vectorielle optionnelle (nécessite un fournisseur d'embeddings tel que `./embedding-openai`). |

## Outils, commandes et limites de sécurité

- **Outils du modèle** : `memory` (CRUD, consolidation et curation sous `writePolicy` et budgets) et `memory_recall` (lecture seule, `isConcurrencySafe`, compatible `recall.taskAware`).
- **Commande slash** : `/memory` prend en charge `list`, `query`, `add`, `remove`, `consolidate`, `curate`, `proposals`, `budgets`, `audit`, `export`, `import <path>` et `adapters`.
- **Sécurité et confidentialité** : SQLite local en droits `0600` sans trafic réseau par défaut ; `dsh-memento-mcp` est en lecture seule par défaut ; les imports par lots passent par `BatchImportApprovalWindow` sans contourner budgets ni audit.

## Documentation et licence

- Architecture et protocole : [ARCHITECTURE.md](ARCHITECTURE.md) · [docs/protocol-v1.md](docs/protocol-v1.md) · [docs/adapters-guide.md](docs/adapters-guide.md)
- Détails et journal : [docs/DETAIL.md](docs/DETAIL.md) · [CHANGELOG.md](CHANGELOG.md) · [PRIVACY.md](PRIVACY.md)
- Licence : Distribué sous [Apache License 2.0](LICENSE).
