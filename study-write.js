// ================================================================
// STUDY WRITE MODE – Chế độ luyện viết tay & nhận diện chữ cho Flashcard
// Hỗ trợ bút stylus tablet Android (chống tì tay), chuột, nhận diện EN/VI
// ================================================================
(function () {
  'use strict';

  const GOOGLE_HWR_URL = 'https://www.google.com/inputtools/request?ime=handwriting&app=mobilesearch&cs=1&oe=UTF-8';
  const PALM_STORAGE_KEY = 'memoflash_write_palm_v1';
  const AUTO_RECOGNIZE_DELAY_MS = 650;
  const HWR_TIMEOUT_MS = 5500;
  const ERASER_RADIUS = 12;
  const HISTORY_MAX = 60;

  const state = {
    strokes: [],          // [{ pts: [{ x, y, t, p }] }]
    activeStroke: null,
    activePointerId: null,
    strokeStartTime: 0,
    lastPt: null,
    candidates: [],
    selectedCandidate: null,
    userEditedInput: false,
    hwrLang: 'en',
    palmMode: 'off', // 'pen' | 'smart' | 'off'
    lastPenAt: 0,
    hintLevel: 0,
    currentCard: null,
    recognizeTimer: null,
    recognizedStrokeCount: -1,
    recognizedLang: null,
    pendingRecognizePromise: null,
    abortCtrl: null,
    canvasCssW: 560,
    canvasCssH: 220,
    detectedStylus: false,
    eraserOn: false,
    erase: null,          // đang tẩy: { before, x, y, changed }
    history: [],          // các bản strokes trước mỗi lần viết / tẩy / xóa → Hoàn tác
  };

  try {
    const savedPalm = localStorage.getItem(PALM_STORAGE_KEY);
    if (savedPalm === 'pen' || savedPalm === 'smart' || savedPalm === 'off') {
      state.palmMode = savedPalm;
    } else if (savedPalm === '1') {
      state.palmMode = 'pen';
    } else if (savedPalm === '0') {
      state.palmMode = 'off';
    } else if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      state.palmMode = window.matchMedia('(pointer: coarse)').matches ? 'pen' : 'off';
    }
  } catch (_) {}

  const $ = id => document.getElementById(id);

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ---- Pure Helpers (exposed for automated verification) ----

  function serializeStrokesForHWR(strokes) {
    if (!Array.isArray(strokes) || strokes.length === 0) return [];
    const ink = [];
    for (const stroke of strokes) {
      const pts = stroke && Array.isArray(stroke.pts) ? stroke.pts : [];
      if (pts.length === 0) continue;
      const xs = [];
      const ys = [];
      const ts = [];
      let prevX = null;
      let prevY = null;
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        const x = Math.round(Number(pt.x) || 0);
        const y = Math.round(Number(pt.y) || 0);
        const t = Math.max(0, Math.round(Number(pt.t) || 0));
        const isEdge = i === 0 || i === pts.length - 1;
        if (!isEdge && prevX !== null && Math.hypot(x - prevX, y - prevY) < 2) {
          continue;
        }
        xs.push(x);
        ys.push(y);
        ts.push(t);
        prevX = x;
        prevY = y;
      }
      if (xs.length > 0) ink.push([xs, ys, ts]);
    }
    return ink;
  }

  function parseGoogleHwrResponse(data) {
    if (!Array.isArray(data) || data[0] !== 'SUCCESS' || !Array.isArray(data[1])) return [];
    const firstItem = data[1][0];
    if (!Array.isArray(firstItem) || !Array.isArray(firstItem[1])) return [];
    const out = [];
    const seen = new Set();
    for (const raw of firstItem[1]) {
      if (typeof raw !== 'string') continue;
      const cleaned = raw.replace(/\s+/g, ' ').trim();
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      out.push(cleaned);
      if (out.length >= 8) break;
    }
    return out;
  }

  function defaultStripAccents(str) {
    if (typeof stripAccents === 'function') return stripAccents(str);
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[đĐ]/g, m => (m === 'đ' ? 'd' : 'D'));
  }

  function defaultEvalAnswer(userInput, target) {
    if (typeof evaluateTypeAnswer === 'function') return evaluateTypeAnswer(userInput, target);
    const a = String(userInput || '').trim().toLowerCase();
    const b = String(target || '').trim().toLowerCase();
    if (!a) return { pct: 0, status: 'empty' };
    return a === b ? { pct: 100, status: 'perfect' } : { pct: 0, status: 'bad' };
  }

  function defaultSimilarity(a, b) {
    if (typeof similarity === 'function') return similarity(a, b);
    const na = String(a || '').trim().toLowerCase();
    const nb = String(b || '').trim().toLowerCase();
    if (na === nb) return 1;
    if (!na.length || !nb.length) return 0;
    const m = Array.from({ length: nb.length + 1 }, (_, i) => [i]);
    for (let j = 0; j <= na.length; j++) m[0][j] = j;
    for (let i = 1; i <= nb.length; i++) {
      for (let j = 1; j <= na.length; j++) {
        m[i][j] = nb[i - 1] === na[j - 1]
          ? m[i - 1][j - 1]
          : Math.min(m[i - 1][j - 1] + 1, m[i][j - 1] + 1, m[i - 1][j] + 1);
      }
    }
    return 1 - m[nb.length][na.length] / Math.max(na.length, nb.length);
  }

  function pickBestCandidateForTarget(candidates, targetAnswer, evalFn, simFn, stripFn) {
    if (!Array.isArray(candidates) || candidates.length === 0) return '';
    const ev = typeof evalFn === 'function' ? evalFn : defaultEvalAnswer;
    const sim = typeof simFn === 'function' ? simFn : defaultSimilarity;
    const strip = typeof stripFn === 'function' ? stripFn : defaultStripAccents;

    const top1 = String(candidates[0] || '').trim();
    if (!top1) return '';
    if (ev(top1, targetAnswer).pct >= 95) return top1;

    const top1Stripped = strip(top1.toLowerCase());
    const limit = Math.min(candidates.length, 5);
    for (let i = 1; i < limit; i++) {
      const cand = String(candidates[i] || '').trim();
      if (!cand) continue;
      if (ev(cand, targetAnswer).pct >= 95) {
        // Ký hiệu hay bị đọc nhầm thành chữ ("c#" → "ct"), từ lại ngắn nên cho lệch nhiều hơn một chút
        const minSim = /[^\p{L}\p{N}\s]/u.test(cand) ? 0.5 : 0.55;
        const closeVisual = sim(cand, top1) >= minSim || strip(cand.toLowerCase()) === top1Stripped;
        if (closeVisual) return cand;
      }
    }
    return top1;
  }

  function extractPrimaryTargetForHint(targetAnswer) {
    const raw = String(targetAnswer || '')
      .replace(/\(.*?\)/g, ' ')
      .replace(/\[.*?\]/g, ' ')
      .replace(/\/.*?\//g, ' ')
      .trim();
    const firstMeaning = raw.split(/[\n\r\/;,•\t]/)[0] || raw;
    return firstMeaning.replace(/\s+/g, ' ').trim();
  }

  function buildProgressiveHint(targetAnswer, level) {
    const lvl = Math.max(0, Math.floor(Number(level) || 0));
    if (lvl <= 0) return '';
    const primary = extractPrimaryTargetForHint(targetAnswer);
    if (!primary) return '';

    const words = primary.split(/\s+/).filter(Boolean);
    return words.map(word => {
      const chars = Array.from(word);
      const maxReveal = chars.length > 1 ? chars.length - 1 : 1;
      const revealCount = Math.min(lvl, maxReveal);
      return chars.map((ch, idx) => (idx < revealCount ? ch : '_')).join(' ');
    }).join('   ');
  }

  function pickClosestSegmentForDiff(userText, targetAnswer) {
    const raw = String(targetAnswer || '').trim();
    if (!raw) return '';
    const segments = typeof extractMeaningSegments === 'function'
      ? extractMeaningSegments(raw)
      : [raw];
    const candidates = segments.length > 0 ? segments : [raw];
    const cleanUser = typeof cleanAnswerText === 'function'
      ? cleanAnswerText(userText)
      : String(userText || '').trim().toLowerCase();

    let bestSeg = candidates[0];
    let bestSim = -1;
    for (const seg of candidates) {
      const s = defaultSimilarity(cleanUser, seg);
      if (s > bestSim) {
        bestSim = s;
        bestSeg = seg;
      }
    }
    return bestSeg || raw;
  }

  function buildAnswerDiffHtml(userText, targetAnswer) {
    const rawUser = String(userText || '').trim();
    if (!rawUser) return '<span class="write-diff-miss">(trống)</span>';

    const refSegment = pickClosestSegmentForDiff(rawUser, targetAnswer);
    const uChars = Array.from(rawUser);
    const uNorm = uChars.map(c => c.toLowerCase());
    const tChars = Array.from(String(refSegment || '').toLowerCase());

    if (tChars.length === 0) {
      return escapeHtml(rawUser);
    }

    const n = uNorm.length;
    const m = tChars.length;
    const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= m; j++) {
        if (uNorm[i - 1] === tChars[j - 1] || defaultStripAccents(uNorm[i - 1]) === defaultStripAccents(tChars[j - 1])) {
          dp[i][j] = dp[i - 1][j - 1] + 1;
        } else {
          dp[i][j] = dp[i - 1][j] >= dp[i][j - 1] ? dp[i - 1][j] : dp[i][j - 1];
        }
      }
    }

    const matched = new Array(n).fill(false);
    let i = n;
    let j = m;
    while (i > 0 && j > 0) {
      if (uNorm[i - 1] === tChars[j - 1] || defaultStripAccents(uNorm[i - 1]) === defaultStripAccents(tChars[j - 1])) {
        matched[i - 1] = true;
        i--;
        j--;
      } else if (dp[i - 1][j] >= dp[i][j - 1]) {
        i--;
      } else {
        j--;
      }
    }

    let html = '';
    let runOk = null;
    let buf = '';
    const flush = () => {
      if (!buf) return;
      const cls = runOk ? 'write-diff-ok' : 'write-diff-miss';
      html += `<span class="${cls}">${escapeHtml(buf)}</span>`;
      buf = '';
    };
    for (let k = 0; k < n; k++) {
      const ok = matched[k];
      if (runOk === null) runOk = ok;
      if (ok !== runOk) {
        flush();
        runOk = ok;
      }
      buf += uChars[k];
    }
    flush();
    return html;
  }

  // ---- Recognition Backends ----

  async function recognizeWithGoogleHWR(strokes, width, height, lang, callerSignal) {
    const ink = serializeStrokesForHWR(strokes);
    if (ink.length === 0) return [];
    if (typeof fetch !== 'function') throw new Error('fetch_unavailable');

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), HWR_TIMEOUT_MS);
    const onAbort = () => ctrl.abort();
    if (callerSignal) {
      if (callerSignal.aborted) { clearTimeout(timer); throw new Error('aborted'); }
      callerSignal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      const payload = {
        options: 'enable_pre_space',
        requests: [{
          writing_guide: {
            writing_area_width: Math.max(120, Math.round(width || 560)),
            writing_area_height: Math.max(80, Math.round(height || 220)),
          },
          ink,
          language: lang === 'vi' ? 'vi' : 'en',
          pre_context: '',
        }],
      };
      const res = await fetch(GOOGLE_HWR_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`http_${res.status}`);
      const json = await res.json();
      return parseGoogleHwrResponse(json);
    } finally {
      clearTimeout(timer);
      if (callerSignal) callerSignal.removeEventListener('abort', onAbort);
    }
  }

  async function recognizeWithNativeHWR(strokes, lang) {
    if (typeof navigator === 'undefined' || typeof navigator.createHandwritingRecognizer !== 'function') {
      return [];
    }
    try {
      const recognizer = await navigator.createHandwritingRecognizer({ languages: [lang === 'vi' ? 'vi' : 'en'] });
      const drawing = recognizer.startDrawing({ recognitionType: 'text', inputType: state.detectedStylus ? 'pen' : 'mouse' });
      for (const s of strokes) {
        const hwStroke = new HandwritingStroke();
        for (const pt of s.pts) {
          hwStroke.addPoint({ x: pt.x, y: pt.y, t: pt.t });
        }
        drawing.addStroke(hwStroke);
      }
      const preds = await drawing.getPrediction();
      recognizer.finish();
      return Array.isArray(preds) ? preds.map(p => (p.text || '').trim()).filter(Boolean).slice(0, 6) : [];
    } catch (_) {
      return [];
    }
  }

  // Dịch vụ nhận diện đọc "/" nằm giữa chữ thành "l" (tiếng Việt thì không hề gợi ý "/").
  // → Tự tìm nét gạch chéo theo hình dạng: một nét thẳng, cao, nghiêng và đứng riêng (không chạm nét khác).
  const SLASH_MIN_SLANT = 0.25;     // ~14°: đáng nghi, chỉ thêm vào danh sách gợi ý
  const SLASH_SURE_SLANT = 0.33;    // ~18°: nghiêng hẳn → ưu tiên hiển thị

  function strokeBox(stroke) {
    const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const p of stroke.pts) {
      b.x0 = Math.min(b.x0, p.x); b.x1 = Math.max(b.x1, p.x);
      b.y0 = Math.min(b.y0, p.y); b.y1 = Math.max(b.y1, p.y);
    }
    return b;
  }

  function distToSegment(px, py, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const k = len2 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len2)) : 0;
    return Math.hypot(px - a.x - k * dx, py - a.y - k * dy);
  }

  function findSlashStrokes(strokes) {
    const boxes = strokes.map(strokeBox);
    const tallest = Math.max(...boxes.map(b => b.y1 - b.y0));
    const found = [];
    strokes.forEach((s, i) => {
      const a = s.pts[0], b = s.pts[s.pts.length - 1];
      const h = Math.abs(b.y - a.y);
      if (h < 20 || h < tallest * 0.6) return;
      const top = a.y < b.y ? a : b, bottom = top === a ? b : a;
      const slant = (top.x - bottom.x) / h;
      if (Math.abs(slant) < SLASH_MIN_SLANT || Math.abs(slant) > 1.6) return;
      const chord = Math.hypot(b.x - a.x, b.y - a.y);
      if (s.pts.some(p => distToSegment(p.x, p.y, a, b) > Math.max(3, chord * 0.07))) return;
      const touches = strokes.some((o, j) => j !== i && o.pts.some((p, k) =>
        distToSegment(p.x, p.y, a, b) < 4
        || (k > 0 && segmentsCross(o.pts[k - 1], p, a, b))));
      if (touches) return;
      found.push({ stroke: s, box: boxes[i], char: slant > 0 ? '/' : '\\', slant: Math.abs(slant) });
    });
    return found;
  }

  function segmentsCross(p, q, a, b) {
    const side = (u, v, w) => (v.x - u.x) * (w.y - u.y) - (v.y - u.y) * (w.x - u.x);
    return side(p, q, a) * side(p, q, b) < 0 && side(a, b, p) * side(a, b, q) < 0;
  }

  // Cắt chữ viết tại các nét gạch chéo → { parts: [strokes...], chars: ['/', ...] }
  function splitAtSlashes(strokes, slashes) {
    const order = slashes.slice().sort((p, q) =>
      (p.box.y1 < q.box.y0 ? -1 : q.box.y1 < p.box.y0 ? 1 : p.box.x0 - q.box.x0));
    const parts = [];
    let rest = strokes.filter(s => !slashes.some(k => k.stroke === s));
    for (const { box } of order) {
      const before = [], after = [];
      const cx = (box.x0 + box.x1) / 2;
      for (const s of rest) {
        const b = strokeBox(s);
        const my = (b.y0 + b.y1) / 2;
        const isBefore = my < box.y0 - 12 ? true : my > box.y1 + 12 ? false : (b.x0 + b.x1) / 2 < cx;
        (isBefore ? before : after).push(s);
      }
      parts.push(before);
      rest = after;
    }
    parts.push(rest);
    return { parts, chars: order.map(o => o.char) };
  }

  async function addSlashReading(cands, strokes, width, height, lang, signal) {
    if (!cands.length || /[\/\\%]/.test(cands[0])) return cands;
    const slashes = findSlashStrokes(strokes);
    if (!slashes.length || slashes.length === strokes.length) return cands;
    const { parts, chars } = splitAtSlashes(strokes, slashes);
    const texts = await Promise.all(parts.map(async p =>
      (p.length ? (await recognizeWithGoogleHWR(p, width, height, lang, signal))[0] || '' : '')));
    const reading = texts.reduce((out, t, i) => out + chars[i - 1] + t);
    // Hai gạch liền nhau thường là chữ "ll" viết nghiêng, không phải "//"
    // và nếu bản gốc đã đúng đáp án thì đó là chữ "l" nghiêng ("cold"), giữ nguyên
    const alreadyRight = state.currentCard && defaultEvalAnswer(cands[0], getTargetAnswer(state.currentCard)).pct >= 95;
    const sure = !alreadyRight && !/[\/\\]{2}/.test(reading) && slashes.every(s => s.slant >= SLASH_SURE_SLANT);
    const others = cands.filter(c => c !== reading);
    return sure ? [reading, ...others] : [others[0], reading, ...others.slice(1)];
  }

  // ---- Canvas & Rendering ----

  function isLightTheme() {
    return typeof document !== 'undefined'
      && document.documentElement
      && document.documentElement.getAttribute('data-theme') === 'light';
  }

  function resizeCanvas() {
    const canvas = $('writePadCanvas');
    const shell = $('writeCanvasShell');
    if (!canvas || !shell) return;

    const newW = Math.max(260, shell.clientWidth || 560);
    const newH = Math.max(180, shell.clientHeight || 220);

    if ((state.strokes.length > 0 || state.history.length > 0) && state.canvasCssW > 0 && state.canvasCssH > 0) {
      if (Math.abs(newW - state.canvasCssW) > 2 || Math.abs(newH - state.canvasCssH) > 2) {
        const sx = newW / state.canvasCssW;
        const sy = newH / state.canvasCssH;
        const all = new Set(state.strokes);
        state.history.forEach(h => h.forEach(s => all.add(s)));
        for (const s of all) {
          for (const pt of s.pts) {
            pt.x *= sx;
            pt.y *= sy;
          }
        }
      }
    }

    state.canvasCssW = newW;
    state.canvasCssH = newH;

    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) ? Math.min(window.devicePixelRatio, 3) : 1;
    canvas.width = Math.round(newW * dpr);
    canvas.height = Math.round(newH * dpr);
    canvas.style.width = `${newW}px`;
    canvas.style.height = `${newH}px`;

    redrawCanvas();
  }

  function drawGuideLines(ctx, w, h) {
    const light = isLightTheme();
    const faint = light ? 'rgba(99, 102, 241, 0.14)' : 'rgba(148, 163, 184, 0.14)';
    const base = light ? 'rgba(99, 102, 241, 0.28)' : 'rgba(148, 163, 184, 0.28)';

    ctx.save();
    ctx.lineWidth = 1;

    // Two comfortable writing rows so multi-word answers & Vietnamese meanings fit cleanly
    // Row 1: dashed midline (24%) + solid baseline (42%)
    ctx.strokeStyle = faint;
    ctx.setLineDash([4, 6]);
    for (const yRatio of [0.24, 0.66]) {
      const y = Math.round(h * yRatio) + 0.5;
      ctx.beginPath();
      ctx.moveTo(14, y);
      ctx.lineTo(w - 14, y);
      ctx.stroke();
    }

    // Solid baselines (Row 1 at 42%, Row 2 at 84%)
    ctx.setLineDash([]);
    ctx.strokeStyle = base;
    ctx.lineWidth = 1.2;
    for (const yRatio of [0.42, 0.84]) {
      const y = Math.round(h * yRatio) + 0.5;
      ctx.beginPath();
      ctx.moveTo(14, y);
      ctx.lineTo(w - 14, y);
      ctx.stroke();
    }

    ctx.restore();
  }

  function drawStroke(ctx, pts, inkColor) {
    if (!pts || pts.length === 0) return;
    ctx.save();
    ctx.fillStyle = inkColor;
    ctx.strokeStyle = inkColor;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (pts.length === 1) {
      const r = Math.max(1.6, 1.4 + (pts[0].p || 0.5) * 1.4);
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    let avgP = 0;
    for (let i = 0; i < pts.length; i++) avgP += (pts[i].p ?? 0.5);
    avgP /= pts.length;
    ctx.lineWidth = state.detectedStylus ? (2.3 + avgP * 2.4) : 3.2;

    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) * 0.5;
      const my = (pts[i].y + pts[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
    ctx.restore();
  }

  function redrawCanvas() {
    const canvas = $('writePadCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) return;

    const w = state.canvasCssW || 560;
    const h = state.canvasCssH || 220;
    const dpr = canvas.width && w ? canvas.width / w : 1;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    drawGuideLines(ctx, w, h);

    const inkColor = isLightTheme() ? '#1e293b' : '#f1f5ff';
    for (const s of state.strokes) drawStroke(ctx, s.pts, inkColor);
    if (state.activeStroke) drawStroke(ctx, state.activeStroke.pts, inkColor);
    if (state.erase) {
      ctx.beginPath();
      ctx.arc(state.erase.x, state.erase.y, ERASER_RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,91,107,.18)';
      ctx.strokeStyle = 'rgba(255,91,107,.8)';
      ctx.lineWidth = 1.5;
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    const ph = $('writeCanvasPlaceholder');
    if (ph) {
      ph.classList.toggle('hidden', state.strokes.length > 0 || !!state.activeStroke);
    }
  }

  function captureSnapshotDataUrl() {
    const canvas = $('writePadCanvas');
    if (!canvas || state.strokes.length === 0 || typeof canvas.toDataURL !== 'function') return '';
    try {
      return canvas.toDataURL('image/png');
    } catch (_) {
      return '';
    }
  }

  // ---- UI Sync & Recognition ----

  function setStatus(text, tone) {
    const pill = $('writeStatusPill');
    if (!pill) return;
    pill.textContent = text;
    pill.className = 'write-status-pill' + (tone ? ` is-${tone}` : '');
  }

  function renderCandidates() {
    const wrap = $('writeCandidates');
    if (!wrap) return;
    wrap.innerHTML = '';
    if (!state.candidates || state.candidates.length === 0) return;

    const currentVal = ($('writeRecognizedInput')?.value || '').trim();
    state.candidates.slice(0, 6).forEach(cand => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'write-cand-chip' + (cand === currentVal ? ' selected' : '');
      btn.textContent = cand;
      btn.addEventListener('click', () => {
        state.selectedCandidate = cand;
        state.userEditedInput = false;
        const inp = $('writeRecognizedInput');
        if (inp) inp.value = cand;
        renderCandidates();
      });
      wrap.appendChild(btn);
    });
  }

  function cancelRecognition() {
    if (state.recognizeTimer) {
      clearTimeout(state.recognizeTimer);
      state.recognizeTimer = null;
    }
    if (state.abortCtrl) {
      state.abortCtrl.abort();
      state.abortCtrl = null;
    }
    state.pendingRecognizePromise = null;
  }

  function scheduleRecognition() {
    if (state.recognizeTimer) clearTimeout(state.recognizeTimer);
    if (state.strokes.length === 0) {
      state.candidates = [];
      state.recognizedStrokeCount = 0;
      renderCandidates();
      const inp = $('writeRecognizedInput');
      if (inp && !state.userEditedInput) inp.value = '';
      setStatus('✍️ Viết đáp án vào khung dưới', '');
      return;
    }
    setStatus('⏳ Đang nhận diện chữ...', 'busy');
    state.recognizeTimer = setTimeout(() => {
      state.recognizeTimer = null;
      runRecognition();
    }, AUTO_RECOGNIZE_DELAY_MS);
  }

  async function runRecognition() {
    if (state.strokes.length === 0) return [];

    if (state.recognizedStrokeCount === state.strokes.length && state.recognizedLang === state.hwrLang && state.candidates.length > 0) {
      return state.candidates;
    }

    if (state.abortCtrl) state.abortCtrl.abort();
    const ctrl = new AbortController();
    state.abortCtrl = ctrl;

    const strokeSnapshot = state.strokes.slice();
    const strokeCount = strokeSnapshot.length;
    const lang = state.hwrLang;
    const w = state.canvasCssW;
    const h = state.canvasCssH;

    setStatus('⏳ Đang nhận diện chữ...', 'busy');

    const task = (async () => {
      let cands = [];
      try {
        cands = await recognizeWithGoogleHWR(strokeSnapshot, w, h, lang, ctrl.signal);
        try {
          cands = await addSlashReading(cands, strokeSnapshot, w, h, lang, ctrl.signal);
        } catch (_) { /* không đọc thêm được thì dùng kết quả ban đầu */ }
      } catch (err) {
        if (ctrl.signal.aborted) return state.candidates;
        cands = await recognizeWithNativeHWR(strokeSnapshot, lang);
      }
      if (ctrl.signal.aborted) return state.candidates;

      state.candidates = cands;
      state.recognizedStrokeCount = strokeCount;
      state.recognizedLang = lang;

      if (cands.length > 0) {
        if (!state.userEditedInput) {
          const inp = $('writeRecognizedInput');
          if (inp) inp.value = cands[0];
          state.selectedCandidate = null;
        }
        renderCandidates();
        setStatus(`✨ Nhận diện (${lang.toUpperCase()}) · Bấm từ khác nếu cần`, 'ok');
      } else {
        renderCandidates();
        setStatus('⚠️ Không nhận diện được — có thể gõ hoặc Tự đối chiếu', 'warn');
      }
      return cands;
    })();

    state.pendingRecognizePromise = task;
    try {
      return await task;
    } finally {
      if (state.pendingRecognizePromise === task) state.pendingRecognizePromise = null;
      if (state.abortCtrl === ctrl) state.abortCtrl = null;
    }
  }

  // ---- Pointer / Drawing Handlers ----

  function canvasCoordsFromEvent(e) {
    const canvas = $('writePadCanvas');
    const rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : { left: 0, top: 0, width: state.canvasCssW, height: state.canvasCssH };
    const w = rect.width || state.canvasCssW;
    const h = rect.height || state.canvasCssH;
    const x = ((e.clientX || 0) - rect.left) * (state.canvasCssW / w);
    const y = ((e.clientY || 0) - rect.top) * (state.canvasCssH / h);
    return {
      x: Math.max(0, Math.min(state.canvasCssW, x)),
      y: Math.max(0, Math.min(state.canvasCssH, y)),
    };
  }

  function shouldRejectWriteTouch(e) {
    if (!e || e.pointerType !== 'touch') return false;
    const now = Date.now();
    const penLock = state.lastPenAt > 0 && (now - state.lastPenAt) < 200;
    if (state.palmMode === 'pen') return true;
    if (penLock || state.activeStroke || state.erase) return true;
    if (state.palmMode === 'smart') {
      const w = Number(e.width) || 0;
      const h = Number(e.height) || 0;
      if (Math.max(w, h) >= 32 || (w * h >= 900)) return true;
    }
    return false;
  }

  function handlePointerDown(e) {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    if (typeof studyState !== 'undefined' && studyState.isAnswerShown) return;

    if (e.pointerType === 'pen') {
      state.detectedStylus = true;
      state.lastPenAt = Date.now();
    }
    if (shouldRejectWriteTouch(e)) return;
    if ((state.activeStroke || state.erase) && e.pointerId !== state.activePointerId) return;

    e.preventDefault();
    if (state.recognizeTimer) {
      clearTimeout(state.recognizeTimer);
      state.recognizeTimer = null;
    }
    if (state.abortCtrl) {
      state.abortCtrl.abort();
      state.abortCtrl = null;
    }

    const canvas = $('writePadCanvas');
    if (canvas && canvas.setPointerCapture && e.pointerId !== undefined) {
      try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    }

    const { x, y } = canvasCoordsFromEvent(e);
    // Nút Tẩy đang bật, hoặc lật đầu tẩy của bút (buttons = 32)
    if (state.eraserOn || (e.buttons & 32)) {
      state.activePointerId = e.pointerId;
      state.erase = { before: state.strokes, x, y, changed: false };
      eraseAlong(x, y, x, y);
      redrawCanvas();
      return;
    }

    if (state.strokes.length === 0) state.strokeStartTime = performance.now();
    const t = Math.max(0, Math.round(performance.now() - state.strokeStartTime));
    const p = typeof e.pressure === 'number' && e.pressure > 0 ? e.pressure : 0.5;

    state.activePointerId = e.pointerId;
    state.lastPt = { x, y };
    state.activeStroke = { pts: [{ x, y, t, p }] };
    redrawCanvas();
  }

  function handlePointerMove(e) {
    if (e.pointerType === 'pen') state.lastPenAt = Date.now();
    if (state.erase && e.pointerId === state.activePointerId) {
      e.preventDefault();
      const evts = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      for (const s of (evts.length ? evts : [e])) {
        const { x, y } = canvasCoordsFromEvent(s);
        eraseAlong(state.erase.x, state.erase.y, x, y);
        state.erase.x = x;
        state.erase.y = y;
      }
      redrawCanvas();
      return;
    }
    if (!state.activeStroke || e.pointerId !== state.activePointerId) return;
    if (state.palmMode === 'pen' && e.pointerType === 'touch') return;
    e.preventDefault();

    const evs = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    const samples = evs && evs.length ? evs : [e];
    for (const s of samples) {
      const { x, y } = canvasCoordsFromEvent(s);
      if (state.lastPt && Math.hypot(x - state.lastPt.x, y - state.lastPt.y) < 1.2) continue;
      const t = Math.max(0, Math.round(performance.now() - state.strokeStartTime));
      const p = typeof s.pressure === 'number' && s.pressure > 0 ? s.pressure : 0.5;
      state.activeStroke.pts.push({ x, y, t, p });
      state.lastPt = { x, y };
    }
    redrawCanvas();
  }

  function finishActiveStroke(e) {
    if (e && e.pointerType === 'pen') state.lastPenAt = Date.now();
    if (!state.activeStroke && !state.erase) return;
    if (e && e.pointerId !== undefined && e.pointerId !== state.activePointerId) return;
    if (state.erase) {
      const { before, changed } = state.erase;
      state.erase = null;
      state.activePointerId = null;
      if (changed) {
        pushHistory(before);
        strokesChanged();
      } else {
        redrawCanvas();
        // Chạm tẩy đã hủy lượt nhận diện đang chờ → chạy lại nếu chưa xong
        if (state.strokes.length > 0 && state.recognizedStrokeCount !== state.strokes.length) scheduleRecognition();
      }
      return;
    }
    if (state.activeStroke.pts.length > 0) {
      pushHistory(state.strokes);
      state.strokes = [...state.strokes, state.activeStroke];
    }
    state.activeStroke = null;
    state.activePointerId = null;
    state.lastPt = null;
    state.recognizedStrokeCount = -1;
    redrawCanvas();
    scheduleRecognition();
  }

  // ---- Tẩy & Hoàn tác ----

  function pushHistory(strokes) {
    state.history.push(strokes);
    if (state.history.length > HISTORY_MAX) state.history.shift();
  }

  // Sau khi tẩy / hoàn tác: vẽ lại và nhận diện lại phần còn lại
  function strokesChanged() {
    state.recognizedStrokeCount = -1;
    state.selectedCandidate = null;
    redrawCanvas();
    if (state.strokes.length === 0) cancelRecognition();
    scheduleRecognition();
  }

  // Tẩy dọc theo đoạn (x0,y0)→(x1,y1): nét cỡ một chữ cái thì bỏ cả nét,
  // nét dài viết liền nhiều chữ thì chỉ cắt đúng chỗ tẩy qua.
  function eraseAlong(x0, y0, x1, y1) {
    const a = { x: x0, y: y0 }, b = { x: x1, y: y1 };
    const letterW = state.canvasCssH * 0.35;
    const hits = (p, q) => {
      if (distToSegment(p.x, p.y, a, b) <= ERASER_RADIUS) return true;
      return !!q && (segmentsCross(p, q, a, b)
        || distToSegment(a.x, a.y, p, q) <= ERASER_RADIUS
        || distToSegment(b.x, b.y, p, q) <= ERASER_RADIUS);
    };
    const next = [];
    let changed = false;
    for (const s of state.strokes) {
      const pts = s.pts;
      if (!pts.some((p, i) => hits(p, pts[i + 1]))) { next.push(s); continue; }
      changed = true;
      const box = strokeBox(s);
      if (box.x1 - box.x0 <= letterW) continue;
      let run = [];
      const flush = () => {
        const bx = run.length > 1 ? strokeBox({ pts: run }) : null;
        if (bx && Math.max(bx.x1 - bx.x0, bx.y1 - bx.y0) >= 8) next.push({ pts: run });
        run = [];
      };
      pts.forEach((p, i) => {
        if (distToSegment(p.x, p.y, a, b) <= ERASER_RADIUS) { flush(); return; }
        run.push({ ...p });
        if (hits(p, pts[i + 1]) ) flush();
      });
      flush();
    }
    if (changed) {
      state.strokes = next;
      state.erase.changed = true;
    }
  }

  function setEraser(on) {
    state.eraserOn = !!on;
    const btn = $('writeEraserBtn');
    if (btn) {
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.classList.toggle('is-active', !!on);
    }
    $('writeCanvasShell')?.classList.toggle('is-erasing', !!on);
  }

  // ---- Mode Actions & Grading ----

  function getTargetAnswer(card) {
    const dir = typeof studyDirection !== 'undefined' ? studyDirection : 'back-to-front';
    return dir === 'back-to-front' ? card.front : card.back;
  }

  function syncDirectionUI(card) {
    const dir = typeof studyDirection !== 'undefined' ? studyDirection : 'back-to-front';
    const isBackToFront = dir === 'back-to-front';

    state.hwrLang = isBackToFront ? 'en' : 'vi';
    updateLangButton();

    const dirLabel = $('writeDirectionLabel');
    if (dirLabel) {
      dirLabel.textContent = isBackToFront ? '🇻🇳 Nhìn nghĩa ➔ 🇬🇧 Viết tiếng Anh' : '🇬🇧 Nhìn tiếng Anh ➔ 🇻🇳 Viết nghĩa';
    }
    const sideLabel = $('writeSideLabel');
    if (sideLabel) {
      sideLabel.textContent = isBackToFront ? '🇻🇳 Nghĩa tiếng Việt' : '🇬🇧 Từ tiếng Anh';
    }
    const inp = $('writeRecognizedInput');
    if (inp) {
      inp.placeholder = isBackToFront
        ? 'Chữ tiếng Anh nhận diện sẽ hiện ở đây (có thể sửa tay)...'
        : 'Nghĩa tiếng Việt nhận diện sẽ hiện ở đây (có thể sửa tay)...';
    }

    if (card && typeof renderCardContent === 'function') {
      renderCardContent('writeCardFront', isBackToFront ? card.back : card.front, isBackToFront ? card.backImage : card.frontImage);
    }
  }

  function updateLangButton() {
    const btn = $('writeLangToggleBtn');
    if (!btn) return;
    btn.textContent = state.hwrLang === 'vi' ? '🌐 VI' : '🌐 EN';
    btn.title = state.hwrLang === 'vi' ? 'Đang nhận diện tiếng Việt (nhấn để đổi sang EN)' : 'Đang nhận diện tiếng Anh (nhấn để đổi sang VI)';
  }

  function updatePalmButton() {
    const btn = $('writePalmBtn');
    if (!btn) return;
    const isOn = state.palmMode !== 'off';
    btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    btn.classList.toggle('is-active', isOn);
    btn.textContent = state.palmMode === 'pen' ? '✋ Chỉ bút' : state.palmMode === 'smart' ? '🖐️ Lọc tì tay' : '☝️ Tự do';
    btn.title = state.palmMode === 'pen'
      ? 'Chỉ nhận bút stylus (bấm để đổi chế độ)'
      : state.palmMode === 'smart'
        ? 'Lọc tì tay theo kích thước tiếp xúc (bấm để đổi chế độ)'
        : 'Tự do: nhận cả ngón tay, bút & chuột (bấm để đổi chế độ)';
  }

  // keepHistory: bấm nút Xóa thì vẫn Hoàn tác lại được; sang thẻ mới thì không
  function clearPad(keepHistory = false) {
    cancelRecognition();
    if (keepHistory === true) {
      if (state.strokes.length > 0) pushHistory(state.strokes);
    } else {
      state.history = [];
    }
    setEraser(false);
    state.strokes = [];
    state.activeStroke = null;
    state.erase = null;
    state.candidates = [];
    state.selectedCandidate = null;
    state.userEditedInput = false;
    state.recognizedStrokeCount = 0;
    const inp = $('writeRecognizedInput');
    if (inp) inp.value = '';
    renderCandidates();
    setStatus('✍️ Viết đáp án vào khung dưới', '');
    redrawCanvas();
  }

  function undoStroke() {
    if (state.history.length === 0 || state.activeStroke || state.erase) return;
    state.strokes = state.history.pop();
    strokesChanged();
  }

  function setLang(lang) {
    state.hwrLang = lang === 'vi' ? 'vi' : 'en';
    state.recognizedStrokeCount = -1;
    updateLangButton();
    if (state.strokes.length > 0) runRecognition();
  }

  function togglePalmRejection() {
    const order = ['off', 'pen', 'smart'];
    state.palmMode = order[(order.indexOf(state.palmMode) + 1) % order.length];
    try { localStorage.setItem(PALM_STORAGE_KEY, state.palmMode); } catch (_) {}
    updatePalmButton();
    if (typeof showToast === 'function') {
      const msg = state.palmMode === 'pen'
        ? '✋ Chế độ Chỉ bút: chỉ nhận bút cảm ứng, chặn hoàn toàn lòng bàn tay'
        : state.palmMode === 'smart'
          ? '🖐️ Chế độ Lọc tì tay: đầu bút nhỏ viết được, lòng bàn tay to bị chặn'
          : '☝️ Chế độ Tự do: ngón tay, bút và chuột đều viết được';
      showToast(msg, 'info');
    }
  }

  function showHint() {
    if (!state.currentCard) return;
    const target = getTargetAnswer(state.currentCard);
    state.hintLevel += 1;
    const hint = buildProgressiveHint(target, state.hintLevel);
    const el = $('writeHintDisplay');
    if (el && hint) {
      el.textContent = `💡 Gợi ý: ${hint}`;
      el.classList.remove('hidden');
    }
  }

  function showCard(card) {
    if (!card) return;
    state.currentCard = card;
    state.hintLevel = 0;
    state.userEditedInput = false;
    state.selectedCandidate = null;
    if (typeof studyState !== 'undefined') studyState.isAnswerShown = false;

    const area = $('writeModeArea');
    if (area) area.classList.remove('hidden');

    syncDirectionUI(card);

    const hintEl = $('writeHintDisplay');
    if (hintEl) { hintEl.textContent = ''; hintEl.classList.add('hidden'); }

    const inpWrap = $('writeInputWrap');
    const resWrap = $('writeResultWrap');
    if (inpWrap) inpWrap.classList.remove('hidden');
    if (resWrap) resWrap.classList.add('hidden');

    clearPad();
    updatePalmButton();

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resizeCanvas());
    } else {
      resizeCanvas();
    }

    const dir = typeof studyDirection !== 'undefined' ? studyDirection : 'back-to-front';
    if (dir !== 'back-to-front' && typeof autoPlayCardAudio === 'function') {
      autoPlayCardAudio(card);
    }
  }

  function showResultPanel(badgeText, badgeClass, userAnswerHtml, targetAnswer, suggestedRating, card) {
    $('writeInputWrap')?.classList.add('hidden');
    $('writeResultWrap')?.classList.remove('hidden');

    const badge = $('writeMatchBadge');
    if (badge) {
      badge.textContent = badgeText;
      badge.className = `type-match-badge ${badgeClass}`;
    }

    const snapUrl = captureSnapshotDataUrl();
    const snapWrap = $('writeSnapshotWrap');
    const snapImg = $('writeSnapshotImg');
    if (snapWrap && snapImg) {
      if (snapUrl) {
        snapImg.src = snapUrl;
        snapWrap.classList.remove('hidden');
      } else {
        snapImg.removeAttribute('src');
        snapWrap.classList.add('hidden');
      }
    }

    const yourEl = $('writeYourAnswer');
    if (yourEl) yourEl.innerHTML = userAnswerHtml;

    const correctEl = $('writeCorrectAnswer');
    if (correctEl) correctEl.textContent = targetAnswer || '';

    const exEl = $('writeExampleDisplay');
    if (exEl) {
      if (card.example) {
        exEl.textContent = card.example;
        exEl.classList.remove('hidden');
      } else {
        exEl.classList.add('hidden');
      }
    }

    if (typeof studyState !== 'undefined') {
      studyState.typeSuggestedRating = suggestedRating;
      studyState.isAnswerShown = true;
    }

    if (typeof cardBeforeSessionRating === 'function' && typeof previewInterval === 'function') {
      const base = cardBeforeSessionRating(card);
      const intervalMap = [
        ['writeRatingAgainNext', 1],
        ['writeRatingHardNext', 2],
        ['writeRatingGoodNext', 3],
        ['writeRatingEasyNext', 4],
      ];
      for (const [elId, rating] of intervalMap) {
        const el = $(elId);
        if (el) el.textContent = previewInterval(base, rating);
      }
    }

    const dir = typeof studyDirection !== 'undefined' ? studyDirection : 'back-to-front';
    if (dir === 'back-to-front' && typeof autoPlayCardAudio === 'function') {
      autoPlayCardAudio(card);
    }
  }

  function revealAnswer() {
    const card = (typeof studyState !== 'undefined' && studyState.queue)
      ? studyState.queue[studyState.currentIndex]
      : state.currentCard;
    if (!card || (typeof studyState !== 'undefined' && studyState.isAnswerShown)) return;

    const targetAnswer = getTargetAnswer(card);
    const recognizedVal = ($('writeRecognizedInput')?.value || '').trim();
    const previewHtml = recognizedVal
      ? escapeHtml(recognizedVal)
      : '<span style="color:var(--text-3)">(Xem chữ viết tay của bạn ở ảnh trên)</span>';

    showResultPanel(
      '👀 Tự đối chiếu với chữ viết của bạn',
      'match-good',
      previewHtml,
      targetAnswer,
      3,
      card
    );
  }

  async function checkAnswer() {
    const card = (typeof studyState !== 'undefined' && studyState.queue)
      ? studyState.queue[studyState.currentIndex]
      : state.currentCard;
    if (!card || (typeof studyState !== 'undefined' && studyState.isAnswerShown)) return;

    const inp = $('writeRecognizedInput');
    if (inp) inp.blur();

    // Ensure recognition has completed for current strokes if user hasn't manually edited text
    if (state.strokes.length > 0 && !state.userEditedInput) {
      if (state.recognizeTimer) {
        clearTimeout(state.recognizeTimer);
        state.recognizeTimer = null;
        await runRecognition();
      } else if (state.pendingRecognizePromise) {
        await state.pendingRecognizePromise;
      } else if (state.recognizedStrokeCount !== state.strokes.length) {
        await runRecognition();
      }
      // Trong lúc chờ nhận diện, người học có thể đã sang thẻ khác / đã xem đáp án / đã thoát
      if (typeof studyState !== 'undefined' && studyState.queue
          && (studyState.queue[studyState.currentIndex] !== card || studyState.isAnswerShown)) return;
    }

    const targetAnswer = getTargetAnswer(card);
    const inputVal = (inp?.value || '').trim();

    let userText = inputVal;
    if (!state.userEditedInput && state.selectedCandidate === null && state.candidates.length > 0) {
      userText = pickBestCandidateForTarget(state.candidates, targetAnswer) || inputVal;
      if (inp && userText) inp.value = userText;
    }

    // If completely offline & HWR returned nothing despite user drawing strokes, drop cleanly into self-check reveal
    if (!userText && state.strokes.length > 0) {
      revealAnswer();
      return;
    }

    const result = defaultEvalAnswer(userText, targetAnswer);
    const pct = result.pct;

    let badgeText;
    let badgeClass;
    let suggested;
    if (pct >= 80) {
      badgeText = `✅ Chính xác ${pct}%`;
      badgeClass = 'match-perfect';
      suggested = 3;
    } else if (pct >= 55) {
      badgeText = `🟡 Gần đúng ${pct}% (Chấp nhận)`;
      badgeClass = 'match-ok';
      suggested = 2;
    } else {
      badgeText = `❌ Chưa khớp (${pct}%)`;
      badgeClass = 'match-bad';
      suggested = 1;
    }

    const diffHtml = buildAnswerDiffHtml(userText, targetAnswer);
    showResultPanel(badgeText, badgeClass, diffHtml, targetAnswer, suggested, card);
  }

  // ---- Event Wiring ----

  function bindEvents() {
    const canvas = $('writePadCanvas');
    if (canvas) {
      canvas.addEventListener('pointerdown', handlePointerDown);
      canvas.addEventListener('pointermove', handlePointerMove);
      canvas.addEventListener('pointerup', finishActiveStroke);
      canvas.addEventListener('pointercancel', finishActiveStroke);
    }

    $('writeUndoBtn')?.addEventListener('click', undoStroke);
    $('writeClearBtn')?.addEventListener('click', () => clearPad(true));
    $('writeEraserBtn')?.addEventListener('click', () => setEraser(!state.eraserOn));
    $('writeHintBtn')?.addEventListener('click', showHint);
    $('writePalmBtn')?.addEventListener('click', togglePalmRejection);
    $('writeSubmitBtn')?.addEventListener('click', () => checkAnswer());
    $('writeRevealBtn')?.addEventListener('click', revealAnswer);

    $('writeLangToggleBtn')?.addEventListener('click', () => {
      setLang(state.hwrLang === 'en' ? 'vi' : 'en');
    });

    $('writeSwitchDirectionBtn')?.addEventListener('click', () => {
      if (typeof studyDirection !== 'undefined' && typeof db !== 'undefined') {
        studyDirection = studyDirection === 'back-to-front' ? 'front-to-back' : 'back-to-front';
        db.settings.studyDirection = studyDirection;
        document.querySelectorAll('.study-direction-btn').forEach(b => {
          b.classList.toggle('selected', b.dataset.direction === studyDirection);
        });
        const card = (typeof studyState !== 'undefined' && studyState.queue)
          ? studyState.queue[studyState.currentIndex]
          : state.currentCard;
        if (card) showCard(card);
        if (typeof showToast === 'function') {
          showToast(studyDirection === 'back-to-front' ? 'Chuyển sang: Nhìn nghĩa ➔ Viết tiếng Anh' : 'Chuyển sang: Nhìn tiếng Anh ➔ Viết nghĩa', 'info');
        }
      }
    });

    const inp = $('writeRecognizedInput');
    if (inp) {
      inp.addEventListener('input', () => {
        state.userEditedInput = true;
        state.selectedCandidate = null;
        renderCandidates();
      });
      inp.addEventListener('keydown', e => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        e.stopPropagation();
        checkAnswer();
      });
    }

    const shell = $('writeCanvasShell');
    if (shell && typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => {
        const area = $('writeModeArea');
        if (area && !area.classList.contains('hidden')) resizeCanvas();
      });
      ro.observe(shell);
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('resize', () => {
        const area = $('writeModeArea');
        if (area && !area.classList.contains('hidden')) resizeCanvas();
      });
    }
  }

  bindEvents();

  const api = {
    showCard,
    checkAnswer,
    revealAnswer,
    undo: undoStroke,
    clear: () => clearPad(true),
    findSlashStrokes,
    cancelPending: cancelRecognition,
    setLang,
    togglePalmRejection,
    showHint,
    runRecognition,
    // Pure helpers exported for tests
    serializeStrokesForHWR,
    parseGoogleHwrResponse,
    pickBestCandidateForTarget,
    buildProgressiveHint,
    buildAnswerDiffHtml,
    _getState: () => state,
  };

  if (typeof window !== 'undefined') {
    window.MemoWriteStudy = api;
  }
})();
