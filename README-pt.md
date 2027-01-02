<div align="center">

# dsh-memento

**Camada de memória local entre sessões delimitada, em níveis, com porta de aprovação e auditoria para o DeepSeek Harness (`ctx.memory` + SQLite/JSON + MCP)**

Versão atual `v0.7.2` · `DSH >=0.3.0-rc.4 <0.5.0-0` · `Node ^24.22.3 || >=26.13.1` · `SQLite / JSON` · `Apache-2.0`

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · **Português** · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

</div>

<p align="center">
  <img src="docs/assets/dsh-memento-shot01-drawer-budgets.png" alt="Captura real do dsh-memento com barras de orçamento e gaveta Memory" width="100%">
  <br><sub>Captura real da DSH Web UI: saída de <code>/memory budgets</code> ao lado das barras de orçamento de 4 camadas</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot02-approval-escalation.png" alt="Aprovação forçada sob writePolicy auto" width="100%">
      <br><sub>Aprovação forçada sob <code>writePolicy: auto</code> para segredos/injeção (<code>[REDACTED:secret]</code>)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot03-curate-consolidate.png" alt="Fluxo /memory curate e /memory consolidate" width="100%">
      <br><sub><code>/memory curate</code> → <code>/memory consolidate</code> → <code>/memory budgets</code> consolidação e recuperação de orçamento</sub>
    </td>
  </tr>
</table>

<!-- automd:compat -->
> Compatibilidade: DSH `>=0.4.0-rc.1 <0.5.0-0` (alinhado ao modo PTC padrão da `0.4.1-alpha.1`: `memory_recall` somente leitura marcado com `isConcurrencySafe`) · Node `^24.22.3 || >=26.13.1` · `Apache-2.0` · Plugin comunitário, sem vínculo oficial com a DeepSeek
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> Downloads acumulados no npm: **32,702** (2026-08-14 a 2026-12-21, estatísticas oficiais do npm)
<!-- /automd:npm-downloads -->

## Problema e posicionamento

Em projetos longos, o modelo esquece convenções do repositório e preferências do usuário a cada nova sessão; porém, gravações automáticas irrestritas inflam o prompt de sistema e introduzem alterações sem rastreabilidade. O `dsh-memento` oferece uma interface `ctx.memory` delimitada, em camadas, com porta de aprovação interna e trilha de auditoria sobre SQLite local (`node:sqlite`, WAL, `0600`, padrão `$DSH_HOME/dsh-memento/memory.db`), backend JSON opcional e servidor MCP stdio somente leitura por padrão (`dsh-memento-mcp`).

- **Duas trilhas × dois escopos × limites rígidos de caracteres**: Separa trilhas `user` / `agent` e escopos `user-global` / `workspace` isolados por `agentPreset`, com tetos rígidos (`BUDGET_EXCEEDED`, `AMBIGUOUS_MATCH`).
- **Porta de aprovação interna e auditoria**: Toda gravação passa por `writePolicy` (`ask` / `auto` / `off`); suporta o barramento `ctx.memory.propose()` e `BatchImportApprovalWindow` (na `0.7.0`) para importações em lote com aprovação única delimitada.
- **Protocolo portátil e múltiplas superfícies**: Suporta `snapshotRefresh` (`frozen` / `live` / `delta`), `recall.taskAware`, `sharedUserGlobals`, gaveta Web `shell.overlay` e `dsh-memory-protocol` v1 com adaptadores `mem0` / `hermes-memory-md` / `claude-code-memory-md`.

## Arquitetura e fluxo de dados

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-memento-flow-v5-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dsh-memento-flow-v5-light.svg">
  <img alt="Diagrama de aprovação de gravação, armazenamento e injeção de snapshot do dsh-memento" src="docs/assets/dsh-memento-flow-v5-light.svg" width="100%">
</picture>

1. **Gravações controladas e auditoria**: Chamadas via ferramenta `memory`, comando `/memory` ou `ctx.memory.propose()` passam por pré-verificação de orçamento e `writePolicy` antes de gravar em `$DSH_HOME/dsh-memento/memory.db` (ou `storageBackend: 'json'`) com registro de auditoria.
2. **Injeção de snapshot e recuperação**: O primeiro assemble da sessão injeta um snapshot congelado (com modos opcionais `live` / `delta`), enquanto `memory_recall` (somente leitura, `isConcurrencySafe`) realiza busca por palavras-chave, vetorial opcional e `recall.taskAware`.
3. **Ponte MCP somente leitura e gaveta Web**: `dsh-memento-mcp` expõe o banco local via stdio MCP em modo somente leitura por padrão (`DSH_MEMENTO_MCP_PROPOSE=1` para propostas), e a gaveta Web `shell.overlay` exibe entradas, barras de orçamento e auditoria.

## Início rápido em 3 minutos

### 1. Instalar o plugin

```bash
dsh plugin --profile web add dsh-memento
```

### 2. Configuração mínima (pronto para uso)

Reinicie o perfil para usar os padrões ou sobrescreva política e orçamentos no patch do perfil:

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

### 3. Verificar em uma sessão

Execute `/memory budgets` para ver os orçamentos das quatro camadas ou peça ao modelo que chame `memory_recall` para buscar convenções salvas.

## Configuração

| Chave | Padrão | Descrição |
| --- | --- | --- |
| `enabled` | `true` | Habilita o serviço `ctx.memory`, ferramentas e injeção de snapshot. |
| `panel.enabled` | `true` | Monta a gaveta `shell.overlay` de Memory na Web UI. |
| `dbPath` | `""` | Caminho personalizado; vazio usa `$DSH_HOME/dsh-memento/memory.db`. |
| `budgets.user.userGlobal` | `2000` | Limite rígido de caracteres para a trilha `user` no escopo `user-global`. |
| `writePolicy` | `ask` | Política de aprovação: `ask` (aprovar cada gravação), `auto` (gravar direto) ou `off` (somente leitura). |
| `language` | `en` | Idioma do painel, comandos e avisos (ex.: `en` / `zh`). |
| `retrieval.vector` | `false` | Habilita busca vetorial opcional (requer provedor de embeddings como `./embedding-openai`). |

## Ferramentas, comandos e limites de segurança

- **Ferramentas do modelo**: `memory` (CRUD, consolidação e curadoria sob `writePolicy` e orçamentos) e `memory_recall` (somente leitura, `isConcurrencySafe`, com suporte a `recall.taskAware`).
- **Comando slash**: `/memory` suporta `list`, `query`, `add`, `remove`, `consolidate`, `curate`, `proposals`, `budgets`, `audit`, `export`, `import <path>` e `adapters`.
- **Segurança e privacidade**: SQLite local com permissões `0600` e zero tráfego de saída padrão; `dsh-memento-mcp` é somente leitura por padrão; importações em lote passam por `BatchImportApprovalWindow` sem contornar orçamentos ou auditoria.

## Leitura complementar e licença

- Arquitetura e protocolo: [ARCHITECTURE.md](ARCHITECTURE.md) · [docs/protocol-v1.md](docs/protocol-v1.md) · [docs/adapters-guide.md](docs/adapters-guide.md)
- Detalhes e histórico: [docs/DETAIL.md](docs/DETAIL.md) · [CHANGELOG.md](CHANGELOG.md) · [PRIVACY.md](PRIVACY.md)
- Licença: Distribuído sob a [Apache License 2.0](LICENSE).
