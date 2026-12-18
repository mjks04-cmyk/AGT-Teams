/**
 * Who reads what the team writes: the user picks it on the dashboard board ("설명 눈높이").
 * Stored as `audience` in workers.config.json so the MCP server (a separate process) sees it too.
 */
export type Audience = 'beginner' | 'developer';

export const AUDIENCE_LABEL: Record<Audience, string> = { beginner: '비개발자', developer: '개발자' };

/** Missing or unknown → beginner: the dashboard is written for people who do not code. */
export function audienceOf(config?: { audience?: unknown }): Audience {
  return config?.audience === 'developer' ? 'developer' : 'beginner';
}

/** How the team lead should write for the user (sent in MCP responses and wake messages). */
export function audienceGuide(audience: Audience): string {
  return audience === 'beginner'
    ? '사용자는 비개발자입니다. 사용자에게 보이는 글(채팅 보고, 제안의 title·plain, 단계 요약, 완료 메모)은 전문용어·파일 경로·함수명·영어 약어 없이 쉬운 우리말로 짧게 쓰세요. "지금 무엇이 문제인지 → 하면 무엇이 좋아지는지 → 주의할 점" 순서로 쓰고, 꼭 필요한 용어는 괄호로 풀어 주세요. 워커에게 주는 지시(dispatch_task의 instruction)와 제안의 detail은 정확한 기술 용어로 그대로 씁니다.'
    : '사용자는 개발자입니다. 보고와 제안은 정확한 기술 용어로 간결하게 쓰세요. 파일 경로·함수명·명령을 그대로 적어도 됩니다.';
}

/** Extra rule for a worker's result summary, which the user reads on the task card. */
export function workerSummaryRule(audience: Audience): string | undefined {
  return audience === 'beginner'
    ? 'summary는 비개발자 사용자가 작업 카드에서 읽습니다. 파일 경로·함수명·전문용어 없이 "무엇이 바뀌었고 무엇이 좋아졌는지"를 쉬운 우리말 1~3문장으로 쓰세요. 기술적인 세부 내용은 notes에 적으세요.'
    : undefined;
}

/** Prompt that turns one AI proposal into a plain explanation (dashboard [쉽게 풀어 보기]). */
export function plainExplainPrompt(item: { title: string; detail: string; analysis?: { benefit?: string; risk?: string; effort?: string } }): string {
  return [
    '아래는 개발 AI가 프로젝트 개선을 제안한 내용입니다. 개발을 모르는 사람이 승인할지 판단할 수 있도록 쉬운 우리말로 풀어 주세요.',
    '- 3~4문장, 600자 이내. 전문용어·파일 경로·함수명·영어 약어는 쓰지 말고, 꼭 필요하면 괄호로 풀어 주세요.',
    '- 순서: 지금 무엇이 불편하거나 위험한지 → 승인하면 무엇이 좋아지는지 → 주의할 점.',
    '- 머리말·제목·목록 기호 없이 본문만 쓰세요.',
    '',
    `제목: ${item.title}`,
    `내용: ${item.detail}`,
    item.analysis?.benefit ? `기대 효과: ${item.analysis.benefit}` : '',
    item.analysis?.risk ? `위험: ${item.analysis.risk}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
