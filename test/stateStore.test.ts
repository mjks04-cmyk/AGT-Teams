import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { ConfigError, StateStore, isLockStale, longPath, parseWorkersConfig, withFileLock } from '../src/shared/stateStore';
import { cliWorker, queueWorker, rmDir, tmpDir, writeConfig } from './helpers';

// Child mode: several processes increment a counter in state.json at the same time.
if (process.env.AGENT_TEAMS_STATE_CHILD) {
  const store = new StateStore(process.env.AGENT_TEAMS_STATE_CHILD);
  const n = Number(process.env.AGENT_TEAMS_STATE_N ?? '20');
  void (async () => {
    for (let i = 0; i < n; i++) {
      await store.createTask({ title: `p${process.pid}-${i}`, instruction: 'x', worker: queueWorker('q') });
    }
    process.exit(0);
  })();
} else {
  runTests();
}

function runTests(): void {
  test('작업 생성 → 선점 → 완료, 허용 경로 위반 기록', async () => {
    const root = tmpDir('state');
    try {
      const store = new StateStore(root);
      const worker = queueWorker('ui', { allowedPaths: ['src/ui/**'] });
      const task = await store.createTask({ title: ' 제목 ', instruction: '지시', worker, contextFiles: ['.\\src\\ui\\a.tsx'] });
      assert.equal(task.status, 'PENDING');
      assert.equal(task.title, '제목');
      assert.deepEqual(task.contextFiles, ['src/ui/a.tsx']);
      assert.deepEqual(task.allowedPaths, ['src/ui/**']);

      const claimed = await store.claimNextPending('ui', { pid: process.pid, host: 'mcp', startedAt: new Date().toISOString() });
      assert.equal(claimed?.id, task.id);
      assert.equal(claimed?.status, 'IN_PROGRESS');
      assert.equal(claimed?.attempts.length, 1);
      assert.equal(await store.claimNextPending('ui'), undefined);

      const done = await store.completeTask(task.id, 'DONE', { summary: '끝', changedFiles: ['src/ui/a.tsx', 'src/core/b.ts'] });
      assert.equal(done?.status, 'DONE');
      assert.deepEqual(done?.result?.pathViolations, ['src/core/b.ts']);
      assert.equal(done?.attempts[0].outcome, 'DONE');
      assert.equal(fs.existsSync(path.join(root, '.agent-team', '.gitignore')), true);
    } finally {
      rmDir(root);
    }
  });

  test('파일 락: 겹치면 아무것도 잠그지 않음, 해제', async () => {
    const root = tmpDir('locks');
    try {
      const store = new StateStore(root);
      assert.equal((await store.acquireLocks('a', ['src/ui/**'])).ok, true);
      const conflict = await store.acquireLocks('b', ['docs/x.md', 'src/ui/button.tsx']);
      assert.equal(conflict.ok, false);
      assert.equal(conflict.conflicts[0].heldBy, 'a');
      assert.equal((await store.readState()).locks.length, 1);
      assert.equal((await store.acquireLocks('a', ['src/ui/**'])).ok, true, '같은 워커는 갱신');
      assert.equal(await store.releaseLocks('a', ['*']), 1);
      assert.equal((await store.acquireLocks('b', ['src/ui/button.tsx'])).ok, true);
    } finally {
      rmDir(root);
    }
  });

  test('설정 파일 오류는 줄/칸 위치와 함께 쉬운 말로 알려줌', () => {
    assert.throws(
      () => parseWorkersConfig('{\n  "workers": [\n    { "id": "a", }\n  ]\n', 'x.json'),
      (e: unknown) => e instanceof ConfigError && /번째 줄/.test(e.message),
    );
    assert.throws(
      () => parseWorkersConfig('{"workers":[{"id":"a","name":"A","mode":"cli"}]}', 'x.json'),
      (e: unknown) => e instanceof ConfigError && /cliConfig/.test(e.message),
    );
    assert.throws(
      () => parseWorkersConfig('{"workers":[{"id":"a","name":"A","mode":"queue"},{"id":"a","name":"B","mode":"queue"}]}', 'x.json'),
      (e: unknown) => e instanceof ConfigError && /중복/.test(e.message),
    );
    const ok = parseWorkersConfig('// 주석 허용\n{"workers":[{"id":"a","name":"A","mode":"queue",}],}', 'x.json');
    assert.equal(ok.workers[0].enabled, true);
  });

  test('워커 편집: 모르는 필드 보존, ID 변경 시 대체 워커 목록도 변경', async () => {
    const root = tmpDir('upsert');
    try {
      writeConfig(root, [cliWorker('a', 'echo-ok', { fallbackWorkers: ['b'] }), queueWorker('b')]);
      const store = new StateStore(root);
      await store.upsertWorker({ id: 'b2', name: '새 이름' }, 'b');
      const config = await store.loadConfig();
      assert.deepEqual(config.workers.map((w) => w.id), ['a', 'b2']);
      assert.equal(config.workers[1].mode, 'queue');
      assert.deepEqual(config.workers[0].fallbackWorkers, ['b2']);
      await assert.rejects(store.upsertWorker({ id: 'a', name: 'dup', mode: 'queue' }, 'b2'), /이미 사용 중/);
      await store.removeWorker('b2');
      assert.deepEqual((await store.loadConfig()).workers[0].fallbackWorkers, []);
    } finally {
      rmDir(root);
    }
  });

  test('결과 파일(.agent-team/results/<id>.json) 수집: 정상/오류', async () => {
    const root = tmpDir('results');
    try {
      const store = new StateStore(root);
      const worker = queueWorker('chat');
      const t1 = await store.createTask({ title: 'a', instruction: 'a', worker });
      const t2 = await store.createTask({ title: 'b', instruction: 'b', worker });
      await store.ensureDir();
      fs.writeFileSync(path.join(store.resultsDir, `${t1.id}.json`), '```json\n{"status":"done","summary":"채팅 완료","changed_files":["docs/a.md"]}\n```');
      const bad = path.join(store.resultsDir, `${t2.id}.json`);
      fs.writeFileSync(bad, '{"summary": "status 없음"}');
      const old = new Date(Date.now() - 60_000);
      fs.utimesSync(bad, old, old);
      const report = await store.ingestResultFiles();
      assert.deepEqual(report.ingested, [`${t1.id}.json`]);
      assert.equal(report.errors.length, 1);
      const done = await store.getTask(t1.id);
      assert.equal(done?.status, 'DONE');
      assert.equal(done?.result?.source, 'result-file');
      assert.ok(fs.existsSync(path.join(store.resultsDir, 'processed', `${t1.id}.json`)));
      assert.ok(fs.existsSync(path.join(store.resultsDir, `${t2.id}.invalid.json`)));
      assert.equal((await store.getTask(t2.id))?.status, 'PENDING');
    } finally {
      rmDir(root);
    }
  });

  test('죽은 프로세스가 실행하던 cli 작업은 실패 처리, 채팅 작업은 유지', async () => {
    const root = tmpDir('orphans');
    try {
      const store = new StateStore(root);
      const cli = await store.createTask({ title: 'cli', instruction: 'x', worker: cliWorker('c', 'echo-ok', { allowedPaths: ['src/c/**'] }) });
      const chat = await store.createTask({ title: 'chat', instruction: 'x', worker: queueWorker('q', { allowedPaths: ['docs/**'] }) });
      const dead = { pid: 999_999_9, host: 'mcp' as const, startedAt: new Date().toISOString() };
      await store.claimNextPending('c', dead);
      await store.claimNextPending('q', dead);
      const failed = await store.recoverOrphans();
      assert.deepEqual(failed, [cli.id]);
      assert.equal((await store.getTask(cli.id))?.result?.failure, 'CRASH');
      const chatTask = await store.getTask(chat.id);
      assert.equal(chatTask?.status, 'IN_PROGRESS');
      assert.equal(chatTask?.runner, undefined);
    } finally {
      rmDir(root);
    }
  });

  test('Windows 짧은 경로(FINANC~1)는 긴 경로로 바꿔서 워커에 전달', { skip: process.platform !== 'win32' }, () => {
    const dir = tmpDir('longpath');
    try {
      const short = dir.includes('~') ? dir : undefined;
      const store = new StateStore(short ?? dir);
      assert.equal(store.root.includes('~'), false);
      assert.equal(longPath('C:\\no\\such~1\\dir'), 'C:\\no\\such~1\\dir', '없는 경로는 그대로');
    } finally {
      rmDir(dir);
    }
  });

  test('손상된 state.json은 백업하고 새로 시작', async () => {
    const root = tmpDir('corrupt');
    try {
      const store = new StateStore(root);
      await store.ensureDir();
      fs.writeFileSync(store.statePath, '{ 망가진 json');
      const state = await store.readState();
      assert.equal(state.tasks.length, 0);
      assert.ok(fs.readdirSync(store.dir).some((f) => f.startsWith('state.corrupt-')));
    } finally {
      rmDir(root);
    }
  });

  test('state.json이 깨지면 바로 전 백업(state.json.bak)으로 되살림', async () => {
    const root = tmpDir('bak');
    try {
      const store = new StateStore(root);
      await store.createTask({ title: '하나', instruction: 'x', worker: queueWorker('q') });
      // second write copies the good first version into the backup
      const second = new StateStore(root);
      await second.createTask({ title: '둘', instruction: 'x', worker: queueWorker('q') });
      assert.ok(fs.existsSync(second.stateBackupPath), '백업 파일이 있어야 함');
      fs.writeFileSync(store.statePath, '');
      const restored = await new StateStore(root).readState();
      assert.ok(restored.tasks.length >= 1, '빈 파일 대신 백업 내용을 읽어야 함');
      fs.writeFileSync(store.statePath, '{ 망가진');
      const again = await new StateStore(root).readState();
      assert.ok(again.tasks.length >= 1);
      assert.ok(fs.readdirSync(store.dir).some((f) => f.startsWith('state.corrupt-')), '망가진 내용은 따로 보관');
    } finally {
      rmDir(root);
    }
  });

  test('잠금: 살아 있는 주인의 잠금은 15초가 지나도 뺏지 않고, 60초가 지나면 뺏음', () => {
    const alive = () => true;
    const dead = () => false;
    assert.equal(isLockStale(5_000, 1, dead), false);
    assert.equal(isLockStale(20_000, 1, alive), false);
    assert.equal(isLockStale(20_000, 1, dead), true);
    assert.equal(isLockStale(61_000, 1, alive), true);
  });

  test('잠금: 남의 잠금 파일은 지우지 않음', async () => {
    const root = tmpDir('lockowner');
    try {
      const lock = path.join(root, 'x.lock');
      await withFileLock(lock, async () => {
        // someone took the lock over meanwhile
        fs.writeFileSync(lock, JSON.stringify({ pid: 1, at: Date.now(), token: 'other' }));
      });
      assert.equal(fs.existsSync(lock), true, '다른 주인의 잠금은 남아 있어야 함');
      fs.rmSync(lock);
      await withFileLock(lock, async () => undefined);
      assert.equal(fs.existsSync(lock), false, '내 잠금은 풀려야 함');
    } finally {
      rmDir(root);
    }
  });

  test('오래된 기록 자동 정리: 전달된 오래된 완료 작업과 그 로그만 지움', async () => {
    const root = tmpDir('prune');
    try {
      const store = new StateStore(root);
      const old = await store.createTask({ title: '옛날', instruction: 'x', worker: queueWorker('q') });
      const undelivered = await store.createTask({ title: '안 전달', instruction: 'x', worker: queueWorker('q') });
      const pending = await store.createTask({ title: '대기', instruction: 'x', worker: queueWorker('q') });
      await store.completeTask(old.id, 'DONE', { summary: '끝', changedFiles: [] });
      await store.completeTask(undelivered.id, 'DONE', { summary: '끝', changedFiles: [] });
      const longAgo = new Date(Date.now() - 40 * 86_400_000).toISOString();
      await store.updateState((s) => {
        for (const t of s.tasks) {
          if (t.id === old.id || t.id === undelivered.id) {
            t.completedAt = longAgo;
            t.updatedAt = longAgo;
          }
          if (t.id === old.id) {
            t.deliveredAt = longAgo;
          }
        }
      });
      await store.ensureDir();
      const oldLog = path.join(store.logsDir, `${old.id}-1-q.log`);
      const keptLog = path.join(store.logsDir, `${undelivered.id}-1-q.log`);
      const newLog = path.join(store.logsDir, 'T-20990101-abcdef-1-q.log');
      for (const f of [oldLog, keptLog, newLog]) {
        fs.writeFileSync(f, 'log');
      }
      const past = new Date(Date.now() - 40 * 86_400_000);
      fs.utimesSync(oldLog, past, past);
      fs.utimesSync(keptLog, past, past);
      const report = await store.pruneOld();
      assert.equal(report.tasks, 1);
      const ids = (await store.readState()).tasks.map((t) => t.id);
      assert.deepEqual(ids.sort(), [undelivered.id, pending.id].sort());
      assert.equal(fs.existsSync(oldLog), false, '지운 작업의 오래된 로그는 삭제');
      assert.equal(fs.existsSync(keptLog), true, '남은 작업의 로그는 유지');
      assert.equal(fs.existsSync(newLog), true, '최근 로그는 유지');
    } finally {
      rmDir(root);
    }
  });

  test('여러 프로세스가 동시에 상태를 바꿔도 잃어버리는 변경이 없음', async () => {
    const root = tmpDir('concurrency');
    try {
      const processes = 4;
      const perProcess = 15;
      await Promise.all(
        Array.from({ length: processes }, () => {
          return new Promise<void>((resolve, reject) => {
            const child = spawn(process.execPath, [__filename], {
              env: { ...process.env, AGENT_TEAMS_STATE_CHILD: root, AGENT_TEAMS_STATE_N: String(perProcess) },
              stdio: 'inherit',
            });
            child.on('error', reject);
            child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`child exit ${code}`))));
          });
        }),
      );
      const raw = JSON.parse(fs.readFileSync(path.join(root, '.agent-team', 'state.json'), 'utf8'));
      assert.equal(raw.tasks.length, processes * perProcess);
      assert.equal(new Set(raw.tasks.map((t: { id: string }) => t.id)).size, processes * perProcess);
    } finally {
      rmDir(root);
    }
  });
}
