import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';

/**
 * "Agent Teams 개선 요청서": work the team cannot do itself because it changes Agent Teams (this
 * extension's code, its team settings or permissions, its packaging). The team lead writes one
 * self-contained Markdown file per change, so the user can hand it to another AI coding tool.
 * Files live in .agent-team/change-requests/ (handled ones move to done/).
 */
export const CHANGE_REQUESTS_DIR = 'change-requests';
const DONE_DIR = 'done';
const MAX_OPEN = 20;

export interface ChangeRequestInput {
  title: string;
  /** Plain-language explanation for users who do not code. */
  plain: string;
  /** Background: what goes wrong today, and when. */
  problem: string;
  /** File paths with line numbers, task/goal IDs, error messages. */
  evidence: string[];
  /** What to change and how (technical). */
  change: string;
  /** Files expected to change (workspace-relative). */
  files: string[];
  doneWhen: string[];
  verify: string[];
  risk?: string;
  priority?: 'high' | 'medium' | 'low';
  /** Related goal / task IDs in the team's board. */
  related?: string[];
}

export interface ChangeRequestInfo {
  id: string;
  title: string;
  status: 'open' | 'done';
  priority: 'high' | 'medium' | 'low';
  createdAt: string;
  /** Workspace-relative path of the Markdown file. */
  file: string;
  plain?: string;
}

export class ChangeRequestError extends Error {}

export function changeRequestsDir(agentDir: string): string {
  return path.join(agentDir, CHANGE_REQUESTS_DIR);
}

/** True when the workspace is the Agent Teams extension's own repository. */
export function isAgentTeamsRepo(root: string): boolean {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name === 'vscode-agent-teams';
  } catch {
    return false;
  }
}

const normTitle = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();
const bullets = (items: string[], empty = '(없음)') => (items.length ? items.map((i) => `- ${i}`).join('\n') : empty);

export function renderChangeRequest(id: string, input: ChangeRequestInput, options: { createdAt: string; extensionRepo: boolean }): string {
  const priority = input.priority ?? 'medium';
  const day = options.createdAt.slice(0, 10);
  const forAi = options.extensionRepo
    ? [
        '- 이 저장소가 VS Code 확장프로그램 **Agent Teams**(`vscode-agent-teams`)의 소스입니다. 코드는 `src/`, 테스트는 `test/`에 있습니다.',
        '- 테스트: `npm test` · 형식 검사: `npm run typecheck` · 설치 파일 만들기: `npm run package`',
      ]
    : [
        '- 이 요청은 VS Code 확장프로그램 **Agent Teams**(`vscode-agent-teams`)를 고치는 일입니다. 이 워크스페이스에는 확장프로그램 소스가 없으니, Agent Teams 저장소에서 작업하세요. 이 문서의 파일 경로는 그 저장소 기준입니다.',
      ];
  return [
    '---',
    `id: ${id}`,
    `title: ${JSON.stringify(input.title)}`,
    'status: open',
    `priority: ${priority}`,
    `created: ${options.createdAt}`,
    ...(input.related?.length ? [`related: ${JSON.stringify(input.related)}`] : []),
    '---',
    '',
    `# ${id} ${input.title}`,
    '',
    '> 이 문서는 Agent Teams 팀(Copilot 팀장과 워커)이 직접 할 수 없는 **Agent Teams 자체의 수정**을 다른 AI 코딩 도구에 맡기기 위한 작업 요청서입니다. 이 문서만 읽고 작업할 수 있도록 썼습니다.',
    '',
    '## 쉽게 말하면',
    '',
    input.plain.trim(),
    '',
    '## 배경과 문제',
    '',
    input.problem.trim(),
    '',
    '## 근거',
    '',
    bullets(input.evidence),
    '',
    '## 바꿀 내용',
    '',
    input.change.trim(),
    '',
    '## 고칠 파일',
    '',
    bullets(input.files.map((f) => `\`${f}\``), '(작업하는 AI가 찾아서 정합니다)'),
    '',
    '## 완료 기준',
    '',
    input.doneWhen.map((d) => `- [ ] ${d}`).join('\n'),
    '',
    '## 확인 방법',
    '',
    bullets(input.verify),
    '',
    '## 위험·주의',
    '',
    input.risk?.trim() || '(특별히 없음)',
    '',
    '## 작업하는 AI에게',
    '',
    ...forAi,
    '- `.agent-team/` 폴더(팀의 상태·설정)는 이 문서가 요청하지 않는 한 고치지 마세요.',
    '- 끝나면 바뀐 파일, 테스트 결과, 남은 문제를 짧게 정리해 주세요.',
    `- 출처: Agent Teams 팀장이 ${day}에 작성${input.related?.length ? ` (관련: ${input.related.join(', ')})` : ''}`,
    '',
  ].join('\n');
}

function parseFrontMatter(text: string): Record<string, string> {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const out: Record<string, string> = {};
  for (const line of (m?.[1] ?? '').split(/\r?\n/)) {
    const kv = line.match(/^([a-z_]+):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return out;
}

function unquote(value: string | undefined): string {
  if (!value) return '';
  try {
    return value.startsWith('"') ? String(JSON.parse(value)) : value;
  } catch {
    return value;
  }
}

function plainOf(text: string): string | undefined {
  const m = text.match(/## 쉽게 말하면\r?\n\r?\n([\s\S]*?)\r?\n\r?\n## /);
  return m ? m[1].trim() : undefined;
}

async function readDir(dir: string, root: string, status: 'open' | 'done'): Promise<ChangeRequestInfo[]> {
  let names: string[];
  try {
    names = await fsp.readdir(dir);
  } catch {
    return [];
  }
  const out: ChangeRequestInfo[] = [];
  for (const name of names.filter((n) => /^CR-\d+.*\.md$/i.test(n))) {
    const full = path.join(dir, name);
    const text = await fsp.readFile(full, 'utf8').catch(() => '');
    const fm = parseFrontMatter(text);
    const priority = fm.priority === 'high' || fm.priority === 'low' ? fm.priority : 'medium';
    out.push({
      id: fm.id || name.replace(/\.md$/i, '').match(/^CR-\d+/i)![0].toUpperCase(),
      title: unquote(fm.title) || name,
      status,
      priority,
      createdAt: fm.created ?? '',
      file: path.relative(root, full).split(path.sep).join('/'),
      plain: plainOf(text),
    });
  }
  return out;
}

/** Open requests first (high priority first), then handled ones, newest first within each group. */
export async function listChangeRequests(root: string, agentDir: string): Promise<ChangeRequestInfo[]> {
  const dir = changeRequestsDir(agentDir);
  const rank = { high: 0, medium: 1, low: 2 };
  const open = (await readDir(dir, root, 'open')).sort((a, b) => rank[a.priority] - rank[b.priority] || b.createdAt.localeCompare(a.createdAt));
  const done = (await readDir(path.join(dir, DONE_DIR), root, 'done')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return [...open, ...done];
}

function nextId(existing: ChangeRequestInfo[]): string {
  const max = existing.reduce((m, r) => Math.max(m, Number(r.id.replace(/\D/g, '')) || 0), 0);
  return `CR-${String(max + 1).padStart(3, '0')}`;
}

function slug(title: string): string {
  return (
    title
      .replace(/[\\/:*?"<>|]/g, ' ')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'request'
  );
}

export async function writeChangeRequest(root: string, agentDir: string, input: ChangeRequestInput, now = new Date()): Promise<ChangeRequestInfo> {
  const title = input.title.trim();
  if (!title) {
    throw new ChangeRequestError('제목이 비어 있습니다.');
  }
  if (!input.doneWhen.length) {
    throw new ChangeRequestError('완료 기준(done_when)을 한 개 이상 적으세요. 다른 AI가 언제 끝난 것인지 알 수 있어야 합니다.');
  }
  const existing = await listChangeRequests(root, agentDir);
  const open = existing.filter((r) => r.status === 'open');
  const same = open.find((r) => normTitle(r.title) === normTitle(title));
  if (same) {
    throw new ChangeRequestError(`같은 제목의 개선 요청서가 이미 있습니다: ${same.id} (${same.file}). 새로 쓰지 마세요.`);
  }
  if (open.length >= MAX_OPEN) {
    throw new ChangeRequestError(`처리를 기다리는 개선 요청서가 이미 ${MAX_OPEN}개입니다. 사용자가 먼저 처리해야 합니다.`);
  }
  const dir = changeRequestsDir(agentDir);
  await fsp.mkdir(dir, { recursive: true });
  const createdAt = now.toISOString();
  const extensionRepo = isAgentTeamsRepo(root);
  let id = nextId(existing);
  for (let attempt = 0; attempt < 5; attempt++) {
    const file = path.join(dir, `${id}-${slug(title)}.md`);
    try {
      // 'wx': never overwrite a request another window wrote at the same moment.
      await fsp.writeFile(file, renderChangeRequest(id, { ...input, title }, { createdAt, extensionRepo }), { encoding: 'utf8', flag: 'wx' });
      return { id, title, status: 'open', priority: input.priority ?? 'medium', createdAt, file: path.relative(root, file).split(path.sep).join('/'), plain: input.plain.trim() };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      id = `CR-${String(Number(id.slice(3)) + 1).padStart(3, '0')}`;
    }
  }
  throw new ChangeRequestError('요청서 파일 이름을 정하지 못했습니다. 다시 시도하세요.');
}

/** Dashboard [처리 완료]: marks the request done and moves it to done/. */
export async function closeChangeRequest(root: string, agentDir: string, id: string): Promise<ChangeRequestInfo> {
  const request = (await listChangeRequests(root, agentDir)).find((r) => r.id === id && r.status === 'open');
  if (!request) {
    throw new ChangeRequestError(`처리할 개선 요청서 ${id}가 없습니다.`);
  }
  const from = path.join(root, request.file);
  const doneDir = path.join(changeRequestsDir(agentDir), DONE_DIR);
  await fsp.mkdir(doneDir, { recursive: true });
  const to = path.join(doneDir, path.basename(from));
  const text = await fsp.readFile(from, 'utf8');
  await fsp.writeFile(to, text.replace(/^status: open$/m, `status: done\ndone: ${new Date().toISOString()}`), 'utf8');
  await fsp.unlink(from);
  return { ...request, status: 'done', file: path.relative(root, to).split(path.sep).join('/') };
}
