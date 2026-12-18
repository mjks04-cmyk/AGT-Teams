// Webview assets for the Agent Teams dashboard (no vscode import, so tests can syntax-check the script).

export const DASHBOARD_CSS = String.raw`
:root { color-scheme: light dark; }
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0 10px 16px; margin: 0; }
button { font-family: inherit; font-size: 12px; border: 1px solid transparent; border-radius: 3px; padding: 4px 9px; cursor: pointer;
  background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
button:hover { background: var(--vscode-button-hoverBackground); }
button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.link { background: none; color: var(--vscode-textLink-foreground); padding: 2px 4px; }
button.danger { background: none; color: var(--vscode-errorForeground); border-color: var(--vscode-errorForeground); }
button.stop { background: var(--vscode-errorForeground); color: #fff; font-weight: 600; }
button:disabled { opacity: .5; cursor: default; }
input, select, textarea { font-family: inherit; font-size: 12px; width: 100%; box-sizing: border-box; padding: 4px 6px; border-radius: 2px;
  background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); }
input[type=checkbox] { width: auto; }
textarea { resize: vertical; min-height: 48px; }
input:focus, select:focus, textarea:focus, button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.plain { margin: 6px 0; padding: 6px 8px; border-left: 3px solid var(--vscode-textLink-foreground); background: var(--vscode-textBlockQuote-background); white-space: pre-wrap; }
.audience { gap: 6px; margin-bottom: 6px; }
.top { position: sticky; top: 0; background: var(--vscode-sideBar-background); padding: 8px 0 6px; z-index: 2; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 4px; align-items: center; }
.status { margin-bottom: 6px; }
.tabs { display: flex; border-bottom: 1px solid var(--vscode-panel-border); }
.tab { background: none; color: var(--vscode-foreground); border-radius: 0; border-bottom: 2px solid transparent; padding: 6px 10px; opacity: .75; }
.tab.active { border-bottom-color: var(--vscode-focusBorder); opacity: 1; font-weight: 600; }
.tab:hover { background: none; opacity: 1; }
.muted { color: var(--vscode-descriptionForeground); }
.small { font-size: 11px; }
.section { margin-top: 12px; }
.section h3 { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; margin: 0 0 6px; color: var(--vscode-descriptionForeground); display: flex; justify-content: space-between; align-items: center; }
.card { border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 8px; margin-bottom: 8px; background: var(--vscode-editorWidget-background); }
.card.disabled { opacity: .6; }
.row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.row.space { justify-content: space-between; }
.title { font-weight: 600; word-break: break-word; }
.badge { display: inline-block; font-size: 10px; padding: 1px 6px; border-radius: 8px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); white-space: nowrap; }
.badge.PENDING { background: var(--vscode-charts-yellow); color: #000; }
.badge.IN_PROGRESS { background: var(--vscode-charts-blue); color: #fff; }
.badge.DONE { background: var(--vscode-testing-iconPassed, #388a34); color: #fff; }
.badge.FAILED { background: var(--vscode-errorForeground); color: #fff; }
.badge.ok { background: var(--vscode-testing-iconPassed, #388a34); color: #fff; }
.badge.warn { background: var(--vscode-charts-yellow); color: #000; }
.badge.err { background: var(--vscode-errorForeground); color: #fff; }
.badge.info { background: var(--vscode-charts-blue); color: #fff; }
.badge.off { background: var(--vscode-descriptionForeground); color: var(--vscode-sideBar-background); }
.chain { font-size: 11px; margin-top: 4px; color: var(--vscode-descriptionForeground); word-break: break-word; }
.summary { margin-top: 6px; white-space: pre-wrap; word-break: break-word; }
.error { color: var(--vscode-errorForeground); white-space: pre-wrap; word-break: break-word; margin-top: 6px; }
.files { margin: 4px 0 0; padding-left: 16px; font-size: 11px; }
.files li.violation { color: var(--vscode-errorForeground); }
.btns { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; align-items: center; }
.btns select { width: auto; max-width: 150px; }
.field { margin-bottom: 8px; }
.field label { display: block; font-size: 11px; margin-bottom: 3px; color: var(--vscode-descriptionForeground); }
.field .hint { font-size: 10px; color: var(--vscode-descriptionForeground); margin-top: 2px; }
.inline { display: flex; align-items: center; gap: 6px; }
.notice { border-left: 3px solid var(--vscode-charts-yellow); padding: 6px 8px; margin: 8px 0; background: var(--vscode-editorWidget-background); white-space: pre-wrap; }
.notice.err { border-left-color: var(--vscode-errorForeground); }
.notice.ok { border-left-color: var(--vscode-testing-iconPassed, #388a34); }
details summary { cursor: pointer; font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 6px; }
.ml-auto { margin-left: auto; }
.mt4 { margin-top: 4px; }
.mono { font-family: var(--vscode-editor-font-family); font-size: 11px; word-break: break-all; }
pre.mono { white-space: pre-wrap; margin: 4px 0 0; padding: 6px; background: var(--vscode-textCodeBlock-background); border-radius: 3px; }
.activity { margin: 4px 0 0; padding-left: 14px; font-size: 11px; color: var(--vscode-descriptionForeground); }
.phases { display: inline-flex; gap: 2px; margin-right: 6px; font-size: 12px; letter-spacing: 1px; }
.ph-done { color: var(--vscode-testing-iconPassed, #388a34); }
.ph-in_progress { color: var(--vscode-charts-blue); }
.ph-pending { color: var(--vscode-descriptionForeground); }
.ph-blocked { color: var(--vscode-errorForeground); }
.phase-line { margin-top: 4px; font-size: 11px; padding-left: 6px; border-left: 2px solid var(--vscode-panel-border); }
.kv { margin-top: 4px; font-size: 11px; }
.kv b { font-weight: 600; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.row.nowrap { flex-wrap: nowrap; }
.grow { flex: 1 1 auto; min-width: 0; width: auto; }
.nowrap-btn { white-space: nowrap; }
.goal-card { border-color: var(--vscode-focusBorder); }
.set-box { margin-top: 6px; display: grid; grid-template-columns: auto 1fr; gap: 3px 6px; align-items: center; font-size: 11px; }
.set-box select { font-size: 11px; padding: 1px 4px; }
.set-box .note { grid-column: 1 / -1; }
.purpose-line { display: flex; gap: 4px; align-items: center; margin-bottom: 4px; font-size: 12px; }
.purpose-line .txt { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.purpose-line.empty .txt { color: var(--vscode-descriptionForeground); }
.purpose-line button { flex: none; }
details.fold { margin-top: 12px; }
details.fold > summary { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; font-weight: 600; margin: 0 0 6px; }
.subhead { font-size: 11px; font-weight: 600; color: var(--vscode-descriptionForeground); margin: 10px 0 4px; }
.card .card { background: var(--vscode-sideBar-background); }
.inbox-card { border-left: 3px solid var(--vscode-charts-yellow); }
.inbox-card.err { border-left-color: var(--vscode-errorForeground); }
.all-clear { margin-top: 12px; }
.goal-bar { width: 100%; height: 6px; margin-top: 4px; }
.count { font-size: 10px; color: var(--vscode-descriptionForeground); }
.mt8 { margin-top: 10px; }
.mb8 { margin-bottom: 8px; }
.choice { display: flex; gap: 8px; align-items: flex-start; padding: 6px; margin-top: 4px; border: 1px solid var(--vscode-panel-border); border-radius: 4px; cursor: pointer; }
.choice input { width: auto; margin-top: 2px; flex: none; }
.choice.on { border-color: var(--vscode-focusBorder); }
.choice.off { opacity: .55; cursor: default; }
.choice .badge { margin-left: 6px; }
.folder-list { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 8px; margin: 6px 0 0 22px; }
.folder-list input { width: auto; }
.lead-chat .msgs { display: flex; flex-direction: column; gap: 6px; margin-bottom: 6px; }
.msg { padding: 4px 6px; border-left: 3px solid var(--vscode-panel-border); }
.msg-user { border-left-color: var(--vscode-focusBorder); }
.msg-lead { border-left-color: var(--vscode-testing-iconPassed, #388a34); }
.msg-error { border-left-color: var(--vscode-errorForeground); }
.msg-text { white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow: auto; margin-top: 2px; }
`;

/* The webview script is plain JS (no template literals, no build step) so it can be embedded as-is. */
export const DASHBOARD_SCRIPT = String.raw`
(function () {
  'use strict';
  var vscode = acquireVsCodeApi();
  var saved = vscode.getState() || {};
  // Two tabs: 홈 (what needs you, goals, team office) and 설정. Older saved tab names map onto them.
  var tab = (saved.tab === 'settings' || saved.tab === 'team' || saved.tab === 'workers') ? 'settings' : 'home';
  var data = null;
  var purposeDraft = null;
  var focusPurpose = false;
  var editing = null;
  var formError = '';
  var hookEditing = null;
  var hookError = '';
  var goalForm = { title: '', detail: '', priority: 'medium', more: false };
  var goalError = '';
  var focusGoal = false;
  var setupForm = null;
  var leadState = { draft: '' };
  var ruleForm = { workerId: '*', rule: '' };
  var ruleEdit = {};
  var rerouteChoice = {};
  var agyModels = null;
  var agyError = '';
  var agyInfo = null;
  var agyLoading = false;
  var agyCacheAsked = false;
  var selectedAgent = null;
  var pendingRender = false;
  var checkpointsRequested = false;
  var orchestratorRequested = false;
  var office = null;
  var officeWrap = null;
  var officeCanvas = null;
  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var STATUS_LABEL = { PENDING: '대기', IN_PROGRESS: '진행 중', DONE: '완료', FAILED: '실패' };
  var STATUS_ORDER = ['IN_PROGRESS', 'PENDING', 'FAILED', 'DONE'];
  var AGENT_STATE = { idle: ['쉬는 중', 'off'], assigned: ['작업 받음', 'warn'], working: ['작업 중', 'info'], chat: ['채팅창 작업', 'info'], retry: ['재시도', 'warn'], quota: ['한도 대기', 'warn'], failed: ['확인 필요', 'err'], done: ['완료', 'ok'], paused: ['멈춤', 'warn'] };
  var ITEM_STATUS = { proposed: '제안', approved: '승인됨', in_progress: '진행 중', done: '완료', rejected: '거절', blocked: '막힘' };
  var PHASE_ICON = { done: '●', in_progress: '◐', pending: '○', blocked: '✕' };
  var PHASE_LABEL = { done: '완료', in_progress: '진행 중', pending: '대기', blocked: '막힘' };
  var PRIORITY = { high: '높음', medium: '보통', low: '낮음' };
  var EFFORT_SIZE = { small: '작음', medium: '보통', large: '큼' };
  var EFFORT_LABEL = { none: '없음 (none)', low: '낮음 (low)', medium: '보통 (medium)', high: '높음 (high)', xhigh: '아주 높음 (xhigh)', max: '최대 (max)' };
  var AUTO_PICK = '자동 (팀장이 작업마다 고름)';
  var GATEWAY_EFFORT_NOTE = '⚠ 회사 게이트웨이를 거치는 모델은 이 값이 중간에서 무시될 수 있습니다. 제우스 게이트웨이는 2026-12-17 시험에서 낮음/높음의 생각 양이 같았고, 엉터리 값도 오류 없이 통과해 실제로 반영되지 않는 것으로 보입니다. 켜 둬도 해는 없습니다.';
  var app = document.getElementById('app');

  // Text typed into forms survives hiding the panel (the page is rebuilt when it comes back).
  (function restoreDrafts() {
    var d = saved.drafts;
    if (!d || typeof d !== 'object') { return; }
    if (d.goalForm && typeof d.goalForm === 'object') { goalForm = d.goalForm; }
    if (typeof d.leadDraft === 'string') { leadState.draft = d.leadDraft; }
    if (d.ruleForm && typeof d.ruleForm === 'object') { ruleForm = d.ruleForm; }
    if (typeof d.purposeDraft === 'string') { purposeDraft = d.purposeDraft; }
    if (d.editing && typeof d.editing === 'object') { editing = d.editing; }
    if (d.hookEditing && typeof d.hookEditing === 'object') { hookEditing = d.hookEditing; }
  })();

  function saveState() {
    try {
      vscode.setState({
        tab: tab,
        drafts: { goalForm: goalForm, leadDraft: leadState.draft, ruleForm: ruleForm, purposeDraft: purposeDraft, editing: editing, hookEditing: hookEditing }
      });
    } catch (e) { /* not serializable: keep the tab only */ try { vscode.setState({ tab: tab }); } catch (e2) { /* ignore */ } }
  }
  var saveTimer = null;
  function saveSoon() {
    if (saveTimer) { clearTimeout(saveTimer); }
    saveTimer = setTimeout(function () { saveTimer = null; saveState(); }, 300);
  }
  document.addEventListener('input', saveSoon, true);
  document.addEventListener('change', saveSoon, true);
  document.addEventListener('click', saveSoon, true);

  // The same button pressed twice in a row (double click, impatient second click) sends only once.
  var NO_GUARD = { ready: 1, refresh: 1, openLog: 1, openFile: 1, copyText: 1 };
  var lastPost = { key: '', at: 0 };
  function post(type, payload) {
    var msg = { type: type };
    if (payload) { for (var k in payload) { if (Object.prototype.hasOwnProperty.call(payload, k)) { msg[k] = payload[k]; } } }
    if (!NO_GUARD[type]) {
      var key;
      try { key = JSON.stringify(msg); } catch (e) { key = type; }
      var now = Date.now();
      if (key === lastPost.key && now - lastPost.at < 800) { return; }
      lastPost = { key: key, at: now };
    }
    vscode.postMessage(msg);
    saveSoon();
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var key in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, key)) { continue; }
        var v = attrs[key];
        if (v === undefined || v === null || v === false) { continue; }
        if (key === 'class') { node.className = v; }
        else if (key === 'text') { node.textContent = v; }
        else if (key.indexOf('on') === 0) { node.addEventListener(key.slice(2), v); }
        else if (key === 'value') { node.value = v; }
        else if (key === 'checked') { node.checked = !!v; }
        else { node.setAttribute(key, v === true ? '' : String(v)); }
      }
    }
    if (node.tagName === 'DETAILS') { node.defaultOpen = !!(attrs && attrs.open); }
    appendChildren(node, children);
    return node;
  }

  function appendChildren(node, children) {
    if (children === undefined || children === null || children === false) { return; }
    if (!Array.isArray(children)) { children = [children]; }
    for (var i = 0; i < children.length; i++) {
      var c = children[i];
      if (c === undefined || c === null || c === false || c === '') { continue; }
      if (Array.isArray(c)) { appendChildren(node, c); }
      else if (typeof c === 'string' || typeof c === 'number') { node.appendChild(document.createTextNode(String(c))); }
      else { node.appendChild(c); }
    }
  }

  function button(label, onclick, cls, title) {
    return el('button', { class: cls || '', onclick: onclick, title: title || label, type: 'button' }, label);
  }

  function checkbox(checked, onchange, title) {
    return el('input', { type: 'checkbox', checked: !!checked, onchange: onchange, title: title });
  }

  function section(title, children, extra) {
    return el('div', { class: 'section' }, [el('h3', null, [el('span', null, title), extra || null]), children]);
  }

  function notice(text, children, cls) {
    return el('div', { class: 'notice' + (cls ? ' ' + cls : '') }, [text, children ? el('div', { class: 'btns' }, children) : null]);
  }

  function setTab(t) {
    tab = t;
    saveState();
    render();
  }

  function fmtDuration(ms) {
    if (ms === undefined || ms === null || isNaN(ms)) { return ''; }
    var s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) { return s + '초'; }
    var m = Math.floor(s / 60);
    if (m < 60) { return m + '분 ' + (s % 60) + '초'; }
    return Math.floor(m / 60) + '시간 ' + (m % 60) + '분';
  }

  function fmtTime(iso) {
    if (!iso) { return ''; }
    var d = new Date(iso);
    function p(n) { return n < 10 ? '0' + n : String(n); }
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function fmtTokens(t) {
    if (!t) { return ''; }
    var total = t.total || ((t.input || 0) + (t.output || 0));
    if (!total) { return ''; }
    return total >= 1000 ? (Math.round(total / 100) / 10) + 'k 토큰' : total + ' 토큰';
  }

  function normModel(m) { return String(m || '').toLowerCase().replace(/\s+/g, ''); }

  function modelDiffers(wanted, actual) { return !!normModel(wanted) && !!normModel(actual) && normModel(wanted) !== normModel(actual); }

  function workerName(id) {
    if (id === '*') { return '모든 워커'; }
    var ws = (data && data.workers) || [];
    for (var i = 0; i < ws.length; i++) { if (ws[i].id === id) { return ws[i].name; } }
    return id;
  }

  function lines(text) {
    return String(text || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
  }

  function commaList(text) {
    return String(text || '').split(',').map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
  }

  function cmdLine(command, args) {
    return [command || ''].concat((args || []).map(function (a) { return /\s/.test(a) ? '"' + a + '"' : a; })).join(' ');
  }

  function field(label, input, hint) {
    return el('div', { class: 'field' }, [el('label', null, label), input, hint ? el('div', { class: 'hint' }, hint) : null]);
  }

  function bindTo(obj, key, attrs, tag) {
    var a = attrs || {};
    a.value = obj[key];
    a.oninput = function (e) { obj[key] = e.target.value; };
    return el(tag || 'input', a);
  }

  function bind(key, attrs, tag) { return bindTo(editing, key, attrs, tag); }

  // ----- header ------------------------------------------------------------------------
  function renderHeader() {
    var paused = !!(data.control && data.control.paused);
    var auto = (data.settings && data.settings.autoContinue) || {};
    var st = data.auto || {};
    var lead = data.office && data.office.agents && data.office.agents[0];
    var status = [];
    if (lead) { status.push('팀장: ' + lead.label); }
    var g = data.office && data.office.goal;
    if (g) { status.push('진행: ' + g.id + (g.total ? ' (' + g.done + '/' + g.total + ' 단계)' : '')); }
    if (auto.enabled) { status.push('자동 이어가기: ' + (st.stoppedReason ? '멈춤' : (st.why || '켜짐'))); }
    if (data.costToday) { status.push('오늘 $' + Number(data.costToday).toFixed(2)); }
    (data.workers || []).forEach(function (w) {
      if (w.usage) { status.push(w.name + ' 사용량 ' + w.usage.percent + '%' + (w.usage.resetsAt ? ' (' + fmtTime(w.usage.resetsAt) + ' 초기화)' : '')); }
    });
    var o = data.orchestrator;
    var teamWarn = !!data.hasConfig && (isClaudeLead() ? !leadInfo().claudePath : !!(o && o.file !== 'current'));
    var inbox = inboxCount();
    var purpose = projectPurpose();
    var goPurpose = function () { focusPurpose = true; setTab('settings'); };
    var purposeLine = !data.hasConfig ? null : purpose
      ? el('div', { class: 'purpose-line' }, [el('span', { class: 'txt', title: purpose }, '🎯 ' + purpose.split('\n')[0]), button('수정', goPurpose, 'link', '[설정 → 프로젝트 목적]에서 고칩니다.')])
      : el('div', { class: 'purpose-line empty' }, [el('span', { class: 'txt' }, '🎯 프로젝트 목적을 적어 두면 팀장이 더 정확하게 일해요'), button('적기', goPurpose, 'link', '[설정 → 프로젝트 목적]에 이 프로젝트로 이루려는 것을 적습니다.')]);
    return el('div', { class: 'top' }, [
      el('div', { class: 'actions' }, [
        paused
          ? (data.openWork
            ? button('▶ 다시 시작', function () { post('resumeAll'); }, '', '멈춘 작업을 이어서 진행합니다.')
            : button('▶ 멈춤 풀기', function () { post('resumeAll'); }, '', '남은 작업이 없어서 멈춤만 풀립니다. 실행되는 것은 없습니다.'))
          : button('⏸ 전부 멈춤', function () { post('stopAll'); }, 'stop', '새 작업 전달과 자동 이어가기를 멈추고, 실행 중인 CLI 워커를 대기 상태로 되돌립니다.'),
        el('label', { class: 'inline small', title: '켜 두면 팀장이 쉬고 있을 때 다음 일을 하도록 자동으로 깨웁니다. 이 폴더에만 적용됩니다.' }, [
          checkbox(auto.enabled, function (e) { post('setAutoSetting', { key: 'enabled', value: e.target.checked }); }),
          '자동 이어가기'
        ]),
        auto.enabled ? button('지금 깨우기', function () { post('wakeNow'); }, 'link', '기다리지 않고 지금 팀장에게 다음 일을 보냅니다.') : null,
        button('↻', function () { post('refresh'); }, 'secondary ml-auto', '새로고침')
      ]),
      purposeLine,
      status.length ? el('div', { class: 'small muted status' }, status.join(' · ')) : null,
      el('div', { class: 'tabs' }, [
        el('button', { class: 'tab' + (tab === 'home' ? ' active' : ''), onclick: function () { setTab('home'); }, type: 'button', title: '확인할 것, 목표 진행, 팀 사무실' }, '홈' + (inbox ? ' (' + inbox + ')' : '')),
        el('button', { class: 'tab' + (tab === 'settings' ? ' active' : ''), onclick: function () { setTab('settings'); }, type: 'button', title: teamWarn ? (isClaudeLead() ? 'Claude Code를 찾을 수 없습니다. [설정 → 팀장]을 확인하세요.' : '팀장 규칙을 업데이트해야 합니다.') : '프로젝트 목적, 팀장, 자동 이어가기, 팀원' }, '설정' + (teamWarn ? ' !' : ''))
      ])
    ]);
  }

  function projectPurpose() {
    return String((data && data.project && data.project.purpose) || '').trim();
  }

  // ----- team lead engine (Copilot chat / Claude Code in the background) -----------------------
  function leadInfo() { return (data && data.lead) || { engine: 'copilot' }; }

  function isClaudeLead() { return leadInfo().engine === 'claude-code'; }

  function leadModelPicker() {
    var L = leadInfo();
    return pickSelect([['', 'Claude Code 기본값']].concat((L.models || []).map(function (m) { return [m, m]; })), L.model || '', function (v) {
      post('setLeadModel', { value: v });
    }, '팀장(Claude Code)이 쓸 모델입니다. 다음 실행부터 적용됩니다.');
  }

  function leadEffortPicker() {
    var L = leadInfo();
    return pickSelect([['', '기본값']].concat((L.efforts || []).map(function (e) { return [e, EFFORT_LABEL[e] || e]; })), L.effort || '', function (v) {
      post('setLeadEffort', { value: v });
    }, '높을수록 신중하지만 느리고 사용량이 많습니다. 다음 실행부터 적용됩니다.');
  }

  function sendLead() {
    var text = String(leadState.draft || '').trim();
    if (!text) { return; }
    post('leadSend', { text: text });
    leadState.draft = '';
    var box = document.getElementById('lead-text');
    if (box) { box.value = ''; if (box.blur) { box.blur(); } }
  }

  var LEAD_FROM = { user: '나', wake: '🔔 자동', lead: '팀장', note: 'ℹ 알림', error: '⚠ 오류' };

  // [홈] "💬 팀장과 대화": only when Claude Code is the lead (Copilot is talked to in its chat panel).
  function renderLeadChat() {
    if (!data.hasConfig || !isClaudeLead()) { return null; }
    var L = leadInfo();
    var msgs = (L.messages || []).slice(-8);
    var list = msgs.length
      ? msgs.map(function (m) {
        var meta = [(LEAD_FROM[m.from] || m.from) + ' · ' + fmtTime(m.at)];
        if (m.durationMs) { meta.push(fmtDuration(m.durationMs)); }
        if (m.costUsd) { meta.push('약 $' + Number(m.costUsd).toFixed(3)); }
        return el('div', { class: 'msg msg-' + m.from }, [el('div', { class: 'small muted' }, meta.join(' · ')), el('div', { class: 'msg-text' }, m.text)]);
      })
      : [el('div', { class: 'small muted' }, '아직 대화가 없습니다. 아래에 할 일을 쓰고 [보내기]를 누르세요. 예: "이 프로젝트를 검토하고 고칠 점을 제안해 줘"')];
    var status = null;
    if (L.running) {
      status = el('div', { class: 'row space small mt4' }, [
        el('span', null, [
          '⏳ 팀장이 일하는 중' + (L.running.activity ? ' — ' + L.running.activity : '') + ' · ',
          el('span', { 'data-started': L.running.startedAt }, '경과 ' + fmtDuration(Date.now() - Date.parse(L.running.startedAt)))
        ]),
        button('멈추기', function () { post('leadStop'); }, 'link', '팀장 실행을 멈춥니다. 이미 팀원에게 맡긴 작업은 계속됩니다.')
      ]);
    } else if (L.pausedUntil) {
      status = el('div', { class: 'error small' }, 'Claude Code 사용 한도 때문에 ' + fmtTime(L.pausedUntil) + '까지 자동으로 깨우지 않습니다. 메시지를 보내면 바로 다시 시도합니다.');
    }
    var input = bindTo(leadState, 'draft', {
      id: 'lead-text', rows: 2,
      placeholder: L.running ? '팀장이 일하는 중이에요. 보내면 지금 일이 끝난 뒤 전달합니다.' : '팀장에게 할 말 (Ctrl+Enter로 보내기)',
      'aria-label': '팀장에게 보낼 메시지',
      onkeydown: function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); sendLead(); } }
    }, 'textarea');
    return section('💬 팀장과 대화 (Claude Code)', el('div', { class: 'card lead-chat', id: 'lead-chat' }, [
      el('div', { class: 'msgs' }, list),
      status,
      input,
      el('div', { class: 'btns' }, [
        button('보내기', sendLead, '', 'Ctrl+Enter로도 보냅니다.'),
        L.hasSession && !L.running ? button('새 대화', function () { post('leadNewChat'); }, 'link', '다음 메시지부터 이전 대화를 잊고 새로 시작합니다. 대화가 길어져 느리거나 비쌀 때 쓰세요.') : null,
        L.costToday ? el('span', { class: 'small muted ml-auto' }, '오늘 팀장 약 $' + Number(L.costToday).toFixed(2)) : null
      ])
    ]));
  }

  // [설정] 팀장 card: engine choice on top; the rest depends on the engine.
  function renderLeadCard() {
    var L = leadInfo();
    var engineSel = pickSelect([['copilot', 'GitHub Copilot — Copilot 채팅창에서 대화'], ['claude-code', 'Claude Code — 백그라운드 실행, 대시보드에서 대화']], L.engine, function (v) {
      post('setLeadEngine', { engine: v });
    }, '팀장으로 쓸 AI를 고릅니다.');
    var top = field('팀장 엔진', engineSel, '어느 쪽이든 팀장은 파일을 직접 고치지 않고 지시·검토만 합니다. Antigravity는 팀장 기능(도구 연결·권한 제한)을 지원하지 않아 팀원으로만 씁니다.');
    if (!isClaudeLead()) { return renderOrchestratorCard(top); }
    var parts = [top];
    parts.push(L.claudePath
      ? el('div', { class: 'small mb8' }, ['✓ Claude Code 찾음: ', el('span', { class: 'mono' }, L.claudePath)])
      : notice('이 PC에서 Claude Code(claude)를 찾을 수 없습니다. VS Code에 Claude Code 확장을 설치하거나 팀장을 Copilot으로 바꾸세요.', null, 'err'));
    parts.push(field('팀장 모델', leadModelPicker(), 'sonnet이 비용 대비 무난합니다. 어려운 설계가 많으면 opus, 아끼려면 haiku.'));
    parts.push(field('추론 강도', leadEffortPicker(), '높을수록 신중하지만 느리고 사용량이 많습니다.'));
    parts.push(el('div', { class: 'small muted' }, '권한: 지시·검토만 (고정) — Agent Teams 도구와 파일 읽기·검색만 쓸 수 있고, 파일 수정·명령 실행은 막혀 있습니다. 한 번 실행은 최대 ' + (L.maxMinutes || 60) + '분입니다.'));
    parts.push(el('div', { class: 'small muted' }, '지시는 [홈 → 💬 팀장과 대화]나 [➕ 새 목표]로 합니다. 실행 기록: .agent-team/logs/lead.log'));
    return section('팀장 (Claude Code)', el('div', { class: 'card' }, parts));
  }

  // ----- 처음 설정: lead, workers, where AIs may edit ------------------------------------------
  var SETUP_WORKERS = [
    ['claude-code', 'Claude Code', '화면 없이 백그라운드에서 코드 수정·테스트 작성. 여러 작업을 동시에 합니다.', 'claude'],
    ['antigravity-chat', 'Antigravity 채팅', 'Antigravity 채팅창에서 진행 과정이 보이게 일합니다. 한 번에 하나씩.', 'antigravity'],
    ['antigravity', 'Antigravity CLI (agy)', '화면 없이 백그라운드 실행. 회사 네트워크에서는 막힐 수 있습니다.', 'agy'],
    ['gemini-cli', 'Gemini CLI', '문서·보조 스크립트. 따로 설치해야 합니다.', 'gemini']
  ];

  function toggleIn(list, value, on) {
    var i = list.indexOf(value);
    if (on && i < 0) { list.push(value); }
    if (!on && i >= 0) { list.splice(i, 1); }
  }

  function choiceRow(type, name, checked, disabled, onpick, label, hint, badge) {
    return el('label', { class: 'choice' + (checked ? ' on' : '') + (disabled ? ' off' : '') }, [
      el('input', { type: type, name: name, checked: checked, disabled: !!disabled, onchange: function (e) { onpick(e.target.checked); render(); } }),
      el('span', null, [el('b', null, label), badge ? el('span', { class: 'badge off' }, badge) : null, hint ? el('div', { class: 'small muted' }, hint) : null])
    ]);
  }

  function renderSetup() {
    var info = data.setup || {};
    if (!setupForm) {
      setupForm = { lead: 'copilot', workers: [], scope: 'all', folders: [] };
      SETUP_WORKERS.forEach(function (w) { if (info[w[3]] && (w[0] === 'claude-code' || w[0] === 'antigravity-chat')) { setupForm.workers.push(w[0]); } });
    }
    var f = setupForm;
    var installed = function (w) { return !!info[w[3]]; };
    var chosen = f.workers.filter(function (id) { return SETUP_WORKERS.some(function (w) { return w[0] === id && installed(w); }); });
    var problems = [];
    if (!chosen.length) {
      problems.push('일을 맡을 AI를 하나 이상 고르세요.' + (SETUP_WORKERS.some(installed) ? '' : ' 설치된 AI가 없습니다. Claude Code 또는 Antigravity 확장을 먼저 설치하세요.'));
    }
    if (f.scope === 'folders' && !f.folders.length) { problems.push('고쳐도 되는 폴더를 하나 이상 고르세요.'); }
    if (f.lead === 'claude-code' && !info.claude) { problems.push('Claude Code를 찾을 수 없어 팀장으로 쓸 수 없습니다.'); }
    var folders = info.folders || [];
    var parts = [
      el('div', { class: 'title' }, '① 팀장 — 일을 나누고 결과를 검토하는 AI'),
      el('div', { class: 'small muted' }, '팀장은 파일을 직접 고치지 않고 지시·검토만 합니다.'),
      choiceRow('radio', 'setup-lead', f.lead === 'copilot', false, function () { f.lead = 'copilot'; }, 'GitHub Copilot (추천)', 'VS Code의 Copilot 채팅에서 "Orchestrator"로 대화하며 지시합니다. 회사에서 쓰는 Copilot 모델을 그대로 씁니다.'),
      choiceRow('radio', 'setup-lead', f.lead === 'claude-code', !info.claude, function () { f.lead = 'claude-code'; }, 'Claude Code',
        info.claude ? '화면 없이 백그라운드에서 일하고, 대시보드의 [💬 팀장과 대화]로 지시합니다. 팀장이 일할 때마다 Claude Code 사용량이 듭니다.' : 'Claude Code 확장을 설치하면 고를 수 있습니다.', info.claude ? '' : '설치 안 됨'),
      el('div', { class: 'title mt8' }, '② 팀원 — 실제로 파일을 고치는 AI'),
      SETUP_WORKERS.map(function (w) {
        var ok = installed(w);
        return choiceRow('checkbox', '', ok && f.workers.indexOf(w[0]) >= 0, !ok, function (on) { toggleIn(f.workers, w[0], on); }, w[1], w[2], ok ? '' : '설치 안 됨');
      }),
      el('div', { class: 'title mt8' }, '③ AI가 고쳐도 되는 곳'),
      choiceRow('radio', 'setup-scope', f.scope === 'all', false, function () { f.scope = 'all'; }, '프로젝트 폴더 전체 (추천)', '이 폴더 안의 파일은 어디든 고칠 수 있습니다. git 저장점으로 언제든 되돌릴 수 있어요.'),
      choiceRow('radio', 'setup-scope', f.scope === 'folders', !folders.length, function () { f.scope = 'folders'; }, '고른 폴더만', folders.length ? '고른 폴더 밖의 파일은 고치지 못하게 막습니다.' : '고를 수 있는 하위 폴더가 없습니다.')
    ];
    if (f.scope === 'folders' && folders.length) {
      parts.push(el('div', { class: 'folder-list' }, folders.map(function (name) {
        return el('label', { class: 'inline small' }, [checkbox(f.folders.indexOf(name) >= 0, function (e) { toggleIn(f.folders, name, e.target.checked); render(); }), name + '/']);
      })));
    }
    parts.push(el('div', { class: 'small muted mt4' }, '나중에 [설정]에서 팀장을 바꾸거나, [설정 → 팀원 → 편집]에서 팀원마다 고쳐도 되는 곳을 따로 정할 수 있습니다.'));
    if (problems.length) { parts.push(el('div', { class: 'error small' }, problems.join(' '))); }
    parts.push(el('div', { class: 'btns' }, [
      el('button', { type: 'button', disabled: problems.length > 0, onclick: function () { post('setupTeam', { lead: f.lead, workers: chosen, scope: f.scope, folders: f.folders.slice() }); } }, '팀 만들기'),
      button('기본값으로 바로 만들기', function () { post('createConfig'); }, 'link', '팀장 Copilot, 팀원 Claude Code와 Antigravity 채팅, 고쳐도 되는 곳은 프로젝트 전체로 만듭니다.')
    ]));
    return el('div', { class: 'section', id: 'setup' }, [el('h3', null, '처음 설정 — 3가지만 고르세요'), el('div', { class: 'card' }, parts)]);
  }

  // ----- pixel office --------------------------------------------------------------------
  function onAgentSelect(agent) {
    selectedAgent = agent.id;
    if (agent.resume) {
      // Clicking a character is easy to do by accident: ask before restarting anything.
      post('resumeAgent', { kind: agent.resume.kind, id: agent.resume.id, ask: true, label: agent.name + ': ' + agent.resume.label });
    }
    render();
    var card = document.getElementById('agent-' + agent.id);
    if (card && card.scrollIntoView) { card.scrollIntoView({ block: 'nearest' }); }
  }

  function ensureOffice() {
    if (officeWrap) { return; }
    officeWrap = el('div', { class: 'office' });
    officeCanvas = el('canvas', { role: 'img', 'aria-label': '팀 사무실: 에이전트들의 현재 상태를 보여 주는 그림. 아래 카드에 같은 내용이 글로 있습니다.' });
    if (window.AgentOffice) { office = window.AgentOffice.create(officeCanvas, { onSelect: onAgentSelect }); }
  }

  // Animate only while the office can be seen: on 홈, with its ▶ section open.
  function officeVisible() {
    if (tab !== 'home' || !officeWrap || !officeWrap.parentNode) { return false; }
    var d = officeWrap.parentNode;
    while (d && d.tagName !== 'DETAILS') { d = d.parentNode; }
    return !d || !!d.open;
  }

  function animationOn() {
    return !!(data && data.settings && data.settings.animation) && !reduceMotion && officeVisible();
  }

  function updateOffice() {
    if (!office || !data || !data.office) { return; }
    // A drawing error must never stop the rest of the page from updating.
    try {
      office.update(data.office);
      office.setAnimate(animationOn());
    } catch (e) {
      if (window.console) { console.error('팀 사무실 그림 오류', e); }
    }
  }

  function isWorking(state) { return state === 'working' || state === 'chat' || state === 'retry'; }

  function workerById(id) {
    var ws = data.workers || [];
    for (var i = 0; i < ws.length; i++) { if (ws[i].id === id) { return ws[i]; } }
    return null;
  }

  // A select on the board that holds back redraws while open, and lets them resume once a value is picked.
  function pickSelect(options, current, onpick, title) {
    var sel = el('select', { class: 'pick', title: title || '', onchange: function (e) { var v = e.target.value; e.target.blur(); onpick(v); } });
    var found = false;
    options.forEach(function (o) {
      if (o[0] === current) { found = true; }
      sel.appendChild(el('option', { value: o[0], selected: o[0] === current, disabled: !!o[2] }, o[1]));
    });
    if (current && !found) { sel.appendChild(el('option', { value: current, selected: true }, current + ' (목록에 없음)')); }
    return sel;
  }

  function officeCatalog() {
    if (window.AgentOfficeCatalog) { return window.AgentOfficeCatalog; }
    return {
      themes: [{ id: 'office', name: '팀 사무실', icon: '🏢', heading: '👥 팀 사무실' }],
      groups: [{ id: 'default', label: '기본' }],
      characters: [{ id: 'default', group: 'default', name: '기본 (자동)' }]
    };
  }

  function themeMeta(id) {
    var list = officeCatalog().themes || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) { return list[i]; }
    }
    return list[0] || { id: 'office', name: '팀 사무실', icon: '🏢', heading: '👥 팀 사무실' };
  }

  function pickGroupedSelect(groups, items, current, onpick, title) {
    var sel = el('select', { class: 'pick', title: title || '', onchange: function (e) { var v = e.target.value; e.target.blur(); onpick(v); } });
    var found = false;
    (groups || []).forEach(function (g) {
      var groupItems = (items || []).filter(function (it) { return it.group === g.id; });
      if (!groupItems.length) { return; }
      var optgroup = el('optgroup', { label: g.label });
      groupItems.forEach(function (it) {
        if (it.id === current) { found = true; }
        optgroup.appendChild(el('option', { value: it.id, selected: it.id === current }, it.name));
      });
      sel.appendChild(optgroup);
    });
    if (current && !found) { sel.appendChild(el('option', { value: current, selected: true }, current + ' (목록에 없음)')); }
    return sel;
  }

  function renderLeadSettings() {
    if (isClaudeLead()) {
      return el('div', { class: 'set-box' }, [el('span', { class: 'muted' }, '모델'), leadModelPicker(), el('span', { class: 'muted' }, '추론'), leadEffortPicker()]);
    }
    var o = data.orchestrator;
    if (!o) {
      if (!orchestratorRequested) { orchestratorRequested = true; post('loadOrchestrator'); }
      return el('div', { class: 'small muted mt4' }, '모델 목록 불러오는 중…');
    }
    if (o.file === 'missing') { return el('div', { class: 'small muted mt4' }, '팀장 규칙 파일이 없습니다. [설정]에서 먼저 만드세요.'); }
    var models = [['', '채팅창에서 고른 모델 (자동)']].concat((o.models || []).map(function (m) {
      return [m.qualified, m.name + (m.vendor === 'customendpoint' ? ' (사용자 지정)' : '') + (m.toolCalling === false ? ' — 도구 미지원' : ''), m.toolCalling === false];
    }));
    var box = [el('span', { class: 'muted' }, '모델'), pickSelect(models, o.model || '', function (v) { post('setOrchestratorModel', { model: v }); }, '팀장(Copilot)이 쓸 모델입니다. 자동 이어가기도 이 모델로 깨웁니다.')];
    var cur = null;
    (o.models || []).forEach(function (m) { if (m.qualified === o.model) { cur = m; } });
    box.push(el('span', { class: 'muted' }, '추론'));
    if (!o.model) {
      box.push(el('span', { class: 'small' }, '모델을 고르면 설정할 수 있음'));
    } else if (cur && cur.custom && cur.custom.effortLevels && cur.custom.effortLevels.length) {
      box.push(pickSelect([['', '기본값']].concat(cur.custom.effortLevels.map(function (lv) { return [lv, EFFORT_LABEL[lv] || lv]; })), cur.custom.effort || '', function (v) {
        post('setEffort', { modelId: cur.custom.id, group: cur.custom.group, effort: v });
      }, '이 모델을 쓰는 모든 Copilot 채팅에 적용됩니다.'));
      box.push(el('span', { class: 'note muted' }, '⚠ 제우스 같은 회사 게이트웨이는 이 값을 무시할 수 있습니다 ([설정 → 팀장] 참고).'));
    } else if (cur && cur.custom) {
      box.push(button('추론 강도 켜기', function () { post('enableEffort', { modelId: cur.custom.id, group: cur.custom.group, name: cur.name }); }, 'link', '설정 파일을 백업한 뒤 이 모델에 추론 강도 선택을 추가합니다.'));
    } else {
      box.push(el('span', { class: 'small' }, 'Copilot 채팅창의 모델 메뉴에서'));
    }
    return el('div', { class: 'set-box' }, box);
  }

  function renderAgentSettings(a) {
    if (a.kind === 'orchestrator') { return renderLeadSettings(); }
    var w = workerById(a.id);
    if (!w || w.mode !== 'cli') {
      var chatModel = a.model ? '모델: ' + a.model : (w && w.chat ? '모델·추론: 자동 — Antigravity 채팅창에서 정함 (확장에서 바꿀 수 없음)' : '');
      return chatModel ? el('div', { class: 'small muted mt4' }, chatModel) : null;
    }
    var models = w.kind === 'agy' ? (agyModels || []) : (w.knownModels || []);
    if (w.kind === 'agy' && agyModels === null && !agyCacheAsked) { agyCacheAsked = true; post('loadAgyModels', { cachedOnly: true }); }
    var labels = (w.kind === 'agy' && agyInfo && agyInfo.labels) || {};
    var box = [el('span', { class: 'muted' }, '모델')];
    if (models.length || w.model) {
      box.push(pickSelect([['', AUTO_PICK]].concat(models.map(function (m) { return [m, labels[m] ? labels[m] + ' — ' + m : m]; })), w.model || '', function (v) {
        post('setWorkerModel', { workerId: w.id, value: v });
      }, '직접 고르면 모든 작업에 그 모델을 씁니다. 자동이면 팀장이 작업 난이도에 맞춰 고릅니다.'));
    } else {
      box.push(el('span', { class: 'small' }, [w.kind === 'agy' ? '기본값 (모델 목록 없음) ' : '프로그램 기본값', w.kind === 'agy' ? button('목록 불러오기', function () { agyLoading = true; post('loadAgyModels'); }, 'link') : null]));
    }
    box.push(el('span', { class: 'muted' }, '추론'));
    var levels = w.effortLevels || [];
    if (levels.length) {
      box.push(pickSelect([['', AUTO_PICK]].concat(levels.map(function (lv) { return [lv, EFFORT_LABEL[lv] || lv]; })), w.effort || '', function (v) {
        post('setWorkerEffort', { workerId: w.id, value: v });
      }, '직접 고르면 모든 작업에 그 강도를 씁니다. 자동이면 팀장이 작업마다 고릅니다.'));
    } else {
      box.push(el('span', { class: 'small' }, '지원 안 함'));
    }
    var t = null;
    (data.tasks || []).forEach(function (x) { if (!t && x.id === a.taskId) { t = x; } });
    if (t && (t.model || t.effort)) {
      box.push(el('span', { class: 'note muted' }, '이번 작업: ' + [t.model ? '모델 ' + t.model : '', t.effort ? '추론 ' + t.effort : ''].filter(Boolean).join(' · ')));
    }
    return el('div', { class: 'set-box' }, box);
  }

  // Current model / effort shown on the folded "모델·추론" line.
  function agentSettingsHint(a) {
    if (a.kind === 'orchestrator') {
      if (isClaudeLead()) { return ': ' + (leadInfo().model || '기본 모델') + ' / ' + (leadInfo().effort || '기본'); }
      var o = data.orchestrator;
      if (!o || !o.model) { return o ? ': 채팅창에서 고른 모델' : ''; }
      var name = o.model;
      (o.models || []).forEach(function (m) { if (m.qualified === o.model) { name = m.name; } });
      return ': ' + name;
    }
    var w = workerById(a.id);
    if (!w) { return ''; }
    if (w.mode !== 'cli') { return w.chat ? ': 채팅창에서 정함' : ''; }
    return ': ' + (w.model || '자동') + ' / ' + (w.effort || ((w.effortLevels || []).length ? '자동' : '없음'));
  }

  function renderAgentCard(a) {
    var meta = AGENT_STATE[a.state] || [a.state, ''];
    var cls = 'agent-card' + (a.state === 'failed' ? ' failed' : '') + (selectedAgent === a.id ? ' selected' : '');
    var dotClass = (a.character && a.character !== 'default') ? ('dot ch-' + a.character) : ('dot c-' + a.kind);
    var cat = officeCatalog();
    var parts = [
      el('div', { class: 'row space' }, [
        el('span', { class: 'title' }, [el('span', { class: dotClass }), a.name]),
        el('span', { class: 'badge ' + meta[1] }, meta[0])
      ]),
      el('div', { class: 'mt4' }, a.label),
      a.taskTitle ? el('div', { class: 'muted' }, (a.taskId ? a.taskId + ' · ' : '') + a.taskTitle) : null,
      a.activity ? el('div', { class: 'act' }, a.activity) : null
    ];
    if (a.startedAt && (isWorking(a.state) || a.kind === 'orchestrator')) {
      parts.push(el('div', { class: 'muted', 'data-started': a.startedAt }, '경과 ' + fmtDuration(Date.now() - Date.parse(a.startedAt))));
    }
    if (a.kind !== 'orchestrator' && isWorking(a.state)) {
      if (typeof a.progress === 'number') {
        parts.push(el('progress', { max: '100', value: String(Math.round(a.progress * 100)), title: '워커가 직접 만든 할 일 목록 기준의 실제 진행률입니다.' }));
      } else {
        parts.push(el('progress', { title: 'AI 작업은 정확한 진행률을 알 수 없어, 지금 하는 일과 경과 시간을 보여 줍니다.' }));
      }
      if (a.progressLabel) { parts.push(el('div', { class: 'muted' }, a.progressLabel)); }
    }
    if (a.queued) { parts.push(el('div', { class: 'muted' }, '대기 작업 ' + a.queued + '개')); }
    parts.push(el('div', { class: 'char-pick' }, [
      el('span', { class: 'muted' }, '캐릭터'),
      pickGroupedSelect(cat.groups, cat.characters, a.character || 'default', function (v) {
        post('setAgentCharacter', { agentId: a.id, value: v });
      }, '대시보드 픽셀 화면에 표시할 캐릭터를 고릅니다.')
    ]));
    // Model/effort pickers are folded so the office stays a quick look; opened state is kept by data-key.
    var settings = renderAgentSettings(a);
    if (settings) {
      parts.push(el('details', { 'data-key': 'model-effort' }, [el('summary', null, '모델·추론' + agentSettingsHint(a)), settings]));
    }
    var btns = [];
    if (a.resume) { btns.push(button(a.resume.label, function () { post('resumeAgent', { kind: a.resume.kind, id: a.resume.id }); })); }
    if (a.logFile) { btns.push(button('로그', function () { post('openLog', { file: a.logFile }); }, 'link')); }
    if (btns.length) { parts.push(el('div', { class: 'btns' }, btns)); }
    return el('div', { class: cls, id: 'agent-' + a.id }, parts);
  }

  function renderOffice() {
    ensureOffice();
    var v = data.office || { theme: 'office', agents: [] };
    var currentTheme = v.theme || (data.settings && data.settings.theme) || 'office';
    var tm = themeMeta(currentTheme);
    var cat = officeCatalog();
    var g = v.goal;
    var goalText = g ? ('목표 ' + g.id + ' ' + g.title + (g.total ? ' · ' + g.done + '/' + g.total + ' 단계' : '') + (g.phase ? ' · 지금: ' + g.phase : '')) : '진행 중인 목표 없음';
    var themeSel = pickSelect(
      (cat.themes || []).map(function (t) { return [t.id, t.icon + ' ' + t.name]; }),
      currentTheme,
      function (val) { post('setOfficeTheme', { value: val }); },
      '대시보드 픽셀 화면의 배경 테마를 고릅니다.'
    );
    themeSel.className = 'pick theme-pick';
    if (officeCanvas) {
      officeCanvas.setAttribute('aria-label', tm.name + ': 에이전트들의 현재 상태를 보여 주는 그림. 아래 카드에 같은 내용이 글로 있습니다.');
    }
    var head = el('div', { class: 'office-head' }, [
      el('span', { class: 'goal', title: goalText }, goalText),
      themeSel,
      el('label', { class: 'inline small', title: reduceMotion ? '운영체제의 "움직임 줄이기" 설정을 따르고 있습니다.' : '캐릭터 움직임을 켜고 끕니다.' }, [
        checkbox(data.settings && data.settings.animation, function (e) { post('toggleAnimation', { value: e.target.checked }); }),
        '움직임'
      ])
    ]);
    officeWrap.replaceChildren(head, officeCanvas);
    var busy = (v.agents || []).filter(function (a) { return a.kind !== 'orchestrator' && isWorking(a.state); }).length;
    return foldSection(tm.heading + (busy ? ' — ' + busy + '명 작업 중' : ''), [
      officeWrap,
      el('div', { class: 'small muted mt4' }, '빨간 ! 캐릭터를 누르면 다시 시작할 수 있습니다. 위에서 테마를, 아래 카드에서 캐릭터와 [모델·추론]을 고릅니다.'),
      el('div', { class: 'agent-cards' }, (v.agents || []).map(renderAgentCard))
    ], true, 'office', function () { updateOffice(); });
  }

  // A ▶ section: open/closed state is kept across redraws by its key.
  function foldSection(title, children, open, key, ontoggle) {
    return el('details', { class: 'fold', open: !!open, 'data-key': key, ontoggle: ontoggle }, [el('summary', null, title), children]);
  }

  // ----- task board ------------------------------------------------------------------------
  function checksBadge(c) {
    if (!c || c.status === 'skipped') { return null; }
    if (c.status === 'pending' || c.status === 'running') { return el('span', { class: 'badge info' }, '검사 중'); }
    if (c.status === 'passed') { return el('span', { class: 'badge ok' }, '검사 통과'); }
    return el('span', { class: 'badge err' }, '검사 실패');
  }

  function renderTask(t) {
    var r = t.result || null;
    var head = el('div', { class: 'row space' }, [
      el('span', { class: 'title' }, t.title),
      el('span', { class: 'row' }, [checksBadge(t.checks), el('span', { class: 'badge ' + t.status }, STATUS_LABEL[t.status] || t.status)])
    ]);
    var metaParts = [t.id, workerName(t.workerId)];
    if (t.originalWorkerId && t.originalWorkerId !== t.workerId) { metaParts.push('(원래 ' + t.originalWorkerId + ')'); }
    if (t.model) { metaParts.push('모델 ' + t.model); }
    if (t.effort) { metaParts.push('추론 ' + t.effort); }
    if (t.itemId) { metaParts.push('목표 ' + t.itemId + (t.phaseId ? ' ' + t.phaseId : '')); }
    metaParts.push(fmtTime(t.createdAt));
    var body = [head, el('div', { class: 'small muted' }, metaParts.join(' · '))];
    if (t.waitingFor === 'quota') { body.push(el('div', { class: 'small mt4' }, '⏳ 사용 한도 대기 · ' + fmtTime(t.waitingUntil) + '에 자동으로 이어서 합니다 (실패 아님)')); }
    if (t.waitingFor === 'paused') { body.push(el('div', { class: 'small mt4' }, '⏸ 전부 멈춤 상태라 대기 중')); }
    if (t.waitingFor === 'conflict') { body.push(el('div', { class: 'small mt4' }, '🔀 같은 파일 범위를 고치는 다른 작업이 끝나면 시작합니다 (실패 아님)')); }
    if (t.waitingFor === 'host') { body.push(el('div', { class: 'small mt4' }, '▶ 곧 시작합니다 (VS Code가 실행)')); }
    if (t.runningLabel) { body.push(el('div', { class: 'small mt4' }, '⏳ ' + t.runningLabel + (t.progressLabel ? ' · ' + t.progressLabel : ''))); }
    if (t.chat && (t.chat.model || t.chat.steps)) {
      var chatInfo = [];
      if (t.chat.model) { chatInfo.push('실제 모델: ' + t.chat.model); }
      if (t.chat.steps) { chatInfo.push(t.chat.steps + '단계'); }
      var chatTok = fmtTokens(t.chat.tokens);
      if (chatTok) { chatInfo.push(chatTok); }
      body.push(el('div', { class: 'small muted mt4' }, 'Antigravity · ' + chatInfo.join(' · ')));
      if (modelDiffers(t.chat.wantedModel, t.chat.model)) {
        body.push(el('div', { class: 'error small' }, [
          '⚠ 원하는 모델(' + t.chat.wantedModel + ')과 다릅니다. 이번 작업은 그대로 진행되고, 채팅창에서 모델을 바꾸면 다음 작업부터 적용됩니다. ',
          button('모델 고르기', function () { post('openAgyModelPicker'); }, 'link', 'Antigravity 채팅창의 모델 선택 창을 엽니다.')
        ]));
      }
    }
    if (t.grantedPaths && t.grantedPaths.length) {
      body.push(el('div', { class: 'small mt4' }, [el('span', { class: 'badge' }, '이번만 허용'), ' ' + t.grantedPaths.join(', ') + (t.grantReason ? ' — ' + t.grantReason : '')]));
    }
    if (t.chat && t.chat.pathViolations && t.chat.pathViolations.length && t.status === 'IN_PROGRESS') {
      body.push(el('div', { class: 'error small' }, '⚠ 허용 범위 밖 파일 수정: ' + t.chat.pathViolations.join(', ')));
    }
    if (t.activity && t.activity.length) {
      body.push(el('ul', { class: 'activity' }, t.activity.map(function (a) { return el('li', null, a.text); })));
    }
    if (t.attempts) { body.push(el('div', { class: 'chain' }, '시도: ' + t.attempts)); }
    if (r) {
      if (t.status === 'FAILED' && r.failureReason) {
        body.push(el('div', { class: 'error' }, (t.failureLabel ? '[' + t.failureLabel + '] ' : '') + r.failureReason));
      }
      if (r.summary && r.summary !== r.failureReason) { body.push(el('div', { class: 'summary' }, r.summary)); }
      if (r.unverifiedCommands && r.unverifiedCommands.length) {
        body.push(el('div', { class: 'small mt4' }, [el('span', { class: 'badge warn' }, '확인 못 함'), ' 워커가 확인 명령을 실행할 권한이 없었습니다: ' + r.unverifiedCommands.slice(0, 2).join(' / ') + ' — 팀장이 파일을 직접 검토합니다.']));
      }
      var stats = [];
      if (r.durationMs) { stats.push(fmtDuration(r.durationMs)); }
      if (r.costUsd !== undefined && r.costUsd !== null) { stats.push('$' + r.costUsd.toFixed(4)); }
      var tok = fmtTokens(r.tokens);
      if (tok) { stats.push(tok); }
      if (r.verifiedByGit) { stats.push('git으로 변경 확인'); }
      if (stats.length) { body.push(el('div', { class: 'small muted mt4' }, stats.join(' · '))); }
      var files = r.changedFiles || [];
      var violations = r.pathViolations || [];
      if (files.length) {
        var list = el('ul', { class: 'files' });
        files.slice(0, 30).forEach(function (f) {
          var bad = violations.indexOf(f) !== -1;
          list.appendChild(el('li', { class: bad ? 'violation' : '' }, [
            el('button', { class: 'link', type: 'button', onclick: function () { post('openFile', { file: f }); } }, f),
            bad ? ' ⚠ 허용 범위 밖' : ''
          ]));
        });
        if (files.length > 30) { list.appendChild(el('li', null, '… 외 ' + (files.length - 30) + '개')); }
        body.push(el('div', { class: 'small mt4' }, '바뀐 파일 ' + files.length + '개'), list);
      }
      if (r.notes) { body.push(el('details', null, [el('summary', null, '메모'), el('div', { class: 'summary small' }, r.notes)])); }
      if (r.rawOutputTail) { body.push(el('details', null, [el('summary', null, '오류 출력'), el('div', { class: 'mono' }, r.rawOutputTail)])); }
    }
    if (t.checks && t.checks.results && t.checks.results.length) {
      body.push(el('details', { open: t.checks.status === 'failed' }, [
        el('summary', null, '자동 검사 결과'),
        t.checks.results.map(function (c) {
          return el('div', { class: 'small mt4' }, [
            (c.ok ? '✓ ' : '✕ ') + c.name + (c.exitCode !== null && c.exitCode !== undefined ? ' (종료 코드 ' + c.exitCode + ')' : '') + (c.error ? ' — ' + c.error : ''),
            !c.ok && c.outputTail ? el('pre', { class: 'mono' }, c.outputTail) : null
          ]);
        })
      ]));
    }
    body.push(el('details', null, [el('summary', null, '지시 내용'), el('div', { class: 'summary small' }, t.instruction)]));

    var btns = el('div', { class: 'btns' });
    var worker = null;
    (data.workers || []).forEach(function (w) { if (w.id === t.workerId) { worker = w; } });
    if (t.status === 'PENDING' && t.workerMode === 'queue' && worker && !worker.chat) {
      btns.appendChild(button('트리거 복사', function () { post('copyTrigger', { workerId: t.workerId }); }, '', '워커 채팅창에 붙여넣을 문구를 복사합니다.'));
    }
    if (t.status === 'PENDING' && t.waitingFor === 'quota') {
      btns.appendChild(button('지금 다시 시도', function () { post('resumeAgent', { kind: 'quota', id: t.id }); }, 'secondary', '한도 휴식을 풀고 바로 실행합니다.'));
    }
    if (t.status === 'IN_PROGRESS' && t.workerMode === 'queue') {
      btns.appendChild(button(t.chat ? '다시 보내기' : '대기로 되돌리기', function () { post('requeueTask', { taskId: t.id }); }, 'secondary', '작업을 대기 상태로 되돌립니다. 채팅창 워커라면 새 대화로 다시 전송됩니다.'));
    }
    if (t.chat && t.chat.briefFile) {
      btns.appendChild(button('지시서', function () { post('openFile', { file: t.chat.briefFile }); }, 'link', '채팅창에 보낸 작업 지시서를 엽니다.'));
    }
    if (t.status === 'DONE' && t.checks && t.checks.status === 'failed') {
      btns.appendChild(button('검사 다시 실행', function () { post('resumeAgent', { kind: 'checks', id: t.id }); }, 'secondary'));
    }
    if (t.status === 'FAILED') {
      btns.appendChild(button('다시 시작', function () { post('restartTask', { taskId: t.id }); }, '', '같은 워커로 처음부터 다시 실행합니다.'));
      var options = (data.workers || []).filter(function (w) { return w.enabled; });
      if (options.length > 1) {
        var sel = el('select', { title: '다시 맡길 워커', onchange: function (e) { rerouteChoice[t.id] = e.target.value; } });
        var chosen = rerouteChoice[t.id];
        if (!chosen) {
          var other = options.filter(function (w) { return w.id !== t.workerId; })[0];
          chosen = (other || options[0]).id;
          rerouteChoice[t.id] = chosen;
        }
        options.forEach(function (w) { sel.appendChild(el('option', { value: w.id, selected: w.id === chosen }, w.name)); });
        btns.appendChild(sel);
        btns.appendChild(button('다른 워커로', function () { post('resendTask', { taskId: t.id, workerId: rerouteChoice[t.id] }); }, 'secondary', '같은 지시를 선택한 워커에게 새 작업으로 보냅니다.'));
      }
    }
    if (t.logFile) { btns.appendChild(button('로그', function () { post('openLog', { file: t.logFile }); }, 'link', '실행 기록 파일을 엽니다.')); }
    btns.appendChild(button('삭제', function () { post('deleteTask', { taskId: t.id }); }, 'link', t.status === 'IN_PROGRESS' ? '작업을 중지하고 삭제합니다.' : '작업을 목록에서 삭제합니다.'));
    body.push(btns);
    return el('div', { class: 'card', id: 'task-' + t.id }, body);
  }

  function submitGoal() {
    var title = String(goalForm.title || '').trim();
    if (!title) { goalError = '목표를 입력하세요.'; focusGoal = true; render(); return; }
    post('addGoal', { title: title, detail: goalForm.detail, priority: goalForm.priority });
    goalForm.title = ''; goalForm.detail = ''; goalError = '';
    render();
  }

  function audienceSelect() {
    var audience = data.audience === 'developer' ? 'developer' : 'beginner';
    return el('select', { class: 'pick grow', 'aria-label': '설명 눈높이', title: '팀장(AI)과 워커가 제안·보고를 이 눈높이에 맞춰 씁니다.', onchange: function (e) { post('setAudience', { value: e.target.value }); } }, [
      el('option', { value: 'beginner', selected: audience === 'beginner' }, '비개발자 — 쉬운 말로'),
      el('option', { value: 'developer', selected: audience === 'developer' }, '개발자 — 기술 용어로')
    ]);
  }

  function renderGoalForm() {
    var title = bindTo(goalForm, 'title', {
      id: 'goal-title', class: 'grow', placeholder: '하고 싶은 일을 적으세요 — 예: 로그인에 비밀번호 재설정 기능 추가',
      'aria-label': '새 목표',
      onkeydown: function (e) {
        if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); focusGoal = true; submitGoal(); }
      }
    });
    var more = el('details', { open: goalForm.more, ontoggle: function (e) { goalForm.more = e.target.open; } }, [
      el('summary', null, '설명·우선순위 (선택)'),
      el('div', { class: 'mt4' }, [
        field('설명', bindTo(goalForm, 'detail', { rows: 3, placeholder: '완료 기준이나 참고할 내용을 적으면 팀장이 더 정확하게 나눕니다.' }, 'textarea')),
        field('우선순위', el('select', { onchange: function (e) { goalForm.priority = e.target.value; } }, ['high', 'medium', 'low'].map(function (p) { return el('option', { value: p, selected: goalForm.priority === p }, PRIORITY[p]); })))
      ])
    ]);
    return section('➕ 새 목표', el('div', { class: 'card goal-card', id: 'goal-form' }, [
      el('div', { class: 'row nowrap' }, [title, button('추가', submitGoal, 'nowrap-btn', '목표를 목록에 추가합니다. (Enter로도 추가됩니다)')]),
      goalError ? el('div', { class: 'error small' }, goalError) : null,
      more,
      el('div', { class: 'row nowrap small audience mt4' }, [el('span', { class: 'nowrap muted' }, '설명 눈높이'), audienceSelect()]),
      el('div', { class: 'small muted mt4' }, '직접 추가한 목표는 바로 승인됩니다. 큰 목표는 팀장이 단계로 나눠 끝까지 진행합니다.')
    ]));
  }

  // ----- 홈: things that need the user --------------------------------------------------------
  function goalsWith(status) {
    return (data.backlog || []).filter(function (i) { return i.category === 'goal' && i.status === status; });
  }

  function proposalsOf() {
    return (data.backlog || []).filter(function (i) { return i.status === 'proposed'; });
  }

  function openRequests() {
    return (data.changeRequests || []).filter(function (r) { return r.status === 'open'; });
  }

  function autoOffWithWork() {
    var auto = (data.settings && data.settings.autoContinue) || {};
    return !auto.enabled && !(data.control && data.control.paused) && (goalsWith('approved').length + goalsWith('in_progress').length) > 0;
  }

  function autoStopped() {
    var auto = (data.settings && data.settings.autoContinue) || {};
    return !!(auto.enabled && data.auto && data.auto.stoppedReason);
  }

  // Number on the [홈] tab: everything in "확인해 주세요".
  function inboxCount() {
    if (!data || !data.hasConfig) { return 0; }
    var n = proposalsOf().length + goalsWith('blocked').length + openRequests().length;
    if (data.control && data.control.paused) { n++; }
    if (autoStopped()) { n++; }
    if (autoOffWithWork()) { n++; }
    if (claudeMissing()) { n++; }
    return n;
  }

  function claudeMissing() {
    return !!(data && data.hasConfig && isClaudeLead() && !leadInfo().claudePath);
  }

  function renderInbox() {
    var out = [];
    if (data.control && data.control.paused) {
      var resetBtn = button('초기화', function () { post('resetWork'); }, 'secondary', '작업 목록을 비우고 멈춤·파일 잠금을 풉니다. 누르면 무엇을 지울지 먼저 물어봅니다.');
      out.push(data.openWork
        ? notice('⏸ 전부 멈춤 상태입니다. 새 작업을 보내지 않고, 실행 중이던 CLI 작업은 대기로 돌아갔습니다.', [button('▶ 다시 시작', function () { post('resumeAll'); }), resetBtn])
        : notice('⏸ 멈춤 상태지만 남은 작업이 없습니다. [멈춤 풀기]를 눌러도 실행되는 것은 없어요.', [button('▶ 멈춤 풀기', function () { post('resumeAll'); }), resetBtn]));
    }
    if (autoStopped()) {
      out.push(notice('자동 이어가기가 멈췄습니다: ' + data.auto.stoppedReason, [button('자동 이어가기 다시 켜기', function () { post('resumeAgent', { kind: 'auto', id: '' }); })], 'err'));
    }
    if (claudeMissing()) {
      out.push(notice('팀장으로 고른 Claude Code(claude)를 이 PC에서 찾을 수 없습니다. VS Code에 Claude Code 확장을 설치하거나 팀장을 Copilot으로 바꾸세요.', [
        button('팀장 설정 열기', function () { setTab('settings'); }, 'secondary')
      ], 'err'));
    }
    if (autoOffWithWork()) {
      out.push(notice(isClaudeLead()
        ? '자동 이어가기가 꺼져 있어서 팀장(Claude Code)이 아직 대기 중인 목표를 모릅니다. [지금 시작]을 누르면 팀장에게 지시를 보냅니다.'
        : '자동 이어가기가 꺼져 있어서 팀장(Copilot)이 아직 대기 중인 목표를 모릅니다. [지금 시작]을 누르면 Copilot 채팅창에 지시를 보냅니다.', [
        button('▶ 지금 시작', function () { post('wakeNow'); }, '', '대기 중인 목표를 팀장에게 지금 한 번 보냅니다. 끝나면 다시 쉬어요.'),
        button('자동 이어가기 켜기', function () { post('setAutoSetting', { key: 'enabled', value: true }); }, 'secondary', '팀장이 쉴 때마다 다음 일을 자동으로 보냅니다.')
      ]));
    }
    var proposals = proposalsOf();
    if (proposals.length) {
      out.push(el('div', { class: 'card inbox-card', id: 'inbox-proposals' }, [
        el('div', { class: 'row space' }, [el('span', { class: 'title' }, '💡 AI 제안 ' + proposals.length + '개가 승인을 기다려요'), approveAllButton('')]),
        el('div', { class: 'small muted mt4' }, '승인하면 팀장이 목표로 받아 순서대로 진행합니다. 필요 없는 것은 [거절]하세요.'),
        el('details', { open: proposals.length <= 3, 'data-key': 'proposal-list' }, [el('summary', null, '하나씩 보기 (' + proposals.length + ')')].concat(proposals.map(renderProposal)))
      ]));
    }
    goalsWith('blocked').forEach(function (b) {
      // The reason the team lead wrote is often something only the user can do.
      out.push(el('div', { class: 'card inbox-card err', id: 'blocked-' + b.id }, [
        el('div', { class: 'row space' }, [el('span', { class: 'title' }, '⛔ 막힌 목표: ' + b.title), el('span', { class: 'small muted' }, b.id)]),
        b.note ? el('div', { class: 'small mt4 summary' }, '이유: ' + b.note) : el('div', { class: 'small muted mt4' }, '이유가 적혀 있지 않습니다. 아래 단계와 작업을 확인하세요.'),
        phaseDots(b),
        renderGoalTasks(b),
        el('div', { class: 'btns' }, [
          button('다시 시작', function () { post('reopenItem', { itemId: b.id }); }, '', '막힌 단계를 진행 중으로 되돌리고 실패한 작업을 다시 실행합니다.'),
          button('삭제', function () { post('deleteItem', { itemId: b.id }); }, 'secondary', '이 목표를 목록에서 지웁니다(한 번 더 묻습니다).')
        ])
      ]));
    });
    var requests = openRequests();
    if (requests.length) {
      out.push(el('div', { class: 'card inbox-card', id: 'inbox-requests' }, [
        el('div', { class: 'title' }, '📝 다른 AI에게 맡길 개선 요청서 ' + requests.length + '개'),
        el('div', { class: 'small muted mt4' }, 'Agent Teams 자체를 고쳐야 하는 일이라 팀이 하지 않습니다. [내용 복사]를 눌러 다른 AI 채팅창에 붙여 넣고 맡긴 뒤, 끝나면 [처리 완료]를 누르세요.'),
        requests.map(renderChangeRequest)
      ]));
    }
    if (!out.length) {
      return el('div', { class: 'small muted all-clear' }, '✓ 지금 확인할 것이 없어요.');
    }
    return section('🔔 확인해 주세요 (' + inboxCount() + ')', out);
  }

  // ----- 홈: goals and their tasks ---------------------------------------------------------------
  function tasksOf(itemId) {
    return (data.tasks || []).filter(function (t) { return t.itemId === itemId; });
  }

  // Failed tasks that already got a fix or a replacement count as finished: nothing to do about them.
  function isActiveTask(t) {
    return t.status === 'IN_PROGRESS' || t.status === 'PENDING' || (t.status === 'FAILED' && !t.followedUp);
  }

  function taskCounts(tasks) {
    var c = { IN_PROGRESS: 0, PENDING: 0, DONE: 0, FAILED: 0 };
    tasks.forEach(function (t) { c[t.status] = (c[t.status] || 0) + 1; });
    var parts = [];
    STATUS_ORDER.forEach(function (s) { if (c[s]) { parts.push(STATUS_LABEL[s] + ' ' + c[s]); } });
    return parts.join(' · ');
  }

  // Active tasks shown as cards, finished ones folded.
  function renderTaskList(tasks, emptyText) {
    var active = tasks.filter(isActiveTask);
    var finished = tasks.filter(function (t) { return !isActiveTask(t); });
    var out = [];
    if (active.length) {
      STATUS_ORDER.forEach(function (s) { active.filter(function (t) { return t.status === s; }).forEach(function (t) { out.push(renderTask(t)); }); });
    } else if (emptyText) {
      out.push(el('div', { class: 'small muted' }, emptyText));
    }
    if (finished.length) {
      out.push(el('details', { 'data-key': 'finished-tasks' }, [el('summary', null, '끝난 작업 ' + finished.length + '개')].concat(finished.map(renderTask))));
    }
    return out;
  }

  function renderGoalTasks(item) {
    var tasks = tasksOf(item.id);
    if (!tasks.length) { return null; }
    // Why it failed, visible without opening the task list.
    var failed = tasks.filter(function (t) { return t.status === 'FAILED' && !t.followedUp && t.result && t.result.failureReason; });
    var why = failed.length
      ? el('div', { class: 'small error mt4', title: failed[0].result.failureReason }, '✕ ' + failed[0].title + ': ' + (failed[0].failureLabel ? '[' + failed[0].failureLabel + '] ' : '') + String(failed[0].result.failureReason).split(/\r?\n/)[0].slice(0, 160) + (failed.length > 1 ? ' 외 ' + (failed.length - 1) + '개' : ''))
      : null;
    return [why, el('details', { 'data-key': 'goal-tasks', open: tasks.some(isActiveTask) }, [el('summary', null, '작업 ' + tasks.length + '개 (' + taskCounts(tasks) + ')'), renderTaskList(tasks)])];
  }

  function renderPhases(item) {
    var phases = item.phases || [];
    if (!phases.length) { return null; }
    var done = phases.filter(function (p) { return p.status === 'done'; }).length;
    var cur = currentPhaseOf(item);
    return [
      el('progress', { class: 'goal-bar', max: String(phases.length), value: String(done), title: done + '/' + phases.length + ' 단계 완료' }),
      phaseDots(item),
      cur ? el('div', { class: 'small mt4' }, [el('b', null, '지금: '), cur.id + ' ' + cur.title, cur.doneWhen ? el('span', { class: 'muted' }, ' — 완료 기준: ' + cur.doneWhen) : null]) : null,
      el('details', { 'data-key': 'phases' }, [
        el('summary', null, '단계 자세히'),
        phases.map(function (p) {
          return el('div', { class: 'phase-line' }, [
            el('div', null, [el('span', { class: 'ph-' + p.status }, PHASE_ICON[p.status] + ' '), p.id + ' ' + p.title + ' · ' + PHASE_LABEL[p.status] + (p.taskIds.length ? ' · 작업 ' + p.taskIds.length + '개' : '') + (p.fixAttempts ? ' · 수정 ' + p.fixAttempts + '회' : '')]),
            p.status !== 'done' ? el('div', { class: 'muted' }, '목표: ' + p.goal) : null,
            p.summary ? el('div', { class: 'muted' }, '요약: ' + p.summary) : null
          ]);
        })
      ])
    ];
  }

  function goalDetail(item) {
    if (!item.detail) { return null; }
    return el('details', { 'data-key': 'detail' }, [el('summary', null, item.plain && data.audience !== 'developer' ? '자세한 내용 (개발자용)' : '설명'), el('div', { class: 'summary small' }, item.detail)]);
  }

  function renderActiveGoal(item) {
    return el('div', { class: 'card goal-card', id: 'item-' + item.id }, [
      el('div', { class: 'row space' }, [
        el('span', { class: 'title' }, item.title),
        el('span', { class: 'row' }, [el('span', { class: 'small muted' }, item.id), el('span', { class: 'badge info' }, '진행 중')])
      ]),
      plainBox(item, item.source === 'ai'),
      goalDetail(item),
      renderPhases(item),
      renderGoalTasks(item) || el('div', { class: 'small muted mt4' }, '팀장이 일을 나누는 중입니다.'),
      item.note ? el('div', { class: 'small mt4 summary' }, '메모: ' + item.note) : null,
      el('div', { class: 'btns' }, [button('삭제', function () { post('deleteItem', { itemId: item.id }); }, 'link', '이 목표를 목록에서 지웁니다(한 번 더 묻습니다).')])
    ]);
  }

  function renderQueuedGoal(item, index) {
    return el('div', { class: 'card', id: 'item-' + item.id }, [
      el('div', { class: 'row space' }, [
        el('span', { class: 'title' }, (index + 1) + '. ' + item.title),
        el('span', { class: 'row' }, [item.source === 'ai' ? el('span', { class: 'badge' }, 'AI 제안') : null, priorityBadge(item.priority)])
      ]),
      plainBox(item, item.source === 'ai'),
      goalDetail(item),
      el('div', { class: 'btns' }, [
        button('↑', function () { post('moveItem', { itemId: item.id, direction: 'up' }); }, 'secondary', '앞으로'),
        button('↓', function () { post('moveItem', { itemId: item.id, direction: 'down' }); }, 'secondary', '뒤로'),
        el('span', { class: 'small muted' }, item.id),
        button('삭제', function () { post('deleteItem', { itemId: item.id }); }, 'link ml-auto')
      ])
    ]);
  }

  function renderGoals() {
    var running = goalsWith('in_progress');
    var queue = goalsWith('approved');
    var known = {};
    (data.backlog || []).forEach(function (i) { known[i.id] = true; });
    // Tasks the team lead got straight from chat (or whose goal was deleted).
    var loose = (data.tasks || []).filter(function (t) { return !t.itemId || !known[t.itemId]; });
    var out = [];
    running.forEach(function (i) { out.push(renderActiveGoal(i)); });
    if (queue.length) {
      out.push(el('div', { class: 'subhead' }, '다음 차례 (' + queue.length + ')'));
      queue.forEach(function (i, n) { out.push(renderQueuedGoal(i, n)); });
    }
    if (loose.length) {
      var looseActive = loose.filter(isActiveTask).length;
      out.push(el('details', { 'data-key': 'loose-tasks', open: looseActive > 0 }, [
        el('summary', null, '목표 없이 받은 작업 ' + loose.length + '개 (' + taskCounts(loose) + ')'),
        el('div', { class: 'small muted' }, 'Copilot 채팅에서 팀장에게 바로 말한 일입니다.'),
        renderTaskList(loose)
      ]));
    }
    if (!out.length) {
      out.push(el('div', { class: 'card small muted' }, [
        el('div', null, '진행 중인 목표가 없습니다.'),
        el('div', { class: 'mt4' }, '위 [새 목표]에 하고 싶은 일을 적으면 팀장이 단계로 나눠 진행합니다. 목표가 없고 자동 이어가기가 켜져 있으면 팀장이 프로젝트를 검토해 제안을 올립니다.')
      ]));
    }
    return section('📋 목표 진행', out);
  }

  function renderFinishedGoals() {
    var items = (data.backlog || []).filter(function (i) {
      return (i.status === 'done' || i.status === 'rejected') && !(i.category === 'hook' && i.status === 'done' && i.hook && i.hook.target !== 'agent-teams');
    });
    var clearable = (data.tasks || []).filter(function (t) { return t.status === 'DONE' || t.status === 'FAILED'; }).length;
    if (!items.length && !clearable) { return null; }
    return foldSection('✅ 끝난 목표 (' + items.length + ')', [
      items.slice(-30).reverse().map(function (i) {
        return el('div', { class: 'card small', id: 'done-' + i.id }, [
          el('div', { class: 'row space' }, [el('span', null, i.title), el('span', { class: 'row' }, [el('span', { class: 'muted' }, i.id), el('span', { class: 'badge ' + (i.status === 'done' ? 'ok' : 'off') }, ITEM_STATUS[i.status])])]),
          i.note ? el('div', { class: 'muted summary' }, i.note) : null
        ]);
      }),
      clearable ? el('div', { class: 'row small mt4' }, [
        el('span', { class: 'muted' }, '끝나거나 실패한 작업 기록 ' + clearable + '개'),
        button('작업 기록 정리', function () { post('clearDone'); }, 'link', '완료/실패한 작업을 목록에서 지웁니다.')
      ]) : null
    ], false, 'finished');
  }

  function renderHome() {
    var out = [renderInbox(), renderLeadChat(), renderGoalForm(), renderGoals(), renderOffice(), renderFinishedGoals()];
    if (!(data.tasks || []).length && !(data.backlog || []).length) {
      out.push(el('p', { class: 'muted small' }, isClaudeLead()
        ? '처음이라면: 위 [💬 팀장과 대화]에 할 일을 쓰거나 [새 목표]에 목표를 적으세요. 자동 이어가기를 켜 두면 팀장이 단계마다 알아서 이어 갑니다.'
        : '처음이라면: Copilot 채팅에서 에이전트를 "Orchestrator"로 고르고 할 일을 말하거나, 위 [새 목표]에 목표를 적고 자동 이어가기를 켜세요. (팀장 규칙 파일이 없다면 [설정]에서 먼저 만드세요.)'));
    }
    out.push(el('div', { class: 'row small mt4' }, [
      el('span', { class: 'muted' }, '작업이 꼬였거나 처음부터 다시 하고 싶을 때:'),
      button('초기화', function () { post('resetWork'); }, 'link', '작업 목록을 비우고 멈춤·파일 잠금을 풉니다. 누르면 무엇을 지울지 먼저 물어봅니다.')
    ]));
    return out;
  }

  // ----- backlog ---------------------------------------------------------------------------
  function priorityBadge(p) {
    return el('span', { class: 'badge ' + (p === 'high' ? 'err' : p === 'low' ? 'off' : '') }, '우선순위 ' + (PRIORITY[p] || p));
  }

  function phaseDots(item) {
    var phases = item.phases || [];
    if (!phases.length) { return null; }
    var done = phases.filter(function (p) { return p.status === 'done'; }).length;
    return el('div', { class: 'row mt4' }, [
      el('span', { class: 'phases' }, phases.map(function (p) {
        return el('span', { class: 'ph-' + p.status, title: p.id + ' ' + p.title + ' — ' + PHASE_LABEL[p.status] }, PHASE_ICON[p.status] || '○');
      })),
      el('span', { class: 'small' }, done + '/' + phases.length + ' 단계 완료')
    ]);
  }

  function currentPhaseOf(item) {
    var ps = item.phases || [];
    for (var i = 0; i < ps.length; i++) { if (ps[i].status === 'in_progress') { return ps[i]; } }
    for (var j = 0; j < ps.length; j++) { if (ps[j].status === 'pending' || ps[j].status === 'blocked') { return ps[j]; } }
    return null;
  }

  function approveAllButton(cls) {
    return button('제안 모두 승인', function () { post('approveAll'); }, cls === undefined ? 'link' : cls,'승인 기다리는 AI 제안을 한 번에 승인합니다. 누르면 목록을 보여 주고 한 번 더 묻습니다. 명령을 실행하는 검증 훅 제안은 빼고 승인합니다.');
  }

  // "쉽게 말하면" box; for beginners without one, a button that asks AI to explain the item.
  function plainBox(item, canExplain) {
    if (item.plain) { return el('div', { class: 'plain small' }, [el('b', null, '쉽게 말하면 '), item.plain]); }
    if (canExplain && data.audience !== 'developer') {
      return el('div', { class: 'row small mt4' }, [
        el('span', { class: 'muted' }, '쉬운 설명이 아직 없습니다.'),
        button('쉽게 풀어 보기', function () { post('explainItem', { itemId: item.id }); }, 'link', 'AI가 이 내용을 쉬운 말로 풀어 줍니다 (AI 요청 1번).')
      ]);
    }
    return null;
  }

  function renderHookInfo(h) {
    if (!h) { return null; }
    var target = h.target === 'agent-teams' ? 'Agent Teams 검증 훅 (작업이 끝날 때마다 실행)' : (h.target === 'copilot' ? 'Copilot 훅 아이디어 (보관만)' : 'Claude Code 훅 아이디어 (보관만)');
    return el('div', { class: 'kv' }, [
      el('div', null, [el('b', null, '훅 종류: '), target]),
      h.command ? el('div', null, [el('b', null, '실행할 명령: '), el('span', { class: 'mono' }, cmdLine(h.command, h.args))]) : null,
      h.workers && h.workers.length ? el('div', null, [el('b', null, '대상 워커: '), h.workers.join(', ')]) : null,
      h.paths && h.paths.length ? el('div', null, [el('b', null, '바뀐 파일 조건: '), h.paths.join(', ')]) : null,
      h.event ? el('div', null, [el('b', null, '이벤트: '), h.event]) : null,
      h.snippet ? el('pre', { class: 'mono' }, h.snippet) : null
    ]);
  }

  function renderProposal(item) {
    var a = item.analysis || {};
    var beginner = data.audience !== 'developer';
    var effort = a.effort ? el('div', { class: 'small mt4' }, [el('b', null, '난이도: '), EFFORT_SIZE[a.effort] || a.effort]) : null;
    var tech = [
      el('div', { class: 'summary small' }, item.detail),
      el('div', { class: 'kv' }, [
        a.benefit ? el('div', null, [el('b', null, '기대 효과: '), a.benefit]) : null,
        a.risk ? el('div', null, [el('b', null, '위험: '), a.risk]) : null,
        beginner ? null : effort,
        a.evidence && a.evidence.length ? el('details', null, [el('summary', null, '근거 ' + a.evidence.length + '개'), el('ul', { class: 'files' }, a.evidence.map(function (e) { return el('li', null, e); }))]) : null
      ]),
      renderHookInfo(item.hook)
    ];
    return el('div', { class: 'card', id: 'item-' + item.id }, [
      el('div', { class: 'row space' }, [
        el('span', { class: 'title' }, item.id + ' ' + item.title),
        el('span', { class: 'row' }, [item.category === 'hook' ? el('span', { class: 'badge info' }, '훅 제안') : null, priorityBadge(item.priority)])
      ]),
      plainBox(item, true),
      beginner ? effort : null,
      // Beginners see the plain explanation first; the technical text (what the worker will do) is folded.
      beginner ? el('details', null, [el('summary', { class: 'small' }, '자세한 내용 (개발자용)')].concat(tech)) : tech,
      el('div', { class: 'btns' }, [
        button('승인', function () { post('approveItem', { itemId: item.id }); }, '', item.category === 'hook' ? '승인하면 검증 훅으로 추가됩니다(명령을 한 번 더 확인합니다).' : '승인하면 팀장이 순서대로 진행합니다.'),
        button('거절', function () { post('rejectItem', { itemId: item.id }); }, 'secondary')
      ])
    ]);
  }

  function renderChangeRequest(r) {
    var open = r.status === 'open';
    return el('div', { class: 'card', id: 'cr-' + r.id }, [
      el('div', { class: 'row space' }, [
        el('span', { class: 'title' }, r.id + ' ' + r.title),
        el('span', { class: 'row' }, [open ? priorityBadge(r.priority) : el('span', { class: 'badge ok' }, '처리 완료')])
      ]),
      r.plain ? el('div', { class: 'plain small' }, [el('b', null, '쉽게 말하면 '), r.plain]) : null,
      el('div', { class: 'small muted mt4' }, (r.createdAt ? fmtTime(r.createdAt) + ' · ' : '') + r.file),
      el('div', { class: 'btns' }, [
        button('열기', function () { post('openFile', { file: r.file }); }, 'secondary', '요청서를 편집기에서 엽니다.'),
        open ? button('내용 복사', function () { post('copyFile', { file: r.file }); }, '', '요청서 전체를 복사합니다. 다른 AI 채팅창에 붙여 넣어 맡기세요.') : null,
        open ? button('처리 완료', function () { post('closeChangeRequest', { requestId: r.id }); }, 'link', '다른 AI가 작업을 끝냈으면 누르세요. 문서는 done 폴더로 옮겨집니다.') : null
      ])
    ]);
  }

  function renderChangeRequests() {
    var all = data.changeRequests || [];
    var open = all.filter(function (r) { return r.status === 'open'; });
    var done = all.filter(function (r) { return r.status !== 'open'; });
    var parts = [
      el('p', { class: 'small muted' }, 'Agent Teams 자체(확장프로그램 코드·팀 설정·권한)를 고쳐야 하는 일은 팀이 하지 않고, 팀장이 이 요청서로 남깁니다. [내용 복사]를 눌러 다른 AI에게 맡기세요.')
    ];
    parts.push(open.length ? open.map(renderChangeRequest) : el('p', { class: 'small muted' }, '처리를 기다리는 요청서가 없습니다.'));
    if (done.length) { parts.push(el('details', null, [el('summary', { class: 'small' }, '처리 완료 (' + done.length + ')')].concat(done.slice(0, 20).map(renderChangeRequest)))); }
    return section('Agent Teams 개선 요청서 (' + open.length + ')', parts);
  }

  // Copilot / Claude hook ideas the user approved: kept for reference, not run by Agent Teams.
  function renderKeptHooks() {
    var kept = (data.backlog || []).filter(function (i) { return i.category === 'hook' && i.status === 'done' && i.hook && i.hook.target !== 'agent-teams'; });
    if (!kept.length) { return null; }
    return section('권장 훅 (보관 ' + kept.length + ')', kept.map(function (i) {
      return el('div', { class: 'card', id: 'kept-' + i.id }, [
        el('div', { class: 'title' }, i.title),
        el('div', { class: 'summary small' }, i.detail),
        renderHookInfo(i.hook),
        i.hook.snippet ? el('div', { class: 'btns' }, [button('설정 예시 복사', function () { post('copyText', { text: i.hook.snippet }); }, 'secondary')]) : null
      ]);
    }));
  }

  function renderLocks() {
    var locks = data.locks || [];
    if (!locks.length) { return null; }
    return section('파일 잠금 (' + locks.length + ')', locks.map(function (l) {
      return el('div', { class: 'card row space' }, [
        el('span', { class: 'mono' }, l.path),
        el('span', { class: 'small muted' }, l.workerId + ' · ' + fmtTime(l.expiresAt) + '까지'),
        button('해제', function () { post('releaseLock', { workerId: l.workerId, path: l.path }); }, 'link')
      ]);
    }));
  }

  // ----- 설정: project purpose ---------------------------------------------------------------------
  var PURPOSE_MAX = 2000;

  function savePurpose() {
    var value = String(purposeDraft === null ? projectPurpose() : purposeDraft).trim();
    if (value.length > PURPOSE_MAX) { return; }
    post('setPurpose', { value: value });
    if (data) { data.project = { purpose: value }; }
    purposeDraft = null;
    render();
  }

  function renderProjectCard() {
    var saved = projectPurpose();
    var text = purposeDraft === null ? saved : purposeDraft;
    var count = el('span', { class: 'count', id: 'purpose-count' }, text.length + ' / ' + PURPOSE_MAX);
    var area = el('textarea', {
      id: 'purpose-text', rows: 5, value: text, 'aria-label': '프로젝트 목적',
      placeholder: '예: 동네 가게 예약을 받는 간단한 웹사이트를 만든다. 사장님이 휴대폰으로 예약을 확인할 수 있어야 하고, 개인정보는 꼭 필요한 것만 저장한다.',
      oninput: function (e) {
        // Updated in place: the page is not redrawn while typing.
        purposeDraft = e.target.value;
        var c = document.getElementById('purpose-count');
        if (c) { c.textContent = purposeDraft.length + ' / ' + PURPOSE_MAX + (purposeDraft.length > PURPOSE_MAX ? ' — 너무 깁니다' : ''); }
        var r = document.getElementById('purpose-revert');
        if (r) { r.hidden = purposeDraft.trim() === projectPurpose(); }
      }
    });
    var revert = button('되돌리기', function () { purposeDraft = null; render(); }, 'secondary', '저장된 내용으로 되돌립니다.');
    revert.id = 'purpose-revert';
    revert.hidden = !(purposeDraft !== null && purposeDraft.trim() !== saved);
    return section('프로젝트', el('div', { class: 'card', id: 'project-card' }, [
      field('프로젝트 목적', area, '누가 쓰는지 · 무엇을 이루려는지 · 꼭 지킬 것(하지 말 것)을 몇 줄로 적으세요. 팀장이 목표를 나누고 제안을 고를 때 기준으로 삼고, 워커 지시서와 AGENTS.md 같은 AI 지침서에도 자동으로 들어갑니다.'),
      el('div', { class: 'btns' }, [
        button('저장', savePurpose, '', '목적을 저장합니다. 비우고 저장하면 지웁니다.'),
        revert,
        el('span', { class: 'ml-auto' }, count)
      ]),
      el('div', { class: 'row nowrap small audience mt4' }, [el('span', { class: 'nowrap' }, '설명 눈높이'), audienceSelect()]),
      el('div', { class: 'small muted' }, '팀장과 워커가 보고·제안을 이 눈높이에 맞춰 씁니다.')
    ]));
  }

  // ----- team settings: orchestrator ----------------------------------------------------------
  function vendorLabel(v) {
    if (v === 'copilot') { return 'Copilot'; }
    if (v === 'customendpoint') { return '사용자 지정'; }
    return v;
  }

  function renderOrchestratorCard(top) {
    var o = data.orchestrator;
    if (!o) {
      if (!orchestratorRequested) { orchestratorRequested = true; post('loadOrchestrator'); }
      return section('팀장 (Copilot)', el('div', { class: 'card' }, [top || null, el('div', { class: 'muted' }, '불러오는 중…')]));
    }
    var parts = [top || null];
    if (o.file === 'missing') {
      parts.push(notice('팀장 규칙 파일(.github/agents/orchestrator.agent.md)이 없습니다. 먼저 만들어야 Copilot이 팀장 역할을 합니다.', [button('규칙 파일 만들기', function () { post('generateRules'); })]));
    } else if (o.file === 'old') {
      parts.push(notice('팀장 규칙이 옛 버전(v' + o.version + ')입니다. 목표 단계 자동 진행·프로젝트 목적·훅 제안·워커 규칙을 쓰려면 업데이트하세요. 모델·권한 설정은 그대로 둡니다.', [button('규칙 업데이트', function () { post('updateOrchestratorRules'); })]));
    } else {
      parts.push(el('div', { class: 'row space small' }, [el('span', null, '규칙: 최신 (v' + o.version + ')'), button('파일 열기', function () { post('openOrchestratorFile'); }, 'link')]));
    }
    var sel = el('select', { onchange: function (e) { post('setOrchestratorModel', { model: e.target.value }); } });
    sel.appendChild(el('option', { value: '', selected: !o.model }, '지정 안 함 (채팅창에서 고른 모델)'));
    var found = false;
    (o.models || []).forEach(function (m) {
      if (m.qualified === o.model) { found = true; }
      sel.appendChild(el('option', { value: m.qualified, selected: m.qualified === o.model, disabled: m.toolCalling === false }, m.name + ' — ' + vendorLabel(m.vendor) + (m.toolCalling === false ? ' (도구 미지원)' : '')));
    });
    if (o.model && !found) { sel.appendChild(el('option', { value: o.model, selected: true }, o.model + ' (지금 목록에 없음)')); }
    parts.push(field('팀장 모델', sel, '"제우스" 같은 Copilot 사용자 지정 모델(BYOK)도 고를 수 있습니다. 자동 이어가기도 이 모델로 깨웁니다.'));
    var cur = null;
    (o.models || []).forEach(function (m) { if (m.qualified === o.model) { cur = m; } });
    if (!o.model) {
      parts.push(el('div', { class: 'small muted' }, '추론 강도: 팀장 모델을 정하면 설정할 수 있습니다.'));
    } else if (cur && cur.custom) {
      if (cur.custom.effortLevels && cur.custom.effortLevels.length) {
        var es = el('select', { onchange: function (e) { post('setEffort', { modelId: cur.custom.id, group: cur.custom.group, effort: e.target.value }); } });
        es.appendChild(el('option', { value: '', selected: !cur.custom.effort }, '기본값'));
        cur.custom.effortLevels.forEach(function (lv) { es.appendChild(el('option', { value: lv, selected: cur.custom.effort === lv }, lv)); });
        parts.push(field('추론 강도', es, '이 모델을 쓰는 모든 채팅에 적용됩니다.'));
        parts.push(el('div', { class: 'notice small' }, GATEWAY_EFFORT_NOTE));
      } else {
        parts.push(field('추론 강도', button('추론 강도 사용 켜기', function () { post('enableEffort', { modelId: cur.custom.id, group: cur.custom.group, name: cur.name }); }, 'secondary'), '설정 파일을 백업한 뒤 이 모델에 추론 강도(Thinking Effort) 선택을 추가합니다.'));
        parts.push(el('div', { class: 'notice small' }, GATEWAY_EFFORT_NOTE));
      }
    } else {
      parts.push(el('div', { class: 'small muted' }, '추론 강도: Copilot 기본 모델은 채팅창의 모델 선택 메뉴에서 직접 고르세요.'));
    }
    var perm = el('select', { onchange: function (e) { post('setPermission', { mode: e.target.value }); } }, [
      el('option', { value: 'restricted', selected: o.restricted }, '지시·검토만 (권장) — Agent Teams 도구와 읽기·검색만'),
      el('option', { value: 'full', selected: !o.restricted && !o.customTools }, '전체 허용 — 파일 수정·터미널도 직접'),
      o.customTools ? el('option', { value: 'custom', selected: true, disabled: true }, '사용자 지정 도구 목록') : null
    ]);
    parts.push(field('팀장 권한', perm, '지시·검토만이면 파일 수정과 명령 실행은 워커가 합니다. 사람이 없는 동안에도 팀장이 임의 명령을 실행하지 않습니다.'));
    if (o.modelsError) { parts.push(el('div', { class: 'error small' }, '모델 목록 오류: ' + o.modelsError)); }
    parts.push(el('div', { class: 'btns' }, [button('모델 목록 새로고침', function () { post('loadOrchestrator', { force: true }); }, 'secondary')]));
    return section('팀장 (Copilot)', el('div', { class: 'card' }, parts));
  }

  function numberSetting(label, key, value, min, hint) {
    return field(label, el('input', { type: 'number', min: String(min), value: String(value), onchange: function (e) { post('setAutoSetting', { key: key, value: Math.max(min, Number(e.target.value) || 0) }); } }), hint);
  }

  function renderAutoCard() {
    var a = (data.settings && data.settings.autoContinue) || {};
    var st = data.auto || {};
    var o = data.orchestrator || {};
    var parts = [
      el('label', { class: 'inline' }, [checkbox(a.enabled, function (e) { post('setAutoSetting', { key: 'enabled', value: e.target.checked }); }), el('b', null, '자동 이어가기 켜기 (이 폴더)')]),
      el('div', { class: 'small muted mt4' }, '팀장이 쉬고 있을 때 결과 검토 · 다음 단계 · 다음 목표 · 상세 검토(제안)를 위해 팀장(' + (isClaudeLead() ? 'Claude Code' : 'Copilot 채팅') + ')을 자동으로 다시 깨웁니다. 사용 한도가 다 찬 워커는 한도가 풀릴 때까지 기다렸다가 이어서 합니다.')
    ];
    if (st.lastWakeAt) { parts.push(el('div', { class: 'small mt4' }, '마지막으로 깨운 때: ' + fmtTime(st.lastWakeAt) + (st.lastWakeReason ? ' — ' + st.lastWakeReason : '') + ' · 오늘 ' + (st.wakesToday || 0) + '회')); }
    if (a.enabled && st.why) { parts.push(el('div', { class: 'small muted' }, '지금: ' + st.why)); }
    if (st.copilot) { parts.push(el('div', { class: 'small muted' }, '팀장 상태: ' + st.copilot)); }
    if (st.stoppedReason) { parts.push(el('div', { class: 'error small' }, st.stoppedReason)); }
    parts.push(el('div', { class: 'grid2 mt4' }, [
      numberSetting('최소 간격 (초)', 'minIntervalSeconds', a.minIntervalSeconds, 10, '깨우는 사이 최소 시간'),
      numberSetting('쉬는 중 판단 (초)', 'idleSeconds', a.idleSeconds, 15, isClaudeLead() ? 'Copilot 팀장용 (Claude Code는 끝나면 바로 압니다)' : '팀장 활동이 이만큼 없으면 깨움'),
      numberSetting('시간당 최대 횟수', 'maxWakesPerHour', a.maxWakesPerHour, 0, '0 = 무제한')
    ]));
    parts.push(el('label', { class: 'inline small' }, [checkbox(a.newChatPerPhase, function (e) { post('setAutoSetting', { key: 'newChatPerPhase', value: e.target.checked }); }), '단계가 바뀌면 새 대화로 시작 (대화가 너무 길어지는 것을 막음)']));
    parts.push(el('div', { class: 'btns' }, isClaudeLead() ? [button('지금 깨우기', function () { post('wakeNow'); }, 'secondary')] : [
      button('지금 깨우기', function () { post('wakeNow'); }, 'secondary'),
      button('자동 진행용 설정', function () { post('applyAgentSettings'); }, 'secondary', 'Copilot 요청 한도(chat.agent.maxRequests)를 100으로 올려 중간에 멈추지 않게 합니다.'),
      el('span', { class: 'small muted' }, 'Copilot 요청 한도: ' + (o.maxRequests || '기본값'))
    ]));
    return section('자동 이어가기', el('div', { class: 'card' }, parts));
  }

  function renderConnectCard() {
    var autoSend = data.settings ? data.settings.autoSend : true;
    return section('연결', el('div', { class: 'card' }, [
      el('div', { class: 'btns' }, [
        button('MCP 자동 연결', function () { post('setupMcp'); }, 'secondary', '다른 AI 도구(Antigravity 등)에 Agent Teams MCP 서버를 연결합니다. VS Code Copilot에는 자동으로 연결되어 있습니다.'),
        button('오케스트레이터 규칙 생성', function () { post('generateRules'); }, 'secondary', '.github/agents/orchestrator.agent.md 파일을 만들거나 업데이트합니다.'),
        button('워커 설정 파일 열기', function () { post('openConfig'); }, 'secondary')
      ]),
      el('label', { class: 'inline small mt4', title: '켜면 채팅창 워커(Antigravity)에 작업을 Enter까지 자동으로 보냅니다. 끄면 붙여넣기만 준비합니다.' }, [
        checkbox(autoSend, function (e) { post('toggleAutoSend', { value: e.target.checked }); }),
        '채팅창 워커에 자동 전송'
      ])
    ]));
  }

  // ----- team settings: workers ------------------------------------------------------------------
  function workerStatusBadge(w) {
    if (!w.enabled) { return el('span', { class: 'badge off' }, '꺼짐'); }
    if (w.pausedUntil) { return el('span', { class: 'badge warn', title: '사용 한도가 차서 쉬는 중입니다.' }, '한도 휴식 ~' + fmtTime(w.pausedUntil)); }
    if (w.chat) {
      if (!w.chat.installed) { return el('span', { class: 'badge warn', title: 'Antigravity 확장을 찾을 수 없습니다. 작업은 대체 워커로 넘어갑니다.' }, '확장 없음'); }
      return w.chat.autoSendSupported
        ? el('span', { class: 'badge ok', title: '채팅창에 Enter까지 자동 전송합니다.' }, '자동 전송')
        : el('span', { class: 'badge warn', title: '자동 전송 명령을 찾지 못해 붙여넣기 방식으로 동작합니다.' }, '반자동');
    }
    if (w.mode === 'cli') {
      return w.available
        ? el('span', { class: 'badge ok', title: w.resolvedPath || '' }, '실행 가능')
        : el('span', { class: 'badge warn', title: '프로그램을 찾을 수 없습니다. 설치하거나 실행할 프로그램 경로를 고치세요.' }, '프로그램 없음');
    }
    return el('span', { class: 'badge' }, '수동 트리거');
  }

  function isStream(args) {
    var i = args.indexOf('--output-format');
    return i !== -1 && args[i + 1] === 'stream-json';
  }

  function setStream(args, on) {
    var out = args.slice();
    var i = out.indexOf('--output-format');
    if (i === -1) { out.push('--output-format', on ? 'stream-json' : 'json'); }
    else if (i + 1 < out.length) { out[i + 1] = on ? 'stream-json' : 'json'; }
    else { out.push(on ? 'stream-json' : 'json'); }
    var v = out.indexOf('--verbose');
    if (on && v === -1) { out.push('--verbose'); }
    if (!on && v !== -1) { out.splice(v, 1); }
    return out;
  }

  function kindOf(command) {
    var c = String(command || '').toLowerCase();
    if (c.indexOf('claude') !== -1) { return 'claude'; }
    if (c.indexOf('agy') !== -1 || c.indexOf('antigravity') !== -1) { return 'agy'; }
    if (c.indexOf('gemini') !== -1) { return 'gemini'; }
    return 'other';
  }

  function renderWorkerCard(w) {
    var modeLabel = w.mode === 'cli' ? 'CLI 자동 실행' : (w.chat ? '채팅창 (' + w.chat.adapter + ')' : '대기열 (수동)');
    var parts = [
      el('div', { class: 'row space' }, [
        el('span', { class: 'title' }, w.name),
        el('span', { class: 'row' }, [el('span', { class: 'badge' }, modeLabel), workerStatusBadge(w)])
      ]),
      el('div', { class: 'small muted' }, 'ID: ' + w.id)
    ];
    if (w.role) { parts.push(el('div', { class: 'summary small' }, w.role)); }
    if (w.mode === 'cli' && w.cliConfig) {
      parts.push(el('div', { class: 'small muted mt4' }, '명령: ' + w.cliConfig.command + (w.resolvedPath ? '  →  ' + w.resolvedPath : '')));
      var live = kindOf(w.cliConfig.command) === 'claude' ? (isStream(w.cliConfig.args || []) ? ' · 실시간 활동: 켜짐' : ' · 실시간 활동: 꺼짐') : '';
      parts.push(el('div', { class: 'small mt4' }, '모델: ' + (w.model || '자동') + ' · 추론 강도: ' + (w.effort || ((w.effortLevels || []).length ? '자동' : '지원 안 함')) + live));
    } else if (w.chat) {
      parts.push(el('div', { class: 'small muted mt4' }, w.model ? '원하는 모델: ' + w.model + ' (다른 모델로 작업하면 알려 줌 · 바꾸기는 채팅창에서)' : '모델: 채팅창에서 직접 고르세요. ([편집]에서 원하는 모델을 적어 두면 다를 때 알려 줍니다.)'));
    }
    if (w.usage) {
      if (w.usage.buckets && w.usage.buckets.length) {
        var winLabel = function (x) { return x === '5h' ? '5시간' : x === 'weekly' ? '주간' : x; };
        parts.push(el('div', { class: 'small' }, '남은 한도: ' + w.usage.buckets.map(function (b) {
          return winLabel(b.window) + ' ' + b.remaining + '%' + (b.resetAt ? '(' + fmtTime(b.resetAt) + ' 초기화)' : '');
        }).join(' · ') + (w.usage.checkedAt ? ' — ' + fmtTime(w.usage.checkedAt) + ' 확인' : '')));
      } else {
        parts.push(el('div', { class: 'small' }, '사용량 ' + w.usage.percent + '%' + (w.usage.resetsAt ? ' · ' + fmtTime(w.usage.resetsAt) + ' 초기화' : '')));
      }
    }
    if (w.capacity === 'low_quota') { parts.push(el('div', { class: 'small' }, [el('span', { class: 'badge warn' }, '한도 부족'), ' 팀장이 큰 일은 다른 워커에게 맡깁니다.'])); }
    var guarded = w.mode === 'cli' && w.cliConfig && kindOf(w.cliConfig.command) === 'claude' && (w.allowedPaths || []).length && w.enforceAllowedPaths !== false;
    parts.push(el('div', { class: 'small mt4' }, '수정 허용 경로: ' + ((w.allowedPaths || []).join(', ') || '제한 없음') + (guarded ? ' (범위 밖 수정은 실제로 차단)' : '')));
    if ((w.fallbackWorkers || []).length) { parts.push(el('div', { class: 'small' }, '실패 시 대신 맡길 워커: ' + w.fallbackWorkers.join(' → '))); }
    var btns = el('div', { class: 'btns' }, [
      el('label', { class: 'inline small' }, [checkbox(w.enabled, function (e) { post('toggleWorker', { workerId: w.id, enabled: e.target.checked }); }), '사용']),
      button('편집', function () { openEditor(w); }, 'secondary'),
      button('삭제', function () { post('deleteWorker', { workerId: w.id }); }, 'link')
    ]);
    if (w.mode === 'queue' && !w.chat) { btns.appendChild(button('트리거 복사', function () { post('copyTrigger', { workerId: w.id }); }, 'link')); }
    parts.push(btns);
    return el('div', { class: 'card' + (w.enabled ? '' : ' disabled'), id: 'worker-' + w.id }, parts);
  }

  function openEditor(w) {
    var src = w || { id: '', name: '', enabled: true, mode: 'cli', role: '', allowedPaths: [], fallbackWorkers: [], cliConfig: { command: '', args: ['-p', '{{prompt}}'] } };
    var cli = src.cliConfig || {};
    var queue = src.queueConfig || {};
    editing = {
      originalId: w ? w.id : '',
      id: src.id, name: src.name, enabled: src.enabled !== false, mode: src.mode, role: src.role || '',
      command: cli.command || '', args: (cli.args || []).join('\n'),
      timeoutSec: cli.timeoutMs ? String(Math.round(cli.timeoutMs / 1000)) : '',
      chatAdapter: queue.chatAdapter || 'none',
      chatTimeoutMin: queue.timeoutMs ? String(Math.round(queue.timeoutMs / 60000)) : '',
      notify: queue.notifyOnDispatch !== false,
      allowedPaths: (src.allowedPaths || []).join('\n'),
      fallbackWorkers: (src.fallbackWorkers || []).join(', '),
      maxAttempts: src.maxAttempts ? String(src.maxAttempts) : '',
      model: src.model || '',
      effort: src.effort || '',
      enforcePaths: src.enforceAllowedPaths !== false
    };
    formError = '';
    tab = 'settings';
    render();
  }

  function saveEditor() {
    var e = editing;
    var worker = {
      id: e.id.trim(), name: e.name.trim(), enabled: !!e.enabled, mode: e.mode, role: e.role.trim(),
      allowedPaths: lines(e.allowedPaths),
      fallbackWorkers: commaList(e.fallbackWorkers),
      maxAttempts: e.maxAttempts ? Number(e.maxAttempts) : null,
      model: (e.mode === 'cli' || e.chatAdapter === 'antigravity') && e.model.trim() ? e.model.trim() : null,
      effort: e.mode === 'cli' && e.effort ? e.effort : null,
      enforceAllowedPaths: e.mode === 'cli' && kindOf(e.command) === 'claude' && !e.enforcePaths ? false : null
    };
    if (!worker.id) { formError = '워커 ID를 입력하세요.'; render(); return; }
    if (!worker.name) { worker.name = worker.id; }
    if (e.mode === 'cli') {
      if (!e.command.trim()) { formError = 'CLI 워커는 실행할 프로그램을 입력해야 합니다.'; render(); return; }
      worker.cliConfig = { command: e.command.trim(), args: lines(e.args) };
      if (e.timeoutSec) { worker.cliConfig.timeoutMs = Math.max(10, Number(e.timeoutSec)) * 1000; }
    } else {
      worker.queueConfig = { chatAdapter: e.chatAdapter, notifyOnDispatch: !!e.notify };
      if (e.chatTimeoutMin) { worker.queueConfig.timeoutMs = Math.max(1, Number(e.chatTimeoutMin)) * 60000; }
    }
    formError = '';
    post('saveWorker', { originalId: e.originalId, worker: worker });
  }

  function agyStatusText() {
    if (!agyInfo) { return null; }
    var n = (agyModels || []).length;
    if (agyInfo.source === 'live') { return el('span', { class: 'small muted' }, n + '개 불러옴 (저장해 둠)'); }
    var why = agyInfo.error ? ' — 새 목록을 받지 못함: ' + agyInfo.error : '';
    if (agyInfo.source === 'cache') { return el('span', { class: 'small muted' }, '저장된 목록 ' + n + '개 (' + fmtTime(agyInfo.savedAt) + ' 기준)' + why); }
    if (agyInfo.source === 'history') { return el('span', { class: 'small muted' }, '최근 Antigravity 대화에서 쓴 모델 ' + n + '개' + why); }
    return agyInfo.error ? el('span', { class: 'error small' }, agyInfo.error + ' · 모델 이름을 직접 입력해도 됩니다.') : null;
  }

  function modelSuggestions(kind) {
    if (kind === 'claude') { return ['opus', 'sonnet', 'haiku']; }
    if (kind === 'agy') { return agyModels || []; }
    if (kind === 'gemini') { return ['gemini-2.5-pro', 'gemini-2.5-flash']; }
    return [];
  }

  function renderEditor() {
    var e = editing;
    var isCli = e.mode === 'cli';
    var modeSel = el('select', { onchange: function (ev) { e.mode = ev.target.value; render(); } }, [
      el('option', { value: 'cli', selected: isCli }, 'CLI 자동 실행 (백그라운드)'),
      el('option', { value: 'queue', selected: !isCli }, '대기열 / 채팅창')
    ]);
    var parts = [
      el('div', { class: 'title' }, e.originalId ? '워커 편집: ' + e.originalId : '새 워커 추가'),
      formError ? el('div', { class: 'notice err' }, formError) : null,
      field('워커 ID', bind('id', { placeholder: '예: claude-code' }), '영문/숫자로 시작, 영문·숫자·점·밑줄·하이픈만 사용'),
      field('이름', bind('name', { placeholder: '예: Claude Code (백엔드)' })),
      el('div', { class: 'field inline' }, [checkbox(e.enabled, function (ev) { e.enabled = ev.target.checked; }), el('span', null, '사용')]),
      field('실행 방식', modeSel),
      field('역할', bind('role', { rows: 3 }, 'textarea'), '오케스트레이터가 작업을 배정할 때 참고합니다.')
    ];
    if (isCli) {
      var kind = kindOf(e.command);
      var suggestions = modelSuggestions(kind);
      var modelInput = bind('model', { placeholder: '비우면 자동 (팀장이 작업마다 고름)' + (kind === 'claude' ? ' · 예: sonnet' : ''), list: 'model-suggest' });
      var labels = (kind === 'agy' && agyInfo && agyInfo.labels) || {};
      var modelField = [modelInput, el('datalist', { id: 'model-suggest' }, suggestions.map(function (m) { return el('option', { value: m, label: labels[m] || '' }); }))];
      if (kind === 'agy') {
        if (agyModels === null && !agyCacheAsked) { agyCacheAsked = true; post('loadAgyModels', { cachedOnly: true }); }
        modelField.push(el('div', { class: 'btns' }, [
          button(agyLoading ? '불러오는 중…' : '목록 불러오기', function () { agyLoading = true; render(); post('loadAgyModels'); }, 'secondary', '"agy models" 명령으로 최신 모델 목록을 가져옵니다. 회사 방화벽 때문에 실패하면 자동으로 몇 번 다시 시도합니다.'),
          agyStatusText()
        ]));
      }
      var effortSel = el('select', { onchange: function (ev) { e.effort = ev.target.value; } }, ['', 'none', 'low', 'medium', 'high', 'xhigh', 'max'].map(function (v) {
        return el('option', { value: v, selected: e.effort === v }, v ? (EFFORT_LABEL[v] || v) : AUTO_PICK);
      }));
      var argList = lines(e.args);
      parts.push(
        field('실행할 프로그램', bind('command', { placeholder: '예: claude' }), 'PATH에 없으면 전체 경로를 적으세요. claude와 agy는 자동으로 찾습니다.'),
        field('모델', modelField, (kind === 'claude' ? 'opus(고급) · sonnet(균형) · haiku(빠름) 또는 전체 모델 이름. ' : (kind === 'gemini' ? 'Gemini CLI의 -m 값. ' : '')) + '비워 두면 팀장이 작업마다 목록에서 고릅니다.'),
        field('추론 강도', effortSel, kind === 'gemini' ? 'Gemini CLI는 추론 강도를 지원하지 않습니다.' : '직접 고르면 모든 작업에 그 값을 씁니다. 자동이면 팀장이 작업 난이도에 맞춰 고릅니다. ([홈 → 팀 사무실] 카드의 [모델·추론]에서도 바꿀 수 있습니다)')
      );
      if (kind === 'claude') {
        parts.push(el('div', { class: 'field inline' }, [
          checkbox(isStream(argList), function (ev) { e.args = setStream(lines(e.args), ev.target.checked).join('\n'); render(); }),
          el('span', null, '실시간 활동 보기 (stream-json) — 작업 중 "파일 수정 중…" 같은 활동과 사용량을 보여 줍니다')
        ]));
        parts.push(el('div', { class: 'field inline' }, [
          checkbox(e.enforcePaths, function (ev) { e.enforcePaths = ev.target.checked; }),
          el('span', null, '수정 허용 경로 밖 파일 수정을 실제로 막기 (Claude Code 권한 기능 사용, 권장)')
        ]));
      }
      parts.push(
        field('인자 (한 줄에 하나)', bind('args', { rows: 6, class: 'mono' }, 'textarea'), '{{prompt}} 자리에 작업 지시가 들어갑니다. {{prompt_file}}, {{schema_file}}, {{task_id}}, {{workspace}}도 쓸 수 있습니다.'),
        field('제한 시간 (초)', bind('timeoutSec', { type: 'number', min: '10', placeholder: '600' }))
      );
    } else {
      var chatSel = el('select', { onchange: function (ev) { e.chatAdapter = ev.target.value; render(); } }, [
        el('option', { value: 'antigravity', selected: e.chatAdapter === 'antigravity' }, 'Antigravity 채팅창에 자동 전송'),
        el('option', { value: 'none', selected: e.chatAdapter !== 'antigravity' }, '연결 안 함 (트리거 문구를 직접 붙여넣기)')
      ]);
      parts.push(field('채팅창 연결', chatSel));
      if (e.chatAdapter === 'antigravity') {
        if (agyModels === null && !agyCacheAsked) { agyCacheAsked = true; post('loadAgyModels', { cachedOnly: true }); }
        var agyLabels = (agyInfo && agyInfo.labels) || {};
        parts.push(field('원하는 모델 (확인용)', [
          bind('model', { placeholder: '예: gemini-4-neon-xhigh (비우면 확인 안 함)', list: 'chat-model-suggest' }),
          el('datalist', { id: 'chat-model-suggest' }, (agyModels || []).map(function (m) { return el('option', { value: m, label: agyLabels[m] || '' }); })),
          el('div', { class: 'btns' }, [
            button(agyLoading ? '불러오는 중…' : '목록 불러오기', function () { agyLoading = true; render(); post('loadAgyModels'); }, 'secondary', '"agy models" 명령으로 최신 모델 목록을 가져옵니다.'),
            agyStatusText()
          ])
        ], '확장이 채팅창의 모델을 바꿀 수는 없습니다. 적어 두면 Antigravity가 다른 모델로 작업할 때 알려 주고, [모델 고르기]로 채팅창의 모델 선택 창을 열어 줍니다.'));
      }
      parts.push(
        field('채팅 결과 제한 시간 (분)', bind('chatTimeoutMin', { type: 'number', min: '1', placeholder: '30' }), '이 시간 안에 결과가 없으면 대신 맡길 워커에게 넘깁니다.'),
        el('div', { class: 'field inline' }, [checkbox(e.notify, function (ev) { e.notify = ev.target.checked; }), el('span', null, '작업이 배정되면 알림 표시')])
      );
    }
    var ids = (data.workers || []).map(function (w) { return w.id; }).filter(function (id) { return id !== e.originalId; });
    parts.push(
      field('수정 허용 경로 (한 줄에 하나)', bind('allowedPaths', { rows: 3, class: 'mono', placeholder: 'src/ui/**' }, 'textarea'), '비워 두면 제한 없음. ** 는 하위 폴더 전체를 뜻합니다.'),
      field('실패 시 대신 맡길 워커 (쉼표로 구분, 순서대로)', bind('fallbackWorkers', { placeholder: ids.slice(0, 2).join(', ') }), ids.length ? '사용 가능한 ID: ' + ids.join(', ') : ''),
      field('최대 시도 횟수 (1~5)', bind('maxAttempts', { type: 'number', min: '1', max: '5', placeholder: '3' }), '사용 한도 때문에 기다린 시도는 세지 않습니다.'),
      el('div', { class: 'btns' }, [
        button('저장', saveEditor),
        button('취소', function () { editing = null; formError = ''; render(); }, 'secondary')
      ])
    );
    return el('div', { class: 'card' }, parts);
  }

  // ----- team settings: rules, hooks, checkpoints -------------------------------------------------
  function renderRules() {
    var rules = data.rules || [];
    var issues = data.issues || [];
    var parts = [];
    if (issues.length) {
      parts.push(notice('반복되는 문제:\n' + issues.map(function (i) { return '· ' + workerName(i.workerId) + ': ' + i.label + ' ' + i.count + '회 (' + i.taskIds.join(', ') + ')'; }).join('\n') + '\n팀장이 결과를 받을 때 규칙을 추가하라고 알려 줍니다. 직접 추가해도 됩니다.'));
    }
    rules.forEach(function (r) {
      var editingText = Object.prototype.hasOwnProperty.call(ruleEdit, r.id);
      var holder = { text: editingText ? ruleEdit[r.id] : r.rule };
      parts.push(el('div', { class: 'card' }, [
        el('div', { class: 'row space small' }, [el('b', null, workerName(r.workerId)), el('span', { class: 'muted' }, (r.source === 'copilot' ? 'Copilot이 추가' : '직접 추가') + ' · ' + fmtTime(r.updatedAt || r.createdAt))]),
        editingText
          ? el('textarea', { rows: 2, value: holder.text, oninput: function (e) { ruleEdit[r.id] = e.target.value; } })
          : el('div', { class: 'summary' }, r.rule),
        r.reason ? el('div', { class: 'small muted mt4' }, '이유: ' + r.reason) : null,
        el('div', { class: 'btns' }, editingText
          ? [button('저장', function () { post('updateRule', { ruleId: r.id, rule: ruleEdit[r.id] }); delete ruleEdit[r.id]; }), button('취소', function () { delete ruleEdit[r.id]; render(); }, 'secondary')]
          : [button('수정', function () { ruleEdit[r.id] = r.rule; render(); }, 'secondary'), button('삭제', function () { post('removeRule', { ruleId: r.id }); }, 'link')])
      ]));
    });
    var who = el('select', { onchange: function (e) { ruleForm.workerId = e.target.value; } }, [el('option', { value: '*', selected: ruleForm.workerId === '*' }, '모든 워커')].concat((data.workers || []).map(function (w) {
      return el('option', { value: w.id, selected: ruleForm.workerId === w.id }, w.name);
    })));
    parts.push(el('div', { class: 'card' }, [
      field('대상', who),
      field('규칙', bindTo(ruleForm, 'rule', { placeholder: '예: 수정 후 반드시 npm test를 실행하고 결과를 notes에 적는다' })),
      el('div', { class: 'btns' }, [button('규칙 추가', function () { post('addRule', { workerId: ruleForm.workerId, rule: ruleForm.rule }); ruleForm.rule = ''; })])
    ]));
    parts.push(el('div', { class: 'small muted' }, '규칙은 그 워커의 모든 작업 지시서에 들어가고, AGENTS.md(와 이미 있는 CLAUDE.md · GEMINI.md · .github/copilot-instructions.md · .cursorrules)의 Agent Teams 영역에 똑같이 기록됩니다. 영역 밖 내용은 건드리지 않습니다.'));
    return section('워커 규칙 (' + rules.length + ')', parts);
  }

  function openHookEditor(h) {
    hookEditing = h
      ? { originalId: h.id, id: h.id, name: h.name, command: h.command, args: (h.args || []).join('\n'), workers: (h.workers || []).join(', '), paths: (h.paths || []).join('\n'), timeoutMin: h.timeoutMs ? String(Math.round(h.timeoutMs / 60000)) : '', enabled: h.enabled !== false }
      : { originalId: '', id: '', name: '', command: '', args: '', workers: '', paths: '', timeoutMin: '', enabled: true };
    hookError = '';
    render();
  }

  function saveHook() {
    var h = hookEditing;
    var id = h.id.trim() || h.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || ('hook-' + Date.now());
    if (!/^[a-z0-9]/i.test(id)) { id = 'hook-' + id; }
    var hook = { id: id, name: h.name.trim() || id, enabled: !!h.enabled, event: 'afterTask', command: h.command.trim(), args: lines(h.args), workers: commaList(h.workers), paths: lines(h.paths) };
    if (h.timeoutMin) { hook.timeoutMs = Math.max(1, Number(h.timeoutMin)) * 60000; }
    if (!hook.command) { hookError = '실행할 프로그램을 입력하세요.'; render(); return; }
    post('saveHook', { originalId: h.originalId, hook: hook });
  }

  function renderHookEditor() {
    var h = hookEditing;
    return el('div', { class: 'card' }, [
      el('div', { class: 'title' }, h.originalId ? '검증 훅 편집: ' + h.originalId : '검증 훅 추가'),
      hookError ? el('div', { class: 'notice err' }, hookError) : null,
      field('이름', bindTo(h, 'name', { placeholder: '예: 단위 테스트' })),
      field('실행할 프로그램', bindTo(h, 'command', { placeholder: '예: npm' })),
      field('인자 (한 줄에 하나)', bindTo(h, 'args', { rows: 3, class: 'mono', placeholder: 'test' }, 'textarea'), '{{task_id}}, {{workspace}}, {{worker_id}}를 쓸 수 있습니다. 바뀐 파일 목록은 환경 변수 AGENT_TEAM_CHANGED_FILES로 전달됩니다.'),
      field('대상 워커 (쉼표로 구분, 비우면 전체)', bindTo(h, 'workers')),
      field('바뀐 파일 조건 (한 줄에 하나, 비우면 항상)', bindTo(h, 'paths', { rows: 2, class: 'mono', placeholder: 'src/**' }, 'textarea')),
      field('제한 시간 (분)', bindTo(h, 'timeoutMin', { type: 'number', min: '1', placeholder: '5' })),
      el('div', { class: 'btns' }, [button('저장', saveHook), button('취소', function () { hookEditing = null; hookError = ''; render(); }, 'secondary')])
    ]);
  }

  function renderHooks() {
    var hooks = data.hooks || [];
    var parts = hooks.map(function (h) {
      return el('div', { class: 'card' + (h.enabled ? '' : ' disabled') }, [
        el('div', { class: 'row space' }, [el('span', { class: 'title' }, h.name), el('span', { class: 'badge' + (h.enabled ? ' ok' : ' off') }, h.enabled ? '켜짐' : '꺼짐')]),
        el('div', { class: 'mono mt4' }, h.commandLine),
        el('div', { class: 'small muted mt4' }, (h.workers && h.workers.length ? '워커: ' + h.workers.join(', ') : '모든 워커') + ' · ' + (h.paths && h.paths.length ? '파일: ' + h.paths.join(', ') : '항상 실행')),
        el('div', { class: 'btns' }, [
          el('label', { class: 'inline small' }, [checkbox(h.enabled, function (e) { post('toggleHook', { hookId: h.id, enabled: e.target.checked }); }), '사용']),
          button('편집', function () { openHookEditor(h); }, 'secondary'),
          button('삭제', function () { post('deleteHook', { hookId: h.id }); }, 'link')
        ])
      ]);
    });
    if (!hooks.length) { parts.push(el('p', { class: 'small muted' }, '아직 검증 훅이 없습니다. 팀장이 검토 중 제안하면 [홈]에서 승인할 수 있습니다.')); }
    parts.push(el('div', { class: 'small muted' }, '워커 작업이 끝날 때마다 실행되는 검사입니다(예: npm test). 실패하면 팀장이 같은 워커에게 수정을 지시하고, 단계는 통과할 때까지 넘어가지 않습니다.'));
    return section('검증 훅 (' + hooks.length + ')', parts, button('+ 검증 훅 추가', function () { openHookEditor(null); }, 'link'));
  }

  function renderCheckpoints() {
    var c = data.checkpoints;
    if (!c) {
      if (!checkpointsRequested) { checkpointsRequested = true; post('loadCheckpoints'); }
      return section('저장점 (되돌리기)', el('p', { class: 'small muted' }, '불러오는 중…'));
    }
    var parts = [];
    if (c.error) { parts.push(el('div', { class: 'error small' }, c.error)); }
    if (!c.git) {
      parts.push(el('p', { class: 'small muted' }, 'git이 설치되어 있지 않아 저장점을 쓸 수 없습니다.'));
    } else if (!c.repo) {
      parts.push(notice('이 폴더는 git 저장소가 아닙니다. git을 시작하면 목표·단계를 시작할 때마다 되돌릴 수 있는 저장점이 만들어집니다(커밋은 하지 않음).', [button('git 시작하기', function () { post('gitInit'); })]));
    } else {
      if (!c.list.length) { parts.push(el('p', { class: 'small muted' }, '아직 저장점이 없습니다. 목표나 단계를 시작하면 자동으로 만들어집니다.')); }
      c.list.slice(0, 15).forEach(function (cp) {
        parts.push(el('div', { class: 'card row space' }, [
          el('span', { class: 'small' }, [el('b', null, fmtTime(cp.createdAt)), ' ' + cp.label]),
          button('되돌리기', function () { post('restoreCheckpoint', { ref: cp.ref, label: cp.label }); }, 'link', '바뀔 파일 목록을 먼저 보여 주고 확인을 받습니다.')
        ]));
      });
      parts.push(el('div', { class: 'btns' }, [button('지금 저장점 만들기', function () { post('createCheckpoint'); }, 'secondary'), button('새로고침', function () { post('loadCheckpoints'); }, 'link')]));
    }
    parts.push(el('div', { class: 'small muted' }, '저장점은 브랜치와 커밋 기록을 건드리지 않고, 최근 30개만 보관합니다. 되돌릴 때 이후에 생긴 파일은 지우지 않고 .agent-team/trash로 옮깁니다.'));
    return section('저장점 (되돌리기)', parts);
  }

  function renderSettings() {
    if (editing) { return [el('div', { class: 'section' }, renderEditor())]; }
    if (hookEditing) { return [el('div', { class: 'section' }, renderHookEditor())]; }
    var ws = data.workers || [];
    return [
      data.hasConfig ? renderProjectCard() : null,
      renderLeadCard(),
      renderAutoCard(),
      section('팀원 (' + ws.length + ')', [
        ws.map(renderWorkerCard),
        el('p', { class: 'muted small' }, 'CLI 워커는 백그라운드에서 동시에 여러 작업을 처리합니다. 채팅창 워커는 Antigravity 채팅창에 작업을 자동으로 보내고 한 번에 하나씩 처리합니다. 실패하면 "대신 맡길 워커"에게 자동으로 넘어갑니다. 작업마다 쓸 모델은 [홈 → 팀 사무실] 카드의 [모델·추론]에서도 바꿀 수 있습니다.')
      ], button('+ 워커 추가', function () { openEditor(null); }, 'link')),
      foldSection('고급 — 워커 규칙 · 검증 훅 · 저장점 · 요청서 · 연결', [
        renderRules(),
        renderHooks(),
        renderKeptHooks(),
        renderCheckpoints(),
        renderChangeRequests(),
        renderLocks(),
        renderConnectCard(),
        section('초기화', el('div', { class: 'row small' }, [
          el('span', { class: 'muted' }, '작업 목록을 비우고 멈춤·파일 잠금을 풉니다.'),
          button('초기화', function () { post('resetWork'); }, 'link', '누르면 무엇을 지울지 먼저 물어봅니다.')
        ]))
      ], false, 'advanced')
    ];
  }

  // ----- root --------------------------------------------------------------------------------
  function render() {
    pendingRender = false;
    if (document.activeElement && document.activeElement.id === 'goal-title') { focusGoal = true; }
    var root = el('div');
    if (!data) { root.appendChild(el('p', { class: 'muted' }, '불러오는 중…')); swap(root); return; }
    root.appendChild(renderHeader());
    if (!data.workspace) {
      root.appendChild(el('div', { class: 'notice' }, '폴더가 열려 있지 않습니다. [파일] → [폴더 열기]로 작업할 프로젝트 폴더를 먼저 여세요.'));
      swap(root);
      return;
    }
    if (data.configError) {
      root.appendChild(el('div', { class: 'notice err' }, [data.configError, el('div', { class: 'btns' }, [button('설정 파일 열기', function () { post('openConfig'); })])]));
    } else if (!data.hasConfig) {
      // First run: only the setup screen (the tabs would show settings of a team that does not exist yet).
      root.appendChild(renderSetup());
      swap(root);
      return;
    }
    setupForm = null;
    appendChildren(root, tab === 'settings' ? renderSettings() : renderHome());
    swap(root);
    updateOffice();
    if (focusGoal && tab === 'home') {
      focusGoal = false;
      var g = document.getElementById('goal-title');
      if (g) { try { g.focus({ preventScroll: true }); } catch (e) { g.focus(); } }
    }
    if (focusPurpose && tab === 'settings') {
      focusPurpose = false;
      var p = document.getElementById('purpose-text');
      if (p) {
        try { p.focus({ preventScroll: true }); } catch (e2) { p.focus(); }
        if (p.scrollIntoView) { p.scrollIntoView({ block: 'center' }); }
      }
    }
  }

  // The card at the top of the screen, so a redraw can put it back at the same spot even when
  // something above it grew or shrank (new activity lines, a card that appeared).
  function captureAnchor() {
    if (!window.scrollY || !app.querySelectorAll || !app.getBoundingClientRect) { return null; }
    var head = app.querySelector ? app.querySelector('.top') : null;
    var minTop = head ? head.getBoundingClientRect().bottom : 0;
    var nodes = app.querySelectorAll('[id]');
    for (var i = 0; i < nodes.length; i++) {
      var r = nodes[i].getBoundingClientRect();
      if (r.height > 0 && r.bottom > minTop) { return { id: nodes[i].id, top: r.top }; }
    }
    return null;
  }

  // ▶ sections (<details>) the user opened or closed: the page is rebuilt on every update, so their
  // state is kept here by key (the card around it + the summary text without numbers) and put back.
  var detailsOpen = {};
  function detailsKey(d) {
    var host = d.parentNode;
    while (host && host !== app && !host.id) { host = host.parentNode; }
    var prefix = (host && host !== app ? host.id : '') + '|';
    // A fixed key when the summary text changes with the state (counts, current model).
    var fixed = d.getAttribute && d.getAttribute('data-key');
    if (fixed) { return prefix + '@' + fixed; }
    var summary = null;
    for (var i = 0; i < d.children.length; i++) { if (d.children[i].tagName === 'SUMMARY') { summary = d.children[i]; break; } }
    return prefix + (summary ? summary.textContent.replace(/\d+/g, '#').trim() : '');
  }
  function eachDetails(fn) {
    if (!app.querySelectorAll) { return; }
    var list = app.querySelectorAll('details');
    for (var i = 0; i < list.length; i++) { fn(list[i]); }
  }
  function rememberDetails() {
    eachDetails(function (d) {
      var key = detailsKey(d);
      if (!!d.open !== !!d.defaultOpen) { detailsOpen[key] = !!d.open; } else { delete detailsOpen[key]; }
    });
  }
  function restoreDetails() {
    eachDetails(function (d) {
      var key = detailsKey(d);
      if (Object.prototype.hasOwnProperty.call(detailsOpen, key)) { d.open = detailsOpen[key]; }
    });
  }

  function swap(root) {
    var y = window.scrollY;
    rememberDetails();
    var anchor = captureAnchor();
    app.replaceChildren(root);
    restoreDetails();
    var n = anchor && document.getElementById(anchor.id);
    if (n && n.getBoundingClientRect) {
      var d = n.getBoundingClientRect().top - anchor.top;
      if (Math.abs(d) >= 1) { window.scrollBy(0, d); }
      return;
    }
    // Only touch the scroll position when the browser lost it: a forced jump cuts a smooth wheel scroll short.
    if (window.scrollY !== y) { window.scrollTo(0, y); }
  }

  // Do not redraw while the user is scrolling; redraw once the wheel stops.
  var scrollingUntil = 0;
  var scrollTimer = null;
  function noteScroll() {
    scrollingUntil = Date.now() + 400;
    if (scrollTimer) { clearTimeout(scrollTimer); }
    scrollTimer = setTimeout(function () {
      scrollTimer = null;
      if (pendingRender && !shouldHold()) { render(); }
    }, 450);
  }
  ['wheel', 'scroll', 'touchmove'].forEach(function (type) { window.addEventListener(type, noteScroll, { passive: true }); });

  function isTyping() {
    var a = document.activeElement;
    if (!a || !app.contains(a)) { return false; }
    if (a.id === 'goal-title' && !a.value) { return false; }
    if (a.tagName === 'SELECT') { return true; }
    return (a.tagName === 'INPUT' && a.type !== 'checkbox' && a.type !== 'radio') || a.tagName === 'TEXTAREA';
  }

  function shouldHold() {
    return isTyping() || Date.now() < scrollingUntil || (tab === 'settings' && (!!editing || !!hookEditing));
  }

  // Once a value is picked, let go of the drop-down so the held-back redraws can run.
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.tagName === 'SELECT') { setTimeout(function () { if (document.activeElement === t && t.blur) { t.blur(); } }, 0); }
  }, true);

  document.addEventListener('focusout', function (e) {
    // When focus moves to a button (e.g. [추가]), wait so the click lands before the page is redrawn.
    var next = e.relatedTarget;
    var delay = next && next.tagName === 'BUTTON' && app.contains(next) ? 300 : 0;
    setTimeout(function () { if (pendingRender && !shouldHold()) { render(); } }, delay);
  });

  setInterval(function () {
    if (tab !== 'home') { return; }
    var nodes = document.querySelectorAll('[data-started]');
    for (var i = 0; i < nodes.length; i++) {
      var started = Date.parse(nodes[i].getAttribute('data-started'));
      if (!isNaN(started)) { nodes[i].textContent = '경과 ' + fmtDuration(Date.now() - started); }
    }
  }, 5000);

  window.addEventListener('message', function (event) {
    var m = event.data || {};
    if (m.type === 'state') {
      data = m;
      if (!officeWrap && tab === 'home') { render(); return; }
      updateOffice();
      if (shouldHold()) { pendingRender = true; return; }
      render();
    } else if (m.type === 'saveResult') {
      if (m.ok) { editing = null; formError = ''; post('refresh'); }
      else { formError = m.error || '저장하지 못했습니다.'; }
      saveSoon();
      render();
    } else if (m.type === 'hookResult') {
      if (m.ok) { hookEditing = null; hookError = ''; }
      else { hookError = m.error || '저장하지 못했습니다.'; }
      saveSoon();
      render();
    } else if (m.type === 'agyModels') {
      agyModels = m.models || [];
      agyError = m.error || '';
      agyInfo = { source: m.source, savedAt: m.savedAt, error: m.error || '', labels: m.labels || {} };
      agyLoading = false;
      render();
    }
  });

  post('ready');
})();
`;
