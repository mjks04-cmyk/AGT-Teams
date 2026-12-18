# AI 에이전트 지침

이 프로젝트에서 일하는 AI 에이전트를 위한 지침입니다.

## 지침서 동기화 정책

- 이 프로젝트의 AI 지침서는 `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md` 4개이며, **내용이 100% 같아야 합니다.**
- 하나를 고치면 나머지 3개에도 똑같이 반영하세요.
- `.cursorrules`는 Cursor를 쓰지 않으므로 만들지 않습니다. Cursor를 도입하면 같은 내용으로 추가하세요.
- 아래 `agent-teams:worker-rules` 영역은 Agent Teams가 4개 파일 모두에 자동으로 기록하니 직접 고치지 마세요.

## 실행 환경

- Windows, PowerShell. 파이썬은 `py` 명령으로 실행합니다(`python`은 Microsoft Store 바로가기).
- 확장 빌드: `npm run build`, 테스트 결과물은 `out-test/`.

<!-- agent-teams:worker-rules:start -->
## Agent Teams 워커 규칙 (자동 관리)

> 이 영역은 Agent Teams가 자동으로 관리합니다. 직접 고치면 다음 갱신 때 덮어쓰여요. 대시보드의 [팀 설정 → 워커 규칙]에서 수정·삭제하세요.
> 워커 AI가 같은 문제를 반복할 때 오케스트레이터가 추가한 규칙이며, 해당 워커의 모든 작업 지시서에도 자동으로 들어갑니다.

### 모든 워커

- 이 PC에서 파이썬은 `py` 명령으로 실행하세요(예: `py -m py_compile 파일.py`, `py 스크립트.py`). `python`은 Microsoft Store 바로가기라 "Python was not found"로 실패합니다. — _이유: 2026-12-17 확인: 이 PC의 python은 스토어 바로가기, 실제 Python 3.14.7은 py로만 실행됨_

<!-- agent-teams:worker-rules:end -->
