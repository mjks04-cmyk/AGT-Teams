import * as crypto from 'crypto';
import type { AutoContinueState, BacklogItem, LeadEngine, Task, TeamState } from './types';
import { approvedQueue, currentPhase, inProgressItems, openProposalCount, phaseProgress } from './backlog';
import { isFinalStatus } from './stateStore';
import type { CopilotChatSignal } from './copilotChat';

/**
 * Auto-continue ("자동 이어가기") decisions, kept free of VS Code so they can be unit-tested.
 * The extension asks planWake() every few seconds; when it says "wake", it opens the Copilot chat in
 * the Orchestrator mode with the composed message.
 */

export interface WakeSettings {
  enabled: boolean;
  minIntervalSeconds: number;
  idleSeconds: number;
  /** 0 = unlimited. */
  maxWakesPerHour: number;
  newChatPerPhase: boolean;
}

export const DEFAULT_WAKE_SETTINGS: WakeSettings = {
  enabled: false,
  minIntervalSeconds: 60,
  idleSeconds: 120,
  maxWakesPerHour: 0,
  newChatPerPhase: true,
};

/** Wakes in a row with no change in the team state before auto-continue stops itself. */
export const NO_PROGRESS_LIMIT = 3;
const STALE_CALL_MS = 15 * 60_000;
const HOUR_MS = 3600_000;

export type WakeReason = 'results' | 'phase' | 'next_goal' | 'review';

export interface WakePlan {
  kind: 'wake';
  reason: WakeReason;
  /** Short Korean label for the dashboard / log. */
  label: string;
  message: string;
  newChat: boolean;
  phaseKey: string;
  fingerprint: string;
}

export type WakeDecision = WakePlan | { kind: 'stop'; reason: string; fingerprint: string } | { kind: 'wait'; why: string };

function clip(text: string | undefined, max: number): string {
  if (!text) {
    return '';
  }
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** Team state that matters for "did anything happen since the last wake" (excludes heartbeat/runtime noise). */
export function stateFingerprint(state: TeamState): string {
  const data = {
    t: state.tasks.map((t) => [t.id, t.status, t.checks?.status ?? '', t.deliveredAt ?? '', t.attempts.length]),
    b: state.backlog.map((i) => [i.id, i.status, i.phases.map((p) => `${p.id}:${p.status}:${p.taskIds.length}`).join(','), i.taskIds.length]),
  };
  return crypto.createHash('sha1').update(JSON.stringify(data)).digest('hex').slice(0, 16);
}

/**
 * Copilot is considered idle when its chat log does not show a running request (when readable), no Agent Teams
 * tool call is running, and nothing happened for idleMs (counted from the last tool call, wake, or the moment
 * the chat log says the last request finished).
 */
export function orchestratorIdle(state: TeamState, idleMs: number, now = Date.now(), copilot?: CopilotChatSignal): boolean {
  if (copilot?.state === 'working' || copilot?.state === 'needs_input') {
    return false;
  }
  const active = Object.values(state.orchestrator.calls).filter((c) => now - Date.parse(c.startedAt) < STALE_CALL_MS);
  if (active.length) {
    return false;
  }
  const finished = copilot?.state === 'idle' ? Date.parse(copilot.since ?? '') || 0 : 0;
  const last = Math.max(Date.parse(state.orchestrator.lastCallAt ?? '') || 0, Date.parse(state.autoContinue.lastWakeAt ?? '') || 0, finished);
  return now - last >= idleMs;
}

export function undeliveredResults(state: TeamState): Task[] {
  const since = Date.parse(state.autoContinue.enabledAt ?? '') || 0;
  return state.tasks.filter(
    (t) =>
      isFinalStatus(t.status) &&
      !t.deliveredAt &&
      (!t.checks || (t.checks.status !== 'pending' && t.checks.status !== 'running')) &&
      Date.parse(t.completedAt ?? t.updatedAt) >= since,
  );
}

function goalLines(item: BacklogItem): string[] {
  const progress = phaseProgress(item);
  const lines = [`목표: ${item.id} "${clip(item.title, 120)}"${progress.total ? ` (${progress.done}/${progress.total} 단계 완료)` : ''}`];
  const phase = currentPhase(item);
  if (phase) {
    lines.push(`현재 단계: ${phase.id} "${clip(phase.title, 100)}" — 완료 기준: ${clip(phase.doneWhen, 200)}`);
  }
  const done = item.phases.filter((p) => p.status === 'done');
  if (done.length) {
    lines.push('이전 단계 요약:');
    for (const p of done.slice(-4)) {
      lines.push(`- ${p.id} ${clip(p.title, 60)}: ${clip(p.summary, 220) || '(요약 없음)'}`);
    }
  }
  return lines;
}

const HEADER = '[Agent Teams 자동 이어가기] 사용자가 자리를 비운 사이 Agent Teams가 보낸 메시지입니다. 질문하지 말고 오케스트레이터 규칙대로 이어서 진행하세요.';

interface Trigger {
  reason: WakeReason;
  label: string;
  phaseKey: string;
  body: string[];
}

function findTrigger(state: TeamState): Trigger | undefined {
  const active = inProgressItems(state)[0];
  const undelivered = undeliveredResults(state);
  if (undelivered.length) {
    const ids = undelivered.slice(0, 8).map((t) => t.id);
    const item = active ?? state.backlog.find((i) => i.id === undelivered[0].backlogItemId);
    const phase = item ? currentPhase(item) : undefined;
    return {
      reason: 'results',
      label: `결과 검토 (${ids.join(', ')})`,
      phaseKey: item ? `${item.id}:${phase?.id ?? '-'}` : 'results',
      body: [
        `이유: 아직 검토하지 않은 작업 결과가 있습니다: ${ids.join(', ')}${undelivered.length > ids.length ? ` 외 ${undelivered.length - ids.length}개` : ''}. wait_for_task로 하나씩 받아 검토하세요.`,
        ...(item ? goalLines(item) : []),
      ],
    };
  }
  const busy = state.tasks.some((t) => !isFinalStatus(t.status) && (!t.waitingFor || t.waitingFor === 'host' || t.waitingFor === 'conflict'));
  if (busy) {
    return undefined; // workers are still on it; their results will wake us
  }
  if (active) {
    const phase = currentPhase(active);
    if (!active.phases.length) {
      return {
        reason: 'phase',
        label: `${active.id} 이어서 진행`,
        phaseKey: `${active.id}:-`,
        body: [`이유: 진행 중인 목표를 이어서 하세요. 크면 plan_phases로 단계를 나누세요.`, ...goalLines(active)],
      };
    }
    if (phase) {
      return {
        reason: 'phase',
        label: `${active.id} ${phase.id} 진행`,
        phaseKey: `${active.id}:${phase.id}`,
        body: [`이유: 다음 단계를 진행할 차례입니다. dispatch_task에 item_id="${active.id}", phase_id="${phase.id}"를 넣어 맡기세요.`, ...goalLines(active)],
      };
    }
    return {
      reason: 'phase',
      label: `${active.id} 마무리`,
      phaseKey: `${active.id}:finish`,
      body: [`이유: 모든 단계가 끝났습니다. 결과를 확인하고 update_backlog_item(item_id="${active.id}", status="done", note="결과 요약")으로 마치세요.`, ...goalLines(active)],
    };
  }
  const next = approvedQueue(state)[0];
  if (next) {
    return {
      reason: 'next_goal',
      label: `${next.id} 시작`,
      phaseKey: `${next.id}:start`,
      body: [
        `이유: 사용자가 승인한 다음 목표를 시작하세요. 크면 plan_phases로 단계를 나누고(승인 불필요), 작으면 바로 dispatch_task(item_id="${next.id}")로 맡기세요.`,
        `목표: ${next.id} "${clip(next.title, 120)}"`,
        `설명: ${clip(next.detail, 600)}`,
      ],
    };
  }
  if (state.tasks.some((t) => t.waitingFor === 'quota')) {
    return undefined; // only usage-limit waits left; they resume by themselves
  }
  if (openProposalCount(state) === 0) {
    return {
      reason: 'review',
      label: '상세 검토 후 제안',
      phaseKey: 'review',
      body: [
        '이유: 승인된 할 일이 없습니다. 코드를 고치지 말고 프로젝트를 상세히 검토(버그 위험, 테스트 공백, 보안, 성능, 문서, 사용성, 자동화·훅 기회)한 뒤 propose_items로 근거 있는 제안 3~7개를 올리고 짧게 보고한 다음 멈추세요. 프로젝트 목적(get_backlog의 project_purpose)이 있으면 그 목적에 도움이 되는 것만 제안하세요. Agent Teams 자체(확장프로그램 코드·팀 설정·권한)를 고쳐야 하는 일은 제안하지 말고 write_change_request로 개선 요청서를 남기세요.',
      ],
    };
  }
  return undefined;
}

/**
 * engine 'claude-code': the signal comes from the background Claude Code lead (working while its process runs),
 * so only the wording changes.
 */
export function planWake(state: TeamState, settings: WakeSettings, now = Date.now(), copilot?: CopilotChatSignal, engine: LeadEngine = 'copilot'): WakeDecision {
  const claude = engine === 'claude-code';
  const auto = state.autoContinue;
  if (!settings.enabled) {
    return { kind: 'wait', why: '꺼짐' };
  }
  if (state.control.paused) {
    return { kind: 'wait', why: '전부 멈춤 상태' };
  }
  if (auto.stoppedReason) {
    return { kind: 'wait', why: auto.stoppedReason };
  }
  if (copilot?.state === 'needs_input') {
    return { kind: 'wait', why: '팀장(Copilot)이 사용자 확인(승인)을 기다리는 중 — 채팅창을 확인하세요' };
  }
  if (copilot?.state === 'working') {
    return { kind: 'wait', why: claude ? '팀장(Claude Code)이 일하는 중' : '팀장이 일하는 중 (채팅 기록으로 확인)' };
  }
  if (!orchestratorIdle(state, settings.idleSeconds * 1000, now, copilot)) {
    return { kind: 'wait', why: '팀장이 일하는 중' };
  }
  const lastWake = Date.parse(auto.lastWakeAt ?? '') || 0;
  if (now - lastWake < settings.minIntervalSeconds * 1000) {
    return { kind: 'wait', why: '최소 간격 대기' };
  }
  if (settings.maxWakesPerHour > 0 && auto.wakeTimes.filter((t) => now - Date.parse(t) < HOUR_MS).length >= settings.maxWakesPerHour) {
    return { kind: 'wait', why: `시간당 최대 ${settings.maxWakesPerHour}회 도달` };
  }
  const trigger = findTrigger(state);
  if (!trigger) {
    return { kind: 'wait', why: '할 일 없음' };
  }
  const fingerprint = stateFingerprint(state);
  if (auto.lastFingerprint === fingerprint && auto.noProgressCount + 1 >= NO_PROGRESS_LIMIT) {
    return {
      kind: 'stop',
      fingerprint,
      reason: claude
        ? `팀장을 ${NO_PROGRESS_LIMIT}번 깨웠지만 진행이 없어 자동 이어가기를 멈췄습니다. [홈 → 💬 팀장과 대화]에 오류(로그인, 사용 한도 등)가 있는지 확인한 뒤 다시 켜 주세요.`
        : `팀장을 ${NO_PROGRESS_LIMIT}번 깨웠지만 진행이 없어 자동 이어가기를 멈췄습니다. Copilot 채팅창에 오류(모델 연결, 요청 한도 등)가 있는지 확인한 뒤 다시 켜 주세요.`,
    };
  }
  const newChat = settings.newChatPerPhase && trigger.reason !== 'results' && trigger.phaseKey !== auto.lastPhaseKey;
  return {
    kind: 'wake',
    reason: trigger.reason,
    label: trigger.label,
    phaseKey: trigger.phaseKey,
    newChat,
    fingerprint,
    message: [HEADER, ...trigger.body, '먼저 get_backlog와 get_team_board로 현재 상태를 확인하세요.'].join('\n'),
  };
}

/** Records a wake (call inside the state lock so two windows never send the same wake). */
export function recordWake(auto: AutoContinueState, plan: WakePlan, now = Date.now()): void {
  const at = new Date(now).toISOString();
  const day = at.slice(0, 10);
  auto.noProgressCount = auto.lastFingerprint === plan.fingerprint ? auto.noProgressCount + 1 : 0;
  auto.lastFingerprint = plan.fingerprint;
  auto.lastWakeAt = at;
  auto.lastWakeReason = plan.label;
  auto.lastPhaseKey = plan.phaseKey;
  auto.wakeTimes = [...auto.wakeTimes.filter((t) => now - Date.parse(t) < HOUR_MS), at];
  if (auto.day !== day) {
    auto.day = day;
    auto.wakesToday = 0;
  }
  auto.wakesToday++;
}

/** Turning auto-continue on: forget an earlier stop and ignore results that existed before. */
export function resetForEnable(auto: AutoContinueState, now = Date.now()): void {
  auto.enabledAt = new Date(now).toISOString();
  auto.stoppedReason = undefined;
  auto.noProgressCount = 0;
  auto.lastFingerprint = undefined;
}
