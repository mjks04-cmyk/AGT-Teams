import * as crypto from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import type { WorkerRule } from './types';
import { AGENT_DIR_NAME, nowIso, readTextFile, withFileLock, writeFileAtomic } from './stateStore';

// Worker rules: short instructions the orchestrator adds when a worker keeps repeating a problem.
// They are enforced by injecting them into every prompt / chat brief of that worker, and recorded in a
// managed block of AGENTS.md (and the other AI guideline files that already exist, kept 100% in sync).

export const MAX_RULES_PER_TARGET = 12;
export const MAX_RULE_LENGTH = 300;
export const RULES_BLOCK_START = '<!-- agent-teams:worker-rules:start -->';
export const RULES_BLOCK_END = '<!-- agent-teams:worker-rules:end -->';

/** AGENTS.md is created when missing; the others are only updated when they already exist. */
export const GUIDELINE_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.github/copilot-instructions.md', '.cursorrules'];

export class RuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuleError';
  }
}

/** Parses worker-rules.json; undefined when the text is not valid JSON. */
function parseRules(text: string): WorkerRule[] | undefined {
  if (!text.trim()) {
    return undefined;
  }
  try {
    const data = JSON.parse(text) as { rules?: WorkerRule[] } | WorkerRule[];
    const rules = Array.isArray(data) ? data : data?.rules ?? [];
    return Array.isArray(rules) ? rules.filter((r) => r && typeof r.id === 'string' && typeof r.rule === 'string') : [];
  } catch {
    return undefined;
  }
}

export interface RuleInput {
  workerId: string;
  rule: string;
  reason?: string;
  evidenceTaskIds?: string[];
  source?: 'copilot' | 'user';
}

export class RulesStore {
  readonly file: string;
  private readonly lockPath: string;

  constructor(readonly root: string) {
    this.file = path.join(root, AGENT_DIR_NAME, 'worker-rules.json');
    this.lockPath = `${this.file}.lock`;
  }

  get backupFile(): string {
    return `${this.file}.bak`;
  }

  async list(): Promise<WorkerRule[]> {
    return (await this.load()).rules;
  }

  /**
   * Reads the rules. A broken file falls back to the last good backup (`worker-rules.json.bak`);
   * `corrupt` tells mutate() not to overwrite the broken file blindly.
   */
  private async load(): Promise<{ rules: WorkerRule[]; corrupt?: string; restored?: boolean }> {
    const text = await readTextFile(this.file);
    if (!text?.trim()) {
      return { rules: [] };
    }
    const parsed = parseRules(text);
    if (parsed) {
      return { rules: parsed };
    }
    const backup = parseRules((await readTextFile(this.backupFile).catch(() => undefined)) ?? '');
    return { rules: backup ?? [], corrupt: text, restored: !!backup };
  }

  /** Rules that apply to a worker: its own plus the ones for every worker ("*"). */
  async rulesFor(workerId: string): Promise<WorkerRule[]> {
    return (await this.list()).filter((r) => r.workerId === workerId || r.workerId === '*');
  }

  private async mutate<T>(fn: (rules: WorkerRule[]) => T): Promise<{ result: T; rules: WorkerRule[] }> {
    return withFileLock(this.lockPath, async () => {
      const loaded = await this.load();
      if (loaded.corrupt !== undefined) {
        // Keep the broken file for the user before anything replaces it.
        const kept = path.join(path.dirname(this.file), `worker-rules.corrupt-${Date.now()}.json`);
        await fsp.writeFile(kept, loaded.corrupt, 'utf8');
        if (!loaded.restored) {
          throw new RuleError(
            `워커 규칙 파일(worker-rules.json)이 손상되어 고칠 수 없습니다. 기존 내용은 ${path.basename(kept)}에 보관했습니다. 그 파일을 고쳐 worker-rules.json으로 되돌리거나, worker-rules.json을 지운 뒤 다시 시도하세요.`,
          );
        }
      }
      const rules = loaded.rules;
      const result = fn(rules);
      const current = loaded.corrupt === undefined ? await readTextFile(this.file) : undefined;
      if (current?.trim()) {
        await writeFileAtomic(this.backupFile, current);
      }
      await writeFileAtomic(this.file, `${JSON.stringify({ version: 1, rules }, null, 2)}\n`);
      return { result, rules };
    });
  }

  async add(input: RuleInput): Promise<{ rule: WorkerRule; rules: WorkerRule[] }> {
    const text = cleanRule(input.rule);
    const { result, rules } = await this.mutate((rules) => {
      const target = input.workerId.trim() || '*';
      const same = rules.filter((r) => r.workerId === target);
      if (same.some((r) => r.rule.trim().toLowerCase() === text.toLowerCase())) {
        throw new RuleError('같은 규칙이 이미 있습니다.');
      }
      if (same.length >= MAX_RULES_PER_TARGET) {
        throw new RuleError(`'${target}'의 규칙이 이미 ${MAX_RULES_PER_TARGET}개입니다. 비슷한 규칙을 update로 합치거나 효과 없는 규칙을 remove하세요.`);
      }
      const rule: WorkerRule = {
        id: `R-${crypto.randomBytes(3).toString('hex')}`,
        workerId: target,
        rule: text,
        reason: (input.reason ?? '').trim().slice(0, 500),
        evidenceTaskIds: (input.evidenceTaskIds ?? []).slice(0, 10),
        source: input.source ?? 'copilot',
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      rules.push(rule);
      return rule;
    });
    return { rule: result, rules };
  }

  async update(id: string, patch: Partial<Pick<WorkerRule, 'rule' | 'reason' | 'workerId' | 'evidenceTaskIds'>>): Promise<{ rule: WorkerRule; rules: WorkerRule[] }> {
    const { result, rules } = await this.mutate((rules) => {
      const rule = rules.find((r) => r.id === id);
      if (!rule) {
        throw new RuleError(`규칙 '${id}'를 찾을 수 없습니다. manage_worker_rules(action: "list")로 확인하세요.`);
      }
      if (patch.rule !== undefined) {
        rule.rule = cleanRule(patch.rule);
      }
      if (patch.reason !== undefined) {
        rule.reason = patch.reason.trim().slice(0, 500);
      }
      if (patch.workerId) {
        rule.workerId = patch.workerId.trim();
      }
      if (patch.evidenceTaskIds) {
        rule.evidenceTaskIds = [...new Set([...rule.evidenceTaskIds, ...patch.evidenceTaskIds])].slice(-10);
      }
      rule.updatedAt = nowIso();
      return rule;
    });
    return { rule: result, rules };
  }

  async remove(id: string): Promise<{ removed: boolean; rules: WorkerRule[] }> {
    const { result, rules } = await this.mutate((rules) => {
      const index = rules.findIndex((r) => r.id === id);
      if (index === -1) {
        return false;
      }
      rules.splice(index, 1);
      return true;
    });
    return { removed: result, rules };
  }
}

function cleanRule(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) {
    throw new RuleError('규칙 내용을 입력하세요.');
  }
  if (t.length > MAX_RULE_LENGTH) {
    throw new RuleError(`규칙은 ${MAX_RULE_LENGTH}자 이내로 짧고 구체적으로 적으세요.`);
  }
  return t;
}

// ---------------------------------------------------------------------------
// Managed block in AGENTS.md and the other guideline files
// ---------------------------------------------------------------------------

export function renderRulesBlock(rules: WorkerRule[], workerNames: Record<string, string> = {}): string {
  const lines = [
    RULES_BLOCK_START,
    '## Agent Teams 워커 규칙 (자동 관리)',
    '',
    '> 이 영역은 Agent Teams가 자동으로 관리합니다. 직접 고치면 다음 갱신 때 덮어쓰여요. 대시보드의 [설정 → 고급 → 워커 규칙]에서 수정·삭제하세요.',
    '> 워커 AI가 같은 문제를 반복할 때 오케스트레이터가 추가한 규칙이며, 해당 워커의 모든 작업 지시서에도 자동으로 들어갑니다.',
    '',
  ];
  if (!rules.length) {
    lines.push('(아직 규칙이 없습니다)');
  } else {
    const groups = new Map<string, WorkerRule[]>();
    for (const rule of rules) {
      groups.set(rule.workerId, [...(groups.get(rule.workerId) ?? []), rule]);
    }
    const order = [...groups.keys()].sort((a, b) => (a === '*' ? -1 : b === '*' ? 1 : a.localeCompare(b)));
    for (const workerId of order) {
      const title = workerId === '*' ? '모든 워커' : workerNames[workerId] ? `${workerNames[workerId]} (\`${workerId}\`)` : `\`${workerId}\``;
      lines.push(`### ${title}`, '');
      for (const rule of groups.get(workerId)!) {
        lines.push(`- ${rule.rule}${rule.reason ? ` — _이유: ${rule.reason}_` : ''}`);
      }
      lines.push('');
    }
  }
  lines.push(RULES_BLOCK_END);
  return lines.join('\n');
}

/** Replaces the managed block (or appends it). Everything outside the block is kept byte for byte. */
export function upsertRulesBlock(text: string, block: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const body = block.replace(/\r?\n/g, eol);
  const start = text.indexOf(RULES_BLOCK_START);
  const end = text.indexOf(RULES_BLOCK_END);
  if (start !== -1 && end > start) {
    return text.slice(0, start) + body + text.slice(end + RULES_BLOCK_END.length);
  }
  if (!text.trim()) {
    return `${body}${eol}`;
  }
  return `${text.replace(/\s*$/, '')}${eol}${eol}${body}${eol}`;
}

export interface SyncReport {
  updated: string[];
  created: string[];
  unchanged: string[];
}

/**
 * Writes the rules block into AGENTS.md (created when missing and there is at least one rule) and into
 * the other guideline files that already exist, so all AI instruction files stay identical in this area.
 */
export async function syncGuidelineFiles(root: string, rules: WorkerRule[], workerNames: Record<string, string> = {}): Promise<SyncReport> {
  const report: SyncReport = { updated: [], created: [], unchanged: [] };
  const block = renderRulesBlock(rules, workerNames);
  for (const rel of GUIDELINE_FILES) {
    const full = path.join(root, rel);
    const exists = fs.existsSync(full);
    if (!exists && (rel !== 'AGENTS.md' || rules.length === 0)) {
      continue;
    }
    // Read raw (keeps a BOM if there is one) so nothing outside the block changes.
    const current = exists ? await fs.promises.readFile(full, 'utf8') : '# AGENTS.md\n\n이 프로젝트에서 일하는 AI 에이전트를 위한 지침입니다.\n';
    const next = upsertRulesBlock(current, block);
    if (exists && next === current) {
      report.unchanged.push(rel);
      continue;
    }
    await writeFileAtomic(full, next);
    (exists ? report.updated : report.created).push(rel);
  }
  return report;
}
