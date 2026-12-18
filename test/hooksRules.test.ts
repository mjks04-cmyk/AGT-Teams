import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { Dispatcher } from '../src/mcp/dispatcher';
import { runProcess } from '../src/mcp/cliRunner';
import { StateStore } from '../src/shared/stateStore';
import { applicableHooks, hookFromProposal } from '../src/shared/hooks';
import { RulesStore, RULES_BLOCK_START, syncGuidelineFiles, upsertRulesBlock, renderRulesBlock } from '../src/shared/rules';
import { buildChatBrief, buildOrchestratorAgentMd, buildWorkerPrompt, ORCHESTRATOR_RESTRICTED_TOOLS, ORCHESTRATOR_RULES_VERSION, orchestratorRulesVersion } from '../src/shared/templates';
import { enableReasoningEffort, qualifiedModelName, readAgentFrontmatter, readCustomModels, setReasoningEffort, updateAgentFrontmatter } from '../src/shared/copilotModels';
import { beginCheckpoint, createCheckpoint, listCheckpoints, previewRestore, restoreCheckpoint } from '../src/shared/checkpoints';
import type { HookConfig, Task, WorkersConfig } from '../src/shared/types';
import { cliWorker, noSleep, rmDir, tmpDir } from './helpers';

function writeFullConfig(root: string, config: WorkersConfig): void {
  fs.mkdirSync(path.join(root, '.agent-team'), { recursive: true });
  fs.writeFileSync(path.join(root, '.agent-team', 'workers.config.json'), JSON.stringify(config, null, 2));
}

const nodeHook = (id: string, code: number, extra: Partial<HookConfig> = {}): HookConfig => ({
  id,
  name: `훅 ${id}`,
  enabled: true,
  event: 'afterTask',
  command: process.execPath,
  args: ['-e', `console.log("hook ${id} ran for " + process.env.AGENT_TEAM_TASK_ID); process.exit(${code})`],
  workers: [],
  paths: [],
  ...extra,
});

// ----- hooks ------------------------------------------------------------------------------------

test('검증 훅 대상: 워커·바뀐 파일 조건', () => {
  const config = { version: 1, workers: [], hooks: [nodeHook('all', 0), nodeHook('only-b', 0, { workers: ['b'] }), nodeHook('docs', 0, { paths: ['docs/**'] }), nodeHook('off', 0, { enabled: false })] } as WorkersConfig;
  const t = (workerId: string, files: string[]) => ({ workerId, originalWorkerId: workerId, result: { summary: '', changedFiles: files } }) as unknown as Task;
  assert.deepEqual(applicableHooks(config, t('a', ['src/x.ts'])).map((h) => h.id), ['all']);
  assert.deepEqual(applicableHooks(config, t('b', ['docs/r.md'])).map((h) => h.id), ['all', 'only-b', 'docs']);
  const fromProposal = hookFromProposal({ target: 'agent-teams', name: 'Unit Tests', command: 'npm', args: ['test'] }, [{ ...nodeHook('unit-tests', 0) }]);
  assert.equal(fromProposal.id, 'unit-tests-2');
  assert.equal(fromProposal.command, 'npm');
});

test('작업이 끝나면 검증 훅 실행: 통과/실패가 checks에 기록되고, wait는 검사가 끝난 뒤 반환', async () => {
  const root = tmpDir('hooks');
  try {
    writeFullConfig(root, { version: 1, workers: [cliWorker('w', 'echo-ok')], hooks: [nodeHook('pass', 0), nodeHook('fail', 3)] });
    const store = new StateStore(root);
    const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, checkpoints: false });
    const created = await dispatcher.dispatchNew({ workerId: 'w', title: '훅 테스트', instruction: '무언가' });
    const task = (await dispatcher.waitFor(created.id, 60_000, { intervalMs: 100 })) as Task;
    assert.equal(task.status, 'DONE');
    assert.equal(task.checks?.status, 'failed');
    assert.deepEqual(task.checks?.results.map((r) => [r.hookId, r.ok, r.exitCode]), [
      ['pass', true, 0],
      ['fail', false, 3],
    ]);
    assert.match(task.checks!.results[1].outputTail ?? '', new RegExp(`hook fail ran for ${created.id}`));
    // re-run after the user fixes something
    await store.updateConfig((c) => {
      c.hooks = [nodeHook('pass', 0)];
    });
    await store.resetChecks(created.id);
    await dispatcher.runChecksFor(created.id);
    assert.equal((await store.getTask(created.id))?.checks?.status, 'passed');
  } finally {
    rmDir(root);
  }
});

test('검사 실패 후 후속 작업(followup)에는 실패 내용이 지시에 붙음', async () => {
  const root = tmpDir('hooks-followup');
  try {
    writeFullConfig(root, { version: 1, workers: [cliWorker('w', 'echo-ok')], hooks: [nodeHook('fail', 1)] });
    const store = new StateStore(root);
    const dispatcher = new Dispatcher({ store, host: 'mcp', sleep: noSleep, verifyWithGit: false, checkpoints: false });
    const first = await dispatcher.dispatchNew({ workerId: 'w', title: '첫 작업', instruction: '무언가' });
    await dispatcher.waitFor(first.id, 60_000, { intervalMs: 100 });
    const fix = await dispatcher.dispatchNew({ workerId: 'w', title: '수정', instruction: '고쳐 주세요', followupOf: first.id });
    assert.match(fix.instruction, /훅 fail/);
    await dispatcher.waitFor(fix.id, 60_000, { intervalMs: 100 });
  } finally {
    rmDir(root);
  }
});

// ----- worker rules ---------------------------------------------------------------------------------

test('워커 규칙: 파일이 깨지면 백업으로 되살리고, 백업도 없으면 덮어쓰지 않음', async () => {
  const root = tmpDir('rules-corrupt');
  try {
    const rules = new RulesStore(root);
    await rules.add({ workerId: '*', rule: '첫 규칙', source: 'user' });
    await rules.add({ workerId: '*', rule: '둘째 규칙', source: 'user' });
    assert.ok(fs.existsSync(rules.backupFile));
    fs.writeFileSync(rules.file, '{ 깨짐');
    assert.equal((await rules.list()).length, 1, '백업(첫 규칙)으로 읽음');
    await rules.add({ workerId: '*', rule: '셋째 규칙', source: 'user' });
    assert.equal((await rules.list()).length, 2);
    const dir = path.dirname(rules.file);
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('worker-rules.corrupt-')), '깨진 파일은 보관');

    fs.rmSync(rules.backupFile);
    fs.writeFileSync(rules.file, '{ 또 깨짐');
    await assert.rejects(rules.add({ workerId: '*', rule: '넷째', source: 'user' }), /손상/);
    assert.equal(fs.readFileSync(rules.file, 'utf8'), '{ 또 깨짐', '백업이 없으면 덮어쓰지 않음');
  } finally {
    rmDir(root);
  }
});

test('워커 규칙: 지시서에 들어가고, AGENTS.md는 만들고 다른 지침서는 있을 때만 블록 밖은 그대로 갱신', async () => {
  const root = tmpDir('rules');
  try {
    const rules = new RulesStore(root);
    await rules.add({ workerId: 'claude', rule: '수정 후 npm test 결과를 notes에 적는다', reason: '테스트 누락 반복', source: 'copilot' });
    const { rules: all } = await rules.add({ workerId: '*', rule: '허용 경로 밖 파일은 고치지 않는다', source: 'user' });
    assert.equal((await rules.rulesFor('claude')).length, 2);
    assert.equal((await rules.rulesFor('agy')).length, 1);
    await assert.rejects(rules.add({ workerId: 'x', rule: '   ', source: 'user' }));

    const worker = cliWorker('claude', 'echo-ok');
    const t = { id: 'T-1', title: 't', instruction: '지시', contextFiles: [], allowedPaths: [], attempts: [] } as unknown as Task;
    const prompt = buildWorkerPrompt(t, worker, { rules: await rules.rulesFor('claude') });
    assert.match(prompt, /반드시 지킬 규칙/);
    assert.match(prompt, /npm test 결과를 notes에/);
    assert.match(buildChatBrief(t, worker, '.agent-team/results/T-1.json', await rules.rulesFor('claude')), /허용 경로 밖 파일은/);

    const claudeMd = '# 내 지침\r\n\r\n직접 쓴 내용\r\n';
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), claudeMd);
    const report = await syncGuidelineFiles(root, all, { claude: 'Claude Code' });
    assert.deepEqual(report.created, ['AGENTS.md']);
    assert.deepEqual(report.updated, ['CLAUDE.md']);
    assert.equal(fs.existsSync(path.join(root, 'GEMINI.md')), false, '없는 지침서는 만들지 않음');
    const updated = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
    assert.ok(updated.startsWith(claudeMd.trimEnd()), '블록 밖 내용 보존');
    assert.ok(updated.includes(RULES_BLOCK_START));
    assert.ok(!/[^\r]\n/.test(updated), 'CRLF 유지');
    assert.equal(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8').includes('Claude Code (`claude`)'), true);
    // second sync with fewer rules replaces only the block
    const again = await syncGuidelineFiles(root, all.slice(1), {});
    assert.deepEqual(again.updated.sort(), ['AGENTS.md', 'CLAUDE.md']);
    const text = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
    assert.equal(text.split(RULES_BLOCK_START).length, 2, '블록은 하나만');
    assert.ok(!text.includes('npm test 결과'));
    assert.equal(upsertRulesBlock('a\n', renderRulesBlock([])).startsWith('a\n\n'), true);
  } finally {
    rmDir(root);
  }
});

// ----- Copilot custom models (chatLanguageModels.json) -------------------------------------------------------

test('사용자 지정 모델: 추론 강도 켜기·설정 — 백업 생성, 헤더 등 다른 내용 보존', async () => {
  const root = tmpDir('models');
  try {
    const file = path.join(root, 'chatLanguageModels.json');
    const original = [
      '[',
      '  {',
      '    "name": "제우스",',
      '    "vendor": "customendpoint",',
      '    "apiType": "messages",',
      '    // 회사 게이트웨이',
      '    "models": [',
      '      { "id": "work-opus", "name": "제우스 AI 고급 (Claude)", "url": "https://gw.example/v1", "requestHeaders": { "x-api-key": "SECRET-123" }, "toolCalling": true },',
      '      { "id": "work-fast", "name": "제우스 AI 빠름 (Gemini)", "toolCalling": true }',
      '    ]',
      '  }',
      ']',
    ].join('\r\n');
    fs.writeFileSync(file, original);
    const before = await readCustomModels(file);
    assert.deepEqual(before.map((m) => [m.id, m.effortLevels]), [['work-opus', undefined], ['work-fast', undefined]]);

    const { backup } = await enableReasoningEffort(file, 'work-opus', { group: '제우스' });
    assert.equal(fs.readFileSync(backup, 'utf8'), original, '백업은 원본 그대로');
    let text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes('"x-api-key": "SECRET-123"'), '인증 헤더 보존');
    assert.ok(text.includes('// 회사 게이트웨이'), '주석 보존');
    assert.ok(text.includes('\r\n'), 'CRLF 유지');
    let models = await readCustomModels(file);
    assert.deepEqual(models[0].effortLevels, ['low', 'medium', 'high']);
    assert.equal(models[1].effortLevels, undefined, '다른 모델은 그대로');

    await setReasoningEffort(file, 'work-opus', 'high');
    models = await readCustomModels(file);
    assert.equal(models[0].effort, 'high');
    await assert.rejects(setReasoningEffort(file, 'work-opus', 'max'), /지원하는 강도/);
    await assert.rejects(enableReasoningEffort(file, 'nope'), /찾지 못했습니다/);
    await setReasoningEffort(file, 'work-opus', undefined);
    assert.equal((await readCustomModels(file))[0].effort, undefined);
    text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes('SECRET-123'));
  } finally {
    rmDir(root);
  }
});

test('에이전트 파일 앞머리: model·tools 갱신, 본문·BOM 보존, 규칙 버전', () => {
  assert.equal(qualifiedModelName({ id: 'x', name: '제우스 AI 고급 (Claude)', vendor: 'customendpoint' }), '제우스 AI 고급 (Claude) (customendpoint)');
  assert.equal(qualifiedModelName({ id: 'gpt-5', name: 'GPT-5', vendor: 'copilot' }), 'GPT-5');
  const md = buildOrchestratorAgentMd({ restricted: true });
  assert.equal(orchestratorRulesVersion(md), ORCHESTRATOR_RULES_VERSION);
  assert.equal(orchestratorRulesVersion('# old rules'), 1);
  assert.deepEqual(readAgentFrontmatter(md).tools, ORCHESTRATOR_RESTRICTED_TOOLS);
  const withModel = updateAgentFrontmatter(md, { model: '제우스 AI 고급 (Claude) (customendpoint)' });
  assert.equal(readAgentFrontmatter(withModel).model, '제우스 AI 고급 (Claude) (customendpoint)');
  assert.ok(withModel.endsWith(md.slice(md.indexOf('# Agent Teams'))), '본문 그대로');
  const full = updateAgentFrontmatter(withModel, { tools: null });
  assert.equal(readAgentFrontmatter(full).tools, undefined);
  assert.equal(readAgentFrontmatter(full).model, '제우스 AI 고급 (Claude) (customendpoint)');
  const legacy = '﻿---\r\nname: Orchestrator\r\ntools:\r\n  - read\r\n  - "agent-teams/*"\r\n---\r\n# body\r\n';
  assert.deepEqual(readAgentFrontmatter(legacy).tools, ['read', 'agent-teams/*']);
  const changed = updateAgentFrontmatter(legacy, { model: 'GPT-5', tools: ['read'] });
  assert.ok(changed.startsWith('﻿---\r\n'));
  assert.ok(changed.endsWith('---\r\n# body\r\n'));
  assert.deepEqual(readAgentFrontmatter(changed), { model: 'GPT-5', tools: ['read'] });
  assert.equal(buildOrchestratorAgentMd({ restricted: false }).includes('tools:'), false);
});

// ----- git save points -----------------------------------------------------------------------------------------

test('git 저장점: 만들기 → 미리보기 → 되돌리기 (새 파일은 trash로)', async (t) => {
  const probe = await runProcess({ file: 'git', args: ['--version'], cwd: process.cwd(), env: process.env, timeoutMs: 10_000 });
  if (probe.exitCode !== 0) {
    t.skip('git이 없어 건너뜀');
    return;
  }
  const root = tmpDir('cp');
  try {
    await runProcess({ file: 'git', args: ['init', '-q'], cwd: root, env: process.env, timeoutMs: 30_000 });
    fs.writeFileSync(path.join(root, 'a.txt'), 'original\n');
    fs.mkdirSync(path.join(root, '.agent-team'), { recursive: true });
    fs.writeFileSync(path.join(root, '.agent-team', 'state.json'), '{}');
    const cp = await createCheckpoint(root, '테스트 저장점');
    assert.ok(cp);
    assert.equal((await listCheckpoints(root))[0].label, '테스트 저장점');
    fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n');
    fs.writeFileSync(path.join(root, 'b.txt'), 'new file\n');
    fs.writeFileSync(path.join(root, '.agent-team', 'state.json'), '{"changed":true}');
    const preview = await previewRestore(root, cp!.ref);
    assert.deepEqual(preview.restore, ['a.txt']);
    assert.deepEqual(preview.added, ['b.txt']);
    const result = await restoreCheckpoint(root, cp!.ref);
    assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'original\n');
    assert.equal(fs.existsSync(path.join(root, 'b.txt')), false);
    assert.ok(result.trashDir && fs.existsSync(path.join(result.trashDir, 'b.txt')), '새 파일은 지우지 않고 trash로');
    assert.equal(fs.readFileSync(path.join(root, '.agent-team', 'state.json'), 'utf8'), '{"changed":true}', '.agent-team은 건드리지 않음');
    const status = await runProcess({ file: 'git', args: ['status', '--porcelain'], cwd: root, env: process.env, timeoutMs: 30_000 });
    assert.ok(!status.stdout.includes('A '), '사용자의 git 인덱스는 그대로(스테이징 안 됨)');
  } finally {
    rmDir(root);
  }
});

test('git 저장점: 커밋이 있는 저장소에서 작업 전 상태를 먼저 찍고 저장은 나중에 끝냄', async (t) => {
  const probe = await runProcess({ file: 'git', args: ['--version'], cwd: process.cwd(), env: process.env, timeoutMs: 10_000 });
  if (probe.exitCode !== 0) {
    t.skip('git이 없어 건너뜀');
    return;
  }
  const root = tmpDir('cp2');
  const g = (args: string[]) =>
    runProcess({ file: 'git', args: ['-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], cwd: root, env: process.env, timeoutMs: 30_000 });
  try {
    await g(['init', '-q']);
    fs.writeFileSync(path.join(root, 'a.txt'), 'v1\n');
    fs.writeFileSync(path.join(root, 'keep.log'), 'tracked log\n');
    await g(['add', '-A']);
    await g(['commit', '-qm', 'first']);
    const head = (await g(['rev-parse', 'HEAD'])).stdout.trim();
    // keep.log is tracked but now ignored: it must still be in the save point.
    fs.writeFileSync(path.join(root, '.gitignore'), '*.log\n');
    fs.writeFileSync(path.join(root, 'a.txt'), 'before work\n');
    const { finished } = await beginCheckpoint(root, '작업 전');
    fs.writeFileSync(path.join(root, 'a.txt'), 'worker changed it\n');
    const cp = await finished;
    assert.ok(cp);
    assert.equal((await g(['show', `${cp!.ref}:a.txt`])).stdout, 'before work\n', '작업 시작 전 내용이 저장됨');
    assert.equal((await g(['show', `${cp!.ref}:keep.log`])).stdout, 'tracked log\n');
    assert.equal((await g(['rev-parse', `${cp!.ref}^`])).stdout.trim(), head, '부모는 현재 HEAD');
    assert.equal((await g(['rev-parse', 'HEAD'])).stdout.trim(), head, '사용자 브랜치는 그대로');
  } finally {
    rmDir(root);
  }
});
