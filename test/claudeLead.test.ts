import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { buildLeadArgs, buildLeadMcpConfig, ClaudeLead, leadEnv, leadSystemPrompt, LEAD_SERVER_NAME, userMessageFor } from '../src/chat/claudeLead';
import { DEFER_CLI_ENV } from '../src/mcp/dispatcher';
import type { ProcessOptions, ProcessResult } from '../src/mcp/cliRunner';
import { StateStore } from '../src/shared/stateStore';
import { planWake, DEFAULT_WAKE_SETTINGS } from '../src/shared/wakePlan';
import { buildSetupConfig, SetupError, topLevelFolders } from '../src/shared/teamSetup';
import { buildDefaultWorkersConfig } from '../src/shared/templates';
import { rmDir, tmpDir, writeConfig, cliWorker } from './helpers';

function argAfter(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
}

test('Claude 팀장 인자: 읽기 도구만, 수정·명령 도구 차단, 모델·추론·대화 이어가기', () => {
  const args = buildLeadArgs({ rulesFile: 'r.md', mcpConfigFile: 'm.json', model: 'sonnet', effort: 'none', sessionId: 'abc' });
  assert.equal(argAfter(args, '--tools'), 'Read,Grep,Glob');
  assert.equal(argAfter(args, '--allowedTools'), `mcp__${LEAD_SERVER_NAME},Read,Grep,Glob`);
  for (const blocked of ['Edit', 'Write', 'Bash', 'PowerShell']) {
    assert.ok(argAfter(args, '--disallowedTools')!.split(',').includes(blocked), blocked);
  }
  assert.ok(args.includes('--strict-mcp-config'));
  assert.equal(argAfter(args, '--append-system-prompt-file'), 'r.md');
  assert.equal(argAfter(args, '--model'), 'sonnet');
  assert.equal(argAfter(args, '--effort'), 'low', 'none은 Claude Code가 받는 가장 낮은 값으로');
  assert.equal(argAfter(args, '--resume'), 'abc');
  assert.ok(!args.includes('--dangerously-skip-permissions'));
  const fresh = buildLeadArgs({ rulesFile: 'r.md', mcpConfigFile: 'm.json' });
  assert.ok(!fresh.includes('--resume') && !fresh.includes('--model') && !fresh.includes('--effort'));
});

test('Claude 팀장 MCP 설정: Agent Teams 서버만, CLI 작업은 확장에 넘기는 표시', () => {
  const config = buildLeadMcpConfig({ command: 'code.exe', args: ['server.js'], env: { ELECTRON_RUN_AS_NODE: '1' } }, 'C:/proj') as {
    mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
  };
  assert.deepEqual(Object.keys(config.mcpServers), [LEAD_SERVER_NAME]);
  const server = config.mcpServers[LEAD_SERVER_NAME];
  assert.equal(server.env[DEFER_CLI_ENV], '1');
  assert.equal(server.env.AGENT_TEAM_WORKSPACE, 'C:/proj');
  assert.equal(server.env.ELECTRON_RUN_AS_NODE, '1');
  const env = leadEnv({ ELECTRON_RUN_AS_NODE: '1', CLAUDECODE: '1', PATH: 'x' });
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(env.CLAUDECODE, undefined);
  assert.equal(env.PATH, 'x');
  assert.ok(Number(env.MCP_TOOL_TIMEOUT) >= 600_000, 'wait_for_task(최대 600초)보다 길게');
});

test('Claude 팀장 규칙: 오케스트레이터 규칙 + 백그라운드 실행 안내', () => {
  const prompt = leadSystemPrompt(30);
  assert.match(prompt, /agent-teams-rules: v\d+/);
  assert.match(prompt, /Claude Code 팀장으로 실행될 때/);
  assert.match(prompt, /최대 30분/);
  assert.match(userMessageFor(['로그인 고쳐 줘'], undefined), /^\[사용자 메시지\][\s\S]*로그인 고쳐 줘[\s\S]*비개발자/);
});

function streamResult(sessionId: string, text: string, cost: number, isError = false): string {
  return [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId, model: 'claude-sonnet' }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: `mcp__${LEAD_SERVER_NAME}__dispatch_task`, input: {} }] } }),
    JSON.stringify({ type: 'result', subtype: isError ? 'error_during_execution' : 'success', is_error: isError, result: text, session_id: sessionId, total_cost_usd: cost }),
    '',
  ].join('\n');
}

async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) {
      throw new Error('시간 초과');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

function proc(stdout: string, extra: Partial<ProcessResult> = {}): ProcessResult {
  return { exitCode: 0, signal: null, stdout, stderr: '', timedOut: false, aborted: false, durationMs: 1200, ...extra };
}

test('Claude 팀장 실행: 보고·비용·대화 기록, 다음 실행은 이어서, 새 대화는 끊기', async () => {
  const root = tmpDir('lead');
  try {
    writeConfig(root, [cliWorker('c', 'echo-ok')]);
    const store = new StateStore(root);
    await store.ensureConfig();
    const calls: ProcessOptions[] = [];
    const lead = new ClaudeLead({
      store,
      log: () => undefined,
      onChange: () => undefined,
      command: process.execPath,
      server: () => ({ command: 'node', args: ['server.js'], env: {} }),
      runProcess: async (o) => {
        calls.push(o);
        o.onStdout?.(Buffer.from(streamResult('sess-1', calls.length === 1 ? '목표를 2단계로 나눠 맡겼습니다.' : '두 번째 보고', 0.05)));
        return proc(streamResult('sess-1', calls.length === 1 ? '목표를 2단계로 나눠 맡겼습니다.' : '두 번째 보고', 0.05));
      },
    });
    assert.equal(await lead.sendUser('로그인 기능 추가해 줘'), 'started');
    assert.equal(lead.isRunning(), true);
    await lead.idle();
    let record = await lead.read();
    assert.equal(record.sessionId, 'sess-1');
    assert.deepEqual(record.messages.map((m) => m.from), ['user', 'lead']);
    assert.equal(record.messages[1].text, '목표를 2단계로 나눠 맡겼습니다.');
    assert.equal(record.messages[1].costUsd, 0.05);
    assert.equal(record.running, undefined);
    assert.match(String(calls[0].stdin), /\[사용자 메시지\][\s\S]*로그인 기능 추가해 줘/);
    assert.ok(!calls[0].args.includes('--resume'));
    const mcp = JSON.parse(fs.readFileSync(path.join(store.tmpDir, 'lead-mcp.json'), 'utf8'));
    assert.equal(mcp.mcpServers[LEAD_SERVER_NAME].env[DEFER_CLI_ENV], '1');
    assert.ok(fs.readFileSync(path.join(store.tmpDir, 'lead-rules.md'), 'utf8').includes('Claude Code 팀장으로 실행될 때'));
    const signal = await lead.signal();
    assert.equal(signal.state, 'idle');
    assert.ok(signal.since);

    await lead.start({ kind: 'wake', text: '자동 이어가기 메시지', display: '자동 이어가기: 결과 검토', label: '결과 검토' });
    await lead.idle();
    assert.equal(argAfter(calls[1].args, '--resume'), 'sess-1', '같은 대화를 이어서');
    record = await lead.read();
    assert.ok(record.cost && Math.abs(record.cost.usd - 0.1) < 1e-9, '오늘 비용 누적');

    await lead.start({ kind: 'wake', text: '다음 단계', label: '다음 단계', newSession: true });
    await lead.idle();
    assert.ok(!calls[2].args.includes('--resume'), '단계가 바뀌면 새 대화');
  } finally {
    rmDir(root);
  }
});

test('Claude 팀장: 일하는 중 보낸 메시지는 대기했다가 끝나면 한 번에 전달, 멈추기', async () => {
  const root = tmpDir('lead-queue');
  try {
    writeConfig(root, [cliWorker('c', 'echo-ok')]);
    const store = new StateStore(root);
    const calls: ProcessOptions[] = [];
    let release: () => void = () => undefined;
    const lead = new ClaudeLead({
      store,
      log: () => undefined,
      onChange: () => undefined,
      command: process.execPath,
      server: () => ({ command: 'node', args: ['server.js'], env: {} }),
      runProcess: (o) => {
        calls.push(o);
        if (calls.length === 1) {
          return new Promise((resolve) => {
            release = () => resolve(proc(streamResult('s', '첫 보고', 0.01)));
          });
        }
        if (calls.length === 2) {
          return new Promise((resolve) => {
            o.signal?.addEventListener('abort', () => resolve(proc('', { aborted: true, exitCode: null })));
          });
        }
        return Promise.resolve(proc(streamResult('s', '끝', 0.01)));
      },
    });
    await lead.sendUser('첫 지시');
    assert.equal(await lead.sendUser('추가 지시 A'), 'queued');
    assert.equal(await lead.sendUser('추가 지시 B'), 'queued');
    await until(() => calls.length === 1);
    release();
    await until(() => calls.length === 2);
    assert.equal(calls.length, 2, '대기 메시지를 한 번에 보냄');
    assert.match(String(calls[1].stdin), /1\. 추가 지시 A[\s\S]*2\. 추가 지시 B/);
    assert.equal(lead.stop(), true);
    await lead.idle();
    const record = await lead.read();
    const last = record.messages[record.messages.length - 1];
    assert.equal(last.from, 'note');
    assert.match(last.text, /멈췄습니다/);
    assert.equal(record.messages.filter((m) => m.from === 'user').length, 3, '대기 메시지는 한 번만 기록');
  } finally {
    rmDir(root);
  }
});

test('Claude 팀장: 사용 한도에 걸리면 휴식 시간을 기록하고 자동 깨우기는 쉼', async () => {
  const root = tmpDir('lead-quota');
  try {
    writeConfig(root, [cliWorker('c', 'echo-ok')]);
    const store = new StateStore(root);
    const lead = new ClaudeLead({
      store,
      log: () => undefined,
      onChange: () => undefined,
      command: process.execPath,
      server: () => ({ command: 'node', args: ['server.js'], env: {} }),
      runProcess: async () => proc(streamResult('s', "Claude AI usage limit reached|1999999999", 0, true), { exitCode: 1 }),
    });
    await lead.sendUser('검토해 줘');
    await lead.idle();
    assert.ok(await lead.pausedUntil(), '휴식 시간 기록');
    assert.equal(await lead.start({ kind: 'wake', text: '깨우기', label: '깨우기' }), 'paused');
    const record = await lead.read();
    assert.equal(record.messages[record.messages.length - 1].from, 'error');
  } finally {
    rmDir(root);
  }
});

test('자동 이어가기 문구: Claude Code 팀장일 때', () => {
  const root = tmpDir('lead-wake');
  try {
    const now = Date.now();
    const state = {
      tasks: [],
      locks: [],
      backlog: [],
      workerPauses: {},
      workerUsage: {},
      control: { paused: false },
      orchestrator: { calls: {} },
      autoContinue: { wakeTimes: [], wakesToday: 0, noProgressCount: 0 },
    } as unknown as Parameters<typeof planWake>[0];
    const settings = { ...DEFAULT_WAKE_SETTINGS, enabled: true };
    const working = planWake(state, settings, now, { state: 'working' }, 'claude-code');
    assert.equal(working.kind, 'wait');
    assert.match((working as { why: string }).why, /Claude Code/);
  } finally {
    rmDir(root);
  }
});

test('처음 설정: 고른 팀원만 켜고, 고쳐도 되는 곳은 전체 또는 고른 폴더', async () => {
  const all = buildSetupConfig({ lead: 'claude-code', workers: ['claude-code'], folders: [] });
  assert.equal(all.orchestrator?.engine, 'claude-code');
  assert.deepEqual(all.workers.filter((w) => w.enabled).map((w) => w.id), ['claude-code']);
  assert.ok(all.workers.every((w) => w.allowedPaths.length === 0), '전체 = 제한 없음');

  const some = buildSetupConfig({ lead: 'copilot', workers: ['claude-code', 'antigravity-chat'], folders: ['src', 'docs/'] });
  assert.equal(some.orchestrator?.engine, 'copilot');
  assert.deepEqual(some.workers.find((w) => w.id === 'claude-code')?.allowedPaths, ['src/**', 'docs/**']);
  assert.throws(() => buildSetupConfig({ lead: 'copilot', workers: [], folders: [] }), SetupError);
  assert.throws(() => buildSetupConfig({ lead: 'copilot', workers: ['claude-code'], folders: ['../밖'] }), SetupError);
  assert.throws(() => buildSetupConfig({ lead: 'copilot', workers: ['claude-code'], folders: ['C:/Windows'] }), SetupError);
  assert.ok(buildDefaultWorkersConfig().workers.every((w) => w.allowedPaths.length === 0), '기본값도 프로젝트 전체');

  const root = tmpDir('setup');
  try {
    for (const d of ['src', 'docs', 'node_modules', '.git', 'dist']) {
      fs.mkdirSync(path.join(root, d));
    }
    fs.writeFileSync(path.join(root, 'README.md'), '');
    assert.deepEqual(await topLevelFolders(root), ['docs', 'src']);
  } finally {
    rmDir(root);
  }
});
