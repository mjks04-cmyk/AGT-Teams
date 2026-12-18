import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'path';
import { findViolations, globToRegExp, isAllowed, isInsideRoot, matchesPattern, normalizeRelPath, overlapScore, pathsOverlap, staticPrefix } from '../src/shared/paths';

test('normalizeRelPath: 슬래시, ./, 끝 슬래시, 워크스페이스 절대경로', () => {
  assert.equal(normalizeRelPath('.\\src\\ui\\App.tsx'), 'src/ui/App.tsx');
  assert.equal(normalizeRelPath('./src//core/'), 'src/core');
  const root = path.resolve('/tmp/ws');
  assert.equal(normalizeRelPath(path.join(root, 'docs', 'a.md'), root), 'docs/a.md');
  assert.equal(normalizeRelPath(path.resolve('/elsewhere/x.txt'), root).endsWith('elsewhere/x.txt'), true);
});

test('glob 매칭: **, *, ?, {a,b}', () => {
  assert.ok(matchesPattern('src/ui/**', 'src/ui/a/b/c.tsx'));
  assert.ok(matchesPattern('src/ui/**', 'src/ui/x.tsx'));
  assert.ok(!matchesPattern('src/ui/**', 'src/core/x.ts'));
  assert.ok(matchesPattern('**/*.md', 'README.md'));
  assert.ok(matchesPattern('**/*.md', 'docs/guide/intro.md'));
  assert.ok(matchesPattern('src/*.ts', 'src/a.ts'));
  assert.ok(!matchesPattern('src/*.ts', 'src/deep/a.ts'));
  assert.ok(matchesPattern('src/?.ts', 'src/a.ts'));
  assert.ok(matchesPattern('src/{ui,api}/**', 'src/api/x.ts'));
  assert.ok(!matchesPattern('src/{ui,api}/**', 'src/core/x.ts'));
  assert.ok(globToRegExp('a.b/**').test('a.b/c'));
  assert.ok(!globToRegExp('a.b/**').test('axb/c'));
});

test('글롭이 아닌 경로는 파일 또는 폴더 접두사로 비교', () => {
  assert.ok(matchesPattern('docs', 'docs/a.md'));
  assert.ok(matchesPattern('docs/a.md', 'docs/a.md'));
  assert.ok(!matchesPattern('doc', 'docs/a.md'));
});

test('허용 경로: 빈 목록은 제한 없음, 위반 파일 찾기', () => {
  assert.ok(isAllowed('anything.ts', []));
  assert.deepEqual(findViolations(['src/ui/a.tsx', 'src/core/b.ts', 'docs/c.md'], ['src/ui/**', 'docs/**']), ['src/core/b.ts']);
});

test('허용 경로: ".."로 범위를 빠져나가는 경로는 위반', () => {
  assert.equal(normalizeRelPath('src/ui/../../secret.txt'), 'secret.txt');
  assert.equal(normalizeRelPath('src/ui/../../../secret.txt'), '../secret.txt');
  assert.equal(normalizeRelPath('src/ui/../core/a.ts'), 'src/core/a.ts');
  assert.equal(normalizeRelPath('./src/./ui/a.ts'), 'src/ui/a.ts');
  assert.ok(!isAllowed('src/ui/../../secret.txt', ['src/ui/**']));
  assert.ok(!isAllowed('src/ui/../../../secret.txt', []), '프로젝트 밖');
  assert.ok(!isAllowed('src/ui/../core/a.ts', ['src/ui/**']));
  assert.ok(isAllowed('src/ui/sub/../a.ts', ['src/ui/**']));
  assert.deepEqual(findViolations(['src/ui/a.ts', 'src/ui/../../x.ts'], ['src/ui/**']), ['src/ui/../../x.ts']);
});

test('허용 경로: 프로젝트 밖 파일은 제한이 없어도 위반, 명시한 바깥 경로만 허용', () => {
  assert.ok(!isAllowed('../other/a.ts', []));
  assert.ok(!isAllowed('C:/Windows/system.ini', []));
  assert.ok(!isAllowed('/etc/passwd', ['**']));
  assert.ok(isAllowed('../shared/a.ts', ['../shared/**']));
  assert.ok(!isAllowed('../secret/a.ts', ['../shared/**']));
});

test('isInsideRoot: 이름이 비슷한 옆 폴더는 바깥', () => {
  const root = path.resolve('/work/proj');
  assert.ok(isInsideRoot(root, 'src/a.ts'));
  assert.ok(isInsideRoot(root, path.join(root, '.agent-team', 'logs', 'x.log')));
  assert.ok(isInsideRoot(root, '..proj-notes.md'), '".."로 시작하는 파일 이름은 안쪽');
  assert.ok(!isInsideRoot(root, path.resolve('/work/proj-secret/a.txt')));
  assert.ok(!isInsideRoot(root, '../proj-secret/a.txt'));
  assert.ok(!isInsideRoot(root, '.'));
  assert.ok(isInsideRoot(root, '.', true));
});

test('staticPrefix와 락 겹침 판정', () => {
  assert.equal(staticPrefix('src/ui/**'), 'src/ui');
  assert.equal(staticPrefix('**/*.md'), '');
  assert.ok(pathsOverlap('src/ui', 'src/ui/a.tsx'));
  assert.ok(pathsOverlap('src/ui/**', 'src/ui/a.tsx'));
  assert.ok(pathsOverlap('src/**', 'src/ui/**'));
  assert.ok(!pathsOverlap('src/ui/**', 'src/core/**'));
  assert.ok(!pathsOverlap('src/ui/a.tsx', 'src/ui/b.tsx'));
  assert.ok(pathsOverlap('**/*.md', 'docs/a.md'));
});

test('overlapScore: 허용 경로가 많이 겹치는 워커가 높은 점수', () => {
  const task = ['src/ui/**', 'docs/**'];
  assert.equal(overlapScore(task, ['src/ui/**', 'docs/**']), 2);
  assert.equal(overlapScore(task, ['src/core/**']), 0);
  assert.equal(overlapScore([], ['src/**']), 0);
});
