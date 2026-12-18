import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import type { HookCheckResult, HookConfig, Task } from '../shared/types';
import { errorMessage, type StateStore } from '../shared/stateStore';
import { DEFAULT_HOOK_TIMEOUT_MS } from '../shared/hooks';
import { buildInvocation, expandTemplate, resolveCommand, runProcess } from './cliRunner';

const OUTPUT_TAIL = 1500;

function tail(text: string, max = OUTPUT_TAIL): string | undefined {
  const t = text.trim();
  if (!t) {
    return undefined;
  }
  return t.length > max ? `…${t.slice(-max)}` : t;
}

function hookEnv(store: StateStore, task: Task): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') {
      delete env[key];
    }
  }
  // Python checks print Korean in UTF-8 instead of the Windows code page, so the output is readable.
  const has = (name: string) => Object.keys(env).some((k) => k.toUpperCase() === name);
  if (!has('PYTHONUTF8')) {
    env.PYTHONUTF8 = '1';
  }
  if (!has('PYTHONIOENCODING')) {
    env.PYTHONIOENCODING = 'utf-8';
  }
  env.AGENT_TEAM_WORKSPACE = store.root;
  env.AGENT_TEAM_TASK_ID = task.id;
  env.AGENT_TEAM_WORKER_ID = task.workerId;
  env.AGENT_TEAM_CHANGED_FILES = (task.result?.changedFiles ?? []).join('\n');
  return env;
}

/** Runs one after-task check (e.g. `npm test`). Exit code 0 = passed. */
export async function runHook(hook: HookConfig, store: StateStore, task: Task, options: { signal?: AbortSignal; logFile?: string } = {}): Promise<HookCheckResult> {
  const started = Date.now();
  const base = { hookId: hook.id, name: hook.name };
  const cwd = hook.cwd ? path.resolve(store.root, hook.cwd) : store.root;
  const env = hookEnv(store, task);
  const resolved = resolveCommand(hook.command, { env, cwd });
  if (!resolved) {
    return { ...base, ok: false, exitCode: null, durationMs: 0, error: `'${hook.command}' 프로그램을 찾을 수 없습니다.` };
  }
  const args = (hook.args ?? []).map((a) => expandTemplate(a, { task_id: task.id, workspace: store.root, worker_id: task.workerId }));
  let log: fs.WriteStream | undefined;
  try {
    const invocation = buildInvocation(resolved, args, env);
    if (invocation.launchEnv) {
      Object.assign(env, invocation.launchEnv);
    }
    if (options.logFile) {
      await fsp.mkdir(path.dirname(options.logFile), { recursive: true });
      log = fs.createWriteStream(options.logFile, { flags: 'a' });
      log.on('error', () => undefined);
      log.write(`\n===== 검증 훅 "${hook.name}" (${hook.id}) ${new Date().toISOString()} =====\n명령: ${hook.command} ${args.join(' ')}\n`);
    }
    const proc = await runProcess({
      file: invocation.file,
      args: invocation.args,
      cwd,
      env,
      timeoutMs: hook.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS,
      signal: options.signal,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      log,
    });
    const output = tail(`${proc.stdout}\n${proc.stderr}`);
    if (proc.spawnError) {
      return { ...base, ok: false, exitCode: null, durationMs: Date.now() - started, error: proc.spawnError.message, outputTail: output };
    }
    const ok = !proc.timedOut && !proc.aborted && proc.exitCode === 0;
    log?.write(`\n----- 결과: ${ok ? '통과' : '실패'} (종료 코드 ${proc.exitCode}${proc.timedOut ? ', 시간 초과' : ''}) -----\n`);
    return {
      ...base,
      ok,
      exitCode: proc.exitCode,
      durationMs: proc.durationMs,
      timedOut: proc.timedOut || undefined,
      error: proc.timedOut ? `제한 시간(${Math.round((hook.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS) / 1000)}초) 초과` : proc.aborted ? '중지됨' : undefined,
      outputTail: output,
    };
  } catch (error) {
    return { ...base, ok: false, exitCode: null, durationMs: Date.now() - started, error: errorMessage(error) };
  } finally {
    if (log) {
      await new Promise<void>((resolve) => log!.end(resolve));
    }
  }
}
