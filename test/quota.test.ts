import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { Dispatcher, MAX_QUOTA_WAITS } from '../src/mcp/dispatcher';
import { countedAttempts, StateStore } from '../src/shared/stateStore';
import { classifyRun, describeStreamEvent, describeToolUse, detectQuota, parseResetTime, parseWorkerOutput, rateLimitFromEvent, type ProcessResult } from '../src/mcp/cliRunner';
import type { Task, WorkerConfig } from '../src/shared/types';
import { FAKE_WORKER, cliWorker, noSleep, queueWorker, rmDir, tmpDir, writeConfig } from './helpers';
import { AGY_MODELS_FILE_ENV, effortLevels, knownModels, modelArgsFor, modelChoices } from '../src/shared/workerModels';

function chain(task: Task): string {
  return task.attempts.map((a) => `${a.workerId}:${a.kind}:${a.outcome}${a.failure ? `:${a.failure}` : ''}${a.uncounted ? ':uncounted' : ''}`).join(' > ');
}

async function waitUntil<T>(fn: () => Promise<T | undefined>, timeoutMs = 20_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 100));
  }
}

// ----- parsing ------------------------------------------------------------------------------

test('한도 문구: epoch 형식', () => {
  const now = new Date('2026-12-16T00:00:00Z');
  const reset = Math.floor(now.getTime() / 1000) + 7200;
  const q = detectQuota(`Claude AI usage limit reached|${reset}`, now)!;
  assert.ok(q.parsed);
  assert.equal(q.resetAt, new Date(reset * 1000 + 60_000).toISOString()); // +1 minute margin
});

test('한도 문구: "resets 3pm (Asia/Seoul)" → 서울 15시', () => {
  const now = new Date('2026-12-16T01:00:00Z'); // 10:00 in Seoul
  const d = parseResetTime("You've hit your limit · resets 3pm (Asia/Seoul)", now)!;
  assert.equal(d.toISOString(), '2026-12-16T06:00:00.000Z');
  const later = new Date('2026-12-16T07:00:00Z'); // 16:00 in Seoul → next day
  assert.equal(parseResetTime('limit reached · resets 3pm (Asia/Seoul)', later)!.toISOString(), '2026-12-17T06:00:00.000Z');
});

test('한도 문구: 상대 시간 / 날짜 / 해석 실패', () => {
  const now = new Date('2026-12-16T00:00:00Z');
  assert.equal(parseResetTime('5-hour limit reached, resets in 2h 15m', now)!.getTime() - now.getTime(), (2 * 60 + 15) * 60_000);
  assert.equal(parseResetTime('429 RESOURCE_EXHAUSTED: Please retry in 34s', now)!.getTime() - now.getTime(), 34_000);
  assert.equal(parseResetTime('limit reached · resets Dec 17, 9am (UTC)', now)!.toISOString(), '2026-12-17T09:00:00.000Z');
  const q = detectQuota('usage limit reached', now)!;
  assert.equal(q.parsed, false);
  assert.equal(Date.parse(q.resetAt) - now.getTime(), 60 * 60_000);
  assert.equal(detectQuota('All good, finished the task', now), undefined);
});

test('한도 문구: 줄 번호·크기 같은 숫자 429는 한도가 아님, HTTP 상태 코드만 한도', () => {
  const now = new Date('2026-12-16T00:00:00Z');
  assert.equal(detectQuota('TypeError: x is undefined\n    at foo (src/app.js:429:12)', now), undefined);
  assert.equal(detectQuota('Error in src/app.ts:429:3 - cannot find name', now), undefined);
  assert.equal(detectQuota('wrote 429 lines', now), undefined);
  assert.ok(detectQuota('API Error: 429 {"type":"error"}', now));
  assert.ok(detectQuota('HTTP 429', now));
  assert.ok(detectQuota('status: 429', now));
  assert.ok(detectQuota('429 Too Many Requests', now));
  assert.ok(detectQuota('429 RESOURCE_EXHAUSTED: Please retry in 34s', now));
});

function proc(partial: Partial<ProcessResult> = {}): ProcessResult {
  return { exitCode: 1, signal: null, stdout: '', stderr: '', timedOut: false, aborted: false, durationMs: 100, ...partial };
}

test('환경 오류: 401/403은 상태 코드일 때만, 줄 번호 403은 일반 오류', () => {
  const kind = (stderr: string) => classifyRun(proc({ stderr }), parseWorkerOutput(''), 60_000).kind;
  assert.equal(kind('SyntaxError: Unexpected token\n    at parse (lib/x.js:403:7)'), 'CRASH');
  assert.equal(kind('failed: src/a.ts:401:2 expected ;'), 'CRASH');
  assert.equal(kind('API Error: 401 {"error":"invalid key"}'), 'ENV_ERROR');
  assert.equal(kind('HTTP 403 Forbidden'), 'ENV_ERROR');
});

test('stream-json: 마지막 result 줄을 결과로 읽고, 도구 사용을 쉬운 문장으로', () => {
  const lines = [
    JSON.stringify({ type: 'system', subtype: 'init', model: 'm' }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: '/ws/src/a.ts' } }] } }),
    JSON.stringify({ type: 'result', is_error: false, result: '{"status":"DONE","summary":"끝","changed_files":["src/a.ts"]}', session_id: 's1', total_cost_usd: 0.5 }),
  ].join('\n');
  const parsed = parseWorkerOutput(lines);
  assert.equal(parsed.output?.status, 'DONE');
  assert.equal(parsed.sessionId, 's1');
  assert.equal(describeToolUse('Edit', { file_path: path.join(path.sep, 'ws', 'src', 'a.ts') }, path.join(path.sep, 'ws')), '파일 수정 중: src/a.ts');
  assert.equal(describeToolUse('Bash', { command: 'npm test' }, '/ws'), '명령 실행 중: npm test');
  assert.match(describeStreamEvent({ type: 'system', subtype: 'init', model: 'opus' }, '/ws')!, /opus/);
  const rl = rateLimitFromEvent({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1765000000, utilization: 1, rateLimitType: 'five_hour' } })!;
  assert.equal(rl.status, 'rejected');
  assert.equal(rl.resetsAt, new Date(1765000000 * 1000).toISOString());
});

// ----- dispatcher -------------------------------------------------------------------------------

function quotaOnceWorker(id: string, counter: string, extra: Partial<WorkerConfig> = {}): WorkerConfig {
  return cliWorker(id, 'quota-once', { ...extra, cliConfig: { command: process.execPath, args: [FAKE_WORKER, '--scenario', 'quota-once', '-p', '{{prompt}}'], env: { FAKE_COUNTER: counter } } });
}

test('한도 도달 → 대체 워커가 이어받음, 한도 시도는 횟수에서 제외, 워커는 휴식', async () => {
  const root = tmpDir('quota-fb');
  try {
    writeConfig(root, [cliWorker('claude', 'quota', { fallbackWorkers: ['backup'] }), cliWorker('backup', 'echo-ok')]);
    const store = new StateStore(root);
    const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, checkpoints: false });
    const created = await dispatcher.dispatchNew({ workerId: 'claude', title: '한도 테스트', instruction: '무언가' });
    const task = (await dispatcher.waitFor(created.id, 30_000, { intervalMs: 100 })) as Task;
    assert.equal(task.status, 'DONE', chain(task));
    assert.equal(chain(task), 'claude:initial:FAILED:QUOTA_EXHAUSTED:uncounted > backup:reroute:DONE');
    assert.equal(countedAttempts(task), 1);
    const state = await store.readState();
    assert.ok(state.workerPauses.claude, '한도가 찬 워커는 휴식 기록이 있어야 함');
    assert.ok(Date.parse(state.workerPauses.claude.until) > Date.now() + 3600_000);
    await dispatcher.refreshRuntime();
    assert.equal(dispatcher.isAvailable((await store.loadConfig()).workers[0]), false);
  } finally {
    rmDir(root);
  }
});

test('대체 워커가 없으면 실패가 아니라 대기(PENDING, quota) → 재개하면 완료 (최대 시도 1회여도)', async () => {
  const root = tmpDir('quota-wait');
  try {
    const counter = path.join(root, 'counter.txt');
    writeConfig(root, [quotaOnceWorker('claude', counter, { maxAttempts: 1 })]);
    const store = new StateStore(root);
    const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, checkpoints: false });
    const created = await dispatcher.dispatchNew({ workerId: 'claude', title: '한도 대기', instruction: '무언가' });
    const waiting = await waitUntil(async () => {
      const t = await store.getTask(created.id);
      return t && t.status === 'PENDING' && t.waitingFor === 'quota' ? t : undefined;
    });
    assert.ok(waiting.waitingUntil && Date.parse(waiting.waitingUntil) > Date.now() + 3600_000, '한도가 풀리는 시각까지 기다림');
    assert.equal(waiting.result, undefined);
    // Not due yet: a normal resume does nothing.
    assert.deepEqual(await dispatcher.resumeWaitingTasks(), []);
    // "지금 다시 시도" (force)
    assert.deepEqual(await dispatcher.resumeWaitingTasks({ force: true }), [created.id]);
    const done = (await dispatcher.waitFor(created.id, 30_000, { intervalMs: 100 })) as Task;
    assert.equal(done.status, 'DONE', chain(done));
    assert.equal(done.result?.summary, '한도가 풀린 뒤 완료');
    assert.equal(countedAttempts(done), 1);
  } finally {
    rmDir(root);
  }
});

test('한도에 5번 걸리면 더 기다리지 않고 실패로 멈춤', async () => {
  const root = tmpDir('quota-cap');
  try {
    writeConfig(root, [cliWorker('claude', 'quota')]);
    const store = new StateStore(root);
    const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, checkpoints: false });
    const created = await dispatcher.dispatchNew({ workerId: 'claude', title: '한도 상한', instruction: '무언가' });
    for (let i = 1; i < MAX_QUOTA_WAITS; i++) {
      await waitUntil(async () => {
        const t = await store.getTask(created.id);
        return t && t.waitingFor === 'quota' && t.attempts.length === i ? t : undefined;
      });
      assert.deepEqual(await dispatcher.resumeWaitingTasks({ force: true }), [created.id]);
    }
    const failed = (await dispatcher.waitFor(created.id, 30_000, { intervalMs: 100 })) as Task;
    assert.equal(failed.status, 'FAILED', chain(failed));
    assert.equal(failed.attempts.length, MAX_QUOTA_WAITS);
    assert.equal(failed.result?.failure, 'QUOTA_EXHAUSTED');
    assert.match(failed.result?.failureReason ?? '', /5번/);
  } finally {
    rmDir(root);
  }
});

test('stream-json 워커: 실시간 활동과 사용량 기록', async () => {
  const root = tmpDir('stream');
  try {
    writeConfig(root, [cliWorker('claude', 'stream-ok')]);
    const store = new StateStore(root);
    const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, checkpoints: false });
    const created = await dispatcher.dispatchNew({ workerId: 'claude', title: '스트림', instruction: '무언가' });
    const task = (await dispatcher.waitFor(created.id, 30_000, { intervalMs: 100 })) as Task;
    assert.equal(task.status, 'DONE', chain(task));
    assert.equal(task.result?.summary, '스트림 작업 완료');
    assert.equal(task.result?.sessionId, 'claude-session-s');
    const withActivity = await waitUntil(async () => {
      const t = await store.getTask(created.id);
      return t?.activity?.length ? t : undefined;
    });
    const texts = withActivity.activity!.map((a) => a.text);
    assert.ok(texts.some((t) => t.startsWith('파일 수정 중') && t.includes('a.ts')), texts.join(' | '));
    assert.ok(texts.includes('명령 실행 중: npm test'), texts.join(' | '));
    const usage = (await store.readState()).workerUsage.claude;
    assert.equal(usage?.utilization, 0.42);
    assert.equal(usage?.status, 'allowed_warning');
  } finally {
    rmDir(root);
  }
});

test('stream-json 한도 거절(rate_limit_event rejected) → 한도 처리', async () => {
  const root = tmpDir('stream-quota');
  try {
    writeConfig(root, [cliWorker('claude', 'stream-quota')]);
    const store = new StateStore(root);
    const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, checkpoints: false });
    const created = await dispatcher.dispatchNew({ workerId: 'claude', title: '스트림 한도', instruction: '무언가' });
    const waiting = await waitUntil(async () => {
      const t = await store.getTask(created.id);
      return t && t.waitingFor === 'quota' ? t : undefined;
    });
    assert.equal(waiting.status, 'PENDING');
    assert.equal(waiting.attempts[0].failure, 'QUOTA_EXHAUSTED');
  } finally {
    rmDir(root);
  }
});

test('모델·추론 강도 인자가 워커 명령에 들어감', async () => {
  const root = tmpDir('model-args');
  try {
    const argsOut = path.join(root, 'args.jsonl');
    const worker = cliWorker('claude', 'echo-ok', {
      model: 'sonnet',
      effort: 'none',
      cliConfig: {
        command: process.execPath,
        args: [FAKE_WORKER, '--scenario', 'echo-ok', '-p', '{{prompt}}'],
        modelArgs: ['--model', '{{model}}'],
        effortArgs: ['--effort', '{{effort}}'],
        env: { FAKE_ARGS_OUT: argsOut },
      },
    });
    writeConfig(root, [worker]);
    const store = new StateStore(root);
    const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, checkpoints: false });
    const created = await dispatcher.dispatchNew({ workerId: 'claude', title: '인자', instruction: '무언가' });
    await dispatcher.waitFor(created.id, 30_000, { intervalMs: 100 });
    const argv = JSON.parse(fs.readFileSync(argsOut, 'utf8').trim().split('\n')[0]) as string[];
    assert.equal(argv[argv.indexOf('--model') + 1], 'sonnet');
    // The worker's command is not "claude", so none stays none; the claude mapping is covered by effortFor.
    assert.equal(argv[argv.indexOf('--effort') + 1], 'none');
    const second = await dispatcher.dispatchNew({ workerId: 'claude', title: '인자2', instruction: '무언가', effort: 'high' });
    await dispatcher.waitFor(second.id, 30_000, { intervalMs: 100 });
    const argv2 = JSON.parse(fs.readFileSync(argsOut, 'utf8').trim().split('\n')[1]) as string[];
    assert.equal(argv2[argv2.indexOf('--effort') + 1], 'none', '사용자가 고정한 강도가 팀장 지시보다 우선');
    assert.equal((await store.getTask(second.id))?.effort, 'none', '작업 기록에도 실제로 쓴 값');
  } finally {
    rmDir(root);
  }
});

test('전부 멈춤: 실행 중 CLI 작업이 대기(paused)로 돌아가고, 다시 시작하면 이어서 실행', async () => {
  const root = tmpDir('pause');
  try {
    writeConfig(root, [cliWorker('slow', 'slow', { cliConfig: { command: process.execPath, args: [FAKE_WORKER, '--scenario', 'slow', '-p', '{{prompt}}'], timeoutMs: 120_000 } })]);
    const store = new StateStore(root);
    const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, checkpoints: false });
    const created = await dispatcher.dispatchNew({ workerId: 'slow', title: '오래 걸림', instruction: '무언가' });
    await waitUntil(async () => ((await store.getTask(created.id))?.status === 'IN_PROGRESS' ? true : undefined));
    await store.setPaused(true, '테스트');
    const paused = await waitUntil(async () => {
      const t = await store.getTask(created.id);
      return t && t.status === 'PENDING' && t.waitingFor === 'paused' ? t : undefined;
    }, 15_000);
    assert.equal(paused.attempts[0].uncounted, true);
    // While paused nothing new starts.
    const second = await dispatcher.dispatchNew({ workerId: 'slow', title: '멈춤 중 지시', instruction: '무언가' });
    assert.equal((await store.getTask(second.id))?.waitingFor, 'paused');
    assert.deepEqual(await dispatcher.resumeWaitingTasks(), []);
    await store.setPaused(false);
    const resumed = await dispatcher.resumeWaitingTasks();
    assert.deepEqual(resumed.sort(), [created.id, second.id].sort());
    await waitUntil(async () => ((await store.getTask(created.id))?.status === 'IN_PROGRESS' ? true : undefined));
    await dispatcher.cancelAll(5000);
  } finally {
    rmDir(root);
  }
});

test('모델·추론 강도: 사용자가 고정하면 그 값, 자동이면 팀장이 목록 안에서 고름', async () => {
  const root = tmpDir('auto-pick');
  const prevEnv = process.env[AGY_MODELS_FILE_ENV];
  try {
    const cacheFile = path.join(root, 'agy-models.json');
    fs.writeFileSync(cacheFile, JSON.stringify({ savedAt: new Date().toISOString(), models: ['gemini-4-neon-low', 'gemini-4-neon-high'], labels: {} }));
    process.env[AGY_MODELS_FILE_ENV] = cacheFile;
    const auto = cliWorker('claude', 'echo-ok', { cliConfig: { command: 'claude', args: ['-p', '{{prompt}}'] } });
    const fixed = cliWorker('claude-fixed', 'echo-ok', { model: 'sonnet', effort: 'medium', cliConfig: { command: 'claude', args: ['-p', '{{prompt}}'] } });
    const agy = cliWorker('agy', 'echo-ok', { cliConfig: { command: 'agy', args: ['-p', '{{prompt}}'] } });
    const chat = queueWorker('antigravity-chat', { queueConfig: { chatAdapter: 'antigravity', notifyOnDispatch: false } });
    writeConfig(root, [auto, fixed, agy, chat]);
    const store = new StateStore(root);
    await store.setPaused(true, '테스트: 실행하지 않고 기록만 확인');
    const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, checkpoints: false });
    const go = (workerId: string, model?: string, effort?: 'low' | 'high') => dispatcher.dispatchNew({ workerId, title: 't', instruction: 'x', model, effort });

    const picked = await go('claude', 'OPUS', 'high');
    assert.equal(picked.model, 'opus', '목록의 표기로 맞춤');
    assert.equal(picked.modelFor, 'claude');
    assert.equal(picked.effort, 'high');
    await assert.rejects(go('claude', 'gpt-5'), /haiku, sonnet, opus/, '목록에 없는 모델은 거절하고 고를 수 있는 목록을 알려 줌');
    const none = await go('claude');
    assert.equal(none.model, undefined, '고르지 않으면 프로그램 기본 모델');

    const kept = await go('claude-fixed', 'opus', 'low');
    assert.equal(kept.model, 'sonnet', '사용자가 고정한 모델이 우선');
    assert.equal(kept.effort, 'medium', '사용자가 고정한 강도가 우선');

    assert.equal((await go('agy', 'gemini-4-neon-high')).model, 'gemini-4-neon-high', 'Antigravity CLI는 저장된 목록에서');
    await assert.rejects(go('agy', 'gemini-9'), /gemini-4-neon-low, gemini-4-neon-high/);

    const toChat = await go('antigravity-chat', 'opus', 'low');
    assert.equal(toChat.model, undefined, '채팅창 워커는 모델을 바꿀 수 없음');

    assert.deepEqual(effortLevels(auto), ['low', 'medium', 'high', 'xhigh', 'max']);
    assert.deepEqual(modelChoices(fixed), [], '고정된 워커는 팀장이 고를 목록이 없음');
    assert.deepEqual(knownModels(fixed), ['haiku', 'sonnet', 'opus'], '화면에는 전체 목록');
    assert.deepEqual(modelArgsFor(auto), ['--model', '{{model}}'], '옛 설정에 modelArgs가 없어도 알려진 인자 사용');
    assert.deepEqual(effortLevels(cliWorker('g', 'echo-ok', { cliConfig: { command: 'gemini', args: [] } })), [], 'Gemini CLI는 강도 없음');
  } finally {
    if (prevEnv === undefined) delete process.env[AGY_MODELS_FILE_ENV];
    else process.env[AGY_MODELS_FILE_ENV] = prevEnv;
    rmDir(root);
  }
});

test('팀장이 고른 모델이 실제 명령에 들어가고, 다른 워커로 넘어가면 따라가지 않음', async () => {
  const root = tmpDir('auto-pick-run');
  try {
    const argsOut = path.join(root, 'args.jsonl');
    const worker = cliWorker('w', 'echo-ok', {
      cliConfig: { command: process.execPath, args: [FAKE_WORKER, '--scenario', 'echo-ok', '-p', '{{prompt}}'], modelArgs: ['--model', '{{model}}'], env: { FAKE_ARGS_OUT: argsOut } },
    });
    writeConfig(root, [worker]);
    const store = new StateStore(root);
    await store.setPaused(true, '테스트');
    const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, checkpoints: false });
    const created = await dispatcher.dispatchNew({ workerId: 'w', title: 't', instruction: 'x' });
    // Same as a pick from the list (the fake worker's command is not a known CLI, so it has no list of its own).
    await store.mutateTask(created.id, (t) => { t.model = 'picked-model'; t.modelFor = 'w'; });
    const other = await dispatcher.dispatchNew({ workerId: 'w', title: 't2', instruction: 'x' });
    await store.mutateTask(other.id, (t) => { t.model = 'foreign-model'; t.modelFor = 'someone-else'; });
    await store.setPaused(false);
    await dispatcher.resumeWaitingTasks();
    await dispatcher.waitFor(created.id, 30_000, { intervalMs: 100 });
    await dispatcher.waitFor(other.id, 30_000, { intervalMs: 100 });
    const runs = fs.readFileSync(argsOut, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    assert.ok(runs.some((argv) => argv[argv.indexOf('--model') + 1] === 'picked-model'), '고른 모델 전달');
    assert.ok(runs.every((argv) => !argv.includes('foreign-model')), '다른 워커용 모델은 쓰지 않음');
  } finally {
    rmDir(root);
  }
});
