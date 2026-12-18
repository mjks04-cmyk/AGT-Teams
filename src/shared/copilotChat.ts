import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';

/**
 * Reads whether Copilot (the orchestrator) is working, from the chat session files VS Code writes for this
 * workspace (`workspaceStorage/<hash>/chatSessions/<session>.jsonl`). VS Code appends one JSON operation per
 * change; each request carries `modelState.value`:
 *   0 = in progress, 4 = waiting for the user (tool approval / confirmation), 1 = complete, 2 = cancelled, 3 = failed.
 * This is VS Code's internal storage format (checked against VS Code 1.135), not an API, so anything unexpected
 * yields "unknown" and the caller falls back to its old estimate.
 */

export type CopilotChatState = 'working' | 'needs_input' | 'idle' | 'unknown';

export interface CopilotChatSignal {
  state: CopilotChatState;
  /** When the newest request finished (state idle) or started (working / needs_input). */
  since?: string;
  /** Session file the state comes from. */
  file?: string;
  /** Index of the newest request in that session (to notify only once per waiting request). */
  requestIndex?: number;
  detail?: string;
}

interface RequestState {
  state?: number;
  completedAt?: number;
  timestamp?: number;
}

type Op = { kind?: unknown; k?: unknown; v?: unknown; i?: unknown };

function asRequest(value: unknown): RequestState {
  const r = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const ms = r.modelState && typeof r.modelState === 'object' ? (r.modelState as Record<string, unknown>) : undefined;
  return {
    state: typeof ms?.value === 'number' ? ms.value : undefined,
    completedAt: typeof ms?.completedAt === 'number' ? ms.completedAt : undefined,
    timestamp: typeof r.timestamp === 'number' ? r.timestamp : undefined,
  };
}

/** Replays the request states of one chat session log (only what is needed: each request's modelState). */
export class ChatSessionTracker {
  requests: RequestState[] = [];
  /** Lines that could not be understood (format changed?). */
  unknownOps = 0;

  apply(op: Op): void {
    const kind = op.kind;
    const k = Array.isArray(op.k) ? op.k : [];
    if (kind === 0) {
      const v = op.v && typeof op.v === 'object' ? (op.v as Record<string, unknown>) : {};
      this.requests = Array.isArray(v.requests) ? v.requests.map(asRequest) : [];
      return;
    }
    if (k[0] !== 'requests') {
      if (kind !== 1 && kind !== 2) {
        this.unknownOps++;
      }
      return;
    }
    if (kind === 1) {
      if (k.length === 1) {
        this.requests = Array.isArray(op.v) ? op.v.map(asRequest) : [];
      } else if (typeof k[1] === 'number') {
        const index = k[1];
        if (k.length === 2) {
          this.requests[index] = asRequest(op.v);
        } else if (k[2] === 'modelState') {
          const ms = op.v && typeof op.v === 'object' ? (op.v as Record<string, unknown>) : undefined;
          const current = this.requests[index] ?? {};
          this.requests[index] = {
            ...current,
            state: typeof ms?.value === 'number' ? ms.value : undefined,
            completedAt: typeof ms?.completedAt === 'number' ? ms.completedAt : current.completedAt,
          };
        }
      }
      return;
    }
    if (kind === 2) {
      if (k.length === 1) {
        // Array splice: truncate at i (if given), then append v.
        if (typeof op.i === 'number') {
          this.requests = this.requests.slice(0, op.i);
        }
        if (Array.isArray(op.v)) {
          this.requests.push(...op.v.map(asRequest));
        }
      }
      return;
    }
    this.unknownOps++;
  }

  /** Feeds complete lines (JSON per line). */
  feed(text: string): void {
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim();
      if (!t) {
        continue;
      }
      try {
        this.apply(JSON.parse(t) as Op);
      } catch {
        this.unknownOps++;
      }
    }
  }

  latest(): { index: number; request: RequestState } | undefined {
    for (let i = this.requests.length - 1; i >= 0; i--) {
      if (this.requests[i]) {
        return { index: i, request: this.requests[i] };
      }
    }
    return undefined;
  }
}

/** Turns the newest request of a session into a signal. */
export function signalFromTracker(tracker: ChatSessionTracker, file?: string): CopilotChatSignal {
  const latest = tracker.latest();
  if (!latest) {
    return { state: tracker.unknownOps ? 'unknown' : 'idle', file };
  }
  const { index, request } = latest;
  const iso = (ms?: number) => (ms ? new Date(ms).toISOString() : undefined);
  switch (request.state) {
    case 0:
      return { state: 'working', since: iso(request.timestamp), file, requestIndex: index };
    case 4:
      return { state: 'needs_input', since: iso(request.timestamp), file, requestIndex: index };
    case 1:
    case 2:
    case 3:
      return { state: 'idle', since: iso(request.completedAt), file, requestIndex: index };
    default:
      return { state: 'unknown', file, requestIndex: index, detail: `알 수 없는 상태값 ${String(request.state)}` };
  }
}

interface FileCursor {
  offset: number;
  mtimeMs: number;
  tracker: ChatSessionTracker;
  rest: Buffer;
}

/**
 * Watches the chat session folder of one workspace. Reads only what was appended since the last call.
 * `windowStartedAt`: a request that is still "in progress" in a file last written before this VS Code window
 * started belongs to a window that was closed mid-request, so it does not count.
 */
export class CopilotChatWatcher {
  private readonly cursors = new Map<string, FileCursor>();

  constructor(
    readonly sessionsDir: string,
    private readonly windowStartedAt = Date.now(),
    private readonly options: { maxAgeMs?: number; maxFiles?: number; maxBytes?: number } = {},
  ) {}

  /** Workspace chat-session folder from the extension's workspace storage folder (`…/workspaceStorage/<hash>/<ext id>`). */
  static dirFromStorage(storagePath: string | undefined): string | undefined {
    return storagePath ? path.join(path.dirname(storagePath), 'chatSessions') : undefined;
  }

  async read(now = Date.now()): Promise<CopilotChatSignal> {
    let names: string[];
    try {
      names = (await fsp.readdir(this.sessionsDir)).filter((n) => n.endsWith('.jsonl'));
    } catch {
      return { state: 'unknown', detail: 'Copilot 채팅 기록 폴더가 없습니다.' };
    }
    const maxAge = this.options.maxAgeMs ?? 12 * 3600_000;
    const files = names
      .map((n) => {
        const file = path.join(this.sessionsDir, n);
        try {
          const st = fs.statSync(file);
          return { file, mtimeMs: st.mtimeMs, size: st.size };
        } catch {
          return undefined;
        }
      })
      .filter((f): f is { file: string; mtimeMs: number; size: number } => !!f && now - f.mtimeMs < maxAge)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, this.options.maxFiles ?? 6);
    if (!files.length) {
      return { state: 'idle', detail: '최근 Copilot 대화가 없습니다.' };
    }
    let newestIdle: CopilotChatSignal | undefined;
    let unknown: CopilotChatSignal | undefined;
    for (const f of files) {
      const signal = await this.readFile(f.file, f.size, f.mtimeMs);
      if ((signal.state === 'working' || signal.state === 'needs_input') && f.mtimeMs < this.windowStartedAt - 5000) {
        continue; // left over from a window that was closed mid-request
      }
      if (signal.state === 'working' || signal.state === 'needs_input') {
        return signal;
      }
      if (signal.state === 'idle' && !newestIdle) {
        newestIdle = signal;
      }
      if (signal.state === 'unknown' && !unknown) {
        unknown = signal;
      }
    }
    return unknown && !newestIdle ? unknown : newestIdle ?? unknown ?? { state: 'idle' };
  }

  private async readFile(file: string, size: number, mtimeMs: number): Promise<CopilotChatSignal> {
    let cursor = this.cursors.get(file);
    if (!cursor || size < cursor.offset) {
      cursor = { offset: 0, mtimeMs: 0, tracker: new ChatSessionTracker(), rest: Buffer.alloc(0) };
      this.cursors.set(file, cursor);
    }
    if (size > cursor.offset) {
      const maxBytes = this.options.maxBytes ?? 64 * 1024 * 1024;
      if (size > maxBytes && cursor.offset === 0) {
        return { state: 'unknown', file, detail: '채팅 기록 파일이 너무 큽니다.' };
      }
      try {
        const handle = await fsp.open(file, 'r');
        try {
          const length = size - cursor.offset;
          const buffer = Buffer.alloc(length);
          await handle.read(buffer, 0, length, cursor.offset);
          cursor.offset = size;
          const data = Buffer.concat([cursor.rest, buffer]);
          const lastNewline = data.lastIndexOf(0x0a);
          // Keep an unfinished last line (raw bytes, so a multi-byte character is never split) for the next read.
          cursor.rest = lastNewline === -1 ? data : data.subarray(lastNewline + 1);
          if (lastNewline !== -1) {
            cursor.tracker.feed(data.subarray(0, lastNewline).toString('utf8'));
          }
          const tail = cursor.rest.toString('utf8').trim();
          if (tail) {
            // A complete JSON object without a trailing newline is common for the last line: try it.
            try {
              cursor.tracker.apply(JSON.parse(tail) as Op);
              cursor.rest = Buffer.alloc(0);
            } catch {
              /* really unfinished */
            }
          }
        } finally {
          await handle.close();
        }
      } catch {
        return { state: 'unknown', file, detail: '채팅 기록을 읽지 못했습니다.' };
      }
    }
    cursor.mtimeMs = mtimeMs;
    if (this.cursors.size > 20) {
      const oldest = [...this.cursors.entries()].sort((a, b) => a[1].mtimeMs - b[1].mtimeMs)[0];
      this.cursors.delete(oldest[0]);
    }
    return signalFromTracker(cursor.tracker, file);
  }
}

/** Korean wording for the dashboard. */
export function describeCopilotSignal(signal: CopilotChatSignal | undefined): string | undefined {
  switch (signal?.state) {
    case 'working':
      return 'Copilot 일하는 중 (채팅 기록으로 확인)';
    case 'needs_input':
      return 'Copilot이 사용자 확인(승인)을 기다리는 중';
    case 'idle':
      return 'Copilot 쉬는 중 (채팅 기록으로 확인)';
    default:
      return undefined;
  }
}
