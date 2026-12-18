import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { Dispatcher } from '../src/mcp/dispatcher';
import { StateStore } from '../src/shared/stateStore';
import type { Task, WorkerConfig } from '../src/shared/types';
import { FAKE_WORKER, cliWorker, noSleep, queueWorker, rmDir, tmpDir, writeConfig } from './helpers';

async function runScenario(workers: WorkerConfig[], first: string, options: { effort?: 'low'; followupOf?: string; root?: string } = {}) {
  const root = options.root ?? tmpDir('ladder');
  writeConfig(root, workers);
  const store = new StateStore(root);
  const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false });
  const task = await dispatcher.dispatchNew({ workerId: first, title: '테스트 작업', instruction: '무언가 하기', effort: options.effort, followupOf: options.followupOf });
  const final = (await dispatcher.waitFor(task.id, 60_000, { intervalMs: 100 })) as Task;
  return { root, store, dispatcher, task: final };
}

function chain(task: Task): string {
  return task.attempts.map((a) => `${a.workerId}:${a.kind}:${a.outcome}${a.failure ? `:${a.failure}` : ''}`).join(' > ');
}

test('ENV_ERROR → 같은 워커 재시도 → 대체 워커 성공', async () => {
  const { root, task } = await runScenario([cliWorker('agy', 'env-error', { fallbackWorkers: ['claude'] }), cliWorker('claude', 'echo-ok')], 'agy');
  try {
    assert.equal(task.status, 'DONE', chain(task));
    assert.equal(chain(task), 'agy:initial:FAILED:ENV_ERROR > agy:retry:FAILED:ENV_ERROR > claude:reroute:DONE');
    assert.equal(task.workerId, 'claude');
    assert.equal(task.originalWorkerId, 'agy');
    assert.equal(task.result?.costUsd, 0.0123);
  } finally {
    rmDir(root);
  }
});

test('일시적 네트워크 오류는 재시도 한 번으로 회복', async () => {
  const root = tmpDir('flaky');
  const counter = path.join(root, 'counter.txt');
  const worker = cliWorker('w', 'flaky-env', { cliConfig: { command: process.execPath, args: [FAKE_WORKER, '--scenario', 'flaky-env', '-p', '{{prompt}}'], env: { FAKE_COUNTER: counter } } });
  const { task } = await runScenario([worker], 'w', { root });
  try {
    assert.equal(chain(task), 'w:initial:FAILED:ENV_ERROR > w:retry:DONE');
  } finally {
    rmDir(root);
  }
});

test('PERMISSION_DENIED(조용한 실패) → 같은 세션 이어서 보정 → 성공', async () => {
  const worker = cliWorker('agy', 'denied', { cliConfig: { command: process.execPath, args: [FAKE_WORKER, '--scenario', 'denied', '-p', '{{prompt}}'], resumeArgs: ['-r', '{{session_id}}'] } });
  const { root, task } = await runScenario([worker], 'agy');
  try {
    assert.equal(chain(task), 'agy:initial:FAILED:PERMISSION_DENIED > agy:repair:DONE');
    assert.equal(task.result?.summary, '명령 없이 완료');
  } finally {
    rmDir(root);
  }
});

test('JSON 없이 말로만 답하면: 세션 보정 → 성공', async () => {
  const worker = cliWorker('c', 'text-then-json', { cliConfig: { command: process.execPath, args: [FAKE_WORKER, '--scenario', 'text-then-json', '-p', '{{prompt}}'], resumeArgs: ['-r', '{{session_id}}'] } });
  const { root, task } = await runScenario([worker], 'c');
  try {
    assert.equal(chain(task), 'c:initial:FAILED:INVALID_OUTPUT > c:repair:DONE');
  } finally {
    rmDir(root);
  }
});

test('세션 이어가기가 안 되는 워커가 말로만 답하면 답변 원문을 요약으로 완료 처리', async () => {
  const { root, task } = await runScenario([cliWorker('c', 'text-only')], 'c');
  try {
    assert.equal(task.status, 'DONE');
    assert.equal(task.result?.summary, '파일을 고쳤습니다. 끝!');
    assert.match(task.result?.notes ?? '', /JSON 형식/);
  } finally {
    rmDir(root);
  }
});

test('모두 실패하면 FAILED + 쉬운 실패 사유 + 재지시 후보(허용 경로 겹침 순)', async () => {
  const workers = [
    cliWorker('a', 'env-error', { fallbackWorkers: ['b'], allowedPaths: ['src/ui/**'] }),
    cliWorker('b', 'crash'),
    cliWorker('c', 'echo-ok', { allowedPaths: ['src/core/**'] }),
    cliWorker('d', 'echo-ok', { allowedPaths: ['src/ui/**'] }),
  ];
  const { root, dispatcher, store, task } = await runScenario(workers, 'a');
  try {
    assert.equal(task.status, 'FAILED');
    assert.equal(chain(task), 'a:initial:FAILED:ENV_ERROR > a:retry:FAILED:ENV_ERROR > b:reroute:FAILED:CRASH');
    assert.match(task.result?.failureReason ?? '', /오류로 종료/);
    const candidates = dispatcher.rerouteCandidates(await store.loadConfig(), task);
    assert.deepEqual(candidates.map((c) => c.worker_id), ['d', 'c']);
  } finally {
    rmDir(root);
  }
});

test('maxAttempts 상한을 넘지 않음', async () => {
  const workers = [cliWorker('a', 'env-error', { fallbackWorkers: ['b'], maxAttempts: 2 }), cliWorker('b', 'echo-ok')];
  const { root, task } = await runScenario(workers, 'a');
  try {
    assert.equal(task.status, 'FAILED');
    assert.equal(task.attempts.length, 2);
    assert.match(task.result?.failureReason ?? '', /최대 시도 횟수\(2회\)/);
  } finally {
    rmDir(root);
  }
});

test('TIMEOUT과 워커의 정당한 실패 보고는 자동 재라우팅하지 않음', async () => {
  const slow = cliWorker('s', 'slow', { fallbackWorkers: ['ok'], cliConfig: { command: process.execPath, args: [FAKE_WORKER, '--scenario', 'slow'], timeoutMs: 1500 } });
  const r1 = await runScenario([slow, cliWorker('ok', 'echo-ok')], 's');
  const r2 = await runScenario([cliWorker('f', 'fail-report', { fallbackWorkers: ['ok'] }), cliWorker('ok', 'echo-ok')], 'f');
  try {
    assert.equal(chain(r1.task), 's:initial:FAILED:TIMEOUT');
    assert.match(r1.task.result?.failureReason ?? '', /나눠서/);
    assert.equal(chain(r2.task), 'f:initial:FAILED:WORKER_FAILED');
    assert.equal(r2.task.result?.summary, '요구사항이 서로 모순되어 진행할 수 없음');
  } finally {
    rmDir(r1.root);
    rmDir(r2.root);
  }
});

test('프로그램이 없으면 재시도 없이 바로 대체 워커로', async () => {
  const missing = cliWorker('m', 'x', { fallbackWorkers: ['ok'], cliConfig: { command: 'no-such-cli-xyz', args: [] } });
  const { root, task } = await runScenario([missing, cliWorker('ok', 'agy-ok')], 'm');
  try {
    assert.equal(chain(task), 'm:initial:FAILED:NOT_AVAILABLE > ok:reroute:DONE');
    assert.equal(task.result?.tokens?.total, 2300);
  } finally {
    rmDir(root);
  }
});

test('effort 인자와 followup_of 세션 이어가기 전달', async () => {
  const root = tmpDir('followup');
  const argsOut = path.join(root, 'args.jsonl');
  const worker = cliWorker('c', 'echo-ok', {
    cliConfig: {
      command: process.execPath,
      args: [FAKE_WORKER, '--scenario', 'echo-ok', '-p', '{{prompt}}'],
      env: { FAKE_ARGS_OUT: argsOut },
      resumeArgs: ['-r', '{{session_id}}'],
      effortArgs: ['--effort', '{{effort}}'],
    },
  });
  try {
    const first = await runScenario([worker], 'c', { root, effort: 'low' });
    assert.equal(first.task.status, 'DONE');
    const second = await runScenario([worker], 'c', { root, followupOf: first.task.id });
    assert.equal(second.task.status, 'DONE');
    const calls = fs.readFileSync(argsOut, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    assert.ok(calls[0].includes('--effort') && calls[0].includes('low'));
    assert.ok(calls[1].includes('-r') && calls[1].includes('claude-session-1'));
    assert.match(second.task.instruction, /후속 작업/);
  } finally {
    rmDir(root);
  }
});

test('cli 실패 → 대기열(채팅) 워커로 넘김 → 채팅 응답 없음 → 다음 대체 워커 성공', async () => {
  const workers = [cliWorker('a', 'env-error', { fallbackWorkers: ['chat', 'b'] }), queueWorker('chat', { fallbackWorkers: ['b'] }), cliWorker('b', 'echo-ok')];
  const root = tmpDir('queue');
  writeConfig(root, workers);
  const store = new StateStore(root);
  const dispatcher = new Dispatcher({ store, host: 'extension', sleep: noSleep, verifyWithGit: false, isAvailable: () => true });
  try {
    const task = await dispatcher.dispatchNew({ workerId: 'a', title: 't', instruction: 'x' });
    let current = (await dispatcher.waitFor(task.id, 1, {})) as Task;
    for (let i = 0; i < 100 && !(current.status === 'PENDING' && current.workerId === 'chat'); i++) {
      await new Promise((r) => setTimeout(r, 100));
      current = (await store.getTask(task.id)) as Task;
    }
    assert.equal(current.workerId, 'chat');
    assert.equal(current.workerMode, 'queue');
    const claimed = await store.claimNextPending('chat');
    assert.equal(claimed?.attempts.at(-1)?.kind, 'reroute');
    await dispatcher.handleQueueFailure(task.id, 'CHAT_TIMEOUT', '30분 동안 결과 보고 없음');
    const final = (await dispatcher.waitFor(task.id, 30_000, { intervalMs: 100 })) as Task;
    // maxAttempts(3): a, a retry, chat → no room for b
    assert.equal(final.status, 'FAILED', chain(final));
    assert.equal(final.result?.failure, 'CHAT_TIMEOUT');
  } finally {
    rmDir(root);
  }
});

test('채팅 응답 없음 → cli 대체 워커가 이어받아 성공 (시도 이력 이어짐)', async () => {
  const workers = [queueWorker('chat', { fallbackWorkers: ['b'] }), cliWorker('b', 'echo-ok')];
  const root = tmpDir('chat-reroute');
  writeConfig(root, workers);
  const store = new StateStore(root);
  const dispatcher = new Dispatcher({ store, host: 'extension', sleep: noSleep, verifyWithGit: false });
  try {
    const task = await dispatcher.dispatchNew({ workerId: 'chat', title: 't', instruction: 'x' });
    assert.equal(task.status, 'PENDING');
    await store.claimNextPending('chat', { pid: process.pid, host: 'extension', startedAt: new Date().toISOString() });
    await dispatcher.handleQueueFailure(task.id, 'CHAT_TIMEOUT', '응답 없음');
    const final = (await dispatcher.waitFor(task.id, 30_000, { intervalMs: 100 })) as Task;
    assert.equal(chain(final), 'chat:initial:FAILED:CHAT_TIMEOUT > b:reroute:DONE');
  } finally {
    rmDir(root);
  }
});

test('대시보드에서 작업을 지우면 실행 중인 워커도 멈춤', async () => {
  const slow = cliWorker('s', 'slow', { cliConfig: { command: process.execPath, args: [FAKE_WORKER, '--scenario', 'slow'], timeoutMs: 60_000 } });
  const root = tmpDir('delete');
  writeConfig(root, [slow]);
  const store = new StateStore(root);
  const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false });
  try {
    const task = await dispatcher.dispatchNew({ workerId: 's', title: 't', instruction: 'x' });
    await new Promise((r) => setTimeout(r, 1000));
    assert.ok(dispatcher.isRunningHere(task.id));
    await store.deleteTask(task.id);
    const started = Date.now();
    while (dispatcher.isRunningHere(task.id) && Date.now() - started < 15_000) {
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(dispatcher.isRunningHere(task.id), false);
  } finally {
    rmDir(root);
  }
});

test('백그라운드 팀장(deferCli): MCP 쪽은 CLI 작업을 실행하지 않고 VS Code 확장이 이어받아 처음 시도로 실행', async () => {
  const root = tmpDir('defer');
  try {
    writeConfig(root, [cliWorker('c', 'echo-ok')]);
    const store = new StateStore(root);
    const lead = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, deferCli: true });
    const task = await lead.dispatchNew({ workerId: 'c', title: '맡긴 일', instruction: '무언가 하기' });
    assert.equal(task.status, 'PENDING');
    assert.equal(task.waitingFor, 'host');
    assert.equal(task.attempts.length, 0);
    assert.equal(lead.isRunningHere(task.id), false);
    assert.deepEqual(await lead.resumeWaitingTasks(), [], '팀장 쪽 MCP는 직접 실행하지 않음');

    const extension = new Dispatcher({ store, host: 'extension', sleep: noSleep, verifyWithGit: false });
    assert.deepEqual(await extension.resumeWaitingTasks(), [task.id]);
    const final = (await lead.waitFor(task.id, 60_000, { intervalMs: 100 })) as Task;
    assert.equal(final.status, 'DONE', chain(final));
    assert.equal(chain(final), 'c:initial:DONE');
    assert.equal(final.waitingFor, undefined);
  } finally {
    rmDir(root);
  }
});

test('백그라운드 팀장(deferCli): 한도 대기 작업의 강제 재시작도 확장에 넘김', async () => {
  const root = tmpDir('defer-force');
  try {
    writeConfig(root, [cliWorker('c', 'echo-ok')]);
    const store = new StateStore(root);
    const lead = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, deferCli: true });
    const task = await lead.dispatchNew({ workerId: 'c', title: '맡긴 일', instruction: '무언가 하기' });
    await store.markWaiting(task.id, 'quota', new Date(Date.now() + 3600_000).toISOString(), '한도');
    await store.setWorkerPause('c', new Date(Date.now() + 3600_000).toISOString(), '한도');
    assert.deepEqual(await lead.resumeWaitingTasks({ force: true, taskIds: [task.id] }), []);
    const parked = await store.getTask(task.id);
    assert.equal(parked?.waitingFor, 'host');
    assert.equal((await store.readState()).workerPauses.c, undefined);
  } finally {
    rmDir(root);
  }
});
