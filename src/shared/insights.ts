import type { FailureKind, Task } from './types';
import { FAILURE_LABELS } from './templates';

// Detects problems a worker keeps repeating, so the orchestrator can add a worker rule.

export interface RecurringIssue {
  workerId: string;
  kind: 'failure' | 'path_violation' | 'check_failure';
  key: string;
  label: string;
  count: number;
  taskIds: string[];
}

const IGNORED_FAILURES: FailureKind[] = ['CANCELLED', 'QUOTA_EXHAUSTED', 'NOT_AVAILABLE', 'ENV_ERROR'];

export interface InsightOptions {
  /** How many recent tasks per worker to look at. */
  window?: number;
  /** Occurrences needed to call it recurring. */
  threshold?: number;
}

export function findRecurringIssues(tasks: Task[], options: InsightOptions = {}): RecurringIssue[] {
  const window = options.window ?? 10;
  const threshold = options.threshold ?? 2;
  const byWorker = new Map<string, Task[]>();
  for (const task of tasks) {
    const workers = new Set([task.workerId, ...task.attempts.map((a) => a.workerId)]);
    for (const w of workers) {
      byWorker.set(w, [...(byWorker.get(w) ?? []), task]);
    }
  }
  const issues: RecurringIssue[] = [];
  for (const [workerId, list] of byWorker) {
    const recent = [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, window);
    const counters = new Map<string, RecurringIssue>();
    const bump = (kind: RecurringIssue['kind'], key: string, label: string, taskId: string) => {
      const id = `${kind}:${key}`;
      const issue = counters.get(id) ?? { workerId, kind, key, label, count: 0, taskIds: [] };
      if (!issue.taskIds.includes(taskId)) {
        issue.taskIds.push(taskId);
        issue.count++;
      }
      counters.set(id, issue);
    };
    for (const task of recent) {
      for (const attempt of task.attempts) {
        if (attempt.workerId !== workerId || attempt.outcome !== 'FAILED' || !attempt.failure || attempt.uncounted || IGNORED_FAILURES.includes(attempt.failure)) {
          continue;
        }
        bump('failure', attempt.failure, `${FAILURE_LABELS[attempt.failure]} 반복`, task.id);
      }
      if (task.workerId === workerId && task.result?.pathViolations?.length) {
        bump('path_violation', 'path', '허용 범위 밖 파일 수정 반복', task.id);
      }
      if (task.workerId === workerId && task.checks?.status === 'failed') {
        for (const r of task.checks.results.filter((x) => !x.ok)) {
          bump('check_failure', r.hookId, `검증 훅 "${r.name}" 실패 반복`, task.id);
        }
      }
    }
    issues.push(...[...counters.values()].filter((i) => i.count >= threshold));
  }
  return issues.sort((a, b) => b.count - a.count);
}

/** Issues the given task contributes to (shown right after the task finishes). */
export function issuesForTask(tasks: Task[], taskId: string, options?: InsightOptions): RecurringIssue[] {
  return findRecurringIssues(tasks, options).filter((i) => i.taskIds.includes(taskId));
}
