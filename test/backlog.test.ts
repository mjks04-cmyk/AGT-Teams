import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import type { BacklogItem, Task, TeamState } from '../src/shared/types';
import {
  addUserGoal,
  approveAll,
  approveItem,
  BacklogError,
  bulkApprovable,
  checkLink,
  linkTask,
  MAX_OPEN_PROPOSALS,
  PhaseBlockedError,
  planPhases,
  proposeItems,
  reopenItem,
  setItemPlain,
  updateItemByAi,
  updatePhase,
  type ProposalInput,
} from '../src/shared/backlog';
import { findRecurringIssues } from '../src/shared/insights';
import { NO_PROGRESS_LIMIT, planWake, recordWake, resetForEnable, stateFingerprint, type WakeSettings } from '../src/shared/wakePlan';
import { buildOfficeView } from '../src/webview/officeModel';
import { audienceGuide, audienceOf, workerSummaryRule } from '../src/shared/audience';
import { buildChatBrief, buildWorkerPrompt } from '../src/shared/templates';

const NOW = Date.parse('2026-12-16T03:00:00Z');
const iso = (offsetMs = 0) => new Date(NOW + offsetMs).toISOString();

function emptyState(): TeamState {
  return {
    version: 1,
    tasks: [],
    locks: [],
    updatedAt: iso(),
    backlog: [],
    workerPauses: {},
    workerUsage: {},
    orchestrator: { calls: {} },
    control: { paused: false },
    autoContinue: { wakesToday: 0, wakeTimes: [], noProgressCount: 0 },
  };
}

function task(id: string, status: Task['status'], extra: Partial<Task> = {}): Task {
  return { id, title: id, instruction: 'x', contextFiles: [], workerId: 'w', originalWorkerId: 'w', workerMode: 'cli', allowedPaths: [], status, createdAt: iso(-60_000), updatedAt: iso(-1000), attempts: [], ...extra };
}

function proposal(title: string, extra: Partial<ProposalInput> = {}): ProposalInput {
  return { title, detail: `${title} 설명`, analysis: { evidence: ['src/a.ts'], benefit: '좋아짐', risk: '낮음', effort: 'small' }, ...extra };
}

const phases = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `단계 ${i + 1}`, goal: `목표 ${i + 1}`, done_when: `기준 ${i + 1}` }));

// ----- proposals -------------------------------------------------------------------------------

test('제안: 중복 제목 건너뜀, 한 번에 최대 7개, 승인 대기 최대 10개', () => {
  const s = emptyState();
  const r = proposeItems(s, [proposal('테스트 추가'), proposal('문서 정리'), proposal('테스트 추가')]);
  assert.equal(r.added.length, 2);
  assert.equal(r.skipped[0].title, '테스트 추가');
  assert.ok(r.added.every((i) => i.status === 'proposed' && i.source === 'ai'));
  assert.throws(() => proposeItems(s, Array.from({ length: 8 }, (_, i) => proposal(`p${i}`))), BacklogError);
  proposeItems(s, Array.from({ length: 7 }, (_, i) => proposal(`a${i}`)));
  const more = proposeItems(s, [proposal('b1'), proposal('b2')]);
  assert.equal(s.backlog.filter((i) => i.status === 'proposed').length, MAX_OPEN_PROPOSALS);
  assert.equal(more.added.length, 1);
  assert.equal(more.skipped.length, 1);
});

test('훅 제안: hook 정보 필수, agent-teams 훅은 command 필수, 승인하면 완료로', () => {
  const s = emptyState();
  const r = proposeItems(s, [
    proposal('훅1', { category: 'hook' }),
    proposal('훅2', { hook: { target: 'agent-teams', name: '테스트' } }),
    proposal('훅3', { hook: { target: 'agent-teams', name: '테스트', command: 'npm', args: ['test'] } }),
    proposal('훅4', { hook: { target: 'claude', name: '포맷', event: 'PostToolUse', snippet: '{}' } }),
  ]);
  assert.deepEqual(r.added.map((i) => i.title), ['훅3', '훅4']);
  assert.equal(r.added[0].category, 'hook');
  assert.equal(approveItem(s, r.added[0].id).status, 'done');
});

test('AI는 승인·거절할 수 없고, 승인 안 된 항목은 진행 불가', () => {
  const s = emptyState();
  const [p] = proposeItems(s, [proposal('미승인')]).added;
  assert.throws(() => updateItemByAi(s, p.id, { status: 'in_progress' }), /승인하지 않았습니다/);
  assert.throws(() => planPhases(s, p.id, phases(3)), /단계를 만들 수 없습니다/);
  assert.throws(() => checkLink(s, p.id, undefined, false), BacklogError);
  approveItem(s, p.id);
  assert.equal(s.backlog[0].status, 'approved');
});

// ----- phases --------------------------------------------------------------------------------------

test('단계 나누기: 승인 항목만, 2~12개, 완료 단계는 유지', () => {
  const s = emptyState();
  const goal = addUserGoal(s, { title: '큰 목표' });
  assert.equal(goal.status, 'approved');
  assert.throws(() => planPhases(s, goal.id, phases(1)), /최소 2개/);
  assert.throws(() => planPhases(s, goal.id, phases(13)), /최대 12개/);
  planPhases(s, goal.id, phases(3));
  assert.equal(goal.status, 'in_progress');
  assert.deepEqual(goal.phases.map((p) => p.id), ['P1', 'P2', 'P3']);
  // finish P1, then re-plan the rest
  s.tasks.push(task('T-1', 'DONE', { checks: { status: 'passed', results: [] } }));
  linkTask(s, 'T-1', goal.id, 'P1', false);
  updatePhase(s, goal.id, 'P1', { status: 'done', summary: '첫 단계 끝' });
  planPhases(s, goal.id, phases(2));
  assert.deepEqual(goal.phases.map((p) => `${p.id}:${p.status}`), ['P1:done', 'P4:pending', 'P5:pending']);
  assert.equal(goal.phases[0].summary, '첫 단계 끝');
});

test('단계 게이트: 작업이 없거나, 진행 중이거나, 실패·검사 실패면 완료 불가', () => {
  const s = emptyState();
  const goal = addUserGoal(s, { title: '게이트' });
  planPhases(s, goal.id, phases(2));
  assert.throws(() => updatePhase(s, goal.id, 'P1', { status: 'done' }), /연결된 작업이 없습니다/);
  assert.throws(() => checkLink(s, goal.id, 'P2', false), /앞 단계를 먼저/);
  assert.throws(() => checkLink(s, goal.id, undefined, false), /phase_id를 지정/);
  s.tasks.push(task('T-1', 'IN_PROGRESS'));
  const link = linkTask(s, 'T-1', goal.id, 'P1', false);
  assert.equal(link.phaseStarted, true);
  assert.throws(() => updatePhase(s, goal.id, 'P1', { status: 'done' }), /진행 중/);
  s.tasks[0].status = 'DONE';
  s.tasks[0].checks = { status: 'failed', results: [] };
  assert.throws(() => updatePhase(s, goal.id, 'P1', { status: 'done' }), /검증 실패/);
  // a clean follow-up supersedes the failed one
  s.tasks.push(task('T-2', 'DONE', { followupOf: 'T-1', checks: { status: 'passed', results: [] } }));
  linkTask(s, 'T-2', goal.id, 'P1', true);
  updatePhase(s, goal.id, 'P1', { status: 'done' });
  assert.equal(goal.phases[0].status, 'done');
  assert.throws(() => updateItemByAi(s, goal.id, { status: 'done' }), /끝나지 않은 단계/);
});

test('같은 단계 수정 2번 후 세 번째 수정은 막힘(PhaseBlockedError) → 사용자가 다시 시작하면 초기화', () => {
  const s = emptyState();
  const goal = addUserGoal(s, { title: '수정 반복' });
  planPhases(s, goal.id, phases(2));
  s.tasks.push(task('T-1', 'FAILED'), task('T-2', 'FAILED'), task('T-3', 'FAILED'));
  linkTask(s, 'T-1', goal.id, 'P1', false);
  linkTask(s, 'T-2', goal.id, 'P1', true);
  linkTask(s, 'T-3', goal.id, 'P1', true);
  assert.equal(goal.phases[0].fixAttempts, 2);
  assert.throws(() => checkLink(s, goal.id, 'P1', true), PhaseBlockedError);
  assert.doesNotThrow(() => checkLink(s, goal.id, 'P1', false));
  goal.phases[0].status = 'blocked';
  goal.status = 'blocked';
  assert.throws(() => checkLink(s, goal.id, 'P1', false), /막힘/);
  reopenItem(s, goal.id);
  assert.equal(goal.status, 'in_progress');
  assert.equal(goal.phases[0].status, 'in_progress');
  assert.equal(goal.phases[0].fixAttempts ?? 0, 0);
});

// ----- insights ----------------------------------------------------------------------------------------

test('반복 문제: 같은 실패 2번이면 감지, 한도·취소는 제외', () => {
  const failed = (id: string, failure: 'TIMEOUT' | 'QUOTA_EXHAUSTED') =>
    task(id, 'FAILED', { workerId: 'claude', originalWorkerId: 'claude', attempts: [{ workerId: 'claude', kind: 'initial', startedAt: iso(), outcome: 'FAILED', failure }], result: { summary: '', changedFiles: [], failure } as Task['result'] });
  const issues = findRecurringIssues([failed('T-1', 'TIMEOUT'), failed('T-2', 'TIMEOUT'), failed('T-3', 'QUOTA_EXHAUSTED'), failed('T-4', 'QUOTA_EXHAUSTED')]);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].workerId, 'claude');
  assert.equal(issues[0].count, 2);
  assert.deepEqual(issues[0].taskIds.sort(), ['T-1', 'T-2']);
});

// ----- auto-continue -------------------------------------------------------------------------------------

const ON: WakeSettings = { enabled: true, minIntervalSeconds: 60, idleSeconds: 120, maxWakesPerHour: 0, newChatPerPhase: true };

test('자동 이어가기: 꺼짐·멈춤·팀장 일하는 중이면 깨우지 않음', () => {
  const s = emptyState();
  assert.equal(planWake(s, { ...ON, enabled: false }, NOW).kind, 'wait');
  s.control.paused = true;
  assert.equal(planWake(s, ON, NOW).kind, 'wait');
  s.control.paused = false;
  s.orchestrator.calls.x = { tool: 'wait_for_task', startedAt: iso(-5000), pid: 1 };
  const busy = planWake(s, ON, NOW);
  assert.equal(busy.kind === 'wait' && busy.why, '팀장이 일하는 중');
  delete s.orchestrator.calls.x;
  s.orchestrator.lastCallAt = iso(-30_000);
  assert.equal(planWake(s, ON, NOW).kind, 'wait');
  s.orchestrator.lastCallAt = iso(-200_000);
  assert.equal(planWake(s, ON, NOW).kind, 'wake');
});

test('자동 이어가기: 결과 검토 → 단계 → 다음 목표 → 상세 검토 순서', () => {
  const s = emptyState();
  // nothing approved, no proposals → review & propose
  let d = planWake(s, ON, NOW);
  assert.equal(d.kind === 'wake' && d.reason, 'review');
  proposeItems(s, [proposal('제안')]);
  assert.equal(planWake(s, ON, NOW).kind, 'wait', '승인 대기 제안이 있으면 깨우지 않음');
  const goal = addUserGoal(s, { title: '다음 목표' });
  d = planWake(s, ON, NOW);
  assert.ok(d.kind === 'wake' && d.reason === 'next_goal' && d.newChat && d.message.includes(goal.id));
  planPhases(s, goal.id, phases(2));
  d = planWake(s, ON, NOW);
  assert.ok(d.kind === 'wake' && d.reason === 'phase' && d.phaseKey === `${goal.id}:P1` && d.message.includes('phase_id="P1"'));
  // a running task → wait for it
  s.tasks.push(task('T-1', 'IN_PROGRESS', { backlogItemId: goal.id, phaseId: 'P1' }));
  assert.equal(planWake(s, ON, NOW).kind, 'wait');
  // finished but not reviewed → results (same chat)
  s.tasks[0].status = 'DONE';
  s.tasks[0].completedAt = iso(-1000);
  d = planWake(s, ON, NOW);
  assert.ok(d.kind === 'wake' && d.reason === 'results' && !d.newChat && d.message.includes('T-1'));
  s.tasks[0].deliveredAt = iso();
  assert.equal(planWake(s, ON, NOW).kind === 'wake' && (planWake(s, ON, NOW) as { reason: string }).reason, 'phase');
});

test('자동 이어가기: 켜기 전에 끝난 결과는 무시, 최소 간격·시간당 횟수 지킴', () => {
  const s = emptyState();
  s.tasks.push(task('T-old', 'DONE', { completedAt: iso(-3600_000) }));
  proposeItems(s, [proposal('대기 제안')]);
  resetForEnable(s.autoContinue, NOW - 60_000);
  assert.equal(planWake(s, ON, NOW).kind, 'wait');
  s.tasks.push(task('T-new', 'DONE', { completedAt: iso(-1000) }));
  const d = planWake(s, ON, NOW);
  assert.ok(d.kind === 'wake');
  recordWake(s.autoContinue, d, NOW - 30_000);
  assert.equal(planWake(s, ON, NOW).kind, 'wait', '최소 간격 안에서는 다시 깨우지 않음');
  s.autoContinue.lastWakeAt = iso(-3 * 60_000);
  s.autoContinue.wakeTimes = [iso(-10 * 60_000), iso(-3 * 60_000)];
  const limited = planWake(s, { ...ON, maxWakesPerHour: 2 }, NOW);
  assert.equal(limited.kind === 'wait' && limited.why, '시간당 최대 2회 도달');
});

test(`자동 이어가기: 깨워도 상태가 ${NO_PROGRESS_LIMIT}번 그대로면 스스로 멈춤`, () => {
  const s = emptyState();
  addUserGoal(s, { title: '진전 없음' });
  let t = NOW;
  for (let i = 0; i < NO_PROGRESS_LIMIT; i++) {
    const d = planWake(s, ON, t);
    assert.equal(d.kind, 'wake', `wake #${i + 1}`);
    if (d.kind === 'wake') recordWake(s.autoContinue, d, t);
    t += 10 * 60_000;
  }
  const stop = planWake(s, ON, t);
  assert.equal(stop.kind, 'stop');
  // any change in the team state resets the streak
  const fp = stateFingerprint(s);
  s.backlog[0].status = 'in_progress';
  assert.notEqual(stateFingerprint(s), fp);
  assert.equal(planWake(s, ON, t).kind, 'wake');
});

// ----- pixel office view model ----------------------------------------------------------------------------

test('팀 사무실: 워커 상태와 클릭 재개 대상', () => {
  const s = emptyState();
  const config = {
    version: 1,
    workers: [
      { id: 'claude-code', name: 'Claude', enabled: true, mode: 'cli', role: '', allowedPaths: [], fallbackWorkers: [], cliConfig: { command: 'claude', args: [] } },
      { id: 'agy', name: 'Antigravity', enabled: true, mode: 'cli', role: '', allowedPaths: [], fallbackWorkers: [], cliConfig: { command: 'agy', args: [] } },
      { id: 'gem', name: 'Gemini', enabled: true, mode: 'cli', role: '', allowedPaths: [], fallbackWorkers: [], cliConfig: { command: 'gemini', args: [] } },
      { id: 'off', name: 'Off', enabled: false, mode: 'cli', role: '', allowedPaths: [], fallbackWorkers: [], cliConfig: { command: 'x', args: [] } },
    ],
  } as never;
  s.tasks.push(
    task('T-1', 'IN_PROGRESS', { workerId: 'claude-code', startedAt: iso(-30_000), attempts: [{ workerId: 'claude-code', kind: 'initial', startedAt: iso(-30_000), outcome: 'RUNNING' }], activity: [{ at: iso(), text: '파일 수정 중: src/a.ts' }] }),
    task('T-0', 'DONE', { workerId: 'claude-code', completedAt: iso(-600_000), result: { summary: '', changedFiles: [], durationMs: 60_000 } as Task['result'] }),
    task('T-2', 'FAILED', { workerId: 'agy', result: { summary: '', changedFiles: [], failure: 'TIMEOUT', failureReason: '시간 초과' } as Task['result'] }),
  );
  s.workerPauses.gem = { until: iso(3600_000), since: iso(), reason: '한도' };
  const view = buildOfficeView(s, config, { now: NOW });
  assert.deepEqual(view.agents.map((a) => a.id), ['orchestrator', 'claude-code', 'agy', 'gem']);
  const [lead, claude, agy, gem] = view.agents;
  assert.equal(lead.state, 'idle');
  assert.equal(claude.kind, 'claude');
  assert.equal(claude.state, 'working');
  assert.equal(claude.bubble, '파일 수정 중: src/a.ts');
  assert.equal(claude.progress, undefined, '지난 작업 평균 시간으로 추정하지 않음 (할 일 목록이 있을 때만 실제 진행률)');
  assert.equal(agy.state, 'failed');
  assert.deepEqual(agy.resume, { kind: 'task', id: 'T-2', label: '다시 시작' });
  assert.equal(gem.state, 'quota');
  assert.equal(gem.resume?.kind, 'quota');
  // blocked goal → the orchestrator can be clicked to resume it
  const goal: BacklogItem = { ...addUserGoal(s, { title: '막힌 목표' }), status: 'blocked' };
  s.backlog[0] = goal;
  assert.equal(buildOfficeView(s, config, { now: NOW }).agents[0].resume?.kind, 'item');
  // stop all
  s.control.paused = true;
  assert.ok(buildOfficeView(s, config, { now: NOW }).agents.every((a) => a.state === 'paused' && a.resume?.kind === 'paused'));
});

// ----- 설명 눈높이 · 쉬운 설명 · 모두 승인 ------------------------------------------------------

test('쉬운 설명: 제안에 저장되고, 승인 전에도 고칠 수 있음', () => {
  const s = emptyState();
  const [item] = proposeItems(s, [proposal('검사 장치 추가', { plain: '  자동으로 확인하는 장치를 넣어요.  ' })]).added;
  assert.equal(item.plain, '자동으로 확인하는 장치를 넣어요.');
  setItemPlain(s, item.id, '다시 쓴 설명');
  assert.equal(item.plain, '다시 쓴 설명');
  assert.equal(item.status, 'proposed', '설명을 고쳐도 승인되지 않음');
  assert.throws(() => setItemPlain(s, item.id, '   '), BacklogError);
});

test('모두 승인: 목표와 보관용 훅만, 명령을 실행하는 검증 훅은 빼고 순서대로', () => {
  const s = emptyState();
  proposeItems(s, [
    proposal('첫째'),
    proposal('검증 훅', { category: 'hook', hook: { target: 'agent-teams', name: 'test', command: 'npm', args: ['test'] } }),
    proposal('보관 훅', { category: 'hook', hook: { target: 'claude', name: 'fmt', event: 'PostToolUse', snippet: '{}' } }),
    proposal('둘째'),
  ]);
  assert.deepEqual(bulkApprovable(s).map((i) => i.title), ['첫째', '보관 훅', '둘째']);
  const approved = approveAll(s);
  assert.deepEqual(approved.map((i) => i.title), ['첫째', '보관 훅', '둘째']);
  const byTitle = (title: string) => s.backlog.find((i) => i.title === title)!;
  assert.equal(byTitle('첫째').status, 'approved');
  assert.equal(byTitle('둘째').status, 'approved');
  assert.equal(byTitle('보관 훅').status, 'done', '보관 훅은 승인하면 권장 목록으로');
  assert.equal(byTitle('검증 훅').status, 'proposed', '검증 훅은 하나씩 확인');
  assert.ok(byTitle('첫째').order < byTitle('둘째').order, '제안 순서 유지');
  assert.deepEqual(approveAll(s), [], '다시 누르면 승인할 것이 없음');
});

test('설명 눈높이: 기본은 비개발자, 워커 요약 규칙은 비개발자일 때만', () => {
  assert.equal(audienceOf(undefined), 'beginner');
  assert.equal(audienceOf({ audience: 'developer' }), 'developer');
  assert.equal(audienceOf({ audience: 'xx' }), 'beginner');
  assert.match(audienceGuide('beginner'), /쉬운 우리말/);
  assert.match(audienceGuide('beginner'), /detail은 정확한 기술 용어/, '워커 지시는 기술 용어 유지');
  assert.equal(workerSummaryRule('developer'), undefined);
  const t1 = task('T-1', 'PENDING');
  const worker = { id: 'w', name: 'W', enabled: true, mode: 'cli', role: '', allowedPaths: [], fallbackWorkers: [] } as never;
  assert.match(buildWorkerPrompt(t1, worker, { audience: 'beginner' }), /summary는 비개발자 사용자가/);
  assert.doesNotMatch(buildWorkerPrompt(t1, worker, { audience: 'developer' }), /summary는 비개발자/);
  assert.doesNotMatch(buildWorkerPrompt(t1, worker), /summary는 비개발자/, '지정 안 하면 기존과 같음');
  assert.match(buildChatBrief(t1, worker, 'r.json', [], 'beginner'), /4\. summary는 비개발자/);
});
