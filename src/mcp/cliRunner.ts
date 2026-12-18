import { spawn, type ChildProcess } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { StringDecoder } from 'string_decoder';
import type { Effort, FailureKind, Task, TaskTokens, WorkerConfig, WorkerOutput } from '../shared/types';
import { AGENT_DIR_NAME, errorMessage, normalizeWorkerStatus, type StateStore } from '../shared/stateStore';
import { RESULT_JSON_SCHEMA } from '../shared/templates';
import { normalizeRelPath } from '../shared/paths';
import { applyClaudePathGuard, COMMAND_TOOL_PATTERN, deniedCommands, deniedEditPaths, EDIT_TOOL_PATTERN, isClaudeCodeCommand } from '../shared/pathGuard';

const IS_WIN = process.platform === 'win32';
const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
const CMD_LINE_LIMIT = 8000;

// ---------------------------------------------------------------------------
// Command resolution (PATH + PATHEXT, npm .cmd shims, well-known install locations)
// ---------------------------------------------------------------------------

export interface ResolvedCommand {
  /** The executable or script that was found. */
  path: string;
  /** direct: spawn as-is. node-script: npm shim bypassed, run the JS with node. cmd-shell: run through cmd.exe. */
  kind: 'direct' | 'node-script' | 'cmd-shell';
  nodeExe?: string;
  script?: string;
  /** Extra environment needed to launch (e.g. ELECTRON_RUN_AS_NODE when node is the editor runtime). */
  launchEnv?: Record<string, string>;
  source: 'path' | 'absolute' | 'known-location';
}

export interface ResolveOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  homeDir?: string;
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key ? env[key] : undefined;
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return isAppAlias(file);
  }
}

/** The Store's "python" placeholder: it only opens the Microsoft Store ("Python was not found", exit 9009). */
const STORE_PYTHON_STUB = /AppInstallerPythonRedirector\.exe$/i;

/**
 * Windows app execution aliases (%LOCALAPPDATA%\Microsoft\WindowsApps\py.exe, …) are reparse points
 * that fs.stat cannot open (EACCES) although they start fine, so they used to look missing ("py" was
 * "not found"). They count as programs, except the Store's python placeholder: skipping that one lets
 * `python` keep finding a real install further down PATH.
 */
export function isAppAlias(file: string): boolean {
  if (!IS_WIN) {
    return false;
  }
  try {
    if (!fs.lstatSync(file).isSymbolicLink()) {
      return false;
    }
  } catch {
    return false;
  }
  let target = '';
  try {
    target = fs.readlinkSync(file);
  } catch {
    // Some aliases cannot be read; decide by where the alias itself lives.
  }
  if (STORE_PYTHON_STUB.test(target)) {
    return false;
  }
  return /[\\/]WindowsApps[\\/]/i.test(target || file);
}

function isExecutable(file: string): boolean {
  if (!isFile(file)) {
    return false;
  }
  if (IS_WIN) {
    return true;
  }
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function pathExts(env: NodeJS.ProcessEnv): string[] {
  return (envValue(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

function candidatesFor(base: string, env: NodeJS.ProcessEnv): string[] {
  if (!IS_WIN) {
    return [base];
  }
  const exts = pathExts(env);
  const ext = path.extname(base).toLowerCase();
  if (ext && exts.includes(ext)) {
    return [base];
  }
  return exts.map((e) => base + e);
}

function versionOf(folder: string): number[] {
  const m = folder.match(/-(\d+(?:\.\d+)*)/);
  return m ? m[1].split('.').map(Number) : [0];
}

function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) {
      return d;
    }
  }
  return 0;
}

/** Install locations of popular worker CLIs that are often missing from PATH. */
export function knownLocations(command: string, homeDir = os.homedir()): string[] {
  const name = path.basename(command).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  const exe = IS_WIN ? '.exe' : '';
  if (name === 'claude') {
    const list: string[] = [];
    for (const editorDir of ['.vscode', '.vscode-insiders', '.antigravity', '.antigravity-ide', '.cursor', '.windsurf']) {
      const extensionsDir = path.join(homeDir, editorDir, 'extensions');
      let entries: string[];
      try {
        entries = fs.readdirSync(extensionsDir);
      } catch {
        continue;
      }
      entries
        .filter((e) => /^anthropic\.claude-code-\d/i.test(e))
        .sort((a, b) => compareVersions(versionOf(b), versionOf(a)))
        .forEach((e) => list.push(path.join(extensionsDir, e, 'resources', 'native-binary', `claude${exe}`)));
    }
    list.push(path.join(homeDir, '.local', 'bin', `claude${exe}`), path.join(homeDir, '.claude', 'local', `claude${exe}`));
    return list;
  }
  if (name === 'agy') {
    return [path.join(homeDir, '.gemini', 'bin', `agy${exe}`)];
  }
  return [];
}

function searchPath(command: string, env: NodeJS.ProcessEnv): string | undefined {
  const dirs = (envValue(env, 'PATH') ?? '').split(path.delimiter).filter(Boolean);
  for (const rawDir of dirs) {
    const dir = rawDir.replace(/^"(.*)"$/, '$1');
    for (const candidate of candidatesFor(path.join(dir, command), env)) {
      if (isExecutable(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

/** Parses an npm cmd-shim ("...node.exe" "%dp0%\node_modules\pkg\cli.js" %*) to find the JS entry point. */
export function parseNpmCmdShim(file: string): { script: string; nodeExe?: string } | undefined {
  let text: string;
  try {
    if (fs.statSync(file).size > 64 * 1024) {
      return undefined;
    }
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  const m = text.match(/"%~?dp0%?\\([^"]+\.(?:js|cjs|mjs))"\s+%\*/i);
  if (!m) {
    return undefined;
  }
  const dir = path.dirname(file);
  const script = path.join(dir, m[1]);
  if (!isFile(script)) {
    return undefined;
  }
  const localNode = path.join(dir, 'node.exe');
  return { script, nodeExe: isFile(localNode) ? localNode : undefined };
}

function resolveNodeRuntime(env: NodeJS.ProcessEnv): { exe: string; launchEnv?: Record<string, string> } | undefined {
  const onPath = searchPath('node', env);
  if (onPath) {
    return { exe: onPath };
  }
  if (/^node(\.exe)?$/i.test(path.basename(process.execPath))) {
    return { exe: process.execPath };
  }
  // Inside VS Code the extension host / MCP server runs on the editor's Electron in node mode.
  return { exe: process.execPath, launchEnv: { ELECTRON_RUN_AS_NODE: '1' } };
}

function classifyResolved(found: string, source: ResolvedCommand['source'], env: NodeJS.ProcessEnv): ResolvedCommand {
  const ext = path.extname(found).toLowerCase();
  if (!IS_WIN || ext === '.exe' || ext === '.com') {
    return { path: found, kind: 'direct', source };
  }
  if (ext === '.cmd' || ext === '.bat') {
    const shim = parseNpmCmdShim(found);
    if (shim) {
      const runtime = shim.nodeExe ? { exe: shim.nodeExe } : resolveNodeRuntime(env);
      if (runtime) {
        return { path: found, kind: 'node-script', nodeExe: runtime.exe, script: shim.script, launchEnv: runtime.launchEnv, source };
      }
    }
    return { path: found, kind: 'cmd-shell', source };
  }
  return { path: found, kind: 'direct', source };
}

export function resolveCommand(command: string, options: ResolveOptions = {}): ResolvedCommand | undefined {
  const env = options.env ?? process.env;
  const cmd = command.trim().replace(/^"(.*)"$/, '$1');
  if (!cmd) {
    return undefined;
  }
  if (path.isAbsolute(cmd) || /[\\/]/.test(cmd)) {
    const base = path.resolve(options.cwd ?? process.cwd(), cmd);
    const candidates = IS_WIN ? (path.extname(base) ? [base, ...candidatesFor(base, env)] : candidatesFor(base, env)) : [base];
    const found = candidates.find(isExecutable);
    return found ? classifyResolved(found, 'absolute', env) : undefined;
  }
  const onPath = searchPath(cmd, env);
  if (onPath) {
    return classifyResolved(onPath, 'path', env);
  }
  const known = knownLocations(cmd, options.homeDir).find(isExecutable);
  return known ? classifyResolved(known, 'known-location', env) : undefined;
}

// ---------------------------------------------------------------------------
// cmd.exe escaping (only for .cmd/.bat files that are not npm shims)
// ---------------------------------------------------------------------------

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

export function escapeCmdCommand(command: string): string {
  return command.replace(CMD_META, '^$1');
}

/** qntm.org/cmd algorithm; double escaping because batch files re-parse %* / %1. */
export function escapeCmdArgument(arg: string, doubleEscape = true): string {
  let a = arg.replace(/(\\*)"/g, '$1$1\\"');
  a = a.replace(/(\\*)$/, '$1$1');
  a = `"${a}"`;
  a = a.replace(CMD_META, '^$1');
  if (doubleEscape) {
    a = a.replace(CMD_META, '^$1');
  }
  return a;
}

export interface Invocation {
  file: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
  launchEnv?: Record<string, string>;
  warnings: string[];
}

export function buildInvocation(resolved: ResolvedCommand, args: string[], env: NodeJS.ProcessEnv = process.env): Invocation {
  if (resolved.kind === 'node-script') {
    return { file: resolved.nodeExe!, args: [resolved.script!, ...args], launchEnv: resolved.launchEnv, warnings: [] };
  }
  if (resolved.kind === 'direct') {
    return { file: resolved.path, args, warnings: [] };
  }
  const warnings: string[] = [];
  const safeArgs = args.map((a) => {
    if (/[\r\n]/.test(a)) {
      if (!warnings.length) {
        warnings.push('이 워커는 .cmd/.bat 프로그램이라 줄바꿈을 전달할 수 없어 프롬프트의 줄바꿈을 공백으로 바꿨습니다. 가능하면 .exe 경로를 쓰거나 {{prompt_file}}/stdin 방식을 쓰세요.');
      }
      return a.replace(/\r?\n/g, ' ');
    }
    return a;
  });
  const line = [escapeCmdCommand(resolved.path), ...safeArgs.map((a) => escapeCmdArgument(a))].join(' ');
  if (line.length > CMD_LINE_LIMIT) {
    throw new Error('명령줄이 너무 깁니다(cmd.exe 8191자 제한). 워커 인자에서 {{prompt}} 대신 {{prompt_file}}을 쓰거나 인자를 빼서 stdin으로 전달하세요.');
  }
  return {
    file: envValue(env, 'ComSpec') || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    windowsVerbatimArguments: true,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Argument templates
// ---------------------------------------------------------------------------

export function expandTemplate(value: string, vars: Record<string, string | undefined>): string {
  return value.replace(/\{\{(\w+)\}\}/g, (match, key: string) => vars[key] ?? match);
}

export function usesPlaceholder(args: string[], name: string): boolean {
  return args.some((a) => a.includes(`{{${name}}}`));
}

// ---------------------------------------------------------------------------
// Process execution
// ---------------------------------------------------------------------------

class CaptureBuffer {
  private head: Buffer[] = [];
  private headBytes = 0;
  private tail: Buffer[] = [];
  private tailBytes = 0;
  truncated = false;

  constructor(private readonly limit: number) {}

  push(chunk: Buffer): void {
    if (this.headBytes < this.limit / 2) {
      this.head.push(chunk);
      this.headBytes += chunk.length;
      return;
    }
    this.truncated = true;
    this.tail.push(chunk);
    this.tailBytes += chunk.length;
    while (this.tailBytes > this.limit / 2 && this.tail.length > 1) {
      this.tailBytes -= this.tail.shift()!.length;
    }
  }

  toString(): string {
    const head = Buffer.concat(this.head).toString('utf8');
    if (!this.truncated) {
      return head;
    }
    return `${head}\n...(중간 출력 생략)...\n${Buffer.concat(this.tail).toString('utf8')}`;
  }
}

export interface ProcessOptions {
  file: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdin?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  windowsVerbatimArguments?: boolean;
  log?: fs.WriteStream;
  /** Called with every stdout chunk as it arrives (live progress). */
  onStdout?: (chunk: Buffer) => void;
  /** Called once with the child's process id right after it starts. */
  onSpawn?: (pid: number) => void;
}

/** After the worker program itself exits, wait this long for leftover helper programs to release its output. */
const EXIT_GRACE_MS = 3000;

export interface ProcessResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
  spawnError?: NodeJS.ErrnoException;
  pid?: number;
}

export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) {
    return;
  }
  if (IS_WIN) {
    const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    });
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  }
  setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }, 3000).unref();
}

export function runProcess(options: ProcessOptions): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const stdout = new CaptureBuffer(MAX_CAPTURE_BYTES);
    const stderr = new CaptureBuffer(MAX_CAPTURE_BYTES);
    let timedOut = false;
    let aborted = false;
    let spawnError: NodeJS.ErrnoException | undefined;
    let settled = false;
    let lastStream: 'out' | 'err' | undefined;
    let child: ChildProcess;
    let exitGrace: NodeJS.Timeout | undefined;

    const finish = (exitCode: number | null, signal: string | null) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (exitGrace) {
        clearTimeout(exitGrace);
      }
      options.signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode,
        signal,
        stdout: stdout.toString(),
        stderr: stderr.toString(),
        timedOut,
        aborted,
        durationMs: Date.now() - started,
        spawnError,
        pid: child?.pid,
      });
    };

    const onAbort = () => {
      aborted = true;
      if (child) {
        killProcessTree(child);
      }
    };

    try {
      child = spawn(options.file, options.args, {
        cwd: options.cwd,
        env: options.env,
        stdio: [options.stdin !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: options.windowsVerbatimArguments,
        detached: !IS_WIN,
      });
    } catch (error) {
      spawnError = error as NodeJS.ErrnoException;
      resolve({ exitCode: null, signal: null, stdout: '', stderr: '', timedOut: false, aborted: false, durationMs: 0, spawnError });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, options.timeoutMs);

    const write = (stream: 'out' | 'err', chunk: Buffer) => {
      if (!options.log) {
        return;
      }
      if (lastStream !== stream) {
        options.log.write(`\n----- ${stream === 'out' ? 'stdout' : 'stderr'} -----\n`);
        lastStream = stream;
      }
      options.log.write(chunk);
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout.push(chunk);
      write('out', chunk);
      if (options.onStdout) {
        try {
          options.onStdout(chunk);
        } catch {
          /* progress callbacks must never break the run */
        }
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr.push(chunk);
      write('err', chunk);
    });
    child.on('error', (error) => {
      spawnError = error as NodeJS.ErrnoException;
      if (!child.pid) {
        finish(null, null);
      }
    });
    child.on('close', (code, signal) => finish(code, signal));
    // A helper program the worker started can keep its output open after the worker exits, so 'close' never comes.
    child.on('exit', (code, signal) => {
      exitGrace = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(code, signal);
      }, EXIT_GRACE_MS);
      exitGrace.unref?.();
    });
    if (child.pid && options.onSpawn) {
      try {
        options.onSpawn(child.pid);
      } catch {
        /* callbacks must never break the run */
      }
    }

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on('error', () => undefined);
      child.stdin.end(options.stdin, 'utf8');
    }
  });
}

// ---------------------------------------------------------------------------
// Output parsing
// ---------------------------------------------------------------------------

export interface ParsedOutput {
  output?: WorkerOutput;
  responseText?: string;
  envelopeFound: boolean;
  envelopeStatus?: string;
  isError: boolean;
  errorText?: string;
  denied: string[];
  /** Files of edits Claude Code refused (edit tools in permission_denials). */
  deniedEdits?: string[];
  /** Command lines Claude Code refused to run (Bash/PowerShell in permission_denials). */
  deniedCommands?: string[];
  sessionId?: string;
  costUsd?: number;
  tokens?: TaskTokens;
  durationMs?: number;
}

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function tryParseJson(text: string): unknown {
  const t = text.trim();
  if (!t || (t[0] !== '{' && t[0] !== '[')) {
    return undefined;
  }
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function arr(value: unknown): Obj[] {
  return Array.isArray(value) ? value.filter(isObj) : [];
}

function looksLikeWorkerOutput(value: unknown): value is Obj {
  return isObj(value) && 'status' in value && ('summary' in value || 'changed_files' in value);
}

export function normalizeWorkerOutput(value: Obj): WorkerOutput | undefined {
  const status = normalizeWorkerStatus(value.status);
  if (!status) {
    return undefined;
  }
  const files = value.changed_files;
  const changed = Array.isArray(files) ? files.filter((f): f is string => typeof f === 'string') : typeof files === 'string' && files ? [files] : [];
  const notes = value.notes;
  return {
    status,
    summary: typeof value.summary === 'string' ? value.summary : value.summary === undefined ? '' : JSON.stringify(value.summary),
    changed_files: changed,
    notes: typeof notes === 'string' ? notes : notes === undefined || notes === null ? undefined : JSON.stringify(notes),
  };
}

/** Finds balanced top-level {...} blocks (string-aware). */
function scanJsonObjects(text: string): string[] {
  const results: string[] = [];
  const limit = Math.min(text.length, 500_000);
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < limit; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (c === '\\') {
        escaped = true;
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"' && depth > 0) {
      inString = true;
    } else if (c === '{') {
      if (depth === 0) {
        start = i;
      }
      depth++;
    } else if (c === '}' && depth > 0) {
      depth--;
      if (depth === 0 && start !== -1) {
        results.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return results;
}

/** Extracts the {status, summary, changed_files, notes} object from free text. */
export function extractWorkerJson(text: string): WorkerOutput | undefined {
  const direct = tryParseJson(text);
  if (looksLikeWorkerOutput(direct)) {
    const n = normalizeWorkerOutput(direct);
    if (n) {
      return n;
    }
  }
  const candidates: unknown[] = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = fence.exec(text))) {
    const v = tryParseJson(m[1]);
    if (v !== undefined) {
      candidates.push(v);
    }
  }
  for (const block of scanJsonObjects(text)) {
    const v = tryParseJson(block);
    if (v !== undefined) {
      candidates.push(v);
    }
  }
  for (let i = candidates.length - 1; i >= 0; i--) {
    const c = candidates[i];
    if (looksLikeWorkerOutput(c)) {
      const n = normalizeWorkerOutput(c);
      if (n) {
        return n;
      }
    }
  }
  return undefined;
}

function extractTokens(usage: unknown): TaskTokens | undefined {
  if (!isObj(usage)) {
    return undefined;
  }
  const input = (num(usage.input_tokens) ?? 0) + (num(usage.cache_creation_input_tokens) ?? 0) + (num(usage.cache_read_input_tokens) ?? 0);
  const output = num(usage.output_tokens);
  const details = isObj(usage.output_tokens_details) ? usage.output_tokens_details : {};
  const thinking = num(usage.thinking_tokens) ?? num(details.thinking_tokens);
  const total = num(usage.total_tokens) ?? (input || output ? input + (output ?? 0) : undefined);
  if (!input && output === undefined && total === undefined) {
    return undefined;
  }
  return { input: input || undefined, output, thinking, total };
}

/**
 * Understands the JSON envelopes of Claude Code (`result`, `session_id`, `total_cost_usd`,
 * `permission_denials`), Antigravity CLI (`response`, `structured_output`, `conversation_id`,
 * `denied_actions`, `status: ERROR`), Gemini CLI (`response`, `error`) and plain text output.
 */
export function parseWorkerOutput(stdout: string): ParsedOutput {
  const result: ParsedOutput = { envelopeFound: false, isError: false, denied: [] };
  const text = stdout.trim();
  if (!text) {
    return result;
  }
  let envelope = tryParseJson(text);
  if (envelope === undefined) {
    for (const line of text.split(/\r?\n/).reverse()) {
      const v = tryParseJson(line);
      if (isObj(v)) {
        envelope = v;
        break;
      }
    }
  }
  // stream-json (NDJSON): one event per line; the final "result" event carries the same fields as json mode.
  const lines = text.split(/\r?\n/);
  if (lines.length > 1) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const v = tryParseJson(lines[i]);
      if (isObj(v) && (v.type === 'result' || 'structured_output' in v || 'response' in v)) {
        envelope = v;
        break;
      }
    }
  }
  if (!isObj(envelope)) {
    result.responseText = text;
    result.output = extractWorkerJson(text);
    return result;
  }
  if (looksLikeWorkerOutput(envelope)) {
    const n = normalizeWorkerOutput(envelope);
    if (n) {
      result.output = n;
      result.responseText = text;
      return result;
    }
  }
  const env = envelope;
  result.envelopeFound = true;
  result.sessionId = str(env.session_id) ?? str(env.conversation_id) ?? str(env.sessionId);
  result.costUsd = num(env.total_cost_usd) ?? num(env.cost_usd);
  const seconds = num(env.duration_seconds);
  result.durationMs = num(env.duration_ms) ?? (seconds !== undefined ? Math.round(seconds * 1000) : undefined);
  result.tokens = extractTokens(env.usage);
  result.envelopeStatus = str(env.status) ?? str(env.subtype);
  const err = env.error;
  result.errorText = typeof err === 'string' ? str(err) : isObj(err) ? str(err.message) ?? JSON.stringify(err) : undefined;
  result.isError =
    env.is_error === true ||
    /^(error|failed|failure)$/i.test(result.envelopeStatus ?? '') ||
    (str(env.subtype) ?? '').startsWith('error') ||
    !!result.errorText;
  result.denied = [
    ...arr(env.denied_actions).map((a) => str(a.display_name) ?? str(a.action) ?? 'unknown'),
    ...arr(env.permission_denials).map((a) => str(a.tool_name) ?? 'unknown'),
  ];
  const deniedEdits = deniedEditPaths(env.permission_denials);
  if (deniedEdits.length) {
    result.deniedEdits = deniedEdits;
  }
  const commands = deniedCommands(env.permission_denials);
  if (commands.length) {
    result.deniedCommands = commands;
  }
  if (looksLikeWorkerOutput(env.structured_output)) {
    result.output = normalizeWorkerOutput(env.structured_output);
  }
  const response = [env.result, env.response, env.text, env.output, env.content, env.message].find((v) => typeof v === 'string') as string | undefined;
  result.responseText = response;
  if (!result.output && response) {
    result.output = extractWorkerJson(response);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Failure classification
// ---------------------------------------------------------------------------

/**
 * A bare number such as 429 also shows up in line numbers ("app.js:429:12"), sizes and ids, so an HTTP status code
 * only counts next to a word that marks it as one ("HTTP 429", "status: 403", "429 Too Many Requests", `{"code":401`).
 */
function statusCode(codes: string): string {
  return `(?:\\b(?:http(?:/[\\d.]+)?|status(?:code|_code)?|code|error|api error)\\b["'\\s:=]{0,4}(?:${codes})\\b|\\b(?:${codes})\\b\\s*[:\\-]?\\s*(?:too many|resource_exhausted|unauthori[sz]ed|forbidden|overloaded|\\())`;
}

const ENV_ERROR_PATTERN = new RegExp(
  `x509|certificate|self[- ]signed|unable to verify|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket hang up|network error|eligibility|unauthori[sz]ed|${statusCode('401|403|529')}|not logged in|log ?in required|please (log|sign) ?in|authenticat|credential|overloaded`,
  'i',
);

/** Usage/rate limit messages of Claude Code ("limit reached · resets 3pm"), Antigravity/Gemini (RESOURCE_EXHAUSTED) and HTTP 429. */
const QUOTA_PATTERN = new RegExp(
  `usage limit reached|limit reached|hit your limit|rate[ _-]?limit(ed)?|RESOURCE_EXHAUSTED|quota (exceeded|exhausted)|exceeded your (current )?quota|out of (credits|quota)|too many requests|${statusCode('429')}`,
  'i',
);

/** Drops stack-trace lines and "file.ext:line:col" positions so their numbers are never read as status codes. */
function stripCodeNoise(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*at\s+\S/.test(line))
    .map((line) => line.replace(/[\w./\\-]+\.[a-z]{1,6}:\d+(?::\d+)?/gi, ''))
    .join('\n');
}

function firstLine(text: string, max = 300): string {
  const line = text.trim().split(/\r?\n/).find((l) => l.trim()) ?? '';
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

// ---------------------------------------------------------------------------
// Usage limits
// ---------------------------------------------------------------------------

export interface RateLimitInfo {
  status: 'allowed' | 'allowed_warning' | 'rejected';
  resetsAt?: string;
  utilization?: number;
  limitType?: string;
}

export interface QuotaInfo {
  /** When the worker can be used again (ISO). */
  resetAt: string;
  /** False when no reset time could be read (a default wait is used). */
  parsed: boolean;
  text: string;
}

export const DEFAULT_QUOTA_WAIT_MS = 60 * 60_000;
const QUOTA_MARGIN_MS = 60_000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function epochToIso(value: number): string {
  return new Date(value < 1e12 ? value * 1000 : value).toISOString();
}

/** Milliseconds to add to a UTC wall-clock reading to get the wall clock in `timeZone`. */
function zoneOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - at.getTime();
}

/** Converts a wall-clock time (in `timeZone`, or the machine's zone) to a Date. */
function wallClock(year: number, month: number, day: number, hour: number, minute: number, timeZone?: string): Date {
  if (!timeZone) {
    return new Date(year, month, day, hour, minute, 0, 0);
  }
  try {
    const guess = new Date(Date.UTC(year, month, day, hour, minute));
    const offset = zoneOffsetMs(guess, timeZone);
    return new Date(guess.getTime() - offset);
  } catch {
    return new Date(year, month, day, hour, minute, 0, 0);
  }
}

function to24h(hour: number, ampm?: string): number {
  if (!ampm) {
    return hour;
  }
  const pm = ampm.toLowerCase() === 'pm';
  return (hour % 12) + (pm ? 12 : 0);
}

/** Wall-clock parts "now" in the given zone (or local). */
function nowParts(now: Date, timeZone?: string): { y: number; m: number; d: number } {
  if (!timeZone) {
    return { y: now.getFullYear(), m: now.getMonth(), d: now.getDate() };
  }
  try {
    const shifted = new Date(now.getTime() + zoneOffsetMs(now, timeZone));
    return { y: shifted.getUTCFullYear(), m: shifted.getUTCMonth(), d: shifted.getUTCDate() };
  } catch {
    return { y: now.getFullYear(), m: now.getMonth(), d: now.getDate() };
  }
}

/**
 * Reads "when does the limit reset" from messages such as
 *   "Claude AI usage limit reached|1734567890", "limit reached · resets 3pm (Asia/Seoul)",
 *   "resets 15:00", "resets Dec 17, 9am", "resets in 2h 15m", "Please retry in 34s".
 */
export function parseResetTime(text: string, now = new Date()): Date | undefined {
  const epoch = text.match(/limit reached\|(\d{10,13})\b/i);
  if (epoch) {
    return new Date(epochToIso(Number(epoch[1])));
  }
  const zoneMatch = text.match(/\(([A-Za-z_]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?|UTC)\)/);
  const timeZone = zoneMatch ? zoneMatch[1] : undefined;

  const relative = text.match(/(?:resets?|retry|try again)\s+(?:in|after)\s+(?:(\d+)\s*d(?:ays?)?\s*)?(?:(\d+)\s*h(?:ours?|rs?)?\s*)?(?:(\d+)\s*m(?:in(?:utes?)?)?\s*)?(?:(\d+)\s*s(?:ec(?:onds?)?)?)?/i);
  if (relative && (relative[1] || relative[2] || relative[3] || relative[4])) {
    const ms = ((Number(relative[1] ?? 0) * 24 + Number(relative[2] ?? 0)) * 60 + Number(relative[3] ?? 0)) * 60_000 + Number(relative[4] ?? 0) * 1000;
    return new Date(now.getTime() + ms);
  }

  const resetIdx = text.search(/resets?\b/i);
  if (resetIdx === -1) {
    return undefined;
  }
  const tail = text.slice(resetIdx, resetIdx + 80);
  const today = nowParts(now, timeZone);

  const dated = tail.match(/resets?\s+(?:at\s+|on\s+)?([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:(?:,|\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?/i);
  if (dated && MONTHS.includes(dated[1].slice(0, 3).toLowerCase())) {
    const month = MONTHS.indexOf(dated[1].slice(0, 3).toLowerCase());
    const hour = dated[3] ? to24h(Number(dated[3]), dated[5]) : 0;
    let when = wallClock(today.y, month, Number(dated[2]), hour, Number(dated[4] ?? 0), timeZone);
    if (when.getTime() < now.getTime() - 24 * 3600_000) {
      when = wallClock(today.y + 1, month, Number(dated[2]), hour, Number(dated[4] ?? 0), timeZone);
    }
    return when;
  }

  const clock = tail.match(/resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i) ?? tail.match(/resets?\s+(?:at\s+)?(\d{1,2}):(\d{2})\b/i);
  if (clock) {
    const hour = to24h(Number(clock[1]), clock[3]);
    let when = wallClock(today.y, today.m, today.d, hour, Number(clock[2] ?? 0), timeZone);
    if (when.getTime() <= now.getTime()) {
      when = new Date(when.getTime() + 24 * 3600_000);
    }
    return when;
  }
  return undefined;
}

/** Recognizes a usage-limit failure and works out when to try again. */
export function detectQuota(rawText: string, now = new Date()): QuotaInfo | undefined {
  const text = rawText ? stripCodeNoise(rawText) : '';
  if (!text || !QUOTA_PATTERN.test(text)) {
    return undefined;
  }
  const line = text.split(/\r?\n/).find((l) => QUOTA_PATTERN.test(l)) ?? text;
  return quotaFrom(parseResetTime(text, now), firstLine(line, 200), now);
}

function quotaFrom(reset: Date | undefined, text: string, now = new Date()): QuotaInfo {
  const valid = reset && reset.getTime() > now.getTime() - 60_000 && reset.getTime() < now.getTime() + 8 * 24 * 3600_000;
  if (valid) {
    return { resetAt: new Date(Math.max(reset!.getTime(), now.getTime()) + QUOTA_MARGIN_MS).toISOString(), parsed: true, text };
  }
  return { resetAt: new Date(now.getTime() + DEFAULT_QUOTA_WAIT_MS).toISOString(), parsed: false, text };
}

/** Text in which a usage-limit message may appear (never the worker's normal answer). */
function quotaHaystack(proc: ProcessResult, parsed: ParsedOutput): string {
  const parts = [parsed.errorText ?? ''];
  if (parsed.isError) {
    parts.push(parsed.responseText ?? '');
  }
  if (parsed.isError || (proc.exitCode !== 0 && proc.exitCode !== null)) {
    parts.push(proc.stderr.slice(-4000));
    if (!parsed.envelopeFound) {
      parts.push(proc.stdout.slice(-4000));
    }
  }
  return parts.filter(Boolean).join('\n');
}

export function classifyRun(
  proc: ProcessResult,
  parsed: ParsedOutput,
  timeoutMs: number,
  rateLimit?: RateLimitInfo,
  options: { pathGuard?: boolean } = {},
): { kind: 'DONE' | FailureKind; message: string; quota?: QuotaInfo; unverified?: string[] } {
  // With the path guard on, refused edits are the guard doing its job (outside the allowed paths), not missing
  // permissions: retrying with more permissions would be wrong, so only other refusals count.
  const denied = options.pathGuard ? parsed.denied.filter((name) => !EDIT_TOOL_PATTERN.test(name)) : parsed.denied;
  const blockedFiles = options.pathGuard ? parsed.deniedEdits ?? [] : [];
  if (proc.spawnError) {
    return proc.spawnError.code === 'ENOENT'
      ? { kind: 'NOT_AVAILABLE', message: `프로그램을 실행할 수 없습니다: ${proc.spawnError.message}` }
      : { kind: 'CRASH', message: proc.spawnError.message };
  }
  if (proc.aborted) {
    return { kind: 'CANCELLED', message: '요청이 취소되어 워커를 중지했습니다.' };
  }
  if (proc.timedOut) {
    return { kind: 'TIMEOUT', message: `${Math.round(timeoutMs / 60000)}분 제한` };
  }
  if (parsed.output) {
    // Only terminal commands were refused (e.g. a check like "python -m py_compile"): the work itself can still be
    // done. Files written → DONE, flagged "not verified", instead of retrying runs that can never run the command.
    const onlyCommands = denied.length > 0 && denied.every((name) => COMMAND_TOOL_PATTERN.test(name));
    const unverified = onlyCommands ? (parsed.deniedCommands?.length ? parsed.deniedCommands : [...new Set(denied)]) : undefined;
    if (parsed.output.status === 'DONE') {
      return { kind: 'DONE', message: parsed.output.summary, unverified };
    }
    if (unverified && parsed.output.changed_files.length > 0) {
      return { kind: 'DONE', message: parsed.output.summary, unverified };
    }
    // "I could not do it" caused by blocked tools is a permission problem, not a legitimate refusal.
    if (denied.length > 0) {
      return { kind: 'PERMISSION_DENIED', message: `거부된 도구: ${[...new Set(denied)].join(', ')} — ${firstLine(parsed.output.summary, 200)}` };
    }
    if (blockedFiles.length) {
      return { kind: 'WORKER_FAILED', message: `수정 허용 범위 밖 파일이라 수정이 차단됨(${blockedFiles.slice(0, 5).join(', ')}) — ${firstLine(parsed.output.summary, 200)}` };
    }
    return { kind: 'WORKER_FAILED', message: parsed.output.summary };
  }
  const errText = parsed.errorText ?? '';
  const stderrLine = firstLine(proc.stderr);
  if (rateLimit?.status === 'rejected') {
    const quota = quotaFrom(rateLimit.resetsAt ? new Date(rateLimit.resetsAt) : undefined, `사용 한도 도달${rateLimit.limitType ? ` (${rateLimit.limitType})` : ''}`);
    return { kind: 'QUOTA_EXHAUSTED', message: quota.text, quota };
  }
  const quota = detectQuota(quotaHaystack(proc, parsed));
  if (quota) {
    return { kind: 'QUOTA_EXHAUSTED', message: quota.text, quota };
  }
  if (
    ENV_ERROR_PATTERN.test(stripCodeNoise(errText)) ||
    ((parsed.isError || proc.exitCode !== 0) && ENV_ERROR_PATTERN.test(stripCodeNoise(proc.stderr.slice(-4000))))
  ) {
    return { kind: 'ENV_ERROR', message: firstLine(errText || stderrLine) };
  }
  if (denied.length > 0) {
    return { kind: 'PERMISSION_DENIED', message: `거부된 도구: ${[...new Set(denied)].join(', ')}` };
  }
  if (parsed.isError) {
    return { kind: 'CRASH', message: firstLine(errText || stderrLine || '워커가 오류를 보고했습니다.') };
  }
  if (!parsed.responseText || !parsed.responseText.trim()) {
    return proc.exitCode !== 0 && proc.exitCode !== null
      ? { kind: 'CRASH', message: `종료 코드 ${proc.exitCode}${stderrLine ? `: ${stderrLine}` : ''}` }
      : { kind: 'EMPTY_RESPONSE', message: stderrLine || '출력이 비어 있습니다.' };
  }
  if (proc.exitCode !== 0 && proc.exitCode !== null) {
    return { kind: 'CRASH', message: `종료 코드 ${proc.exitCode}${stderrLine ? `: ${stderrLine}` : ''}` };
  }
  return { kind: 'INVALID_OUTPUT', message: '결과 JSON을 찾지 못했습니다.' };
}

// ---------------------------------------------------------------------------
// Git based change verification
// ---------------------------------------------------------------------------

export type GitSnapshot = Map<string, string>;

const gitPrefixCache = new Map<string, string>();

async function hashFile(file: string): Promise<string> {
  try {
    const stat = await fsp.stat(file);
    if (!stat.isFile()) {
      return 'not-a-file';
    }
    if (stat.size > 20 * 1024 * 1024) {
      return `size:${stat.size}:${stat.mtimeMs}`;
    }
    return crypto.createHash('sha1').update(await fsp.readFile(file)).digest('hex');
  } catch {
    return 'missing';
  }
}

/** Dirty files (modified/added/deleted/untracked) with content hashes; undefined when not a git repo. */
export async function gitSnapshot(root: string): Promise<GitSnapshot | undefined> {
  const git = (args: string[]) => runProcess({ file: 'git', args, cwd: root, env: process.env, timeoutMs: 20_000 });
  // Porcelain paths are relative to the repository root; the workspace may be a subfolder of the repo.
  let prefix = gitPrefixCache.get(root);
  if (prefix === undefined) {
    const prefixRes = await git(['rev-parse', '--show-prefix']);
    if (prefixRes.spawnError || prefixRes.exitCode !== 0) {
      return undefined;
    }
    prefix = prefixRes.stdout.trim().replace(/\\/g, '/');
    gitPrefixCache.set(root, prefix);
  }
  const res = await git(['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.']);
  if (res.spawnError || res.exitCode !== 0) {
    return undefined;
  }
  const parts = res.stdout.split('\0');
  const files: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) {
      continue;
    }
    const xy = entry.slice(0, 2);
    const repoPath = entry.slice(3);
    if (!prefix || repoPath.startsWith(prefix)) {
      files.push(repoPath.slice(prefix.length));
    }
    if (xy[0] === 'R' || xy[0] === 'C') {
      i++;
    }
  }
  if (files.length > GIT_SNAPSHOT_MAX_FILES) {
    return undefined; // too many uncommitted files to compare reliably; fall back to the worker's own report
  }
  const snapshot: GitSnapshot = new Map();
  const hashContents = files.length <= GIT_HASH_MAX_FILES;
  for (const file of files) {
    const full = path.join(root, file);
    snapshot.set(normalizeRelPath(file), hashContents ? await hashFile(full) : await statSignature(full));
  }
  return snapshot;
}

const GIT_HASH_MAX_FILES = 3000;
const GIT_SNAPSHOT_MAX_FILES = 30000;

async function statSignature(file: string): Promise<string> {
  try {
    const stat = await fsp.stat(file);
    return `stat:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return 'missing';
  }
}

export function diffSnapshots(before: GitSnapshot, after: GitSnapshot): string[] {
  const changed = new Set<string>();
  for (const [file, hash] of after) {
    if (before.get(file) !== hash) {
      changed.add(file);
    }
  }
  for (const file of before.keys()) {
    if (!after.has(file)) {
      changed.add(file);
    }
  }
  return [...changed].filter((f) => !f.startsWith(`${AGENT_DIR_NAME}/`)).sort();
}

// ---------------------------------------------------------------------------
// Running one CLI worker attempt
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Live activity (stream-json events → short Korean status lines)
// ---------------------------------------------------------------------------

function shortPath(value: unknown, root: string): string {
  if (typeof value !== 'string' || !value) {
    return '';
  }
  const rel = normalizeRelPath(value, root);
  return rel.length > 60 ? `…${rel.slice(-58)}` : rel;
}

function clip(value: unknown, max = 60): string {
  if (typeof value !== 'string') {
    return '';
  }
  const t = value.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Describes one tool use in plain Korean ("파일 수정 중: src/a.ts"). */
export function describeToolUse(name: string, input: Obj, root: string): string {
  const n = name.toLowerCase();
  const file = shortPath(
    input.file_path ?? input.path ?? input.notebook_path ?? input.TargetFile ?? input.target_file ?? input.Path ?? input.AbsolutePath ?? input.FilePath,
    root,
  );
  if (/^(edit|multiedit|multi_edit|str_replace|replace|notebookedit|apply_patch|edit_file|replace_file_content)/.test(n)) {
    return `파일 수정 중${file ? `: ${file}` : ''}`;
  }
  if (/^(write|create|write_to_file|create_file)/.test(n)) {
    return `파일 작성 중${file ? `: ${file}` : ''}`;
  }
  if (/^(read|view|view_file|read_file|cat)/.test(n)) {
    return `파일 읽는 중${file ? `: ${file}` : ''}`;
  }
  if (/^(bash|shell|run_command|powershell|execute|terminal)/.test(n)) {
    return `명령 실행 중: ${clip(input.command ?? input.CommandLine ?? input.cmd) || '…'}`;
  }
  if (/^(grep|glob|search|find|list|ls|codebase|grep_search|find_by_name|list_dir)/.test(n)) {
    const what = clip(input.pattern ?? input.query ?? input.Query ?? input.Pattern ?? input.SearchPath ?? input.DirectoryPath ?? input.path, 40);
    return `찾는 중${what ? `: ${what}` : ''}`;
  }
  if (/^(webfetch|websearch|web_search|fetch|read_url)/.test(n)) {
    return '웹에서 자료 찾는 중';
  }
  if (/^(todowrite|todo)/.test(n)) {
    return '할 일 정리 중';
  }
  if (/^(task|agent)$/.test(n)) {
    return '하위 작업 맡기는 중';
  }
  return `${name} 사용 중`;
}

/** Turns one stream-json event of Claude Code / Antigravity CLI into an activity line (or undefined). */
export function describeStreamEvent(event: unknown, root: string): string | undefined {
  if (!isObj(event)) {
    return undefined;
  }
  if (event.type === 'system' && event.subtype === 'init') {
    return `작업 시작${typeof event.model === 'string' ? ` (모델: ${event.model})` : ''}`;
  }
  const message = isObj(event.message) ? event.message : undefined;
  const content = message && Array.isArray(message.content) ? message.content : Array.isArray(event.content) ? event.content : undefined;
  if (content && (event.type === 'assistant' || event.role === 'assistant' || message?.role === 'assistant')) {
    const tools = content.filter((c): c is Obj => isObj(c) && c.type === 'tool_use' && typeof c.name === 'string');
    if (tools.length) {
      const last = tools[tools.length - 1];
      return describeToolUse(String(last.name), isObj(last.input) ? last.input : {}, root);
    }
    return undefined;
  }
  // Generic shapes (e.g. {"type":"tool_call","name":"...","args":{...}})
  const toolName = str(event.tool_name) ?? str(event.toolName) ?? (typeof event.type === 'string' && /tool/i.test(event.type) ? str(event.name) : undefined);
  if (toolName && !/result|response|output/i.test(String(event.type ?? ''))) {
    const input = isObj(event.input) ? event.input : isObj(event.args) ? event.args : isObj(event.arguments) ? event.arguments : {};
    return describeToolUse(toolName, input, root);
  }
  return undefined;
}

/** Extracts Claude Code's rate_limit_event info. */
export function rateLimitFromEvent(event: unknown): RateLimitInfo | undefined {
  if (!isObj(event) || event.type !== 'rate_limit_event' || !isObj(event.rate_limit_info)) {
    return undefined;
  }
  const info = event.rate_limit_info;
  const status = info.status;
  if (status !== 'allowed' && status !== 'allowed_warning' && status !== 'rejected') {
    return undefined;
  }
  return {
    status,
    resetsAt: typeof info.resetsAt === 'number' ? epochToIso(info.resetsAt) : undefined,
    utilization: num(info.utilization),
    limitType: str(info.rateLimitType),
  };
}

export interface TodoProgress {
  done: number;
  total: number;
  current?: string;
}

/** Real progress from Claude Code's to-do list (TodoWrite tool call with { todos: [{ content, status, activeForm }] }). */
export function todoProgressFromEvent(event: unknown): TodoProgress | undefined {
  if (!isObj(event)) {
    return undefined;
  }
  const message = isObj(event.message) ? event.message : undefined;
  const content = message && Array.isArray(message.content) ? message.content : undefined;
  if (!content) {
    return undefined;
  }
  for (let i = content.length - 1; i >= 0; i--) {
    const c = content[i];
    if (isObj(c) && c.type === 'tool_use' && typeof c.name === 'string' && /^todo_?write$/i.test(c.name) && isObj(c.input) && Array.isArray(c.input.todos)) {
      const todos = c.input.todos.filter(isObj);
      if (!todos.length) {
        return undefined;
      }
      const current = todos.find((t) => t.status === 'in_progress');
      return {
        done: todos.filter((t) => t.status === 'completed').length,
        total: todos.length,
        current: current ? str(current.activeForm) ?? str(current.content) : undefined,
      };
    }
  }
  return undefined;
}

export interface CliRunParams {
  worker: WorkerConfig;
  task: Task;
  store: StateStore;
  prompt: string;
  /** Extra argument templates appended after cliConfig.args (resume / model / effort / permission args). */
  extraArgs?: string[];
  sessionId?: string;
  effort?: Effort;
  model?: string;
  signal?: AbortSignal;
  logFile: string;
  verifyWithGit?: boolean;
  resolveOptions?: ResolveOptions;
  /** Live activity lines parsed from stream-json output. */
  onActivity?: (text: string) => void;
  /** Usage-limit info reported by the worker (Claude Code rate_limit_event). */
  onRateLimit?: (info: RateLimitInfo) => void;
  /** Real progress (Claude Code to-do list). */
  onProgress?: (progress: TodoProgress) => void;
  /** Claude Code only: block edits outside these paths with its permission rules (empty/undefined = no limit). */
  pathGuard?: string[];
  /** Called with the worker program's process id right after it starts. */
  onSpawn?: (pid: number) => void;
}

export interface CliRunOutcome {
  kind: 'DONE' | FailureKind;
  message: string;
  output?: WorkerOutput;
  parsed: ParsedOutput;
  process?: ProcessResult;
  resolved?: ResolvedCommand;
  changedFiles: string[];
  reportedChangedFiles: string[];
  verifiedByGit: boolean;
  /** Plain-text answer usable as a summary when the worker ignored the JSON format. */
  textFallback?: string;
  warnings: string[];
  timeoutMs: number;
  /** Set when the worker hit its usage limit. */
  quota?: QuotaInfo;
  rateLimit?: RateLimitInfo;
  /** Check commands the worker was not allowed to run (the result is not verified by them). */
  unverifiedCommands?: string[];
  /** Set by the dispatcher when the run was stopped because the user pressed "stop all". */
  stoppedByPause?: boolean;
}

function childEnv(base: NodeJS.ProcessEnv, extra: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === 'ELECTRON_RUN_AS_NODE' || upper === 'CLAUDECODE' || upper === 'CLAUDE_CODE_ENTRYPOINT') {
      delete env[key];
    }
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

function describeArgsForLog(args: string[], prompt: string): string {
  return args.map((a) => (a === prompt ? `<프롬프트 ${prompt.length}자>` : /\s/.test(a) ? JSON.stringify(a) : a)).join(' ');
}

export async function runCliWorker(params: CliRunParams): Promise<CliRunOutcome> {
  const { worker, task, store, prompt } = params;
  const cli = worker.cliConfig;
  const timeoutMs = cli?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const empty: ParsedOutput = { envelopeFound: false, isError: false, denied: [] };
  const base = { parsed: empty, changedFiles: [], reportedChangedFiles: [], verifiedByGit: false, warnings: [] as string[], timeoutMs };
  if (!cli) {
    return { ...base, kind: 'NOT_AVAILABLE', message: `워커 '${worker.id}'에 cliConfig가 없습니다.` };
  }

  const cwd = cli.cwd ? path.resolve(store.root, cli.cwd) : store.root;
  const env = childEnv(process.env, {
    ...cli.env,
    AGENT_TEAM_WORKSPACE: store.root,
    AGENT_TEAM_TASK_ID: task.id,
    AGENT_TEAM_WORKER_ID: worker.id,
  });
  const resolved = resolveCommand(cli.command, { env, cwd, ...params.resolveOptions });
  if (!resolved) {
    return { ...base, kind: 'NOT_AVAILABLE', message: `'${cli.command}' 프로그램을 찾을 수 없습니다.` };
  }

  let template = [...cli.args, ...(params.extraArgs ?? [])];
  let guardApplied = false;
  let guardNote: string | undefined;
  if (params.pathGuard?.length && isClaudeCodeCommand(cli.command, resolved.path)) {
    const guard = applyClaudePathGuard(template, params.pathGuard);
    template = guard.args;
    guardApplied = guard.applied;
    guardNote = guard.applied
      ? guard.rules.length
        ? `경로 제한: 허용 범위 밖 파일 수정은 Claude Code 권한 기능으로 막습니다 (${guard.rules.join(' ')})`
        : `경로 제한: ${guard.note ?? '파일 수정을 모두 막습니다.'}`
      : guard.note ? `경로 제한 미적용: ${guard.note}` : undefined;
  }
  const vars: Record<string, string | undefined> = {
    prompt,
    task_id: task.id,
    workspace: store.root,
    session_id: params.sessionId,
    effort: params.effort,
    model: params.model,
    schema_json: JSON.stringify(RESULT_JSON_SCHEMA),
  };
  await fsp.mkdir(store.tmpDir, { recursive: true });
  if (usesPlaceholder(template, 'prompt_file')) {
    vars.prompt_file = path.join(store.tmpDir, `${task.id}-prompt.md`);
    await fsp.writeFile(vars.prompt_file, prompt, 'utf8');
  }
  if (usesPlaceholder(template, 'schema_file')) {
    vars.schema_file = path.join(store.tmpDir, 'result-schema.json');
    await fsp.writeFile(vars.schema_file, JSON.stringify(RESULT_JSON_SCHEMA, null, 2), 'utf8');
  }
  const args = template.map((a) => expandTemplate(a, vars));
  const promptInArgs = usesPlaceholder(template, 'prompt') || usesPlaceholder(template, 'prompt_file');

  let invocation: Invocation;
  try {
    invocation = buildInvocation(resolved, args, env);
  } catch (error) {
    return { ...base, resolved, kind: 'CRASH', message: errorMessage(error) };
  }
  if (invocation.launchEnv) {
    Object.assign(env, invocation.launchEnv);
  }

  await fsp.mkdir(path.dirname(params.logFile), { recursive: true });
  const log = fs.createWriteStream(params.logFile, { flags: 'a' });
  // A full disk or a locked log file must not crash the MCP server: the task keeps running without its log.
  log.on('error', () => undefined);
  log.write(
    [
      `===== Agent Teams 실행 기록 ${new Date().toISOString()} =====`,
      `작업: ${task.id} "${task.title}"`,
      `워커: ${worker.id} (${resolved.kind}: ${resolved.path})`,
      `명령: ${cli.command} ${describeArgsForLog(args, prompt)}`,
      `작업 폴더: ${cwd}`,
      `제한 시간: ${Math.round(timeoutMs / 1000)}초`,
      ...(guardNote ? [guardNote] : []),
      ...invocation.warnings.map((w) => `주의: ${w}`),
      '----- prompt -----',
      prompt,
      '',
    ].join('\n'),
  );

  // Parse stream-json events line by line while the worker runs.
  let pending = '';
  let lastActivity = '';
  let rateLimit: RateLimitInfo | undefined;
  const onLine = (line: string) => {
    const t = line.trim();
    if (!t.startsWith('{')) {
      return;
    }
    let event: unknown;
    try {
      event = JSON.parse(t);
    } catch {
      return;
    }
    const limit = rateLimitFromEvent(event);
    if (limit) {
      rateLimit = limit;
      params.onRateLimit?.(limit);
      return;
    }
    const todo = todoProgressFromEvent(event);
    if (todo) {
      params.onProgress?.(todo);
    }
    const text = describeStreamEvent(event, store.root);
    if (text && text !== lastActivity) {
      lastActivity = text;
      params.onActivity?.(text);
    }
  };
  // Keeps a multi-byte character (Korean) that is split across two chunks intact.
  const decoder = new StringDecoder('utf8');
  const onStdout = (chunk: Buffer) => {
    pending += decoder.write(chunk);
    if (pending.length > 2_000_000) {
      pending = pending.slice(-200_000);
    }
    let index: number;
    while ((index = pending.indexOf('\n')) !== -1) {
      onLine(pending.slice(0, index));
      pending = pending.slice(index + 1);
    }
  };

  const before = params.verifyWithGit ? await gitSnapshot(store.root) : undefined;
  const proc = await runProcess({
    file: invocation.file,
    args: invocation.args,
    cwd,
    env,
    stdin: promptInArgs ? undefined : prompt,
    timeoutMs,
    signal: params.signal,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    log,
    onStdout,
    onSpawn: params.onSpawn,
  });
  if (pending.trim()) {
    onLine(pending);
  }
  const after = before ? await gitSnapshot(store.root) : undefined;

  const parsed = parseWorkerOutput(proc.stdout);
  const classified = classifyRun(proc, parsed, timeoutMs, rateLimit, { pathGuard: guardApplied });
  const warnings = [...invocation.warnings];
  if (guardApplied && parsed.deniedEdits?.length) {
    warnings.push(`수정 허용 범위 밖 파일이라 수정을 막았습니다: ${parsed.deniedEdits.map((f) => normalizeRelPath(f, store.root)).slice(0, 8).join(', ')}`);
  }
  if (classified.unverified?.length) {
    warnings.push(`확인 명령은 권한이 없어 실행하지 못했습니다(${classified.unverified.slice(0, 3).join(' / ')}). 결과가 확인되지 않았으니 바뀐 파일을 직접 확인하세요.`);
  }
  const reported = (parsed.output?.changed_files ?? []).map((f) => normalizeRelPath(f, store.root)).filter(Boolean);
  const verifiedByGit = !!(before && after);
  const changedFiles = before && after ? diffSnapshots(before, after) : reported;
  const textFallback =
    classified.kind === 'INVALID_OUTPUT' && proc.exitCode === 0 && parsed.responseText?.trim() ? parsed.responseText.trim().slice(0, 4000) : undefined;

  log.write(`\n----- 결과 -----\n종료 코드: ${proc.exitCode} / 소요: ${Math.round(proc.durationMs / 1000)}초 / 판정: ${classified.kind} ${classified.message}\n`);
  await new Promise<void>((resolve) => log.end(resolve));

  return {
    kind: classified.kind,
    message: classified.message,
    output: parsed.output,
    parsed,
    process: proc,
    resolved,
    changedFiles,
    reportedChangedFiles: reported,
    verifiedByGit,
    textFallback,
    warnings,
    timeoutMs,
    quota: classified.quota,
    rateLimit,
    unverifiedCommands: classified.unverified,
  };
}
