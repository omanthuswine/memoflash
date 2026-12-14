/* ================================================================
   VIẾT TAY & GÕ CHỮ THỐNG NHẤT TRÊN CÙNG 1 TRANG GIẤY (notes-ink.js)
   • Viết trực tiếp đè lên văn bản, ảnh, công thức, bảng trên #notePaperSheet
   • Đang ở chế độ Viết tay vẫn gõ chữ (⌨️ Gõ vào trang) & dán Ctrl+V ảnh/chữ bình thường
   • Tự chạm bút cảm ứng (Stylus) là viết ngay; ngón tay cuộn trang (Palm Rejection)
   • Nhận diện tự nắn hình thông minh: Đường thẳng/vuông góc, Mũi tên, Đường tròn/Elip,
     Tam giác đúng 3 đỉnh vẽ, Vuông/Chữ nhật/Thoi, Ngũ giác/Lục giác, Góc vuông/L
   • GoodNotes Study Tape (🩹 Băng che ôn bài – chạm để lật mở/che lại)
   • 3 ô Bút yêu thích chuyển nhanh, Tẩy 3 chế độ, Khoanh vùng Lasso, Laser, Xuất PNG
   ================================================================ */
(() => {
  const $ = id => document.getElementById(id);
  const INK_W = 1000; // Hệ tọa độ chuẩn ngang của trang giấy (dọc giữ đúng tỉ lệ 1:1)
  const COLORS = ['#111827', '#f8fafc', '#2563eb', '#dc2626', '#16a34a', '#9333ea', '#f59e0b'];
  const HL_COLORS = ['#fde047', '#86efac', '#93c5fd', '#f9a8d4', '#fdba74', '#c4b5fd'];
  const SIZES = [2, 4, 7, 13];
  const PALM_KEY = 'memoflash_ink_palm';
  const SNAP_KEY = 'memoflash_ink_snap';
  const FAVS_KEY = 'memoflash_ink_favs';
  const FREE_TYPE_KEY = 'memoflash_note_freetype';

  const DEFAULT_FAVS = [
    { tool: 'fountain', color: '#111827', size: 4 },
    { tool: 'ballpoint', color: '#2563eb', size: 3 },
    { tool: 'highlighter', color: '#fde047', size: 6 },
  ];

  let curMode = 'text'; // 'text' | 'ink'
  let inkVisible = true;
  let freeType = (() => { try { return localStorage.getItem(FREE_TYPE_KEY) !== '0'; } catch { return true; } })();
  let typingPassthrough = false; // đang bấm "⌨️ Gõ vào trang" khi mở thanh viết tay
  let curTool = 'fountain'; // fountain | ballpoint | pencil | highlighter | eraser | shape | lasso | text | tape | laser
  let curColor = '#111827';
  let curSize = 4;
  let eraserMode = 'stroke'; // stroke | partial | highlighter
  let shapeType = 'arrow'; // line | arrow | rect | ellipse | triangle | axis
  let palmReject = (() => { try { return localStorage.getItem(PALM_KEY) !== '0'; } catch { return true; } })();
  let autoSnap = (() => { try { return localStorage.getItem(SNAP_KEY) !== '0'; } catch { return true; } })();
  let favPens = (() => {
    try {
      const f = JSON.parse(localStorage.getItem(FAVS_KEY) || 'null');
      return Array.isArray(f) && f.length === 3 ? f : DEFAULT_FAVS.map(x => ({ ...x }));
    } catch { return DEFAULT_FAVS.map(x => ({ ...x })); }
  })();

  let activeNoteId = '';
  let dirtyNoteId = '';
  let saveTimer = 0;
  const historyMap = new Map(); // noteId -> { undo: string[], redo: string[] }

  let drawing = null; // { kind: 'stroke'|'shape'|'erase'|'lasso'|'tape'|'laser', ... }
  let activePointers = new Map();
  let pinchState = null;
  let panState = null;
  let holdSnapTimer = 0;
  let selection = { strokeIds: new Set(), textIds: new Set(), box: null };
  let lassoDrag = null;
  let laserTrail = [];
  let laserRaf = 0;
  let editingTextId = '';

  const uidShort = (pfx = 's') => pfx + '_' + Math.random().toString(36).slice(2, 9);
  const round1 = n => Math.round(n * 10) / 10;
  const round2 = n => Math.round(n * 100) / 100;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const clone = obj => JSON.parse(JSON.stringify(obj));

  const bridge = () => window.notesCoreBridge;
  const activeNote = () => bridge()?.getActiveNote?.() || null;

  function ensureUnifiedInk(note) {
    if (!note) return null;
    if (!note.ink || typeof note.ink !== 'object') {
      note.ink = { strokes: [], texts: [], minHeight: 0 };
    }
    if (!Array.isArray(note.ink.strokes)) note.ink.strokes = [];
    if (!Array.isArray(note.ink.texts)) note.ink.texts = [];
    if (typeof note.ink.minHeight !== 'number') note.ink.minHeight = 0;

    // Chuyển dữ liệu cũ từ inkPages (nếu có) sang nền giấy thống nhất một lần
    if (Array.isArray(note.inkPages) && note.inkPages.length) {
      let migrated = false;
      note.inkPages.forEach((pg, idx) => {
        const yOff = idx * 1400;
        const sc = INK_W / (pg.w || 1200);
        (pg.strokes || []).forEach(s => {
          const copy = clone(s);
          if (copy.kind === 'shape') {
            copy.x1 = round1((copy.x1 || 0) * sc); copy.y1 = round1((copy.y1 || 0) * sc + yOff);
            copy.x2 = round1((copy.x2 || 0) * sc); copy.y2 = round1((copy.y2 || 0) * sc + yOff);
          } else if (Array.isArray(copy.pts)) {
            copy.pts = copy.pts.map(p => [round1(p[0] * sc), round1(p[1] * sc + yOff), p[2] ?? 0.5]);
          }
          note.ink.strokes.push(copy);
          migrated = true;
        });
        (pg.texts || []).forEach(t => {
          note.ink.texts.push({ ...clone(t), x: round1(t.x * sc), y: round1(t.y * sc + yOff), size: Math.round((t.size || 20) * sc) });
          migrated = true;
        });
        if (!note.paperPattern && pg.template && pg.template !== 'blank') note.paperPattern = pg.template;
      });
      note.inkPages = [];
      if (migrated) saveDB?.();
    }
    return note.ink;
  }

  function curInk() {
    const n = activeNote();
    return n ? ensureUnifiedInk(n) : null;
  }

  function sheetMetrics() {
    const sheet = $('notePaperSheet');
    const w = sheet?.offsetWidth || 820;
    const h = sheet?.offsetHeight || sheet?.scrollHeight || 1123;
    const scale = w / INK_W;
    return { sheet, w, h, scale, logH: h / (scale || 1) };
  }

  function getInkBottomPx() {
    const ink = curInk();
    if (!ink) return 0;
    let maxY = ink.minHeight || 0;
    for (const s of ink.strokes) {
      if (s.kind === 'shape' || s.kind === 'tape') {
        maxY = Math.max(maxY, s.y1 || 0, s.y2 || 0);
        if (Array.isArray(s.pts)) s.pts.forEach(p => { if (p[1] > maxY) maxY = p[1]; });
      } else if (Array.isArray(s.pts)) {
        s.pts.forEach(p => { if (p[1] > maxY) maxY = p[1]; });
      }
    }
    for (const t of ink.texts) {
      maxY = Math.max(maxY, (t.y || 0) + (t.size || 20) * 2);
    }
    if (!maxY) return 0;
    const sheet = $('notePaperSheet');
    const scale = (sheet?.offsetWidth || 820) / INK_W;
    return (maxY + 120) * scale;
  }

  // ── Toán học hình học & Nén nét vẽ ───────────────────────────────
  function ptLineDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    if (!lenSq) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq, 0, 1);
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  }

  function rdp(pts, tol) {
    if (pts.length <= 2) return pts;
    let maxD = 0, idx = 0;
    const end = pts.length - 1;
    for (let i = 1; i < end; i++) {
      const d = ptLineDist(pts[i], pts[0], pts[end]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol) {
      return [...rdp(pts.slice(0, idx + 1), tol).slice(0, -1), ...rdp(pts.slice(idx), tol)];
    }
    return [pts[0], pts[end]];
  }

  function simplifyPoints(pts, tol = 0.45) {
    const base = (pts || []).map(p => [round1(p[0]), round1(p[1]), round2(p[2] ?? 0.5)]);
    if (base.length <= 3) return base;
    return rdp(base, tol);
  }

  function resamplePoints(pts, count = 48) {
    if (!pts || pts.length <= 2) return pts || [];
    const cum = [0];
    for (let i = 1; i < pts.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    }
    const total = cum[cum.length - 1];
    if (total < 1) return [pts[0]];
    const out = [pts[0]];
    let j = 1;
    for (let k = 1; k < count - 1; k++) {
      const target = (k / (count - 1)) * total;
      while (j < cum.length - 1 && cum[j] < target) j++;
      const prevL = cum[j - 1], segL = (cum[j] - prevL) || 1;
      const t = clamp((target - prevL) / segL, 0, 1);
      out.push([
        pts[j - 1][0] + (pts[j][0] - pts[j - 1][0]) * t,
        pts[j - 1][1] + (pts[j][1] - pts[j - 1][1]) * t,
        pts[j - 1][2] ?? 0.5,
      ]);
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  function snapAxisLine(x1, y1, x2, y2, degTol = 7) {
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1) return [x1, y1, x2, y2];
    const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
    const absA = Math.abs(ang);
    if (absA <= degTol || Math.abs(absA - 180) <= degTol) {
      return [round1(x1), round1(y1), round1(x2), round1(y1)];
    }
    if (Math.abs(absA - 90) <= degTol) {
      return [round1(x1), round1(y1), round1(x1), round1(y2)];
    }
    for (const target of [45, 135, -45, -135]) {
      if (Math.abs(ang - target) <= degTol) {
        const s = Math.max(Math.abs(dx), Math.abs(dy));
        return [round1(x1), round1(y1), round1(x1 + Math.sign(dx || 1) * s), round1(y1 + Math.sign(dy || 1) * s)];
      }
    }
    return [round1(x1), round1(y1), round1(x2), round1(y2)];
  }

  function cleanPolygonVertices(loopPts, tol, minEdgeLen) {
    // Bắt đầu từ điểm xa tâm nhất để không cắt đứt ngay giữa 1 cạnh
    let cx = 0, cy = 0;
    loopPts.forEach(p => { cx += p[0]; cy += p[1]; });
    cx /= loopPts.length; cy /= loopPts.length;
    let farIdx = 0, maxD = -1;
    loopPts.forEach((p, i) => {
      const d = Math.hypot(p[0] - cx, p[1] - cy);
      if (d > maxD) { maxD = d; farIdx = i; }
    });
    const rot = [...loopPts.slice(farIdx), ...loopPts.slice(0, farIdx), loopPts[farIdx]];
    let verts = rdp(rot, tol);
    if (verts.length > 2 && Math.hypot(verts[0][0] - verts[verts.length - 1][0], verts[0][1] - verts[verts.length - 1][1]) < minEdgeLen * 1.2) {
      verts.pop();
    }
    // Gộp đỉnh gần nhau hoặc góc bẹt gần 180°
    let changed = true;
    while (changed && verts.length > 3) {
      changed = false;
      for (let i = 0; i < verts.length; i++) {
        const a = verts[(i - 1 + verts.length) % verts.length];
        const b = verts[i];
        const c = verts[(i + 1) % verts.length];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < minEdgeLen || ptLineDist(b, a, c) < tol * 0.72) {
          verts.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
    return verts.map(v => [round1(v[0]), round1(v[1])]);
  }

  // ── Bộ nhận diện hình thông minh ─────────────────────────────────
  function detectAutoShape(rawPts) {
    if (!Array.isArray(rawPts) || rawPts.length < 4) return null;
    const pts = resamplePoints(rawPts, 48);
    const p0 = pts[0], pEnd = pts[pts.length - 1];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, pathLen = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x, y] = pts[i];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (i > 0) pathLen += Math.hypot(x - pts[i - 1][0], y - pts[i - 1][1]);
    }
    const w = maxX - minX, h = maxY - minY;
    const diag = Math.hypot(w, h);
    if (diag < 24 || pathLen < 24) return null;

    const dEnds = Math.hypot(pEnd[0] - p0[0], pEnd[1] - p0[1]);

    // 1. Đường thẳng + tự căn ngang/dọc/chéo 45°
    let maxDev = 0;
    for (let i = 1; i < pts.length - 1; i++) maxDev = Math.max(maxDev, ptLineDist(pts[i], p0, pEnd));
    if (dEnds >= 24 && maxDev / dEnds < 0.088 && pathLen < dEnds * 1.28) {
      const [sx1, sy1, sx2, sy2] = snapAxisLine(p0[0], p0[1], pEnd[0], pEnd[1]);
      return { kind: 'shape', shape: 'line', x1: sx1, y1: sy1, x2: sx2, y2: sy2 };
    }

    // 2. Mũi tên 1 nét (tìm đỉnh xa nhất dọc theo trục thân + có móc ngoặt ngược ở cuối)
    for (let k = Math.floor(pts.length * 0.55); k <= Math.floor(pts.length * 0.88); k++) {
      const cand = pts[k];
      const baseLen = Math.hypot(cand[0] - p0[0], cand[1] - p0[1]);
      if (baseLen < Math.max(28, pathLen * 0.42)) continue;
      let shaftDev = 0;
      for (let i = 1; i < k; i++) shaftDev = Math.max(shaftDev, ptLineDist(pts[i], p0, cand));
      if (shaftDev / baseLen > 0.09) continue;

      const ux0 = (cand[0] - p0[0]) / baseLen, uy0 = (cand[1] - p0[1]) / baseLen;
      // Tìm đỉnh mũi tên thực sự (chiếu xa nhất dọc theo hướng thân trong rawPts)
      let tipIdx = 0, bestProj = -Infinity;
      for (let i = Math.floor(rawPts.length * 0.3); i < rawPts.length; i++) {
        const proj = (rawPts[i][0] - p0[0]) * ux0 + (rawPts[i][1] - p0[1]) * uy0;
        if (proj > bestProj) { bestProj = proj; tipIdx = i; }
      }
      const tip = rawPts[tipIdx] || cand;
      const shaftLen = Math.hypot(tip[0] - p0[0], tip[1] - p0[1]);
      if (shaftLen < 28) continue;
      let rawDev = 0;
      for (let i = 1; i < tipIdx; i++) rawDev = Math.max(rawDev, ptLineDist(rawPts[i], p0, tip));
      if (rawDev / shaftLen > 0.09) continue;

      const ux = (tip[0] - p0[0]) / shaftLen, uy = (tip[1] - p0[1]) / shaftLen;
      let maxTail = 0, hasBackHook = false;
      for (let i = tipIdx + 1; i < rawPts.length; i++) {
        const vx = rawPts[i][0] - tip[0], vy = rawPts[i][1] - tip[1];
        const d = Math.hypot(vx, vy);
        if (d > maxTail) maxTail = d;
        if (d > 6 && (vx * ux + vy * uy) / d < -0.22) hasBackHook = true;
      }
      if (hasBackHook && maxTail >= 8 && maxTail <= shaftLen * 0.55) {
        const [sx1, sy1, sx2, sy2] = snapAxisLine(p0[0], p0[1], tip[0], tip[1]);
        return { kind: 'shape', shape: 'arrow', x1: sx1, y1: sy1, x2: sx2, y2: sy2 };
      }
    }

    // 3. Hình khép kín (Tròn / Elip / Tam giác 3 đỉnh thực / Vuông / Chữ nhật / Thoi / Đa giác 5-6 cạnh)
    if (dEnds <= Math.max(58, diag * 0.36) && w >= 18 && h >= 18) {
      const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
      const rx = w / 2, ry = h / 2;
      const radii = pts.map(p => Math.hypot((p[0] - cx) / rx, (p[1] - cy) / ry));
      const meanR = radii.reduce((a, b) => a + b, 0) / radii.length;
      const relStd = Math.sqrt(radii.reduce((a, r) => a + (r - meanR) ** 2, 0) / radii.length) / (meanR || 1);

      const verts = cleanPolygonVertices(pts, Math.max(8, diag * 0.068), Math.max(12, diag * 0.12));
      let polyDev = 0;
      if (verts.length >= 3) {
        for (const p of pts) {
          let best = Infinity;
          for (let i = 0; i < verts.length; i++) best = Math.min(best, ptLineDist(p, verts[i], verts[(i + 1) % verts.length]));
          if (best > polyDev) polyDev = best;
        }
      }
      const sharpPolyFit =
        (verts.length >= 3 && verts.length <= 4 && polyDev < Math.max(8, diag * 0.055)) ||
        (verts.length >= 5 && verts.length <= 6 && polyDev < Math.max(5, diag * 0.035));

      if (!sharpPolyFit && (relStd < 0.165 || (relStd < 0.21 && verts.length >= 5))) {
        const ar = rx / (ry || 1);
        if (ar >= 0.82 && ar <= 1.22) {
          const r = (w + h) / 4;
          return { kind: 'shape', shape: 'ellipse', x1: round1(cx - r), y1: round1(cy - r), x2: round1(cx + r), y2: round1(cy + r) };
        }
        return { kind: 'shape', shape: 'ellipse', x1: round1(minX), y1: round1(minY), x2: round1(maxX), y2: round1(maxY) };
      }

      if (verts.length === 3) {
        return { kind: 'shape', shape: 'polygon', pts: verts };
      }

      if (verts.length === 4) {
        const axisAligned = verts.every((v, i) => {
          const nx = verts[(i + 1) % 4];
          const ang = Math.abs((Math.atan2(nx[1] - v[1], nx[0] - v[0]) * 180) / Math.PI);
          return ang <= 16 || Math.abs(ang - 90) <= 16 || Math.abs(ang - 180) <= 16;
        });
        if (axisAligned) {
          const ar = w / (h || 1);
          if (ar >= 0.85 && ar <= 1.15) {
            const side = (w + h) / 2;
            return { kind: 'shape', shape: 'rect', x1: round1(cx - side / 2), y1: round1(cy - side / 2), x2: round1(cx + side / 2), y2: round1(cy + side / 2) };
          }
          return { kind: 'shape', shape: 'rect', x1: round1(minX), y1: round1(minY), x2: round1(maxX), y2: round1(maxY) };
        }
        return { kind: 'shape', shape: 'polygon', pts: verts };
      }

      if ((verts.length === 5 || verts.length === 6) && polyDev < Math.max(12, diag * 0.068)) {
        return { kind: 'shape', shape: 'polygon', pts: verts };
      }
    }

    // 4. Đường gấp khúc 2 đoạn (góc vuông L / chữ V)
    if (dEnds > Math.max(30, diag * 0.3)) {
      const openVerts = rdp(pts, Math.max(8, diag * 0.065));
      if (openVerts.length === 3) {
        const [a, b, c] = openVerts;
        const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
        if (l1 >= 22 && l2 >= 22) {
          const [, , bx, by] = snapAxisLine(a[0], a[1], b[0], b[1]);
          const [, , cx2, cy2] = snapAxisLine(bx, by, c[0], c[1]);
          return { kind: 'shape', shape: 'polyline', pts: [[round1(a[0]), round1(a[1])], [bx, by], [cx2, cy2]] };
        }
      }
    }

    return null;
  }

  // ── Lịch sử Undo / Redo ──────────────────────────────────────────
  function histFor(noteId) {
    if (!noteId) return { undo: [], redo: [] };
    let h = historyMap.get(noteId);
    if (!h) { h = { undo: [], redo: [] }; historyMap.set(noteId, h); }
    return h;
  }

  function pushUndoSnapshot(note) {
    const ink = ensureUnifiedInk(note);
    if (!ink) return;
    const h = histFor(note.id);
    h.undo.push(JSON.stringify(ink));
    if (h.undo.length > 60) h.undo.shift();
    h.redo = [];
    updateToolbarButtons();
  }

  function undo() {
    const note = activeNote();
    const ink = curInk();
    if (!note || !ink) return false;
    const h = histFor(note.id);
    if (!h.undo.length) return false;
    h.redo.push(JSON.stringify(ink));
    note.ink = JSON.parse(h.undo.pop());
    clearSelection();
    redrawAll();
    scheduleSave();
    return true;
  }

  function redo() {
    const note = activeNote();
    const ink = curInk();
    if (!note || !ink) return false;
    const h = histFor(note.id);
    if (!h.redo.length) return false;
    h.undo.push(JSON.stringify(ink));
    note.ink = JSON.parse(h.redo.pop());
    clearSelection();
    redrawAll();
    scheduleSave();
    return true;
  }

  // ── Tẩy thông minh (Cả nét / Từng phần / Chỉ dạ quang) ──────────
  function shapeHitsCircle(s, cx, cy, r) {
    if (s.kind === 'tape') {
      return ptLineDist([cx, cy], [s.x1, s.y1], [s.x2, s.y2]) <= r + (s.thickness || 26) / 2;
    }
    if (s.shape === 'polygon' || s.shape === 'polyline') {
      const pts = s.pts || [];
      const n = s.shape === 'polygon' ? pts.length : Math.max(0, pts.length - 1);
      for (let i = 0; i < n; i++) {
        if (ptLineDist([cx, cy], pts[i], pts[(i + 1) % pts.length]) <= r + (s.size || 4) / 2) return true;
      }
      return false;
    }
    if (s.shape === 'line' || s.shape === 'arrow') {
      return ptLineDist([cx, cy], [s.x1, s.y1], [s.x2, s.y2]) <= r + (s.size || 3) / 2;
    }
    const minX = Math.min(s.x1, s.x2) - r, maxX = Math.max(s.x1, s.x2) + r;
    const minY = Math.min(s.y1, s.y2) - r, maxY = Math.max(s.y1, s.y2) + r;
    if (cx < minX || cx > maxX || cy < minY || cy > maxY) return false;
    if (s.shape === 'rect') {
      const lx = Math.min(s.x1, s.x2), rx = Math.max(s.x1, s.x2), ty = Math.min(s.y1, s.y2), by = Math.max(s.y1, s.y2);
      return Math.abs(cx - lx) <= r || Math.abs(cx - rx) <= r || Math.abs(cy - ty) <= r || Math.abs(cy - by) <= r;
    }
    return true;
  }

  function strokeHitsCircle(s, cx, cy, r) {
    if (s.kind === 'shape' || s.kind === 'tape') return shapeHitsCircle(s, cx, cy, r);
    const pts = s.pts || [];
    const hitR = r + (s.size || 4) / 2;
    for (let i = 0; i < pts.length; i++) {
      if (Math.hypot(pts[i][0] - cx, pts[i][1] - cy) <= hitR) return true;
      if (i > 0 && ptLineDist([cx, cy], pts[i - 1], pts[i]) <= hitR) return true;
    }
    return false;
  }

  function eraseAt(ink, x, y, radius, mode = eraserMode) {
    if (!ink || !Array.isArray(ink.strokes)) return false;
    let changed = false;
    const next = [];
    for (const s of ink.strokes) {
      if (mode === 'highlighter' && s.tool !== 'highlighter') {
        next.push(s);
        continue;
      }
      if (!strokeHitsCircle(s, x, y, radius)) {
        next.push(s);
        continue;
      }
      changed = true;
      if (mode === 'partial' && s.kind === 'stroke') {
        const hitR = radius + (s.size || 4) / 2;
        const dense = [];
        const src = s.pts || [];
        for (let i = 0; i < src.length; i++) {
          const p = src[i];
          if (i > 0) {
            const prev = src[i - 1];
            const steps = Math.ceil(Math.hypot(p[0] - prev[0], p[1] - prev[1]) / 5);
            for (let k = 1; k < steps; k++) {
              const t = k / steps;
              dense.push([round1(prev[0] + (p[0] - prev[0]) * t), round1(prev[1] + (p[1] - prev[1]) * t), round2((prev[2] ?? 0.5) + ((p[2] ?? 0.5) - (prev[2] ?? 0.5)) * t)]);
            }
          }
          dense.push(p);
        }
        let run = [];
        for (const p of dense) {
          if (Math.hypot(p[0] - x, p[1] - y) <= hitR) {
            if (run.length >= 2) next.push({ ...s, id: uidShort('s'), pts: simplifyPoints(run, 0.35) });
            run = [];
          } else {
            run.push(p);
          }
        }
        if (run.length >= 2) next.push({ ...s, id: uidShort('s'), pts: simplifyPoints(run, 0.35) });
      }
    }
    if (changed) ink.strokes = next;
    return changed;
  }

  // ── Lasso Selection & Transform ──────────────────────────────────
  function pointInPoly(x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      const hit = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi);
      if (hit) inside = !inside;
    }
    return inside;
  }

  function computeSelectionBox(ink, sel) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const expand = (x, y) => {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    };
    (ink.strokes || []).forEach(s => {
      if (!sel.strokeIds.has(s.id)) return;
      if (s.shape === 'polygon' || s.shape === 'polyline') (s.pts || []).forEach(p => expand(p[0], p[1]));
      else if (s.kind === 'shape' || s.kind === 'tape') { expand(s.x1, s.y1); expand(s.x2, s.y2); }
      else (s.pts || []).forEach(p => expand(p[0], p[1]));
    });
    (ink.texts || []).forEach(t => {
      if (!sel.textIds.has(t.id)) return;
      const w = clamp(t.w || 260, 80, INK_W);
      expand(t.x, t.y); expand(t.x + w, t.y + (t.size || 16) * 2.2);
    });
    return minX < Infinity ? { minX: minX - 10, minY: minY - 10, maxX: maxX + 10, maxY: maxY + 10 } : null;
  }

  function selectByLasso(ink, poly) {
    const strokeIds = new Set(), textIds = new Set();
    if (!ink || !Array.isArray(poly) || poly.length < 3) return { strokeIds, textIds, box: null };
    (ink.strokes || []).forEach(s => {
      if (s.shape === 'polygon' || s.shape === 'polyline') {
        if ((s.pts || []).some(p => pointInPoly(p[0], p[1], poly))) strokeIds.add(s.id);
      } else if (s.kind === 'shape' || s.kind === 'tape') {
        const cx = (s.x1 + s.x2) / 2, cy = (s.y1 + s.y2) / 2;
        if (pointInPoly(s.x1, s.y1, poly) || pointInPoly(s.x2, s.y2, poly) || pointInPoly(cx, cy, poly)) strokeIds.add(s.id);
      } else if ((s.pts || []).some(p => pointInPoly(p[0], p[1], poly))) {
        strokeIds.add(s.id);
      }
    });
    (ink.texts || []).forEach(t => {
      if (pointInPoly(t.x + 18, t.y + 10, poly)) textIds.add(t.id);
    });
    const sel = { strokeIds, textIds };
    sel.box = computeSelectionBox(ink, sel);
    return sel;
  }

  function applyLassoAction(ink, sel, action, param) {
    if (!ink || (!sel.strokeIds.size && !sel.textIds.size)) return false;
    if (action === 'move') {
      const { dx = 0, dy = 0 } = param || {};
      (ink.strokes || []).forEach(s => {
        if (!sel.strokeIds.has(s.id)) return;
        if (s.shape === 'polygon' || s.shape === 'polyline') (s.pts || []).forEach(p => { p[0] = round1(p[0] + dx); p[1] = round1(p[1] + dy); });
        else if (s.kind === 'shape' || s.kind === 'tape') { s.x1 = round1(s.x1 + dx); s.y1 = round1(s.y1 + dy); s.x2 = round1(s.x2 + dx); s.y2 = round1(s.y2 + dy); }
        else (s.pts || []).forEach(p => { p[0] = round1(p[0] + dx); p[1] = round1(p[1] + dy); });
      });
      (ink.texts || []).forEach(t => {
        if (!sel.textIds.has(t.id)) return;
        t.x = round1(t.x + dx); t.y = round1(t.y + dy);
      });
      sel.box = computeSelectionBox(ink, sel);
      return true;
    }
    if (action === 'scale') {
      const factor = Number(param) || 1;
      const box = sel.box || computeSelectionBox(ink, sel);
      if (!box) return false;
      const cx = (box.minX + box.maxX) / 2, cy = (box.minY + box.maxY) / 2;
      (ink.strokes || []).forEach(s => {
        if (!sel.strokeIds.has(s.id)) return;
        if (s.shape === 'polygon' || s.shape === 'polyline') {
          (s.pts || []).forEach(p => { p[0] = round1(cx + (p[0] - cx) * factor); p[1] = round1(cy + (p[1] - cy) * factor); });
        } else if (s.kind === 'shape' || s.kind === 'tape') {
          s.x1 = round1(cx + (s.x1 - cx) * factor); s.y1 = round1(cy + (s.y1 - cy) * factor);
          s.x2 = round1(cx + (s.x2 - cx) * factor); s.y2 = round1(cy + (s.y2 - cy) * factor);
        } else {
          (s.pts || []).forEach(p => { p[0] = round1(cx + (p[0] - cx) * factor); p[1] = round1(cy + (p[1] - cy) * factor); });
        }
      });
      (ink.texts || []).forEach(t => {
        if (!sel.textIds.has(t.id)) return;
        t.x = round1(cx + (t.x - cx) * factor);
        t.y = round1(cy + (t.y - cy) * factor);
        t.size = clamp(Math.round((t.size || 20) * factor), 12, 84);
      });
      sel.box = computeSelectionBox(ink, sel);
      return true;
    }
    if (action === 'recolor') {
      const color = String(param || curColor);
      (ink.strokes || []).forEach(s => { if (sel.strokeIds.has(s.id)) s.color = color; });
      (ink.texts || []).forEach(t => { if (sel.textIds.has(t.id)) t.color = color; });
      return true;
    }
    if (action === 'duplicate') {
      const nextS = new Set(), nextT = new Set();
      (ink.strokes || []).slice().forEach(s => {
        if (!sel.strokeIds.has(s.id)) return;
        const copy = { ...clone(s), id: uidShort('s') };
        if (copy.shape === 'polygon' || copy.shape === 'polyline') (copy.pts || []).forEach(p => { p[0] += 24; p[1] += 24; });
        else if (copy.kind === 'shape' || copy.kind === 'tape') { copy.x1 += 24; copy.y1 += 24; copy.x2 += 24; copy.y2 += 24; }
        else (copy.pts || []).forEach(p => { p[0] += 24; p[1] += 24; });
        ink.strokes.push(copy);
        nextS.add(copy.id);
      });
      (ink.texts || []).slice().forEach(t => {
        if (!sel.textIds.has(t.id)) return;
        const copy = { ...clone(t), id: uidShort('t'), x: t.x + 24, y: t.y + 24 };
        ink.texts.push(copy);
        nextT.add(copy.id);
      });
      sel.strokeIds = nextS;
      sel.textIds = nextT;
      sel.box = computeSelectionBox(ink, sel);
      return true;
    }
    if (action === 'delete') {
      ink.strokes = (ink.strokes || []).filter(s => !sel.strokeIds.has(s.id));
      ink.texts = (ink.texts || []).filter(t => !sel.textIds.has(t.id));
      sel.strokeIds.clear();
      sel.textIds.clear();
      sel.box = null;
      return true;
    }
    return false;
  }

  function clearSelection() {
    selection = { strokeIds: new Set(), textIds: new Set(), box: null };
    updateLassoBar();
  }

  // ── Render nét viết, hình khối, băng che & hộp chữ lên trang thống nhất ──
  function drawTape(ctx, s) {
    const dx = s.x2 - s.x1, dy = s.y2 - s.y1;
    const len = Math.hypot(dx, dy);
    if (len < 6) return;
    const ang = Math.atan2(dy, dx);
    const thick = s.thickness || 26;
    ctx.save();
    ctx.translate(s.x1, s.y1);
    ctx.rotate(ang);
    if (s.revealed) {
      ctx.globalAlpha = 0.24;
      ctx.strokeStyle = s.color || '#f59e0b';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(0, -thick / 2, len, thick);
    } else {
      ctx.fillStyle = s.color || '#f59e0b';
      ctx.globalAlpha = 0.92;
      ctx.fillRect(0, -thick / 2, len, thick);
      ctx.strokeStyle = 'rgba(255,255,255,0.42)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let x = 8; x < len - 4; x += 14) {
        ctx.moveTo(x, -thick / 2 + 2);
        ctx.lineTo(x - 6, thick / 2 - 2);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawStrokePath(ctx, s, darkPaper) {
    if (s.kind === 'tape') { drawTape(ctx, s); return; }
    if (s.kind === 'shape') { drawShape(ctx, s); return; }
    const pts = s.pts || [];
    if (!pts.length) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = s.color || '#111827';
    ctx.fillStyle = s.color || '#111827';

    if (s.tool === 'highlighter') {
      ctx.globalAlpha = 0.34;
      ctx.globalCompositeOperation = darkPaper ? 'screen' : 'multiply';
      ctx.lineWidth = Math.max(11, (s.size || 4) * 3.4);
      ctx.lineCap = 'square';
    } else if (s.tool === 'pencil') {
      ctx.globalAlpha = 0.72;
      ctx.lineWidth = Math.max(1.2, (s.size || 4) * 0.85);
      ctx.setLineDash([2.4, 1.2]);
    } else if (s.tool === 'fountain' && pts.length > 1) {
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const pMid = ((a[2] ?? 0.5) + (b[2] ?? 0.5)) / 2;
        ctx.lineWidth = Math.max(1, (s.size || 4) * (0.45 + pMid * 1.15));
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
      }
      ctx.restore();
      return;
    } else {
      ctx.lineWidth = s.size || 4;
    }

    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0][0], pts[0][1], Math.max(1, ctx.lineWidth / 2), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2;
      const my = (pts[i][1] + pts[i + 1][1]) / 2;
      ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    }
    ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    ctx.stroke();
    ctx.restore();
  }

  function drawArrowHead(ctx, x1, y1, x2, y2, size) {
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const len = clamp(size * 3.8, 11, 24);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - len * Math.cos(ang - 0.42), y2 - len * Math.sin(ang - 0.42));
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - len * Math.cos(ang + 0.42), y2 - len * Math.sin(ang + 0.42));
    ctx.stroke();
  }

  function drawShape(ctx, s) {
    ctx.save();
    ctx.strokeStyle = s.color || '#111827';
    ctx.lineWidth = s.size || 4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if ((s.shape === 'polygon' || s.shape === 'polyline') && Array.isArray(s.pts) && s.pts.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(s.pts[0][0], s.pts[0][1]);
      for (let i = 1; i < s.pts.length; i++) ctx.lineTo(s.pts[i][0], s.pts[i][1]);
      if (s.shape === 'polygon') ctx.closePath();
      ctx.stroke();
      ctx.restore();
      return;
    }

    const { x1, y1, x2, y2 } = s;
    const minX = Math.min(x1, x2), maxX = Math.max(x1, x2);
    const minY = Math.min(y1, y2), maxY = Math.max(y1, y2);
    const w = maxX - minX, h = maxY - minY;

    if (s.shape === 'line') {
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    } else if (s.shape === 'arrow') {
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      drawArrowHead(ctx, x1, y1, x2, y2, ctx.lineWidth);
    } else if (s.shape === 'rect') {
      ctx.strokeRect(minX, minY, w, h);
    } else if (s.shape === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse((minX + maxX) / 2, (minY + maxY) / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (s.shape === 'triangle') {
      ctx.beginPath();
      ctx.moveTo((minX + maxX) / 2, minY);
      ctx.lineTo(maxX, maxY);
      ctx.lineTo(minX, maxY);
      ctx.closePath();
      ctx.stroke();
    } else if (s.shape === 'axis') {
      const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
      ctx.beginPath();
      ctx.moveTo(minX, cy); ctx.lineTo(maxX, cy);
      ctx.moveTo(cx, maxY); ctx.lineTo(cx, minY);
      ctx.stroke();
      drawArrowHead(ctx, minX, cy, maxX, cy, ctx.lineWidth * 0.85);
      drawArrowHead(ctx, cx, maxY, cx, minY, ctx.lineWidth * 0.85);
      ctx.lineWidth = Math.max(1.2, ctx.lineWidth * 0.6);
      ctx.beginPath();
      for (let t = 32; t < w / 2 - 12; t += 32) {
        ctx.moveTo(cx + t, cy - 4); ctx.lineTo(cx + t, cy + 4);
        ctx.moveTo(cx - t, cy - 4); ctx.lineTo(cx - t, cy + 4);
      }
      for (let t = 32; t < h / 2 - 12; t += 32) {
        ctx.moveTo(cx - 4, cy - t); ctx.lineTo(cx + 4, cy - t);
        ctx.moveTo(cx - 4, cy + t); ctx.lineTo(cx + 4, cy + t);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  function syncCanvasSize() {
    const main = $('inkMainCanvas');
    const live = $('inkLiveCanvas');
    const overlay = $('noteInkOverlay');
    if (!main || !live || !overlay) return;
    const { w, h, scale } = sheetMetrics();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.max(1, Math.round(w * dpr));
    const targetH = Math.max(1, Math.round(h * dpr));
    if (main.width !== targetW || main.height !== targetH || live.width !== targetW || live.height !== targetH) {
      main.width = targetW; main.height = targetH;
      live.width = targetW; live.height = targetH;
      redrawMain();
      redrawLive();
    } else if (!main._lastScale || Math.abs(main._lastScale - scale) > 0.01) {
      redrawMain();
      redrawLive();
    }
    main._lastScale = scale;
  }

  function redrawMain() {
    const ink = curInk();
    const note = activeNote();
    const main = $('inkMainCanvas');
    if (!ink || !note || !main) return;
    const { w, h, scale } = sheetMetrics();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.max(1, Math.round(w * dpr));
    const targetH = Math.max(1, Math.round(h * dpr));
    if (main.width !== targetW) main.width = targetW;
    if (main.height !== targetH) main.height = targetH;

    const ctx = main.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, main.width, main.height);
    if (!inkVisible) { ctx.restore(); return; }

    ctx.scale(dpr * scale, dpr * scale);
    const darkPaper = note.paperTheme === 'dark';

    // Dạ quang nằm dưới nét mực; Băng che ôn bài nằm trên cùng
    (ink.strokes || []).forEach(s => { if (s.tool === 'highlighter') drawStrokePath(ctx, s, darkPaper); });
    (ink.strokes || []).forEach(s => { if (s.tool !== 'highlighter' && s.kind !== 'tape') drawStrokePath(ctx, s, darkPaper); });
    (ink.strokes || []).forEach(s => { if (s.kind === 'tape') drawStrokePath(ctx, s, darkPaper); });

    // Bôi xóa toàn bộ chữ canvas ở layer vẽ tay — nay hiển thị qua #inkTextOverlay để gõ & chọn mượt như Word/OneNote
    ctx.restore();
    renderTextBoxes();
  }

  function redrawLive() {
    const note = activeNote();
    const live = $('inkLiveCanvas');
    if (!note || !live) return;
    const { w, h, scale } = sheetMetrics();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.max(1, Math.round(w * dpr));
    const targetH = Math.max(1, Math.round(h * dpr));
    if (live.width !== targetW) live.width = targetW;
    if (live.height !== targetH) live.height = targetH;

    const ctx = live.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, live.width, live.height);
    if (!inkVisible) { ctx.restore(); return; }
    ctx.scale(dpr * scale, dpr * scale);

    const darkPaper = note.paperTheme === 'dark';
    if (drawing) {
      if (drawing.kind === 'stroke') drawStrokePath(ctx, drawing.stroke, darkPaper);
      else if (drawing.kind === 'shape') drawShape(ctx, drawing.shape);
      else if (drawing.kind === 'tape') drawTape(ctx, drawing.tape);
      else if (drawing.kind === 'lasso' && drawing.poly.length > 1) {
        ctx.save();
        ctx.strokeStyle = '#7c6ff7';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([8, 6]);
        ctx.fillStyle = 'rgba(124, 111, 247, 0.08)';
        ctx.beginPath();
        ctx.moveTo(drawing.poly[0][0], drawing.poly[0][1]);
        for (let i = 1; i < drawing.poly.length; i++) ctx.lineTo(drawing.poly[i][0], drawing.poly[i][1]);
        ctx.stroke();
        ctx.fill();
        ctx.restore();
      }
    }

    if (selection.box) {
      const b = selection.box;
      ctx.save();
      ctx.strokeStyle = '#7c6ff7';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([7, 5]);
      ctx.fillStyle = 'rgba(124, 111, 247, 0.07)';
      ctx.fillRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
      ctx.strokeRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
      ctx.restore();
    }

    if (laserTrail.length > 1) {
      const now = Date.now();
      laserTrail = laserTrail.filter(p => now - p.t < 1100);
      if (laserTrail.length > 1) {
        ctx.save();
        ctx.lineCap = 'round';
        for (let i = 1; i < laserTrail.length; i++) {
          const a = laserTrail[i - 1], b = laserTrail[i];
          const life = clamp(1 - (now - b.t) / 1100, 0, 1);
          ctx.strokeStyle = `rgba(255, 59, 88, ${life.toFixed(2)})`;
          ctx.lineWidth = 4 + life * 7;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  }

  function redrawAll() {
    syncCanvasSize();
    redrawMain();
    redrawLive();
    updateToolbarButtons();
    updateLassoBar();
  }

  function pumpLaser() {
    if (!laserTrail.length) { laserRaf = 0; redrawLive(); return; }
    redrawLive();
    if (laserTrail.length) laserRaf = requestAnimationFrame(pumpLaser);
    else laserRaf = 0;
  }

  function updateLassoBar() {
    const bar = $('inkLassoBar');
    if (!bar) return;
    const has = (selection.strokeIds.size + selection.textIds.size) > 0 && selection.box;
    bar.classList.toggle('hidden', !has);
    if (has) {
      const { scale, w } = sheetMetrics();
      bar.style.left = `${clamp(selection.box.minX * scale, 8, Math.max(8, w - 250))}px`;
      bar.style.top = `${Math.max(8, selection.box.minY * scale - 44)}px`;
    }
  }

  // ── Hộp chữ tự do căn theo dòng kẻ (OneNote × GoodNotes) & Băng che ──
  function snapYToPaperLine(rawY, note = activeNote()) {
    const { scale } = sheetMetrics();
    const s = scale || 1;
    const yPx = rawY * s;
    const pat = note?.paperPattern || 'none';
    let snappedPx = yPx;
    if (pat === 'lined' || pat === 'cornell') snappedPx = Math.max(2, Math.floor(yPx / 32) * 32 + 2);
    else if (pat === 'grid') snappedPx = Math.max(1, Math.floor(yPx / 28) * 28 + 1);
    else if (pat === 'dot') snappedPx = Math.max(1, Math.floor(yPx / 24) * 24 + 1);
    return round1(snappedPx / s);
  }

  function createFreeTextBox(rawX, rawY, note = activeNote(), focusNow = true) {
    const ink = note ? ensureUnifiedInk(note) : null;
    if (!note || !ink) return null;
    const sy = snapYToPaperLine(rawY, note);
    const sx = clamp(round1(rawX), 12, INK_W - 140);
    const defaultSize = Number(note.fontSize) || 16;
    const defaultColor = note.paperTheme === 'dark' ? '#f3f5fb' : (curTool === 'text' ? curColor : '#111827');
    const item = {
      id: uidShort('t'),
      x: sx,
      y: sy,
      w: Math.min(360, INK_W - sx - 16),
      text: '',
      color: defaultColor,
      size: defaultSize,
    };
    pushUndoSnapshot(note);
    ink.texts.push(item);
    renderTextBoxes(focusNow ? item.id : '');
    return item;
  }

  function renderTextBoxes(focusId = '') {
    const note = activeNote();
    const ink = note ? ensureUnifiedInk(note) : null;
    const overlay = $('inkTextOverlay');
    if (!overlay || typeof overlay.replaceChildren !== 'function' || typeof document.createElement !== 'function') return;
    if (!note || !ink || !inkVisible) {
      overlay.replaceChildren();
      return;
    }

    const activeTbId = document.activeElement?.closest?.('.ink-text-box')?.dataset?.tbId || '';
    if (!focusId && activeTbId && overlay.querySelector(`.ink-text-box[data-tb-id="${activeTbId}"]`)) {
      // Đang gõ dở trong 1 hộp chữ → chỉ cập nhật tọa độ các hộp khác, không làm rớt con trỏ
      return;
    }

    const { scale } = sheetMetrics();
    const s = scale || 1;
    const frag = document.createDocumentFragment();

    for (const t of (ink.texts || [])) {
      const box = document.createElement('div');
      box.className = 'ink-text-box';
      box.dataset.tbId = t.id;
      const wLog = clamp(t.w || 340, 120, Math.max(120, INK_W - t.x));
      box.style.left = `${(t.x / INK_W) * 100}%`;
      box.style.top = `${round1(t.y * s)}px`;
      box.style.width = `${(wLog / INK_W) * 100}%`;

      const bar = document.createElement('div');
      bar.className = 'ink-tb-bar';
      bar.innerHTML =
        `<span class="ink-tb-drag" title="Kéo để di chuyển vị trí">⋮⋮</span>` +
        `<button type="button" data-tb-act="smaller" title="Giảm cỡ chữ">A−</button>` +
        `<button type="button" data-tb-act="bigger" title="Tăng cỡ chữ">A+</button>` +
        `<button type="button" data-tb-act="color" title="Đổi màu chữ">🎨</button>` +
        `<button type="button" data-tb-act="del" class="danger" title="Xóa hộp chữ">✕</button>`;

      const body = document.createElement('div');
      body.className = 'ink-tb-body';
      body.contentEditable = 'true';
      body.textContent = t.text || '';
      body.setAttribute('placeholder', 'Gõ tại đây...');
      body.style.fontSize = `${t.size || 16}px`;
      body.style.color = t.color || (note.paperTheme === 'dark' ? '#f3f5fb' : '#111827');

      const resize = document.createElement('div');
      resize.className = 'ink-tb-resize';
      resize.title = 'Kéo đổi bề ngang hộp chữ';

      box.appendChild(bar);
      box.appendChild(body);
      box.appendChild(resize);
      frag.appendChild(box);

      body.addEventListener('input', () => {
        t.text = body.innerText;
        maybeGrowPageForY(t.y + (box.offsetHeight / s) + 40);
        scheduleSave();
      });

      body.addEventListener('paste', e => {
        e.preventDefault();
        const txt = e.clipboardData?.getData('text/plain') || '';
        if (txt && typeof document.execCommand === 'function') document.execCommand('insertText', false, txt);
      });

      body.addEventListener('blur', e => {
        if (e.relatedTarget && box.contains(e.relatedTarget)) return;
        const val = body.innerText.trim();
        if (!val) {
          ink.texts = ink.texts.filter(x => x.id !== t.id);
          box.remove();
          scheduleSave();
        } else {
          t.text = body.innerText;
          scheduleSave();
        }
      });

      body.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); body.blur(); }
      });

      bar.addEventListener('click', e => {
        const btn = e.target.closest('[data-tb-act]');
        if (!btn) return;
        e.stopPropagation();
        const act = btn.dataset.tbAct;
        if (act === 'del') {
          pushUndoSnapshot(note);
          ink.texts = ink.texts.filter(x => x.id !== t.id);
          renderTextBoxes();
          scheduleSave();
          return;
        }
        if (act === 'smaller' || act === 'bigger') {
          t.size = clamp((t.size || 16) + (act === 'bigger' ? 2 : -2), 11, 48);
          body.style.fontSize = `${t.size}px`;
          scheduleSave();
        } else if (act === 'color') {
          const idx = COLORS.findIndex(c => c.toLowerCase() === String(t.color || '').toLowerCase());
          t.color = COLORS[(idx + 1) % COLORS.length];
          body.style.color = t.color;
          scheduleSave();
        }
        body.focus();
      });

      const dragHandle = bar.querySelector('.ink-tb-drag');
      dragHandle?.addEventListener('pointerdown', e => {
        e.preventDefault();
        e.stopPropagation();
        dragHandle.setPointerCapture?.(e.pointerId);
        const startX = e.clientX, startY = e.clientY, origX = t.x, origY = t.y;
        const curS = sheetMetrics().scale || 1;
        const onMove = ev => {
          t.x = clamp(round1(origX + (ev.clientX - startX) / curS), 8, INK_W - 100);
          t.y = Math.max(0, round1(origY + (ev.clientY - startY) / curS));
          box.style.left = `${(t.x / INK_W) * 100}%`;
          box.style.top = `${round1(t.y * curS)}px`;
        };
        const onUp = () => {
          dragHandle.removeEventListener('pointermove', onMove);
          dragHandle.removeEventListener('pointerup', onUp);
          t.y = snapYToPaperLine(t.y, note);
          box.style.top = `${round1(t.y * curS)}px`;
          maybeGrowPageForY(t.y + 80);
          scheduleSave();
        };
        dragHandle.addEventListener('pointermove', onMove);
        dragHandle.addEventListener('pointerup', onUp);
      });

      resize.addEventListener('pointerdown', e => {
        e.preventDefault();
        e.stopPropagation();
        resize.setPointerCapture?.(e.pointerId);
        const startX = e.clientX, origW = t.w || 340, curS = sheetMetrics().scale || 1;
        const onMove = ev => {
          t.w = clamp(round1(origW + (ev.clientX - startX) / curS), 110, INK_W - t.x - 10);
          box.style.width = `${(t.w / INK_W) * 100}%`;
        };
        const onUp = () => {
          resize.removeEventListener('pointermove', onMove);
          resize.removeEventListener('pointerup', onUp);
          scheduleSave();
        };
        resize.addEventListener('pointermove', onMove);
        resize.addEventListener('pointerup', onUp);
      });

      if (focusId && t.id === focusId) {
        setTimeout(() => {
          body.focus();
          const sel = window.getSelection?.();
          if (sel && typeof document.createRange === 'function') {
            const rg = document.createRange();
            rg.selectNodeContents(body);
            rg.collapse(false);
            sel.removeAllRanges();
            sel.addRange(rg);
          }
        }, 10);
      }
    }

    overlay.replaceChildren(frag);
  }

  function isClickOnEmptyPaper(e) {
    if (!e?.target || typeof e.target.closest !== 'function') return false;
    if (e.target.closest('.ink-text-box, .ink-lasso-bar, img, table, button, a, input, textarea, select, .katex, .image-resize-overlay, .note-image-floating-bar')) {
      return false;
    }
    const nc = $('noteContent');
    if (!nc || typeof document.createTreeWalker !== 'function' || typeof document.createRange !== 'function') return true;
    const walker = document.createTreeWalker(nc, NodeFilter.SHOW_TEXT);
    const cx = e.clientX, cy = e.clientY;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.data || !node.data.trim()) continue;
      const rg = document.createRange();
      rg.selectNodeContents(node);
      const rects = rg.getClientRects();
      for (const r of rects) {
        if (cx >= r.left - 14 && cx <= r.right + 16 && cy >= r.top - 8 && cy <= r.bottom + 8) {
          return false;
        }
      }
    }
    return true;
  }

  function openTextEditorAt(x, y, existing = null) {
    if (existing) {
      const el = $('inkTextOverlay')?.querySelector(`.ink-text-box[data-tb-id="${existing.id}"] .ink-tb-body`);
      if (el) el.focus();
      return;
    }
    createFreeTextBox(x, y, activeNote(), true);
  }

  function hitTestTape(ink, x, y) {
    if (!ink?.strokes) return null;
    for (let i = ink.strokes.length - 1; i >= 0; i--) {
      const s = ink.strokes[i];
      if (s.kind !== 'tape') continue;
      if (ptLineDist([x, y], [s.x1, s.y1], [s.x2, s.y2]) <= (s.thickness || 26) / 2 + 6) return s;
    }
    return null;
  }

  function toggleAllTapes() {
    const note = activeNote();
    const ink = curInk();
    if (!note || !ink) return;
    const tapes = (ink.strokes || []).filter(s => s.kind === 'tape');
    if (!tapes.length) {
      if (typeof showToast === 'function') showToast('Chưa có Băng che ôn bài nào trong ghi chú này', 'info');
      return;
    }
    const anyHidden = tapes.some(t => !t.revealed);
    tapes.forEach(t => { t.revealed = anyHidden; });
    redrawMain();
    scheduleSave();
    if (typeof showToast === 'function') showToast(anyHidden ? '👀 Đã lật mở tất cả băng che' : '🩹 Đã che lại tất cả băng che', 'info');
  }

  // ── Tọa độ trên tờ giấy thống nhất & Mở rộng khoảng viết ───────
  function toInkCoords(e) {
    const live = $('inkLiveCanvas');
    if (!live) return { x: 0, y: 0 };
    const r = live.getBoundingClientRect();
    const { logH } = sheetMetrics();
    return {
      x: round1(((e.clientX - r.left) / (r.width || 1)) * INK_W),
      y: round1(((e.clientY - r.top) / (r.height || 1)) * logH),
    };
  }

  function extendInkSpace(addLog = 420) {
    const note = activeNote();
    const ink = curInk();
    if (!note || !ink) return;
    const { logH } = sheetMetrics();
    ink.minHeight = Math.max(ink.minHeight || 0, Math.round(logH + addLog));
    bridge()?.schedulePaginate?.(0);
    syncCanvasSize();
    scheduleSave();
  }

  function effectivePressure(e, prevPt) {
    if (e.pointerType === 'pen' && e.pressure > 0 && e.pressure !== 0.5) return clamp(e.pressure, 0.15, 1);
    if (!prevPt) return 0.55;
    const dist = Math.hypot(e._px - prevPt[0], e._py - prevPt[1]);
    return clamp(0.85 - dist * 0.015, 0.25, 0.9);
  }

  function startHoldSnapTimer() {
    clearTimeout(holdSnapTimer);
    if (!autoSnap || !drawing || drawing.kind !== 'stroke' || drawing.stroke.tool === 'pencil') return;
    holdSnapTimer = setTimeout(() => {
      if (!drawing || drawing.kind !== 'stroke') return;
      const detected = detectAutoShape(drawing.stroke.pts);
      if (!detected) return;
      drawing = {
        kind: 'shape',
        snapped: true,
        shape: { id: drawing.stroke.id, ...detected, color: drawing.stroke.color, size: drawing.stroke.size, tool: drawing.stroke.tool },
      };
      redrawLive();
      if (typeof showToast === 'function') showToast('✨ Đã tự nắn hình chuẩn', 'info');
    }, 360);
  }

  function onPointerDown(e) {
    if (curMode !== 'ink' || typingPassthrough) return;
    const note = activeNote();
    const ink = curInk();
    const vp = $('notePaperWrapper');
    if (!note || !ink || !vp) return;

    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType, t: Date.now() });

    // 2 ngón tay → Pinch zoom trang giấy + cuộn 2 ngón + chạm 2 ngón Hoàn tác
    if (e.pointerType === 'touch' && activePointers.size === 2) {
      clearTimeout(holdSnapTimer);
      if (drawing) { drawing = null; redrawLive(); }
      const pts = [...activePointers.values()];
      pinchState = {
        startDist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1,
        startZoom: Number($('noteZoomInput')?.value) || 100,
        startTime: Date.now(),
        moved: 0,
        lastMidX: (pts[0].x + pts[1].x) / 2,
        lastMidY: (pts[0].y + pts[1].y) / 2,
      };
      return;
    }

    // Palm Rejection: ngón tay để cuộn/kéo, bút cảm ứng vẽ
    if (e.pointerType === 'touch' && palmReject) {
      panState = { id: e.pointerId, lastX: e.clientX, lastY: e.clientY, sl: vp.scrollLeft, st: vp.scrollTop };
      return;
    }

    e.preventDefault();
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch {}
    const pt = toInkCoords(e);

    // Chạm trúng Băng che (khi không dùng Tẩy/Lasso) → chuẩn bị hoặc lật mở
    if (curTool !== 'eraser' && curTool !== 'lasso' && curTool !== 'tape') {
      const hitTape = hitTestTape(ink, pt.x, pt.y);
      if (hitTape && curTool === 'text') {
        hitTape.revealed = !hitTape.revealed;
        redrawMain();
        scheduleSave();
        return;
      }
    }

    if (selection.box && pt.x >= selection.box.minX && pt.x <= selection.box.maxX && pt.y >= selection.box.minY && pt.y <= selection.box.maxY) {
      pushUndoSnapshot(note);
      lassoDrag = { startX: pt.x, startY: pt.y, lastX: pt.x, lastY: pt.y };
      return;
    }
    if (selection.box) clearSelection();

    if (curTool === 'text') {
      const hitText = (ink.texts || []).find(t => pt.x >= t.x - 10 && pt.x <= t.x + 220 && pt.y >= t.y - 10 && pt.y <= t.y + 50);
      openTextEditorAt(pt.x, pt.y, hitText || null);
      return;
    }

    if (curTool === 'laser') {
      drawing = { kind: 'laser' };
      laserTrail.push({ x: pt.x, y: pt.y, t: Date.now() });
      if (!laserRaf) pumpLaser();
      return;
    }

    if (curTool === 'lasso') {
      drawing = { kind: 'lasso', poly: [[pt.x, pt.y]] };
      redrawLive();
      return;
    }

    if (curTool === 'eraser') {
      pushUndoSnapshot(note);
      drawing = { kind: 'erase', modified: eraseAt(ink, pt.x, pt.y, Math.max(12, curSize * 2.5)) };
      if (drawing.modified) redrawMain();
      return;
    }

    if (curTool === 'tape') {
      drawing = {
        kind: 'tape',
        startX: pt.x,
        startY: pt.y,
        tape: { id: uidShort('tp'), kind: 'tape', x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y, thickness: Math.max(22, curSize * 4), color: '#f59e0b', revealed: false },
      };
      redrawLive();
      return;
    }

    if (curTool === 'shape') {
      drawing = {
        kind: 'shape',
        shape: { id: uidShort('s'), kind: 'shape', shape: shapeType, color: curColor, size: curSize, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y },
      };
      redrawLive();
      return;
    }

    // Các loại bút viết
    e._px = pt.x; e._py = pt.y;
    const p0 = effectivePressure(e, null);
    drawing = {
      kind: 'stroke',
      lastMoveX: pt.x,
      lastMoveY: pt.y,
      stroke: {
        id: uidShort('s'),
        kind: 'stroke',
        tool: curTool,
        color: curColor,
        size: curSize,
        pts: [[pt.x, pt.y, round2(p0)]],
      },
    };
    redrawLive();
    startHoldSnapTimer();
  }

  function onPointerMove(e) {
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { ...activePointers.get(e.pointerId), x: e.clientX, y: e.clientY });
    }

    if (pinchState && activePointers.size >= 2) {
      const vp = $('notePaperWrapper');
      const pts = [...activePointers.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
      const midX = (pts[0].x + pts[1].x) / 2, midY = (pts[0].y + pts[1].y) / 2;
      pinchState.moved += Math.abs(dist - pinchState.startDist) + Math.hypot(midX - pinchState.lastMidX, midY - pinchState.lastMidY);
      bridge()?.setNotePageZoom?.(clamp(Math.round(pinchState.startZoom * (dist / pinchState.startDist)), 40, 220), false);
      if (vp) {
        vp.scrollLeft -= midX - pinchState.lastMidX;
        vp.scrollTop -= midY - pinchState.lastMidY;
      }
      pinchState.lastMidX = midX;
      pinchState.lastMidY = midY;
      return;
    }

    if (panState && panState.id === e.pointerId) {
      const vp = $('notePaperWrapper');
      if (vp) {
        vp.scrollLeft = panState.sl - (e.clientX - panState.lastX);
        vp.scrollTop = panState.st - (e.clientY - panState.lastY);
      }
      return;
    }

    const ink = curInk();
    if (!ink) return;
    const pt = toInkCoords(e);

    if (lassoDrag) {
      const dx = pt.x - lassoDrag.lastX, dy = pt.y - lassoDrag.lastY;
      if (Math.hypot(dx, dy) >= 1) {
        applyLassoAction(ink, selection, 'move', { dx, dy });
        lassoDrag.lastX = pt.x;
        lassoDrag.lastY = pt.y;
        redrawMain();
        redrawLive();
        updateLassoBar();
      }
      return;
    }

    if (!drawing) return;

    if (drawing.kind === 'laser') {
      laserTrail.push({ x: pt.x, y: pt.y, t: Date.now() });
      return;
    }

    if (drawing.kind === 'lasso') {
      const prev = drawing.poly[drawing.poly.length - 1];
      if (Math.hypot(pt.x - prev[0], pt.y - prev[1]) >= 4) {
        drawing.poly.push([pt.x, pt.y]);
        redrawLive();
      }
      return;
    }

    if (drawing.kind === 'erase') {
      if (eraseAt(ink, pt.x, pt.y, Math.max(12, curSize * 2.5))) {
        drawing.modified = true;
        redrawMain();
      }
      return;
    }

    if (drawing.kind === 'tape') {
      drawing.tape.x2 = pt.x;
      drawing.tape.y2 = pt.y;
      redrawLive();
      return;
    }

    if (drawing.kind === 'shape') {
      if (drawing.snapped && (drawing.shape.shape === 'line' || drawing.shape.shape === 'arrow')) {
        const [sx1, sy1, sx2, sy2] = snapAxisLine(drawing.shape.x1, drawing.shape.y1, pt.x, pt.y);
        drawing.shape.x1 = sx1; drawing.shape.y1 = sy1; drawing.shape.x2 = sx2; drawing.shape.y2 = sy2;
      } else if (drawing.snapped && (drawing.shape.shape === 'rect' || drawing.shape.shape === 'ellipse')) {
        drawing.shape.x2 = pt.x; drawing.shape.y2 = pt.y;
      } else if (!drawing.snapped) {
        drawing.shape.x2 = pt.x; drawing.shape.y2 = pt.y;
      }
      redrawLive();
      return;
    }

    if (drawing.kind === 'stroke') {
      const pts = drawing.stroke.pts;
      const prev = pts[pts.length - 1];
      if (Math.hypot(pt.x - prev[0], pt.y - prev[1]) < 1.5) return;
      e._px = pt.x; e._py = pt.y;
      const p = effectivePressure(e, prev);
      pts.push([pt.x, pt.y, round2(p)]);
      if (Math.hypot(pt.x - drawing.lastMoveX, pt.y - drawing.lastMoveY) > 11) {
        drawing.lastMoveX = pt.x;
        drawing.lastMoveY = pt.y;
        startHoldSnapTimer();
      }
      redrawLive();
    }
  }

  function maybeGrowPageForY(maxY) {
    const ink = curInk();
    if (!ink) return;
    const { logH } = sheetMetrics();
    if (maxY > logH - 90) {
      ink.minHeight = Math.max(ink.minHeight || 0, Math.round(maxY + 280));
      bridge()?.schedulePaginate?.(0);
    }
  }

  function onPointerUp(e) {
    activePointers.delete(e.pointerId);
    clearTimeout(holdSnapTimer);

    if (pinchState) {
      if (activePointers.size === 0) {
        if (Date.now() - pinchState.startTime < 260 && pinchState.moved < 24) {
          if (undo() && typeof showToast === 'function') showToast('↩ Hoàn tác (chạm 2 ngón)', 'info');
        }
        pinchState = null;
      }
      return;
    }

    if (panState && panState.id === e.pointerId) { panState = null; return; }
    if (lassoDrag) { lassoDrag = null; scheduleSave(); return; }

    const note = activeNote();
    const ink = curInk();
    if (!drawing || !note || !ink) { drawing = null; return; }

    if (drawing.kind === 'stroke') {
      pushUndoSnapshot(note);
      drawing.stroke.pts = simplifyPoints(drawing.stroke.pts, 0.45);
      ink.strokes.push(drawing.stroke);
      const maxY = Math.max(...drawing.stroke.pts.map(p => p[1]));
      drawing = null;
      maybeGrowPageForY(maxY);
      redrawMain();
      redrawLive();
      scheduleSave();
      return;
    }

    if (drawing.kind === 'tape') {
      const t = drawing.tape;
      const len = Math.hypot(t.x2 - t.x1, t.y2 - t.y1);
      if (len < 12) {
        // Chạm ngắn vào băng che có sẵn → lật mở / che lại
        const existing = hitTestTape(ink, drawing.startX, drawing.startY);
        if (existing) {
          existing.revealed = !existing.revealed;
          scheduleSave();
        }
      } else {
        pushUndoSnapshot(note);
        ink.strokes.push(t);
        maybeGrowPageForY(Math.max(t.y1, t.y2));
        scheduleSave();
      }
      drawing = null;
      redrawMain();
      redrawLive();
      return;
    }

    if (drawing.kind === 'shape') {
      const s = drawing.shape;
      const hasArea = Array.isArray(s.pts) ? s.pts.length >= 2 : Math.hypot((s.x2 || 0) - (s.x1 || 0), (s.y2 || 0) - (s.y1 || 0)) >= 8;
      if (hasArea) {
        pushUndoSnapshot(note);
        ink.strokes.push(s);
        const maxY = Array.isArray(s.pts) ? Math.max(...s.pts.map(p => p[1])) : Math.max(s.y1 || 0, s.y2 || 0);
        maybeGrowPageForY(maxY);
        scheduleSave();
      }
      drawing = null;
      redrawMain();
      redrawLive();
      return;
    }

    if (drawing.kind === 'erase') {
      const h = histFor(note.id);
      if (!drawing.modified && h.undo.length) h.undo.pop();
      else if (drawing.modified) scheduleSave();
      drawing = null;
      updateToolbarButtons();
      return;
    }

    if (drawing.kind === 'lasso') {
      selection = selectByLasso(ink, drawing.poly);
      drawing = null;
      redrawLive();
      updateLassoBar();
      return;
    }

    drawing = null;
  }

  // ── Lưu tự động (đồng bộ IndexedDB + PC + Google Drive) ─────────
  function flushInkSave() {
    if (!saveTimer && !dirtyNoteId) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    const targetId = dirtyNoteId;
    dirtyNoteId = '';
    const note = (targetId && typeof db !== 'undefined' && Array.isArray(db.notes)
      ? db.notes.find(n => n.id === targetId)
      : null) || activeNote();
    if (!note) return;
    note.updatedAt = new Date().toISOString();
    saveDB?.();
    const st = $('noteSaveStatus');
    if (st) { st.textContent = '✅ Đã lưu'; st.classList.remove('saving'); }
    bridge()?.updateNoteSrUI?.(note);
    bridge()?.renderNotesList?.();
  }

  function scheduleSave() {
    const n = activeNote();
    dirtyNoteId = n?.id || activeNoteId || '';
    const st = $('noteSaveStatus');
    if (st) { st.textContent = '💾 Đang lưu nét viết…'; st.classList.add('saving'); }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushInkSave, 650);
  }

  function shouldAutoCreateFreeBox(note, isDoubleClick = false) {
    if (!note) return false;
    if (isDoubleClick) return true;
    if (!freeType) return false;
    const hasLines = Boolean(note.paperPattern && note.paperPattern !== 'none');
    const hasStrokes = Boolean(note.ink && Array.isArray(note.ink.strokes) && note.ink.strokes.length > 0);
    return hasLines || hasStrokes;
  }

  function onPaperThemeChanged(theme) {
    const normTheme = theme || activeNote()?.paperTheme || 'modern';
    let colorChanged = false;
    if (normTheme === 'dark' && curColor.toLowerCase() === '#111827') {
      curColor = '#f8fafc';
      colorChanged = true;
    } else if (normTheme !== 'dark' && curColor.toLowerCase() === '#f8fafc') {
      curColor = '#111827';
      colorChanged = true;
    }
    const selTheme = $('inkPaperThemeSelect');
    if (selTheme) selTheme.value = normTheme;
    const selPat = $('inkPaperPatternSelect');
    if (selPat) selPat.value = activeNote()?.paperPattern || 'none';
    if (colorChanged) renderPaletteAndSizes();
    redrawMain();
  }

  // ── Gõ chữ & Dán Ctrl+V ảnh/văn bản ngay cả khi đang ở chế độ Viết tay ──
  function enterInlineTyping() {
    typingPassthrough = true;
    $('noteInkOverlay')?.classList.add('passthrough');
    $('inkTypeHereBtn')?.classList.add('active');
    const nc = $('noteContent');
    if (nc) {
      nc.focus();
      const sel = window.getSelection?.();
      if (sel && sel.rangeCount === 0) {
        const range = document.createRange();
        range.selectNodeContents(nc);
        range.collapse(false);
        sel.addRange(range);
      }
    }
  }

  function resumeInkDrawing() {
    if (!typingPassthrough) return;
    typingPassthrough = false;
    $('noteInkOverlay')?.classList.remove('passthrough');
    $('inkTypeHereBtn')?.classList.remove('active');
  }

  async function handleGlobalPasteInInk(e) {
    if (curMode !== 'ink' || typingPassthrough) return;
    const viewNotes = $('view-notes');
    if (!viewNotes || !viewNotes.classList.contains('active') || !activeNote()) return;
    if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;

    const nc = $('noteContent');
    const b = bridge();
    const items = e.clipboardData?.items;
    if (!nc || !items) return;

    // 1. Dán ảnh chụp màn hình / ảnh copy
    for (const item of items) {
      if (item.type?.startsWith('image/')) {
        e.preventDefault();
        const blob = item.getAsFile();
        if (!blob) return;
        const reader = new FileReader();
        reader.onload = async ev => {
          let dataUrl = String(ev.target.result || '');
          if (b?.compressImageDataUrl) dataUrl = await b.compressImageDataUrl(dataUrl, 1200, 0.82);
          const p = document.createElement('p');
          p.innerHTML = `<img src="${dataUrl}" style="width:65%; display:inline-block; vertical-align:middle;" draggable="true" />`;
          nc.appendChild(p);
          b?.setupNoteImages?.();
          b?.triggerNoteAutoSave?.();
          b?.schedulePaginate?.(50);
          if (typeof showToast === 'function') showToast('🖼️ Đã dán ảnh lên trang — bạn có thể viết thẳng lên trên!', 'success');
        };
        reader.readAsDataURL(blob);
        return;
      }
    }

    // 2. Dán chữ / HTML vào ghi chú
    const html = e.clipboardData.getData('text/html');
    const text = e.clipboardData.getData('text/plain');
    if (!html && !text) return;
    e.preventDefault();
    const wrap = document.createElement('p');
    if (html && b?.lightCleanPastedHtml) wrap.innerHTML = b.lightCleanPastedHtml(html);
    else wrap.textContent = text;
    nc.appendChild(wrap);
    b?.triggerNoteAutoSave?.();
    b?.schedulePaginate?.(50);
    if (typeof showToast === 'function') showToast('📋 Đã dán văn bản vào trang ghi chú!', 'success');
  }

  async function insertImageFileOnSheet(file) {
    const nc = $('noteContent');
    const b = bridge();
    if (!nc || !file) return;
    const reader = new FileReader();
    reader.onload = async ev => {
      let dataUrl = String(ev.target.result || '');
      if (b?.compressImageDataUrl) dataUrl = await b.compressImageDataUrl(dataUrl, 1200, 0.82);
      const p = document.createElement('p');
      p.innerHTML = `<img src="${dataUrl}" style="width:72%; display:inline-block; vertical-align:middle;" draggable="true" />`;
      nc.appendChild(p);
      b?.setupNoteImages?.();
      b?.triggerNoteAutoSave?.();
      b?.schedulePaginate?.(50);
      if (typeof showToast === 'function') showToast('🖼️ Đã chèn ảnh lên trang giấy!', 'success');
    };
    reader.readAsDataURL(file);
  }

  function drawExportPaperPattern(ctx, note, logW, logH, scale) {
    const pat = note?.paperPattern || 'none';
    if (pat === 'none') return;
    const dark = note?.paperTheme === 'dark';
    const stepLined = 32 / (scale || 1);
    const stepGrid = 28 / (scale || 1);
    const stepDot = 24 / (scale || 1);

    ctx.save();
    if (pat === 'lined' || pat === 'cornell') {
      ctx.strokeStyle = dark ? 'rgba(148,163,184,0.2)' : 'rgba(148,163,184,0.28)';
      ctx.lineWidth = 1;
      for (let y = stepLined; y < logH; y += stepLined) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(logW, y); ctx.stroke();
      }
      const marginX = pat === 'cornell' ? logW * 0.28 : 74 / (scale || 1);
      ctx.strokeStyle = pat === 'cornell' ? 'rgba(99,102,241,0.32)' : 'rgba(244,63,94,0.3)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(marginX, 0); ctx.lineTo(marginX, logH); ctx.stroke();
    } else if (pat === 'grid') {
      ctx.strokeStyle = dark ? 'rgba(148,163,184,0.18)' : 'rgba(148,163,184,0.24)';
      ctx.lineWidth = 1;
      for (let x = stepGrid; x < logW; x += stepGrid) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, logH); ctx.stroke();
      }
      for (let y = stepGrid; y < logH; y += stepGrid) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(logW, y); ctx.stroke();
      }
    } else if (pat === 'dot') {
      ctx.fillStyle = dark ? 'rgba(148,163,184,0.36)' : 'rgba(148,163,184,0.48)';
      for (let y = stepDot; y < logH; y += stepDot) {
        for (let x = stepDot; x < logW; x += stepDot) {
          ctx.beginPath(); ctx.arc(x, y, 1.4, 0, Math.PI * 2); ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  function drawExportRichContent(ctx, sheet, logH, darkPaper) {
    const nc = $('noteContent');
    if (!nc || !sheet || typeof sheet.getBoundingClientRect !== 'function') return;
    const sheetRect = sheet.getBoundingClientRect();
    if (!sheetRect || !sheetRect.width || !sheetRect.height) return;
    const sx = sheetRect.width / INK_W;
    const sy = sheetRect.height / (logH || 1);
    const toLogX = px => (px - sheetRect.left) / sx;
    const toLogY = py => (py - sheetRect.top) / sy;

    // 1. Chèn ảnh từ #noteContent theo vị trí thực tế trên trang
    nc.querySelectorAll('img').forEach(img => {
      if (!img.complete || !img.naturalWidth) return;
      try {
        const r = img.getBoundingClientRect();
        if (r.width > 2 && r.height > 2) {
          ctx.drawImage(img, toLogX(r.left), toLogY(r.top), r.width / sx, r.height / sy);
        }
      } catch (_) {}
    });

    // 2. Vẽ các dòng văn bản từ #noteContent theo tọa độ ClientRects
    if (typeof document.createTreeWalker !== 'function' || typeof document.createRange !== 'function') return;
    const walker = document.createTreeWalker(nc, NodeFilter.SHOW_TEXT);
    ctx.save();
    ctx.textBaseline = 'top';
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.data || !node.data.trim()) continue;
      const parent = node.parentElement;
      if (parent?.closest?.('.katex-mathml')) continue;
      const cs = typeof window.getComputedStyle === 'function' && parent ? window.getComputedStyle(parent) : null;
      const fontSz = parseFloat(cs?.fontSize) || 16;
      const fontWeight = cs?.fontWeight || '500';
      const fontFam = cs?.fontFamily || '"Plus Jakarta Sans", Inter, sans-serif';
      const noteZoom = Number(document.getElementById('noteZoomInput')?.value) || 100;
      const effScale = (sx / (noteZoom / 100)) || 1;
      ctx.font = `${fontWeight} ${round1(fontSz / effScale)}px ${fontFam}`;
      ctx.fillStyle = cs?.color || (darkPaper ? '#f3f5fb' : '#111827');

      const words = node.data.split(/(\s+)/);
      let offset = 0;
      let lineBuf = '';
      let lineX = null;
      let lineY = null;
      const flushLine = () => {
        if (lineBuf && lineX !== null && lineY !== null) {
          ctx.fillText(lineBuf, lineX, lineY);
        }
        lineBuf = '';
        lineX = null;
        lineY = null;
      };
      for (const part of words) {
        const len = part.length;
        if (!len) continue;
        if (!part.trim()) {
          if (lineBuf) lineBuf += part;
          offset += len;
          continue;
        }
        try {
          const rg = document.createRange();
          rg.setStart(node, offset);
          rg.setEnd(node, offset + len);
          const rect = rg.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            const wx = toLogX(rect.left);
            const wy = toLogY(rect.top);
            if (lineY !== null && Math.abs(wy - lineY) > fontSz / (sy * 1.4)) {
              flushLine();
            }
            if (lineX === null) {
              lineX = wx;
              lineY = wy;
            }
            lineBuf += part;
          }
        } catch (_) {}
        offset += len;
      }
      flushLine();
    }
    ctx.restore();
  }

  async function exportPng() {
    const note = activeNote();
    const ink = curInk();
    if (!note || !ink) return;
    const { sheet, w, h, scale, logH } = sheetMetrics();
    const c = document.createElement('canvas');
    const outScale = 1.5;
    c.width = Math.round(w * outScale);
    c.height = Math.round(h * outScale);
    const ctx = c.getContext('2d');
    const bgMap = { modern: '#ffffff', sepia: '#fbf6e9', mint: '#eef7f2', dark: '#131722' };
    ctx.fillStyle = bgMap[note.paperTheme] || '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.scale(outScale * scale, outScale * scale);
    const darkPaper = note.paperTheme === 'dark';

    drawExportPaperPattern(ctx, note, INK_W, logH, scale);
    drawExportRichContent(ctx, sheet, logH, darkPaper);

    (ink.strokes || []).forEach(s => { if (s.tool === 'highlighter') drawStrokePath(ctx, s, darkPaper); });
    (ink.strokes || []).forEach(s => { if (s.tool !== 'highlighter' && s.kind !== 'tape') drawStrokePath(ctx, s, darkPaper); });
    (ink.strokes || []).forEach(s => { if (s.kind === 'tape') drawStrokePath(ctx, s, darkPaper); });
    (ink.texts || []).forEach(t => {
      ctx.fillStyle = t.color || (darkPaper ? '#f3f5fb' : '#111827');
      const sz = t.size || 20;
      ctx.font = `600 ${sz}px "Plus Jakarta Sans", Inter, sans-serif`;
      ctx.textBaseline = 'top';
      String(t.text || '').split('\n').forEach((line, idx) => ctx.fillText(line, t.x, t.y + idx * sz * 1.32));
    });
    const a = document.createElement('a');
    a.href = c.toDataURL('image/png');
    a.download = `${(note.title || 'memoflash').replace(/[^a-z0-9_\-\u00C0-\u024F ]+/gi, '_')}.png`;
    a.click();
    if (typeof showToast === 'function') showToast('🖼️ Đã xuất trọn vẹn trang ghi chú (PNG)!', 'success');
  }

  // ── Chuyển chế độ Văn bản ↔ Viết tay trên cùng 1 tờ giấy ────────
  function setMode(mode) {
    curMode = mode === 'ink' ? 'ink' : 'text';
    if (curMode === 'text') resumeInkDrawing();

    const editor = $('noteEditor');
    if (editor) editor.classList.toggle('ink-mode-active', curMode === 'ink');
    $('noteModeTextBtn')?.classList.toggle('active', curMode === 'text');
    $('noteModeInkBtn')?.classList.toggle('active', curMode === 'ink');

    const note = activeNote();
    if (note && note.defaultMode !== curMode) {
      note.defaultMode = curMode;
      scheduleSave();
    }

    redrawAll();
    bridge()?.schedulePaginate?.(0);
    if (curMode === 'text') flushInkSave();
  }

  function onNoteOpened(note) {
    if (!note) return;
    if (note.id !== activeNoteId) {
      activeNoteId = note.id;
      clearSelection();
      resumeInkDrawing();
    }
    ensureUnifiedInk(note);
    onPaperThemeChanged(note.paperTheme || 'modern');
    const b = bridge();
    const hasText = Boolean(b?.getNoteFullText?.(note).trim() || note.content?.includes('<img'));
    const hasInk = (note.ink?.strokes?.length || 0) > 0 || (note.ink?.texts?.length || 0) > 0;
    const preferInk = note.defaultMode === 'ink' || (hasInk && !hasText);
    setMode(preferInk ? 'ink' : 'text');
    setTimeout(redrawAll, 60);
  }

  // ── Thanh công cụ & 3 ô Bút yêu thích ─────────────────────────────
  function renderFavPens() {
    const el = $('inkFavPens');
    if (!el) return;
    const icons = { fountain: '🖋️', ballpoint: '🖊️', pencil: '✏️', highlighter: '🖍️' };
    el.innerHTML = favPens.map((f, i) => {
      const act = curTool === f.tool && curColor.toLowerCase() === f.color.toLowerCase() && curSize === f.size;
      return `<button type="button" class="ink-fav-btn${act ? ' active' : ''}" data-fav-idx="${i}" title="Bút nhanh ${i + 1} (nhấp đúp hoặc nhấn giữ để lưu bút hiện tại)"><span class="ink-fav-dot" style="background:${f.color}"></span><span>${icons[f.tool] || '🖊️'}</span></button>`;
    }).join('');
  }

  function renderPaletteAndSizes() {
    const pal = $('inkColorSwatches');
    const list = curTool === 'highlighter' ? HL_COLORS : COLORS;
    if (pal) {
      pal.innerHTML = list.map(c =>
        `<button type="button" class="ink-swatch${curColor.toLowerCase() === c ? ' active' : ''}" data-ink-color="${c}" style="background:${c}" title="Chọn màu"></button>`
      ).join('') + `<input type="color" id="inkCustomColorInput" class="ink-color-picker" value="${curColor}" title="Chọn màu tùy ý" />`;
    }
    const sb = $('inkSizeBtns');
    if (sb) {
      sb.innerHTML = SIZES.map(sz =>
        `<button type="button" class="ink-size-btn${curSize === sz ? ' active' : ''}" data-ink-size="${sz}" title="Cỡ nét ${sz}px"><i style="width:${Math.min(16, sz + 3)}px;height:${Math.min(16, sz + 3)}px;"></i></button>`
      ).join('');
    }
    renderFavPens();
  }

  function updateToolbarButtons() {
    document.querySelectorAll('#inkToolbar [data-ink-tool]').forEach(b => {
      b.classList.toggle('active', b.dataset.inkTool === curTool && !typingPassthrough);
    });
    const er = $('inkEraserMode'), sh = $('inkShapeType');
    if (er) { er.classList.toggle('hidden', curTool !== 'eraser'); er.value = eraserMode; }
    if (sh) { sh.classList.toggle('hidden', curTool !== 'shape'); sh.value = shapeType; }
    $('inkPalmBtn')?.classList.toggle('active', palmReject);
    $('inkSnapBtn')?.classList.toggle('active', autoSnap);
    $('noteInkVisBtn')?.classList.toggle('active', inkVisible);
    $('noteFreeTypeBtn')?.classList.toggle('active', freeType);
    $('noteInkOverlay')?.classList.toggle('text-tool-active', curTool === 'text');
    const note = activeNote(), h = histFor(note?.id);
    if ($('inkPaperThemeSelect') && note) $('inkPaperThemeSelect').value = note.paperTheme || 'modern';
    if ($('inkPaperPatternSelect') && note) $('inkPaperPatternSelect').value = note.paperPattern || 'none';
    if ($('inkUndoBtn')) $('inkUndoBtn').disabled = !h.undo.length;
    if ($('inkRedoBtn')) $('inkRedoBtn').disabled = !h.redo.length;

    const live = $('inkLiveCanvas');
    if (live) live.style.touchAction = palmReject ? 'pan-x pan-y' : 'none';
    renderFavPens();
  }

  function bindEvents() {
    $('noteModeTextBtn')?.addEventListener('click', () => setMode('text'));
    $('noteModeInkBtn')?.addEventListener('click', () => setMode('ink'));
    $('noteInkVisBtn')?.addEventListener('click', () => {
      inkVisible = !inkVisible;
      $('noteInkOverlay')?.classList.toggle('ink-hidden', !inkVisible);
      updateToolbarButtons();
      redrawAll();
    });
    $('noteFreeTypeBtn')?.addEventListener('click', () => {
      freeType = !freeType;
      try { localStorage.setItem(FREE_TYPE_KEY, freeType ? '1' : '0'); } catch {}
      updateToolbarButtons();
      if (typeof showToast === 'function') {
        showToast(freeType ? '📍 Đã bật: bấm chỗ trống / dòng kẻ nào là gõ ngay tại đó' : '📝 Đã tắt: bấm vào giấy sẽ gõ nối tiếp như văn bản thường', 'info');
      }
    });

    let longPressTimer = 0;
    let skipNextFavClick = false;
    const saveFavSlot = idx => {
      if (!['fountain', 'ballpoint', 'pencil', 'highlighter'].includes(curTool)) return;
      favPens[idx] = { tool: curTool, color: curColor, size: curSize };
      try { localStorage.setItem(FAVS_KEY, JSON.stringify(favPens)); } catch {}
      renderFavPens();
      if (typeof showToast === 'function') showToast(`⭐ Đã lưu vào Bút nhanh ${idx + 1}`, 'success');
    };

    $('inkToolbar')?.addEventListener('click', e => {
      const fav = e.target.closest('[data-fav-idx]');
      if (fav) {
        if (skipNextFavClick) { skipNextFavClick = false; return; }
        resumeInkDrawing();
        const f = favPens[Number(fav.dataset.favIdx)];
        if (f) {
          curTool = f.tool; curColor = f.color; curSize = f.size;
          renderPaletteAndSizes();
          updateToolbarButtons();
        }
        return;
      }
      const toolBtn = e.target.closest('[data-ink-tool]');
      if (toolBtn) {
        resumeInkDrawing();
        const next = toolBtn.dataset.inkTool;
        const wasHl = curTool === 'highlighter';
        curTool = next;
        if (next === 'highlighter' && !wasHl && !HL_COLORS.includes(curColor)) curColor = HL_COLORS[0];
        else if (next !== 'highlighter' && wasHl && !COLORS.includes(curColor)) curColor = COLORS[0];
        renderPaletteAndSizes();
        updateToolbarButtons();
        return;
      }
      const sw = e.target.closest('[data-ink-color]');
      if (sw) { resumeInkDrawing(); curColor = sw.dataset.inkColor; renderPaletteAndSizes(); return; }
      const sz = e.target.closest('[data-ink-size]');
      if (sz) { resumeInkDrawing(); curSize = Number(sz.dataset.inkSize) || 4; renderPaletteAndSizes(); }
    });

    // Nhấp đúp hoặc nhấn giữ (500ms trên tablet) ô Bút yêu thích để lưu cài đặt bút hiện tại
    $('inkFavPens')?.addEventListener('dblclick', e => {
      const fav = e.target.closest('[data-fav-idx]');
      if (fav) saveFavSlot(Number(fav.dataset.favIdx));
    });
    $('inkFavPens')?.addEventListener('pointerdown', e => {
      const fav = e.target.closest('[data-fav-idx]');
      if (!fav) return;
      clearTimeout(longPressTimer);
      longPressTimer = setTimeout(() => {
        skipNextFavClick = true;
        saveFavSlot(Number(fav.dataset.favIdx));
      }, 500);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => {
      $('inkFavPens')?.addEventListener(ev, () => clearTimeout(longPressTimer));
    });

    // Đổi nhanh nền giấy & dòng kẻ ngay trên thanh viết tay
    $('inkPaperThemeSelect')?.addEventListener('change', e => {
      const mainSel = $('notePaperThemeSelect');
      if (mainSel) {
        mainSel.value = e.target.value;
        mainSel.dispatchEvent(new Event('change'));
      }
    });
    $('inkPaperPatternSelect')?.addEventListener('change', e => {
      const mainSel = $('notePaperPatternSelect');
      if (mainSel) {
        mainSel.value = e.target.value;
        mainSel.dispatchEvent(new Event('change'));
      }
    });

    $('inkColorSwatches')?.addEventListener('input', e => {
      if (e.target?.id === 'inkCustomColorInput') { curColor = e.target.value; renderFavPens(); }
    });
    $('inkEraserMode')?.addEventListener('change', e => { eraserMode = e.target.value; });
    $('inkShapeType')?.addEventListener('change', e => { shapeType = e.target.value; });

    $('inkPalmBtn')?.addEventListener('click', () => {
      palmReject = !palmReject;
      try { localStorage.setItem(PALM_KEY, palmReject ? '1' : '0'); } catch {}
      updateToolbarButtons();
      if (typeof showToast === 'function') {
        showToast(palmReject ? '✋ Bật chống tì tay (ngón tay cuộn, bút vẽ)' : '☝️ Tắt chống tì tay (ngón tay cũng vẽ được)', 'info');
      }
    });

    $('inkSnapBtn')?.addEventListener('click', () => {
      autoSnap = !autoSnap;
      try { localStorage.setItem(SNAP_KEY, autoSnap ? '1' : '0'); } catch {}
      updateToolbarButtons();
    });

    $('inkUndoBtn')?.addEventListener('click', undo);
    $('inkRedoBtn')?.addEventListener('click', redo);
    $('inkTypeHereBtn')?.addEventListener('click', () => {
      if (typingPassthrough) resumeInkDrawing(); else enterInlineTyping();
    });
    $('inkInsertImgBtn')?.addEventListener('click', () => $('inkInsertImgInput')?.click());
    $('inkInsertImgInput')?.addEventListener('change', e => {
      const f = e.target.files?.[0];
      if (f) insertImageFileOnSheet(f);
      e.target.value = '';
    });
    $('inkExtendBtn')?.addEventListener('click', () => extendInkSpace(460));
    $('inkToggleTapesBtn')?.addEventListener('click', toggleAllTapes);
    $('inkExportPngBtn')?.addEventListener('click', exportPng);

    // Dán Ctrl+V hoạt động ngay cả khi đang ở chế độ Viết tay
    document.addEventListener('paste', handleGlobalPasteInInk);

    // Chạm bằng bút cảm ứng thật → tự chuyển/quay lại chế độ Viết tay ngay cả khi đang gõ chữ
    const sheet = $('notePaperSheet');
    sheet?.addEventListener('pointerdown', e => {
      if (e.pointerType === 'pen') {
        if (curMode === 'text') setMode('ink');
        else if (curMode === 'ink' && typingPassthrough) resumeInkDrawing();
      }
    });
    sheet?.addEventListener('click', e => {
      if (curMode !== 'text' && !typingPassthrough) return;
      if (window.getSelection && !window.getSelection().isCollapsed) return;
      const note = activeNote();
      const ink = curInk();
      if (!note || !ink) return;
      const pt = toInkCoords(e);
      const tape = hitTestTape(ink, pt.x, pt.y);
      if (tape) {
        tape.revealed = !tape.revealed;
        redrawMain();
        scheduleSave();
        return;
      }
      if (shouldAutoCreateFreeBox(note, false) && isClickOnEmptyPaper(e)) {
        createFreeTextBox(pt.x, pt.y, note, true);
      }
    });
    sheet?.addEventListener('dblclick', e => {
      if (curMode !== 'text' && !typingPassthrough) return;
      const note = activeNote();
      const ink = curInk();
      if (!note || !ink) return;
      if (shouldAutoCreateFreeBox(note, true) && isClickOnEmptyPaper(e)) {
        const pt = toInkCoords(e);
        createFreeTextBox(pt.x, pt.y, note, true);
      }
    });

    const live = $('inkLiveCanvas');
    if (live) {
      live.addEventListener('pointerdown', onPointerDown);
      live.addEventListener('pointermove', onPointerMove);
      live.addEventListener('pointerup', onPointerUp);
      live.addEventListener('pointercancel', onPointerUp);
    }

    $('inkLassoBar')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-lasso-act]');
      const note = activeNote(), ink = curInk();
      if (!btn || !note || !ink) return;
      const act = btn.dataset.lassoAct;
      pushUndoSnapshot(note);
      if (act === 'bigger') applyLassoAction(ink, selection, 'scale', 1.15);
      else if (act === 'smaller') applyLassoAction(ink, selection, 'scale', 0.87);
      else if (act === 'recolor') applyLassoAction(ink, selection, 'recolor', curColor);
      else if (act === 'dup') applyLassoAction(ink, selection, 'duplicate');
      else if (act === 'del') applyLassoAction(ink, selection, 'delete');
      redrawMain();
      redrawLive();
      updateLassoBar();
      scheduleSave();
    });

    document.addEventListener('keydown', e => {
      if (curMode !== 'ink' || typingPassthrough) return;
      if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      }
    });
  }

  function onReady() {
    renderPaletteAndSizes();
    bindEvents();
    updateToolbarButtons();
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('memoflash:ready', onReady);
    if (typeof appReady !== 'undefined' && appReady) onReady();
  }

  window.notesInkApi = {
    onNoteOpened,
    onPaperThemeChanged,
    shouldAutoCreateFreeBox,
    setMode,
    getMode: () => curMode,
    getInkBottomPx,
    syncCanvasSize,
    snapYToPaperLine,
    createFreeTextBox,
    undo,
    redo,
    simplifyPoints,
    detectAutoShape,
    eraseAt,
    selectByLasso,
    applyLassoAction,
    toggleAllTapes,
    extendInkSpace,
    flushInkSave,
    setTool: t => { resumeInkDrawing(); curTool = t; renderPaletteAndSizes(); updateToolbarButtons(); },
    setEraserMode: m => { eraserMode = m; updateToolbarButtons(); },
  };
})();
