<div align="center">

# dsh-memento

**DeepSeek Harness를 위한 경계·계층형·승인 게이트·감사 추적 로컬 크로스 세션 메모리 심(`ctx.memory` + SQLite/JSON + MCP)**

현재 버전 `v0.7.2` · `DSH >=0.3.0-rc.4 <0.5.0-0` · `Node ^24.22.3 || >=26.13.1` · `SQLite / JSON` · `Apache-2.0`

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · **한국어** · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

</div>

<p align="center">
  <img src="docs/assets/dsh-memento-shot01-drawer-budgets.png" alt="dsh-memento 4계층 예산 막대와 Memory 서랍 실제 화면" width="100%">
  <br><sub>실제 DSH Web UI: <code>/memory budgets</code> 출력과 Memory 서랍의 4계층 문자 예산 막대 동시 표시</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot02-approval-escalation.png" alt="dsh-memento writePolicy: auto 환경의 강제 승인 차단" width="100%">
      <br><sub><code>writePolicy: auto</code>에서도 비밀/인젝션 감지 시 강제 승인 요청(<code>[REDACTED:secret]</code> 마스킹)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot03-curate-consolidate.png" alt="dsh-memento /memory curate 및 /memory consolidate 예산 회수" width="100%">
      <br><sub><code>/memory curate</code> → <code>/memory consolidate</code> → <code>/memory budgets</code> 중복 정리 및 예산 회수</sub>
    </td>
  </tr>
</table>

<!-- automd:compat -->
> 호환성: DSH `>=0.4.0-rc.1 <0.5.0-0`(`0.4.1-alpha.1` 기본 PTC 모드 정렬: 읽기 전용 `memory_recall`에 `isConcurrencySafe` 표시) · Node `^24.22.3 || >=26.13.1` · `Apache-2.0` · 커뮤니티 플러그인(DeepSeek 공식과 무관)
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> npm 누적 다운로드: **32,702**(2026-08-14 ~ 2026-12-21, npm 공식 통계)
<!-- /automd:npm-downloads -->

## 문제와 포지셔닝

장기 프로젝트에서는 새 세션을 열 때마다 모델이 프로젝트 규칙과 사용자 선호를 잊어버리지만, 무제한 자동 쓰기를 허용하면 시스템 프롬프트 비대화와 추적 불가능한 오염이 발생합니다. `dsh-memento`는 DeepSeek Harness에 경계·계층·서비스 내 승인 게이트와 감사 로그를 갖춘 `ctx.memory` 심을 제공하며, 로컬 SQLite(`node:sqlite`, WAL, `0600`, 기본값 `$DSH_HOME/dsh-memento/memory.db`), 선택적 JSON 백엔드, 기본 읽기 전용 stdio MCP 서버 `dsh-memento-mcp`를 포함합니다.

- **2트랙 × 2스코프 × 엄격한 문자 예산**: `user` / `agent` 트랙과 `user-global` / `workspace` 스코프를 `agentPreset`별로 격리하고 하드 문자 상한(`BUDGET_EXCEEDED`, `AMBIGUOUS_MATCH`)을 강제합니다.
- **서비스 내 승인 게이트와 감사 추적**: 모든 쓰기는 `writePolicy`(`ask` / `auto` / `off`)를 거치며 `ctx.memory.propose()` 제안 버스와 `0.7.0`의 `BatchImportApprovalWindow` 단일 승인 일괄 가져오기를 지원합니다.
- **이식 가능한 프로토콜과 다중 진입점**: `snapshotRefresh`(`frozen` / `live` / `delta`), `recall.taskAware`, `sharedUserGlobals`, Web `shell.overlay` 드로어 및 `dsh-memory-protocol` v1(`mem0` / `hermes-memory-md` / `claude-code-memory-md` 어댑터)을 지원합니다.

## 아키텍처와 데이터 흐름

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-memento-flow-v5-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dsh-memento-flow-v5-light.svg">
  <img alt="dsh-memento 쓰기 승인, 저장 및 동결 스냅샷 주입 아키텍처 다이어그램" src="docs/assets/dsh-memento-flow-v5-light.svg" width="100%">
</picture>

1. **제어된 쓰기와 승인 게이트**: `memory` 도구, `/memory` 명령 또는 `ctx.memory.propose()` 호출은 문자 예산 사전 검사 및 `writePolicy` 승인 게이트를 통과한 뒤 `$DSH_HOME/dsh-memento/memory.db`(또는 `storageBackend: 'json'`)에 감사 로그와 함께 기록됩니다.
2. **스냅샷 주입과 온디맨드 회상**: 새 세션 첫 assemble 시 동결 스냅샷을 주입하며(`live` / `delta` 선택 가능), 동시 실행 안전한 읽기 전용 `memory_recall` 도구가 키워드·선택적 벡터 검색 및 `recall.taskAware`를 처리합니다.
3. **읽기 전용 MCP 브리지와 Web 드로어**: `dsh-memento-mcp`는 기본 읽기 전용 stdio MCP로 동작하며(`DSH_MEMENTO_MCP_PROPOSE=1` 시 제안 허용), Web `shell.overlay` 드로어에서 4계층 항목·예산 막대·감사 기록을 확인할 수 있습니다.

## 3분 빠른 시작

### 1. 플러그인 설치

```bash
dsh plugin --profile web add dsh-memento
```

### 2. 최소 구성(기본값 즉시 사용 가능)

프로필을 재시작하면 바로 사용할 수 있으며, 쓰기 정책이나 예산을 바꾸려면 profile patch에 지정합니다.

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

### 3. 세션에서 확인

`/memory budgets`로 4계층 문자 예산을 확인하거나 모델에 `memory_recall` 호출을 요청해 저장된 규칙을 조회하세요.

## 설정

| 키 | 기본값 | 설명 |
| --- | --- | --- |
| `enabled` | `true` | `ctx.memory` 서비스, 도구 및 스냅샷 주입을 활성화합니다. |
| `panel.enabled` | `true` | Web UI의 `shell.overlay` Memory 드로어를 표시합니다. |
| `dbPath` | `""` | 사용자 지정 저장 경로. 비워 두면 `$DSH_HOME/dsh-memento/memory.db`를 사용합니다. |
| `budgets.user.userGlobal` | `2000` | `user` 트랙 `user-global` 스코프의 하드 문자 상한(트랙·스코프별 개별 설정 가능). |
| `writePolicy` | `ask` | 서비스 내 쓰기 승인 정책: `ask`(건별 승인), `auto`(자동 저장), `off`(읽기 전용). |
| `language` | `en` | 패널, 명령 및 안내 문구 언어(`en` / `zh` 등). |
| `retrieval.vector` | `false` | 선택적 벡터 검색 활성화(`./embedding-openai` 등 임베딩 공급자 필요). |

## 도구, 명령 및 보안 경계

- **모델 도구**: `memory`(`writePolicy`와 예산 제약 하의 CRUD·통합·정리) 및 `memory_recall`(읽기 전용, `isConcurrencySafe`, `recall.taskAware` 지원).
- **슬래시 명령**: `/memory`는 `list`, `query`, `add`, `remove`, `consolidate`, `curate`, `proposals`, `budgets`, `audit`, `export`, `import <path>`, `adapters`를 지원합니다.
- **보안 및 개인정보**: 로컬 SQLite 파일은 `0600` 권한이며 기본 외부 통신이 없습니다. `dsh-memento-mcp`는 기본 읽기 전용이며, 일괄 가져오기도 `BatchImportApprovalWindow`를 거쳐 예산과 감사를 우회하지 않습니다.

## 추가 문서 및 라이선스

- 아키텍처 및 프로토콜: [ARCHITECTURE.md](ARCHITECTURE.md) · [docs/protocol-v1.md](docs/protocol-v1.md) · [docs/adapters-guide.md](docs/adapters-guide.md)
- 상세 문서 및 변경 이력: [docs/DETAIL.md](docs/DETAIL.md) · [CHANGELOG.md](CHANGELOG.md) · [PRIVACY.md](PRIVACY.md)
- 라이선스: [Apache License 2.0](LICENSE)에 따라 배포됩니다.
