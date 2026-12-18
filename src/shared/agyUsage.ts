import type { TeamState, UsageBucket, WorkerConfig, WorkerUsage } from './types';
import { RETRYABLE, type RunResult } from './agyModels';
import { workerKind } from './workerModels';

/**
 * Antigravity usage limits from `agy usage --json` (no model call, costs no tokens).
 *
 * JSON shape (verified with agy 2026-12):
 *   { status: "SUCCESS", response: "<tab text>", command: { name: "usage", data: { groups: [
 *     { name: "Gemini Models", description: "Models within this group: Gemini 4 Neon, ...",
 *       buckets: [{ id, name, window: "weekly" | "5h", remaining_fraction: 0.85, reset_time: ISO }] } ] } } }
 * Text fallback ("response" or plain output): "Group<TAB>Bucket name<TAB>NN%<TAB>ISO" per line.
 */

export interface AgyUsageGroup {
  name: string;
  /** Model display names that share this group's limits. */
  models: string[];
  buckets: Array<{ id?: string; name?: string; window: string; remaining: number; resetAt?: string }>;
}

/** Below this remaining fraction an Antigravity worker is paused until the window resets. */
export const AGY_PAUSE_REMAINING = 0.05;
/** How often the extension refreshes Antigravity usage. */
export const AGY_USAGE_POLL_MS = 10 * 60_000;

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function modelsFromDescription(description: unknown): string[] {
  if (typeof description !== 'string') {
    return [];
  }
  const list = description.includes(':') ? description.slice(description.indexOf(':') + 1) : description;
  return list
    .split(',')
    .map((s) => s.trim().replace(/\.$/, ''))
    .filter(Boolean);
}

function windowOf(raw: unknown, name: unknown, id: unknown): string {
  if (typeof raw === 'string' && raw) {
    return raw;
  }
  const text = `${typeof name === 'string' ? name : ''} ${typeof id === 'string' ? id : ''}`.toLowerCase();
  if (/week/.test(text)) {
    return 'weekly';
  }
  const h = text.match(/(\d+)\s*h/);
  return h ? `${h[1]}h` : 'unknown';
}

function parseJsonGroups(data: unknown): AgyUsageGroup[] | undefined {
  if (!data || typeof data !== 'object') {
    return undefined;
  }
  const obj = data as Record<string, unknown>;
  const command = obj.command as Record<string, unknown> | undefined;
  const inner = (command?.data ?? obj.data ?? obj) as Record<string, unknown>;
  const groups = inner?.groups;
  if (!Array.isArray(groups)) {
    return undefined;
  }
  const out: AgyUsageGroup[] = [];
  for (const g of groups) {
    if (!g || typeof g !== 'object') {
      continue;
    }
    const group = g as Record<string, unknown>;
    const buckets: AgyUsageGroup['buckets'] = [];
    for (const b of Array.isArray(group.buckets) ? group.buckets : []) {
      if (!b || typeof b !== 'object') {
        continue;
      }
      const bucket = b as Record<string, unknown>;
      const fraction = typeof bucket.remaining_fraction === 'number' ? bucket.remaining_fraction : Number(bucket.remaining_fraction);
      if (!Number.isFinite(fraction)) {
        continue;
      }
      buckets.push({
        id: typeof bucket.id === 'string' ? bucket.id : undefined,
        name: typeof bucket.name === 'string' ? bucket.name : undefined,
        window: windowOf(bucket.window, bucket.name, bucket.id),
        remaining: clamp01(fraction),
        resetAt: typeof bucket.reset_time === 'string' && !Number.isNaN(Date.parse(bucket.reset_time)) ? bucket.reset_time : undefined,
      });
    }
    if (buckets.length) {
      out.push({ name: typeof group.name === 'string' ? group.name : 'Unknown', models: modelsFromDescription(group.description), buckets });
    }
  }
  return out;
}

function parseTextGroups(text: string): AgyUsageGroup[] {
  const byName = new Map<string, AgyUsageGroup>();
  for (const raw of text.split(/\r?\n/)) {
    const cols = raw.split('\t').map((c) => c.trim());
    if (cols.length < 3) {
      continue;
    }
    const pctCol = cols.findIndex((c) => /^\d+(?:\.\d+)?%$/.test(c));
    if (pctCol < 1) {
      continue;
    }
    const groupName = cols[0];
    const bucketName = pctCol >= 2 ? cols[1] : '';
    const remaining = clamp01(Number(cols[pctCol].replace('%', '')) / 100);
    const resetAt = cols.slice(pctCol + 1).find((c) => !Number.isNaN(Date.parse(c)) && /\d{4}-\d{2}-\d{2}/.test(c));
    const group = byName.get(groupName) ?? { name: groupName, models: [], buckets: [] };
    group.buckets.push({ name: bucketName || undefined, window: windowOf(undefined, bucketName, undefined), remaining, resetAt });
    byName.set(groupName, group);
  }
  return [...byName.values()];
}

/** Parses `agy usage --json` output (or its plain-text table). Returns [] when nothing usable is found. */
export function parseAgyUsage(output: string): AgyUsageGroup[] {
  const text = (output ?? '').trim();
  if (!text) {
    return [];
  }
  const start = text.indexOf('{');
  if (start !== -1) {
    try {
      const data = JSON.parse(text.slice(start, text.lastIndexOf('}') + 1)) as Record<string, unknown>;
      const groups = parseJsonGroups(data);
      if (groups?.length) {
        return groups;
      }
      if (typeof data.response === 'string') {
        return parseTextGroups(data.response);
      }
    } catch {
      /* fall through to the text table */
    }
  }
  return parseTextGroups(text);
}

function norm(name: string): string {
  return name
    .replace(/\(.*?\)/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * The usage group a model counts against. Matches the model id/label against the group's model list;
 * unknown or empty models fall back to the Gemini group (Antigravity's default), then the first group.
 */
export function usageGroupForModel(groups: AgyUsageGroup[], model?: string): AgyUsageGroup | undefined {
  if (!groups.length) {
    return undefined;
  }
  const m = model ? norm(model) : '';
  if (m) {
    const exact = groups.find((g) => g.models.some((x) => norm(x) === m));
    if (exact) {
      return exact;
    }
    const partial = groups.find((g) => g.models.some((x) => norm(x) && (m.includes(norm(x)) || norm(x).includes(m))));
    if (partial) {
      return partial;
    }
    if (/claude|gpt|opus|sonnet/.test(m)) {
      const third = groups.find((g) => /claude|gpt/i.test(g.name));
      if (third) {
        return third;
      }
    }
  }
  return groups.find((g) => /gemini/i.test(g.name)) ?? groups[0];
}

/** The tightest window decides: utilization = 1 - lowest remaining, reset = that window's reset. */
export function toWorkerUsage(group: AgyUsageGroup, at = new Date().toISOString()): WorkerUsage {
  const tightest = [...group.buckets].sort((a, b) => a.remaining - b.remaining)[0];
  const remaining = tightest?.remaining ?? 1;
  const buckets: UsageBucket[] = group.buckets.map((b) => ({ group: group.name, window: b.window, remaining: b.remaining, resetAt: b.resetAt }));
  return {
    status: remaining <= 0 ? 'rejected' : remaining < 0.2 ? 'allowed_warning' : 'allowed',
    utilization: clamp01(1 - remaining),
    resetsAt: tightest?.resetAt,
    limitType: tightest?.window,
    at,
    source: 'agy-usage',
    buckets,
  };
}

/** Runs `agy usage --json`, retrying the intermittent network/TLS failures. */
export async function fetchAgyUsage(
  run: () => Promise<RunResult>,
  options: { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ groups: AgyUsageGroup[]; error?: string }> {
  const attempts = Math.max(1, options.attempts ?? 2);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let error = '';
  for (let i = 1; i <= attempts; i++) {
    let res: RunResult;
    try {
      res = await run();
    } catch (e) {
      res = { stdout: '', stderr: e instanceof Error ? e.message : String(e), exitCode: null };
    }
    const groups = parseAgyUsage(res.stdout ?? '');
    if (groups.length) {
      return { groups };
    }
    error = (res.stderr || res.stdout || `종료 코드 ${res.exitCode}`).trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? '';
    if (!RETRYABLE.test(`${res.stderr}\n${res.stdout}`) || i === attempts) {
      break;
    }
    await sleep(options.delayMs ?? 1500);
  }
  return { groups: [], error: error.slice(0, 200) || '사용량을 읽지 못했습니다.' };
}

/** Workers that spend Antigravity quota: agy CLI workers and Antigravity chat-panel workers. */
export function isAntigravityWorker(worker: WorkerConfig): boolean {
  if (worker.mode === 'cli') {
    return workerKind(worker.cliConfig?.command) === 'agy';
  }
  return worker.queueConfig?.chatAdapter === 'antigravity';
}

const PAUSE_REASON_PREFIX = 'Antigravity 남은 한도';

/**
 * Stores the fetched usage for every Antigravity worker, pauses those almost out of quota until the
 * window resets, and lifts pauses this function set earlier once quota is back.
 * Returns the ids of workers that were newly paused.
 */
export function applyAgyUsage(state: TeamState, workers: WorkerConfig[], groups: AgyUsageGroup[], now = Date.now()): string[] {
  const paused: string[] = [];
  if (!groups.length) {
    return paused;
  }
  const at = new Date(now).toISOString();
  for (const w of workers) {
    if (!w.enabled || !isAntigravityWorker(w)) {
      continue;
    }
    const group = usageGroupForModel(groups, w.model);
    if (!group) {
      continue;
    }
    const usage = toWorkerUsage(group, at);
    state.workerUsage[w.id] = usage;
    const until = agyPauseUntil(usage, now);
    const existing = state.workerPauses[w.id];
    if (until) {
      if (!existing || Date.parse(existing.until) < Date.parse(until)) {
        const pct = Math.round((1 - (usage.utilization ?? 0)) * 100);
        state.workerPauses[w.id] = { until, reason: `${PAUSE_REASON_PREFIX} ${pct}% (${group.name} ${usage.limitType ?? ''})`.trim(), since: existing?.since ?? at };
        if (!existing || Date.parse(existing.until) <= now) {
          paused.push(w.id);
        }
      }
    } else if (existing?.reason?.startsWith(PAUSE_REASON_PREFIX)) {
      delete state.workerPauses[w.id];
    }
  }
  return paused;
}

/** When a worker should be paused for low quota: the reset time of the exhausted window (or +1h). */
export function agyPauseUntil(usage: WorkerUsage, now = Date.now()): string | undefined {
  if (usage.source !== 'agy-usage' || usage.utilization === undefined || 1 - usage.utilization >= AGY_PAUSE_REMAINING) {
    return undefined;
  }
  const reset = usage.resetsAt ? Date.parse(usage.resetsAt) : NaN;
  return Number.isFinite(reset) && reset > now ? new Date(reset).toISOString() : new Date(now + 3600_000).toISOString();
}
