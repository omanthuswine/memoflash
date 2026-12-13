/* ================================================================
   GÓC HỌC TẬP – KẾ HOẠCH & NGUYÊN TẮC (focus-plan.js, giao diện trong focus.css)
   • Kế hoạch: việc hôm nay / tuần này (chưa xong tự chuyển sang hôm sau / tuần sau), mục tiêu dài hạn có đếm ngược.
     Bấm ▶ ở một việc → đồng hồ chạy với đúng môn đó, giờ học được cộng vào việc ấy.
   • Nguyên tắc: tự đặt nguyên tắc, mỗi ngày tích "đã giữ", xem 7 ngày gần nhất + chuỗi ngày liền; dưới đồng hồ nhắc 1 nguyên tắc.
   Dữ liệu nằm chung trong db.focus: tasks, goals, rules, activeTask (file dữ liệu memoflash_data.json).
   ================================================================ */
(() => {
  const $ = id => document.getElementById(id);
  const pad = n => String(n).padStart(2, '0');
  const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseDay = k => new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, Number(k.slice(8, 10)));
  const today = () => dayKey(new Date());
  const addDays = (k, n) => { const d = parseDay(k); d.setDate(d.getDate() + n); return dayKey(d); };
  const mondayOf = k => { const d = parseDay(k); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return dayKey(d); };
  const sundayOf = k => addDays(mondayOf(k), 6);
  const dayDiff = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 864e5);
  const WD = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  const shortDay = k => { const d = parseDay(k); return `${WD[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`; };
  const fmtMin = sec => { const m = Math.round(sec / 60); return m < 60 ? `${m}p` : `${Math.floor(m / 60)}h${m % 60 ? pad(m % 60) : ''}`; };
  const viewVisible = () => !!$('view-focus')?.classList.contains('active');
  const same = (a, b) => (a || '').trim().toLocaleLowerCase('vi') === (b || '').trim().toLocaleLowerCase('vi');

  const RULE_IDEAS = [
    'Điện thoại để ngoài tầm tay khi học',
    'Học trước, giải trí sau',
    'Ôn flashcard mỗi ngày, kể cả chỉ 10 phút',
    'Không bỏ học 2 ngày liền',
    'Mỗi phiên chỉ làm một việc',
    'Ngủ trước 23h30',
    'Tự giải thích lại bằng lời của mình, không học vẹt',
  ];
  const SORT_KEY = 'memoflash_plan_sort';
  let tab = 'day';
  let editing = null; // { kind: 'task'|'goal'|'rule', id } – dòng đang sửa chữ
  let dueEditingId = null; // việc đang mở ô chọn nhanh hạn chót
  let formDaily = false;   // đang bật "🔁 Hàng ngày" trên form thêm việc
  let filterMode = 'all';  // 'all' | 'high' | 'due' | 'daily'
  let sortMode = 'priority';
  try {
    const savedSort = localStorage.getItem(SORT_KEY);
    if (['priority', 'deadline', 'manual'].includes(savedSort)) sortMode = savedSort;
  } catch {}

  function store() {
    if (!db.focus || typeof db.focus !== 'object') db.focus = { days: {}, log: [] };
    const f = db.focus;
    if (!Array.isArray(f.tasks)) f.tasks = [];
    if (!Array.isArray(f.goals)) f.goals = [];
    if (!Array.isArray(f.rules)) f.rules = [];
    return f;
  }
  // Dọn dữ liệu cũ cho nhẹ: việc đã xong quá 60 ngày (trừ việc hàng ngày), dấu tích quá 400 ngày
  function prune() {
    const f = store(), t = today(), cutTask = addDays(t, -60), cutRule = addDays(t, -400);
    const n = f.tasks.length;
    f.tasks = f.tasks.filter(x => x.daily || !x.done || x.done >= cutTask);
    let changed = f.tasks.length !== n;
    f.tasks.forEach(x => {
      for (const k of Object.keys(x.doneDays || {})) if (k < cutRule) { delete x.doneDays[k]; changed = true; }
    });
    f.rules.forEach(r => {
      for (const k of Object.keys(r.checks || {})) if (k < cutRule) { delete r.checks[k]; changed = true; }
    });
    if (changed) saveDB();
  }

  // Sang ngày mới → tự đặt lại việc hàng ngày (lưu lại ngày đã xong vào doneDays để tính chuỗi)
  function syncDailyTasks() {
    const f = store(), t = today();
    let changed = false;
    f.tasks.forEach(x => {
      if (!x.daily) return;
      if (x.scope !== 'day') { x.scope = 'day'; changed = true; }
      if (x.done && x.done < t) {
        x.doneDays = x.doneDays || {};
        x.doneDays[x.done] = 1;
        x.done = '';
        x.date = t;
        changed = true;
      }
    });
    if (changed) saveDB();
  }
  function dailyStreak(x) {
    const c = x.doneDays || {};
    let d = today(), n = 0;
    if (x.done === d || c[d]) { n++; d = addDays(d, -1); }
    else d = addDays(d, -1);
    while (c[d]) { n++; d = addDays(d, -1); }
    return n;
  }

  // ─────────────────────────── Kế hoạch ───────────────────────────
  const PRIO_RANK = { high: 0, med: 1, low: 2, '': 3 };
  const PRIO_NEXT = { '': 'high', high: 'med', med: 'low', low: '' };
  const PRIO_LABEL = { high: 'Cao', med: 'TB', low: 'Thấp' };
  const PRIO_GROUP_LABEL = {
    high: '🔴 Ưu tiên cao',
    med: '🟡 Trung bình',
    low: '🔵 Thấp',
    '': '⚪ Chưa gắn ưu tiên',
  };

  // Việc hiện ở tab: đúng ngày / tuần này, việc cũ chưa xong (chuyển sang), việc xong trong kỳ này
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  function tasksFor(scope) {
    syncDailyTasks();
    const t = today(), start = scope === 'day' ? t : mondayOf(t);
    return store().tasks.filter(x => x.scope === scope && (!x.done || x.done >= start))
      .sort((a, b) => {
        if (!!a.done !== !!b.done) return !!a.done - !!b.done;
        if (a.done) return cmp(b.done, a.done) || cmp(a.id, b.id);
        const oa = Number.isFinite(a.order) ? a.order : 9999;
        const ob = Number.isFinite(b.order) ? b.order : 9999;
        const pa = PRIO_RANK[a.priority || ''] ?? 3;
        const pb = PRIO_RANK[b.priority || ''] ?? 3;
        const da = a.deadline || (a.daily ? t : '9999-99-99');
        const db = b.deadline || (b.daily ? t : '9999-99-99');
        if (sortMode === 'deadline') return cmp(da, db) || (pa - pb) || (oa - ob) || cmp(a.date, b.date) || cmp(a.id, b.id);
        if (sortMode === 'manual') return (oa - ob) || (pa - pb) || cmp(da, db) || cmp(a.date, b.date) || cmp(a.id, b.id);
        return (pa - pb) || cmp(da, db) || (oa - ob) || cmp(a.date, b.date) || cmp(a.id, b.id);
      });
  }
  function addFromForm() {
    const text = $('planText').value.trim();
    if (!text) { $('planText').focus(); return; }
    const f = store(), t = today();
    const deadline = formDaily ? '' : ($('planDeadline')?.value || '');
    if (tab === 'goal') {
      f.goals.push({ id: uid(), text, deadline, progress: 0, created: t });
    } else {
      const priority = $('planPrio')?.value || '';
      const targetScope = formDaily ? 'day' : tab;
      const existing = tasksFor(targetScope).filter(x => !x.done);
      const orders = existing.map(x => x.order).filter(Number.isFinite);
      let order;
      if (orders.length) {
        order = priority === 'high' ? Math.min(...orders) - 1 : Math.max(...orders) + 1;
      }
      f.tasks.push({
        id: uid(), text, scope: targetScope, date: targetScope === 'day' ? t : mondayOf(t),
        subject: $('planSubj').value.trim(),
        est: Math.max(0, Math.min(12, Math.round(Number($('planEst').value) || 0))),
        priority, deadline, daily: formDaily, ...(formDaily ? { doneDays: {} } : {}),
        order, spent: 0, done: '',
      });
      if (formDaily && tab === 'week') showToast('🔁 Đã thêm việc hàng ngày (hiện mỗi ngày ở Hôm nay)', 'info');
    }
    formDaily = false;
    saveDB();
    $('planText').value = ''; $('planSubj').value = ''; $('planEst').value = '';
    if ($('planDeadline')) { $('planDeadline').value = ''; $('planDeadline').disabled = false; }
    if ($('planPrio')) $('planPrio').value = '';
    document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
    render();
    $('planText').focus();
  }
  function cyclePriority(id) {
    const x = store().tasks.find(t => t.id === id);
    if (!x || x.done) return;
    x.priority = PRIO_NEXT[x.priority || ''] ?? '';
    saveDB();
    document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
    render();
  }
  function setTaskDeadline(id, deadline) {
    const x = store().tasks.find(t => t.id === id);
    if (!x) return;
    const dl = (deadline || '').trim();
    x.deadline = dl;
    if (dl) x.daily = false;
    dueEditingId = null;
    saveDB();
    document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
    render();
  }
  function toggleDaily(id) {
    const x = store().tasks.find(t => t.id === id);
    if (!x) return;
    const t = today();
    x.daily = !x.daily;
    if (x.daily) {
      x.deadline = '';
      x.scope = 'day';
      x.date = t;
      x.doneDays = x.doneDays || {};
      if (x.done === t) x.doneDays[t] = 1;
      dueEditingId = null;
      showToast('🔁 Đã đặt lặp lại hàng ngày', 'success');
    } else {
      showToast('Đã tắt lặp lại hàng ngày', 'info');
    }
    saveDB();
    document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
    render();
  }
  function dueMeta(deadline) {
    if (!deadline) return null;
    const n = dayDiff(today(), deadline);
    if (n < 0) return { cls: 'overdue', text: `⚠️ Quá hạn ${-n} ngày · ${shortDay(deadline)}` };
    if (n === 0) return { cls: 'today', text: '⏰ Hạn hôm nay' };
    if (n === 1) return { cls: 'soon', text: `📅 Ngày mai · ${shortDay(deadline)}` };
    if (n <= 3) return { cls: 'soon', text: `📅 Còn ${n} ngày · ${shortDay(deadline)}` };
    return { cls: 'normal', text: `📅 ${shortDay(deadline)}` };
  }
  function toggleTask(id) {
    const x = store().tasks.find(t => t.id === id);
    if (!x) return;
    const t = today();
    x.done = x.done ? '' : t;
    if (x.daily) {
      x.doneDays = x.doneDays || {};
      if (x.done) x.doneDays[t] = 1;
      else delete x.doneDays[t];
    }
    const f = store();
    if (x.done && f.activeTask?.id === id) f.activeTask = null;
    saveDB();
    document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
    render();
    if (x.done && tasksFor(x.scope).every(tk => tk.done)) showToast(x.scope === 'day' ? '🎉 Xong hết việc hôm nay!' : '🎉 Xong hết việc tuần này!', 'success');
  }
  function moveTask(id) {
    const x = store().tasks.find(t => t.id === id);
    if (!x || x.done) return;
    x.scope = x.scope === 'day' ? 'week' : 'day';
    x.date = x.scope === 'day' ? today() : mondayOf(today());
    saveDB();
    document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
    render();
    showToast(x.scope === 'day' ? 'Đã đưa vào Hôm nay' : 'Đã chuyển sang Tuần này', 'info');
  }
  const listOf = kind => { const f = store(); return kind === 'goal' ? f.goals : kind === 'rule' ? f.rules : f.tasks; };
  function removeItem(kind, id) {
    const list = listOf(kind), i = list.findIndex(x => x.id === id);
    if (i < 0) return;
    const [it] = list.splice(i, 1);
    if (store().activeTask?.id === id) store().activeTask = null;
    saveDB();
    document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
    render();
    showUndoToast(`Đã xóa "${it.text.slice(0, 40)}"`, () => {
      const l = listOf(kind);
      if (l.some(x => x.id === it.id)) return false;
      l.splice(Math.min(i, l.length), 0, it);
      saveDB();
      document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
      render();
    });
  }
  function clearDoneInTab() {
    const f = store();
    let removed = [];
    if (tab === 'goal') {
      removed = f.goals.filter(g => (g.progress || 0) >= 100);
      if (!removed.length) return;
      const ids = new Set(removed.map(g => g.id));
      f.goals = f.goals.filter(g => !ids.has(g.id));
    } else {
      removed = tasksFor(tab).filter(x => x.done && !x.daily);
      if (!removed.length) return;
      const ids = new Set(removed.map(x => x.id));
      f.tasks = f.tasks.filter(x => !ids.has(x.id));
    }
    saveDB();
    document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
    render();
    const kind = tab === 'goal' ? 'goal' : 'task';
    showUndoToast(`Đã dọn ${removed.length} mục đã hoàn thành`, () => {
      const l = listOf(kind);
      const existing = new Set(l.map(x => x.id));
      removed.forEach(it => { if (!existing.has(it.id)) l.push(it); });
      saveDB();
      document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
      render();
    });
  }
  // ▶ Học việc này: đổi "Đang học gì?" sang môn của việc, bật đồng hồ, giờ học cộng vào việc
  function studyTask(id) {
    const x = store().tasks.find(t => t.id === id);
    if (!x || typeof focusApi === 'undefined') return;
    const input = $('focusLabel');
    const label = x.subject || input.value.trim() || x.text;
    if (!same(input.value, label)) { input.value = label; input.dispatchEvent(new Event('change')); } // đang học môn khác → tách giờ như đổi môn
    store().activeTask = { id, label };
    saveDB();
    if (!focusApi.timer.running) focusApi.start();
    render();
    document.querySelector('.focus-timer-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    showToast(`▶ Đang học: ${x.text}`, 'info');
  }
  // Giờ học vừa ghi (focus.js) → cộng vào việc đang làm nếu cùng môn
  document.addEventListener('memoflash:study', e => {
    const f = store(), a = f.activeTask, d = e.detail || {};
    if (!a || !d.fromTimer || !same(a.label, d.label)) return;
    const x = f.tasks.find(t => t.id === a.id);
    if (!x) { f.activeTask = null; return; }
    x.spent = (x.spent || 0) + d.sec; // focus.js lưu ngay sau sự kiện này
    if (viewVisible()) setTimeout(render);
  });

  function goalChange(id, delta) {
    const g = store().goals.find(x => x.id === id);
    if (!g) return;
    const before = g.progress || 0;
    g.progress = Math.max(0, Math.min(100, before + delta));
    saveDB();
    render();
    if (g.progress === 100 && before < 100) showToast(`🏆 Hoàn thành mục tiêu: ${g.text}`, 'success');
  }

  function taskRow(x) {
    const a = store().activeTask;
    const prio = !x.done && x.priority ? x.priority : '';
    const dm = !x.done && !x.daily ? dueMeta(x.deadline) : null;
    const meta = [];
    if (prio) meta.push(`<button type="button" class="plan-prio-pill p-${prio}" data-act="prio" title="Bấm để đổi mức ưu tiên">${PRIO_LABEL[prio]}</button>`);
    if (x.daily) {
      const s = dailyStreak(x);
      meta.push(`<button type="button" class="plan-daily-pill" data-act="due" title="Lặp lại mỗi ngày – bấm để chỉnh lịch">🔁 Hàng ngày${s > 1 ? ` · 🔥${s}` : ''}</button>`);
    }
    if (dm) meta.push(`<button type="button" class="plan-due ${dm.cls}" data-act="due" title="Bấm để đổi / xóa hạn chót">${dm.text}</button>`);
    if (x.subject) meta.push(`<span class="plan-tag">${escHtml(x.subject)}</span>`);
    if (x.est || x.spent) meta.push(`<span class="plan-time" title="Đã học / ước tính (1 🍅 ≈ 25 phút)">${x.spent ? `⏱ ${fmtMin(x.spent)}` : ''}${x.est ? `${x.spent ? ' / ' : ''}🍅×${x.est}` : ''}</span>`);
    const isEditing = editing?.kind === 'task' && editing.id === x.id;
    const isDueOpen = !x.done && dueEditingId === x.id;
    const dueEditor = isDueOpen ? `<div class="plan-due-bar">
      <button type="button" class="${x.daily ? 'active' : ''}" data-quick-due="daily">🔁 Hàng ngày</button>
      <button type="button" data-quick-due="today">Hôm nay</button>
      <button type="button" data-quick-due="tomorrow">Ngày mai</button>
      <button type="button" data-quick-due="weekend">Cuối tuần</button>
      <button type="button" data-quick-due="week">+7 ngày</button>
      <input type="date" class="form-input plan-due-input" value="${escHtml(x.deadline || '')}" title="Chọn ngày hạn chót" />
      ${x.deadline ? '<button type="button" class="due-clear" data-quick-due="clear">Xóa hạn</button>' : ''}
      <button type="button" class="due-close" data-quick-due="close" title="Đóng">✕</button>
    </div>` : '';
    return `<div class="plan-row${x.done ? ' done' : ''}${a?.id === x.id ? ' active' : ''}${prio ? ` prio-${prio}` : ''}" data-kind="task" data-id="${escHtml(x.id)}" draggable="${x.done || isEditing ? 'false' : 'true'}">
      <div class="plan-lead">
        ${x.done ? '' : '<span class="plan-drag" title="Kéo thả để đổi thứ tự">⋮⋮</span>'}
        <input type="checkbox" class="plan-check" ${x.done ? 'checked' : ''} title="Đánh dấu xong">
      </div>
      <div class="plan-main">${isEditing ? `<input class="form-input plan-edit" value="${escHtml(x.text)}" maxlength="120">` : `<span class="plan-text" title="Bấm đúp để sửa">${escHtml(x.text)}</span>`}
        ${meta.length ? `<div class="plan-meta">${meta.join('')}</div>` : ''}${dueEditor}</div>
      <div class="plan-actions">
        ${x.done ? '' : `<button type="button" class="focus-icon-btn plan-due-btn${x.deadline || x.daily ? ' has-due' : ''}" data-act="due" title="${x.daily ? 'Lặp lại hàng ngày (bấm để chỉnh lịch)' : x.deadline ? 'Đổi hạn chót' : 'Đặt lịch / hạn chót'}">📅</button>`}
        ${x.done ? '' : `<button type="button" class="focus-icon-btn plan-prio-btn${prio ? ` p-${prio}` : ''}" data-act="prio" title="Đổi mức ưu tiên (Cao / TB / Thấp)">⚑</button>`}
        ${x.done ? '' : `<button type="button" class="focus-icon-btn plan-play" data-act="study" title="Học việc này: bật đồng hồ, giờ học cộng vào việc">▶</button>`}
        ${x.done || x.daily ? '' : `<button type="button" class="focus-icon-btn plan-move" data-act="move" title="${x.scope === 'day' ? 'Chuyển sang Tuần này' : 'Đưa vào Hôm nay'}">${x.scope === 'day' ? '→' : '←'}</button>`}
        <button type="button" class="focus-icon-btn" data-act="del" title="Xóa">✕</button>
      </div>
    </div>`;
  }
  function goalRow(g) {
    const t = today(), p = g.progress || 0;
    let due = '';
    if (g.deadline) {
      const n = dayDiff(t, g.deadline);
      due = p >= 100 ? '' : n > 0 ? `còn <b>${n}</b> ngày · ${shortDay(g.deadline)}` : n === 0 ? '<b>hạn là hôm nay</b>' : `<span class="plan-late">quá hạn ${-n} ngày</span>`;
    }
    const isEditing = editing?.kind === 'goal' && editing.id === g.id;
    return `<div class="plan-row goal${p >= 100 ? ' done' : ''}" data-kind="goal" data-id="${escHtml(g.id)}">
      <span class="goal-ico">${p >= 100 ? '🏆' : '🎯'}</span>
      <div class="plan-main">${isEditing ? `<input class="form-input plan-edit" value="${escHtml(g.text)}" maxlength="120">` : `<span class="plan-text" title="Bấm đúp để sửa">${escHtml(g.text)}</span>`}
        <div class="goal-bar" title="Tiến độ ${p}% – bấm lên thanh để chọn nhanh"><div style="width:${p}%"></div></div>
        <div class="plan-meta"><span>${p}%</span>${due ? `<span>${due}</span>` : ''}</div></div>
      <div class="plan-actions">
        <div class="goal-btns"><button type="button" class="focus-icon-btn" data-act="minus" title="Giảm 10%">−</button><button type="button" class="focus-icon-btn" data-act="plus" title="Tăng 10%">＋</button></div>
        <button type="button" class="focus-icon-btn" data-act="del" title="Xóa">✕</button>
      </div>
    </div>`;
  }

  // ─────────────────────────── Nguyên tắc ───────────────────────────
  function ruleStreak(r) {
    const c = r.checks || {};
    let d = today(), n = 0;
    if (!c[d]) d = addDays(d, -1); // hôm nay chưa tích thì vẫn giữ chuỗi tới hôm qua
    while (c[d]) { n++; d = addDays(d, -1); }
    return n;
  }
  function ruleRow(r, i) {
    const t = today(), c = r.checks || {};
    const dots = Array.from({ length: 7 }, (_, k) => {
      const d = addDays(t, k - 6);
      const na = d < (r.created || t);
      return `<i class="${c[d] ? 'on' : na ? 'na' : 'off'}"${na ? '' : ` data-day="${d}"`} title="${shortDay(d)}: ${c[d] ? 'đã giữ' : na ? 'chưa có nguyên tắc' : 'chưa giữ'}${na ? '' : ' – bấm để đổi'}"></i>`;
    }).join('');
    const s = ruleStreak(r);
    const isEditing = editing?.kind === 'rule' && editing.id === r.id;
    return `<div class="plan-row rule${c[t] ? ' kept' : ''}" data-kind="rule" data-id="${escHtml(r.id)}">
      <input type="checkbox" class="plan-check" ${c[t] ? 'checked' : ''} title="Hôm nay đã giữ nguyên tắc này">
      <div class="plan-main">${isEditing ? `<input class="form-input plan-edit" value="${escHtml(r.text)}" maxlength="140">` : `<span class="plan-text" title="Bấm đúp để sửa">${escHtml(r.text)}</span>`}
        <div class="plan-meta"><span class="rule-dots" title="7 ngày gần nhất">${dots}</span>${s ? `<span class="rule-streak">🔥 ${s} ngày liền</span>` : ''}</div></div>
      <div class="plan-actions">
        ${i > 0 ? '<button type="button" class="focus-icon-btn" data-act="up" title="Đưa lên trên">↑</button>' : ''}
        <button type="button" class="focus-icon-btn" data-act="del" title="Xóa">✕</button>
      </div>
    </div>`;
  }
  // Tích / bỏ tích 1 ngày (mặc định hôm nay; bấm chấm của ngày trước để tích bù hôm quên)
  function toggleRule(id, day = today()) {
    const r = store().rules.find(x => x.id === id);
    if (!r || day > today()) return;
    r.checks = r.checks || {};
    if (r.checks[day]) delete r.checks[day]; else r.checks[day] = 1;
    saveDB();
    render();
    const t = today();
    if (day === t && r.checks[t] && store().rules.every(x => x.checks?.[t])) showToast('💪 Hôm nay giữ đủ mọi nguyên tắc!', 'success');
  }
  function addRule(text) {
    text = (text || '').trim();
    if (!text) return;
    const f = store();
    if (f.rules.some(r => same(r.text, text))) { showToast('Nguyên tắc này đã có rồi', 'info'); return; }
    f.rules.push({ id: uid(), text, created: today(), checks: {} });
    saveDB();
    render();
  }

  // ─────────────────────────── Vẽ ───────────────────────────
  function render() {
    if (typeof appReady !== 'undefined' && !appReady) return;
    const f = store(), t = today();
    // Nhắc 1 nguyên tắc dưới đồng hồ (mỗi ngày một câu, lần lượt)
    const line = $('focusRuleLine');
    if (line) {
      const n = f.rules.length;
      line.textContent = n ? `📌 ${f.rules[Math.floor(parseDay(t) / 864e5) % n].text}` : '';
      line.classList.toggle('hidden', !n);
    }
    if (!viewVisible()) return;

    // Kế hoạch
    document.querySelectorAll('#planTabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    const isGoal = tab === 'goal';
    $('planText').placeholder = tab === 'day' ? 'Thêm việc cần làm hôm nay…' : tab === 'week' ? 'Thêm việc cho tuần này…' : 'Mục tiêu, vd: IELTS 7.0, thi cuối kỳ…';
    $('planSubj').classList.toggle('hidden', isGoal);
    $('planEst').classList.toggle('hidden', isGoal);
    $('planPrio')?.classList.toggle('hidden', isGoal);
    $('planDailyBtn')?.classList.toggle('hidden', isGoal);
    if ($('planDailyBtn')) {
      $('planDailyBtn').classList.toggle('active', !isGoal && formDaily);
      $('planDailyBtn').setAttribute('aria-pressed', String(!isGoal && formDaily));
    }
    $('planToolbar')?.classList.toggle('hidden', isGoal);
    if ($('planDeadline')) {
      $('planDeadline').classList.remove('hidden');
      $('planDeadline').disabled = !isGoal && formDaily;
      if (isGoal) $('planDeadline').min = t;
      else $('planDeadline').removeAttribute('min');
    }
    if ($('planSort')) $('planSort').value = sortMode;
    document.querySelectorAll('#planFilters [data-filter]').forEach(b => b.classList.toggle('active', b.dataset.filter === filterMode));

    let doneCount = 0;
    let clearableCount = 0;
    if (isGoal) {
      // chưa xong lên trên, hạn gần nhất trước; không đặt hạn thì xếp sau
      const goals = [...f.goals].sort((a, b) => ((a.progress >= 100) - (b.progress >= 100)) || cmp(a.deadline || '9', b.deadline || '9') || cmp(a.id, b.id));
      $('planList').innerHTML = goals.length ? goals.map(goalRow).join('') : '<p class="focus-muted">Chưa có mục tiêu. Đặt một mục tiêu có hạn (vd ngày thi) để app đếm ngược giúp bạn.</p>';
      doneCount = f.goals.filter(g => g.progress >= 100).length;
      clearableCount = doneCount;
      $('planProgress').textContent = f.goals.length ? `${doneCount}/${f.goals.length} hoàn thành` : '';
    } else {
      const list = tasksFor(tab);
      const shown = filterMode === 'high' ? list.filter(x => !x.done && x.priority === 'high')
        : filterMode === 'due' ? list.filter(x => !x.done && !!x.deadline)
        : filterMode === 'daily' ? list.filter(x => !!x.daily)
        : list;
      if (!shown.length) {
        const emptyMsg = filterMode === 'high' ? 'Chưa có việc nào ưu tiên Cao.'
          : filterMode === 'due' ? 'Chưa có việc nào được đặt hạn chót.'
          : filterMode === 'daily' ? 'Chưa có việc hàng ngày nào. Bấm 🔁 Hàng ngày khi thêm việc hoặc bấm 📅 ở việc có sẵn.'
          : tab === 'day' ? 'Chưa có việc nào cho hôm nay. Ghi 3–5 việc quan trọng nhất là đủ.'
          : 'Chưa có việc nào cho tuần này.';
        $('planList').innerHTML = `<p class="focus-muted">${emptyMsg}</p>`;
      } else {
        const pending = shown.filter(x => !x.done);
        const completed = shown.filter(x => x.done);
        const useGroups = sortMode === 'priority' && filterMode === 'all' && pending.some(x => x.priority);
        let html = '';
        if (useGroups) {
          let lastPrio = null;
          const counts = {};
          pending.forEach(x => { const p = x.priority || ''; counts[p] = (counts[p] || 0) + 1; });
          pending.forEach(x => {
            const p = x.priority || '';
            if (p !== lastPrio) {
              lastPrio = p;
              html += `<div class="plan-group-head p-${p || 'none'}"><span>${PRIO_GROUP_LABEL[p]}</span><b>${counts[p]}</b></div>`;
            }
            html += taskRow(x);
          });
        } else {
          html += pending.map(taskRow).join('');
        }
        if (completed.length) {
          if (pending.length) html += `<div class="plan-group-head done-head"><span>✅ Đã xong</span><b>${completed.length}</b></div>`;
          html += completed.map(taskRow).join('');
        }
        $('planList').innerHTML = html;
      }
      doneCount = list.filter(x => x.done).length;
      clearableCount = list.filter(x => x.done && !x.daily).length;
      $('planProgress').textContent = list.length ? `${doneCount}/${list.length} việc xong` : '';
    }
    $('planClearDoneBtn')?.classList.toggle('hidden', clearableCount === 0);
    // số việc hôm nay chưa xong trên tab
    const left = tasksFor('day').filter(x => !x.done).length;
    $('planTabs').querySelector('[data-tab="day"]').textContent = left ? `Hôm nay (${left})` : 'Hôm nay';

    // Nguyên tắc
    $('ruleList').innerHTML = f.rules.length ? f.rules.map(ruleRow).join('') : '<p class="focus-muted">Chưa có nguyên tắc nào. Tự đặt cho mình vài nguyên tắc, mỗi ngày tích nếu đã giữ được.</p>';
    const kept = f.rules.filter(r => r.checks?.[t]).length;
    $('rulesProgress').textContent = f.rules.length ? `Hôm nay giữ ${kept}/${f.rules.length}` : '';
    const ideas = RULE_IDEAS.filter(x => !f.rules.some(r => same(r.text, x)));
    $('ruleSuggest').innerHTML = f.rules.length < 5 && ideas.length
      ? `<span class="focus-muted">Gợi ý:</span> ${ideas.slice(0, 4).map(x => `<button type="button" class="rule-idea" data-idea="${escHtml(x)}">＋ ${escHtml(x)}</button>`).join('')}` : '';

    // đang sửa chữ → đặt con trỏ vào ô sửa
    const ed = document.querySelector('#planList .plan-edit, #ruleList .plan-edit');
    if (ed) { ed.focus(); ed.setSelectionRange(ed.value.length, ed.value.length); }
  }
  window.renderFocusPlan = render;

  // Sửa chữ tại chỗ (bấm đúp)
  function commitEdit(input, save) {
    if (!editing) return;
    const { kind, id } = editing;
    editing = null;
    const f = store(), list = kind === 'goal' ? f.goals : kind === 'rule' ? f.rules : f.tasks;
    const it = list.find(x => x.id === id), text = input.value.trim();
    if (save && it && text && text !== it.text) { it.text = text; saveDB(); }
    render();
  }

  // ─────────────────────────── Sự kiện ───────────────────────────
  $('planTabs')?.addEventListener('click', e => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    tab = b.dataset.tab;
    editing = null;
    dueEditingId = null;
    render();
  });
  $('planFilters')?.addEventListener('click', e => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    filterMode = b.dataset.filter;
    render();
  });
  $('planSort')?.addEventListener('change', e => {
    const val = e.target.value;
    if (!['priority', 'deadline', 'manual'].includes(val)) return;
    sortMode = val;
    try { localStorage.setItem(SORT_KEY, val); } catch {}
    document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
    render();
  });
  $('planForm')?.addEventListener('submit', e => { e.preventDefault(); addFromForm(); });
  $('planDailyBtn')?.addEventListener('click', () => {
    formDaily = !formDaily;
    if (formDaily && $('planDeadline')) $('planDeadline').value = '';
    render();
  });
  $('planClearDoneBtn')?.addEventListener('click', clearDoneInTab);
  $('ruleForm')?.addEventListener('submit', e => { e.preventDefault(); addRule($('ruleText').value); $('ruleText').value = ''; });
  $('ruleSuggest')?.addEventListener('click', e => { const b = e.target.closest('[data-idea]'); if (b) addRule(b.dataset.idea); });
  ['planList', 'ruleList'].forEach(listId => {
    const el = $(listId);
    if (!el) return;
    el.addEventListener('click', e => {
      const row = e.target.closest('.plan-row');
      if (!row) return;
      const { kind, id } = row.dataset;
      if (e.target.classList.contains('plan-check')) { kind === 'rule' ? toggleRule(id) : toggleTask(id); return; }
      if (kind === 'rule' && e.target.dataset.day) { toggleRule(id, e.target.dataset.day); return; }
      const qDue = kind === 'task' && e.target.closest('[data-quick-due]')?.dataset.quickDue;
      if (qDue) {
        const t = today();
        if (qDue === 'close') { dueEditingId = null; render(); }
        else if (qDue === 'daily') toggleDaily(id);
        else if (qDue === 'clear') setTaskDeadline(id, '');
        else if (qDue === 'today') setTaskDeadline(id, t);
        else if (qDue === 'tomorrow') setTaskDeadline(id, addDays(t, 1));
        else if (qDue === 'weekend') setTaskDeadline(id, sundayOf(t));
        else if (qDue === 'week') setTaskDeadline(id, addDays(t, 7));
        return;
      }
      if (kind === 'task' && e.target.classList.contains('plan-due-input')) return;
      const bar = kind === 'goal' && e.target.closest('.goal-bar');
      if (bar) {
        const r = bar.getBoundingClientRect();
        if (r.width > 0) {
          const pct = Math.max(0, Math.min(100, Math.round(((e.clientX - r.left) / r.width) * 10) * 10));
          const g = store().goals.find(x => x.id === id);
          if (g && pct !== (g.progress || 0)) goalChange(id, pct - (g.progress || 0));
        }
        return;
      }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'del') removeItem(kind, id);
      else if (act === 'study') studyTask(id);
      else if (act === 'move') moveTask(id);
      else if (act === 'prio') cyclePriority(id);
      else if (act === 'due') { dueEditingId = dueEditingId === id ? null : id; render(); }
      else if (act === 'plus' || act === 'minus') goalChange(id, act === 'plus' ? 10 : -10);
      else if (act === 'up') {
        const rules = store().rules, i = rules.findIndex(r => r.id === id);
        if (i > 0) { [rules[i - 1], rules[i]] = [rules[i], rules[i - 1]]; saveDB(); render(); }
      }
    });
    el.addEventListener('change', e => {
      if (!e.target.classList.contains('plan-due-input')) return;
      const row = e.target.closest('.plan-row[data-kind="task"]');
      if (row) setTaskDeadline(row.dataset.id, e.target.value);
    });
    el.addEventListener('dblclick', e => {
      const row = e.target.closest('.plan-row');
      if (!row || !e.target.closest('.plan-text')) return;
      editing = { kind: row.dataset.kind, id: row.dataset.id };
      render();
    });
    el.addEventListener('keydown', e => {
      if (!e.target.classList.contains('plan-edit')) return;
      if (e.key === 'Enter') { e.preventDefault(); commitEdit(e.target, true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); commitEdit(e.target, false); }
    });
    el.addEventListener('focusout', e => { if (e.target.classList.contains('plan-edit')) commitEdit(e.target, true); });
  });

  // Kéo thả sắp xếp thứ tự việc (tab Hôm nay / Tuần này)
  let dragTaskId = null;
  const planListEl = $('planList');
  const clearDragMarks = () => {
    planListEl?.querySelectorAll('.plan-row').forEach(r => r.classList.remove('dragging', 'drag-over-top', 'drag-over-bottom'));
  };
  planListEl?.addEventListener('dragstart', e => {
    const row = e.target.closest('.plan-row[data-kind="task"]:not(.done)');
    if (!row || editing) { e.preventDefault(); return; }
    dragTaskId = row.dataset.id;
    row.classList.add('dragging');
    if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragTaskId); }
  });
  planListEl?.addEventListener('dragover', e => {
    if (!dragTaskId || tab === 'goal') return;
    const row = e.target.closest('.plan-row[data-kind="task"]:not(.done)');
    if (!row || row.dataset.id === dragTaskId) return;
    e.preventDefault();
    const r = row.getBoundingClientRect();
    const topHalf = e.clientY < r.top + r.height / 2;
    planListEl.querySelectorAll('.plan-row').forEach(x => { if (x !== row) x.classList.remove('drag-over-top', 'drag-over-bottom'); });
    row.classList.toggle('drag-over-top', topHalf);
    row.classList.toggle('drag-over-bottom', !topHalf);
  });
  planListEl?.addEventListener('drop', e => {
    if (!dragTaskId || tab === 'goal') return;
    const row = e.target.closest('.plan-row[data-kind="task"]:not(.done)');
    if (!row || row.dataset.id === dragTaskId) return;
    e.preventDefault();
    const r = row.getBoundingClientRect();
    const insertBefore = e.clientY < r.top + r.height / 2;
    const list = tasksFor(tab).filter(t => !t.done);
    const fromIdx = list.findIndex(t => t.id === dragTaskId);
    if (fromIdx < 0) return;
    const [moved] = list.splice(fromIdx, 1);
    let toIdx = list.findIndex(t => t.id === row.dataset.id);
    if (toIdx < 0) return;
    if (!insertBefore) toIdx++;
    const targetTask = list[toIdx >= list.length ? list.length - 1 : toIdx];
    if (sortMode === 'priority' && targetTask) moved.priority = targetTask.priority || '';
    list.splice(toIdx, 0, moved);
    list.forEach((t, idx) => { t.order = idx; });
    dragTaskId = null;
    clearDragMarks();
    saveDB();
    document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
    render();
  });
  planListEl?.addEventListener('dragend', () => { dragTaskId = null; clearDragMarks(); });

  function onReady() {
    store();
    syncDailyTasks();
    prune();
    render();
  }
  document.addEventListener('memoflash:ready', onReady);
  if (typeof appReady !== 'undefined' && appReady) onReady();

  window.focusPlanApi = {
    getTodayTasks: () => tasksFor('day'),
    getActiveTask: () => {
      const f = store(), a = f.activeTask;
      if (!a) return null;
      return f.tasks.find(x => x.id === a.id && !x.done) || null;
    },
    toggleTask,
    cyclePriority,
    setTaskDeadline,
    toggleDaily,
    syncDailyTasks,
    setSortMode: m => {
      if (!['priority', 'deadline', 'manual'].includes(m)) return;
      sortMode = m;
      try { localStorage.setItem(SORT_KEY, m); } catch {}
      document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
      render();
    },
  };
})();
