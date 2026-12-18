import { after, before, test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { cliWorker, queueWorker, rmDir, tmpDir, writeConfig } from './helpers';
import { StateStore } from '../src/shared/stateStore';
import { approveItem } from '../src/shared/backlog';

const SERVER = path.resolve(__dirname, '..', 'dist', 'mcp', 'server.js');

let root: string;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ data: Record<string, any>; isError: boolean }> {
  const result = (await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 })) as { content: { type: string; text: string }[]; isError?: boolean };
  return { data: JSON.parse(result.content[0].text), isError: !!result.isError };
}

before(async () => {
  root = tmpDir('mcp');
  writeConfig(root, [
    cliWorker('claude-code', 'echo-ok', { fallbackWorkers: ['antigravity-chat'], allowedPaths: ['src/core/**'] }),
    queueWorker('antigravity-chat', { allowedPaths: ['docs/**'], queueConfig: { chatAdapter: 'antigravity', timeoutMs: 1_800_000 } }),
    queueWorker('manual', { allowedPaths: ['scripts/**'] }),
    cliWorker('broken', 'x', { enabled: false, cliConfig: { command: 'no-such-cli', args: [] } }),
  ]);
  client = new Client({ name: 'agent-teams-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: { ...(process.env as Record<string, string>), AGENT_TEAM_WORKSPACE: root },
    cwd: root,
    stderr: 'ignore',
  });
  await client.connect(transport);
});

after(async () => {
  await client?.close().catch(() => undefined);
  rmDir(root);
});

test('도구 13개가 등록되어 있음', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    [
      'dispatch_task',
      'fetch_my_task',
      'get_backlog',
      'get_team_board',
      'list_workers',
      'manage_file_lock',
      'manage_worker_rules',
      'plan_phases',
      'propose_items',
      'submit_task_result',
      'update_backlog_item',
      'wait_for_task',
      'write_change_request',
    ],
  );
  assert.equal(tools.find((t) => t.name === 'list_workers')?.annotations?.readOnlyHint, true);
});

test('list_workers: 켜진 워커와 실행 가능 여부', async () => {
  const { data } = await call('list_workers');
  assert.deepEqual(data.workers.map((w: { id: string }) => w.id), ['claude-code', 'antigravity-chat', 'manual']);
  const claude = data.workers.find((w: { id: string }) => w.id === 'claude-code');
  assert.equal(claude.available, true);
  assert.equal(claude.delivery, 'background-cli');
  assert.equal(data.workers[1].delivery, 'chat:antigravity');
});

test('dispatch_task(cli): 기다렸다가 DONE 결과 반환', async () => {
  const { data, isError } = await call('dispatch_task', { worker_id: 'claude-code', title: '핵심 로직', instruction: 'src/core/a.ts 만들기', wait_seconds: 60 });
  assert.equal(isError, false);
  assert.equal(data.status, 'DONE');
  assert.equal(data.summary, '요청한 작업 완료');
  assert.deepEqual(data.changed_files, ['src/core/a.ts']);
  assert.equal(data.cost_usd, 0.0123);
  assert.ok(data.next_step);
});

test('dispatch_task(wait_seconds 0) → wait_for_task로 결과 받기 (병렬 패턴)', async () => {
  const a = await call('dispatch_task', { worker_id: 'claude-code', title: 'A', instruction: 'a', wait_seconds: 0 });
  const b = await call('dispatch_task', { worker_id: 'claude-code', title: 'B', instruction: 'b', wait_seconds: 0 });
  assert.ok(['PENDING', 'IN_PROGRESS'].includes(a.data.status));
  const [ra, rb] = await Promise.all([call('wait_for_task', { task_id: a.data.task_id, timeout_seconds: 60 }), call('wait_for_task', { task_id: b.data.task_id, timeout_seconds: 60 })]);
  assert.equal(ra.data.status, 'DONE');
  assert.equal(rb.data.status, 'DONE');
});

test('queue 워커: fetch_my_task → submit_task_result → wait_for_task', async () => {
  const d = await call('dispatch_task', { worker_id: 'manual', title: '스크립트', instruction: 'scripts/x.sh 작성' });
  assert.equal(d.data.status, 'PENDING');
  assert.match(d.data.next_step, /fetch_my_task/);
  const f = await call('fetch_my_task', { worker_id: 'manual' });
  assert.equal(f.data.task.task_id, d.data.task_id);
  const empty = await call('fetch_my_task', { worker_id: 'manual' });
  assert.equal(empty.data.task, null);
  const s = await call('submit_task_result', { task_id: d.data.task_id, status: 'DONE', summary: '작성함', changed_files: ['scripts/x.sh', 'src/oops.ts'] });
  assert.deepEqual(s.data.path_violations, ['src/oops.ts']);
  const w = await call('wait_for_task', { task_id: d.data.task_id, timeout_seconds: 5 });
  assert.equal(w.data.status, 'DONE');
  assert.deepEqual(w.data.path_violations, ['src/oops.ts']);
});

test('cli 워커에는 fetch_my_task·submit_task_result를 쓸 수 없고, 이전 시도의 늦은 보고는 무시', async () => {
  const f = await call('fetch_my_task', { worker_id: 'claude-code' });
  assert.equal(f.isError, true);
  const done = await call('dispatch_task', { worker_id: 'claude-code', title: '끝난 cli', instruction: 'cli 지시', wait_seconds: 60 });
  await call('submit_task_result', { task_id: done.data.task_id, status: 'DONE', summary: '가로채기' });
  assert.notEqual((await new StateStore(root).getTask(done.data.task_id))?.result?.summary, '가로채기', '백그라운드 워커의 결과는 밖에서 덮어쓸 수 없음');

  const d = await call('dispatch_task', { worker_id: 'manual', title: '늦은 보고', instruction: '늦은 보고 테스트' });
  await call('fetch_my_task', { worker_id: 'manual' });
  // Pretend attempt 1 timed out and the task moved on to attempt 2.
  const store = new StateStore(root);
  await store.mutateTask(d.data.task_id, (t) => {
    t.attempts[0].outcome = 'FAILED';
    t.attempts[0].endedAt = new Date().toISOString();
    t.attempts.push({ workerId: 'manual', kind: 'retry', startedAt: new Date().toISOString(), outcome: 'RUNNING' } as (typeof t.attempts)[number]);
  });
  const late = await call('submit_task_result', { task_id: d.data.task_id, attempt: 1, status: 'DONE', summary: '옛 결과' });
  assert.equal(late.data.ignored, true);
  assert.equal((await store.getTask(d.data.task_id))?.status, 'IN_PROGRESS');
  const ok = await call('submit_task_result', { task_id: d.data.task_id, attempt: 2, status: 'DONE', summary: '새 결과' });
  assert.equal(ok.isError, false);
  assert.equal((await store.getTask(d.data.task_id))?.status, 'DONE');
  await call('wait_for_task', { task_id: d.data.task_id, timeout_seconds: 5 }); // mark the result as reviewed
});

test('채팅창 워커: 결과 파일(.agent-team/results/<id>.json)로 보고해도 완료 처리', async () => {
  const d = await call('dispatch_task', { worker_id: 'antigravity-chat', title: '문서', instruction: 'docs/a.md 작성' });
  assert.equal(d.data.status, 'PENDING');
  const resultsDir = path.join(root, '.agent-team', 'results');
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.writeFileSync(path.join(resultsDir, `${d.data.task_id}.json`), JSON.stringify({ task_id: d.data.task_id, status: 'DONE', summary: '문서 작성 완료', changed_files: ['docs/a.md'] }));
  const w = await call('wait_for_task', { task_id: d.data.task_id, timeout_seconds: 10 });
  assert.equal(w.data.status, 'DONE');
  assert.equal(w.data.summary, '문서 작성 완료');
});

test('잘못된 요청은 쉬운 오류 메시지', async () => {
  const off = await call('dispatch_task', { worker_id: 'broken', title: 'x', instruction: 'x' });
  assert.equal(off.isError, true);
  assert.match(off.data.error, /꺼져/);
  const missing = await call('dispatch_task', { worker_id: 'nobody', title: 'x', instruction: 'x' });
  assert.match(missing.data.error, /list_workers/);
  const wait = await call('wait_for_task', { task_id: 'T-없음' });
  assert.equal(wait.isError, true);
});

test('manage_file_lock + get_team_board', async () => {
  const a = await call('manage_file_lock', { action: 'acquire', worker_id: 'claude-code', paths: ['src/core/**'] });
  assert.equal(a.data.ok, true);
  const b = await call('manage_file_lock', { action: 'acquire', worker_id: 'manual', paths: ['src/core/x.ts'] });
  assert.equal(b.data.ok, false);
  assert.equal(b.data.conflicts[0].held_by, 'claude-code');
  const board = await call('get_team_board');
  assert.ok(board.data.counts.DONE >= 4);
  assert.equal(board.data.locks.length, 1);
  const done = await call('get_team_board', { filter_status: 'DONE' });
  assert.ok(done.data.tasks.every((t: { status: string }) => t.status === 'DONE'));
  const r = await call('manage_file_lock', { action: 'release', worker_id: 'claude-code', paths: ['*'] });
  assert.equal(r.data.released, 1);
});

// ----- 2차: 할 일 목록 · 단계 · 제안 · 워커 규칙 · 전부 멈춤 --------------------------------------------

const analysis = { evidence: ['src/core/a.ts'], benefit: '회귀 방지', risk: '낮음', effort: 'small' };

test('할 일 흐름: 제안 → 사용자 승인 → 단계 나누기 → 단계별 작업 → 자동 게이트 → 완료', async () => {
  const empty = await call('get_backlog');
  assert.match(empty.data.next_step, /propose_items/);
  assert.equal(empty.data.user_audience, 'beginner', '설정이 없으면 비개발자 눈높이');
  assert.match(empty.data.writing_guide, /비개발자/);
  const noPlain = await call('propose_items', { items: [{ title: '핵심 로직 테스트 보강', detail: 'a.ts에 테스트가 없음', analysis }] });
  assert.equal(noPlain.isError, true, '비개발자 눈높이에서는 쉬운 설명(plain)이 없으면 거절');
  assert.match(noPlain.data.error, /plain/);
  const p = await call('propose_items', {
    items: [
      { title: '핵심 로직 테스트 보강', detail: 'a.ts에 테스트가 없음', plain: '중요한 계산 부분을 자동으로 확인하는 장치가 없어요. 추가하면 고친 뒤 망가진 곳을 바로 알 수 있어요.', priority: 'high', analysis },
      { title: '테스트 자동 실행 훅', detail: '작업마다 테스트', plain: '작업이 끝날 때마다 자동 확인을 돌려요.', category: 'hook', analysis, hook: { target: 'agent-teams', name: '단위 테스트', command: 'npm', args: ['test'] } },
    ],
  });
  assert.equal(p.isError, false, JSON.stringify(p.data));
  assert.equal(p.data.added.length, 2);
  const itemId = p.data.added[0].item_id;
  const phases = [
    { title: '테스트 작성', goal: 'a.ts 테스트 추가', done_when: '테스트 파일이 생김' },
    { title: '정리', goal: '문서 갱신', done_when: 'README에 반영' },
  ];
  const notApproved = await call('plan_phases', { item_id: itemId, phases });
  assert.equal(notApproved.isError, true, '승인 전에는 단계를 만들 수 없음');
  const before = await call('get_backlog');
  assert.equal(before.data.proposals_waiting_for_user, 2);
  assert.equal(before.data.proposals_missing_plain, undefined, '쉬운 설명이 모두 있음');
  const fixPlain = await call('update_backlog_item', { item_id: itemId, plain: '쉬운 설명을 고쳐 씀' });
  assert.equal(fixPlain.isError, false, '승인 전 제안도 쉬운 설명은 고칠 수 있음: ' + JSON.stringify(fixPlain.data));
  assert.equal(fixPlain.data.item.plain, '쉬운 설명을 고쳐 씀');
  assert.match(before.data.next_step, /멈추세요/);

  // The user approves in the dashboard (same state file, another process).
  const store = new StateStore(root);
  await store.updateState((s) => {
    approveItem(s, itemId);
  });
  const backlog = await call('get_backlog');
  assert.equal(backlog.data.approved_queue[0].item_id, itemId);

  const plan = await call('plan_phases', { item_id: itemId, phases, reason: '두 영역에 걸침' });
  assert.equal(plan.isError, false, JSON.stringify(plan.data));
  assert.match(plan.data.next_step, /P1/);
  const noPhase = await call('dispatch_task', { worker_id: 'claude-code', title: 'x', instruction: 'x', item_id: itemId });
  assert.equal(noPhase.isError, true);
  assert.match(noPhase.data.error, /phase_id/);
  const tooEarly = await call('dispatch_task', { worker_id: 'claude-code', title: 'x', instruction: 'x', item_id: itemId, phase_id: 'P2' });
  assert.equal(tooEarly.isError, true);

  const d = await call('dispatch_task', { worker_id: 'claude-code', title: '테스트 작성', instruction: 'src/core/a.ts 테스트', item_id: itemId, phase_id: 'P1', wait_seconds: 60 });
  assert.equal(d.data.status, 'DONE');
  assert.equal(d.data.item_id, itemId);
  assert.equal(d.data.phase_id, 'P1');
  assert.match(d.data.next_step, /phase_status="done"/);
  const early = await call('update_backlog_item', { item_id: itemId, status: 'done' });
  assert.equal(early.isError, true, '단계가 남아 있으면 항목 완료 불가');
  const p1 = await call('update_backlog_item', { item_id: itemId, phase_id: 'P1', phase_status: 'done', phase_summary: '테스트 추가함' });
  assert.equal(p1.isError, false, JSON.stringify(p1.data));
  assert.match(p1.data.next_step, /P2/);
  const emptyPhase = await call('update_backlog_item', { item_id: itemId, phase_id: 'P2', phase_status: 'done' });
  assert.equal(emptyPhase.isError, true, '작업 없는 단계는 완료 불가');
  const d2 = await call('dispatch_task', { worker_id: 'claude-code', title: '정리', instruction: 'README 갱신', item_id: itemId, phase_id: 'P2', wait_seconds: 60 });
  assert.equal(d2.data.status, 'DONE');
  await call('update_backlog_item', { item_id: itemId, phase_id: 'P2', phase_status: 'done', phase_summary: '문서 갱신' });
  const fin = await call('update_backlog_item', { item_id: itemId, status: 'done', note: '테스트와 문서 추가 완료' });
  assert.equal(fin.isError, false, JSON.stringify(fin.data));
  assert.equal(fin.data.item.status, 'done');
  const after = await call('get_backlog', { include_done: true });
  assert.equal(after.data.recently_finished[0].item_id, itemId);
  const board = await call('get_team_board');
  assert.equal(board.data.results_not_reviewed, undefined, '받은 결과는 검토 완료로 기록');
});

test('manage_worker_rules: 추가하면 지시서·AGENTS.md에 반영, 목록·삭제', async () => {
  const add = await call('manage_worker_rules', { action: 'add', worker_id: 'claude-code', rule: '수정 후 테스트를 실행하고 결과를 notes에 적는다', reason: '테스트 누락 반복' });
  assert.equal(add.isError, false, JSON.stringify(add.data));
  assert.ok(add.data.synced_files.includes('AGENTS.md'));
  assert.match(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), /수정 후 테스트를 실행하고/);
  const list = await call('manage_worker_rules', { action: 'list' });
  assert.equal(list.data.rules.length, 1);
  const workers = await call('list_workers');
  assert.equal(workers.data.workers.find((w: { id: string }) => w.id === 'claude-code').rules, 1);
  const bad = await call('manage_worker_rules', { action: 'add', worker_id: 'nobody', rule: 'x' });
  assert.equal(bad.isError, true);
  const upd = await call('manage_worker_rules', { action: 'update', rule_id: add.data.rule_id, rule: '수정 후 npm test 결과를 notes에 적는다' });
  assert.equal(upd.data.ok, true);
  assert.match(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), /npm test 결과를/);
  const rm = await call('manage_worker_rules', { action: 'remove', rule_id: add.data.rule_id });
  assert.equal(rm.data.ok, true);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), /npm test 결과를/);
});

test('전부 멈춤: 도구가 멈춤을 알리고, 풀면 대기 작업이 이어서 실행', async () => {
  const store = new StateStore(root);
  await store.setPaused(true, '테스트');
  try {
    const backlog = await call('get_backlog');
    assert.equal(backlog.data.paused, true);
    assert.match(backlog.data.next_step, /전부 멈춤/);
    const d = await call('dispatch_task', { worker_id: 'claude-code', title: '멈춤 중', instruction: 'x', wait_seconds: 30 });
    assert.equal(d.data.status, 'PENDING');
    assert.equal(d.data.waiting_for, 'paused');
    assert.match(d.data.next_step, /전부 멈춤/);
    await store.setPaused(false);
    const w = await call('wait_for_task', { task_id: d.data.task_id, timeout_seconds: 30 });
    assert.equal(w.data.status, 'DONE');
  } finally {
    await store.setPaused(false);
  }
});

test('개선 요청서: 팀장이 Agent Teams 자체 수정을 다른 AI용 문서로 남김', async () => {
  const args = {
    title: '앱 별칭 명령 인식',
    plain: 'py 명령을 못 찾는 문제를 고쳐요.',
    problem: 'resolveCommand가 앱 실행 별칭을 못 찾음',
    evidence: ['src/mcp/cliRunner.ts:45'],
    change: 'lstat으로 확인',
    files: ['src/mcp/cliRunner.ts'],
    done_when: ['py 훅이 실행됨'],
    verify: ['npm test'],
    related: ['B-006'],
  };
  const r = await call('write_change_request', args);
  assert.equal(r.isError, false, JSON.stringify(r.data));
  assert.match(r.data.request_id, /^CR-\d{3}$/);
  assert.ok(fs.existsSync(path.join(root, r.data.file)), '문서 파일이 생김');
  const dup = await call('write_change_request', args);
  assert.equal(dup.isError, true, '같은 요청서는 다시 쓰지 않음');
  const backlog = await call('get_backlog');
  assert.ok(backlog.data.change_requests_open.some((t: string) => t.includes('앱 별칭 명령 인식')));
});


test('프로젝트 목적: get_backlog·list_workers로 팀장에게 전달, 없으면 지어내지 말라는 안내', async () => {
  const none = await call('get_backlog');
  assert.equal(none.data.project_purpose, null);
  assert.match(none.data.purpose_hint, /지어내지/);
  const store = new StateStore(root);
  await store.updateConfig((c) => {
    c.project = { purpose: '동네 가게 예약 사이트' };
  });
  try {
    const b = await call('get_backlog');
    assert.equal(b.data.project_purpose, '동네 가게 예약 사이트');
    assert.equal(b.data.purpose_hint, undefined);
    const w = await call('list_workers');
    assert.equal(w.data.project_purpose, '동네 가게 예약 사이트');
  } finally {
    await store.updateConfig((c) => {
      delete c.project;
    });
  }
});
