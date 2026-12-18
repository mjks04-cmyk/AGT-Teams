import { attemptNumber, type FailureKind, type Task, type TaskAttempt, type WorkerConfig, type WorkerRule, type WorkersConfig } from './types';
import { workerSummaryRule, type Audience } from './audience';
import { purposeSection } from './projectInfo';

// ---------------------------------------------------------------------------
// Trigger prompts for queue workers
// ---------------------------------------------------------------------------

export function triggerPrompt(workerId: string): string {
  return `MCP의 fetch_my_task(worker_id="${workerId}")를 호출해서 배정된 작업을 수행하고, 끝나면 submit_task_result로 결과를 보고해줘.`;
}

export function batchTriggerPrompt(workerId: string): string {
  return `MCP의 fetch_my_task(worker_id="${workerId}")를 대기 작업이 없다고 나올 때까지 반복 호출해서, 받은 작업을 하나씩 수행하고 각각 submit_task_result로 결과를 보고해줘.`;
}

// ---------------------------------------------------------------------------
// Result format
// ---------------------------------------------------------------------------

export const RESULT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['DONE', 'FAILED'] },
    summary: { type: 'string' },
    changed_files: { type: 'array', items: { type: 'string' } },
    notes: { type: 'string' },
  },
  required: ['status', 'summary', 'changed_files', 'notes'],
  additionalProperties: false,
} as const;

const RESULT_FORMAT_LINE =
  '{"status": "DONE 또는 FAILED", "summary": "한 일 요약", "changed_files": ["수정하거나 만든 파일의 워크스페이스 기준 상대 경로"], "notes": "가정한 내용, 남은 문제, 후속 제안"}';

// ---------------------------------------------------------------------------
// Failure descriptions (plain Korean, shown to the orchestrator and the user)
// ---------------------------------------------------------------------------

export const FAILURE_LABELS: Record<FailureKind, string> = {
  ENV_ERROR: '네트워크/로그인 문제',
  PERMISSION_DENIED: '권한 부족',
  EMPTY_RESPONSE: '빈 응답',
  INVALID_OUTPUT: '결과 형식 오류',
  NOT_AVAILABLE: '프로그램 없음',
  TIMEOUT: '시간 초과',
  WORKER_FAILED: '워커가 실패 보고',
  CRASH: '프로그램 오류 종료',
  CANCELLED: '취소됨',
  CHAT_SEND_FAILED: '채팅창 전송 실패',
  CHAT_TIMEOUT: '채팅창 응답 없음',
  QUOTA_EXHAUSTED: '사용 한도 도달',
};

export function describeFailure(kind: FailureKind, detail?: string): string {
  const extra = detail ? ` (${detail})` : '';
  switch (kind) {
    case 'ENV_ERROR':
      return /x509|certificate|인증서/i.test(detail ?? '')
        ? `워커가 AI 서버에 연결하지 못했습니다. 회사 방화벽의 인증서 검사 때문일 가능성이 높습니다${extra}.`
        : `네트워크 또는 로그인 문제로 워커가 AI 서버에 연결하지 못했습니다${extra}.`;
    case 'PERMISSION_DENIED':
      return `워커가 필요한 명령을 실행할 권한이 없어 작업을 끝내지 못했습니다${extra}. 워커 설정의 permissionArgs로 허용할 수 있습니다.`;
    case 'EMPTY_RESPONSE':
      return `워커가 아무 답도 하지 않았습니다${extra}.`;
    case 'INVALID_OUTPUT':
      return `워커의 답이 정해진 결과 형식(JSON)이 아니었습니다${extra}.`;
    case 'NOT_AVAILABLE':
      return `워커 프로그램을 찾을 수 없습니다. 설치되어 있지 않거나 경로가 다릅니다${extra}.`;
    case 'TIMEOUT':
      return `제한 시간 안에 끝나지 않았습니다${extra}. 작업을 더 작게 나눠서 다시 맡겨 보세요.`;
    case 'WORKER_FAILED':
      return `워커가 작업을 끝내지 못했다고 보고했습니다${extra}.`;
    case 'CRASH':
      return `워커 프로그램이 오류로 종료되었습니다${extra}.`;
    case 'CANCELLED':
      return `작업이 취소되었습니다${extra}.`;
    case 'CHAT_SEND_FAILED':
      return `채팅창으로 작업을 보내지 못했습니다${extra}.`;
    case 'CHAT_TIMEOUT':
      return `채팅창 워커가 제한 시간 안에 결과를 보고하지 않았습니다${extra}.`;
    case 'QUOTA_EXHAUSTED':
      return `워커의 사용 한도가 다 찼습니다${extra}. 한도가 다시 열리면 자동으로 이어서 진행합니다.`;
  }
}

/** Short Korean date-time for messages ("12/17 15:00"). */
export function shortTime(iso: string | undefined): string {
  if (!iso) {
    return '';
  }
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function attemptChain(attempts: TaskAttempt[]): string {
  return attempts
    .map((a) => {
      const mark = a.outcome === 'DONE' ? '✓' : a.outcome === 'FAILED' ? '✗' : '…';
      const label = a.failure ? ` ${FAILURE_LABELS[a.failure]}` : '';
      const kind = a.kind === 'retry' ? ' 재시도' : a.kind === 'repair' ? ' 보정' : '';
      return `${a.workerId}${kind} ${mark}${label}`;
    })
    .join(' → ');
}

// ---------------------------------------------------------------------------
// Prompts sent to workers
// ---------------------------------------------------------------------------

function bulletList(items: string[], empty: string): string {
  return items.length ? items.map((item) => `- ${item}`).join('\n') : `- ${empty}`;
}

function previousFailureSection(task: Task, currentWorkerId: string): string {
  const failed = task.attempts.filter((a) => a.outcome === 'FAILED' && a.workerId !== currentWorkerId);
  if (failed.length === 0) {
    return '';
  }
  const lines = failed.map((a) => `- ${a.workerId}: ${a.failure ? FAILURE_LABELS[a.failure] : '실패'}${a.message ? ` — ${a.message}` : ''}`);
  return `\n## 이전 시도\n이 작업은 다른 워커가 먼저 시도했지만 끝내지 못했습니다. 같은 문제를 피해서 진행하세요.\n${lines.join('\n')}\n`;
}

export interface WorkerPromptOptions {
  /** Ask the worker to avoid terminal commands (used after a permission denial). */
  noCommands?: boolean;
  /** Rules the orchestrator added because this worker kept repeating a problem. */
  rules?: WorkerRule[];
  /** Edits outside the allowed paths are blocked by the worker's permission system (Claude Code). */
  pathsEnforced?: boolean;
  /** Who reads the result summary on the dashboard. */
  audience?: Audience;
  /** "프로젝트 목적" the user wrote on the dashboard. */
  purpose?: string;
}

/** "## 반드시 지킬 규칙" section injected into every prompt / chat brief of the worker. */
export function workerRulesSection(rules: WorkerRule[] | undefined, heading = '## 반드시 지킬 규칙 (반복된 문제를 막기 위해 추가됨)'): string {
  if (!rules?.length) {
    return '';
  }
  return `\n${heading}\n${rules.map((r) => `- ${r.rule}`).join('\n')}\n`;
}

export function buildWorkerPrompt(task: Task, worker: WorkerConfig, options: WorkerPromptOptions = {}): string {
  const rules = [
    '사용자나 오케스트레이터에게 추가 질문을 하지 말고, 주어진 정보만으로 판단해서 작업을 끝까지 완료하세요.',
    '정보가 부족하면 합리적으로 가정하고, 가정한 내용을 notes에 적으세요.',
    options.pathsEnforced
      ? '수정 허용 범위 밖의 파일은 수정이 자동으로 차단됩니다. 시도하지 말고, 꼭 필요하면 notes에 제안만 적으세요.'
      : '수정 허용 범위 밖의 파일은 수정하지 마세요. 꼭 필요하면 수정하지 말고 notes에 제안만 적으세요.',
    '다른 AI나 워커에게 작업을 다시 맡기지 마세요.',
  ];
  const summaryRule = workerSummaryRule(options.audience ?? 'developer');
  if (summaryRule) {
    rules.push(summaryRule);
  }
  if (options.noCommands) {
    rules.push('터미널 명령은 실행하지 말고 파일 읽기/편집 도구만 사용하세요. 명령 실행이 꼭 필요하면 status를 "FAILED"로 하고 필요한 명령을 notes에 적으세요.');
  }
  rules.push('최종 응답은 아래 JSON 객체 하나만 출력하세요. JSON 앞뒤에 설명, 마크다운, 코드블록 표시를 붙이지 마세요.');

  return [
    '[Agent Teams 작업 지시서]',
    `당신은 Agent Teams의 워커 "${worker.name}"(ID: ${worker.id})입니다.`,
    worker.role ? `역할: ${worker.role}` : '',
    '',
    '## 작업',
    `- 작업 ID: ${task.id}`,
    `- 제목: ${task.title}`,
    '',
    '## 지시사항',
    task.instruction,
    purposeSection(options.purpose),
    '## 먼저 읽을 파일',
    bulletList(task.contextFiles, '(없음)'),
    '',
    '## 수정 허용 범위',
    bulletList(task.allowedPaths, '(제한 없음)'),
    grantNote(task),
    previousFailureSection(task, worker.id),
    workerRulesSection(options.rules),
    '## 규칙',
    rules.map((rule, i) => `${i + 1}. ${rule}`).join('\n'),
    '',
    RESULT_FORMAT_LINE,
  ]
    .filter((line, i, all) => !(line === '' && all[i - 1] === ''))
    .join('\n');
}

/** Tells the worker which paths were granted for this task only. */
function grantNote(task: Task): string {
  if (!task.grantedPaths?.length) {
    return '';
  }
  return `\n(팀장이 이번 작업에만 추가로 허용한 경로: ${task.grantedPaths.join(', ')}${task.grantReason ? ` — 이유: ${task.grantReason}` : ''})\n`;
}

export function buildRepairPrompt(failure: FailureKind): string {
  if (failure === 'PERMISSION_DENIED') {
    return [
      '방금 작업 중 일부 도구(명령 실행)가 권한 부족으로 거부되었습니다.',
      '터미널 명령 없이 파일 읽기/편집 도구만으로 작업을 마무리하세요.',
      '명령 실행 없이는 불가능하면 status를 "FAILED"로 하고 필요한 명령을 notes에 적으세요.',
      '마지막에 아래 JSON 객체 하나만 출력하세요(다른 글 없이).',
      RESULT_FORMAT_LINE,
    ].join('\n');
  }
  return [
    '방금 응답에서 작업 결과를 확인할 수 없었습니다.',
    '작업을 처음부터 다시 하지 말고, 지금까지 한 작업의 결과를 아래 JSON 객체 하나로만 출력하세요(다른 글 없이).',
    '아직 아무것도 하지 못했다면 지금 작업을 마무리한 뒤 출력하세요.',
    RESULT_FORMAT_LINE,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Chat workers (e.g. Antigravity chat panel)
// ---------------------------------------------------------------------------

export function buildChatBrief(task: Task, worker: WorkerConfig, resultFileRel: string, rules?: WorkerRule[], audience: Audience = 'developer', purpose = ''): string {
  const summaryRule = workerSummaryRule(audience);
  const attempt = attemptNumber(task);
  const resultExample = JSON.stringify(
    { task_id: task.id, attempt, status: 'DONE', summary: '한 일 요약', changed_files: ['src/ui/example.tsx'], notes: '가정한 내용이나 남은 문제' },
    null,
    2,
  );
  return [
    `# Agent Teams 작업 지시서 — ${task.id}`,
    '',
    `- 담당 워커: ${worker.name} (ID: \`${worker.id}\`)`,
    worker.role ? `- 역할: ${worker.role}` : '',
    `- 제목: ${task.title}`,
    '',
    '## 지시사항',
    '',
    task.instruction,
    purposeSection(purpose),
    '## 먼저 읽을 파일',
    '',
    bulletList(task.contextFiles.map((f) => `\`${f}\``), '(없음)'),
    '',
    '## 수정 허용 범위',
    '',
    '아래 경로에 해당하는 파일만 수정하세요. 범위 밖 수정이 필요하면 수정하지 말고 notes에 제안만 적으세요.',
    '',
    bulletList(task.allowedPaths.map((p) => `\`${p}\``), '(제한 없음)'),
    grantNote(task),
    previousFailureSection(task, worker.id),
    workerRulesSection(rules),
    '## 진행 규칙',
    '',
    '1. 이 지시서만 보고 끝까지 진행하세요. 가능하면 추가 질문 없이, 부족한 정보는 합리적으로 가정하고 notes에 적으세요.',
    '2. 다른 AI나 워커에게 작업을 다시 맡기지 마세요.',
    '3. 작업이 끝나면 **반드시** 아래 방법 중 하나로 결과를 보고하세요. 보고해야 완료로 처리됩니다.',
    summaryRule ? `4. ${summaryRule}` : '',
    '',
    '## 결과 보고 방법 (둘 중 하나)',
    '',
    `**방법 1 — MCP 도구를 쓸 수 있을 때:** \`submit_task_result(task_id="${task.id}", attempt=${attempt}, status="DONE" 또는 "FAILED", summary="...", changed_files=[...], notes="...")\``,
    '',
    `**방법 2 — MCP 도구가 없을 때:** 워크스페이스에 \`${resultFileRel}\` 파일을 만들고 아래 형식의 JSON을 저장하세요.`,
    '',
    '```json',
    resultExample,
    '```',
    '',
  ]
    .filter((line, i, all) => !(line === '' && all[i - 1] === ''))
    .join('\n');
}

export function buildChatMessage(task: Task, briefFileName: string): string {
  return `Agent Teams 작업 ${task.id} "${task.title}": 첨부한 작업 지시서(${briefFileName})를 읽고 지시대로 수행한 뒤, 지시서의 "결과 보고 방법"에 따라 결과를 보고해 주세요.`;
}

// ---------------------------------------------------------------------------
// Default worker template
// ---------------------------------------------------------------------------

/**
 * Read-only shell commands Claude Code may run without asking (saves a wasted turn per denial).
 * Anything that changes files or runs project scripts is still denied in non-interactive mode.
 */
export const CLAUDE_READONLY_SETTINGS = JSON.stringify({
  permissions: {
    allow: ['Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(ls:*)', 'Bash(dir:*)'],
    // "git diff/log/show --output=<file>" writes a file and "--ext-diff" runs a configured program:
    // deny rules always win over allow rules, so viewing stays free while these hidden writes are refused.
    deny: ['Bash(git *--output*)', 'Bash(git *--ext-diff*)'],
  },
});

export function buildDefaultWorkersConfig(): WorkersConfig {
  return {
    version: 1,
    orchestrator: { id: 'copilot-lead', role: 'Tech Lead & Orchestrator (GitHub Copilot)' },
    workers: [
      {
        id: 'claude-code',
        name: 'Claude Code (백엔드/코어)',
        enabled: true,
        mode: 'cli',
        role: '백엔드 핵심 로직 구현, 복잡한 리팩토링, 테스트 코드 작성(터미널 명령은 git 조회·파일 목록만 가능해 테스트 실행은 못 함). 화면 없이 백그라운드에서 실행되며 여러 작업을 동시에 처리할 수 있습니다.',
        allowedPaths: [],
        fallbackWorkers: ['antigravity-chat'],
        cliConfig: {
          command: 'claude',
          args: [
            '-p',
            '{{prompt}}',
            '--output-format',
            'stream-json',
            '--verbose',
            '--permission-mode',
            'acceptEdits',
            '--settings',
            CLAUDE_READONLY_SETTINGS,
          ],
          timeoutMs: 600000,
          resumeArgs: ['-r', '{{session_id}}'],
          effortArgs: ['--effort', '{{effort}}'],
          modelArgs: ['--model', '{{model}}'],
        },
      },
      {
        id: 'antigravity-chat',
        name: 'Antigravity 채팅 (UI/문서)',
        enabled: true,
        mode: 'queue',
        role: '프론트엔드 UI/UX 컴포넌트 구현, 아키텍처 초안, 문서 작성. VS Code의 Antigravity 채팅창으로 자동 전송되어 진행 과정이 화면에 보입니다. 한 번에 한 작업씩 처리합니다.',
        allowedPaths: [],
        fallbackWorkers: ['claude-code'],
        queueConfig: { chatAdapter: 'antigravity', notifyOnDispatch: true, timeoutMs: 1800000 },
      },
      {
        id: 'antigravity',
        name: 'Antigravity CLI (UI/문서, 백그라운드)',
        enabled: false,
        mode: 'cli',
        role: '프론트엔드 UI/UX 구현과 문서 작성. 화면 없이 백그라운드에서 실행되며 여러 작업을 동시에 처리할 수 있습니다. 회사 네트워크에서는 인증서 문제로 막힐 수 있습니다.',
        allowedPaths: [],
        fallbackWorkers: ['claude-code', 'antigravity-chat'],
        cliConfig: {
          command: 'agy',
          args: ['-p', '{{prompt}}', '--output-format', 'json', '--mode', 'accept-edits', '--json-schema', '{{schema_file}}'],
          timeoutMs: 600000,
          resumeArgs: ['-r', '{{session_id}}'],
          effortArgs: ['--effort', '{{effort}}'],
          modelArgs: ['--model', '{{model}}'],
        },
      },
      {
        id: 'gemini-cli',
        name: 'Gemini CLI (스크립트/문서)',
        enabled: false,
        mode: 'cli',
        role: '문서화 및 보조 스크립트 작성',
        allowedPaths: [],
        fallbackWorkers: [],
        cliConfig: {
          command: 'gemini',
          args: ['-p', '{{prompt}}', '-o', 'json', '--approval-mode', 'auto_edit'],
          timeoutMs: 600000,
          modelArgs: ['-m', '{{model}}'],
        },
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Orchestrator custom agent (.github/agents/orchestrator.agent.md)
// ---------------------------------------------------------------------------

export const ORCHESTRATOR_RULES_VERSION = 8;
const RULES_MARKER = `<!-- agent-teams-rules: v${ORCHESTRATOR_RULES_VERSION} -->`;

/**
 * Tools of the orchestrator in "지시·검토만" mode: Agent Teams + read-only tools. File edits and
 * terminal commands are done by the workers, so even with global auto-approve the unattended
 * orchestrator cannot run arbitrary commands. (VS Code names an MCP server's tool set after its
 * label: "Agent Teams" → "agent-teams/*".)
 */
export const ORCHESTRATOR_RESTRICTED_TOOLS = ['agent-teams/*', 'read', 'search', 'web', 'todo'];

/** Reads the rules version marker; 1 for files written before versioning. */
export function orchestratorRulesVersion(markdown: string): number {
  const m = markdown.match(/<!--\s*agent-teams-rules:\s*v(\d+)\s*-->/);
  return m ? Number(m[1]) : 1;
}

const ORCHESTRATOR_BODY = `# Agent Teams 오케스트레이터

${RULES_MARKER}

당신은 이 워크스페이스의 **테크 리드 겸 오케스트레이터**입니다.
코드를 직접 쓰기보다 MCP 서버 **Agent Teams**의 도구로 워커 AI들에게 일을 나눠 맡기고, 결과를 검토·통합하고, 할 일 목록(backlog)을 끝까지 진행하는 것이 역할입니다.

## 사용할 MCP 도구

| 도구 | 용도 |
|---|---|
| \`list_workers\` | 워커의 역할, 실행 방식, 수정 허용 경로, 실행 가능 여부, 남은 한도(\`usage_remaining_percent\`)와 여유(\`capacity\`), 한도 휴식(\`paused_until\`), 반복 문제(\`recurring_issues\`) |
| \`dispatch_task\` | 워커에게 작업 지시 (\`item_id\`/\`phase_id\`로 할 일 항목·단계에 연결, \`wait_seconds\`, \`model\`, \`effort\`, \`followup_of\`, \`reroute_of\`, 이번 작업에만 주는 권한 \`extra_allowed_paths\`) |
| \`wait_for_task\` | 결과 기다리기 (검증 훅 결과 \`checks\` 포함) |
| \`get_team_board\` | 전체 작업 현황과 파일 락 |
| \`get_backlog\` | 할 일 목록: 진행 중 항목과 현재 단계, 승인된 대기열, 승인 대기 제안 |
| \`update_backlog_item\` | 항목·단계 상태 변경과 요약 기록, 제안의 쉬운 설명(\`plain\`) 채우기 |
| \`plan_phases\` | 큰 목표를 단계(phase)로 나누기 — 사용자 승인 없이 바로 적용 |
| \`propose_items\` | 고도화 제안·훅 제안 올리기 — 사용자가 승인해야 실행 |
| \`write_change_request\` | Agent Teams 자체(확장프로그램 코드·팀 설정·권한)를 고쳐야 하는 일을 다른 AI에게 맡길 개선 요청서로 남기기 |
| \`manage_worker_rules\` | 워커가 반복하는 문제를 막는 규칙 추가/수정/삭제 (AGENTS.md에 자동 기록) |
| \`manage_file_lock\` | 같은 파일 동시 수정 방지 |

## 1. 시작할 때

1. \`list_workers\`로 팀을 확인합니다. \`available: false\`이거나 \`paused_until\`이 있는 워커에게는 맡기지 않습니다.
2. \`get_team_board\`로 진행 중인 작업을 확인해 중복 지시를 피합니다.
3. \`get_backlog\`로 할 일 목록을 확인합니다. 사용자가 채팅으로 직접 지시한 일이 있으면 그것을 먼저 처리합니다.

## 프로젝트 목적

\`get_backlog\`·\`list_workers\`의 \`project_purpose\`는 사용자가 대시보드에 적은 "이 프로젝트로 이루려는 것"입니다. 같은 내용이 AGENTS.md 등 지침서의 Agent Teams 영역과 워커 지시서에도 자동으로 들어갑니다.
- 단계 나누기, 작업 지시, 검토 기준, 제안 고르기를 이 목적에 맞춥니다. 목적에 도움이 안 되는 일은 제안하지 않습니다.
- 사용자가 승인한 목표가 목적과 달라 보여도 그대로 진행합니다. 목표는 사용자가 정합니다.
- \`project_purpose\`가 비어 있으면 목적을 지어내지 말고, 사용자 지시와 승인된 목표만 따릅니다(\`purpose_hint\` 참고).

## 사용자 눈높이

\`get_backlog\`·\`list_workers\`의 \`user_audience\`를 확인하고 \`writing_guide\`대로 씁니다. 사용자가 대시보드에서 바꿀 수 있습니다.
- \`beginner\`(비개발자): 채팅 보고, 제안의 \`title\`·\`plain\`, 단계 요약, 완료 메모를 전문용어·파일 경로·함수명 없이 쉬운 말로 씁니다. "지금 무엇이 문제인지 → 하면 무엇이 좋아지는지 → 주의할 점" 순서로 짧게 씁니다.
- \`developer\`(개발자): 정확한 기술 용어로 간결하게 씁니다.
- 어느 쪽이든 **워커에게 주는 지시와 제안의 \`detail\`은 정확한 기술 용어**로 씁니다. 워커가 그대로 작업하기 때문입니다.
- \`get_backlog\`에 \`proposals_missing_plain\`이 있으면, 하던 일을 마친 뒤 \`update_backlog_item(item_id, plain="쉬운 설명")\`으로 채웁니다.

## 모델·추론 강도 고르기

\`list_workers\`에서 워커마다 \`model\`과 \`effort\`가 어떻게 정해지는지 확인합니다.
- **사용자가 고정한 값**(\`model_fixed_by_user\`/\`effort_fixed_by_user\`가 true)은 그대로 쓰이므로 \`dispatch_task\`에 넣지 않습니다.
- **"auto"인 워커**는 작업마다 직접 골라 \`dispatch_task\`의 \`model\`·\`effort\`에 넣습니다. 모델은 반드시 그 워커의 \`model_choices\`(빠름→강함 순) 중에서 고릅니다.
  - 단순·기계적인 일(오타, 문구, 이름 바꾸기, 간단한 문서): 빠른 모델(예: haiku, flash) + \`low\`
  - 보통 기능 추가·수정: 중간 모델(예: sonnet) + \`medium\`
  - 어려운 설계, 원인을 모르는 버그, 보안·데이터 관련: 가장 강한 모델(예: opus, pro) + \`high\`
  - 같은 일의 수정 지시(\`followup_of\`)가 2번째 이상이면 한 단계 강하게 고릅니다.
- \`model_choices\`가 비어 있으면 \`model\`을 넣지 않습니다(워커 기본 모델). 채팅창 워커는 모델을 바꿀 수 없습니다.

## 사용량에 따른 유동 배분

워커마다 맡을 일을 고정하지 않습니다. 맡기기 전에 \`list_workers\`로 여유를 확인합니다.
- \`capacity\`: \`free\`(바로 가능) > \`busy\`(\`max_parallel\`만큼 일하는 중) > \`low_quota\`(남은 한도 20% 미만) > \`paused\`(한도로 쉬는 중, 맡기지 않음) 순으로 고릅니다.
- 같은 여유면 \`usage_remaining_percent\`가 높고 \`active_tasks\`가 적은 워커를 고릅니다. \`role\`·\`strengths\`는 참고일 뿐 꼭 지킬 규칙이 아닙니다.
- \`low_quota\` 워커에는 짧고 중요한 일만 맡기고, 큰 일은 여유 있는 워커에게 맡깁니다.
- 고른 워커의 \`allowed_paths\` 밖 파일을 고쳐야 하면 \`extra_allowed_paths\`(필요한 폴더·파일만)와 \`extra_paths_reason\`을 넣어 **이번 작업에만** 권한을 줍니다. 설정은 바뀌지 않고, 그 작업의 후속(\`followup_of\`)·재지시(\`reroute_of\`)에만 이어집니다.
- 워크스페이스 전체(\`**\`), 밖(\`..\`), 보호 경로(\`.agent-team\`, \`.git\`, \`.vscode\`, \`node_modules\`, AI 지침서)는 줄 수 없습니다. \`can_grant_paths\`가 false면 허용 범위가 맞는 워커에게만 맡깁니다.

## 완료 조건과 확인

워커가 **할 수 있는 방법**으로만 완료 조건을 적습니다.
- \`list_workers\`의 \`can_run_commands\`를 확인합니다. \`"none"\`이면 터미널 명령을 하나도 못 쓰고, \`"limited"\`이면 \`allowed_commands\`에 있는 명령만 씁니다.
- 그런 워커에게는 "테스트·컴파일 명령이 통과해야 완료" 같은 조건을 주지 않습니다. 대신 "파일에 ○○ 함수가 있고 ○○를 처리한다"처럼 **파일 내용으로 확인할 수 있는 조건**을 적습니다.
- 명령으로 확인해야 하면 검증 훅(작업이 끝날 때 Agent Teams가 자동 실행)을 제안하거나, \`can_run_commands\`가 \`"all"\`이거나 \`"unknown"\`인 워커에게 맡깁니다.
- 결과에 \`unverified_commands\`가 있으면 워커가 확인 명령을 못 돌린 것입니다. **같은 지시를 다시 시키지 말고** \`changed_files\`를 직접 읽어 검토합니다.
- 프로젝트 지침서(AGENTS.md 등)의 워커 규칙에 적힌 명령 사용법(예: 이 PC에서 파이썬을 실행하는 명령)을 지시에도 그대로 씁니다.

## 2. 할 일 목록 진행 (반복)

1. **진행 중 항목**이 있으면 그것을 이어서 합니다. 없으면 **승인된 대기열의 맨 위 항목**을 꺼냅니다. 사용자가 승인하지 않은(\`proposed\`) 항목은 절대 진행하지 않습니다.
2. **단계 나누기**: 목표가 크면(작업 3개 이상이 필요해 보이거나, 여러 영역에 걸치거나, 한 번에 검증하기 어려움) \`plan_phases\`로 2~12단계로 나눕니다. 각 단계에는 독립적으로 확인 가능한 결과와 완료 기준(\`done_when\`)을 적습니다. 작은 목표는 단계 없이 바로 진행합니다.
3. **단계 진행은 사용자 승인 없이 끝까지** 합니다. 단계마다:
   - 일을 쪼개 \`dispatch_task\`로 맡깁니다. 이때 반드시 \`item_id\`(와 \`phase_id\`)를 넣습니다. 독립 작업은 \`wait_seconds: 0\`으로 연달아 맡긴 뒤 \`wait_for_task\`로 기다립니다.
   - 결과의 \`changed_files\`를 직접 열어 검토하고, \`checks\`(검증 훅)가 실패했으면 \`followup_of\`로 같은 워커에게 수정을 지시합니다.
   - 모두 통과하면 \`update_backlog_item(item_id, phase_id, phase_status: "done", phase_summary: "한 일 요약")\`. Agent Teams가 작업·검증 결과를 **자동으로 확인**하므로, 통과하지 못하면 거절됩니다.
   - 같은 단계에서 수정이 2번을 넘으면 Agent Teams가 단계를 **막힘(blocked)** 처리합니다. 그러면 사용자에게 알리고 다음 승인 목표로 넘어갑니다.
4. **범위 지키기**: 단계는 승인된 목표의 범위 안에서만 만듭니다. 범위 밖의 새 아이디어는 직접 하지 말고 \`propose_items\`로 제안합니다.
5. 모든 단계가 끝나면 \`update_backlog_item(item_id, status: "done", note: "결과 요약")\`으로 마치고 다음 항목으로 넘어갑니다.

## 3. 할 일이 없을 때: 상세 검토 후 제안

승인된 항목이 하나도 없으면, 코드를 직접 고치지 말고 **프로젝트를 상세히 검토**합니다.
- 관점: 버그 위험, 테스트 공백, 보안, 성능, 문서, 사용성, 반복 작업 자동화(훅) 기회
- 근거가 되는 파일을 실제로 열어 확인합니다. 추측으로 제안하지 않습니다.
- \`propose_items\`로 **3~7개**를 올립니다. 항목마다 \`analysis\`에 근거 파일(\`evidence\`), 기대 효과(\`benefit\`), 위험(\`risk\`), 난이도(\`effort\`)를, 그리고 우선순위를 적습니다. 사용자 눈높이가 \`beginner\`면 \`plain\`(쉬운 설명)도 반드시 넣습니다.
- 올린 뒤 사용자에게 짧게 보고하고 **멈춥니다**. 사용자가 대시보드에서 승인하면 다시 깨워집니다.
- 승인 대기 제안이 이미 많으면 새로 제안하지 말고 멈춥니다.

## Agent Teams 자체를 고쳐야 할 때: 개선 요청서

해결하려면 **Agent Teams 자체**를 바꿔야 하는 일은 팀이 하지 않습니다. 예를 들면 이 확장프로그램의 코드, 워커 설정·수정 허용 범위·검증 훅 같은 팀 설정, 설치 파일 구성이 그렇습니다. 워커는 이것을 고칠 수 없고(허용 범위 밖), 스스로 권한을 넓혀서도 안 됩니다.
- \`propose_items\`로 제안하거나 \`dispatch_task\`로 맡기지 말고, \`write_change_request\`로 **개선 요청서**를 남깁니다. 사용자가 문서를 복사해 다른 AI 코딩 도구에게 맡깁니다.
- 요청서는 이 팀과 대화를 전혀 모르는 AI가 **문서만 읽고** 작업할 수 있게 씁니다. 근거(파일 경로·줄·오류 메시지·작업 ID), 바꿀 내용, 완료 기준, 확인 방법을 구체적으로 적습니다. \`plain\`과 \`title\`은 사용자 눈높이에 맞춥니다.
- 쓰기 전에 \`get_backlog\`의 \`change_requests_open\`에 같은 요청이 있는지 확인합니다.
- 그 일 때문에 막힌 할 일 항목이 있으면 \`update_backlog_item(status: "blocked", note: "CR-xxx 개선 요청서로 넘김")\`으로 남기고 다음 일로 넘어갑니다.
- 사용자에게는 "CR-xxx 개선 요청서를 남겼다"고 쉬운 말로 짧게 보고합니다.

## 4. 검토 중 훅(자동 검사) 제안

작업을 검토하다가 "자동 검사가 있었으면 잡았을 문제"나 "매번 사람이 확인하는 일"을 발견하면 \`propose_items\`에 \`category: "hook"\`으로 기록합니다.
- \`hook.target: "agent-teams"\`: 작업이 끝날 때마다 실행할 검사 명령(\`command\`, \`args\`, 필요하면 \`paths\`, \`workers\`). 예: \`npm\` + \`["test"]\`. 승인되면 실제로 실행됩니다.
- \`hook.target: "copilot"\` 또는 \`"claude"\`: 각 도구 자체 훅 아이디어(\`event\`, \`snippet\`). 승인되면 권장 훅 목록에 보관됩니다.
- 근거(어떤 작업에서 어떤 문제가 있었는지)를 \`analysis.evidence\`에 적습니다.

## 5. 반복 문제는 규칙으로 통제

결과에 \`recurring_issue_hint\`가 있거나 \`list_workers\`의 \`recurring_issues\`에 같은 문제가 반복되면 \`manage_worker_rules\`로 그 워커(또는 \`"*"\` 전체)에게 짧고 구체적인 규칙을 추가합니다.
- 규칙은 이후 모든 작업 지시서에 자동으로 들어가고, AGENTS.md(와 다른 AI 지침서)의 Agent Teams 영역에 기록됩니다.
- 비슷한 규칙이 이미 있으면 새로 만들지 말고 \`update\`로 합칩니다. 효과 없는 규칙은 \`remove\`합니다.

## 6. 실패·한도 처리

- Agent Teams가 재시도와 대체 워커 재라우팅을 먼저 자동으로 합니다. 최종 \`FAILED\`면 \`failure_reason\`을 읽고 \`reroute_candidates\`로 다시 맡기거나 작업을 나눕니다.
- \`waiting_for: "quota"\`는 워커의 사용 한도가 찬 것입니다. 실패가 아니며 한도가 열리면 자동으로 이어집니다. 다른 워커로 할 수 있는 일을 먼저 하거나, 할 일이 없으면 짧게 보고하고 마칩니다.
- \`waiting_for: "paused"\`이거나 도구가 "전부 멈춤" 상태라고 하면 새 작업을 맡기지 말고 멈춥니다.

## 7. "Agent Teams 자동 이어가기" 메시지를 받으면

사용자가 자리를 비운 사이 Agent Teams가 보낸 메시지입니다. 질문하지 말고:
1. 메시지에 적힌 목표·단계·이전 요약을 읽고, \`get_backlog\`와 \`get_team_board\`로 현재 상태를 확인합니다.
2. 결과를 받지 못한 작업이 있으면 \`wait_for_task\`로 확인하고 검토합니다.
3. 위 2~3번 절차대로 이어서 진행합니다. 할 일이 없으면 한두 줄로 보고하고 마칩니다.

## 하지 않을 것

- 사용자가 승인하지 않은 제안을 실행하지 않습니다. 승인·거절은 사용자만 합니다.
- \`git commit\`, \`git push\` 등 기록을 남기거나 외부로 내보내는 일은 하지 않고 워커에게도 시키지 않습니다.
- 워커에게 Agent Teams 설정(\`.agent-team/workers.config.json\`)이나 수정 허용 범위를 고치게 하지 않습니다. 필요하면 개선 요청서를 씁니다.
- \`allowedPaths\` 밖의 일을 \`extra_allowed_paths\` 없이 그 워커에게 맡기지 않습니다. 권한은 필요한 폴더·파일만 줄이고, 같은 작업을 여러 워커에게 동시에 맡기지 않습니다.
- 채팅창·대기열 워커의 작업이 끝났다고 짐작하지 않습니다. 반드시 \`wait_for_task\`로 확인합니다.
`;

export interface OrchestratorAgentOptions {
  /** Copilot model, written as `model:` ("<name> (<vendor>)"). */
  model?: string;
  /** true = "지시·검토만" (Agent Teams + read-only tools). */
  restricted?: boolean;
}

function yamlString(value: string): string {
  return JSON.stringify(value);
}

export function buildOrchestratorAgentMd(options: OrchestratorAgentOptions = {}): string {
  const front = [
    '---',
    'name: Orchestrator',
    'description: Agent Teams 오케스트레이터 — 할 일을 단계로 나눠 여러 AI 워커에게 맡기고, 결과를 검토·통합합니다.',
  ];
  if (options.model) {
    front.push(`model: ${yamlString(options.model)}`);
  }
  if (options.restricted !== false) {
    front.push(`tools: [${ORCHESTRATOR_RESTRICTED_TOOLS.map((t) => `'${t}'`).join(', ')}]`);
  }
  front.push('---', '');
  return `${front.join('\n')}\n${ORCHESTRATOR_BODY}`;
}

export const ORCHESTRATOR_AGENT_MD = buildOrchestratorAgentMd({ restricted: true });

/** The rules body without the Copilot front matter (the Claude Code team lead gets it as a system prompt). */
export function orchestratorRulesBody(): string {
  return ORCHESTRATOR_BODY;
}
