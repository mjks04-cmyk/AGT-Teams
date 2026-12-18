import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'path';
import { capacityOf, compareCapacity, Dispatcher } from '../src/mcp/dispatcher';
import { StateStore } from '../src/shared/stateStore';
import { mergePaths, validateGrantPaths } from '../src/shared/paths';
import { agyPauseUntil, applyAgyUsage, fetchAgyUsage, parseAgyUsage, toWorkerUsage, usageGroupForModel } from '../src/shared/agyUsage';
import { buildWorkerPrompt, buildChatBrief } from '../src/shared/templates';
import type { Task, TeamState, WorkerConfig } from '../src/shared/types';
import { cliWorker, noSleep, queueWorker, rmDir, tmpDir, writeConfig } from './helpers';
import * as fs from 'fs';

// ---------------------------------------------------------------------------
// CR-001: one-time grants
// ---------------------------------------------------------------------------

test('validateGrantPaths: 정상 경로는 정규화, 중복 제거', () => {
  const r = validateGrantPaths(['./src/webview/**', 'src\\webview\\**', 'docs/guide.md']);
  assert.deepEqual(r, { ok: true, paths: ['src/webview/**', 'docs/guide.md'] });
});

test('validateGrantPaths: 워크스페이스 전체·밖·보호 경로는 거절', () => {
  const root = path.resolve('/tmp/ws');
  for (const bad of ['**', '*', '**/*', '.', '', '../x/**', 'src/../../x', '/etc/passwd', '.agent-team/workers.config.json', '.agent-team/**', '.git/config', 'AGENTS.md', 'claude.md', '.github/copilot-instructions.md', '.github/**', '.vscode/settings.json', 'node_modules/x']) {
    const r = validateGrantPaths([bad], root);
    assert.equal(r.ok, false, `'${bad}' should be rejected`);
  }
  assert.equal(validateGrantPaths(Array.from({ length: 11 }, (_, i) => `src/a${i}`)).ok, false);
  // An absolute path inside the workspace is fine.
  assert.deepEqual(validateGrantPaths([path.join(root, 'src', 'ui')], root), { ok: true, paths: ['src/ui'] });
});

test('mergePaths: 중복 없이 합침', () => {
  assert.deepEqual(mergePaths(['src/core/**'], ['src/core/**', 'docs/**']), ['src/core/**', 'docs/**']);
});

async function setup(workers: WorkerConfig[], extra: Record<string, unknown> = {}) {
  const root = tmpDir('grant');
  writeConfig(root, workers);
  if (Object.keys(extra).length) {
    const file = path.join(root, '.agent-team', 'workers.config.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...extra }, null, 2));
  }
  const store = new StateStore(root);
  const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, checkpoints: false });
  return { root, store, dispatcher };
}

test('dispatch: extra_allowed_paths는 이번 작업에만 합쳐지고 설정은 그대로, 후속 작업이 이어받음', async () => {
  const { root, store, dispatcher } = await setup([queueWorker('q', { allowedPaths: ['src/core/**'] })]);
  try {
    const task = await dispatcher.dispatchNew({ workerId: 'q', title: 'UI 고치기', instruction: '버튼 고치기', extraAllowedPaths: ['src/webview/**'], extraPathsReason: 'UI 담당이 한도 부족' });
    assert.deepEqual(task.allowedPaths, ['src/core/**', 'src/webview/**']);
    assert.deepEqual(task.grantedPaths, ['src/webview/**']);
    assert.equal(task.grantReason, 'UI 담당이 한도 부족');
    const config = await store.loadConfig();
    assert.deepEqual(config.workers[0].allowedPaths, ['src/core/**']);

    const prompt = buildWorkerPrompt(task, config.workers[0]);
    assert.match(prompt, /이번 작업에만 추가로 허용한 경로: src\/webview\/\*\*/);
    assert.match(buildChatBrief(task, config.workers[0], 'r.json'), /이번 작업에만 추가로 허용한 경로/);

    await store.mutateTask(task.id, (t) => {
      t.status = 'DONE';
    });
    const fix = await dispatcher.dispatchNew({ workerId: 'q', title: 'UI 다시', instruction: '더 고치기', followupOf: task.id });
    assert.deepEqual(fix.grantedPaths, ['src/webview/**']);
    assert.deepEqual(fix.allowedPaths, ['src/core/**', 'src/webview/**']);

    const plain = await dispatcher.dispatchNew({ workerId: 'q', title: '다른 일', instruction: '그냥' });
    assert.deepEqual(plain.allowedPaths, ['src/core/**']);
    assert.equal(plain.grantedPaths, undefined);
  } finally {
    rmDir(root);
  }
});

test('dispatch: 보호 경로·이유 없음·설정으로 끔은 거절', async () => {
  const { root, dispatcher } = await setup([queueWorker('q', { allowedPaths: ['src/**'] })]);
  try {
    await assert.rejects(dispatcher.dispatchNew({ workerId: 'q', title: 'a', instruction: 'b', extraAllowedPaths: ['.agent-team/**'], extraPathsReason: 'x' }), /보호된 경로/);
    await assert.rejects(dispatcher.dispatchNew({ workerId: 'q', title: 'a', instruction: 'b', extraAllowedPaths: ['**'], extraPathsReason: 'x' }), /전체/);
    await assert.rejects(dispatcher.dispatchNew({ workerId: 'q', title: 'a', instruction: 'b', extraAllowedPaths: ['docs/**'] }), /extra_paths_reason/);
  } finally {
    rmDir(root);
  }
  const off = await setup([queueWorker('q', { allowedPaths: ['src/**'] })], { orchestratorCanGrantPaths: false });
  try {
    await assert.rejects(off.dispatcher.dispatchNew({ workerId: 'q', title: 'a', instruction: 'b', extraAllowedPaths: ['docs/**'], extraPathsReason: 'x' }), /orchestratorCanGrantPaths/);
  } finally {
    rmDir(off.root);
  }
});

test('dispatch: 제한 없는 워커(빈 목록)에 권한을 줘도 범위가 좁아지지 않음', async () => {
  const { root, dispatcher } = await setup([queueWorker('q')]);
  try {
    const task = await dispatcher.dispatchNew({ workerId: 'q', title: 'a', instruction: 'b', extraAllowedPaths: ['docs/**'], extraPathsReason: 'x' });
    assert.deepEqual(task.allowedPaths, []);
    assert.deepEqual(task.grantedPaths, ['docs/**']);
  } finally {
    rmDir(root);
  }
});

// ---------------------------------------------------------------------------
// CR-002: agy usage
// ---------------------------------------------------------------------------

const SAMPLE = JSON.stringify({
  status: 'SUCCESS',
  response: 'Gemini Models\tWeekly Limit Remaining\t85%\t2026-12-23T01:37:53Z\n',
  command: {
    name: 'usage',
    data: {
      description: 'usage',
      groups: [
        {
          name: 'Gemini Models',
          description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Orchestrator (Neon), Orchestrator (Carbon)',
          buckets: [
            { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.8577, reset_time: '2026-12-23T01:37:53Z' },
            { id: 'gemini-5h', name: '5h Limit Remaining', window: '5h', remaining_fraction: 0.9705, reset_time: '2026-12-18T04:22:20Z' },
          ],
        },
        {
          name: 'Claude and GPT models',
          description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5',
          buckets: [
            { id: '3p-weekly', window: 'weekly', remaining_fraction: 1 },
            { id: '3p-5h', window: '5h', remaining_fraction: 1 },
          ],
        },
      ],
    },
  },
});

test('parseAgyUsage: JSON 그룹·창·남은 비율', () => {
  const groups = parseAgyUsage(SAMPLE);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].name, 'Gemini Models');
  assert.ok(groups[0].models.includes('Gemini 4 Neon'));
  assert.deepEqual(groups[0].buckets.map((b) => [b.window, b.remaining]), [['weekly', 0.8577], ['5h', 0.9705]]);
});

test('parseAgyUsage: 텍스트 표 형식도 읽음, 쓰레기는 빈 목록', () => {
  const groups = parseAgyUsage('Group\tName\tRemaining\tReset\nGemini Models\tWeekly Limit Remaining\t12%\t2026-12-23T01:37:53Z\nGemini Models\t5h Limit Remaining\t50%\t2026-12-18T04:22:20Z');
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].buckets.map((b) => [b.window, b.remaining]), [['weekly', 0.12], ['5h', 0.5]]);
  assert.deepEqual(parseAgyUsage('error: x509 certificate'), []);
  assert.deepEqual(parseAgyUsage(''), []);
});

test('usageGroupForModel: 모델 이름으로 그룹 고르기, 기본은 Gemini', () => {
  const groups = parseAgyUsage(SAMPLE);
  assert.equal(usageGroupForModel(groups, 'Claude Sonnet 5.5')?.name, 'Claude and GPT models');
  assert.equal(usageGroupForModel(groups, 'claude-opus-5.5')?.name, 'Claude and GPT models');
  assert.equal(usageGroupForModel(groups, 'gemini-4-neon')?.name, 'Gemini Models');
  assert.equal(usageGroupForModel(groups, undefined)?.name, 'Gemini Models');
});

test('toWorkerUsage: 가장 빠듯한 창 기준, 거의 바닥이면 쉬는 시간 계산', () => {
  const groups = parseAgyUsage(SAMPLE);
  const u = toWorkerUsage(groups[0], '2026-12-18T00:00:00Z');
  assert.equal(u.limitType, 'weekly');
  assert.equal(Math.round((u.utilization ?? 0) * 10000), 1423);
  assert.equal(u.source, 'agy-usage');
  assert.equal(u.buckets?.length, 2);
  assert.equal(agyPauseUntil(u, Date.parse('2026-12-18T00:00:00Z')), undefined);
  const low = { ...u, utilization: 0.97 };
  assert.equal(agyPauseUntil(low, Date.parse('2026-12-18T00:00:00Z')), '2026-12-23T01:37:53.000Z');
});

test('applyAgyUsage: Antigravity 워커만 기록, 바닥이면 휴식, 회복되면 휴식 해제', () => {
  const state = { workerUsage: {}, workerPauses: {} } as unknown as TeamState;
  const workers = [
    queueWorker('chat', { queueConfig: { notifyOnDispatch: false, chatAdapter: 'antigravity' } } as Partial<WorkerConfig>),
    cliWorker('agy', 'echo-ok', { cliConfig: { command: 'agy', args: [] } } as Partial<WorkerConfig>),
    cliWorker('claude', 'echo-ok', { cliConfig: { command: 'claude', args: [] } } as Partial<WorkerConfig>),
  ];
  const now = Date.parse('2026-12-18T00:00:00Z');
  const low = parseAgyUsage(SAMPLE.replace('0.8577', '0.02'));
  const paused = applyAgyUsage(state, workers, low, now);
  assert.deepEqual(paused.sort(), ['agy', 'chat']);
  assert.ok(state.workerUsage.chat && state.workerUsage.agy);
  assert.equal(state.workerUsage.claude, undefined);
  assert.equal(state.workerPauses.chat.until, '2026-12-23T01:37:53.000Z');

  applyAgyUsage(state, workers, parseAgyUsage(SAMPLE), now);
  assert.equal(state.workerPauses.chat, undefined);
});

test('fetchAgyUsage: 일시적 TLS 오류는 재시도, 실패해도 예외 없이 오류 문구', async () => {
  let calls = 0;
  const ok = await fetchAgyUsage(async () => (++calls === 1 ? { stdout: '', stderr: 'x509: certificate signed by unknown authority', exitCode: 1 } : { stdout: SAMPLE, stderr: '', exitCode: 0 }), { sleep: noSleep });
  assert.equal(calls, 2);
  assert.equal(ok.groups.length, 2);
  const bad = await fetchAgyUsage(async () => {
    throw new Error('spawn ENOENT');
  }, { sleep: noSleep });
  assert.deepEqual(bad.groups, []);
  assert.match(bad.error ?? '', /ENOENT/);
});

// ---------------------------------------------------------------------------
// CR-003: capacity-aware routing
// ---------------------------------------------------------------------------

test('capacityOf: 휴식 > 한도 부족 > 바쁨 > 여유, 지난 사용량은 무시', () => {
  const w = queueWorker('q');
  const now = Date.parse('2026-12-18T00:00:00Z');
  const at = '2026-12-17T23:00:00Z';
  assert.equal(capacityOf(w, { paused: true, active: 0, now }).state, 'paused');
  assert.equal(capacityOf(w, { paused: false, active: 0, usage: { status: 'allowed', utilization: 0.9, at, resetsAt: '2026-12-19T00:00:00Z' }, now }).state, 'low_quota');
  assert.equal(capacityOf(w, { paused: false, active: 1, now }).state, 'busy');
  assert.equal(capacityOf(w, { paused: false, active: 0, now }).state, 'free');
  const expired = capacityOf(w, { paused: false, active: 0, usage: { status: 'allowed', utilization: 0.99, at, resetsAt: '2026-12-17T23:30:00Z' }, now });
  assert.equal(expired.state, 'free');
  assert.equal(expired.remainingPercent, undefined);
  assert.ok(compareCapacity({ state: 'free', active: 0, maxParallel: 2, remainingPercent: 80 }, { state: 'free', active: 0, maxParallel: 2, remainingPercent: 30 }) < 0);
});

test('pickFallback: 설정 순서보다 여유·남은 한도가 많은 워커를 먼저', async () => {
  const workers = [cliWorker('a', 'echo-ok', { fallbackWorkers: ['b', 'c'] }), cliWorker('b', 'echo-ok'), cliWorker('c', 'echo-ok')];
  const { root, store, dispatcher } = await setup(workers);
  try {
    await store.setWorkerUsage('b', { status: 'allowed_warning', utilization: 0.95, at: new Date().toISOString(), resetsAt: new Date(Date.now() + 3600_000).toISOString() });
    await dispatcher.refreshRuntime();
    const config = await store.loadConfig();
    const task = { workerId: 'a', originalWorkerId: 'a', attempts: [], allowedPaths: [] } as unknown as Task;
    assert.equal(dispatcher.pickFallback(config, task)?.id, 'c');
    assert.equal(dispatcher.capacity(config.workers[1]).state, 'low_quota');
    // Without usage info the configured order wins.
    await store.updateState((s) => {
      s.workerUsage = {};
    });
    await dispatcher.refreshRuntime();
    assert.equal(dispatcher.pickFallback(config, task)?.id, 'b');
  } finally {
    rmDir(root);
  }
});
