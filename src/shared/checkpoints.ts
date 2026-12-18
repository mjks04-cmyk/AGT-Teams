import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import { runProcess, type ProcessResult } from '../mcp/cliRunner';
import { AGENT_DIR_NAME } from './stateStore';

// Git "save points" that never touch the user's branch, index or working files:
// a snapshot of the workspace is written as a commit under refs/agent-teams/checkpoints/<time>.

export const CHECKPOINT_REF_PREFIX = 'refs/agent-teams/checkpoints/';
export const MAX_CHECKPOINTS = 30;

export interface Checkpoint {
  ref: string;
  sha: string;
  label: string;
  createdAt: string;
}

export interface RestorePreview {
  /** Files that will be put back to their saved content (changed or deleted since). */
  restore: string[];
  /** Files created after the save point: moved to .agent-team/trash instead of being deleted. */
  added: string[];
}

export class CheckpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CheckpointError';
  }
}

const IDENTITY_ENV = {
  GIT_AUTHOR_NAME: 'Agent Teams',
  GIT_AUTHOR_EMAIL: 'agent-teams@localhost',
  GIT_COMMITTER_NAME: 'Agent Teams',
  GIT_COMMITTER_EMAIL: 'agent-teams@localhost',
};

function git(root: string, args: string[], extraEnv: Record<string, string> = {}, stdin?: string): Promise<ProcessResult> {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv, GIT_TERMINAL_PROMPT: '0' };
  delete env.ELECTRON_RUN_AS_NODE;
  // Save points must keep the user's bytes exactly: no line-ending conversion (Git for Windows turns autocrlf on by default).
  const config = ['-c', 'core.quotepath=false', '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false'];
  return runProcess({ file: 'git', args: [...config, ...args], cwd: root, env, timeoutMs: 120_000, stdin });
}

function ok(res: ProcessResult): boolean {
  return !res.spawnError && res.exitCode === 0;
}

async function mustGit(root: string, args: string[], extraEnv: Record<string, string> = {}): Promise<string> {
  const res = await git(root, args, extraEnv);
  if (!ok(res)) {
    throw new CheckpointError(`git ${args[0]} 실패: ${(res.stderr || res.spawnError?.message || '').trim().split(/\r?\n/)[0]}`);
  }
  return res.stdout.trim();
}

interface RepoProbe {
  repo: boolean;
  head?: string;
  gitDir?: string;
}

/** One git call (each git start is slow on some PCs): inside a work tree? git folder? HEAD commit? */
async function probeRepo(root: string): Promise<RepoProbe> {
  const res = await git(root, ['rev-parse', '--is-inside-work-tree', '--absolute-git-dir', '--verify', '-q', 'HEAD']);
  const lines = res.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (res.spawnError || lines[0] !== 'true') {
    return { repo: false };
  }
  const head = res.exitCode === 0 && /^[0-9a-f]{40,64}$/i.test(lines[2] ?? '') ? lines[2] : undefined;
  return { repo: true, gitDir: lines[1], head };
}

export async function isGitRepo(root: string): Promise<boolean> {
  return (await probeRepo(root)).repo;
}

export async function gitAvailable(): Promise<boolean> {
  const res = await runProcess({ file: 'git', args: ['--version'], cwd: os.homedir(), env: process.env, timeoutMs: 10_000 });
  return ok(res);
}

/**
 * Writes a tree object for the current workspace files (respecting .gitignore) using a temporary index.
 * The temporary index starts as a copy of the real one (its file-time cache makes `add` fast and keeps
 * tracked-but-ignored files); without one it starts from HEAD.
 */
async function snapshotTree(root: string, probe: RepoProbe): Promise<string> {
  const indexFile = path.join(os.tmpdir(), `agent-teams-index-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  const env = { GIT_INDEX_FILE: indexFile };
  try {
    let seeded = false;
    if (probe.gitDir) {
      seeded = await fsp.copyFile(path.join(probe.gitDir, 'index'), indexFile).then(
        () => true,
        () => false,
      );
    }
    if (!seeded && probe.head) {
      await mustGit(root, ['read-tree', probe.head], env);
    }
    await mustGit(root, ['add', '-A', '--', '.'], env);
    return await mustGit(root, ['write-tree'], env);
  } finally {
    await fsp.rm(indexFile, { force: true }).catch(() => undefined);
    await fsp.rm(`${indexFile}.lock`, { force: true }).catch(() => undefined);
  }
}

function stamp(d = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

/** The workspace files at one moment, not yet saved as a save point. */
export interface WorkspaceSnapshot {
  tree: string;
  head?: string;
  takenAt: Date;
}

/** Records the current files (undefined outside a git repository). */
export async function snapshotWorkspace(root: string): Promise<WorkspaceSnapshot | undefined> {
  const probe = await probeRepo(root);
  if (!probe.repo) {
    return undefined;
  }
  const tree = await snapshotTree(root, probe);
  return { tree, head: probe.head, takenAt: new Date() };
}

/** Turns a snapshot into a save point (a commit under refs/agent-teams/checkpoints/) and drops the oldest ones. */
export async function commitSnapshot(root: string, snap: WorkspaceSnapshot, label: string): Promise<Checkpoint> {
  const parentArgs = snap.head ? ['-p', snap.head] : [];
  const message = `Agent Teams 저장점: ${label.replace(/\s+/g, ' ').slice(0, 200)}`;
  const sha = await mustGit(root, ['commit-tree', snap.tree, ...parentArgs, '-m', message], IDENTITY_ENV);
  const ref = `${CHECKPOINT_REF_PREFIX}${stamp(snap.takenAt)}`;
  await mustGit(root, ['update-ref', ref, sha]);
  await pruneCheckpoints(root).catch(() => undefined);
  return { ref, sha, label, createdAt: snap.takenAt.toISOString() };
}

export async function createCheckpoint(root: string, label: string): Promise<Checkpoint | undefined> {
  const snap = await snapshotWorkspace(root);
  return snap ? commitSnapshot(root, snap, label) : undefined;
}

/**
 * For "save point before work starts": waits only for the snapshot (so it holds the files before any
 * worker touches them) and finishes the commit in the background. `finished` never rejects unhandled.
 */
export async function beginCheckpoint(
  root: string,
  label: string,
): Promise<{ finished: Promise<Checkpoint | undefined> }> {
  const snap = await snapshotWorkspace(root);
  return { finished: snap ? commitSnapshot(root, snap, label) : Promise.resolve(undefined) };
}

export async function listCheckpoints(root: string): Promise<Checkpoint[]> {
  if (!(await isGitRepo(root))) {
    return [];
  }
  return listCheckpointRefs(root);
}

async function listCheckpointRefs(root: string): Promise<Checkpoint[]> {
  const res = await git(root, ['for-each-ref', '--sort=-refname', '--format=%(refname)%09%(objectname)%09%(creatordate:iso-strict)%09%(subject)', CHECKPOINT_REF_PREFIX]);
  if (!ok(res)) {
    return [];
  }
  return res.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [ref, sha, date, subject] = line.split('\t');
      return { ref, sha, createdAt: date, label: (subject ?? '').replace(/^Agent Teams 저장점:\s*/, '') };
    });
}

async function pruneCheckpoints(root: string): Promise<void> {
  const old = (await listCheckpointRefs(root)).slice(MAX_CHECKPOINTS);
  if (old.length) {
    // One git call for all deletions.
    await git(root, ['update-ref', '--stdin'], {}, old.map((cp) => `delete ${cp.ref}\n`).join(''));
  }
}

async function workspacePrefix(root: string): Promise<string> {
  return (await mustGit(root, ['rev-parse', '--show-prefix'])).replace(/\\/g, '/');
}

export async function previewRestore(root: string, ref: string): Promise<RestorePreview> {
  if (!ref.startsWith(CHECKPOINT_REF_PREFIX)) {
    throw new CheckpointError('저장점 이름이 올바르지 않습니다.');
  }
  const probe = await probeRepo(root);
  if (!probe.repo) {
    throw new CheckpointError('git 저장소가 아닙니다.');
  }
  const current = await snapshotTree(root, probe);
  const prefix = await workspacePrefix(root);
  const out = await mustGit(root, ['diff-tree', '-r', '--no-renames', '--name-status', `${ref}^{tree}`, current]);
  const preview: RestorePreview = { restore: [], added: [] };
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^([AMDT])\t(.+)$/);
    if (!m) {
      continue;
    }
    const [, status, repoPath] = m;
    if (prefix && !repoPath.startsWith(prefix)) {
      continue;
    }
    const rel = repoPath.slice(prefix.length);
    if (rel.startsWith(`${AGENT_DIR_NAME}/`)) {
      continue;
    }
    (status === 'A' ? preview.added : preview.restore).push(rel);
  }
  return preview;
}

/** Puts the workspace back to the save point. Files created afterwards are moved to .agent-team/trash/<time>/. */
export async function restoreCheckpoint(root: string, ref: string): Promise<{ restored: string[]; trashed: string[]; trashDir?: string }> {
  const preview = await previewRestore(root, ref);
  let trashDir: string | undefined;
  const trashed: string[] = [];
  if (preview.added.length) {
    trashDir = path.join(root, AGENT_DIR_NAME, 'trash', stamp());
    for (const rel of preview.added) {
      const from = path.join(root, rel);
      const to = path.join(trashDir, rel);
      try {
        await fsp.mkdir(path.dirname(to), { recursive: true });
        await fsp.rename(from, to);
        trashed.push(rel);
      } catch {
        /* already gone */
      }
    }
  }
  // Explicit file list (never .agent-team/), in batches so the command line stays short on Windows.
  for (let i = 0; i < preview.restore.length; i += 150) {
    const batch = preview.restore.slice(i, i + 150).map((f) => `:(literal)${f}`);
    await mustGit(root, ['restore', `--source=${ref}`, '--worktree', '--', ...batch]);
  }
  return { restored: preview.restore, trashed, trashDir };
}

export async function gitInit(root: string): Promise<void> {
  await mustGit(root, ['init']);
}
