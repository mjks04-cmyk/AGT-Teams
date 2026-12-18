# Antigravity 채팅(`antigravity-chat`) 결과 보고 방식

Antigravity 채팅창 워커(`antigravity-chat`)가 작업을 마친 뒤 Agent Teams에 결과를 보고하는 두 가지 방법을 정리한 공식 문서입니다.

---

## 1. 개요

`antigravity-chat` 워커는 작업 지시서(`.agent-team/inbox/<작업ID>.md`)의 **결과 보고 방법**에 따라 아래 두 가지 중 하나로 결과를 보고합니다.

- **방법 2 — 결과 파일 방식 (공식 지원 · 기본 권장):** 워크스페이스의 `.agent-team/results/<작업ID>.json` 파일에 결과를 저장하는 방식입니다. Antigravity IDE에 MCP 서버를 따로 연결하지 않아도 동작하므로, **공식 지원 방식**으로 권장합니다.
- **방법 1 — MCP 도구 방식 (선택):** Antigravity IDE에 Agent Teams MCP 서버가 연결되어 있을 때 `submit_task_result` 도구를 직접 호출하는 방식입니다.

> [!NOTE]
> 2026-12-17 점검 시 이 PC의 Antigravity IDE MCP 설정 파일(`%USERPROFILE%\.gemini\config\mcp_config.json`)은 비어 있어(0바이트) Agent Teams MCP 서버가 등록되어 있지 않았습니다. 따라서 별도 설정이 없다면 `antigravity-chat`은 `submit_task_result` 도구를 사용할 수 없으며, **방법 2(결과 파일 방식)**로 결과를 보고합니다.

---

## 2. 방법 2: 결과 파일 규격 (공식 지원)

### 저장 경로

```text
.agent-team/results/<작업ID>.json
```

예: `.agent-team/results/T-20261217-cb4ecc.json`

### 필드 설명

| 필드 | 필수 여부 | 타입 | 설명 |
|---|---|---|---|
| `task_id` | 선택 | `string` | 작업 ID. 생략하면 파일명(`<작업ID>.json`)에서 자동으로 읽습니다. |
| `status` | **필수** | `"DONE"` \| `"FAILED"` | 작업 결과 상태. `"DONE"` 또는 `"FAILED"`를 권장합니다(대소문자 무관, `success`·`완료`·`실패` 같은 표현도 인식). |
| `summary` | **필수** | `string` | 수행한 작업 요약. |
| `changed_files` | 선택 | `string[]` | 수정하거나 새로 만든 파일 경로 목록(문자열 배열). |
| `notes` | 선택 | `string` | 가정한 내용, 남은 문제, 후속 제안 등 참고 사항. |

### 예시 JSON

```json
{
  "task_id": "T-20261217-cb4ecc",
  "status": "DONE",
  "summary": "antigravity-chat 결과 보고 방식 공식 문서(docs/antigravity-chat-results.md) 작성",
  "changed_files": [
    "docs/antigravity-chat-results.md"
  ],
  "notes": "README.md 링크 추가 여부는 오케스트레이터 판단에 맡김"
}
```

### 작성 시 참고사항

- 파일 내용을 ```` ```json ... ``` ```` 코드펜스로 감싸서 저장해도 확장이 자동으로 벗겨내고 파싱합니다.
- JSON 객체나 배열 끝의 쉼표(trailing comma)가 포함되어 있어도 허용됩니다.

---

## 3. 처리 동작

Agent Teams 확장은 `.agent-team/results/` 폴더의 결과 파일을 주기적으로 읽어 다음과 같이 처리합니다.

1. **정상 처리:** 유효한 결과 파일을 읽으면 해당 작업을 완료(`DONE`) 또는 실패(`FAILED`)로 반영하고, 처리한 파일은 `.agent-team/results/processed/` 폴더로 옮깁니다.
   - 예: `.agent-team/results/T-20261216-47756a.json` → 처리 후 `.agent-team/results/processed/T-20261216-47756a.json`으로 이동됨.
2. **오류 파일 처리:** JSON 형식이 잘못되었거나, 필수 항목(`status`, `summary`)이 누락되었거나, `status` 값을 이해할 수 없거나, 존재하지 않는 작업 ID인 경우 파일 이름이 `<원래이름>.invalid.json`으로 바뀝니다.
   - 방금 쓰기 시작한 파일이 불완전할 수 있으므로, 확장은 잠깐 기다렸다가 최종 판정합니다.
3. **이미 끝난 작업:** 이미 완료 또는 종료된 작업에 대한 결과 파일이 들어오면 중복 반영하지 않고 무시합니다.

---

## 4. 방법 1: MCP 연결 (선택)

Antigravity IDE에서 `submit_task_result` MCP 도구를 직접 사용하고 싶다면 아래 순서로 연결할 수 있습니다. **연결하지 않아도 방법 2(결과 파일 방식)만으로 모든 결과 보고가 정상 동작하므로 필수 설정은 아닙니다.**

1. VS Code의 Agent Teams 대시보드에서 **[MCP 자동 연결]** → **[MCP 설정(JSON) 복사]** 를 누릅니다.
2. 복사한 JSON을 Antigravity IDE의 MCP 설정 파일에 붙여넣고 저장합니다.
   - 설정 파일 경로: `%USERPROFILE%\.gemini\config\mcp_config.json`
   - Agent Teams MCP 서버 파일 경로: `%USERPROFILE%\.agent-teams\bin\server.js`
3. Antigravity IDE를 다시 시작합니다.

---

## 5. 문제 해결

결과 파일을 저장했는데 대시보드에 반영되지 않을 때는 아래 항목을 순서대로 확인하세요.

1. **파일 위치와 이름 확인**
   - 워크스페이스 루트 기준 `.agent-team/results/<작업ID>.json` 경로에 저장되었는지 확인합니다.
   - 파일명의 `<작업ID>`가 작업 지시서의 작업 ID와 정확히 일치하는지 확인합니다.
2. **`status` 값 확인**
   - `"DONE"` 또는 `"FAILED"`를 쓰세요. 대소문자는 상관없고 `success`·`ok`·`완료`·`error`·`실패` 등도 인식하지만, 그 밖의 값(예: `"partial"`)이면 `.invalid.json`으로 바뀝니다.
3. **`.invalid.json` 생성 여부 확인**
   - `.agent-team/results/` 폴더에 `<작업ID>.invalid.json` 파일이 생겼다면 JSON 문법 오류, 필수 필드(`status`, `summary`) 누락, 또는 잘못된 작업 ID 때문입니다.
4. **대시보드 로그 확인**
   - Agent Teams 대시보드의 로그에서 결과 파일 인식·파싱 오류 메시지를 확인합니다.
