import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { ChangeRequestError, closeChangeRequest, listChangeRequests, writeChangeRequest, type ChangeRequestInput } from '../src/shared/changeRequests';
import { rmDir, tmpDir } from './helpers';

const input = (title: string, extra: Partial<ChangeRequestInput> = {}): ChangeRequestInput => ({
  title,
  plain: 'py 명령을 못 찾는 문제를 고쳐요.',
  problem: 'resolveCommand가 WindowsApps 앱 실행 별칭을 파일로 보지 못함',
  evidence: ['src/mcp/cliRunner.ts:45 isFile', 'T-20261217-abc123 훅 실패'],
  change: 'stat 실패 시 lstat으로 앱 별칭인지 확인',
  files: ['src/mcp/cliRunner.ts'],
  doneWhen: ['훅 command "py"가 실행됨'],
  verify: ['npm test'],
  related: ['B-006'],
  ...extra,
});

test('개선 요청서: 다른 AI가 읽을 문서로 저장, 같은 제목은 막고, 처리 완료는 done으로', async () => {
  const root = tmpDir('cr');
  const agentDir = path.join(root, '.agent-team');
  try {
    const first = await writeChangeRequest(root, agentDir, input('py 명령 인식 고치기', { priority: 'high' }), new Date('2026-12-17T06:00:00Z'));
    assert.equal(first.id, 'CR-001');
    assert.match(first.file, /^\.agent-team\/change-requests\/CR-001-py-명령-인식-고치기\.md$/);
    const text = fs.readFileSync(path.join(root, first.file), 'utf8');
    for (const heading of ['## 쉽게 말하면', '## 배경과 문제', '## 근거', '## 바꿀 내용', '## 고칠 파일', '## 완료 기준', '## 확인 방법', '## 작업하는 AI에게']) {
      assert.ok(text.includes(heading), heading);
    }
    assert.match(text, /- \[ \] 훅 command "py"가 실행됨/);
    assert.match(text, /이 워크스페이스에는 확장프로그램 소스가 없으니/, '확장프로그램 저장소가 아니면 그렇게 안내');
    assert.match(text, /관련: B-006/);

    await assert.rejects(writeChangeRequest(root, agentDir, input('  PY 명령   인식 고치기 ')), ChangeRequestError, '같은 제목');
    await assert.rejects(writeChangeRequest(root, agentDir, input('완료 기준 없음', { doneWhen: [] })), ChangeRequestError);
    const second = await writeChangeRequest(root, agentDir, input('설치 파일 정리', { priority: 'low' }), new Date('2026-12-17T07:00:00Z'));
    assert.equal(second.id, 'CR-002');

    let list = await listChangeRequests(root, agentDir);
    assert.deepEqual(list.map((r) => [r.id, r.status, r.priority]), [['CR-001', 'open', 'high'], ['CR-002', 'open', 'low']]);
    assert.equal(list[0].title, 'py 명령 인식 고치기');
    assert.equal(list[0].plain, 'py 명령을 못 찾는 문제를 고쳐요.');

    const closed = await closeChangeRequest(root, agentDir, 'CR-001');
    assert.match(closed.file, /change-requests\/done\/CR-001/);
    assert.match(fs.readFileSync(path.join(root, closed.file), 'utf8'), /^status: done$/m);
    list = await listChangeRequests(root, agentDir);
    assert.deepEqual(list.map((r) => [r.id, r.status]), [['CR-002', 'open'], ['CR-001', 'done']]);
    await assert.rejects(closeChangeRequest(root, agentDir, 'CR-001'), ChangeRequestError, '이미 처리됨');
    const third = await writeChangeRequest(root, agentDir, input('py 명령 인식 고치기'));
    assert.equal(third.id, 'CR-003', '처리된 것과 같은 제목은 다시 쓸 수 있고, 번호는 이어짐');
  } finally {
    rmDir(root);
  }
});

test('개선 요청서: Agent Teams 저장소 안에서는 빌드·테스트 명령을 안내', async () => {
  const root = tmpDir('cr-repo');
  try {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'vscode-agent-teams' }));
    const r = await writeChangeRequest(root, path.join(root, '.agent-team'), input('테스트'));
    const text = fs.readFileSync(path.join(root, r.file), 'utf8');
    assert.match(text, /테스트: `npm test`/);
    assert.doesNotMatch(text, /소스가 없으니/);
  } finally {
    rmDir(root);
  }
});
