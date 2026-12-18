import * as crypto from 'crypto';
import * as fsp from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import type { HookConfig, Task, TeamState, WorkerConfig } from '../shared/types';
import { errorMessage, hasOpenWork, isFinalStatus, type StateStore } from '../shared/stateStore';
import { attemptChain, FAILURE_LABELS, triggerPrompt } from '../shared/templates';
import { addUserGoal, approveAll, approveItem, BacklogError, bulkApprovable, deleteItem, findItem, moveItem, rejectItem, reopenItem, setItemPlain, sortedByOrder } from '../shared/backlog';
import { AUDIENCE_LABEL, audienceOf, plainExplainPrompt } from '../shared/audience';
import { ChangeRequestError, closeChangeRequest, listChangeRequests } from '../shared/changeRequests';
import { hookCommandLine, hookFromProposal } from '../shared/hooks';
import { isInsideRoot } from '../shared/paths';
import { findRecurringIssues } from '../shared/insights';
import { PurposeError, normalizePurpose, purposeOf, syncPurposeToGuidelines, syncRulesAndPurpose } from '../shared/projectInfo';
import { createCheckpoint, gitAvailable, gitInit, isGitRepo, listCheckpoints, previewRestore, restoreCheckpoint, type Checkpoint } from '../shared/checkpoints';
import type { WakeDecision, WakeSettings } from '../shared/wakePlan';
import type { Dispatcher } from '../mcp/dispatcher';
import { buildInvocation, resolveCommand, runProcess } from '../mcp/cliRunner';
import { resolveAgyModels, type AgyModelList } from '../shared/agyModels';
import { chatAdapterOf, type ChatRunner } from '../chat/chatRunner';
import { openAntigravityModelPicker } from '../chat/antigravityAdapter';
import { effortLevels, knownModels, workerKind } from '../shared/workerModels';
import type { AutoContinue } from '../chat/autoContinue';
import { LEAD_EFFORTS, LEAD_MODELS, leadCostToday, leadEngineOf, leadName, type ClaudeLead } from '../chat/claudeLead';
import {
  clearModelCache,
  enableModelEffort,
  loadOrchestratorInfo,
  orchestratorModelSelector,
  orchestratorPath,
  setModelEffort,
  setOrchestratorModel,
  setOrchestratorPermission,
  updateOrchestratorRules,
  type OrchestratorInfo,
} from '../orchestratorSettings';
import { buildOfficeView, taskProgress } from './officeModel';
import { buildSetupConfig, SetupError, topLevelFolders } from '../shared/teamSetup';
import type { Effort, LeadEngine } from '../shared/types';
import { describeCopilotSignal } from '../shared/copilotChat';
import { DASHBOARD_CSS, DASHBOARD_SCRIPT } from './dashboardAssets';
import { OFFICE_CATALOG_SCRIPT, normalizeCharacterId, normalizeCharacterMap, normalizeThemeId } from './officeCatalog';
import { OFFICE_CHARACTERS_SCRIPT } from './officeCharacters';
import { OFFICE_THEMES_SCRIPT } from './officeThemes';
import { PIXEL_OFFICE_CSS, PIXEL_OFFICE_SCRIPT } from './pixelOffice';

export interface TeamSession {
  store: StateStore;
  dispatcher: Dispatcher;
  chatRunner: ChatRunner;
  autoContinue: AutoContinue;
  lead: ClaudeLead;
}

export interface DashboardHost {
  session(): TeamSession | undefined;
  log(message: string): void;
  /** VS Code user folder (Copilot custom models live there). */
  userDir: string;
  /** Extension-wide storage folder (saved Antigravity model list). */
  cacheDir: string;
  wakeSettings(): WakeSettings;
  stopAll(): Promise<void>;
  resumeAll(): Promise<void>;
  /** Auto-continue on/off (kept per workspace, not in settings files). */
  setAutoContinue(enabled: boolean): Promise<void>;
}

type InboundMessage = { type: string; [key: string]: unknown };

const AUTO_KEYS = ['enabled', 'minIntervalSeconds', 'idleSeconds', 'maxWakesPerHour', 'newChatPerPhase'];

export class DashboardProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'agentTeams.dashboard';
  private view: vscode.WebviewView | undefined;
  private refreshTimer: NodeJS.Timeout | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private orchestrator: OrchestratorInfo | undefined;
  private checkpoints: { repo: boolean; git: boolean; list: Checkpoint[]; error?: string } | undefined;

  constructor(private readonly host: DashboardHost) {}

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.lastStateHash = '';
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    view.webview.html = this.html(view.webview);
    this.disposables.push(
      view.webview.onDidReceiveMessage((message: InboundMessage) => {
        this.handle(message).catch((error) => {
          this.host.log(`대시보드 처리 오류: ${errorMessage(error)}`);
          void vscode.window.showErrorMessage(`Agent Teams: ${errorMessage(error)}`);
          this.refresh(true);
        });
      }),
      view.onDidChangeVisibility(() => {
        if (view.visible) {
          this.refresh(true);
        }
      }),
      view.onDidDispose(() => {
        this.view = undefined;
        this.lastStateHash = '';
      }),
    );
  }

  private pushing = false;
  private pushAgain = false;
  private forceSend = false;
  private lastStateHash = '';

  /** Debounced push of the current config/state to the webview. `immediate` also re-sends an unchanged state. */
  refresh(immediate = false): void {
    if (!this.view || !this.view.visible) {
      return;
    }
    if (immediate) {
      this.forceSend = true;
    }
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(
      () => {
        this.refreshTimer = undefined;
        void this.runPush();
      },
      immediate ? 0 : 150,
    );
  }

  /** One push at a time: a refresh that arrives meanwhile runs once more afterwards with the newest state. */
  private async runPush(): Promise<void> {
    if (this.pushing) {
      this.pushAgain = true;
      return;
    }
    this.pushing = true;
    try {
      do {
        this.pushAgain = false;
        await this.pushState().catch((error) => this.host.log(`대시보드 갱신 실패: ${errorMessage(error)}`));
      } while (this.pushAgain && this.view?.visible);
    } finally {
      this.pushing = false;
    }
  }

  private async post(message: Record<string, unknown>): Promise<void> {
    if (message.type === 'state') {
      // Skip re-sending exactly the same picture: the page would redraw for nothing.
      const hash = crypto.createHash('sha1').update(JSON.stringify(message)).digest('hex');
      const force = this.forceSend;
      this.forceSend = false;
      if (!force && hash === this.lastStateHash) {
        return;
      }
      const sent = await this.view?.webview.postMessage(message);
      this.lastStateHash = sent ? hash : '';
      return;
    }
    await this.view?.webview.postMessage(message);
  }

  private settings() {
    const cfg = vscode.workspace.getConfiguration('agentTeams');
    return {
      autoSend: cfg.get<boolean>('chat.autoSend', true),
      animation: cfg.get<boolean>('office.animation', true),
      theme: normalizeThemeId(cfg.get<string>('office.theme', 'office')),
      characters: normalizeCharacterMap(cfg.get<Record<string, unknown>>('office.characters', {})),
      autoContinue: this.host.wakeSettings(),
    };
  }

  private async pushState(): Promise<void> {
    const session = this.host.session();
    const settings = this.settings();
    if (!session) {
      await this.post({ type: 'state', workspace: null, settings });
      return;
    }
    const { store, dispatcher, chatRunner, autoContinue, lead } = session;
    const cfg = await store.tryLoadConfig();
    const state: TeamState | undefined = store.stateExists() ? await store.readState() : undefined;
    const engine = leadEngineOf(cfg.config);
    const leadRecord = await lead.read();
    const leadSignal = engine === 'claude-code' ? (autoContinue.lastLead ?? (await lead.signal())) : undefined;
    if (state) {
      await dispatcher.refreshRuntime(state).catch(() => undefined);
    }
    const tasksAll = state?.tasks ?? [];
    const workers = [];
    for (const w of cfg.config?.workers ?? []) {
      const adapter = chatAdapterOf(w);
      const chat = adapter ? await chatRunner.adapterStatus(adapter) : undefined;
      const usage = state?.workerUsage[w.id];
      workers.push({
        ...w,
        available: w.enabled ? dispatcher.isAvailable(w) : undefined,
        resolvedPath: w.mode === 'cli' && w.enabled ? dispatcher.resolvedPath(w) : undefined,
        chat: adapter ? { adapter, installed: !!chat?.installed, autoSendSupported: !!chat?.autoSendSupported } : undefined,
        trigger: triggerPrompt(w.id),
        // Board: model/effort pickers (Antigravity CLI models come from the saved list in the page).
        kind: w.mode === 'cli' ? workerKind(w.cliConfig?.command) : undefined,
        knownModels: w.mode === 'cli' && workerKind(w.cliConfig?.command) !== 'agy' ? knownModels(w) : undefined,
        effortLevels: effortLevels(w),
        pausedUntil: dispatcher.pausedUntil(w.id),
        usage:
          usage && usage.utilization !== undefined
            ? {
                percent: Math.round(usage.utilization * 100),
                resetsAt: usage.resetsAt,
                status: usage.status,
                source: usage.source,
                checkedAt: usage.at,
                buckets: usage.buckets?.map((b) => ({ window: b.window, remaining: Math.round(b.remaining * 100), resetAt: b.resetAt })),
              }
            : undefined,
        capacity: w.enabled ? dispatcher.capacity(w).state : undefined,
      });
    }
    // Failed tasks that already got a fix or a replacement do not need the user's attention.
    const followedUp = new Set(tasksAll.flatMap((t) => [t.followupOf, t.rerouteOf].filter((id): id is string => !!id)));
    const tasks = [...tasksAll]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 200)
      .map((t) => ({
        id: t.id,
        title: t.title,
        instruction: t.instruction.length > 600 ? `${t.instruction.slice(0, 600)}…` : t.instruction,
        status: t.status,
        workerId: t.workerId,
        originalWorkerId: t.originalWorkerId,
        workerMode: t.workerMode,
        effort: t.effort,
        model: t.modelFor === t.workerId ? t.model : undefined,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        startedAt: t.startedAt,
        completedAt: t.completedAt,
        chat: t.chat,
        attempts: t.attempts.length > 1 || t.attempts.some((a) => a.outcome === 'FAILED') ? attemptChain(t.attempts) : '',
        runningLabel: t.status === 'IN_PROGRESS' ? this.runningLabel(t) : '',
        result: t.result,
        failureLabel: t.result?.failure ? FAILURE_LABELS[t.result.failure] : '',
        logFile: t.result?.logFile ?? [...t.attempts].reverse().find((a) => a.logFile)?.logFile,
        checks: t.checks,
        waitingFor: t.waitingFor,
        waitingUntil: t.waitingUntil,
        activity: t.status === 'IN_PROGRESS' ? (t.activity ?? []).slice(-4) : [],
        progressLabel: t.status === 'IN_PROGRESS' ? taskProgress(t).label : undefined,
        itemId: t.backlogItemId,
        phaseId: t.phaseId,
        followedUp: followedUp.has(t.id) || undefined,
        grantedPaths: t.grantedPaths,
        grantReason: t.grantReason,
      }));
    const today = new Date().toDateString();
    const costToday =
      tasksAll.filter((t) => t.completedAt && new Date(t.completedAt).toDateString() === today).reduce((sum, t) => sum + (t.result?.costUsd ?? 0), 0) +
      leadCostToday(leadRecord);
    const pausedUntil = leadRecord.pausedUntil && Date.parse(leadRecord.pausedUntil) > Date.now() ? leadRecord.pausedUntil : undefined;
    const decision: WakeDecision | undefined = autoContinue.lastDecision;
    const rules = await dispatcher.rules.list().catch(() => []);
    await this.post({
      type: 'state',
      workspace: path.basename(store.root),
      hasConfig: !cfg.missing,
      configError: cfg.error,
      setup: cfg.missing ? await this.setupInfo(session) : undefined,
      lead: {
        engine,
        name: leadName(engine),
        model: cfg.config?.orchestrator?.model ?? '',
        effort: cfg.config?.orchestrator?.effort ?? '',
        models: LEAD_MODELS,
        efforts: LEAD_EFFORTS,
        claudePath: lead.resolvedPath() ?? null,
        running: lead.isRunning() ? { startedAt: leadSignal?.since ?? leadRecord.running?.startedAt, label: leadRecord.running?.label ?? '', activity: lead.activity ?? '' } : null,
        hasSession: !!leadRecord.sessionId,
        pausedUntil,
        pauseReason: pausedUntil ? leadRecord.pauseReason : undefined,
        messages: leadRecord.messages.slice(-12),
        costToday: Math.round(leadCostToday(leadRecord) * 10000) / 10000,
        maxMinutes: lead.maxMinutes,
      },
      workers,
      tasks,
      locks: (state?.locks ?? []).filter((l) => Date.parse(l.expiresAt) > Date.now()),
      settings,
      audience: audienceOf(cfg.config),
      project: { purpose: purposeOf(cfg.config) },
      changeRequests: await listChangeRequests(store.root, store.dir).catch(() => []),
      control: state?.control ?? { paused: false },
      openWork: state ? hasOpenWork(state) : false,
      office: state
        ? buildOfficeView(state, cfg.config, {
            idleSeconds: engine === 'claude-code' ? 5 : this.host.wakeSettings().idleSeconds,
            orchestratorModel: engine === 'claude-code' ? cfg.config?.orchestrator?.model || 'Claude 기본 모델' : this.orchestrator?.model,
            copilot: engine === 'claude-code' ? leadSignal : autoContinue.lastCopilot,
            leadName: leadName(engine),
            leadActivity: engine === 'claude-code' ? lead.activity : undefined,
            theme: settings.theme,
            characters: settings.characters,
          })
        : { theme: settings.theme, agents: [], boardCards: 0 },
      backlog: state ? sortedByOrder(state.backlog) : [],
      rules,
      issues: findRecurringIssues(tasksAll),
      hooks: (cfg.config?.hooks ?? []).map((h) => ({ ...h, commandLine: hookCommandLine(h) })),
      auto: {
        ...(state?.autoContinue ?? {}),
        why: decision ? (decision.kind === 'wait' ? decision.why : decision.kind === 'stop' ? decision.reason : `깨움: ${decision.label}`) : undefined,
        copilot:
          engine === 'claude-code'
            ? leadSignal?.state === 'working'
              ? '팀장(Claude Code) 일하는 중'
              : '팀장(Claude Code) 쉬는 중'
            : describeCopilotSignal(autoContinue.lastCopilot),
      },
      costToday: Math.round(costToday * 10000) / 10000,
      orchestrator: this.orchestrator,
      checkpoints: this.checkpoints,
    });
  }

  /** What the first-run setup screen needs: which AIs are installed and the project's top-level folders. */
  private async setupInfo(session: TeamSession): Promise<Record<string, unknown>> {
    const root = session.store.root;
    const antigravity = await session.chatRunner.adapterStatus('antigravity').catch(() => undefined);
    return {
      claude: !!session.lead.resolvedPath(),
      antigravity: !!antigravity?.installed,
      agy: !!resolveCommand('agy', { cwd: root }),
      gemini: !!resolveCommand('gemini', { cwd: root }),
      folders: await topLevelFolders(root),
    };
  }

  private runningLabel(task: Task): string {
    const last = task.attempts[task.attempts.length - 1];
    if (task.workerMode === 'queue') {
      if (!task.chat) {
        return '워커가 작업을 가져가 진행 중';
      }
      return task.chat.mode === 'auto' ? '채팅창에 자동 전송됨 · 결과 기다리는 중' : '채팅창에 붙여넣기(Ctrl+V) 후 Enter가 필요할 수 있음';
    }
    const kind = last?.kind === 'retry' ? ' (재시도)' : last?.kind === 'repair' ? ' (보정)' : last?.kind === 'reroute' ? ' (대체 워커)' : '';
    return `${last?.workerId ?? task.workerId}${kind} 실행 중`;
  }

  private async confirm(message: string, action: string, detail?: string): Promise<boolean> {
    const choice = await vscode.window.showWarningMessage(message, { modal: true, detail }, action);
    return choice === action;
  }

  private async loadOrchestrator(force = false): Promise<void> {
    const session = this.host.session();
    if (!session) {
      return;
    }
    if (force) {
      clearModelCache();
    }
    this.orchestrator = await loadOrchestratorInfo(session.store.root, this.host.userDir);
  }

  private async loadCheckpoints(): Promise<void> {
    const session = this.host.session();
    if (!session) {
      return;
    }
    try {
      const git = await gitAvailable();
      const repo = git && (await isGitRepo(session.store.root));
      this.checkpoints = { git, repo, list: repo ? await listCheckpoints(session.store.root) : [] };
    } catch (error) {
      this.checkpoints = { git: false, repo: false, list: [], error: errorMessage(error) };
    }
  }

  private async handle(message: InboundMessage): Promise<void> {
    const session = this.host.session();
    const str = (key: string) => (typeof message[key] === 'string' ? (message[key] as string) : '');
    const cfg = vscode.workspace.getConfiguration('agentTeams');
    switch (message.type) {
      case 'ready':
      case 'refresh':
        session?.dispatcher.clearAvailabilityCache();
        if (!this.orchestrator) {
          await this.loadOrchestrator().catch(() => undefined);
        }
        this.refresh(true);
        return;
      case 'setupMcp':
        await vscode.commands.executeCommand('agentTeams.setupMcpConfig');
        return;
      case 'generateRules':
        await vscode.commands.executeCommand('agentTeams.generateOrchestratorRules');
        await this.loadOrchestrator().catch(() => undefined);
        this.refresh(true);
        return;
      case 'openConfig':
        await vscode.commands.executeCommand('agentTeams.openWorkerConfig');
        return;
      case 'toggleAutoSend':
        await cfg.update('chat.autoSend', message.value === true, vscode.ConfigurationTarget.Global);
        this.refresh(true);
        return;
      case 'toggleAnimation':
        await cfg.update('office.animation', message.value === true, vscode.ConfigurationTarget.Global);
        this.refresh(true);
        return;
      case 'setOfficeTheme':
        await cfg.update('office.theme', normalizeThemeId(message.value), vscode.ConfigurationTarget.Global);
        this.refresh(true);
        return;
      case 'setAgentCharacter': {
        const agentId = str('agentId').trim();
        if (!agentId) {
          return;
        }
        const character = normalizeCharacterId(message.value);
        const current = normalizeCharacterMap(cfg.get<Record<string, unknown>>('office.characters', {}));
        if (character === 'default') {
          delete current[agentId];
        } else {
          current[agentId] = character;
        }
        await cfg.update('office.characters', current, vscode.ConfigurationTarget.Global);
        this.refresh(true);
        return;
      }
      case 'setAutoSetting': {
        const key = str('key');
        if (key === 'enabled') {
          await this.host.setAutoContinue(message.value === true);
        } else if (AUTO_KEYS.includes(key)) {
          await cfg.update(`autoContinue.${key}`, message.value, vscode.ConfigurationTarget.Global);
        }
        this.refresh(true);
        return;
      }
      case 'stopAll':
        await this.host.stopAll();
        this.refresh(true);
        return;
      case 'resumeAll':
        await this.host.resumeAll();
        this.refresh(true);
        return;
      case 'applyAgentSettings': {
        const current = vscode.workspace.getConfiguration('chat').get<number>('agent.maxRequests');
        if (
          await this.confirm(
            'Copilot이 한 번에 더 오래 일할 수 있도록 "chat.agent.maxRequests"를 100으로 올릴까요?',
            '적용',
            `지금 값: ${current ?? '기본값'}. 이 값이 작으면 Copilot이 중간에 "계속할까요?"를 묻고 멈춥니다. (도구 자동 허용 설정은 바꾸지 않습니다)`,
          )
        ) {
          await vscode.workspace.getConfiguration('chat').update('agent.maxRequests', 100, vscode.ConfigurationTarget.Global);
          await this.loadOrchestrator().catch(() => undefined);
        }
        this.refresh(true);
        return;
      }
      case 'loadOrchestrator':
        await this.loadOrchestrator(message.force === true);
        this.refresh(true);
        return;
    }
    if (!session) {
      void vscode.window.showWarningMessage('Agent Teams: 먼저 폴더(워크스페이스)를 여세요.');
      return;
    }
    const { store, dispatcher, chatRunner, autoContinue, lead } = session;
    switch (message.type) {
      case 'createConfig':
        await store.ensureConfig();
        break;
      case 'setupTeam':
        await this.setupTeam(session, message);
        break;

      // ----- team lead engine (Copilot / Claude Code) -------------------------------------
      case 'setLeadEngine':
        await this.setLeadEngine(session, str('engine') === 'claude-code' ? 'claude-code' : 'copilot');
        break;
      case 'setLeadModel':
      case 'setLeadEffort': {
        const isModel = message.type === 'setLeadModel';
        const value = str('value').trim();
        if (isModel ? value && !/^[\w.\-\[\]]+$/.test(value) : value && !(LEAD_EFFORTS as string[]).includes(value)) {
          void vscode.window.showWarningMessage(`'${value}'은(는) 쓸 수 없는 값입니다.`);
          return;
        }
        await store.updateConfig((c) => {
          c.orchestrator ??= { id: 'claude-lead', role: 'Tech Lead & Orchestrator (Claude Code)' };
          if (isModel) {
            c.orchestrator.model = value || undefined;
          } else {
            c.orchestrator.effort = (value || undefined) as Effort | undefined;
          }
        });
        this.host.log(`팀장(Claude Code) ${isModel ? '모델' : '추론 강도'} → ${value || '기본값'} (다음 실행부터 적용)`);
        break;
      }
      case 'leadSend': {
        const text = str('text').trim();
        if (!text) {
          return;
        }
        if (text.length > 4000) {
          void vscode.window.showWarningMessage('메시지는 4000자 이하로 써 주세요.');
          return;
        }
        if (leadEngineOf((await store.tryLoadConfig()).config) !== 'claude-code') {
          void vscode.window.showWarningMessage('팀장이 Copilot일 때는 Copilot 채팅창에서 대화하세요.');
          return;
        }
        if ((await store.readState()).control.paused) {
          void vscode.window.showWarningMessage('전부 멈춤 상태입니다. [다시 시작]을 누른 뒤 보내 주세요.');
          return;
        }
        const result = await lead.sendUser(text);
        if (result === 'queued') {
          void vscode.window.showInformationMessage('팀장이 일하는 중이라, 지금 일이 끝나면 이 메시지를 전달합니다.');
        } else if (result === 'unavailable') {
          void vscode.window.showWarningMessage('Claude Code(claude)를 찾을 수 없습니다. Claude Code 확장을 설치하거나 [설정 → 팀장]에서 Copilot으로 바꾸세요.');
        }
        break;
      }
      case 'leadStop':
        lead.stop();
        break;
      case 'leadNewChat':
        if (lead.isRunning()) {
          void vscode.window.showWarningMessage('팀장이 일하는 중입니다. 끝나거나 멈춘 뒤에 새 대화를 시작하세요.');
          return;
        }
        await lead.newConversation();
        break;
      case 'copyTrigger': {
        await vscode.env.clipboard.writeText(triggerPrompt(str('workerId')));
        void vscode.window.showInformationMessage(`트리거 문구를 복사했습니다. ${str('workerId')} 워커의 채팅창에 붙여넣으세요.`);
        return;
      }
      case 'copyText': {
        await vscode.env.clipboard.writeText(str('text'));
        void vscode.window.showInformationMessage('복사했습니다.');
        return;
      }
      case 'clearDone': {
        if (await this.confirm('완료/실패한 작업을 목록에서 모두 지울까요? (파일은 그대로 남습니다)', '지우기')) {
          const n = await store.clearFinished();
          void vscode.window.showInformationMessage(`작업 ${n}개를 정리했습니다.`);
        }
        break;
      }
      case 'resetWork': {
        const state = await store.readState();
        const goals = state.backlog.filter((i) => i.category === 'goal').length;
        const running = state.tasks.filter((t) => !isFinalStatus(t.status)).length;
        const onlyWork = '작업만 초기화';
        const withGoals = '목표까지 모두 초기화';
        const choice = await vscode.window.showWarningMessage(
          '작업 상태를 초기화할까요?',
          {
            modal: true,
            detail: [
              `작업 ${state.tasks.length}개${running ? `(진행 중 ${running}개 — 몇 초 안에 멈춥니다)` : ''}를 보드에서 지우고, 파일 잠금과 "전부 멈춤"을 풉니다.`,
              `[${onlyWork}]: 목표 목록은 남기고, 진행 중이던 목표는 처음부터 다시 하도록 대기열로 돌립니다.`,
              `[${withGoals}]: 목표 ${goals}개도 모두 지웁니다.`,
              '워커 설정·규칙·검증 훅·저장점과 이미 만들어진 파일은 그대로입니다. Antigravity 채팅창에서 진행 중인 작업은 채팅창에서 직접 멈춰야 합니다.',
            ].join('\n'),
          },
          onlyWork,
          withGoals,
        );
        if (choice !== onlyWork && choice !== withGoals) {
          return;
        }
        // Stop running workers first so none of them writes into the fresh board after the reset.
        await dispatcher.cancelAll(3000).catch(() => undefined);
        const report = await store.resetWork(choice === withGoals);
        chatRunner.kick();
        const parts = [`작업 ${report.tasks}개`, report.locks ? `파일 잠금 ${report.locks}개` : '', report.goals ? `목표 ${report.goals}개` : ''].filter(Boolean);
        this.host.log(`초기화: ${parts.join(', ')}를 지우고 멈춤을 풀었습니다.${report.restarted ? ` 진행 중이던 목표 ${report.restarted}개는 대기열로 돌렸습니다.` : ''}`);
        void vscode.window.showInformationMessage(`Agent Teams: 초기화했습니다 (${parts.join(', ')} 정리).`);
        break;
      }
      case 'deleteTask': {
        const task = await store.getTask(str('taskId'));
        if (!task) {
          break;
        }
        const running = !isFinalStatus(task.status);
        if (await this.confirm(running ? `진행 중인 작업 "${task.title}"을(를) 중지하고 삭제할까요?` : `작업 "${task.title}"을(를) 삭제할까요?`, '삭제')) {
          dispatcher.cancel(task.id);
          await store.deleteTask(task.id);
        }
        break;
      }
      case 'requeueTask':
        await store.requeueTask(str('taskId'));
        chatRunner.kick();
        break;
      case 'restartTask': {
        const task = await store.getTask(str('taskId'));
        if (task && (await this.confirm(`작업 "${task.title}"을(를) 다시 시작할까요?`, '다시 시작', `${task.workerId} 워커로 처음부터 다시 실행합니다(시도 횟수도 새로 셉니다).`))) {
          await dispatcher.restart(task.id);
          chatRunner.kick();
        }
        break;
      }
      case 'resendTask': {
        const task = await store.getTask(str('taskId'));
        const workerId = str('workerId');
        if (!task || !workerId) {
          break;
        }
        const created = await dispatcher.dispatchNew({
          workerId,
          title: task.title,
          instruction: task.instruction,
          contextFiles: task.contextFiles,
          effort: task.effort,
          rerouteOf: task.id,
          itemId: task.backlogItemId,
          phaseId: task.phaseId,
        });
        chatRunner.kick();
        void vscode.window.showInformationMessage(`작업을 ${workerId}에게 다시 보냈습니다 (새 작업 ID: ${created.id}).`);
        break;
      }
      case 'resumeAgent':
        if (message.ask === true && !(await this.confirm(`${str('label') || '다시 시작'} — 실행할까요?`, '실행', '캐릭터를 눌러서 요청한 동작입니다. 비용이 드는 작업이 다시 실행될 수 있습니다.'))) {
          break;
        }
        await this.resumeAgent(session, str('kind'), str('id'));
        break;
      case 'wakeNow': {
        const result = await autoContinue.wakeNow();
        void vscode.window.showInformationMessage(`Agent Teams: ${result}`);
        break;
      }
      case 'openAgyModelPicker':
        await openAntigravityModelPicker((m) => this.host.log(m));
        break;
      case 'openLog':
      case 'openFile': {
        const rel = str('file');
        if (rel) {
          const full = path.resolve(store.root, rel);
          // Plain startsWith would also accept a sibling folder such as "<root>-backup".
          if (isInsideRoot(store.root, full)) {
            await vscode.window.showTextDocument(vscode.Uri.file(full), { preview: true });
          }
        }
        return;
      }
      case 'openOrchestratorFile':
        await vscode.window.showTextDocument(vscode.Uri.file(orchestratorPath(store.root)), { preview: false });
        return;
      case 'setWorkerModel':
      case 'setWorkerEffort': {
        const workerId = str('workerId');
        const value = str('value').trim();
        const worker = (await store.tryLoadConfig()).config?.workers.find((w) => w.id === workerId);
        if (!worker || worker.mode !== 'cli') {
          break;
        }
        const isModel = message.type === 'setWorkerModel';
        if (!isModel && value && !(effortLevels(worker) as string[]).includes(value)) {
          break;
        }
        await this.saveWorker(store, { id: workerId, [isModel ? 'model' : 'effort']: value || null }, workerId);
        this.host.log(`${worker.name}: ${isModel ? '모델' : '추론 강도'} → ${value || '자동 (팀장이 작업마다 선택)'}`);
        break;
      }
      case 'toggleWorker':
        await store.setWorkerEnabled(str('workerId'), message.enabled === true);
        dispatcher.clearAvailabilityCache();
        chatRunner.kick();
        break;
      case 'deleteWorker': {
        const id = str('workerId');
        if (await this.confirm(`워커 '${id}'를 설정에서 삭제할까요? 다른 워커의 "대신 맡길 워커" 목록에서도 빠집니다.`, '삭제')) {
          await store.removeWorker(id);
        }
        break;
      }
      case 'saveWorker': {
        try {
          await this.saveWorker(store, message.worker as Record<string, unknown>, str('originalId') || undefined);
          dispatcher.clearAvailabilityCache();
          await this.post({ type: 'saveResult', ok: true });
          chatRunner.kick();
        } catch (error) {
          await this.post({ type: 'saveResult', ok: false, error: errorMessage(error) });
        }
        break;
      }
      case 'loadAgyModels':
        await this.post({ type: 'agyModels', ...(await this.agyModels(message.cachedOnly === true)) });
        return;
      case 'releaseLock':
        await store.releaseLocks(str('workerId'), [str('path')]);
        break;

      // ----- backlog ---------------------------------------------------------------------
      case 'addGoal': {
        const title = str('title').trim();
        if (!title) {
          void vscode.window.showWarningMessage('목표 제목을 입력하세요.');
          return;
        }
        await store.updateState((s) => addUserGoal(s, { title, detail: str('detail'), priority: (str('priority') || 'medium') as 'high' | 'medium' | 'low' }));
        autoContinue.kick();
        this.offerStart(autoContinue, `목표 "${title}"를 추가했습니다.`);
        break;
      }
      case 'approveAll': {
        const state = await store.readState();
        const items = bulkApprovable(state);
        const checks = state.backlog.filter((i) => i.status === 'proposed').length - items.length;
        if (!items.length) {
          void vscode.window.showInformationMessage(checks ? '검증 훅 제안은 실행할 명령을 확인해야 해서 하나씩 승인해 주세요.' : '승인할 제안이 없습니다.');
          break;
        }
        const ok = await this.confirm(
          `AI 제안 ${items.length}개를 모두 승인할까요?`,
          '모두 승인',
          [
            items.map((i) => `· ${i.title}`).join('\n'),
            '',
            '승인한 목표는 대기열에 들어가고, 팀장이 위에서부터 차례로 진행합니다.',
            checks ? `검증 훅 제안 ${checks}개는 작업마다 명령을 실행하므로 빼 두었습니다. 하나씩 확인하고 승인해 주세요.` : '',
          ]
            .filter((line, i, all) => line || all[i - 1])
            .join('\n'),
        );
        if (!ok) {
          break;
        }
        const approved = await store.updateState((s) => approveAll(s));
        autoContinue.kick();
        this.offerStart(autoContinue, `제안 ${approved.length}개를 승인했습니다.`);
        break;
      }
      case 'copyFile': {
        // [내용 복사] of a change request: the whole document, ready to paste into another AI.
        const full = path.resolve(store.root, str('file'));
        if (!isInsideRoot(store.root, full)) {
          return;
        }
        await vscode.env.clipboard.writeText(await fsp.readFile(full, 'utf8'));
        void vscode.window.showInformationMessage('요청서 내용을 복사했습니다. 다른 AI 채팅창에 붙여 넣고 "이 요청서대로 작업해 줘"라고 하면 됩니다.');
        return;
      }
      case 'closeChangeRequest': {
        const id = str('requestId');
        if (await this.confirm(`개선 요청서 ${id}를 처리 완료로 옮길까요?`, '처리 완료', '문서는 지우지 않고 change-requests/done 폴더로 옮깁니다.')) {
          try {
            await closeChangeRequest(store.root, store.dir, id);
          } catch (error) {
            if (!(error instanceof ChangeRequestError)) throw error;
            void vscode.window.showWarningMessage(error.message);
          }
        }
        break;
      }
      case 'explainItem':
        await this.explainItem(session, str('itemId'));
        break;
      case 'setAudience': {
        const value = str('value') === 'developer' ? 'developer' : 'beginner';
        await store.updateConfig((c) => {
          c.audience = value;
        });
        this.host.log(`설명 눈높이: ${AUDIENCE_LABEL[value]}(으)로 바꿨습니다. 팀장과 워커가 다음 보고·제안부터 이 눈높이에 맞춰 씁니다.`);
        break;
      }
      case 'setPurpose': {
        let purpose: string;
        try {
          purpose = normalizePurpose(str('value'));
        } catch (error) {
          void vscode.window.showWarningMessage(error instanceof PurposeError ? error.message : errorMessage(error));
          break;
        }
        await store.updateConfig((c) => {
          c.project = { ...(c.project ?? {}), purpose: purpose || undefined };
          if (!c.project.purpose && Object.keys(c.project).every((k) => k === 'purpose')) {
            delete c.project;
          }
        });
        const sync = await syncPurposeToGuidelines(store.root, purpose).catch((error) => {
          this.host.log(`프로젝트 목적을 지침서에 반영하지 못했습니다: ${errorMessage(error)}`);
          return undefined;
        });
        this.host.log(
          purpose
            ? `프로젝트 목적을 저장했습니다. 팀장과 워커가 다음 일부터 이 목적에 맞춰 판단합니다.${sync?.updated.length ? ` (지침서 반영: ${sync.updated.join(', ')})` : ''}`
            : `프로젝트 목적을 지웠습니다.${sync?.updated.length ? ` (지침서에서도 지움: ${sync.updated.join(', ')})` : ''}`,
        );
        break;
      }
      case 'approveItem':
        await this.approve(session, str('itemId'));
        break;
      case 'rejectItem':
        await this.backlogOp(store, (s) => rejectItem(s, str('itemId')));
        break;
      case 'moveItem':
        await this.backlogOp(store, (s) => moveItem(s, str('itemId'), str('direction') === 'up' ? 'up' : 'down'));
        break;
      case 'deleteItem': {
        const state = await store.readState();
        const item = state.backlog.find((i) => i.id === str('itemId'));
        if (item && (await this.confirm(`목표 "${item.title}"을(를) 목록에서 삭제할까요?`, '삭제', '연결된 작업 기록은 그대로 남습니다.'))) {
          await this.backlogOp(store, (s) => deleteItem(s, item.id));
        }
        break;
      }
      case 'reopenItem':
        await this.resumeAgent(session, 'item', str('itemId'));
        break;

      // ----- worker rules ------------------------------------------------------------------
      case 'addRule':
      case 'updateRule':
      case 'removeRule':
        await this.ruleOp(session, message);
        break;

      // ----- check hooks -------------------------------------------------------------------
      case 'saveHook': {
        try {
          const hook = message.hook as Record<string, unknown>;
          const originalId = str('originalId');
          await store.updateConfig((c) => {
            const hooks = (c.hooks ?? []).filter((h) => h.id !== (originalId || hook.id));
            hooks.push(hook as unknown as HookConfig);
            c.hooks = hooks;
          });
          await this.post({ type: 'hookResult', ok: true });
        } catch (error) {
          await this.post({ type: 'hookResult', ok: false, error: errorMessage(error) });
        }
        break;
      }
      case 'toggleHook':
        await store.updateConfig((c) => {
          const h = (c.hooks ?? []).find((x) => x.id === str('hookId'));
          if (h) h.enabled = message.enabled === true;
        });
        break;
      case 'deleteHook':
        if (await this.confirm(`검증 훅 '${str('hookId')}'를 삭제할까요?`, '삭제')) {
          await store.updateConfig((c) => {
            c.hooks = (c.hooks ?? []).filter((h) => h.id !== str('hookId'));
          });
        }
        break;

      // ----- checkpoints ---------------------------------------------------------------------
      case 'loadCheckpoints':
        await this.loadCheckpoints();
        break;
      case 'createCheckpoint': {
        const cp = await createCheckpoint(store.root, '사용자가 직접 만든 저장점');
        void vscode.window.showInformationMessage(cp ? '저장점을 만들었습니다.' : '이 폴더는 git 저장소가 아니라 저장점을 만들 수 없습니다.');
        await this.loadCheckpoints();
        break;
      }
      case 'restoreCheckpoint':
        await this.restore(store.root, str('ref'), str('label'));
        await this.loadCheckpoints();
        break;
      case 'gitInit':
        if (
          await this.confirm(
            '이 폴더에서 git을 시작할까요?',
            'git 시작',
            '"git init"을 실행합니다. 파일은 바뀌지 않고, Agent Teams가 단계마다 되돌릴 수 있는 저장점을 만들 수 있게 됩니다. 커밋은 하지 않습니다.',
          )
        ) {
          await gitInit(store.root);
          void vscode.window.showInformationMessage('git을 시작했습니다. 이제 단계마다 저장점이 만들어집니다.');
        }
        await this.loadCheckpoints();
        break;

      // ----- orchestrator ---------------------------------------------------------------------
      case 'setOrchestratorModel':
        await setOrchestratorModel(store.root, str('model') || undefined);
        await this.loadOrchestrator();
        void vscode.window.showInformationMessage(str('model') ? `팀장 모델을 "${str('model')}"(으)로 정했습니다.` : '팀장 모델 지정을 풀었습니다(채팅창에서 고른 모델 사용).');
        break;
      case 'setPermission': {
        const restricted = str('mode') !== 'full';
        if (!restricted && this.host.wakeSettings().enabled) {
          const ok = await this.confirm(
            '자동 이어가기가 켜져 있습니다. 팀장 권한을 "전체 허용"으로 바꿀까요?',
            '전체 허용',
            '사람이 없는 동안 팀장이 파일 수정과 터미널 명령까지 직접 할 수 있게 됩니다. VS Code의 도구 자동 허용이 켜져 있으면 묻지 않고 실행됩니다. 권장하지 않습니다.',
          );
          if (!ok) {
            break;
          }
        }
        await setOrchestratorPermission(store.root, restricted);
        await this.loadOrchestrator();
        break;
      }
      case 'updateOrchestratorRules':
        await updateOrchestratorRules(store.root);
        await this.loadOrchestrator();
        void vscode.window.showInformationMessage('팀장 규칙을 최신 버전으로 바꿨습니다(모델·권한 설정은 그대로).');
        break;
      case 'enableEffort': {
        const ok = await this.confirm(
          `"${str('name')}" 모델에 추론 강도(Thinking Effort) 선택을 켤까요?`,
          '켜기',
          'Copilot의 사용자 지정 모델 설정 파일(chatLanguageModels.json)을 백업한 뒤 이 모델에만 추론 강도 항목을 추가합니다. API 키 등 다른 내용은 그대로 둡니다. 이 모델을 쓰는 모든 채팅에 적용되며, 회사 게이트웨이가 이 값을 지원하지 않으면 효과가 없을 수 있습니다.',
        );
        if (ok) {
          const backup = await enableModelEffort(this.host.userDir, str('modelId'), str('group'));
          this.host.log(`사용자 지정 모델 설정 백업: ${backup}`);
          await this.loadOrchestrator();
        }
        break;
      }
      case 'setEffort': {
        const backup = await setModelEffort(this.host.userDir, str('modelId'), str('group'), str('effort') || undefined);
        if (backup) this.host.log(`사용자 지정 모델 설정 백업: ${backup}`);
        await this.loadOrchestrator();
        break;
      }
      default:
        return;
    }
    this.refresh(true);
  }

  private async backlogOp(store: StateStore, op: (s: TeamState) => unknown): Promise<void> {
    try {
      await store.updateState((s) => {
        op(s);
      });
    } catch (error) {
      if (error instanceof BacklogError) {
        void vscode.window.showWarningMessage(error.message);
        return;
      }
      throw error;
    }
  }

  /** First-run setup: creates the config from the user's choices (lead, workers, where AIs may edit). */
  private async setupTeam(session: TeamSession, message: InboundMessage): Promise<void> {
    const { store } = session;
    if (store.configExists()) {
      void vscode.window.showWarningMessage('이미 팀 설정이 있습니다. [설정] 탭에서 바꾸세요.');
      return;
    }
    const lead: LeadEngine = message.lead === 'claude-code' ? 'claude-code' : 'copilot';
    const list = (key: string) => (Array.isArray(message[key]) ? (message[key] as unknown[]).filter((v): v is string => typeof v === 'string') : []);
    let config;
    try {
      config = buildSetupConfig({ lead, workers: list('workers'), folders: message.scope === 'folders' ? list('folders') : [] });
      if (message.scope === 'folders' && !config.workers[0].allowedPaths.length) {
        throw new SetupError('AI가 고쳐도 되는 폴더를 하나 이상 고르거나 "프로젝트 전체"를 고르세요.');
      }
    } catch (error) {
      if (error instanceof SetupError) {
        void vscode.window.showWarningMessage(error.message);
        return;
      }
      throw error;
    }
    const built = config;
    await store.updateConfig(() => built);
    const on = built.workers.filter((w) => w.enabled).map((w) => w.name);
    const where = built.workers[0].allowedPaths.length ? built.workers[0].allowedPaths.join(', ') : '프로젝트 전체';
    this.host.log(`처음 설정: 팀장 ${leadName(lead)}, 팀원 ${on.join(', ')}, 고쳐도 되는 곳 ${where}`);
    if (lead === 'copilot') {
      await vscode.commands.executeCommand('agentTeams.generateOrchestratorRules');
      await this.loadOrchestrator().catch(() => undefined);
    } else {
      session.lead.clearAvailabilityCache();
      void vscode.window.showInformationMessage(
        `Agent Teams: 팀을 만들었습니다. 팀장은 Claude Code입니다. [홈]의 "💬 팀장과 대화"에 할 일을 쓰거나 [➕ 새 목표]를 추가하세요.${session.lead.resolvedPath() ? '' : ' (주의: 지금은 Claude Code를 찾을 수 없습니다. Claude Code 확장을 설치하세요.)'}`,
      );
    }
  }

  /** [설정 → 팀장]: Copilot (chat) or Claude Code (background, read-only). */
  private async setLeadEngine(session: TeamSession, engine: LeadEngine): Promise<void> {
    const { store, lead } = session;
    const current = leadEngineOf((await store.tryLoadConfig()).config);
    if (current === engine) {
      return;
    }
    if (engine === 'claude-code') {
      lead.clearAvailabilityCache();
      const found = !!lead.resolvedPath();
      const ok = await this.confirm(
        '팀장을 Claude Code로 바꿀까요?',
        '바꾸기',
        [
          'Agent Teams가 Claude Code를 화면 없이 실행해 팀장 일을 맡깁니다. 지시는 [홈 → 💬 팀장과 대화]나 [➕ 새 목표]로 합니다.',
          '팀장은 파일을 직접 고치거나 명령을 실행하지 못합니다(읽기·검색과 팀 도구만). 고칠 일은 모두 팀원에게 맡깁니다.',
          '팀장이 일할 때마다 Claude Code 사용량(구독 한도 또는 API 비용)이 듭니다.',
          ...(found ? [] : ['주의: 지금 이 PC에서 Claude Code(claude)를 찾을 수 없습니다. Claude Code 확장을 먼저 설치하세요.']),
        ].join('\n'),
      );
      if (!ok) {
        return;
      }
    } else if (lead.isRunning()) {
      const ok = await this.confirm('팀장(Claude Code)이 일하는 중입니다. 멈추고 Copilot으로 바꿀까요?', '멈추고 바꾸기');
      if (!ok) {
        return;
      }
      lead.stop('팀장을 Copilot으로 바꿔 Claude Code 팀장을 멈췄습니다.');
    }
    await store.updateConfig((c) => {
      c.orchestrator = {
        ...(c.orchestrator ?? { id: 'team-lead' }),
        role: engine === 'claude-code' ? 'Tech Lead & Orchestrator (Claude Code)' : 'Tech Lead & Orchestrator (GitHub Copilot)',
        engine,
      };
    });
    this.host.log(`팀장을 ${leadName(engine)}(으)로 바꿨습니다.`);
    if (engine === 'copilot') {
      await this.loadOrchestrator().catch(() => undefined);
    }
    session.autoContinue.kick();
  }

  /** Without auto-continue nothing tells the team lead about new work: offer to start it now. */
  private offerStart(autoContinue: AutoContinue, done: string): void {
    if (this.host.wakeSettings().enabled) {
      return;
    }
    void vscode.window
      .showInformationMessage(`Agent Teams: ${done} 자동 이어가기가 꺼져 있어 팀장은 아직 시작하지 않습니다.`, '지금 시작', '자동 이어가기 켜기')
      .then(async (choice) => {
        if (choice === '지금 시작') {
          void vscode.window.showInformationMessage(`Agent Teams: ${await autoContinue.wakeNow()}`);
        } else if (choice === '자동 이어가기 켜기') {
          await this.host.setAutoContinue(true);
        }
        this.refresh(true);
      });
  }

  /**
   * [쉽게 풀어 보기]: asks a chat model (the team lead's, else any Copilot model) to explain one item
   * in plain words, and keeps the answer on the item. Uses one model request.
   */
  private async explainItem(session: TeamSession, itemId: string): Promise<void> {
    const { store } = session;
    const item = findItem(await store.readState(), itemId);
    let cancelled = false;
    const text = await vscode.window
      .withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Agent Teams: "${item.title}"을(를) 쉬운 말로 푸는 중…`, cancellable: true },
      async (_progress, token) => {
        const selector = await orchestratorModelSelector(store.root).catch(() => undefined);
        const models = [...(selector ? await vscode.lm.selectChatModels(selector) : []), ...(await vscode.lm.selectChatModels({ vendor: 'copilot' }))];
        if (!models.length) {
          throw new Error('쓸 수 있는 AI 모델이 없습니다. GitHub Copilot에 로그인되어 있는지 확인하세요.');
        }
        const response = await models[0].sendRequest(
          [vscode.LanguageModelChatMessage.User(plainExplainPrompt(item))],
          { justification: 'AI 제안을 개발을 모르는 사람도 이해할 수 있게 쉬운 말로 풀어 쓰는 데 사용합니다.' },
          token,
        );
        let out = '';
        for await (const chunk of response.text) {
          out += chunk;
        }
        return out.trim();
      },
      )
      .then(undefined, (error: unknown) => {
        // Pressing [취소] on the progress note is not an error worth a pop-up.
        if (error instanceof vscode.CancellationError || (error instanceof Error && /cancel/i.test(error.name + error.message))) {
          cancelled = true;
          return '';
        }
        throw error;
      });
    if (cancelled) {
      return;
    }
    if (!text) {
      void vscode.window.showWarningMessage('쉬운 설명을 받지 못했습니다. 잠시 뒤 다시 시도하세요.');
      return;
    }
    await store.updateState((s) => setItemPlain(s, itemId, text));
  }

  private async approve(session: TeamSession, itemId: string): Promise<void> {
    const { store, autoContinue } = session;
    const state = await store.readState();
    const item = findItem(state, itemId);
    if (item.category === 'hook' && item.hook?.target === 'agent-teams') {
      if (!item.hook.command) {
        void vscode.window.showWarningMessage('이 훅 제안에는 실행할 명령이 없습니다.');
        return;
      }
      const config = (await store.tryLoadConfig()).config;
      const hook = hookFromProposal(item.hook, config?.hooks ?? []);
      const scope = [hook.workers.length ? `워커: ${hook.workers.join(', ')}` : '모든 워커', hook.paths.length ? `바뀐 파일이 ${hook.paths.join(', ')}에 해당할 때` : '항상'].join(' · ');
      const ok = await this.confirm(
        `검증 훅 "${hook.name}"을(를) 추가할까요?`,
        '추가',
        `작업이 끝날 때마다 이 명령을 실행합니다:\n\n${hookCommandLine(hook)}\n\n(${scope})\n명령이 믿을 만한지 확인하세요. [설정 → 고급 → 검증 훅]에서 언제든 끄거나 지울 수 있습니다.`,
      );
      if (!ok) {
        return;
      }
      await store.updateConfig((c) => {
        c.hooks = [...(c.hooks ?? []), hookFromProposal(item.hook!, c.hooks ?? [])];
      });
    }
    await this.backlogOp(store, (s) => approveItem(s, itemId));
    autoContinue.kick();
  }

  private async ruleOp(session: TeamSession, message: InboundMessage): Promise<void> {
    const { store, dispatcher } = session;
    const str = (key: string) => (typeof message[key] === 'string' ? (message[key] as string) : '');
    let rules;
    if (message.type === 'addRule') {
      if (!str('rule').trim()) {
        void vscode.window.showWarningMessage('규칙 내용을 입력하세요.');
        return;
      }
      rules = (await dispatcher.rules.add({ workerId: str('workerId') || '*', rule: str('rule'), reason: str('reason') || '사용자가 직접 추가', source: 'user' })).rules;
    } else if (message.type === 'updateRule') {
      rules = (await dispatcher.rules.update(str('ruleId'), { rule: str('rule') })).rules;
    } else {
      if (!(await this.confirm('이 워커 규칙을 삭제할까요?', '삭제'))) {
        return;
      }
      rules = (await dispatcher.rules.remove(str('ruleId'))).rules;
    }
    const config = (await store.tryLoadConfig()).config;
    const names = Object.fromEntries((config?.workers ?? []).map((w) => [w.id, w.name]));
    const sync = await syncRulesAndPurpose(store.root, rules, names, purposeOf(config));
    const files = [...sync.created, ...sync.updated];
    if (files.length) {
      this.host.log(`워커 규칙을 지침서에 반영했습니다: ${files.join(', ')}`);
    }
  }

  /** "다시 시작" from the pixel office / status cards. */
  private async resumeAgent(session: TeamSession, kind: string, id: string): Promise<void> {
    const { store, dispatcher, chatRunner, autoContinue } = session;
    if (kind === 'paused') {
      const open = hasOpenWork(await store.readState());
      if (await (open ? this.confirm('멈춘 작업을 모두 다시 시작할까요?', '다시 시작') : this.confirm('멈춤을 풀까요?', '멈춤 풀기', '남은 작업이 없어서 실행되는 것은 없습니다.'))) {
        await this.host.resumeAll();
      }
      return;
    }
    if (kind === 'auto') {
      if (await this.confirm('자동 이어가기를 다시 켤까요?', '다시 켜기', '먼저 Copilot 채팅창에 오류가 없는지 확인하세요.')) {
        await this.host.setAutoContinue(true);
      }
      return;
    }
    if (kind === 'item') {
      const state = await store.readState();
      const item = findItem(state, id);
      if (!(await this.confirm(`목표 ${item.id} "${item.title}"을(를) 다시 시작할까요?`, '다시 시작', '막힌 단계를 진행 중으로 되돌리고, 실패한 작업을 다시 실행합니다. 자동 이어가기가 켜져 있으면 팀장이 이어서 진행합니다.'))) {
        return;
      }
      const blockedTaskIds = item.phases.filter((p) => p.status === 'blocked').flatMap((p) => p.taskIds);
      await this.backlogOp(store, (s) => reopenItem(s, id));
      for (const taskId of blockedTaskIds) {
        const t = state.tasks.find((x) => x.id === taskId);
        if (t?.status === 'FAILED') {
          await dispatcher.restart(taskId).catch((e) => this.host.log(`작업 ${taskId} 재시작 실패: ${errorMessage(e)}`));
        }
      }
      chatRunner.kick();
      autoContinue.kick();
      return;
    }
    if (kind === 'quota') {
      const task = await store.getTask(id);
      if (!(await this.confirm('사용 한도 휴식을 풀고 지금 다시 시도할까요?', '지금 시도', '한도가 아직 남아 있지 않으면 다시 대기 상태로 돌아갑니다.'))) {
        return;
      }
      if (task) {
        await dispatcher.restart(task.id);
      } else {
        await store.clearWorkerPause(id);
        await dispatcher.resumeWaitingTasks({ force: true });
      }
      return;
    }
    if (kind === 'checks') {
      if (await this.confirm('이 작업의 자동 검사를 다시 실행할까요?', '다시 실행')) {
        await store.resetChecks(id);
        void dispatcher.runChecksFor(id);
      }
      return;
    }
    // kind === 'task'
    const task = await store.getTask(id);
    if (!task) {
      return;
    }
    const config = (await store.tryLoadConfig()).config;
    const needsOther = task.result?.failure === 'NOT_AVAILABLE' || task.result?.failure === 'PERMISSION_DENIED';
    const choices: (vscode.QuickPickItem & { workerId: string })[] = (config?.workers ?? [])
      .filter((w) => w.enabled)
      .map((w) => ({ label: w.id === task.workerId ? `$(debug-restart) ${w.name}` : w.name, description: w.id === task.workerId ? '같은 워커로 다시' : w.id, workerId: w.id }));
    let workerId = task.workerId;
    if (needsOther && choices.length > 1) {
      const pick = await vscode.window.showQuickPick(choices, {
        title: `작업 "${task.title}" 다시 시작`,
        placeHolder: `실패 원인: ${task.result?.failure ? FAILURE_LABELS[task.result.failure] : '실패'} — 다른 워커를 고를 수 있습니다`,
      });
      if (!pick) {
        return;
      }
      workerId = pick.workerId;
    } else if (!(await this.confirm(`작업 "${task.title}"을(를) 다시 시작할까요?`, '다시 시작', `${task.workerId} 워커로 처음부터 다시 실행합니다.`))) {
      return;
    }
    await dispatcher.restart(task.id, workerId);
    chatRunner.kick();
  }

  private async restore(root: string, ref: string, label: string): Promise<void> {
    const preview = await previewRestore(root, ref);
    if (!preview.restore.length && !preview.added.length) {
      void vscode.window.showInformationMessage('지금 파일이 저장점과 같습니다. 되돌릴 것이 없습니다.');
      return;
    }
    const list = (files: string[]) => files.slice(0, 15).join('\n') + (files.length > 15 ? `\n… 외 ${files.length - 15}개` : '');
    const detail = [
      preview.restore.length ? `되돌릴 파일 ${preview.restore.length}개:\n${list(preview.restore)}` : '',
      preview.added.length ? `저장점 이후 새로 생긴 파일 ${preview.added.length}개 (지우지 않고 .agent-team/trash로 옮김):\n${list(preview.added)}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    if (!(await this.confirm(`저장점 "${label}"(으)로 파일을 되돌릴까요?`, '되돌리기', detail))) {
      return;
    }
    const result = await restoreCheckpoint(root, ref);
    void vscode.window.showInformationMessage(
      `파일 ${result.restored.length}개를 되돌렸습니다.${result.trashed.length ? ` 새 파일 ${result.trashed.length}개는 ${path.relative(root, result.trashDir!)}로 옮겼습니다.` : ''}`,
    );
  }

  /**
   * "agy models" with retries (the firewall breaks TLS only some of the time), a saved copy of the last good
   * list, and models seen in past Antigravity conversations as the last resort.
   */
  private async agyModels(cachedOnly = false): Promise<AgyModelList> {
    const cacheFile = path.join(this.host.cacheDir, 'agy-models.json');
    const agy = resolveCommand('agy');
    const run = agy
      ? async () => {
          const env: NodeJS.ProcessEnv = { ...process.env };
          delete env.ELECTRON_RUN_AS_NODE;
          const inv = buildInvocation(agy, ['models'], env);
          const res = await runProcess({
            file: inv.file,
            args: inv.args,
            windowsVerbatimArguments: inv.windowsVerbatimArguments,
            cwd: this.host.session()?.store.root ?? process.cwd(),
            env: { ...env, ...(inv.launchEnv ?? {}) },
            timeoutMs: 30_000,
          });
          return { stdout: res.stdout ?? '', stderr: res.stderr ?? '', exitCode: res.exitCode };
        }
      : undefined;
    const list = await resolveAgyModels({ run, cacheFile, cachedOnly });
    if (!agy && !cachedOnly && list.source !== 'live') {
      list.error = 'Antigravity CLI(agy)를 찾을 수 없습니다.';
    }
    if (!cachedOnly) {
      this.host.log(
        list.source === 'live'
          ? `Antigravity 모델 목록 ${list.models.length}개를 불러와 저장했습니다.`
          : `Antigravity 모델 목록을 새로 받지 못했습니다(${list.error ?? '원인 불명'}). ${list.source === 'cache' ? '저장된 목록' : list.source === 'history' ? '최근 사용 모델' : '대체 목록 없음'}을 보여 줍니다.`,
      );
    }
    return list;
  }

  /** Merges the form values into the existing worker so fields the form does not show (resumeArgs, env, …) survive. */
  private async saveWorker(store: StateStore, form: Record<string, unknown>, originalId?: string): Promise<void> {
    const current = (await store.tryLoadConfig()).config;
    const existing = current?.workers.find((w) => w.id === (originalId ?? form.id)) as (WorkerConfig & Record<string, unknown>) | undefined;
    const merged: Record<string, unknown> = { ...(existing ?? {}) };
    for (const [key, value] of Object.entries(form)) {
      if (value === undefined) {
        continue;
      }
      if (value === null) {
        delete merged[key];
      } else if ((key === 'cliConfig' || key === 'queueConfig') && typeof value === 'object') {
        merged[key] = { ...((existing?.[key] as object) ?? {}), ...(value as object) };
      } else {
        merged[key] = value;
      }
    }
    // Configs made by older versions have no modelArgs: add the right flag so a chosen model is passed on.
    const cli = merged.cliConfig as { command?: string; modelArgs?: string[]; effortArgs?: string[] } | undefined;
    if (merged.mode === 'cli' && cli && typeof merged.model === 'string' && merged.model && !cli.modelArgs?.length) {
      const cmd = path.basename(String(cli.command ?? '')).toLowerCase();
      if (cmd.startsWith('claude') || cmd.startsWith('agy')) cli.modelArgs = ['--model', '{{model}}'];
      else if (cmd.startsWith('gemini')) cli.modelArgs = ['-m', '{{model}}'];
    }
    if (merged.mode === 'cli' && cli && typeof merged.effort === 'string' && merged.effort && !cli.effortArgs?.length) {
      const cmd = path.basename(String(cli.command ?? '')).toLowerCase();
      if (cmd.startsWith('claude') || cmd.startsWith('agy')) cli.effortArgs = ['--effort', '{{effort}}'];
    }
    await store.upsertWorker(merged, originalId);
  }

  // -------------------------------------------------------------------------
  // HTML
  // -------------------------------------------------------------------------

  private html(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const csp = [`default-src 'none'`, `style-src ${webview.cspSource} 'nonce-${nonce}'`, `script-src 'nonce-${nonce}'`, `img-src ${webview.cspSource} data:`].join('; ');
    return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Agent Teams</title>
<style nonce="${nonce}">${DASHBOARD_CSS}${PIXEL_OFFICE_CSS}</style>
</head>
<body>
<div id="app"><p class="muted">불러오는 중…</p></div>
<script nonce="${nonce}">${OFFICE_CATALOG_SCRIPT}</script>
<script nonce="${nonce}">${OFFICE_THEMES_SCRIPT}</script>
<script nonce="${nonce}">${OFFICE_CHARACTERS_SCRIPT}</script>
<script nonce="${nonce}">${PIXEL_OFFICE_SCRIPT}</script>
<script nonce="${nonce}">${DASHBOARD_SCRIPT}</script>
</body>
</html>`;
  }
}
