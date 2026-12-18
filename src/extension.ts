import { execFile } from 'child_process';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { errorMessage, shouldAutoResumeOrphan, StateStore } from './shared/stateStore';
import { ORCHESTRATOR_AGENT_MD, ORCHESTRATOR_RULES_VERSION, orchestratorRulesVersion, triggerPrompt } from './shared/templates';
import { createCheckpoint, isGitRepo } from './shared/checkpoints';
import { userDirFromGlobalStorage } from './shared/copilotModels';
import { DEFAULT_WAKE_SETTINGS, type WakeSettings } from './shared/wakePlan';
import { CopilotChatWatcher } from './shared/copilotChat';
import { AGY_MODELS_FILE_ENV } from './shared/workerModels';
import { Dispatcher } from './mcp/dispatcher';
import { buildInvocation, resolveCommand, runProcess } from './mcp/cliRunner';
import { AGY_USAGE_POLL_MS, applyAgyUsage, fetchAgyUsage, isAntigravityWorker } from './shared/agyUsage';
import { ChatRunner, chatAdapterOf } from './chat/chatRunner';
import { AntigravityChatAdapter, openAntigravityModelPicker } from './chat/antigravityAdapter';
import { AutoContinue } from './chat/autoContinue';
import { ClaudeLead, leadEngineOf } from './chat/claudeLead';
import { DashboardProvider, type TeamSession } from './webview/DashboardProvider';
import { loadOrchestratorInfo, orchestratorModelSelector, orchestratorPath, updateOrchestratorRules } from './orchestratorSettings';

const MCP_PROVIDER_ID = 'agentTeams.mcp';
const MCP_SERVER_NAME = 'agent-teams';

let output: vscode.OutputChannel;
let session: (TeamSession & { root: string; dispose(): void }) | undefined;
let extensionContext: vscode.ExtensionContext | undefined;
/** Bundled MCP server (dist/mcp/server.js); the Claude Code lead starts its own copy with the editor runtime. */
let bundledServerPath = '';
/** When this VS Code window started: "in progress" chat requests written before that are left over from a closed window. */
const windowStartedAt = Date.now();
const AUTO_STATE_KEY = 'agentTeams.autoContinue.enabled';

function log(message: string): void {
  const time = new Date().toLocaleTimeString('ko-KR', { hour12: false });
  output?.appendLine(`[${time}] ${message}`);
}

function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/** Auto-continue settings: on/off is per workspace (extension storage, not a settings file); the rest are user settings. */
function wakeSettings(): WakeSettings {
  const cfg = vscode.workspace.getConfiguration('agentTeams.autoContinue');
  return {
    enabled: extensionContext?.workspaceState.get<boolean>(AUTO_STATE_KEY, false) ?? false,
    minIntervalSeconds: Math.max(10, cfg.get<number>('minIntervalSeconds', DEFAULT_WAKE_SETTINGS.minIntervalSeconds)),
    idleSeconds: Math.max(15, cfg.get<number>('idleSeconds', DEFAULT_WAKE_SETTINGS.idleSeconds)),
    maxWakesPerHour: Math.max(0, cfg.get<number>('maxWakesPerHour', DEFAULT_WAKE_SETTINGS.maxWakesPerHour)),
    newChatPerPhase: cfg.get<boolean>('newChatPerPhase', DEFAULT_WAKE_SETTINGS.newChatPerPhase),
  };
}

// ---------------------------------------------------------------------------
// MCP server locations
// ---------------------------------------------------------------------------

/** Copy of the server bundle at a path that survives extension updates (used by other AI tools' MCP configs). */
function stableServerPath(): string {
  return path.join(os.homedir(), '.agent-teams', 'bin', 'server.js');
}

async function syncStableServer(bundled: string): Promise<void> {
  const target = stableServerPath();
  try {
    const [src, dst] = await Promise.all([fsp.readFile(bundled), fsp.readFile(target).catch(() => undefined)]);
    if (!dst || !src.equals(dst)) {
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, src);
      const map = `${bundled}.map`;
      if (fs.existsSync(map)) {
        await fsp.copyFile(map, `${target}.map`).catch(() => undefined);
      }
      log(`MCP 서버 파일을 고정 위치에 복사했습니다: ${target}`);
    }
  } catch (error) {
    log(`MCP 서버 파일 복사 실패(다른 AI 도구 연결에만 영향): ${errorMessage(error)}`);
  }
}

/** How other tools should start the server: a real node.exe if there is one, otherwise the editor runtime in node mode. */
function nodeLaunch(): { command: string; env: Record<string, string> } {
  const node = resolveCommand('node');
  if (node && node.kind === 'direct') {
    return { command: node.path, env: {} };
  }
  return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
}

// ---------------------------------------------------------------------------
// Session (one per opened workspace folder)
// ---------------------------------------------------------------------------

function createSession(root: string, dashboard: DashboardProvider): TeamSession & { root: string; dispose(): void } {
  const store = new StateStore(root, log);
  const refresh = () => dashboard.refresh();
  const dispatcher = new Dispatcher({ store, host: 'extension', log, onChange: refresh });
  const hidden = vscode.workspace.getConfiguration('agentTeams').get<string[]>('chat.debugHideCommands', []);
  const chatRunner = new ChatRunner({
    store,
    dispatcher,
    adapters: [new AntigravityChatAdapter(log, hidden)],
    log,
    autoSendEnabled: () => vscode.workspace.getConfiguration('agentTeams').get<boolean>('chat.autoSend', true),
    onChange: refresh,
    onPathViolation: (task, files) => {
      const list = files.slice(0, 5).join(', ') + (files.length > 5 ? ` 외 ${files.length - 5}개` : '');
      void vscode.window
        .showWarningMessage(
          `Agent Teams: Antigravity가 작업 ${task.id}의 수정 허용 범위 밖 파일을 고쳤습니다: ${list}. 멈추고 저장점으로 되돌릴 수 있습니다.`,
          'Antigravity 멈추기',
          '대시보드 열기',
        )
        .then(async (choice) => {
          if (choice === 'Antigravity 멈추기') {
            await vscode.commands.executeCommand('antigravity.dynamic.interruptAgent').then(
              () => log(`작업 ${task.id}: 사용자 요청으로 Antigravity를 멈췄습니다.`),
              (error) => log(`Antigravity를 멈추지 못했습니다: ${errorMessage(error)}`),
            );
          } else if (choice === '대시보드 열기') {
            await vscode.commands.executeCommand(`${DashboardProvider.viewId}.focus`);
          }
        });
    },
    onModelMismatch: (task, wanted, actual) => {
      void vscode.window
        .showWarningMessage(
          `Agent Teams: Antigravity가 작업 ${task.id}을(를) 원하는 모델(${wanted})이 아닌 ${actual}(으)로 하고 있습니다. 이번 작업은 그대로 진행됩니다. 채팅창에서 모델을 바꾸면 다음 작업부터 적용됩니다.`,
          '모델 고르기',
          '대시보드 열기',
        )
        .then(async (choice) => {
          if (choice === '모델 고르기') {
            await openAntigravityModelPicker(log);
          } else if (choice === '대시보드 열기') {
            await vscode.commands.executeCommand(`${DashboardProvider.viewId}.focus`);
          }
        });
    },
  });

  const lead = new ClaudeLead({
    store,
    log,
    onChange: refresh,
    server: () => {
      const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1' };
      if (process.env.AGY_CA_CERT) {
        env.AGY_CA_CERT = process.env.AGY_CA_CERT;
      }
      if (process.env[AGY_MODELS_FILE_ENV]) {
        env[AGY_MODELS_FILE_ENV] = process.env[AGY_MODELS_FILE_ENV]!;
      }
      return { command: process.execPath, args: [bundledServerPath], env };
    },
  });
  const chatDir = CopilotChatWatcher.dirFromStorage(extensionContext?.storageUri?.fsPath);
  const copilotWatcher = chatDir ? new CopilotChatWatcher(chatDir, windowStartedAt) : undefined;
  const autoContinue = new AutoContinue({
    store,
    log,
    settings: wakeSettings,
    modelSelector: () => orchestratorModelSelector(root),
    copilotSignal: async () => copilotWatcher?.read(),
    onNeedsInput: () => {
      void vscode.window
        .showInformationMessage('Agent Teams: 팀장(Copilot)이 채팅창에서 확인(승인)을 기다리고 있습니다. 확인해야 자동 진행이 이어집니다.', '채팅창 열기')
        .then((choice) => {
          if (choice) {
            void vscode.commands.executeCommand('workbench.action.chat.open');
          }
        });
    },
    lead,
    onChange: refresh,
    onStopped: (reason) => {
      void vscode.window.showWarningMessage(`Agent Teams: ${reason}`, '대시보드 열기').then((choice) => {
        if (choice) {
          void vscode.commands.executeCommand(`${DashboardProvider.viewId}.focus`);
        }
      });
    },
  });

  const notifier = new QueueNotifier(store);
  let debounce: NodeJS.Timeout | undefined;
  const onFsEvent = (uri?: vscode.Uri) => {
    // Log lines, temp files and locks change many times a second while a worker runs: they never change what the dashboard shows.
    if (uri && isNoisyTeamFile(uri.fsPath)) {
      return;
    }
    if (debounce) {
      clearTimeout(debounce);
    }
    debounce = setTimeout(() => {
      debounce = undefined;
      void (async () => {
        await store.ingestResultFiles().catch(() => undefined);
        dashboard.refresh();
        await notifier.check().catch(() => undefined);
        await pollAfterFinish().catch(() => undefined);
        chatRunner.kick();
        autoContinue.kick();
      })();
    }, 250);
  };
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), '.agent-team/**'));
  watcher.onDidCreate(onFsEvent);
  watcher.onDidChange(onFsEvent);
  watcher.onDidDelete(onFsEvent);

  // Tasks whose runner process died (window reloaded, MCP server restarted). Checked at start and every 15 s,
  // because right after a reload the old process may still be shutting down and look alive.
  let recovering = false;
  const recoverOrphanTasks = async () => {
    if (recovering) {
      return;
    }
    recovering = true;
    try {
      const failed = await store.recoverOrphans().catch(() => [] as string[]);
      if (!failed.length) {
        return;
      }
      log(`실행하던 프로세스가 종료되어 멈춘 작업 ${failed.length}개를 정리했습니다: ${failed.join(', ')}`);
      const state = await store.readState();
      for (const id of failed) {
        const task = state.tasks.find((t) => t.id === id);
        if (task && shouldAutoResumeOrphan(task, Date.now(), state.control.paused)) {
          await dispatcher.restart(id).then(
            () => log(`작업 ${id}: 중간에 끊겨서 자동으로 다시 실행합니다.`),
            (error) => log(`작업 ${id}를 자동으로 다시 실행하지 못했습니다: ${errorMessage(error)}`),
          );
        }
      }
      refresh();
    } finally {
      recovering = false;
    }
  };
  const orphanTimer = setInterval(() => void recoverOrphanTasks().catch((error) => log(`멈춘 작업 정리 실패: ${errorMessage(error)}`)), 15_000);

  // Old finished tasks, logs and backups: cleaned at start and once a day.
  const pruneOld = () =>
    store.pruneOld().catch((error) => log(`오래된 기록 정리 실패: ${errorMessage(error)}`));
  const pruneTimer = setInterval(() => void pruneOld(), 24 * 60 * 60_000);

  // Antigravity usage (`agy usage --json`, no tokens): at start, every 10 minutes and when a task ends.
  // Failures are only logged — they never block dispatching.
  let usageRunning = false;
  let lastUsageAt = 0;
  let lastUsageError = '';
  const pollAgyUsage = async (minGapMs = 0) => {
    if (usageRunning || Date.now() - lastUsageAt < minGapMs) {
      return;
    }
    usageRunning = true;
    try {
      const config = (await store.tryLoadConfig()).config;
      const targets = config?.workers.filter((w) => w.enabled && isAntigravityWorker(w)) ?? [];
      if (!config || !targets.length) {
        return;
      }
      const agy = resolveCommand('agy');
      if (!agy) {
        return;
      }
      lastUsageAt = Date.now();
      const result = await fetchAgyUsage(async () => {
        const env: NodeJS.ProcessEnv = { ...process.env };
        delete env.ELECTRON_RUN_AS_NODE;
        const inv = buildInvocation(agy, ['usage', '--json'], env);
        const res = await runProcess({
          file: inv.file,
          args: inv.args,
          windowsVerbatimArguments: inv.windowsVerbatimArguments,
          cwd: root,
          env: { ...env, ...(inv.launchEnv ?? {}) },
          timeoutMs: 30_000,
        });
        return { stdout: res.stdout ?? '', stderr: res.stderr ?? '', exitCode: res.exitCode };
      });
      if (!result.groups.length) {
        if (result.error !== lastUsageError) {
          log(`Antigravity 남은 한도를 읽지 못했습니다(작업에는 영향 없음): ${result.error ?? '원인 불명'}`);
          lastUsageError = result.error ?? '';
        }
        return;
      }
      lastUsageError = '';
      const paused = await store.updateState((state) => applyAgyUsage(state, config.workers, result.groups));
      await dispatcher.refreshRuntime().catch(() => undefined);
      for (const id of paused) {
        log(`${id}: Antigravity 남은 한도가 거의 없어 초기화 때까지 쉬게 합니다.`);
      }
      refresh();
    } catch (error) {
      log(`Antigravity 한도 조회 중 오류(작업에는 영향 없음): ${errorMessage(error)}`);
    } finally {
      usageRunning = false;
    }
  };
  const usageTimer = setInterval(() => void pollAgyUsage(), AGY_USAGE_POLL_MS);
  let finishedSeen = -1;
  const pollAfterFinish = async () => {
    const state = await store.readState().catch(() => undefined);
    const done = state?.tasks.filter((t) => t.status === 'DONE' || t.status === 'FAILED').length ?? 0;
    if (finishedSeen !== -1 && done !== finishedSeen) {
      void pollAgyUsage(60_000);
    }
    finishedSeen = done;
  };

  void (async () => {
    // A failure here must not leave the chat runner and auto-continue switched off without a word.
    try {
      await recoverOrphanTasks();
    } catch (error) {
      log(`시작 중 멈춘 작업 정리에 실패했습니다(15초마다 다시 시도): ${errorMessage(error)}`);
      void vscode.window.showWarningMessage(
        `Agent Teams: 시작할 때 상태 파일을 읽지 못했습니다. 잠시 후 자동으로 다시 시도합니다. (${errorMessage(error)})`,
      );
    }
    await notifier.seed().catch(() => undefined);
    try {
      chatRunner.start();
    } catch (error) {
      log(`채팅창 워커 연결을 시작하지 못했습니다: ${errorMessage(error)}`);
    }
    try {
      autoContinue.start();
    } catch (error) {
      log(`자동 이어가기를 시작하지 못했습니다: ${errorMessage(error)}`);
    }
    dashboard.refresh();
    await pruneOld();
    await pollAfterFinish().catch(() => undefined);
    await pollAgyUsage();
  })();

  return {
    root,
    store,
    dispatcher,
    chatRunner,
    autoContinue,
    lead,
    dispose() {
      clearInterval(orphanTimer);
      clearInterval(pruneTimer);
      clearInterval(usageTimer);
      watcher.dispose();
      chatRunner.dispose();
      autoContinue.dispose();
      lead.dispose();
      if (debounce) {
        clearTimeout(debounce);
      }
      void dispatcher.cancelAll(3000);
    },
  };
}

/** Files inside .agent-team whose changes never affect what the dashboard shows. */
export function isNoisyTeamFile(fsPath: string): boolean {
  const p = fsPath.replace(/\\/g, '/').toLowerCase();
  const at = p.lastIndexOf('/.agent-team/');
  const rel = at === -1 ? p : p.slice(at + '/.agent-team/'.length);
  return (
    /^(logs|tmp|trash)(\/|$)/.test(rel) ||
    rel.startsWith('results/processed/') ||
    /\.(lock|tmp|bak)$/.test(rel) ||
    /\.corrupt-\d+\.json$/.test(rel)
  );
}

/** Shows a toast when a task lands on a queue worker that has no chat adapter (someone has to trigger it). */
class QueueNotifier {
  private known = new Set<string>();

  constructor(private readonly store: StateStore) {}

  async seed(): Promise<void> {
    const state = await this.store.readState();
    state.tasks.filter((t) => t.status === 'PENDING').forEach((t) => this.known.add(t.id));
  }

  async check(): Promise<void> {
    if (!vscode.workspace.getConfiguration('agentTeams').get<boolean>('notifications.enabled', true)) {
      return;
    }
    const { config } = await this.store.tryLoadConfig();
    if (!config || !this.store.stateExists()) {
      return;
    }
    const state = await this.store.readState();
    for (const task of state.tasks) {
      if (task.status !== 'PENDING' || task.workerMode !== 'queue' || this.known.has(task.id)) {
        continue;
      }
      this.known.add(task.id);
      const worker = config.workers.find((w) => w.id === task.workerId);
      if (!worker || chatAdapterOf(worker) || worker.queueConfig?.notifyOnDispatch === false) {
        continue;
      }
      void vscode.window
        .showInformationMessage(`Agent Teams: 새 작업 "${task.title}"이(가) ${worker.name}에게 배정되었습니다. 워커 창에 트리거 문구를 붙여넣어 시작하세요.`, '트리거 복사', '대시보드 열기')
        .then(async (choice) => {
          if (choice === '트리거 복사') {
            await vscode.env.clipboard.writeText(triggerPrompt(worker.id));
            void vscode.window.showInformationMessage('트리거 문구를 복사했습니다.');
          } else if (choice === '대시보드 열기') {
            await vscode.commands.executeCommand(`${DashboardProvider.viewId}.focus`);
          }
        });
    }
    if (this.known.size > 2000) {
      this.known = new Set([...this.known].slice(-1000));
    }
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function runFile(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  windowsVerbatimArguments?: boolean,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(command, args, { env, windowsHide: true, timeout: 60_000, windowsVerbatimArguments }, (error, stdout, stderr) => {
      const raw: unknown = error ? (error as { code?: unknown }).code : 0;
      resolve({ code: typeof raw === 'number' ? raw : 1, stdout: String(stdout), stderr: String(stderr || (error ? error.message : '')) });
    });
  });
}

async function setupMcpConfig(): Promise<void> {
  const root = workspaceRoot();
  if (!root) {
    void vscode.window.showWarningMessage('Agent Teams: 먼저 프로젝트 폴더를 여세요.');
    return;
  }
  const server = stableServerPath();
  const launch = nodeLaunch();
  const env = { ...launch.env, AGENT_TEAM_WORKSPACE: root };
  const items: (vscode.QuickPickItem & { id: string })[] = [
    {
      id: 'status',
      label: '$(check) VS Code Copilot 연결 확인',
      detail: 'VS Code의 Copilot에는 이 확장이 자동으로 연결합니다. 연결 상태와 사용 방법을 안내합니다.',
    },
    {
      id: 'agy',
      label: '$(terminal) Antigravity CLI(agy)에 등록',
      detail: `"agy mcp add" 명령으로 Agent Teams 서버를 등록합니다. 워크스페이스: ${root}`,
    },
    {
      id: 'json',
      label: '$(copy) MCP 설정(JSON) 복사',
      detail: 'Antigravity IDE, Claude Desktop, Cursor 등 다른 AI 도구의 MCP 설정 파일에 붙여넣을 내용을 복사합니다.',
    },
  ];
  const pick = await vscode.window.showQuickPick(items, { title: 'Agent Teams MCP 연결', placeHolder: '어디에 연결할까요?' });
  if (!pick) {
    return;
  }
  if (pick.id === 'status') {
    const choice = await vscode.window.showInformationMessage(
      'VS Code Copilot에는 "Agent Teams" MCP 서버가 자동 등록되어 있습니다.\n\n사용 방법: Copilot 채팅 → 에이전트 모드 → 도구(🔧) 목록에서 "Agent Teams"가 켜져 있는지 확인하세요. 처음 사용할 때 서버 시작을 허용하는 창이 뜨면 [허용]을 누르세요.',
      { modal: true },
      '오케스트레이터 규칙 만들기',
    );
    if (choice) {
      await vscode.commands.executeCommand('agentTeams.generateOrchestratorRules');
    }
    return;
  }
  await syncStableServer(path.join(extensionPath, 'dist', 'mcp', 'server.js'));
  if (pick.id === 'json') {
    const config = { mcpServers: { [MCP_SERVER_NAME]: { command: launch.command, args: [server], env } } };
    await vscode.env.clipboard.writeText(JSON.stringify(config, null, 2));
    void vscode.window.showInformationMessage('MCP 설정 JSON을 복사했습니다. 사용하는 AI 도구의 MCP 설정 파일(mcpServers 항목)에 붙여넣으세요.');
    return;
  }
  const agy = resolveCommand('agy');
  if (!agy) {
    void vscode.window.showWarningMessage('Antigravity CLI(agy)를 찾을 수 없습니다. Antigravity를 설치했는지 확인하거나 [MCP 설정(JSON) 복사]를 사용하세요.');
    return;
  }
  const args = ['mcp', 'add', ...Object.entries(env).flatMap(([k, v]) => ['--env', `${k}=${v}`]), MCP_SERVER_NAME, launch.command, server];
  const ok = await vscode.window.showWarningMessage(
    `다음 명령으로 Antigravity CLI에 Agent Teams MCP 서버를 등록할까요?\n\nagy ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`,
    { modal: true },
    '등록',
  );
  if (ok !== '등록') {
    return;
  }
  const childEnv = { ...process.env };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  // agy is usually a .cmd shim on Windows: build the cmd.exe line the same way workers are started.
  let result: { code: number | null; stdout: string; stderr: string };
  try {
    const inv = buildInvocation(agy, args, childEnv);
    result = await runFile(inv.file, inv.args, { ...childEnv, ...(inv.launchEnv ?? {}) }, inv.windowsVerbatimArguments);
  } catch (error) {
    result = { code: 1, stdout: '', stderr: errorMessage(error) };
  }
  log(`agy mcp add 결과 (종료 코드 ${result.code})\n${result.stdout}\n${result.stderr}`);
  if (result.code === 0) {
    void vscode.window.showInformationMessage('Antigravity CLI에 Agent Teams MCP 서버를 등록했습니다.');
  } else {
    const choice = await vscode.window.showErrorMessage(`등록하지 못했습니다: ${(result.stderr || result.stdout).trim().slice(0, 300)}`, '출력 보기');
    if (choice) {
      output.show();
    }
  }
}

async function generateOrchestratorRules(): Promise<void> {
  const root = workspaceRoot();
  if (!root) {
    void vscode.window.showWarningMessage('Agent Teams: 먼저 프로젝트 폴더를 여세요.');
    return;
  }
  const target = orchestratorPath(root);
  if (fs.existsSync(target)) {
    const old = orchestratorRulesVersion(await fsp.readFile(target, 'utf8')) < ORCHESTRATOR_RULES_VERSION;
    const choice = await vscode.window.showWarningMessage(
      old ? '오케스트레이터 규칙이 옛 버전입니다. 최신 규칙으로 바꿀까요?' : '오케스트레이터 규칙 파일이 이미 있습니다.',
      { modal: true, detail: '[규칙 업데이트]는 팀장 모델과 권한 설정을 그대로 두고 규칙 본문만 최신으로 바꿉니다. 직접 고친 본문 내용은 사라집니다.' },
      '규칙 업데이트',
      '열기만 하기',
    );
    if (choice === '열기만 하기') {
      await vscode.window.showTextDocument(vscode.Uri.file(target));
      return;
    }
    if (choice !== '규칙 업데이트') {
      return;
    }
    await updateOrchestratorRules(root);
  } else {
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, ORCHESTRATOR_AGENT_MD, 'utf8');
  }
  await session?.store.ensureConfig().catch(() => undefined);
  await vscode.window.showTextDocument(vscode.Uri.file(target), { preview: false });
  void vscode.window.showInformationMessage(
    '오케스트레이터 규칙을 만들었습니다. Copilot 채팅의 에이전트 선택 목록에서 "Orchestrator"를 고르고 할 일을 말하면 됩니다.',
  );
}

async function openWorkerConfig(): Promise<void> {
  if (!session) {
    void vscode.window.showWarningMessage('Agent Teams: 먼저 프로젝트 폴더를 여세요.');
    return;
  }
  try {
    await session.store.ensureConfig();
  } catch (error) {
    log(`설정 파일 확인: ${errorMessage(error)}`);
  }
  await vscode.window.showTextDocument(vscode.Uri.file(session.store.configPath), { preview: false });
}

async function stopAll(): Promise<void> {
  if (!session) {
    return;
  }
  await session.store.setPaused(true, '사용자가 [전부 멈춤]을 눌렀습니다.');
  await setAutoContinue(false, true);
  if (session.lead.stop('[전부 멈춤]으로 팀장(Claude Code)을 멈췄습니다.')) {
    log('전부 멈춤: 팀장(Claude Code) 실행을 멈췄습니다.');
  }
  log('전부 멈춤: 새 작업 전달과 자동 이어가기를 멈췄습니다. 실행 중인 CLI 워커는 몇 초 안에 멈추고 대기 상태로 돌아갑니다.');
  const chatBusy = (await session.store.readState()).tasks.some((t) => t.status === 'IN_PROGRESS' && t.workerMode === 'queue' && t.chat);
  void vscode.window.showInformationMessage(
    `Agent Teams: 전부 멈췄습니다. 실행 중인 CLI 작업은 대기 상태로 돌아가고, [다시 시작]을 누르면 이어서 진행합니다.${chatBusy ? ' 이미 채팅창(Antigravity)에서 진행 중인 작업은 강제로 멈출 수 없으니 필요하면 채팅창에서 직접 멈추세요.' : ''}`,
  );
}

async function resumeAll(): Promise<void> {
  if (!session) {
    return;
  }
  await session.store.setPaused(false);
  const resumed = await session.dispatcher.resumeWaitingTasks().catch(() => [] as string[]);
  session.chatRunner.kick();
  log(`다시 시작: 멈춤을 풀었습니다${resumed.length ? ` (이어서 실행: ${resumed.join(', ')})` : ''}.`);
}

/** Turns auto-continue on/off for this workspace. Turning on makes a save point and checks the setup. */
async function setAutoContinue(enabled: boolean, quiet = false): Promise<void> {
  const ctx = extensionContext;
  if (!ctx) {
    return;
  }
  const was = ctx.workspaceState.get<boolean>(AUTO_STATE_KEY, false);
  await ctx.workspaceState.update(AUTO_STATE_KEY, enabled);
  if (!enabled || !session) {
    if (was && !quiet) {
      log('자동 이어가기를 껐습니다.');
    }
    return;
  }
  const { store, autoContinue } = session;
  if (store.stateExists() && (await store.readState()).control.paused) {
    await resumeAll();
  }
  await autoContinue.enable();
  const cp = await createCheckpoint(store.root, '자동 이어가기 시작 전').catch(() => undefined);
  log(`자동 이어가기를 켰습니다.${cp ? ' (저장점을 만들었습니다)' : ''}`);
  const warnings: string[] = [];
  const engine = leadEngineOf((await store.tryLoadConfig().catch(() => undefined))?.config);
  if (engine === 'claude-code') {
    session.lead.clearAvailabilityCache();
    if (!session.lead.resolvedPath()) warnings.push('팀장으로 고른 Claude Code(claude)를 찾을 수 없습니다. Claude Code 확장을 설치하거나 [설정 → 팀장]에서 Copilot으로 바꾸세요.');
  } else {
    const info = await loadOrchestratorInfo(store.root, userDir).catch(() => undefined);
    if (!info || info.file === 'missing') warnings.push('팀장 규칙 파일이 없습니다. [오케스트레이터 규칙 생성]을 먼저 누르세요.');
    else if (info.file === 'old') warnings.push('팀장 규칙이 옛 버전입니다. 팀 설정에서 [규칙 업데이트]를 누르세요.');
    if (info && info.file !== 'missing' && !info.restricted) warnings.push('팀장 권한이 "전체 허용"입니다. 사람이 없는 동안 팀장이 터미널 명령도 실행할 수 있습니다. "지시·검토만"을 권장합니다.');
    if (info && (info.maxRequests ?? 0) < 50) warnings.push('Copilot 요청 한도(chat.agent.maxRequests)가 작아 중간에 "계속할까요?"에서 멈출 수 있습니다. 팀 설정의 [자동 진행용 설정]을 누르세요.');
  }
  if (!cp && !(await isGitRepo(store.root).catch(() => false))) warnings.push('git 저장소가 아니라 단계별 저장점(되돌리기)을 만들 수 없습니다. [설정 → 고급 → 저장점]에서 [git 시작하기]를 권장합니다.');
  if (warnings.length) {
    void vscode.window.showWarningMessage(`Agent Teams 자동 이어가기 확인 사항:\n- ${warnings.join('\n- ')}`, '대시보드 열기').then((choice) => {
      if (choice) void vscode.commands.executeCommand(`${DashboardProvider.viewId}.focus`);
    });
  }
}

/** Once per version: tells the user when the orchestrator rules file is older than the built-in rules. */
async function checkRulesVersion(root: string): Promise<void> {
  const file = orchestratorPath(root);
  if (!fs.existsSync(file)) {
    return;
  }
  const version = orchestratorRulesVersion(await fsp.readFile(file, 'utf8'));
  const key = `agentTeams.rulesPrompted.v${ORCHESTRATOR_RULES_VERSION}`;
  if (version >= ORCHESTRATOR_RULES_VERSION || extensionContext?.workspaceState.get<boolean>(key)) {
    return;
  }
  await extensionContext?.workspaceState.update(key, true);
  const choice = await vscode.window.showInformationMessage(
    'Agent Teams: 팀장(오케스트레이터) 규칙에 새 기능(할 일 목록, 단계 자동 진행, 훅 제안, 워커 규칙)이 추가되었습니다. 규칙 파일을 업데이트할까요? (모델·권한 설정은 유지)',
    '업데이트',
    '나중에',
  );
  if (choice === '업데이트') {
    await updateOrchestratorRules(root);
    void vscode.window.showInformationMessage('팀장 규칙을 업데이트했습니다.');
  }
}

let userDir = '';
let caCertFromSetting: string | undefined;

/**
 * Passes the corporate TLS-inspection CA (the Antigravity extension's "antigravity.caCertificates" setting) to
 * every agy process we start, through agy's own AGY_CA_CERT variable. Go on Windows ignores SSL_CERT_FILE, so
 * this is the only per-process way. A value the user set in the environment is never overwritten.
 */
function applyAgyCaCert(): void {
  const value = (vscode.workspace.getConfiguration('antigravity').get<string>('caCertificates') ?? '').trim();
  if (process.env.AGY_CA_CERT && process.env.AGY_CA_CERT !== caCertFromSetting) {
    return; // set outside VS Code
  }
  if (value && fs.existsSync(value)) {
    process.env.AGY_CA_CERT = value;
    caCertFromSetting = value;
  } else if (caCertFromSetting) {
    delete process.env.AGY_CA_CERT;
    caCertFromSetting = undefined;
  }
}

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------

let extensionPath = '';

export function activate(context: vscode.ExtensionContext): void {
  extensionPath = context.extensionPath;
  extensionContext = context;
  userDir = userDirFromGlobalStorage(context.globalStorageUri.fsPath);
  // Saved Antigravity model list: the choices the team lead may pick from when a worker's model is "자동".
  process.env[AGY_MODELS_FILE_ENV] = path.join(context.globalStorageUri.fsPath, 'agy-models.json');
  output = vscode.window.createOutputChannel('Agent Teams');
  context.subscriptions.push(output);
  const version = String(context.extension.packageJSON.version ?? '0.0.0');
  const bundledServer = context.asAbsolutePath(path.join('dist', 'mcp', 'server.js'));
  bundledServerPath = bundledServer;
  log(`Agent Teams ${version} 시작`);
  applyAgyCaCert();
  if (caCertFromSetting) {
    log(`회사 방화벽 인증서(antigravity.caCertificates)를 agy 실행에 전달합니다: ${caCertFromSetting}`);
  }

  const dashboard = new DashboardProvider({
    session: () => session,
    log,
    userDir,
    cacheDir: context.globalStorageUri.fsPath,
    wakeSettings,
    stopAll,
    resumeAll,
    setAutoContinue: (enabled) => setAutoContinue(enabled),
  });
  context.subscriptions.push(dashboard, vscode.window.registerWebviewViewProvider(DashboardProvider.viewId, dashboard, { webviewOptions: { retainContextWhenHidden: false } }));

  const mcpChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(mcpChanged);
  if (typeof vscode.lm?.registerMcpServerDefinitionProvider === 'function') {
    context.subscriptions.push(
      vscode.lm.registerMcpServerDefinitionProvider(MCP_PROVIDER_ID, {
        onDidChangeMcpServerDefinitions: mcpChanged.event,
        provideMcpServerDefinitions: async () => {
          const root = workspaceRoot();
          if (!root) {
            return [];
          }
          const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1', AGENT_TEAM_WORKSPACE: root };
          if (process.env.AGY_CA_CERT) {
            env.AGY_CA_CERT = process.env.AGY_CA_CERT;
          }
          if (process.env[AGY_MODELS_FILE_ENV]) {
            env[AGY_MODELS_FILE_ENV] = process.env[AGY_MODELS_FILE_ENV]!;
          }
          const definition = new vscode.McpStdioServerDefinition('Agent Teams', process.execPath, [bundledServer], env, version);
          definition.cwd = vscode.Uri.file(root);
          return [definition];
        },
      }),
    );
  } else {
    log('이 편집기는 MCP 서버 자동 등록(API)을 지원하지 않습니다. [MCP 자동 연결] → [MCP 설정(JSON) 복사]를 사용하세요.');
  }
  void syncStableServer(bundledServer);

  const openSession = () => {
    session?.dispose();
    session = undefined;
    const root = workspaceRoot();
    if (root) {
      session = createSession(root, dashboard);
      log(`워크스페이스: ${root}`);
      void checkRulesVersion(root).catch(() => undefined);
    }
    dashboard.refresh(true);
  };
  openSession();

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (workspaceRoot() !== session?.root) {
        openSession();
        mcpChanged.fire();
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('antigravity.caCertificates')) {
        applyAgyCaCert();
        mcpChanged.fire();
      }
      if (event.affectsConfiguration('agentTeams')) {
        dashboard.refresh();
        session?.chatRunner.kick();
        session?.autoContinue.kick();
      }
    }),
    vscode.commands.registerCommand('agentTeams.stopAll', () => stopAll().then(() => dashboard.refresh(true))),
    vscode.commands.registerCommand('agentTeams.resumeAll', () => resumeAll().then(() => dashboard.refresh(true))),
    vscode.commands.registerCommand('agentTeams.toggleAutoContinue', async () => {
      await setAutoContinue(!wakeSettings().enabled);
      void vscode.window.showInformationMessage(`Agent Teams: 자동 이어가기 ${wakeSettings().enabled ? '켜짐' : '꺼짐'}`);
      dashboard.refresh(true);
    }),
    vscode.commands.registerCommand('agentTeams.wakeOrchestrator', async () => {
      const result = (await session?.autoContinue.wakeNow()) ?? '먼저 폴더를 여세요.';
      void vscode.window.showInformationMessage(`Agent Teams: ${result}`);
    }),
    vscode.commands.registerCommand('agentTeams.setupMcpConfig', () => setupMcpConfig()),
    vscode.commands.registerCommand('agentTeams.generateOrchestratorRules', () => generateOrchestratorRules()),
    vscode.commands.registerCommand('agentTeams.openWorkerConfig', () => openWorkerConfig()),
    vscode.commands.registerCommand('agentTeams.refresh', () => {
      session?.dispatcher.clearAvailabilityCache();
      dashboard.refresh(true);
    }),
    { dispose: () => session?.dispose() },
  );
}

export async function deactivate(): Promise<void> {
  const current = session;
  session = undefined;
  if (current) {
    current.chatRunner.dispose();
    current.autoContinue.dispose();
    current.lead.dispose();
    await current.dispatcher.cancelAll(3000);
  }
}
