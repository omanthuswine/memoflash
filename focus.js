/* ================================================================
   GÓC HỌC TẬP (focus.js) – bấm giờ Pomodoro / tự do, thống kê giờ học theo ngày / tuần / tháng,
   câu nói truyền động lực, xóa thống kê theo môn.
   Dùng chung db / saveDB / showToast / showUndoToast / showConfirm / escHtml / navigateTo / uid của app.js.

   • Dữ liệu nằm trong file dữ liệu chung: db.focus = { days: {'YYYY-MM-DD': giây}, subj: {môn: {'YYYY-MM-DD': giây}},
     log: [400 phiên gần nhất] }, cài đặt ở db.settings.focus. Chỉ lưu 1 lần khi xong 1 phiên – không ghi dữ liệu mỗi giây.
   • Đồng hồ đang chạy lưu ở localStorage theo mốc thời gian → tải lại trang / đóng tab / mở tab khác vẫn đúng giờ.
   • Bộ đếm 1 giây chỉ chạy khi đang bấm giờ; câu nói tiếng Anh tải khi cần (cần mạng).
   ================================================================ */
(() => {
  const $ = id => document.getElementById(id);
  const TIMER_KEY = 'memoflash_focus_timer';
  const RECORDED_KEY = 'memoflash_focus_last_recorded'; // chống 2 tab cùng ghi 1 phiên
  const QUOTE_CACHE_KEY = 'memoflash_quotes_en';
  const LOG_MAX = 400;
  const DEFAULTS = {
    focusMin: 25, shortMin: 5, longMin: 15, longEvery: 4, goalMin: 120,
    autoBreak: true, autoFocus: false, sound: true, notify: false,
    quoteLang: 'mix', chart: '7',
    blockEnabled: true, blockOpenTabs: true,
    blockSites: ['facebook.com', 'youtube.com', 'tiktok.com', 'instagram.com'],
    blockSchedule: { enabled: true, entries: [ // giờ hành chính
      { id: 'work-am', name: 'Làm việc', days: [1, 2, 3, 4, 5], from: '08:00', to: '12:00' },
      { id: 'work-pm', name: 'Làm việc', days: [1, 2, 3, 4, 5], from: '13:00', to: '17:00' },
    ] },
    appBlock: { enabled: false, apps: [] }, // chặn app trên Windows: apps = [{ exe: 'steam', label: 'Steam' }]
  };
  const PHASE_NAME = { focus: 'Tập trung', short: 'Giải lao ngắn', long: 'Giải lao dài' };
  const WEEKDAY = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  let ready = false;

  // ─────────────────────────── Dữ liệu ───────────────────────────
  function cfg() {
    const cur = db.settings.focus;
    if (!cur || Object.keys(DEFAULTS).some(k => !(k in cur))) {
      db.settings.focus = { ...JSON.parse(JSON.stringify(DEFAULTS)), ...(cur || {}) }; // bản sao: thêm/xóa trang không được sửa vào giá trị mặc định
      delete db.settings.focus.readLang; // bản đầu: bài đọc Wikipedia tiếng Anh (dài) → nay mặc định bài AI tiếng Việt
    }
    return db.settings.focus;
  }
  function store() {
    if (!db.focus || typeof db.focus !== 'object') db.focus = { days: {}, log: [] };
    const f = db.focus;
    if (!f.days) f.days = {};
    if (!Array.isArray(f.log)) f.log = [];
    if (!f.subj) { // giờ học theo môn – dữ liệu bản đầu chưa có thì tính lại từ nhật ký các phiên
      f.subj = {};
      f.log.forEach(s => addSpan(subjDays(s.label, f), Date.parse(s.start), s.sec, 1));
    }
    return f;
  }
  // Tên môn: bỏ khoảng trắng thừa, không phân biệt hoa thường ("toán" và "Toán" là một môn)
  const normSubj = s => (s || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi');
  function subjKey(label, subj) {
    const l = (label || '').trim().replace(/\s+/g, ' ');
    if (!l) return '';
    const low = l.toLocaleLowerCase('vi');
    return Object.keys(subj).find(k => k.toLocaleLowerCase('vi') === low) || l;
  }
  function subjDays(label, f) {
    const k = subjKey(label, f.subj);
    return f.subj[k] || (f.subj[k] = {});
  }
  const subjName = k => k || 'Chưa ghi môn';
  const pad = n => String(n).padStart(2, '0');
  const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const addDaysTo = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  function fmtDur(sec) {
    const m = Math.round(sec / 60);
    if (m < 60) return `${m}p`;
    const h = Math.floor(m / 60), r = m % 60;
    return r ? `${h}h${pad(r)}` : `${h}h`;
  }
  function fmtClock(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return h ? `${h}:${pad(m)}:${pad(x)}` : `${pad(m)}:${pad(x)}`;
  }

  // Cộng (sign = 1) / trừ (sign = -1) giây học vào từng ngày của bảng days; học qua nửa đêm thì chia cho 2 ngày
  function addSpan(days, startMs, sec, sign) {
    let t = startMs, left = sec;
    while (left > 0) {
      const d = new Date(t);
      const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
      const part = Math.min(left, Math.max(1, Math.ceil((next - t) / 1000)));
      const k = dayKey(t);
      days[k] = Math.max(0, (days[k] || 0) + sign * part);
      if (!days[k]) delete days[k];
      left -= part;
      t = next;
    }
  }

  let recordedPid = ''; // phiên vừa lưu – không cộng dồn "đang học" lần nữa
  function recordStudy(sec, endMs, label, pid, minSec = 60) {
    sec = Math.round(sec);
    if (!ready || !(sec >= minSec)) return false; // dưới 1 phút không tính
    if (pid) {
      recordedPid = pid;
      try {
        if (localStorage.getItem(RECORDED_KEY) === pid) return false;
        localStorage.setItem(RECORDED_KEY, pid);
      } catch {}
    }
    const f = store(), start = endMs - sec * 1000, k = subjKey(label, f.subj);
    addSpan(f.days, start, sec, 1);
    addSpan(subjDays(k, f), start, sec, 1);
    f.log.unshift({ id: uid(), start: new Date(start).toISOString(), sec, label: k });
    if (f.log.length > LOG_MAX) f.log.length = LOG_MAX;
    // Báo cho bảng Kế hoạch (focus-plan.js) cộng giờ vào việc đang làm – trước saveDB để lưu chung 1 lần
    document.dispatchEvent(new CustomEvent('memoflash:study', { detail: { sec, label: k, fromTimer: !!pid } }));
    saveDB();
    document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
    if (viewVisible()) renderStats();
    return true;
  }

  async function deleteSession(id) {
    const f = store();
    const s = f.log.find(x => x.id === id);
    if (!s) return;
    const ok = await showConfirm('Xóa phiên học', `Xóa phiên ${fmtDur(s.sec)}${s.label ? ` – ${s.label}` : ''} khỏi thống kê?`);
    if (!ok) return;
    const st = Date.parse(s.start), k = subjKey(s.label, f.subj);
    addSpan(f.days, st, s.sec, -1);
    if (f.subj[k]) {
      addSpan(f.subj[k], st, s.sec, -1);
      if (!Object.keys(f.subj[k]).length) delete f.subj[k];
    }
    f.log.splice(f.log.indexOf(s), 1);
    saveDB();
    document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
    renderStats();
  }

  async function deleteSubjectStats(subj) {
    const f = store();
    const hasSubj = Object.prototype.hasOwnProperty.call(f.subj, subj);
    const savedDays = hasSubj ? { ...f.subj[subj] } : {};
    const total = Object.values(savedDays).reduce((a, b) => a + b, 0);
    const normTarget = normSubj(subj);
    const matchingLogs = f.log.filter(s => normSubj(s.label) === normTarget);
    if (total <= 0 && matchingLogs.length === 0) return;

    const ok = await showConfirm(
      'Xóa thống kê môn học',
      `Xóa toàn bộ ${fmtDur(total)} giờ học của môn "${subjName(subj)}"? Tổng giờ học chung sẽ được trừ tương ứng.`
    );
    if (!ok) return;

    for (const [day, sec] of Object.entries(savedDays)) {
      f.days[day] = Math.max(0, (f.days[day] || 0) - sec);
      if (!f.days[day]) delete f.days[day];
    }
    delete f.subj[subj];
    f.log = f.log.filter(s => normSubj(s.label) !== normTarget);
    if (viewSubj === subj) { viewSubj = ALL; logLimit = 8; }

    saveDB();
    renderStats();
    renderTimerUI();
    document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));

    showUndoToast(`Đã xóa thống kê môn "${subjName(subj)}" (${fmtDur(total)})`, () => {
      const f2 = store();
      if (!f2.subj[subj]) f2.subj[subj] = {};
      for (const [day, sec] of Object.entries(savedDays)) {
        f2.days[day] = (f2.days[day] || 0) + sec;
        f2.subj[subj][day] = (f2.subj[subj][day] || 0) + sec;
      }
      if (!Object.keys(f2.subj[subj]).length) delete f2.subj[subj];
      const existingIds = new Set(f2.log.map(x => x.id));
      for (const item of matchingLogs) {
        if (!existingIds.has(item.id)) f2.log.push(item);
      }
      f2.log.sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
      if (f2.log.length > LOG_MAX) f2.log.length = LOG_MAX;
      saveDB();
      renderStats();
      renderTimerUI();
      document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
    });
  }

  // ─────────────────────────── Bấm giờ ───────────────────────────
  // segSec: số giây của phiên này đã lưu cho môn trước (khi đổi môn giữa chừng)
  const freshTimer = (mode = 'pomodoro') => ({ mode, phase: 'focus', running: false, startedAt: 0, before: 0, duration: 0, cycle: 0, label: '', pid: '', segSec: 0 });
  function loadTimer() {
    try { const t = JSON.parse(localStorage.getItem(TIMER_KEY)); if (t && t.mode) return t; } catch {}
    return freshTimer();
  }
  let T = loadTimer();
  const saveTimer = () => { try { localStorage.setItem(TIMER_KEY, JSON.stringify(T)); } catch {} };
  const elapsed = () => T.before + (T.running ? Date.now() - T.startedAt : 0);
  const inSession = () => T.running || T.before > 0;
  const phaseMin = p => (p === 'focus' ? cfg().focusMin : p === 'short' ? cfg().shortMin : cfg().longMin);
  const nextBreak = () => (T.cycle % cfg().longEvery === 0 ? 'long' : 'short');
  const duration = () => T.duration || phaseMin(T.phase) * 60000;
  const shownMs = () => (T.mode === 'stopwatch' ? elapsed() : Math.max(0, duration() - elapsed()));
  const focusMs = () => (T.mode === 'pomodoro' ? Math.min(elapsed(), duration()) : elapsed()); // thời gian học của phiên (Pomodoro không quá 1 phiên)

  // ── Tắt app khi đang bấm giờ → đồng hồ tự tạm dừng đúng lúc tắt, không chạy ngầm.
  //    Tải lại trang (F5) / mở lại trong 30 giây thì chạy tiếp; còn tab MemoFlash khác đang mở thì tab đó chạy tiếp.
  const ALIVE_KEY = 'memoflash_focus_alive'; // tab đang bấm giờ ghi mốc "còn mở" mỗi 10 giây
  const REOPEN_MS = 30000, DEAD_MS = 120000;
  let autoPausedAt = 0, aliveWritten = 0;
  function touchAlive() {
    aliveWritten = Date.now();
    try { localStorage.setItem(ALIVE_KEY, String(aliveWritten)); } catch {}
  }
  (function pauseIfClosed() {
    if (!T.running) return;
    const now = Date.now();
    let alive = 0, at = 0;
    try { alive = Number(localStorage.getItem(ALIVE_KEY)) || 0; } catch {}
    if (T.closedAt) at = now - T.closedAt > REOPEN_MS ? T.closedAt : 0;
    else if (alive && now - alive > DEAD_MS) at = alive; // trình duyệt bị tắt đột ngột (treo máy, mất điện): dừng ở lần cuối còn mở
    delete T.closedAt;
    // Pomodoro đã hết giờ trước lúc tắt → để nguyên, lúc mở app sẽ ghi đủ phiên như bình thường
    if (at && !(T.mode === 'pomodoro' && T.startedAt + duration() - T.before <= at)) {
      T.before += Math.max(0, at - T.startedAt);
      T.running = false;
      T.pausedAt = at;
      autoPausedAt = at;
    }
    saveTimer();
  })();
  window.addEventListener('pagehide', () => { if (T.running) { T.closedAt = Date.now(); saveTimer(); } });

  // Lúc học cuối cùng của phiên: đang chạy = bây giờ, đang tạm dừng = lúc bấm tạm dừng.
  // Giờ học luôn được ghi vào thời điểm này (tạm dừng thứ 7, chủ nhật mới bấm Kết thúc → vẫn tính cho thứ 7).
  function lastActive() {
    if (T.running) return Date.now();
    if (T.pausedAt) return T.pausedAt;
    let alive = 0; // đồng hồ tạm dừng từ bản cũ (chưa ghi lúc dừng) → lần cuối đồng hồ còn chạy
    try { alive = Number(localStorage.getItem(ALIVE_KEY)) || 0; } catch {}
    return Math.min(Date.now(), Math.max(T.startedAt || 0, alive)) || Date.now();
  }
  // Lưu phần đã học của phiên (kể từ lần lưu trước) vào thời điểm endMs, đồng hồ giữ nguyên. Dưới 1 phút thì để dồn tiếp.
  function commitSegment(endMs) {
    const seg = T.segSec || 0, done = Math.floor(focusMs() / 1000) - seg;
    if (done >= 60 && recordStudy(done, endMs, T.label, `${T.pid}#${seg}`, 1)) {
      T.segSec = seg + done;
      return done;
    }
    return 0;
  }

  function startPhase(phase, run) {
    T.phase = phase;
    T.before = 0;
    T.segSec = 0;
    delete T.pausedAt;
    T.running = run;
    T.startedAt = Date.now();
    T.duration = T.mode === 'pomodoro' ? phaseMin(phase) * 60000 : 0;
    if (phase === 'focus') T.pid = uid();
    saveTimer();
    afterChange();
  }

  // Đổi môn giữa phiên: phần đã học lưu cho môn cũ, từ lúc đổi tính cho môn mới (đồng hồ vẫn chạy tiếp)
  function changeLabel(label) {
    label = (label || '').trim().replace(/\s+/g, ' ');
    const old = T.label || '';
    if (label === old) return;
    if (T.phase === 'focus' && inSession() && label.toLocaleLowerCase('vi') !== old.toLocaleLowerCase('vi')) {
      const done = commitSegment(lastActive()); // học chưa tới 1 phút thì tính luôn cho môn mới
      if (done) showToast(`Đã lưu ${fmtDur(done)} cho ${old || 'phần chưa ghi môn'} – từ giờ tính cho ${label || '(chưa ghi môn)'}`, 'success');
    }
    T.label = label;
    saveTimer();
    renderTimerUI();
    renderStats();
  }

  function start() {
    unlockAudio();
    if (T.running) return;
    if ($('focusLabel')) changeLabel($('focusLabel').value);
    if (!inSession()) { startPhase(T.phase, true); return; } // phiên mới (hoặc giờ nghỉ đang chờ bắt đầu)
    // Tạm dừng từ hôm trước, hôm nay học tiếp → phần đã học lưu cho ngày hôm trước, phần học tiếp tính cho hôm nay
    if (T.phase === 'focus' && dayKey(lastActive()) !== dayKey(Date.now())) commitSegment(lastActive());
    T.running = true;
    T.startedAt = Date.now();
    delete T.pausedAt;
    saveTimer();
    afterChange();
  }
  function pause() {
    if (!T.running) return;
    T.before = Math.max(1, elapsed());
    T.running = false;
    T.pausedAt = Date.now();
    saveTimer();
    afterChange();
  }
  const toggle = () => (T.running ? pause() : start());

  function stop() {
    if (isStrictPomodoroLock()) {
      showToast('🔒 Đang khóa Pomodoro: cần hoàn thành hết phiên tập trung mới mở khóa web!', 'warning');
      return;
    }
    if (!inSession() && !T.cycle && T.phase === 'focus') return;
    const seg = T.segSec || 0;
    const sec = T.phase === 'focus' ? focusMs() / 1000 - seg : 0;
    const saved = sec > 0 && recordStudy(sec, lastActive(), T.label, T.pid, seg ? 1 : 60);
    const { mode, label } = T;
    T = freshTimer(mode);
    T.label = label;
    saveTimer();
    afterChange();
    if (saved) showToast(`Đã lưu ${fmtDur(sec)} học${label ? ` – ${label}` : ''}`, 'success');
    else if (sec > 0 && !seg) showToast('Dưới 1 phút nên không tính vào giờ học', 'info');
  }

  function skip() {
    if (T.mode !== 'pomodoro') return;
    if (T.phase === 'focus') {
      if (isStrictPomodoroLock()) {
        showToast('🔒 Đang khóa Pomodoro: không thể bỏ qua phiên tập trung trước khi hết giờ!', 'warning');
        return;
      }
      if (!inSession()) return;
      recordStudy(focusMs() / 1000 - (T.segSec || 0), lastActive(), T.label, T.pid, T.segSec ? 1 : 60);
      T.cycle++;
      startPhase(nextBreak(), cfg().autoBreak);
      onBreakStart();
    } else {
      startPhase('focus', cfg().autoFocus);
    }
  }

  // Hết giờ 1 phiên. catchUp = phiên đã hết từ lâu (máy ngủ / đóng tab) → ghi đúng giờ, rồi chờ sẵn phiên học mới
  function completePhase(catchUp) {
    if (T.phase === 'focus') {
      const endMs = T.startedAt + (duration() - T.before);
      recordStudy(duration() / 1000 - (T.segSec || 0), endMs, T.label, T.pid, T.segSec ? 1 : 60);
      T.cycle++;
      if (catchUp) {
        alertUser(`Đã lưu phiên học ${phaseMin('focus')} phút kết thúc lúc ${new Date(endMs).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`, true);
        startPhase('focus', false);
        return;
      }
      const br = nextBreak();
      alertUser(`Hết ${phaseMin('focus')} phút học! Giải lao ${phaseMin(br)} phút ☕`);
      startPhase(br, cfg().autoBreak);
      onBreakStart();
    } else {
      alertUser('Hết giờ nghỉ – quay lại học thôi! 💪', catchUp);
      startPhase('focus', cfg().autoFocus && !catchUp);
    }
  }

  // Giây của phiên học đang chạy (chưa lưu) – để thống kê cộng dồn ngay trong lúc học, cả Pomodoro lẫn bấm giờ tự do
  function liveSec() {
    if (T.phase !== 'focus' || !inSession() || (T.pid && T.pid === recordedPid)) return 0;
    const s = Math.floor(focusMs() / 1000) - (T.segSec || 0);
    return s >= (T.segSec ? 1 : 60) ? s : 0;
  }
  let lastLiveMin = 0;
  function syncLiveStats() { // thống kê hiện theo phút → chỉ vẽ lại khi số phút đang học thay đổi
    const m = Math.floor(liveSec() / 60);
    if (m !== lastLiveMin) { lastLiveMin = m; renderStats(); }
  }
  function tick() {
    if (T.running) {
      if (Date.now() - aliveWritten > 10000) touchAlive();
      if (T.closedAt) { delete T.closedAt; saveTimer(); } // tab khác vừa đóng nhưng tab này vẫn mở → chạy tiếp
    }
    if (T.mode === 'pomodoro' && T.running && elapsed() >= duration() && ready) {
      completePhase(elapsed() - duration() > 60000);
    }
    renderTimerUI();
    syncLiveStats();
  }
  let tickId = 0;
  function syncTick() {
    if (T.running && !tickId) { touchAlive(); tickId = setInterval(tick, 1000); }
    else if (!T.running && tickId) { clearInterval(tickId); tickId = 0; }
  }
  function afterChange() { syncTick(); renderTimerUI(); syncLiveStats(); syncBlocker(); }

  // Tab khác bấm giờ / tạm dừng → cập nhật theo
  window.addEventListener('storage', e => {
    if (e.key !== TIMER_KEY) return;
    T = loadTimer();
    afterChange();
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tick(); });

  // ─────────────────────────── Báo hết giờ ───────────────────────────
  let audioCtx = null;
  function unlockAudio() {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch {}
  }
  document.addEventListener('pointerdown', unlockAudio, { once: true });
  function beep() {
    if (!audioCtx || audioCtx.state !== 'running') return;
    const t0 = audioCtx.currentTime;
    [0, 0.28, 0.56].forEach(dt => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, t0 + dt);
      g.gain.exponentialRampToValueAtTime(0.22, t0 + dt + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.22);
      o.connect(g).connect(audioCtx.destination);
      o.start(t0 + dt);
      o.stop(t0 + dt + 0.24);
    });
  }
  function alertUser(msg, quiet) {
    showToast(msg, 'info');
    if (quiet) return;
    if (cfg().sound) beep();
    if (cfg().notify && window.Notification?.permission === 'granted' && document.visibilityState !== 'visible') {
      try { new Notification('MemoFlash', { body: msg }); } catch {}
    }
  }

  // ─────────────────────────── Hiển thị đồng hồ ───────────────────────────
  const RING = 2 * Math.PI * 90;
  const BASE_TITLE = document.title;
  const viewVisible = () => !!$('view-focus')?.classList.contains('active');

  function renderTimerUI() {
    const ms = shownMs();
    const clock = fmtClock(T.mode === 'stopwatch' ? ms : Math.ceil(ms / 1000) * 1000);
    const icon = T.mode === 'stopwatch' ? '⏱️' : T.phase === 'focus' ? '🍅' : '☕';
    const on = inSession();

    const mini = $('focusMini');
    if (mini) {
      mini.classList.toggle('hidden', !on);
      mini.classList.toggle('paused', on && !T.running);
      mini.classList.toggle('break', T.phase !== 'focus');
      $('focusMiniIcon').textContent = icon;
      $('focusMiniTime').textContent = clock;
      $('focusMiniToggle').textContent = T.running ? '⏸' : '▶';
    }
    document.title = on ? `${T.running ? '' : '⏸ '}${icon} ${clock} · MemoFlash` : BASE_TITLE;
    const frac = T.mode === 'stopwatch' ? (elapsed() % 3600000) / 3600000 : Math.min(1, elapsed() / duration());
    syncFullscreenUI(clock, frac, on);
    if (!viewVisible()) return;

    $('focusTime').textContent = clock;
    $('focusPhase').textContent = T.mode === 'stopwatch'
      ? (on ? (T.running ? 'Đang học' : 'Tạm dừng') : 'Bấm giờ tự do')
      : PHASE_NAME[T.phase] + (on && !T.running ? ' · tạm dừng' : '');
    $('focusCycle').textContent = T.mode === 'pomodoro' && T.cycle
      ? `Đã xong ${T.cycle} phiên · nghỉ dài sau ${cfg().longEvery - (T.cycle % cfg().longEvery)} phiên nữa`
      : '';
    $('focusRingFg').style.strokeDashoffset = (RING * (1 - frac)).toFixed(1);
    document.querySelector('.focus-timer-card')?.classList.toggle('is-break', T.phase !== 'focus');

    const strictLock = isStrictPomodoroLock();
    $('focusStartBtn').textContent = T.running ? '⏸ Tạm dừng'
      : on ? '▶ Tiếp tục'
      : T.phase !== 'focus' ? '▶ Bắt đầu nghỉ' : '▶ Bắt đầu';
    $('focusStopBtn').disabled = (!on && !T.cycle) || strictLock;
    $('focusStopBtn').title = strictLock ? '🔒 Hoàn thành hết phiên Pomodoro mới có thể dừng và mở khóa web' : '';
    $('focusSkipBtn').classList.toggle('hidden', T.mode !== 'pomodoro');
    $('focusSkipBtn').disabled = (T.phase === 'focus' && !on) || strictLock;
    $('focusSkipBtn').title = strictLock ? '🔒 Không thể bỏ qua phiên Pomodoro khi đang khóa chặn web' : '';
    document.querySelectorAll('.focus-mode').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === T.mode);
      b.disabled = on && b.dataset.mode !== T.mode;
    });
    const presets = $('focusPresets');
    if (presets) {
      presets.classList.toggle('hidden', T.mode !== 'pomodoro' || on);
      const curPreset = `${cfg().focusMin},${cfg().shortMin}`;
      presets.querySelectorAll('[data-preset]').forEach(b => b.classList.toggle('active', b.dataset.preset === curPreset));
    }

    // Hôm nay đã học bao lâu (cộng cả phiên đang chạy), riêng môn đang học
    if (ready) {
      const f = store(), tk = dayKey(Date.now()), k = subjKey(T.label, f.subj);
      const live = dayKey(lastActive()) === tk ? liveSec() : 0; // phiên tạm dừng từ hôm trước không tính vào hôm nay
      $('focusTodayLine').textContent = `Hôm nay đã học ${fmtDur((f.days[tk] || 0) + live)}`
        + (k ? ` · ${k}: ${fmtDur((f.subj[k]?.[tk] || 0) + live)}` : '');
    }
  }

  // ─────────────────────────── Fullscreen Sanctuary (Flocus) ───────────────────────────
  const FS_THEME_KEY = 'memoflash_fs_theme';
  const fsVisible = () => !!($('focusFsOverlay') && !$('focusFsOverlay').classList.contains('hidden'));
  let fsRequestedNative = false;

  function applyFsTheme(theme) {
    const t = ['aurora', 'ocean', 'forest', 'dusk'].includes(theme) ? theme : 'aurora';
    const ov = $('focusFsOverlay');
    if (ov) ov.dataset.fsTheme = t;
    try { localStorage.setItem(FS_THEME_KEY, t); } catch {}
    document.querySelectorAll('#fsThemePicker [data-fs-theme]').forEach(b => b.classList.toggle('active', b.dataset.fsTheme === t));
  }
  applyFsTheme(localStorage.getItem(FS_THEME_KEY) || 'aurora');

  function syncFullscreenUI(clock, frac, on) {
    const ov = $('focusFsOverlay');
    if (!ov || ov.classList.contains('hidden')) return;
    ov.classList.toggle('is-break', T.phase !== 'focus');
    if ($('fsClock')) $('fsClock').textContent = clock;
    if ($('fsPhase')) {
      $('fsPhase').textContent = T.mode === 'stopwatch'
        ? (on ? (T.running ? 'Đang tập trung' : 'Tạm dừng') : 'Bấm giờ tự do')
        : PHASE_NAME[T.phase] + (on && !T.running ? ' · tạm dừng' : '');
    }
    if ($('fsProgressFill')) $('fsProgressFill').style.width = `${(Math.min(1, Math.max(0, frac)) * 100).toFixed(1)}%`;
    if ($('fsStartBtn')) {
      $('fsStartBtn').textContent = T.running ? '⏸ Tạm dừng'
        : on ? '▶ Tiếp tục'
        : T.phase !== 'focus' ? '▶ Bắt đầu nghỉ' : '▶ Bắt đầu';
    }
    const strictLock = isStrictPomodoroLock();
    if ($('fsStopBtn')) {
      $('fsStopBtn').disabled = (!on && !T.cycle) || strictLock;
      $('fsStopBtn').title = strictLock ? '🔒 Hoàn thành hết phiên Pomodoro mới có thể dừng và mở khóa web' : '';
    }
    if ($('fsSkipBtn')) {
      $('fsSkipBtn').classList.toggle('hidden', T.mode !== 'pomodoro');
      $('fsSkipBtn').disabled = (T.phase === 'focus' && !on) || strictLock;
      $('fsSkipBtn').title = strictLock ? '🔒 Không thể bỏ qua phiên Pomodoro khi đang khóa chặn web' : '';
    }
    if ($('fsSubjPill')) $('fsSubjPill').textContent = T.label ? `📘 ${T.label}` : '⏱️ Chưa chọn môn';
    if ($('fsQuote')) $('fsQuote').textContent = $('focusQuoteText')?.textContent || '';

    const dotsEl = $('fsCycleDots');
    if (dotsEl) {
      if (T.mode !== 'pomodoro') {
        dotsEl.innerHTML = '';
      } else {
        const every = Math.max(2, cfg().longEvery || 4);
        const doneInSet = T.cycle % every || (T.cycle > 0 && T.phase === 'long' ? every : 0);
        dotsEl.innerHTML = Array.from({ length: every }, (_, i) => `<i class="${i < doneInSet ? 'done' : ''}" title="Phiên ${i + 1}/${every}"></i>`).join('');
      }
    }

    const activeTask = window.focusPlanApi?.getActiveTask?.();
    const taskPill = $('fsTaskPill');
    if (taskPill) {
      taskPill.classList.toggle('hidden', !activeTask);
      if (activeTask && $('fsTaskText')) $('fsTaskText').textContent = activeTask.text;
    }

    const activeSounds = new Set(window.ambientApi?.getActive?.() || []);
    document.querySelectorAll('#fsAmbientDock [data-fs-sound]').forEach(b => {
      b.classList.toggle('active', activeSounds.has(b.dataset.fsSound));
    });
  }

  function openFocusFs() {
    const ov = $('focusFsOverlay');
    if (!ov) return;
    ov.classList.remove('hidden');
    if (!$('focusQuoteText')?.textContent) showQuote();
    renderTimerUI();
    if (document.documentElement?.requestFullscreen && !document.fullscreenElement) {
      fsRequestedNative = true;
      document.documentElement.requestFullscreen().catch(() => { fsRequestedNative = false; });
    }
  }

  function closeFocusFs() {
    const ov = $('focusFsOverlay');
    if (!ov || ov.classList.contains('hidden')) return;
    ov.classList.add('hidden');
    if (fsRequestedNative && document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    fsRequestedNative = false;
  }

  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && fsRequestedNative) {
      fsRequestedNative = false;
      $('focusFsOverlay')?.classList.add('hidden');
    }
  });

  // ─────────────────────────── Thống kê ───────────────────────────
  const ALL = '*';
  const SUBJ_COLORS = ['#7c6ff7', '#10d9a0', '#56b4ff', '#ff9950', '#ec4899', '#facc15', '#a855f7', '#38bdf8'];
  let viewSubj = ALL, subjRange = 'week', logLimit = 8; // xem thống kê của môn nào; khoảng thời gian của bảng "Theo môn"
  const RANGE_NAME = { day: 'hôm nay', week: 'tuần này', month: 'tháng này', all: 'từ trước tới nay' };

  function renderStats() {
    if (!ready || !viewVisible()) return;
    const f = store(), log = f.log, c = cfg();
    const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tk = dayKey(today);
    const monday = addDaysTo(today, -((today.getDay() + 6) % 7));
    const from = { day: tk, week: dayKey(monday), month: tk.slice(0, 8) + '01', all: '' };
    const sumFrom = (map, fromKey) => { let s = 0; for (const k in map) if (k >= fromKey && k <= tk) s += map[k]; return s; };

    // Cộng dồn phiên đang học (chưa lưu) vào tổng chung và vào môn đang học
    const live = liveSec(), liveKey = subjKey(T.label, f.subj), liveEnd = lastActive();
    const withLive = (map, yes) => {
      if (!live || !yes) return map;
      const m = { ...map };
      addSpan(m, liveEnd - live * 1000, live, 1); // tính vào lúc thực sự học (đang tạm dừng → tới lúc tạm dừng)
      return m;
    };
    const allDays = withLive(f.days, true);
    const subjMap = k => withLive(f.subj[k] || {}, k === liveKey);
    const names = [...new Set([...Object.keys(f.subj), ...(live ? [liveKey] : [])])];
    if (viewSubj !== ALL && !names.includes(viewSubj)) viewSubj = ALL;
    const isAll = viewSubj === ALL;
    const days = isAll ? allDays : subjMap(viewSubj);

    // Chọn môn để xem thống kê hoặc xóa thống kê từng môn (môn học nhiều nhất lên đầu)
    const totals = new Map(names.map(k => [k, sumFrom(subjMap(k), '')]));
    const byTotal = [...names].sort((a, b) => totals.get(b) - totals.get(a));
    if ($('focusSubjBtnText')) {
      $('focusSubjBtnText').textContent = isAll ? 'Tất cả môn' : `${subjName(viewSubj)} – ${fmtDur(totals.get(viewSubj) || 0)}`;
    }
    if ($('focusSubjMenu')) {
      $('focusSubjMenu').innerHTML = `<button type="button" class="focus-subj-all${isAll ? ' active' : ''}" data-filter-subj="${ALL}">Tất cả môn</button>`
        + byTotal.map(k => {
          const canDel = Object.prototype.hasOwnProperty.call(f.subj, k) && Object.keys(f.subj[k]).length > 0;
          return `<div class="focus-subj-item${k === viewSubj ? ' active' : ''}">
            <button type="button" class="focus-subj-pick" data-filter-subj="${escHtml(k)}">
              <span class="focus-subj-name">${escHtml(subjName(k))}</span>
              <span class="focus-subj-dur">${fmtDur(totals.get(k))}</span>
            </button>
            ${canDel ? `<button type="button" class="focus-icon-btn focus-subj-del" data-del-subj="${escHtml(k)}" title="Xóa thống kê giờ học môn ${escHtml(subjName(k))}">🗑️</button>` : ''}
          </div>`;
        }).join('');
    }
    const canDelViewSubj = !isAll && Object.prototype.hasOwnProperty.call(f.subj, viewSubj) && Object.keys(f.subj[viewSubj]).length > 0;
    $('focusDelSubjBtn')?.classList.toggle('hidden', !canDelViewSubj);

    const todaySec = days[tk] || 0;
    $('focusToday').textContent = fmtDur(todaySec);
    $('focusWeek').textContent = fmtDur(sumFrom(days, from.week));
    $('focusMonth').textContent = fmtDur(sumFrom(days, from.month));
    $('focusAll').textContent = fmtDur(sumFrom(days, ''));

    // Mục tiêu mỗi ngày + chuỗi ngày đạt mục tiêu (tính trên tổng tất cả các môn)
    const goal = c.goalMin * 60;
    document.querySelector('.focus-goal').classList.toggle('hidden', !isAll);
    if (isAll) {
      $('focusGoalFill').style.width = `${Math.min(100, (todaySec / goal) * 100).toFixed(1)}%`;
      $('focusGoalFill').classList.toggle('done', todaySec >= goal);
      let streak = 0;
      for (let d = todaySec >= goal ? today : addDaysTo(today, -1); (days[dayKey(d)] || 0) >= goal; d = addDaysTo(d, -1)) streak++;
      $('focusGoalText').textContent = `${fmtDur(todaySec)} / ${fmtDur(goal)} mục tiêu hôm nay`
        + (streak ? ` · 🔥 ${streak} ngày liền đạt mục tiêu` : '');
    }

    // Biểu đồ: 7 ngày / 30 ngày / 12 tháng
    let bars = [];
    if (c.chart === '12') {
      const byMonth = {};
      Object.entries(days).forEach(([k, v]) => { byMonth[k.slice(0, 7)] = (byMonth[k.slice(0, 7)] || 0) + v; });
      for (let i = 11; i >= 0; i--) {
        const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
        const k = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
        bars.push({ v: byMonth[k] || 0, lbl: `T${d.getMonth() + 1}`, title: `Tháng ${d.getMonth() + 1}/${d.getFullYear()}` });
      }
    } else {
      const n = c.chart === '30' ? 30 : 7;
      for (let i = n - 1; i >= 0; i--) {
        const d = addDaysTo(today, -i);
        bars.push({ v: days[dayKey(d)] || 0, lbl: n === 7 ? `${WEEKDAY[d.getDay()]}<br>${d.getDate()}/${d.getMonth() + 1}` : (i % 5 === 0 ? `${d.getDate()}/${d.getMonth() + 1}` : ''), title: `${WEEKDAY[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`, today: i === 0 });
      }
    }
    const daily = c.chart !== '12' && isAll; // vạch mục tiêu chỉ khi xem tất cả môn theo ngày
    const max = Math.max(1, ...bars.map(b => b.v), daily ? goal : 0);
    $('focusChart').className = `focus-chart${c.chart === '30' ? ' dense' : ''}`;
    $('focusChart').innerHTML = (daily ? `<div class="fc-goal" style="--f:${(goal / max).toFixed(3)}" title="Mục tiêu ${fmtDur(goal)}/ngày"></div>` : '')
      + bars.map(b => `<div class="fc-col${b.today ? ' today' : ''}" title="${b.title}: ${fmtDur(b.v)}">
          <span class="fc-val">${b.v ? fmtDur(b.v) : ''}</span>
          <div class="fc-bar${daily && b.v >= goal ? ' met' : ''}" style="--f:${(b.v / max).toFixed(3)}"></div>
          <span class="fc-lbl">${b.lbl}</span></div>`).join('');
    document.querySelectorAll('#focusChartTabs button').forEach(b => b.classList.toggle('active', b.dataset.range === c.chart));

    // Lịch đều đặn 12 tuần qua (84 ngày căn theo tuần T2..CN)
    const hmEl = $('focusHeatmap');
    if (hmEl) {
      const endSun = addDaysTo(monday, 6);
      const startMon = addDaysTo(endSun, -83);
      let maxDaySec = 0, activeDays = 0;
      for (let i = 0; i < 84; i++) {
        const d = addDaysTo(startMon, i);
        if (d > today) continue;
        const sec = days[dayKey(d)] || 0;
        if (sec > 0) activeDays++;
        if (sec > maxDaySec) maxDaySec = sec;
      }
      const t4 = isAll ? goal : Math.max(3600, Math.round(maxDaySec * 0.85));
      let hmHtml = '';
      for (let i = 0; i < 84; i++) {
        const d = addDaysTo(startMon, i);
        if (d > today) {
          hmHtml += '<span class="hm-cell future"></span>';
          continue;
        }
        const k = dayKey(d), sec = days[k] || 0;
        const lvl = !sec ? 'l0' : sec >= t4 ? 'l4' : sec >= t4 * 0.6 ? 'l3' : sec >= t4 * 0.25 ? 'l2' : 'l1';
        hmHtml += `<span class="hm-cell ${lvl}${k === tk ? ' today' : ''}" title="${WEEKDAY[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}: ${sec ? fmtDur(sec) : '0p'}"></span>`;
      }
      hmEl.innerHTML = hmHtml;
      if ($('focusHeatMeta')) $('focusHeatMeta').textContent = `${activeDays} ngày có học`;
    }

    // Theo môn: hôm nay / tuần / tháng / tất cả + SVG Donut Chart
    const rows = names.map(k => [k, sumFrom(subjMap(k), from[subjRange])]).filter(r => r[1] >= 30).sort((a, b) => b[1] - a[1]);
    const sumRows = rows.reduce((s, r) => s + r[1], 0);
    const donutEl = $('focusDonutWrap');
    if (donutEl) {
      if (!rows.length) {
        donutEl.innerHTML = '';
        donutEl.classList.add('hidden');
      } else {
        donutEl.classList.remove('hidden');
        const C = 2 * Math.PI * 52;
        let offset = 0;
        const slices = rows.map(([k, v], idx) => {
          const frac = v / sumRows;
          const dash = Math.max(2, frac * C);
          const color = SUBJ_COLORS[idx % SUBJ_COLORS.length];
          const pct = Math.round(frac * 100);
          const slice = `<circle class="focus-donut-slice${k === viewSubj ? ' active' : ''}" cx="70" cy="70" r="52" stroke="${color}" stroke-dasharray="${dash.toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" data-subj="${escHtml(k)}"><title>${escHtml(subjName(k))}: ${fmtDur(v)} (${pct}%)</title></circle>`;
          offset += frac * C;
          return slice;
        }).join('');
        donutEl.innerHTML = `<svg class="focus-donut-svg" viewBox="0 0 140 140" aria-label="Tỉ lệ giờ học theo môn">
          <circle class="focus-donut-bg" cx="70" cy="70" r="52" />
          ${slices}
        </svg>
        <div class="focus-donut-center"><b>${fmtDur(sumRows)}</b><small>${rows.length} môn</small></div>`;
      }
    }
    $('focusByLabel').innerHTML = rows.length
      ? rows.map(([k, v], idx) => {
          const canDel = Object.prototype.hasOwnProperty.call(f.subj, k) && Object.keys(f.subj[k]).length > 0;
          const color = SUBJ_COLORS[idx % SUBJ_COLORS.length];
          return `<div class="fl-item">
            <button type="button" class="fl-row${k === viewSubj ? ' active' : ''}" data-subj="${escHtml(k)}" title="Xem thống kê riêng môn này">
              <span class="fl-name"><i class="fl-dot" style="background:${color}"></i>${escHtml(subjName(k))}</span><div class="fl-track"><div style="width:${((v / rows[0][1]) * 100).toFixed(1)}%;background:${color}"></div></div>
              <span class="fl-val">${fmtDur(v)}</span><span class="fl-pct">${Math.round((v / sumRows) * 100)}%</span>
            </button>
            ${canDel ? `<button type="button" class="focus-icon-btn fl-del" data-del-subj="${escHtml(k)}" title="Xóa toàn bộ thống kê môn ${escHtml(subjName(k))}">✕</button>` : '<span class="fl-del-spacer"></span>'}
          </div>`;
        }).join('')
      : `<p class="focus-muted">${RANGE_NAME[subjRange][0].toUpperCase() + RANGE_NAME[subjRange].slice(1)} chưa có giờ học nào.</p>`;
    document.querySelectorAll('#focusSubjRange button').forEach(b => b.classList.toggle('active', b.dataset.r === subjRange));

    // Phiên gần đây (lọc theo môn đang chọn)
    const normView = normSubj(viewSubj);
    const filteredLog = isAll ? log : log.filter(s => normSubj(s.label) === normView);
    $('focusLog').innerHTML = filteredLog.length
      ? filteredLog.slice(0, logLimit).map(s => { const d = new Date(s.start); return `<div class="fs-row"><span class="fs-time">${pad(d.getHours())}:${pad(d.getMinutes())} ${d.getDate()}/${d.getMonth() + 1}</span><span class="fs-label">${escHtml(s.label || '—')}</span><b>${fmtDur(s.sec)}</b><button class="focus-icon-btn" data-del="${s.id}" title="Xóa phiên này (ghi nhầm)">✕</button></div>`; }).join('')
      : `<p class="focus-muted">${isAll ? 'Chưa có phiên học nào – bấm ▶ Bắt đầu để tính giờ.' : 'Chưa có phiên học nào cho môn này.'}</p>`;
    const moreBtn = $('focusLogMoreBtn');
    if (moreBtn) {
      if (filteredLog.length <= 8) {
        moreBtn.classList.add('hidden');
      } else {
        moreBtn.classList.remove('hidden');
        moreBtn.textContent = logLimit >= filteredLog.length ? 'Thu gọn' : `Xem thêm (${filteredLog.length - logLimit} phiên)`;
      }
    }

    // Gợi ý tên môn đã dùng (datalist + quick chips dưới ô nhập môn)
    const usedLabels = byTotal.filter(Boolean);
    $('focusLabelList').innerHTML = usedLabels.slice(0, 15).map(l => `<option value="${escHtml(l)}"></option>`).join('');
    const chips = $('focusSubjChips');
    if (chips) {
      const activeLow = normSubj(T.label);
      chips.innerHTML = usedLabels.slice(0, 6).map(l =>
        `<button type="button" class="focus-chip${normSubj(l) === activeLow ? ' active' : ''}" data-pick-subj="${escHtml(l)}">${escHtml(l)}</button>`
      ).join('');
    }
  }

  // ─────────────────────────── Câu nói truyền động lực ───────────────────────────
  // Tiếng Việt: tục ngữ & câu nói nổi tiếng (có sẵn). Tiếng Anh: lấy mới liên tục từ dummyjson.com (1.400+ câu).
  const VI_QUOTES = [
    ['Không có việc gì khó, chỉ sợ lòng không bền. Đào núi và lấp biển, quyết chí ắt làm nên.', 'Hồ Chí Minh'],
    ['Một năm khởi đầu từ mùa xuân, một đời khởi đầu từ tuổi trẻ.', 'Hồ Chí Minh'],
    ['Học, học nữa, học mãi.', 'V. I. Lênin'],
    ['Hiền tài là nguyên khí của quốc gia.', 'Thân Nhân Trung'],
    ['Có công mài sắt, có ngày nên kim.', 'Tục ngữ'],
    ['Kiến tha lâu cũng đầy tổ.', 'Tục ngữ'],
    ['Nước chảy đá mòn.', 'Tục ngữ'],
    ['Thất bại là mẹ thành công.', 'Tục ngữ'],
    ['Muốn biết phải hỏi, muốn giỏi phải học.', 'Tục ngữ'],
    ['Đi một ngày đàng, học một sàng khôn.', 'Tục ngữ'],
    ['Bàn tay ta làm nên tất cả, có sức người sỏi đá cũng thành cơm.', 'Hoàng Trung Thông'],
    ['Hành trình vạn dặm bắt đầu từ một bước chân.', 'Lão Tử'],
    ['Học mà không suy nghĩ thì uổng công, suy nghĩ mà không học thì nguy hiểm.', 'Khổng Tử'],
    ['Biết thì nói là biết, không biết thì nói là không biết, thế mới thật là biết.', 'Khổng Tử'],
    ['Ba người cùng đi, ắt có người là thầy ta.', 'Khổng Tử'],
    ['Thời điểm tốt nhất để trồng cây là 20 năm trước. Thời điểm tốt thứ hai là bây giờ.', 'Ngạn ngữ Trung Hoa'],
    ['Đầu tư vào tri thức đem lại lợi nhuận cao nhất.', 'Benjamin Franklin'],
    ['Giáo dục là vũ khí mạnh nhất mà bạn có thể dùng để thay đổi thế giới.', 'Nelson Mandela'],
    ['Thiên tài là 1% cảm hứng và 99% mồ hôi.', 'Thomas Edison'],
    ['Tri thức là sức mạnh.', 'Francis Bacon'],
    ['Chúng ta là những gì chúng ta làm lặp đi lặp lại. Xuất sắc không phải một hành động, mà là một thói quen.', 'Will Durant'],
    ['Cách tốt nhất để dự đoán tương lai là tự tạo ra nó.', 'Alan Kay'],
    ['Đừng nhìn đồng hồ; hãy làm như nó: cứ tiếp tục chạy.', 'Sam Levenson'],
    ['Trí óc không phải cái bình cần đổ đầy, mà là ngọn lửa cần được thắp lên.', 'Plutarch'],
    ['Kỷ luật là cầu nối giữa mục tiêu và thành tựu.', 'Jim Rohn'],
    ['Động lực giúp bạn bắt đầu. Thói quen giúp bạn tiếp tục.', 'Jim Ryun'],
    ['Bạn không cần phải giỏi mới bắt đầu, nhưng phải bắt đầu mới có thể giỏi.', 'Zig Ziglar'],
    ['Luyện tập không làm nên hoàn hảo. Chỉ luyện tập đúng cách mới làm nên hoàn hảo.', 'Vince Lombardi'],
  ];
  let enQuotes = [];
  try { enQuotes = JSON.parse(localStorage.getItem(QUOTE_CACHE_KEY)) || []; } catch {}
  let quoteFetch = null, quoteTotal = 1400;
  function refillEnQuotes() {
    if (quoteFetch) return quoteFetch;
    // Lấy 20 câu ở một vị trí ngẫu nhiên trong kho rồi trộn thứ tự
    const skip = Math.floor(Math.random() * Math.max(1, quoteTotal - 20));
    quoteFetch = fetch(`https://dummyjson.com/quotes?limit=20&skip=${skip}`, { signal: AbortSignal.timeout(10000) })
      .then(r => (r.ok ? r.json() : {}))
      .then(j => {
        if (j.total > 20) quoteTotal = j.total;
        const fresh = (Array.isArray(j.quotes) ? j.quotes : []).filter(q => q.quote && q.quote.length <= 220).map(q => [q.quote, q.author]).sort(() => Math.random() - 0.5);
        if (fresh.length) enQuotes = enQuotes.concat(fresh).slice(-40);
        try { localStorage.setItem(QUOTE_CACHE_KEY, JSON.stringify(enQuotes)); } catch {}
      })
      .catch(() => {})
      .finally(() => { quoteFetch = null; });
    return quoteFetch;
  }
  function showQuote() {
    const lang = cfg().quoteLang;
    const wantEn = lang === 'en' || (lang === 'mix' && Math.random() < 0.5);
    let q;
    if (wantEn && enQuotes.length) {
      q = enQuotes.shift();
      try { localStorage.setItem(QUOTE_CACHE_KEY, JSON.stringify(enQuotes)); } catch {}
      if (enQuotes.length < 5) refillEnQuotes(); // dùng gần hết → lấy thêm câu mới
    } else {
      if (wantEn) refillEnQuotes().then(() => { if (lang === 'en' && enQuotes.length && viewVisible()) showQuote(); });
      q = VI_QUOTES[Math.floor(Math.random() * VI_QUOTES.length)];
    }
    $('focusQuoteText').textContent = `“${q[0]}”`;
    $('focusQuoteAuthor').textContent = `— ${q[1]}`;
  }
  let quoteTimer = 0;
  function startQuoteRotation() {
    clearInterval(quoteTimer);
    quoteTimer = setInterval(() => { if (viewVisible() && document.visibilityState === 'visible') showQuote(); }, 90000);
  }

  // Vào giờ nghỉ: đổi câu nói (chỉ khi đang ở Góc học tập)
  function onBreakStart() {
    if (!viewVisible()) return;
    showQuote();
  }

  // ─────────────────────────── Chặn web gây xao nhãng (Extension) ───────────────────────────
  const BLOCKER_SUGGEST = ['threads.net', 'x.com', 'reddit.com', 'shopee.vn', 'twitch.tv'];
  const BLOCKER_VERSION = '1.1.0'; // bản tiện ích đầu tiên biết chặn theo lịch
  let blockerConnected = false;
  let blockerOutdated = false;
  let lastBlockSig = '';
  let blockerGuideInit = false;
  let appBlockState = null; // { supported, installed, running, memMB, log } từ server
  let appBlockBusy = ''; // '' | 'install' | 'uninstall' | 'remove'
  let appBlockFetchedAt = 0;
  let runningApps = null;

  function normalizeDomain(raw) {
    let s = String(raw || '').trim().toLowerCase();
    if (!s) return '';
    s = s.replace(/^[a-z]+:\/\//, '').split(/[/?#]/)[0].split(':')[0].replace(/^www\./, '').replace(/\.$/, '');
    if (!s || s === 'localhost' || s === '127.0.0.1') return '';
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s)) return '';
    return s;
  }

  function isStrictPomodoroLock() {
    const c = cfg();
    return Boolean(
      ready &&
      c.blockEnabled &&
      T.mode === 'pomodoro' &&
      T.phase === 'focus' &&
      inSession() &&
      Array.isArray(c.blockSites) &&
      c.blockSites.length > 0
    );
  }

  function buildBlockerPayload() {
    const c = cfg();
    const domains = Array.isArray(c.blockSites) ? c.blockSites : [];
    const active = Boolean(ready && c.blockEnabled && inSession() && T.phase === 'focus' && domains.length > 0);
    const paused = active && !T.running;
    const strict = isStrictPomodoroLock();
    const endsAt = active && T.running && T.mode === 'pomodoro' ? T.startedAt + (duration() - T.before) : 0;
    const remainingMs = active && T.mode === 'pomodoro' ? Math.max(0, Math.ceil(shownMs())) : 0;
    return {
      active,
      paused,
      strict,
      domains,
      blockOpenTabs: c.blockOpenTabs !== false,
      label: T.label || '',
      mode: T.mode,
      phase: T.phase,
      endsAt,
      remainingMs,
      schedule: effectiveSchedule(),
      appBlock: appBlockConfig(),
    };
  }

  // ── Chặn theo khung giờ (giờ làm việc, giờ học) – tiện ích tự canh giờ, không cần mở MemoFlash ──
  const SCHEDULE_PRESETS = {
    work: () => [{ name: 'Làm việc', days: [1, 2, 3, 4, 5], from: '08:00', to: '12:00' }, { name: 'Làm việc', days: [1, 2, 3, 4, 5], from: '13:00', to: '17:00' }],
    study: () => [{ name: 'Học tập', days: [0, 1, 2, 3, 4, 5, 6], from: '20:00', to: '22:00' }],
  };
  // Lịch chặn gửi cho tiện ích = các khung giờ ở đây + các tiết trong Thời khóa biểu có bật "Chặn web"
  function scheduleEntries() {
    const c = cfg();
    const classes = (db.timetable?.items || []).filter(x => x && x.block && x.days?.length)
      .map(x => ({ id: `tt-${x.id}`, name: x.title, days: x.days, from: x.from, to: x.to }));
    return [...(c.blockSchedule.enabled ? c.blockSchedule.entries : []), ...classes];
  }
  function effectiveSchedule() {
    const entries = scheduleEntries();
    return { enabled: Boolean(ready && cfg().blockEnabled && entries.length), entries };
  }
  // Chặn app (chương trình chạy ngầm trên Windows) dùng chung khung giờ, bật/tắt riêng với chặn web
  function appBlockConfig() {
    const a = cfg().appBlock;
    return { enabled: Boolean(ready && a.enabled), apps: a.apps, entries: scheduleEntries() };
  }
  const scheduleNow = () => window.memoBlockSchedule?.status(effectiveSchedule())
    || { active: false };

  function renderSchedule() {
    const list = $('blockScheduleList');
    if (!list) return;
    const { enabled, entries } = cfg().blockSchedule;
    $('blockScheduleToggle').checked = enabled;
    $('blockScheduleBody').classList.toggle('hidden', !enabled);
    list.innerHTML = entries.map(e => `
      <div class="sched-row" data-sched="${escHtml(e.id)}">
        <input class="form-input sched-name" data-sched-field="name" maxlength="30" value="${escHtml(e.name)}" aria-label="Tên khung giờ" />
        <span class="sched-time"><input type="time" class="form-input" data-sched-field="from" value="${escHtml(e.from)}" aria-label="Từ" /> – <input type="time" class="form-input" data-sched-field="to" value="${escHtml(e.to)}" aria-label="Đến" /></span>
        <span class="sched-days">${[1, 2, 3, 4, 5, 6, 0].map(d => `<button type="button" data-sched-day="${d}" class="${e.days.includes(d) ? 'active' : ''}" aria-pressed="${e.days.includes(d)}">${WEEKDAY[d]}</button>`).join('')}</span>
        <button type="button" class="sched-del" data-sched-del title="Xóa khung giờ này" aria-label="Xóa khung giờ">✕</button>
      </div>`).join('') || '<p class="focus-muted">Chưa có khung giờ nào — bấm nút bên dưới để thêm.</p>';
  }

  function saveSchedule(rerender = true) {
    saveDB();
    if (rerender) renderSchedule();
    renderBlockerUI();
    syncBlocker(true);
  }

  function bindSchedule() {
    const sched = () => cfg().blockSchedule;
    const find = el => sched().entries.find(e => e.id === el.closest('[data-sched]')?.dataset.sched);
    $('blockScheduleToggle')?.addEventListener('change', e => { sched().enabled = e.target.checked; saveSchedule(); });
    $('blockScheduleAdd')?.addEventListener('click', e => {
      const preset = SCHEDULE_PRESETS[e.target.closest('[data-sched-add]')?.dataset.schedAdd];
      if (!preset) return;
      const same = (a, b) => a.from === b.from && a.to === b.to && String(a.days) === String(b.days);
      const add = preset().filter(p => !sched().entries.some(x => same(x, p)));
      if (!add.length) { showToast('Khung giờ này đã có trong lịch', 'info'); return; }
      sched().entries.push(...add.map(p => ({ id: uid(), ...p })));
      saveSchedule();
    });
    $('blockScheduleList')?.addEventListener('click', e => {
      const entry = find(e.target);
      if (!entry) return;
      const day = e.target.closest('[data-sched-day]');
      if (day) {
        const d = Number(day.dataset.schedDay);
        entry.days = entry.days.includes(d) ? entry.days.filter(x => x !== d) : [...entry.days, d].sort();
        const on = entry.days.includes(d);
        day.classList.toggle('active', on);
        day.setAttribute('aria-pressed', on);
        saveSchedule(false);
      } else if (e.target.closest('[data-sched-del]')) {
        sched().entries = sched().entries.filter(x => x !== entry);
        saveSchedule();
      }
    });
    $('blockScheduleList')?.addEventListener('change', e => {
      const entry = find(e.target), field = e.target.dataset.schedField;
      if (!entry || !field) return;
      const val = e.target.value.trim();
      const bad = field !== 'name' && (!val || val === entry[field === 'from' ? 'to' : 'from']);
      if (bad) { showToast('Giờ bắt đầu và kết thúc phải khác nhau', 'warning'); e.target.value = entry[field]; return; }
      entry[field] = val;
      saveSchedule(false);
    });
    setInterval(() => { if (ready && viewVisible()) renderBlockerUI(); }, 30000); // qua giờ chặn thì nhãn trạng thái đổi theo
  }

  const isLocalHost = () => {
    if (typeof IS_LOCAL_HOST !== 'undefined') return IS_LOCAL_HOST;
    if (typeof location === 'undefined' || !location.hostname) return true;
    return location.protocol === 'file:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  };

  function syncBlocker(force = false) {
    if (!ready) return;
    const payload = buildBlockerPayload();
    const sig = JSON.stringify(payload);
    if (!force && sig === lastBlockSig) return;
    lastBlockSig = sig;

    try {
      if (typeof window.postMessage === 'function' && typeof location !== 'undefined' && location.origin) {
        window.postMessage({ type: 'MEMOFLASH_BLOCK_SYNC', payload }, location.origin);
      }
    } catch {}

    if (isLocalHost() && typeof SERVER_URL !== 'undefined' && typeof location !== 'undefined' && location.protocol?.startsWith('http')) {
      fetch(`${SERVER_URL}/api/focus-block`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: sig,
      }).catch(() => {});
    }
    if (viewVisible()) renderBlockerUI();
  }

  function renderBlockerUI() {
    if (!ready) return;
    const card = $('blockerCard');
    if (!isLocalHost()) {
      card?.classList.add('hidden');
      return;
    }
    card?.classList.remove('hidden');
    const c = cfg();
    if (!Array.isArray(c.blockSites)) c.blockSites = [...DEFAULTS.blockSites];
    const strictLock = isStrictPomodoroLock();
    const toggleEl = $('blockerToggle');
    if (toggleEl) {
      toggleEl.checked = Boolean(c.blockEnabled);
      toggleEl.disabled = strictLock;
      const wrap = toggleEl.closest('.toggle');
      if (wrap) {
        wrap.classList.toggle('is-locked', strictLock);
        wrap.title = strictLock
          ? '🔒 Đang khóa cho tới khi hết phiên Pomodoro'
          : 'Bật / tắt toàn bộ phần chặn web';
      }
    }
    if ($('blockerOpenTabs')) $('blockerOpenTabs').checked = c.blockOpenTabs !== false;

    const badge = $('blockerStatusBadge');
    const isBlocking = Boolean(c.blockEnabled && inSession() && T.phase === 'focus' && c.blockSites.length > 0);
    const isPaused = isBlocking && !T.running;
    const sched = c.blockSites.length ? scheduleNow() : { active: false };
    const bySchedule = !isBlocking && sched.active;
    $('blockerOutdated')?.classList.toggle('hidden', !(blockerConnected && blockerOutdated));
    if (badge) {
      badge.classList.toggle('connected', blockerConnected && !isBlocking && !bySchedule && !blockerOutdated);
      badge.classList.toggle('blocking', blockerConnected && ((isBlocking && !strictLock) || (bySchedule && !blockerOutdated)));
      badge.classList.toggle('locked', blockerConnected && ((isBlocking && strictLock) || (!isBlocking && blockerOutdated)));
      badge.textContent = !blockerConnected
        ? '⚪ Chưa cài tiện ích'
        : isBlocking && strictLock && isPaused
          ? '🔒 Tạm dừng · vẫn khóa tới hết phiên'
          : isBlocking && strictLock
            ? `🔒 Khóa Pomodoro (${c.blockSites.length} trang)`
            : isBlocking && isPaused
              ? `⏸ Tạm dừng · vẫn chặn ${c.blockSites.length} trang`
              : isBlocking
                ? `🟢 Đang chặn ${c.blockSites.length} trang`
                : blockerOutdated
                  ? '🟠 Cần tải lại tiện ích'
                  : bySchedule
                    ? `🕗 Chặn tới ${new Date(sched.endsAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`
                    : '🟢 Đã kết nối';
    }

    const guide = $('blockerGuide');
    if (guide) {
      if (blockerConnected) guide.open = false;
      else if (!blockerGuideInit) { guide.open = true; blockerGuideInit = true; }
    }

    const listEl = $('blockerSiteList');
    if (listEl) {
      listEl.innerHTML = c.blockSites.length
        ? c.blockSites.map(d => `<span class="blocker-chip"><span>${escHtml(d)}</span><button type="button" data-rm-site="${escHtml(d)}"${strictLock ? ' disabled' : ''} title="${strictLock ? '🔒 Đang khóa cho tới khi hết phiên Pomodoro' : `Bỏ chặn ${escHtml(d)}`}">✕</button></span>`).join('')
        : '<p class="focus-muted">Chưa có trang web nào trong danh sách chặn.</p>';
    }

    const sugEl = $('blockerSuggest');
    if (sugEl) {
      const rest = BLOCKER_SUGGEST.filter(d => !c.blockSites.includes(d));
      sugEl.innerHTML = rest.length
        ? `<span class="focus-muted">Gợi ý:</span> ${rest.map(d => `<button type="button" class="rule-idea" data-add-site="${escHtml(d)}">＋ ${escHtml(d)}</button>`).join('')}`
        : '';
    }
    renderAppBlock();
  }

  // ── Chặn app trên máy tính (memoflash-appblock: server cài chương trình nhỏ chạy ngầm cùng Windows) ──

  async function appBlockApi(pathName, body) {
    const r = await fetch(`${SERVER_URL}${pathName}`, body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { cache: 'no-store' });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Lỗi ${r.status}`);
    return data;
  }

  function refreshAppBlock(force = false) {
    if (!isLocalHost() || typeof SERVER_URL === 'undefined' || appBlockBusy) return;
    if (!force && Date.now() - appBlockFetchedAt < 15000) return;
    appBlockFetchedAt = Date.now();
    appBlockApi('/api/appblock').then(st => { appBlockState = st; renderAppBlock(); }).catch(() => {});
  }

  function renderAppBlock() {
    const box = $('appBlockBox');
    if (!box) return;
    const st = appBlockState;
    box.classList.toggle('hidden', !st?.supported);
    if (!st?.supported) return;
    const a = cfg().appBlock;
    $('appBlockToggle').checked = Boolean(a.enabled);
    $('appBlockToggle').disabled = appBlockBusy;
    $('appBlockBody').classList.toggle('hidden', !a.enabled);
    const status = $('appBlockStatus');
    const sched = scheduleNow();
    const hm = t => new Date(t).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    status.classList.toggle('sched-warn', Boolean(a.enabled && !appBlockBusy && !(st.installed && st.running && !st.outdated)));
    status.innerHTML = appBlockBusy
      ? { install: '⏳ Đang bật… Nếu Windows hỏi quyền thì bấm <strong>Có</strong>.', uninstall: '⏳ Đang tắt…', remove: '⏳ Đang gỡ… Nếu Windows hỏi quyền thì bấm <strong>Có</strong>.' }[appBlockBusy]
      : !a.enabled
        ? `Đang tắt — không có gì chạy ngầm.${st.installed ? ' <button type="button" class="btn btn-ghost btn-xs" id="appBlockRemove">Gỡ hẳn khỏi máy</button>' : ''}`
        : st.installed && st.outdated
          ? '🟠 Có bản cập nhật cho chương trình chặn app. <button type="button" class="btn btn-ghost btn-xs" id="appBlockRepair">Cập nhật</button>'
          : st.installed && st.running
          ? `🟢 Đang chạy ngầm, tự bật cùng Windows · RAM ${st.memMB || '<1'} MB${!a.apps.length ? ' · chưa chọn app nào' : !scheduleEntries().length ? ' · chưa có khung giờ chặn nào' : sched.active ? ` · đang trong giờ chặn tới ${hm(sched.endsAt)}` : ''}`
          : st.installed
            ? '🟠 Chương trình chặn app đang không chạy. <button type="button" class="btn btn-ghost btn-xs" id="appBlockRepair">Chạy lại</button>'
            : '🟠 Cần cài chương trình chặn app (Windows hỏi quyền 1 lần, để đóng được cả game chạy quyền admin). <button type="button" class="btn btn-ghost btn-xs" id="appBlockRepair">Cài</button>';
    $('appBlockList').innerHTML = a.apps.length
      ? a.apps.map(x => `<span class="blocker-chip" title="${escHtml(x.exe)}.exe"><span>${escHtml(x.label || x.exe)}</span><button type="button" data-rm-app="${escHtml(x.exe)}" title="Bỏ chặn ${escHtml(x.label || x.exe)}">✕</button></span>`).join('')
      : '<p class="focus-muted">Chưa chọn app nào — bấm “Chọn từ app đang mở” hoặc gõ tên file chạy.</p>';
    const pick = $('appBlockRunning');
    if (runningApps) {
      const rest = runningApps.filter(x => !a.apps.some(y => y.exe === x.exe));
      pick.innerHTML = rest.length
        ? rest.map(x => `<button type="button" class="rule-idea" data-add-app="${escHtml(x.exe)}" title="${escHtml(x.title || x.exe)}">＋ ${escHtml(x.label)}</button>`).join('')
        : '<span class="focus-muted">Không còn app đang mở nào khác.</span>';
    }
    pick.classList.toggle('hidden', !runningApps);
    $('appBlockLog').innerHTML = (st.log || []).filter(l => l.includes('\t')).slice(0, 3).map(l => {
      const [when, what, label, why] = l.split('\t');
      return `<div>${escHtml(when.slice(5, 10).split('-').reverse().join('/'))} ${escHtml(when.slice(11))} · ${escHtml(what)} <strong>${escHtml(label || '')}</strong>${why ? ` (${escHtml(why)})` : ''}</div>`;
    }).join('');
  }

  // action: install (bật / cài / cập nhật), uninstall (tắt), remove (gỡ hẳn khỏi máy)
  async function setAppBlock(on, action = on ? 'install' : 'uninstall') {
    if (appBlockBusy) return;
    const a = cfg().appBlock;
    a.enabled = on;
    saveDB();
    appBlockBusy = action;
    renderAppBlock();
    if (action !== 'uninstall' && (!appBlockState?.installed || appBlockState?.outdated || action === 'remove')) {
      showToast('Windows sẽ hỏi quyền quản trị — bấm “Có” để MemoFlash đóng được cả game chạy quyền admin (vd: Genshin)', 'info');
    }
    try {
      appBlockState = await appBlockApi('/api/appblock', { action, config: appBlockConfig() });
      showToast(action === 'install' ? '💻 Đã bật chặn app — tự chạy ngầm mỗi khi mở máy'
        : action === 'remove' ? 'Đã gỡ hẳn chương trình chặn app khỏi máy' : 'Đã tắt chặn app', 'success');
    } catch (e) {
      if (on) { a.enabled = false; saveDB(); }
      showToast(`Không ${action === 'remove' ? 'gỡ' : on ? 'bật' : 'tắt'} được chặn app: ${e.message}`, 'error');
    }
    appBlockBusy = '';
    appBlockFetchedAt = Date.now();
    syncBlocker(true);
    renderAppBlock();
  }

  function addBlockApp(exe, label) {
    const name = String(exe || '').trim().split(/[\\/]/).pop().replace(/\.exe$/i, '').trim().toLowerCase();
    if (!name || /[<>:"|?*]/.test(name)) { showToast('Gõ tên file chạy của app, vd: steam.exe', 'warning'); return false; }
    const a = cfg().appBlock;
    const key = n => n.replace(/\s+/g, '');
    if (a.apps.some(x => key(x.exe) === key(name))) { showToast(`${label || name} đã có trong danh sách`, 'info'); return false; }
    a.apps.push({ exe: name, label: String(label || name).slice(0, 40) });
    if (/^(brave|chrome|msedge|firefox|opera|vivaldi|coccoc|browser)$/.test(name)) showToast(`Lưu ý: trong giờ chặn ${label || name} sẽ bị đóng — kể cả MemoFlash nếu đang mở trong đó`, 'warning');
    saveDB();
    syncBlocker(true);
    renderAppBlock();
    return true;
  }

  function addBlockSite(raw) {
    const d = normalizeDomain(raw);
    if (!d) { showToast('Nhập tên miền hợp lệ, vd: facebook.com, x.com', 'warning'); return false; }
    const c = cfg();
    if (!Array.isArray(c.blockSites)) c.blockSites = [...DEFAULTS.blockSites];
    if (c.blockSites.includes(d)) { showToast(`${d} đã có trong danh sách`, 'info'); return false; }
    c.blockSites.push(d);
    saveDB();
    renderBlockerUI();
    renderTimerUI();
    syncBlocker(true);
    return true;
  }

  function removeBlockSite(domain) {
    if (isStrictPomodoroLock()) {
      showToast('🔒 Không thể gỡ trang bị chặn khi phiên Pomodoro chưa kết thúc', 'warning');
      return;
    }
    const c = cfg();
    if (!Array.isArray(c.blockSites)) return;
    c.blockSites = c.blockSites.filter(x => x !== domain);
    saveDB();
    renderBlockerUI();
    renderTimerUI();
    syncBlocker(true);
  }

  window.addEventListener('message', e => {
    if (typeof location === 'undefined' || e.source !== window || e.origin !== location.origin || !e.data) return;
    if (e.data.type === 'MEMOFLASH_BLOCKER_READY') {
      blockerConnected = true;
      blockerOutdated = String(e.data.version || '0').localeCompare(BLOCKER_VERSION, 'en', { numeric: true }) < 0;
      renderBlockerUI();
      syncBlocker(true);
    }
  });
  try {
    if (typeof window.postMessage === 'function' && typeof location !== 'undefined' && location.origin?.startsWith('http')) {
      window.postMessage({ type: 'MEMOFLASH_BLOCKER_PING' }, location.origin);
    }
  } catch {}
  if (isLocalHost() && typeof SERVER_URL !== 'undefined' && typeof location !== 'undefined' && location.protocol?.startsWith('http')) {
    fetch(`${SERVER_URL}/api/info`).then(r => (r.ok ? r.json() : null)).then(info => {
      if (info?.extensionDir && $('blockerExtPath')) $('blockerExtPath').textContent = info.extensionDir;
    }).catch(() => {});
  }

  // ─────────────────────────── Trang Góc học tập ───────────────────────────
  function renderFocusView() {
    if (!viewVisible()) return;
    const c = cfg();
    document.querySelectorAll('[data-fs]').forEach(el => {
      if (el.type === 'checkbox') el.checked = !!c[el.dataset.fs]; else el.value = c[el.dataset.fs];
    });
    $('focusQuoteLang').value = c.quoteLang;
    if (document.activeElement !== $('focusLabel')) $('focusLabel').value = T.label || '';
    if (!$('focusQuoteText').textContent) showQuote();
    const due = (typeof getTotalDue === 'function' ? getTotalDue() : 0) + (typeof getDueNotes === 'function' ? getDueNotes().length : 0);
    $('focusDueCount').textContent = due ? `(${due})` : '';
    renderStats();
    renderTimerUI();
    if (!$('blockScheduleList')?.contains(document.activeElement)) renderSchedule();
    renderBlockerUI();
    renderAppBlock();
    refreshAppBlock();
    window.renderFocusPlan?.(); // bảng Kế hoạch + Nguyên tắc (focus-plan.js)
  }
  window.renderFocusView = renderFocusView;

  document.addEventListener('memoflash:view', e => {
    if (e.detail === 'focus') { renderFocusView(); startQuoteRotation(); }
    else clearInterval(quoteTimer);
  });

  function onReady() {
    if (ready) return;
    ready = true;
    store();
    cfg();
    tick(); // phiên đã hết trong lúc đóng app → ghi lại cho đúng
    syncTick();
    if (autoPausedAt) {
      const t = new Date(autoPausedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
      showToast(`⏸ Đồng hồ đã tự tạm dừng lúc ${t} khi bạn tắt app – bấm ▶ Tiếp tục để học tiếp`, 'info');
    }
    syncBlocker(true);
    if (viewVisible()) renderFocusView();
  }
  document.addEventListener('memoflash:ready', onReady);

  // ─────────────────────────── Sự kiện ───────────────────────────
  $('focusStartBtn')?.addEventListener('click', toggle);
  $('focusStopBtn')?.addEventListener('click', stop);
  $('focusSkipBtn')?.addEventListener('click', skip);
  $('focusLabel')?.addEventListener('change', e => changeLabel(e.target.value)); // gõ xong (Enter / bấm ra ngoài / chọn gợi ý)
  document.querySelectorAll('.focus-mode').forEach(b => b.addEventListener('click', () => {
    if (inSession() || b.dataset.mode === T.mode) return;
    T = freshTimer(b.dataset.mode);
    T.label = $('focusLabel').value.trim();
    saveTimer();
    afterChange();
  }));
  document.querySelectorAll('[data-fs]').forEach(el => el.addEventListener('change', async () => {
    const c = cfg(), k = el.dataset.fs;
    if (el.type === 'checkbox') {
      c[k] = el.checked;
      if (k === 'notify' && el.checked && window.Notification && Notification.permission !== 'granted') {
        const p = await Notification.requestPermission().catch(() => 'denied');
        if (p !== 'granted') { c.notify = false; el.checked = false; showToast('Trình duyệt chưa cho phép thông báo', 'warning'); }
      }
    } else {
      const n = Math.round(Number(el.value));
      if (!(n >= Number(el.min)) || !(n <= Number(el.max))) { el.value = c[k]; return; }
      c[k] = n;
    }
    saveDB();
    renderTimerUI();
    renderStats();
  }));
  $('focusQuoteNext')?.addEventListener('click', showQuote);
  $('focusQuoteLang')?.addEventListener('change', e => { cfg().quoteLang = e.target.value; saveDB(); showQuote(); });
  document.querySelectorAll('#focusChartTabs button').forEach(b => b.addEventListener('click', () => { cfg().chart = b.dataset.range; saveDB(); renderStats(); }));
  $('focusLog')?.addEventListener('click', e => { const id = e.target.closest('[data-del]')?.dataset.del; if (id) deleteSession(id); });
  $('focusLogMoreBtn')?.addEventListener('click', () => {
    const f = store();
    const normView = normSubj(viewSubj);
    const total = viewSubj === ALL ? f.log.length : f.log.filter(s => normSubj(s.label) === normView).length;
    logLimit = logLimit >= total ? 8 : Math.max(25, logLimit + 17);
    renderStats();
  });
  // Thống kê theo môn + dropdown tùy chọn xóa từng môn
  function closeSubjMenu() {
    $('focusSubjMenu')?.classList.add('hidden');
    $('focusSubjBtn')?.setAttribute('aria-expanded', 'false');
  }
  $('focusSubjBtn')?.addEventListener('click', e => {
    e.stopPropagation();
    const menu = $('focusSubjMenu');
    if (!menu) return;
    const hidden = menu.classList.toggle('hidden');
    $('focusSubjBtn').setAttribute('aria-expanded', String(!hidden));
  });
  $('focusSubjMenu')?.addEventListener('click', e => {
    const del = e.target.closest('[data-del-subj]');
    if (del) {
      e.stopPropagation();
      closeSubjMenu();
      deleteSubjectStats(del.dataset.delSubj);
      return;
    }
    const pick = e.target.closest('[data-filter-subj]');
    if (pick) {
      viewSubj = pick.dataset.filterSubj;
      logLimit = 8;
      closeSubjMenu();
      renderStats();
    }
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('#focusSubjWrap')) closeSubjMenu();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeSubjMenu();
  });
  $('focusDelSubjBtn')?.addEventListener('click', () => { if (viewSubj !== ALL) deleteSubjectStats(viewSubj); });
  document.querySelectorAll('#focusSubjRange button').forEach(b => b.addEventListener('click', () => { subjRange = b.dataset.r; renderStats(); }));
  $('focusByLabel')?.addEventListener('click', e => {
    const del = e.target.closest('[data-del-subj]');
    if (del) { deleteSubjectStats(del.dataset.delSubj); return; }
    const row = e.target.closest('[data-subj]');
    if (!row) return;
    viewSubj = viewSubj === row.dataset.subj ? ALL : row.dataset.subj; // bấm lại lần nữa → về tất cả môn
    logLimit = 8;
    renderStats();
  });
  $('focusDonutWrap')?.addEventListener('click', e => {
    const sl = e.target.closest('[data-subj]');
    if (!sl) return;
    const subj = sl.getAttribute('data-subj');
    viewSubj = viewSubj === subj ? ALL : subj;
    logLimit = 8;
    renderStats();
  });
  $('focusFsBtn')?.addEventListener('click', openFocusFs);
  $('fsExitBtn')?.addEventListener('click', closeFocusFs);
  $('fsStartBtn')?.addEventListener('click', toggle);
  $('fsStopBtn')?.addEventListener('click', stop);
  $('fsSkipBtn')?.addEventListener('click', skip);
  $('fsThemePicker')?.addEventListener('click', e => {
    const b = e.target.closest('[data-fs-theme]');
    if (b) applyFsTheme(b.dataset.fsTheme);
  });
  $('fsTaskDoneBtn')?.addEventListener('click', () => {
    const active = window.focusPlanApi?.getActiveTask?.();
    if (!active) return;
    window.focusPlanApi.toggleTask(active.id);
    renderTimerUI();
  });
  $('fsAmbientDock')?.addEventListener('click', e => {
    const b = e.target.closest('[data-fs-sound]');
    if (!b || !window.ambientApi) return;
    window.ambientApi.toggle(b.dataset.fsSound);
    renderTimerUI();
  });
  $('focusPresets')?.addEventListener('click', e => {
    const b = e.target.closest('[data-preset]');
    if (!b || inSession() || T.mode !== 'pomodoro') return;
    const [fm, sm] = b.dataset.preset.split(',').map(Number);
    if (!fm || !sm) return;
    const c = cfg();
    c.focusMin = fm;
    c.shortMin = sm;
    document.querySelectorAll('[data-fs="focusMin"]').forEach(el => { el.value = fm; });
    document.querySelectorAll('[data-fs="shortMin"]').forEach(el => { el.value = sm; });
    saveDB();
    renderTimerUI();
  });
  $('focusSubjChips')?.addEventListener('click', e => {
    const b = e.target.closest('[data-pick-subj]');
    if (!b) return;
    if ($('focusLabel')) $('focusLabel').value = b.dataset.pickSubj;
    changeLabel(b.dataset.pickSubj);
  });
  $('focusManualBtn')?.addEventListener('click', () => {
    const f = $('focusManualForm');
    f.classList.toggle('hidden');
    if (!f.classList.contains('hidden')) { $('focusManualDate').value = dayKey(Date.now()); $('focusManualMin').focus(); }
  });
  $('focusManualForm')?.addEventListener('click', e => {
    const b = e.target.closest('[data-add-min]');
    if (!b) return;
    $('focusManualMin').value = b.dataset.addMin;
    $('focusManualLabel')?.focus();
  });
  $('focusManualForm')?.addEventListener('submit', e => {
    e.preventDefault();
    const [y, m, d] = $('focusManualDate').value.split('-').map(Number);
    const min = Math.round(Number($('focusManualMin').value));
    if (!y || !(min >= 1)) return;
    const startAt = new Date(y, m - 1, d, 8, 0, 0).getTime(); // tính từ 8h sáng hôm đó
    if (recordStudy(min * 60, startAt + min * 60000, $('focusManualLabel').value)) {
      showToast(`Đã thêm ${fmtDur(min * 60)} học`, 'success');
      e.target.reset();
      e.target.classList.add('hidden');
    }
  });
  document.querySelectorAll('[data-goto]').forEach(b => b.addEventListener('click', () => navigateTo(b.dataset.goto)));
  $('blockerToggle')?.addEventListener('change', e => {
    if (!e.target.checked && isStrictPomodoroLock()) {
      e.target.checked = true;
      showToast('🔒 Không thể tắt chặn web khi phiên Pomodoro chưa kết thúc', 'warning');
      return;
    }
    cfg().blockEnabled = e.target.checked;
    saveDB();
    syncBlocker(true);
    renderBlockerUI();
    renderTimerUI();
  });
  $('blockerOpenTabs')?.addEventListener('change', e => {
    cfg().blockOpenTabs = e.target.checked;
    saveDB();
    syncBlocker(true);
  });
  bindSchedule();
  $('appBlockToggle')?.addEventListener('change', e => setAppBlock(e.target.checked));
  $('appBlockStatus')?.addEventListener('click', e => {
    if (e.target.closest('#appBlockRepair')) setAppBlock(true);
    else if (e.target.closest('#appBlockRemove')) setAppBlock(false, 'remove');
  });
  $('appBlockList')?.addEventListener('click', e => {
    const rm = e.target.closest('[data-rm-app]');
    if (!rm) return;
    const a = cfg().appBlock;
    a.apps = a.apps.filter(x => x.exe !== rm.dataset.rmApp);
    saveDB();
    syncBlocker(true);
    renderAppBlock();
  });
  $('appBlockPick')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try { runningApps = (await appBlockApi('/api/appblock/apps')).apps || []; }
    catch (err) { showToast(`Không lấy được danh sách app: ${err.message}`, 'error'); }
    btn.disabled = false;
    renderAppBlock();
  });
  $('appBlockRunning')?.addEventListener('click', e => {
    const add = e.target.closest('[data-add-app]');
    const x = add && runningApps?.find(y => y.exe === add.dataset.addApp);
    if (x) addBlockApp(x.exe, x.label);
  });
  $('appBlockForm')?.addEventListener('submit', e => {
    e.preventDefault();
    if (addBlockApp($('appBlockInput').value)) $('appBlockInput').value = '';
  });
  $('blockerForm')?.addEventListener('submit', e => {
    e.preventDefault();
    const inp = $('blockerSiteInput');
    if (inp && addBlockSite(inp.value)) inp.value = '';
  });
  $('blockerSiteList')?.addEventListener('click', e => {
    const rm = e.target.closest('[data-rm-site]');
    if (rm) removeBlockSite(rm.dataset.rmSite);
  });
  $('blockerSuggest')?.addEventListener('click', e => {
    const add = e.target.closest('[data-add-site]');
    if (add) addBlockSite(add.dataset.addSite);
  });
  $('blockerCopyPathBtn')?.addEventListener('click', async () => {
    const text = $('blockerExtPath')?.textContent || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('📋 Đã sao chép đường dẫn thư mục tiện ích', 'success');
    } catch {
      showToast('Không tự sao chép được — hãy bôi đen và Ctrl+C đường dẫn', 'info');
    }
  });
  // Đồng hồ thu nhỏ ở sidebar
  $('focusMini')?.addEventListener('click', e => {
    if (e.target.closest('#focusMiniToggle')) { toggle(); return; }
    navigateTo('focus');
  });
  $('focusMini')?.addEventListener('keydown', e => { if (e.key === 'Enter') navigateTo('focus'); });
  // Space: bắt đầu / tạm dừng khi đang ở Góc học tập hoặc chế độ toàn màn hình; F mở toàn màn hình; Esc thoát
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && fsVisible()) {
      e.preventDefault();
      closeFocusFs();
      return;
    }
    const inFocus = viewVisible() || fsVisible();
    if (!inFocus || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.target.closest('input, textarea, select, button, summary, a, [contenteditable="true"]') || document.querySelector('.modal-overlay:not(.hidden)')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      toggle();
    } else if ((e.key === 'f' || e.key === 'F') && !fsVisible()) {
      e.preventDefault();
      openFocusFs();
    }
  });

  renderTimerUI();
  syncTick();
  // Dữ liệu đã nạp xong trước khi file này chạy (sự kiện 'memoflash:ready' đã qua) → bắt đầu luôn
  if (typeof appReady !== 'undefined' && appReady) onReady();

  function getTodaySummary() {
    const f = store(), tk = dayKey(Date.now());
    const live = dayKey(lastActive()) === tk ? liveSec() : 0;
    return {
      todaySec: (f.days[tk] || 0) + live,
      goalSec: cfg().goalMin * 60,
      running: T.running,
      inSession: inSession(),
      label: T.label || '',
      phase: T.phase,
      mode: T.mode,
    };
  }

  // Cho kiểm thử / gỡ lỗi / tích hợp Trang chủ
  window.focusApi = { get timer() { return T; }, start, pause, stop, skip, toggle, tick, recordStudy, deleteSubjectStats, getTodaySummary, openFullscreen: openFocusFs, closeFullscreen: closeFocusFs, normalizeDomain, addBlockSite, removeBlockSite, syncBlocker, isStrictPomodoroLock, buildBlockerPayload, showQuote, fmtDur };
})();
