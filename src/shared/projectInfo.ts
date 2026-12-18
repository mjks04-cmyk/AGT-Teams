import * as fs from 'node:fs';
import * as path from 'node:path';
import { writeFileAtomic } from './stateStore';
import { GUIDELINE_FILES, syncGuidelineFiles, type SyncReport } from './rules';
import type { WorkerRule } from './types';

/**
 * "프로젝트 목적": one paragraph the user writes on the dashboard ([설정 → 프로젝트]).
 * Stored as `project.purpose` in workers.config.json so the MCP server (a separate process) sees it,
 * sent to the team lead (MCP responses, wake messages) and to every worker brief, and mirrored into a
 * managed block of the AI guideline files (AGENTS.md, CLAUDE.md, ...) so tools used outside Agent Teams see it too.
 */
export const PURPOSE_MAX = 2000;
export const PURPOSE_BLOCK_START = '<!-- agent-teams:project:start -->';
export const PURPOSE_BLOCK_END = '<!-- agent-teams:project:end -->';

export class PurposeError extends Error {}

export function purposeOf(config?: { project?: unknown }): string {
  const project = config?.project;
  const purpose = project && typeof project === 'object' ? (project as { purpose?: unknown }).purpose : undefined;
  return typeof purpose === 'string' ? purpose.trim() : '';
}

/** Trims, normalizes line breaks and collapses long blank runs. Throws when too long. */
export function normalizePurpose(text: string): string {
  const t = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (t.length > PURPOSE_MAX) {
    throw new PurposeError(`프로젝트 목적은 ${PURPOSE_MAX}자 이내로 적어 주세요. (지금 ${t.length}자)`);
  }
  return t;
}

export function clipText(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** "## 프로젝트 목적" section for worker briefs. Empty purpose → ''. */
export function purposeSection(purpose: string | undefined): string {
  const p = (purpose ?? '').trim();
  if (!p) {
    return '';
  }
  return [
    '',
    '## 프로젝트 목적 (사용자가 적음)',
    p,
    '',
    '판단이 애매하면 이 목적에 더 맞는 쪽을 고르세요. 다만 지시받은 범위를 넘어서 일을 늘리지는 마세요.',
    '',
  ].join('\n');
}

/** Line added to the auto-continue wake message. */
export function purposeWakeLine(purpose: string): string {
  return purpose ? `프로젝트 목적: ${clipText(purpose, 300)} — 제안과 단계는 이 목적에 맞게 정하세요.` : '';
}

export function renderPurposeBlock(purpose: string): string {
  return [
    PURPOSE_BLOCK_START,
    '## 프로젝트 목적 (자동 관리)',
    '',
    '> 이 영역은 Agent Teams가 자동으로 관리합니다. 대시보드의 [설정 → 프로젝트 목적]에서 고치세요.',
    '',
    purpose,
    PURPOSE_BLOCK_END,
  ].join('\n');
}

/**
 * Puts the purpose block before the first "## " section (after the file's title and intro), replaces an
 * existing block, or removes it when the purpose is empty. Everything outside the block is kept as is.
 */
export function upsertPurposeBlock(text: string, purpose: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const start = text.indexOf(PURPOSE_BLOCK_START);
  const end = text.indexOf(PURPOSE_BLOCK_END);
  const has = start !== -1 && end > start;
  if (!purpose) {
    if (!has) {
      return text;
    }
    let after = text.slice(end + PURPOSE_BLOCK_END.length);
    // Drop the blank line the insertion added after the block.
    after = after.startsWith(eol + eol) ? after.slice(eol.length * 2) : after.startsWith(eol) ? after.slice(eol.length) : after;
    return text.slice(0, start) + after;
  }
  const body = renderPurposeBlock(purpose).replace(/\r?\n/g, eol);
  if (has) {
    return text.slice(0, start) + body + text.slice(end + PURPOSE_BLOCK_END.length);
  }
  const firstSection = text.search(/^(?:## |<!-- agent-teams:worker-rules:start)/m);
  if (firstSection === -1) {
    return text.trim() ? `${text.replace(/\s*$/, '')}${eol}${eol}${body}${eol}` : `${body}${eol}`;
  }
  // Removing the block later gives back exactly this text.
  return `${text.slice(0, firstSection)}${body}${eol}${eol}${text.slice(firstSection)}`;
}

/** Writes the purpose block into every guideline file that already exists (never creates one). */
export async function syncPurposeToGuidelines(root: string, purpose: string): Promise<SyncReport> {
  const report: SyncReport = { updated: [], created: [], unchanged: [] };
  for (const rel of GUIDELINE_FILES) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      continue;
    }
    const current = await fs.promises.readFile(full, 'utf8');
    const next = upsertPurposeBlock(current, purpose);
    if (next === current) {
      report.unchanged.push(rel);
      continue;
    }
    await writeFileAtomic(full, next);
    report.updated.push(rel);
  }
  return report;
}

/** Worker-rules sync that also puts the purpose block into a guideline file it just created (AGENTS.md). */
export async function syncRulesAndPurpose(root: string, rules: WorkerRule[], workerNames: Record<string, string>, purpose: string): Promise<SyncReport> {
  const sync = await syncGuidelineFiles(root, rules, workerNames);
  if (purpose && sync.created.length) {
    await syncPurposeToGuidelines(root, purpose);
  }
  return sync;
}
