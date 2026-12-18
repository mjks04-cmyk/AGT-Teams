// "팀 사무실" — pixel-art scene drawn on a <canvas> with switchable themes, authentic pixel characters,
// character-specific 25fps physics/particles/idle fidgets, and proportional sidebar scaling.
// Plain JS embedded in the dashboard webview: no template literals or "${" inside the String.raw block.

import { OFFICE_CHARACTER_DOT_CSS } from './officeCatalog';

export const PIXEL_OFFICE_CSS =
  String.raw`
.office { margin-top: 8px; border: 1px solid var(--vscode-panel-border); border-radius: 4px; overflow: hidden; background: var(--vscode-editorWidget-background); }
.office canvas { display: block; width: 100%; max-width: 100%; height: auto; image-rendering: pixelated; image-rendering: crisp-edges; }
.office-head { display: flex; align-items: center; gap: 6px; padding: 4px 6px; font-size: 11px; border-bottom: 1px solid var(--vscode-panel-border); flex-wrap: wrap; }
.office-head .goal { flex: 1 1 120px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.office-head select.theme-pick { width: auto; max-width: 150px; font-size: 11px; padding: 1px 4px; }
.agent-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 6px; margin-top: 6px; }
.agent-card { border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 6px; font-size: 11px; background: var(--vscode-editorWidget-background); }
.agent-card.selected { outline: 2px solid var(--vscode-focusBorder); }
.agent-card.failed { border-color: var(--vscode-errorForeground); }
.agent-card .dot { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 4px; vertical-align: middle; }
.agent-card progress { width: 100%; height: 6px; margin-top: 4px; }
.agent-card .act { margin-top: 3px; word-break: break-word; }
.agent-card .char-pick { margin-top: 5px; display: grid; grid-template-columns: auto 1fr; gap: 3px 6px; align-items: center; font-size: 11px; }
.agent-card .char-pick select { font-size: 11px; padding: 1px 4px; }
.dot.c-orchestrator { background: #2fa36b; } .dot.c-claude { background: #e07b39; } .dot.c-antigravity { background: #3b82f6; } .dot.c-gemini { background: #9b5de5; } .dot.c-other { background: #8a8f98; }
` +
  OFFICE_CHARACTER_DOT_CSS +
  '\n';

export const PIXEL_OFFICE_SCRIPT = String.raw`
(function () {
  'use strict';

  var SPRITE_SIZE = 32;
  var DRAW_SIZE = 26;
  var BACKING_SCALE = 4;
  var BASE_W = 168;
  var LOUNGE_W = 48;
  var MAX_PARTICLES = 36;
  var BODY = [
    '................',
    '.....KKKKKK.....',
    '....KHHHHHHK....',
    '...KHHHHHHHHK...',
    '...KHHSSSSHHK...',
    '...KSSSSSSSSK...',
    '...KSESSSSESK...',
    '...KSBSSSSBSK...',
    '....KSSSSSSK....',
    '.....KKKKKK.....',
    '....KCCCCCCK....',
    '...KSCCCCCCSK...',
    '...KSCCCCCCSK...',
    '....KDDDDDDK....'
  ];
  var LEGS = {
    stand: ['....KPPKKPPK....', '....KKK..KKK....'],
    walk: ['...KPPK..KPPK...', '...KKK....KKK...']
  };
  var CLOSED = { 6: '...KSSSSSSSSK...', 7: '...KSEESSEESK...' };
  var HEADSET = [[4, 2], [5, 2], [6, 2], [4, 13], [5, 13], [6, 13], [7, 13], [8, 13]];
  var HAIR = { orchestrator: '#3a2a20', claude: '#7a4528', antigravity: '#1f2a44', gemini: '#4a2b5e', other: '#3d3d3d' };

  function shade(hex, f) {
    var n = parseInt(hex.slice(1), 16);
    var r = Math.max(0, Math.min(255, Math.round(((n >> 16) & 255) * f)));
    var g = Math.max(0, Math.min(255, Math.round(((n >> 8) & 255) * f)));
    var b = Math.max(0, Math.min(255, Math.round((n & 255) * f)));
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  function phaseOf(id) {
    var h = 7;
    var s = String(id || '');
    for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) >>> 0; }
    return (h % 628) / 100;
  }

  function customChar(id) {
    var map = window.AgentOfficeCharacters;
    if (!map || !id || id === 'default') { return null; }
    return Object.prototype.hasOwnProperty.call(map, id) ? map[id] : null;
  }

  function motionOf(charId) {
    var custom = customChar(charId);
    if (custom && custom.motion) { return custom.motion; }
    return { move: 'waddle', fx: 'sparkle', fxColors: ['#ffd94a', '#8fe3ff'] };
  }

  var spriteCache = {};
  var imgCache = {};
  function customImage(cacheKey, src, onReady) {
    var entry = imgCache[cacheKey];
    if (!entry) {
      if (typeof Image !== 'function') { return null; }
      var img = new Image();
      entry = { img: img, ready: false, waiting: [] };
      imgCache[cacheKey] = entry;
      img.onload = function () {
        entry.ready = true;
        var list = entry.waiting.slice();
        entry.waiting = [];
        for (var i = 0; i < list.length; i++) { list[i](); }
      };
      img.src = src;
      if (img.complete && img.naturalWidth > 0) { entry.ready = true; }
    }
    if (entry.ready || (entry.img.complete && entry.img.naturalWidth > 0)) {
      entry.ready = true;
      return entry.img;
    }
    if (onReady && entry.waiting.indexOf(onReady) < 0) { entry.waiting.push(onReady); }
    return null;
  }

  // Supports both single PNG (src) and future multi-frame sprite sheets (frames[state]).
  function sprite(agent, frame, animTick, onReady) {
    var charId = agent.character || 'default';
    var custom = customChar(charId);
    if (custom) {
      if (custom.frames && custom.frames[frame] && custom.frames[frame].length) {
        var list = custom.frames[frame];
        var fi = Math.floor(animTick / 4) % list.length;
        return customImage(charId + '|' + frame + '|' + fi, list[fi], onReady);
      }
      if (custom.src) {
        return customImage(charId, custom.src, onReady);
      }
    }
    var key = 'default|' + agent.kind + '|' + agent.color + '|' + frame;
    if (spriteCache[key]) { return spriteCache[key]; }
    var c = document.createElement('canvas');
    c.width = SPRITE_SIZE; c.height = SPRITE_SIZE;
    var g = c.getContext('2d');
    var pal = { K: '#2b2233', S: '#f6cfa6', H: HAIR[agent.kind] || HAIR.other, E: '#2b2233', B: '#f19c9c', C: agent.color, D: shade(agent.color, 0.72), P: '#3b4566', A: '#30343c', M: '#e5e7eb' };
    var baseRows = BODY.slice();
    if (frame === 'blink') { baseRows[6] = CLOSED[6]; baseRows[7] = CLOSED[7]; }
    var legs = frame === 'walk' ? LEGS.walk : LEGS.stand;
    baseRows = baseRows.concat(legs);
    var grid = baseRows.map(function (r) { return r.split(''); });
    if (agent.kind === 'orchestrator') {
      HEADSET.forEach(function (p) { grid[p[0]][p[1]] = 'A'; });
      grid[8][12] = 'M';
    }
    for (var y = 0; y < 16; y++) {
      for (var x = 0; x < 16; x++) {
        var px = grid[y][x];
        if (px !== '.' && pal[px]) { g.fillStyle = pal[px]; g.fillRect(x * 2, y * 2, 2, 2); }
      }
    }
    spriteCache[key] = c;
    return c;
  }

  function isDarkBody() {
    return document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast');
  }

  var FALLBACK_THEME = {
    palette: function (dark) {
      return dark
        ? { wall: '#3b3546', base: '#2e2938', floor: '#4a4152', tile: '#453c4d', rug: 'rgba(155,123,200,0.25)', text: '#e8e3f0' }
        : { wall: '#f3e9d9', base: '#c9b79c', floor: '#e9dcc5', tile: '#e2d3b8', rug: 'rgba(155,123,200,0.22)', text: '#2b2233' };
    },
    drawRoom: function (o, t) {
      o.rect(0, 0, o.W, o.WALL_H, t.wall);
      o.rect(0, o.WALL_H, o.W, o.H - o.WALL_H, t.floor);
    },
    drawRest: function () {},
    drawSeat: function (o, seat) {
      o.rect(seat.deskX - 10, seat.deskY, 20, 6, '#8e6440');
    }
  };

  var WALL_H = 18;
  var SLOT_W = 28;
  var ROW_H = 35;
  var STEP = 0.65;
  var TICK = 40;

  function Office(canvas, options) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.options = options || {};
    this.container = this.options.container || canvas.parentElement || null;
    this.WALL_H = WALL_H;
    this.agents = {};
    this.order = [];
    this.particles = [];
    this.view = { theme: 'office', agents: [], boardCards: 0 };
    this.frame = 0;
    this.animate = true;
    this.selected = null;
    this.hover = null;
    this.W = BASE_W;
    this.H = 82;
    this.displayScale = 2;
    this.lastTick = 0;
    this.running = false;
    var self = this;
    this.loop = function (t) {
      if (!self.running) { return; }
      if (t - self.lastTick >= TICK) {
        self.lastTick = t;
        self.step();
        self.draw();
      }
      window.requestAnimationFrame(self.loop);
    };
    this.onWindowResize = function () { self.resize(); };
    this.onImageReady = function () { self.draw(); };
    canvas.addEventListener('click', function (e) {
      var a = self.hit(e);
      if (a) { self.selected = a.data.id; self.draw(); if (self.options.onSelect) { self.options.onSelect(a.data); } }
    });
    canvas.addEventListener('mousemove', function (e) {
      var a = self.hit(e);
      var id = a ? a.data.id : null;
      if (id !== self.hover) {
        self.hover = id;
        canvas.style.cursor = a ? 'pointer' : 'default';
        canvas.title = a ? (a.data.name + ' — ' + a.data.label + (a.data.resume ? ' (클릭: ' + a.data.resume.label + ')' : '')) : '';
      }
    });
    if (typeof ResizeObserver === 'function') {
      this.observer = new ResizeObserver(function () { self.resize(); });
      var target = this.container || canvas.parentElement || canvas;
      this.observed = target;
      this.observer.observe(target);
    }
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('resize', this.onWindowResize);
    }
  }

  Office.prototype.activeTheme = function () {
    var themes = window.AgentOfficeThemes || {};
    var id = this.view && this.view.theme;
    if (id && Object.prototype.hasOwnProperty.call(themes, id)) { return themes[id]; }
    return themes.office || FALLBACK_THEME;
  };

  Office.prototype.pawColor = function (agent) {
    var custom = agent && agent.data ? customChar(agent.data.character) : null;
    return custom && custom.paw ? custom.paw : '#f6cfa6';
  };

  Office.prototype.setAnimate = function (on) {
    this.animate = !!on;
    if (this.animate && !this.running) { this.running = true; window.requestAnimationFrame(this.loop); }
    if (!this.animate) { this.running = false; this.particles = []; this.snapAll(); this.draw(); }
  };

  Office.prototype.destroy = function () {
    this.running = false;
    this.particles = [];
    if (this.observer) { this.observer.disconnect(); }
    if (typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', this.onWindowResize);
    }
  };

  Office.prototype.layout = function () {
    var n = Math.max(1, this.view.agents.length);
    this.W = BASE_W;
    var loungeW = LOUNGE_W;
    var areaW = Math.max(SLOT_W, this.W - loungeW - 6);
    var perRow = Math.max(1, Math.floor(areaW / SLOT_W));
    var rows = Math.ceil(n / perRow);
    this.L = { loungeW: loungeW, loungeX: this.W - loungeW, perRow: perRow, rows: rows, corridor: WALL_H + 3 };
    this.H = WALL_H + 22 + rows * ROW_H + 8;
  };

  Office.prototype.seat = function (index) {
    var L = this.L;
    var col = index % L.perRow;
    var row = Math.floor(index / L.perRow);
    var cx = 4 + col * SLOT_W + SLOT_W / 2;
    var deskY = WALL_H + 22 + row * ROW_H;
    return { x: cx - 3, y: deskY + 7, deskX: cx, deskY: deskY, gapX: cx + SLOT_W / 2 - 1, isSeat: true };
  };

  Office.prototype.loungeSpot = function () {
    var L = this.L;
    var minX = L.loungeX + 12;
    var maxX = Math.max(minX, this.W - 12);
    var minY = L.corridor + 22;
    var maxY = Math.max(minY, this.H - 16);
    return { x: minX + Math.random() * (maxX - minX), y: minY + Math.random() * (maxY - minY) };
  };

  Office.prototype.boardSpot = function () { return { x: 20, y: this.L.corridor + 6 }; };

  Office.prototype.clampAgent = function (a) {
    var padX = Math.ceil(DRAW_SIZE / 2);
    a.x = Math.max(padX, Math.min(this.W - padX, a.x));
    a.y = Math.max(DRAW_SIZE, Math.min(this.H - 2, a.y));
  };

  Office.prototype.resize = function () {
    var host = this.container || this.canvas.parentElement;
    if (this.observer && host && this.observed !== host) {
      this.observer.disconnect();
      this.observed = host;
      this.observer.observe(host);
    }
    var rawW = host && host.clientWidth ? host.clientWidth : 300;
    var cssW = Math.max(80, rawW - 2);
    this.layout();
    this.displayScale = cssW / this.W;
    var cssH = Math.max(40, Math.round(this.H * this.displayScale));
    var targetW = Math.round(this.W * BACKING_SCALE);
    var targetH = Math.round(this.H * BACKING_SCALE);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    this.canvas.style.width = cssW + 'px';
    this.canvas.style.height = cssH + 'px';
    for (var id in this.agents) {
      if (Object.prototype.hasOwnProperty.call(this.agents, id)) {
        var a = this.agents[id];
        a.seat = this.seat(a.index);
        if (a.mode === 'sit') { a.x = a.seat.x; a.y = a.seat.y; a.goal = 'seat'; a.path = []; }
        else { this.clampAgent(a); if (a.mode === 'walk') { a.path = []; a.goal = null; } }
      }
    }
    this.draw();
  };

  Office.prototype.update = function (view) {
    this.view = view || { theme: 'office', agents: [], boardCards: 0 };
    var first = this.order.length === 0;
    var prevH = this.H;
    if (!this.L) { this.resize(); } else { this.layout(); }
    var seen = {};
    var self = this;
    this.view.agents.forEach(function (data, index) {
      seen[data.id] = true;
      var a = self.agents[data.id];
      if (!a) {
        var seat = self.seat(index);
        var atDesk = data.state !== 'idle' && data.state !== 'done';
        var spot = atDesk ? seat : self.loungeSpot();
        a = {
          x: spot.x, y: spot.y, dir: 1, path: [], mode: atDesk ? 'sit' : 'stand',
          carrying: false, jump: 0, wanderAt: 0, goal: atDesk ? 'seat' : 'lounge',
          phase: phaseOf(data.id), emote: null, emoteTicks: 0, nextFidget: 20 + Math.floor(Math.random() * 60),
          fxCooldown: 12 + Math.floor(Math.random() * 40)
        };
        self.agents[data.id] = a;
        if (!first && !atDesk) { a.x = self.W - 12; a.y = self.L.corridor + 22; }
      }
      if (a.index !== index) { a.index = index; a.seat = self.seat(index); if (a.mode === 'sit') { a.x = a.seat.x; a.y = a.seat.y; } }
      if (a.data && a.data.state !== data.state && data.state === 'done') {
        a.jump = 34;
        self.burstFx(a, 3);
      }
      a.data = data;
    });
    Object.keys(this.agents).forEach(function (id) { if (!seen[id]) { delete self.agents[id]; } });
    this.order = this.view.agents.map(function (d) { return d.id; });
    if (this.H !== prevH || this.canvas.height !== Math.round(this.H * BACKING_SCALE)) { this.resize(); }
    if (!this.animate) { this.snapAll(); }
    this.draw();
  };

  // ----- particles (character-specific pixel FX) -------------------------------------
  Office.prototype.spawnParticle = function (a, kind, color, ox, oy) {
    if (!this.animate) { return; }
    if (this.particles.length >= MAX_PARTICLES) { this.particles.shift(); }
    var side = Math.random() < 0.5 ? -1 : 1;
    var vx = (Math.random() - 0.5) * 0.24;
    var vy = -0.22 - Math.random() * 0.20;
    var px = a.x + side * (7 + Math.random() * 4) + (ox || 0);
    var py = a.y - DRAW_SIZE + 2 + (oy || 0);
    if (kind === 'sweat') {
      px = a.x + side * 10 + (ox || 0);
      py = a.y - DRAW_SIZE + 5 + (oy || 0);
      vx = side * 0.12;
      vy = 0.06;
    } else if (kind === 'bolt') {
      px = a.x + side * 10 + (ox || 0);
      py = a.y - DRAW_SIZE * 0.52 + (oy || 0);
      vx = side * 0.22;
      vy = -0.10;
    } else if (kind === 'ember') {
      px = a.x + 9 + (ox || 0);
      py = a.y - DRAW_SIZE * 0.55 + (oy || 0);
      vx = 0.14;
      vy = -0.28;
    } else if (kind === 'leaf') {
      vx = side * 0.22;
      vy = 0.05;
    }
    this.particles.push({
      x: px,
      y: py,
      vx: vx,
      vy: vy,
      kind: kind,
      color: color,
      life: 0,
      maxLife: kind === 'bolt' ? 14 : (22 + Math.floor(Math.random() * 14)),
      seed: Math.random() * 6.28
    });
  };

  Office.prototype.burstFx = function (a, count, overrideKind) {
    var m = motionOf(a.data && a.data.character);
    var fxKind = overrideKind || (m.fx === 'mochi' ? 'heart' : m.fx);
    var colors = m.fxColors || ['#ffd94a', '#8fe3ff'];
    for (var i = 0; i < count; i++) {
      var col = overrideKind === 'sweat' ? '#7ce0ff' : colors[i % colors.length];
      var ox = (Math.random() - 0.5) * 3;
      var oy = (Math.random() - 0.5) * 3;
      this.spawnParticle(a, fxKind, col, ox, oy);
    }
  };

  Office.prototype.stepParticles = function () {
    for (var i = this.particles.length - 1; i >= 0; i--) {
      var p = this.particles[i];
      p.life++;
      if (p.kind === 'leaf' || p.kind === 'bubble' || p.kind === 'heart') {
        p.x += p.vx + Math.sin(p.life * 0.25 + p.seed) * 0.14;
      } else {
        p.x += p.vx;
      }
      p.y += p.vy;
      if (p.kind === 'sweat') { p.vy += 0.03; }
      if (p.life >= p.maxLife) { this.particles.splice(i, 1); }
    }
  };

  Office.prototype.drawParticles = function () {
    for (var i = 0; i < this.particles.length; i++) {
      var p = this.particles[i];
      var x = Math.round(p.x);
      var y = Math.round(p.y);
      var c = p.color;
      if (p.kind === 'heart') {
        this.rect(x - 1, y, 1, 1, c); this.rect(x + 1, y, 1, 1, c);
        this.rect(x - 1, y + 1, 3, 1, c);
        this.rect(x, y + 2, 1, 1, c);
      } else if (p.kind === 'note') {
        this.rect(x, y + 2, 2, 2, c);
        this.rect(x + 1, y - 1, 1, 3, c);
        this.rect(x + 2, y - 1, 1, 1, c);
      } else if (p.kind === 'bolt') {
        this.rect(x + 1, y - 1, 1, 2, c);
        this.rect(x, y + 1, 2, 1, c);
        this.rect(x, y + 2, 1, 2, c);
      } else if (p.kind === 'ember') {
        this.rect(x, y, 2, 2, c);
        this.rect(x, y - 1, 1, 1, '#fff6a8');
      } else if (p.kind === 'bubble') {
        this.rect(x, y, 3, 1, c); this.rect(x, y + 2, 3, 1, c);
        this.rect(x, y + 1, 1, 1, c); this.rect(x + 2, y + 1, 1, 1, c);
        this.rect(x + 1, y, 1, 1, '#ffffff');
      } else if (p.kind === 'leaf') {
        this.rect(x, y, 2, 1, c); this.rect(x + 1, y + 1, 2, 1, c);
      } else if (p.kind === 'wisp') {
        this.rect(x, y + 1, 2, 2, c);
        this.rect(x + (p.life % 4 < 2 ? 0 : 1), y, 1, 1, c);
      } else if (p.kind === 'sweat') {
        this.rect(x, y, 1, 1, '#ffffff');
        this.rect(x, y + 1, 2, 2, c);
      } else if (p.kind === 'star') {
        this.rect(x, y - 1, 1, 3, c);
        this.rect(x - 1, y, 3, 1, c);
        this.rect(x, y, 1, 1, '#ffffff');
      } else {
        // sparkle
        var big = p.life % 6 < 3;
        this.rect(x, y, 1, 1, '#ffffff');
        if (big) {
          this.rect(x - 1, y, 1, 1, c); this.rect(x + 1, y, 1, 1, c);
          this.rect(x, y - 1, 1, 1, c); this.rect(x, y + 1, 1, 1, c);
        }
      }
    }
  };

  // ----- behaviour ------------------------------------------------------------------
  function wantsDesk(state) {
    return state === 'working' || state === 'chat' || state === 'retry' || state === 'quota' || state === 'failed' || state === 'assigned';
  }

  Office.prototype.route = function (a, target) {
    var c = this.L.corridor;
    var pts = [];
    if (a.mode === 'sit' && a.seat) { pts.push({ x: a.seat.gapX, y: a.y }); }
    pts.push({ x: pts.length ? pts[0].x : a.x, y: c });
    var bx = target.isSeat ? target.gapX : target.x;
    pts.push({ x: bx, y: c });
    pts.push({ x: bx, y: target.y });
    if (target.isSeat) { pts.push({ x: target.x, y: target.y }); }
    return pts;
  };

  Office.prototype.pickFidget = function (a) {
    var m = motionOf(a.data && a.data.character);
    var r = Math.random();
    if (m.move === 'hyper' || m.move === 'hopfly' || m.move === 'scurry') {
      if (r < 0.5) { a.emote = 'hop'; a.emoteTicks = 24; this.burstFx(a, 1); return; }
      if (r < 0.78) { a.emote = 'wiggle'; a.emoteTicks = 22; return; }
      a.dir = -(a.dir || 1); a.emote = 'look'; a.emoteTicks = 16; return;
    }
    if (m.move === 'flutter' || m.move === 'ghost') {
      if (r < 0.45) { a.emote = 'sparkle'; a.emoteTicks = 24; this.burstFx(a, 2); return; }
      if (r < 0.75) { a.emote = 'wiggle'; a.emoteTicks = 24; return; }
      a.dir = -(a.dir || 1); a.emote = 'look'; a.emoteTicks = 16; return;
    }
    if (r < 0.42) { a.emote = 'wiggle'; a.emoteTicks = 24; return; }
    if (r < 0.72) { a.emote = 'sparkle'; a.emoteTicks = 20; this.burstFx(a, 1); return; }
    if (r < 0.88) { a.dir = -(a.dir || 1); a.emote = 'look'; a.emoteTicks = 16; return; }
    a.emote = 'hop'; a.emoteTicks = 20;
  };

  Office.prototype.decide = function (a, now) {
    var s = a.data.state;
    if (s === 'paused') { a.path = []; a.emote = null; a.emoteTicks = 0; if (a.mode !== 'sit') { a.mode = 'stand'; } return; }
    if (wantsDesk(s)) {
      if (a.goal !== 'seat') {
        a.goal = 'seat';
        a.mode = 'walk';
        a.emote = null;
        a.emoteTicks = 0;
        a.carrying = s === 'assigned' || s === 'working' || s === 'retry';
        var viaBoard = a.carrying ? this.route(a, this.boardSpot()) : [];
        var from = viaBoard.length ? viaBoard[viaBoard.length - 1] : a;
        var rest = this.route({ x: from.x, y: from.y, mode: 'walk' }, a.seat);
        a.path = viaBoard.concat(rest);
      }
      return;
    }
    if (s === 'done' && a.mode === 'sit' && a.jump > 0) { return; }
    if (a.goal !== 'lounge') {
      a.goal = 'lounge';
      a.mode = 'walk';
      a.carrying = false;
      a.path = this.route(a, this.loungeSpot());
      return;
    }
    if (!a.path.length && now > a.wanderAt) {
      a.wanderAt = now + 3500 + Math.random() * 5500;
      var spot = this.loungeSpot();
      a.mode = 'walk';
      a.emote = null;
      a.emoteTicks = 0;
      a.path = [{ x: spot.x, y: a.y }, spot];
    }
  };

  Office.prototype.step = function () {
    this.frame++;
    var now = Date.now();
    this.stepParticles();
    for (var id in this.agents) {
      if (!Object.prototype.hasOwnProperty.call(this.agents, id)) { continue; }
      var a = this.agents[id];
      if (a.jump > 0) { a.jump--; }
      this.decide(a, now);
      if (a.path.length) {
        var p = a.path[0];
        var dx = p.x - a.x;
        var dy = p.y - a.y;
        if (Math.abs(dx) > 0.01) { a.x += Math.max(-STEP, Math.min(STEP, dx)); a.dir = dx < 0 ? -1 : 1; }
        else if (Math.abs(dy) > 0.01) { a.y += Math.max(-STEP, Math.min(STEP, dy)); }
        if (Math.abs(p.x - a.x) < 0.01 && Math.abs(p.y - a.y) < 0.01) { a.x = p.x; a.y = p.y; a.path.shift(); }
        a.mode = 'walk';
        if (!a.path.length) {
          a.mode = a.goal === 'seat' ? 'sit' : 'stand';
          a.carrying = false;
        }
      }

      var s = a.data.state;
      if (s === 'paused') { continue; }
      // Autonomous lounge fidgets
      if (a.mode === 'stand' && s === 'idle') {
        if (a.emoteTicks > 0) {
          a.emoteTicks--;
          if (a.emoteTicks === 0) { a.emote = null; }
        } else {
          a.nextFidget--;
          if (a.nextFidget <= 0) {
            this.pickFidget(a);
            a.nextFidget = 55 + Math.floor(Math.random() * 90);
          }
        }
      }
      // Periodic ambient character-specific pixel FX while working / failing / retrying / floating
      a.fxCooldown--;
      if (a.fxCooldown <= 0) {
        if (s === 'failed') {
          this.burstFx(a, 1, 'sweat');
          a.fxCooldown = 34 + Math.floor(Math.random() * 22);
        } else if (s === 'retry') {
          this.burstFx(a, 1, Math.random() < 0.5 ? 'sweat' : undefined);
          a.fxCooldown = 38 + Math.floor(Math.random() * 24);
        } else if (a.mode === 'sit' && (s === 'working' || s === 'chat')) {
          this.burstFx(a, 1);
          a.fxCooldown = 48 + Math.floor(Math.random() * 38);
        } else if (a.mode === 'walk' && (motionOf(a.data.character).move === 'flutter' || motionOf(a.data.character).move === 'ghost')) {
          this.burstFx(a, 1);
          a.fxCooldown = 28 + Math.floor(Math.random() * 20);
        } else {
          a.fxCooldown = 36 + Math.floor(Math.random() * 28);
        }
      }
    }
  };

  Office.prototype.snapAll = function () {
    for (var id in this.agents) {
      if (!Object.prototype.hasOwnProperty.call(this.agents, id)) { continue; }
      var a = this.agents[id];
      if (!a.data) { continue; }
      a.path = [];
      a.carrying = false;
      a.emote = null;
      a.emoteTicks = 0;
      if (wantsDesk(a.data.state) || a.data.state === 'done') {
        a.goal = 'seat'; a.mode = 'sit'; a.x = a.seat.x; a.y = a.seat.y;
      } else if (a.goal !== 'lounge' || a.mode === 'walk') {
        var spot = this.loungeSpot();
        a.goal = 'lounge'; a.mode = 'stand'; a.x = spot.x; a.y = spot.y;
      }
    }
  };

  Office.prototype.hit = function (e) {
    var rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) { return null; }
    var x = (e.clientX - rect.left) * (this.W / rect.width);
    var y = (e.clientY - rect.top) * (this.H / rect.height);
    var best = null;
    for (var id in this.agents) {
      if (!Object.prototype.hasOwnProperty.call(this.agents, id)) { continue; }
      var a = this.agents[id];
      var top = a.y - DRAW_SIZE;
      if (x >= a.x - 13 && x <= a.x + 13 && y >= top - 4 && y <= a.y + 2) {
        if (!best || a.y > best.y) { best = a; }
      }
    }
    return best;
  };

  // ----- drawing ----------------------------------------------------------------------
  Office.prototype.rect = function (x, y, w, h, color) {
    this.ctx.fillStyle = color;
    this.ctx.fillRect(x, y, w, h);
  };

  Office.prototype.computePose = function (a) {
    var s = a.data.state;
    var pose = { dx: 0, lift: 0, sx: 1, sy: 1, rot: 0, flip: (a.dir || 1) < 0 };
    if (!this.animate || s === 'paused') {
      pose.flip = false;
      return pose;
    }
    var m = motionOf(a.data.character);
    var t = this.frame * 0.14 + (a.phase || 0);
    var isHover = m.move === 'flutter' || m.move === 'hopfly' || m.move === 'ghost';

    // Base hover for fairies & ghosts
    if (isHover) {
      var hoverAmp = a.mode === 'sit' ? 0.45 : 1;
      if (m.move === 'ghost') {
        pose.lift += (2.2 + Math.sin(t * 0.85) * 1.4) * hoverAmp;
        pose.dx += Math.sin(t * 0.55) * 0.7 * hoverAmp;
        pose.rot += Math.sin(t * 0.65) * 0.05;
      } else if (m.move === 'hopfly') {
        pose.lift += (1.8 + Math.abs(Math.sin(t * 1.3)) * 1.7) * hoverAmp;
        pose.rot += Math.sin(t * 1.3) * 0.07 * hoverAmp;
      } else {
        pose.lift += (1.6 + Math.sin(t * 1.15) * 1.0) * hoverAmp;
        pose.rot += Math.sin(t * 0.9) * 0.055 * hoverAmp;
      }
    }

    if (a.mode === 'walk') {
      if (m.move === 'hyper') {
        var hb = Math.abs(Math.sin(t * 2.1));
        pose.lift += hb * 3.8;
        pose.sy = 0.89 + hb * 0.22;
        pose.sx = 1.10 - hb * 0.18;
        pose.rot += Math.sin(t * 2.1) * 0.09;
      } else if (m.move === 'scurry') {
        var sb = Math.abs(Math.sin(t * 2.5));
        pose.lift += sb * 2.0;
        pose.sy = 0.94 + sb * 0.11;
        pose.sx = 1.05 - sb * 0.09;
        pose.rot += (pose.flip ? -0.07 : 0.07) + Math.sin(t * 2.5) * 0.04;
      } else if (m.move === 'mochi') {
        var mb = Math.abs(Math.sin(t * 1.9));
        pose.lift += mb * 1.6;
        pose.sy = 0.92 + mb * 0.14;
        pose.sx = 1.08 - mb * 0.13;
        pose.rot += Math.sin(t * 1.9) * 0.11;
      } else if (m.move === 'trot') {
        var tb = Math.abs(Math.sin(t * 2.0));
        pose.lift += tb * 2.1;
        pose.sy = 0.95 + tb * 0.10;
        pose.sx = 1.05 - tb * 0.08;
        pose.rot += Math.sin(t * 2.0) * 0.06;
      } else if (m.move === 'stomp') {
        var stb = Math.abs(Math.sin(t * 1.35));
        pose.lift += stb * 0.9;
        pose.sy = 0.93 + stb * 0.10;
        pose.sx = 1.07 - stb * 0.09;
        pose.rot += Math.sin(t * 1.35) * 0.05;
      } else if (!isHover) {
        var wb = Math.abs(Math.sin(t * 1.7));
        pose.lift += wb * 1.4;
        pose.sy = 0.95 + wb * 0.09;
        pose.sx = 1.05 - wb * 0.07;
        pose.rot += Math.sin(t * 1.7) * 0.095;
      }
    } else if (a.mode === 'sit') {
      pose.flip = false;
      if (s === 'working' || s === 'chat' || s === 'retry') {
        var wt = Math.sin(t * 2.5);
        pose.sy = 1 + wt * 0.038;
        pose.sx = 1 - wt * 0.028;
        pose.rot += Math.sin(t * 1.25) * 0.045;
        if (m.move === 'hyper') { pose.lift += Math.abs(Math.sin(t * 2.2)) * 1.2; }
      } else if (s === 'quota') {
        pose.sy = 0.92 + Math.sin(t * 0.35) * 0.02;
        pose.sx = 1.06;
        pose.rot += Math.sin(t * 0.35) * 0.05;
      } else if (s === 'failed') {
        pose.dx += Math.sin(this.frame * 1.6) * 0.9;
        pose.lift += Math.abs(Math.sin(t * 2.2)) * 1.1;
      }
    } else {
      // Standing / lounge breathing + autonomous personality fidgets
      var br = Math.sin(t * 0.78);
      pose.sy = 1 + br * 0.032;
      pose.sx = 1 - br * 0.024;
      if (a.emote === 'hop' && a.emoteTicks > 0) {
        var hp = Math.abs(Math.sin((a.emoteTicks / 24) * Math.PI * 2));
        pose.lift += hp * 3.4;
        pose.sy = 0.91 + hp * 0.18;
        pose.sx = 1.08 - hp * 0.14;
      } else if (a.emote === 'wiggle' && a.emoteTicks > 0) {
        var wg = Math.sin((a.emoteTicks / 24) * Math.PI * 4);
        pose.rot += wg * 0.12;
        pose.sx = 1 + Math.abs(wg) * 0.05;
        pose.sy = 1 - Math.abs(wg) * 0.04;
      } else if (a.emote === 'sparkle' && a.emoteTicks > 0) {
        var sp = Math.sin((a.emoteTicks / 24) * Math.PI);
        pose.lift += sp * 1.3;
        pose.sy = 1 + sp * 0.08;
        pose.sx = 1 - sp * 0.05;
      }
    }

    if (a.jump > 0) {
      var jp = Math.abs(Math.sin((a.jump / 34) * Math.PI * 2));
      pose.lift += jp * 4.5;
      pose.sy = 0.90 + jp * 0.20;
      pose.sx = 1.09 - jp * 0.15;
    }
    return pose;
  };

  Office.prototype.drawShadow = function (a, pose) {
    if (a.mode === 'sit') { return; }
    var sw = Math.max(6, Math.round(13 - pose.lift * 1.1));
    var sx = Math.round(a.x + pose.dx - sw / 2);
    var sy = Math.round(a.y - 1);
    this.rect(sx + 1, sy - 1, Math.max(4, sw - 2), 2, 'rgba(15,12,24,0.26)');
    this.rect(sx, sy, sw, 1, 'rgba(15,12,24,0.18)');
  };

  Office.prototype.drawAgent = function (a) {
    var frame = 'stand';
    var s = a.data.state;
    var isCustom = !!customChar(a.data.character);
    if (a.mode === 'walk') { frame = (this.frame >> 2) % 2 === 0 ? 'walk' : 'stand'; }
    else if (s === 'quota' || (s === 'idle' && this.frame % 80 < 4)) { frame = 'blink'; }
    var pose = this.computePose(a);
    this.drawShadow(a, pose);
    var img = sprite(a.data, frame, this.frame, this.onImageReady);
    var drawW = isCustom ? DRAW_SIZE : 22;
    var drawH = isCustom ? DRAW_SIZE : 22;
    var cx = a.x + pose.dx;
    var by = a.y - pose.lift;
    var x = Math.round(cx - drawW / 2);
    var y = Math.round(by - drawH);
    if (img) {
      if (typeof this.ctx.save === 'function') {
        this.ctx.save();
        // Bottom-center pivot so squash/stretch & tilt stay firmly anchored at the feet!
        this.ctx.translate(cx, by);
        if (pose.rot) { this.ctx.rotate(pose.rot); }
        this.ctx.scale((pose.flip && isCustom ? -1 : 1) * pose.sx, pose.sy);
        this.ctx.drawImage(img, -drawW / 2, -drawH, drawW, drawH);
        this.ctx.restore();
      } else {
        this.ctx.drawImage(img, x, y, drawW, drawH);
      }
    }
    if (a.carrying) {
      this.rect(x + drawW - 6, y + Math.round(drawH * 0.58), 4, 3, '#ffffff');
      this.rect(x + drawW - 6, y + Math.round(drawH * 0.58), 4, 1, '#ffcc33');
    }
    if (this.selected === a.data.id) {
      var my = Math.max(1, y - 3);
      this.rect(cx - 1, my, 3, 1, '#ffcc33');
      this.rect(cx, my + 1, 1, 1, '#ffcc33');
    }
  };

  Office.prototype.text = function (str, size) {
    this.ctx.font = size + 'px sans-serif';
    return this.ctx.measureText(str).width;
  };

  Office.prototype.fit = function (str, max, size) {
    if (this.text(str, size) <= max) { return str; }
    var s = str;
    while (s.length > 1 && this.text(s + '…', size) > max) { s = s.slice(0, -1); }
    return s + '…';
  };

  Office.prototype.drawBubble = function (a) {
    var d = a.data;
    var s = d.state;
    var text = d.bubble || '';
    if (s === 'idle' && d.kind !== 'orchestrator') { return; }
    if (s === 'idle') { text = this.frame % 80 < 40 ? 'z' : 'z Z'; }
    var ds = Math.max(1.6, Math.min(3.2, this.displayScale || 2));
    var size = 10.5 / ds;
    var top = Math.round(a.y - DRAW_SIZE - 1);
    var cx = a.x;
    if (s === 'failed') {
      var fy = Math.max(1, top - 7);
      this.rect(cx - 3, fy, 7, 7, '#e5484d');
      this.ctx.fillStyle = '#ffffff';
      this.ctx.font = 'bold ' + (12 / ds) + 'px sans-serif';
      this.ctx.textAlign = 'center';
      this.ctx.textBaseline = 'middle';
      this.ctx.fillText('!', cx + 0.5, fy + 3.7);
      return;
    }
    if (s === 'quota') { text = (this.frame % 48 < 24 ? 'z ' : 'Z ') + text; }
    if (!text) { return; }
    var maxW = Math.max(SLOT_W * 1.5, 32);
    text = this.fit(text, maxW, size);
    var w = Math.ceil(this.text(text, size)) + 4;
    var h = Math.ceil(size) + 3;
    var bx = Math.max(1, Math.min(this.W - w - 1, cx - w / 2));
    var by = Math.max(1, top - h - 2);
    var fill = s === 'done' ? '#d8f5dd' : s === 'paused' ? '#fff1c2' : '#ffffff';
    this.rect(bx, by, w, h, '#2b2233');
    this.rect(bx + 0.5, by + 0.5, w - 1, h - 1, fill);
    this.rect(cx - 1, by + h, 2, 1.5, '#2b2233');
    this.ctx.fillStyle = s === 'done' ? '#1f7a37' : '#2b2233';
    this.ctx.font = size + 'px sans-serif';
    this.ctx.textAlign = 'left';
    this.ctx.textBaseline = 'middle';
    this.ctx.fillText(text, bx + 2, by + h / 2 + 0.3);
  };

  Office.prototype.draw = function () {
    if (!this.L) { return; }
    var ctx = this.ctx;
    ctx.setTransform(BACKING_SCALE, 0, 0, BACKING_SCALE, 0, 0);
    ctx.imageSmoothingEnabled = false;
    var themeDef = this.activeTheme();
    var t = themeDef.palette(isDarkBody());
    themeDef.drawRoom(this, t);
    themeDef.drawRest(this, t);
    var self = this;
    var items = [];
    var bySeat = {};
    this.order.forEach(function (id) { var a = self.agents[id]; if (a) { bySeat[a.index] = a; } });
    for (var i = 0; i < this.view.agents.length; i++) {
      (function (seat, owner) {
        items.push({ y: seat.deskY + 3, draw: function () { themeDef.drawSeat(self, seat, owner, t); } });
      })(this.seat(i), bySeat[i]);
    }
    this.order.forEach(function (id) {
      var a = self.agents[id];
      if (!a) { return; }
      var key = a.mode === 'sit' ? a.seat.deskY - 1 : a.y;
      items.push({ y: key, draw: function () { self.drawAgent(a); } });
    });
    items.sort(function (p, q) { return p.y - q.y; });
    items.forEach(function (it) { it.draw(); });
    this.drawParticles();
    this.order.forEach(function (id) { var a = self.agents[id]; if (a) { self.drawBubble(a); } });
  };

  window.AgentOffice = {
    create: function (canvas, options) { return new Office(canvas, options); }
  };
})();
`;
