import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { buildInvocation, isAppAlias, knownLocations, parseNpmCmdShim, resolveCommand, runCliWorker, runProcess } from '../src/mcp/cliRunner';
import { StateStore } from '../src/shared/stateStore';
import { FAKE_WORKER, cliWorker, rmDir, tmpDir } from './helpers';

const IS_WIN = process.platform === 'win32';
const TRICKY = '줄1\n줄2 "따옴표" & | < > ^ % ! $HOME `백틱` (괄호) 100%';

test('알려진 위치: 가장 최신 버전의 Claude Code 확장 안 claude.exe를 고름', () => {
  const home = tmpDir('home');
  try {
    const exe = IS_WIN ? 'claude.exe' : 'claude';
    for (const v of ['2.1.9', '2.1.336', '2.1.40']) {
      const dir = path.join(home, '.vscode', 'extensions', `anthropic.claude-code-${v}-win32-x64`, 'resources', 'native-binary');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, exe), '');
      if (!IS_WIN) fs.chmodSync(path.join(dir, exe), 0o755);
    }
    const list = knownLocations('claude', home);
    assert.ok(list[0].includes('2.1.336'), list[0]);
    const resolved = resolveCommand('claude', { env: { PATH: '' }, homeDir: home });
    assert.equal(resolved?.source, 'known-location');
    assert.ok(resolved?.path.includes('2.1.336'));
    assert.equal(resolveCommand('definitely-not-a-real-program-xyz', { env: { PATH: '' }, homeDir: home }), undefined);
  } finally {
    rmDir(home);
  }
});

test('npm .cmd shim을 해석해서 node로 직접 실행 (특수문자/줄바꿈 안전)', { skip: !IS_WIN }, async () => {
  const dir = tmpDir('shim');
  try {
    fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'cli.js'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
    fs.writeFileSync(
      path.join(dir, 'tool.cmd'),
      '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\pkg\\cli.js" %*\r\n',
    );
    const shim = parseNpmCmdShim(path.join(dir, 'tool.cmd'));
    assert.ok(shim?.script.endsWith(path.join('node_modules', 'pkg', 'cli.js')));
    const resolved = resolveCommand('tool', { env: { PATH: dir, PATHEXT: '.EXE;.CMD' } });
    assert.equal(resolved?.kind, 'node-script');
    const inv = buildInvocation(resolved!, ['-p', TRICKY]);
    const res = await runProcess({ file: inv.file, args: inv.args, cwd: dir, env: { ...process.env, ...inv.launchEnv }, timeoutMs: 15000 });
    assert.deepEqual(JSON.parse(res.stdout), ['-p', TRICKY]);
  } finally {
    rmDir(dir);
  }
});

test('shim이 아닌 .cmd는 cmd.exe 이스케이프로 실행 (명령 주입 없음)', { skip: !IS_WIN }, async () => {
  const dir = tmpDir('cmd');
  try {
    const echo = path.join(dir, 'echo.js');
    fs.writeFileSync(echo, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
    fs.writeFileSync(path.join(dir, 'plain.cmd'), `@echo off\r\n"${process.execPath}" "${echo}" %*\r\n`);
    const resolved = resolveCommand(path.join(dir, 'plain.cmd'));
    assert.equal(resolved?.kind, 'cmd-shell');
    const marker = path.join(dir, 'pwned.txt');
    const evil = `a" & echo pwned > "${marker}" & "b`;
    const inv = buildInvocation(resolved!, ['--x', evil, '100% & ^ | < >']);
    const res = await runProcess({ file: inv.file, args: inv.args, cwd: dir, env: process.env, timeoutMs: 15000, windowsVerbatimArguments: inv.windowsVerbatimArguments });
    assert.deepEqual(JSON.parse(res.stdout), ['--x', evil, '100% & ^ | < >']);
    assert.equal(fs.existsSync(marker), false, '주입된 명령이 실행되면 안 됩니다');
    const multi = buildInvocation(resolved!, ['줄1\n줄2']);
    assert.equal(multi.warnings.length, 1);
  } finally {
    rmDir(dir);
  }
});

test('runCliWorker: 성공, 비용/세션, 로그 파일, 특수문자 프롬프트 전달', async () => {
  const root = tmpDir('run');
  try {
    const store = new StateStore(root);
    const worker = cliWorker('w', 'echo-prompt');
    const task = await store.createTask({ title: 't', instruction: 'x', worker });
    const promptOut = path.join(root, 'prompt.txt');
    const logFile = path.join(store.logsDir, 'run.log');
    process.env.FAKE_PROMPT_OUT = promptOut;
    const outcome = await runCliWorker({ worker, task, store, prompt: TRICKY, logFile }).finally(() => delete process.env.FAKE_PROMPT_OUT);
    assert.equal(outcome.kind, 'DONE');
    assert.equal(outcome.parsed.sessionId, 'claude-session-1');
    assert.equal(outcome.parsed.costUsd, 0.0123);
    assert.equal(fs.readFileSync(promptOut, 'utf8'), TRICKY);
    assert.match(fs.readFileSync(logFile, 'utf8'), /판정: DONE/);
  } finally {
    rmDir(root);
  }
});

test('runCliWorker: {{prompt}}가 없으면 stdin으로 전달, effort/resume 인자 확장', async () => {
  const root = tmpDir('stdin');
  try {
    const store = new StateStore(root);
    const argsOut = path.join(root, 'args.jsonl');
    const promptOut = path.join(root, 'prompt.txt');
    const worker = cliWorker('w', 'echo-ok', {
      cliConfig: {
        command: process.execPath,
        args: [FAKE_WORKER, '--scenario', 'echo-prompt'],
        env: { FAKE_ARGS_OUT: argsOut, FAKE_PROMPT_OUT: promptOut },
        resumeArgs: ['-r', '{{session_id}}'],
        effortArgs: ['--effort', '{{effort}}'],
      },
    });
    const task = await store.createTask({ title: 't', instruction: 'x', worker });
    const outcome = await runCliWorker({
      worker,
      task,
      store,
      prompt: '표준입력 프롬프트',
      extraArgs: ['-r', '{{session_id}}', '--effort', '{{effort}}'],
      sessionId: 'S-1',
      effort: 'low',
      logFile: path.join(store.logsDir, 'x.log'),
    });
    assert.equal(outcome.kind, 'DONE');
    assert.equal(fs.readFileSync(promptOut, 'utf8'), '표준입력 프롬프트');
    const args = JSON.parse(fs.readFileSync(argsOut, 'utf8').trim());
    assert.deepEqual(args.slice(-4), ['-r', 'S-1', '--effort', 'low']);
  } finally {
    rmDir(root);
  }
});

test('runCliWorker: 시간 초과 시 프로세스 트리 종료 → TIMEOUT', async () => {
  const root = tmpDir('timeout');
  try {
    const store = new StateStore(root);
    const worker = cliWorker('w', 'slow', { cliConfig: { command: process.execPath, args: [FAKE_WORKER, '--scenario', 'slow'], timeoutMs: 1500 } });
    const task = await store.createTask({ title: 't', instruction: 'x', worker });
    const started = Date.now();
    const outcome = await runCliWorker({ worker, task, store, prompt: 'p', logFile: path.join(store.logsDir, 't.log') });
    assert.equal(outcome.kind, 'TIMEOUT');
    assert.ok(Date.now() - started < 15000);
  } finally {
    rmDir(root);
  }
});

test('runCliWorker: 프로그램이 없으면 NOT_AVAILABLE', async () => {
  const root = tmpDir('missing');
  try {
    const store = new StateStore(root);
    const worker = cliWorker('w', 'x', { cliConfig: { command: 'no-such-program-abc', args: [] } });
    const task = await store.createTask({ title: 't', instruction: 'x', worker });
    const outcome = await runCliWorker({ worker, task, store, prompt: 'p', logFile: path.join(store.logsDir, 'm.log') });
    assert.equal(outcome.kind, 'NOT_AVAILABLE');
  } finally {
    rmDir(root);
  }
});

let hasGit = true;
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  hasGit = false;
}

test('git 변경 검증: 워커가 보고하지 않은 파일도 실제 변경으로 잡아냄', { skip: !hasGit }, async () => {
  const root = tmpDir('git');
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    fs.writeFileSync(path.join(root, 'dirty.txt'), 'before');
    const store = new StateStore(root);
    const worker = cliWorker('w', 'echo-ok', {}, ['--write', 'src/new-file.ts']);
    const task = await store.createTask({ title: 't', instruction: 'x', worker });
    const outcome = await runCliWorker({ worker, task, store, prompt: 'p', logFile: path.join(store.logsDir, 'g.log'), verifyWithGit: true });
    assert.equal(outcome.kind, 'DONE');
    assert.equal(outcome.verifiedByGit, true);
    assert.deepEqual(outcome.changedFiles, ['src/new-file.ts'], '이미 있던 변경(dirty.txt)과 .agent-team은 제외');
  } finally {
    rmDir(root);
  }
});

test('git 변경 검증: 워크스페이스가 저장소의 하위 폴더여도 워크스페이스 기준 경로', { skip: !hasGit }, async () => {
  const repo = tmpDir('gitsub');
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    const root = path.join(repo, 'packages', 'app');
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(repo, 'outside.txt'), 'not in workspace');
    const store = new StateStore(root);
    const worker = cliWorker('w', 'echo-ok', {}, ['--write', 'lib/x.ts']);
    const task = await store.createTask({ title: 't', instruction: 'x', worker });
    const outcome = await runCliWorker({ worker, task, store, prompt: 'p', logFile: path.join(store.logsDir, 's.log'), verifyWithGit: true });
    assert.equal(outcome.verifiedByGit, true);
    assert.deepEqual(outcome.changedFiles, ['lib/x.ts']);
  } finally {
    rmDir(repo);
  }
});

// Windows app execution aliases (py.exe in %LOCALAPPDATA%MicrosoftWindowsApps): fs.stat cannot open them.
const APPS_DIR = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps') : '';
const PY_ALIAS = APPS_DIR && path.join(APPS_DIR, 'py.exe');
const hasPyAlias = process.platform === 'win32' && !!PY_ALIAS && (() => { try { return fs.lstatSync(PY_ALIAS).isSymbolicLink(); } catch { return false; } })();

test('윈도우 앱 실행 별칭(py.exe)도 프로그램으로 찾아 실행함', { skip: hasPyAlias ? false : '이 PC에 py.exe 앱 별칭이 없음' }, async () => {
  assert.equal(isAppAlias(PY_ALIAS), true);
  const resolved = resolveCommand('py', { env: { PATH: APPS_DIR, PATHEXT: '.EXE' } });
  assert.ok(resolved, 'py를 찾음');
  assert.equal(resolved!.path.toLowerCase(), PY_ALIAS.toLowerCase());
  assert.equal(resolved!.kind, 'direct');
  const inv = buildInvocation(resolved!, ['-c', 'print(6*7)']);
  const run = await runProcess({ file: inv.file, args: inv.args, cwd: process.cwd(), env: process.env, timeoutMs: 30_000 });
  assert.equal(run.stdout.trim(), '42', '실제로 실행됨');
});

test('스토어 python 자리표시자는 건너뜀 (진짜 파이썬을 계속 찾음)', { skip: process.platform === 'win32' && APPS_DIR ? false : '윈도우 전용' }, () => {
  const stub = path.join(APPS_DIR, 'python.exe');
  let target = '';
  try { target = fs.readlinkSync(stub); } catch { /* missing or not readable */ }
  if (!/AppInstallerPythonRedirector/i.test(target)) {
    return; // no Store placeholder on this PC: nothing to skip
  }
  assert.equal(isAppAlias(stub), false);
  assert.equal(resolveCommand('python', { env: { PATH: APPS_DIR, PATHEXT: '.EXE' } }), undefined, '자리표시자만 있으면 못 찾은 것으로 봄');
});
