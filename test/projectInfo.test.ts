import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import {
  normalizePurpose,
  PURPOSE_BLOCK_END,
  PURPOSE_BLOCK_START,
  PurposeError,
  purposeOf,
  purposeSection,
  purposeWakeLine,
  syncPurposeToGuidelines,
  syncRulesAndPurpose,
  upsertPurposeBlock,
} from '../src/shared/projectInfo';
import { RULES_BLOCK_END, RULES_BLOCK_START, upsertRulesBlock } from '../src/shared/rules';
import { buildChatBrief, buildWorkerPrompt } from '../src/shared/templates';
import { WorkersConfigSchema, type Task } from '../src/shared/types';
import { rmDir, tmpDir } from './helpers';

const GUIDE = '# AI 에이전트 지침\n\n이 프로젝트에서 일하는 AI 에이전트를 위한 지침입니다.\n\n## 실행 환경\n\n- Windows\n';

test('프로젝트 목적: 설정에서 읽기와 정리', () => {
  assert.equal(purposeOf(undefined), '');
  assert.equal(purposeOf({}), '');
  assert.equal(purposeOf({ project: { purpose: 3 } }), '');
  assert.equal(purposeOf({ project: { purpose: '  예약 사이트  ' } }), '예약 사이트');
  assert.equal(normalizePurpose('  첫 줄   \r\n\r\n\r\n\r\n둘째 줄  '), '첫 줄\n\n둘째 줄');
  assert.equal(normalizePurpose(''), '');
  assert.throws(() => normalizePurpose('가'.repeat(2001)), PurposeError);
  assert.equal(normalizePurpose('가'.repeat(2000)).length, 2000);
  assert.equal(WorkersConfigSchema.safeParse({ workers: [], project: { purpose: '목적' } }).success, true);
  assert.equal(WorkersConfigSchema.safeParse({ workers: [], project: { purpose: '가'.repeat(2001) } }).success, false);
  assert.equal(WorkersConfigSchema.safeParse({ workers: [] }).success, true, '목적이 없어도 됨');
});

test('프로젝트 목적: 지침서 영역은 첫 섹션 앞에 넣고, 바꾸고, 비우면 원래대로', () => {
  const withBlock = upsertPurposeBlock(GUIDE, '예약 사이트를 만든다.');
  assert.ok(withBlock.startsWith('# AI 에이전트 지침\n\n이 프로젝트에서 일하는 AI 에이전트를 위한 지침입니다.\n\n' + PURPOSE_BLOCK_START));
  assert.ok(withBlock.includes(`예약 사이트를 만든다.\n${PURPOSE_BLOCK_END}\n\n## 실행 환경`));
  const changed = upsertPurposeBlock(withBlock, '바뀐 목적');
  assert.equal(changed.split(PURPOSE_BLOCK_START).length, 2, '영역은 하나만');
  assert.ok(changed.includes('바뀐 목적') && !changed.includes('예약 사이트를 만든다.'));
  assert.equal(upsertPurposeBlock(changed, ''), GUIDE, '비우면 원래 파일 그대로');
  assert.equal(upsertPurposeBlock(GUIDE, ''), GUIDE, '영역이 없으면 그대로');
  // Windows line endings are kept.
  const crlf = GUIDE.replace(/\n/g, '\r\n');
  const crlfBlock = upsertPurposeBlock(crlf, '목적\n둘째 줄');
  assert.ok(!/[^\r]\n/.test(crlfBlock), '모든 줄바꿈이 CRLF');
  assert.equal(upsertPurposeBlock(crlfBlock, ''), crlf);
  // No "## " section: appended. Empty file: block only.
  assert.equal(upsertPurposeBlock('# 제목\n', '목적'), `# 제목\n\n${upsertPurposeBlock('', '목적')}`);
  assert.ok(upsertPurposeBlock('', '목적').startsWith(PURPOSE_BLOCK_START));
  // The worker-rules block is untouched, and the purpose goes before it.
  const rulesBlock = `${RULES_BLOCK_START}\n## Agent Teams 워커 규칙 (자동 관리)\n\n- 규칙\n${RULES_BLOCK_END}`;
  const onlyRules = upsertRulesBlock('# 제목\n\n소개\n', rulesBlock);
  const both = upsertPurposeBlock(onlyRules, '목적');
  assert.ok(both.indexOf(PURPOSE_BLOCK_START) < both.indexOf(RULES_BLOCK_START));
  assert.ok(both.includes(rulesBlock));
  assert.equal(upsertPurposeBlock(both, ''), onlyRules);
});

test('프로젝트 목적: 이미 있는 지침서에만 똑같이 반영 (새로 만들지 않음)', async () => {
  const root = tmpDir('purpose');
  try {
    fs.writeFileSync(path.join(root, 'AGENTS.md'), GUIDE);
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), GUIDE);
    fs.mkdirSync(path.join(root, '.github'));
    fs.writeFileSync(path.join(root, '.github', 'copilot-instructions.md'), GUIDE);
    const first = await syncPurposeToGuidelines(root, '예약 사이트');
    assert.deepEqual(first.updated.sort(), ['.github/copilot-instructions.md', 'AGENTS.md', 'CLAUDE.md']);
    assert.ok(!fs.existsSync(path.join(root, 'GEMINI.md')), '없는 지침서는 만들지 않음');
    const texts = ['AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md'].map((f) => fs.readFileSync(path.join(root, f), 'utf8'));
    assert.ok(texts.every((t) => t === texts[0] && t.includes('예약 사이트')), '세 파일이 100% 같음');
    const again = await syncPurposeToGuidelines(root, '예약 사이트');
    assert.equal(again.updated.length, 0);
    assert.equal(again.unchanged.length, 3);
    await syncPurposeToGuidelines(root, '');
    assert.equal(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'), GUIDE, '지우면 원래대로');
  } finally {
    rmDir(root);
  }
});

test('프로젝트 목적: 워커 규칙 때문에 AGENTS.md가 새로 생겨도 목적 영역이 들어감', async () => {
  const root = tmpDir('purpose-rules');
  try {
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), upsertPurposeBlock(GUIDE, '예약 사이트'));
    const rule = { id: 'r1', workerId: '*', rule: '파이썬은 py로 실행', source: 'user', createdAt: '2026-12-17T00:00:00Z' } as never;
    const sync = await syncRulesAndPurpose(root, [rule], {}, '예약 사이트');
    assert.deepEqual(sync.created, ['AGENTS.md']);
    const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
    assert.ok(agents.includes(PURPOSE_BLOCK_START) && agents.includes('예약 사이트') && agents.includes('파이썬은 py로 실행'));
  } finally {
    rmDir(root);
  }
});

test('프로젝트 목적: 워커 지시서와 깨우기 메시지에 들어감', () => {
  const task = {
    id: 'T-1', title: '버튼', instruction: '버튼을 추가', status: 'PENDING', workerId: 'w', contextFiles: [], allowedPaths: [], attempts: [],
    createdAt: '2026-12-17T00:00:00Z', updatedAt: '2026-12-17T00:00:00Z',
  } as unknown as Task;
  const worker = { id: 'w', name: 'W', enabled: true, mode: 'cli', role: '', allowedPaths: [], fallbackWorkers: [] } as never;
  const withPurpose = buildWorkerPrompt(task, worker, { purpose: '예약 사이트를 만든다.' });
  assert.match(withPurpose, /## 프로젝트 목적 \(사용자가 적음\)\n예약 사이트를 만든다\./);
  assert.ok(withPurpose.indexOf('## 프로젝트 목적') > withPurpose.indexOf('버튼을 추가'), '지시사항 다음에');
  assert.ok(withPurpose.indexOf('## 프로젝트 목적') < withPurpose.indexOf('## 먼저 읽을 파일'));
  assert.doesNotMatch(buildWorkerPrompt(task, worker), /프로젝트 목적/, '목적이 없으면 기존과 같음');
  assert.doesNotMatch(buildWorkerPrompt(task, worker), /\n\n\n/, '빈 줄이 겹치지 않음');
  assert.match(buildChatBrief(task, worker, 'r.json', [], 'beginner', '예약 사이트'), /## 프로젝트 목적 \(사용자가 적음\)\n예약 사이트/);
  assert.doesNotMatch(buildChatBrief(task, worker, 'r.json'), /프로젝트 목적/);
  assert.equal(purposeSection(''), '');
  assert.equal(purposeWakeLine(''), '');
  const line = purposeWakeLine('가'.repeat(500));
  assert.ok(line.startsWith('프로젝트 목적: ') && line.includes('…') && line.length < 360, '깨우기 메시지에는 300자까지');
});
