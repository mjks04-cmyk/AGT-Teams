import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { fetchAgyModels, loadModelCache, modelsFromHistory, modelsMatch, parseAgyModels, resolveAgyModels } from '../src/shared/agyModels';
import { ChatSessionTracker, CopilotChatWatcher, signalFromTracker } from '../src/shared/copilotChat';
import { findTaskTranscript, parseTranscriptLine, TranscriptReader, TranscriptSummary, unwrapArgs, writtenPaths } from '../src/shared/antigravityTranscript';
import { applyClaudePathGuard, claudeEditRules, commandAccess, deniedCommands, deniedEditPaths, isClaudeCodeCommand } from '../src/shared/pathGuard';
import { classifyRun, parseWorkerOutput, todoProgressFromEvent, type ProcessResult } from '../src/mcp/cliRunner';
import { planWake, type WakeSettings } from '../src/shared/wakePlan';
import { buildOfficeView, taskProgress } from '../src/webview/officeModel';
import { hasOpenWork, ORPHAN_REASON, shouldAutoResumeOrphan, StateStore } from '../src/shared/stateStore';
import { addUserGoal } from '../src/shared/backlog';
import { TranscriptWatcher } from '../src/chat/transcriptWatcher';
import { buildWorkerPrompt, CLAUDE_READONLY_SETTINGS } from '../src/shared/templates';
import type { Task, TeamState } from '../src/shared/types';
import { queueWorker, rmDir, tmpDir } from './helpers';

// ---------------------------------------------------------------------------
// ① Antigravity model list
// ---------------------------------------------------------------------------

const AGY_MODELS_OUT = 'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-low\tGemini 4 Neon (Low)\nclaude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)\n';
const X509 = { stdout: 'Fetching available models...\n', stderr: 'Error: Post "https://daily-cloudcode-pa.googleapis.com": tls: failed to verify certificate: x509: certificate signed by unknown authority', exitCode: 1 };

test('agy models 출력 파싱: ID와 표시 이름', () => {
  const r = parseAgyModels(AGY_MODELS_OUT);
  assert.deepEqual(r.models, ['gemini-4-neon-high', 'gemini-4-neon-low', 'claude-sonnet-5-5-high']);
  assert.equal(r.labels['gemini-4-neon-low'], 'Gemini 4 Neon (Low)');
});

test('agy models: 방화벽(x509) 오류는 다시 시도, 다른 오류는 바로 멈춤', async () => {
  let calls = 0;
  const flaky = await fetchAgyModels(async () => (++calls < 3 ? X509 : { stdout: AGY_MODELS_OUT, stderr: '', exitCode: 0 }), { attempts: 3, sleep: async () => undefined });
  assert.equal(flaky.models.length, 3);
  assert.equal(flaky.tries, 3);

  calls = 0;
  const login = await fetchAgyModels(async () => (calls++, { stdout: '', stderr: 'Please sign in first', exitCode: 1 }), { attempts: 3, sleep: async () => undefined });
  assert.equal(calls, 1, '로그인 오류는 재시도하지 않음');
  assert.match(login.error ?? '', /sign in/);
});

test('agy models: 성공하면 저장, 실패하면 저장된 목록, 그것도 없으면 최근 대화의 모델', async () => {
  const dir = tmpDir('agy-models');
  try {
    const cacheFile = path.join(dir, 'cache', 'agy-models.json');
    const brainDir = path.join(dir, 'brain');
    const live = await resolveAgyModels({ run: async () => ({ stdout: AGY_MODELS_OUT, stderr: '', exitCode: 0 }), cacheFile, brainDir, delayMs: 0 });
    assert.equal(live.source, 'live');
    assert.equal((await loadModelCache(cacheFile))?.models.length, 3);

    const cached = await resolveAgyModels({ run: async () => X509, cacheFile, brainDir, attempts: 2, delayMs: 0 });
    assert.equal(cached.source, 'cache');
    assert.equal(cached.models.length, 3);
    assert.match(cached.error ?? '', /x509/);

    const onlyCache = await resolveAgyModels({ cacheFile, cachedOnly: true, brainDir });
    assert.equal(onlyCache.source, 'cache');
    assert.equal(onlyCache.error, undefined, '저장된 목록만 볼 때는 오류 없음');

    fs.rmSync(cacheFile);
    const conv = path.join(brainDir, 'abc', '.system_generated', 'logs');
    fs.mkdirSync(conv, { recursive: true });
    fs.writeFileSync(path.join(conv, 'transcript.jsonl'), '{"type":"USER_INPUT"}\n{"type":"PLANNER_RESPONSE","model":"gemini-4-neon-xhigh"}\n');
    assert.deepEqual(await modelsFromHistory(brainDir), ['gemini-4-neon-xhigh']);
    const history = await resolveAgyModels({ run: async () => X509, cacheFile, brainDir, attempts: 1, delayMs: 0 });
    assert.equal(history.source, 'history');
    assert.deepEqual(history.models, ['gemini-4-neon-xhigh']);
  } finally {
    rmDir(dir);
  }
});

// ---------------------------------------------------------------------------
// ② Copilot chat state
// ---------------------------------------------------------------------------

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const SESSION_START = line({ kind: 0, v: { version: 3, requests: [], responderUsername: 'GitHub Copilot' } });
const pushRequest = (state: number, extra: Record<string, unknown> = {}) => line({ kind: 2, k: ['requests'], v: [{ requestId: 'r', timestamp: 1797391391776, modelState: { value: state }, ...extra }] });
const setState = (index: number, value: number, completedAt?: number) => line({ kind: 1, k: ['requests', index, 'modelState'], v: completedAt ? { value, completedAt } : { value } });

test('Copilot 채팅 기록: 요청 상태(일하는 중/승인 대기/완료) 재생', () => {
  const t = new ChatSessionTracker();
  t.feed(SESSION_START);
  assert.equal(signalFromTracker(t).state, 'idle', '요청이 없으면 쉬는 중');
  t.feed(pushRequest(1, { modelState: { value: 1, completedAt: 1797380894926 } }));
  t.feed(pushRequest(0));
  assert.equal(signalFromTracker(t).state, 'working');
  assert.equal(signalFromTracker(t).requestIndex, 1);
  t.feed(line({ kind: 2, k: ['requests', 1, 'response'], v: [{ value: '작업 지시 실행 중' }] }));
  assert.equal(signalFromTracker(t).state, 'working', '응답 조각 추가는 상태를 바꾸지 않음');
  t.feed(setState(1, 4));
  assert.equal(signalFromTracker(t).state, 'needs_input');
  t.feed(setState(1, 1, 1797391463241));
  const done = signalFromTracker(t);
  assert.equal(done.state, 'idle');
  assert.equal(done.since, new Date(1797391463241).toISOString());
  // splice: drop the last request (e.g. "undo"), then the previous one is the latest
  t.feed(line({ kind: 2, k: ['requests'], i: 1 }));
  assert.equal(t.requests.length, 1);
});

test('Copilot 채팅 기록: 파일을 이어서 읽고, 이전 창에서 남은 "진행 중"은 무시', async () => {
  const dir = tmpDir('chat');
  try {
    const file = path.join(dir, 's1.jsonl');
    fs.writeFileSync(file, SESSION_START + pushRequest(0));
    const watcher = new CopilotChatWatcher(dir, Date.now() - 60_000);
    assert.equal((await watcher.read()).state, 'working');
    // unfinished last line is kept until the rest arrives
    const next = setState(0, 1, Date.now());
    fs.appendFileSync(file, next.slice(0, 10));
    assert.equal((await watcher.read()).state, 'working');
    fs.appendFileSync(file, next.slice(10));
    assert.equal((await watcher.read()).state, 'idle');

    // a request still "in progress" in a file written before this window started → ignored
    const old = path.join(dir, 's2.jsonl');
    fs.writeFileSync(old, SESSION_START + pushRequest(0));
    const past = new Date(Date.now() - 3600_000);
    fs.utimesSync(old, past, past);
    fs.utimesSync(file, past, past);
    const fresh = new CopilotChatWatcher(dir, Date.now() - 1000);
    assert.equal((await fresh.read()).state, 'idle');

    assert.equal((await new CopilotChatWatcher(path.join(dir, 'missing')).read()).state, 'unknown');
  } finally {
    rmDir(dir);
  }
});

const ON: WakeSettings = { enabled: true, minIntervalSeconds: 0, idleSeconds: 120, maxWakesPerHour: 0, newChatPerPhase: false };
const NOW = Date.parse('2026-12-17T03:00:00Z');

function emptyState(): TeamState {
  return {
    version: 1, tasks: [], locks: [], updatedAt: new Date(NOW).toISOString(), backlog: [], workerPauses: {}, workerUsage: {},
    orchestrator: { calls: {} }, control: { paused: false }, autoContinue: { wakesToday: 0, wakeTimes: [], noProgressCount: 0 },
  };
}

function stateWithGoal(): TeamState {
  const s = emptyState();
  s.backlog.push({
    id: 'B-1', title: '목표', detail: '', category: 'goal', status: 'approved', source: 'user', priority: 'high', order: 1,
    phases: [], taskIds: [], createdAt: new Date(NOW - 3600_000).toISOString(), updatedAt: new Date(NOW - 3600_000).toISOString(),
  });
  return s;
}

test('자동 이어가기: 채팅 기록이 "일하는 중/승인 대기"면 깨우지 않고, 끝난 시각부터 대기 시간을 셈', () => {
  const s = stateWithGoal();
  assert.equal(planWake(s, ON, NOW).kind, 'wake', '신호가 없으면 예전 방식');
  const working = planWake(s, ON, NOW, { state: 'working' });
  assert.equal(working.kind, 'wait');
  assert.match(working.kind === 'wait' ? working.why : '', /일하는 중/);
  const input = planWake(s, ON, NOW, { state: 'needs_input' });
  assert.match(input.kind === 'wait' ? input.why : '', /승인/);
  const justDone = planWake(s, ON, NOW, { state: 'idle', since: new Date(NOW - 30_000).toISOString() });
  assert.equal(justDone.kind, 'wait', '방금 끝났으면 idleSeconds만큼 기다림');
  assert.equal(planWake(s, ON, NOW, { state: 'idle', since: new Date(NOW - 200_000).toISOString() }).kind, 'wake');
  assert.equal(planWake(s, ON, NOW, { state: 'unknown' }).kind, 'wake', '알 수 없으면 예전 방식');
});

test('팀 사무실: 팀장이 승인을 기다리면 그렇게 표시', () => {
  const s = emptyState();
  const v = buildOfficeView(s, { version: 1, workers: [] }, { now: NOW, copilot: { state: 'needs_input' } });
  assert.match(v.agents[0].label, /승인/);
  const idle = buildOfficeView({ ...s, orchestrator: { calls: {}, lastCallAt: new Date(NOW - 5000).toISOString() } }, undefined, { now: NOW, copilot: { state: 'idle' } });
  assert.equal(idle.agents[0].state, 'idle', '채팅 기록이 쉬는 중이면 "검토 중" 추정을 쓰지 않음');
});

// ---------------------------------------------------------------------------
// ⑤ Antigravity live transcript
// ---------------------------------------------------------------------------

const TASK_ID = 'T-20261216-47756a';
const T_USER = line({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-16T03:23:24Z', content: `<USER_REQUEST> Agent Teams 작업 ${TASK_ID} "docs/hello.md 인사말 작성"` });
const T_TOOLS = line({
  step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-4-neon-xhigh', input_tokens: 14621, output_tokens: 403,
  tool_calls: [
    { name: 'read_file', args: { Path: '"c:\\\\work\\\\.agent-team\\\\inbox\\\\T.md"' } },
    { name: 'run_command', args: { CommandLine: '"Get-ChildItem -Force"' } },
  ],
});
const T_RESULT = line({ step_index: 2, type: 'GENERIC', status: 'DONE', content: 'Created At: …' });
const T_WRITE = (file: string) => line({ step_index: 3, type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-4-neon-xhigh', input_tokens: 2737, output_tokens: 1471, tool_calls: [{ name: 'write_file', args: { Content: '"# 안녕"', Path: JSON.stringify(file) } }] });
const T_FINAL = line({ step_index: 4, type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-4-neon-xhigh', input_tokens: 3535, output_tokens: 736, content: '작업을 마쳤습니다.' });

test('Antigravity 기록: 줄 해석, 두 번 감싼 인자 풀기, 쓰기 경로', () => {
  assert.deepEqual(unwrapArgs({ Path: '"c:\\\\a.md"', Overwrite: true }), { Path: 'c:\\a.md', Overwrite: true });
  const step = parseTranscriptLine(T_TOOLS)!;
  assert.equal(step.model, 'gemini-4-neon-xhigh');
  assert.equal(step.toolCalls[1].args.CommandLine, 'Get-ChildItem -Force');
  assert.deepEqual(writtenPaths(parseTranscriptLine(T_WRITE('c:\\w\\docs\\a.md'))!.toolCalls[0]), ['c:\\w\\docs\\a.md']);
  assert.deepEqual(writtenPaths(step.toolCalls[0]), [], '읽기는 쓰기가 아님');
  const sum = new TranscriptSummary();
  sum.update([parseTranscriptLine(T_TOOLS)!, parseTranscriptLine(T_RESULT)!]);
  assert.equal(sum.finished, false);
  sum.update([parseTranscriptLine(T_FINAL)!]);
  assert.equal(sum.finished, true);
  assert.equal(sum.steps, 2);
  assert.equal(sum.inputTokens, 14621 + 3535);
});

test('Antigravity 기록: 작업 번호로 대화 찾기, 이어 읽기', async () => {
  const dir = tmpDir('brain');
  try {
    const mk = (id: string, text: string) => {
      const logs = path.join(dir, id, '.system_generated', 'logs');
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(path.join(logs, 'transcript.jsonl'), text);
      return path.join(logs, 'transcript.jsonl');
    };
    mk('other', line({ type: 'USER_INPUT', content: '다른 대화' }));
    const file = mk('conv-1', T_USER);
    const found = await findTaskTranscript(TASK_ID, Date.now() - 1000, dir);
    assert.equal(found?.conversationId, 'conv-1');
    assert.equal(await findTaskTranscript(TASK_ID, Date.now() + 3600_000, dir), undefined, '보낸 뒤에 쓰인 기록만');

    const reader = new TranscriptReader(file);
    assert.equal((await reader.readNew()).length, 1);
    fs.appendFileSync(file, T_TOOLS.slice(0, 30));
    assert.equal((await reader.readNew()).length, 0, '덜 쓴 줄은 기다림');
    fs.appendFileSync(file, T_TOOLS.slice(30));
    assert.equal((await reader.readNew())[0].toolCalls.length, 2);
  } finally {
    rmDir(dir);
  }
});

test('Antigravity 채팅 작업: 실시간 활동·실제 모델·단계 기록, 허용 범위 밖 수정 경고', async () => {
  const root = tmpDir('chat-live');
  const brain = tmpDir('chat-brain');
  try {
    const store = new StateStore(root);
    const worker = queueWorker('antigravity-chat', { allowedPaths: ['docs/**'] });
    const created = await store.createTask({ title: '인사말', instruction: 'x', worker });
    const claimed = (await store.claimNextPending(worker.id, { pid: process.pid, host: 'extension', startedAt: new Date().toISOString() }))!;
    await store.mutateTask(claimed.id, (t) => {
      t.chat = { adapter: 'antigravity', sentAt: new Date().toISOString(), mode: 'auto', briefFile: 'x.md' };
    });
    const logs = path.join(brain, 'conv-9', '.system_generated', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    const file = path.join(logs, 'transcript.jsonl');
    fs.writeFileSync(file, T_USER.replace(TASK_ID, created.id) + T_TOOLS + T_RESULT + T_WRITE(path.join(store.root, 'docs', 'hello.md')));

    const violations: string[][] = [];
    const watcher = new TranscriptWatcher({ store, log: () => undefined, brainDir: brain, onViolation: (_t, files) => violations.push(files) });
    assert.equal(await watcher.update((await store.getTask(created.id))!), true);
    let task = (await store.getTask(created.id))!;
    assert.equal(task.chat?.conversationId, 'conv-9');
    assert.equal(task.chat?.model, 'gemini-4-neon-xhigh');
    assert.equal(task.chat?.steps, 2);
    const texts = (task.activity ?? []).map((a) => a.text);
    assert.ok(texts.some((t) => t.startsWith('명령 실행 중: Get-ChildItem')), texts.join(' / '));
    assert.ok(texts.some((t) => t === '파일 작성 중: docs/hello.md'), texts.join(' / '));
    assert.equal(violations.length, 0, 'docs/** 안은 허용');
    assert.equal(taskProgress(task).label, 'Antigravity 2단계째 진행');

    fs.appendFileSync(file, T_WRITE(path.join(store.root, 'src', 'core', 'secret.ts')) + T_FINAL);
    await watcher.update(task);
    task = (await store.getTask(created.id))!;
    assert.deepEqual(task.chat?.pathViolations, ['src/core/secret.ts']);
    assert.deepEqual(violations, [['src/core/secret.ts']]);
    const after = (task.activity ?? []).map((a) => a.text);
    assert.ok(after.includes('⚠ 허용 범위 밖 파일 수정: src/core/secret.ts'));
    assert.ok(after.some((t) => t.startsWith('Antigravity가 답변을 마쳤습니다')));
    assert.equal(await watcher.update(task), false, '새 줄이 없으면 변화 없음');
  } finally {
    rmDir(root);
    rmDir(brain);
  }
});

test('Antigravity 채팅 작업: 원하는 모델과 다르면 한 번만 알리고, 같으면 알리지 않음', async () => {
  assert.ok(modelsMatch('Gemini-4-Neon-XHigh ', 'gemini-4-neon-xhigh'), '대소문자·공백 무시');
  assert.ok(modelsMatch(undefined, 'gemini-4-neon-low'), '원하는 모델이 없으면 확인 안 함');
  assert.ok(!modelsMatch('gemini-4-neon-high', 'gemini-4-neon-xhigh'));

  const root = tmpDir('chat-model');
  const brain = tmpDir('chat-model-brain');
  try {
    const store = new StateStore(root);
    const worker = queueWorker('antigravity-chat', { model: 'gemini-4-neon-low' });
    const start = async (title: string, conv: string) => {
      const created = await store.createTask({ title, instruction: 'x', worker });
      const claimed = (await store.claimNextPending(worker.id, { pid: process.pid, host: 'extension', startedAt: new Date().toISOString() }))!;
      await store.mutateTask(claimed.id, (t) => {
        t.chat = { adapter: 'antigravity', sentAt: new Date().toISOString(), mode: 'auto', briefFile: 'x.md' };
      });
      const logs = path.join(brain, conv, '.system_generated', 'logs');
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(path.join(logs, 'transcript.jsonl'), T_USER.replace(TASK_ID, created.id) + T_TOOLS);
      return { id: created.id, file: path.join(logs, 'transcript.jsonl') };
    };
    const warned: string[] = [];
    const watcher = new TranscriptWatcher({ store, log: () => undefined, brainDir: brain, onModelMismatch: (t, wanted, actual) => warned.push(`${t.id}:${wanted}->${actual}`) });

    const a = await start('다른 모델', 'conv-a');
    await watcher.update((await store.getTask(a.id))!, worker.model);
    let task = (await store.getTask(a.id))!;
    assert.equal(task.chat?.wantedModel, 'gemini-4-neon-low');
    assert.deepEqual(warned, [`${a.id}:gemini-4-neon-low->gemini-4-neon-xhigh`]);
    assert.ok((task.activity ?? []).some((x) => x.text.startsWith('⚠ 원하는 모델(gemini-4-neon-low)이 아니라 gemini-4-neon-xhigh')));
    fs.appendFileSync(a.file, T_FINAL);
    await watcher.update(task, worker.model);
    assert.equal(warned.length, 1, '같은 작업은 한 번만 알림');

    const view = buildOfficeView((await store.readState()), { version: 1, workers: [worker] }, { now: Date.now() });
    const agent = view.agents.find((x) => x.id === worker.id)!;
    assert.equal(agent.model, 'gemini-4-neon-xhigh (실제 사용 — ⚠ 원하는 모델과 다름)');

    await store.mutateTask(a.id, (t) => { t.status = 'DONE'; });
    const b = await start('같은 모델', 'conv-b');
    fs.writeFileSync(b.file, T_USER.replace(TASK_ID, b.id) + T_TOOLS.replace(/gemini-4-neon-xhigh/g, 'gemini-4-neon-low'));
    await watcher.update((await store.getTask(b.id))!, worker.model);
    assert.equal(warned.length, 1, '원하는 모델이면 알리지 않음');
    const idle = buildOfficeView({ ...(await store.readState()), tasks: [] }, { version: 1, workers: [worker] }, { now: Date.now() });
    assert.equal(idle.agents.find((x) => x.id === worker.id)!.model, 'gemini-4-neon-low (원하는 모델)');
  } finally {
    rmDir(root);
    rmDir(brain);
  }
});

// ---------------------------------------------------------------------------
// ⑥ Claude Code path guard
// ---------------------------------------------------------------------------

const CLAUDE_ARGS = ['-p', '{{prompt}}', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--settings', '{"permissions":{}}'];

test('경로 제한: Claude Code 인자 바꾸기', () => {
  assert.ok(isClaudeCodeCommand('claude'));
  assert.ok(isClaudeCodeCommand('x', 'C:\\Users\\a\\.vscode\\extensions\\anthropic.claude-code\\resources\\native-binary\\claude.exe'));
  assert.ok(!isClaudeCodeCommand('agy'));
  assert.ok(!isClaudeCodeCommand(process.execPath));

  assert.deepEqual(claudeEditRules(['src/ui/**', 'docs', 'README.md']), ['Edit(./src/ui/**)', 'Edit(./docs)', 'Edit(./docs/**)', 'Edit(./README.md)', 'Edit(./README.md/**)']);
  assert.equal(claudeEditRules(['**']), undefined, '전체 허용이면 제한 없음');
  assert.equal(claudeEditRules([]), undefined);
  assert.deepEqual(claudeEditRules(['../other/**']), [], '프로젝트 밖만 허용하면 전부 거부');
  assert.deepEqual(claudeEditRules(['src/ui/../../../x/**', 'C:/x/**']), [], '".."로 밖을 가리키거나 절대 경로면 전부 거부');
  assert.deepEqual(claudeEditRules(['../other/**', 'docs/**']), ['Edit(./docs/**)']);
  const none = applyClaudePathGuard(CLAUDE_ARGS, ['../other/**']);
  assert.ok(none.applied, '전부 거부도 제한이 적용된 것');
  assert.equal(none.args[none.args.indexOf('--permission-mode') + 1], 'default');
  assert.ok(!none.args.includes('--allowedTools'));

  const g = applyClaudePathGuard(CLAUDE_ARGS, ['src/ui/**']);
  assert.ok(g.applied);
  assert.equal(g.args[g.args.indexOf('--permission-mode') + 1], 'default');
  assert.deepEqual(g.args.slice(-2), ['--allowedTools', 'Edit(./src/ui/**)']);
  assert.equal(CLAUDE_ARGS[6], 'acceptEdits', '원본은 그대로');

  const noMode = applyClaudePathGuard(['-p', '{{prompt}}'], ['docs/**']);
  assert.deepEqual(noMode.args, ['-p', '{{prompt}}', '--permission-mode', 'default', '--allowedTools', 'Edit(./docs/**)']);
  assert.ok(!applyClaudePathGuard(['-p', 'x', '--permission-mode', 'bypassPermissions'], ['docs/**']).applied);
  assert.ok(!applyClaudePathGuard(['-p', 'x', '--dangerously-skip-permissions'], ['docs/**']).applied);
});

test('읽기 전용 git 명령: 보기는 허용, 숨은 파일 쓰기(--output)는 거부 규칙', () => {
  const settings = JSON.parse(CLAUDE_READONLY_SETTINGS) as { permissions: { allow: string[]; deny: string[] } };
  assert.ok(settings.permissions.allow.includes('Bash(git diff:*)'));
  assert.ok(settings.permissions.allow.includes('Bash(git show:*)'));
  assert.ok(settings.permissions.deny.includes('Bash(git *--output*)'));
  assert.ok(settings.permissions.deny.includes('Bash(git *--ext-diff*)'));
});

function proc(partial: Partial<ProcessResult> = {}): ProcessResult {
  return { exitCode: 0, signal: null, stdout: '', stderr: '', timedOut: false, aborted: false, durationMs: 100, ...partial };
}

test('경로 제한: 막힌 수정은 "권한 부족" 재시도가 아니라 결과에 기록', () => {
  const denials = [{ tool_name: 'Write', tool_use_id: 'x', tool_input: { file_path: 'C:\\w\\src\\core\\a.ts', content: 'x' } }, { tool_name: 'Bash', tool_input: { command: 'npm test' } }];
  assert.deepEqual(deniedEditPaths(denials), ['C:\\w\\src\\core\\a.ts']);

  const failed = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '{"status":"FAILED","summary":"범위 밖이라 못 함","changed_files":[]}', permission_denials: [denials[0]] });
  const parsed = parseWorkerOutput(failed);
  assert.deepEqual(parsed.deniedEdits, ['C:\\w\\src\\core\\a.ts']);
  assert.equal(classifyRun(proc({ stdout: failed }), parsed, 1000).kind, 'PERMISSION_DENIED', '제한이 없으면 예전 그대로');
  const guarded = classifyRun(proc({ stdout: failed }), parsed, 1000, undefined, { pathGuard: true });
  assert.equal(guarded.kind, 'WORKER_FAILED');
  assert.match(guarded.message, /허용 범위 밖/);

  const both = JSON.stringify({ type: 'result', result: '{"status":"FAILED","summary":"x","changed_files":[]}', permission_denials: denials });
  assert.equal(classifyRun(proc({ stdout: both }), parseWorkerOutput(both), 1000, undefined, { pathGuard: true }).kind, 'PERMISSION_DENIED', '명령 거부는 여전히 권한 문제');

  const done = JSON.stringify({ type: 'result', result: '{"status":"DONE","summary":"허용 범위만 수정","changed_files":["docs/a.md"]}', permission_denials: [denials[0]] });
  assert.equal(classifyRun(proc({ stdout: done }), parseWorkerOutput(done), 1000, undefined, { pathGuard: true }).kind, 'DONE');
});

test('경로 제한: 작업 지시서에 "자동 차단" 안내', () => {
  const task = { id: 'T-1', title: 't', instruction: 'i', contextFiles: [], allowedPaths: ['docs/**'], attempts: [] } as unknown as Task;
  const worker = queueWorker('claude-code');
  assert.match(buildWorkerPrompt(task, worker, { pathsEnforced: true }), /자동으로 차단/);
  assert.doesNotMatch(buildWorkerPrompt(task, worker), /자동으로 차단/);
});

// ---------------------------------------------------------------------------
// ③ Real progress (no estimate)
// ---------------------------------------------------------------------------

test('진행률: Claude Code 할 일 목록에서 실제 진행률, 없으면 추정하지 않음', () => {
  const event = {
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos: [
        { content: '파일 읽기', status: 'completed', activeForm: '파일 읽는 중' },
        { content: '코드 수정', status: 'in_progress', activeForm: '코드 수정 중' },
        { content: '테스트', status: 'pending', activeForm: '테스트 중' },
      ] } }],
    },
  };
  assert.deepEqual(todoProgressFromEvent(event), { done: 1, total: 3, current: '코드 수정 중' });
  assert.equal(todoProgressFromEvent({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] } }), undefined);

  const base = { id: 'T', status: 'IN_PROGRESS', attempts: [] } as unknown as Task;
  assert.deepEqual(taskProgress({ ...base, progress: { done: 1, total: 4, current: '수정 중', at: '' } }), { progress: 0.25, label: '할 일 1/4 완료 · 지금: 수정 중' });
  assert.deepEqual(taskProgress(base), {});
});

// ---------------------------------------------------------------------------
// 0.4.2: check commands the worker may not run, orphaned tasks
// ---------------------------------------------------------------------------

test('확인 명령만 막히고 파일은 만들었으면 실패 대신 "완료(확인 못 함)"', () => {
  const ps = { tool_name: 'PowerShell', tool_input: { command: 'python -m py_compile tests/a.py;  if ($LASTEXITCODE -eq 0) { "OK" }' } };
  assert.deepEqual(deniedCommands([ps, { tool_name: 'Write', tool_input: { file_path: 'x' } }]), ['python -m py_compile tests/a.py; if ($LASTEXITCODE -eq 0) { "OK" }']);

  const wrote = JSON.stringify({ type: 'result', result: '{"status":"FAILED","summary":"파일은 작성했지만 py_compile을 실행하지 못함","changed_files":["tests/a.py"]}', permission_denials: [ps] });
  const parsed = parseWorkerOutput(wrote);
  const c = classifyRun(proc({ stdout: wrote }), parsed, 1000, undefined, { pathGuard: true });
  assert.equal(c.kind, 'DONE', '같은 지시를 다시 돌려도 명령은 못 돌리니 재시도하지 않음');
  assert.deepEqual(c.unverified, ['python -m py_compile tests/a.py; if ($LASTEXITCODE -eq 0) { "OK" }']);

  const nothing = JSON.stringify({ type: 'result', result: '{"status":"FAILED","summary":"명령 없이는 못 함","changed_files":[]}', permission_denials: [ps] });
  assert.equal(classifyRun(proc({ stdout: nothing }), parseWorkerOutput(nothing), 1000).kind, 'PERMISSION_DENIED', '아무것도 못 만들었으면 예전처럼 권한 문제로 처리');

  const mixed = JSON.stringify({ type: 'result', result: '{"status":"FAILED","summary":"x","changed_files":["a.py"]}', permission_denials: [ps, { tool_name: 'WebFetch', tool_input: {} }] });
  assert.equal(classifyRun(proc({ stdout: mixed }), parseWorkerOutput(mixed), 1000).kind, 'PERMISSION_DENIED', '명령 말고 다른 도구도 막혔으면 권한 문제');

  const doneAnyway = JSON.stringify({ type: 'result', result: '{"status":"DONE","summary":"완료","changed_files":["a.py"]}', permission_denials: [ps] });
  const d = classifyRun(proc({ stdout: doneAnyway }), parseWorkerOutput(doneAnyway), 1000);
  assert.equal(d.kind, 'DONE');
  assert.equal(d.unverified?.length, 1, '완료라고 해도 확인 명령을 못 돌렸으면 표시');
});

test('워커가 쓸 수 있는 터미널 명령 읽기', () => {
  const settings = JSON.stringify({ permissions: { allow: ['Bash(git status:*)', 'Bash(ls:*)', 'Read(**)'] } });
  assert.deepEqual(commandAccess('claude', ['-p', '{{prompt}}', '--permission-mode', 'acceptEdits', '--settings', settings]), { level: 'limited', allowed: ['git status', 'ls'] });
  assert.equal(commandAccess('claude', ['-p', 'x']).level, 'none');
  assert.equal(commandAccess('claude', ['--permission-mode', 'bypassPermissions']).level, 'all');
  assert.equal(commandAccess('claude.exe', ['--allowedTools', 'Bash']).level, 'all');
  assert.deepEqual(commandAccess('claude', ['--allowedTools', 'Edit', 'PowerShell(py -m py_compile:*)']), { level: 'limited', allowed: ['py -m py_compile'] });
  assert.equal(commandAccess('agy', ['-p', 'x']).level, 'unknown', '다른 도구는 스스로 정함');
});

test('창을 다시 열어 끊긴 CLI 작업: 최근 것만, 최대 2번 자동으로 다시 실행', async () => {
  const now = Date.parse('2026-12-17T03:00:00Z');
  const base = {
    id: 'T-1', title: 't', instruction: 'x', contextFiles: [], workerId: 'w', originalWorkerId: 'w', workerMode: 'cli', allowedPaths: [],
    status: 'FAILED', createdAt: '', updatedAt: '', result: { summary: ORPHAN_REASON, changedFiles: [], failure: 'CRASH', failureReason: ORPHAN_REASON },
  } as unknown as Task;
  const cut = (at: string) => ({ workerId: 'w', kind: 'initial' as const, startedAt: at, outcome: 'FAILED' as const, failure: 'CRASH' as const, message: ORPHAN_REASON });
  assert.equal(shouldAutoResumeOrphan({ ...base, attempts: [cut('2026-12-17T02:50:00Z')] }, now, false), true, '10분 전에 끊김');
  assert.equal(shouldAutoResumeOrphan({ ...base, attempts: [cut('2026-12-17T02:00:00Z')] }, now, false), false, '1시간 전 작업은 저절로 다시 돌리지 않음');
  assert.equal(shouldAutoResumeOrphan({ ...base, attempts: [cut('2026-12-17T02:50:00Z')] }, now, true), false, '전부 멈춤 중에는 안 함');
  assert.equal(shouldAutoResumeOrphan({ ...base, attempts: [cut('2026-12-17T02:40:00Z'), cut('2026-12-17T02:45:00Z'), cut('2026-12-17T02:50:00Z')] }, now, false), false, '3번째로 끊기면 멈춤');
  assert.equal(shouldAutoResumeOrphan({ ...base, workerMode: 'queue', attempts: [cut('2026-12-17T02:50:00Z')] } as Task, now, false), false);

  // The store turns a task of a dead process into that failure.
  const root = tmpDir('orphan');
  try {
    const store = new StateStore(root);
    const worker = { ...queueWorker('w'), mode: 'cli', cliConfig: { command: 'claude', args: [] } } as never;
    const created = await store.createTask({ title: 't', instruction: 'x', worker });
    await store.claimNextPending('w', { pid: 99_999_999, host: 'extension', startedAt: new Date().toISOString() });
    assert.deepEqual(await store.recoverOrphans(), [created.id]);
    const task = (await store.getTask(created.id))!;
    assert.equal(task.result?.failureReason, ORPHAN_REASON);
    assert.equal(shouldAutoResumeOrphan(task, Date.now(), false), true);
  } finally {
    rmDir(root);
  }
});

test('초기화: 작업·잠금·멈춤을 지우고, 진행 중이던 목표는 대기열로 (목표까지 지우기도 가능)', async () => {
  const root = tmpDir('reset');
  try {
    const store = new StateStore(root);
    const worker = { ...queueWorker('w'), mode: 'cli', cliConfig: { command: 'claude', args: [] } } as never;
    await store.createTask({ title: 't', instruction: 'x', worker });
    await store.acquireLocks('w', ['a.txt']);
    await store.setPaused(true, 'test');
    await store.updateState((st) => {
      addUserGoal(st, { title: '대기 목표', detail: '', priority: 'medium' });
      const running = addUserGoal(st, { title: '진행 중 목표', detail: '', priority: 'high' });
      running.status = 'in_progress';
      running.taskIds = ['T-old'];
      running.phases = [{ id: 'P1', title: 'p', goal: 'g', doneWhen: 'd', status: 'in_progress', taskIds: ['T-old'] }];
      const done = addUserGoal(st, { title: '끝난 목표', detail: '', priority: 'low' });
      done.status = 'done';
      st.backlog.push({ ...done, id: 'H-1', category: 'hook', status: 'proposed', title: '훅 제안' });
    });
    const cfg = { version: 1 as const, workers: [{ ...queueWorker('w'), mode: 'cli' } as never] };
    assert.equal(buildOfficeView(await store.readState(), cfg, { now: Date.now() }).agents[0].resume?.label, '전부 다시 시작');

    const report = await store.resetWork(false);
    assert.deepEqual(report, { tasks: 1, locks: 1, goals: 0, restarted: 1 });
    let st = await store.readState();
    assert.equal(st.tasks.length, 0);
    assert.equal(st.locks.length, 0);
    assert.equal(st.control.paused, false);
    const restarted = st.backlog.find((i) => i.title === '진행 중 목표')!;
    assert.equal(restarted.status, 'approved');
    assert.deepEqual([restarted.phases.length, restarted.taskIds.length], [0, 0]);
    assert.equal(st.backlog.find((i) => i.title === '끝난 목표')!.status, 'done', '끝난 목표는 그대로');
    assert.equal(hasOpenWork(st), true, '대기 중인 목표가 남음');

    assert.deepEqual(await store.resetWork(true), { tasks: 0, locks: 0, goals: 3, restarted: 0 });
    st = await store.readState();
    assert.deepEqual(st.backlog.map((i) => i.id), ['H-1'], '훅 제안은 목표가 아니라서 남김');
    assert.equal(hasOpenWork(st), false);

    await store.setPaused(true, 'test');
    const agents = buildOfficeView(await store.readState(), cfg, { now: Date.now() }).agents;
    assert.deepEqual(agents.map((a) => a.resume?.label), ['멈춤 풀기', '멈춤 풀기'], '남은 작업이 없으면 "멈춤 풀기"');
    assert.equal(agents[0].label, '멈춤 (남은 작업 없음)');
  } finally {
    rmDir(root);
  }
});
