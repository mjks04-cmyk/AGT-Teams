import * as vscode from 'vscode';
import { purposeOf, purposeWakeLine } from '../shared/projectInfo';
import { errorMessage, type StateStore } from '../shared/stateStore';
import { shortTime } from '../shared/templates';
import type { LeadEngine, WorkersConfig } from '../shared/types';
import { planWake, recordWake, resetForEnable, type WakeDecision, type WakePlan, type WakeSettings } from '../shared/wakePlan';
import type { CopilotChatSignal } from '../shared/copilotChat';
import { leadEngineOf, readerLine, type ClaudeLead } from './claudeLead';

const TICK_MS = 10_000;
/** The Claude Code lead's end is exact (its process exits), so a short pause is enough before the next wake. */
const CLAUDE_IDLE_SECONDS = 5;

export interface AutoContinueOptions {
  store: StateStore;
  log: (message: string) => void;
  settings: () => WakeSettings;
  /** Model to select in the chat (the orchestrator's model), if the user picked one. */
  modelSelector: () => Promise<{ vendor: string; id: string } | undefined>;
  onChange: () => void;
  onStopped: (reason: string) => void;
  /** Copilot's state from its chat log (undefined when it cannot be read). */
  copilotSignal?: () => Promise<CopilotChatSignal | undefined>;
  /** Called once per request that waits for the user's approval while auto-continue is on. */
  onNeedsInput?: () => void;
  /** Background Claude Code lead (used when the team's lead engine is "claude-code"). */
  lead?: ClaudeLead;
}

/**
 * "자동 이어가기": when the team lead has gone quiet and there is something to do — results it has not reviewed,
 * the next phase, the next approved goal, or nothing approved (→ review & propose) — sends it a self-contained
 * message: Copilot gets it in the chat (Orchestrator mode), Claude Code gets a background run.
 */
export class AutoContinue implements vscode.Disposable {
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private disposed = false;
  lastDecision: WakeDecision | undefined;
  /** Latest Copilot chat-log state (also shown in the dashboard). */
  lastCopilot: CopilotChatSignal | undefined;
  /** Latest state of the Claude Code lead (when it is the engine). */
  lastLead: CopilotChatSignal | undefined;
  private notifiedInput = '';

  constructor(private readonly options: AutoContinueOptions) {}

  start(): void {
    if (!this.timer) {
      this.timer = setInterval(() => this.kick(), TICK_MS);
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /** Called when the user turns auto-continue on. */
  async enable(): Promise<void> {
    await this.options.store.updateAutoContinue((auto) => resetForEnable(auto));
    this.kick();
  }

  kick(): void {
    if (this.disposed || this.busy) {
      return;
    }
    this.busy = true;
    this.tick()
      .catch((error) => this.options.log(`자동 이어가기 오류: ${errorMessage(error)}`))
      .finally(() => {
        this.busy = false;
      });
  }

  private async config(): Promise<WorkersConfig | undefined> {
    return (await this.options.store.tryLoadConfig().catch(() => undefined))?.config;
  }

  /** The lead's state: the Claude Code run, or Copilot's chat log. */
  private async readSignal(engine: LeadEngine): Promise<CopilotChatSignal | undefined> {
    if (engine === 'claude-code' && this.options.lead) {
      this.lastCopilot = undefined;
      this.lastLead = await this.options.lead.signal().catch(() => undefined);
      return this.lastLead;
    }
    this.lastLead = undefined;
    try {
      this.lastCopilot = await this.options.copilotSignal?.();
    } catch {
      this.lastCopilot = undefined;
    }
    return this.lastCopilot;
  }

  private effectiveSettings(settings: WakeSettings, engine: LeadEngine): WakeSettings {
    return engine === 'claude-code' ? { ...settings, idleSeconds: Math.min(settings.idleSeconds, CLAUDE_IDLE_SECONDS) } : settings;
  }

  /** Dashboard "지금 깨우기": sends the next message right away (ignores idle/interval checks, not "stop all"). */
  async wakeNow(): Promise<string> {
    const { store } = this.options;
    const engine = leadEngineOf(await this.config());
    const signal = await this.readSignal(engine);
    if (engine === 'claude-code') {
      if (!this.options.lead) {
        return '팀장(Claude Code)을 실행할 수 없습니다.';
      }
      if (signal?.state === 'working') {
        return '팀장(Claude Code)이 아직 일하는 중이라 깨우지 않았습니다. 끝나면 다시 눌러 주세요.';
      }
      if (!this.options.lead.resolvedPath()) {
        return 'Claude Code(claude)를 찾을 수 없습니다. Claude Code 확장을 설치하거나 [설정 → 팀장]에서 Copilot으로 바꾸세요.';
      }
    } else {
      if (signal?.state === 'working') {
        return '팀장(Copilot)이 아직 일하는 중이라 깨우지 않았습니다. 끝나면 다시 눌러 주세요.';
      }
      if (signal?.state === 'needs_input') {
        return '팀장(Copilot)이 채팅창에서 사용자 확인(승인)을 기다리고 있습니다. 채팅창에서 먼저 확인해 주세요.';
      }
    }
    const settings = { ...this.options.settings(), enabled: true, idleSeconds: 0, minIntervalSeconds: 0, maxWakesPerHour: 0 };
    let plan: WakeDecision | undefined;
    await store.updateAutoContinue((auto, state) => {
      auto.stoppedReason = undefined;
      auto.noProgressCount = 0;
      auto.lastFingerprint = undefined;
      plan = planWake({ ...state, orchestrator: { ...state.orchestrator, calls: {} } }, settings, Date.now(), undefined, engine);
      if (plan.kind === 'wake') {
        recordWake(auto, plan);
      }
    });
    if (!plan || plan.kind !== 'wake') {
      return plan?.kind === 'wait' ? `지금은 깨울 일이 없습니다 (${plan.why}).` : '지금은 깨울 일이 없습니다.';
    }
    await this.send(plan, engine, true);
    this.options.onChange();
    return `팀장을 깨웠습니다: ${plan.label}`;
  }

  private async tick(): Promise<void> {
    const { store, log } = this.options;
    const engine = leadEngineOf(await this.config());
    const settings = this.effectiveSettings(this.options.settings(), engine);
    const signal = await this.readSignal(engine);
    if (!settings.enabled || !store.stateExists()) {
      this.lastDecision = undefined;
      return;
    }
    if (signal?.state === 'needs_input') {
      const key = `${signal.file ?? ''}#${signal.requestIndex ?? ''}`;
      if (key !== this.notifiedInput) {
        this.notifiedInput = key;
        log('자동 이어가기: 팀장(Copilot)이 채팅창에서 사용자 확인(승인)을 기다리고 있습니다.');
        this.options.onNeedsInput?.();
      }
    }
    if (engine === 'claude-code') {
      const until = await this.options.lead?.pausedUntil();
      if (until) {
        this.lastDecision = { kind: 'wait', why: `팀장(Claude Code) 사용 한도 — ${shortTime(until)} 이후에 이어갑니다` };
        return;
      }
    }
    const preview = planWake(await store.readState(), settings, Date.now(), signal, engine);
    this.lastDecision = preview;
    if (preview.kind === 'wait') {
      return;
    }
    // Decide again inside the lock and record before sending, so two windows never double-send.
    let decision: WakeDecision | undefined;
    await store.updateAutoContinue((auto, state) => {
      decision = planWake(state, settings, Date.now(), signal, engine);
      if (decision.kind === 'wake') {
        recordWake(auto, decision);
      } else if (decision.kind === 'stop') {
        auto.stoppedReason = decision.reason;
      }
    });
    this.lastDecision = decision;
    if (!decision || decision.kind === 'wait') {
      return;
    }
    if (decision.kind === 'stop') {
      log(decision.reason);
      this.options.onStopped(decision.reason);
      this.options.onChange();
      return;
    }
    await this.send(decision, engine, false);
    this.options.onChange();
  }

  private async send(plan: WakePlan, engine: LeadEngine, manual: boolean): Promise<void> {
    const { log } = this.options;
    const config = await this.config();
    const text = [plan.message, purposeWakeLine(purposeOf(config)), readerLine(config)].filter(Boolean).join('\n');
    if (engine === 'claude-code' && this.options.lead) {
      const result = await this.options.lead.start({
        kind: 'wake',
        text,
        display: `${manual ? '지금 깨우기' : '자동 이어가기'}: ${plan.label}`,
        newSession: plan.newChat,
        label: plan.label,
      });
      log(
        result === 'started'
          ? `자동 이어가기: 팀장(Claude Code)을 깨웠습니다 — ${plan.label}${plan.newChat ? ' (새 대화)' : ''}`
          : `자동 이어가기: 팀장(Claude Code)을 깨우지 못했습니다 (${result === 'unavailable' ? 'Claude Code 없음' : result === 'paused' ? '사용 한도 휴식 중' : result})`,
      );
      return;
    }
    if (plan.newChat) {
      await vscode.commands.executeCommand('workbench.action.chat.newChat').then(undefined, () => undefined);
      await new Promise((r) => setTimeout(r, 700));
    }
    const selector = await this.options.modelSelector().catch(() => undefined);
    await vscode.commands.executeCommand('workbench.action.chat.open', {
      query: text,
      mode: 'Orchestrator',
      ...(selector ? { modelSelector: selector } : {}),
    });
    log(`자동 이어가기: 팀장을 깨웠습니다 — ${plan.label}${plan.newChat ? ' (새 대화)' : ''}`);
  }
}
