import { z } from 'zod';

// ---------------------------------------------------------------------------
// Worker configuration (.agent-team/workers.config.json)
// ---------------------------------------------------------------------------

export const WORKER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const WorkerModeSchema = z.enum(['cli', 'queue']);
export type WorkerMode = z.infer<typeof WorkerModeSchema>;

/** Thinking effort. Claude Code accepts low..max, Antigravity CLI none..max (unsupported values are mapped). */
export const EffortSchema = z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
export type Effort = z.infer<typeof EffortSchema>;
/** 'conflict': another running task may edit the same files (overlapping allowed paths), so this one waits its turn. */
export type WaitingFor = 'quota' | 'paused' | 'host' | 'conflict';
export type LeadEngine = 'copilot' | 'claude-code';

/** Chat adapters that can push a task into another extension's chat panel. */
export const ChatAdapterSchema = z.enum(['antigravity', 'none']);
export type ChatAdapterId = z.infer<typeof ChatAdapterSchema>;

export const CliConfigSchema = z
  .object({
    command: z.string().min(1, 'cliConfig.command(실행할 프로그램)를 입력하세요.'),
    args: z.array(z.string()).default([]),
    timeoutMs: z.number().int().positive().optional(),
    cwd: z.string().optional(),
    env: z.record(z.string(), z.string()).optional(),
    /** Appended when continuing a previous session, e.g. ["-r", "{{session_id}}"]. */
    resumeArgs: z.array(z.string()).optional(),
    /** Appended when the orchestrator asks for an effort level, e.g. ["--effort", "{{effort}}"]. */
    effortArgs: z.array(z.string()).optional(),
    /** Appended when the worker has a model set, e.g. ["--model", "{{model}}"]. */
    modelArgs: z.array(z.string()).optional(),
    /** Appended when a run was blocked by missing permissions (one recovery attempt). */
    permissionArgs: z.array(z.string()).optional(),
  })
  .loose();
export type CliConfig = z.infer<typeof CliConfigSchema>;

export const QueueConfigSchema = z
  .object({
    notifyOnDispatch: z.boolean().optional(),
    chatAdapter: ChatAdapterSchema.optional(),
    /** How long a chat/queue worker may take before the task is rerouted (chat adapters only). */
    timeoutMs: z.number().int().positive().optional(),
  })
  .loose();
export type QueueConfig = z.infer<typeof QueueConfigSchema>;

export const WorkerConfigSchema = z
  .object({
    id: z.string().regex(WORKER_ID_PATTERN, '워커 ID는 영문/숫자로 시작하고 영문, 숫자, 점(.), 밑줄(_), 하이픈(-)만 쓸 수 있습니다.'),
    name: z.string().min(1, '이름을 입력하세요.'),
    enabled: z.boolean().default(true),
    mode: WorkerModeSchema,
    role: z.string().default(''),
    allowedPaths: z.array(z.string()).default([]),
    fallbackWorkers: z.array(z.string()).default([]),
    maxAttempts: z.number().int().min(1).max(5).optional(),
    /**
     * CLI workers: model name passed through cliConfig.modelArgs (e.g. "sonnet", "opus").
     * Antigravity chat workers: the model the user wants — only checked against the model the chat really used.
     */
    model: z.string().optional(),
    /** Default thinking effort when the orchestrator does not ask for one. */
    effort: EffortSchema.optional(),
    /**
     * Claude Code only: block edits outside allowedPaths with Claude Code's own permission rules (default on).
     * false = only tell the worker (old behaviour).
     */
    enforceAllowedPaths: z.boolean().optional(),
    /** Short tags of what this worker is good at (e.g. "디자인", "테스트") — a hint for the orchestrator. */
    strengths: z.array(z.string().max(40)).max(10).optional(),
    cliConfig: CliConfigSchema.optional(),
    queueConfig: QueueConfigSchema.optional(),
  })
  .loose()
  .superRefine((worker, ctx) => {
    if (worker.mode === 'cli' && !worker.cliConfig) {
      ctx.addIssue({ code: 'custom', path: ['cliConfig'], message: 'cli 모드 워커에는 cliConfig.command(실행할 프로그램)가 필요합니다.' });
    }
  });
export type WorkerConfig = z.infer<typeof WorkerConfigSchema>;

/** A check that runs after a task finishes (e.g. `npm test`). Only the user (or a proposal the user approved) adds these. */
export const HookConfigSchema = z
  .object({
    id: z.string().regex(WORKER_ID_PATTERN, '검증 훅 ID는 영문/숫자로 시작하고 영문, 숫자, 점(.), 밑줄(_), 하이픈(-)만 쓸 수 있습니다.'),
    name: z.string().min(1, '검증 훅 이름을 입력하세요.'),
    enabled: z.boolean().default(true),
    event: z.enum(['afterTask']).default('afterTask'),
    command: z.string().min(1, '검증 훅의 실행할 프로그램(command)을 입력하세요.'),
    args: z.array(z.string()).default([]),
    /** Only for tasks of these workers (empty = all workers). */
    workers: z.array(z.string()).default([]),
    /** Only when a changed file matches one of these globs (empty = always). */
    paths: z.array(z.string()).default([]),
    timeoutMs: z.number().int().positive().optional(),
    cwd: z.string().optional(),
  })
  .loose();
export type HookConfig = z.infer<typeof HookConfigSchema>;

export const WorkersConfigSchema = z
  .object({
    version: z.number().default(1),
    /**
     * The team lead. engine: who runs it — 'copilot' (default, the Copilot chat "Orchestrator" agent) or
     * 'claude-code' (Agent Teams runs Claude Code in the background, read-only). model/effort: Claude Code only.
     */
    orchestrator: z
      .object({
        id: z.string(),
        role: z.string(),
        engine: z.enum(['copilot', 'claude-code']).optional(),
        model: z.string().optional(),
        effort: EffortSchema.optional(),
      })
      .loose()
      .optional(),
    /** Who reads the team's reports and proposals ("설명 눈높이" on the dashboard). Missing = beginner. */
    audience: z.enum(['beginner', 'developer']).optional(),
    /** "프로젝트 목적" the user writes on the dashboard ([설정 → 프로젝트]). */
    project: z.object({ purpose: z.string().max(2000).optional() }).loose().optional(),
    /**
     * The orchestrator may add paths for a single task (dispatch_task extra_allowed_paths). Missing = allowed.
     * Protected paths (.agent-team, .git, instruction files, ...) can never be granted.
     */
    orchestratorCanGrantPaths: z.boolean().optional(),
    workers: z.array(WorkerConfigSchema),
    hooks: z.array(HookConfigSchema).optional(),
  })
  .loose()
  .superRefine((config, ctx) => {
    const seen = new Set<string>();
    config.workers.forEach((worker, index) => {
      if (seen.has(worker.id)) {
        ctx.addIssue({ code: 'custom', path: ['workers', index, 'id'], message: `워커 ID '${worker.id}'가 중복되었습니다.` });
      }
      seen.add(worker.id);
    });
    const hookIds = new Set<string>();
    (config.hooks ?? []).forEach((hook, index) => {
      if (hookIds.has(hook.id)) {
        ctx.addIssue({ code: 'custom', path: ['hooks', index, 'id'], message: `검증 훅 ID '${hook.id}'가 중복되었습니다.` });
      }
      hookIds.add(hook.id);
    });
  });
export type WorkersConfig = z.infer<typeof WorkersConfigSchema>;

// ---------------------------------------------------------------------------
// Runtime state (.agent-team/state.json)
// ---------------------------------------------------------------------------

export const TaskStatusSchema = z.enum(['PENDING', 'IN_PROGRESS', 'DONE', 'FAILED']);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const FINAL_STATUSES: readonly TaskStatus[] = ['DONE', 'FAILED'];

export type FailureKind =
  | 'ENV_ERROR'
  | 'PERMISSION_DENIED'
  | 'EMPTY_RESPONSE'
  | 'INVALID_OUTPUT'
  | 'NOT_AVAILABLE'
  | 'TIMEOUT'
  | 'WORKER_FAILED'
  | 'CRASH'
  | 'CANCELLED'
  | 'CHAT_SEND_FAILED'
  | 'CHAT_TIMEOUT'
  | 'QUOTA_EXHAUSTED';

export type AttemptKind = 'initial' | 'retry' | 'repair' | 'reroute';

export interface TaskAttempt {
  workerId: string;
  kind: AttemptKind;
  startedAt: string;
  endedAt?: string;
  outcome: 'RUNNING' | 'DONE' | 'FAILED';
  failure?: FailureKind;
  message?: string;
  sessionId?: string;
  durationMs?: number;
  logFile?: string;
  /** Not counted against maxAttempts (usage limit reached, stopped by the user). */
  uncounted?: boolean;
}

export interface TaskTokens {
  input?: number;
  output?: number;
  thinking?: number;
  total?: number;
}

export interface TaskResult {
  summary: string;
  changedFiles: string[];
  notes?: string;
  /** What the worker itself reported, kept when git verification replaced it. */
  reportedChangedFiles?: string[];
  verifiedByGit?: boolean;
  pathViolations?: string[];
  /** Check commands the worker was not allowed to run: the result was not verified by them. */
  unverifiedCommands?: string[];
  failure?: FailureKind;
  failureReason?: string;
  exitCode?: number | null;
  durationMs?: number;
  costUsd?: number;
  tokens?: TaskTokens;
  sessionId?: string;
  rawOutputTail?: string;
  logFile?: string;
  source?: 'cli' | 'mcp' | 'result-file' | 'dashboard';
}

export interface TaskRunner {
  pid: number;
  host: 'mcp' | 'extension';
  startedAt: string;
  /** Worker program started for the task (killed with its children if the runner dies). */
  childPid?: number;
  /** When childPid started; checked before killing so a reused PID is never touched. */
  childStartedAt?: string;
}

export interface TaskChatInfo {
  adapter: ChatAdapterId;
  sentAt: string;
  mode: 'auto' | 'manual';
  briefFile: string;
  /** Antigravity conversation found in its live transcript files. */
  conversationId?: string;
  /** Model the chat actually used (from the transcript). */
  model?: string;
  /** Model the user wants this chat worker to use (worker setting; only checked, the extension cannot switch it). */
  wantedModel?: string;
  tokens?: TaskTokens;
  /** Number of agent steps so far. */
  steps?: number;
  /** Files written outside the allowed paths (seen live in the transcript). */
  pathViolations?: string[];
}

export interface HookCheckResult {
  hookId: string;
  name: string;
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  timedOut?: boolean;
  error?: string;
  outputTail?: string;
}

export interface TaskChecks {
  status: 'pending' | 'running' | 'passed' | 'failed' | 'skipped';
  results: HookCheckResult[];
  startedAt?: string;
  completedAt?: string;
  runner?: TaskRunner;
}

export interface TaskActivity {
  at: string;
  text: string;
}

/** Real progress reported by a worker (Claude Code to-do list); no estimate. */
export interface TaskProgress {
  done: number;
  total: number;
  /** The to-do item in progress. */
  current?: string;
  at: string;
}

export interface Task {
  id: string;
  title: string;
  instruction: string;
  contextFiles: string[];
  /** Worker currently responsible for the task (changes when rerouted). */
  workerId: string;
  originalWorkerId: string;
  workerMode: WorkerMode;
  /** Snapshot of the original worker's allowed paths (plus granted paths); substitutes inherit it. */
  allowedPaths: string[];
  /** Paths the orchestrator added for this task only (already included in allowedPaths). */
  grantedPaths?: string[];
  /** Why the orchestrator granted them. */
  grantReason?: string;
  status: TaskStatus;
  /** Effort used: the worker's fixed setting, else the one the orchestrator picked. */
  effort?: Effort;
  /** Model used: the worker's fixed setting, else the one the orchestrator picked from the worker's choices. */
  model?: string;
  /** Worker the model belongs to (a rerouted task does not carry it to another worker). */
  modelFor?: string;
  followupOf?: string;
  rerouteOf?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
  attempts: TaskAttempt[];
  runner?: TaskRunner;
  chat?: TaskChatInfo;
  result?: TaskResult;
  /**
   * PENDING until it can run: the worker hit its usage limit ('quota'), the user pressed "stop all" ('paused'),
   * or a background team lead dispatched it and the VS Code extension has to start it ('host'). Resumes automatically.
   */
  waitingFor?: WaitingFor;
  waitingUntil?: string;
  /** Set while the task holds its "file range" turn (no other overlapping task may run until it leaves IN_PROGRESS). */
  slotHeldAt?: string;
  /** When the orchestrator received the final result (auto-continue wakes it for undelivered results). */
  deliveredAt?: string;
  checks?: TaskChecks;
  /** Recent live activity of a CLI worker (from stream-json output) or chat worker (from its transcript). */
  activity?: TaskActivity[];
  progress?: TaskProgress;
  backlogItemId?: string;
  phaseId?: string;
}

export interface FileLock {
  path: string;
  workerId: string;
  acquiredAt: string;
  expiresAt: string;
}

// ----- backlog (goals, AI proposals, phases) ----------------------------------------

export type BacklogStatus = 'proposed' | 'approved' | 'in_progress' | 'done' | 'rejected' | 'blocked';
export type BacklogCategory = 'goal' | 'hook';
export type BacklogPriority = 'high' | 'medium' | 'low';
export type PhaseStatus = 'pending' | 'in_progress' | 'done' | 'blocked';

export interface BacklogAnalysis {
  evidence: string[];
  benefit: string;
  risk: string;
  effort: 'small' | 'medium' | 'large';
}

export interface HookProposal {
  /** agent-teams: becomes a real check after approval. copilot/claude: kept as a recommended snippet. */
  target: 'agent-teams' | 'copilot' | 'claude';
  name: string;
  command?: string;
  args?: string[];
  workers?: string[];
  paths?: string[];
  /** Native hook event (copilot/claude), e.g. PostToolUse. */
  event?: string;
  snippet?: string;
}

export interface BacklogPhase {
  id: string;
  title: string;
  goal: string;
  doneWhen: string;
  status: PhaseStatus;
  taskIds: string[];
  summary?: string;
  checkpointRef?: string;
  fixAttempts?: number;
  startedAt?: string;
  completedAt?: string;
}

export interface BacklogItem {
  id: string;
  title: string;
  detail: string;
  category: BacklogCategory;
  status: BacklogStatus;
  source: 'user' | 'ai';
  priority: BacklogPriority;
  order: number;
  analysis?: BacklogAnalysis;
  /** Plain-language explanation for users who do not code (from the team lead or [쉽게 풀어 보기]). */
  plain?: string;
  hook?: HookProposal;
  phases: BacklogPhase[];
  taskIds: string[];
  note?: string;
  checkpointRef?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
}

export interface WorkerPause {
  until: string;
  since: string;
  reason: string;
}

/** One usage window of a worker (e.g. Antigravity "Gemini Models" 5h). */
export interface UsageBucket {
  group: string;
  window: string;
  /** 0..1 */
  remaining: number;
  resetAt?: string;
}

/**
 * Latest usage-limit info of a worker: Claude Code stream-json rate_limit_event ('claude-stream'),
 * or Antigravity `agy usage --json` ('agy-usage').
 */
export interface WorkerUsage {
  status: 'allowed' | 'allowed_warning' | 'rejected';
  resetsAt?: string;
  /** Used fraction 0..1. */
  utilization?: number;
  limitType?: string;
  at: string;
  source?: 'claude-stream' | 'agy-usage';
  /** All windows of the worker's model group (agy-usage). */
  buckets?: UsageBucket[];
}

export interface OrchestratorCall {
  tool: string;
  startedAt: string;
  pid: number;
}

export interface OrchestratorHeartbeat {
  lastCallAt?: string;
  lastTool?: string;
  calls: Record<string, OrchestratorCall>;
}

export interface ControlState {
  paused: boolean;
  pausedAt?: string;
  reason?: string;
}

export interface AutoContinueState {
  /** When auto-continue was last turned on: older undelivered results do not wake the orchestrator. */
  enabledAt?: string;
  lastWakeAt?: string;
  lastWakeReason?: string;
  day?: string;
  wakesToday: number;
  wakeTimes: string[];
  noProgressCount: number;
  lastFingerprint?: string;
  lastPhaseKey?: string;
  stoppedReason?: string;
}

export interface TeamState {
  version: 1;
  tasks: Task[];
  locks: FileLock[];
  updatedAt: string;
  backlog: BacklogItem[];
  workerPauses: Record<string, WorkerPause>;
  workerUsage: Record<string, WorkerUsage>;
  orchestrator: OrchestratorHeartbeat;
  control: ControlState;
  autoContinue: AutoContinueState;
}

// ----- worker rules (.agent-team/worker-rules.json) ----------------------------------

export interface WorkerRule {
  id: string;
  /** Worker ID, or "*" for every worker. */
  workerId: string;
  rule: string;
  reason: string;
  evidenceTaskIds: string[];
  source: 'copilot' | 'user';
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Worker result format ({ status, summary, changed_files, notes })
// ---------------------------------------------------------------------------

export interface WorkerOutput {
  status: 'DONE' | 'FAILED';
  summary: string;
  changed_files: string[];
  notes?: string;
}

/**
 * Number of the attempt a worker is (or was last) working on, 1-based. Sent to chat/queue workers with the task so
 * a late result of an attempt that was already handed to another worker can be recognised and ignored.
 */
export function attemptNumber(task: Pick<Task, 'attempts'>): number {
  for (let i = task.attempts.length - 1; i >= 0; i--) {
    if (task.attempts[i].outcome === 'RUNNING') {
      return i + 1;
    }
  }
  return Math.max(1, task.attempts.length);
}

/** Shape of `.agent-team/results/<taskId>.json` written by chat/queue workers. */
export const ResultFileSchema = z
  .object({
    task_id: z.string().optional(),
    /** Attempt number from the brief; a result of an older attempt (task handed to another worker) is ignored. */
    attempt: z.union([z.number(), z.string()]).optional(),
    status: z.string(),
    summary: z.string(),
    changed_files: z.array(z.string()).optional(),
    notes: z.string().optional(),
  })
  .loose();
