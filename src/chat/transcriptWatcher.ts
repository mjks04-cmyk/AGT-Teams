import * as path from 'path';
import type { Task } from '../shared/types';
import { AGENT_DIR_NAME, errorMessage, type StateStore } from '../shared/stateStore';
import { isAllowed, normalizeRelPath } from '../shared/paths';
import { describeToolUse } from '../mcp/cliRunner';
import { antigravityBrainDir, modelsMatch } from '../shared/agyModels';
import { findTaskTranscript, TranscriptReader, TranscriptSummary, writtenPaths } from '../shared/antigravityTranscript';

const LOOKUP_INTERVAL_MS = 5000;

interface Tracked {
  reader?: TranscriptReader;
  conversationId?: string;
  summary: TranscriptSummary;
  lastLookup: number;
  violations: Set<string>;
  warned: boolean;
  /** Already told the user that the chat runs on a different model than wanted. */
  modelWarned: boolean;
  lastState: string;
}

export interface TranscriptWatcherOptions {
  store: StateStore;
  log: (message: string) => void;
  brainDir?: string;
  /** Called once per task when the chat writes a file outside the task's allowed paths. */
  onViolation?: (task: Task, files: string[]) => void;
  /** Called once per task when the chat runs on another model than the worker's wanted model. */
  onModelMismatch?: (task: Task, wanted: string, actual: string) => void;
}

/**
 * Follows the Antigravity transcript of each chat task while it runs: live activity lines ("파일 작성 중: …"),
 * the model actually used, token counts, step count, errors, and files written outside the allowed paths.
 */
export class TranscriptWatcher {
  private readonly tracked = new Map<string, Tracked>();

  constructor(private readonly options: TranscriptWatcherOptions) {}

  /** Stops following tasks that are no longer running in the chat. */
  retain(activeTaskIds: Set<string>): void {
    for (const id of [...this.tracked.keys()]) {
      if (!activeTaskIds.has(id)) {
        this.tracked.delete(id);
      }
    }
  }

  /**
   * Returns true when the task's state changed.
   * @param wantedModel the worker's wanted model (checked only; the extension cannot switch the chat's model)
   */
  async update(task: Task, wantedModel?: string): Promise<boolean> {
    if (!task.chat) {
      return false;
    }
    let entry = this.tracked.get(task.id);
    if (!entry) {
      entry = {
        summary: new TranscriptSummary(),
        lastLookup: 0,
        violations: new Set(task.chat.pathViolations ?? []),
        warned: !!task.chat.pathViolations?.length,
        modelWarned: !!task.chat.model && !modelsMatch(task.chat.wantedModel, task.chat.model),
        lastState: '',
      };
      this.tracked.set(task.id, entry);
    }
    try {
      if (!entry.reader) {
        if (Date.now() - entry.lastLookup < LOOKUP_INTERVAL_MS) {
          return false;
        }
        entry.lastLookup = Date.now();
        const found = await findTaskTranscript(task.id, Date.parse(task.chat.sentAt) || Date.now(), this.options.brainDir ?? antigravityBrainDir());
        if (!found) {
          return false;
        }
        entry.reader = new TranscriptReader(found.file);
        entry.conversationId = found.conversationId;
      }
      return await this.read(task, entry, wantedModel?.trim() || undefined);
    } catch (error) {
      this.options.log(`Antigravity 기록 읽기 실패(작업 ${task.id}): ${errorMessage(error)}`);
      return false;
    }
  }

  private async read(task: Task, entry: Tracked, wantedModel: string | undefined): Promise<boolean> {
    const { store } = this.options;
    const steps = await entry.reader!.readNew();
    const firstRead = !entry.lastState;
    if (!steps.length && !firstRead) {
      return false;
    }
    const { toolCalls, errors } = entry.summary.update(steps);
    const texts: string[] = [];
    if (firstRead) {
      texts.push('Antigravity가 작업을 받았습니다');
    }
    const fresh: string[] = [];
    for (const call of toolCalls) {
      texts.push(describeToolUse(call.name, call.args, store.root));
      for (const file of writtenPaths(call)) {
        const rel = normalizeRelPath(file, store.root);
        const inside = rel && rel !== '.' && !rel.startsWith('../') && !path.isAbsolute(rel) && !/^[A-Za-z]:/.test(rel);
        if (inside && !rel.startsWith(`${AGENT_DIR_NAME}/`) && !isAllowed(rel, task.allowedPaths) && !entry.violations.has(rel)) {
          entry.violations.add(rel);
          fresh.push(rel);
        }
      }
    }
    for (const rel of fresh) {
      texts.push(`⚠ 허용 범위 밖 파일 수정: ${rel}`);
    }
    const s = entry.summary;
    const mismatch = !!wantedModel && !!s.model && !modelsMatch(wantedModel, s.model);
    if (mismatch && !entry.modelWarned) {
      texts.push(`⚠ 원하는 모델(${wantedModel})이 아니라 ${s.model}(으)로 작업 중`);
    }
    for (const err of errors) {
      texts.push(`오류: ${err.replace(/\s+/g, ' ').slice(0, 120)}`);
    }
    if (entry.summary.waiting) {
      texts.push('Antigravity가 채팅창에서 사용자 확인을 기다리는 중일 수 있습니다');
    } else if (entry.summary.finished) {
      texts.push('Antigravity가 답변을 마쳤습니다 (결과 보고 확인 중)');
    }
    const stateKey = [entry.conversationId, s.model, wantedModel, s.steps, s.inputTokens, s.outputTokens, entry.violations.size].join('|');
    let changed = false;
    if (texts.length) {
      await store.appendActivity(task.id, dedupe(texts));
      changed = true;
    }
    if (stateKey !== entry.lastState) {
      entry.lastState = stateKey;
      await store.mutateTask(task.id, (t) => {
        if (!t.chat) {
          return;
        }
        t.chat.conversationId = entry.conversationId;
        t.chat.model = s.model ?? t.chat.model;
        t.chat.wantedModel = wantedModel;
        t.chat.steps = s.steps;
        t.chat.tokens = s.inputTokens || s.outputTokens ? { input: s.inputTokens, output: s.outputTokens, total: s.inputTokens + s.outputTokens } : t.chat.tokens;
        t.chat.pathViolations = entry.violations.size ? [...entry.violations] : undefined;
      });
      changed = true;
    }
    if (fresh.length && !entry.warned) {
      entry.warned = true;
      this.options.log(`작업 ${task.id}: Antigravity가 허용 범위 밖 파일을 수정했습니다: ${fresh.join(', ')}`);
      this.options.onViolation?.(task, fresh);
    }
    if (mismatch && !entry.modelWarned) {
      entry.modelWarned = true;
      this.options.log(`작업 ${task.id}: Antigravity가 원하는 모델(${wantedModel})이 아닌 ${s.model}(으)로 작업 중입니다.`);
      this.options.onModelMismatch?.(task, wantedModel!, s.model!);
    }
    return changed;
  }
}

/** Drops consecutive duplicates ("파일 읽는 중: a" twice in a row). */
function dedupe(texts: string[]): string[] {
  return texts.filter((t, i) => t !== texts[i - 1]);
}
