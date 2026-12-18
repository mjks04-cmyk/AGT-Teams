import * as path from 'path';
import type { Effort, WorkerConfig } from './types';
import { loadModelCache, modelsFromHistory } from './agyModels';

/**
 * Model and thinking-effort choices per worker.
 *
 * A worker's `model` / `effort` set by the user is fixed for every task. Left empty ("자동"), the orchestrator
 * (team lead AI) picks per task — but only from the choices below, so a made-up model name never reaches the CLI.
 */

export type WorkerKind = 'claude' | 'agy' | 'gemini' | 'other';

/** Fast → strong. Claude Code accepts these aliases for `--model`. */
export const CLAUDE_MODEL_CHOICES = ['haiku', 'sonnet', 'opus'];
/** Fast → strong. Values for Gemini CLI `-m`. */
export const GEMINI_MODEL_CHOICES = ['gemini-2.5-flash', 'gemini-2.5-pro'];

/** Env var with the path of the saved Antigravity model list (set by the extension, also for the MCP server). */
export const AGY_MODELS_FILE_ENV = 'AGENT_TEAMS_AGY_MODELS_FILE';

export function workerKind(command: string | undefined): WorkerKind {
  const base = path.basename(String(command ?? '')).toLowerCase();
  if (base.startsWith('claude')) return 'claude';
  if (base.startsWith('agy') || base.startsWith('antigravity')) return 'agy';
  if (base.startsWith('gemini')) return 'gemini';
  return 'other';
}

/** Effort levels a CLI worker accepts (empty = no effort setting). */
export function effortLevels(worker: WorkerConfig): Effort[] {
  if (worker.mode !== 'cli') return [];
  const kind = workerKind(worker.cliConfig?.command);
  if (kind === 'claude') return ['low', 'medium', 'high', 'xhigh', 'max'];
  if (kind === 'agy') return ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
  return worker.cliConfig?.effortArgs?.length ? ['none', 'low', 'medium', 'high', 'xhigh', 'max'] : [];
}

/** `--model {{model}}`-style arguments: the configured ones, else the known flag of the CLI. */
export function modelArgsFor(worker: WorkerConfig): string[] {
  const cli = worker.cliConfig;
  if (cli?.modelArgs?.length) return cli.modelArgs;
  const kind = workerKind(cli?.command);
  if (kind === 'claude' || kind === 'agy') return ['--model', '{{model}}'];
  if (kind === 'gemini') return ['-m', '{{model}}'];
  return [];
}

/** `--effort {{effort}}`-style arguments: the configured ones, else the known flag of the CLI. */
export function effortArgsFor(worker: WorkerConfig): string[] {
  const cli = worker.cliConfig;
  if (cli?.effortArgs?.length) return cli.effortArgs;
  const kind = workerKind(cli?.command);
  return kind === 'claude' || kind === 'agy' ? ['--effort', '{{effort}}'] : [];
}

/** Saved Antigravity model list (falls back to models seen in recent Antigravity conversations). */
export async function savedAgyModels(file = process.env[AGY_MODELS_FILE_ENV], brainDir?: string): Promise<string[]> {
  if (file) {
    const cache = await loadModelCache(file).catch(() => undefined);
    if (cache?.models.length) return cache.models;
  }
  return modelsFromHistory(brainDir).catch(() => []);
}

/**
 * Models the orchestrator may pick for a worker whose model is "자동".
 * Empty when the user fixed the model, or when the worker has no known list (then the CLI default is used).
 */
export function modelChoices(worker: WorkerConfig, agyModels: string[] = []): string[] {
  return worker.model?.trim() ? [] : knownModels(worker, agyModels);
}

/** Models a CLI worker is known to accept (whether or not the user fixed one). */
export function knownModels(worker: WorkerConfig, agyModels: string[] = []): string[] {
  if (worker.mode !== 'cli' || !modelArgsFor(worker).length) return [];
  const kind = workerKind(worker.cliConfig?.command);
  if (kind === 'claude') return CLAUDE_MODEL_CHOICES;
  if (kind === 'gemini') return GEMINI_MODEL_CHOICES;
  if (kind === 'agy') return agyModels;
  return [];
}

/** The listed choice matching `model` (case ignored), or undefined. */
export function matchChoice(choices: string[], model: string): string | undefined {
  const wanted = model.trim().toLowerCase();
  return choices.find((c) => c.toLowerCase() === wanted);
}
