import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { classifyRun, extractWorkerJson, parseWorkerOutput, type ProcessResult } from '../src/mcp/cliRunner';
import { DASHBOARD_CSS, DASHBOARD_SCRIPT } from '../src/webview/dashboardAssets';
import { OFFICE_CATALOG_SCRIPT } from '../src/webview/officeCatalog';
import { OFFICE_CHARACTERS_SCRIPT } from '../src/webview/officeCharacters';
import { OFFICE_THEMES_SCRIPT } from '../src/webview/officeThemes';
import { PIXEL_OFFICE_CSS, PIXEL_OFFICE_SCRIPT } from '../src/webview/pixelOffice';

function proc(partial: Partial<ProcessResult> = {}): ProcessResult {
  return { exitCode: 0, signal: null, stdout: '', stderr: '', timedOut: false, aborted: false, durationMs: 100, ...partial };
}

// Envelopes captured from real runs on this machine (trimmed).
const CLAUDE_OK = JSON.stringify({
  type: 'result',
  subtype: 'success',
  is_error: false,
  duration_ms: 8123,
  result: '```json\n{"status":"DONE","summary":"hello.txt 생성","changed_files":["hello.txt"],"notes":""}\n```',
  session_id: '6f1c-session',
  total_cost_usd: 0.0441,
  usage: { input_tokens: 4, cache_creation_input_tokens: 1200, cache_read_input_tokens: 44000, output_tokens: 120, output_tokens_details: { thinking_tokens: 30 } },
});
const AGY_OK = JSON.stringify({
  conversation_id: 'c-123',
  status: 'SUCCESS',
  response: '',
  structured_output: { status: 'DONE', summary: '여러 줄\n한국어 " & 그대로', changed_files: [], notes: '' },
  duration_seconds: 20.2,
  num_turns: 1,
  usage: { input_tokens: 9000, output_tokens: 1388, thinking_tokens: 1385, total_tokens: 10388 },
});
const AGY_DENIED = JSON.stringify({
  conversation_id: 'c-456',
  status: 'SUCCESS',
  response: '',
  duration_seconds: 16,
  num_turns: 2,
  denied_actions: [{ display_name: 'Bash', action: 'run_command' }],
  usage: { total_tokens: 1200 },
});
const AGY_X509 = JSON.stringify({
  status: 'ERROR',
  error: 'Post "https://daily-cloudcode-pa.googleapis.com/v1internal": tls: failed to verify certificate: x509: certificate signed by unknown authority',
  finished_reason: 'error',
});

test('Claude 성공 envelope: 코드블록 안 JSON, 세션, 비용, 토큰(캐시 포함)', () => {
  const p = parseWorkerOutput(CLAUDE_OK);
  assert.equal(p.output?.status, 'DONE');
  assert.deepEqual(p.output?.changed_files, ['hello.txt']);
  assert.equal(p.sessionId, '6f1c-session');
  assert.equal(p.costUsd, 0.0441);
  assert.equal(p.tokens?.input, 45204);
  assert.equal(p.tokens?.thinking, 30);
  assert.equal(classifyRun(proc({ stdout: CLAUDE_OK }), p, 1000).kind, 'DONE');
});

test('Antigravity 성공 envelope: structured_output 우선, conversation_id를 세션으로', () => {
  const p = parseWorkerOutput(AGY_OK);
  assert.equal(p.output?.summary, '여러 줄\n한국어 " & 그대로');
  assert.equal(p.sessionId, 'c-123');
  assert.equal(p.durationMs, 20200);
  assert.equal(p.tokens?.total, 10388);
});

test('조용한 실패(exit 0, SUCCESS, 빈 응답 + denied_actions) → PERMISSION_DENIED', () => {
  const p = parseWorkerOutput(AGY_DENIED);
  assert.equal(p.output, undefined);
  assert.deepEqual(p.denied, ['Bash']);
  const c = classifyRun(proc({ stdout: AGY_DENIED }), p, 1000);
  assert.equal(c.kind, 'PERMISSION_DENIED');
});

test('워커가 FAILED라고 했지만 도구가 거부된 기록이 있으면 PERMISSION_DENIED (실측: 8.3 경로 거부)', () => {
  const stdout = JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: '{"status":"FAILED","summary":"권한 확인 단계에서 막혔습니다.","changed_files":[],"notes":""}',
    session_id: 's-1',
    permission_denials: [{ tool_name: 'Write' }, { tool_name: 'Bash' }],
  });
  const p = parseWorkerOutput(stdout);
  assert.deepEqual(p.denied, ['Write', 'Bash']);
  const c = classifyRun(proc({ stdout }), p, 1000);
  assert.equal(c.kind, 'PERMISSION_DENIED');
  assert.match(c.message, /Write, Bash/);
});

test('x509 인증서 오류 → ENV_ERROR', () => {
  const p = parseWorkerOutput(AGY_X509);
  assert.ok(p.isError);
  assert.equal(classifyRun(proc({ exitCode: 1, stdout: AGY_X509 }), p, 1000).kind, 'ENV_ERROR');
});

test('실패 분류표 전 항목', () => {
  const empty = parseWorkerOutput('');
  const enoent = Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' });
  assert.equal(classifyRun(proc({ spawnError: enoent }), empty, 1000).kind, 'NOT_AVAILABLE');
  assert.equal(classifyRun(proc({ aborted: true }), empty, 1000).kind, 'CANCELLED');
  assert.equal(classifyRun(proc({ timedOut: true, exitCode: null }), empty, 60000).kind, 'TIMEOUT');
  assert.equal(classifyRun(proc(), empty, 1000).kind, 'EMPTY_RESPONSE');
  assert.equal(classifyRun(proc({ exitCode: 3, stderr: 'boom' }), empty, 1000).kind, 'CRASH');
  assert.equal(classifyRun(proc({ exitCode: 1, stderr: 'Error: not logged in. Please log in' }), empty, 1000).kind, 'ENV_ERROR');
  const failed = parseWorkerOutput('{"status":"FAILED","summary":"모순된 요구사항","changed_files":[]}');
  assert.equal(classifyRun(proc(), failed, 1000).kind, 'WORKER_FAILED');
  const text = parseWorkerOutput(JSON.stringify({ type: 'result', is_error: false, result: '그냥 말로 답함' }));
  assert.equal(classifyRun(proc(), text, 1000).kind, 'INVALID_OUTPUT');
  const claudeErr = parseWorkerOutput(JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, result: '' }));
  assert.equal(classifyRun(proc({ exitCode: 1 }), claudeErr, 1000).kind, 'CRASH');
});

test('extractWorkerJson: 그대로 / 코드블록 / 설명 속 마지막 객체 / 상태 별칭', () => {
  assert.equal(extractWorkerJson('{"status":"DONE","summary":"a","changed_files":[]}')?.summary, 'a');
  assert.equal(extractWorkerJson('설명\n```json\n{"status":"success","summary":"b"}\n```')?.status, 'DONE');
  const mixed = '먼저 {"x":1} 그리고 {"status":"완료","summary":"c {괄호} \\"따옴표\\"","changed_files":"one.ts"} 끝';
  const r = extractWorkerJson(mixed);
  assert.equal(r?.status, 'DONE');
  assert.equal(r?.summary, 'c {괄호} "따옴표"');
  assert.deepEqual(r?.changed_files, ['one.ts']);
  assert.equal(extractWorkerJson('JSON 없음'), undefined);
});

test('여러 줄 출력(로그 + 마지막 줄 envelope)도 파싱', () => {
  const p = parseWorkerOutput(`warning: something\n${AGY_OK}\n`);
  assert.equal(p.output?.status, 'DONE');
});

test('대시보드 웹뷰 스크립트 문법 검사', () => {
  assert.doesNotThrow(() => new Function(DASHBOARD_SCRIPT));
  assert.ok(!DASHBOARD_SCRIPT.includes('`'));
  assert.ok(DASHBOARD_CSS.includes('--vscode-'));
  assert.ok(!/style:\s*'/.test(DASHBOARD_SCRIPT), 'CSP 때문에 인라인 style 속성을 쓰면 안 됩니다');
});

test('팀 사무실(픽셀) 웹뷰 스크립트 문법 검사', () => {
  const all = [OFFICE_CATALOG_SCRIPT, OFFICE_THEMES_SCRIPT, OFFICE_CHARACTERS_SCRIPT, PIXEL_OFFICE_SCRIPT];
  for (const script of all) {
    assert.doesNotThrow(() => new Function(script));
    assert.ok(!script.includes('`'));
    assert.ok(!script.includes('${'));
    assert.ok(!/setAttribute\('style'/.test(script), 'CSP 때문에 style 속성을 직접 넣으면 안 됩니다');
  }
  assert.ok(!/setAttribute\('style'/.test(DASHBOARD_SCRIPT), 'CSP 때문에 style 속성을 직접 넣으면 안 됩니다');
  assert.ok(PIXEL_OFFICE_CSS.includes('image-rendering'));
});
