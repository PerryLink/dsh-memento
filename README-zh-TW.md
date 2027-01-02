<div align="center">

# dsh-memento

**面向 DeepSeek Harness 的有界、分層、帶審批門與審計痕的跨會話本地記憶接縫（`ctx.memory` + SQLite/JSON + MCP）**

目前版本 `v0.7.2` · `DSH >=0.3.0-rc.4 <0.5.0-0` · `Node ^24.22.3 || >=26.13.1` · `SQLite / JSON` · `Apache-2.0`

[简体中文](README.md) · [English](README-en.md) · **繁體中文** · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

</div>

<p align="center">
  <img src="docs/assets/dsh-memento-shot01-drawer-budgets.png" alt="dsh-memento 四層預算進度條與記憶抽屜同屏實拍" width="100%">
  <br><sub>真實 DSH Web UI 截圖：<code>/memory budgets</code> 輸出與右側 Memory 抽屜四層字元預算進度條同屏</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot02-approval-escalation.png" alt="dsh-memento writePolicy: auto 下防外洩與防注入強制審批攔截" width="100%">
      <br><sub><code>writePolicy: auto</code> 下命中敏感內容仍強制觸發審批攔截（敏感值已脫敏為 <code>[REDACTED:secret]</code>）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot03-curate-consolidate.png" alt="dsh-memento /memory curate 診斷與 /memory consolidate 合併釋放預算" width="100%">
      <br><sub><code>/memory curate</code> → <code>/memory consolidate</code> → <code>/memory budgets</code> 冗餘清理與預算釋放閉環</sub>
    </td>
  </tr>
</table>

<!-- automd:compat -->
> 相容性：DSH `>=0.4.0-rc.1 <0.5.0-0`（已對齊 `0.4.1-alpha.1` PTC 預設模式：唯讀 `memory_recall` 標註 `isConcurrencySafe`） · Node `^24.22.3 || >=26.13.1` · `Apache-2.0` · 社群外掛，與 DeepSeek 官方無關
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> npm 累計下載量：**32,702**（2026-08-14 至 2026-12-21，npm 官方口徑）
<!-- /automd:npm-downloads -->

## 痛點與定位

長週期開發任務中，模型每次新開會話都會忘記專案約定與個人偏好；但如果任由模型無節制自動寫入記憶，又會迅速造成系統提示詞膨脹、髒資料污染與不可追溯的隱蔽修改。`dsh-memento` 為 DeepSeek Harness 提供有界、分層、帶服務內審批門與審計日誌的 `ctx.memory` 能力接縫，預設落盤本地 SQLite（`node:sqlite`、WAL、`0600`，`$DSH_HOME/dsh-memento/memory.db`），並提供可選 JSON 後端與預設唯讀的 stdio MCP 伺服器 `dsh-memento-mcp`。

- **雙軌 × 雙層 × 硬字元預算**：區分 `user` / `agent` 雙軌與 `user-global` / `workspace` 雙層，並依 `agentPreset` 隔離；每軌每層均設硬字元上限（超限回傳 `BUDGET_EXCEEDED`，歧義更新回傳 `AMBIGUOUS_MATCH`）。
- **服務內審批門與可審計寫入**：透過 `writePolicy`（`ask` / `auto` / `off`）把關每次落盤；支援 `ctx.memory.propose()` 提案匯流排與 `0.7.0` 新增的 `BatchImportApprovalWindow` 有界單次審批批次匯入。
- **可移植協定與多入口協同**：支援 `snapshotRefresh`（`frozen` / `live` / `delta`）、`recall.taskAware` 任務感知召回、`sharedUserGlobals`、Web `shell.overlay` 抽屜面板，以及 `dsh-memory-protocol` v1 與 `mem0` / `hermes-memory-md` / `claude-code-memory-md` 配接器。

## 架構與資料流

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-memento-flow-v5-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dsh-memento-flow-v5-light.svg">
  <img alt="dsh-memento 寫入審批、落盤與凍結快照注入架構圖" src="docs/assets/dsh-memento-flow-v5-light.svg" width="100%">
</picture>

1. **受控寫入與審批門**：模型呼叫 `memory` 工具、使用者輸入 `/memory` 指令或外部觸發 `ctx.memory.propose()` 時，先經字元預算預檢與服務內審批門（`writePolicy`），通過後寫入 `$DSH_HOME/dsh-memento/memory.db`（或 `storageBackend: 'json'`）並記錄審計尾部。
2. **快照注入與按需召回**：新會話首次 assemble 時同步注入凍結快照（可選 `live` / `delta` 刷新模式），並行安全的唯讀工具 `memory_recall` 支援關鍵字、可選向量檢索與 `recall.taskAware` 任務感知召回。
3. **跨用戶端唯讀橋接**：`dsh-memento-mcp` 以 stdio MCP 形式暴露本地記憶庫，預設唯讀，僅在顯式設定 `DSH_MEMENTO_MCP_PROPOSE=1` 時允許提交提案；Web 端透過 `shell.overlay` 抽屜查看四層條目、預算條與審計紀錄。

## 3 分鐘上手

### 1. 安裝外掛

```bash
dsh plugin --profile web add dsh-memento
```

### 2. 最小設定（預設開箱可用）

重新啟動對應 profile 即可使用預設值；如需自訂寫入策略、路徑或語言，可在 profile patch 中覆寫：

```yaml
- insert:
    - id: dsh-memento
      name: dsh-memento
      config:
        enabled: true
        writePolicy: ask
        language: zh
        budgets:
          user:
            userGlobal: 2000
```

### 3. 在會話中驗證

輸入 `/memory budgets` 查看四層字元預算與使用量，或讓模型呼叫 `memory_recall` 檢索近期會話記錄的專案約定。

## 設定

| 設定項 | 預設值 | 說明 |
| --- | --- | --- |
| `enabled` | `true` | 是否啟用 `ctx.memory` 服務、工具與快照注入。 |
| `panel.enabled` | `true` | 是否在 Web UI 掛載 `shell.overlay` Memory 抽屜面板。 |
| `dbPath` | `""` | 自訂儲存路徑；留空時預設使用 `$DSH_HOME/dsh-memento/memory.db`。 |
| `budgets.user.userGlobal` | `2000` | `user` 軌道 `user-global` 層的硬字元上限；各軌各層皆可獨立設定。 |
| `writePolicy` | `ask` | 服務內寫入審批策略：`ask`（逐次審批）、`auto`（自動落盤）或 `off`（唯讀禁止寫入）。 |
| `language` | `en` | 面板、指令與提示文案語言（如 `en` / `zh`）。 |
| `retrieval.vector` | `false` | 是否啟用可選向量檢索（需另配嵌入提供方，如 `./embedding-openai`）。 |

## 工具、指令與安全邊界

- **模型工具**：`memory`（增刪改查、合併與整理，受 `writePolicy` 與硬預算約束）與 `memory_recall`（唯讀檢索，標註 `isConcurrencySafe`，支援 `recall.taskAware`）。
- **斜線指令**：`/memory` 支援 `list`、`query`、`add`、`remove`、`consolidate`、`curate`、`proposals`、`budgets`、`audit`、`export`、`import <path>` 與 `adapters`。
- **安全與隱私邊界**：本地 SQLite 檔案預設 `0600` 權限、零預設外網請求；`dsh-memento-mcp` 預設嚴格唯讀；批次匯入皆經 `BatchImportApprovalWindow` 單次有界審批，不繞過字元預算與審計日誌。

## 延伸閱讀與授權條款

- 架構與協定文件：[ARCHITECTURE.md](ARCHITECTURE.md) · [docs/protocol-v1.zh.md](docs/protocol-v1.zh.md) · [docs/adapters-guide.zh.md](docs/adapters-guide.zh.md)
- 細節與變更日誌：[docs/DETAIL.zh.md](docs/DETAIL.zh.md) · [CHANGELOG.md](CHANGELOG.md) · [PRIVACY.md](PRIVACY.md)
- 授權條款：本專案依據 [Apache License 2.0](LICENSE) 開源。
