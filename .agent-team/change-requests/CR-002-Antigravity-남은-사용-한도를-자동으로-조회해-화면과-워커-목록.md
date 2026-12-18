---
id: CR-002
title: "Antigravity 남은 사용 한도를 자동으로 조회해 화면과 워커 목록에 보여 주기"
status: open
priority: high
created: 2026-12-18T00:00:23.184Z
related: ["CR-001"]
---

# CR-002 Antigravity 남은 사용 한도를 자동으로 조회해 화면과 워커 목록에 보여 주기

> 이 문서는 Agent Teams 팀(Copilot 팀장과 워커)이 직접 할 수 없는 **Agent Teams 자체의 수정**을 다른 AI 코딩 도구에 맡기기 위한 작업 요청서입니다. 이 문서만 읽고 작업할 수 있도록 썼습니다.

## 쉽게 말하면

지금은 Claude의 남은 한도만 보이고 Antigravity는 한도가 다 찬 뒤에야 알 수 있습니다. 고치면 Antigravity의 남은 비율과 초기화 시각을 정기적으로 조회해 대시보드에 보여 주고, 거의 다 쓰면 자동으로 쉬게 하고 다른 워커에게 일을 넘깁니다. 조회는 토큰을 쓰지 않습니다.

## 배경과 문제

Usage info (`TeamState.workerUsage`, `WorkerUsage` in src/shared/types.ts L400-407) is only populated from Claude Code stream-json `rate_limit_event` (src/mcp/cliRunner.ts L1247-1260, dispatcher.ts L844-852). Antigravity workers (`antigravity-chat` queue/chatAdapter=antigravity, `antigravity` cli command `agy`) have no usage info; quota is only detected after failure. Verified on 2026-12-18: `& "$env:USERPROFILE\.gemini\bin\agy.exe" usage --json` returns exit 0, consumes 0 tokens, and gives structured data: `command.data.groups[].{name, description("Models within this group: ..."), buckets[].{id, window:"weekly"|"5h", remaining_fraction:number, reset_time?:ISO}}`. Example: Gemini Models weekly 0.8577 reset 2026-12-23T01:37:53Z, 5h 0.9705 reset 2026-12-18T04:22:20Z; "Claude and GPT models" (Claude Opus 5.5, Claude Sonnet 5.5) 1.0/1.0 with no reset_time.

## 근거

- src/shared/types.ts L400-407 WorkerUsage {status, resetsAt?, utilization?, limitType?, at}
- src/mcp/dispatcher.ts L844-852 onRateLimit -> store.setWorkerUsage (Claude only)
- src/shared/stateStore.ts L1068 setWorkerUsage
- src/mcp/server.ts L380-397 list_workers exposes usage_percent/usage_resets_at
- src/webview/DashboardProvider.ts L217 and dashboardAssets.ts L335, L1575 render usage
- src/shared/agyModels.ts: existing agy.exe path resolution, RETRYABLE regex (L31) for corporate TLS errors, model cache pattern — reuse for usage
- Verified output of `agy.exe usage --json` on 2026-12-18 (see problem)

## 바꿀 내용

1. New module src/shared/agyUsage.ts: `fetchAgyUsage()` runs `<agy path> usage --json` (reuse agy path resolution from agyModels.ts), timeout 20s, retry up to 2 times on RETRYABLE errors, parse `command.data.groups`. Export pure `parseAgyUsage(json)` -> `{ groups: { name, models: string[], buckets: { window, remaining: number, resetAt?: string }[] }[] }` (models parsed from description "Models within this group: a, b"). Fallback: parse tab-separated `response` text if `command.data` absent.
2. Map worker -> group: by the worker's current/default model name matched against group.models (case-insensitive, use modelsMatch from agyModels.ts); if unknown, use the "Gemini Models" group. Effective usage = bucket with minimum remaining; store via setWorkerUsage with `utilization = 1 - remaining`, `resetsAt = that bucket.reset_time`, `limitType = window`, `status = remaining<=0 ? 'rejected' : remaining<0.1 ? 'allowed_warning' : 'allowed'`. Extend WorkerUsage with optional `source: 'claude-stream'|'agy-usage'` and `groups?` (all buckets, for display).
3. Polling (extension host, e.g. in dispatcher or a small service started from extension.ts): for each enabled worker whose cli command is agy or queue chatAdapter is 'antigravity': poll before dispatching to it (if cached value older than 2 min), after task completion, and every 10 min while VS Code is open. Cache in state; failures keep last value and mark stale (`at` unchanged) — never block dispatch.
4. Auto pause: if effective remaining < 5% (configurable `usagePauseThreshold`, default 0.05), set workerPauses[worker] until resetsAt (or +1h if none) with reason "사용 한도 거의 소진 (N% 남음)" so existing pickFallback/quotaFallback reroutes work.
5. list_workers (server.ts L380-397): add `usage_remaining_percent`, `usage_resets_at`, `usage_window`, `usage_checked_at`, `usage_source` for all workers (Claude: remaining = 100 - usage_percent).
6. Dashboard: show per-worker "남은 한도 N% (5시간) · HH:mm 초기화" for Antigravity too, plus tooltip of all buckets; a manual "한도 새로고침" button.
7. Tests: parseAgyUsage with the sample JSON above (both data and text fallback), group mapping, threshold pause.

## 고칠 파일

- `src/shared/agyUsage.ts`
- `src/shared/agyModels.ts`
- `src/shared/types.ts`
- `src/shared/stateStore.ts`
- `src/mcp/dispatcher.ts`
- `src/mcp/server.ts`
- `src/extension.ts`
- `src/webview/DashboardProvider.ts`
- `src/webview/dashboardAssets.ts`
- `test/quota.test.ts`

## 완료 기준

- [ ] parseAgyUsage parses the verified sample JSON into groups/buckets with remaining fractions and reset times
- [ ] Antigravity workers get workerUsage populated (source agy-usage) without running any model turn
- [ ] Usage is refreshed before dispatch (if stale), after completion and every 10 minutes; failures never block dispatch
- [ ] Remaining below threshold pauses the worker until reset and reroutes via existing fallback logic
- [ ] list_workers and dashboard show remaining %, window and reset time for both Claude and Antigravity

## 확인 방법

- npm run build
- npm test (new parseAgyUsage / mapping / threshold tests)
- Manual: open dashboard, confirm Antigravity shows e.g. '남은 한도 97% (5시간) · 13:22 초기화' matching `agy.exe usage`
- Manual: set threshold to 0.99 temporarily and confirm worker goes into 한도 휴식 and tasks reroute

## 위험·주의

agy `usage` output format is undocumented and may change — parser must be defensive and fall back to 'unknown'. Corporate TLS errors may cause intermittent failures (keep last value). Quota of antigravity-chat (chat UI) and agy CLI is the same account, so both workers share one usage value.

## 작업하는 AI에게

- 이 저장소가 VS Code 확장프로그램 **Agent Teams**(`vscode-agent-teams`)의 소스입니다. 코드는 `src/`, 테스트는 `test/`에 있습니다.
- 테스트: `npm test` · 형식 검사: `npm run typecheck` · 설치 파일 만들기: `npm run package`
- `.agent-team/` 폴더(팀의 상태·설정)는 이 문서가 요청하지 않는 한 고치지 마세요.
- 끝나면 바뀐 파일, 테스트 결과, 남은 문제를 짧게 정리해 주세요.
- 출처: Agent Teams 팀장이 2026-12-18에 작성 (관련: CR-001)
