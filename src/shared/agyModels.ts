import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

/**
 * Antigravity model list ("agy models") with the workarounds this network needs:
 * the company firewall breaks the TLS connection only some of the time (x509), so the list is fetched
 * with a few retries, the last good list is saved, and models seen in past Antigravity conversations
 * fill in when nothing else works.
 */

export interface AgyModelList {
  models: string[];
  /** Display names from "agy models" (id → "Gemini 4 Neon (High)"). */
  labels: Record<string, string>;
  /** live = fetched now, cache = last saved list, history = models seen in past conversations. */
  source: 'live' | 'cache' | 'history' | 'none';
  /** When the cached list was fetched (source = cache). */
  savedAt?: string;
  /** Why the live fetch failed (shown next to the list). */
  error?: string;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export const RETRYABLE = /x509|certificate|tls|handshake|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|network|unavailable|deadline|timeout|\b50[234]\b/i;

/** Parses "agy models" output ("id<TAB>Display name" per line, after a "Fetching…" header). */
export function parseAgyModels(text: string): { models: string[]; labels: Record<string, string> } {
  const models: string[] = [];
  const labels: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*•]\s*/, '');
    if (!line) {
      continue;
    }
    const [id, ...rest] = line.split(/\t|\s{2,}/);
    if (!id || !/^[A-Za-z0-9][\w.:/-]*$/.test(id) || /^(name|model|id|available|fetching)$/i.test(id)) {
      continue;
    }
    if (!models.includes(id)) {
      models.push(id);
      const label = rest.join(' ').trim();
      if (label) {
        labels[id] = label;
      }
    }
  }
  return { models, labels };
}

/** Runs "agy models" up to `attempts` times while the failure looks like the intermittent network/TLS problem. */
export async function fetchAgyModels(
  run: () => Promise<RunResult>,
  options: { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ models: string[]; labels: Record<string, string>; error?: string; tries: number }> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let error = '';
  for (let i = 1; i <= attempts; i++) {
    const res = await run();
    const parsed = parseAgyModels(res.stdout ?? '');
    if (parsed.models.length) {
      return { ...parsed, tries: i };
    }
    error = (res.stderr || res.stdout || `종료 코드 ${res.exitCode}`).trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? '';
    if (!RETRYABLE.test(`${res.stderr}\n${res.stdout}`) || i === attempts) {
      return { models: [], labels: {}, error: error.slice(0, 200), tries: i };
    }
    await sleep(options.delayMs ?? 1500);
  }
  return { models: [], labels: {}, error, tries: attempts };
}

interface CacheFile {
  savedAt: string;
  models: string[];
  labels?: Record<string, string>;
}

export async function loadModelCache(file: string): Promise<CacheFile | undefined> {
  try {
    const data = JSON.parse(await fsp.readFile(file, 'utf8')) as Partial<CacheFile>;
    if (Array.isArray(data.models) && data.models.length && typeof data.savedAt === 'string') {
      return { savedAt: data.savedAt, models: data.models.filter((m) => typeof m === 'string'), labels: data.labels ?? {} };
    }
  } catch {
    /* no cache yet */
  }
  return undefined;
}

export async function saveModelCache(file: string, models: string[], labels: Record<string, string>, now = new Date()): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify({ savedAt: now.toISOString(), models, labels }, null, 2), 'utf8');
  await fsp.rename(tmp, file);
}

/**
 * True when the model a chat actually used is the one the user wants (case and spaces ignored).
 * Undefined/empty `wanted` means "no preference" and always matches.
 */
export function modelsMatch(wanted: string | undefined, actual: string | undefined): boolean {
  const norm = (s: string | undefined) => String(s ?? '').toLowerCase().replace(/\s+/g, '');
  if (!norm(wanted) || !norm(actual)) {
    return true;
  }
  return norm(wanted) === norm(actual);
}

/** Antigravity keeps one folder per conversation here (with a live transcript inside). */
export function antigravityBrainDir(): string {
  return path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
}

/** Model IDs that past Antigravity conversations actually used (newest conversations first). */
export async function modelsFromHistory(brainDir = antigravityBrainDir(), maxConversations = 30): Promise<string[]> {
  let dirs: { dir: string; mtime: number }[];
  try {
    const names = await fsp.readdir(brainDir);
    dirs = names
      .map((n) => {
        const file = path.join(brainDir, n, '.system_generated', 'logs', 'transcript.jsonl');
        try {
          return { dir: file, mtime: fs.statSync(file).mtimeMs };
        } catch {
          return undefined;
        }
      })
      .filter((d): d is { dir: string; mtime: number } => !!d)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, maxConversations);
  } catch {
    return [];
  }
  const seen: string[] = [];
  for (const { dir } of dirs) {
    let text: string;
    try {
      text = await fsp.readFile(dir, 'utf8');
    } catch {
      continue;
    }
    for (const m of text.matchAll(/"model":"([A-Za-z0-9][\w.:/-]{1,80})"/g)) {
      if (!seen.includes(m[1])) {
        seen.push(m[1]);
      }
    }
  }
  return seen;
}

/** Live list when possible, otherwise the saved list, otherwise models seen in past conversations. */
export async function resolveAgyModels(options: {
  run?: () => Promise<RunResult>;
  cacheFile: string;
  cachedOnly?: boolean;
  brainDir?: string;
  attempts?: number;
  delayMs?: number;
}): Promise<AgyModelList> {
  let error: string | undefined;
  if (!options.cachedOnly && options.run) {
    const live = await fetchAgyModels(options.run, { attempts: options.attempts, delayMs: options.delayMs });
    if (live.models.length) {
      await saveModelCache(options.cacheFile, live.models, live.labels).catch(() => undefined);
      return { models: live.models, labels: live.labels, source: 'live' };
    }
    error = live.error || '목록이 비어 있습니다.';
  }
  const cache = await loadModelCache(options.cacheFile);
  if (cache) {
    return { models: cache.models, labels: cache.labels ?? {}, source: 'cache', savedAt: cache.savedAt, error };
  }
  const history = await modelsFromHistory(options.brainDir);
  if (history.length) {
    return { models: history, labels: {}, source: 'history', error };
  }
  return { models: [], labels: {}, source: 'none', error: error ?? (options.cachedOnly ? undefined : '목록을 가져오지 못했습니다.') };
}
