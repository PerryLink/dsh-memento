<div align="center">

# dsh-memento

**Ограниченная, многоуровневая, аудируемая локальная память между сессиями с шлюзом подтверждения для DeepSeek Harness (`ctx.memory` + SQLite/JSON + MCP)**

Текущая версия `v0.7.1` · `DSH >=0.3.0-rc.4 <0.5.0-0` · `Node ^24.22.3 || >=26.13.1` · `SQLite / JSON` · `Apache-2.0`

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · **Русский**

</div>

<p align="center">
  <img src="docs/assets/dsh-memento-shot01-drawer-budgets.png" alt="Реальный скриншот dsh-memento с панелью Memory и шкалами бюджета" width="100%">
  <br><sub>Реальный DSH Web UI: вывод <code>/memory budgets</code> и 4-уровневые шкалы бюджета в панели Memory</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot02-approval-escalation.png" alt="Принудительное подтверждение при writePolicy auto" width="100%">
      <br><sub>Принудительное подтверждение при <code>writePolicy: auto</code> на секретах/инъекциях (<code>[REDACTED:secret]</code>)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot03-curate-consolidate.png" alt="Поток /memory curate и /memory consolidate" width="100%">
      <br><sub><code>/memory curate</code> → <code>/memory consolidate</code> → <code>/memory budgets</code> дедупликация и освобождение бюджета</sub>
    </td>
  </tr>
</table>

<!-- automd:compat -->
> Совместимость: DSH `>=0.4.0-rc.1 <0.5.0-0` (согласовано с режимом PTC по умолчанию `0.4.1-alpha.1`: инструмент чтения `memory_recall` помечен `isConcurrencySafe`) · Node `^24.22.3 || >=26.13.1` · `Apache-2.0` · Плагин сообщества, не связан с DeepSeek
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> Суммарные загрузки npm: **32,702** (2026-08-14 — 2026-12-21, официальная статистика npm)
<!-- /automd:npm-downloads -->

## Проблема и позиционирование

В длительных проектах модель забывает соглашения репозитория и предпочтения пользователя при каждой новой сессии, а бесконтрольная автозапись быстро раздувает системный промпт и создаёт непрослеживаемые изменения. `dsh-memento` предоставляет ограниченный, многоуровневый интерфейс `ctx.memory` с внутренним шлюзом подтверждения и журналом аудита поверх локального SQLite (`node:sqlite`, WAL, `0600`, по умолчанию `$DSH_HOME/dsh-memento/memory.db`), опционального JSON-бэкенда и stdio MCP-сервера `dsh-memento-mcp` (по умолчанию только чтение).

- **Два трека × два уровня × жёсткие лимиты символов**: Разделяет треки `user` / `agent` и уровни `user-global` / `workspace` с изоляцией по `agentPreset` и строгими лимитами (`BUDGET_EXCEEDED`, `AMBIGUOUS_MATCH`).
- **Внутренний шлюз подтверждения и аудит**: Каждая запись проходит `writePolicy` (`ask` / `auto` / `off`); поддерживаются шина предложений `ctx.memory.propose()` и `BatchImportApprovalWindow` (с `0.7.0`) для ограниченного пакетного импорта с одним подтверждением.
- **Переносимый протокол и разные интерфейсы**: Поддерживаются `snapshotRefresh` (`frozen` / `live` / `delta`), `recall.taskAware`, `sharedUserGlobals`, панель Web `shell.overlay` и `dsh-memory-protocol` v1 с адаптерами `mem0` / `hermes-memory-md` / `claude-code-memory-md`.

## Архитектура и поток данных

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-memento-flow-v5-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dsh-memento-flow-v5-light.svg">
  <img alt="Схема подтверждения записи, хранения и инъекции снимка dsh-memento" src="docs/assets/dsh-memento-flow-v5-light.svg" width="100%">
</picture>

1. **Контролируемая запись и аудит**: Вызовы инструмента `memory`, команды `/memory` или `ctx.memory.propose()` проходят проверку бюджета и `writePolicy` перед записью в `$DSH_HOME/dsh-memento/memory.db` (или `storageBackend: 'json'`) с фиксацией в журнале аудита.
2. **Инъекция снимка и поиск**: При первом assemble сессии внедряется замороженный снимок (доступны режимы `live` / `delta`), а потокобезопасный инструмент чтения `memory_recall` выполняет поиск по ключевым словам, опциональный векторный поиск и `recall.taskAware`.
3. **MCP-мост только для чтения и Web-панель**: `dsh-memento-mcp` открывает локальное хранилище по stdio MCP только для чтения по умолчанию (`DSH_MEMENTO_MCP_PROPOSE=1` включает предложения), а Web-панель `shell.overlay` отображает записи, шкалы бюджетов и аудит.

## Быстрый старт за 3 минуты

### 1. Установите плагин

```bash
dsh plugin --profile web add dsh-memento
```

### 2. Минимальная конфигурация (работает из коробки)

Перезапустите профиль для настроек по умолчанию или переопределите политику записи и бюджеты в патче профиля:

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

### 3. Проверьте в сессии

Выполните `/memory budgets` для просмотра бюджетов всех четырёх уровней или попросите модель вызвать `memory_recall` для поиска сохранённых соглашений.

## Конфигурация

| Ключ | По умолчанию | Описание |
| --- | --- | --- |
| `enabled` | `true` | Включает сервис `ctx.memory`, инструменты и инъекцию снимка. |
| `panel.enabled` | `true` | Отображает панель `shell.overlay` Memory в Web UI. |
| `dbPath` | `""` | Пользовательский путь к хранилищу; если пусто — `$DSH_HOME/dsh-memento/memory.db`. |
| `budgets.user.userGlobal` | `2000` | Жёсткий лимит символов для трека `user` уровня `user-global`. |
| `writePolicy` | `ask` | Политика подтверждения записи: `ask` (подтверждать), `auto` (сохранять сразу) или `off` (только чтение). |
| `language` | `en` | Язык панели, команд и подсказок (например, `en` / `zh`). |
| `retrieval.vector` | `false` | Включает опциональный векторный поиск (требуется провайдер эмбеддингов, например `./embedding-openai`). |

## Инструменты, команды и границы безопасности

- **Инструменты модели**: `memory` (CRUD, объединение и очистка в рамках `writePolicy` и бюджетов) и `memory_recall` (только чтение, `isConcurrencySafe`, поддержка `recall.taskAware`).
- **Слэш-команда**: `/memory` поддерживает `list`, `query`, `add`, `remove`, `consolidate`, `curate`, `proposals`, `budgets`, `audit`, `export`, `import <path>` и `adapters`.
- **Безопасность и приватность**: Локальный файл SQLite создаётся с правами `0600` и без исходящего сетевого трафика по умолчанию; `dsh-memento-mcp` работает в режиме чтения по умолчанию; пакетный импорт проходит через `BatchImportApprovalWindow` без обхода бюджетов и аудита.

## Дополнительные материалы и лицензия

- Архитектура и протокол: [ARCHITECTURE.md](ARCHITECTURE.md) · [docs/protocol-v1.md](docs/protocol-v1.md) · [docs/adapters-guide.md](docs/adapters-guide.md)
- Детали и история изменений: [docs/DETAIL.md](docs/DETAIL.md) · [CHANGELOG.md](CHANGELOG.md) · [PRIVACY.md](PRIVACY.md)
- Лицензия: Распространяется под [Apache License 2.0](LICENSE).
