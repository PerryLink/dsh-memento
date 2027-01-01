<div align="center">

# dsh-memento

**DeepSeek Harness 向けの有界・階層型・承認ゲート付き・監査可能なクロスセッションローカル記憶シーム（`ctx.memory` + SQLite/JSON + MCP）**

現在のバージョン `v0.7.1` · `DSH >=0.3.0-rc.4 <0.5.0-0` · `Node ^24.22.3 || >=26.13.1` · `SQLite / JSON` · `Apache-2.0`

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · **日本語** · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

</div>

<p align="center">
  <img src="docs/assets/dsh-memento-shot01-drawer-budgets.png" alt="dsh-memento 4層予算バーとMemoryドロワーの実機キャプチャ" width="100%">
  <br><sub>実機 DSH Web UI：<code>/memory budgets</code> 出力と Memory ドロワーの 4 層文字予算バーを同時表示</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot02-approval-escalation.png" alt="dsh-memento writePolicy: auto 下での強制承認エスカレーション" width="100%">
      <br><sub><code>writePolicy: auto</code> でも機密・インジェクション検出時は強制承認（<code>[REDACTED:secret]</code> でマスク済）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot03-curate-consolidate.png" alt="dsh-memento /memory curate と /memory consolidate による予算回収" width="100%">
      <br><sub><code>/memory curate</code> → <code>/memory consolidate</code> → <code>/memory budgets</code> による重複整理と予算解放</sub>
    </td>
  </tr>
</table>

<!-- automd:compat -->
> 互換性: DSH `>=0.4.0-rc.1 <0.5.0-0`（`0.4.1-alpha.1` 標準 PTC モード対応：読み取り専用 `memory_recall` に `isConcurrencySafe` を付与） · Node `^24.22.3 || >=26.13.1` · `Apache-2.0` · コミュニティプラグイン（DeepSeek 公式とは無関係）
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> npm 累計ダウンロード数: **32,702**（2026-08-14〜2026-12-21、npm 公式統計）
<!-- /automd:npm-downloads -->

## 課題と位置づけ

長期プロジェクトではセッションが変わるたびにモデルが開発規約や好みを忘れてしまいますが、無制限な自動保存を許すとシステムプロンプトの肥大化や追跡不能な改変を招きます。`dsh-memento` は DeepSeek Harness に有界・階層型・サービス内承認ゲートと監査ログを備えた `ctx.memory` シームを提供し、ローカル SQLite（`node:sqlite`、WAL、`0600`、既定 `$DSH_HOME/dsh-memento/memory.db`）、オプションの JSON バックエンド、および既定で読み取り専用の stdio MCP サーバー `dsh-memento-mcp` を統合します。

- **2 トラック × 2 スコープ × ハード文字数上限**：`user` / `agent` トラックと `user-global` / `workspace` スコープを `agentPreset` 単位で分離し、厳格な文字数上限（`BUDGET_EXCEEDED`、`AMBIGUOUS_MATCH`）を適用します。
- **サービス内承認ゲートと監査証跡**：すべての書き込みは `writePolicy`（`ask` / `auto` / `off`）を通過し、`ctx.memory.propose()` 提案バスと `0.7.0` で追加された `BatchImportApprovalWindow` による有界一括インポート承認に対応します。
- **移植性の高いプロトコルと多面アクセス**：`snapshotRefresh`（`frozen` / `live` / `delta`）、`recall.taskAware`、`sharedUserGlobals`、Web `shell.overlay` ドロワー、および `dsh-memory-protocol` v1（`mem0` / `hermes-memory-md` / `claude-code-memory-md` アダプター）をサポートします。

## アーキテクチャとデータフロー

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-memento-flow-v5-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dsh-memento-flow-v5-light.svg">
  <img alt="dsh-memento の書き込み承認・永続化・凍結スナップショット注入フロー図" src="docs/assets/dsh-memento-flow-v5-light.svg" width="100%">
</picture>

1. **承認ゲート付き書き込みと監査**：`memory` ツール、`/memory` コマンド、または `ctx.memory.propose()` による書き込みは、文字数予算チェックと承認ゲート（`writePolicy`）を通過後、`$DSH_HOME/dsh-memento/memory.db`（または `storageBackend: 'json'`）に監査ログ付きで保存されます。
2. **スナップショット注入とオンデマンド想起**：新セッション初回 assemble 時に凍結スナップショットを注入（`live` / `delta` モード選択可）し、並列安全な読み取り専用ツール `memory_recall` がキーワード・オプションのベクトル検索・`recall.taskAware` を担います。
3. **読み取り専用 MCP ブリッジと Web ドロワー**：`dsh-memento-mcp` は既定で読み取り専用の stdio MCP として動作し（提案は `DSH_MEMENTO_MCP_PROPOSE=1` 指定時のみ）、Web UI の `shell.overlay` ドロワーから 4 層エントリ・予算バー・監査ログを確認できます。

## 3 分クイックスタート

### 1. プラグインをインストール

```bash
dsh plugin --profile web add dsh-memento
```

### 2. 最小構成（デフォルトで即利用可能）

プロファイルを再起動すれば標準設定で利用できます。書き込みポリシーや予算を変更する場合は profile patch に追記します。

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

### 3. セッションで動作確認

`/memory budgets` で 4 層の文字数予算を確認するか、モデルに `memory_recall` を呼び出して保存済み規約を検索させてください。

## 設定と構成

| キー | デフォルト | 説明 |
| --- | --- | --- |
| `enabled` | `true` | `ctx.memory` サービス、ツール、スナップショット注入を有効化します。 |
| `panel.enabled` | `true` | Web UI の `shell.overlay` Memory ドロワーを表示します。 |
| `dbPath` | `""` | カスタム保存先パス。空の場合は `$DSH_HOME/dsh-memento/memory.db` を使用します。 |
| `budgets.user.userGlobal` | `2000` | `user` トラック `user-global` スコープのハード文字数上限（各トラック・スコープ個別に設定可能）。 |
| `writePolicy` | `ask` | サービス内承認ポリシー：`ask`（都度承認）、`auto`（自動保存）、`off`（読み取り専用）。 |
| `language` | `en` | パネル・コマンド・プロンプトの表示言語（`en` / `zh` など）。 |
| `retrieval.vector` | `false` | オプションのベクトル検索を有効化（`./embedding-openai` 等の埋め込みプロバイダーが必要）。 |

## ツール・コマンドと安全境界

- **モデルツール**：`memory`（`writePolicy` と予算上限下での CRUD・統合・整理）および `memory_recall`（読み取り専用、`isConcurrencySafe`、`recall.taskAware` 対応）。
- **スラッシュコマンド**：`/memory` は `list`、`query`、`add`、`remove`、`consolidate`、`curate`、`proposals`、`budgets`、`audit`、`export`、`import <path>`、`adapters` を提供します。
- **セキュリティとプライバシー**：SQLite ファイルは `0600` 権限かつ既定で外部通信ゼロ。`dsh-memento-mcp` は既定で読み取り専用。一括インポートも `BatchImportApprovalWindow` を経由し予算と監査を迂回しません。

## 関連ドキュメントとライセンス

- アーキテクチャとプロトコル：[ARCHITECTURE.md](ARCHITECTURE.md) · [docs/protocol-v1.md](docs/protocol-v1.md) · [docs/adapters-guide.md](docs/adapters-guide.md)
- 詳細と変更履歴：[docs/DETAIL.md](docs/DETAIL.md) · [CHANGELOG.md](CHANGELOG.md) · [PRIVACY.md](PRIVACY.md)
- ライセンス：[Apache License 2.0](LICENSE) の下で公開されています。
