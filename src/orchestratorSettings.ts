import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import { buildOrchestratorAgentMd, ORCHESTRATOR_RESTRICTED_TOOLS, ORCHESTRATOR_RULES_VERSION, orchestratorRulesVersion } from './shared/templates';
import {
  chatModelsPath,
  enableReasoningEffort,
  qualifiedModelName,
  readAgentFrontmatter,
  readCustomModels,
  setReasoningEffort,
  updateAgentFrontmatter,
  type CustomModelInfo,
} from './shared/copilotModels';

/** Orchestrator ("팀장") settings: the custom agent file, its model, tool permissions and Copilot model effort. */

export const ORCHESTRATOR_FILE = path.join('.github', 'agents', 'orchestrator.agent.md');

export interface OrchestratorModelOption {
  id: string;
  name: string;
  vendor: string;
  family: string;
  qualified: string;
  /** false = the model cannot call tools (no Agent mode); undefined = unknown. */
  toolCalling?: boolean;
  custom?: { id: string; group: string; effortLevels?: string[]; effort?: string };
}

export interface OrchestratorInfo {
  file: 'missing' | 'old' | 'current';
  version?: number;
  model?: string;
  /** "지시·검토만" (Agent Teams + read-only tools). */
  restricted: boolean;
  customTools?: string[];
  models: OrchestratorModelOption[];
  modelsError?: string;
  maxRequests?: number;
}

export function orchestratorPath(root: string): string {
  return path.join(root, ORCHESTRATOR_FILE);
}

function sameTools(a: string[] | undefined, b: string[]): boolean {
  return !!a && a.length === b.length && a.every((t) => b.includes(t));
}

let modelCache: { at: number; models: OrchestratorModelOption[]; error?: string } | undefined;

export function clearModelCache(): void {
  modelCache = undefined;
}

async function listModels(userDir: string): Promise<{ models: OrchestratorModelOption[]; error?: string }> {
  if (modelCache && Date.now() - modelCache.at < 60_000) {
    return modelCache;
  }
  let custom: CustomModelInfo[] = [];
  try {
    custom = await readCustomModels(chatModelsPath(userDir));
  } catch {
    custom = [];
  }
  let models: OrchestratorModelOption[] = [];
  let error: string | undefined;
  try {
    const all = await vscode.lm.selectChatModels();
    const seen = new Set<string>();
    for (const m of all) {
      const qualified = qualifiedModelName(m);
      if (seen.has(qualified)) continue;
      seen.add(qualified);
      const caps = (m as unknown as { capabilities?: { supportsToolCalling?: boolean } }).capabilities;
      const c = custom.find((x) => x.vendor === m.vendor && (x.id === m.id || m.id.endsWith(x.id) || x.name === m.name));
      models.push({
        id: m.id,
        name: m.name,
        vendor: m.vendor,
        family: m.family,
        qualified,
        toolCalling: c ? c.toolCalling : caps?.supportsToolCalling,
        custom: c ? { id: c.id, group: c.group, effortLevels: c.effortLevels, effort: c.effort } : undefined,
      });
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  // Custom models that VS Code did not report yet (e.g. not loaded) still appear, by their configured name.
  for (const c of custom) {
    if (!models.some((m) => m.custom && m.custom.group === c.group && m.name === c.name)) {
      const qualified = `${c.name} (${c.vendor})`;
      models.push({ id: c.id, name: c.name, vendor: c.vendor, family: c.id, qualified, toolCalling: c.toolCalling, custom: { id: c.id, group: c.group, effortLevels: c.effortLevels, effort: c.effort } });
    }
  }
  models = models.sort((a, b) => (a.vendor === b.vendor ? a.name.localeCompare(b.name) : a.vendor === 'copilot' ? 1 : b.vendor === 'copilot' ? -1 : a.vendor.localeCompare(b.vendor)));
  modelCache = { at: Date.now(), models, error };
  return modelCache;
}

export async function loadOrchestratorInfo(root: string, userDir: string): Promise<OrchestratorInfo> {
  const file = orchestratorPath(root);
  const { models, error } = await listModels(userDir);
  const maxRequests = vscode.workspace.getConfiguration('chat').get<number>('agent.maxRequests');
  if (!fs.existsSync(file)) {
    return { file: 'missing', restricted: true, models, modelsError: error, maxRequests };
  }
  const md = await fsp.readFile(file, 'utf8');
  const fm = readAgentFrontmatter(md);
  const version = orchestratorRulesVersion(md);
  const restricted = sameTools(fm.tools, ORCHESTRATOR_RESTRICTED_TOOLS);
  return {
    file: version >= ORCHESTRATOR_RULES_VERSION ? 'current' : 'old',
    version,
    model: fm.model,
    restricted,
    customTools: fm.tools && !restricted ? fm.tools : undefined,
    models,
    modelsError: error,
    maxRequests,
  };
}

async function editAgentFile(root: string, edit: (md: string) => string): Promise<void> {
  const file = orchestratorPath(root);
  const current = fs.existsSync(file) ? await fsp.readFile(file, 'utf8') : buildOrchestratorAgentMd({ restricted: true });
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, edit(current), 'utf8');
}

export async function setOrchestratorModel(root: string, qualified: string | undefined): Promise<void> {
  await editAgentFile(root, (md) => updateAgentFrontmatter(md, { model: qualified ?? null }));
}

export async function setOrchestratorPermission(root: string, restricted: boolean): Promise<void> {
  await editAgentFile(root, (md) => updateAgentFrontmatter(md, { tools: restricted ? ORCHESTRATOR_RESTRICTED_TOOLS : null }));
}

/** Rewrites the rules to the current version, keeping the user's model and tools lines. */
export async function updateOrchestratorRules(root: string): Promise<void> {
  const file = orchestratorPath(root);
  if (!fs.existsSync(file)) {
    await editAgentFile(root, (md) => md);
    return;
  }
  const fm = readAgentFrontmatter(await fsp.readFile(file, 'utf8'));
  const fresh = buildOrchestratorAgentMd({ restricted: true });
  // Files from v1 have no tools line: they get the safe default ("지시·검토만").
  const tools = fm.tools ?? ORCHESTRATOR_RESTRICTED_TOOLS;
  await fsp.writeFile(file, updateAgentFrontmatter(fresh, { model: fm.model ?? null, tools }), 'utf8');
}

export async function enableModelEffort(userDir: string, modelId: string, group: string): Promise<string> {
  const { backup } = await enableReasoningEffort(chatModelsPath(userDir), modelId, { group });
  clearModelCache();
  return backup;
}

export async function setModelEffort(userDir: string, modelId: string, group: string, effort: string | undefined): Promise<string> {
  const { backup } = await setReasoningEffort(chatModelsPath(userDir), modelId, effort, { group });
  clearModelCache();
  return backup;
}

/** {vendor, id} of the orchestrator's model for workbench.action.chat.open, if one is set and available. */
export async function orchestratorModelSelector(root: string): Promise<{ vendor: string; id: string } | undefined> {
  const file = orchestratorPath(root);
  if (!fs.existsSync(file)) {
    return undefined;
  }
  const model = readAgentFrontmatter(await fsp.readFile(file, 'utf8')).model;
  if (!model) {
    return undefined;
  }
  const all = await vscode.lm.selectChatModels();
  const match = all.find((m) => qualifiedModelName(m) === model) ?? all.find((m) => m.name === model);
  return match ? { vendor: match.vendor, id: match.id } : undefined;
}
