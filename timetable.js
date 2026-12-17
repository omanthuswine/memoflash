/* ================================================================
   THỜI KHÓA BIỂU (timetable.js) – lịch học / làm việc lặp lại hằng tuần.
   • Lưới tuần (T2 → CN) theo giờ; máy hẹp chỉ hiện từng ngày.
   • "Hôm nay": tiết đang diễn ra / sắp tới, bấm ▶ là bấm giờ học đúng môn đó ở Góc học tập.
   • Tiết có đánh dấu "Chặn web" được gửi sang tiện ích chặn web cùng lịch chặn theo giờ (focus.js).
   Dữ liệu: db.timetable = { items: [{ id, title, days: [0..6] (0 = CN), from: 'HH:MM', to: 'HH:MM',
     place, note, color, block }] } – đồng bộ Drive như mọi dữ liệu khác.
   ================================================================ */
(() => {
  const $ = id => document.getElementById(id);
  const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
  const DAY_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  const DAY_LONG = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
  const COLORS = ['#7c6ff7', '#10b981', '#f59e0b', '#ef4444', '#3b82f6', '#ec4899', '#14b8a6', '#8b5cf6'];
  const HOUR_PX = 52;
  const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
  let ready = false;
  let editingId = null;
  let pickedColor = '';
  let pickedDays = [];
  let mobileDay = new Date().getDay();
  let lastMinute = '';

  // ─────────────────────────── Dữ liệu ───────────────────────────
  function store() {
    if (!db.timetable || typeof db.timetable !== 'object') db.timetable = { items: [] };
    if (!Array.isArray(db.timetable.items)) db.timetable.items = [];
    return db.timetable;
  }
  const items = () => store().items.filter(x => x && TIME.test(x.from) && TIME.test(x.to) && Array.isArray(x.days));
  const mins = hm => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
  const nowMin = (d = new Date()) => d.getHours() * 60 + d.getMinutes();
  const pad = n => String(n).padStart(2, '0');
  const hm = m => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
  const viewVisible = () => !!$('view-timetable')?.classList.contains('active');
  const dayItems = day => items().filter(x => x.days.includes(day)).sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const fmtLeft = m => (m >= 60 ? `${Math.floor(m / 60)} giờ${m % 60 ? ` ${m % 60} phút` : ''}` : `${m} phút`);

  // Cùng tên môn thì cùng màu (tự chọn nếu người dùng chưa chọn)
  function colorFor(title) {
    const same = items().find(x => x.title.toLocaleLowerCase('vi') === title.toLocaleLowerCase('vi') && x.color);
    if (same) return same.color;
    let h = 0;
    for (const ch of title.toLocaleLowerCase('vi')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return COLORS[h % COLORS.length];
  }

  /** Hôm nay: tiết đang học, tiết tiếp theo (cho Trang chủ, Góc học tập) */
  function todayStatus(d = new Date()) {
    const list = dayItems(d.getDay()), n = nowMin(d);
    const current = list.find(x => mins(x.from) <= n && n < mins(x.to)) || null;
    const next = list.find(x => mins(x.from) > n) || null;
    return { list, current, next, now: n };
  }

  // ─────────────────────────── Bấm giờ học đúng môn ───────────────────────────
  function startStudy(item) {
    const api = window.focusApi;
    if (!api) return;
    navigateTo('focus');
    const label = $('focusLabel');
    if (label && label.value !== item.title) {
      label.value = item.title;
      label.dispatchEvent(new Event('change', { bubbles: true })); // đang bấm giờ môn khác → phần đã học được lưu cho môn cũ
    }
    if (!api.timer.running) api.start();
    showToast(`⏱️ Bắt đầu học: ${item.title}`, 'success');
  }

  // ─────────────────────────── Lưới tuần ───────────────────────────
  // Các tiết chồng giờ nhau trong một ngày → chia làn đứng cạnh nhau
  function layoutLanes(list) {
    const out = [];
    let group = [], groupEnd = -1;
    const flush = () => {
      const lanes = [];
      group.forEach(x => {
        let lane = lanes.findIndex(end => end <= mins(x.from));
        if (lane < 0) { lane = lanes.length; lanes.push(0); }
        lanes[lane] = mins(x.to);
        out.push({ x, lane });
      });
      out.slice(out.length - group.length).forEach(o => { o.lanes = lanes.length; });
      group = [];
    };
    list.forEach(x => {
      if (group.length && mins(x.from) >= groupEnd) flush();
      group.push(x);
      groupEnd = Math.max(groupEnd, mins(x.to));
    });
    if (group.length) flush();
    return out;
  }

  function hourRange() {
    const all = items();
    const lo = all.length ? Math.min(...all.map(x => Math.floor(mins(x.from) / 60))) : 7;
    const hi = all.length ? Math.max(...all.map(x => Math.ceil(mins(x.to) / 60))) : 18;
    return [Math.max(0, Math.min(7, lo)), Math.min(24, Math.max(18, hi))];
  }

  function blockHtml(x, top, height, lane = 0, lanes = 1) {
    const short = height < 44;
    return `<button type="button" class="tt-block${short ? ' short' : ''}" data-tt-id="${escHtml(x.id)}"
      style="top:${top}px;height:${height}px;left:calc(${(lane / lanes) * 100}% + 2px);width:calc(${100 / lanes}% - 4px);--c:${escHtml(x.color || colorFor(x.title))}"
      title="${escHtml(`${x.title} · ${x.from}–${x.to}${x.place ? ` · ${x.place}` : ''}`)}">
      <b>${x.block ? '🛡️ ' : ''}${escHtml(x.title)}</b>
      <small>${x.from}–${x.to}${x.place && !short ? ` · ${escHtml(x.place)}` : ''}</small>
    </button>`;
  }

  function renderWeek() {
    const grid = $('ttWeek');
    if (!grid) return;
    const [h0, h1] = hourRange();
    const today = new Date();
    const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
    const total = (h1 - h0) * HOUR_PX;
    const hours = [];
    for (let h = h0; h <= h1; h++) hours.push(`<span style="top:${(h - h0) * HOUR_PX}px">${pad(h)}:00</span>`);
    const cols = DAY_ORDER.map((day, i) => {
      const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      const isToday = day === today.getDay();
      const blocks = layoutLanes(dayItems(day)).map(({ x, lane, lanes }) => {
        const top = (mins(x.from) - h0 * 60) / 60 * HOUR_PX;
        const height = Math.max(22, (mins(x.to) - mins(x.from)) / 60 * HOUR_PX);
        return blockHtml(x, top, height, lane, lanes);
      }).join('');
      const nowLine = isToday && nowMin() >= h0 * 60 && nowMin() <= h1 * 60
        ? `<div class="tt-now" style="top:${(nowMin() - h0 * 60) / 60 * HOUR_PX}px"></div>` : '';
      return `<div class="tt-col${isToday ? ' today' : ''}">
        <div class="tt-col-head"><b>${DAY_SHORT[day]}</b><small>${pad(date.getDate())}/${pad(date.getMonth() + 1)}</small></div>
        <div class="tt-col-body" data-tt-day="${day}" data-h0="${h0}" style="height:${total}px;--hour:${HOUR_PX}px">${blocks}${nowLine}</div>
      </div>`;
    }).join('');
    grid.innerHTML = `<div class="tt-hours" style="height:${total}px">${hours.join('')}</div>${cols}`;
  }

  // Máy hẹp: chọn từng ngày
  function renderDayList() {
    const tabs = $('ttDayTabs'), list = $('ttDayList');
    if (!tabs || !list) return;
    const today = new Date().getDay();
    tabs.innerHTML = DAY_ORDER.map(d => `<button type="button" data-tt-tab="${d}" class="${d === mobileDay ? 'active' : ''}${d === today ? ' today' : ''}">${DAY_SHORT[d]}<small>${dayItems(d).length || ''}</small></button>`).join('');
    const rows = dayItems(mobileDay);
    list.innerHTML = rows.length
      ? rows.map(x => `<button type="button" class="tt-row" data-tt-id="${escHtml(x.id)}" style="--c:${escHtml(x.color || colorFor(x.title))}">
          <span class="tt-row-time">${x.from}<small>${x.to}</small></span>
          <span class="tt-row-main"><b>${x.block ? '🛡️ ' : ''}${escHtml(x.title)}</b>${x.place || x.note ? `<small>${escHtml([x.place, x.note].filter(Boolean).join(' · '))}</small>` : ''}</span>
        </button>`).join('')
      : `<p class="tt-muted">${DAY_LONG[mobileDay]} chưa có tiết nào.</p>`;
  }

  // ─────────────────────────── Hôm nay ───────────────────────────
  function todayRows(compact) {
    const { list, now } = todayStatus();
    return list.map(x => {
      const s = mins(x.from), e = mins(x.to);
      const state = now >= e ? 'done' : now >= s ? 'now' : 'later'; // hai tiết trùng giờ thì cả hai cùng đang diễn ra
      const hint = state === 'now' ? `còn ${fmtLeft(e - now)}` : state === 'later' ? `sau ${fmtLeft(s - now)}` : 'đã xong';
      const pct = state === 'now' ? Math.round(((now - s) / (e - s)) * 100) : 0;
      if (compact && state === 'done') return '';
      return `<div class="tt-today-row ${state}" style="--c:${escHtml(x.color || colorFor(x.title))}">
        <span class="tt-today-time">${x.from}–${x.to}</span>
        <span class="tt-today-main"><b>${escHtml(x.title)}</b><small>${hint}${x.place ? ` · ${escHtml(x.place)}` : ''}</small>
          ${state === 'now' ? `<i class="tt-progress"><i style="width:${pct}%"></i></i>` : ''}</span>
        ${state !== 'done' ? `<button type="button" class="btn btn-sm ${state === 'now' ? 'btn-primary' : 'btn-ghost'}" data-tt-study="${escHtml(x.id)}" title="Bấm giờ học môn này ở Góc học tập">▶ Học</button>` : ''}
      </div>`;
    }).join('');
  }

  function renderToday() {
    const box = $('ttToday');
    if (!box) return;
    const d = new Date();
    $('ttTodayTitle').textContent = `Hôm nay · ${DAY_LONG[d.getDay()]}`;
    const html = todayRows(false);
    box.innerHTML = html || `<p class="tt-muted">${items().length ? 'Hôm nay không có tiết nào.' : 'Chưa có tiết nào – bấm ＋ Thêm tiết, hoặc bấm vào một ô trống trên lịch.'}</p>`;
  }

  // Trang chủ: chỉ hiện khi có thời khóa biểu
  function renderHomeTimetable() {
    const box = $('homeTimetable');
    if (!box) return;
    if (!items().length) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    const rows = todayRows(true);
    box.innerHTML = `<div class="tt-home-head"><b>📅 Thời khóa biểu hôm nay</b><button type="button" class="tt-link" data-tt-open>Xem cả tuần →</button></div>
      ${rows || `<p class="tt-muted">${todayStatus().list.length ? 'Hôm nay đã học xong các tiết 🎉' : 'Hôm nay không có tiết nào.'}</p>`}`;
  }
  window.renderHomeTimetable = renderHomeTimetable;

  function renderTimetable() {
    if (!ready) return;
    renderHomeTimetable();
    if (!viewVisible()) return;
    renderToday();
    renderWeek();
    renderDayList();
  }
  window.renderTimetable = renderTimetable;

  // ─────────────────────────── Thêm / sửa tiết ───────────────────────────
  function renderDayPicker() {
    $('ttDays').innerHTML = DAY_ORDER.map(d => `<button type="button" data-tt-pick="${d}" class="${pickedDays.includes(d) ? 'active' : ''}" aria-pressed="${pickedDays.includes(d)}">${DAY_SHORT[d]}</button>`).join('');
  }
  function renderColors() {
    const auto = colorFor($('ttTitle').value.trim() || ' ');
    const cur = pickedColor || auto;
    $('ttColors').innerHTML = COLORS.map(c => `<button type="button" class="tt-swatch${c === cur ? ' active' : ''}" data-tt-color="${c}" style="background:${c}" aria-label="Màu ${c}"></button>`).join('');
  }

  function openEditor(item, preset = {}) {
    editingId = item?.id || null;
    const x = item || { title: '', days: [preset.day ?? new Date().getDay()], from: preset.from || '08:00', to: preset.to || '09:30', place: '', note: '', block: true };
    $('ttModalTitle').textContent = item ? 'Sửa tiết' : 'Thêm tiết';
    $('ttTitle').value = x.title;
    $('ttFrom').value = x.from;
    $('ttTo').value = x.to;
    $('ttPlace').value = x.place || '';
    $('ttNote').value = x.note || '';
    $('ttBlock').checked = x.block !== false;
    pickedDays = [...x.days];
    pickedColor = item?.color || '';
    $('ttDelete').classList.toggle('hidden', !item);
    // Gợi ý tên: các môn đã có trong lịch + môn đã ghi ở Góc học tập
    const names = new Set(items().map(i => i.title));
    Object.keys(db.focus?.subj || {}).forEach(k => k && names.add(k));
    $('ttTitleList').innerHTML = [...names].map(n => `<option value="${escHtml(n)}"></option>`).join('');
    renderDayPicker();
    renderColors();
    openModal('ttModal');
    setTimeout(() => $('ttTitle').focus(), 50);
  }

  function saveEditor() {
    const title = $('ttTitle').value.trim().replace(/\s+/g, ' ');
    const from = $('ttFrom').value, to = $('ttTo').value;
    if (!title) { showToast('Nhập tên môn / việc', 'warning'); $('ttTitle').focus(); return; }
    if (!pickedDays.length) { showToast('Chọn ít nhất một ngày trong tuần', 'warning'); return; }
    if (!TIME.test(from) || !TIME.test(to)) { showToast('Nhập đủ giờ bắt đầu và kết thúc', 'warning'); return; }
    if (mins(to) <= mins(from)) { showToast('Giờ kết thúc phải sau giờ bắt đầu', 'warning'); $('ttTo').focus(); return; }
    const data = {
      title, from, to,
      days: [...pickedDays].sort((a, b) => a - b),
      place: $('ttPlace').value.trim(),
      note: $('ttNote').value.trim(),
      color: pickedColor || colorFor(title),
      block: $('ttBlock').checked,
    };
    const s = store();
    const cur = editingId && s.items.find(x => x.id === editingId);
    if (cur) Object.assign(cur, data);
    else s.items.push({ id: uid(), ...data });
    afterChange();
    closeModal('ttModal');
    showToast(cur ? 'Đã lưu tiết' : `Đã thêm ${title}`, 'success');
  }

  function deleteEditing() {
    const s = store();
    const idx = s.items.findIndex(x => x.id === editingId);
    if (idx < 0) return;
    const [removed] = s.items.splice(idx, 1);
    afterChange();
    closeModal('ttModal');
    showUndoToast(`Đã xóa ${removed.title}`, () => {
      if (store().items.some(x => x.id === removed.id)) return;
      store().items.splice(Math.min(idx, store().items.length), 0, removed);
      afterChange();
    });
  }

  function afterChange() {
    saveDB();
    renderTimetable();
    window.focusApi?.syncBlocker?.(true); // tiết có "Chặn web" → cập nhật lịch chặn cho tiện ích
  }

  // ─────────────────────────── Sự kiện ───────────────────────────
  function onClick(e) {
    const study = e.target.closest('[data-tt-study]');
    if (study) { const x = items().find(i => i.id === study.dataset.ttStudy); if (x) startStudy(x); return; }
    if (e.target.closest('[data-tt-open]')) { navigateTo('timetable'); return; }
    const block = e.target.closest('[data-tt-id]');
    if (block) { const x = items().find(i => i.id === block.dataset.ttId); if (x) openEditor(x); return; }
    const tab = e.target.closest('[data-tt-tab]');
    if (tab) { mobileDay = Number(tab.dataset.ttTab); renderDayList(); return; }
    // Bấm vào ô trống trên lịch → thêm tiết đúng ngày, đúng giờ đó (làm tròn nửa tiếng)
    const col = e.target.closest('[data-tt-day]');
    if (col && e.target === col) {
      const y = e.clientY - col.getBoundingClientRect().top;
      const start = Math.min(23 * 60, Number(col.dataset.h0) * 60 + Math.floor((y / HOUR_PX) * 2) * 30);
      openEditor(null, { day: Number(col.dataset.ttDay), from: hm(start), to: hm(Math.min(start + 90, 23 * 60 + 59)) });
    }
  }

  function bind() {
    $('view-timetable')?.addEventListener('click', onClick);
    $('homeTimetable')?.addEventListener('click', onClick);
    $('ttAddBtn')?.addEventListener('click', () => openEditor(null, { day: viewVisible() && window.innerWidth < 760 ? mobileDay : new Date().getDay() }));
    $('ttSave')?.addEventListener('click', saveEditor);
    $('ttDelete')?.addEventListener('click', deleteEditing);
    $('ttCancel')?.addEventListener('click', () => closeModal('ttModal'));
    $('ttModalClose')?.addEventListener('click', () => closeModal('ttModal'));
    $('ttModal')?.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); saveEditor(); }
    });
    $('ttDays')?.addEventListener('click', e => {
      const b = e.target.closest('[data-tt-pick]');
      if (!b) return;
      const d = Number(b.dataset.ttPick);
      pickedDays = pickedDays.includes(d) ? pickedDays.filter(x => x !== d) : [...pickedDays, d];
      renderDayPicker();
    });
    $('ttColors')?.addEventListener('click', e => {
      const b = e.target.closest('[data-tt-color]');
      if (!b) return;
      pickedColor = b.dataset.ttColor;
      renderColors();
    });
    $('ttTitle')?.addEventListener('input', () => { if (!pickedColor) renderColors(); });
  }

  document.addEventListener('memoflash:view', e => {
    if (e.detail === 'timetable') { mobileDay = new Date().getDay(); renderTimetable(); }
    else if (e.detail === 'home') renderHomeTimetable();
  });
  document.addEventListener('memoflash:ready', () => {
    if (ready) return;
    ready = true;
    store();
    bind();
    renderTimetable();
    // Mỗi phút: dời vạch "bây giờ", đổi tiết đang học / sắp tới
    setInterval(() => {
      const m = new Date().toDateString() + nowMin();
      if (m === lastMinute) return;
      lastMinute = m;
      if (viewVisible() || (typeof currentView !== 'undefined' && currentView === 'home')) renderTimetable();
    }, 15000);
  });

  window.timetableApi = { todayStatus, items, startStudy, renderTimetable };
})();
