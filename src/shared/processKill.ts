import { spawn, spawnSync } from 'child_process';

const IS_WIN = process.platform === 'win32';
/** How far the recorded start time may be from the real one (process start vs. our timestamp). */
const START_TOLERANCE_MS = 15_000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Start time of a running process (ms since epoch), or undefined when it cannot be read. */
export function processStartTime(pid: number): number | undefined {
  try {
    if (IS_WIN) {
      const res = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`],
        { encoding: 'utf8', windowsHide: true, timeout: 10_000 },
      );
      const ms = Date.parse(String(res.stdout ?? '').trim());
      return Number.isFinite(ms) ? ms : undefined;
    }
    const res = spawnSync('ps', ['-o', 'etimes=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 });
    const seconds = Number(String(res.stdout ?? '').trim());
    return Number.isFinite(seconds) && String(res.stdout ?? '').trim() ? Date.now() - seconds * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Kills a worker program (and its children) left behind by a runner that died — e.g. VS Code was reloaded while
 * Claude Code was editing files. Only kills when the process still runs AND started when we recorded it, so a
 * reused process ID of an unrelated program is never touched. Returns true when a kill was sent.
 */
export function killOrphanTree(pid: number | undefined, startedAt: string | undefined): boolean {
  if (!pid || !startedAt || pid === process.pid || !alive(pid)) {
    return false;
  }
  const recorded = Date.parse(startedAt);
  const actual = processStartTime(pid);
  if (!Number.isFinite(recorded) || actual === undefined || Math.abs(actual - recorded) > START_TOLERANCE_MS) {
    return false;
  }
  try {
    if (IS_WIN) {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', detached: true }).unref();
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        process.kill(pid, 'SIGKILL');
      }
    }
    return true;
  } catch {
    return false;
  }
}
