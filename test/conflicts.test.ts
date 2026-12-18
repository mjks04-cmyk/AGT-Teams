import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { Dispatcher } from '../src/mcp/dispatcher';
import { StateStore, lateAttempt, tasksOverlap } from '../src/shared/stateStore';
import type { Task } from '../src/shared/types';
import { cliWorker, noSleep, queueWorker, rmDir, tmpDir, writeConfig } from './helpers';

const runner = () => ({ pid: process.pid, host: 'mcp' as const, startedAt: new Date().toISOString() });

test('작업 범위 겹침 판단: 빈 범위는 전부와 겹침, 다른 폴더는 안 겹침', () => {
  assert.equal(tasksOverlap({ allowedPaths: [] }, { allowedPaths: ['src/a/**'] }), true);
  assert.equal(tasksOverlap({ allowedPaths: ['src/a/**'] }, { allowedPaths: ['src/b/**'] }), false);
  assert.equal(tasksOverlap({ allowedPaths: ['src/**'] }, { allowedPaths: ['src/b/**'] }), true);
});

test('claimNextPending: 같은 범위를 고치는 작업이 실행 중이면 다음 작업을 넘기지 않음', async () => {
  const root = tmpDir('slot');
  try {
    const store = new StateStore(root);
    const a = queueWorker('a', { allowedPaths: ['src/x/**'] });
    const b = queueWorker('b', { allowedPaths: ['src/x/**'] });
    const c = queueWorker('c', { allowedPaths: ['src/y/**'] });
    const t1 = await store.createTask({ title: '1', instruction: '1', worker: a });
    const t2 = await store.createTask({ title: '2', instruction: '2', worker: b });
    const t3 = await store.createTask({ title: '3', instruction: '3', worker: c });
    assert.equal((await store.claimNextPending('a', runner()))?.id, t1.id);
    assert.equal(await store.claimNextPending('b', runner()), undefined, '겹치는 작업은 대기');
    assert.equal((await store.claimNextPending('c', runner()))?.id, t3.id, '안 겹치는 작업은 동시에');
    await store.completeTask(t1.id, 'DONE', { summary: 'ok', changedFiles: [], source: 'mcp' });
    assert.equal((await store.claimNextPending('b', runner()))?.id, t2.id, '앞 작업이 끝나면 차례');
  } finally {
    rmDir(root);
  }
});

test('claimRunSlot: 겹치면 막고 이유(blockers)를 알려줌', async () => {
  const root = tmpDir('slot2');
  try {
    const store = new StateStore(root);
    const w = queueWorker('w');
    const t1 = await store.createTask({ title: '1', instruction: '1', worker: w });
    const t2 = await store.createTask({ title: '2', instruction: '2', worker: w });
    const first = await store.claimRunSlot(t1.id);
    assert.equal(first.ok, true);
    const second = await store.claimRunSlot(t2.id);
    assert.equal(second.ok, false);
    assert.deepEqual(second.ok ? [] : second.blockers.map((b) => b.id), [t1.id]);
    const gone = await store.claimRunSlot('T-없음');
    assert.equal(!gone.ok && gone.gone, true);
  } finally {
    rmDir(root);
  }
});

test('같은 작업을 두 번 보내면 하나만 만듦', async () => {
  const root = tmpDir('dup');
  try {
    const store = new StateStore(root);
    const w = queueWorker('w');
    const a = await store.createTaskUnlessDuplicate({ title: '같은 일', instruction: '지시', worker: w });
    const b = await store.createTaskUnlessDuplicate({ title: '같은 일', instruction: '지시', worker: w });
    const c = await store.createTaskUnlessDuplicate({ title: '같은 일', instruction: '다른 지시', worker: w });
    assert.equal(a.duplicate, false);
    assert.equal(b.duplicate, true);
    assert.equal(b.task.id, a.task.id);
    assert.equal(c.duplicate, false);
    await store.completeTask(a.task.id, 'DONE', { summary: 'ok', changedFiles: [], source: 'mcp' });
    const d = await store.createTaskUnlessDuplicate({ title: '같은 일', instruction: '지시', worker: w });
    assert.equal(d.duplicate, false, '끝난 작업은 다시 보낼 수 있음');
  } finally {
    rmDir(root);
  }
});

test('이전 시도의 늦은 결과 파일은 무시', async () => {
  const root = tmpDir('late');
  try {
    const store = new StateStore(root);
    const w = queueWorker('w');
    const task = await store.createTask({ title: '늦은', instruction: '지시', worker: w });
    await store.claimNextPending('w', runner());
    // The first attempt timed out and the task went to attempt 2.
    await store.mutateTask(task.id, (t) => {
      t.attempts[0].outcome = 'FAILED';
      t.attempts[0].endedAt = new Date().toISOString();
      t.attempts.push({ workerId: 'w', kind: 'reroute', startedAt: new Date().toISOString(), outcome: 'RUNNING' } as Task['attempts'][number]);
    });
    const current = (await store.getTask(task.id))!;
    assert.equal(lateAttempt(current, 1), 1);
    assert.equal(lateAttempt(current, '2'), undefined);
    assert.equal(lateAttempt(current, undefined), undefined);

    fs.mkdirSync(store.resultsDir, { recursive: true });
    fs.writeFileSync(path.join(store.resultsDir, `${task.id}.json`), JSON.stringify({ task_id: task.id, attempt: 1, status: 'DONE', summary: '옛날 결과' }));
    await store.ingestResultFiles();
    const after = (await store.getTask(task.id))!;
    assert.equal(after.status, 'IN_PROGRESS', '늦은 결과로 끝나면 안 됨');
    assert.ok(fs.readdirSync(path.join(store.resultsDir, 'processed')).some((f) => f.startsWith('late-')));

    fs.writeFileSync(path.join(store.resultsDir, `${task.id}.json`), JSON.stringify({ task_id: task.id, attempt: 2, status: 'DONE', summary: '새 결과' }));
    await store.ingestResultFiles();
    assert.equal((await store.getTask(task.id))!.status, 'DONE');
  } finally {
    rmDir(root);
  }
});

test('같은 범위 CLI 작업 둘: 하나씩 차례로, 다른 범위는 동시에', async () => {
  const root = tmpDir('turns');
  try {
    writeConfig(root, [cliWorker('a', 'echo-ok'), cliWorker('b', 'echo-ok', { allowedPaths: ['src/b/**'] }), cliWorker('c', 'echo-ok', { allowedPaths: ['src/c/**'] })]);
    const store = new StateStore(root);
    const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false });
    const b = await dispatcher.dispatchNew({ workerId: 'b', title: 'b', instruction: 'b' });
    const c = await dispatcher.dispatchNew({ workerId: 'c', title: 'c', instruction: 'c' });
    const a = await dispatcher.dispatchNew({ workerId: 'a', title: 'a', instruction: 'a' }); // empty range: overlaps both
    const done = await Promise.all([b, c, a].map((t) => dispatcher.waitFor(t.id, 60_000, { intervalMs: 100 }) as Promise<Task>));
    for (const t of done) {
      assert.equal(t.status, 'DONE', `${t.id} ${t.status} ${JSON.stringify(t.attempts)} ${t.result?.failureReason} ${JSON.stringify(t.activity)}`);
    }
    const [tb, tc, ta] = done;
    const start = (t: Task) => Date.parse(t.attempts[t.attempts.length - 1].startedAt);
    const end = (t: Task) => Date.parse(t.attempts[t.attempts.length - 1].endedAt ?? t.completedAt ?? '');
    assert.ok(start(ta) >= Math.max(end(tb), end(tc)) - 50, '범위가 전부인 작업은 앞 작업들이 끝난 뒤 시작');
    assert.ok(start(tc) < end(tb) + 50 || start(tb) < end(tc) + 50, '다른 범위 작업은 동시에 시작 가능');
    assert.ok(!(await store.readState()).tasks.some((t) => t.slotHeldAt), '끝나면 차례 표시가 지워짐');
  } finally {
    rmDir(root);
  }
});

test('dispatchNew: 같은 지시가 진행 중이면 같은 작업을 돌려줌', async () => {
  const root = tmpDir('dupd');
  try {
    writeConfig(root, [queueWorker('q')]);
    const store = new StateStore(root);
    const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false });
    const a = await dispatcher.dispatchNew({ workerId: 'q', title: 't', instruction: 'i' });
    const b = await dispatcher.dispatchNew({ workerId: 'q', title: 't', instruction: 'i' });
    assert.equal(b.id, a.id);
    assert.equal((await store.readState()).tasks.length, 1);
  } finally {
    rmDir(root);
  }
});
