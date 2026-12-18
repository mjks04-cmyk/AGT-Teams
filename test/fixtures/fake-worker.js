#!/usr/bin/env node
// Fake AI worker used by the tests. It imitates the JSON envelopes of Claude Code and Antigravity CLI.
//   node fake-worker.js --scenario <name> [-p <prompt>] [-r <session>] [--effort <x>] [--write <relpath>]
// Environment:
//   FAKE_ARGS_OUT    append every argv (JSON line) to this file
//   FAKE_PROMPT_OUT  write the received prompt (argument or stdin) to this file
//   FAKE_COUNTER     counter file for the flaky-env scenario
'use strict';
const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
function opt(name) {
  const i = argv.indexOf(name);
  return i !== -1 ? argv[i + 1] : undefined;
}
const scenario = opt('--scenario') || process.env.FAKE_SCENARIO || 'echo-ok';
const resumed = argv.includes('-r');
const writeFile = opt('--write');

if (process.env.FAKE_ARGS_OUT) {
  fs.appendFileSync(process.env.FAKE_ARGS_OUT, JSON.stringify(argv) + '\n');
}

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function out(obj) {
  process.stdout.write(JSON.stringify(obj));
}

function workerJson(status, summary, files) {
  return { status, summary, changed_files: files || [], notes: '' };
}

function claudeEnvelope(resultText, extra) {
  return Object.assign(
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 1234,
      num_turns: 2,
      result: resultText,
      session_id: 'claude-session-1',
      total_cost_usd: 0.0123,
      usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 50 },
    },
    extra || {},
  );
}

function main() {
  const promptArg = opt('-p');
  const prompt = promptArg !== undefined ? promptArg : readStdin();
  if (process.env.FAKE_PROMPT_OUT) {
    fs.writeFileSync(process.env.FAKE_PROMPT_OUT, prompt, 'utf8');
  }
  if (writeFile) {
    const target = path.resolve(process.cwd(), writeFile);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'written by fake worker ' + Date.now() + '\n');
  }
  const files = writeFile ? [writeFile] : ['src/core/a.ts'];

  switch (scenario) {
    case 'echo-ok':
    case 'echo-prompt':
      out(claudeEnvelope('작업을 마쳤습니다.\n```json\n' + JSON.stringify(workerJson('DONE', '요청한 작업 완료', files)) + '\n```'));
      return 0;
    case 'agy-ok':
      out({
        conversation_id: 'agy-conv-1',
        status: 'SUCCESS',
        response: '',
        structured_output: workerJson('DONE', 'agy 작업 완료', files),
        duration_seconds: 20.5,
        num_turns: 3,
        usage: { input_tokens: 2000, output_tokens: 300, thinking_tokens: 250, total_tokens: 2300 },
      });
      return 0;
    case 'env-error':
      out({ status: 'ERROR', error: 'Post "https://daily-cloudcode-pa.googleapis.com": tls: failed to verify certificate: x509: certificate signed by unknown authority', finished_reason: 'error' });
      return 1;
    case 'flaky-env': {
      const counter = process.env.FAKE_COUNTER;
      const n = counter && fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0;
      if (counter) fs.writeFileSync(counter, String(n + 1));
      if (n === 0) {
        out({ status: 'ERROR', error: 'dial tcp: ECONNRESET', finished_reason: 'error' });
        return 1;
      }
      out(claudeEnvelope(JSON.stringify(workerJson('DONE', '두 번째 시도에 성공', files))));
      return 0;
    }
    case 'denied':
      if (resumed) {
        out({ conversation_id: 'agy-conv-denied', status: 'SUCCESS', response: '', structured_output: workerJson('DONE', '명령 없이 완료', files), usage: { total_tokens: 100 } });
        return 0;
      }
      out({
        conversation_id: 'agy-conv-denied',
        status: 'SUCCESS',
        response: '',
        duration_seconds: 15,
        denied_actions: [{ display_name: 'Bash', action: 'run_command' }],
        usage: { total_tokens: 900 },
      });
      return 0;
    case 'text-only':
      out(claudeEnvelope('파일을 고쳤습니다. 끝!', { session_id: undefined }));
      return 0;
    case 'text-then-json':
      out(claudeEnvelope(resumed ? JSON.stringify(workerJson('DONE', '형식 맞춰 다시 보고', files)) : '파일을 고쳤습니다. 끝!'));
      return 0;
    case 'empty':
      return 0;
    case 'fail-report':
      out(claudeEnvelope(JSON.stringify(workerJson('FAILED', '요구사항이 서로 모순되어 진행할 수 없음'))));
      return 0;
    case 'crash':
      process.stderr.write('boom: unexpected failure\n');
      return 3;
    case 'stream-ok': {
      // Claude Code --output-format stream-json --verbose: one JSON event per line, "result" last.
      const lines = [
        { type: 'system', subtype: 'init', model: 'claude-sonnet-test', session_id: 'claude-session-s' },
        { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: path.join(process.cwd(), 'src', 'core', 'a.ts') } }] } },
        { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } },
        { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: 'five_hour', utilization: 0.42 } },
        { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] } },
        claudeEnvelope(JSON.stringify(workerJson('DONE', '스트림 작업 완료', files)), { session_id: 'claude-session-s' }),
      ];
      process.stdout.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
      return 0;
    }
    case 'quota':
    case 'quota-once': {
      if (scenario === 'quota-once') {
        const counter = process.env.FAKE_COUNTER;
        const n = counter && fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0;
        if (counter) fs.writeFileSync(counter, String(n + 1));
        if (n > 0) {
          out(claudeEnvelope(JSON.stringify(workerJson('DONE', '한도가 풀린 뒤 완료', files))));
          return 0;
        }
      }
      const reset = Math.floor(Date.now() / 1000) + 2 * 3600;
      out(claudeEnvelope('Claude AI usage limit reached|' + reset, { is_error: true, subtype: 'error_during_execution' }));
      return 1;
    }
    case 'stream-quota': {
      const lines = [
        { type: 'system', subtype: 'init', model: 'claude-sonnet-test', session_id: 'claude-session-q' },
        { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 5400, rateLimitType: 'five_hour', utilization: 1 } },
        claudeEnvelope("You've hit your limit · resets 3pm (Asia/Seoul)", { is_error: true, subtype: 'error_during_execution', session_id: 'claude-session-q' }),
      ];
      process.stdout.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
      return 1;
    }
    case 'slow':
      setTimeout(() => {
        out(claudeEnvelope(JSON.stringify(workerJson('DONE', '늦게 끝남'))));
        process.exit(0);
      }, 60000);
      return undefined;
    default:
      process.stderr.write('unknown scenario ' + scenario + '\n');
      return 2;
  }
}

const code = main();
if (code !== undefined) {
  process.exitCode = code;
}
