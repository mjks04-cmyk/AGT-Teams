import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { antigravityBrainDir } from './agyModels';

/**
 * Antigravity writes a live transcript for every conversation:
 *   ~/.gemini/antigravity/brain/<conversationId>/.system_generated/logs/transcript.jsonl
 * one JSON object per agent step: { step_index, type (USER_INPUT | PLANNER_RESPONSE | GENERIC | SYSTEM_MESSAGE),
 * status, created_at, model, input_tokens, output_tokens, tool_calls: [{ name, args }], error, content }.
 * It is Antigravity's internal format (checked with extension 1.14 / language server 2.41), so every field is
 * optional here and anything unexpected is skipped.
 */

export interface TranscriptToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface TranscriptStep {
  index?: number;
  type: string;
  status: string;
  createdAt?: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  toolCalls: TranscriptToolCall[];
  error?: string;
}

export function transcriptFile(brainDir: string, conversationId: string): string {
  return path.join(brainDir, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
}

/** Tool arguments arrive JSON-encoded twice ("Path": "\"c:\\a.md\""): decode string values that are JSON strings. */
export function unwrapArgs(args: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!args || typeof args !== 'object') {
    return out;
  }
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    if (typeof value === 'string' && value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      try {
        out[key] = JSON.parse(value);
        continue;
      } catch {
        /* keep as is */
      }
    }
    out[key] = value;
  }
  return out;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);

export function parseTranscriptLine(line: string): TranscriptStep | undefined {
  const t = line.trim();
  if (!t.startsWith('{')) {
    return undefined;
  }
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(t) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const calls = Array.isArray(o.tool_calls) ? o.tool_calls : [];
  const err = o.error;
  return {
    index: num(o.step_index),
    type: str(o.type) ?? '',
    status: str(o.status) ?? '',
    createdAt: str(o.created_at),
    model: str(o.model),
    inputTokens: num(o.input_tokens),
    outputTokens: num(o.output_tokens),
    toolCalls: calls
      .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object' && typeof (c as Record<string, unknown>).name === 'string')
      .map((c) => ({ name: String(c.name), args: unwrapArgs(c.args ?? c.arguments ?? c.input) })),
    error: typeof err === 'string' ? str(err) : err && typeof err === 'object' ? JSON.stringify(err).slice(0, 300) : undefined,
  };
}

/** Reads a transcript incrementally (only the bytes appended since the last call). */
export class TranscriptReader {
  private offset = 0;
  private rest: Buffer = Buffer.alloc(0);

  constructor(readonly file: string) {}

  async readNew(): Promise<TranscriptStep[]> {
    let size: number;
    try {
      size = (await fsp.stat(this.file)).size;
    } catch {
      return [];
    }
    if (size < this.offset) {
      this.offset = 0; // rewritten
      this.rest = Buffer.alloc(0);
    }
    if (size === this.offset) {
      return [];
    }
    const handle = await fsp.open(this.file, 'r');
    let data: Buffer;
    try {
      const buffer = Buffer.alloc(size - this.offset);
      await handle.read(buffer, 0, buffer.length, this.offset);
      this.offset = size;
      data = Buffer.concat([this.rest, buffer]);
    } finally {
      await handle.close();
    }
    const lastNewline = data.lastIndexOf(0x0a);
    if (lastNewline === -1) {
      this.rest = data;
      return [];
    }
    this.rest = data.subarray(lastNewline + 1);
    return data
      .subarray(0, lastNewline)
      .toString('utf8')
      .split('\n')
      .map(parseTranscriptLine)
      .filter((s): s is TranscriptStep => !!s);
  }
}

/** Finds the conversation our task was sent to: a transcript written since the task was sent whose first message names the task. */
export async function findTaskTranscript(
  taskId: string,
  sinceMs: number,
  brainDir = antigravityBrainDir(),
): Promise<{ conversationId: string; file: string } | undefined> {
  let names: string[];
  try {
    names = await fsp.readdir(brainDir);
  } catch {
    return undefined;
  }
  const candidates = names
    .map((name) => {
      const file = transcriptFile(brainDir, name);
      try {
        return { name, file, mtime: fs.statSync(file).mtimeMs };
      } catch {
        return undefined;
      }
    })
    .filter((c): c is { name: string; file: string; mtime: number } => !!c && c.mtime >= sinceMs - 60_000)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 15);
  for (const c of candidates) {
    try {
      const handle = await fsp.open(c.file, 'r');
      try {
        const buffer = Buffer.alloc(64 * 1024);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const head = buffer.subarray(0, bytesRead).toString('utf8');
        const firstLine = head.split('\n')[0] ?? '';
        if (firstLine.includes(taskId)) {
          return { conversationId: c.name, file: c.file };
        }
      } finally {
        await handle.close();
      }
    } catch {
      /* unreadable: skip */
    }
  }
  return undefined;
}

const WRITE_TOOL = /write|replace|edit|create_file|apply_patch|patch|delete|remove|move|rename/i;
const READ_TOOL = /^(read|view|list|find|grep|search|get)/i;

/** File paths a tool call writes (Antigravity: write_file, replace_file_content, …). */
export function writtenPaths(call: TranscriptToolCall): string[] {
  if (!WRITE_TOOL.test(call.name) || READ_TOOL.test(call.name)) {
    return [];
  }
  const a = call.args;
  return [a.Path, a.TargetFile, a.AbsolutePath, a.FilePath, a.file_path, a.path, a.target_file]
    .filter((v): v is string => typeof v === 'string' && !!v.trim());
}

/** Running totals of one conversation. */
export class TranscriptSummary {
  steps = 0;
  model?: string;
  inputTokens = 0;
  outputTokens = 0;
  /** The agent's last answer had no tool calls: its turn is over. */
  finished = false;
  /** The last step looks like it waits for the user (approval). */
  waiting = false;

  update(steps: TranscriptStep[]): { toolCalls: TranscriptToolCall[]; errors: string[] } {
    const toolCalls: TranscriptToolCall[] = [];
    const errors: string[] = [];
    for (const step of steps) {
      if (step.type === 'PLANNER_RESPONSE') {
        this.steps++;
        this.model = step.model ?? this.model;
        this.inputTokens += step.inputTokens ?? 0;
        this.outputTokens += step.outputTokens ?? 0;
        toolCalls.push(...step.toolCalls);
        this.finished = step.toolCalls.length === 0 && /done|complete/i.test(step.status);
      } else if (step.type === 'USER_INPUT') {
        this.finished = false;
      } else if (step.toolCalls.length === 0 && step.type !== 'GENERIC') {
        // system messages etc. do not change "finished"
      } else {
        this.finished = false;
      }
      this.waiting = /wait|block|approv|confirm|pending_user/i.test(step.status);
      if (step.error) {
        errors.push(step.error);
      }
    }
    return { toolCalls, errors };
  }
}
