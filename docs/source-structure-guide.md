# Agent Teams 소스 구조 상세 안내

이 문서는 VS Code 확장프로그램 **Agent Teams**의 `src/` 폴더 안에 있는 **전체 36개 소스 파일**이 각각 어떤 역할을 하고, 서로 어떻게 연결되어 있는지 개발을 모르는 분도 이해할 수 있도록 쉬운 말로 정리한 안내서입니다.

> **한눈에 이해하기:** Agent Teams는 사람(사용자)이 목표를 정하면, **팀장 AI**(GitHub Copilot 또는 Claude Code)가 일을 잘게 나누어 **팀원 AI**(백그라운드 실행 프로그램 또는 Antigravity 채팅창)에게 맡기고, 결과를 확인·저장하며 대시보드 화면에 보여 주는 프로그램입니다.

소스 파일은 역할에 따라 크게 **5개 구역**으로 나뉩니다.

1. **시작과 전체 설정 (`src/` 루트, 2개):** 확장프로그램의 문을 열고 닫으며 팀장 설정 파일을 다룹니다.
2. **채팅창 연결과 팀장 자동 진행 (`src/chat/`, 5개):** Antigravity 채팅창과 연결하고, 팀장을 자동으로 깨우거나 Claude Code 팀장을 뒤에서 실행합니다.
3. **작업 배정·실행과 MCP 도구 서버 (`src/mcp/`, 4개):** AI 팀장에게 도구를 제공하고, 팀원 AI에게 작업을 시켜 실패 시 재시도·대체 실행·자동 검사까지 처리합니다.
4. **사용자 화면과 팀 사무실 (`src/webview/`, 4개):** VS Code 왼쪽 사이드바에 뜨는 대시보드 화면과 귀여운 도트 그래픽 팀 사무실을 그립니다.
5. **공통 데이터·규칙·저장소 (`src/shared/`, 21개):** 작업 목록, 할 일 목록, 파일 잠금, 되돌리기 저장점, 지침서 동기화 등 여러 구역이 함께 쓰는 핵심 기능을 모았습니다.

> **자주 나오는 낱말 풀이 (비개발자용)**
> - **MCP (AI 도구 연결 규격):** AI 팀장이 "작업 맡기기", "할 일 보기" 같은 Agent Teams 기능을 부를 때 쓰는 표준 연결 통로입니다.
> - **CLI (명령줄 프로그램):** 화면 창 없이 뒤에서 조용히 실행되는 AI 작업 프로그램(예: Claude Code, Gemini CLI)을 뜻합니다.
> - **JSON / JSONL / JSONC:** 설정이나 작업 상태를 컴퓨터가 읽기 쉽게 정리해 저장하는 문서 형식입니다(`JSONL`은 한 줄씩 계속 덧붙이는 기록 형식, `JSONC`는 메모(주석)를 적을 수 있는 형식).
> - **웹뷰(Webview):** VS Code 안에 들어가는 작은 웹페이지 화면(여기서는 Agent Teams 대시보드)입니다.
> - **Git / 저장점:** 파일이 바뀐 이력을 관리하는 도구입니다. Agent Teams는 Git의 숨은 기능을 이용해 언제든 이전 상태로 되돌리는 "저장점"을 만듭니다.
> - **PID (프로세스 번호):** Windows나 Mac이 현재 실행 중인 프로그램마다 붙여 주는 고유 번호입니다.

---

## 1. 시작과 전체 설정 (`src/` 루트)

### 1. `src/extension.ts`

**1) 파일 이름:** `src/extension.ts`

**2) 이 파일이 하는 일:**
VS Code가 Agent Teams 확장프로그램을 켤 때 가장 먼저 실행되는 시작점입니다. 작업 공간을 열면 상태 저장소, 작업 배정기, 채팅 연결기, 자동 이어가기, 대시보드 화면을 한꺼번에 만들고 서로 연결합니다. 또한 다른 AI 도구가 Agent Teams 도구를 쓸 수 있도록 서버 파일을 고정 폴더에 복사하고 연결 설정을 돕습니다. 확장프로그램을 끄거나 창을 닫을 때 실행 중이던 작업을 안전하게 정리하는 역할도 맡습니다.

**3) 주요 기능 목록:**
- **세션 시작·종료 관리:** 열린 프로젝트 폴더마다 팀 세션을 만들고, 폴더가 바뀌거나 창이 닫힐 때 정리합니다.
- **MCP 서버 자동 등록 및 복사:** Copilot에 MCP 서버를 자동 등록하고, 다른 도구에서도 쓰도록 사용자 홈 폴더(`.agent-teams/bin/server.js`)에 서버 파일을 복사합니다.
- **VS Code 명령 등록:** [전부 멈춤], [다시 시작], [자동 이어가기 켜기/끄기], [지금 깨우기], [MCP 자동 연결], [오케스트레이터 규칙 생성], [워커 설정 파일 열기], [새로고침] 명령을 등록합니다.
- **실시간 폴더 감시 및 끊긴 작업 복구:** `.agent-team` 폴더 변화를 감시해 결과 파일을 읽어 들이고, 15초마다 비정상 종료된 작업을 찾아 최근 작업이면 최대 2번까지 자동 재실행합니다.
- **수동 워커 알림 및 인증서 전달:** 수동 대기열 워커에 새 작업이 들어오면 알림창(트리거 문구 복사 버튼 포함)을 띄우고, 회사 방화벽 인증서 설정(`antigravity.caCertificates`)을 `agy` 실행 환경에 전달합니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/orchestratorSettings.ts`, `src/chat/antigravityAdapter.ts`, `src/chat/autoContinue.ts`, `src/chat/chatRunner.ts`, `src/chat/claudeLead.ts`, `src/mcp/cliRunner.ts`, `src/mcp/dispatcher.ts`, `src/webview/DashboardProvider.ts`, `src/shared/checkpoints.ts`, `src/shared/copilotChat.ts`, `src/shared/copilotModels.ts`, `src/shared/stateStore.ts`, `src/shared/templates.ts`, `src/shared/wakePlan.ts`, `src/shared/workerModels.ts` (및 VS Code API, Node 기본 모듈)
- **이 파일을 사용하는 파일:** 내부 다른 소스 파일에서 불러오지 않습니다. VS Code가 확장프로그램을 실행할 때 직접 진입점으로 호출합니다.

---

### 2. `src/orchestratorSettings.ts`

**1) 파일 이름:** `src/orchestratorSettings.ts`

**2) 이 파일이 하는 일:**
GitHub Copilot이 팀장(오케스트레이터) 역할을 할 때 참고하는 규칙 파일과 모델 설정을 관리합니다. 팀장 규칙 파일이 있는지, 옛 버전인지, 권한이 "지시·검토만"으로 제한되어 있는지 확인해 대시보드에 알려 줍니다. 사용자가 대시보드에서 팀장 모델이나 권한을 바꾸면 기존 본문을 망가뜨리지 않고 설정 줄만 안전하게 고칩니다. 또한 Copilot 사용자 지정 모델의 생각 깊이(추론 강도) 설정을 켜거나 조절하는 기능도 제공합니다.

**3) 주요 기능 목록:**
- **팀장 상태 조회:** 규칙 파일 존재 여부, 규칙 버전, 선택된 모델, 권한 제한 여부, Copilot 요청 한도(`chat.agent.maxRequests`)를 읽어 옵니다.
- **사용 가능 모델 목록 수집:** VS Code가 제공하는 모델과 사용자 지정 모델 설정 파일을 합쳐 도구 호출 지원 여부까지 정리하고 60초 동안 임시 저장(캐시)합니다.
- **모델·권한·규칙 업데이트:** 팀장 모델 변경, 권한 제한 전환, 기존 모델·권한을 유지한 채 규칙 본문만 최신 버전으로 교체하는 기능을 제공합니다.
- **추론 강도(Thinking Effort) 설정:** 사용자 지정 모델 설정 파일에 추론 강도 선택 기능을 켜거나 원하는 단계를 기록합니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/copilotModels.ts`, `src/shared/templates.ts` (및 VS Code API, Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/extension.ts`, `src/webview/DashboardProvider.ts`

---

## 2. 채팅창 연결과 팀장 자동 진행 (`src/chat/`)

### 3. `src/chat/antigravityAdapter.ts`

**1) 파일 이름:** `src/chat/antigravityAdapter.ts`

**2) 이 파일이 하는 일:**
VS Code 안의 Google Antigravity 채팅창으로 작업 지시를 보내고 제어하는 다리 역할을 합니다. 먼저 Antigravity 확장이 설치되어 있고 자동 전송에 필요한 내부 명령들이 있는지 확인합니다. 자동 전송이 켜져 있고 명령이 모두 있으면 새 대화를 열고 작업 지시서 파일을 첨부한 뒤 전송까지 자동으로 실행합니다. 자동 전송을 쓸 수 없을 때는 지시서를 첨부하고 안내 문구를 클립보드에 복사해 사용자가 붙여넣기만 하면 되도록 준비합니다.

**3) 주요 기능 목록:**
- **상태 확인:** Antigravity 확장 활성화 여부와 자동 전송용 내부 명령(`startNewConversation`, `addContext`, `triggerSend`) 존재 여부를 검사합니다.
- **자동·반자동 작업 전송:** 자동 모드에서는 새 대화 시작 → 지시서 첨부 → 전송을 순서대로 실행하고, 실패하거나 설정이 꺼져 있으면 클립보드 복사와 알림창으로 반자동 안내를 띄웁니다.
- **중지·메시지 전달·창 포커스:** 진행 중인 답변 멈추기, 현재 대화에 중지 메시지 보내기, 채팅창 앞으로 가져오기 기능을 제공합니다.
- **모델 선택 창 열기:** 채팅창에 포커스를 맞춘 뒤 Antigravity 모델 선택 창을 여는 보조 함수(`openAntigravityModelPicker`)를 제공합니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/types.ts` (및 VS Code API)
- **이 파일을 사용하는 파일:** `src/chat/chatRunner.ts`, `src/extension.ts`, `src/webview/DashboardProvider.ts`

---

### 4. `src/chat/autoContinue.ts`

**1) 파일 이름:** `src/chat/autoContinue.ts`

**2) 이 파일이 하는 일:**
사용자가 자리를 비운 사이에도 팀장이 멈추지 않고 일을 이어 가도록 10초마다 상태를 살피는 자동 진행 담당자입니다. 검토하지 않은 결과, 다음 단계, 승인된 다음 목표, 또는 할 일이 없을 때의 프로젝트 검토 필요 여부를 확인해 팀장을 깨웁니다. 팀장 엔진이 Copilot이면 채팅창을 열어 지시문을 전달하고, Claude Code이면 백그라운드 실행기에 작업을 시작시킵니다. 대시보드에서 사용자가 [지금 깨우기] 버튼을 눌렀을 때 기다리지 않고 즉시 깨우는 기능도 담당합니다.

**3) 주요 기능 목록:**
- **주기적 상태 점검:** 10초 간격으로 팀장의 작업 상태(Copilot 채팅 로그 또는 Claude Code 실행기 상태)와 사용 한도 휴식 여부를 확인합니다.
- **중복 깨우기 방지:** 상태 파일 잠금 안에서 깨우기 결정을 다시 확인하고 기록한 뒤 전송해, 여러 창이 열려 있어도 두 번 보내지 않습니다.
- **사용자 확인 대기 알림:** Copilot 팀장이 채팅창에서 승인 버튼을 기다리고 있으면 작업당 한 번 알림창을 띄웁니다.
- **즉시 깨우기 및 메시지 조합:** [지금 깨우기] 요청을 처리하고, 지시 메시지에 프로젝트 목적과 사용자 눈높이 안내 줄을 붙여 보냅니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/chat/claudeLead.ts`, `src/shared/copilotChat.ts`, `src/shared/projectInfo.ts`, `src/shared/stateStore.ts`, `src/shared/templates.ts`, `src/shared/types.ts`, `src/shared/wakePlan.ts` (및 VS Code API)
- **이 파일을 사용하는 파일:** `src/extension.ts`, `src/webview/DashboardProvider.ts`

---

### 5. `src/chat/chatRunner.ts`

**1) 파일 이름:** `src/chat/chatRunner.ts`

**2) 이 파일이 하는 일:**
Antigravity 채팅창처럼 대기열(queue) 방식으로 일하는 팀원에게 작업을 하나씩 전달하고 끝까지 지켜보는 관리자입니다. 5초마다 대기 중인 작업이 있는지 살피며, 워커 한 명당 한 번에 하나의 작업만 작업 지시서 파일로 만들어 채팅창에 보냅니다. 작업이 진행되는 동안에는 대화 기록 감시기를 통해 실시간 활동 내역과 허용 경로 위반, 모델 불일치를 추적합니다. 정해진 시간(기본 30분) 안에 결과가 오지 않으면 이전 채팅창에 중지 요청을 보내고 다른 팀원에게 작업을 넘깁니다.

**3) 주요 기능 목록:**
- **대기 작업 전달:** 워커가 비어 있을 때 가장 오래된 대기 작업을 꺼내 마크다운 지시서 파일을 만들고 채팅 어댑터로 보냅니다.
- **결과 수집 및 후속 검사 실행:** 매 주기마다 결과 파일을 읽어 들이고, 완료된 작업의 자동 검증 훅과 한도 휴식이 끝난 대기 작업을 깨웁니다.
- **실시간 기록 감시 연결:** Antigravity 채팅 작업이 진행 중일 때 대화 기록 감시기(`TranscriptWatcher`)를 호출해 상태 변화를 반영합니다.
- **시간 초과 처리 및 정리:** 제한 시간을 넘긴 채팅 작업은 실패 처리 후 대체 워커로 넘기고, 기존 채팅창 멈춤을 시도하며, 완료 후 24시간 지난 지시서 파일은 지웁니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/chat/antigravityAdapter.ts`, `src/chat/transcriptWatcher.ts`, `src/mcp/dispatcher.ts`, `src/shared/agyModels.ts`, `src/shared/antigravityTranscript.ts`, `src/shared/audience.ts`, `src/shared/projectInfo.ts`, `src/shared/stateStore.ts`, `src/shared/templates.ts`, `src/shared/types.ts` (및 VS Code API, Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/extension.ts`, `src/webview/DashboardProvider.ts`

---

### 6. `src/chat/claudeLead.ts`

**1) 파일 이름:** `src/chat/claudeLead.ts`

**2) 이 파일이 하는 일:**
GitHub Copilot 대신 Claude Code를 팀장(오케스트레이터)으로 쓸 때 백그라운드에서 실행하고 대화를 관리하는 파일입니다. 팀장이 파일을 직접 고치거나 터미널 명령을 실행하지 못하도록 읽기·검색 도구와 Agent Teams 도구만 열어 주고, 실제 작업 지시는 VS Code 확장이 받아서 실행하도록 넘깁니다. 대시보드의 [팀장과 대화] 창에서 보낸 사용자 메시지나 자동 이어가기 메시지를 순서대로 전달하고, 이전 대화 세션을 이어서 진행합니다. 대화 내용, 오늘 쓴 비용, 실행 중 활동, 사용 한도 휴식 시간도 전용 기록 파일(`lead.json`)과 로그 파일에 남깁니다.

**3) 주요 기능 목록:**
- **읽기 전용 팀장 실행:** Claude Code CLI를 비대화형 모드로 실행하면서 파일 수정·명령 실행 도구를 차단하고, 오케스트레이터 규칙을 시스템 지침으로 넣습니다.
- **대화 이어가기 및 대기열:** 이전 세션 ID로 대화를 이어 가고, 실행 중에 사용자가 새 메시지를 보내면 대기열에 모았다가 끝난 직후 전달합니다.
- **실시간 활동·비용·한도 추적:** 스트림 출력에서 현재 사용 중인 도구를 한국어 활동 줄로 바꾸고, 비용과 사용 한도 도달 시간을 기록합니다.
- **세션 복구 및 중지:** 저장된 대화가 사라졌을 때는 자동으로 새 대화로 한 번 다시 시도하며, 사용자 중지 요청이나 최대 실행 시간(기본 60분) 초과를 처리합니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/mcp/cliRunner.ts`, `src/mcp/dispatcher.ts`, `src/webview/officeModel.ts`, `src/shared/audience.ts`, `src/shared/copilotChat.ts`, `src/shared/projectInfo.ts`, `src/shared/stateStore.ts`, `src/shared/templates.ts`, `src/shared/types.ts` (및 Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/chat/autoContinue.ts`, `src/extension.ts`, `src/webview/DashboardProvider.ts`

---

### 7. `src/chat/transcriptWatcher.ts`

**1) 파일 이름:** `src/chat/transcriptWatcher.ts`

**2) 이 파일이 하는 일:**
Antigravity 채팅창에서 진행 중인 작업의 대화 로그 파일을 실시간으로 따라 읽으며 현재 상황을 작업 카드에 반영합니다. 채팅 AI가 어떤 도구를 쓰는지("파일 수정 중", "찾는 중" 등) 쉬운 말로 바꾸어 작업 활동 목록에 추가합니다. 또한 대화 중 기록된 실제 사용 모델, 진행 단계 수, 토큰 사용량, 오류 메시지, 사용자 확인 대기 상태를 작업 정보에 채웁니다. 특히 작업 지시서에 적힌 수정 허용 범위 밖의 파일을 고치거나 사용자가 지정한 모델과 다른 모델로 작업하면 경고 알림을 한 번 띄워 줍니다.

**3) 주요 기능 목록:**
- **대화 파일 찾기 및 증분 읽기:** 작업 ID와 보낸 시각을 기준으로 Antigravity 대화 파일을 찾아 새로 추가된 단계만 읽어 옵니다.
- **실시간 활동·진행 요약 갱신:** 도구 호출 내역을 한국어 활동 문장으로 변환하고 단계 수와 토큰 사용량을 작업 상태에 저장합니다.
- **허용 범위 밖 수정 감지:** 수정 도구 호출에 담긴 파일 경로를 확인해 허용 목록 밖의 파일이 있으면 경고 표시와 콜백을 실행합니다.
- **모델 불일치 알림:** 워커 설정에 적어 둔 희망 모델과 채팅창이 실제로 사용한 모델이 다르면 사용자에게 한 번 알려 줍니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/mcp/cliRunner.ts`, `src/shared/agyModels.ts`, `src/shared/antigravityTranscript.ts`, `src/shared/paths.ts`, `src/shared/stateStore.ts`, `src/shared/types.ts` (및 Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/chat/chatRunner.ts`

---

## 3. 작업 배정·실행과 MCP 도구 서버 (`src/mcp/`)

### 8. `src/mcp/cliRunner.ts`

**1) 파일 이름:** `src/mcp/cliRunner.ts`

**2) 이 파일이 하는 일:**
터미널(CLI) 기반 워커 프로그램을 내 PC에서 찾아 안전하게 실행하고 결과를 해석하는 현장 실행기입니다. Windows와 Mac/Linux 환경의 실행 경로 규칙, npm 배치 파일 우회, Windows Store 가짜 파이썬 걸러내기, `claude`·`agy` 기본 설치 폴더 탐색까지 도맡아 프로그램을 찾아냅니다. 실행 전후의 Git 상태를 비교해 실제로 바뀐 파일 목록을 검증하고, 실행 중 나오는 JSON 스트림을 읽어 실시간 활동과 할 일 진행률을 뽑아냅니다. 실행이 끝난 뒤에는 성공/실패 유형을 12가지 원인으로 정확히 분류하고 사용 한도 초기화 시각 문구까지 해석합니다.

**3) 주요 기능 목록:**
- **실행 파일 탐색 및 명령줄 생성:** PATH, 확장자, 알려진 설치 경로를 검색하고 `.cmd`/`.bat` 이스케이프 및 `{{prompt}}`·`{{prompt_file}}` 치환을 처리합니다.
- **프로세스 실행 및 안전 종료:** 작업 시간 제한, 취소 신호, 부모·자식 프로세스 트리 일괄 종료, 일정 크기를 넘는 출력의 앞뒤만 보존하는 버퍼를 제공합니다.
- **출력 해석 및 실패 분류:** Claude Code·Antigravity CLI·Gemini CLI의 JSON 응답과 자유 텍스트를 해석해 완료/권한 부족/환경 오류/빈 응답/형식 오류/시간 초과/한도 초과 등으로 분류합니다.
- **실시간 활동·할 일·한도 파싱:** 스트림 이벤트에서 한국어 도구 활동 문구, `TodoWrite` 기반 진행률, 사용 한도 재개 시각(다양한 날짜·상대시간 형식 지원)을 추출합니다.
- **Git 기반 변경 파일 검증:** 작업 전후의 파일 해시를 비교해 워커가 실제로 수정·생성·삭제한 파일 목록을 검증합니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/pathGuard.ts`, `src/shared/paths.ts`, `src/shared/stateStore.ts`, `src/shared/templates.ts`, `src/shared/types.ts` (및 Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/chat/claudeLead.ts`, `src/chat/transcriptWatcher.ts`, `src/extension.ts`, `src/mcp/dispatcher.ts`, `src/mcp/hookRunner.ts`, `src/shared/checkpoints.ts`, `src/webview/DashboardProvider.ts`

---

### 9. `src/mcp/dispatcher.ts`

**1) 파일 이름:** `src/mcp/dispatcher.ts`

**2) 이 파일이 하는 일:**
팀장이 작업을 배정하면 실행 순서와 실패 복구를 총괄하는 지휘 본부입니다. 새 작업을 만들 때 할 일 항목·단계와 연결하고 Git 저장점을 찍으며, 같은 파일 범위를 고치는 다른 작업이 돌고 있으면 충돌을 막기 위해 차례를 기다리게 합니다. CLI 워커 실행이 실패하면 원인에 따라 잠시 후 재시도하거나, 권한 옵션을 보강해 이어서 수습하거나, 대체 워커에게 넘기며, 사용 한도에 걸리면 풀릴 때까지 대기 상태로 보관합니다. 작업이 끝나면 자동 검증 훅을 실행하고 대기 중이던 다음 작업들을 깨우는 일도 담당합니다.

**3) 주요 기능 목록:**
- **작업 등록 및 검증:** 워커 존재·활성 여부, 할 일·단계 연결 규칙, 후속 작업(`followupOf`)과 재할당(`rerouteOf`) 정보 결합, 중복 지시 방지를 처리합니다.
- **자동 복구 사다리:** 환경 오류·비정상 종료(재시도), 권한 부족(명령 제한 재시도 또는 세션 복구), 빈 응답·형식 오류(세션 보정 또는 일반 텍스트 대체), 사용 한도 초과(대체 워커 전환 또는 한도 풀림 대기)를 순차 처리합니다.
- **파일 범위 순서 제어 및 병렬성:** 서로 겹치지 않는 경로의 작업은 동시에 실행하고, 겹치는 작업은 `conflict` 대기로 세웠다가 앞 작업이 끝나면 자동 실행합니다.
- **검증 훅 및 대기 작업 재개:** 완료된 작업의 후속 검사(`runChecksFor`, `runPendingChecks`)를 돌리고, 한도 해제·일시정지 해제·백그라운드 팀장 위임 작업을 이어서 시작합니다.
- **결과 대기 및 재시작:** `waitFor`로 결과 파일 수거와 검사 완료까지 기다리며, 대시보드의 [다시 시작] 요청을 처리합니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/mcp/cliRunner.ts`, `src/mcp/hookRunner.ts`, `src/shared/audience.ts`, `src/shared/backlog.ts`, `src/shared/checkpoints.ts`, `src/shared/hooks.ts`, `src/shared/pathGuard.ts`, `src/shared/paths.ts`, `src/shared/projectInfo.ts`, `src/shared/rules.ts`, `src/shared/stateStore.ts`, `src/shared/templates.ts`, `src/shared/types.ts`, `src/shared/workerModels.ts` (및 Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/chat/chatRunner.ts`, `src/chat/claudeLead.ts`, `src/extension.ts`, `src/mcp/server.ts`, `src/webview/DashboardProvider.ts`

---

### 10. `src/mcp/hookRunner.ts`

**1) 파일 이름:** `src/mcp/hookRunner.ts`

**2) 이 파일이 하는 일:**
워커가 작업을 마쳤을 때 자동으로 돌리는 검증 명령(예: `npm test`)을 실제로 한 번 실행하는 파일입니다. 실행할 프로그램 경로를 찾고, 작업 ID·워커 ID·바뀐 파일 목록 같은 정보를 환경 변수와 인자로 채워 넣습니다. 정해진 시간 안에 명령이 끝나는지 지켜보며 실행 과정을 로그 파일에 남깁니다. 종료 코드가 0인지 확인해 통과·실패 여부와 마지막 출력 일부를 정리해 돌려줍니다.

**3) 주요 기능 목록:**
- **검증 환경 준비:** 작업 폴더, 작업·워커 정보 환경 변수, 템플릿 인자(`{{task_id}}`, `{{workspace}}`, `{{worker_id}}`)를 설정합니다.
- **명령 실행 및 시간 제한:** 기본 5분 제한 시간과 중지 신호를 적용해 명령을 실행하고 로그 파일에 기록합니다.
- **결과 요약 반환:** 성공/실패 여부, 종료 코드, 소요 시간, 시간 초과 여부, 마지막 출력 1,500자를 반환합니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/mcp/cliRunner.ts`, `src/shared/hooks.ts`, `src/shared/stateStore.ts`, `src/shared/types.ts` (및 Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/mcp/dispatcher.ts`

---

### 11. `src/mcp/server.ts`

**1) 파일 이름:** `src/mcp/server.ts`

**2) 이 파일이 하는 일:**
GitHub Copilot이나 Claude Code 같은 AI가 Agent Teams를 조종할 수 있게 13개의 도구를 표준 MCP 방식으로 열어 주는 서버 프로그램입니다. 워커 목록 보기, 작업 지시하기, 결과 기다리기, 할 일 목록 확인·단계 나누기·제안 올리기, 개선 요청서 쓰기, 워커 규칙 관리, 파일 잠금 기능을 제공합니다. 도구를 호출할 때마다 팀장이 일하고 있음을 상태 파일에 기록하고, 응답 안에 "다음에 할 일(`next_step`)" 안내를 함께 넣어 팀장이 헤매지 않고 끝까지 진행하게 돕습니다. 독립 실행 프로그램으로 동작하며 시작 시 끊긴 작업을 정리하고 종료 시 진행 중 작업을 안전하게 멈춥니다.

**3) 주요 기능 목록:**
- **13개 MCP 도구 제공:** `list_workers`, `dispatch_task`, `wait_for_task`, `fetch_my_task`, `submit_task_result`, `get_team_board`, `manage_file_lock`, `get_backlog`, `update_backlog_item`, `plan_phases`, `propose_items`, `write_change_request`, `manage_worker_rules`를 등록합니다.
- **팀장 작업 추적 및 진행 알림:** 도구 실행 시작/종료를 기록해 자동 이어가기가 팀장 활동 상태를 파악하게 하고, 대기 중 진행 알림을 보냅니다.
- **맞춤형 안내 삽입:** 프로젝트 목적, 사용자 눈높이 안내, 반복 문제 힌트, 실패 시 대체 워커 후보를 응답에 포함합니다.
- **독립 프로세스 생명주기:** 표준 입출력(stdio)으로 AI 도구와 통신하며, 시작 시 고아 작업을 정리하고 종료 신호에 맞춰 실행 중인 작업을 멈춥니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/mcp/dispatcher.ts`, `src/shared/audience.ts`, `src/shared/backlog.ts`, `src/shared/changeRequests.ts`, `src/shared/checkpoints.ts`, `src/shared/insights.ts`, `src/shared/pathGuard.ts`, `src/shared/paths.ts`, `src/shared/projectInfo.ts`, `src/shared/rules.ts`, `src/shared/stateStore.ts`, `src/shared/templates.ts`, `src/shared/types.ts`, `src/shared/workerModels.ts` (및 `@modelcontextprotocol/sdk`, `zod`, Node 기본 모듈)
- **이 파일을 사용하는 파일:** 내부 소스에서 직접 `import`하지 않습니다. VS Code(`src/extension.ts`)와 백그라운드 팀장(`src/chat/claudeLead.ts`) 또는 외부 AI 도구가 빌드된 `dist/mcp/server.js`를 별도 프로세스로 실행합니다.

---

## 4. 사용자 화면과 팀 사무실 (`src/webview/`)

### 12. `src/webview/DashboardProvider.ts`

**1) 파일 이름:** `src/webview/DashboardProvider.ts`

**2) 이 파일이 하는 일:**
VS Code 사이드바에 표시되는 Agent Teams 대시보드 화면과 확장프로그램 본체 사이의 창구 역할을 합니다. 팀의 전체 현황(작업 목록, 할 일 목록, 팀 사무실 상태, 오늘 쓴 비용, 팀장 대화 내역, 규칙, 훅, 저장점, 개선 요청서 등)을 모아 대시보드 화면으로 보냅니다. 사용자가 화면에서 버튼을 누르거나 입력한 모든 요청(목표 추가, 제안 승인, 워커 편집, 저장점 되돌리기, 쉬운 설명 보기 등)을 받아 실제 처리 함수로 연결합니다. 또한 보안 정책(CSP)이 적용된 HTML 페이지를 만들어 대시보드 스타일과 스크립트를 안전하게 심어 줍니다.

**3) 주요 기능 목록:**
- **상태 수집 및 화면 갱신:** 150ms 간격으로 묶어(`refresh`) 최신 상태와 설정, 비용, 사무실 캐릭터 뷰 데이터를 화면에 전달합니다.
- **사용자 액션 처리:** 처음 팀 설정, 팀장 엔진·모델·권한 변경, Claude Code 팀장 대화 전송, 목표·제안·개선 요청서 관리, 워커·규칙·검증 훅 편집, Git 저장점 생성·복구 등 약 40종의 메시지를 처리합니다.
- **쉬운 말 풀이(`explainItem`):** 사용자가 [쉽게 풀어 보기]를 누르면 Copilot 언어 모델에 요청해 개발 지식이 없는 사람도 이해할 수 있는 설명을 생성해 저장합니다.
- **Antigravity 모델 목록 조회:** Antigravity CLI에서 사용 가능한 모델 목록을 불러와 캐시와 함께 화면에 보냅니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/orchestratorSettings.ts`, `src/chat/antigravityAdapter.ts`, `src/chat/autoContinue.ts`, `src/chat/chatRunner.ts`, `src/chat/claudeLead.ts`, `src/mcp/cliRunner.ts`, `src/mcp/dispatcher.ts`, `src/webview/dashboardAssets.ts`, `src/webview/officeModel.ts`, `src/webview/pixelOffice.ts`, `src/shared/agyModels.ts`, `src/shared/audience.ts`, `src/shared/backlog.ts`, `src/shared/changeRequests.ts`, `src/shared/checkpoints.ts`, `src/shared/copilotChat.ts`, `src/shared/hooks.ts`, `src/shared/insights.ts`, `src/shared/paths.ts`, `src/shared/projectInfo.ts`, `src/shared/stateStore.ts`, `src/shared/teamSetup.ts`, `src/shared/templates.ts`, `src/shared/types.ts`, `src/shared/wakePlan.ts`, `src/shared/workerModels.ts` (및 VS Code API, Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/extension.ts`

---

### 13. `src/webview/dashboardAssets.ts`

**1) 파일 이름:** `src/webview/dashboardAssets.ts`

**2) 이 파일이 하는 일:**
사용자가 눈으로 보고 클릭하는 대시보드 웹페이지의 화면 디자인(CSS)과 동작 코드(JavaScript) 전체를 담고 있습니다. [홈] 탭에서는 확인할 알림, Claude Code 팀장 대화창, 새 목표 입력 폼, 목표별 진행 단계와 작업 카드, 팀 사무실, 끝난 목표 목록을 그려 줍니다. [설정] 탭에서는 프로젝트 목적과 설명 눈높이, 팀장 설정, 자동 이어가기 설정, 팀원 카드 및 편집기, 고급 영역(규칙·검증 훅·저장점·개선 요청서·파일 잠금·연결)을 제공합니다. 사용자가 글을 입력하거나 스크롤하고 있을 때는 화면 다시 그리기를 잠시 미뤄 방해하지 않고, 접고 펼친 목록 상태와 스크롤 위치도 기억해 유지합니다.

**3) 주요 기능 목록:**
- **대시보드 UI 렌더링:** 처음 설정 마법사, 상단 제어 바(전부 멈춤/다시 시작/자동 이어가기/지금 깨우기), [홈]과 [설정] 두 탭 화면을 동적으로 생성합니다.
- **사용자 친화적 인터랙션:** 비개발자용 쉬운 설명 박스, 위험한 작업 전 확인 요청, 모델·추론 강도 빠른 선택, 작업 재시작 및 다른 워커 재전송 UI를 제공합니다.
- **자연스러운 화면 유지:** 입력 중·스크롤 중 다시 그리기 보류, 스크롤 기준 요소 고정(`captureAnchor`), 펼침(`details`) 상태 기억, 경과 시간 5초 단위 실시간 갱신을 수행합니다.
- **VS Code 의존성 없는 순수 문자열 구조:** 테스트 코드가 브라우저 JS 문법을 바로 검사할 수 있도록 외부 모듈을 불러오지 않는 순수 문자열로 작성되어 있습니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** 내부 다른 소스 파일 없음 (독립 정적 웹 자산 모듈)
- **이 파일을 사용하는 파일:** `src/webview/DashboardProvider.ts`

---

### 14. `src/webview/officeModel.ts`

**1) 파일 이름:** `src/webview/officeModel.ts`

**2) 이 파일이 하는 일:**
팀의 현재 상태 데이터를 "팀 사무실" 화면에 띄울 캐릭터 카드 목록으로 가공하는 변환기입니다. 팀장 1명과 켜져 있는 모든 팀원 AI를 각각 하나의 캐릭터 데이터(이름, 종류, 색상, 현재 상태, 말풍선, 활동 내용, 진행률, 재시작 버튼 정보)로 만듭니다. 예를 들어 Claude Code가 할 일 목록을 작성 중이면 실제 진행률을 계산하고, Antigravity 채팅이 일 중이면 진행 단계 수와 모델 일치 여부를 표시합니다. VS Code에 의존하지 않는 순수 함수로 만들어 단위 테스트가 쉽습니다.

**3) 주요 기능 목록:**
- **캐릭터 상태 및 색상 결정:** 팀장과 워커(Claude, Antigravity, Gemini, 기타)를 구분해 색상을 정하고 9가지 상태(`idle`, `assigned`, `working`, `chat`, `retry`, `quota`, `failed`, `done`, `paused`)를 부여합니다.
- **실시간 진행률 및 활동 문구 생성:** 워커의 할 일 목록 진행률(`taskProgress`)과 팀장이 호출 중인 도구 이름(`TOOL_LABELS`)을 쉬운 한국어로 바꿉니다.
- **원클릭 복구 정보 제공:** 실패·한도 휴식·막힌 목표·전부 멈춤 상태일 때 카드와 캐릭터에서 바로 누를 수 있는 재개 동작 정보를 붙입니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/agyModels.ts`, `src/shared/backlog.ts`, `src/shared/copilotChat.ts`, `src/shared/stateStore.ts`, `src/shared/templates.ts`, `src/shared/types.ts`
- **이 파일을 사용하는 파일:** `src/chat/claudeLead.ts`, `src/webview/DashboardProvider.ts`

---

### 15. `src/webview/pixelOffice.ts`

**1) 파일 이름:** `src/webview/pixelOffice.ts`

**2) 이 파일이 하는 일:**
대시보드 안의 "팀 사무실" 영역에 아기자기한 16×16 도트 그래픽 캐릭터와 사무실 풍경을 직접 그려 움직이게 만드는 캔버스 엔진입니다. 외부 이미지 파일을 전혀 쓰지 않고 코드 안의 픽셀 지도만으로 벽, 타일 바닥, 작업 보드, 창문, 시계, 소파, 커피 머신, 화분, 모니터가 놓인 책상을 그립니다. 캐릭터들은 쉬고 있을 때 휴게실 소파 근처를 어슬렁거리다가, 작업을 받으면 작업 보드를 거쳐 자기 책상으로 걸어가 앉아 키보드를 두드리고, 일을 마치면 기뻐서 점프합니다. VS Code의 밝은/어두운 테마와 운영체제의 "움직임 줄이기" 설정도 자동으로 따릅니다.

**3) 주요 기능 목록:**
- **픽셀 스프라이트 및 배경 생성:** 팀장(헤드셋·노란 깃발)과 팀원별 고유 색상·머리색을 가진 도트 캐릭터와 사무실 가구를 캔버스에 그립니다.
- **상태별 캐릭터 애니메이션:** 대기(휴게실 배회·눈 깜빡임), 작업 중(책상 이동·타이핑 손 움직임·모니터 반짝임), 채팅창 작업(화면 말풍선), 완료(점프), 실패(빨간 `!` 표시 및 흔들림)를 표현합니다.
- **사용자 상호작용:** 캐릭터 위에 마우스를 올리면 이름·상태 툴팁을 보여 주고, 클릭하면 해당 캐릭터 선택 및 복구 동작을 연결합니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** 내부 다른 소스 파일 없음 (독립 브라우저 캔버스 그래픽 모듈)
- **이 파일을 사용하는 파일:** `src/webview/DashboardProvider.ts`

---

## 5. 공통 데이터·규칙·저장소 (`src/shared/`)

### 16. `src/shared/agyModels.ts`

**1) 파일 이름:** `src/shared/agyModels.ts`

**2) 이 파일이 하는 일:**
Antigravity CLI(`agy models`)에서 쓸 수 있는 AI 모델 목록을 불러오고, 네트워크 문제가 있어도 목록을 잃지 않도록 3단계 대비책을 제공합니다. 회사 방화벽 등의 일시적 인증서(TLS) 오류 때문에 명령이 실패할 수 있어 최대 몇 차례 자동으로 다시 시도합니다. 성공하면 마지막 정상 목록을 파일로 저장해 두고, 새 목록을 못 받으면 저장된 캐시 목록이나 과거 Antigravity 대화 기록에서 실제로 썼던 모델들을 찾아 대신 보여 줍니다. 또한 사용자가 원하는 모델 이름과 채팅창이 실제 사용한 모델 이름이 같은지 비교하는 기능도 제공합니다.

**3) 주요 기능 목록:**
- **모델 목록 파싱 및 재시도 조회:** `agy models` 명령 출력에서 모델 ID와 표시 이름을 뽑아내고, 일시적 네트워크 오류 시 간격을 두고 재시도합니다.
- **캐시 저장 및 과거 기록 대체:** 받아온 목록을 JSON 파일로 원자적 저장(`saveModelCache`)하고, 실패 시 캐시 또는 최근 대화 로그(`modelsFromHistory`)로 대체합니다.
- **모델 일치 비교:** 대소문자와 공백을 무시하고 희망 모델과 실제 모델이 같은지 판별합니다(`modelsMatch`).

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** 내부 다른 소스 파일 없음 (Node 기본 모듈과 외부 `agy models` 실행 결과만 사용)
- **이 파일을 사용하는 파일:** `src/chat/chatRunner.ts`, `src/chat/transcriptWatcher.ts`, `src/shared/antigravityTranscript.ts`, `src/shared/workerModels.ts`, `src/webview/DashboardProvider.ts`, `src/webview/officeModel.ts`

---

### 17. `src/shared/antigravityTranscript.ts`

**1) 파일 이름:** `src/shared/antigravityTranscript.ts`

**2) 이 파일이 하는 일:**
Antigravity가 사용자 홈 폴더 아래(`~/.gemini/antigravity/brain/`)에 실시간으로 남기는 대화 기록(`transcript.jsonl`) 파일을 안전하게 읽어 해석하는 모듈입니다. 어떤 대화가 Agent Teams의 특정 작업 ID를 받았는지 찾아내고, 파일이 커져도 마지막으로 읽은 위치 이후의 새 줄만 효율적으로 읽어 옵니다. 이중으로 감싸진 도구 인자를 풀어 파일 쓰기·수정 도구들이 건드린 파일 경로를 추출합니다. 이 정보들을 모아 현재까지 진행한 단계 수, 사용한 모델, 토큰 수, 답변 완료 여부, 사용자 확인 대기 여부를 요약해 줍니다.

**3) 주요 기능 목록:**
- **작업 대화 찾기:** 최근 대화 폴더들을 살펴 첫 메시지에 해당 작업 ID가 포함된 대화를 찾습니다(`findTaskTranscript`).
- **증분 읽기(`TranscriptReader`):** 파일 오프셋을 기억해 새로 추가된 바이트만 읽고, 불완전한 마지막 줄은 다음 읽기까지 보관합니다.
- **쓰기 파일 경로 및 요약 추출:** 수정 계열 도구 호출에서 파일 경로를 뽑아내고(`writtenPaths`), 대화 전체의 단계·토큰·모델·대기 상태를 집계합니다(`TranscriptSummary`).

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/agyModels.ts` (및 Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/chat/chatRunner.ts`, `src/chat/transcriptWatcher.ts`

---

### 18. `src/shared/audience.ts`

**1) 파일 이름:** `src/shared/audience.ts`

**2) 이 파일이 하는 일:**
대시보드에서 AI의 보고서와 제안을 읽는 사람이 "비개발자(beginner)"인지 "개발자(developer)"인지에 맞춰 글쓰기 기준을 정하는 파일입니다. 설정이 없거나 알 수 없는 값이면 기본적으로 비개발자 눈높이를 선택해 누구나 이해할 수 있게 합니다. 팀장에게는 보고·제안 제목·쉬운 설명을 전문용어 없이 쓰되, 워커에게 주는 기술 지시는 정확히 쓰도록 안내 문구를 만들어 줍니다. 또한 대시보드의 [쉽게 풀어 보기] 버튼이 AI에게 보낼 번역 요청 문구도 여기서 생성합니다.

**3) 주요 기능 목록:**
- **눈높이 판별:** 설정 값에서 `'beginner'` 또는 `'developer'`를 안전하게 읽어 옵니다(`audienceOf`).
- **글쓰기 지침 생성:** 팀장용 안내(`audienceGuide`)와 워커 작업 카드 요약용 규칙(`workerSummaryRule`)을 눈높이에 따라 제공합니다.
- **쉬운 설명 프롬프트 생성:** 기술적인 AI 제안을 비개발자용 3~4문장으로 바꾸기 위한 프롬프트(`plainExplainPrompt`)를 만듭니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** 내부 다른 소스 파일 없음 (순수 문자열/유틸리티 모듈)
- **이 파일을 사용하는 파일:** `src/chat/chatRunner.ts`, `src/chat/claudeLead.ts`, `src/mcp/dispatcher.ts`, `src/mcp/server.ts`, `src/shared/templates.ts`, `src/webview/DashboardProvider.ts`

---

### 19. `src/shared/backlog.ts`

**1) 파일 이름:** `src/shared/backlog.ts`

**2) 이 파일이 하는 일:**
사용자가 입력한 목표와 AI 팀장이 올린 개선 제안, 그리고 큰 목표를 쪼갠 단계(phase)의 전체 수명 주기를 관리하는 규칙 엔진입니다. 사용자가 적은 목표는 바로 승인 상태로 넣고, AI가 올린 제안은 한 번에 최대 7개·대기 최대 10개로 제한하며 반드시 사용자의 승인을 받아야 진행되도록 막습니다. 큰 목표를 2~12단계로 나누면 앞 단계가 끝나기 전에 뒷 단계로 넘어가지 못하게 하고, 단계 완료 시 연결된 작업과 자동 검증이 모두 통과했는지 확인합니다. 같은 단계에서 수정을 2번 넘겨 실패하면 자동으로 "막힘(blocked)" 상태로 바꾸어 무한 반복을 방지합니다.

**3) 주요 기능 목록:**
- **목표 및 제안 관리:** 사용자 목표 추가, 중복 제목 및 한도를 확인하는 AI 제안 등록(`proposeItems`), 일괄 승인(`approveAll`, 위험한 실행 훅은 제외), 거절·재시작·순서 이동·삭제를 처리합니다.
- **쉬운 설명 저장:** 제안이나 목표에 비개발자용 쉬운 설명(`plain`)을 채우되, 설명만 채우는 것은 승인으로 간주하지 않습니다.
- **단계(Phase) 계획 및 상태 게이트:** 단계 분할(`planPhases`), 작업 연결 전 검증(`checkLink`, `linkTask`), 완료 조건 검사(`failingTasks`), 2회 수정 초과 시 자동 막힘 처리(`PhaseBlockedError`)를 수행합니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/types.ts`
- **이 파일을 사용하는 파일:** `src/mcp/dispatcher.ts`, `src/mcp/server.ts`, `src/shared/wakePlan.ts`, `src/webview/DashboardProvider.ts`, `src/webview/officeModel.ts`

---

### 20. `src/shared/changeRequests.ts`

**1) 파일 이름:** `src/shared/changeRequests.ts`

**2) 이 파일이 하는 일:**
팀장이나 워커가 스스로 고칠 수 없는 "Agent Teams 자체(확장프로그램 코드나 팀 설정·권한)" 수정 사항을 외부 AI에게 맡길 수 있도록 독립 문서 파일로 정리해 주는 모듈입니다. 요청서는 `.agent-team/change-requests/` 폴더에 `CR-001-...` 형태의 마크다운 문서로 저장되며, 처리가 끝나면 `done/` 하위 폴더로 옮겨집니다. 문서 안에는 대화를 전혀 모르는 다른 AI도 바로 작업할 수 있도록 쉬운 설명, 배경 문제, 근거, 바꿀 내용, 고칠 파일, 완료 기준, 확인 방법이 모두 담깁니다. 같은 제목의 중복 요청이나 20개 초과 누적을 막고, 현재 폴더가 Agent Teams 본체 저장소인지에 따라 안내 문구를 다르게 적어 줍니다.

**3) 주요 기능 목록:**
- **요청서 문서 생성:** 중복·완료 기준 검증 후 덮어쓰기 방지 모드(`wx`)로 마크다운 파일을 생성합니다(`writeChangeRequest`).
- **목록 조회 및 파싱:** 열린 요청(우선순위순)과 완료된 요청을 읽어 들여 대시보드와 팀장 도구에 전달합니다(`listChangeRequests`).
- **완료 처리 이동:** 사용자가 [처리 완료]를 누르면 문서 상태를 `done`으로 바꾸고 `done/` 폴더로 이동합니다(`closeChangeRequest`).

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** 내부 다른 소스 파일 없음 (Node 기본 모듈만 사용)
- **이 파일을 사용하는 파일:** `src/mcp/server.ts`, `src/webview/DashboardProvider.ts`

---

### 21. `src/shared/checkpoints.ts`

**1) 파일 이름:** `src/shared/checkpoints.ts`

**2) 이 파일이 하는 일:**
작업이나 단계가 시작되기 전의 프로젝트 파일 상태를 Git의 숨은 저장 공간에 "저장점"으로 찍어 두고, 문제가 생기면 그 시점으로 되돌려 주는 안전장치입니다. 사용자의 작업 브랜치, 커밋 기록, 스테이징 영역을 전혀 건드리지 않고 임시 인덱스 파일을 이용해 `refs/agent-teams/checkpoints/` 아래에 스냅샷을 저장합니다. 저장점은 최신 30개까지 보관하고 오래된 것은 자동 정리하며, 작업 시작 시에는 스냅샷만 먼저 찍어 두어 워커 실행을 지연시키지 않습니다. 되돌리기를 실행할 때는 바뀔 파일 목록을 미리 보여 주고, 저장점 이후 새로 생긴 파일은 삭제하는 대신 `.agent-team/trash/` 폴더로 안전하게 옮깁니다.

**3) 주요 기능 목록:**
- **스냅샷 및 저장점 생성:** 작업 폴더가 Git 저장소인지 확인하고, 브랜치에 영향 없이 저장점을 만듭니다(`createCheckpoint`, `beginCheckpoint`).
- **목록 조회 및 자동 정리:** 최근 30개만 유지하고(`MAX_CHECKPOINTS = 30`), 저장점 목록과 생성 시각·라벨을 읽어 옵니다.
- **미리보기 및 안전 복원:** 되돌릴 파일과 새로 생긴 파일을 미리 계산하고(`previewRestore`), `.agent-team/`은 건드리지 않은 채 복원하며 새 파일은 휴지통 폴더로 이동합니다(`restoreCheckpoint`).
- **Git 초기화 지원:** Git 저장소가 아닌 폴더에서 대시보드 버튼 하나로 `git init`을 시작할 수 있게 합니다(`gitInit`).

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/mcp/cliRunner.ts`, `src/shared/stateStore.ts` (및 Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/extension.ts`, `src/mcp/dispatcher.ts`, `src/mcp/server.ts`, `src/webview/DashboardProvider.ts`

---

### 22. `src/shared/copilotChat.ts`

**1) 파일 이름:** `src/shared/copilotChat.ts`

**2) 이 파일이 하는 일:**
VS Code가 내부적으로 기록하는 Copilot 채팅 세션 로그 파일을 읽어 Copilot 팀장이 지금 일하고 있는지, 사용자 승인을 기다리는지, 쉬고 있는지 판별합니다. VS Code는 채팅의 작은 변화마다 한 줄씩 추가 연산(JSON Patch)을 기록하므로, 이 파일은 마지막으로 읽은 위치 이후만 증분으로 읽어 요청 상태를 재현합니다. 특히 현재 창이 열리기 전에 멈춰 있던 오래된 요청은 무시해 이전 창이 닫히며 남은 찌꺼기 때문에 오판하지 않도록 합니다. 이렇게 알아낸 Copilot 상태는 대시보드 표시와 자동 이어가기 타이머 판단에 활용됩니다.

**3) 주요 기능 목록:**
- **채팅 세션 상태 추적(`ChatSessionTracker`):** VS Code의 내부 연산(`kind` 0/1/2)을 재현해 가장 최근 요청의 상태(`working`, `needs_input`, `idle`, `unknown`)를 계산합니다.
- **대화 폴더 감시(`CopilotChatWatcher`):** 워크스페이스 저장소 내 `chatSessions/*.jsonl` 파일 중 최근 파일들을 바이트 단위로 안전하게 증분 읽기합니다.
- **한국어 상태 문구 변환:** 감지된 신호를 대시보드용 안내 문구("Copilot 일하는 중", "사용자 확인(승인)을 기다리는 중" 등)로 바꿉니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** 내부 다른 소스 파일 없음 (Node 기본 모듈만 사용)
- **이 파일을 사용하는 파일:** `src/chat/autoContinue.ts`, `src/chat/claudeLead.ts`, `src/extension.ts`, `src/shared/wakePlan.ts`, `src/webview/DashboardProvider.ts`, `src/webview/officeModel.ts`

---

### 23. `src/shared/copilotModels.ts`

**1) 파일 이름:** `src/shared/copilotModels.ts`

**2) 이 파일이 하는 일:**
VS Code 사용자 설정 폴더의 사용자 지정 모델 설정 파일(`chatLanguageModels.json`)과 팀장 에이전트 파일(`orchestrator.agent.md`)의 머리말을 안전하게 읽고 고치는 파일입니다. 사용자 지정 모델 파일에는 API 키 같은 민감한 인증 정보가 들어 있으므로, 수정하기 전에 반드시 백업 파일(최대 5개 유지)을 만들고 `jsonc-parser`로 필요한 항목만 바이트 단위로 정밀 수정합니다. 또한 에이전트 마크다운 파일 맨 위의 `---` 구역에서 `model:`과 `tools:` 설정만 추출하거나 교체해 다른 본문 내용을 그대로 보존합니다. 모델 이름과 제조사를 조합해 VS Code가 인식하는 표준 모델 이름 형식으로 맞춰 주는 역할도 합니다.

**3) 주요 기능 목록:**
- **사용자 지정 모델 읽기 및 백업:** API 키를 노출하지 않고 모델 정보와 추론 강도 지원 여부를 읽으며, 수정 전 자동 백업을 생성합니다(`backupFile`).
- **추론 강도(Thinking Effort) 편집:** 특정 모델에 `supportsReasoningEffort` 옵션을 추가하거나 선택한 강도 값을 설정합니다.
- **에이전트 머리말 파싱·수정:** `.agent.md` 파일의 `model`과 `tools` 항목을 읽고(`readAgentFrontmatter`) 원하는 값만 교체합니다(`updateAgentFrontmatter`).

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/stateStore.ts` (및 `jsonc-parser`, Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/extension.ts`, `src/orchestratorSettings.ts`

---

### 24. `src/shared/hooks.ts`

**1) 파일 이름:** `src/shared/hooks.ts`

**2) 이 파일이 하는 일:**
작업이 끝날 때마다 자동으로 실행하는 검증 훅(예: 테스트 실행)에 관한 규칙 판단과 변환 도우미들을 모은 파일입니다. 방금 끝난 작업의 워커 ID와 바뀐 파일 목록을 보고, 설정된 훅 중에서 실제로 실행해야 할 것만 골라냅니다. AI 팀장이 제안해 사용자가 승인한 훅 제안을 실제 설정에 넣을 수 있는 고유 ID가 붙은 훅 설정 객체로 바꾸는 일도 합니다. 대시보드와 확인창에 보여 줄 깔끔한 한 줄 명령어 문자열도 만들어 줍니다.

**3) 주요 기능 목록:**
- **적용 대상 훅 선별:** 켜짐 여부, `afterTask` 이벤트 여부, 지정 워커 일치, 바뀐 파일 경로 패턴 일치를 검사합니다(`applicableHooks`).
- **제안 → 설정 변환:** 훅 이름에서 영문 슬러그 ID를 만들고 기존 ID와 겹치지 않게 번호를 붙여 `HookConfig`를 생성합니다(`hookFromProposal`).
- **명령줄 문자열 표시:** 프로그램 이름과 공백을 감싼 인자들을 합쳐 읽기 좋은 명령줄을 만듭니다(`hookCommandLine`).

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/paths.ts`, `src/shared/types.ts`
- **이 파일을 사용하는 파일:** `src/mcp/dispatcher.ts`, `src/mcp/hookRunner.ts`, `src/shared/stateStore.ts`, `src/webview/DashboardProvider.ts`

---

### 25. `src/shared/insights.ts`

**1) 파일 이름:** `src/shared/insights.ts`

**2) 이 파일이 하는 일:**
각 워커가 최근에 수행한 작업 기록을 살펴보면서 같은 문제를 반복하고 있는지 자동으로 찾아내는 분석기입니다. 네트워크 오류·취소·사용 한도 도달 같은 외부 환경 문제를 제외하고, 작업 실패 유형, 허용 경로 밖 파일 수정, 검증 훅 실패가 최근 10건 중 2번 이상 반복되면 반복 문제로 보고합니다. 이 분석 결과는 작업이 끝날 때 팀장에게 힌트로 전달되고 대시보드에도 표시되어, 팀장이 해당 워커에게 재발 방지 규칙을 추가하도록 유도합니다.

**3) 주요 기능 목록:**
- **반복 문제 탐지(`findRecurringIssues`):** 워커별 최근 작업 창(`window`, 기본 10건)을 조사해 임계 횟수(`threshold`, 기본 2회) 이상 겹친 문제를 빈도순으로 반환합니다.
- **특정 작업 연관 문제 조회(`issuesForTask`):** 방금 끝난 작업이 포함된 반복 문제만 추려 팀장 결과 응답에 경고 힌트로 붙입니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/templates.ts`, `src/shared/types.ts`
- **이 파일을 사용하는 파일:** `src/mcp/server.ts`, `src/webview/DashboardProvider.ts`

---

### 26. `src/shared/pathGuard.ts`

**1) 파일 이름:** `src/shared/pathGuard.ts`

**2) 이 파일이 하는 일:**
Claude Code 워커가 지시서에 적힌 "수정 허용 범위" 밖의 파일을 아예 건드리지 못하도록 Claude Code 자체 권한 인자를 고쳐 강제하는 보안 울타리입니다. 허용 경로를 Claude Code의 `Edit(./경로)` 규칙으로 변환하고, 모든 편집을 무조건 허용하던 모드를 기본 모드로 바꿔 허가된 경로만 편집을 승인하게 만듭니다. 반대로 `--dangerously-skip-permissions`처럼 이미 권한 검사를 끈 설정이면 무리하게 덮어쓰지 않고 기록에 이유를 남깁니다. 또한 워커가 거부당한 파일 수정이나 명령 실행 내역을 추출하고, 각 워커가 터미널 명령을 얼마나 쓸 수 있는지(`none`, `limited`, `all`, `unknown`) 파악해 팀장에게 알려 줍니다.

**3) 주요 기능 목록:**
- **Claude Code 경로 제한 규칙 생성 및 적용:** 허용 경로 목록을 `Edit(...)` 권한 규칙으로 바꾸고 실행 인자를 재구성합니다(`claudeEditRules`, `applyClaudePathGuard`).
- **거부 내역 추출:** Claude Code 결과의 `permission_denials`에서 차단된 파일 경로(`deniedEditPaths`)와 차단된 명령줄(`deniedCommands`)을 뽑아냅니다.
- **명령 실행 권한 파악:** 워커 설정 인자에서 `Bash(...)`·`PowerShell(...)` 허용 규칙을 읽어 터미널 명령 실행 가능 수준을 판단합니다(`commandAccess`).

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/paths.ts` (및 Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/mcp/cliRunner.ts`, `src/mcp/dispatcher.ts`, `src/mcp/server.ts`

---

### 27. `src/shared/paths.ts`

**1) 파일 이름:** `src/shared/paths.ts`

**2) 이 파일이 하는 일:**
Windows와 Mac/Linux의 서로 다른 경로 표기(`\`, `/`, 대소문자 차이)를 통일하고, 경로가 허용 범위 안에 있는지 또는 두 경로 범위가 서로 겹치는지 판별하는 경로 계산기입니다. `src/ui/../../secret`처럼 상위 폴더로 빠져나가려는 눈속임 경로도 먼저 정규화해서 정확히 잡아냅니다. 폴더·파일 경로뿐 아니라 `src/**/*.ts`, `{a,b}` 같은 글롭(glob) 패턴을 정규식으로 바꾸어 파일 포함 여부를 검사합니다. 이 결과는 수정 허용 범위 위반 검사, 파일 잠금 충돌 확인, 병렬 작업 순서 제어, 대체 워커 추천 점수 계산에 두루 쓰입니다.

**3) 주요 기능 목록:**
- **경로 정규화 및 경계 검사:** 작업 폴더 기준 상대 경로 정리(`normalizeRelPath`), 폴더 내부 여부(`isInsideRoot`), 작업 폴더 바깥 여부(`isOutsideWorkspace`)를 판별합니다.
- **글롭 패턴 매칭 및 위반 탐지:** 글롭 패턴을 정규식으로 변환해(`globToRegExp`, `matchesPattern`) 허용 범위 밖 파일 목록을 찾아냅니다(`isAllowed`, `findViolations`).
- **경로 겹침 및 유사도 계산:** 두 경로나 글롭 패턴이 겹치는지 보수적으로 판별해(`pathsOverlap`) 파일 잠금·병렬 실행 충돌을 막고, 대체 워커 적합도 점수(`overlapScore`)를 계산합니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** 내부 다른 소스 파일 없음 (Node 기본 `path` 모듈만 사용)
- **이 파일을 사용하는 파일:** `src/chat/transcriptWatcher.ts`, `src/mcp/cliRunner.ts`, `src/mcp/dispatcher.ts`, `src/mcp/server.ts`, `src/shared/hooks.ts`, `src/shared/pathGuard.ts`, `src/shared/stateStore.ts`, `src/webview/DashboardProvider.ts`

---

### 28. `src/shared/processKill.ts`

**1) 파일 이름:** `src/shared/processKill.ts`

**2) 이 파일이 하는 일:**
VS Code 창이 갑자기 닫히거나 MCP 서버가 다시 시작되면서 관리자를 잃어버린 채 뒤에서 계속 돌고 있던 워커 프로그램을 안전하게 종료하는 모듈입니다. 운영체제가 프로세스 번호(PID)를 재사용해 엉뚱한 프로그램을 끄는 사고를 막기 위해, 먼저 현재 실행 중인 프로세스의 실제 시작 시각을 조회합니다. 기록해 둔 시작 시각과 15초 이내로 일치하고 아직 살아 있을 때만 Windows(`taskkill`) 또는 Mac/Linux(`SIGKILL`)로 자식 프로세스까지 함께 종료합니다.

**3) 주요 기능 목록:**
- **프로세스 시작 시각 조회:** Windows에서는 PowerShell로, Mac/Linux에서는 `ps` 명령으로 대상 프로세스의 실제 시작 시각을 읽습니다(`processStartTime`).
- **검증된 고아 프로세스 트리 종료:** PID 생존 여부와 시작 시각 일치 여부를 확인한 뒤에만 자식 프로세스까지 일괄 종료합니다(`killOrphanTree`).

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** 내부 다른 소스 파일 없음 (Node `child_process` 모듈만 사용)
- **이 파일을 사용하는 파일:** `src/shared/stateStore.ts`

---

### 29. `src/shared/projectInfo.ts`

**1) 파일 이름:** `src/shared/projectInfo.ts`

**2) 이 파일이 하는 일:**
사용자가 대시보드 [설정 → 프로젝트 목적]에 적어 둔 "이 프로젝트로 이루려는 목표와 기준"을 정규화하고 팀 전체에 공유하는 파일입니다. 너무 긴 설명(2,000자 초과)을 막고 줄바꿈을 다듬은 뒤, 워커 작업 지시서에 들어갈 `## 프로젝트 목적` 구역과 자동 이어가기 깨우기 문구를 만들어 줍니다. 또한 프로젝트에 이미 있는 AI 지침서 파일들(`AGENTS.md`, `CLAUDE.md` 등)의 전용 관리 영역(`<!-- agent-teams:project:start/end -->`)에만 목적을 자동으로 넣거나 업데이트하고, 목적을 비우면 그 영역만 깔끔하게 지웁니다. 지침서 안의 다른 사용자 작성 내용은 전혀 건드리지 않습니다.

**3) 주요 기능 목록:**
- **목적 텍스트 정규화 및 길이 검사:** 최대 2,000자 제한과 줄바꿈 정리를 수행합니다(`normalizePurpose`, `purposeOf`).
- **지시서·깨우기 문구 생성:** 워커용 목적 섹션(`purposeSection`)과 자동 이어가기용 한 줄 요약(`purposeWakeLine`)을 만듭니다.
- **AI 지침서 자동 동기화:** 기존 지침서 파일들의 첫 섹션 앞에 프로젝트 목적 영역을 안전하게 삽입·수정·제거합니다(`upsertPurposeBlock`, `syncPurposeToGuidelines`, `syncRulesAndPurpose`).

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/rules.ts`, `src/shared/stateStore.ts`, `src/shared/types.ts` (및 Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/chat/autoContinue.ts`, `src/chat/chatRunner.ts`, `src/chat/claudeLead.ts`, `src/mcp/dispatcher.ts`, `src/mcp/server.ts`, `src/shared/templates.ts`, `src/webview/DashboardProvider.ts`

---

### 30. `src/shared/rules.ts`

**1) 파일 이름:** `src/shared/rules.ts`

**2) 이 파일이 하는 일:**
워커 AI가 같은 실수를 반복하지 않도록 팀장이나 사용자가 추가한 "워커 규칙"을 저장하고 모든 AI 지침서에 동기화하는 파일입니다. 규칙은 `.agent-team/worker-rules.json`에 저장되며, 특정 워커 전용 규칙과 모든 워커 공통 규칙(`*`)을 구분하고 대상별 최대 12개·규칙당 최대 300자로 관리합니다. 새 규칙을 추가하거나 수정·삭제하면 `AGENTS.md`(규칙이 있고 파일이 없으면 새로 생성)와 이미 존재하는 `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.cursorrules`의 자동 관리 영역에 똑같은 내용을 반영합니다. 영역 밖의 다른 지침 내용은 바이트 단위 그대로 보존합니다.

**3) 주요 기능 목록:**
- **워커 규칙 저장소(`RulesStore`):** 파일 잠금을 사용해 안전하게 규칙 목록 조회, 워커별 규칙 필터링, 추가, 수정, 삭제를 처리합니다.
- **규칙 블록 생성 및 삽입:** 워커별 그룹과 추가 이유를 마크다운으로 정리하고(`renderRulesBlock`), `<!-- agent-teams:worker-rules:start/end -->` 구간만 교체합니다(`upsertRulesBlock`).
- **다중 AI 지침서 동기화:** 프로젝트에 존재하는 모든 AI 지침서 파일에 일관되게 규칙을 기록합니다(`syncGuidelineFiles`).

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/stateStore.ts`, `src/shared/types.ts` (및 Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/mcp/dispatcher.ts`, `src/mcp/server.ts`, `src/shared/projectInfo.ts`

---

### 31. `src/shared/stateStore.ts`

**1) 파일 이름:** `src/shared/stateStore.ts`

**2) 이 파일이 하는 일:**
Agent Teams의 모든 설정(`.agent-team/workers.config.json`)과 실시간 작업 상태(`.agent-team/state.json`)를 읽고 쓰는 핵심 데이터 금고입니다. VS Code 확장, MCP 서버, 백그라운드 팀장이 동시에 같은 파일을 건드려 데이터가 깨지지 않도록 파일 잠금(`withFileLock`)과 임시 파일 바꿔치기(`writeFileAtomic`)로 모든 저장을 안전하게 처리합니다. 또한 Windows 짧은 경로(8.3 형식)를 원래 긴 경로로 풀어 주고, 손상된 상태 파일은 백업하며, 채팅창 워커가 `.agent-team/results/`에 남긴 결과 JSON 파일을 읽어 들여 작업을 완료 처리합니다. 작업 생성, 대기 작업 꺼내기, 파일 범위 차례 잠금, 한도 대기, 검증 훅 상태, 고아 작업 복구, 전체 초기화까지 모든 상태 변경이 이 파일을 거칩니다.

**3) 주요 기능 목록:**
- **동시성 안전 파일 입출력:** 프로세스 간 잠금 파일과 프로세스 내 대기열, Windows 파일 잠금 재시도, 원자적 쓰기, JSONC 설정 문법 검증을 제공합니다.
- **작업·잠금·대기 상태 관리:** 중복 방지 작업 생성, 대기열 꺼내기, 파일 범위 실행 슬롯 획득(`claimRunSlot`), 소프트 파일 잠금(`acquireLocks`/`releaseLocks`), 재시작·초기화(`resetWork`)를 수행합니다.
- **결과 파일 자동 수집(`ingestResultFiles`):** 채팅창 워커가 남긴 JSON 결과를 검증해 작업을 완료 처리하고, 늦게 도착한 이전 시도 결과나 잘못된 파일은 별도 폴더로 분리합니다.
- **비정상 종료 복구(`recoverOrphans`):** 실행기 프로세스가 죽은 CLI 작업을 찾아 실패 처리하고, 아직 살아 있는 자식 워커 프로세스를 종료시킵니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/hooks.ts`, `src/shared/paths.ts`, `src/shared/processKill.ts`, `src/shared/templates.ts`, `src/shared/types.ts` (및 `jsonc-parser`, Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/extension.ts`, `src/chat/autoContinue.ts`, `src/chat/chatRunner.ts`, `src/chat/claudeLead.ts`, `src/chat/transcriptWatcher.ts`, `src/mcp/cliRunner.ts`, `src/mcp/dispatcher.ts`, `src/mcp/hookRunner.ts`, `src/mcp/server.ts`, `src/shared/checkpoints.ts`, `src/shared/copilotModels.ts`, `src/shared/projectInfo.ts`, `src/shared/rules.ts`, `src/shared/wakePlan.ts`, `src/webview/DashboardProvider.ts`, `src/webview/officeModel.ts`

---

### 32. `src/shared/teamSetup.ts`

**1) 파일 이름:** `src/shared/teamSetup.ts`

**2) 이 파일이 하는 일:**
처음 Agent Teams를 여는 사용자가 복잡한 설정 파일을 직접 쓰지 않고 "팀장, 팀원, 고쳐도 되는 폴더" 3가지만 골라 팀을 바로 만들 수 있게 돕는 도우미입니다. 프로젝트 최상위 폴더들을 살펴 숨김 폴더나 빌드 산출물 폴더(`node_modules`, `dist`, `out-test` 등)를 제외한 선택 후보 목록을 만들어 줍니다. 사용자가 고른 팀장 엔진과 팀원, 허용 폴더들을 검증해 바로 작동하는 `workers.config.json` 설정 객체를 생성합니다.

**3) 주요 기능 목록:**
- **프로젝트 폴더 목록 추출:** 최대 40개의 일반 최상위 하위 폴더를 찾아 Setup 화면에 전달합니다(`topLevelFolders`).
- **초기 설정 생성 및 검증:** 프로젝트 바깥 폴더 지정을 막고(`cleanFolder`), 선택된 팀장(Copilot/Claude Code)·활성 워커·허용 경로를 기본 템플릿에 채워 반환합니다(`buildSetupConfig`).

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/templates.ts`, `src/shared/types.ts` (및 Node 기본 모듈)
- **이 파일을 사용하는 파일:** `src/webview/DashboardProvider.ts`

---

### 33. `src/shared/templates.ts`

**1) 파일 이름:** `src/shared/templates.ts`

**2) 이 파일이 하는 일:**
AI 팀장과 AI 워커들에게 보내는 모든 작업 지시서, 안내 문구, 기본 팀 설정, 오케스트레이터 규칙 원문을 한곳에 모아 둔 문구 저장소입니다. CLI 워커에게 보낼 프롬프트와 권한·형식 보정 프롬프트, Antigravity 같은 채팅창 워커에게 보낼 마크다운 작업 지시서 양식을 생성합니다. 또한 실패 유형별 쉬운 한국어 설명(`describeFailure`), 시도 이력 요약(`attemptChain`), 기본 워커 4종(`claude-code`, `antigravity-chat`, `antigravity`, `gemini-cli`) 구성, 그리고 현재 v7 오케스트레이터 지침서(`ORCHESTRATOR_BODY`)를 제공합니다.

**3) 주요 기능 목록:**
- **워커 작업 지시서 생성:** 작업 내용, 프로젝트 목적, 먼저 읽을 파일, 수정 허용 범위, 이전 실패 내역, 워커 규칙, 결과 보고 JSON 규칙을 조합합니다(`buildWorkerPrompt`, `buildChatBrief`, `buildRepairPrompt`).
- **한국어 상태·실패 표현:** 12가지 실패 원인 이름과 해결 안내 문구, 짧은 날짜 표기(`shortTime`), 시도 흐름 문자열을 제공합니다.
- **기본 설정 및 팀장 규칙 제공:** 기본 워커 설정(`buildDefaultWorkersConfig`, Claude Code 읽기 전용 허용 목록 포함)과 오케스트레이터 에이전트 마크다운 파일(`buildOrchestratorAgentMd`)을 만듭니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/audience.ts`, `src/shared/projectInfo.ts`, `src/shared/types.ts`
- **이 파일을 사용하는 파일:** `src/extension.ts`, `src/orchestratorSettings.ts`, `src/chat/autoContinue.ts`, `src/chat/chatRunner.ts`, `src/chat/claudeLead.ts`, `src/mcp/cliRunner.ts`, `src/mcp/dispatcher.ts`, `src/mcp/server.ts`, `src/shared/insights.ts`, `src/shared/stateStore.ts`, `src/shared/teamSetup.ts`, `src/webview/DashboardProvider.ts`, `src/webview/officeModel.ts`

---

### 34. `src/shared/types.ts`

**1) 파일 이름:** `src/shared/types.ts`

**2) 이 파일이 하는 일:**
프로젝트 전체에서 주고받는 모든 데이터의 "공통 설계도(타입과 검증 규칙)"를 정의하는 파일입니다. 워커 설정, 검증 훅 설정, 작업(Task), 시도 이력, 결과, 파일 잠금, 할 일 항목과 단계, 워커 규칙, 자동 이어가기 상태의 정확한 모양을 정합니다. 특히 설정 파일과 워커 결과 파일은 `zod` 스키마로 정의해 잘못된 값이 들어오면 구체적인 한국어 오류 메시지를 내도록 검사합니다. 또한 채팅창 워커에 보낼 현재 시도 번호를 계산하는 작은 공통 함수(`attemptNumber`)도 포함합니다.

**3) 주요 기능 목록:**
- **설정 파일 스키마(`WorkersConfigSchema`):** 워커 ID 규칙, CLI/대기열 설정, 검증 훅, 중복 ID 검증을 포함한 설정 구조를 정의합니다.
- **실행 상태 인터페이스(`TeamState`):** 작업, 12종 실패 유형(`FailureKind`), 채팅 정보, 자동 검사 결과, 할 일 목록·단계, 한도 휴식·사용량, 제어 상태를 정의합니다.
- **결과 파일 스키마(`ResultFileSchema`):** 채팅창 워커가 저장하는 JSON 결과 파일의 형식과 시도 번호 계산 함수(`attemptNumber`)를 제공합니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** 내부 다른 소스 파일 없음 (`zod` 검증 라이브러리만 사용)
- **이 파일을 사용하는 파일:** `src/chat/antigravityAdapter.ts`, `src/chat/autoContinue.ts`, `src/chat/chatRunner.ts`, `src/chat/claudeLead.ts`, `src/chat/transcriptWatcher.ts`, `src/mcp/cliRunner.ts`, `src/mcp/dispatcher.ts`, `src/mcp/hookRunner.ts`, `src/mcp/server.ts`, `src/shared/backlog.ts`, `src/shared/hooks.ts`, `src/shared/insights.ts`, `src/shared/projectInfo.ts`, `src/shared/rules.ts`, `src/shared/stateStore.ts`, `src/shared/teamSetup.ts`, `src/shared/templates.ts`, `src/shared/wakePlan.ts`, `src/shared/workerModels.ts`, `src/webview/DashboardProvider.ts`, `src/webview/officeModel.ts`

---

### 35. `src/shared/wakePlan.ts`

**1) 파일 이름:** `src/shared/wakePlan.ts`

**2) 이 파일이 하는 일:**
"자동 이어가기"가 지금 팀장을 깨워야 할지, 아니면 더 기다리거나 아예 멈춰야 할지 판단하는 순수 두뇌 모듈입니다. 켜짐 여부, 전부 멈춤 여부, 팀장이 쉬고 있는지(`orchestratorIdle`), 최소 간격과 시간당 최대 횟수를 차례로 검사합니다. 깨워야 할 때는 우선순위에 따라 ① 미검토 작업 결과 확인 → ② 진행 중인 목표의 다음 단계 → ③ 승인된 다음 목표 시작 → ④ 할 일 없을 때 상세 검토 후 제안 순으로 메시지를 만듭니다. 상태 변화 없이 3번 연속 깨워도 진전이 없으면 무한 반복과 비용 낭비를 막기 위해 자동 이어가기를 스스로 중단합니다.

**3) 주요 기능 목록:**
- **깨우기 판단(`planWake`):** 모든 대기 조건과 우선순위 트리거(`findTrigger`)를 확인해 `'wake'`, `'wait'`, `'stop'` 중 하나를 결정합니다.
- **무진전 감지(`stateFingerprint`):** 작업과 할 일 목록의 핵심 상태만 지문(해시)으로 비교해 3회 연속(`NO_PROGRESS_LIMIT = 3`) 변화가 없으면 중단을 결정합니다.
- **통계 및 초기화(`recordWake`, `resetForEnable`):** 오늘 깨운 횟수와 시간당 횟수를 기록하고, 기능을 다시 켤 때 이전 중단 사유와 오래된 미검토 결과를 건너뛰도록 기준 시각을 설정합니다.

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/backlog.ts`, `src/shared/copilotChat.ts`, `src/shared/stateStore.ts`, `src/shared/types.ts` (및 Node `crypto` 모듈)
- **이 파일을 사용하는 파일:** `src/chat/autoContinue.ts`, `src/extension.ts`, `src/webview/DashboardProvider.ts`

---

### 36. `src/shared/workerModels.ts`

**1) 파일 이름:** `src/shared/workerModels.ts`

**2) 이 파일이 하는 일:**
각 CLI 워커가 어떤 모델과 추론 강도 옵션을 쓸 수 있고, 명령줄에 어떤 인자 형식으로 전달해야 하는지 정리하는 파일입니다. 실행 프로그램 이름(`claude`, `agy`, `gemini`, 기타)을 보고 종류를 판별해 지원하는 추론 강도 목록과 기본 모델 후보 목록(`haiku`/`sonnet`/`opus`, Gemini 2.5 모델, 저장된 Antigravity 모델)을 돌려줍니다. 사용자가 대시보드에서 워커 모델을 "자동"으로 두면 팀장이 이 선택지 안에서만 고르도록 제한해 엉뚱한 모델 이름이 실행되지 않게 막습니다. 구버전 설정 파일에 모델·추론 인자 틀이 빠져 있어도 기본 플래그(`--model`, `--effort`, `-m`)를 자동으로 보완해 줍니다.

**3) 주요 기능 목록:**
- **워커 종류 및 추론 강도 판별:** 실행 명령 이름으로 워커 종류를 나누고(`workerKind`) 지원하는 추론 강도 목록(`effortLevels`)을 반환합니다.
- **인자 템플릿 결정:** `cliConfig`에 적힌 인자 또는 CLI별 표준 플래그(`modelArgsFor`, `effortArgsFor`)를 제공합니다.
- **모델 선택지 제공 및 일치 확인:** 사용자가 고정하지 않은 워커에 한해 선택 가능한 모델 목록(`modelChoices`, `savedAgyModels`)을 주고 대소문자 구분 없이 일치하는 이름을 찾습니다(`matchChoice`).

**4) 다른 어떤 파일과 연결되는지:**
- **이 파일이 불러다 쓰는 파일:** `src/shared/agyModels.ts`, `src/shared/types.ts` (및 Node `path` 모듈)
- **이 파일을 사용하는 파일:** `src/extension.ts`, `src/mcp/dispatcher.ts`, `src/mcp/server.ts`, `src/webview/DashboardProvider.ts`

---

## 전체 파일 요약 표

| 번호 | 파일 이름 | 구역 | 핵심 역할 (한 줄 요약) |
|---:|---|---|---|
| 1 | `src/extension.ts` | 루트 | 확장프로그램 시작·종료, 구성 요소 조립, 명령·파일 감시·MCP 연결 총괄 |
| 2 | `src/orchestratorSettings.ts` | 루트 | Copilot 팀장 규칙 파일과 모델·권한·추론 강도 설정 관리 |
| 3 | `src/chat/antigravityAdapter.ts` | `chat` | Antigravity 채팅창에 작업 자동/반자동 전송 및 중지·모델 선택기 열기 |
| 4 | `src/chat/autoContinue.ts` | `chat` | 10초마다 팀장이 쉬는지 확인해 다음 일로 자동 깨우기 |
| 5 | `src/chat/chatRunner.ts` | `chat` | 채팅창/대기열 워커에 작업을 하나씩 보내고 시간 초과 시 재할당 |
| 6 | `src/chat/claudeLead.ts` | `chat` | Claude Code를 읽기 전용 백그라운드 팀장으로 실행하고 대화 관리 |
| 7 | `src/chat/transcriptWatcher.ts` | `chat` | Antigravity 대화 로그를 실시간으로 읽어 활동·경로 위반·모델 불일치 감시 |
| 8 | `src/mcp/cliRunner.ts` | `mcp` | CLI 워커 프로그램 탐색·실행·출력 파싱·한도 감지·Git 변경 검증 |
| 9 | `src/mcp/dispatcher.ts` | `mcp` | 작업 배정, 파일 충돌 순서 제어, 실패 복구 사다리, 검증 훅 실행 |
| 10 | `src/mcp/hookRunner.ts` | `mcp` | 작업 완료 후 검증 훅 명령(예: `npm test`) 1회 실행 및 결과 수집 |
| 11 | `src/mcp/server.ts` | `mcp` | AI 팀장에게 13개 Agent Teams 도구를 제공하는 MCP 서버 |
| 12 | `src/webview/DashboardProvider.ts` | `webview` | VS Code 대시보드 웹뷰와 백엔드 상태·사용자 동작을 연결하는 중계자 |
| 13 | `src/webview/dashboardAssets.ts` | `webview` | 대시보드 [홈]/[설정] 화면을 그리는 HTML용 CSS와 브라우저 JavaScript |
| 14 | `src/webview/officeModel.ts` | `webview` | 팀 상태를 팀 사무실 캐릭터·상태·진행률 카드로 변환하는 순수 모델 |
| 15 | `src/webview/pixelOffice.ts` | `webview` | 16×16 도트 캐릭터와 팀 사무실 풍경을 캔버스에 그리는 그래픽 엔진 |
| 16 | `src/shared/agyModels.ts` | `shared` | Antigravity 모델 목록 조회(재시도·캐시·과거 기록 대체) 및 모델 비교 |
| 17 | `src/shared/antigravityTranscript.ts` | `shared` | Antigravity 내부 대화 JSONL 파일 탐색·증분 읽기·단계 요약 |
| 18 | `src/shared/audience.ts` | `shared` | 비개발자/개발자 설명 눈높이 규칙 및 쉬운 풀이 프롬프트 생성 |
| 19 | `src/shared/backlog.ts` | `shared` | 사용자 목표·AI 제안·단계 분할·완료 검증 게이트 상태 규칙 엔진 |
| 20 | `src/shared/changeRequests.ts` | `shared` | Agent Teams 자체 수정용 개선 요청서(`CR-xxx.md`) 생성·목록·완료 이동 |
| 21 | `src/shared/checkpoints.ts` | `shared` | 브랜치를 건드리지 않는 Git 저장점 생성·미리보기·복구(휴지통 이동) |
| 22 | `src/shared/copilotChat.ts` | `shared` | VS Code Copilot 채팅 로그를 증분으로 읽어 일하는 중/대기 중 판별 |
| 23 | `src/shared/copilotModels.ts` | `shared` | Copilot 사용자 지정 모델 설정(`chatLanguageModels.json`) 백업·편집 및 에이전트 머리말 관리 |
| 24 | `src/shared/hooks.ts` | `shared` | 작업 조건에 맞는 검증 훅 선별 및 승인된 훅 제안 변환 |
| 25 | `src/shared/insights.ts` | `shared` | 최근 작업에서 워커별 반복 실패·경로 위반·훅 실패 패턴 탐지 |
| 26 | `src/shared/pathGuard.ts` | `shared` | Claude Code 권한 인자로 수정 허용 경로 강제 및 명령 허용 수준 판별 |
| 27 | `src/shared/paths.ts` | `shared` | OS별 경로 정규화, 글롭 패턴 매칭, 위반·겹침·대체 적합도 계산 |
| 28 | `src/shared/processKill.ts` | `shared` | 시작 시각 검증 후 고아 워커 프로세스 트리를 안전하게 강제 종료 |
| 29 | `src/shared/projectInfo.ts` | `shared` | 프로젝트 목적 정규화 및 AI 지침서·프롬프트 자동 반영 |
| 30 | `src/shared/rules.ts` | `shared` | 반복 문제 방지용 워커 규칙 저장 및 모든 AI 지침서 자동 동기화 |
| 31 | `src/shared/stateStore.ts` | `shared` | 잠금·원자적 쓰기로 설정·상태·작업·잠금·결과 파일 수거를 관리하는 핵심 저장소 |
| 32 | `src/shared/teamSetup.ts` | `shared` | 첫 실행 3단계 팀 설정 마법사용 폴더 탐색 및 초기 설정 생성 |
| 33 | `src/shared/templates.ts` | `shared` | 워커 지시서, 채팅 브리프, 실패 설명, 기본 워커 4종, 오케스트레이터 규칙 원문 |
| 34 | `src/shared/types.ts` | `shared` | 전체 설정·상태·작업·할 일·규칙의 TypeScript 타입 및 Zod 검증 스키마 |
| 35 | `src/shared/wakePlan.ts` | `shared` | 자동 이어가기의 깨우기/대기/중단 판단 및 무진전 감지 순수 로직 |
| 36 | `src/shared/workerModels.ts` | `shared` | 워커별 지원 모델·추론 강도·CLI 플래그 규칙 정리 |

---

## 처음 보는 사람을 위한 읽는 순서

코드를 처음 열어 보신다면 모든 파일을 위에서부터 순서대로 읽기보다 아래 4단계 순서로 읽는 것을 추천합니다.

1. **1단계 — 전체 데이터와 말투부터 이해하기 (기초)**
   - [`src/shared/types.ts`](../src/shared/types.ts): "작업", "할 일", "워커"가 어떤 정보로 이루어져 있는지 큰 그림을 잡습니다.
   - [`src/shared/templates.ts`](../src/shared/templates.ts): AI 팀장과 워커에게 실제로 어떤 말로 일을 시키는지 읽으면 프로그램의 동작 철학이 바로 보입니다.
   - [`src/shared/stateStore.ts`](../src/shared/stateStore.ts): `.agent-team/` 폴더의 파일들이 어떻게 안전하게 읽히고 저장되는지 확인합니다.
2. **2단계 — 확장프로그램이 조립되는 모습 보기 (뼈대)**
   - [`src/extension.ts`](../src/extension.ts): VS Code가 켜질 때 모든 부품이 어떻게 한자리에 모이는지 큰 연결도를 파악합니다.
   - [`src/mcp/server.ts`](../src/mcp/server.ts): 팀장 AI가 실제로 호출하는 13개 도구의 이름과 흐름을 살펴봅니다.
3. **3단계 — 일이 실제로 처리되는 과정 따라가기 (핵심 엔진)**
   - [`src/shared/backlog.ts`](../src/shared/backlog.ts): 목표 → 단계 나누기 → 승인·검증 규칙이 어떻게 작동하는지 봅니다.
   - [`src/mcp/dispatcher.ts`](../src/mcp/dispatcher.ts) → [`src/mcp/cliRunner.ts`](../src/mcp/cliRunner.ts) → [`src/mcp/hookRunner.ts`](../src/mcp/hookRunner.ts): 작업이 배정되고, 프로그램이 실행되고, 실패 시 복구되고, 자동 검사가 돌아가는 흐름을 따라갑니다.
   - [`src/chat/chatRunner.ts`](../src/chat/chatRunner.ts) → [`src/chat/antigravityAdapter.ts`](../src/chat/antigravityAdapter.ts): Antigravity 채팅창 워커가 일을 받아 처리하는 흐름을 봅니다.
   - [`src/shared/wakePlan.ts`](../src/shared/wakePlan.ts) → [`src/chat/autoContinue.ts`](../src/chat/autoContinue.ts) → [`src/chat/claudeLead.ts`](../src/chat/claudeLead.ts): 자동 이어가기가 팀장을 깨우는 원리를 확인합니다.
4. **4단계 — 화면과 보조 기능 살펴보기 (화면 및 안전장치)**
   - [`src/webview/DashboardProvider.ts`](../src/webview/DashboardProvider.ts)와 [`src/webview/dashboardAssets.ts`](../src/webview/dashboardAssets.ts): 대시보드 버튼 하나를 눌렀을 때 실제 기능으로 이어지는 경로를 확인합니다.
   - [`src/webview/officeModel.ts`](../src/webview/officeModel.ts)와 [`src/webview/pixelOffice.ts`](../src/webview/pixelOffice.ts): 팀 사무실 캐릭터가 움직이는 원리를 구경합니다.
   - 마지막으로 필요할 때 [`src/shared/checkpoints.ts`](../src/shared/checkpoints.ts)(저장점), [`src/shared/rules.ts`](../src/shared/rules.ts)(워커 규칙), [`src/shared/pathGuard.ts`](../src/shared/pathGuard.ts)(경로 보호) 같은 안전장치 파일을 찾아보시면 됩니다.
