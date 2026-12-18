# antigravity-chat-results.md 요약

원본: docs/antigravity-chat-results.md

## 한 줄 요약

Antigravity 채팅 워커(`antigravity-chat`)가 Agent Teams에 작업 결과를 보고하는 두 가지 방식(결과 파일 방식과 MCP 도구 방식)의 규격, 처리 동작, 설정 및 문제 해결 방법을 안내하는 문서입니다.

## 핵심 내용

- **두 가지 보고 방식**: 별도 MCP 연결 없이 `.agent-team/results/<작업ID>.json` 파일로 보고하는 **방법 2(결과 파일 방식)**를 공식 지원 및 기본 권장으로 안내하며, `submit_task_result`를 직접 호출하는 **방법 1(MCP 도구 방식)**은 선택 사항입니다.
- **이 PC의 기본 환경 참고**: 2026-12-17 점검 시 `%USERPROFILE%\.gemini\config\mcp_config.json`이 비어 있어(0바이트) 별도 설정 없이는 방법 2로 보고합니다.
- **결과 파일 JSON 규격**: `status`(`"DONE"` 또는 `"FAILED"`, 대소문자 무관 및 `success`·`완료` 등 인식)와 `summary`가 필수이며, `task_id`, `changed_files`, `notes`는 선택 필드이고 코드펜스나 끝 쉼표(trailing comma)도 파싱을 허용합니다.
- **확장의 파일 처리 동작**: 유효한 파일은 작업 상태 반영 후 `.agent-team/results/processed/`로 이동하고, 형식 오류·필수 항목 누락·미인식 `status`·없는 작업 ID는 `<원래이름>.invalid.json`으로 변경되며, 이미 종료된 작업의 결과는 무시합니다.
- **MCP 연결 방법(선택)**: Agent Teams 대시보드의 **[MCP 자동 연결] → [MCP 설정(JSON) 복사]** 후 `%USERPROFILE%\.gemini\config\mcp_config.json`에 저장하고 Antigravity IDE를 재시작하면 됩니다.
- **문제 해결 절차**: 결과가 대시보드에 반영되지 않을 때는 저장 위치·파일명의 작업 ID 일치 여부, `status` 값, `.invalid.json` 생성 여부, 대시보드 로그 순으로 점검합니다.
