# dsh-memento

[![npm version](https://img.shields.io/npm/v/dsh-memento?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-memento)
[![CI status](https://img.shields.io/github/actions/workflow/status/PerryLink/dsh-memento/ci.yml?branch=main&label=CI&style=flat-square&labelColor=2B3245)](https://github.com/PerryLink/dsh-memento/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-3366CC?style=flat-square&labelColor=2B3245)](LICENSE)
[![npm downloads](https://img.shields.io/npm/dm/dsh-memento?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-memento)
[![dshfind downloads](https://dshfind.com/api/badge/PerryLink/dsh-memento?metric=downloads)](https://dshfind.com/plugins/PerryLink/dsh-memento?ref=badge)

**Permita que os modelos lembrem o que importa entre sessões enquanto cada gravação passa por um portão de aprovação e deixa uma trilha de auditoria reconstruível.**

Uma costura de capacidade `ctx.memory` com tipagem segura e provedor SQLite local (`node:sqlite`, WAL, `0600`, padrão `$DSH_HOME/dsh-memento/memory.db`) para o DeepSeek Harness: inclui as ferramentas `memory` e `memory_recall`, injeção de snapshot congelado no system prompt, orçamentos rígidos de caracteres por camada em 2 trilhas × 2 camadas × `agentPreset`, e um servidor MCP stdio somente leitura (com proposta opt-in) `dsh-memento-mcp`.

<!-- automd:compat -->
> Compatibilidade: DSH `>=0.4.0-rc.1 <0.5.0-0` · Node `^24.22.3 || >=26.13.1` · Licença `Apache-2.0` · Última verificação `dsh-v0.4.0-rc.1` (2026-12-24)
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> Downloads acumulados no npm: **32,702** (2026-08-14 a 2026-12-21, [API oficial](https://api.npmjs.org/downloads/point/2026-08-14:2026-12-21/dsh-memento); contagem bruta do npm incl. CI/espelhos/bots)
<!-- /automd:npm-downloads -->

[简体中文](README.md) · [English](README-en.md) · [Español](README-es.md) · [Português](README-pt.md) · [हिन्दी](README-hi.md)

```sh
dsh plugin --profile web add dsh-memento
```

![Real screenshot of dsh-memento Memory drawer in DeepSeek Harness Web UI showing entries across four layers, character budget bars, and audit tail](docs/assets/dsh-memento-hero-real.png)

*Captura real (2026-12-13, DSH `dsh-v0.3.0-rc.1` Web UI, 1440×900): gaveta de Memória exibindo 5 entradas gravadas via `/memory`, barras de orçamento por camada e cauda de auditoria; captura da página de configurações em [docs/assets/dsh-memento-settings-real.png](docs/assets/dsh-memento-settings-real.png).*

*Plugin comunitário, sem afiliação com a DeepSeek. Repositório canônico: <https://github.com/PerryLink/dsh-memento> ([espelho no Gitee](https://gitee.com/perrylink/dsh-memento)).*

## O que é

`dsh-memento` fornece uma costura de memória local **limitada, auditável, portátil e com permissões** para o DeepSeek Harness: trilhas `user` e `agent` × camadas `user-global` e `workspace` × isolamento por `agentPreset`, cada uma com orçamentos rígidos de caracteres. A linha 0.6.x adiciona `snapshotRefresh` (`frozen` / `live` / `delta`), `recall.taskAware`, o barramento `ctx.memory.propose()`, `sharedUserGlobals`, `storageBackend: 'json'` opcional e uma gaveta `shell.overlay`; 0.7.0 adiciona `BatchImportApprovalWindow` (`lib/batch-import.mjs`) para importações em lote com aprovação única limitada. Seu design incorpora lições do [Claude Code `CLAUDE.md`](https://code.claude.com/docs/en/memory) (transparência em texto puro por camadas), [Codex `AGENTS.md`](https://developers.openai.com/codex/cli/agents-md) (injeção automática por workspace) e Hermes `memory.md` (aplicar aprovação de gravação dentro do serviço em vez da camada de ferramenta).

![dsh-memento architecture diagram showing session writes passing budget checks and the in-service approval gate into memory.db, frozen snapshot injection on next session assemble, and read-only MCP access](docs/assets/dsh-memento-flow-v5-light.svg)

*Arquitetura: gravações passam por checagens de orçamento e pelo portão de aprovação no serviço (`writePolicy` `ask`/`auto`/`off`) até `$DSH_HOME/dsh-memento/memory.db`; a primeira montagem da sessão seguinte injeta um snapshot congelado (`order: -50`); o endpoint MCP é somente leitura por padrão.*

## Início rápido

1. **Instalar** (npm recomendado; zero etapa de build; reinicie o perfil para ativar):

   ```sh
   # Canal npm (recomendado)
   dsh plugin --profile web add dsh-memento
   # Canal git (último main; equivalente a git+https://github.com/PerryLink/dsh-memento.git)
   dsh plugin --profile web add github:PerryLink/dsh-memento
   ```

2. **Configuração mínima** (funciona de imediato; o exemplo explicita política de escrita e orçamentos):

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

3. **Verificar e desinstalar**:

   ```sh
   dsh --profile web --dump-config | grep -A3 'id: memento'
   # Windows PowerShell
   dsh --profile web --dump-config | Select-String 'id: memento'
   # Na sessão: /memory budgets e /memory list
   # Desinstalar: dsh plugin --profile web remove dsh-memento (mantém o BD local e logs de sessão)
   ```

### Sobrecarga em execução e resumo de permissões

| Dimensão | Detalhes |
|---|---|
| Superfícies montadas | Ferramentas `memory` e `memory_recall`, comando `/memory`, gaveta somente leitura `shell.overlay`, seção Settings e servidor stdio `dsh-memento-mcp` |
| Permissões declaradas | `harness:tool`, `filesystem:read`, `filesystem:write`, `network:none`, `subprocess:none`, `credentials:none` |
| Rotas e fronteira | Três rotas de painel somente leitura (`/api/memento/entries\|audit\|proposals`) exigem `auth: 'required'`; toda gravação passa pelo portão de aprovação no serviço |
| Rede e dependências | O plugin principal tem zero rede, zero credenciais e zero telemetria (`dsh-memento/embedding-openai` opcional só é importado por complementos externos); usa `node:sqlite` embutido sem compilação nativa |

### Instalar pelo DSH Desktop Market

Navegue por todos os plugins PerryLink no DSH Desktop Market: **Market → Sources → Add Source → cole** `https://perrylink-dsh-catalog.perrylink.workers.dev/catalog-source.json` **→ Select**. A instalação continua passando pela verificação de identidade npm e pela sua confirmação.

## Recursos principais

- **Portão de aprovação incontornável no serviço**: Todo caminho de escrita (`add` / `replace` / `remove` / `seed`) passa pela cascata de aprovação dentro de `ctx.memory`; `writePolicy` (`ask` / `auto` / `off`) fica oculto do modelo, payloads carregam o texto completo modificado e gravações negadas são auditadas.
- **Memória é dado, não instrução**: Snapshots congelados declaram limites de dados explícitos e renderizam tags `[source:...] [scope:...]`; `writePolicy: auto` confia apenas em `dsh-memento`, `command` e `proposal` por padrão, escalando escritas externas/de ferramentas ou padrões de injeção/segredos para aprovação humana.
- **Orçamentos rígidos de caracteres e erros explícitos**: Impõe limites estritos por trilha e camada e retorna erros estruturados `BUDGET_EXCEEDED` ou `AMBIGUOUS_MATCH` em vez de truncar silenciosamente.
- **Trilha de auditoria adaptativa**: Snapshots entram literalmente em `system/message`; gravações são reconstruíveis a partir de `approval/asked` + `approval/decided` mais a tabela `audit` do plugin, com `/memory audit` reportando o status de eventos de sessão do host.

### Ferramentas, comandos e servidor MCP

| Superfície | Tipo | Descrição |
|---|---|---|
| `memory` | Ferramenta | `add` / `replace` / `remove` / `consolidate` / `query` / `propose` com orientação Save/Skip |
| `memory_recall` | Ferramenta | Busca limitada em memória mais trechos recentes visíveis do histórico da sessão (exclui cadeia de pensamento) |
| `/memory` | Comando | `list` · `query` · `add` · `remove` · `consolidate` · `curate` · `proposals` · `budgets` · `audit` · `export` · `import <path>` · `adapters` |
| `dsh-memento-mcp` | stdio MCP | NDJSON JSON-RPC 2.0; somente leitura `memory_search` / `memory_stats` por padrão; `DSH_MEMENTO_MCP_PROPOSE=1` habilita `memory_propose` |
| Gaveta Web e Settings | Cliente | Gaveta somente leitura `shell.overlay` (navegar/buscar/orçamentos/auditoria) + ajustes `.volatile()` ao vivo |

Clientes MCP externos (como Claude Desktop ou Codex) podem executar `npx -y dsh-memento-mcp` com `DSH_MEMENTO_DB_PATH` (padrão `$DSH_HOME/dsh-memento/memory.db`) para busca somente leitura.

### `dsh-memory-protocol` v1 e adaptadores

Implementa o contrato aberto entre plugins [docs/protocol-v1.md](docs/protocol-v1.md) e sua suíte de conformidade, além de adaptadores puros de dados embutidos (`mem0`, `hermes-memory-md`, `claude-code-memory-md`) via `ctx.memoryAdapters` — veja [docs/adapters-guide.md](docs/adapters-guide.md).

### Exemplos

Sucesso observado (`memory_stats` em `dsh-memento-mcp`):

```json
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"memory_stats","arguments":{}}}
```

```json
{"total":3,"namespaces":[{"track":"agent","scope":"user-global","count":1},{"track":"agent","scope":"workspace","count":1},{"track":"user","scope":"workspace","count":1}]}
```

Ramo de falha observado (`memory_search` sem `query`):

```text
{"jsonrpc":"2.0","id":10,"result":{"content":[{"type":"text","text":"invalid arguments: query must be a non-empty string"}],"isError":true}}
```

## Configuração

Todas as configurações são campos `Config` do Schemastery que falham explicitamente ao carregar quando inválidos. Todas as chaves exceto `enabled` são `.volatile()` e editáveis ao vivo em DSH Settings (namespace `memento`).

Chaves mais usadas:

| Chave | Padrão | Significado |
|---|---|---|
| `enabled` | `true` | Chave geral; `false` remove todos os serviços, ferramentas, snapshots, comandos e painel |
| `panel.enabled` | `true` | Mostra ou oculta o botão flutuante do painel Web |
| `dbPath` | `''` → `$DSH_HOME/dsh-memento/memory.db` | Caminho SQLite local (absoluto ou relativo a `$DSH_HOME`) |
| `budgets.user.userGlobal` | `2000` | Orçamento rígido de caracteres para `user` / `user-global` |
| `writePolicy` | `'ask'` | Política padrão de escrita: `ask` / `auto` / `off` (oculta do modelo) |
| `language` | `'en'` | Idioma do texto visível ao modelo e saída de comandos: `en` / `zh` |
| `retrieval.vector` | `false` | Ativa busca semântica; degrada suavemente para substring sem provedor |

Veja [docs/configuration.md](docs/configuration.md) para todas as **26 chaves base + adições da 0.6.0** (incluindo `commandListLimit`, `commandAuditLimit`, `snapshotRefresh` e `storageBackend`) e exemplos de patch de perfil.

## Perguntas frequentes (FAQ)

### Onde as memórias ficam armazenadas e elas vazam nos logs de sessão?

As memórias ficam localmente em `$DSH_HOME/dsh-memento/memory.db` (`node:sqlite`, WAL, POSIX `0600`) com zero rede e zero credenciais. Apenas o texto do snapshot congelado injetado no prompt entra em `system/message` para auditabilidade; o banco nunca sai da sua máquina e desinstalar o preserva.

### A auditoria quebra quando o host não reconhece eventos de sessão `memory/*`?

Não. O portão adaptativo permanece fechado para manter sessões carregáveis, enquanto pares `approval/asked` + `approval/decided` e a tabela `audit` do plugin mantêm auditabilidade completa das gravações e `/memory audit` informa o status do host explicitamente.

### Haverá conflito com outros plugins?

Não. Ferramentas têm namespace próprio, as quatro chaves de serviço (`memory`, `memoryAdapters`, `memoryEmbedding`, `memoryRetrieval`) não são de núcleo, a gaveta monta no slot público `shell.overlay` e nenhum global ou linha nativa é modificado.

### Ele trunca silenciosamente quando fica cheio e qual é a sobrecarga?

Nunca. Camadas cheias lançam erros estruturados `BUDGET_EXCEEDED`. O provedor é um banco SQLite síncrono local de conexão única com zero chamadas de modelo, e snapshots congelados são renderizados uma vez por sessão para estabilidade do cache de prompt.

## Limites de segurança

- **Somente costuras públicas**: Consome `tools`, `systemPrompt` e a costura oficial de aprovação sem modificar internos do host.
- **Zero rede e zero credenciais no núcleo**: Banco SQLite local `0600`; a fábrica opcional `dsh-memento/embedding-openai` nunca é importada pelo plugin principal e só executa se o usuário instalar um complemento e definir `retrieval.embeddingId`.
- **Falha explícita**: Bancos corrompidos, esquemas mais novos ou edições fora do limite falham imediatamente.
- **Um processo, um BD**: Processos concorrentes compartilhando `$DSH_HOME` seguem o bloqueio last-writer-wins do SQLite.
- **Defesas contra envenenamento**: Cabeçalhos explícitos de limite de dados, tags `[source:...] [scope:...]`, allowlist de fontes confiáveis em `auto` e escalonamento best-effort de injeções/segredos para aprovação humana.

## Permissões e dados

- **Permissões declaradas**: `harness:tool`, `filesystem:read`, `filesystem:write`, `network:none`, `subprocess:none`, `shell:none`, `python:none`, `credentials:none`.
- **Armazenamento**: Local `$DSH_HOME/dsh-memento/memory.db` (ou `memory.json` opcional).
- **Telemetria**: Nenhuma. Sem analytics, contas ou envio de dados à PerryLink — veja [PRIVACY.md](PRIVACY.md).

## Limitações conhecidas

- **Eventos de sessão `memory/*` aguardam suporte no registro do host**: Quando suportados, o portão adaptativo ativa a emissão automaticamente.
- **`ask` exige um interlocutor**: Sem interlocutor UI/ACP, gravações falham fechado (use `unattendedWrites` explicitamente em configurações headless).
- **Detecção de injeção best-effort**: Escala padrões óbvios em `auto`, mas não é um sanitizador; allowlists de fontes e o portão de aprovação continuam sendo a fronteira.
- **Sem índice FTS5**: A busca padrão usa correspondência de substring `instr` sem distinção de maiúsculas (compatível com CJK).

## Interoperabilidade

- **Zero colisões de namespace**: Fornece apenas `memory`, `memoryAdapters`, `memoryEmbedding` e `memoryRetrieval`; rotas do painel usam prefixo dedicado com `auth: 'required'`.
- **Delegação em cascata de aprovação**: Escuta `approval/request` com delegação estrita via `next()` para nunca bloquear plugins irmãos.
- **Verificação estática**: Verificado contra DSH `0.4.0-rc.1`; `dsh-plugin-doctor` K10–K13 todos `pass`.

## Compatibilidade

| Dimensão | Status |
|---|---|
| Harness | DeepSeek Harness `>=0.4.0-rc.1 <0.5.0-0` (última verificação `dsh-v0.4.0-rc.1`, 2026-12-24; veja [docs/compatibility.md](docs/compatibility.md)) |
| Node | `^24.22.3 \|\| >=26.13.1` (`node:sqlite` embutido) |
| Plataforma | Windows / macOS / Linux (zero compilação nativa) |
| Modelo | Qualquer um |

## Desenvolvimento e ecossistema

```sh
npm install
npm test
npm run lint && npm run test:conformance
npm run typecheck:ci && npm run check:client
npm run check:coverage && npm run check:readmes
npm run verify:self-contained && npm run verify:artifacts
```

Tópicos: `dsh`, `dsh-plugin`, `deepseek-harness`, `memory`, `agent-memory`, `approval`, `audit`, `sqlite`, `cordis`

- Espelhos e distribuição: [Espelho Gitee](https://gitee.com/perrylink/dsh-memento) · [Página dshfind](https://dshfind.com/plugins/PerryLink/dsh-memento) · [DSH Market](https://dsh.market/) · `dsh1024` ([deepseek1024.com](https://deepseek1024.com))
- Qualidade e guia: [OpenSSF Scorecard](https://securityscorecards.dev/viewer/?uri=github.com/PerryLink/dsh-memento) · [dsh-plugin-doctor](https://github.com/PerryLink/dsh-plugin-doctor#verified-徽章) · [Guia de campo do ecossistema](https://perrylink.github.io/dsh-plugin-guide/)

## Família e créditos

Parte da família de plugins DeepSeek Harness da [PerryLink](https://github.com/PerryLink) — veja [docs/family.md](docs/family.md) para o catálogo completo. Agradecimentos a [@alone-tree](https://github.com/alone-tree), [@zzproc](https://github.com/zzproc), [@Niuniu-Sir](https://github.com/Niuniu-Sir) e [@alex-debap](https://github.com/alex-debap) pelo design de produto, UX de configurações e correções de bugs.

Licenciado sob [Apache License 2.0](LICENSE).
