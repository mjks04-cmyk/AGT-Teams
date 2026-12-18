import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { applyEdits, modify, parse, type FormattingOptions, type ParseError } from 'jsonc-parser';
import { writeFileAtomic } from './stateStore';

/**
 * Copilot "custom endpoint" models (BYOK, e.g. a company Claude gateway) are stored in the VS Code
 * user folder as chatLanguageModels.json:
 *   [{ name, vendor, apiType, models: [{ id, name, toolCalling, supportsReasoningEffort?, ... }],
 *      settings?: { [modelId]: { reasoningEffort } } }]
 * The file also holds request headers (API keys), so: always back up before writing, change only the
 * fields we own (jsonc-parser edits keep everything else byte-for-byte), and never log its content.
 */
export const CHAT_MODELS_FILE = 'chatLanguageModels.json';
export const DEFAULT_EFFORT_LEVELS = ['low', 'medium', 'high'];
const MAX_BACKUPS = 5;
const BACKUP_INFIX = '.bak-agent-teams-';

export class CopilotModelsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CopilotModelsError';
  }
}

export interface CustomModelInfo {
  group: string;
  vendor: string;
  groupIndex: number;
  modelIndex: number;
  id: string;
  name: string;
  toolCalling: boolean;
  /** Levels offered in the model picker ("Thinking Effort"); undefined = effort picker off. */
  effortLevels?: string[];
  /** Currently selected effort (group settings). */
  effort?: string;
}

/** VS Code user folder, derived from the extension's globalStorage path (works for Insiders/portable). */
export function userDirFromGlobalStorage(globalStoragePath: string): string {
  return path.dirname(path.dirname(globalStoragePath));
}

export function chatModelsPath(userDir: string): string {
  return path.join(userDir, CHAT_MODELS_FILE);
}

function parseFile(text: string): unknown {
  const errors: ParseError[] = [];
  const value = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length) {
    throw new CopilotModelsError(`${CHAT_MODELS_FILE} 형식을 읽지 못했습니다(오류 ${errors.length}개). 파일을 직접 확인하세요.`);
  }
  return value;
}

type Group = { name?: unknown; vendor?: unknown; models?: unknown; settings?: unknown };
type Model = { id?: unknown; name?: unknown; toolCalling?: unknown; supportsReasoningEffort?: unknown };

function groupsOf(value: unknown): Group[] {
  return Array.isArray(value) ? (value as Group[]) : [];
}

function listFromText(text: string): CustomModelInfo[] {
  const out: CustomModelInfo[] = [];
  groupsOf(parseFile(text)).forEach((group, groupIndex) => {
    if (!group || typeof group !== 'object' || !Array.isArray(group.models)) {
      return;
    }
    const settings = group.settings && typeof group.settings === 'object' ? (group.settings as Record<string, { reasoningEffort?: unknown }>) : {};
    (group.models as Model[]).forEach((model, modelIndex) => {
      if (!model || typeof model.id !== 'string') {
        return;
      }
      const levels = Array.isArray(model.supportsReasoningEffort) ? model.supportsReasoningEffort.filter((x): x is string => typeof x === 'string') : undefined;
      const effort = settings[model.id]?.reasoningEffort;
      out.push({
        group: typeof group.name === 'string' ? group.name : `그룹 ${groupIndex + 1}`,
        vendor: typeof group.vendor === 'string' ? group.vendor : 'customendpoint',
        groupIndex,
        modelIndex,
        id: model.id,
        name: typeof model.name === 'string' ? model.name : model.id,
        toolCalling: model.toolCalling === true,
        effortLevels: levels?.length ? levels : undefined,
        effort: typeof effort === 'string' ? effort : undefined,
      });
    });
  });
  return out;
}

/** Lists custom-endpoint models (no secrets are returned). Missing file → []. */
export async function readCustomModels(file: string): Promise<CustomModelInfo[]> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch {
    return [];
  }
  return listFromText(text);
}

function formattingOf(text: string): FormattingOptions {
  const indent = text.match(/\n([ \t]+)\S/);
  const unit = indent?.[1] ?? '  ';
  return { insertSpaces: !unit.startsWith('\t'), tabSize: unit.startsWith('\t') ? 1 : unit.length, eol: text.includes('\r\n') ? '\r\n' : '\n' };
}

function stamp(): string {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
}

/** Copies the file next to itself and keeps only the newest backups. Returns the backup path. */
export async function backupFile(file: string): Promise<string> {
  const backup = `${file}${BACKUP_INFIX}${stamp()}`;
  await fsp.copyFile(file, backup);
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}${BACKUP_INFIX}`;
  const old = (await fsp.readdir(dir)).filter((f) => f.startsWith(prefix)).sort();
  for (const name of old.slice(0, Math.max(0, old.length - MAX_BACKUPS))) {
    await fsp.rm(path.join(dir, name), { force: true });
  }
  return backup;
}

function locate(models: CustomModelInfo[], modelId: string, group?: string): CustomModelInfo {
  const matches = models.filter((m) => m.id === modelId && (!group || m.group === group));
  if (matches.length === 0) {
    throw new CopilotModelsError(`사용자 지정 모델 '${modelId}'를 ${CHAT_MODELS_FILE}에서 찾지 못했습니다.`);
  }
  return matches[0];
}

async function editFile(file: string, edit: (text: string) => string): Promise<{ backup: string; changed: boolean }> {
  if (!fs.existsSync(file)) {
    throw new CopilotModelsError(`${CHAT_MODELS_FILE} 파일이 없습니다. Copilot에 사용자 지정 모델을 먼저 등록하세요.`);
  }
  const text = await fsp.readFile(file, 'utf8');
  const next = edit(text);
  if (next === text) {
    return { backup: '', changed: false };
  }
  parseFile(next); // never write a broken file
  const backup = await backupFile(file);
  await writeFileAtomic(file, next);
  return { backup, changed: true };
}

/**
 * Turns on the "Thinking Effort" picker for a custom model (adds supportsReasoningEffort and
 * reasoningEffortFormat "messages" for Anthropic-style endpoints). Other fields are untouched.
 */
export async function enableReasoningEffort(
  file: string,
  modelId: string,
  options: { group?: string; levels?: string[]; format?: string } = {},
): Promise<{ backup: string; changed: boolean }> {
  return editFile(file, (text) => {
    const target = locate(listFromText(text), modelId, options.group);
    const fmt = formattingOf(text);
    const base = [target.groupIndex, 'models', target.modelIndex];
    let next = applyEdits(text, modify(text, [...base, 'supportsReasoningEffort'], options.levels ?? DEFAULT_EFFORT_LEVELS, { formattingOptions: fmt }));
    next = applyEdits(next, modify(next, [...base, 'reasoningEffortFormat'], options.format ?? 'messages', { formattingOptions: fmt }));
    return next;
  });
}

/** Sets (or clears with undefined) the selected effort of a custom model — the same value the model picker writes. */
export async function setReasoningEffort(file: string, modelId: string, effort: string | undefined, options: { group?: string } = {}): Promise<{ backup: string; changed: boolean }> {
  return editFile(file, (text) => {
    const target = locate(listFromText(text), modelId, options.group);
    if (effort && target.effortLevels && !target.effortLevels.includes(effort)) {
      throw new CopilotModelsError(`'${effort}'는 이 모델이 지원하는 강도(${target.effortLevels.join(', ')})가 아닙니다.`);
    }
    const fmt = formattingOf(text);
    return applyEdits(text, modify(text, [target.groupIndex, 'settings', modelId, 'reasoningEffort'], effort, { formattingOptions: fmt }));
  });
}

// ---------------------------------------------------------------------------
// Model naming for custom agents (.agent.md `model:`) and chat.open modelSelector
// ---------------------------------------------------------------------------

export interface ChatModelLike {
  id: string;
  name: string;
  vendor: string;
  family?: string;
}

/** VS Code's qualified model name: Copilot models by bare name, others as "<name> (<vendor>)". */
export function qualifiedModelName(model: ChatModelLike): string {
  return model.vendor === 'copilot' ? model.name : `${model.name} (${model.vendor})`;
}

// ---------------------------------------------------------------------------
// Custom agent frontmatter (model / tools)
// ---------------------------------------------------------------------------

export interface AgentFrontmatter {
  model?: string;
  tools?: string[];
}

function splitFrontmatter(md: string): { eol: string; lines: string[]; body: string } | undefined {
  const eol = md.includes('\r\n') ? '\r\n' : '\n';
  const m = md.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/);
  if (!m) {
    return undefined;
  }
  return { eol, lines: m[1].split(/\r?\n/), body: md.slice(m[0].length) };
}

function unquote(raw: string): string {
  const v = raw.trim();
  if (v.startsWith('"')) {
    try {
      return JSON.parse(v);
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'")) {
    return v.slice(1, -1).replace(/''/g, "'");
  }
  return v;
}

function parseList(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, '').replace(/\]$/, '');
  return inner
    .split(',')
    .map((s) => unquote(s))
    .filter(Boolean);
}

/** Reads `model:` and `tools:` from a custom agent file (simple YAML subset used by .agent.md). */
export function readAgentFrontmatter(md: string): AgentFrontmatter {
  const fm = splitFrontmatter(md);
  if (!fm) {
    return {};
  }
  const out: AgentFrontmatter = {};
  for (let i = 0; i < fm.lines.length; i++) {
    const line = fm.lines[i];
    const model = line.match(/^model:\s*(.*)$/);
    if (model) {
      const value = model[1].trim();
      out.model = value.startsWith('[') ? parseList(value)[0] : unquote(value) || undefined;
      continue;
    }
    const tools = line.match(/^tools:\s*(.*)$/);
    if (tools) {
      if (tools[1].trim()) {
        out.tools = parseList(tools[1]);
      } else {
        const list: string[] = [];
        while (i + 1 < fm.lines.length && /^\s+-\s*/.test(fm.lines[i + 1])) {
          list.push(unquote(fm.lines[++i].replace(/^\s+-\s*/, '')));
        }
        out.tools = list;
      }
    }
  }
  return out;
}

/** Removes a top-level key and its indented continuation lines. */
function dropKey(lines: string[], key: string): { lines: string[]; at: number } {
  const out: string[] = [];
  let at = -1;
  for (let i = 0; i < lines.length; i++) {
    if (new RegExp(`^${key}:`).test(lines[i])) {
      at = out.length;
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) {
        i++;
      }
      continue;
    }
    out.push(lines[i]);
  }
  return { lines: out, at };
}

/**
 * Updates `model:` / `tools:` in a custom agent file and keeps everything else.
 * model: string = set, null = remove, undefined = keep. tools: array = set, null = remove (all tools), undefined = keep.
 */
export function updateAgentFrontmatter(md: string, changes: { model?: string | null; tools?: string[] | null }): string {
  const fm = splitFrontmatter(md);
  if (!fm) {
    throw new CopilotModelsError('에이전트 파일 맨 위에 --- 로 둘러싼 설정 영역이 없습니다.');
  }
  let lines = fm.lines;
  const apply = (key: string, value: string | null | undefined) => {
    if (value === undefined) {
      return;
    }
    const dropped = dropKey(lines, key);
    lines = dropped.lines;
    if (value !== null) {
      const insertAt = dropped.at >= 0 ? dropped.at : lines.length;
      lines.splice(insertAt, 0, `${key}: ${value}`);
    }
  };
  apply('model', changes.model === undefined ? undefined : changes.model === null ? null : JSON.stringify(changes.model));
  apply('tools', changes.tools === undefined ? undefined : changes.tools === null ? null : `[${changes.tools.map((t) => `'${t.replace(/'/g, "''")}'`).join(', ')}]`);
  const bom = md.startsWith('﻿') ? '﻿' : '';
  return `${bom}---${fm.eol}${lines.join(fm.eol)}${fm.eol}---${fm.eol}${fm.body}`;
}
