import type {
  BacklogAnalysis,
  BacklogItem,
  BacklogPhase,
  BacklogPriority,
  BacklogStatus,
  HookProposal,
  PhaseStatus,
  Task,
  TeamState,
} from './types';

// Pure functions over TeamState for the backlog (goals, AI proposals, phases).
// They throw BacklogError with a plain-Korean message the orchestrator model can act on.

export const MAX_OPEN_PROPOSALS = 10;
export const MAX_PROPOSALS_PER_CALL = 7;
export const MIN_PHASES = 2;
export const MAX_PHASES = 12;
/** Follow-up fixes allowed per phase before it is marked blocked. */
export const MAX_PHASE_FIXES = 2;

export class BacklogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BacklogError';
  }
}

const OPEN_STATUSES: BacklogStatus[] = ['proposed', 'approved', 'in_progress', 'blocked'];

function now(): string {
  return new Date().toISOString();
}

function normTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function isOpen(item: BacklogItem): boolean {
  return OPEN_STATUSES.includes(item.status);
}

export function findItem(state: TeamState, itemId: string): BacklogItem {
  const item = state.backlog.find((i) => i.id === itemId);
  if (!item) {
    throw new BacklogError(`할 일 항목 '${itemId}'를 찾을 수 없습니다. get_backlog로 확인하세요.`);
  }
  return item;
}

function findPhase(item: BacklogItem, phaseId: string): BacklogPhase {
  const phase = item.phases.find((p) => p.id === phaseId);
  if (!phase) {
    throw new BacklogError(`항목 ${item.id}에 단계 '${phaseId}'가 없습니다. 단계 목록: ${item.phases.map((p) => p.id).join(', ') || '(없음)'}`);
  }
  return phase;
}

function nextItemId(state: TeamState): string {
  const max = state.backlog.reduce((m, i) => Math.max(m, Number(i.id.replace(/^B-/, '')) || 0), 0);
  return `B-${String(max + 1).padStart(3, '0')}`;
}

function nextOrder(state: TeamState): number {
  return state.backlog.reduce((m, i) => Math.max(m, i.order), 0) + 1;
}

function touch(item: BacklogItem): void {
  item.updatedAt = now();
}

function setStatus(item: BacklogItem, status: BacklogStatus): void {
  if (item.status === status) {
    return;
  }
  item.status = status;
  if (status === 'in_progress' && !item.startedAt) {
    item.startedAt = now();
  }
  if (status === 'done' || status === 'rejected') {
    item.completedAt = now();
  }
  touch(item);
}

// ----- adding ---------------------------------------------------------------------

export interface NewGoalInput {
  title: string;
  detail?: string;
  priority?: BacklogPriority;
}

/** A goal the user typed in: approved right away. */
export function addUserGoal(state: TeamState, input: NewGoalInput): BacklogItem {
  const title = input.title.trim();
  if (!title) {
    throw new BacklogError('목표 제목을 입력하세요.');
  }
  const item: BacklogItem = {
    id: nextItemId(state),
    title: title.slice(0, 200),
    detail: (input.detail ?? '').trim(),
    category: 'goal',
    status: 'approved',
    source: 'user',
    priority: input.priority ?? 'medium',
    order: nextOrder(state),
    phases: [],
    taskIds: [],
    createdAt: now(),
    updatedAt: now(),
  };
  state.backlog.push(item);
  return item;
}

export interface ProposalInput {
  title: string;
  detail: string;
  category?: 'goal' | 'hook';
  priority?: BacklogPriority;
  analysis: BacklogAnalysis;
  /** Plain-language explanation for users who do not code. */
  plain?: string;
  hook?: HookProposal;
}

export interface ProposeResult {
  added: BacklogItem[];
  skipped: { title: string; reason: string }[];
}

export function openProposalCount(state: TeamState): number {
  return state.backlog.filter((i) => i.status === 'proposed').length;
}

/** AI proposals: need the user's approval before anything runs. */
export function proposeItems(state: TeamState, items: ProposalInput[]): ProposeResult {
  if (items.length === 0) {
    throw new BacklogError('제안할 항목이 없습니다.');
  }
  if (items.length > MAX_PROPOSALS_PER_CALL) {
    throw new BacklogError(`한 번에 최대 ${MAX_PROPOSALS_PER_CALL}개까지 제안할 수 있습니다. 가장 가치 있는 것만 골라 주세요.`);
  }
  const result: ProposeResult = { added: [], skipped: [] };
  const openTitles = new Set(state.backlog.filter(isOpen).map((i) => normTitle(i.title)));
  for (const input of items) {
    const title = input.title.trim();
    if (!title) {
      result.skipped.push({ title: '(제목 없음)', reason: '제목이 비어 있습니다.' });
      continue;
    }
    if (openTitles.has(normTitle(title))) {
      result.skipped.push({ title, reason: '같은 제목의 항목이 이미 목록에 있습니다.' });
      continue;
    }
    if (openProposalCount(state) >= MAX_OPEN_PROPOSALS) {
      result.skipped.push({ title, reason: `승인을 기다리는 제안이 이미 ${MAX_OPEN_PROPOSALS}개입니다. 사용자가 먼저 검토해야 합니다.` });
      continue;
    }
    const category = input.category ?? (input.hook ? 'hook' : 'goal');
    if (category === 'hook') {
      const hook = input.hook;
      if (!hook || !hook.name) {
        result.skipped.push({ title, reason: '훅 제안에는 hook(target, name, command 등)이 필요합니다.' });
        continue;
      }
      if (hook.target === 'agent-teams' && !hook.command) {
        result.skipped.push({ title, reason: 'Agent Teams 검증 훅 제안에는 실행할 command가 필요합니다.' });
        continue;
      }
    }
    const item: BacklogItem = {
      id: nextItemId(state),
      title: title.slice(0, 200),
      detail: input.detail.trim(),
      category,
      status: 'proposed',
      source: 'ai',
      priority: input.priority ?? 'medium',
      order: nextOrder(state),
      analysis: {
        evidence: (input.analysis.evidence ?? []).slice(0, 10),
        benefit: input.analysis.benefit ?? '',
        risk: input.analysis.risk ?? '',
        effort: input.analysis.effort ?? 'medium',
      },
      ...(input.plain?.trim() ? { plain: input.plain.trim().slice(0, PLAIN_MAX) } : {}),
      hook: category === 'hook' ? input.hook : undefined,
      phases: [],
      taskIds: [],
      createdAt: now(),
      updatedAt: now(),
    };
    state.backlog.push(item);
    openTitles.add(normTitle(title));
    result.added.push(item);
  }
  return result;
}

// ----- user decisions (dashboard) -------------------------------------------------------

export function approveItem(state: TeamState, itemId: string): BacklogItem {
  const item = findItem(state, itemId);
  if (item.status !== 'proposed' && item.status !== 'rejected') {
    throw new BacklogError('이미 승인되었거나 진행 중인 항목입니다.');
  }
  setStatus(item, item.category === 'hook' ? 'done' : 'approved');
  item.order = nextOrder(state);
  return item;
}

/** Most characters kept of a plain-language explanation. */
export const PLAIN_MAX = 800;

/** Sets the plain-language explanation of any item (proposals too: explaining is not approving). */
export function setItemPlain(state: TeamState, itemId: string, plain: string): BacklogItem {
  const item = findItem(state, itemId);
  const text = plain.trim();
  if (!text) {
    throw new BacklogError('쉬운 설명이 비어 있습니다.');
  }
  item.plain = text.slice(0, PLAIN_MAX);
  touch(item);
  return item;
}

/**
 * Proposals [모두 승인] may approve: goals, and hook ideas that are only kept as notes (copilot/claude).
 * An Agent Teams check hook runs a command after every task, so the user approves those one by one.
 */
export function bulkApprovable(state: TeamState): BacklogItem[] {
  return sortedByOrder(state.backlog.filter((i) => i.status === 'proposed' && !(i.category === 'hook' && i.hook?.target === 'agent-teams')));
}

/** Approves every proposal bulkApprovable() lists, keeping their order. */
export function approveAll(state: TeamState): BacklogItem[] {
  return bulkApprovable(state).map((i) => approveItem(state, i.id));
}

export function rejectItem(state: TeamState, itemId: string, note?: string): BacklogItem {
  const item = findItem(state, itemId);
  setStatus(item, 'rejected');
  if (note) {
    item.note = note;
  }
  return item;
}

export function reopenItem(state: TeamState, itemId: string): BacklogItem {
  const item = findItem(state, itemId);
  for (const phase of item.phases) {
    if (phase.status === 'blocked') {
      phase.status = phase.taskIds.length ? 'in_progress' : 'pending';
      phase.fixAttempts = 0;
    }
  }
  setStatus(item, item.phases.some((p) => p.status !== 'pending') || item.taskIds.length ? 'in_progress' : 'approved');
  return item;
}

export function moveItem(state: TeamState, itemId: string, direction: 'up' | 'down'): void {
  const item = findItem(state, itemId);
  const peers = state.backlog.filter((i) => i.status === item.status).sort((a, b) => a.order - b.order);
  const index = peers.indexOf(item);
  const other = peers[direction === 'up' ? index - 1 : index + 1];
  if (!other) {
    return;
  }
  [item.order, other.order] = [other.order, item.order];
  touch(item);
  touch(other);
}

export function deleteItem(state: TeamState, itemId: string): boolean {
  const before = state.backlog.length;
  state.backlog = state.backlog.filter((i) => i.id !== itemId);
  return state.backlog.length !== before;
}

// ----- orchestrator updates -------------------------------------------------------------

export interface ItemUpdate {
  status?: 'in_progress' | 'done' | 'blocked';
  note?: string;
  taskIds?: string[];
}

/** Status changes the orchestrator may make. It can never approve or reject: that is the user's call. */
export function updateItemByAi(state: TeamState, itemId: string, update: ItemUpdate): BacklogItem {
  const item = findItem(state, itemId);
  if (item.status === 'proposed' || item.status === 'rejected') {
    throw new BacklogError(`항목 ${item.id}는 아직 사용자가 승인하지 않았습니다(${item.status}). 승인된 항목만 진행할 수 있습니다.`);
  }
  if (update.taskIds) {
    for (const id of update.taskIds) {
      if (!item.taskIds.includes(id)) {
        item.taskIds.push(id);
      }
    }
  }
  if (update.note) {
    item.note = update.note.slice(0, 4000);
  }
  if (update.status === 'done') {
    const unfinished = item.phases.filter((p) => p.status !== 'done');
    if (unfinished.length) {
      throw new BacklogError(`아직 끝나지 않은 단계가 있습니다: ${unfinished.map((p) => `${p.id}(${p.status})`).join(', ')}. 단계를 모두 끝낸 뒤 done으로 바꾸세요.`);
    }
    const failing = failingTasks(state, item.taskIds);
    if (failing.length) {
      throw new BacklogError(`검토가 끝나지 않았거나 실패한 작업이 있습니다: ${failing.join(', ')}`);
    }
  }
  if (update.status) {
    setStatus(item, update.status);
  } else {
    touch(item);
  }
  return item;
}

/** Tasks that would keep a phase/item from being marked done (not finished, failed, or failed checks). */
export function failingTasks(state: TeamState, taskIds: string[]): string[] {
  const out: string[] = [];
  for (const id of taskIds) {
    const task = state.tasks.find((t) => t.id === id);
    if (!task) {
      continue; // deleted from the board: do not block on it
    }
    if (task.status === 'PENDING' || task.status === 'IN_PROGRESS') {
      out.push(`${id}(진행 중)`);
    } else if (task.status === 'DONE' && (task.checks?.status === 'pending' || task.checks?.status === 'running')) {
      out.push(`${id}(검증 중)`);
    } else if (task.status === 'DONE' && task.checks?.status === 'failed') {
      if (!supersededBy(state, task)) {
        out.push(`${id}(검증 실패)`);
      }
    } else if (task.status === 'FAILED' && !supersededBy(state, task)) {
      out.push(`${id}(실패)`);
    }
  }
  return out;
}

/** A failed task counts as fixed when a later follow-up/reroute of it finished cleanly. */
function supersededBy(state: TeamState, task: Task): boolean {
  const children = state.tasks.filter((t) => t.followupOf === task.id || t.rerouteOf === task.id);
  return children.some((c) => (c.status === 'DONE' && c.checks?.status !== 'failed') || supersededBy(state, c));
}

// ----- phases ---------------------------------------------------------------------------

export interface PhaseInput {
  title: string;
  goal: string;
  done_when: string;
}

export function planPhases(state: TeamState, itemId: string, phases: PhaseInput[]): BacklogItem {
  const item = findItem(state, itemId);
  if (item.category !== 'goal') {
    throw new BacklogError('훅 제안 항목에는 단계를 만들 수 없습니다.');
  }
  if (item.status !== 'approved' && item.status !== 'in_progress') {
    throw new BacklogError(`항목 ${item.id}는 ${item.status} 상태라 단계를 만들 수 없습니다. 사용자가 승인한(approved) 또는 진행 중인 항목만 가능합니다.`);
  }
  const done = item.phases.filter((p) => p.status === 'done');
  const total = done.length + phases.length;
  if (phases.length === 0 || (done.length === 0 && phases.length < MIN_PHASES)) {
    throw new BacklogError(`단계는 최소 ${MIN_PHASES}개가 필요합니다. 작은 목표라면 단계를 만들지 말고 바로 진행하세요.`);
  }
  if (total > MAX_PHASES) {
    throw new BacklogError(`단계는 최대 ${MAX_PHASES}개까지 만들 수 있습니다(완료된 단계 포함). 단계를 합치세요.`);
  }
  const keptTasks = item.phases.filter((p) => p.status !== 'done').flatMap((p) => p.taskIds);
  let n = item.phases.reduce((m, p) => Math.max(m, Number(p.id.replace(/^P/, '')) || 0), 0);
  const fresh: BacklogPhase[] = phases.map((p) => ({
    id: `P${++n}`,
    title: p.title.trim().slice(0, 200) || `단계 ${n}`,
    goal: p.goal.trim(),
    doneWhen: p.done_when.trim(),
    status: 'pending',
    taskIds: [],
  }));
  // Tasks of a replaced in-progress phase move to the first new phase so the gate still sees them.
  if (fresh.length && keptTasks.length) {
    fresh[0].taskIds = [...keptTasks];
    fresh[0].status = 'in_progress';
    fresh[0].startedAt = now();
  }
  item.phases = [...done, ...fresh];
  if (item.status === 'approved') {
    setStatus(item, 'in_progress');
  } else {
    touch(item);
  }
  return item;
}

export function currentPhase(item: BacklogItem): BacklogPhase | undefined {
  return item.phases.find((p) => p.status === 'in_progress') ?? item.phases.find((p) => p.status === 'pending' || p.status === 'blocked');
}

export interface PhaseUpdate {
  status: PhaseStatus;
  summary?: string;
}

/** Phase status change by the orchestrator. "done" is gated: all its tasks must have finished cleanly. */
export function updatePhase(state: TeamState, itemId: string, phaseId: string, update: PhaseUpdate): { item: BacklogItem; phase: BacklogPhase; started: boolean } {
  const item = findItem(state, itemId);
  if (item.status === 'proposed' || item.status === 'rejected') {
    throw new BacklogError(`항목 ${item.id}는 아직 사용자가 승인하지 않았습니다.`);
  }
  const phase = findPhase(item, phaseId);
  if (phase.status === 'done' && update.status !== 'done') {
    throw new BacklogError(`단계 ${phase.id}는 이미 완료되어 바꿀 수 없습니다. 추가 작업이 필요하면 plan_phases로 새 단계를 추가하세요.`);
  }
  let started = false;
  if (update.status === 'in_progress') {
    started = startPhase(item, phase);
  } else if (update.status === 'done') {
    if (phase.taskIds.length === 0) {
      throw new BacklogError(`단계 ${phase.id}에 연결된 작업이 없습니다. dispatch_task에 item_id와 phase_id를 넣어 작업을 맡긴 뒤 완료하세요.`);
    }
    const failing = failingTasks(state, phase.taskIds);
    if (failing.length) {
      throw new BacklogError(
        `단계 ${phase.id}를 완료할 수 없습니다(자동 확인 실패): ${failing.join(', ')}. 실패한 작업은 followup_of로 고치게 하세요(이 단계는 최대 ${MAX_PHASE_FIXES}번까지 수정 가능).`,
      );
    }
    phase.status = 'done';
    phase.completedAt = now();
  } else if (update.status === 'blocked') {
    phase.status = 'blocked';
    setStatus(item, 'blocked');
  } else {
    phase.status = update.status;
  }
  if (update.summary) {
    phase.summary = update.summary.slice(0, 2000);
  }
  if (item.status === 'approved') {
    setStatus(item, 'in_progress');
  }
  touch(item);
  return { item, phase, started };
}

function startPhase(item: BacklogItem, phase: BacklogPhase): boolean {
  if (phase.status === 'in_progress') {
    return false;
  }
  const index = item.phases.indexOf(phase);
  const earlier = item.phases.slice(0, index).filter((p) => p.status !== 'done');
  if (earlier.length) {
    throw new BacklogError(`앞 단계를 먼저 끝내야 합니다: ${earlier.map((p) => `${p.id} "${p.title}"(${p.status})`).join(', ')}`);
  }
  phase.status = 'in_progress';
  phase.startedAt = phase.startedAt ?? now();
  if (item.status === 'blocked') {
    setStatus(item, 'in_progress');
  }
  return true;
}

export interface LinkResult {
  item: BacklogItem;
  phase?: BacklogPhase;
  /** True when this link started the item or the phase (a good moment for a git checkpoint). */
  itemStarted: boolean;
  phaseStarted: boolean;
}

/** Checks done before creating a task, so a refused link never leaves an orphan task behind. */
export function checkLink(state: TeamState, itemId: string, phaseId: string | undefined, isFix: boolean): void {
  const item = findItem(state, itemId);
  if (item.category !== 'goal') {
    throw new BacklogError('훅 제안 항목에는 작업을 연결할 수 없습니다.');
  }
  if (item.status === 'proposed' || item.status === 'rejected' || item.status === 'done') {
    throw new BacklogError(`항목 ${item.id}는 ${item.status} 상태라 작업을 연결할 수 없습니다. 승인된 항목만 진행하세요.`);
  }
  if (item.status === 'blocked') {
    throw new BacklogError(`항목 ${item.id}는 막힘(blocked) 상태입니다. 사용자가 대시보드에서 다시 시작해야 진행할 수 있습니다. 다음 승인 목표로 넘어가세요.`);
  }
  if (!phaseId) {
    if (item.phases.length) {
      throw new BacklogError(`항목 ${item.id}는 단계로 나뉘어 있습니다. phase_id를 지정하세요(현재 단계: ${currentPhase(item)?.id ?? '없음'}).`);
    }
    return;
  }
  const phase = findPhase(item, phaseId);
  if (phase.status === 'done') {
    throw new BacklogError(`단계 ${phase.id}는 이미 끝났습니다. 다음 단계로 진행하세요.`);
  }
  if (phase.status === 'blocked') {
    throw new BacklogError(`단계 ${phase.id}는 막힘 상태입니다. 사용자의 확인이 필요합니다.`);
  }
  const index = item.phases.indexOf(phase);
  const earlier = item.phases.slice(0, index).filter((p) => p.status !== 'done');
  if (earlier.length) {
    throw new BacklogError(`앞 단계를 먼저 끝내야 합니다: ${earlier.map((p) => `${p.id}(${p.status})`).join(', ')}`);
  }
  if (isFix && (phase.fixAttempts ?? 0) >= MAX_PHASE_FIXES) {
    throw new PhaseBlockedError(item.id, phase.id);
  }
}

export class PhaseBlockedError extends BacklogError {
  constructor(
    readonly itemId: string,
    readonly phaseId: string,
  ) {
    super(
      `단계 ${phaseId}는 ${MAX_PHASE_FIXES}번 수정해도 자동 확인을 통과하지 못해 막힘(blocked) 처리했습니다. 사용자에게 알리고, 다음 승인 목표로 넘어가세요.`,
    );
    this.name = 'PhaseBlockedError';
  }
}

export function markPhaseBlocked(state: TeamState, itemId: string, phaseId: string, reason: string): void {
  const item = state.backlog.find((i) => i.id === itemId);
  const phase = item?.phases.find((p) => p.id === phaseId);
  if (!item || !phase) {
    return;
  }
  phase.status = 'blocked';
  phase.summary = phase.summary ? `${phase.summary}\n${reason}` : reason;
  setStatus(item, 'blocked');
  item.note = reason;
}

export function linkTask(state: TeamState, taskId: string, itemId: string, phaseId: string | undefined, isFix: boolean): LinkResult {
  checkLink(state, itemId, phaseId, isFix);
  const item = findItem(state, itemId);
  const task = state.tasks.find((t) => t.id === taskId);
  if (task) {
    task.backlogItemId = itemId;
    task.phaseId = phaseId;
  }
  if (!item.taskIds.includes(taskId)) {
    item.taskIds.push(taskId);
  }
  const itemStarted = item.status === 'approved';
  if (itemStarted) {
    setStatus(item, 'in_progress');
  }
  let phase: BacklogPhase | undefined;
  let phaseStarted = false;
  if (phaseId) {
    phase = findPhase(item, phaseId);
    if (!phase.taskIds.includes(taskId)) {
      phase.taskIds.push(taskId);
    }
    phaseStarted = startPhase(item, phase);
    if (isFix) {
      phase.fixAttempts = (phase.fixAttempts ?? 0) + 1;
    }
  }
  touch(item);
  return { item, phase, itemStarted, phaseStarted };
}

// ----- views ----------------------------------------------------------------------------

export function sortedByOrder(items: BacklogItem[]): BacklogItem[] {
  return [...items].sort((a, b) => a.order - b.order);
}

export function inProgressItems(state: TeamState): BacklogItem[] {
  return sortedByOrder(state.backlog.filter((i) => i.status === 'in_progress' && i.category === 'goal'));
}

export function approvedQueue(state: TeamState): BacklogItem[] {
  return sortedByOrder(state.backlog.filter((i) => i.status === 'approved' && i.category === 'goal'));
}

export function phaseProgress(item: BacklogItem): { done: number; total: number } {
  return { done: item.phases.filter((p) => p.status === 'done').length, total: item.phases.length };
}
