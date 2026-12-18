import * as path from 'path';
import { audienceOf } from '../shared/audience';
import { purposeOf } from '../shared/projectInfo';
import type { AttemptKind, Effort, FailureKind, Task, TaskTokens, TeamState, WorkerConfig, WorkersConfig, WorkerUsage } from '../shared/types';
import {
  countedAttempts,
  errorMessage,
  isFinalStatus,
  isProcessAlive,
  isWorkerPaused,
  nowIso,
  runSlotBlockers,
  sleep as defaultSleep,
  type Logger,
  type StateStore,
} from '../shared/stateStore';
import { buildRepairPrompt, buildWorkerPrompt, describeFailure, shortTime } from '../shared/templates';
import { mergePaths, overlapScore, validateGrantPaths } from '../shared/paths';
import { applicableHooks } from '../shared/hooks';
import { RulesStore } from '../shared/rules';
import { BacklogError, checkLink, linkTask, markPhaseBlocked, MAX_PHASE_FIXES, PhaseBlockedError } from '../shared/backlog';
import { beginCheckpoint } from '../shared/checkpoints';
import { DEFAULT_QUOTA_WAIT_MS, resolveCommand, runCliWorker, type CliRunOutcome, type CliRunParams, type RateLimitInfo, type ResolveOptions, type TodoProgress } from './cliRunner';
import { isClaudeCodeCommand } from '../shared/pathGuard';
import { effortArgsFor, matchChoice, modelArgsFor, modelChoices, savedAgyModels, workerKind } from '../shared/workerModels';
import { runHook } from './hookRunner';

export const DEFAULT_MAX_ATTEMPTS = 3;
const ENV_RETRY_DELAY_MS = 3000;
/** A task that hit usage limits this many times stops (FAILED) instead of waiting again. */
export const MAX_QUOTA_WAITS = 5;
const AVAILABILITY_CACHE_MS = 30_000;
const ACTIVITY_FLUSH_MS = 2000;

export class DispatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DispatchError';
  }
}

export interface DispatchInput {
  workerId: string;
  title: string;
  instruction: string;
  contextFiles?: string[];
  effort?: Effort;
  /** Model picked by the orchestrator; used only when the worker's model is "자동" and it is one of the worker's choices. */
  model?: string;
  followupOf?: string;
  rerouteOf?: string;
  /** Backlog item / phase this task belongs to. */
  itemId?: string;
  phaseId?: string;
  /** One-time paths the orchestrator grants for this task only (validated; protected paths are rejected). */
  extraAllowedPaths?: string[];
  extraPathsReason?: string;
}

export interface RerouteCandidate {
  worker_id: string;
  name: string;
  mode: string;
  role: string;
  path_overlap: number;
  capacity: CapacityState;
  usage_remaining_percent?: number;
}

export type CapacityState = 'free' | 'busy' | 'low_quota' | 'paused';

export interface WorkerCapacity {
  state: CapacityState;
  active: number;
  /** Recommended number of tasks at once (queue workers handle one). */
  maxParallel: number;
  /** Remaining usage 0..100 when known and not expired. */
  remainingPercent?: number;
}

/** Below this remaining usage a worker counts as low on quota. */
export const LOW_QUOTA_REMAINING = 0.2;
const CLI_MAX_PARALLEL = 2;

/** Pure capacity calculation (exported for tests and the dashboard). */
export function capacityOf(worker: WorkerConfig, info: { paused: boolean; active: number; usage?: WorkerUsage; now?: number }): WorkerCapacity {
  const maxParallel = worker.mode === 'queue' ? 1 : CLI_MAX_PARALLEL;
  const now = info.now ?? Date.now();
  const usage = info.usage;
  // Usage that already reset (or was read too long ago) says nothing about now.
  const expired = !usage || usage.utilization === undefined || (usage.resetsAt && Date.parse(usage.resetsAt) <= now) || now - Date.parse(usage.at) > 6 * 3600_000;
  const remaining = expired ? undefined : Math.max(0, Math.min(1, 1 - (usage!.utilization ?? 0)));
  const remainingPercent = remaining === undefined ? undefined : Math.round(remaining * 100);
  let state: CapacityState = 'free';
  if (info.paused) {
    state = 'paused';
  } else if (remaining !== undefined && remaining < LOW_QUOTA_REMAINING) {
    state = 'low_quota';
  } else if (info.active >= maxParallel) {
    state = 'busy';
  }
  return { state, active: info.active, maxParallel, remainingPercent };
}

const CAPACITY_RANK: Record<CapacityState, number> = { free: 0, busy: 1, low_quota: 2, paused: 3 };

/** Negative when `a` is the better worker to hand work to. */
export function compareCapacity(a: WorkerCapacity, b: WorkerCapacity): number {
  return (
    CAPACITY_RANK[a.state] - CAPACITY_RANK[b.state] ||
    (b.remainingPercent ?? 100) - (a.remainingPercent ?? 100) ||
    a.active - b.active
  );
}

export interface DispatcherOptions {
  store: StateStore;
  host: 'mcp' | 'extension';
  log?: Logger;
  runCli?: (params: CliRunParams) => Promise<CliRunOutcome>;
  sleep?: (ms: number) => Promise<void>;
  /** Compare git status before/after each CLI run (default true). */
  verifyWithGit?: boolean;
  resolveOptions?: ResolveOptions;
  /** Override availability checks (tests, chat adapters). */
  isAvailable?: (worker: WorkerConfig) => boolean | undefined;
  /** Called whenever a task changes in a way the UI should show. */
  onChange?: () => void;
  /** Create git save points when a backlog item / phase starts (default true). */
  checkpoints?: boolean;
  /**
   * MCP server of a background team lead (Claude Code): its process ends with the lead's run, so CLI tasks are
   * not run here but parked as waiting 'host' for the VS Code extension to start (and after-task checks too).
   */
  deferCli?: boolean;
}

/** Environment flag the extension sets on the MCP server it gives to a background team lead. */
export const DEFER_CLI_ENV = 'AGENT_TEAMS_DEFER_CLI';

interface PlannedAttempt {
  workerId: string;
  kind: AttemptKind;
  sessionId?: string;
  repairOf?: FailureKind;
  noCommands?: boolean;
  usePermissionArgs?: boolean;
}

interface Running {
  controller: AbortController;
  promise: Promise<void>;
}

interface LadderTotals {
  costUsd?: number;
  tokens?: TaskTokens;
}

function addTokens(a: TaskTokens | undefined, b: TaskTokens | undefined): TaskTokens | undefined {
  if (!b) {
    return a;
  }
  if (!a) {
    return { ...b };
  }
  const sum = (x?: number, y?: number) => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0));
  return { input: sum(a.input, b.input), output: sum(a.output, b.output), thinking: sum(a.thinking, b.thinking), total: sum(a.total, b.total) };
}

function tail(text: string | undefined, max = 2000): string | undefined {
  if (!text) {
    return undefined;
  }
  const t = text.trim();
  return t.length > max ? `…${t.slice(-max)}` : t || undefined;
}

/** Claude Code has no "none" effort; map it to the lowest level it accepts. */
export function effortFor(worker: WorkerConfig, effort: Effort | undefined): Effort | undefined {
  if (!effort) {
    return undefined;
  }
  const command = path.basename(worker.cliConfig?.command ?? '').toLowerCase();
  if (effort === 'none' && command.startsWith('claude')) {
    return 'low';
  }
  return effort;
}

/** Error text for a model the worker cannot use. */
function badModelMessage(worker: WorkerConfig, model: string, choices: string[]): string {
  return choices.length
    ? `'${model}'은(는) 워커 '${worker.id}'가 쓸 수 있는 모델이 아닙니다. 다음 중에서 고르거나 model을 빼세요: ${choices.join(', ')}`
    : `워커 '${worker.id}'는 고를 수 있는 모델 목록이 없어 기본 모델을 씁니다. model을 빼고 다시 지시하세요.`;
}

export class Dispatcher {
  readonly store: StateStore;
  readonly rules: RulesStore;
  private readonly host: 'mcp' | 'extension';
  private readonly log: Logger;
  private readonly runCli: (params: CliRunParams) => Promise<CliRunOutcome>;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly verifyWithGit: boolean;
  private readonly checkpoints: boolean;
  readonly deferCli: boolean;
  private readonly resolveOptions?: ResolveOptions;
  private readonly availabilityOverride?: (worker: WorkerConfig) => boolean | undefined;
  private readonly onChange: () => void;
  private readonly running = new Map<string, Running>();
  private readonly availabilityCache = new Map<string, { at: number; path: string | undefined }>();
  private pauses: TeamState['workerPauses'] = {};
  private usage: TeamState['workerUsage'] = {};
  private activeCounts = new Map<string, number>();
  private readonly checksRunning = new Map<string, AbortController>();
  private resuming = false;

  constructor(options: DispatcherOptions) {
    this.store = options.store;
    this.rules = new RulesStore(options.store.root);
    this.host = options.host;
    this.log = options.log ?? (() => undefined);
    this.runCli = options.runCli ?? runCliWorker;
    this.sleep = options.sleep ?? defaultSleep;
    this.verifyWithGit = options.verifyWithGit ?? true;
    this.checkpoints = options.checkpoints ?? true;
    this.deferCli = options.deferCli ?? false;
    this.resolveOptions = options.resolveOptions;
    this.availabilityOverride = options.isAvailable;
    this.onChange = options.onChange ?? (() => undefined);
  }

  // ----- availability ---------------------------------------------------------

  /** Reloads the usage-limit pauses used by isAvailable(). */
  async refreshRuntime(state?: TeamState): Promise<TeamState> {
    const s = state ?? (await this.store.readState());
    this.pauses = s.workerPauses;
    this.usage = s.workerUsage ?? {};
    const counts = new Map<string, number>();
    for (const t of s.tasks) {
      if (!isFinalStatus(t.status)) {
        counts.set(t.workerId, (counts.get(t.workerId) ?? 0) + 1);
      }
    }
    this.activeCounts = counts;
    return s;
  }

  /** How busy / how close to its usage limit a worker is (from the last refreshRuntime()). */
  capacity(worker: WorkerConfig): WorkerCapacity {
    return capacityOf(worker, {
      paused: this.isPaused(worker.id),
      active: this.activeCounts.get(worker.id) ?? 0,
      usage: this.usage[worker.id],
    });
  }

  isPaused(workerId: string): boolean {
    return isWorkerPaused({ workerPauses: this.pauses }, workerId);
  }

  pausedUntil(workerId: string): string | undefined {
    return this.isPaused(workerId) ? this.pauses[workerId]?.until : undefined;
  }

  isAvailable(worker: WorkerConfig): boolean {
    if (this.isPaused(worker.id)) {
      return false;
    }
    const override = this.availabilityOverride?.(worker);
    if (override !== undefined) {
      return override;
    }
    if (worker.mode !== 'cli') {
      return true;
    }
    return !!this.resolvedPath(worker);
  }

  /** Path of the program that will run (cached for 30s), for availability checks and display. */
  resolvedPath(worker: WorkerConfig): string | undefined {
    const command = worker.mode === 'cli' ? worker.cliConfig?.command ?? '' : '';
    if (!command) {
      return undefined;
    }
    const cached = this.availabilityCache.get(command);
    if (cached && Date.now() - cached.at < AVAILABILITY_CACHE_MS) {
      return cached.path;
    }
    const found = resolveCommand(command, { cwd: this.store.root, ...this.resolveOptions })?.path;
    this.availabilityCache.set(command, { at: Date.now(), path: found });
    return found;
  }

  clearAvailabilityCache(): void {
    this.availabilityCache.clear();
  }

  isRunningHere(taskId: string): boolean {
    return this.running.has(taskId);
  }

  // ----- dispatch -------------------------------------------------------------

  /**
   * Model and effort for a new task. A value the user fixed on the worker always wins. Otherwise the
   * orchestrator's pick is used — for the model only when it is one of the worker's choices.
   */
  private async resolveModelEffort(worker: WorkerConfig, input: DispatchInput): Promise<{ model?: string; effort?: Effort }> {
    if (worker.mode !== 'cli') {
      return { effort: input.effort };
    }
    const effort = worker.effort ?? input.effort;
    const fixed = worker.model?.trim();
    if (fixed) {
      return { model: fixed, effort };
    }
    const asked = input.model?.trim();
    if (!asked) {
      return { effort };
    }
    const agy = workerKind(worker.cliConfig?.command) === 'agy' ? await savedAgyModels() : [];
    const choices = modelChoices(worker, agy);
    const model = matchChoice(choices, asked);
    if (!model) {
      throw new DispatchError(badModelMessage(worker, asked, choices));
    }
    return { model, effort };
  }

  async dispatchNew(input: DispatchInput): Promise<Task> {
    const config = await this.store.ensureConfig();
    const worker = config.workers.find((w) => w.id === input.workerId);
    if (!worker) {
      const ids = config.workers.filter((w) => w.enabled).map((w) => w.id).join(', ');
      throw new DispatchError(`워커 '${input.workerId}'가 없습니다. list_workers로 확인하세요. (활성 워커: ${ids || '없음'})`);
    }
    if (!worker.enabled) {
      throw new DispatchError(`워커 '${worker.id}'는 꺼져 있습니다. 대시보드에서 켜거나 다른 워커에게 맡기세요.`);
    }
    if (!input.title.trim() || !input.instruction.trim()) {
      throw new DispatchError('title과 instruction은 비워 둘 수 없습니다.');
    }
    if (input.phaseId && !input.itemId) {
      throw new DispatchError('phase_id를 쓰려면 item_id도 함께 지정하세요.');
    }
    const isFix = !!(input.followupOf || input.rerouteOf);
    const state = await this.refreshRuntime();
    if (input.itemId) {
      try {
        checkLink(state, input.itemId, input.phaseId, isFix);
      } catch (error) {
        if (error instanceof PhaseBlockedError) {
          await this.store.updateState((s) => markPhaseBlocked(s, error.itemId, error.phaseId, `수정을 ${MAX_PHASE_FIXES}번 해도 자동 확인을 통과하지 못해 막힘 처리됨`));
          this.onChange();
        }
        throw new DispatchError(error instanceof BacklogError ? error.message : errorMessage(error));
      }
    }

    let instruction = input.instruction;
    let allowedPaths: string[] | undefined;
    let grantedPaths: string[] = [];
    let grantReason = input.extraPathsReason?.trim() || undefined;
    const contextFiles = [...(input.contextFiles ?? [])];

    if (input.extraAllowedPaths?.length) {
      if (config.orchestratorCanGrantPaths === false) {
        throw new DispatchError('이 팀은 팀장이 작업별로 수정 허용 경로를 추가하지 못하도록 설정되어 있습니다(orchestratorCanGrantPaths: false). 허용 범위가 맞는 워커에게 맡기거나 개선 요청서를 남기세요.');
      }
      const check = validateGrantPaths(input.extraAllowedPaths, this.store.root);
      if (!check.ok) {
        throw new DispatchError(`extra_allowed_paths를 허용할 수 없습니다: ${check.error}`);
      }
      if (!grantReason) {
        throw new DispatchError('extra_allowed_paths를 줄 때는 extra_paths_reason(왜 필요한지)도 적어 주세요.');
      }
      grantedPaths = check.paths;
    }

    if (input.followupOf) {
      const prev = await this.store.getTask(input.followupOf);
      if (!prev) {
        throw new DispatchError(`followup_of로 지정한 작업 '${input.followupOf}'를 찾을 수 없습니다.`);
      }
      if (!isFinalStatus(prev.status)) {
        throw new DispatchError(`이전 작업 '${prev.id}'가 아직 끝나지 않았습니다(${prev.status}). wait_for_task로 끝난 뒤 이어서 지시하세요.`);
      }
      // A fix of the same work keeps the paths granted to the previous task (unless granting is turned off).
      if (prev.grantedPaths?.length && config.orchestratorCanGrantPaths !== false) {
        grantedPaths = mergePaths(prev.grantedPaths, grantedPaths);
        grantReason = grantReason ?? prev.grantReason;
      }
      const files = prev.result?.changedFiles ?? [];
      const failedChecks = prev.checks?.status === 'failed' ? prev.checks.results.filter((r) => !r.ok) : [];
      instruction += `\n\n(참고: 이 작업은 이전 작업 ${prev.id} "${prev.title}"의 후속 작업입니다. 이전 결과: ${prev.result?.summary ?? '(요약 없음)'}${
        files.length ? ` / 이전에 바뀐 파일: ${files.join(', ')}` : ''
      })`;
      if (failedChecks.length) {
        instruction += `\n\n(이전 작업 뒤에 실행한 자동 검사가 실패했습니다. 반드시 통과하도록 고치세요:\n${failedChecks
          .map((r) => `- ${r.name}: ${r.error ?? `종료 코드 ${r.exitCode}`}${r.outputTail ? `\n${r.outputTail.slice(-800)}` : ''}`)
          .join('\n')})`;
      }
    }

    if (input.rerouteOf) {
      const original = await this.store.getTask(input.rerouteOf);
      if (!original) {
        throw new DispatchError(`reroute_of로 지정한 작업 '${input.rerouteOf}'를 찾을 수 없습니다.`);
      }
      allowedPaths = original.allowedPaths;
      if (original.grantedPaths?.length) {
        grantedPaths = mergePaths(original.grantedPaths, grantedPaths);
        grantReason = grantReason ?? original.grantReason;
      }
      for (const f of original.contextFiles) {
        if (!contextFiles.includes(f)) {
          contextFiles.push(f);
        }
      }
      const reason = original.result?.failureReason ?? original.result?.summary;
      instruction += `\n\n(참고: 이 작업은 작업 ${original.id}를 다른 워커(${original.workerId})가 끝내지 못해 다시 맡기는 것입니다.${reason ? ` 이전 실패 사유: ${reason}` : ''})`;
    }

    // The user's fixed model/effort wins; "자동" lets the orchestrator pick (models only from the worker's list).
    const { model, effort } = await this.resolveModelEffort(worker, input);
    if (grantedPaths.length) {
      const base = allowedPaths ?? worker.allowedPaths ?? [];
      // An empty list means "no restriction": granting must not narrow it.
      allowedPaths = base.length === 0 ? [] : mergePaths(base, grantedPaths);
      this.log(`팀장이 이번 작업에만 수정 허용 경로를 추가했습니다(${worker.id}): ${grantedPaths.join(', ')} — ${grantReason ?? ''}`);
    }
    // The same work sent again while the first one is still open (e.g. the lead retried a call) is not run twice.
    const { task, duplicate } = await this.store.createTaskUnlessDuplicate({
      title: input.title,
      instruction,
      contextFiles,
      worker,
      effort,
      model,
      followupOf: input.followupOf,
      rerouteOf: input.rerouteOf,
      allowedPaths,
      grantedPaths,
      grantReason,
    });
    if (duplicate) {
      this.log(`같은 작업이 이미 진행 중이라 새로 만들지 않았습니다: ${task.id} "${task.title}"`);
      return task;
    }
    this.log(`작업 ${task.id}를 ${worker.id}에게 배정했습니다: ${task.title}`);

    if (input.itemId) {
      await this.linkToBacklog(task, input.itemId, input.phaseId, isFix);
    }

    if (state.control.paused) {
      if (worker.mode === 'cli') {
        await this.store.markWaiting(task.id, 'paused', undefined, '전부 멈춤 상태라 대기합니다.');
      }
    } else if (worker.mode === 'cli') {
      await this.launchCli(task.id);
    }
    this.onChange();
    return (await this.store.getTask(task.id)) ?? task;
  }

  /** Links a new task to its backlog item/phase; a git save point is made when the item or phase starts. */
  private async linkToBacklog(task: Task, itemId: string, phaseId: string | undefined, isFix: boolean): Promise<void> {
    let link;
    try {
      link = await this.store.updateState((s) => {
        const r = linkTask(s, task.id, itemId, phaseId, isFix);
        return { itemStarted: r.itemStarted, phaseStarted: r.phaseStarted, title: r.item.title, phaseTitle: r.phase?.title };
      });
    } catch (error) {
      this.log(`작업 ${task.id}를 할 일 ${itemId}에 연결하지 못했습니다: ${errorMessage(error)}`);
      return;
    }
    if (this.checkpoints && (link.itemStarted || link.phaseStarted)) {
      const label = link.phaseStarted && phaseId ? `${itemId} ${phaseId} "${link.phaseTitle ?? ''}" 시작 전` : `${itemId} "${link.title}" 시작 전`;
      // Only the snapshot is awaited (it must hold the files before the worker starts);
      // turning it into a save point finishes in the background so the task is not held up.
      const failed = (error: unknown) => this.log(`git 저장점을 만들지 못했습니다(작업은 계속 진행): ${errorMessage(error)}`);
      try {
        const { finished } = await beginCheckpoint(this.store.root, label);
        void finished
          .then(async (cp) => {
            if (!cp) {
              return;
            }
            await this.store.updateState((s) => {
              const item = s.backlog.find((i) => i.id === itemId);
              if (!item) {
                return;
              }
              if (link.itemStarted && !item.checkpointRef) {
                item.checkpointRef = cp.ref;
              }
              const phase = phaseId ? item.phases.find((p) => p.id === phaseId) : undefined;
              if (phase && link.phaseStarted) {
                phase.checkpointRef = cp.ref;
              }
            });
            this.log(`git 저장점을 만들었습니다: ${label}`);
          })
          .catch(failed);
      } catch (error) {
        failed(error);
      }
    }
  }

  /** Starts a CLI task here, or (background team lead) leaves it to the VS Code extension. */
  private async launchCli(taskId: string, first?: PlannedAttempt): Promise<void> {
    if (!this.deferCli) {
      this.startCliTask(taskId, first);
      return;
    }
    await this.store.markWaiting(taskId, 'host', undefined, 'VS Code의 Agent Teams가 곧 실행합니다.', first?.workerId);
    this.log(`작업 ${taskId}: VS Code의 Agent Teams가 실행하도록 넘겼습니다.`);
  }

  /** Runs the recovery ladder for a CLI task in the background. */
  startCliTask(taskId: string, first?: PlannedAttempt): void {
    if (this.running.has(taskId)) {
      return;
    }
    const controller = new AbortController();
    const promise = this.ladder(taskId, controller.signal, first)
      .catch(async (error) => {
        this.log(`작업 ${taskId} 실행 중 예기치 못한 오류: ${errorMessage(error)}`);
        await this.finalFail(taskId, 'CRASH', errorMessage(error), {}).catch(() => undefined);
      })
      .finally(() => {
        this.running.delete(taskId);
        this.onChange();
        // Its files are free now: tasks waiting for their turn can start.
        void this.resumeWaitingTasks().catch(() => undefined);
      });
    this.running.set(taskId, { controller, promise });
  }

  cancel(taskId: string): boolean {
    const checks = this.checksRunning.get(taskId);
    checks?.abort();
    const running = this.running.get(taskId);
    if (!running) {
      return !!checks;
    }
    running.controller.abort();
    return true;
  }

  async cancelAll(waitMs = 5000): Promise<void> {
    [...this.checksRunning.values()].forEach((c) => c.abort());
    const all = [...this.running.values()];
    all.forEach((r) => r.controller.abort());
    await Promise.race([Promise.allSettled(all.map((r) => r.promise)), defaultSleep(waitMs)]);
  }

  /**
   * Dashboard "다시 시작": a FAILED task runs again from a clean slate (same or chosen worker), or a
   * task waiting for a usage limit / "stop all" is resumed right away.
   */
  async restart(taskId: string, workerId?: string): Promise<Task | undefined> {
    const task = await this.store.getTask(taskId);
    if (!task) {
      return undefined;
    }
    if (task.status === 'PENDING' && task.waitingFor) {
      await this.resumeWaitingTasks({ force: true, taskIds: [taskId] });
      return this.store.getTask(taskId);
    }
    if (task.status !== 'FAILED' && task.status !== 'DONE') {
      return task;
    }
    const config = await this.store.loadConfig();
    const worker = config.workers.find((w) => w.id === (workerId ?? task.workerId)) ?? config.workers.find((w) => w.id === task.originalWorkerId);
    if (!worker) {
      throw new DispatchError(`워커 '${workerId ?? task.workerId}'가 설정에 없습니다.`);
    }
    await this.store.clearWorkerPause(worker.id);
    await this.store.restartTask(taskId, worker.id, worker.mode);
    this.log(`작업 ${taskId}를 ${worker.id}로 다시 시작합니다.`);
    if (worker.mode === 'cli') {
      await this.launchCli(taskId, { workerId: worker.id, kind: 'retry' });
    }
    this.onChange();
    return this.store.getTask(taskId);
  }

  // ----- recovery ladder --------------------------------------------------------

  private async ladder(taskId: string, signal: AbortSignal, first?: PlannedAttempt): Promise<void> {
    let task = await this.store.getTask(taskId);
    if (!task || isFinalStatus(task.status)) {
      return;
    }
    let config = await this.store.loadConfig();
    const originalWorker = config.workers.find((w) => w.id === task!.originalWorkerId);
    const maxAttempts = originalWorker?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const recovered = new Set<string>();
    const totals: LadderTotals = {};
    let next: PlannedAttempt | undefined = first ?? (await this.initialPlan(task, config));
    let last: { kind: FailureKind; message: string; outcome?: CliRunOutcome } | undefined;

    while (next) {
      if (signal.aborted) {
        await this.finalFail(taskId, 'CANCELLED', '요청이 취소되었습니다.', totals, last?.outcome);
        return;
      }
      const state = await this.refreshRuntime();
      task = state.tasks.find((t) => t.id === taskId);
      if (!task || isFinalStatus(task.status)) {
        return;
      }
      if (state.control.paused) {
        await this.store.markWaiting(taskId, 'paused', undefined, '전부 멈춤 상태라 대기합니다.', next.workerId);
        this.onChange();
        return;
      }
      if (countedAttempts(task) >= maxAttempts) {
        const why = last ? `${describeFailure(last.kind, last.message)} 최대 시도 횟수(${maxAttempts}회)에 도달해 자동 복구를 멈췄습니다.` : `최대 시도 횟수(${maxAttempts}회)에 도달했습니다.`;
        await this.finalFail(taskId, last?.kind ?? 'CRASH', why, totals, last?.outcome, true);
        return;
      }
      config = await this.store.loadConfig();
      const worker = config.workers.find((w) => w.id === next!.workerId);
      if (!worker) {
        await this.finalFail(taskId, 'NOT_AVAILABLE', `워커 '${next.workerId}'가 설정에 없습니다.`, totals, last?.outcome);
        return;
      }
      if (worker.mode === 'queue') {
        await this.assignToQueue(taskId, worker);
        return;
      }
      if (this.isPaused(worker.id)) {
        // Resting after a usage limit: use another worker, or wait until the limit resets.
        next = await this.quotaFallback(config, task, worker.id, state.workerPauses[worker.id]?.until, state.workerPauses[worker.id]?.reason ?? '사용 한도 휴식 중');
        if (!next) {
          return;
        }
        continue;
      }

      // Only one task at a time may edit the same files: wait for the turn when another running task overlaps.
      const slot = await this.store.claimRunSlot(taskId);
      if (!slot.ok) {
        if (slot.gone) {
          return;
        }
        const who = slot.blockers.map((b) => `${b.id}(${b.workerId})`).join(', ');
        await this.store.markWaiting(taskId, 'conflict', undefined, `같은 파일 범위를 고치는 작업 ${who}이(가) 끝나면 시작합니다.`, next.workerId);
        this.log(`작업 ${taskId}: 같은 파일 범위를 고치는 작업 ${who}이(가) 진행 중이라 차례를 기다립니다.`);
        this.onChange();
        return;
      }
      task = slot.task;

      const outcome = await this.runAttempt(task, worker, next, signal);
      totals.costUsd = outcome.parsed.costUsd !== undefined ? (totals.costUsd ?? 0) + outcome.parsed.costUsd : totals.costUsd;
      totals.tokens = addTokens(totals.tokens, outcome.parsed.tokens);

      if (outcome.stoppedByPause) {
        await this.store.markWaiting(taskId, 'paused', undefined, '전부 멈춤으로 중지했습니다. 다시 시작하면 이어서 진행합니다.', worker.id);
        this.log(`작업 ${taskId}: 전부 멈춤으로 ${worker.id}를 중지했습니다.`);
        this.onChange();
        return;
      }
      if (outcome.kind === 'DONE') {
        await this.finish(taskId, outcome, totals);
        return;
      }

      const failure = outcome.kind;
      last = { kind: failure, message: outcome.message, outcome };
      const current = await this.store.mutateTask(taskId, (t) => {
        const attempt = [...t.attempts].reverse().find((a) => a.outcome === 'RUNNING');
        if (attempt) {
          attempt.outcome = 'FAILED';
          attempt.endedAt = nowIso();
          attempt.durationMs = Date.parse(attempt.endedAt) - Date.parse(attempt.startedAt);
          attempt.failure = failure;
          attempt.message = outcome.message;
          attempt.sessionId = outcome.parsed.sessionId;
          if (failure === 'QUOTA_EXHAUSTED') {
            attempt.uncounted = true;
          }
        }
      });
      if (!current || isFinalStatus(current.status)) {
        return;
      }
      this.log(`작업 ${taskId}: ${worker.id} 시도 실패 (${failure}: ${outcome.message})`);
      this.onChange();

      const canResume = !!(outcome.parsed.sessionId && worker.cliConfig?.resumeArgs?.length);
      const firstRecovery = !recovered.has(worker.id);
      switch (failure) {
        case 'QUOTA_EXHAUSTED': {
          const until = outcome.quota?.resetAt ?? new Date(Date.now() + DEFAULT_QUOTA_WAIT_MS).toISOString();
          await this.store.setWorkerPause(worker.id, until, outcome.message);
          await this.refreshRuntime();
          this.log(`${worker.id}의 사용 한도가 찼습니다. ${shortTime(until)}까지 쉬게 합니다.`);
          // Quota hits don't count as attempts; without a cap a misread limit (or one that never resets) loops forever.
          const quotaHits = current.attempts.filter((a) => a.failure === 'QUOTA_EXHAUSTED').length;
          if (quotaHits >= MAX_QUOTA_WAITS) {
            await this.finalFail(
              taskId,
              'QUOTA_EXHAUSTED',
              `사용 한도 때문에 ${quotaHits}번 기다렸지만 해결되지 않아 멈췄습니다. 마지막 메시지: ${outcome.message}`,
              totals,
              outcome,
            );
            return;
          }
          next = await this.quotaFallback(config, current, worker.id, until, outcome.message);
          if (!next) {
            return;
          }
          continue;
        }
        case 'ENV_ERROR':
        case 'CRASH':
          if (firstRecovery) {
            recovered.add(worker.id);
            await this.sleep(ENV_RETRY_DELAY_MS);
            next = { workerId: worker.id, kind: 'retry' };
          } else {
            next = this.fallbackPlan(config, current);
          }
          break;
        case 'PERMISSION_DENIED':
          if (firstRecovery) {
            recovered.add(worker.id);
            next = canResume
              ? { workerId: worker.id, kind: 'repair', sessionId: outcome.parsed.sessionId, repairOf: failure, usePermissionArgs: true }
              : { workerId: worker.id, kind: 'retry', noCommands: true, usePermissionArgs: true };
          } else {
            next = this.fallbackPlan(config, current);
          }
          break;
        case 'EMPTY_RESPONSE':
        case 'INVALID_OUTPUT':
          if (firstRecovery && canResume) {
            recovered.add(worker.id);
            next = { workerId: worker.id, kind: 'repair', sessionId: outcome.parsed.sessionId, repairOf: failure };
          } else if (outcome.textFallback) {
            await this.finish(taskId, outcome, totals, true);
            return;
          } else {
            next = this.fallbackPlan(config, current);
          }
          break;
        case 'NOT_AVAILABLE':
          next = this.fallbackPlan(config, current);
          break;
        default:
          // TIMEOUT, WORKER_FAILED, CANCELLED: rerouting would repeat the same outcome.
          await this.finalFail(taskId, failure, outcome.message, totals, outcome);
          return;
      }
      if (!next) {
        await this.finalFail(taskId, failure, outcome.message, totals, outcome, true);
        return;
      }
    }
  }

  /**
   * A worker is out of quota: hand the task to a fallback that is not resting, otherwise park it
   * as PENDING (waitingFor: quota) until the earliest reset. Returns the next attempt, or undefined when parked.
   */
  private async quotaFallback(config: WorkersConfig, task: Task, workerId: string, until: string | undefined, reason: string): Promise<PlannedAttempt | undefined> {
    const fallback = this.pickFallback(config, task);
    if (fallback) {
      if (fallback.mode === 'queue') {
        await this.assignToQueue(task.id, fallback);
        return undefined;
      }
      this.log(`작업 ${task.id}: ${workerId} 사용 한도 → ${fallback.id}에게 넘깁니다.`);
      return { workerId: fallback.id, kind: 'reroute' };
    }
    // Resume with whichever tried CLI worker becomes free first.
    const tried = [...new Set([task.workerId, task.originalWorkerId, ...task.attempts.map((a) => a.workerId), workerId])];
    let resumeWorker = workerId;
    let resumeAt = until ?? new Date(Date.now() + DEFAULT_QUOTA_WAIT_MS).toISOString();
    for (const id of tried) {
      const w = config.workers.find((x) => x.id === id);
      if (!w || !w.enabled || w.mode !== 'cli') {
        continue;
      }
      const pausedUntil = this.pausedUntil(id);
      if (!pausedUntil) {
        resumeWorker = id;
        resumeAt = nowIso();
        break;
      }
      if (Date.parse(pausedUntil) < Date.parse(resumeAt)) {
        resumeWorker = id;
        resumeAt = pausedUntil;
      }
    }
    await this.store.markWaiting(task.id, 'quota', resumeAt, `${reason} — ${shortTime(resumeAt)}에 자동으로 이어서 진행합니다.`, resumeWorker);
    this.log(`작업 ${task.id}: 쓸 수 있는 워커가 없어 ${shortTime(resumeAt)}까지 기다립니다(${resumeWorker}).`);
    this.onChange();
    return undefined;
  }

  private async initialPlan(task: Task, config: WorkersConfig): Promise<PlannedAttempt> {
    const plan: PlannedAttempt = { workerId: task.workerId, kind: task.attempts.length ? 'reroute' : 'initial' };
    const worker = config.workers.find((w) => w.id === task.workerId);
    if (task.followupOf && worker?.cliConfig?.resumeArgs?.length) {
      const prev = await this.store.getTask(task.followupOf);
      const prevAttempt = prev ? [...prev.attempts].reverse().find((a) => a.workerId === worker.id && a.sessionId) : undefined;
      const sessionId = prev?.result?.sessionId && prev.workerId === worker.id ? prev.result.sessionId : prevAttempt?.sessionId;
      if (sessionId) {
        plan.sessionId = sessionId;
      }
    }
    return plan;
  }

  private fallbackPlan(config: WorkersConfig, task: Task): PlannedAttempt | undefined {
    const fallback = this.pickFallback(config, task);
    return fallback ? { workerId: fallback.id, kind: 'reroute' } : undefined;
  }

  pickFallback(config: WorkersConfig, task: Task): WorkerConfig | undefined {
    const tried = new Set([task.originalWorkerId, ...task.attempts.filter((a) => a.failure !== 'QUOTA_EXHAUSTED' || this.isPaused(a.workerId)).map((a) => a.workerId)]);
    tried.add(task.workerId);
    const current = config.workers.find((w) => w.id === task.workerId);
    const original = config.workers.find((w) => w.id === task.originalWorkerId);
    const order = [...new Set([...(current?.fallbackWorkers ?? []), ...(original?.fallbackWorkers ?? [])])];
    const candidates = order
      .filter((id) => !tried.has(id))
      .map((id) => config.workers.find((w) => w.id === id))
      .filter((w): w is WorkerConfig => !!w && w.enabled && this.isAvailable(w));
    // Among the configured fallbacks prefer free workers with quota left; the configured order breaks ties.
    return candidates
      .map((w, index) => ({ w, index, cap: this.capacity(w) }))
      .sort((a, b) => compareCapacity(a.cap, b.cap) || a.index - b.index)[0]?.w;
  }

  rerouteCandidates(config: WorkersConfig, task: Task): RerouteCandidate[] {
    const tried = new Set([task.originalWorkerId, ...task.attempts.map((a) => a.workerId)]);
    return config.workers
      .filter((w) => w.enabled && !tried.has(w.id) && this.isAvailable(w))
      .map((w) => {
        const cap = this.capacity(w);
        return {
          candidate: {
            worker_id: w.id,
            name: w.name,
            mode: w.mode,
            role: w.role,
            path_overlap: overlapScore(task.allowedPaths, w.allowedPaths),
            capacity: cap.state,
            ...(cap.remainingPercent !== undefined ? { usage_remaining_percent: cap.remainingPercent } : {}),
          },
          cap,
        };
      })
      .sort((a, b) => b.candidate.path_overlap - a.candidate.path_overlap || compareCapacity(a.cap, b.cap))
      .map((x) => x.candidate);
  }

  private async runAttempt(task: Task, worker: WorkerConfig, plan: PlannedAttempt, signal: AbortSignal): Promise<CliRunOutcome> {
    const cli = worker.cliConfig!;
    const attemptNo = task.attempts.length + 1;
    const logFile = path.join(this.store.logsDir, `${task.id}-${attemptNo}-${worker.id}.log`);
    const startedAt = nowIso();
    const updated = await this.store.mutateTask(task.id, (t) => {
      t.status = 'IN_PROGRESS';
      t.workerId = worker.id;
      t.workerMode = 'cli';
      t.startedAt = t.startedAt ?? startedAt;
      t.runner = { pid: process.pid, host: this.host, startedAt };
      t.chat = undefined;
      t.waitingFor = undefined;
      t.waitingUntil = undefined;
      t.activity = undefined;
      t.progress = undefined;
      t.attempts.push({ workerId: worker.id, kind: plan.kind, startedAt, outcome: 'RUNNING', logFile: this.store.rel(logFile) });
    });
    this.onChange();
    const current = updated ?? task;

    const rules = await this.rules.rulesFor(worker.id).catch(() => []);
    const resume = !!(plan.sessionId && cli.resumeArgs?.length);
    // Claude Code: edits outside the allowed paths are blocked by its permission rules (unless turned off).
    const pathGuard = worker.enforceAllowedPaths !== false && current.allowedPaths.length && isClaudeCodeCommand(cli.command) ? current.allowedPaths : undefined;
    const prompt =
      plan.kind === 'repair' && resume && plan.repairOf
        ? buildRepairPrompt(plan.repairOf)
        : buildWorkerPrompt(current, worker, { noCommands: plan.noCommands, rules, pathsEnforced: !!pathGuard, ...(await this.readerInfo()) });
    const effort = effortFor(worker, worker.effort ?? current.effort);
    const model = worker.model?.trim() || (current.modelFor === worker.id ? current.model : undefined);
    const modelArgs = modelArgsFor(worker);
    const effortArgs = effortArgsFor(worker);
    const extraArgs = [
      ...(resume ? cli.resumeArgs! : []),
      ...(model && modelArgs.length ? modelArgs : []),
      ...(effort && effortArgs.length ? effortArgs : []),
      ...(plan.usePermissionArgs && cli.permissionArgs?.length ? cli.permissionArgs : []),
    ];

    // Stop the worker when the task is deleted or finished elsewhere, or when the user presses "stop all".
    const attemptController = new AbortController();
    let stoppedByPause = false;
    const onOuterAbort = () => attemptController.abort();
    signal.addEventListener('abort', onOuterAbort, { once: true });
    const watcher = setInterval(() => {
      this.store
        .readState()
        .then((s) => {
          const t = s.tasks.find((x) => x.id === task.id);
          if (!t || isFinalStatus(t.status)) {
            attemptController.abort();
          } else if (s.control.paused) {
            stoppedByPause = true;
            attemptController.abort();
          }
        })
        .catch(() => undefined);
    }, 3000);

    // Live activity and to-do progress: buffered and written at most every 2 seconds.
    let buffered: string[] = [];
    let progress: TodoProgress | undefined;
    let lastProgress = '';
    let lastUsage = '';
    const flush = () => {
      if (buffered.length) {
        const texts = buffered;
        buffered = [];
        void this.store
          .appendActivity(task.id, texts)
          .then(() => this.onChange())
          .catch(() => undefined);
      }
      const key = progress ? `${progress.done}/${progress.total}/${progress.current ?? ''}` : '';
      if (progress && key !== lastProgress) {
        lastProgress = key;
        const p = progress;
        void this.store
          .mutateTask(task.id, (t) => {
            if (!isFinalStatus(t.status)) {
              t.progress = { done: p.done, total: p.total, current: p.current, at: nowIso() };
            }
          })
          .then(() => this.onChange())
          .catch(() => undefined);
      }
    };
    const flusher = setInterval(flush, ACTIVITY_FLUSH_MS);
    const onRateLimit = (info: RateLimitInfo) => {
      const key = `${info.status}|${info.resetsAt}|${info.utilization}`;
      if (key === lastUsage) {
        return;
      }
      lastUsage = key;
      void this.store
        .setWorkerUsage(worker.id, { status: info.status, resetsAt: info.resetsAt, utilization: info.utilization, limitType: info.limitType, at: nowIso(), source: 'claude-stream' })
        .catch(() => undefined);
    };

    let outcome: CliRunOutcome;
    try {
      outcome = await this.runCli({
        worker,
        task: current,
        store: this.store,
        prompt,
        extraArgs,
        sessionId: resume ? plan.sessionId : undefined,
        effort,
        model,
        signal: attemptController.signal,
        logFile,
        verifyWithGit: this.verifyWithGit,
        resolveOptions: this.resolveOptions,
        onActivity: (text) => buffered.push(text),
        onProgress: (p) => {
          progress = p;
        },
        pathGuard,
        onRateLimit,
        onSpawn: (pid) => {
          // Remember the worker program so it can be stopped if this window dies while it is still running.
          void this.store
            .mutateTask(task.id, (t) => {
              if (t.status === 'IN_PROGRESS' && t.runner?.pid === process.pid) {
                t.runner = { ...t.runner, childPid: pid, childStartedAt: nowIso() };
              }
            })
            .catch(() => undefined);
        },
      });
    } finally {
      clearInterval(watcher);
      clearInterval(flusher);
      flush();
      signal.removeEventListener('abort', onOuterAbort);
    }
    if (stoppedByPause && !signal.aborted) {
      outcome.stoppedByPause = true;
    }
    if (outcome.verifiedByGit && (await this.othersRanDuring(task.id, startedAt))) {
      // Other workers were editing the same workspace, so the git diff cannot be attributed to this task alone.
      outcome.changedFiles = outcome.reportedChangedFiles.length ? outcome.reportedChangedFiles : outcome.changedFiles;
      outcome.verifiedByGit = false;
      outcome.warnings.push('다른 작업이 동시에 진행되어 git 변경 검증 대신 워커가 보고한 파일 목록을 사용했습니다.');
    }
    return outcome;
  }

  /** Reader level and project purpose from the config, for the worker prompt. */
  private async readerInfo(): Promise<{ audience: ReturnType<typeof audienceOf>; purpose: string }> {
    const config = (await this.store.tryLoadConfig()).config;
    return { audience: audienceOf(config), purpose: purposeOf(config) };
  }

  /**
   * True when another task's worker ran at any moment since `sinceIso` — including one that started and finished
   * entirely while this worker ran — so the git diff of this run may contain its changes too.
   */
  private async othersRanDuring(taskId: string, sinceIso: string): Promise<boolean> {
    try {
      const state = await this.store.readState();
      const since = Date.parse(sinceIso);
      return state.tasks.some(
        (t) =>
          t.id !== taskId &&
          (t.status === 'IN_PROGRESS' ||
            t.attempts.some((a) => a.outcome === 'RUNNING' || (a.endedAt !== undefined && Date.parse(a.endedAt) >= since))),
      );
    } catch {
      return true; // unsure: do not claim the diff belongs to this task alone
    }
  }

  private async finish(taskId: string, outcome: CliRunOutcome, totals: LadderTotals, fromText = false): Promise<void> {
    const task = await this.store.getTask(taskId);
    if (!task || isFinalStatus(task.status)) {
      return;
    }
    const output = outcome.output;
    const notes = [
      output?.notes,
      fromText ? '워커가 정해진 JSON 형식으로 답하지 않아, 답변 원문을 요약으로 사용했습니다. 결과를 직접 확인하세요.' : undefined,
      ...outcome.warnings,
    ]
      .filter(Boolean)
      .join('\n');
    await this.store.completeTask(taskId, 'DONE', {
      summary: fromText ? outcome.textFallback ?? '' : output?.summary ?? '',
      changedFiles: outcome.changedFiles,
      notes: notes || undefined,
      reportedChangedFiles: outcome.reportedChangedFiles,
      verifiedByGit: outcome.verifiedByGit,
      unverifiedCommands: outcome.unverifiedCommands?.length ? outcome.unverifiedCommands : undefined,
      exitCode: outcome.process?.exitCode,
      costUsd: totals.costUsd,
      tokens: totals.tokens,
      sessionId: outcome.parsed.sessionId,
      logFile: this.lastLogFile(task),
      source: 'cli',
    });
    this.log(`작업 ${taskId} 완료 (${task.workerId})`);
    this.onChange();
    await this.runChecksFor(taskId);
  }

  private lastLogFile(task: Task): string | undefined {
    return [...task.attempts].reverse().find((a) => a.logFile)?.logFile;
  }

  private async finalFail(
    taskId: string,
    kind: FailureKind,
    message: string,
    totals: LadderTotals,
    outcome?: CliRunOutcome,
    exhausted = false,
  ): Promise<void> {
    const task = await this.store.getTask(taskId);
    if (!task || isFinalStatus(task.status)) {
      return;
    }
    let reason = kind === 'WORKER_FAILED' ? describeFailure(kind) : describeFailure(kind, message);
    if (exhausted && !reason.includes('최대 시도')) {
      reason += ' 자동 재시도와 대체 워커로도 해결하지 못했습니다.';
    }
    if (message.includes('최대 시도 횟수')) {
      reason = message;
    }
    await this.store.completeTask(taskId, 'FAILED', {
      summary: kind === 'WORKER_FAILED' ? outcome?.output?.summary ?? message : reason,
      changedFiles: outcome?.changedFiles ?? [],
      notes: [outcome?.output?.notes, ...(outcome?.warnings ?? [])].filter(Boolean).join('\n') || undefined,
      reportedChangedFiles: outcome?.reportedChangedFiles,
      verifiedByGit: outcome?.verifiedByGit,
      failure: kind,
      failureReason: reason,
      exitCode: outcome?.process?.exitCode,
      costUsd: totals.costUsd,
      tokens: totals.tokens,
      sessionId: outcome?.parsed.sessionId,
      rawOutputTail: tail(outcome?.process?.stderr) ?? tail(outcome?.process?.stdout),
      logFile: this.lastLogFile(task),
      source: 'cli',
    });
    this.log(`작업 ${taskId} 최종 실패 (${kind}): ${reason}`);
    this.onChange();
  }

  // ----- after-task checks (hooks) ---------------------------------------------------

  /** Runs the pending checks of one DONE task in this process (no-op if another process has them). */
  async runChecksFor(taskId: string): Promise<void> {
    if (this.checksRunning.has(taskId)) {
      return;
    }
    const checksController = new AbortController();
    this.checksRunning.set(taskId, checksController);
    try {
      const claimed = await this.store.claimChecks(taskId, { pid: process.pid, host: this.host, startedAt: nowIso() });
      if (!claimed) {
        return;
      }
      this.onChange();
      const config = (await this.store.tryLoadConfig()).config;
      const hooks = applicableHooks(config, claimed);
      const logFile = path.join(this.store.logsDir, `${taskId}-checks.log`);
      const results = [];
      for (const hook of hooks) {
        if (checksController.signal.aborted) {
          results.push({ hookId: hook.id, name: hook.name, ok: false, exitCode: null, durationMs: 0, error: '중지됨' });
          continue;
        }
        this.log(`작업 ${taskId}: 검증 훅 "${hook.name}" 실행`);
        results.push(await runHook(hook, this.store, claimed, { logFile, signal: checksController.signal }));
      }
      const status = hooks.length === 0 ? 'skipped' : results.every((r) => r.ok) ? 'passed' : 'failed';
      await this.store.completeChecks(taskId, { status, results, startedAt: claimed.checks?.startedAt });
      this.log(`작업 ${taskId}: 검증 ${status === 'passed' ? '통과' : status === 'failed' ? '실패' : '대상 없음'}`);
      this.onChange();
    } catch (error) {
      this.log(`작업 ${taskId} 검증 훅 실행 오류: ${errorMessage(error)}`);
      await this.store
        .completeChecks(taskId, { status: 'failed', results: [{ hookId: '-', name: '검증 실행', ok: false, exitCode: null, durationMs: 0, error: errorMessage(error) }] })
        .catch(() => undefined);
    } finally {
      this.checksRunning.delete(taskId);
    }
  }

  /** Runs checks of tasks finished by chat/queue workers (result files, submit_task_result). */
  async runPendingChecks(state?: TeamState): Promise<void> {
    const s = state ?? (await this.store.readState());
    const pending = s.tasks.filter(
      (t) =>
        t.status === 'DONE' &&
        t.checks &&
        (t.checks.status === 'pending' || (t.checks.status === 'running' && (!t.checks.runner || !isProcessAlive(t.checks.runner.pid)))),
    );
    for (const task of pending) {
      await this.runChecksFor(task.id);
    }
  }

  // ----- waiting tasks (usage limit reset / "stop all" lifted) ---------------------------

  /**
   * Restarts CLI tasks whose wait is over, and starts tasks a background team lead handed over ('host').
   * Safe to call from several processes at once.
   */
  async resumeWaitingTasks(options: { force?: boolean; taskIds?: string[] } = {}): Promise<string[]> {
    if (this.resuming) {
      return [];
    }
    if (this.deferCli) {
      // Never run here; a forced resume ("다시 시작") is handed to the extension right away.
      if (options.force) {
        await this.handOverForced(options.taskIds);
      }
      return [];
    }
    this.resuming = true;
    try {
      const state = await this.refreshRuntime();
      if (state.control.paused) {
        return [];
      }
      const now = Date.now();
      const due = state.tasks.filter(
        (t) =>
          t.status === 'PENDING' &&
          t.workerMode === 'cli' &&
          t.waitingFor &&
          (!options.taskIds || options.taskIds.includes(t.id)) &&
          (options.force || t.waitingFor === 'paused' || !t.waitingUntil || Date.parse(t.waitingUntil) <= now) &&
          // Waiting for its turn: only once no running task may edit the same files (checked again before it runs).
          (t.waitingFor !== 'conflict' || runSlotBlockers(state, t).length === 0),
      );
      const resumed: string[] = [];
      for (const task of due) {
        const claimed = await this.store.claimForResume(task.id, { pid: process.pid, host: this.host, startedAt: nowIso() }, options.force);
        if (!claimed) {
          continue;
        }
        if (options.force) {
          await this.store.clearWorkerPause(claimed.workerId);
          await this.refreshRuntime();
        }
        // A task that never ran (handed over by a background lead, parked by "stop all", or waiting for its turn) gets its normal first attempt.
        const fresh = !claimed.attempts.length;
        const lastWorker = claimed.attempts[claimed.attempts.length - 1]?.workerId;
        this.log(fresh ? `작업 ${task.id}를 시작합니다(${claimed.workerId}).` : `작업 ${task.id}를 이어서 진행합니다(${claimed.workerId}).`);
        this.startCliTask(task.id, fresh ? undefined : { workerId: claimed.workerId, kind: lastWorker === claimed.workerId ? 'retry' : 'reroute' });
        resumed.push(task.id);
      }
      if (resumed.length) {
        this.onChange();
      }
      return resumed;
    } finally {
      this.resuming = false;
    }
  }

  /** Background lead: a forced resume of waiting tasks becomes a 'host' wait the extension starts at once. */
  private async handOverForced(taskIds?: string[]): Promise<void> {
    const state = await this.refreshRuntime();
    if (state.control.paused) {
      return;
    }
    const due = state.tasks.filter((t) => t.status === 'PENDING' && t.workerMode === 'cli' && t.waitingFor && t.waitingFor !== 'host' && (!taskIds || taskIds.includes(t.id)));
    for (const task of due) {
      if (task.waitingFor === 'quota') {
        await this.store.clearWorkerPause(task.workerId);
      }
      await this.store.markWaiting(task.id, 'host', undefined, 'VS Code의 Agent Teams가 곧 이어서 실행합니다.');
    }
    if (due.length) {
      this.onChange();
    }
  }

  // ----- queue / chat workers ------------------------------------------------------

  /** Moves a task to a queue worker; the chat runner or a manual trigger picks it up. */
  async assignToQueue(taskId: string, worker: WorkerConfig): Promise<void> {
    await this.store.mutateTask(taskId, (t) => {
      t.status = 'PENDING';
      t.workerId = worker.id;
      t.workerMode = 'queue';
      t.runner = undefined;
      t.chat = undefined;
      t.slotHeldAt = undefined; // the chat runner takes the turn again when it picks the task up
      t.waitingFor = undefined;
      t.waitingUntil = undefined;
    });
    this.log(`작업 ${taskId}를 대기열 워커 ${worker.id}에게 넘겼습니다.`);
    this.onChange();
  }

  /**
   * A queue/chat worker could not deliver (chat send failed, timed out). Records the failed
   * attempt and reroutes to the next fallback worker, or fails the task.
   */
  async handleQueueFailure(taskId: string, kind: FailureKind, message: string): Promise<Task | undefined> {
    const task = await this.store.mutateTask(taskId, (t) => {
      if (isFinalStatus(t.status)) {
        return;
      }
      const attempt = [...t.attempts].reverse().find((a) => a.outcome === 'RUNNING');
      const endedAt = nowIso();
      if (attempt) {
        attempt.outcome = 'FAILED';
        attempt.endedAt = endedAt;
        attempt.durationMs = Date.parse(endedAt) - Date.parse(attempt.startedAt);
        attempt.failure = kind;
        attempt.message = message;
      } else {
        t.attempts.push({ workerId: t.workerId, kind: t.attempts.length ? 'reroute' : 'initial', startedAt: t.startedAt ?? endedAt, endedAt, outcome: 'FAILED', failure: kind, message });
      }
      t.runner = undefined;
      t.chat = undefined;
      t.slotHeldAt = undefined;
    });
    if (!task || isFinalStatus(task.status)) {
      return task;
    }
    const config = await this.store.loadConfig();
    await this.refreshRuntime();
    const original = config.workers.find((w) => w.id === task.originalWorkerId);
    const maxAttempts = original?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const fallback = countedAttempts(task) < maxAttempts ? this.pickFallback(config, task) : undefined;
    if (!fallback) {
      await this.finalFail(taskId, kind, message, {}, undefined, true);
      return this.store.getTask(taskId);
    }
    this.log(`작업 ${taskId}: ${task.workerId} 실패(${kind}) → ${fallback.id}로 다시 보냅니다.`);
    if (fallback.mode === 'queue') {
      await this.assignToQueue(taskId, fallback);
    } else {
      await this.launchCli(taskId, { workerId: fallback.id, kind: 'reroute' });
    }
    return this.store.getTask(taskId);
  }

  // ----- waiting ---------------------------------------------------------------------

  /**
   * Polls until the task is DONE/FAILED (and its after-task checks finished) or the timeout passes.
   * Result files from chat workers are ingested on every tick, so this works even when VS Code is closed.
   */
  async waitFor(
    taskId: string,
    timeoutMs: number,
    options: { signal?: AbortSignal; onTick?: (task: Task, elapsedMs: number) => void; intervalMs?: number } = {},
  ): Promise<Task | undefined> {
    const started = Date.now();
    const interval = options.intervalMs ?? 1000;
    let tick = 0;
    for (;;) {
      await this.store.ingestResultFiles().catch(() => undefined);
      if (tick % 10 === 0) {
        await this.recoverForeignOrphans().catch(() => undefined);
        await this.resumeWaitingTasks().catch(() => undefined);
      }
      let task = await this.store.getTask(taskId);
      // A background lead's server would be stopped with the lead, so it leaves the checks to the extension.
      if (!this.deferCli && task?.status === 'DONE' && task.checks && (task.checks.status === 'pending' || task.checks.status === 'running')) {
        await this.runChecksFor(taskId).catch(() => undefined);
        task = await this.store.getTask(taskId);
      }
      const checksBusy = !!task?.checks && (task.checks.status === 'pending' || task.checks.status === 'running');
      if (!task || (isFinalStatus(task.status) && !checksBusy)) {
        return task;
      }
      const elapsed = Date.now() - started;
      if (elapsed >= timeoutMs || options.signal?.aborted) {
        return task;
      }
      options.onTick?.(task, elapsed);
      await this.sleep(Math.min(interval, Math.max(50, timeoutMs - elapsed)));
      tick++;
    }
  }

  /** Fails CLI tasks whose runner process died (never touches tasks running in this process). */
  private async recoverForeignOrphans(): Promise<void> {
    const state = await this.store.readState();
    if (state.tasks.some((t) => t.status === 'IN_PROGRESS' && t.runner && t.runner.pid !== process.pid && !isProcessAlive(t.runner.pid))) {
      await this.store.recoverOrphans();
    }
  }
}
