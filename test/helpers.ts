import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { WorkerConfig, WorkersConfig } from '../src/shared/types';

/** Absolute path of the fake worker script (tests run from out-test/). */
export const FAKE_WORKER = path.resolve(__dirname, '..', 'test', 'fixtures', 'fake-worker.js');

export function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `agent-teams-${prefix}-`));
}

export function rmDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* Windows may still hold a handle; temp dirs are cleaned up by the OS */
  }
}

export function cliWorker(id: string, scenario: string, extra: Partial<WorkerConfig> = {}, extraArgs: string[] = []): WorkerConfig {
  const { cliConfig, ...rest } = extra;
  return {
    id,
    name: `${id} 워커`,
    enabled: true,
    mode: 'cli',
    role: `${id} 테스트 워커`,
    allowedPaths: [],
    fallbackWorkers: [],
    ...rest,
    cliConfig: {
      command: process.execPath,
      args: [FAKE_WORKER, '--scenario', scenario, ...extraArgs, '-p', '{{prompt}}'],
      timeoutMs: 20_000,
      ...cliConfig,
    },
  } as WorkerConfig;
}

export function queueWorker(id: string, extra: Partial<WorkerConfig> = {}): WorkerConfig {
  return {
    id,
    name: `${id} 대기열`,
    enabled: true,
    mode: 'queue',
    role: '',
    allowedPaths: [],
    fallbackWorkers: [],
    queueConfig: { notifyOnDispatch: false },
    ...extra,
  } as WorkerConfig;
}

export function writeConfig(root: string, workers: WorkerConfig[]): void {
  const config: WorkersConfig = { version: 1, workers };
  fs.mkdirSync(path.join(root, '.agent-team'), { recursive: true });
  fs.writeFileSync(path.join(root, '.agent-team', 'workers.config.json'), JSON.stringify(config, null, 2));
}

export const noSleep = async (): Promise<void> => undefined;
