import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import * as crypto from 'crypto';
import * as jsonc from 'jsonc-parser';
import {
  attemptNumber,
  ResultFileSchema,
  WorkersConfigSchema,
  type AutoContinueState,
  type Effort,
  type FileLock,
  type Task,
  type TaskAttempt,
  type TaskChecks,
  type TaskResult,
  type TaskRunner,
  type TaskStatus,
  type TeamState,
  type WorkerConfig,
  type WaitingFor,
  type WorkersConfig,
} from './types';
import { buildDefaultWorkersConfig } from './templates';
import { findViolations, normalizeRelPath, pathsOverlap } from './paths';
import { applicableHooks } from './hooks';
import { killOrphanTree } from './processKill';

export const AGENT_DIR_NAME = '.agent-team';
export const DEFAULT_LOCK_TTL_MS = 30 * 60_000;

const STATE_LOCK_STALE_MS = 15_000;
const STATE_LOCK_TIMEOUT_MS = 70_000;
/** Even a live owner cannot hold the state lock this long: its pid was probably reused by another program. */
const STATE_LOCK_HARD_STALE_MS = 60_000;
const PARTIAL_RESULT_GRACE_MS = 10_000;
const STATE_BACKUP_INTERVAL_MS = 5_000;
const MAX_ACTIVITY = 20;
/** An orchestrator tool call older than this is considered abandoned (the longest wait is 600s). */
const STALE_CALL_MS = 15 * 60_000;
const RETRYABLE_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENOTEMPTY']);

const AGENT_DIR_GITIGNORE = [
  '# Agent Teams 런타임 파일 (workers.config.json은 팀과 공유해도 됩니다)',
  '# inbox/와 results/*.json은 채팅창 AI가 읽고 써야 해서 일부러 제외하지 않습니다.',
  'state.json',
  'state.json.bak',
  'state.corrupt-*.json',
  'worker-rules.corrupt-*.json',
  'trash/',
  'logs/',
  'results/processed/',
  '*.invalid.json',
  'tmp/',
  '*.lock',
  '*.tmp',
  '',
].join('\n');

export type Logger = (message: string) => void;

export function nowIso(): string {
  return new Date().toISOString();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Failure reason of a CLI task whose runner process died (VS Code window reloaded, MCP server restarted). */
export const ORPHAN_REASON = '작업을 실행하던 프로세스가 종료되어 중단되었습니다(VS Code나 MCP 서버가 다시 시작된 경우). 다시 맡겨 주세요.';

/** A task cut off this way is resumed automatically when it was running recently — at most twice. */
export const ORPHAN_RESUME_WINDOW_MS = 30 * 60_000;
export const ORPHAN_RESUME_MAX = 2;

export function shouldAutoResumeOrphan(task: Task, now: number, paused: boolean): boolean {
  if (paused || task.workerMode !== 'cli' || task.status !== 'FAILED' || task.result?.failureReason !== ORPHAN_REASON) {
    return false;
  }
  const cut = task.attempts.filter((a) => a.failure === 'CRASH' && a.message === ORPHAN_REASON);
  const last = task.attempts[task.attempts.length - 1];
  const startedAt = Date.parse(last?.startedAt ?? '');
  return cut.length > 0 && cut.length <= ORPHAN_RESUME_MAX && !isNaN(startedAt) && now - startedAt <= ORPHAN_RESUME_WINDOW_MS;
}

export function isProcessAlive(pid: number | undefined): boolean {
  if (!pid || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === 'EPERM';
  }
}

export function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Maps the many ways workers spell success/failure onto DONE / FAILED. */
export function normalizeWorkerStatus(value: unknown): 'DONE' | 'FAILED' | undefined {
  if (typeof value === 'boolean') {
    return value ? 'DONE' : 'FAILED';
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const v = value.trim().toLowerCase();
  if (['done', 'success', 'succeeded', 'completed', 'complete', 'ok', 'pass', 'passed', '완료', '성공'].includes(v)) {
    return 'DONE';
  }
  if (['failed', 'fail', 'failure', 'error', 'blocked', 'incomplete', '실패'].includes(v)) {
    return 'FAILED';
  }
  return undefined;
}

export class ConfigError extends Error {
  constructor(
    message: string,
    readonly filePath: string,
  ) {
    super(message);
    this.name = 'ConfigError';
  }
}

// ---------------------------------------------------------------------------
// Low-level file helpers
// ---------------------------------------------------------------------------

async function withFsRetry<T>(fn: () => Promise<T>, attempts = 8): Promise<T> {
  let delay = 20;
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (error) {
      if (i >= attempts - 1 || !RETRYABLE_FS_CODES.has(errorCode(error) ?? '')) {
        throw error;
      }
      await sleep(delay);
      delay = Math.min(delay * 2, 300);
    }
  }
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export async function readTextFile(file: string): Promise<string | undefined> {
  try {
    return stripBom(await withFsRetry(() => fsp.readFile(file, 'utf8')));
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

export async function writeFileAtomic(file: string, text: string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const handle = await fsp.open(tmp, 'w');
  try {
    await handle.writeFile(text, 'utf8');
    // Flush to disk before the rename so a power cut cannot leave an empty or half-written file behind.
    await handle.sync().catch(() => undefined);
  } finally {
    await handle.close();
  }
  try {
    // Windows refuses to replace a file another process (reader, antivirus) has open: keep trying for ~8s.
    await withFsRetry(() => fsp.rename(tmp, file), 30);
  } catch (error) {
    await fsp.rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

const inProcessQueues = new Map<string, Promise<unknown>>();

/**
 * Cross-process mutex backed by an exclusively created lock file, plus an in-process
 * queue so concurrent callers in the same process wait in order instead of spinning.
 */
export async function withFileLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
  const previous = inProcessQueues.get(lockPath) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => (release = resolve));
  const chained = previous.then(() => current);
  inProcessQueues.set(lockPath, chained);
  await previous.catch(() => undefined);
  try {
    const token = await acquireLockFile(lockPath);
    try {
      return await fn();
    } finally {
      await releaseLockFile(lockPath, token);
    }
  } finally {
    release();
    if (inProcessQueues.get(lockPath) === chained) {
      inProcessQueues.delete(lockPath);
    }
  }
}

interface LockOwner {
  pid?: number;
  token?: string;
}

async function readLockOwner(lockPath: string): Promise<LockOwner | undefined> {
  try {
    const data = JSON.parse(await fsp.readFile(lockPath, 'utf8')) as LockOwner;
    return data && typeof data === 'object' ? data : undefined;
  } catch {
    return undefined;
  }
}

/** Removes the lock only when it is still ours: a lock taken over after a stall must not be deleted by the old owner. */
async function releaseLockFile(lockPath: string, token: string): Promise<void> {
  const owner = await readLockOwner(lockPath);
  if (owner && owner.token !== undefined && owner.token !== token) {
    return;
  }
  await fsp.rm(lockPath, { force: true }).catch(() => undefined);
}

/**
 * A lock is abandoned when it is older than STATE_LOCK_STALE_MS and its owner process is gone,
 * or when it is older than STATE_LOCK_HARD_STALE_MS no matter what (the pid may have been reused).
 */
export function isLockStale(ageMs: number, ownerPid: number | undefined, alive: (pid: number | undefined) => boolean = isProcessAlive): boolean {
  if (ageMs > STATE_LOCK_HARD_STALE_MS) {
    return true;
  }
  return ageMs > STATE_LOCK_STALE_MS && !alive(ownerPid);
}

async function acquireLockFile(lockPath: string): Promise<string> {
  await fsp.mkdir(path.dirname(lockPath), { recursive: true });
  const token = crypto.randomBytes(8).toString('hex');
  const start = Date.now();
  let delay = 10;
  for (;;) {
    try {
      const handle = await fsp.open(lockPath, 'wx');
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now(), token }));
      } finally {
        await handle.close();
      }
      return token;
    } catch (error) {
      const code = errorCode(error);
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') {
        throw error;
      }
      try {
        const stat = await fsp.stat(lockPath);
        const age = Date.now() - stat.mtimeMs;
        if (age > STATE_LOCK_STALE_MS) {
          const owner = await readLockOwner(lockPath);
          if (isLockStale(age, owner?.pid)) {
            await fsp.rm(lockPath, { force: true });
            continue;
          }
        }
      } catch {
        continue;
      }
      if (Date.now() - start > STATE_LOCK_TIMEOUT_MS) {
        throw new Error(`Agent Teams 상태 파일 잠금을 얻지 못했습니다(다른 프로그램이 사용 중): ${lockPath}`);
      }
      await sleep(delay + Math.random() * delay);
      delay = Math.min(delay * 2, 150);
    }
  }
}

// ---------------------------------------------------------------------------
// Config parsing / validation
// ---------------------------------------------------------------------------

function offsetToLineCol(text: string, offset: number): { line: number; col: number } {
  const before = text.slice(0, offset).split(/\r?\n/);
  return { line: before.length, col: before[before.length - 1].length + 1 };
}

function issuePath(segments: readonly PropertyKey[]): string {
  return segments.reduce<string>((acc, seg) => (typeof seg === 'number' ? `${acc}[${seg}]` : acc ? `${acc}.${String(seg)}` : String(seg)), '');
}

export function validateWorkersConfig(data: unknown, filePath: string): WorkersConfig {
  const parsed = WorkersConfigSchema.safeParse(data);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 6)
      .map((issue) => `- ${issuePath(issue.path) || '(전체)'}: ${issue.message}`)
      .join('\n');
    throw new ConfigError(`워커 설정 내용에 문제가 있습니다.\n${details}`, filePath);
  }
  return parsed.data;
}

export function parseWorkersConfig(text: string, filePath: string): WorkersConfig {
  const errors: jsonc.ParseError[] = [];
  const data = jsonc.parse(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length > 0) {
    const first = errors[0];
    const { line, col } = offsetToLineCol(text, first.offset);
    throw new ConfigError(
      `워커 설정 파일(workers.config.json) ${line}번째 줄 ${col}번째 글자 근처에 JSON 문법 오류가 있습니다 (${jsonc.printParseErrorCode(first.error)}). 파일을 고친 뒤 저장하세요.`,
      filePath,
    );
  }
  return validateWorkersConfig(data, filePath);
}

export function serializeConfig(config: WorkersConfig): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// State normalization
// ---------------------------------------------------------------------------

function emptyAutoContinue(): AutoContinueState {
  return { wakesToday: 0, wakeTimes: [], noProgressCount: 0 };
}

function emptyState(): TeamState {
  return {
    version: 1,
    tasks: [],
    locks: [],
    updatedAt: nowIso(),
    backlog: [],
    workerPauses: {},
    workerUsage: {},
    orchestrator: { calls: {} },
    control: { paused: false },
    autoContinue: emptyAutoContinue(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeState(raw: unknown): TeamState {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<TeamState>;
  const tasks = Array.isArray(obj.tasks) ? obj.tasks : [];
  const orchestrator: Record<string, unknown> = isRecord(obj.orchestrator) ? obj.orchestrator : {};
  const control: Record<string, unknown> = isRecord(obj.control) ? obj.control : {};
  const auto: Record<string, unknown> = isRecord(obj.autoContinue) ? obj.autoContinue : {};
  return {
    version: 1,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : nowIso(),
    locks: Array.isArray(obj.locks) ? obj.locks.filter((l) => l && typeof l.path === 'string') : [],
    tasks: tasks
      .filter((t): t is Task => !!t && typeof t.id === 'string')
      .map((t) => ({
        ...t,
        contextFiles: Array.isArray(t.contextFiles) ? t.contextFiles : [],
        allowedPaths: Array.isArray(t.allowedPaths) ? t.allowedPaths : [],
        attempts: Array.isArray(t.attempts) ? t.attempts : [],
        originalWorkerId: t.originalWorkerId ?? t.workerId,
      })),
    backlog: (Array.isArray(obj.backlog) ? obj.backlog : [])
      .filter((i) => !!i && typeof i.id === 'string')
      .map((i) => ({
        ...i,
        phases: Array.isArray(i.phases) ? i.phases.map((p) => ({ ...p, taskIds: Array.isArray(p.taskIds) ? p.taskIds : [] })) : [],
        taskIds: Array.isArray(i.taskIds) ? i.taskIds : [],
        order: typeof i.order === 'number' ? i.order : 0,
      })),
    workerPauses: isRecord(obj.workerPauses) ? (obj.workerPauses as TeamState['workerPauses']) : {},
    workerUsage: isRecord(obj.workerUsage) ? (obj.workerUsage as TeamState['workerUsage']) : {},
    orchestrator: {
      lastCallAt: typeof orchestrator.lastCallAt === 'string' ? orchestrator.lastCallAt : undefined,
      lastTool: typeof orchestrator.lastTool === 'string' ? orchestrator.lastTool : undefined,
      calls: isRecord(orchestrator.calls) ? (orchestrator.calls as TeamState['orchestrator']['calls']) : {},
    },
    control: {
      paused: control.paused === true,
      pausedAt: typeof control.pausedAt === 'string' ? control.pausedAt : undefined,
      reason: typeof control.reason === 'string' ? control.reason : undefined,
    },
    autoContinue: { ...emptyAutoContinue(), ...(auto as Partial<AutoContinueState>), wakeTimes: Array.isArray(auto.wakeTimes) ? (auto.wakeTimes as string[]) : [] },
  };
}

/** Removes expired worker pauses and abandoned orchestrator calls. */
function pruneRuntime(state: TeamState, now = Date.now()): void {
  for (const [id, pause] of Object.entries(state.workerPauses)) {
    if (!(Date.parse(pause.until) > now)) {
      delete state.workerPauses[id];
    }
  }
  for (const [id, call] of Object.entries(state.orchestrator.calls)) {
    if (now - Date.parse(call.startedAt) > STALE_CALL_MS || !isProcessAlive(call.pid)) {
      delete state.orchestrator.calls[id];
    }
  }
}

/** True when the worker is resting because it hit its usage limit. */
export function isWorkerPaused(state: Pick<TeamState, 'workerPauses'>, workerId: string, now = Date.now()): boolean {
  const pause = state.workerPauses[workerId];
  return !!pause && Date.parse(pause.until) > now;
}

/** Attempts that count against maxAttempts (usage limits and "stop all" are not the worker's fault). */
export function countedAttempts(task: Task): number {
  return task.attempts.filter((a) => a.outcome !== 'RUNNING' && !a.uncounted).length;
}

function pruneExpiredLocks(state: TeamState, now = Date.now()): void {
  state.locks = state.locks.filter((lock) => Date.parse(lock.expiresAt) > now);
}

function closeOpenAttempt(task: Task, outcome: 'DONE' | 'FAILED', patch: Partial<TaskAttempt> = {}): void {
  for (let i = task.attempts.length - 1; i >= 0; i--) {
    const attempt = task.attempts[i];
    if (attempt.outcome === 'RUNNING') {
      const endedAt = nowIso();
      task.attempts[i] = {
        ...attempt,
        ...patch,
        outcome,
        endedAt,
        durationMs: Date.parse(endedAt) - Date.parse(attempt.startedAt),
      };
      return;
    }
  }
}

function newTaskId(existing: Set<string>): string {
  const d = new Date();
  const date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  for (;;) {
    const id = `T-${date}-${crypto.randomBytes(3).toString('hex')}`;
    if (!existing.has(id)) {
      return id;
    }
  }
}

/**
 * Expands Windows 8.3 short names (C:\Users\FINANC~1\...) to the real long path. Worker CLIs such as
 * Claude Code treat short-name paths as suspicious and refuse to edit files under them.
 */
export function longPath(p: string): string {
  if (process.platform !== 'win32' || !p.includes('~')) {
    return p;
  }
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
}

export function isFinalStatus(status: TaskStatus): boolean {
  return status === 'DONE' || status === 'FAILED';
}

/** True when two tasks may edit the same files (an empty allowed-paths list means the whole project). */
export function tasksOverlap(a: Pick<Task, 'allowedPaths'>, b: Pick<Task, 'allowedPaths'>): boolean {
  if (!a.allowedPaths.length || !b.allowedPaths.length) {
    return true;
  }
  return a.allowedPaths.some((pa) => b.allowedPaths.some((pb) => pathsOverlap(pa, pb)));
}

/** Running tasks that hold their turn and may edit the same files as `task`. */
export function runSlotBlockers(state: Pick<TeamState, 'tasks'>, task: Task): Task[] {
  return state.tasks.filter((t) => t.id !== task.id && t.status === 'IN_PROGRESS' && !!t.slotHeldAt && tasksOverlap(t, task));
}

/**
 * The attempt number a chat/queue worker reported, when it belongs to an earlier attempt than the one now
 * running (the task was handed to another worker meanwhile). Missing or unreadable numbers are accepted.
 */
export function lateAttempt(task: Pick<Task, 'attempts' | 'status'>, reported: number | string | undefined): number | undefined {
  const n = typeof reported === 'string' ? Number.parseInt(reported, 10) : reported;
  if (n === undefined || !Number.isFinite(n) || isFinalStatus(task.status)) {
    return undefined;
  }
  return n < attemptNumber(task) ? n : undefined;
}

/** Same worker, title and instruction, not finished yet: a repeated dispatch of the same work. */
function findDuplicate(state: Pick<TeamState, 'tasks'>, input: CreateTaskInput): Task | undefined {
  const title = input.title.trim();
  return state.tasks.find(
    (t) =>
      !isFinalStatus(t.status) &&
      t.originalWorkerId === input.worker.id &&
      t.title === title &&
      t.instruction === input.instruction &&
      (t.model ?? '') === (input.model ?? '') &&
      (t.effort ?? '') === (input.effort ?? '') &&
      (t.followupOf ?? '') === (input.followupOf ?? '') &&
      (t.rerouteOf ?? '') === (input.rerouteOf ?? ''),
  );
}

export interface ResetReport {
  tasks: number;
  locks: number;
  /** Goals removed (reset with goals). */
  goals: number;
  /** Goals under way that went back to the approved queue (reset without goals). */
  restarted: number;
}

/** True when something is left that "resume" would continue: an unfinished task or a goal still to do. */
export function hasOpenWork(state: Pick<TeamState, 'tasks' | 'backlog'>): boolean {
  return (
    state.tasks.some((t) => !isFinalStatus(t.status)) ||
    state.backlog.some((i) => i.category === 'goal' && (i.status === 'approved' || i.status === 'in_progress' || i.status === 'blocked'))
  );
}

// ---------------------------------------------------------------------------
// StateStore
// ---------------------------------------------------------------------------

export interface CreateTaskInput {
  title: string;
  instruction: string;
  contextFiles?: string[];
  worker: WorkerConfig;
  effort?: Effort;
  model?: string;
  followupOf?: string;
  rerouteOf?: string;
  /** Override the allowed paths snapshot (defaults to the worker's allowedPaths). */
  allowedPaths?: string[];
  /** One-time paths granted by the orchestrator (must already be merged into allowedPaths). */
  grantedPaths?: string[];
  grantReason?: string;
}

export interface LockConflict {
  path: string;
  heldBy: string;
  lockedPath: string;
  expiresAt: string;
}

export interface PruneReport {
  tasks: number;
  files: number;
}

export interface IngestReport {
  ingested: string[];
  errors: { file: string; error: string }[];
}

export class StateStore {
  readonly root: string;
  readonly dir: string;
  readonly configPath: string;
  readonly statePath: string;
  readonly logsDir: string;
  readonly inboxDir: string;
  readonly resultsDir: string;
  readonly tmpDir: string;
  private readonly stateLockPath: string;
  private readonly configLockPath: string;

  constructor(
    workspaceRoot: string,
    private readonly log: Logger = () => undefined,
  ) {
    this.root = longPath(path.resolve(workspaceRoot));
    this.dir = path.join(this.root, AGENT_DIR_NAME);
    this.configPath = path.join(this.dir, 'workers.config.json');
    this.statePath = path.join(this.dir, 'state.json');
    this.logsDir = path.join(this.dir, 'logs');
    this.inboxDir = path.join(this.dir, 'inbox');
    this.resultsDir = path.join(this.dir, 'results');
    this.tmpDir = path.join(this.dir, 'tmp');
    this.stateLockPath = path.join(this.dir, 'state.json.lock');
    this.configLockPath = path.join(this.dir, 'workers.config.json.lock');
  }

  hasAgentDir(): boolean {
    return fs.existsSync(this.dir);
  }

  configExists(): boolean {
    return fs.existsSync(this.configPath);
  }

  stateExists(): boolean {
    return fs.existsSync(this.statePath);
  }

  /** Workspace-relative POSIX path of a file inside the workspace. */
  rel(file: string): string {
    return normalizeRelPath(file, this.root);
  }

  async ensureDir(): Promise<void> {
    for (const dir of [this.dir, this.logsDir, this.inboxDir, this.resultsDir, this.tmpDir]) {
      await fsp.mkdir(dir, { recursive: true });
    }
    const gitignore = path.join(this.dir, '.gitignore');
    if (!fs.existsSync(gitignore)) {
      await fsp.writeFile(gitignore, AGENT_DIR_GITIGNORE, 'utf8').catch(() => undefined);
    }
  }

  // ----- config -------------------------------------------------------------

  /** Creates the default template when the file does not exist yet, then loads it. */
  async ensureConfig(): Promise<WorkersConfig> {
    await this.ensureDir();
    if (!this.configExists()) {
      await withFileLock(this.configLockPath, async () => {
        if (!this.configExists()) {
          await writeFileAtomic(this.configPath, serializeConfig(buildDefaultWorkersConfig()));
          this.log(`기본 워커 설정 파일을 만들었습니다: ${this.configPath}`);
        }
      });
    }
    return this.loadConfig();
  }

  async loadConfig(): Promise<WorkersConfig> {
    const text = await readTextFile(this.configPath);
    if (text === undefined) {
      throw new ConfigError('워커 설정 파일(.agent-team/workers.config.json)이 아직 없습니다.', this.configPath);
    }
    return parseWorkersConfig(text, this.configPath);
  }

  async tryLoadConfig(): Promise<{ config?: WorkersConfig; error?: string; missing?: boolean }> {
    if (!this.configExists()) {
      return { missing: true };
    }
    try {
      return { config: await this.loadConfig() };
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }

  async updateConfig(mutator: (config: WorkersConfig) => WorkersConfig | void): Promise<WorkersConfig> {
    await this.ensureConfig();
    return withFileLock(this.configLockPath, async () => {
      const current = await this.loadConfig();
      const draft = structuredClone(current);
      const next = mutator(draft) ?? draft;
      const validated = validateWorkersConfig(next, this.configPath);
      await writeFileAtomic(this.configPath, serializeConfig(validated));
      return validated;
    });
  }

  /** Adds or replaces a worker. Unknown fields of an existing worker are preserved. */
  async upsertWorker(worker: Record<string, unknown>, originalId?: string): Promise<WorkersConfig> {
    return this.updateConfig((config) => {
      const newId = String(worker.id ?? '');
      const lookupId = originalId || newId;
      const index = config.workers.findIndex((w) => w.id === lookupId);
      if (newId !== lookupId && config.workers.some((w) => w.id === newId)) {
        throw new ConfigError(`워커 ID '${newId}'는 이미 사용 중입니다.`, this.configPath);
      }
      if (index === -1) {
        if (config.workers.some((w) => w.id === newId)) {
          throw new ConfigError(`워커 ID '${newId}'는 이미 사용 중입니다.`, this.configPath);
        }
        config.workers.push(worker as WorkerConfig);
      } else {
        config.workers[index] = { ...config.workers[index], ...worker } as WorkerConfig;
        if (newId !== lookupId) {
          for (const w of config.workers) {
            w.fallbackWorkers = (w.fallbackWorkers ?? []).map((id) => (id === lookupId ? newId : id));
          }
        }
      }
    });
  }

  async removeWorker(id: string): Promise<WorkersConfig> {
    return this.updateConfig((config) => {
      config.workers = config.workers.filter((w) => w.id !== id);
      for (const w of config.workers) {
        w.fallbackWorkers = (w.fallbackWorkers ?? []).filter((f) => f !== id);
      }
    });
  }

  async setWorkerEnabled(id: string, enabled: boolean): Promise<WorkersConfig> {
    return this.updateConfig((config) => {
      const worker = config.workers.find((w) => w.id === id);
      if (!worker) {
        throw new ConfigError(`워커 '${id}'를 찾을 수 없습니다.`, this.configPath);
      }
      worker.enabled = enabled;
    });
  }

  // ----- state --------------------------------------------------------------

  get stateBackupPath(): string {
    return `${this.statePath}.bak`;
  }

  async readState(): Promise<TeamState> {
    const text = await readTextFile(this.statePath);
    if (text === undefined) {
      return emptyState();
    }
    if (text.trim() !== '') {
      try {
        return normalizeState(JSON.parse(text));
      } catch {
        // fall through to the backup
      }
    }
    // Empty or broken file (power cut, disk full): keep a copy once, then use the last good backup.
    await this.keepCorruptCopy(text);
    const backupText = await readTextFile(this.stateBackupPath).catch(() => undefined);
    if (backupText && backupText.trim() !== '') {
      try {
        const restored = normalizeState(JSON.parse(backupText));
        this.warnOnce('restored', 'state.json이 손상되어 바로 전 백업(state.json.bak)으로 되살렸습니다.');
        return restored;
      } catch {
        // backup is broken too
      }
    }
    this.warnOnce('empty', 'state.json이 손상되었고 쓸 수 있는 백업이 없어 빈 상태로 시작합니다.');
    return emptyState();
  }

  private readonly warned = new Set<string>();
  private corruptKept = '';

  private warnOnce(key: string, message: string): void {
    if (!this.warned.has(key)) {
      this.warned.add(key);
      this.log(message);
    }
  }

  private async keepCorruptCopy(text: string): Promise<void> {
    if (text.trim() === '') {
      return;
    }
    const digest = crypto.createHash('sha1').update(text).digest('hex');
    if (this.corruptKept === digest) {
      return;
    }
    this.corruptKept = digest;
    const backup = path.join(this.dir, `state.corrupt-${Date.now()}.json`);
    await fsp.writeFile(backup, text, 'utf8').catch(() => undefined);
    this.log(`손상된 state.json 내용은 ${backup}에 보관했습니다.`);
  }

  private lastBackupAt = 0;

  async updateState<T>(mutator: (state: TeamState) => T): Promise<T> {
    await this.ensureDir();
    return withFileLock(this.stateLockPath, async () => {
      const state = await this.readState();
      pruneExpiredLocks(state);
      pruneRuntime(state);
      const result = mutator(state);
      state.updatedAt = nowIso();
      await this.backupState();
      await writeFileAtomic(this.statePath, `${JSON.stringify(state, null, 2)}\n`);
      this.warned.clear();
      return result;
    });
  }

  /** Copies the current state.json to state.json.bak (at most every few seconds, and only when it is valid). */
  private async backupState(): Promise<void> {
    if (Date.now() - this.lastBackupAt < STATE_BACKUP_INTERVAL_MS) {
      return;
    }
    try {
      const text = await readTextFile(this.statePath);
      if (!text || text.trim() === '') {
        return;
      }
      JSON.parse(text);
      await writeFileAtomic(this.stateBackupPath, text);
      this.lastBackupAt = Date.now();
    } catch {
      // a broken current file must not overwrite the good backup
    }
  }

  async getTask(taskId: string): Promise<Task | undefined> {
    const state = await this.readState();
    return state.tasks.find((t) => t.id === taskId);
  }

  /** Applies `fn` to one task under the state lock. Returns the updated copy (or undefined if missing). */
  async mutateTask(taskId: string, fn: (task: Task, state: TeamState) => void): Promise<Task | undefined> {
    return this.updateState((state) => {
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task) {
        return undefined;
      }
      fn(task, state);
      task.updatedAt = nowIso();
      return structuredClone(task);
    });
  }

  async createTask(input: CreateTaskInput): Promise<Task> {
    return (await this.createTaskUnlessDuplicate(input, false)).task;
  }

  /** Creates a task, or (with `reuse`) returns the unfinished task that already has the same worker, title and instruction. */
  async createTaskUnlessDuplicate(input: CreateTaskInput, reuse = true): Promise<{ task: Task; duplicate: boolean }> {
    return this.updateState((state) => {
      const existing = reuse ? findDuplicate(state, input) : undefined;
      if (existing) {
        return { task: structuredClone(existing), duplicate: true };
      }
      const now = nowIso();
      const task: Task = {
        id: newTaskId(new Set(state.tasks.map((t) => t.id))),
        title: input.title.trim(),
        instruction: input.instruction,
        contextFiles: (input.contextFiles ?? []).map((f) => normalizeRelPath(f, this.root)).filter(Boolean),
        workerId: input.worker.id,
        originalWorkerId: input.worker.id,
        workerMode: input.worker.mode,
        allowedPaths: [...(input.allowedPaths ?? input.worker.allowedPaths ?? [])],
        grantedPaths: input.grantedPaths?.length ? [...input.grantedPaths] : undefined,
        grantReason: input.grantedPaths?.length && input.grantReason ? input.grantReason.slice(0, 500) : undefined,
        status: 'PENDING',
        effort: input.effort,
        model: input.model,
        modelFor: input.model ? input.worker.id : undefined,
        followupOf: input.followupOf,
        rerouteOf: input.rerouteOf,
        createdAt: now,
        updatedAt: now,
        attempts: [],
      };
      state.tasks.push(task);
      return { task: structuredClone(task), duplicate: false };
    });
  }

  /**
   * Oldest PENDING task of a worker -> IN_PROGRESS. Tasks waiting for something (usage limit, "stop all",
   * the extension) are skipped, and so are tasks whose files another running task may be editing.
   */
  async claimNextPending(workerId: string, runner?: TaskRunner): Promise<Task | undefined> {
    return this.updateState((state) => {
      if (state.control.paused) {
        return undefined;
      }
      const task = state.tasks
        .filter((t) => t.workerId === workerId && t.status === 'PENDING' && !t.waitingFor)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .find((t) => runSlotBlockers(state, t).length === 0);
      if (!task) {
        return undefined;
      }
      const now = nowIso();
      task.status = 'IN_PROGRESS';
      task.startedAt = task.startedAt ?? now;
      task.updatedAt = now;
      task.runner = runner;
      task.slotHeldAt = now;
      if (!task.attempts.some((a) => a.outcome === 'RUNNING')) {
        task.attempts.push({ workerId, kind: task.attempts.length ? 'reroute' : 'initial', startedAt: now, outcome: 'RUNNING' });
      }
      return structuredClone(task);
    });
  }

  async completeTask(
    taskId: string,
    status: 'DONE' | 'FAILED',
    result: TaskResult,
    options: { releaseLocks?: boolean; skipChecks?: boolean } = {},
  ): Promise<Task | undefined> {
    // Decide outside the state lock whether after-task checks (hooks) apply.
    let checksPending = false;
    if (status === 'DONE' && !options.skipChecks) {
      const before = await this.getTask(taskId);
      const config = before ? (await this.tryLoadConfig()).config : undefined;
      if (before && config) {
        const changed = result.changedFiles.map((f) => normalizeRelPath(f, this.root)).filter(Boolean);
        checksPending = applicableHooks(config, { ...before, result: { ...result, changedFiles: changed } }).length > 0;
      }
    }
    return this.updateState((state) => {
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task) {
        return undefined;
      }
      if (isFinalStatus(task.status)) {
        // Already finished (e.g. the extension and the MCP server ingested the same result file): keep the first result.
        return structuredClone(task);
      }
      const now = nowIso();
      const changedFiles = result.changedFiles.map((f) => normalizeRelPath(f, this.root)).filter(Boolean);
      task.status = status;
      task.completedAt = now;
      task.updatedAt = now;
      task.runner = undefined;
      task.slotHeldAt = undefined;
      task.result = {
        ...result,
        changedFiles,
        pathViolations: result.pathViolations ?? findViolations(changedFiles, task.allowedPaths),
        durationMs: result.durationMs ?? (task.startedAt ? Date.parse(now) - Date.parse(task.startedAt) : undefined),
      };
      closeOpenAttempt(task, status, {
        failure: result.failure,
        message: status === 'FAILED' ? result.failureReason ?? result.summary : undefined,
        sessionId: result.sessionId,
      });
      task.waitingFor = undefined;
      task.waitingUntil = undefined;
      if (checksPending) {
        task.checks = { status: 'pending', results: [] };
      }
      if (options.releaseLocks !== false) {
        state.locks = state.locks.filter((l) => l.workerId !== task.workerId);
      }
      return structuredClone(task);
    });
  }

  async requeueTask(taskId: string): Promise<Task | undefined> {
    return this.mutateTask(taskId, (task) => {
      if (task.status === 'IN_PROGRESS') {
        task.status = 'PENDING';
        task.runner = undefined;
        task.chat = undefined;
        task.slotHeldAt = undefined;
      }
    });
  }

  /**
   * Takes the task's "file range" turn before a worker starts: fails (returning the blockers) while another
   * running task may edit the same files. On success the task is IN_PROGRESS and holds the turn until it
   * leaves IN_PROGRESS.
   */
  async claimRunSlot(taskId: string): Promise<{ ok: true; task: Task } | { ok: false; blockers: Task[]; gone?: boolean }> {
    return this.updateState((state) => {
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task || isFinalStatus(task.status)) {
        return { ok: false as const, blockers: [], gone: true };
      }
      const blockers = runSlotBlockers(state, task);
      if (blockers.length) {
        return { ok: false as const, blockers: blockers.map((b) => structuredClone(b)) };
      }
      const now = nowIso();
      task.status = 'IN_PROGRESS';
      task.slotHeldAt = task.slotHeldAt ?? now;
      task.waitingFor = undefined;
      task.waitingUntil = undefined;
      task.updatedAt = now;
      return { ok: true as const, task: structuredClone(task) };
    });
  }

  /**
   * Puts a finished (usually FAILED) task back in the queue as a fresh run with the attempt counter
   * restarted. Used by the dashboard "다시 시작" button.
   */
  async restartTask(taskId: string, workerId?: string, workerMode?: Task['workerMode']): Promise<Task | undefined> {
    return this.mutateTask(taskId, (task) => {
      if (task.status === 'IN_PROGRESS') {
        return;
      }
      task.status = 'PENDING';
      task.runner = undefined;
      task.chat = undefined;
      task.slotHeldAt = undefined;
      task.result = undefined;
      task.checks = undefined;
      task.completedAt = undefined;
      task.deliveredAt = undefined;
      task.waitingFor = undefined;
      task.waitingUntil = undefined;
      task.activity = undefined;
      for (const attempt of task.attempts) {
        attempt.uncounted = true;
      }
      if (workerId) {
        task.workerId = workerId;
      }
      if (workerMode) {
        task.workerMode = workerMode;
      }
    });
  }

  // ----- waiting (usage limit / stop all) -------------------------------------------

  /** Closes the running attempt without counting it and parks the task as PENDING until it can resume. */
  async markWaiting(taskId: string, waitingFor: WaitingFor, until: string | undefined, message: string, workerId?: string): Promise<Task | undefined> {
    return this.mutateTask(taskId, (task) => {
      if (isFinalStatus(task.status)) {
        return;
      }
      closeOpenAttempt(task, 'FAILED', { failure: waitingFor === 'quota' ? 'QUOTA_EXHAUSTED' : 'CANCELLED', message, uncounted: true });
      task.status = 'PENDING';
      task.runner = undefined;
      task.slotHeldAt = undefined;
      task.waitingFor = waitingFor;
      task.waitingUntil = until;
      if (workerId) {
        task.workerId = workerId;
      }
    });
  }

  /** Atomically takes a waiting CLI task so only one process (extension or MCP server) resumes it. */
  async claimForResume(taskId: string, runner: TaskRunner, force = false): Promise<Task | undefined> {
    return this.updateState((state) => {
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task || task.status !== 'PENDING' || !task.waitingFor || task.workerMode !== 'cli' || state.control.paused) {
        return undefined;
      }
      if (!force && task.waitingFor === 'quota' && task.waitingUntil && Date.parse(task.waitingUntil) > Date.now()) {
        return undefined;
      }
      if (force && task.waitingFor === 'quota') {
        delete state.workerPauses[task.workerId];
      }
      task.status = 'IN_PROGRESS';
      task.runner = runner;
      task.slotHeldAt = undefined; // taken again (with the overlap check) right before the worker starts
      task.waitingFor = undefined;
      task.waitingUntil = undefined;
      task.updatedAt = nowIso();
      return structuredClone(task);
    });
  }

  async setWorkerPause(workerId: string, until: string, reason: string): Promise<void> {
    await this.updateState((state) => {
      const existing = state.workerPauses[workerId];
      state.workerPauses[workerId] = { until, reason, since: existing?.since ?? nowIso() };
    });
  }

  async setWorkerUsage(workerId: string, usage: TeamState['workerUsage'][string]): Promise<void> {
    await this.updateState((state) => {
      state.workerUsage[workerId] = usage;
    });
  }

  async clearWorkerPause(workerId: string): Promise<void> {
    await this.updateState((state) => {
      delete state.workerPauses[workerId];
    });
  }

  /** The "stop all" switch, shared by every process. */
  async setPaused(paused: boolean, reason?: string): Promise<void> {
    await this.updateState((state) => {
      state.control = paused ? { paused: true, pausedAt: nowIso(), reason } : { paused: false };
    });
  }

  async updateAutoContinue(fn: (auto: AutoContinueState, state: TeamState) => void): Promise<AutoContinueState> {
    return this.updateState((state) => {
      fn(state.autoContinue, state);
      return structuredClone(state.autoContinue);
    });
  }

  // ----- orchestrator heartbeat ---------------------------------------------------------

  async beginOrchestratorCall(tool: string): Promise<string> {
    const id = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    await this.updateState((state) => {
      const at = nowIso();
      state.orchestrator.calls[id] = { tool, startedAt: at, pid: process.pid };
      state.orchestrator.lastCallAt = at;
      state.orchestrator.lastTool = tool;
    });
    return id;
  }

  async endOrchestratorCall(id: string): Promise<void> {
    await this.updateState((state) => {
      delete state.orchestrator.calls[id];
      state.orchestrator.lastCallAt = nowIso();
    });
  }

  /** Marks final results as received by the orchestrator. */
  async markDelivered(taskIds: string[]): Promise<void> {
    if (!taskIds.length) {
      return;
    }
    await this.updateState((state) => {
      const at = nowIso();
      for (const task of state.tasks) {
        const checksSettled = !task.checks || (task.checks.status !== 'pending' && task.checks.status !== 'running');
        if (taskIds.includes(task.id) && isFinalStatus(task.status) && checksSettled && !task.deliveredAt) {
          task.deliveredAt = at;
        }
      }
    });
  }

  // ----- live activity --------------------------------------------------------------------

  async appendActivity(taskId: string, texts: string[]): Promise<void> {
    if (!texts.length) {
      return;
    }
    await this.updateState((state) => {
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task || isFinalStatus(task.status)) {
        return;
      }
      const at = nowIso();
      task.activity = [...(task.activity ?? []), ...texts.map((text) => ({ at, text }))].slice(-MAX_ACTIVITY);
    });
  }

  // ----- after-task checks ------------------------------------------------------------------

  /** Takes the pending checks of a DONE task (or checks whose runner died) for this process. */
  async claimChecks(taskId: string, runner: TaskRunner): Promise<Task | undefined> {
    return this.updateState((state) => {
      const task = state.tasks.find((t) => t.id === taskId);
      const checks = task?.checks;
      if (!task || task.status !== 'DONE' || !checks) {
        return undefined;
      }
      const stale = checks.status === 'running' && (!checks.runner || !isProcessAlive(checks.runner.pid));
      if (checks.status !== 'pending' && !stale) {
        return undefined;
      }
      task.checks = { status: 'running', results: [], startedAt: nowIso(), runner };
      return structuredClone(task);
    });
  }

  async completeChecks(taskId: string, checks: TaskChecks): Promise<Task | undefined> {
    return this.mutateTask(taskId, (task) => {
      task.checks = { ...checks, runner: undefined, completedAt: nowIso() };
      task.deliveredAt = undefined; // the orchestrator should see the check outcome
    });
  }

  /** Dashboard "검사 다시 실행": the checks of a DONE task run again. */
  async resetChecks(taskId: string): Promise<Task | undefined> {
    return this.mutateTask(taskId, (task) => {
      if (task.status === 'DONE' && task.checks && task.checks.status !== 'running') {
        task.checks = { status: 'pending', results: [] };
        task.deliveredAt = undefined;
      }
    });
  }

  async deleteTask(taskId: string): Promise<boolean> {
    return this.updateState((state) => {
      const before = state.tasks.length;
      state.tasks = state.tasks.filter((t) => t.id !== taskId);
      return state.tasks.length !== before;
    });
  }

  /**
   * Housekeeping so the team folder does not grow forever: drops finished tasks older than `maxAgeDays`
   * (keeping those of goals still under way and anything not yet delivered), keeps at most `maxFinished`
   * finished tasks, and deletes old logs, briefs, processed results, trash folders and corrupt-state copies.
   */
  async pruneOld(options: { maxAgeDays?: number; maxFinished?: number; now?: number } = {}): Promise<PruneReport> {
    const maxAgeMs = (options.maxAgeDays ?? 30) * 24 * 60 * 60_000;
    const maxFinished = options.maxFinished ?? 300;
    const now = options.now ?? Date.now();
    const report: PruneReport = { tasks: 0, files: 0 };
    let keepIds = new Set<string>();
    if (this.stateExists()) {
      const removed = await this.updateState((state) => {
        const activeGoals = new Set(state.backlog.filter((b) => b.status === 'in_progress' || b.status === 'blocked').map((b) => b.id));
        const finishedAt = (t: Task) => Date.parse(t.completedAt ?? t.updatedAt ?? '') || now;
        const protectedTask = (t: Task) =>
          !isFinalStatus(t.status) || !t.deliveredAt || (!!t.backlogItemId && activeGoals.has(t.backlogItemId));
        const before = state.tasks.length;
        state.tasks = state.tasks.filter((t) => protectedTask(t) || now - finishedAt(t) <= maxAgeMs);
        const finished = state.tasks.filter((t) => !protectedTask(t)).sort((a, b) => finishedAt(b) - finishedAt(a));
        if (finished.length > maxFinished) {
          const drop = new Set(finished.slice(maxFinished).map((t) => t.id));
          state.tasks = state.tasks.filter((t) => !drop.has(t.id));
        }
        return before - state.tasks.length;
      });
      report.tasks = removed;
      keepIds = new Set((await this.readState()).tasks.map((t) => t.id));
    }
    const taskIdOf = (name: string) => /^(T-\d{8}-[0-9a-f]+)/i.exec(name.replace(/^late-\d+-/, ''))?.[1];
    const oldFile = async (full: string) => {
      try {
        return now - (await fsp.stat(full)).mtimeMs > maxAgeMs;
      } catch {
        return false;
      }
    };
    const sweep = async (dir: string, filter: (name: string) => boolean) => {
      let names: string[];
      try {
        names = await fsp.readdir(dir);
      } catch {
        return;
      }
      for (const name of names) {
        const full = path.join(dir, name);
        const id = taskIdOf(name);
        if (!filter(name) || (id && keepIds.has(id)) || !(await oldFile(full))) {
          continue;
        }
        await fsp.rm(full, { recursive: true, force: true }).then(
          () => report.files++,
          () => undefined,
        );
      }
    };
    await sweep(this.logsDir, (n) => n.toLowerCase().endsWith('.log'));
    await sweep(this.inboxDir, (n) => /^T-.*\.md$/i.test(n));
    await sweep(path.join(this.resultsDir, 'processed'), () => true);
    await sweep(this.resultsDir, (n) => n.toLowerCase().endsWith('.invalid.json'));
    await sweep(path.join(this.dir, 'trash'), () => true);
    await sweep(this.dir, (n) => /^(state|worker-rules)\.corrupt-\d+\.json$/i.test(n));
    if (report.tasks || report.files) {
      this.log(`오래된 기록을 정리했습니다: 작업 ${report.tasks}개, 파일 ${report.files}개`);
    }
    return report;
  }

  async clearFinished(): Promise<number> {
    return this.updateState((state) => {
      const before = state.tasks.length;
      state.tasks = state.tasks.filter((t) => !isFinalStatus(t.status));
      return before - state.tasks.length;
    });
  }

  /**
   * Dashboard [초기화]: empties the work board and clears what can leave the team looking stuck
   * (the "stop all" flag, file locks, stale team-lead calls, an auto-continue stop). Running CLI workers
   * stop by themselves within seconds because their task is gone. Goals that were under way go back to
   * the approved queue (their tasks are gone, so they start over); with `includeGoals` every goal is
   * removed. Worker settings, rules, hooks, usage-limit rests and the daily wake count are kept.
   */
  async resetWork(includeGoals: boolean): Promise<ResetReport> {
    return this.updateState((state) => {
      const report: ResetReport = { tasks: state.tasks.length, locks: state.locks.length, goals: 0, restarted: 0 };
      state.tasks = [];
      state.locks = [];
      state.control = { paused: false };
      state.orchestrator.calls = {};
      state.autoContinue.stoppedReason = undefined;
      state.autoContinue.noProgressCount = 0;
      if (includeGoals) {
        const before = state.backlog.length;
        state.backlog = state.backlog.filter((i) => i.category !== 'goal');
        report.goals = before - state.backlog.length;
        return report;
      }
      for (const item of state.backlog) {
        if (item.category === 'goal' && (item.status === 'in_progress' || item.status === 'blocked')) {
          item.status = 'approved';
          item.phases = [];
          item.taskIds = [];
          item.startedAt = undefined;
          item.updatedAt = nowIso();
          report.restarted++;
        }
      }
      return report;
    });
  }

  // ----- soft file locks ------------------------------------------------------

  async acquireLocks(workerId: string, paths: string[], ttlMs = DEFAULT_LOCK_TTL_MS): Promise<{ ok: boolean; acquired: FileLock[]; conflicts: LockConflict[] }> {
    const wanted = [...new Set(paths.map((p) => normalizeRelPath(p, this.root)).filter(Boolean))];
    return this.updateState((state) => {
      const conflicts: LockConflict[] = [];
      for (const p of wanted) {
        for (const lock of state.locks) {
          if (lock.workerId !== workerId && pathsOverlap(lock.path, p)) {
            conflicts.push({ path: p, heldBy: lock.workerId, lockedPath: lock.path, expiresAt: lock.expiresAt });
          }
        }
      }
      if (conflicts.length > 0) {
        return { ok: false, acquired: [], conflicts };
      }
      const now = Date.now();
      const acquired: FileLock[] = [];
      for (const p of wanted) {
        const expiresAt = new Date(now + ttlMs).toISOString();
        const existing = state.locks.find((l) => l.workerId === workerId && l.path === p);
        if (existing) {
          existing.expiresAt = expiresAt;
          acquired.push({ ...existing });
        } else {
          const lock: FileLock = { path: p, workerId, acquiredAt: new Date(now).toISOString(), expiresAt };
          state.locks.push(lock);
          acquired.push({ ...lock });
        }
      }
      return { ok: true, acquired, conflicts: [] };
    });
  }

  async releaseLocks(workerId: string, paths: string[]): Promise<number> {
    const all = paths.includes('*');
    const wanted = new Set(paths.map((p) => normalizeRelPath(p, this.root)));
    return this.updateState((state) => {
      const before = state.locks.length;
      state.locks = state.locks.filter((l) => !(l.workerId === workerId && (all || wanted.has(l.path))));
      return before - state.locks.length;
    });
  }

  // ----- recovery -----------------------------------------------------------

  /** CLI tasks whose runner process died are failed; chat tasks keep waiting for their result. */
  async recoverOrphans(): Promise<string[]> {
    if (!this.stateExists()) {
      return [];
    }
    const snapshot = await this.readState();
    const needsWork = snapshot.tasks.some((t) => t.status === 'IN_PROGRESS' && t.runner && !isProcessAlive(t.runner.pid));
    if (!needsWork) {
      return [];
    }
    const children: { taskId: string; pid: number; startedAt?: string }[] = [];
    const failed = await this.updateState((state) => {
      const failed: string[] = [];
      for (const task of state.tasks) {
        if (task.status !== 'IN_PROGRESS' || !task.runner || isProcessAlive(task.runner.pid)) {
          continue;
        }
        if (task.workerMode === 'queue') {
          task.runner = undefined;
          continue;
        }
        if (task.runner.childPid) {
          children.push({ taskId: task.id, pid: task.runner.childPid, startedAt: task.runner.childStartedAt });
        }
        const now = nowIso();
        const reason = ORPHAN_REASON;
        task.status = 'FAILED';
        task.completedAt = now;
        task.updatedAt = now;
        task.runner = undefined;
        task.slotHeldAt = undefined;
        task.result = { summary: reason, changedFiles: [], failure: 'CRASH', failureReason: reason, source: 'cli' };
        closeOpenAttempt(task, 'FAILED', { failure: 'CRASH', message: reason });
        failed.push(task.id);
      }
      return failed;
    });
    // The worker program may still be running (and editing files) after its runner died: stop it.
    for (const child of children) {
      if (killOrphanTree(child.pid, child.startedAt)) {
        this.log(`작업 ${child.taskId}: 관리하던 창이 사라진 뒤에도 남아 있던 워커 프로그램(PID ${child.pid})을 종료했습니다.`);
      }
    }
    return failed;
  }

  // ----- result files from chat/queue workers ------------------------------------

  async ingestResultFiles(): Promise<IngestReport> {
    const report: IngestReport = { ingested: [], errors: [] };
    let entries: string[];
    try {
      entries = await fsp.readdir(this.resultsDir);
    } catch {
      return report;
    }
    const files = entries.filter((f) => f.toLowerCase().endsWith('.json') && !f.toLowerCase().endsWith('.invalid.json'));
    for (const file of files) {
      const full = path.join(this.resultsDir, file);
      try {
        const outcome = await this.ingestOne(full, file);
        if (outcome === 'ingested') {
          report.ingested.push(file);
        }
      } catch (error) {
        report.errors.push({ file, error: errorMessage(error) });
        await this.moveResultFile(full, file.replace(/\.json$/i, '.invalid.json'));
        this.log(`결과 파일을 처리하지 못했습니다(${file}): ${errorMessage(error)}`);
      }
    }
    return report;
  }

  private async ingestOne(full: string, file: string): Promise<'ingested' | 'skipped'> {
    const text = await readTextFile(full);
    if (text === undefined) {
      return 'skipped';
    }
    let stat: fs.Stats;
    try {
      stat = await fsp.stat(full);
    } catch {
      return 'skipped';
    }
    const youngFile = Date.now() - stat.mtimeMs < PARTIAL_RESULT_GRACE_MS;
    const body = text.replace(/^\s*```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    const errors: jsonc.ParseError[] = [];
    const data = jsonc.parse(body, errors, { allowTrailingComma: true });
    if (errors.length > 0 || data === undefined) {
      if (youngFile) {
        return 'skipped';
      }
      throw new Error('JSON 형식이 올바르지 않습니다.');
    }
    const parsed = ResultFileSchema.safeParse(data);
    if (!parsed.success) {
      if (youngFile) {
        return 'skipped';
      }
      throw new Error('필수 항목(status, summary)이 없습니다.');
    }
    const status = normalizeWorkerStatus(parsed.data.status);
    if (!status) {
      throw new Error(`status 값 '${parsed.data.status}'을(를) 이해할 수 없습니다(DONE 또는 FAILED).`);
    }
    const taskId = parsed.data.task_id?.trim() || path.basename(file, path.extname(file));
    const task = await this.getTask(taskId);
    if (!task) {
      throw new Error(`작업 '${taskId}'를 찾을 수 없습니다.`);
    }
    const late = lateAttempt(task, parsed.data.attempt);
    if (late) {
      // The worker of an earlier attempt finished after the task was handed to someone else: keep it out of the result.
      await this.moveResultFile(full, path.join('processed', `late-${Date.now()}-${file}`));
      await this.appendActivity(taskId, [`늦게 도착한 이전 시도(${late}번째)의 결과는 무시했습니다`]).catch(() => undefined);
      this.log(`작업 ${taskId}: 이전 시도(${late}번째)의 늦은 결과 파일을 무시했습니다(${file}).`);
      return 'skipped';
    }
    if (!isFinalStatus(task.status)) {
      await this.completeTask(taskId, status, {
        summary: parsed.data.summary,
        changedFiles: parsed.data.changed_files ?? [],
        notes: parsed.data.notes,
        failure: status === 'FAILED' ? 'WORKER_FAILED' : undefined,
        failureReason: status === 'FAILED' ? parsed.data.summary : undefined,
        source: 'result-file',
      });
    }
    await this.moveResultFile(full, path.join('processed', file));
    return isFinalStatus(task.status) ? 'skipped' : 'ingested';
  }

  private async moveResultFile(full: string, relTarget: string): Promise<void> {
    const target = path.join(this.resultsDir, relTarget);
    try {
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.rm(target, { force: true });
      await withFsRetry(() => fsp.rename(full, target));
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') {
        this.log(`결과 파일 이동 실패(${full}): ${errorMessage(error)}`);
      }
    }
  }
}
