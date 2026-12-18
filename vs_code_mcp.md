# VS Code 에이전트 팀즈(Agent Teams) MCP & 확장프로그램 통합 구축 계획서

## 1. 프로젝트 개요 및 목표

본 프로젝트는 **GitHub Copilot(Claude API 연결)을 중앙 오케스트레이터**로 두고, **Antigravity, Claude Code 및 기타 AI 도구들을 워커(Worker)**로 통합 지휘하는 **로컬 MCP 서버 + VS Code 확장 프로그램 통합 솔루션**을 구축하는 것을 목표로 합니다.

### 핵심 요구사항
1. **하이브리드 MCP 오케스트레이션:** CLI 기반 워커(Claude Code 등)는 백그라운드에서 자동 실행(Push)하고, UI 기반 확장 프로그램(Antigravity 등)은 작업 큐(Pull)로 연동합니다.
2. **VS Code 확장 프로그램화:** 별도 터미널에서 MCP 서버를 수동으로 띄우지 않고, VS Code 확장 프로그램(.vsix) 하나로 설치하여 MCP 서버 자동 구동, 실시간 칸반 대시보드, 알림(Toast) 기능을 제공합니다.
3. **작업 AI(워커) 동적 설정:** 코드 수정 없이 설정 파일 또는 확장 프로그램 UI에서 워커 AI의 종류, 실행 방식(CLI / Queue / API), 역할(Role), 담당 폴더, 커스텀 명령어를 자유롭게 추가·변경할 수 있게 합니다.

---

## 2. 기술 스택 및 아키텍처 설계

### 2.1 기술 스택 선택 (TypeScript 단일화 권장)
VS Code 확장 프로그램과 MCP 서버를 하나의 프로젝트로 묶어 배포(`.vsix`)하기 위해 **TypeScript (Node.js)**로 통일하는 것이 가장 유리합니다.
* **MCP 서버:** `@modelcontextprotocol/sdk` (TypeScript, Stdio / SSE 전송 지원)
* **VS Code 확장 프로그램:** VS Code Extension API (`vscode`), Webview UI (React 또는 경량 HTML/Tailwind)
* **상태 저장소:** 로컬 JSON 파일(`.agent-team/state.json`) 또는 경량 SQLite (`better-sqlite3` / `sql.js`) — 초기에는 디버깅과 Git 추적 회피가 쉬운 `.agent-team/state.json` + 파일 락(File Lock) 구조 권장

### 2.2 통합 아키텍처 다이어그램

```text
┌────────────────────────────────────────────────────────────────────┐
│                       VS Code Extension Host                       │
│                                                                    │
│  ┌──────────────────────────┐    ┌──────────────────────────────┐  │
│  │  Sidebar Webview UI      │    │  Extension Controller        │  │
│  │  - 실시간 작업 칸반 보드  │◀──▶│  - MCP 서버 프로세스 관리     │  │
│  │  - 워커 AI 동적 설정 UI   │    │  - Queue 작업 도착 알림(Toast)│  │
│  │  - 작업 로그 & 수동 트리거│    │  - 설정(workers.json) 동기화  │  │
│  └──────────────────────────┘    └──────────────┬───────────────┘  │
└─────────────────────────────────────────────────┼──────────────────┘
                                                  │ (IPC / Shared State)
                                                  ▼
┌────────────────────────────────────────────────────────────────────┐
│                Embedded Local MCP Server (Node.js)                 │
│  - list_workers() / dispatch_task() / fetch_my_task() / report()   │
└───────────┬──────────────────────────┬─────────────────────────────┘
            │                          │
            ▼ (MCP Client)             ├──────────▶ [Mode: CLI (자동 실행)]
┌───────────────────────┐              │            Claude Code CLI, Codex CLI 등
│ Copilot (Claude API)  │              │            (Subprocess 실행 → 결과 즉시 반환)
│   [오케스트레이터]     │              │
└───────────────────────┘              └──────────▶ [Mode: Queue (UI 연동)]
                                                    Antigravity 채팅창 등
                                                    (작업 큐 적재 → VS Code 알림 → /work 실행)
```

---

## 3. 작업 AI(워커) 동적 설정 스키마 설계

사용자가 VS Code 설정(`settings.json`)이나 확장 프로그램 UI에서 워커를 자유롭게 구성할 수 있도록 표준 스키마를 정의합니다.

### `agentTeams.workers` 설정 예시 (JSON)
```json
{
  "agentTeams.orchestrator": {
    "id": "copilot-lead",
    "role": "Tech Lead & Orchestrator"
  },
  "agentTeams.workers": [
    {
      "id": "claude-code",
      "name": "Claude Code (Backend/Core)",
      "enabled": true,
      "mode": "cli",
      "role": "백엔드 핵심 로직 구현, 복잡한 리팩토링, 테스트 실행",
      "allowedPaths": ["src/core/**", "src/api/**", "tests/**"],
      "cliConfig": {
        "command": "claude",
        "args": ["-p", "{{prompt}}", "--output-format", "json"],
        "timeoutMs": 300000
      }
    },
    {
      "id": "antigravity",
      "name": "Antigravity (UI/Architect)",
      "enabled": true,
      "mode": "queue",
      "role": "아키텍처 초안, 프론트엔드 UI/UX 컴포넌트 구현, 문서 분석",
      "allowedPaths": ["src/ui/**", "docs/**"],
      "queueConfig": {
        "notifyOnDispatch": true,
        "copyTriggerPrompt": "/work antigravity"
      }
    },
    {
      "id": "custom-cli-worker",
      "name": "Gemini CLI / Aider (선택 추가)",
      "enabled": false,
      "mode": "cli",
      "role": "문서화 및 보조 스크립트 작성",
      "allowedPaths": ["scripts/**", "docs/**"],
      "cliConfig": {
        "command": "gemini",
        "args": ["-p", "{{prompt}}"],
        "timeoutMs": 180000
      }
    }
  ]
}
```

### 동적 설정의 핵심 장점
* **오케스트레이터 자동 인지:** Copilot(Claude)이 작업을 시작할 때 MCP의 `list_workers()`를 호출하면, 현재 활성화된(`enabled: true`) 워커 목록과 각각의 역할(`role`), 수정 가능 경로(`allowedPaths`), 실행 방식(`mode`)을 동적으로 파악해 최적의 워커에게 작업을 배정합니다.
* **확장성:** 추후 새로운 AI CLI나 API 모델이 나와도 설정 JSON에 항목 하나만 추가하면 즉시 팀원으로 합류합니다.

---

## 4. MCP 서버 핵심 도구(Tools) 명세

| 도구명 | 호출 주체 | 파라미터 | 동작 설명 |
| :--- | :--- | :--- | :--- |
| `list_workers` | 오케스트레이터 | 없음 | 현재 설정된 활성 워커 목록, 역할, 실행 모드(CLI/Queue), 담당 경로 반환 |
| `dispatch_task` | 오케스트레이터 | `worker_id`, `title`, `instruction`, `context_files` | 워커의 `mode`를 판별하여 분기 처리:<br>• **`cli` 모드:** 설정된 CLI 명령어를 `child_process`로 즉시 실행하고 결과 반환<br>• **`queue` 모드:** 상태 파일에 작업 적재 후 VS Code 확장에 알림 트리거 전송 |
| `fetch_my_task` | Queue 워커 (Antigravity 등) | `worker_id` | 본인에게 배정된 `PENDING` 상태의 최우선 작업을 가져오고 `IN_PROGRESS`로 전환 |
| `submit_task_result` | Queue 워커 | `task_id`, `status`, `summary`, `changed_files` | 작업 결과를 저장하고 상태를 `DONE` 또는 `FAILED`로 변경 |
| `get_team_board` | 공통 | `filter_status` (선택) | 전체 태스크 현황(Pending / In Progress / Done)과 최근 결과 요약 조회 |
| `manage_file_lock` | 공통 | `action` (`lock`/`unlock`), `worker_id`, `paths` | 다중 워커 간 동시 파일 수정 충돌 방지용 소프트 락 관리 |

---

## 5. VS Code 확장 프로그램 주요 기능

1. **원클릭 MCP 서버 연결:** 확장 프로그램 활성화 시 내장된 MCP 서버 경로를 자동으로 등록하거나, `.vscode/mcp.json` 설정을 버튼 한 번으로 자동 생성/업데이트합니다.
2. **사이드바 대시보드 (Webview):**
   * **Kanban 탭:** `Pending` / `In Progress` / `Done` 상태의 작업을 실시간 감시(파일 워처 연동).
   * **Workers 탭:** 워커 AI 추가/편집/ON-OFF 토글, CLI 명령어 테스트 버튼 제공.
3. **Queue 워커 편의 기능 (반자동 피로도 최소화):**
   * Copilot이 Antigravity(`queue` 모드)에 작업을 지시하면 VS Code 우측 하단에 **"Antigravity에 새 작업이 도착했습니다"** 알림(Toast)이 뜹니다.
   * 알림의 **`[트리거 복사]`** 버튼을 누르면 `/work antigravity`가 클립보드에 복사되어 바로 채팅창에 붙여넣기만 하면 됩니다.

---

## 6. 단계별 개발 로드맵

* **Phase 1: 코어 MCP 서버 & 동적 설정 엔진 (1~2일)**
  * TypeScript 프로젝트 세팅 및 `@modelcontextprotocol/sdk` 기반 MCP 서버 구현.
  * `workers.config.json` 로더 및 `list_workers`, `dispatch_task` (Queue 모드 우선) 구현.
* **Phase 2: CLI 자동 실행 워커 연동 (1~2일)**
  * `dispatch_task` 내 `cli` 모드(`child_process.spawn`) 구현, 타임아웃/에러 핸들링, Claude Code CLI 실전 테스트.
* **Phase 3: VS Code 확장 프로그램 래핑 (2~3일)**
  * `yo code` 기반 VS Code 확장 프로젝트 통합(Monorepo 구조).
  * 상태 파일 감시(`FileSystemWatcher`) 및 Queue 작업 도착 시 Toast 알림 기능 구현.
* **Phase 4: 사이드바 대시보드 & 워커 설정 UI (2~3일)**
  * Webview 기반 실시간 태스크 보드 및 워커 설정 GUI 완성, `.vsix` 패키징.

---

## 7. 권장 프로젝트 디렉토리 구조

```text
vscode-agent-teams/
├── package.json                 # VS Code 확장 매니페스트 (contributes, settings 정의)
├── tsconfig.json
├── src/
│   ├── extension.ts             # VS Code 확장 진입점 (알림, 커맨드, Webview 등록)
│   ├── shared/
│   │   ├── types.ts             # WorkerConfig, Task, BoardState 공통 타입
│   │   └── stateStore.ts        # .agent-team/state.json 읽기/쓰기 및 파일 락
│   ├── mcp/
│   │   ├── server.ts            # 독립 실행 가능한 MCP 서버 진입점 (stdio)
│   │   ├── cliRunner.ts         # CLI 모드 워커(Claude Code 등) 실행기
│   │   └── tools.ts             # MCP Tool 핸들러 모음
│   └── webview/
│       ├── DashboardProvider.ts # 사이드바 Webview 컨트롤러
│       └── ui/                  # 대시보드 및 워커 설정 UI (HTML/JS/CSS)
└── .agent-team/                 # 런타임 생성 폴더 (gitignore 권장)
    ├── workers.config.json      # 프로젝트별 워커 설정
    └── state.json               # 태스크 큐 및 결과 저장소
```