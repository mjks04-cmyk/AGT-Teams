import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { StringDecoder } from 'string_decoder';
import type { CopilotChatSignal } from '../shared/copilotChat';
import type { Effort, LeadEngine, WorkersConfig } from '../shared/types';
import { audienceOf } from '../shared/audience';
import { purposeOf, purposeWakeLine } from '../shared/projectInfo';
import { errorMessage, nowIso, writeFileAtomic, type StateStore } from '../shared/stateStore';
import { orchestratorRulesBody, shortTime } from '../shared/templates';
import { TOOL_LABELS } from '../webview/officeModel';
import { DEFER_CLI_ENV } from '../mcp/dispatcher';
import {
  buildInvocation,
  DEFAULT_QUOTA_WAIT_MS,
  describeStreamEvent,
  detectQuota,
  parseWorkerOutput,
  rateLimitFromEvent,
  resolveCommand,
  runProcess,
  type ProcessOptions,
  type ProcessResult,
  type ResolveOptions,
} from '../mcp/cliRunner';

/**
 * Claude Code as the team lead ("팀장 엔진: Claude Code"). Agent Teams runs `claude -p` in the background with
 * the orchestrator rules as a system prompt and only the Agent Teams MCP server plus read-only tools, so the lead
 * can plan, dispatch and review but never edits files or runs commands. One run at a time; the conversation is
 * kept (--resume) until the phase changes or the user starts a new one. Kept free of VS Code for tests.
 */

export const LEAD_SERVER_NAME = 'agent-teams';
export const LEAD_MAX_MINUTES = 60;
export const LEAD_FILE = 'lead.json';
const MAX_MESSAGES = 40;
const MAX_TEXT = 6000;
const AVAILABILITY_CACHE_MS = 30_000;

/** Built-in tools the lead may use (all read-only). */
export const LEAD_READ_TOOLS = ['Read', 'Grep', 'Glob'];
/** Denied outright as a second fence (older Claude Code without --tools, sub-agents). */
export const LEAD_BLOCKED_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', 'WebFetch', 'WebSearch', 'Task', 'Agent'];

export const LEAD_MODELS = ['sonnet', 'opus', 'haiku'];
export const LEAD_EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export function leadEngineOf(config: WorkersConfig | undefined): LeadEngine {
  return config?.orchestrator?.engine === 'claude-code' ? 'claude-code' : 'copilot';
}

export function leadName(engine: LeadEngine): string {
  return engine === 'claude-code' ? '팀장 (Claude Code)' : '팀장 (Copilot)';
}

export interface LeadMessage {
  at: string;
  /** user: typed in the dashboard · wake: auto-continue / "지금 깨우기" · lead: the lead's report · note: Agent Teams notice · error: the run failed */
  from: 'user' | 'wake' | 'lead' | 'note' | 'error';
  text: string;
  costUsd?: number;
  durationMs?: number;
}

export interface LeadRecord {
  sessionId?: string;
  /** Set while a run is going (for the dashboard; cleared when it ends). */
  running?: { startedAt: string; label: string };
  lastEndedAt?: string;
  /** Claude Code usage limit: no wakes before this time. */
  pausedUntil?: string;
  pauseReason?: string;
  messages: LeadMessage[];
  cost?: { day: string; usd: number };
}

const LEAD_ADDENDUM = (maxMinutes: number) => `
## Claude Code 팀장으로 실행될 때 (위 내용보다 우선)

당신은 VS Code의 Agent Teams가 백그라운드에서 실행한 **Claude Code**입니다. 위 규칙의 "채팅"은 이 실행을 말합니다.
- 사용자는 이 대화를 실시간으로 보지 않습니다. **마지막 답변**만 대시보드 [홈 → 💬 팀장과 대화]에 보입니다. 마지막 답변은 사용자 눈높이에 맞춘 3~8줄 보고로 끝냅니다: 한 일 → 지금 상태 → 다음에 할 일(사용자가 할 일이 있으면 그것).
- 파일 수정과 터미널 명령은 할 수 없습니다(파일 읽기·검색과 Agent Teams 도구만 허용). 고칠 일은 모두 \`dispatch_task\`로 워커에게 맡깁니다. 권한을 넓히거나 우회하려고 하지 않습니다.
- 사용자에게 질문하고 답을 기다릴 수 없습니다. 사용자의 결정이 필요하면 \`propose_items\`로 제안을 올리거나 보고에 적고 마칩니다.
- 워커가 일하는 동안 \`wait_for_task\`로 기다리며 이어서 진행해도 됩니다. 단, 한 번 실행은 최대 ${maxMinutes}분이고 넘으면 Agent Teams가 멈춥니다. 오래 걸리는 일을 맡겼으면 "누구에게 무엇을 맡겼다"고 보고하고 마쳐도 됩니다. 자동 이어가기가 켜져 있으면 결과가 나올 때 이 대화를 이어서 다시 깨웁니다.
- "[사용자 메시지]"로 시작하는 메시지는 사용자가 대시보드에서 직접 보낸 지시입니다. 할 일 목록보다 먼저 처리합니다. 새 목표로 진행할 일이면 계획을 세워 진행하고, 질문이면 답만 합니다.
`;

/** System prompt of the Claude Code team lead: the orchestrator rules plus how a background run differs. */
export function leadSystemPrompt(maxMinutes = LEAD_MAX_MINUTES): string {
  return `${orchestratorRulesBody().trimEnd()}\n${LEAD_ADDENDUM(maxMinutes)}`;
}

export interface LeadArgsOptions {
  rulesFile: string;
  mcpConfigFile: string;
  model?: string;
  effort?: Effort;
  sessionId?: string;
}

/** Command-line arguments of one lead run (the message goes in on stdin). */
export function buildLeadArgs(options: LeadArgsOptions): string[] {
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--append-system-prompt-file',
    options.rulesFile,
    '--mcp-config',
    options.mcpConfigFile,
    '--strict-mcp-config',
    '--tools',
    LEAD_READ_TOOLS.join(','),
    '--allowedTools',
    [`mcp__${LEAD_SERVER_NAME}`, ...LEAD_READ_TOOLS].join(','),
    '--disallowedTools',
    LEAD_BLOCKED_TOOLS.join(','),
  ];
  if (options.model?.trim()) {
    args.push('--model', options.model.trim());
  }
  if (options.effort) {
    args.push('--effort', options.effort === 'none' ? 'low' : options.effort);
  }
  if (options.sessionId) {
    args.push('--resume', options.sessionId);
  }
  return args;
}

export interface LeadServerLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** MCP config given to the lead: only the Agent Teams server, which leaves CLI tasks to the extension. */
export function buildLeadMcpConfig(launch: LeadServerLaunch, workspace: string): Record<string, unknown> {
  return {
    mcpServers: {
      [LEAD_SERVER_NAME]: {
        type: 'stdio',
        command: launch.command,
        args: launch.args,
        env: { ...launch.env, AGENT_TEAM_WORKSPACE: workspace, [DEFER_CLI_ENV]: '1' },
      },
    },
  };
}

/** Environment of the claude process: no editor/Claude nesting markers, generous MCP timeouts for wait_for_task. */
export function leadEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === 'ELECTRON_RUN_AS_NODE' || upper === 'CLAUDECODE' || upper === 'CLAUDE_CODE_ENTRYPOINT') {
      delete env[key];
    }
  }
  env.MCP_TOOL_TIMEOUT ??= '900000';
  env.MCP_TIMEOUT ??= '60000';
  return env;
}

/** Short Korean line for one stream-json event (Agent Teams tools get the office labels). */
export function leadActivity(event: unknown, root: string): string | undefined {
  const message = event && typeof event === 'object' ? (event as { type?: unknown; message?: { content?: unknown } }) : undefined;
  if (message?.type === 'assistant' && Array.isArray(message.message?.content)) {
    const tools = message.message!.content.filter((c): c is { type: string; name: string } => !!c && typeof c === 'object' && (c as { type?: unknown }).type === 'tool_use');
    const last = tools[tools.length - 1];
    const prefix = `mcp__${LEAD_SERVER_NAME}__`;
    if (last && typeof last.name === 'string' && last.name.startsWith(prefix)) {
      return TOOL_LABELS[last.name.slice(prefix.length)] ?? '팀 도구 사용 중';
    }
  }
  return describeStreamEvent(event, root);
}

/** One line telling the lead how to write for this user (same wording as the Copilot wake message). */
export function readerLine(config: WorkersConfig | undefined): string {
  return audienceOf(config) === 'beginner'
    ? '사용자는 비개발자입니다. 보고·제안은 전문용어 없이 쉬운 말로 쓰세요(get_backlog의 writing_guide).'
    : '사용자는 개발자입니다. 보고·제안은 기술 용어로 간결하게 쓰세요.';
}

/** The message the lead gets for what the user typed in the dashboard. */
export function userMessageFor(texts: string[], config: WorkersConfig | undefined): string {
  const body = texts.length === 1 ? texts[0].trim() : texts.map((t, i) => `${i + 1}. ${t.trim()}`).join('\n');
  return ['[사용자 메시지] 사용자가 대시보드에서 보낸 메시지입니다.', body, purposeWakeLine(purposeOf(config)), readerLine(config)].filter(Boolean).join('\n');
}

/** Local calendar day (YYYY-MM-DD), the day the dashboard's "오늘 비용" counts. */
export function localDay(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function clipText(text: string, max = MAX_TEXT): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function firstLine(text: string | undefined, max = 300): string {
  const line = (text ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export interface LeadStartInput {
  kind: 'wake' | 'user';
  /** The message the lead receives. */
  text: string;
  /** What the dashboard shows for it (default: text). */
  display?: string;
  /** Start a new conversation instead of continuing the last one. */
  newSession?: boolean;
  label: string;
}

export type LeadStartResult = 'started' | 'queued' | 'unavailable' | 'paused' | 'disposed';

export interface ClaudeLeadOptions {
  store: StateStore;
  log: (message: string) => void;
  /** How to start the Agent Teams MCP server (editor runtime in node mode + bundled server). */
  server: () => LeadServerLaunch;
  onChange: () => void;
  resolveOptions?: ResolveOptions;
  maxMinutes?: number;
  /** Program to run (default "claude"; tests use another). */
  command?: string;
  /** Test hook. */
  runProcess?: (options: ProcessOptions) => Promise<ProcessResult>;
}

export class ClaudeLead {
  private controller: AbortController | undefined;
  private current: Promise<void> | undefined;
  private queued: string[] = [];
  private disposed = false;
  private startedAt: string | undefined;
  private availability: { at: number; path: string | undefined } | undefined;
  /** Latest activity of the running lead (for the dashboard). */
  activity: string | undefined;

  constructor(private readonly options: ClaudeLeadOptions) {}

  get file(): string {
    return path.join(this.options.store.dir, LEAD_FILE);
  }

  get maxMinutes(): number {
    return this.options.maxMinutes ?? LEAD_MAX_MINUTES;
  }

  isRunning(): boolean {
    return !!this.controller;
  }

  /** Path of the claude program (cached for 30 s), undefined when it is not installed. */
  resolvedPath(): string | undefined {
    if (this.availability && Date.now() - this.availability.at < AVAILABILITY_CACHE_MS) {
      return this.availability.path;
    }
    const found = resolveCommand(this.options.command ?? 'claude', { cwd: this.options.store.root, ...this.options.resolveOptions })?.path;
    this.availability = { at: Date.now(), path: found };
    return found;
  }

  clearAvailabilityCache(): void {
    this.availability = undefined;
  }

  async read(): Promise<LeadRecord> {
    try {
      const data = JSON.parse(await fsp.readFile(this.file, 'utf8')) as Partial<LeadRecord>;
      return { ...data, messages: Array.isArray(data.messages) ? data.messages : [] };
    } catch {
      return { messages: [] };
    }
  }

  /** Read-modify-write of lead.json, one at a time (a queued message and a finishing run must not overwrite each other). */
  private write(update: (record: LeadRecord) => void): Promise<LeadRecord> {
    const next = this.writes.then(async () => {
      const record = await this.read();
      update(record);
      record.messages = record.messages.slice(-MAX_MESSAGES);
      await fsp.mkdir(path.dirname(this.file), { recursive: true });
      await writeFileAtomic(this.file, `${JSON.stringify(record, null, 2)}\n`);
      return record;
    });
    this.writes = next.catch(() => undefined);
    return next;
  }

  private writes: Promise<unknown> = Promise.resolve();

  /** The lead's state for auto-continue (same shape as Copilot's chat-log signal). */
  async signal(): Promise<CopilotChatSignal> {
    if (this.controller) {
      return { state: 'working', since: this.startedAt, detail: this.activity };
    }
    const record = await this.read();
    return { state: 'idle', since: record.lastEndedAt };
  }

  /** Until when the lead rests after a Claude Code usage limit (undefined = not resting). */
  async pausedUntil(now = Date.now()): Promise<string | undefined> {
    const record = await this.read();
    return record.pausedUntil && Date.parse(record.pausedUntil) > now ? record.pausedUntil : undefined;
  }

  /** Starts a run, or queues a user message while one is running. */
  async start(input: LeadStartInput): Promise<LeadStartResult> {
    if (this.disposed) {
      return 'disposed';
    }
    if (this.controller) {
      if (input.kind === 'user') {
        this.queued.push(input.display || input.text);
        await this.write((r) => r.messages.push({ at: nowIso(), from: 'user', text: clipText(input.display || input.text) }));
        this.options.onChange();
        return 'queued';
      }
      return 'started';
    }
    if (!this.resolvedPath()) {
      this.clearAvailabilityCache();
      if (!this.resolvedPath()) {
        await this.note('Claude Code(claude)를 찾을 수 없어 팀장을 실행하지 못했습니다. VS Code에 Claude Code 확장을 설치하거나 [설정 → 팀장]에서 Copilot으로 바꾸세요.', 'error');
        return 'unavailable';
      }
    }
    const paused = await this.pausedUntil();
    if (paused && input.kind === 'wake') {
      return 'paused';
    }
    if (paused) {
      await this.write((r) => {
        r.pausedUntil = undefined;
        r.pauseReason = undefined;
      });
    }
    this.controller = new AbortController();
    this.startedAt = nowIso();
    this.activity = undefined;
    const controller = this.controller;
    this.current = this.run(input, controller)
      .catch(async (error) => {
        this.options.log(`팀장(Claude Code) 실행 오류: ${errorMessage(error)}`);
        await this.write((r) => {
          r.running = undefined;
          r.lastEndedAt = nowIso();
          r.messages.push({ at: nowIso(), from: 'error', text: `팀장을 실행하지 못했습니다: ${errorMessage(error)}` });
        }).catch(() => undefined);
      })
      .finally(() => {
        if (this.controller === controller) {
          this.controller = undefined;
          this.startedAt = undefined;
          this.activity = undefined;
        }
        this.current = undefined;
        this.options.onChange();
        this.drainQueue();
      });
    return 'started';
  }

  /** Sends what the user typed in the dashboard (queued while the lead is running). */
  async sendUser(text: string): Promise<LeadStartResult> {
    const trimmed = text.trim();
    if (this.controller) {
      return this.start({ kind: 'user', text: trimmed, display: trimmed, label: '사용자 메시지' });
    }
    const config = (await this.options.store.tryLoadConfig()).config;
    return this.start({ kind: 'user', text: userMessageFor([trimmed], config), display: trimmed, label: '사용자 메시지' });
  }

  private drainQueue(): void {
    if (this.disposed || this.controller || !this.queued.length) {
      return;
    }
    const texts = this.queued.splice(0);
    void (async () => {
      const config = (await this.options.store.tryLoadConfig()).config;
      // The messages are already in the conversation list (added when they were queued).
      await this.start({ kind: 'user', text: userMessageFor(texts, config), display: '', label: '사용자 메시지' });
    })().catch(() => undefined);
  }

  /** Stops the running lead (and drops queued messages). */
  stop(reason = '사용자가 팀장을 멈췄습니다.'): boolean {
    this.queued = [];
    if (!this.controller) {
      return false;
    }
    this.stopReason = reason;
    this.controller.abort();
    return true;
  }

  private stopReason: string | undefined;

  /** Waits for the running lead to end (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.current) {
      await this.current.catch(() => undefined);
    }
  }

  async newConversation(): Promise<void> {
    await this.write((r) => {
      r.sessionId = undefined;
      r.messages.push({ at: nowIso(), from: 'note', text: '새 대화를 시작합니다. 다음 메시지부터 팀장이 이전 대화를 기억하지 않습니다.' });
    });
    this.options.onChange();
  }

  async note(text: string, from: 'note' | 'error' = 'note'): Promise<void> {
    await this.write((r) => r.messages.push({ at: nowIso(), from, text }));
    this.options.onChange();
  }

  dispose(): void {
    this.disposed = true;
    this.stop('VS Code 창이 닫혀 팀장을 멈췄습니다.');
  }

  private async run(input: LeadStartInput, controller: AbortController, retried = false): Promise<void> {
    const { store, log } = this.options;
    const config = (await store.tryLoadConfig()).config;
    const resolved = resolveCommand(this.options.command ?? 'claude', { cwd: store.root, ...this.options.resolveOptions });
    if (!resolved) {
      throw new Error('Claude Code(claude)를 찾을 수 없습니다.');
    }
    const before = await this.read();
    const sessionId = input.newSession ? undefined : before.sessionId;
    await fsp.mkdir(store.tmpDir, { recursive: true });
    await fsp.mkdir(store.logsDir, { recursive: true });
    const rulesFile = path.join(store.tmpDir, 'lead-rules.md');
    const mcpConfigFile = path.join(store.tmpDir, 'lead-mcp.json');
    await fsp.writeFile(rulesFile, leadSystemPrompt(this.maxMinutes), 'utf8');
    await fsp.writeFile(mcpConfigFile, JSON.stringify(buildLeadMcpConfig(this.options.server(), store.root), null, 2), 'utf8');
    const args = buildLeadArgs({ rulesFile, mcpConfigFile, model: config?.orchestrator?.model, effort: config?.orchestrator?.effort, sessionId });
    const env = leadEnv(process.env);
    const invocation = buildInvocation(resolved, args, env);
    if (invocation.launchEnv) {
      Object.assign(env, invocation.launchEnv);
    }

    if (!retried) {
      await this.write((r) => {
        const shown = input.display ?? input.text;
        if (shown) {
          r.messages.push({ at: this.startedAt ?? nowIso(), from: input.kind, text: clipText(shown) });
        }
        r.running = { startedAt: this.startedAt ?? nowIso(), label: input.label };
        if (input.newSession) {
          r.sessionId = undefined;
        }
      });
      this.options.onChange();
    }
    log(`팀장(Claude Code) 실행: ${input.label}${sessionId ? ' (대화 이어서)' : ' (새 대화)'}`);

    const logStream = fs.createWriteStream(path.join(store.logsDir, 'lead.log'), { flags: 'a' });
    logStream.on('error', () => undefined);
    const decoder = new StringDecoder('utf8');
    logStream.write(
      [
        `===== 팀장(Claude Code) 실행 ${new Date().toISOString()} =====`,
        `프로그램: ${resolved.path}`,
        `인자: ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`,
        '----- 메시지 -----',
        input.text,
        '',
      ].join('\n'),
    );

    let pending = '';
    let seenSession: string | undefined;
    let rejected: { resetsAt?: string } | undefined;
    const onLine = (line: string) => {
      const t = line.trim();
      if (!t.startsWith('{')) {
        return;
      }
      let event: unknown;
      try {
        event = JSON.parse(t);
      } catch {
        return;
      }
      const e = event as { type?: unknown; subtype?: unknown; session_id?: unknown };
      if (e.type === 'system' && e.subtype === 'init' && typeof e.session_id === 'string') {
        seenSession = e.session_id;
      }
      const limit = rateLimitFromEvent(event);
      if (limit) {
        if (limit.status === 'rejected') {
          rejected = { resetsAt: limit.resetsAt };
        }
        return;
      }
      const text = leadActivity(event, store.root);
      if (text && text !== this.activity && this.controller === controller) {
        this.activity = text;
        this.options.onChange();
      }
    };
    const run = this.options.runProcess ?? runProcess;
    const proc = await run({
      file: invocation.file,
      args: invocation.args,
      cwd: store.root,
      env,
      stdin: input.text,
      timeoutMs: this.maxMinutes * 60_000,
      signal: controller.signal,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      log: logStream,
      onStdout: (chunk) => {
        pending += decoder.write(chunk);
        if (pending.length > 2_000_000) {
          pending = pending.slice(-200_000);
        }
        let index: number;
        while ((index = pending.indexOf('\n')) !== -1) {
          onLine(pending.slice(0, index));
          pending = pending.slice(index + 1);
        }
      },
    });
    if (pending.trim()) {
      onLine(pending);
    }
    const parsed = parseWorkerOutput(proc.stdout);
    logStream.write(`\n----- 결과 -----\n종료 코드: ${proc.exitCode} / 소요: ${Math.round(proc.durationMs / 1000)}초\n`);
    await new Promise<void>((resolve) => logStream.end(resolve));

    const failed = !!proc.spawnError || proc.timedOut || proc.aborted || parsed.isError || (proc.exitCode !== 0 && proc.exitCode !== null) || !parsed.envelopeFound;
    const errorHaystack = [parsed.errorText ?? '', parsed.isError ? parsed.responseText ?? '' : '', proc.stderr.slice(-4000), parsed.envelopeFound ? '' : proc.stdout.slice(-4000)].join('\n');

    // The saved conversation is gone (deleted, other PC): start a new one once.
    if (failed && sessionId && !retried && !proc.aborted && !proc.timedOut && /no conversation found|session.{0,40}not found|could not find session/i.test(errorHaystack)) {
      log('팀장(Claude Code): 이전 대화를 찾을 수 없어 새 대화로 다시 실행합니다.');
      await this.write((r) => {
        r.sessionId = undefined;
      });
      return this.run({ ...input, newSession: true }, controller, true);
    }

    const quota =
      failed && !proc.aborted
        ? (detectQuota(errorHaystack) ??
          (rejected ? { resetAt: rejected.resetsAt ?? new Date(Date.now() + DEFAULT_QUOTA_WAIT_MS).toISOString(), parsed: !!rejected.resetsAt, text: '사용 한도 도달' } : undefined))
        : undefined;
    const endedAt = nowIso();
    let message: LeadMessage;
    if (proc.aborted) {
      message = { at: endedAt, from: 'note', text: this.stopReason ?? '팀장을 멈췄습니다.' };
    } else if (proc.timedOut) {
      message = { at: endedAt, from: 'note', text: `한 번 실행 최대 시간(${this.maxMinutes}분)이 지나 팀장을 멈췄습니다. 자동 이어가기가 켜져 있으면 이어서 진행합니다.` };
    } else if (quota) {
      message = { at: endedAt, from: 'error', text: `Claude Code 사용 한도에 걸렸습니다. ${shortTime(quota.resetAt)} 이후에 다시 깨울 수 있습니다. (${firstLine(quota.text, 160)})` };
    } else if (proc.spawnError) {
      message = { at: endedAt, from: 'error', text: `Claude Code를 실행하지 못했습니다: ${proc.spawnError.message}` };
    } else if (failed) {
      const why = firstLine(parsed.errorText) || firstLine(proc.stderr.slice(-2000)) || `종료 코드 ${proc.exitCode}`;
      message = { at: endedAt, from: 'error', text: `팀장 실행이 실패했습니다: ${why} (자세한 내용: .agent-team/logs/lead.log)` };
    } else {
      message = { at: endedAt, from: 'lead', text: clipText(parsed.responseText?.trim() || '(보고 없이 끝났습니다)') };
    }
    message.durationMs = proc.durationMs;
    if (parsed.costUsd !== undefined) {
      message.costUsd = Math.round(parsed.costUsd * 10000) / 10000;
    }
    const day = localDay();
    await this.write((r) => {
      r.sessionId = parsed.sessionId ?? seenSession ?? (input.newSession ? undefined : r.sessionId);
      r.running = undefined;
      r.lastEndedAt = endedAt;
      if (quota) {
        r.pausedUntil = quota.resetAt;
        r.pauseReason = firstLine(quota.text, 200);
      }
      r.messages.push(message);
      if (parsed.costUsd) {
        r.cost = r.cost?.day === day ? { day, usd: r.cost.usd + parsed.costUsd } : { day, usd: parsed.costUsd };
      }
    });
    this.stopReason = undefined;
    // Agent Teams tool calls cut off by the end of the run would look "busy" for 15 minutes.
    if (store.stateExists()) {
      await store
        .updateState((s) => {
          s.orchestrator.calls = {};
        })
        .catch(() => undefined);
    }
    log(`팀장(Claude Code) 끝: ${message.from === 'lead' ? '보고 받음' : firstLine(message.text, 120)}${parsed.costUsd !== undefined ? ` · 비용 약 $${parsed.costUsd.toFixed(4)}` : ''}`);
  }
}

/** Today's lead cost from the record. */
export function leadCostToday(record: LeadRecord, now = new Date()): number {
  return record.cost?.day === localDay(now) ? record.cost.usd : 0;
}
