import type { HookConfig, HookProposal, Task, WorkersConfig } from './types';
import { isAllowed } from './paths';

export const DEFAULT_HOOK_TIMEOUT_MS = 5 * 60_000;

/** Checks that apply to a finished task (enabled, matching worker, and a changed file matching the paths). */
export function applicableHooks(config: WorkersConfig | undefined, task: Pick<Task, 'workerId' | 'originalWorkerId' | 'result'>): HookConfig[] {
  const changed = task.result?.changedFiles ?? [];
  return (config?.hooks ?? []).filter((hook) => {
    if (hook.enabled === false || (hook.event ?? 'afterTask') !== 'afterTask') {
      return false;
    }
    const workers = hook.workers ?? [];
    if (workers.length && !workers.includes(task.workerId) && !workers.includes(task.originalWorkerId)) {
      return false;
    }
    const paths = hook.paths ?? [];
    return paths.length === 0 || changed.some((file) => isAllowed(file, paths));
  });
}

function slug(text: string): string {
  const ascii = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return ascii || 'check';
}

/** Turns an approved Agent Teams hook proposal into a config entry with a unique ID. */
export function hookFromProposal(proposal: HookProposal, existing: HookConfig[]): HookConfig {
  const base = slug(proposal.name);
  let id = /^[a-z0-9]/.test(base) ? base : `hook-${base}`;
  for (let n = 2; existing.some((h) => h.id === id); n++) {
    id = `${base}-${n}`;
  }
  return {
    id,
    name: proposal.name,
    enabled: true,
    event: 'afterTask',
    command: proposal.command ?? '',
    args: proposal.args ?? [],
    workers: proposal.workers ?? [],
    paths: proposal.paths ?? [],
  };
}

/** Human-readable command line of a hook (for confirmations and the dashboard). */
export function hookCommandLine(hook: { command?: string; args?: string[] }): string {
  return [hook.command ?? '', ...(hook.args ?? []).map((a) => (/\s/.test(a) ? JSON.stringify(a) : a))].join(' ').trim();
}
