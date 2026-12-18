import * as path from 'path';

const CASE_INSENSITIVE = process.platform === 'win32';

function fold(value: string): string {
  return CASE_INSENSITIVE ? value.toLowerCase() : value;
}

function same(a: string, b: string): boolean {
  return fold(a) === fold(b);
}

function startsWith(value: string, prefix: string): boolean {
  return fold(value).startsWith(fold(prefix));
}

/**
 * Normalizes a path to a workspace-relative POSIX form:
 * absolute paths inside the workspace become relative, backslashes become slashes,
 * leading "./" and trailing "/" are removed.
 */
export function normalizeRelPath(input: string, workspaceRoot?: string): string {
  let value = input.trim();
  if (workspaceRoot && path.isAbsolute(value)) {
    const rel = path.relative(workspaceRoot, value);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      value = rel;
    } else if (rel === '') {
      value = '.';
    }
  }
  value = value.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (/(^|\/)\.\.?(\/|$)/.test(value)) {
    // "src/ui/../../secret" must not slip past "src/ui/**": resolve "." and ".." segments first.
    value = path.posix.normalize(value);
  }
  while (value.startsWith('./')) {
    value = value.slice(2);
  }
  if (value.length > 1 && value.endsWith('/')) {
    value = value.replace(/\/+$/, '');
  }
  return value;
}

/**
 * True when `target` (absolute or relative to `root`) resolves to `root` itself or a path below it.
 * Unlike a plain startsWith, "C:\\proj-secret" is not inside "C:\\proj".
 */
export function isInsideRoot(root: string, target: string, allowRoot = false): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(root, target));
  if (rel === '') {
    return allowRoot;
  }
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function hasGlob(pattern: string): boolean {
  return /[*?{]/.test(pattern);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.+^$()|[\]\\]/g, '\\$&');
}

/** Converts a glob (`**`, `*`, `?`, `{a,b}`) to an anchored regular expression. */
export function globToRegExp(glob: string): RegExp {
  const g = normalizeRelPath(glob);
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        const atSegmentStart = i === 0 || g[i - 1] === '/';
        const followedBySlash = g[i + 2] === '/';
        if (atSegmentStart && followedBySlash) {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '{') {
      const close = g.indexOf('}', i);
      if (close === -1) {
        re += '\\{';
      } else {
        const options = g.slice(i + 1, close).split(',').map((part) => escapeRegExp(part).replace(/\*/g, '[^/]*'));
        re += `(?:${options.join('|')})`;
        i = close;
      }
    } else {
      re += escapeRegExp(c);
    }
  }
  return new RegExp(`^${re}$`, CASE_INSENSITIVE ? 'i' : '');
}

/** True when `file` is covered by `pattern` (a glob, a directory, or an exact file path). */
export function matchesPattern(pattern: string, file: string): boolean {
  const p = normalizeRelPath(pattern);
  const f = normalizeRelPath(file);
  if (p === '' || p === '.' || p === '**' || p === '**/*') {
    return true;
  }
  if (!hasGlob(p)) {
    return same(f, p) || startsWith(f, `${p}/`);
  }
  return globToRegExp(p).test(f);
}

/** True when a (normalized) path points outside the workspace: "../x", "/x" or "C:/x". */
export function isOutsideWorkspace(file: string): boolean {
  const f = normalizeRelPath(file);
  return f === '..' || f.startsWith('../') || /^(?:[a-zA-Z]:)?\//.test(f) || /^[a-zA-Z]:$/.test(f);
}

/**
 * An empty allow-list means "no restriction" inside the workspace. A file outside the workspace is
 * only allowed when a pattern explicitly points outside too (e.g. "../shared/**").
 */
export function isAllowed(file: string, allowedPaths: string[]): boolean {
  if (isOutsideWorkspace(file)) {
    return allowedPaths.some((pattern) => isOutsideWorkspace(pattern) && matchesPattern(pattern, file));
  }
  if (allowedPaths.length === 0) {
    return true;
  }
  return allowedPaths.some((pattern) => matchesPattern(pattern, file));
}

export function findViolations(files: string[], allowedPaths: string[]): string[] {
  return files.filter((file) => !isAllowed(file, allowedPaths));
}

/** The literal directory part before the first glob character ("src/ui/**" -> "src/ui"). */
export function staticPrefix(pattern: string): string {
  const p = normalizeRelPath(pattern);
  const firstGlob = p.search(/[*?{]/);
  if (firstGlob === -1) {
    return p;
  }
  const head = p.slice(0, firstGlob);
  const slash = head.lastIndexOf('/');
  return slash === -1 ? '' : head.slice(0, slash);
}

function dirContains(dir: string, target: string): boolean {
  if (dir === '' || dir === '.') {
    return true;
  }
  return same(dir, target) || startsWith(target, `${dir}/`);
}

/** Conservative overlap test used for soft file locks (may report overlap when unsure). */
export function pathsOverlap(a: string, b: string): boolean {
  const pa = normalizeRelPath(a);
  const pb = normalizeRelPath(b);
  if (same(pa, pb)) {
    return true;
  }
  const ga = hasGlob(pa);
  const gb = hasGlob(pb);
  if (!ga && !gb) {
    return dirContains(pa, pb) || dirContains(pb, pa);
  }
  if (ga && !gb) {
    return matchesPattern(pa, pb) || dirContains(pb, staticPrefix(pa));
  }
  if (!ga && gb) {
    return matchesPattern(pb, pa) || dirContains(pa, staticPrefix(pb));
  }
  const sa = staticPrefix(pa);
  const sb = staticPrefix(pb);
  return dirContains(sa, sb) || dirContains(sb, sa);
}

/** Paths the orchestrator can never grant to a worker (team settings, git, AI instruction files, ...). */
export const PROTECTED_PATHS: readonly string[] = [
  '.agent-team/**',
  '.git/**',
  '.vscode/**',
  'node_modules/**',
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.github/copilot-instructions.md',
  '.github/agents/**',
  '.claude/**',
  '.cursorrules',
];

export const MAX_GRANT_PATHS = 10;

export type GrantCheck = { ok: true; paths: string[] } | { ok: false; error: string };

/**
 * Validates the one-time paths an orchestrator wants to add to a single task.
 * Rejects paths outside the workspace, whole-workspace patterns and anything touching protected paths.
 */
export function validateGrantPaths(input: string[], workspaceRoot?: string): GrantCheck {
  const out: string[] = [];
  if (input.length > MAX_GRANT_PATHS) {
    return { ok: false, error: `추가 허용 경로는 한 번에 ${MAX_GRANT_PATHS}개까지만 줄 수 있습니다.` };
  }
  for (const raw of input) {
    const original = String(raw ?? '').trim();
    if (!original) {
      return { ok: false, error: '빈 경로는 허용할 수 없습니다.' };
    }
    if (/(^|[\\/])\.\.([\\/]|$)/.test(original)) {
      return { ok: false, error: `"${original}": ".."가 들어간 경로는 허용할 수 없습니다.` };
    }
    if (workspaceRoot && path.isAbsolute(original) && !isInsideRoot(workspaceRoot, original)) {
      return { ok: false, error: `"${original}": 워크스페이스 밖 경로는 허용할 수 없습니다.` };
    }
    const p = normalizeRelPath(original, workspaceRoot);
    if (isOutsideWorkspace(p) || path.isAbsolute(p)) {
      return { ok: false, error: `"${original}": 워크스페이스 안의 상대 경로만 허용할 수 있습니다.` };
    }
    if (p === '' || p === '.' || p === '*' || p === '**' || p === '**/*' || /^\*\*?(\/\*\*?)*$/.test(p)) {
      return { ok: false, error: `"${original}": 워크스페이스 전체를 한꺼번에 허용할 수는 없습니다. 필요한 폴더나 파일만 적어 주세요.` };
    }
    const hit = PROTECTED_PATHS.find((prot) => pathsOverlap(p, prot));
    if (hit) {
      return { ok: false, error: `"${original}": 보호된 경로(${hit})와 겹쳐 허용할 수 없습니다. 팀 설정·git·AI 지침서는 워커에게 맡기지 않습니다.` };
    }
    if (!out.some((x) => same(x, p))) {
      out.push(p);
    }
  }
  return { ok: true, paths: out };
}

/** Merges allowed paths without duplicates (case-insensitive on Windows). */
export function mergePaths(base: string[], extra: string[]): string[] {
  const out = [...base];
  for (const p of extra) {
    if (!out.some((x) => same(normalizeRelPath(x), normalizeRelPath(p)))) {
      out.push(p);
    }
  }
  return out;
}

/** How strongly a worker's allowed paths cover a task's paths (higher = better substitute). */
export function overlapScore(taskPaths: string[], workerPaths: string[]): number {
  if (taskPaths.length === 0 || workerPaths.length === 0) {
    return 0;
  }
  let score = 0;
  for (const t of taskPaths) {
    for (const w of workerPaths) {
      if (pathsOverlap(t, w)) {
        score += 1;
      }
    }
  }
  return score;
}
