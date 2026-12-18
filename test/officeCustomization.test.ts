import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import type { TeamState } from '../src/shared/types';
import { buildOfficeView, type AgentState } from '../src/webview/officeModel';

function emptyState(): TeamState {
  return {
    version: 1,
    tasks: [],
    locks: [],
    updatedAt: '2026-12-17T00:00:00.000Z',
    backlog: [],
    workerPauses: {},
    workerUsage: {},
    orchestrator: { calls: {} },
    control: { paused: false },
    autoContinue: { wakesToday: 0, wakeTimes: [], noProgressCount: 0 },
  };
}
import {
  CHARACTER_GROUPS,
  OFFICE_CATALOG_SCRIPT,
  OFFICE_CHARACTER_DOT_CSS,
  OFFICE_CHARACTERS,
  OFFICE_THEMES,
  getCharacterMeta,
  getThemeMeta,
  normalizeCharacterId,
  normalizeCharacterMap,
  normalizeThemeId,
} from '../src/webview/officeCatalog';
import { OFFICE_CHARACTERS_SCRIPT } from '../src/webview/officeCharacters';
import { OFFICE_THEMES_SCRIPT } from '../src/webview/officeThemes';
import { PIXEL_OFFICE_CSS, PIXEL_OFFICE_SCRIPT } from '../src/webview/pixelOffice';
import { DASHBOARD_SCRIPT } from '../src/webview/dashboardAssets';

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function createMockCanvas() {
  let fillRectCount = 0;
  let drawImageCount = 0;
  let fillTextCount = 0;
  const ctx = {
    fillStyle: '',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: true,
    setTransform() {},
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate(rad: number) {
      assert.ok(Number.isFinite(rad), `rotate NaN/Inf: ${rad}`);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h), `fillRect NaN/Inf: ${x},${y},${w},${h}`);
      fillRectCount++;
    },
    drawImage(_img: unknown, x: number, y: number) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `drawImage NaN/Inf: ${x},${y}`);
      drawImageCount++;
    },
    measureText(str: string) {
      return { width: String(str).length * 4 };
    },
    fillText(_str: string, x: number, y: number) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `fillText NaN/Inf: ${x},${y}`);
      fillTextCount++;
    },
  };
  return {
    width: 0,
    height: 0,
    style: { width: '', height: '', cursor: '' },
    title: '',
    parentElement: { clientWidth: 480 },
    getContext() {
      return ctx;
    },
    addEventListener() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 480, height: 240 };
    },
    stats() {
      return { fillRectCount, drawImageCount, fillTextCount };
    },
  };
}

function createWebviewSandbox(dark = true) {
  const listeners: Record<string, unknown> = {};
  const sandbox: Record<string, unknown> = {
    Math,
    Date,
    Object,
    Array,
    Number,
    String,
    parseInt,
    isNaN,
    console,
    document: {
      body: {
        classList: {
          contains(cls: string) {
            return dark && cls === 'vscode-dark';
          },
        },
      },
      createElement(tag: string) {
        if (tag === 'canvas') {
          return createMockCanvas();
        }
        return {};
      },
    },
    devicePixelRatio: 1,
    Image: class MockImage {
      complete = false;
      naturalWidth = 0;
      naturalHeight = 0;
      onload: (() => void) | null = null;
      private _src = '';
      get src() {
        return this._src;
      }
      set src(v: string) {
        this._src = v;
        this.complete = true;
        this.naturalWidth = 64;
        this.naturalHeight = 64;
        if (this.onload) this.onload();
      }
    },
    requestAnimationFrame() {
      return 1;
    },
    addEventListener(k: string, fn: unknown) {
      listeners[k] = fn;
    },
  };
  sandbox.window = sandbox;
  return vm.createContext(sandbox);
}

test('officeCatalog: 테마 7종과 캐릭터 15종(4그룹)이 중복 없이 정의되고 정규화·폴백이 동작함', () => {
  assert.deepEqual(
    OFFICE_THEMES.map((t) => t.id),
    ['office', 'cafe', 'camp', 'space', 'pastel', 'lab', 'arcade'],
  );
  for (const theme of OFFICE_THEMES) {
    assert.ok(theme.name.length > 0);
    assert.ok(theme.heading.length > 0);
    assert.equal(getThemeMeta(theme.id).id, theme.id);
  }
  assert.equal(normalizeThemeId('cafe'), 'cafe');
  assert.equal(normalizeThemeId('nonexistent'), 'office');
  assert.equal(normalizeThemeId(undefined), 'office');
  assert.equal(getThemeMeta('unknown').id, 'office');

  assert.deepEqual(
    CHARACTER_GROUPS.map((g) => g.id),
    ['default', 'teenieping', 'pokemon', 'chiikawa'],
  );
  assert.equal(OFFICE_CHARACTERS.length, 15);
  const charIds = new Set(OFFICE_CHARACTERS.map((c) => c.id));
  assert.equal(charIds.size, OFFICE_CHARACTERS.length, '캐릭터 ID 중복 없음');

  const expectedIds = [
    'default',
    'teenie-heartsping',
    'teenie-lalaping',
    'teenie-chachaping',
    'teenie-banggeul',
    'poke-pikachu',
    'poke-charmander',
    'poke-squirtle',
    'poke-bulbasaur',
    'poke-eevee',
    'poke-gengar',
    'chiikawa-chiikawa',
    'chiikawa-hachiware',
    'chiikawa-usagi',
    'chiikawa-momonga',
  ];
  assert.deepEqual(OFFICE_CHARACTERS.map((c) => c.id), expectedIds);
  for (const ch of OFFICE_CHARACTERS) {
    assert.match(ch.color, HEX_COLOR, `${ch.id} color는 6자리 hex`);
    assert.match(ch.pawColor, HEX_COLOR, `${ch.id} pawColor는 6자리 hex`);
    assert.equal(getCharacterMeta(ch.id).id, ch.id);
  }

  assert.equal(normalizeCharacterId('poke-pikachu'), 'poke-pikachu');
  assert.equal(normalizeCharacterId('unknown-char'), 'default');
  assert.equal(normalizeCharacterId(null), 'default');
  assert.deepEqual(
    normalizeCharacterMap({
      orchestrator: 'chiikawa-hachiware',
      'claude-code': 'poke-pikachu',
      agy: 'default',
      bad: 'does-not-exist',
      num: 123,
    }),
    {
      orchestrator: 'chiikawa-hachiware',
      'claude-code': 'poke-pikachu',
    },
  );
  assert.deepEqual(normalizeCharacterMap(null), {});
  assert.deepEqual(normalizeCharacterMap(['invalid']), {});
});

test('officeModel: buildOfficeView가 theme과 워커별 character를 반영하고 알 수 없는 값은 기본값으로 폴백함', () => {
  const s = emptyState();
  const config = {
    version: 1,
    workers: [
      { id: 'claude-code', name: 'Claude', enabled: true, mode: 'cli', role: '', allowedPaths: [], fallbackWorkers: [], cliConfig: { command: 'claude', args: [] } },
      { id: 'antigravity-chat', name: 'Antigravity', enabled: true, mode: 'queue', role: '', allowedPaths: [], fallbackWorkers: [], queueConfig: { chatAdapter: 'antigravity' } },
    ],
  } as never;

  const view = buildOfficeView(s, config, {
    theme: 'pastel',
    characters: {
      orchestrator: 'teenie-heartsping',
      'claude-code': 'poke-pikachu',
      'antigravity-chat': 'invalid-id',
    },
  });
  assert.equal(view.theme, 'pastel');
  assert.equal(view.agents[0].character, 'teenie-heartsping');
  assert.equal(view.agents[1].character, 'poke-pikachu');
  assert.equal(view.agents[2].character, 'default');

  const fallback = buildOfficeView(s, config, { theme: 'unknown-room' });
  assert.equal(fallback.theme, 'office');
  assert.ok(fallback.agents.every((a) => a.character === 'default'));
});

test('웹뷰 테마·캐릭터 스크립트와 CSS의 CSP/문법 제약 및 64x64 PNG 스프라이트 무결성 검사', () => {
  const scripts = [
    ['OFFICE_CATALOG_SCRIPT', OFFICE_CATALOG_SCRIPT],
    ['OFFICE_THEMES_SCRIPT', OFFICE_THEMES_SCRIPT],
    ['OFFICE_CHARACTERS_SCRIPT', OFFICE_CHARACTERS_SCRIPT],
    ['PIXEL_OFFICE_SCRIPT', PIXEL_OFFICE_SCRIPT],
    ['DASHBOARD_SCRIPT', DASHBOARD_SCRIPT],
  ] as const;

  for (const [name, script] of scripts) {
    assert.doesNotThrow(() => new Function(script), `${name} 문법 오류`);
    assert.ok(!script.includes('`'), `${name}에 백틱 금지`);
    assert.ok(!script.includes('${'), `${name}에 템플릿 리터럴 금지`);
    assert.ok(!/setAttribute\('style'/.test(script), `${name}에 setAttribute('style') 금지`);
    assert.ok(!/style:\s*'/.test(script), `${name}에 인라인 style 속성 금지`);
  }

  for (const ch of OFFICE_CHARACTERS) {
    if (ch.id === 'default') continue;
    assert.ok(OFFICE_CHARACTER_DOT_CSS.includes(`.dot.ch-${ch.id}`), `CSS에 .dot.ch-${ch.id} 누락`);
    assert.ok(PIXEL_OFFICE_CSS.includes(`.dot.ch-${ch.id}`), `PIXEL_OFFICE_CSS에 .dot.ch-${ch.id} 포함`);
  }

  const ctx = createWebviewSandbox(true);
  vm.runInContext(OFFICE_CATALOG_SCRIPT, ctx);
  vm.runInContext(OFFICE_THEMES_SCRIPT, ctx);
  vm.runInContext(OFFICE_CHARACTERS_SCRIPT, ctx);

  const chars = (ctx as unknown as {
    AgentOfficeCharacters: Record<string, { paw: string; src: string; motion: { move: string; fx: string; fxColors: string[] } }>;
  }).AgentOfficeCharacters;
  const themes = (ctx as unknown as { AgentOfficeThemes: Record<string, { palette: unknown; drawRoom: unknown; drawRest: unknown; drawSeat: unknown }> }).AgentOfficeThemes;

  for (const theme of OFFICE_THEMES) {
    assert.ok(themes[theme.id], `테마 렌더러 누락: ${theme.id}`);
    assert.equal(typeof themes[theme.id].palette, 'function', `${theme.id}.palette`);
    assert.equal(typeof themes[theme.id].drawRoom, 'function', `${theme.id}.drawRoom`);
    assert.equal(typeof themes[theme.id].drawRest, 'function', `${theme.id}.drawRest`);
    assert.equal(typeof themes[theme.id].drawSeat, 'function', `${theme.id}.drawSeat`);
  }

  const VALID_MOVES = new Set(['flutter', 'hopfly', 'scurry', 'waddle', 'stomp', 'trot', 'ghost', 'mochi', 'hyper']);
  const VALID_FX = new Set(['heart', 'note', 'sparkle', 'star', 'bolt', 'ember', 'bubble', 'leaf', 'wisp', 'mochi']);
  const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  for (const ch of OFFICE_CHARACTERS) {
    if (ch.id === 'default') continue;
    const def = chars[ch.id];
    assert.ok(def, `캐릭터 스프라이트 데이터 누락: ${ch.id}`);
    assert.match(def.paw, HEX_COLOR, `${ch.id}.paw 유효한 hex`);
    assert.ok(def.motion, `${ch.id}.motion 프로파일 필수`);
    assert.ok(VALID_MOVES.has(def.motion.move), `${ch.id}.motion.move 유효하지 않음: ${def.motion.move}`);
    assert.ok(VALID_FX.has(def.motion.fx), `${ch.id}.motion.fx 유효하지 않음: ${def.motion.fx}`);
    assert.ok(Array.isArray(def.motion.fxColors) && def.motion.fxColors.length >= 2, `${ch.id}.motion.fxColors 최소 2색`);
    for (const fc of def.motion.fxColors) {
      assert.match(fc, HEX_COLOR, `${ch.id}.motion.fxColors 유효한 hex`);
    }
    assert.ok(def.src.startsWith('data:image/png;base64,'), `${ch.id}.src는 PNG data URI여야 함`);
    const raw = Buffer.from(def.src.slice('data:image/png;base64,'.length), 'base64');
    assert.ok(raw.length > 200, `${ch.id} PNG 데이터 크기 정상`);
    assert.deepEqual(raw.subarray(0, 8), PNG_SIG, `${ch.id} PNG 시그니처 유효`);
    const w = raw.readUInt32BE(16);
    const h = raw.readUInt32BE(20);
    assert.equal(w, 64, `${ch.id} PNG 너비 64px`);
    assert.equal(h, 64, `${ch.id} PNG 높이 64px`);
  }
});

test('캔버스 렌더링 통합 검증: 7종 테마 × 15종 캐릭터 × 9종 상태가 다크/라이트 모두 오류 없이 그려짐', () => {
  const states: AgentState[] = ['idle', 'assigned', 'working', 'chat', 'retry', 'quota', 'failed', 'done', 'paused'];

  for (const dark of [true, false]) {
    const ctx = createWebviewSandbox(dark);
    vm.runInContext(OFFICE_CATALOG_SCRIPT, ctx);
    vm.runInContext(OFFICE_THEMES_SCRIPT, ctx);
    vm.runInContext(OFFICE_CHARACTERS_SCRIPT, ctx);
    vm.runInContext(PIXEL_OFFICE_SCRIPT, ctx);

    const canvas = createMockCanvas();
    const officeApi = (ctx as unknown as { AgentOffice: { create: (c: unknown, o: unknown) => { update: (v: unknown) => void; step: () => void; draw: () => void; snapAll: () => void } } }).AgentOffice;
    const office = officeApi.create(canvas, {});

    for (const theme of OFFICE_THEMES) {
      const agents = OFFICE_CHARACTERS.map((ch, idx) => ({
        id: idx === 0 ? 'orchestrator' : `worker-${idx}`,
        name: ch.name,
        kind: idx === 0 ? 'orchestrator' : (['claude', 'antigravity', 'gemini', 'other'] as const)[idx % 4],
        color: ch.color,
        character: ch.id,
        state: states[idx % states.length],
        label: ch.name,
        bubble: states[idx % states.length] === 'working' ? '파일 수정 중' : 'z',
      }));

      office.update({ theme: theme.id, boardCards: 5, agents });
      for (let tick = 0; tick < 6; tick++) {
        office.step();
        office.draw();
      }
      office.snapAll();
      office.draw();
    }

    // Unknown theme & character fallback at runtime
    office.update({
      theme: 'totally-unknown-theme',
      boardCards: 2,
      agents: [{ id: 'orchestrator', name: '팀장', kind: 'orchestrator', color: '#2fa36b', character: 'totally-unknown-char', state: 'working', label: '일하는 중', bubble: '작업 중' }],
    });
    office.step();
    office.draw();

    const stats = canvas.stats();
    assert.ok(stats.fillRectCount > 100, '배경/가구 사각형이 실제로 그려짐');
    assert.ok(stats.drawImageCount > 100, '캐릭터 스프라이트가 실제로 그려짐');
  }
});

test('package.json 설정 스키마에 테마 7종 enum과 캐릭터 맵 설정이 일치하게 선언됨', () => {
  const pkgPath = path.join(process.cwd(), 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const props = pkg.contributes.configuration.properties;
  assert.ok(props['agentTeams.office.theme'], 'agentTeams.office.theme 설정 필요');
  assert.deepEqual(
    props['agentTeams.office.theme'].enum,
    OFFICE_THEMES.map((t) => t.id),
  );
  assert.equal(props['agentTeams.office.theme'].default, 'office');
  assert.ok(props['agentTeams.office.characters'], 'agentTeams.office.characters 설정 필요');
  assert.equal(props['agentTeams.office.characters'].type, 'object');
});

test('대시보드 UI 검증: 테마 드롭다운·그룹별 캐릭터 선택기가 렌더링되고 변경 시 올바른 메시지를 전송함', () => {
  interface FakeNode {
    tagName: string;
    attrs: Record<string, string>;
    children: FakeNode[];
    parentNode: FakeNode | null;
    listeners: Record<string, ((e: unknown) => void)[]>;
    textContent: string;
    className: string;
    value: string;
    checked: boolean;
    open?: boolean;
    defaultOpen?: boolean;
    style: Record<string, string>;
    title: string;
    width?: number;
    height?: number;
    id?: string;
    appendChild(child: FakeNode): FakeNode;
    replaceChildren(...kids: FakeNode[]): void;
    setAttribute(k: string, v: string): void;
    getAttribute(k: string): string | null;
    addEventListener(k: string, fn: (e: unknown) => void): void;
    querySelectorAll(sel: string): FakeNode[];
    contains(other: FakeNode): boolean;
    blur(): void;
    getContext?: () => unknown;
    getBoundingClientRect?: () => { left: number; top: number; width: number; height: number; bottom: number };
  }

  function makeNode(tag: string, text = ''): FakeNode {
    const node: FakeNode = {
      tagName: tag.toUpperCase(),
      attrs: {},
      children: [],
      parentNode: null,
      listeners: {},
      textContent: text,
      className: '',
      value: '',
      checked: false,
      style: {},
      title: '',
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      replaceChildren(...kids) {
        node.children = [];
        for (const k of kids) {
          node.appendChild(k);
        }
      },
      setAttribute(k, v) {
        node.attrs[k] = v;
        if (k === 'id') node.id = v;
        if (k === 'open') node.open = true;
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(node.attrs, k) ? node.attrs[k] : null;
      },
      addEventListener(k, fn) {
        (node.listeners[k] ||= []).push(fn);
      },
      querySelectorAll(sel) {
        const out: FakeNode[] = [];
        const walk = (n: FakeNode) => {
          for (const c of n.children) {
            if (sel === 'details' && c.tagName === 'DETAILS') out.push(c);
            else if (sel === 'select' && c.tagName === 'SELECT') out.push(c);
            else if (sel === 'optgroup' && c.tagName === 'OPTGROUP') out.push(c);
            else if (sel === 'option' && c.tagName === 'OPTION') out.push(c);
            else if (sel === 'summary' && c.tagName === 'SUMMARY') out.push(c);
            else if (sel.startsWith('.') && c.className.split(/\s+/).includes(sel.slice(1))) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      contains(other) {
        if (other === node) return true;
        return node.children.some((c) => c.contains(other));
      },
      blur() {},
    };
    if (tag.toLowerCase() === 'canvas') {
      const mock = createMockCanvas();
      node.getContext = () => mock.getContext();
      node.getBoundingClientRect = () => ({ ...mock.getBoundingClientRect(), bottom: 240 });
    }
    return node;
  }

  const app = makeNode('div');
  app.id = 'app';
  const posted: Record<string, unknown>[] = [];
  const winListeners: Record<string, ((e: unknown) => void)[]> = {};

  const sandbox: Record<string, unknown> = {
    Math,
    Date,
    Object,
    Array,
    Number,
    String,
    JSON,
    parseInt,
    isNaN,
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    requestAnimationFrame: () => 1,
    devicePixelRatio: 1,
    scrollY: 0,
    scrollTo: () => {},
    scrollBy: () => {},
    matchMedia: () => ({ matches: false }),
    acquireVsCodeApi: () => ({
      getState: () => ({ tab: 'home' }),
      setState: () => {},
      postMessage: (m: Record<string, unknown>) => posted.push(m),
    }),
    addEventListener: (k: string, fn: (e: unknown) => void) => {
      (winListeners[k] ||= []).push(fn);
    },
    document: {
      activeElement: null,
      body: { classList: { contains: (c: string) => c === 'vscode-dark' } },
      getElementById: (id: string) => (id === 'app' ? app : null),
      createElement: (tag: string) => makeNode(tag),
      createTextNode: (txt: string) => makeNode('#text', txt),
      addEventListener: () => {},
      querySelectorAll: () => [],
    },
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(OFFICE_CATALOG_SCRIPT, ctx);
  vm.runInContext(OFFICE_THEMES_SCRIPT, ctx);
  vm.runInContext(OFFICE_CHARACTERS_SCRIPT, ctx);
  vm.runInContext(PIXEL_OFFICE_SCRIPT, ctx);
  vm.runInContext(DASHBOARD_SCRIPT, ctx);

  // Feed state with cafe theme & custom character
  for (const fn of winListeners.message || []) {
    fn({
      data: {
        type: 'state',
        workspace: 'demo',
        hasConfig: true,
        lead: { engine: 'copilot', name: '팀장 (Copilot)', models: [], efforts: [], messages: [] },
        workers: [{ id: 'claude-code', name: 'Claude', enabled: true, mode: 'cli', role: '', allowedPaths: [], fallbackWorkers: [] }],
        tasks: [],
        locks: [],
        settings: { autoSend: true, animation: false, theme: 'cafe', characters: { 'claude-code': 'poke-pikachu' }, autoContinue: { enabled: false } },
        audience: 'beginner',
        project: { purpose: '' },
        changeRequests: [],
        control: { paused: false },
        openWork: false,
        office: {
          theme: 'cafe',
          boardCards: 1,
          agents: [
            { id: 'orchestrator', name: '팀장 (Copilot)', kind: 'orchestrator', color: '#2fa36b', character: 'default', state: 'idle', label: '쉬는 중', bubble: 'z' },
            { id: 'claude-code', name: 'Claude', kind: 'claude', color: '#e07b39', character: 'poke-pikachu', state: 'working', label: '작업 중', bubble: '코딩' },
          ],
        },
        backlog: [],
        rules: [],
        issues: [],
        hooks: [],
        auto: {},
        costToday: 0,
      },
    });
  }

  // Verify fold summary shows cafe heading
  const summaries = app.querySelectorAll('summary');
  const allSummaryText = summaries.map((s) => s.children.map((c) => c.textContent).join('')).join('\n');
  assert.ok(allSummaryText.includes('☕ 아늑한 카페'), `테마 제목이 반영되어야 함: ${allSummaryText}`);

  // Verify theme picker has 7 themes and emits setOfficeTheme
  const themeSelects = app.querySelectorAll('.theme-pick');
  assert.equal(themeSelects.length, 1, '테마 선택 드롭다운 1개 존재');
  assert.equal(themeSelects[0].querySelectorAll('option').length, OFFICE_THEMES.length);
  themeSelects[0].value = 'arcade';
  themeSelects[0].listeners.change[0]({ target: themeSelects[0] });
  assert.ok(
    posted.some((m) => m.type === 'setOfficeTheme' && m.value === 'arcade'),
    '테마 변경 시 setOfficeTheme 메시지 전송',
  );

  // Verify grouped character selects exist for each agent and emit setAgentCharacter
  const charWraps = app.querySelectorAll('.char-pick');
  assert.equal(charWraps.length, 2, '에이전트 2명 모두 캐릭터 선택기 표시');
  const claudeSel = charWraps[1].querySelectorAll('select')[0];
  assert.equal(claudeSel.querySelectorAll('optgroup').length, CHARACTER_GROUPS.length);
  assert.equal(claudeSel.querySelectorAll('option').length, OFFICE_CHARACTERS.length);
  claudeSel.value = 'chiikawa-hachiware';
  claudeSel.listeners.change[0]({ target: claudeSel });
  assert.ok(
    posted.some((m) => m.type === 'setAgentCharacter' && m.agentId === 'claude-code' && m.value === 'chiikawa-hachiware'),
    '캐릭터 변경 시 setAgentCharacter 메시지 전송',
  );

  // Verify agent dot classes reflect custom character vs default
  assert.equal(app.querySelectorAll('.c-orchestrator').length, 1, '기본 캐릭터 팀장은 .c-orchestrator 사용');
  assert.equal(app.querySelectorAll('.ch-poke-pikachu').length, 1, '피카츄 선택 워커는 .ch-poke-pikachu 사용');
});

test('반응형 룸 축소: 확장창 너비가 480→240→160px로 줄어도 룸 전체가 비례 축소되고 모든 캐릭터가 화면 안에 유지됨', () => {
  let observedNode: unknown = null;
  let resizeCb: (() => void) | null = null;
  const ctx = createWebviewSandbox(true);
  (ctx as unknown as Record<string, unknown>).ResizeObserver = class {
    constructor(cb: () => void) {
      resizeCb = cb;
    }
    observe(node: unknown) {
      observedNode = node;
    }
    disconnect() {}
  };
  vm.runInContext(OFFICE_CATALOG_SCRIPT, ctx);
  vm.runInContext(OFFICE_THEMES_SCRIPT, ctx);
  vm.runInContext(OFFICE_CHARACTERS_SCRIPT, ctx);
  vm.runInContext(PIXEL_OFFICE_SCRIPT, ctx);

  const container = { clientWidth: 480 };
  const canvas = createMockCanvas();
  canvas.parentElement = container;
  const officeApi = (ctx as unknown as {
    AgentOffice: {
      create: (
        c: unknown,
        o: unknown,
      ) => {
        W: number;
        H: number;
        agents: Record<string, { x: number; y: number }>;
        update: (v: unknown) => void;
        resize: () => void;
        hit: (e: { clientX: number; clientY: number }) => { data: { id: string } } | null;
      };
    };
  }).AgentOffice;
  const office = officeApi.create(canvas, { container });
  assert.equal(observedNode, container, 'ResizeObserver는 캔버스가 아니라 부모 컨테이너를 관찰해야 함');

  const agents = [
    { id: 'orchestrator', name: '팀장', kind: 'orchestrator', color: '#2fa36b', character: 'teenie-heartsping', state: 'working', label: '일', bubble: 'a' },
    { id: 'w1', name: 'W1', kind: 'claude', color: '#e07b39', character: 'poke-pikachu', state: 'working', label: '일', bubble: 'b' },
    { id: 'w2', name: 'W2', kind: 'antigravity', color: '#3b82f6', character: 'chiikawa-hachiware', state: 'idle', label: '쉼', bubble: 'z' },
    { id: 'w3', name: 'W3', kind: 'gemini', color: '#9b5de5', character: 'chiikawa-usagi', state: 'idle', label: '쉼', bubble: 'z' },
  ];
  office.update({ theme: 'office', boardCards: 3, agents });
  const baseW = office.W;

  for (const width of [480, 300, 220, 160]) {
    container.clientWidth = width;
    if (resizeCb) (resizeCb as () => void)();
    else office.resize();
    const cssW = parseFloat(canvas.style.width);
    assert.ok(cssW <= width, `컨테이너 폭 ${width}px에서 캔버스 CSS 폭(${cssW}px)이 넘치면 안 됨`);
    assert.ok(cssW >= width - 4, `캔버스 CSS 폭(${cssW}px)이 컨테이너 폭(${width}px)에 맞게 채워져야 함`);
    assert.equal(office.W, baseW, '폭이 변해도 논리 룸 너비는 유지되어 방 전체가 비례 축소되어야 함');
    for (const a of Object.values(office.agents)) {
      assert.ok(a.x >= 0 && a.x <= office.W, `캐릭터 x(${a.x})가 룸 안(0..${office.W})에 있어야 함`);
      assert.ok(a.y >= 0 && a.y <= office.H, `캐릭터 y(${a.y})가 룸 안(0..${office.H})에 있어야 함`);
    }
    // Hit test at scaled width
    const lead = office.agents.orchestrator;
    const scaleX = cssW / office.W;
    const cssH = parseFloat(canvas.style.height);
    const scaleY = cssH / office.H;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: cssW, height: cssH });
    const hit = office.hit({ clientX: lead.x * scaleX, clientY: (lead.y - 10) * scaleY });
    assert.equal(hit?.data.id, 'orchestrator', `축소 폭 ${width}px에서도 클릭 판정이 정확해야 함`);
    assert.equal((lead as unknown as { mode: string; goal: string }).mode, 'sit', '리사이즈 후에도 앉아 있던 에이전트는 자리 유지');
    assert.equal((lead as unknown as { mode: string; goal: string }).goal, 'seat', '리사이즈 후에도 seat 목표 유지');
  }
});

test('개별 움직임·파티클: 장시간 틱 진행 시 파티클이 생성·소멸(상한 유지)되고 setAnimate(false) 시 깔끔히 정지함', () => {
  const ctx = createWebviewSandbox(true);
  vm.runInContext(OFFICE_CATALOG_SCRIPT, ctx);
  vm.runInContext(OFFICE_THEMES_SCRIPT, ctx);
  vm.runInContext(OFFICE_CHARACTERS_SCRIPT, ctx);
  vm.runInContext(PIXEL_OFFICE_SCRIPT, ctx);

  const canvas = createMockCanvas();
  const officeApi = (ctx as unknown as {
    AgentOffice: {
      create: (
        c: unknown,
        o: unknown,
      ) => {
        particles: unknown[];
        agents: Record<string, { phase: number }>;
        update: (v: unknown) => void;
        step: () => void;
        draw: () => void;
        setAnimate: (on: boolean) => void;
      };
    };
  }).AgentOffice;
  const office = officeApi.create(canvas, {});

  const agents = [
    { id: 'orchestrator', name: '하츄핑', kind: 'orchestrator', color: '#ff6fa8', character: 'teenie-heartsping', state: 'working', label: '일', bubble: '검토' },
    { id: 'w1', name: '피카츄', kind: 'claude', color: '#f7cc31', character: 'poke-pikachu', state: 'working', label: '일', bubble: '코딩' },
    { id: 'w2', name: '팬텀', kind: 'antigravity', color: '#7e57c2', character: 'poke-gengar', state: 'failed', label: '실패', bubble: '!' },
    { id: 'w3', name: '우사기', kind: 'gemini', color: '#f7df8c', character: 'chiikawa-usagi', state: 'idle', label: '쉼', bubble: 'z' },
    { id: 'w4', name: '파이리', kind: 'other', color: '#f27435', character: 'poke-charmander', state: 'done', label: '완료', bubble: '✓' },
  ];
  office.update({ theme: 'pastel', boardCards: 2, agents });

  // Agents should get distinct personal phases so they don't move in robotic lockstep
  const phases = new Set(Object.values(office.agents).map((a) => a.phase));
  assert.ok(phases.size >= 4, '에이전트마다 개별 애니메이션 위상(phase)을 가져야 함');

  let maxParticles = 0;
  for (let i = 0; i < 160; i++) {
    office.step();
    office.draw();
    maxParticles = Math.max(maxParticles, office.particles.length);
    assert.ok(office.particles.length <= 36, `파티클 개수가 상한(36)을 넘지 않아야 함: ${office.particles.length}`);
  }
  assert.ok(maxParticles > 0, '작업/완료/실패/자율행동 중 전용 픽셀 파티클이 실제로 생성되어야 함');

  // Turning animation off clears particles cleanly
  office.setAnimate(false);
  assert.equal(office.particles.length, 0, '움직임 끄기 시 파티클이 즉시 비워져야 함');
});
