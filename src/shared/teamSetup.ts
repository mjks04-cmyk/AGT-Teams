import * as fsp from 'fs/promises';
import { buildDefaultWorkersConfig } from './templates';
import type { LeadEngine, WorkersConfig } from './types';

/**
 * First-run setup ("처음 설정"): the user picks the team lead, the workers and where the AIs may edit files,
 * and gets a working config instead of a template with guessed paths.
 */

export class SetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetupError';
  }
}

export interface TeamSetupChoice {
  lead: LeadEngine;
  /** Worker ids (from the built-in template) to turn on. */
  workers: string[];
  /** Top-level folders the workers may edit; empty = the whole project folder. */
  folders: string[];
}

/** Folders never offered as "AI가 고쳐도 되는 곳" (build output, dependencies, tool data). */
const SKIPPED_FOLDERS = new Set([
  'node_modules',
  'dist',
  'out',
  'out-test',
  'build',
  'coverage',
  'bin',
  'obj',
  'target',
  'venv',
  '__pycache__',
]);

/** Top-level folders of the project the user can choose from (no hidden or generated folders). */
export async function topLevelFolders(root: string, max = 40): Promise<string[]> {
  try {
    const entries = await fsp.readdir(root, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIPPED_FOLDERS.has(e.name.toLowerCase()))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b))
      .slice(0, max);
  } catch {
    return [];
  }
}

function cleanFolder(name: string): string {
  const f = name.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
  if (!f || f === '.' || f.split('/').some((part) => part === '..' || part === '') || /^[a-z]:/i.test(f) || f.startsWith('/')) {
    throw new SetupError(`'${name}'은(는) 프로젝트 안의 폴더 이름이 아닙니다.`);
  }
  return f;
}

/** The config the setup screen creates. */
export function buildSetupConfig(choice: TeamSetupChoice): WorkersConfig {
  const config = buildDefaultWorkersConfig();
  const known = new Set(config.workers.map((w) => w.id));
  const chosen = choice.workers.filter((id) => known.has(id));
  if (!chosen.length) {
    throw new SetupError('일을 맡을 AI(팀원)를 하나 이상 고르세요.');
  }
  const folders = [...new Set(choice.folders.map(cleanFolder))];
  const allowed = folders.map((f) => `${f}/**`);
  config.orchestrator = {
    id: choice.lead === 'claude-code' ? 'claude-lead' : 'copilot-lead',
    role: choice.lead === 'claude-code' ? 'Tech Lead & Orchestrator (Claude Code)' : 'Tech Lead & Orchestrator (GitHub Copilot)',
    engine: choice.lead,
  };
  for (const worker of config.workers) {
    worker.enabled = chosen.includes(worker.id);
    worker.allowedPaths = [...allowed];
  }
  return config;
}
