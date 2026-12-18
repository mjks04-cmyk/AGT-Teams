import * as fsp from 'fs/promises';
import { audienceOf } from '../shared/audience';
import { purposeOf } from '../shared/projectInfo';
import * as path from 'path';
import * as vscode from 'vscode';
import type { ChatAdapterId, Task, WorkerConfig } from '../shared/types';
import { errorMessage, isFinalStatus, nowIso, writeFileAtomic, type StateStore } from '../shared/stateStore';
import { buildChatBrief, buildChatMessage } from '../shared/templates';
import type { Dispatcher } from '../mcp/dispatcher';
import type { ChatAdapter, ChatAdapterStatus } from './antigravityAdapter';
import { TranscriptWatcher } from './transcriptWatcher';
import { findTaskTranscript } from '../shared/antigravityTranscript';
import { antigravityBrainDir } from '../shared/agyModels';

const TICK_MS = 5000;
const DEFAULT_CHAT_TIMEOUT_MS = 30 * 60_000;
/** After asking the chat to stop, it counts as stopped when its transcript does not grow for this long. */
const STOP_QUIET_MS = 15_000;

export function stopMessage(taskId: string): string {
  return `Agent Teams 작업 ${taskId}는 시간 초과로 다른 담당자에게 넘어갔습니다. 즉시 작업을 멈추고 파일을 더 수정하지 마세요. 결과 보고도 하지 마세요.`;
}

export interface ChatRunnerOptions {
  store: StateStore;
  dispatcher: Dispatcher;
  adapters: ChatAdapter[];
  log: (message: string) => void;
  autoSendEnabled: () => boolean;
  onChange: () => void;
  /** The chat wrote files outside the task's allowed paths (seen live in the Antigravity transcript). */
  onPathViolation?: (task: Task, files: string[]) => void;
  /** The chat runs on another model than the worker's wanted model (seen live in the Antigravity transcript). */
  onModelMismatch?: (task: Task, wanted: string, actual: string) => void;
  /** Test hook: Antigravity conversation folder. */
  brainDir?: string;
}

export function chatAdapterOf(worker: WorkerConfig): ChatAdapterId | undefined {
  const adapter = worker.mode === 'queue' ? worker.queueConfig?.chatAdapter : undefined;
  return adapter && adapter !== 'none' ? adapter : undefined;
}

/**
 * Delivers queue tasks of chat workers (e.g. Antigravity) into the chat panel, one task per worker at a time,
 * and reroutes tasks whose result never arrives.
 */
export class ChatRunner implements vscode.Disposable {
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private again = false;
  private disposed = false;
  private readonly adapters: Map<ChatAdapterId, ChatAdapter>;
  private readonly statusCache = new Map<ChatAdapterId, { at: number; status: ChatAdapterStatus }>();
  private readonly transcripts: TranscriptWatcher;

  constructor(private readonly options: ChatRunnerOptions) {
    this.adapters = new Map(options.adapters.map((a) => [a.id, a]));
    this.transcripts = new TranscriptWatcher({
      store: options.store,
      log: options.log,
      brainDir: options.brainDir,
      onViolation: options.onPathViolation,
      onModelMismatch: options.onModelMismatch,
    });
  }

  start(): void {
    if (!this.timer) {
      this.timer = setInterval(() => this.kick(), TICK_MS);
      this.kick();
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /** Runs a tick now (or right after the current one finishes). */
  kick(): void {
    if (this.disposed) {
      return;
    }
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    this.tick()
      .catch((error) => this.options.log(`채팅 러너 오류: ${errorMessage(error)}`))
      .finally(() => {
        this.busy = false;
        if (this.again) {
          this.again = false;
          setTimeout(() => this.kick(), 0);
        }
      });
  }

  /** Cached adapter status for the dashboard (refreshes every 30s). */
  async adapterStatus(id: ChatAdapterId): Promise<ChatAdapterStatus | undefined> {
    const adapter = this.adapters.get(id);
    if (!adapter) {
      return undefined;
    }
    const cached = this.statusCache.get(id);
    if (cached && Date.now() - cached.at < 30_000) {
      return cached.status;
    }
    try {
      const status = await adapter.status();
      this.statusCache.set(id, { at: Date.now(), status });
      return status;
    } catch {
      return undefined;
    }
  }

  private async tick(): Promise<void> {
    const { store, dispatcher } = this.options;
    if (!store.configExists()) {
      return;
    }
    const { config } = await store.tryLoadConfig();
    if (!config) {
      return;
    }
    if (!store.stateExists()) {
      return;
    }
    await store.ingestResultFiles().catch(() => undefined);
    let state = await store.readState();
    let changed = false;

    // Checks (hooks) of tasks finished by chat/queue workers, and tasks whose usage-limit wait is over.
    await dispatcher.runPendingChecks(state).catch((error) => this.options.log(`검증 훅 실행 오류: ${errorMessage(error)}`));
    const resumed = await dispatcher.resumeWaitingTasks().catch(() => [] as string[]);
    if (resumed.length) {
      changed = true;
      state = await store.readState();
    }

    const chatWorkers = config.workers.filter((w) => chatAdapterOf(w));
    if (chatWorkers.length === 0) {
      if (changed) {
        this.options.onChange();
      }
      return;
    }

    const following = new Set<string>();
    for (const worker of chatWorkers) {
      const active = state.tasks.filter((t) => t.workerId === worker.id && t.workerMode === 'queue' && t.status === 'IN_PROGRESS');

      // Live view of the chat (Antigravity transcript): activity, model, steps, files outside the allowed paths.
      if (chatAdapterOf(worker) === 'antigravity') {
        for (const task of active) {
          if (task.chat && (!task.runner || task.runner.pid === process.pid)) {
            following.add(task.id);
            if (await this.transcripts.update(task, worker.model)) {
              changed = true;
            }
          }
        }
      }

      // Watchdog: tasks sent to the chat whose result never arrived.
      const timeoutMs = worker.queueConfig?.timeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS;
      for (const task of active) {
        if (!task.chat || (task.runner && task.runner.pid !== process.pid)) {
          continue;
        }
        if (Date.now() - Date.parse(task.chat.sentAt) > timeoutMs) {
          this.options.log(`작업 ${task.id}: ${Math.round(timeoutMs / 60000)}분 동안 채팅창 결과가 없어 다른 워커로 넘깁니다.`);
          await dispatcher.handleQueueFailure(task.id, 'CHAT_TIMEOUT', `${Math.round(timeoutMs / 60000)}분 동안 결과 보고 없음`);
          changed = true;
          // The chat may still be working: stop it so it does not keep editing files the next worker now owns.
          const adapter = this.adapters.get(chatAdapterOf(worker)!);
          if (adapter) {
            void this.stopTimedOutChat(task, adapter).catch((error) => this.options.log(`작업 ${task.id}: 채팅 중지 처리 오류: ${errorMessage(error)}`));
          }
        }
      }
      if (state.control.paused || !worker.enabled || active.some((t) => t.status === 'IN_PROGRESS' && !this.timedOut(t, timeoutMs))) {
        continue; // one task at a time per chat worker; nothing new while "stop all" is on
      }
      const claimed = await store.claimNextPending(worker.id, { pid: process.pid, host: 'extension', startedAt: nowIso() });
      if (claimed) {
        await this.deliver(claimed, worker);
        changed = true;
      }
    }

    this.transcripts.retain(following);
    await this.cleanInbox(state.tasks).catch(() => undefined);
    if (changed) {
      this.options.onChange();
    }
  }

  /**
   * Stops a chat whose task timed out and was handed on, in steps until one works:
   * 1) the chat's own stop command, 2) a "stop now" message typed into that conversation,
   * 3) the message on the clipboard plus a notice asking the user to paste it.
   * A late result is ignored anyway (attempt number), so this only keeps the old chat from editing files.
   */
  private async stopTimedOutChat(task: Task, adapter: ChatAdapter): Promise<void> {
    const { store, log } = this.options;
    const note = async (text: string) => {
      log(`작업 ${task.id}: ${text}`);
      await store.appendActivity(task.id, [text]).catch(() => undefined);
    };
    const text = stopMessage(task.id);
    if (adapter.interrupt && (await adapter.interrupt())) {
      if (await this.chatWentQuiet(task)) {
        await note('시간이 초과된 채팅의 답변을 중지했습니다.');
        return;
      }
    }
    if (adapter.sendStopMessage && (await adapter.sendStopMessage(text))) {
      await note('시간이 초과된 채팅에 "즉시 멈추라"는 메시지를 보냈습니다.');
      return;
    }
    await vscode.env.clipboard.writeText(text).then(undefined, () => undefined);
    await note('채팅을 자동으로 멈추지 못했습니다. 중지 메시지를 클립보드에 복사했으니 채팅창에 붙여넣어 주세요.');
    const open = '채팅창 열기';
    void vscode.window
      .showWarningMessage(`작업 ${task.id}가 시간 초과로 다른 담당자에게 넘어갔습니다. 채팅창에 붙여넣어 멈춰 주세요(중지 메시지 복사됨).`, open)
      .then((choice) => (choice === open ? adapter.focusChat?.() : undefined));
  }

  /** True when the task's chat transcript stops growing for a while (or there is no transcript to watch). */
  private async chatWentQuiet(task: Task): Promise<boolean> {
    const sentAt = Date.parse(task.chat?.sentAt ?? '') || Date.now();
    const found = await findTaskTranscript(task.id, sentAt, this.options.brainDir ?? antigravityBrainDir()).catch(() => undefined);
    if (!found) {
      return true; // nothing to watch: the stop command ran, take it as done
    }
    const size = async () => (await fsp.stat(found.file).catch(() => undefined))?.size ?? -1;
    const before = await size();
    await new Promise((resolve) => setTimeout(resolve, STOP_QUIET_MS));
    return (await size()) === before;
  }

  private timedOut(task: Task, timeoutMs: number): boolean {
    return !!task.chat && Date.now() - Date.parse(task.chat.sentAt) > timeoutMs;
  }

  private async deliver(task: Task, worker: WorkerConfig): Promise<void> {
    const { store, dispatcher, log } = this.options;
    const adapterId = chatAdapterOf(worker)!;
    const adapter = this.adapters.get(adapterId);
    if (!adapter) {
      await dispatcher.handleQueueFailure(task.id, 'CHAT_SEND_FAILED', `지원하지 않는 채팅 어댑터: ${adapterId}`);
      return;
    }
    const briefPath = path.join(store.inboxDir, `${task.id}.md`);
    const resultRel = store.rel(path.join(store.resultsDir, `${task.id}.json`));
    try {
      await fsp.mkdir(store.resultsDir, { recursive: true });
      const rules = await dispatcher.rules.rulesFor(worker.id).catch(() => []);
      const config = (await store.tryLoadConfig()).config;
      await writeFileAtomic(briefPath, buildChatBrief(task, worker, resultRel, rules, audienceOf(config), purposeOf(config)));
      const result = await adapter.send(
        { message: buildChatMessage(task, path.basename(briefPath)), briefUri: vscode.Uri.file(briefPath) },
        { autoSend: this.options.autoSendEnabled() },
      );
      await store.mutateTask(task.id, (t) => {
        t.chat = { adapter: adapterId, sentAt: nowIso(), mode: result.mode, briefFile: store.rel(briefPath) };
      });
      this.statusCache.delete(adapterId);
      log(`작업 ${task.id}를 ${adapter.label}에 ${result.mode === 'auto' ? '자동 전송' : '반자동 전송(붙여넣기 필요)'}했습니다.${result.detail ? ` (${result.detail})` : ''}`);
    } catch (error) {
      log(`작업 ${task.id}를 ${adapter.label}에 보내지 못했습니다: ${errorMessage(error)}`);
      await dispatcher.handleQueueFailure(task.id, 'CHAT_SEND_FAILED', errorMessage(error));
    }
  }

  /** Removes briefs of finished/deleted tasks after a day so the inbox does not grow forever. */
  private async cleanInbox(tasks: Task[]): Promise<void> {
    const { store } = this.options;
    let entries: string[];
    try {
      entries = await fsp.readdir(store.inboxDir);
    } catch {
      return;
    }
    const byId = new Map(tasks.map((t) => [t.id, t]));
    for (const file of entries.filter((f) => f.endsWith('.md'))) {
      const task = byId.get(path.basename(file, '.md'));
      const done = !task || isFinalStatus(task.status);
      const old = task?.completedAt ? Date.now() - Date.parse(task.completedAt) > 24 * 3600_000 : !task;
      if (done && old) {
        await fsp.rm(path.join(store.inboxDir, file), { force: true });
      }
    }
  }
}
