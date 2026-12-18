// 7 built-in room themes for the pixel office: office, cafe, camp, space, pastel, lab, arcade.
// Plain JS embedded in the dashboard webview: no template literals or "${" inside String.raw.

export const OFFICE_THEMES_SCRIPT = String.raw`
(function () {
  'use strict';

  function drawCheckerFloor(o, wallH, floorColor, tileColor) {
    o.rect(0, wallH, o.W, o.H - wallH, floorColor);
    for (var y = wallH; y < o.H; y += 8) {
      for (var x = ((Math.floor((y - wallH) / 8)) % 2) * 8; x < o.W; x += 16) {
        o.rect(x, y, 8, 8, tileColor);
      }
    }
  }

  function drawWoodFloor(o, wallH, floorColor, grainColor) {
    o.rect(0, wallH, o.W, o.H - wallH, floorColor);
    for (var y = wallH + 3; y < o.H; y += 6) {
      o.rect(0, y, o.W, 1, grainColor);
    }
  }

  function drawCardsOnBoard(o, bx, by, bw, bh, frameCol, bgCol, cardA, cardB) {
    o.rect(bx, by, bw, bh, frameCol);
    o.rect(bx + 1, by + 1, bw - 2, bh - 2, bgCol);
    var cards = Math.min(12, o.view.boardCards || 0);
    for (var i = 0; i < cards; i++) {
      o.rect(bx + 3 + (i % 6) * 4.5, by + 2 + Math.floor(i / 6) * 4, 3, 3, i % 3 === 0 ? cardA : cardB);
    }
  }

  function isWorkingOn(agent) {
    if (!agent || agent.mode !== 'sit') { return false; }
    var s = agent.data.state;
    return s === 'working' || s === 'retry' || s === 'chat';
  }

  function drawHands(o, seat, agent) {
    if (!isWorkingOn(agent)) { return; }
    var up = o.frame % 4 < 2;
    var paw = o.pawColor(agent);
    var y = seat.deskY;
    o.rect(agent.x - 4, y - (up ? 2 : 1), 2, 1, paw);
    o.rect(agent.x + 2, y - (up ? 1 : 2), 2, 1, paw);
  }

  function drawLeadFlag(o, cx, y, poleCol, flagCol) {
    o.rect(cx - 11, y - 4, 1, 3, poleCol);
    o.rect(cx - 10, y - 4, 3, 2, flagCol);
  }

  function drawChatPip(o, cx, y, agent) {
    if (agent && agent.mode === 'sit' && agent.data.state === 'chat') {
      o.rect(cx + 4, y - 7, 5, 3, '#ffffff');
    }
  }

  // ----- 1. office (default) ----------------------------------------------------------------
  var officeTheme = {
    palette: function (dark) {
      return dark
        ? { wall: '#3b3546', base: '#2e2938', floor: '#4a4152', tile: '#453c4d', rug: 'rgba(155,123,200,0.25)', text: '#e8e3f0' }
        : { wall: '#f3e9d9', base: '#c9b79c', floor: '#e9dcc5', tile: '#e2d3b8', rug: 'rgba(155,123,200,0.22)', text: '#2b2233' };
    },
    drawRoom: function (o, t) {
      var W = o.W, H = o.H, L = o.L, WH = o.WALL_H;
      o.rect(0, 0, W, WH, t.wall);
      o.rect(0, WH - 2, W, 2, t.base);
      drawCheckerFloor(o, WH, t.floor, t.tile);
      drawCardsOnBoard(o, 5, 3, 32, 11, '#8e6440', '#d6a86b', '#fff6a8', '#ffffff');
      var wx = L.loungeX + 6;
      o.rect(wx, 3, 20, 10, '#7b6a58');
      o.rect(wx + 1, 4, 18, 8, '#9fd3f2');
      o.rect(wx + 10, 4, 1, 8, '#7b6a58');
      o.rect(L.loungeX - 10, 4, 6, 6, '#ffffff');
      o.rect(L.loungeX - 7, 5, 1, 3, '#2b2233');
      o.rect(L.loungeX - 7, 7, 2, 1, '#2b2233');
      o.rect(L.loungeX + 2, L.corridor + 6, L.loungeW - 6, H - L.corridor - 10, t.rug);
      o.rect(W - 9, WH - 9, 7, 11, '#55585f');
      o.rect(W - 7, WH - 7, 3, 2, '#2b2233');
      o.rect(W - 4, WH - 7, 1, 1, o.frame % 12 < 6 ? '#ff5b5b' : '#992222');
      o.rect(W - 7, WH - 2, 3, 2, '#ffffff');
      o.rect(L.loungeX + 1, WH + 1, 5, 4, '#a0522d');
      o.rect(L.loungeX, WH - 5, 7, 6, '#3c9d4e');
      o.rect(L.loungeX + 2, WH - 7, 3, 3, '#4fb862');
    },
    drawRest: function (o) {
      var L = o.L, H = o.H;
      var sx = L.loungeX + 6, sy = H - 14;
      o.rect(sx, sy, 30, 6, '#7a5aa6');
      o.rect(sx, sy + 5, 30, 5, '#9b7bc8');
      o.rect(sx - 2, sy + 3, 3, 7, '#6a4a96');
      o.rect(sx + 29, sy + 3, 3, 7, '#6a4a96');
    },
    drawSeat: function (o, seat, agent) {
      var cx = seat.deskX, y = seat.deskY;
      var isLead = agent && agent.data.kind === 'orchestrator';
      var top = isLead ? '#8fb08a' : '#b98a5e';
      var front = isLead ? '#6f8f6a' : '#8e6440';
      var on = isWorkingOn(agent);
      o.rect(cx + 2, y - 8, 9, 7, '#3a3f4b');
      o.rect(cx + 6, y - 1, 2, 1, '#2b2233');
      o.rect(cx + 3, y - 9, 7, 1, on ? (o.frame % 6 < 3 ? '#8fe3ff' : '#5fc8f0') : '#555b66');
      o.rect(cx - 11, y - 1, 22, 3, top);
      o.rect(cx - 11, y + 2, 22, 6, front);
      o.rect(cx - 10, y + 8, 2, 3, '#5e4129');
      o.rect(cx + 8, y + 8, 2, 3, '#5e4129');
      if (agent) { o.rect(cx - 4, y + 4, 8, 2, agent.data.color); }
      if (isLead) { drawLeadFlag(o, cx, y, '#2b2233', '#ffcc33'); }
      drawHands(o, seat, agent);
      drawChatPip(o, cx, y, agent);
    }
  };

  // ----- 2. cafe ----------------------------------------------------------------------------
  var cafeTheme = {
    palette: function (dark) {
      return dark
        ? { wall: '#4e382b', base: '#36251c', floor: '#5c4333', tile: '#523b2c', rug: 'rgba(217,155,98,0.22)', text: '#f6ebd9' }
        : { wall: '#f6e8d5', base: '#b88b63', floor: '#d9b589', tile: '#cfa676', rug: 'rgba(168,107,61,0.18)', text: '#3b2618' };
    },
    drawRoom: function (o, t) {
      var W = o.W, H = o.H, L = o.L, WH = o.WALL_H;
      o.rect(0, 0, W, WH, t.wall);
      o.rect(0, WH - 2, W, 2, t.base);
      drawWoodFloor(o, WH, t.floor, t.tile);
      // chalkboard menu (cards = orders)
      drawCardsOnBoard(o, 5, 3, 32, 11, '#5e3c24', '#26382e', '#ffe082', '#ffffff');
      // warm hanging pendant lamps
      for (var lx = 46; lx < L.loungeX - 6; lx += 28) {
        o.rect(lx, 0, 1, 4, '#4a3222');
        o.rect(lx - 2, 4, 5, 3, '#e09f3e');
        o.rect(lx - 1, 7, 3, 1, '#fff3b0');
      }
      // cafe window with awning stripes
      var wx = L.loungeX + 5;
      o.rect(wx, 3, 22, 10, '#6e472b');
      o.rect(wx + 1, 4, 20, 8, '#ffdca8');
      for (var aw = 0; aw < 20; aw += 4) {
        o.rect(wx + 1 + aw, 4, 2, 2, '#c84b31');
        o.rect(wx + 3 + aw, 4, 2, 2, '#fff8eb');
      }
      // espresso machine & pastry case
      o.rect(L.loungeX + 2, L.corridor + 6, L.loungeW - 6, H - L.corridor - 10, t.rug);
      o.rect(W - 10, WH - 9, 8, 11, '#7c828d');
      o.rect(W - 9, WH - 8, 6, 3, '#c84b31');
      o.rect(W - 8, WH - 3, 4, 3, '#2d2420');
      o.rect(W - 7, WH - 2, 2, 2, '#ffffff');
      if (o.frame % 16 < 8) { o.rect(W - 6, WH - 11, 1, 2, '#fff5e4'); }
      // potted monstera
      o.rect(L.loungeX + 1, WH + 1, 5, 4, '#c46d45');
      o.rect(L.loungeX, WH - 5, 7, 6, '#3b8c52');
      o.rect(L.loungeX + 2, WH - 7, 3, 3, '#52b36b');
    },
    drawRest: function (o) {
      var L = o.L, H = o.H;
      var sx = L.loungeX + 6, sy = H - 14;
      o.rect(sx, sy, 30, 6, '#9c5234');
      o.rect(sx, sy + 5, 30, 5, '#ba6d4c');
      o.rect(sx - 2, sy + 3, 3, 7, '#7d3f25');
      o.rect(sx + 29, sy + 3, 3, 7, '#7d3f25');
      // tiny coffee cup on side
      o.rect(sx + 13, sy - 3, 4, 3, '#ffffff');
      o.rect(sx + 14, sy - 2, 2, 1, '#6b3e26');
    },
    drawSeat: function (o, seat, agent) {
      var cx = seat.deskX, y = seat.deskY;
      var isLead = agent && agent.data.kind === 'orchestrator';
      var on = isWorkingOn(agent);
      // laptop + coffee mug
      o.rect(cx + 2, y - 7, 8, 6, '#d1d5db');
      o.rect(cx + 3, y - 6, 6, 4, on ? (o.frame % 6 < 3 ? '#fff3b0' : '#ffd166') : '#6b7280');
      o.rect(cx - 9, y - 4, 3, 3, '#ffffff');
      o.rect(cx - 8, y - 3, 1, 1, '#6f4e37');
      // warm cafe wood table
      o.rect(cx - 11, y - 1, 22, 3, isLead ? '#d9a066' : '#c68b59');
      o.rect(cx - 11, y + 2, 22, 5, isLead ? '#a36b38' : '#8c5830');
      o.rect(cx - 9, y + 7, 2, 4, '#54351c');
      o.rect(cx + 7, y + 7, 2, 4, '#54351c');
      if (agent) { o.rect(cx - 4, y + 3, 8, 2, agent.data.color); }
      if (isLead) { drawLeadFlag(o, cx, y, '#4a2e1b', '#ffbe3b'); }
      drawHands(o, seat, agent);
      drawChatPip(o, cx, y, agent);
    }
  };

  // ----- 3. camp (night forest & campfire) --------------------------------------------------
  var campTheme = {
    palette: function () {
      return { wall: '#17223b', base: '#213555', floor: '#284a36', tile: '#244230', rug: 'rgba(138,108,68,0.28)', text: '#eef4ff' };
    },
    drawRoom: function (o, t) {
      var W = o.W, H = o.H, L = o.L, WH = o.WALL_H;
      o.rect(0, 0, W, WH, t.wall);
      // twinkling stars & crescent moon
      var stars = [[12, 3], [28, 6], [48, 4], [66, 8], [88, 3], [112, 6], [134, 4]];
      for (var i = 0; i < stars.length; i++) {
        if (stars[i][0] < W - 4) {
          o.rect(stars[i][0], stars[i][1], 1, 1, (o.frame + i * 3) % 16 < 10 ? '#fff6bd' : '#7b8db5');
        }
      }
      var moonX = L.loungeX + 4;
      o.rect(moonX, 2, 5, 5, '#ffe885');
      o.rect(moonX + 2, 2, 3, 4, t.wall);
      o.rect(0, WH - 2, W, 2, t.base);
      drawCheckerFloor(o, WH, t.floor, t.tile);
      // wooden trail signpost (board)
      drawCardsOnBoard(o, 5, 3, 32, 11, '#5e3d24', '#8f623c', '#ffe899', '#e8f5e9');
      // pine trees along wall edge
      var trees = [42, L.loungeX - 12, L.loungeX + 2];
      for (var ti = 0; ti < trees.length; ti++) {
        var tx = trees[ti];
        if (tx > 38 && tx < W - 12) {
          o.rect(tx + 2, WH - 2, 2, 4, '#6b4226');
          o.rect(tx, WH - 6, 6, 4, '#1f5c3a');
          o.rect(tx + 1, WH - 9, 4, 3, '#2d7a4f');
          o.rect(tx + 2, WH - 11, 2, 2, '#3d9964');
        }
      }
      // dirt clearing + tent in lounge
      o.rect(L.loungeX + 2, L.corridor + 6, L.loungeW - 6, H - L.corridor - 10, t.rug);
      var tentX = W - 18;
      o.rect(tentX, WH - 5, 14, 9, '#d96b38');
      o.rect(tentX + 2, WH - 8, 10, 3, '#e8824f');
      o.rect(tentX + 4, WH - 10, 6, 2, '#f59c6b');
      o.rect(tentX + 5, WH - 2, 4, 6, '#382218');
    },
    drawRest: function (o) {
      var L = o.L, H = o.H;
      var fx = L.loungeX + Math.floor(L.loungeW / 2) - 4;
      var fy = H - 14;
      // logs & stones around campfire
      o.rect(fx - 3, fy + 6, 14, 3, '#6b4226');
      o.rect(fx - 1, fy + 8, 10, 2, '#8c8c8c');
      // animated flame
      var flicker = o.frame % 6 < 3;
      o.rect(fx, fy + 2, 8, 5, '#e85d24');
      o.rect(fx + 1, fy + (flicker ? 0 : 1), 6, 5, '#ff9f1c');
      o.rect(fx + 2, fy + (flicker ? 2 : 1), 4, 3, '#fff3b0');
      // wooden bench
      o.rect(L.loungeX + 4, H - 5, 14, 3, '#8f5b34');
      o.rect(L.loungeX + 22, H - 5, 12, 3, '#8f5b34');
    },
    drawSeat: function (o, seat, agent) {
      var cx = seat.deskX, y = seat.deskY;
      var isLead = agent && agent.data.kind === 'orchestrator';
      var on = isWorkingOn(agent);
      // camping lantern
      o.rect(cx + 4, y - 8, 5, 7, '#4a5568');
      o.rect(cx + 5, y - 7, 3, 5, on ? (o.frame % 6 < 3 ? '#fff3b0' : '#ffcf56') : '#718096');
      // wooden log table
      o.rect(cx - 11, y - 1, 22, 3, isLead ? '#a37547' : '#8f5f36');
      o.rect(cx - 11, y + 2, 22, 6, isLead ? '#78522e' : '#664021');
      o.rect(cx - 9, y + 8, 3, 3, '#472c16');
      o.rect(cx + 6, y + 8, 3, 3, '#472c16');
      if (agent) { o.rect(cx - 4, y + 4, 8, 2, agent.data.color); }
      if (isLead) { drawLeadFlag(o, cx, y, '#d4d4d8', '#ffd166'); }
      drawHands(o, seat, agent);
      drawChatPip(o, cx, y, agent);
    }
  };

  // ----- 4. space (space station) -----------------------------------------------------------
  var spaceTheme = {
    palette: function () {
      return { wall: '#141a2e', base: '#2c3a5e', floor: '#232c45', tile: '#1e263d', rug: 'rgba(56,189,248,0.16)', text: '#e0f2fe' };
    },
    drawRoom: function (o, t) {
      var W = o.W, H = o.H, L = o.L, WH = o.WALL_H;
      o.rect(0, 0, W, WH, t.wall);
      o.rect(0, WH - 2, W, 2, t.base);
      drawCheckerFloor(o, WH, t.floor, t.tile);
      // holographic mission board
      drawCardsOnBoard(o, 5, 3, 32, 11, '#38bdf8', '#0c1b33', '#7dd3fc', '#a7f3d0');
      // wide viewport window into deep space with planet
      var wx = L.loungeX + 3;
      var ww = Math.max(22, L.loungeW - 8);
      o.rect(wx, 2, ww, 12, '#475569');
      o.rect(wx + 1, 3, ww - 2, 10, '#070b19');
      o.rect(wx + 4, 5, 1, 1, '#ffffff');
      o.rect(wx + 11, 10, 1, 1, '#93c5fd');
      o.rect(wx + ww - 8, 5, 4, 4, '#f59e0b');
      o.rect(wx + ww - 9, 7, 6, 1, '#fde68a');
      // docking zone light strip
      o.rect(L.loungeX + 2, L.corridor + 6, L.loungeW - 6, H - L.corridor - 10, t.rug);
      o.rect(L.loungeX + 2, L.corridor + 6, L.loungeW - 6, 1, '#38bdf8');
      // airlock indicator
      o.rect(L.loungeX - 10, 4, 6, 8, '#334155');
      o.rect(L.loungeX - 9, 5, 4, 2, o.frame % 14 < 7 ? '#34d399' : '#059669');
    },
    drawRest: function (o) {
      var L = o.L, H = o.H;
      var sx = L.loungeX + 6, sy = H - 14;
      o.rect(sx, sy, 30, 5, '#334155');
      o.rect(sx + 1, sy + 4, 28, 5, '#475569');
      o.rect(sx + 3, sy + 5, 24, 2, '#38bdf8');
      o.rect(sx - 2, sy + 2, 3, 7, '#64748b');
      o.rect(sx + 29, sy + 2, 3, 7, '#64748b');
    },
    drawSeat: function (o, seat, agent) {
      var cx = seat.deskX, y = seat.deskY;
      var isLead = agent && agent.data.kind === 'orchestrator';
      var on = isWorkingOn(agent);
      // holographic display
      o.rect(cx + 1, y - 9, 10, 7, '#1e293b');
      o.rect(cx + 2, y - 8, 8, 5, on ? (o.frame % 6 < 3 ? '#38bdf8' : '#818cf8') : '#334155');
      // metallic SF console
      o.rect(cx - 11, y - 1, 22, 3, isLead ? '#7dd3fc' : '#94a3b8');
      o.rect(cx - 11, y + 2, 22, 6, isLead ? '#3b82f6' : '#475569');
      o.rect(cx - 9, y + 8, 2, 3, '#1e293b');
      o.rect(cx + 7, y + 8, 2, 3, '#1e293b');
      if (agent) { o.rect(cx - 4, y + 4, 8, 2, agent.data.color); }
      if (isLead) { drawLeadFlag(o, cx, y, '#e2e8f0', '#38bdf8'); }
      drawHands(o, seat, agent);
      drawChatPip(o, cx, y, agent);
    }
  };

  // ----- 5. pastel (magic pastel room) ------------------------------------------------------
  var pastelTheme = {
    palette: function (dark) {
      return dark
        ? { wall: '#4d3a59', base: '#6e507d', floor: '#5c4669', tile: '#543f61', rug: 'rgba(255,182,217,0.28)', text: '#fff0f8' }
        : { wall: '#ffe6f2', base: '#f7b8d8', floor: '#fff4fa', tile: '#fce6f2', rug: 'rgba(196,167,255,0.28)', text: '#4a2342' };
    },
    drawRoom: function (o, t) {
      var W = o.W, H = o.H, L = o.L, WH = o.WALL_H;
      o.rect(0, 0, W, WH, t.wall);
      // pastel stars & hearts on wall
      for (var gx = 44; gx < L.loungeX - 6; gx += 16) {
        o.rect(gx, 4, 3, 2, '#ff8fc4');
        o.rect(gx + 1, 6, 1, 1, '#ff8fc4');
        o.rect(gx + 8, 7, 2, 2, '#ffe066');
      }
      o.rect(0, WH - 2, W, 2, t.base);
      drawCheckerFloor(o, WH, t.floor, t.tile);
      // ribbon memo board
      drawCardsOnBoard(o, 5, 3, 32, 11, '#f472b6', '#fff5fa', '#fde68a', '#c4b5fd');
      o.rect(18, 1, 6, 2, '#ff5c9e');
      // cloud window
      var wx = L.loungeX + 5;
      o.rect(wx, 3, 22, 10, '#d8b4fe');
      o.rect(wx + 1, 4, 20, 8, '#bae6fd');
      o.rect(wx + 4, 8, 6, 3, '#ffffff');
      o.rect(wx + 5, 7, 4, 2, '#ffffff');
      o.rect(wx + 13, 6, 5, 2, '#ffffff');
      // dreamy pastel rug & jewel mirror
      o.rect(L.loungeX + 2, L.corridor + 6, L.loungeW - 6, H - L.corridor - 10, t.rug);
      o.rect(W - 9, WH - 9, 7, 11, '#f9a8d4');
      o.rect(W - 8, WH - 8, 5, 8, '#e0f2fe');
      o.rect(W - 6, WH - 10, 2, 2, o.frame % 12 < 6 ? '#fde047' : '#ff6ca8');
    },
    drawRest: function (o) {
      var L = o.L, H = o.H;
      var sx = L.loungeX + 5, sy = H - 14;
      // fluffy cloud sofa
      o.rect(sx + 2, sy - 1, 26, 4, '#ffffff');
      o.rect(sx, sy + 2, 30, 6, '#f9a8d4');
      o.rect(sx + 2, sy + 5, 26, 5, '#fbcfe8');
      o.rect(sx - 2, sy + 3, 3, 6, '#f472b6');
      o.rect(sx + 29, sy + 3, 3, 6, '#f472b6');
    },
    drawSeat: function (o, seat, agent) {
      var cx = seat.deskX, y = seat.deskY;
      var isLead = agent && agent.data.kind === 'orchestrator';
      var on = isWorkingOn(agent);
      // heart lamp / pastel monitor
      o.rect(cx + 2, y - 8, 9, 7, '#f472b6');
      o.rect(cx + 3, y - 7, 7, 5, on ? (o.frame % 6 < 3 ? '#fff3b0' : '#fbcfe8') : '#f9a8d4');
      // pastel desk
      o.rect(cx - 11, y - 1, 22, 3, isLead ? '#fcd34d' : '#f9a8d4');
      o.rect(cx - 11, y + 2, 22, 6, isLead ? '#f59e0b' : '#c084fc');
      o.rect(cx - 10, y + 8, 2, 3, '#a855f7');
      o.rect(cx + 8, y + 8, 2, 3, '#a855f7');
      if (agent) { o.rect(cx - 4, y + 4, 8, 2, agent.data.color); }
      if (isLead) { drawLeadFlag(o, cx, y, '#be185d', '#fde047'); }
      drawHands(o, seat, agent);
      drawChatPip(o, cx, y, agent);
    }
  };

  // ----- 6. lab (pocket lab / center) -------------------------------------------------------
  var labTheme = {
    palette: function (dark) {
      return dark
        ? { wall: '#283645', base: '#e05252', floor: '#334252', tile: '#2d3b4a', rug: 'rgba(239,68,68,0.18)', text: '#edf6ff' }
        : { wall: '#e8f1f8', base: '#e05252', floor: '#f4f8fc', tile: '#e6eff7', rug: 'rgba(239,68,68,0.14)', text: '#1e293b' };
    },
    drawRoom: function (o, t) {
      var W = o.W, H = o.H, L = o.L, WH = o.WALL_H;
      o.rect(0, 0, W, WH, t.wall);
      o.rect(0, WH - 2, W, 2, t.base);
      drawCheckerFloor(o, WH, t.floor, t.tile);
      // research status board
      drawCardsOnBoard(o, 5, 3, 32, 11, '#64748b', '#0f172a', '#4ade80', '#38bdf8');
      // capsule display shelf on wall
      var sx = L.loungeX + 4;
      o.rect(sx, 4, 22, 9, '#94a3b8');
      o.rect(sx + 1, 5, 20, 7, '#e2e8f0');
      for (var c = 0; c < 3; c++) {
        var bx = sx + 3 + c * 6;
        o.rect(bx, 6, 4, 2, '#ef4444');
        o.rect(bx, 8, 4, 2, '#ffffff');
        o.rect(bx + 1, 7, 2, 1, '#1e293b');
      }
      // recovery station in lounge
      o.rect(L.loungeX + 2, L.corridor + 6, L.loungeW - 6, H - L.corridor - 10, t.rug);
      o.rect(W - 11, WH - 9, 9, 11, '#cbd5e1');
      o.rect(W - 10, WH - 8, 7, 4, '#38bdf8');
      o.rect(W - 9, WH - 7, 2, 2, o.frame % 10 < 5 ? '#facc15' : '#ef4444');
      o.rect(W - 6, WH - 7, 2, 2, o.frame % 10 < 5 ? '#ef4444' : '#facc15');
    },
    drawRest: function (o) {
      var L = o.L, H = o.H;
      var sx = L.loungeX + 6, sy = H - 14;
      o.rect(sx, sy, 30, 5, '#dc2626');
      o.rect(sx, sy + 5, 30, 5, '#f8fafc');
      o.rect(sx - 2, sy + 3, 3, 7, '#94a3b8');
      o.rect(sx + 29, sy + 3, 3, 7, '#94a3b8');
    },
    drawSeat: function (o, seat, agent) {
      var cx = seat.deskX, y = seat.deskY;
      var isLead = agent && agent.data.kind === 'orchestrator';
      var on = isWorkingOn(agent);
      // analysis terminal + capsule
      o.rect(cx + 2, y - 8, 9, 7, '#475569');
      o.rect(cx + 3, y - 7, 7, 5, on ? (o.frame % 6 < 3 ? '#4ade80' : '#22d3ee') : '#334155');
      o.rect(cx - 9, y - 4, 3, 2, '#ef4444');
      o.rect(cx - 9, y - 2, 3, 1, '#ffffff');
      // clean white/steel lab desk
      o.rect(cx - 11, y - 1, 22, 3, isLead ? '#fca5a5' : '#e2e8f0');
      o.rect(cx - 11, y + 2, 22, 6, isLead ? '#dc2626' : '#94a3b8');
      o.rect(cx - 10, y + 8, 2, 3, '#475569');
      o.rect(cx + 8, y + 8, 2, 3, '#475569');
      if (agent) { o.rect(cx - 4, y + 4, 8, 2, agent.data.color); }
      if (isLead) { drawLeadFlag(o, cx, y, '#1e293b', '#ef4444'); }
      drawHands(o, seat, agent);
      drawChatPip(o, cx, y, agent);
    }
  };

  // ----- 7. arcade (retro game room) --------------------------------------------------------
  var arcadeTheme = {
    palette: function () {
      return { wall: '#1a102b', base: '#ff2e97', floor: '#24153d', tile: '#1e1133', rug: 'rgba(0,245,212,0.16)', text: '#f5ebff' };
    },
    drawRoom: function (o, t) {
      var W = o.W, H = o.H, L = o.L, WH = o.WALL_H;
      o.rect(0, 0, W, WH, t.wall);
      o.rect(0, WH - 2, W, 2, t.base);
      drawCheckerFloor(o, WH, t.floor, t.tile);
      // pixel scoreboard
      drawCardsOnBoard(o, 5, 3, 32, 11, '#00f5d4', '#120821', '#ffe600', '#ff2e97');
      // neon sign bar
      var nx = L.loungeX + 3;
      o.rect(nx, 4, 18, 4, '#2d184d');
      o.rect(nx + 1, 5, 16, 2, o.frame % 12 < 6 ? '#00f5d4' : '#ff2e97');
      // neon rug + arcade cabinet
      o.rect(L.loungeX + 2, L.corridor + 6, L.loungeW - 6, H - L.corridor - 10, t.rug);
      o.rect(W - 11, WH - 11, 9, 14, '#3b1d6b');
      o.rect(W - 10, WH - 10, 7, 2, '#ff2e97');
      o.rect(W - 10, WH - 7, 7, 5, o.frame % 8 < 4 ? '#00f5d4' : '#a855f7');
      o.rect(W - 9, WH - 1, 2, 1, '#ffe600');
      o.rect(W - 6, WH - 1, 2, 1, '#ff2e97');
    },
    drawRest: function (o) {
      var L = o.L, H = o.H;
      var sx = L.loungeX + 6, sy = H - 14;
      // beanbag & retro couch
      o.rect(sx, sy + 1, 13, 8, '#ec4899');
      o.rect(sx + 2, sy, 9, 3, '#f472b6');
      o.rect(sx + 16, sy + 1, 13, 8, '#06b6d4');
      o.rect(sx + 18, sy, 9, 3, '#22d3ee');
    },
    drawSeat: function (o, seat, agent) {
      var cx = seat.deskX, y = seat.deskY;
      var isLead = agent && agent.data.kind === 'orchestrator';
      var on = isWorkingOn(agent);
      // dual RGB split monitor on the right of the desk (keeps character face unobstructed)
      o.rect(cx + 2, y - 8, 10, 7, '#1e1b4b');
      var glowA = on ? (o.frame % 6 < 3 ? '#00f5d4' : '#ff2e97') : '#4c1d95';
      var glowB = on ? (o.frame % 6 < 3 ? '#ff2e97' : '#00f5d4') : '#3b1d6b';
      o.rect(cx + 3, y - 7, 3, 5, glowA);
      o.rect(cx + 8, y - 7, 3, 5, glowB);
      // gaming desk with neon edge
      o.rect(cx - 11, y - 1, 22, 3, '#312e81');
      o.rect(cx - 11, y + 1, 22, 1, isLead ? '#ffe600' : '#00f5d4');
      o.rect(cx - 11, y + 2, 22, 6, '#1e1b4b');
      o.rect(cx - 10, y + 8, 2, 3, '#0f0a24');
      o.rect(cx + 8, y + 8, 2, 3, '#0f0a24');
      if (agent) { o.rect(cx - 4, y + 4, 8, 2, agent.data.color); }
      if (isLead) { drawLeadFlag(o, cx, y, '#00f5d4', '#ffe600'); }
      drawHands(o, seat, agent);
      drawChatPip(o, cx, y, agent);
    }
  };

  window.AgentOfficeThemes = {
    office: officeTheme,
    cafe: cafeTheme,
    camp: campTheme,
    space: spaceTheme,
    pastel: pastelTheme,
    lab: labTheme,
    arcade: arcadeTheme
  };
})();
`;
