import * as path from 'path';
import { hasGlob, normalizeRelPath } from './paths';

/**
 * Hard limit for Claude Code workers: only files inside the task's allowed paths may be edited.
 * Uses Claude Code's own permission system instead of an instruction:
 *   - "--permission-mode acceptEdits" (every edit auto-approved) becomes "default",
 *   - "--allowedTools Edit(./src/ui/**) …" approves edits inside the allowed paths only.
 * In non-interactive mode (-p) anything else that needs permission is denied and reported in
 * `permission_denials`, so an edit outside the allowed paths never happens.
 * (Claude Code applies Edit(...) rules to every file-editing tool: Edit, Write, MultiEdit, NotebookEdit.)
 */

export const EDIT_TOOL_PATTERN = /^(edit|write|multiedit|notebookedit)$/i;

export function isClaudeCodeCommand(command: string, resolvedPath?: string): boolean {
  return [command, resolvedPath].some((c) => !!c && /^claude(\.exe|\.cmd|\.bat|\.ps1)?$/i.test(path.basename(c.trim())));
}

/**
 * Claude Code permission rules for the allowed paths. Patterns are relative to the worker's folder.
 * undefined = no restriction (empty list or the whole project); [] = no edit is allowed at all
 * (every allowed path points outside the workspace, which is never allowed here).
 */
export function claudeEditRules(allowedPaths: string[]): string[] | undefined {
  if (allowedPaths.length === 0) {
    return undefined;
  }
  const rules: string[] = [];
  for (const raw of allowedPaths) {
    const normalized = normalizeRelPath(raw);
    if (normalized === '..' || normalized.startsWith('../') || /^(?:[a-zA-Z]:)?\//.test(normalized)) {
      continue; // outside the workspace (or absolute): never allowed here
    }
    let p = normalized;
    if (p === '' || p === '.' || p === '**' || p === '**/*') {
      return undefined;
    }
    p = p.replace(/\s/g, '?'); // rules are split on spaces; "?" still matches the space
    if (hasGlob(p)) {
      rules.push(`Edit(./${p})`);
    } else {
      // A plain name can be a file or a folder.
      rules.push(`Edit(./${p})`, `Edit(./${p}/**)`);
    }
  }
  return [...new Set(rules)];
}

export interface PathGuardResult {
  args: string[];
  applied: boolean;
  rules: string[];
  /** Why the guard was not applied (shown in the run log). */
  note?: string;
}

/** Rewrites a Claude Code argument template so edits outside `allowedPaths` are blocked. */
export function applyClaudePathGuard(template: string[], allowedPaths: string[]): PathGuardResult {
  const rules = claudeEditRules(allowedPaths);
  if (!rules) {
    return { args: template, applied: false, rules: [], note: allowedPaths.length ? '허용 경로가 프로젝트 전체라 제한하지 않습니다.' : undefined };
  }
  if (template.some((a) => a === '--dangerously-skip-permissions' || a === '--allow-dangerously-skip-permissions')) {
    return { args: template, applied: false, rules, note: '권한 확인을 끈 설정(--dangerously-skip-permissions)이라 경로 제한을 적용할 수 없습니다.' };
  }
  const args = [...template];
  const modeIndex = args.findIndex((a) => a === '--permission-mode' || a.startsWith('--permission-mode='));
  if (modeIndex !== -1) {
    const inline = args[modeIndex].includes('=');
    const mode = inline ? args[modeIndex].split('=')[1] : args[modeIndex + 1];
    if (mode === 'bypassPermissions') {
      return { args: template, applied: false, rules, note: '권한 모드가 bypassPermissions라 경로 제한을 적용할 수 없습니다.' };
    }
    if (mode === 'plan') {
      return { args: template, applied: false, rules, note: '읽기 전용(plan) 모드라 제한이 필요 없습니다.' };
    }
    if (mode === 'acceptEdits' || mode === undefined) {
      if (inline) {
        args[modeIndex] = '--permission-mode=default';
      } else if (mode === undefined) {
        args.splice(modeIndex + 1, 0, 'default');
      } else {
        args[modeIndex + 1] = 'default';
      }
    }
  } else {
    args.push('--permission-mode', 'default');
  }
  if (rules.length === 0) {
    // Nothing inside the workspace may be edited: "default" mode alone refuses every edit in -p mode.
    return { args, applied: true, rules, note: '허용 경로가 모두 프로젝트 밖이라 파일 수정을 모두 막습니다.' };
  }
  args.push('--allowedTools', ...rules);
  return { args, applied: true, rules };
}

/** File paths of edits Claude Code refused (from the result's `permission_denials`). */
/** Tools that run terminal commands (Claude Code Bash/PowerShell, Antigravity/Gemini shell tools). */
export const COMMAND_TOOL_PATTERN = /^(bash|powershell|run_command|run_shell_command|shell)$/i;

/** Command lines of refused command tools (permission_denials of Claude Code). */
export function deniedCommands(denials: unknown): string[] {
  if (!Array.isArray(denials)) {
    return [];
  }
  const out: string[] = [];
  for (const d of denials) {
    if (!d || typeof d !== 'object') {
      continue;
    }
    const rec = d as Record<string, unknown>;
    if (typeof rec.tool_name !== 'string' || !COMMAND_TOOL_PATTERN.test(rec.tool_name)) {
      continue;
    }
    const input = rec.tool_input && typeof rec.tool_input === 'object' ? (rec.tool_input as Record<string, unknown>) : {};
    const command = typeof input.command === 'string' ? input.command.replace(/\s+/g, ' ').trim() : '';
    out.push(command ? (command.length > 120 ? `${command.slice(0, 120)}…` : command) : rec.tool_name);
  }
  return [...new Set(out)];
}

export function deniedEditPaths(denials: unknown): string[] {
  if (!Array.isArray(denials)) {
    return [];
  }
  const files: string[] = [];
  for (const d of denials) {
    if (!d || typeof d !== 'object') {
      continue;
    }
    const rec = d as Record<string, unknown>;
    if (typeof rec.tool_name !== 'string' || !EDIT_TOOL_PATTERN.test(rec.tool_name)) {
      continue;
    }
    const input = rec.tool_input && typeof rec.tool_input === 'object' ? (rec.tool_input as Record<string, unknown>) : {};
    const file = input.file_path ?? input.notebook_path ?? input.path;
    files.push(typeof file === 'string' ? file : rec.tool_name);
  }
  return [...new Set(files)];
}

export interface CommandAccess {
  /** none: no terminal commands, limited: only `allowed`, all: any command, unknown: decided by the tool itself. */
  level: 'none' | 'limited' | 'all' | 'unknown';
  allowed: string[];
}

/** Splits "Edit Bash(git log:*),PowerShell(py -m x:*)" on spaces/commas outside parentheses. */
function splitToolRules(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === ',' || /\s/.test(ch))) {
      if (cur) out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Which terminal commands a worker may run, read from its Claude Code permission arguments, so the orchestrator
 * does not ask it to "run the tests" when it cannot. Other tools decide this themselves ("unknown").
 */
export function commandAccess(command: string | undefined, args: string[] = []): CommandAccess {
  if (!isClaudeCodeCommand(command ?? '')) {
    return { level: 'unknown', allowed: [] };
  }
  const mode = args.indexOf('--permission-mode');
  if (args.includes('--dangerously-skip-permissions') || (mode !== -1 && args[mode + 1] === 'bypassPermissions')) {
    return { level: 'all', allowed: [] };
  }
  const rules: string[] = [];
  const settings = args.indexOf('--settings');
  if (settings !== -1) {
    try {
      const allow = (JSON.parse(args[settings + 1] ?? '{}') as { permissions?: { allow?: unknown } }).permissions?.allow;
      if (Array.isArray(allow)) {
        rules.push(...allow.filter((r): r is string => typeof r === 'string'));
      }
    } catch {
      // a settings file path or invalid JSON: nothing to read here
    }
  }
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--allowedTools' || args[i] === '--allowed-tools') {
      for (let j = i + 1; j < args.length && !args[j].startsWith('--'); j++) {
        rules.push(...splitToolRules(args[j]));
      }
    }
  }
  const allowed: string[] = [];
  for (const rule of rules) {
    const m = rule.match(/^(Bash|PowerShell)(?:\((.*)\))?$/);
    if (!m) {
      continue;
    }
    if (m[2] === undefined || m[2] === '*' || m[2] === ':*') {
      return { level: 'all', allowed: [] };
    }
    allowed.push(m[2].replace(/:\*$/, '').replace(/\s\*$/, ''));
  }
  return allowed.length ? { level: 'limited', allowed: [...new Set(allowed)] } : { level: 'none', allowed: [] };
}
