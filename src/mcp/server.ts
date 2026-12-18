import * as path from 'path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { attemptNumber, EffortSchema, TaskStatusSchema, WORKER_ID_PATTERN, type BacklogItem, type Task, type TeamState, type WorkersConfig } from '../shared/types';
import { DEFAULT_LOCK_TTL_MS, errorMessage, isFinalStatus, lateAttempt, nowIso, StateStore } from '../shared/stateStore';
import { attemptChain, shortTime, triggerPrompt } from '../shared/templates';
import { findViolations } from '../shared/paths';
import {
  approvedQueue,
  BacklogError,
  currentPhase,
  inProgressItems,
  MAX_OPEN_PROPOSALS,
  openProposalCount,
  phaseProgress,
  planPhases,
  proposeItems,
  updateItemByAi,
  updatePhase,
  PLAIN_MAX,
  setItemPlain,
} from '../shared/backlog';
import { findRecurringIssues, issuesForTask } from '../shared/insights';
import { RuleError } from '../shared/rules';
import { purposeOf, syncRulesAndPurpose } from '../shared/projectInfo';
import { beginCheckpoint } from '../shared/checkpoints';
import { DEFER_CLI_ENV, DispatchError, Dispatcher } from './dispatcher';
import { effortLevels, modelChoices, savedAgyModels, workerKind } from '../shared/workerModels';
import { commandAccess } from '../shared/pathGuard';
import { audienceGuide, audienceOf } from '../shared/audience';
import { ChangeRequestError, listChangeRequests, writeChangeRequest } from '../shared/changeRequests';

export const SERVER_NAME = 'agent-teams';
export const SERVER_VERSION = '0.2.0';
const PROGRESS_INTERVAL_MS = 10_000;

// ---------------------------------------------------------------------------
// Payload helpers (snake_case, what the orchestrator model reads)
// ---------------------------------------------------------------------------


/**
 * How a worker's model and effort are chosen, for list_workers: fixed by the user, or "auto" (the orchestrator picks
 * per task; models only from model_choices). Chat workers pick their own model in the chat panel.
 */
function modelEffortInfo(w: WorkersConfig['workers'][number], agyModels: string[]): Record<string, unknown> {
  if (w.mode !== 'cli') {
    return { model: 'chat (채팅창에서 정함, 확장에서 바꿀 수 없음)', ...(w.model ? { wanted_model: w.model } : {}), supports_effort: false };
  }
  const levels = effortLevels(w);
  const choices = modelChoices(w, agyModels);
  const commands = commandAccess(w.cliConfig?.command, w.cliConfig?.args);
  return {
    can_run_commands: commands.level,
    ...(commands.allowed.length ? { allowed_commands: commands.allowed } : {}),
    model: w.model ? w.model : 'auto',
    model_fixed_by_user: !!w.model,
    ...(w.model ? {} : { model_choices: choices }),
    effort: levels.length ? (w.effort ?? 'auto') : 'unsupported',
    effort_fixed_by_user: !!w.effort,
    supports_effort: levels.length > 0,
    ...(levels.length && !w.effort ? { effort_levels: levels } : {}),
  };
}

function json(value: unknown, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], isError };
}

function fail(message: string): CallToolResult {
  return json({ error: message }, true);
}

function clip(text: string | undefined, max: number): string | undefined {
  if (!text) {
    return undefined;
  }
  return text.length > max ? `…${text.slice(-max)}` : text;
}

export function taskPayload(task: Task, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const r = task.result;
  const payload: Record<string, unknown> = {
    task_id: task.id,
    title: task.title,
    status: task.status,
    worker_id: task.workerId,
  };
  if (task.originalWorkerId !== task.workerId) {
    payload.original_worker_id = task.originalWorkerId;
  }
  if (task.backlogItemId) payload.item_id = task.backlogItemId;
  if (task.phaseId) payload.phase_id = task.phaseId;
  if (task.waitingFor) {
    payload.waiting_for = task.waitingFor;
    if (task.waitingUntil) payload.waiting_until = task.waitingUntil;
  }
  if (task.status === 'IN_PROGRESS' && task.activity?.length) {
    payload.last_activity = task.activity[task.activity.length - 1].text;
  }
  if (task.status === 'IN_PROGRESS' && task.progress?.total) {
    payload.progress = `${task.progress.done}/${task.progress.total}${task.progress.current ? ` (지금: ${task.progress.current})` : ''}`;
  }
  if (task.model) payload.model = task.model;
  if (task.effort) payload.effort = task.effort;
  if (task.chat?.model) payload.chat_model = task.chat.model;
  if (task.chat?.wantedModel) payload.chat_wanted_model = task.chat.wantedModel;
  if (task.chat?.pathViolations?.length) payload.chat_path_violations = task.chat.pathViolations;
  if (r) {
    payload.summary = r.summary;
    if (r.unverifiedCommands?.length) {
      payload.unverified_commands = r.unverifiedCommands;
      payload.unverified_hint = '워커가 확인 명령을 실행할 권한이 없어 결과가 확인되지 않았습니다. changed_files를 직접 읽어 검토하고, 같은 지시를 다시 시키지 마세요.';
    }
    payload.changed_files = r.changedFiles;
    if (r.notes) payload.notes = r.notes;
    if (r.verifiedByGit !== undefined) payload.changed_files_verified_by_git = r.verifiedByGit;
    if (r.pathViolations?.length) payload.path_violations = r.pathViolations;
    if (r.failure) payload.failure = r.failure;
    if (r.failureReason) payload.failure_reason = r.failureReason;
    if (r.durationMs !== undefined) payload.duration_seconds = Math.round(r.durationMs / 100) / 10;
    if (r.costUsd !== undefined) payload.cost_usd = Math.round(r.costUsd * 10000) / 10000;
    if (r.tokens) payload.tokens = r.tokens;
    if (r.sessionId) payload.session_id = r.sessionId;
    if (r.logFile) payload.log_file = r.logFile;
  }
  if (task.checks) {
    payload.checks = {
      status: task.checks.status,
      results: task.checks.results.map((c) => ({
        name: c.name,
        ok: c.ok,
        exit_code: c.exitCode,
        ...(c.error ? { error: c.error } : {}),
        ...(!c.ok && c.outputTail ? { output_tail: clip(c.outputTail, 800) } : {}),
      })),
    };
  }
  if (task.attempts.length > 1 || task.attempts.some((a) => a.outcome === 'FAILED')) {
    payload.attempts = attemptChain(task.attempts);
  }
  return { ...payload, ...extra };
}

function nextStepFor(task: Task, config: WorkersConfig | undefined): string {
  if (task.waitingFor === 'paused') {
    return '사용자가 "전부 멈춤"을 눌러 대기 중입니다. 새 작업을 맡기지 말고 지금까지 상황을 짧게 보고한 뒤 멈추세요.';
  }
  if (task.waitingFor === 'host') {
    return 'VS Code의 Agent Teams가 곧 실행합니다(몇 초). wait_for_task로 결과를 기다리세요.';
  }
  if (task.waitingFor === 'conflict') {
    return '같은 파일 범위를 고치는 다른 작업이 진행 중이라 차례를 기다립니다(실패 아님). 앞 작업이 끝나면 자동으로 시작됩니다. wait_for_task로 기다리거나 다른 일을 먼저 하세요.';
  }
  if (task.waitingFor === 'quota') {
    return `워커의 사용 한도가 차서 ${shortTime(task.waitingUntil)}에 자동으로 이어집니다(실패 아님). 다른 워커로 할 수 있는 일을 먼저 하거나, 없으면 짧게 보고하고 마치세요. 한도가 풀리면 Agent Teams가 다시 깨웁니다.`;
  }
  if (task.status === 'DONE') {
    if (task.checks?.status === 'pending' || task.checks?.status === 'running') {
      return '작업은 끝났고 자동 검사(검증 훅)가 진행 중입니다. wait_for_task로 결과를 기다리세요.';
    }
    if (task.checks?.status === 'failed') {
      return '자동 검사(checks)가 실패했습니다. output_tail을 보고 dispatch_task(..., followup_of=task_id)로 같은 워커에게 수정을 지시하세요(같은 단계는 최대 2번까지).';
    }
    const base = task.result?.pathViolations?.length
      ? '허용 범위 밖 수정(path_violations)이 있습니다. changed_files를 검토하고 사용자에게 알리세요.'
      : 'changed_files를 열어 결과를 검토하세요.';
    return task.backlogItemId && task.phaseId
      ? `${base} 이 단계의 작업이 모두 괜찮으면 update_backlog_item(item_id="${task.backlogItemId}", phase_id="${task.phaseId}", phase_status="done", phase_summary="...")로 단계를 마치세요.`
      : base;
  }
  if (task.status === 'FAILED') {
    if (task.result?.failure === 'TIMEOUT') {
      return '작업이 너무 큽니다. 더 작은 작업으로 나눠 다시 dispatch_task 하세요.';
    }
    return 'failure_reason을 확인하고, reroute_candidates의 워커에게 dispatch_task(..., reroute_of=task_id)로 다시 맡기거나 작업을 나누세요.';
  }
  const worker = config?.workers.find((w) => w.id === task.workerId);
  if (task.workerMode === 'queue') {
    if (worker?.queueConfig?.chatAdapter && worker.queueConfig.chatAdapter !== 'none') {
      return task.status === 'PENDING'
        ? '채팅창 워커 대기열에 있습니다. VS Code가 열려 있으면 자동 전송됩니다. wait_for_task로 결과를 기다리세요.'
        : '채팅창에서 작업 중입니다. wait_for_task로 결과를 기다리세요.';
    }
    return `사용자에게 ${task.workerId} 워커 창에서 다음 문구를 실행하도록 안내하세요: "${triggerPrompt(task.workerId)}" 그 뒤 wait_for_task로 확인하세요.`;
  }
  return '아직 진행 중입니다. wait_for_task로 계속 기다리세요.';
}

function itemPayload(item: BacklogItem, state: TeamState, detailed = true): Record<string, unknown> {
  const progress = phaseProgress(item);
  const phase = currentPhase(item);
  const out: Record<string, unknown> = {
    item_id: item.id,
    title: item.title,
    status: item.status,
    priority: item.priority,
    source: item.source,
  };
  if (detailed) {
    out.detail = item.detail;
    if (item.plain) out.plain = item.plain;
    if (item.note) out.note = item.note;
  }
  if (item.phases.length) {
    out.progress = `${progress.done}/${progress.total} 단계 완료`;
    if (phase) out.current_phase = phase.id;
    if (detailed) {
      out.phases = item.phases.map((p) => ({
        phase_id: p.id,
        title: p.title,
        status: p.status,
        ...(p.status !== 'done' ? { goal: p.goal, done_when: p.doneWhen } : {}),
        ...(p.summary ? { summary: p.summary } : {}),
        ...(p.fixAttempts ? { fix_attempts: p.fixAttempts } : {}),
        tasks: p.taskIds.map((id) => {
          const t = state.tasks.find((x) => x.id === id);
          return t ? { task_id: id, status: t.status, ...(t.checks ? { checks: t.checks.status } : {}) } : { task_id: id, status: 'deleted' };
        }),
      }));
    }
  } else if (detailed && item.taskIds.length) {
    out.tasks = item.taskIds.map((id) => {
      const t = state.tasks.find((x) => x.id === id);
      return t ? { task_id: id, status: t.status, ...(t.checks ? { checks: t.checks.status } : {}) } : { task_id: id, status: 'deleted' };
    });
  }
  if (item.category === 'hook' && item.hook) out.hook = item.hook;
  return out;
}

function backlogNextStep(state: TeamState): string {
  if (state.control.paused) {
    return '사용자가 "전부 멈춤"을 눌렀습니다. 아무 작업도 맡기지 말고 멈추세요.';
  }
  const active = inProgressItems(state)[0];
  if (active) {
    const phase = currentPhase(active);
    if (!active.phases.length) {
      return `진행 중인 항목 ${active.id} "${active.title}"를 이어서 하세요. 크면 plan_phases로 단계를 나누고, 작업은 dispatch_task(item_id="${active.id}")로 맡기세요.`;
    }
    if (phase) {
      return `항목 ${active.id}의 ${phase.id} "${phase.title}"(${phase.status})를 진행하세요. 작업은 dispatch_task(item_id="${active.id}", phase_id="${phase.id}")로 맡기고, 끝나면 update_backlog_item으로 단계를 완료하세요.`;
    }
    return `항목 ${active.id}의 단계가 모두 끝났습니다. update_backlog_item(item_id="${active.id}", status="done", note="결과 요약")으로 마치세요.`;
  }
  const next = approvedQueue(state)[0];
  if (next) {
    return `승인 대기열 맨 위 항목 ${next.id} "${next.title}"를 시작하세요. 크면 plan_phases로 단계를 나누고, 작으면 바로 dispatch_task(item_id="${next.id}")로 맡기세요.`;
  }
  const blocked = state.backlog.filter((i) => i.status === 'blocked');
  const waiting = openProposalCount(state);
  if (waiting >= 3) {
    return `승인할 항목이 없고, 사용자 승인을 기다리는 제안이 ${waiting}개 있습니다. 새로 제안하지 말고 짧게 보고한 뒤 멈추세요.${blocked.length ? ` 막힌 항목 ${blocked.map((b) => b.id).join(', ')}도 함께 알리세요.` : ''}`;
  }
  return '승인된 할 일이 없습니다. 코드를 고치지 말고 프로젝트를 상세히 검토(버그 위험, 테스트 공백, 보안, 성능, 문서, 사용성, 자동화·훅 기회)한 뒤 propose_items로 근거가 있는 제안 3~7개를 올리고, 짧게 보고한 다음 멈추세요.';
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export interface AgentTeamsServerOptions {
  workspace: string;
  log?: (message: string) => void;
  dispatcher?: Dispatcher;
}

const HookProposalSchema = z.object({
  target: z.enum(['agent-teams', 'copilot', 'claude']).describe('agent-teams: 작업이 끝날 때마다 실행할 검사 명령 / copilot, claude: 각 도구 자체 훅 아이디어'),
  name: z.string().min(1).max(100),
  command: z.string().optional().describe('agent-teams 훅의 실행 프로그램 (예: npm)'),
  args: z.array(z.string()).optional().describe('인자 (예: ["test"])'),
  workers: z.array(z.string()).optional().describe('이 워커의 작업에만 실행 (비우면 전체)'),
  paths: z.array(z.string()).optional().describe('바뀐 파일이 이 경로(glob)에 해당할 때만 실행'),
  event: z.string().optional().describe('copilot/claude 훅 이벤트 (예: PostToolUse)'),
  snippet: z.string().max(4000).optional().describe('copilot/claude 훅 설정 예시'),
});

export function createAgentTeamsServer(options: AgentTeamsServerOptions): { server: McpServer; dispatcher: Dispatcher; store: StateStore } {
  const log = options.log ?? ((m: string) => process.stderr.write(`[agent-teams] ${m}\n`));
  const store = options.dispatcher?.store ?? new StateStore(options.workspace, log);
  const dispatcher = options.dispatcher ?? new Dispatcher({ store, host: 'mcp', log, deferCli: process.env[DEFER_CLI_ENV] === '1' });
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'Agent Teams: 여러 AI 워커에게 작업을 나눠 맡기고 할 일 목록을 끝까지 진행하는 도구입니다. 시작할 때 list_workers와 get_backlog를 호출하고, dispatch_task로 지시한 뒤 wait_for_task로 결과를 받으세요. 결과의 next_step을 따르세요. 사용자가 승인하지 않은 제안은 실행하지 마세요.',
    },
  );

  const loadConfig = async (): Promise<WorkersConfig | undefined> => (await store.tryLoadConfig()).config;

  /** Records orchestrator activity (used to tell whether Copilot is busy, and shown in the dashboard). */
  const tracked = async (tool: string, fn: () => Promise<CallToolResult>): Promise<CallToolResult> => {
    const id = await store.beginOrchestratorCall(tool).catch(() => undefined);
    try {
      return await fn();
    } finally {
      if (id) {
        await store.endOrchestratorCall(id).catch(() => undefined);
      }
    }
  };

  const finalPayload = async (task: Task): Promise<Record<string, unknown>> => {
    const config = await loadConfig();
    await dispatcher.refreshRuntime().catch(() => undefined);
    const extra: Record<string, unknown> = { next_step: nextStepFor(task, config) };
    if (task.status === 'FAILED' && config) {
      extra.reroute_candidates = dispatcher.rerouteCandidates(config, task);
    }
    if (!isFinalStatus(task.status)) {
      extra.elapsed_seconds = Math.round((Date.now() - Date.parse(task.startedAt ?? task.createdAt)) / 1000);
    }
    const checksBusy = task.checks?.status === 'pending' || task.checks?.status === 'running';
    if (isFinalStatus(task.status) && !checksBusy) {
      const state = await store.readState();
      const issues = issuesForTask(state.tasks, task.id);
      if (issues.length) {
        extra.recurring_issue_hint = issues
          .map((i) => `워커 ${i.workerId}: "${i.label}" ${i.count}회 (작업 ${i.taskIds.join(', ')}) → manage_worker_rules로 규칙을 추가하거나 기존 규칙을 고치세요.`)
          .join(' / ');
      }
      await store.markDelivered([task.id]).catch(() => undefined);
    }
    return taskPayload(task, extra);
  };

  const progressReporter = (extra: { _meta?: { progressToken?: string | number }; sendNotification: (n: never) => Promise<void> }) => {
    const token = extra._meta?.progressToken;
    let lastSent = 0;
    let count = 0;
    return (task: Task, elapsedMs: number) => {
      if (token === undefined || Date.now() - lastSent < PROGRESS_INTERVAL_MS) {
        return;
      }
      lastSent = Date.now();
      count++;
      const last = task.attempts[task.attempts.length - 1];
      const activity = task.activity?.length ? ` · ${task.activity[task.activity.length - 1].text}` : '';
      const message = `${task.id} ${task.status} — ${last?.workerId ?? task.workerId} 작업 중 (${Math.round(elapsedMs / 1000)}초)${activity}`;
      extra
        .sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: count, message } } as never)
        .catch(() => undefined);
    };
  };

  // 1. list_workers ---------------------------------------------------------------
  server.registerTool(
    'list_workers',
    {
      title: '워커 목록',
      description:
        '활성화된 워커들의 ID, 이름, 역할, 실행 방식(cli/queue), 수정 허용 경로, 대체 워커, 실행 가능 여부(available), 사용 한도 휴식(paused_until), 반복 문제(recurring_issues)를 반환합니다. 작업을 나누기 전에 반드시 먼저 호출하세요.',
      inputSchema: { include_disabled: z.boolean().optional().describe('꺼진 워커도 포함할지 (기본 false)') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ include_disabled }) =>
      tracked('list_workers', async () => {
        const result = await store.tryLoadConfig();
        if (result.missing) {
          return json({ workers: [], message: '아직 워커 설정이 없습니다. VS Code의 Agent Teams 대시보드에서 설정을 만들거나, dispatch_task를 호출하면 기본 설정이 자동으로 만들어집니다.' });
        }
        if (!result.config) {
          return fail(`워커 설정 파일에 오류가 있습니다: ${result.error}`);
        }
        const config = result.config;
        const state = await dispatcher.refreshRuntime();
        const issues = findRecurringIssues(state.tasks);
        const rules = await dispatcher.rules.list().catch(() => []);
        const agyModels = config.workers.some((w) => w.mode === 'cli' && !w.model && workerKind(w.cliConfig?.command) === 'agy') ? await savedAgyModels() : [];
        const workers = config.workers
          .filter((w) => include_disabled || w.enabled)
          .map((w) => {
            const active = state.tasks.filter((t) => t.workerId === w.id && !isFinalStatus(t.status));
            const chat = w.mode === 'queue' && w.queueConfig?.chatAdapter && w.queueConfig.chatAdapter !== 'none' ? w.queueConfig.chatAdapter : undefined;
            const usage = state.workerUsage[w.id];
            const cap = dispatcher.capacity(w);
            const own = issues.filter((i) => i.workerId === w.id);
            return {
              id: w.id,
              name: w.name,
              enabled: w.enabled,
              mode: w.mode,
              delivery: w.mode === 'cli' ? 'background-cli' : chat ? `chat:${chat}` : 'manual-trigger',
              role: w.role,
              ...(w.strengths?.length ? { strengths: w.strengths } : {}),
              allowed_paths: w.allowedPaths,
              fallback_workers: w.fallbackWorkers,
              available: dispatcher.isAvailable(w),
              parallel: w.mode === 'cli',
              ...modelEffortInfo(w, agyModels),
              supports_followup: !!w.cliConfig?.resumeArgs?.length,
              active_tasks: active.length,
              max_parallel: cap.maxParallel,
              capacity: w.enabled ? cap.state : undefined,
              ...(dispatcher.pausedUntil(w.id) ? { paused_until: dispatcher.pausedUntil(w.id), pause_reason: state.workerPauses[w.id]?.reason } : {}),
              ...(usage && usage.utilization !== undefined
                ? {
                    usage_percent: Math.round(usage.utilization * 100),
                    usage_remaining_percent: cap.remainingPercent,
                    usage_resets_at: usage.resetsAt,
                    usage_window: usage.limitType,
                    usage_checked_at: usage.at,
                    usage_source: usage.source,
                  }
                : {}),
              ...(own.length ? { recurring_issues: own.map((i) => ({ issue: i.label, count: i.count, task_ids: i.taskIds })) } : {}),
              rules: rules.filter((r) => r.workerId === w.id || r.workerId === '*').length,
            };
          });
        const audience = audienceOf(config);
        return json({
          orchestrator: config.orchestrator,
          project_purpose: purposeOf(config) || null,
          user_audience: audience,
          writing_guide: audienceGuide(audience),
          paused: state.control.paused || undefined,
          can_grant_paths: config.orchestratorCanGrantPaths !== false,
          routing_hint:
            'capacity가 free이고 usage_remaining_percent가 높은 워커를 먼저 고르세요. low_quota·busy 워커의 일은 다른 워커에게 맡기고, 그 워커의 allowed_paths 밖이면 extra_allowed_paths로 이번 작업에만 권한을 주세요.',
          workers,
        });
      }),
  );

  // 2. dispatch_task --------------------------------------------------------------------
  server.registerTool(
    'dispatch_task',
    {
      title: '작업 지시',
      description:
        '워커에게 작업을 지시합니다. cli 워커는 백그라운드에서 바로 실행되고(실패하면 자동 재시도·대체 워커로 재라우팅, 사용 한도가 차면 한도가 풀릴 때까지 대기), wait_seconds 동안 결과를 기다립니다. 그 안에 끝나지 않으면 IN_PROGRESS를 반환하니 wait_for_task로 기다리세요. queue 워커는 대기열에 등록됩니다(채팅창 워커는 자동 전송). 할 일 항목의 작업이면 item_id(와 phase_id)를 꼭 넣으세요.',
      inputSchema: {
        worker_id: z.string().regex(WORKER_ID_PATTERN).describe('list_workers에서 확인한 워커 ID'),
        title: z.string().min(1).max(200).describe('작업 제목(짧게)'),
        instruction: z.string().min(1).describe('구체적인 지시: 목표, 요구사항, 완료 조건, 수정 범위. 워커는 질문할 수 없으니 필요한 정보를 모두 적으세요.'),
        context_files: z.array(z.string()).optional().describe('워커가 먼저 읽어야 할 파일(워크스페이스 기준 상대 경로)'),
        wait_seconds: z.number().int().min(0).max(600).optional().describe('결과를 기다릴 최대 초. 기본: cli 90초, queue 0초'),
        effort: EffortSchema.optional().describe('생각 강도(none~max). list_workers의 effort가 "auto"인 워커에만 적용됩니다(사용자가 고정했으면 그 값을 씀). 단순·기계적 작업은 low, 보통 기능은 medium, 어려운 설계·디버깅은 high'),
        model: z.string().optional().describe('모델. list_workers의 model이 "auto"인 워커에만 쓰고, 그 워커의 model_choices 중에서 고르세요(빠름→강함 순). 사용자가 고정한 워커는 무시됩니다. 빼면 워커 기본 모델'),
        followup_of: z.string().optional().describe('이전 작업 ID. 같은 워커의 세션을 이어서 수정 지시할 때'),
        reroute_of: z.string().optional().describe('실패한 작업 ID. 그 작업을 다른 워커에게 다시 맡길 때(허용 경로를 이어받음)'),
        item_id: z.string().optional().describe('이 작업이 속한 할 일 항목 ID (get_backlog의 item_id)'),
        phase_id: z.string().optional().describe('이 작업이 속한 단계 ID (예: P1). 단계로 나뉜 항목이면 필수'),
        extra_allowed_paths: z
          .array(z.string().min(1).max(300))
          .max(10)
          .optional()
          .describe(
            '이번 작업에만 추가로 허용할 수정 경로(워크스페이스 상대 경로·glob, 최대 10개). 워커의 allowed_paths 밖 일을 맡길 때 쓰세요. 설정은 바뀌지 않고 이 작업(과 그 후속·재지시)에만 적용됩니다. 워크스페이스 전체(**), 밖(..), 보호 경로(.agent-team, .git, .vscode, node_modules, AI 지침서)는 거절됩니다.',
          ),
        extra_paths_reason: z.string().max(500).optional().describe('extra_allowed_paths가 왜 필요한지 (extra_allowed_paths를 쓰면 필수)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args, extra) =>
      tracked('dispatch_task', async () => {
        let task: Task;
        try {
          task = await dispatcher.dispatchNew({
            workerId: args.worker_id,
            title: args.title,
            instruction: args.instruction,
            contextFiles: args.context_files,
            effort: args.effort,
            model: args.model,
            followupOf: args.followup_of,
            rerouteOf: args.reroute_of,
            itemId: args.item_id,
            phaseId: args.phase_id,
            extraAllowedPaths: args.extra_allowed_paths,
            extraPathsReason: args.extra_paths_reason,
          });
        } catch (error) {
          return fail(error instanceof DispatchError ? error.message : `작업을 등록하지 못했습니다: ${errorMessage(error)}`);
        }
        const waitSeconds = task.waitingFor && task.waitingFor !== 'host' && task.waitingFor !== 'conflict' ? 0 : args.wait_seconds ?? (task.workerMode === 'cli' ? 90 : 0);
        const latest =
          waitSeconds > 0
            ? await dispatcher.waitFor(task.id, waitSeconds * 1000, { signal: extra.signal, onTick: progressReporter(extra) })
            : await store.getTask(task.id);
        return json(await finalPayload(latest ?? task));
      }),
  );

  // 3. wait_for_task ------------------------------------------------------------------------
  server.registerTool(
    'wait_for_task',
    {
      title: '결과 기다리기',
      description: '작업이 DONE/FAILED가 되고 자동 검사(checks)가 끝날 때까지(또는 timeout_seconds까지) 기다린 뒤 상태와 결과를 반환합니다. 아직 진행 중이면 다시 호출하세요.',
      inputSchema: {
        task_id: z.string().min(1),
        timeout_seconds: z.number().int().min(0).max(600).optional().describe('최대 대기 초 (기본 120)'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args, extra) =>
      tracked('wait_for_task', async () => {
        const existing = await store.getTask(args.task_id);
        if (!existing) {
          return fail(`작업 '${args.task_id}'를 찾을 수 없습니다. get_team_board로 확인하세요.`);
        }
        const timeout = existing.waitingFor && existing.waitingFor !== 'host' && existing.waitingFor !== 'conflict' ? Math.min(args.timeout_seconds ?? 5, 30) : args.timeout_seconds ?? 120;
        const task = await dispatcher.waitFor(args.task_id, timeout * 1000, {
          signal: extra.signal,
          onTick: progressReporter(extra),
        });
        if (!task) {
          return fail(`작업 '${args.task_id}'가 삭제되었습니다.`);
        }
        return json(await finalPayload(task));
      }),
  );

  // 4. fetch_my_task ------------------------------------------------------------------------
  server.registerTool(
    'fetch_my_task',
    {
      title: '내 작업 가져오기 (워커용)',
      description:
        '워커가 자신에게 배정된 작업을 가져옵니다. 채팅창으로 이미 전달된 진행 중 작업이 있으면 그것을, 없으면 가장 오래된 대기 작업을 IN_PROGRESS로 바꿔 반환합니다. 작업을 마치면 submit_task_result로 보고하세요.',
      inputSchema: { worker_id: z.string().regex(WORKER_ID_PATTERN) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ worker_id }) => {
      const config = await loadConfig();
      const worker = config?.workers.find((w) => w.id === worker_id);
      if (config && !worker) {
        return fail(`워커 '${worker_id}'가 설정에 없습니다.`);
      }
      if (worker && worker.mode !== 'queue') {
        // A CLI worker's tasks are run by Agent Teams itself; taking one here would run the same work twice.
        return fail(`워커 '${worker_id}'는 Agent Teams가 직접 실행하는 백그라운드(cli) 워커라 fetch_my_task를 쓸 수 없습니다.`);
      }
      const state = await store.readState();
      let task = state.tasks
        .filter((t) => t.workerId === worker_id && t.status === 'IN_PROGRESS' && t.workerMode === 'queue' && t.chat)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
      if (!task && state.control.paused) {
        return json({ task: null, message: '사용자가 "전부 멈춤"을 눌러 지금은 새 작업을 줄 수 없습니다.' });
      }
      if (!task) {
        task = (await store.claimNextPending(worker_id, { pid: process.pid, host: 'mcp', startedAt: nowIso() })) as Task;
      }
      if (!task) {
        return json({ task: null, message: '대기 중인 작업이 없습니다.' });
      }
      const rules = await dispatcher.rules.rulesFor(worker_id).catch(() => []);
      return json({
        task: {
          task_id: task.id,
          attempt: attemptNumber(task),
          title: task.title,
          instruction: task.instruction,
          context_files: task.contextFiles,
          allowed_paths: task.allowedPaths,
          ...(task.grantedPaths?.length ? { granted_paths: task.grantedPaths, grant_reason: task.grantReason } : {}),
          previous_attempts: task.attempts.filter((a) => a.outcome === 'FAILED').map((a) => ({ worker_id: a.workerId, failure: a.failure, message: a.message })),
        },
        rules: [
          '질문하지 말고 주어진 정보로 끝까지 진행하세요. 가정한 내용은 notes에 적으세요.',
          'allowed_paths 밖의 파일은 수정하지 마세요(비어 있으면 제한 없음).',
          ...rules.map((r) => r.rule),
          `끝나면 submit_task_result(task_id="${task.id}", attempt=${attemptNumber(task)}, status="DONE" 또는 "FAILED", summary, changed_files, notes)를 호출하세요.`,
        ],
      });
    },
  );

  // 5. submit_task_result -------------------------------------------------------------------
  server.registerTool(
    'submit_task_result',
    {
      title: '결과 보고 (워커용)',
      description: '워커가 작업 결과를 보고합니다. 작업 상태가 DONE 또는 FAILED로 바뀌고 오케스트레이터에게 전달됩니다.',
      inputSchema: {
        task_id: z.string().min(1),
        attempt: z.number().int().min(1).optional().describe('작업을 받을 때 함께 받은 시도 번호(attempt)'),
        status: z.enum(['DONE', 'FAILED']),
        summary: z.string().min(1).describe('한 일 요약 (실패면 실패 사유)'),
        changed_files: z.array(z.string()).optional().describe('수정하거나 만든 파일(워크스페이스 기준 상대 경로)'),
        notes: z.string().optional().describe('가정한 내용, 남은 문제, 후속 제안'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      const task = await store.getTask(args.task_id);
      if (!task) {
        return fail(`작업 '${args.task_id}'를 찾을 수 없습니다.`);
      }
      if (isFinalStatus(task.status)) {
        return json({ task_id: task.id, status: task.status, message: '이미 완료 처리된 작업입니다. 결과는 변경하지 않았습니다.' });
      }
      if (task.workerMode === 'cli') {
        // A background worker is running (or will run) it; a report from outside would overwrite its result.
        return fail(`작업 '${task.id}'는 Agent Teams가 백그라운드 워커(${task.workerId})로 직접 실행 중이라 결과를 대신 보고할 수 없습니다.`);
      }
      const late = lateAttempt(task, args.attempt);
      if (late) {
        await store.appendActivity(task.id, [`늦게 도착한 이전 시도(${late}번째)의 결과는 무시했습니다`]).catch(() => undefined);
        return json({
          task_id: task.id,
          ignored: true,
          message: `이 작업은 시간 초과 등으로 이미 다른 담당자에게 넘어갔습니다(지금 ${attemptNumber(task)}번째 시도). 결과는 기록하지 않았으니 더 수정하지 말고 멈추세요.`,
        });
      }
      const changed = args.changed_files ?? [];
      const updated = await store.completeTask(task.id, args.status, {
        summary: args.summary,
        changedFiles: changed,
        notes: args.notes,
        failure: args.status === 'FAILED' ? 'WORKER_FAILED' : undefined,
        failureReason: args.status === 'FAILED' ? args.summary : undefined,
        source: 'mcp',
      });
      const violations = updated?.result?.pathViolations ?? findViolations(changed, task.allowedPaths);
      return json({
        task_id: task.id,
        status: args.status,
        message: '결과를 기록했습니다. 수고하셨습니다.',
        ...(violations.length ? { path_violations: violations, warning: '허용 범위 밖 파일이 포함되어 있습니다. 오케스트레이터가 검토합니다.' } : {}),
      });
    },
  );

  // 6. get_team_board -----------------------------------------------------------------------
  server.registerTool(
    'get_team_board',
    {
      title: '팀 현황판',
      description: '전체 작업 현황(상태별 개수, 최근 작업 목록), 결과를 아직 받지 않은 작업, 파일 락, 전부 멈춤 여부를 반환합니다.',
      inputSchema: { filter_status: TaskStatusSchema.optional().describe('이 상태의 작업만 보기') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ filter_status }) =>
      tracked('get_team_board', async () => {
        await store.ingestResultFiles().catch(() => undefined);
        const state = await store.readState();
        const counts = { PENDING: 0, IN_PROGRESS: 0, DONE: 0, FAILED: 0 };
        state.tasks.forEach((t) => counts[t.status]++);
        const tasks = state.tasks
          .filter((t) => !filter_status || t.status === filter_status)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, 100)
          .map((t) => taskPayload(t, { created_at: t.createdAt, updated_at: t.updatedAt }));
        const undelivered = state.tasks.filter((t) => isFinalStatus(t.status) && !t.deliveredAt && (!t.checks || (t.checks.status !== 'pending' && t.checks.status !== 'running'))).map((t) => t.id);
        const now = Date.now();
        return json({
          ...(state.control.paused ? { paused: true, message: '사용자가 "전부 멈춤"을 눌렀습니다. 새 작업을 맡기지 마세요.' } : {}),
          user_audience: audienceOf(await loadConfig()),
          counts,
          ...(undelivered.length ? { results_not_reviewed: undelivered, hint: '아직 검토하지 않은 결과입니다. wait_for_task로 하나씩 확인하세요.' } : {}),
          tasks,
          locks: state.locks
            .filter((l) => Date.parse(l.expiresAt) > now)
            .map((l) => ({ path: l.path, worker_id: l.workerId, expires_at: l.expiresAt })),
        });
      }),
  );

  // 7. manage_file_lock ---------------------------------------------------------------------
  server.registerTool(
    'manage_file_lock',
    {
      title: '파일 잠금',
      description:
        '여러 워커가 같은 파일을 동시에 고치지 않도록 파일/폴더(glob 가능)를 잠그거나 풉니다. acquire는 하나라도 다른 워커와 겹치면 아무것도 잠그지 않고 conflicts를 반환합니다. release에서 paths에 "*"를 주면 그 워커의 잠금을 모두 풉니다.',
      inputSchema: {
        action: z.enum(['acquire', 'release']),
        worker_id: z.string().regex(WORKER_ID_PATTERN),
        paths: z.array(z.string()).min(1),
        ttl_minutes: z.number().int().min(1).max(24 * 60).optional().describe('잠금 유지 시간(분, 기본 30). 작업이 끝나면 자동으로도 풀립니다.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) =>
      tracked('manage_file_lock', async () => {
        if (args.action === 'acquire') {
          const result = await store.acquireLocks(args.worker_id, args.paths, args.ttl_minutes ? args.ttl_minutes * 60_000 : DEFAULT_LOCK_TTL_MS);
          return json(
            result.ok
              ? { ok: true, acquired: result.acquired.map((l) => ({ path: l.path, expires_at: l.expiresAt })) }
              : {
                  ok: false,
                  conflicts: result.conflicts.map((c) => ({ path: c.path, held_by: c.heldBy, locked_path: c.lockedPath, expires_at: c.expiresAt })),
                  message: '다른 워커가 잠근 경로와 겹칩니다. 그 작업이 끝난 뒤 다시 시도하거나 다른 파일로 작업을 나누세요.',
                },
          );
        }
        const released = await store.releaseLocks(args.worker_id, args.paths);
        return json({ ok: true, released });
      }),
  );

  // 8. get_backlog --------------------------------------------------------------------------
  server.registerTool(
    'get_backlog',
    {
      title: '할 일 목록',
      description:
        '할 일 목록(backlog)을 반환합니다: 진행 중 항목(단계와 현재 단계 포함), 사용자가 승인한 대기열(순서대로), 승인을 기다리는 제안 수, 막힌 항목. next_step을 따르세요. 사용자가 승인하지 않은 제안(proposed)은 진행하면 안 됩니다.',
      inputSchema: { include_done: z.boolean().optional().describe('최근 완료/거절 항목도 포함할지 (기본 false)') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ include_done }) =>
      tracked('get_backlog', async () => {
        const state = await store.readState();
        const proposals = state.backlog.filter((i) => i.status === 'proposed');
        const config = await loadConfig();
        const audience = audienceOf(config);
        const purpose = purposeOf(config);
        const missingPlain = audience === 'beginner' ? proposals.filter((p) => !p.plain).map((p) => p.id) : [];
        const result: Record<string, unknown> = {
          ...(state.control.paused ? { paused: true } : {}),
          project_purpose: purpose || null,
          ...(purpose ? {} : { purpose_hint: '사용자가 아직 프로젝트 목적을 적지 않았습니다. 목적을 지어내지 말고, 제안을 올릴 때 한 번만 "대시보드 [설정 → 프로젝트 목적]에 적어 주면 더 정확해진다"고 알려 주세요.' }),
          user_audience: audience,
          writing_guide: audienceGuide(audience),
          ...(missingPlain.length
            ? { proposals_missing_plain: missingPlain, plain_hint: '이 제안들은 비개발자용 쉬운 설명이 없어 사용자가 판단하기 어렵습니다. 하던 일을 마친 뒤 update_backlog_item(item_id, plain="쉬운 설명")으로 채우세요.' }
            : {}),
          in_progress: inProgressItems(state).map((i) => itemPayload(i, state)),
          approved_queue: approvedQueue(state).map((i) => itemPayload(i, state)),
          blocked: state.backlog.filter((i) => i.status === 'blocked').map((i) => itemPayload(i, state)),
          proposals_waiting_for_user: proposals.length,
          proposal_titles: proposals.map((p) => p.title),
          ...(await (async () => {
            const open = (await listChangeRequests(store.root, store.dir).catch(() => [])).filter((r) => r.status === 'open');
            return open.length ? { change_requests_open: open.map((r) => `${r.id} ${r.title}`) } : {};
          })()),
          next_step: backlogNextStep(state),
        };
        if (include_done) {
          result.recently_finished = state.backlog
            .filter((i) => i.status === 'done' || i.status === 'rejected')
            .sort((a, b) => (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt))
            .slice(0, 15)
            .map((i) => ({ ...itemPayload(i, state, false), ...(i.note ? { note: i.note } : {}) }));
        }
        return json(result);
      }),
  );

  // 9. update_backlog_item ------------------------------------------------------------------
  server.registerTool(
    'update_backlog_item',
    {
      title: '할 일 상태 변경',
      description:
        '할 일 항목이나 그 단계의 상태를 바꾸고 요약을 남깁니다. 단계를 done으로 바꾸면 Agent Teams가 그 단계의 작업이 모두 끝났고 자동 검사가 통과했는지 확인합니다(통과하지 못하면 거절). 승인·거절은 사용자만 할 수 있습니다. 사용자만 할 수 있는 일(설정·권한 변경, 결정 등)이 있어야 진행할 수 있으면 status를 "blocked"로 하고 note에 사용자가 할 일을 적으세요. in_progress로 두면 자동 이어가기가 같은 항목으로 계속 깨웁니다.',
      inputSchema: {
        item_id: z.string().min(1),
        status: z.enum(['in_progress', 'done', 'blocked']).optional().describe('항목 상태'),
        note: z.string().max(4000).optional().describe('항목 메모 / 완료 시 결과 요약'),
        task_ids: z.array(z.string()).optional().describe('항목에 연결할 작업 ID (dispatch_task에 item_id를 넣었다면 필요 없음)'),
        phase_id: z.string().optional().describe('바꿀 단계 ID (예: P2)'),
        phase_status: z.enum(['in_progress', 'done', 'blocked']).optional(),
        phase_summary: z.string().max(2000).optional().describe('단계에서 한 일 요약 (다음 단계와 이어 깨울 때 쓰임)'),
        plain: z.string().max(PLAIN_MAX).optional().describe('비개발자용 쉬운 설명을 채우거나 고칩니다. 승인 전 제안에도 쓸 수 있습니다(get_backlog의 proposals_missing_plain).'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      tracked('update_backlog_item', async () => {
        try {
          let phaseStarted = false;
          const result = await store.updateState((state) => {
            if (args.plain) {
              setItemPlain(state, args.item_id, args.plain);
            }
            if (args.phase_id && args.phase_status) {
              phaseStarted = updatePhase(state, args.item_id, args.phase_id, { status: args.phase_status, summary: args.phase_summary }).started;
            } else if (args.phase_id && args.phase_summary) {
              const item = state.backlog.find((i) => i.id === args.item_id);
              const phase = item?.phases.find((p) => p.id === args.phase_id);
              if (phase) phase.summary = args.phase_summary;
            }
            if (args.status || args.note || args.task_ids) {
              updateItemByAi(state, args.item_id, { status: args.status, note: args.note, taskIds: args.task_ids });
            }
            const item = state.backlog.find((i) => i.id === args.item_id)!;
            return { item: itemPayload(item, state), next: backlogNextStep(state), phase: currentPhase(item) };
          });
          if (phaseStarted && args.phase_id) {
            // Snapshot now (before the phase's tasks change files); the save point is finished in the background.
            const begun = await beginCheckpoint(store.root, `${args.item_id} ${args.phase_id} 시작 전`).catch(() => undefined);
            void begun?.finished
              .then(async (cp) => {
                if (!cp) return;
                await store.updateState((s) => {
                  const p = s.backlog.find((i) => i.id === args.item_id)?.phases.find((x) => x.id === args.phase_id);
                  if (p) p.checkpointRef = cp.ref;
                });
              })
              .catch(() => undefined);
          }
          return json({ ok: true, item: result.item, next_step: result.next });
        } catch (error) {
          return fail(error instanceof BacklogError ? error.message : errorMessage(error));
        }
      }),
  );

  // 10. plan_phases -------------------------------------------------------------------------
  server.registerTool(
    'plan_phases',
    {
      title: '단계 나누기',
      description:
        '사용자가 승인한 큰 목표를 2~12개의 단계(phase)로 나눕니다. 사용자 승인 없이 바로 적용되며, 이후 단계별로 끝까지 자동 진행하세요. 이미 완료된 단계는 그대로 두고, 남은 단계를 이 목록으로 바꿉니다. 단계는 승인된 목표의 범위 안이어야 합니다(범위 밖은 propose_items).',
      inputSchema: {
        item_id: z.string().min(1),
        phases: z
          .array(
            z.object({
              title: z.string().min(1).max(200),
              goal: z.string().min(1).describe('이 단계에서 이룰 것'),
              done_when: z.string().min(1).describe('완료 기준 (예: "로그인 API 테스트 통과")'),
            }),
          )
          .min(1)
          .max(12),
        reason: z.string().max(1000).optional().describe('이렇게 나눈 이유 (짧게)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      tracked('plan_phases', async () => {
        try {
          const result = await store.updateState((state) => {
            const item = planPhases(state, args.item_id, args.phases);
            if (args.reason) {
              item.note = item.note ? `${item.note}\n단계 계획: ${args.reason}` : `단계 계획: ${args.reason}`;
            }
            return { item: itemPayload(item, state), first: currentPhase(item) };
          });
          return json({
            ok: true,
            item: result.item,
            next_step: result.first
              ? `${result.first.id} "${result.first.title}"부터 진행하세요: dispatch_task(..., item_id="${args.item_id}", phase_id="${result.first.id}"). 사용자 승인 없이 단계별로 끝까지 진행합니다.`
              : 'get_backlog로 다음 할 일을 확인하세요.',
          });
        } catch (error) {
          return fail(error instanceof BacklogError ? error.message : errorMessage(error));
        }
      }),
  );

  // 11. propose_items -----------------------------------------------------------------------
  server.registerTool(
    'propose_items',
    {
      title: '고도화·훅 제안',
      description: `상세 검토 결과를 사용자에게 제안합니다(한 번에 1~7개, 승인 대기 최대 ${MAX_OPEN_PROPOSALS}개). 사용자가 대시보드에서 승인해야 실행됩니다. 각 제안에 근거 파일(evidence), 기대 효과, 위험, 난이도를 반드시 적으세요. 반복 검사를 자동화할 아이디어는 category "hook"과 hook 정보를 넣으세요. 사용자 눈높이(get_backlog의 user_audience)가 beginner면 title을 쉬운 말로 쓰고 plain(쉬운 설명)을 반드시 넣으세요. detail은 워커가 그대로 작업할 수 있게 정확한 기술 용어로 씁니다.`,
      inputSchema: {
        items: z
          .array(
            z.object({
              title: z.string().min(1).max(200),
              detail: z.string().min(1).max(4000).describe('무엇을 왜 어떻게 바꿀지 (정확한 기술 용어로)'),
              plain: z
                .string()
                .max(PLAIN_MAX)
                .optional()
                .describe('비개발자용 쉬운 설명 2~4문장: 지금 무엇이 불편하거나 위험한지 → 승인하면 무엇이 좋아지는지 → 주의할 점. 전문용어·파일 경로 없이. user_audience가 beginner면 필수'),
              category: z.enum(['goal', 'hook']).optional().describe('goal(기본) 또는 hook(자동 검사 제안)'),
              priority: z.enum(['high', 'medium', 'low']).optional(),
              analysis: z.object({
                evidence: z.array(z.string()).min(1).describe('근거: 파일 경로, 작업 ID, 관찰 내용'),
                benefit: z.string().min(1).describe('기대 효과'),
                risk: z.string().min(1).describe('위험·부작용'),
                effort: z.enum(['small', 'medium', 'large']).describe('난이도'),
              }),
              hook: HookProposalSchema.optional(),
            }),
          )
          .min(1)
          .max(7),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      tracked('propose_items', async () => {
        try {
          if (audienceOf(await loadConfig()) === 'beginner') {
            const missing = args.items.filter((i) => !i.plain?.trim()).map((i) => i.title);
            if (missing.length) {
              return fail(`사용자가 비개발자(user_audience: beginner)라서 제안마다 plain(쉬운 설명)이 필요합니다. 빠진 제안: ${missing.join(', ')}. title도 쉬운 말로 고쳐서 다시 올려 주세요.`);
            }
          }
          const result = await store.updateState((state) => proposeItems(state, args.items));
          return json({
            added: result.added.map((i) => ({ item_id: i.id, title: i.title, category: i.category })),
            ...(result.skipped.length ? { skipped: result.skipped } : {}),
            next_step: '사용자가 대시보드 [홈]에서 승인하면 진행됩니다. 제안 내용을 짧게 보고하고 멈추세요. 승인된 항목이 생기면 다시 깨워집니다.',
          });
        } catch (error) {
          return fail(error instanceof BacklogError ? error.message : errorMessage(error));
        }
      }),
  );

  // 11b. write_change_request --------------------------------------------------------------
  server.registerTool(
    'write_change_request',
    {
      title: 'Agent Teams 개선 요청서 쓰기',
      description:
        'Agent Teams 자체(이 확장프로그램의 코드, 워커 설정·허용 범위·검증 훅 같은 팀 설정, 설치 파일 구성)를 바꿔야 해결되는 일을 다른 AI 코딩 도구에 맡길 작업 요청서(.agent-team/change-requests/CR-xxx.md)로 남깁니다. 이런 일은 워커가 할 수 없고(허용 범위 밖) 워커가 스스로 권한을 넓혀서도 안 되므로 propose_items나 dispatch_task로 처리하지 마세요. 이 팀과 대화를 전혀 모르는 AI가 문서만 읽고 작업할 수 있게, 근거와 완료 기준을 구체적으로 쓰세요. 사용자가 대시보드에서 문서를 복사해 다른 AI에게 맡깁니다.',
      inputSchema: {
        title: z.string().min(1).max(120).describe('무엇을 고칠지 한 줄 (사용자 눈높이에 맞춰)'),
        plain: z.string().min(1).max(800).describe('비개발자용 쉬운 설명 2~4문장: 무엇이 불편한지 → 고치면 무엇이 좋아지는지'),
        problem: z.string().min(1).max(3000).describe('배경과 문제: 지금 무엇이 잘못되는지, 언제 생기는지 (기술 용어로 정확히)'),
        evidence: z.array(z.string().max(500)).min(1).max(15).describe('근거: 파일 경로와 줄, 작업·목표 ID, 오류 메시지'),
        change: z.string().min(1).max(4000).describe('바꿀 내용과 방법 (기술 용어로 구체적으로)'),
        files: z.array(z.string().max(300)).max(20).describe('고칠 파일 (모르면 빈 배열)'),
        done_when: z.array(z.string().max(500)).min(1).max(10).describe('완료 기준: 무엇이 되면 끝난 것인지'),
        verify: z.array(z.string().max(500)).min(1).max(10).describe('확인 방법: 실행할 테스트·명령, 직접 확인할 것'),
        risk: z.string().max(2000).optional().describe('위험·주의할 점'),
        priority: z.enum(['high', 'medium', 'low']).optional(),
        related: z.array(z.string().max(60)).max(10).optional().describe('관련 할 일·작업 ID (예: B-006, T-20261217-abc123)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      tracked('write_change_request', async () => {
        try {
          const request = await writeChangeRequest(store.root, store.dir, {
            title: args.title,
            plain: args.plain,
            problem: args.problem,
            evidence: args.evidence,
            change: args.change,
            files: args.files,
            doneWhen: args.done_when,
            verify: args.verify,
            risk: args.risk,
            priority: args.priority,
            related: args.related,
          });
          return json({
            request_id: request.id,
            file: request.file,
            next_step: `사용자에게 "${request.id} 개선 요청서를 남겼다"고 짧게 보고하세요(대시보드 [홈]에서 복사해 다른 AI에게 맡길 수 있음). 이 일 때문에 막힌 할 일 항목이 있으면 update_backlog_item(status="blocked", note="${request.id} 개선 요청서로 넘김")으로 남기고 다음 일로 넘어가세요.`,
          });
        } catch (error) {
          return fail(error instanceof ChangeRequestError ? error.message : errorMessage(error));
        }
      }),
  );

  // 12. manage_worker_rules -----------------------------------------------------------------
  server.registerTool(
    'manage_worker_rules',
    {
      title: '워커 규칙 관리',
      description:
        '워커가 반복하는 문제를 막는 규칙을 보거나 추가/수정/삭제합니다. 규칙은 그 워커의 모든 작업 지시서에 자동으로 들어가고, AGENTS.md(와 이미 있는 CLAUDE.md, GEMINI.md, .github/copilot-instructions.md, .cursorrules)의 Agent Teams 영역에 똑같이 기록됩니다. 짧고 구체적으로 쓰고, 비슷한 규칙은 update로 합치세요.',
      inputSchema: {
        action: z.enum(['list', 'add', 'update', 'remove']),
        worker_id: z.string().optional().describe('대상 워커 ID, 또는 "*"(모든 워커). add에 필요'),
        rule_id: z.string().optional().describe('update/remove할 규칙 ID'),
        rule: z.string().max(300).optional().describe('규칙 (예: "수정 후 반드시 npm test를 실행하고 결과를 notes에 적는다")'),
        reason: z.string().max(500).optional().describe('추가 이유 (어떤 문제가 반복되었는지)'),
        evidence_task_ids: z.array(z.string()).optional().describe('근거 작업 ID'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      tracked('manage_worker_rules', async () => {
        const config = await loadConfig();
        const names = Object.fromEntries((config?.workers ?? []).map((w) => [w.id, w.name]));
        try {
          if (args.action === 'list') {
            const state = await store.readState();
            const rules = await dispatcher.rules.list();
            return json({
              rules: rules.map((r) => ({ rule_id: r.id, worker_id: r.workerId, rule: r.rule, reason: r.reason, evidence_task_ids: r.evidenceTaskIds })),
              recurring_issues: findRecurringIssues(state.tasks).map((i) => ({ worker_id: i.workerId, issue: i.label, count: i.count, task_ids: i.taskIds })),
            });
          }
          if (args.action === 'add') {
            const target = (args.worker_id ?? '').trim();
            if (!target) {
              return fail('worker_id를 지정하세요("*"는 모든 워커).');
            }
            if (target !== '*' && config && !names[target]) {
              return fail(`워커 '${target}'가 설정에 없습니다. list_workers로 확인하세요.`);
            }
            if (!args.rule) {
              return fail('rule(규칙 내용)을 입력하세요.');
            }
            const { rule, rules } = await dispatcher.rules.add({ workerId: target, rule: args.rule, reason: args.reason, evidenceTaskIds: args.evidence_task_ids, source: 'copilot' });
            const sync = await syncRulesAndPurpose(store.root, rules, names, purposeOf(config));
            log(`워커 규칙 추가 (${target}): ${rule.rule}`);
            return json({ ok: true, rule_id: rule.id, synced_files: [...sync.created, ...sync.updated], message: '규칙을 추가했습니다. 이후 이 워커의 모든 작업 지시서에 들어갑니다.' });
          }
          if (!args.rule_id) {
            return fail('rule_id를 지정하세요. manage_worker_rules(action: "list")로 확인할 수 있습니다.');
          }
          if (args.action === 'update') {
            const { rule, rules } = await dispatcher.rules.update(args.rule_id, { rule: args.rule, reason: args.reason, workerId: args.worker_id, evidenceTaskIds: args.evidence_task_ids });
            const sync = await syncRulesAndPurpose(store.root, rules, names, purposeOf(config));
            return json({ ok: true, rule_id: rule.id, synced_files: [...sync.created, ...sync.updated] });
          }
          const { removed, rules } = await dispatcher.rules.remove(args.rule_id);
          if (!removed) {
            return fail(`규칙 '${args.rule_id}'를 찾을 수 없습니다.`);
          }
          const sync = await syncRulesAndPurpose(store.root, rules, names, purposeOf(config));
          return json({ ok: true, removed: args.rule_id, synced_files: [...sync.created, ...sync.updated] });
        } catch (error) {
          return fail(error instanceof RuleError ? error.message : errorMessage(error));
        }
      }),
  );

  return { server, dispatcher, store };
}

// ---------------------------------------------------------------------------
// Entry point (stdio)
// ---------------------------------------------------------------------------

export async function main(): Promise<void> {
  const workspace = path.resolve(process.env.AGENT_TEAM_WORKSPACE?.trim() || process.cwd());
  const log = (m: string) => process.stderr.write(`[agent-teams] ${m}\n`);
  const { server, dispatcher, store } = createAgentTeamsServer({ workspace, log });
  log(`MCP 서버 시작 (워크스페이스: ${workspace})`);

  if (store.stateExists()) {
    const failed = await store.recoverOrphans().catch(() => []);
    if (failed.length) {
      log(`중단된 작업 ${failed.length}개를 실패로 정리했습니다: ${failed.join(', ')}`);
    }
  }

  let shuttingDown = false;
  const shutdown = async (reason: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    log(`종료 중 (${reason})`);
    await dispatcher.cancelAll(5000).catch(() => undefined);
    await server.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.stdin.on('end', () => void shutdown('stdin closed'));

  const transport = new StdioServerTransport();
  transport.onclose = () => void shutdown('transport closed');
  await server.connect(transport);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`[agent-teams] 서버 시작 실패: ${errorMessage(error)}\n`);
    process.exit(1);
  });
}
