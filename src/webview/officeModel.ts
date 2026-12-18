import type { Task, TeamState, WorkerConfig, WorkersConfig } from '../shared/types';
import { hasOpenWork, isFinalStatus } from '../shared/stateStore';
import { currentPhase, inProgressItems, phaseProgress } from '../shared/backlog';
import { FAILURE_LABELS, shortTime } from '../shared/templates';
import { modelsMatch } from '../shared/agyModels';
import type { CopilotChatSignal } from '../shared/copilotChat';
import { normalizeCharacterId, normalizeThemeId, type OfficeCharacterId, type OfficeThemeId } from './officeCatalog';

/**
 * View model of the pixel office ("팀 사무실"): one character per enabled worker plus the orchestrator.
 * Pure (no vscode import) so it can be unit-tested.
 */

export type AgentKind = 'orchestrator' | 'claude' | 'antigravity' | 'gemini' | 'other';
export type AgentState = 'idle' | 'assigned' | 'working' | 'chat' | 'retry' | 'quota' | 'failed' | 'done' | 'paused';
export type ResumeKind = 'task' | 'checks' | 'item' | 'quota' | 'paused' | 'auto';

export interface OfficeAgent {
  id: string;
  name: string;
  kind: AgentKind;
  color: string;
  character: OfficeCharacterId;
  state: AgentState;
  /** State in words (status card). */
  label: string;
  /** Short speech-bubble text. */
  bubble: string;
  taskId?: string;
  taskTitle?: string;
  activity?: string;
  startedAt?: string;
  /** Real progress 0..1 from the worker's to-do list (undefined = the worker does not report progress). */
  progress?: number;
  /** Progress in words ("할 일 3/5 완료", "Antigravity 12단계째"). */
  progressLabel?: string;
  model?: string;
  resume?: { kind: ResumeKind; id: string; label: string };
  logFile?: string;
  queued?: number;
}

export interface OfficeView {
  theme: OfficeThemeId;
  agents: OfficeAgent[];
  /** Cards on the task board (tasks not started yet). */
  boardCards: number;
  goal?: { id: string; title: string; done: number; total: number; phase?: string };
}

const COLORS: Record<Exclude<AgentKind, 'other'>, string> = {
  orchestrator: '#2fa36b',
  claude: '#e07b39',
  antigravity: '#3b82f6',
  gemini: '#9b5de5',
};
const OTHER_COLORS = ['#d9467a', '#14a3a3', '#c9a227', '#6d7a8c', '#8bc34a', '#ef6c57'];

/** What the team lead is doing, by the Agent Teams tool it is calling. */
export const TOOL_LABELS: Record<string, string> = {
  list_workers: '팀 상황 파악 중',
  get_team_board: '팀 상황 파악 중',
  get_backlog: '할 일 확인 중',
  dispatch_task: '작업 나누는 중',
  wait_for_task: '결과 기다리는 중',
  update_backlog_item: '결과 검토 중',
  plan_phases: '단계 계획 중',
  propose_items: '제안 정리 중',
  manage_worker_rules: '규칙 정리 중',
  manage_file_lock: '파일 정리 중',
};

const RECENT_DONE_MS = 15_000;
const RECENT_FAILED_MS = 24 * 3600_000;

export function agentKind(worker: Pick<WorkerConfig, 'id' | 'name'> & { cliConfig?: { command?: string } }): AgentKind {
  const text = `${worker.id} ${worker.name} ${worker.cliConfig?.command ?? ''}`.toLowerCase();
  if (text.includes('claude')) return 'claude';
  if (text.includes('antigravity') || /\bagy\b/.test(text)) return 'antigravity';
  if (text.includes('gemini')) return 'gemini';
  return 'other';
}

function colorFor(kind: AgentKind, id: string): string {
  if (kind !== 'other') {
    return COLORS[kind];
  }
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return OTHER_COLORS[h % OTHER_COLORS.length];
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Real progress only: the worker's to-do list (Claude Code) or the chat's step count (Antigravity). No time-based guess. */
export function taskProgress(task: Task): { progress?: number; label?: string } {
  const p = task.progress;
  if (p && p.total > 0) {
    return { progress: Math.min(1, p.done / p.total), label: `할 일 ${p.done}/${p.total} 완료${p.current ? ` · 지금: ${clip(p.current, 40)}` : ''}` };
  }
  if (task.chat?.steps) {
    return { label: `Antigravity ${task.chat.steps}단계째 진행` };
  }
  return {};
}

/** "Stop all" is on. With nothing left to continue, the button only lifts the stop, so it says so. */
function pausedAgent(base: OfficeAgent, state: TeamState): OfficeAgent {
  return hasOpenWork(state)
    ? { ...base, state: 'paused', label: '전부 멈춤', bubble: '⏸', resume: { kind: 'paused', id: '', label: '전부 다시 시작' } }
    : { ...base, state: 'paused', label: '멈춤 (남은 작업 없음)', bubble: '⏸', resume: { kind: 'paused', id: '', label: '멈춤 풀기' } };
}

function superseded(tasks: Task[], task: Task): boolean {
  return tasks.some((t) => t.id !== task.id && (t.rerouteOf === task.id || t.followupOf === task.id));
}

function lastLog(task: Task): string | undefined {
  return task.result?.logFile ?? [...task.attempts].reverse().find((a) => a.logFile)?.logFile;
}

function workerAgent(worker: WorkerConfig, state: TeamState, now: number, maxAttempts: number, character: OfficeCharacterId): OfficeAgent {
  const kind = agentKind(worker);
  // Chat workers cannot be switched by the extension: their model setting is only the model the user wants.
  const wanted = worker.mode === 'queue' && worker.model ? worker.model : undefined;
  const base: OfficeAgent = { id: worker.id, name: worker.name, kind, color: colorFor(kind, worker.id), character, state: 'idle', label: '쉬는 중', bubble: 'z', model: wanted ? `${wanted} (원하는 모델)` : worker.model };
  const mine = state.tasks.filter((t) => t.workerId === worker.id);
  const queued = mine.filter((t) => t.status === 'PENDING' && (!t.waitingFor || t.waitingFor === 'host' || t.waitingFor === 'conflict')).length;
  if (queued) base.queued = queued;

  if (state.control.paused) {
    return pausedAgent(base, state);
  }

  const running = mine.filter((t) => t.status === 'IN_PROGRESS').sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))[0];
  if (running) {
    const last = running.attempts[running.attempts.length - 1];
    const counted = running.attempts.filter((a) => !a.uncounted && a.outcome !== 'RUNNING').length;
    const activity = running.activity?.length ? running.activity[running.activity.length - 1].text : undefined;
    const startedAt = last?.startedAt ?? running.startedAt;
    const progress = taskProgress(running);
    const common = {
      taskId: running.id,
      taskTitle: running.title,
      activity,
      startedAt,
      progress: progress.progress,
      progressLabel: progress.label,
      logFile: lastLog(running),
    };
    if (running.workerMode === 'queue') {
      const actual = running.chat?.model;
      const differs = !!actual && !modelsMatch(running.chat?.wantedModel ?? wanted, actual);
      const model = actual ? `${actual} (실제 사용${differs ? ' — ⚠ 원하는 모델과 다름' : ''})` : base.model;
      return { ...base, ...common, model, state: 'chat', label: '채팅창에서 작업 중', bubble: activity ? clip(activity, 40) : '💬' };
    }
    if (counted > 0 && (last?.kind === 'retry' || last?.kind === 'repair' || last?.kind === 'reroute')) {
      return { ...base, ...common, state: 'retry', label: `다시 시도 ${counted + 1}/${maxAttempts}`, bubble: `다시 시도 ${counted + 1}/${maxAttempts}` };
    }
    return { ...base, ...common, state: 'working', label: '작업 중', bubble: activity ? clip(activity, 40) : '작업 중' };
  }

  const pause = state.workerPauses[worker.id];
  const waiting = mine.find((t) => t.status === 'PENDING' && t.waitingFor === 'quota');
  if (pause || waiting) {
    const until = pause?.until ?? waiting?.waitingUntil;
    return {
      ...base,
      state: 'quota',
      label: `사용 한도 휴식 · ${shortTime(until)} 재개`,
      bubble: `${shortTime(until)} 재개`,
      taskId: waiting?.id,
      taskTitle: waiting?.title,
      resume: { kind: 'quota', id: waiting?.id ?? worker.id, label: '지금 다시 시도' },
    };
  }

  const pending = mine.filter((t) => t.status === 'PENDING').sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  if (pending) {
    return { ...base, state: 'assigned', label: '작업 받는 중', bubble: '📄', taskId: pending.id, taskTitle: pending.title };
  }

  const latest = [...mine].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (latest && latest.status === 'FAILED' && latest.result?.failure !== 'CANCELLED' && !superseded(state.tasks, latest) && now - Date.parse(latest.updatedAt) < RECENT_FAILED_MS) {
    const why = latest.result?.failure ? FAILURE_LABELS[latest.result.failure] : '실패';
    return {
      ...base,
      state: 'failed',
      label: `실패: ${why}`,
      bubble: '!',
      taskId: latest.id,
      taskTitle: latest.title,
      activity: latest.result?.failureReason ? clip(latest.result.failureReason, 160) : undefined,
      resume: { kind: 'task', id: latest.id, label: '다시 시작' },
      logFile: lastLog(latest),
    };
  }
  if (latest && latest.status === 'DONE' && latest.checks?.status === 'failed' && !superseded(state.tasks, latest)) {
    const failed = latest.checks.results.filter((r) => !r.ok).map((r) => r.name);
    return {
      ...base,
      state: 'failed',
      label: `자동 검사 실패: ${failed.join(', ')}`,
      bubble: '!',
      taskId: latest.id,
      taskTitle: latest.title,
      resume: { kind: 'checks', id: latest.id, label: '검사 다시 실행' },
      logFile: lastLog(latest),
    };
  }
  if (latest && latest.status === 'DONE' && latest.completedAt && now - Date.parse(latest.completedAt) < RECENT_DONE_MS) {
    return { ...base, state: 'done', label: '완료!', bubble: '✓', taskId: latest.id, taskTitle: latest.title };
  }
  return base;
}

interface LeadView {
  name?: string;
  /** Live activity of the Claude Code lead (undefined for Copilot). */
  activity?: string;
}

function orchestratorAgent(
  state: TeamState,
  now: number,
  idleMs: number,
  model?: string,
  copilot?: CopilotChatSignal,
  lead: LeadView = {},
  character: OfficeCharacterId = 'default',
): OfficeAgent {
  const base: OfficeAgent = { id: 'orchestrator', name: lead.name ?? '팀장 (Copilot)', kind: 'orchestrator', color: COLORS.orchestrator, character, state: 'idle', label: '쉬는 중', bubble: 'z', model };
  if (state.control.paused) {
    return pausedAgent(base, state);
  }
  const calls = Object.values(state.orchestrator.calls).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const blocked = state.backlog.find((i) => i.status === 'blocked' && i.category === 'goal');
  const resume = blocked
    ? { kind: 'item' as const, id: blocked.id, label: `막힌 목표 ${blocked.id} 다시 시작` }
    : state.autoContinue.stoppedReason
      ? { kind: 'auto' as const, id: '', label: '자동 이어가기 다시 켜기' }
      : undefined;
  if (copilot?.state === 'needs_input') {
    return {
      ...base,
      state: 'working',
      label: '채팅창에서 사용자 확인(승인)을 기다리는 중',
      bubble: '확인 필요',
      activity: 'Copilot 채팅창에서 [허용]/[계속] 같은 버튼을 눌러야 이어서 진행합니다.',
      startedAt: copilot.since,
      resume,
    };
  }
  if (calls.length) {
    const label = TOOL_LABELS[calls[0].tool] ?? '일하는 중';
    return { ...base, state: 'working', label, bubble: label, startedAt: calls[0].startedAt, resume };
  }
  if (copilot?.state === 'working') {
    if (lead.name && lead.name !== '팀장 (Copilot)') {
      const label = lead.activity ?? '생각 중';
      return { ...base, state: 'working', label, bubble: label.length > 14 ? '생각 중…' : label, activity: lead.activity, startedAt: copilot.since, resume };
    }
    return { ...base, state: 'working', label: '일하는 중 (채팅 기록으로 확인)', bubble: '생각 중…', startedAt: copilot.since, resume };
  }
  const last = Date.parse(state.orchestrator.lastCallAt ?? '') || 0;
  if (copilot?.state !== 'idle' && now - last < idleMs) {
    return { ...base, state: 'working', label: '검토 중', bubble: '생각 중…', resume };
  }
  if (blocked) {
    return { ...base, state: 'failed', label: `막힌 목표: ${blocked.id} ${clip(blocked.title, 40)}`, bubble: '!', resume };
  }
  if (state.autoContinue.stoppedReason) {
    return { ...base, state: 'failed', label: '자동 이어가기 멈춤', bubble: '!', activity: state.autoContinue.stoppedReason, resume };
  }
  return base;
}

export function buildOfficeView(
  state: TeamState,
  config: WorkersConfig | undefined,
  options: {
    now?: number;
    idleSeconds?: number;
    orchestratorModel?: string;
    copilot?: CopilotChatSignal;
    leadName?: string;
    leadActivity?: string;
    theme?: string;
    characters?: Record<string, string>;
  } = {},
): OfficeView {
  const now = options.now ?? Date.now();
  const characters = options.characters ?? {};
  const agents: OfficeAgent[] = [
    orchestratorAgent(
      state,
      now,
      (options.idleSeconds ?? 120) * 1000,
      options.orchestratorModel,
      options.copilot,
      { name: options.leadName, activity: options.leadActivity },
      normalizeCharacterId(characters.orchestrator),
    ),
  ];
  for (const worker of config?.workers ?? []) {
    if (worker.enabled) {
      agents.push(workerAgent(worker, state, now, worker.maxAttempts ?? 3, normalizeCharacterId(characters[worker.id])));
    }
  }
  const active = inProgressItems(state)[0];
  const phase = active ? currentPhase(active) : undefined;
  const progress = active ? phaseProgress(active) : undefined;
  return {
    theme: normalizeThemeId(options.theme),
    agents,
    boardCards: state.tasks.filter((t) => !isFinalStatus(t.status) && t.status === 'PENDING').length,
    goal: active ? { id: active.id, title: active.title, done: progress!.done, total: progress!.total, phase: phase ? `${phase.id} ${phase.title}` : undefined } : undefined,
  };
}
