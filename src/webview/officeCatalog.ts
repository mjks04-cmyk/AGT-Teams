// Shared theme & character catalog for the pixel office (Single Source of Truth).
// Pure TypeScript (no vscode import) so officeModel, DashboardProvider, tests, and webview scripts all stay in sync.

export type OfficeThemeId = 'office' | 'cafe' | 'camp' | 'space' | 'pastel' | 'lab' | 'arcade';

export interface OfficeThemeMeta {
  readonly id: OfficeThemeId;
  readonly name: string;
  readonly icon: string;
  readonly heading: string;
}

export const OFFICE_THEMES: readonly OfficeThemeMeta[] = [
  { id: 'office', name: '팀 사무실', icon: '🏢', heading: '👥 팀 사무실' },
  { id: 'cafe', name: '아늑한 카페', icon: '☕', heading: '☕ 아늑한 카페' },
  { id: 'camp', name: '밤하늘 캠프', icon: '🏕️', heading: '🏕️ 밤하늘 캠프' },
  { id: 'space', name: '우주 정거장', icon: '🚀', heading: '🚀 우주 정거장' },
  { id: 'pastel', name: '파스텔 마법 룸', icon: '🌸', heading: '🌸 파스텔 마법 룸' },
  { id: 'lab', name: '포켓 연구실', icon: '🔬', heading: '🔬 포켓 연구실' },
  { id: 'arcade', name: '레트로 게임 아지트', icon: '🕹️', heading: '🕹️ 레트로 게임 아지트' },
] as const;

export type CharacterGroupId = 'default' | 'teenieping' | 'pokemon' | 'chiikawa';

export interface CharacterGroupMeta {
  readonly id: CharacterGroupId;
  readonly label: string;
}

export const CHARACTER_GROUPS: readonly CharacterGroupMeta[] = [
  { id: 'default', label: '기본' },
  { id: 'teenieping', label: '티니핑' },
  { id: 'pokemon', label: '포켓몬' },
  { id: 'chiikawa', label: '치이카와' },
] as const;

export type OfficeCharacterId =
  | 'default'
  | 'teenie-heartsping'
  | 'teenie-lalaping'
  | 'teenie-chachaping'
  | 'teenie-banggeul'
  | 'poke-pikachu'
  | 'poke-charmander'
  | 'poke-squirtle'
  | 'poke-bulbasaur'
  | 'poke-eevee'
  | 'poke-gengar'
  | 'chiikawa-chiikawa'
  | 'chiikawa-hachiware'
  | 'chiikawa-usagi'
  | 'chiikawa-momonga';

export interface OfficeCharacterMeta {
  readonly id: OfficeCharacterId;
  readonly group: CharacterGroupId;
  readonly name: string;
  readonly color: string;
  readonly pawColor: string;
}

export const OFFICE_CHARACTERS: readonly OfficeCharacterMeta[] = [
  { id: 'default', group: 'default', name: '기본 (자동)', color: '#8a8f98', pawColor: '#f6cfa6' },
  { id: 'teenie-heartsping', group: 'teenieping', name: '하츄핑', color: '#ff6fa8', pawColor: '#ffe0cc' },
  { id: 'teenie-lalaping', group: 'teenieping', name: '라라핑', color: '#b388eb', pawColor: '#ffe0cc' },
  { id: 'teenie-chachaping', group: 'teenieping', name: '샤샤핑', color: '#67d5d5', pawColor: '#ffe0cc' },
  { id: 'teenie-banggeul', group: 'teenieping', name: '방글핑', color: '#ffb74d', pawColor: '#ffe0cc' },
  { id: 'poke-pikachu', group: 'pokemon', name: '피카츄', color: '#f7cc31', pawColor: '#f7cc31' },
  { id: 'poke-charmander', group: 'pokemon', name: '파이리', color: '#f27435', pawColor: '#f27435' },
  { id: 'poke-squirtle', group: 'pokemon', name: '꼬부기', color: '#5ec2e6', pawColor: '#5ec2e6' },
  { id: 'poke-bulbasaur', group: 'pokemon', name: '이상해씨', color: '#5cc49c', pawColor: '#5cc49c' },
  { id: 'poke-eevee', group: 'pokemon', name: '이브이', color: '#c28a52', pawColor: '#c28a52' },
  { id: 'poke-gengar', group: 'pokemon', name: '팬텀', color: '#7e57c2', pawColor: '#7e57c2' },
  { id: 'chiikawa-chiikawa', group: 'chiikawa', name: '치이카와', color: '#f5b8c8', pawColor: '#fffaf5' },
  { id: 'chiikawa-hachiware', group: 'chiikawa', name: '하치와레', color: '#6ca8e8', pawColor: '#ffffff' },
  { id: 'chiikawa-usagi', group: 'chiikawa', name: '우사기', color: '#f7df8c', pawColor: '#fff1b8' },
  { id: 'chiikawa-momonga', group: 'chiikawa', name: '모몽가', color: '#9ad4f5', pawColor: '#ffffff' },
] as const;

const THEME_BY_ID = new Map<string, OfficeThemeMeta>(OFFICE_THEMES.map((t) => [t.id, t]));
const CHARACTER_BY_ID = new Map<string, OfficeCharacterMeta>(OFFICE_CHARACTERS.map((c) => [c.id, c]));

export function normalizeThemeId(value: unknown): OfficeThemeId {
  if (typeof value === 'string' && THEME_BY_ID.has(value)) {
    return value as OfficeThemeId;
  }
  return 'office';
}

export function normalizeCharacterId(value: unknown): OfficeCharacterId {
  if (typeof value === 'string' && CHARACTER_BY_ID.has(value)) {
    return value as OfficeCharacterId;
  }
  return 'default';
}

export function normalizeCharacterMap(value: unknown): Record<string, OfficeCharacterId> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, OfficeCharacterId> = {};
  for (const [agentId, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!agentId) continue;
    const normalized = normalizeCharacterId(raw);
    if (normalized !== 'default') {
      out[agentId] = normalized;
    }
  }
  return out;
}

export function getThemeMeta(id: unknown): OfficeThemeMeta {
  return THEME_BY_ID.get(normalizeThemeId(id)) ?? OFFICE_THEMES[0];
}

export function getCharacterMeta(id: unknown): OfficeCharacterMeta {
  return CHARACTER_BY_ID.get(normalizeCharacterId(id)) ?? OFFICE_CHARACTERS[0];
}

function safeJson(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

export const OFFICE_CATALOG_SCRIPT =
  '(function () {\n' +
  "  'use strict';\n" +
  '  window.AgentOfficeCatalog = ' +
  safeJson({
    themes: OFFICE_THEMES,
    groups: CHARACTER_GROUPS,
    characters: OFFICE_CHARACTERS,
  }) +
  ';\n' +
  '})();\n';

export const OFFICE_CHARACTER_DOT_CSS = OFFICE_CHARACTERS.filter((c) => c.id !== 'default')
  .map((c) => `.dot.ch-${c.id} { background: ${c.color}; }`)
  .join(' ');
