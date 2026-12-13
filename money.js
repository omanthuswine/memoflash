/* ================================================================
   CHI TIÊU (money.js) – ghi khoản chi, xem tổng hôm nay / tuần / tháng, theo danh mục, ngân sách tháng.
   Dùng chung db / saveDB / showToast / showUndoToast / escHtml / uid của app.js.
   Dữ liệu nằm trong file dữ liệu chung: db.money = { items: [{ id, date:'YYYY-MM-DD', amount, cat, note }], budget }
   ================================================================ */
(() => {
  const $ = id => document.getElementById(id);
  const CATS = [
    ['an', '🍜', 'Ăn uống'], ['dilai', '🛵', 'Đi lại'], ['hoc', '📚', 'Học tập'], ['mua', '🛍️', 'Mua sắm'],
    ['giaitri', '🎮', 'Giải trí'], ['hoadon', '🧾', 'Hóa đơn'], ['suckhoe', '💊', 'Sức khỏe'], ['khac', '📦', 'Khác'],
  ];
  const CAT = Object.fromEntries(CATS.map(([k, icon, name]) => [k, { icon, name }]));
  const catOf = k => CAT[k] || CAT.khac;
  let ready = false;
  let month = '';        // tháng đang xem 'YYYY-MM'
  let pickedCat = 'an';  // danh mục đang chọn ở ô thêm
  let editingId = null;  // đang sửa khoản nào
  let dateBeforeEdit = ''; // ngày ở ô nhập trước lúc bấm sửa (sửa xong trả lại, không để khoản mới bị ghi lùi ngày)
  let filterCat = '';    // lọc danh sách theo danh mục (bấm vào thanh danh mục)
  let searchQuery = '';  // lọc danh sách theo từ khóa
  let lastToday = '';    // để nhận ra đã sang ngày mới khi app mở qua đêm

  function store() {
    if (!db.money || typeof db.money !== 'object') db.money = { items: [], budget: 0 };
    if (!Array.isArray(db.money.items)) db.money.items = [];
    if (!(db.money.budget >= 0)) db.money.budget = 0;
    return db.money;
  }
  const pad = n => String(n).padStart(2, '0');
  const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const todayKey = () => dayKey(new Date());
  const NF = new Intl.NumberFormat('vi-VN');
  const money = n => `${NF.format(Math.round(n))} ₫`;
  const viewVisible = () => !!$('view-money')?.classList.contains('active');

  // Đọc số tiền gõ nhanh: 35k, 2k5, 1tr2, 1.5tr, 1.500k, 150.000, 30k+15k, 50 nghin đồng …
  const UNITS = { k: 1e3, ng: 1e3, 'nghìn': 1e3, 'ngàn': 1e3, nghin: 1e3, ngan: 1e3, tr: 1e6, 'triệu': 1e6, trieu: 1e6, m: 1e6, 'tỷ': 1e9, ty: 1e9 };
  const GROUPED = /^\d{1,3}([.,]\d{3})+$/; // 150.000 / 1,250,000: dấu phân cách hàng nghìn
  function parseAmount(input) {
    const s = String(input || '').toLowerCase().replace(/\s+/g, '').replace(/₫|vnđ|vnd/g, '');
    if (!s) return 0;
    let total = 0;
    for (const raw of s.split('+')) {
      const part = raw.replace(/(đồng|dong|đ|d)$/, '');
      const m = part.match(/^(\d+(?:[.,]\d+)*)(k|ng|nghìn|ngàn|nghin|ngan|tr|triệu|trieu|m|tỷ|ty)?(\d*)$/);
      if (!m) return NaN;
      const [, num, unit, tail] = m;
      const seps = (num.match(/[.,]/g) || []).length;
      if (unit) {
        if (!tail && GROUPED.test(num)) total += Number(num.replace(/[.,]/g, '')) * UNITS[unit]; // 1.500k = 1.500 nghìn
        else if (seps > 1) return NaN;
        else total += (parseFloat(num.replace(',', '.')) + (tail ? parseFloat(`0.${tail}`) : 0)) * UNITS[unit]; // 1.5tr, 1tr2 = 1,2 triệu
      } else if (GROUPED.test(num)) total += Number(num.replace(/[.,]/g, ''));
      else if (/^\d{1,3}(\.\d{3})+,\d+$/.test(num)) total += parseFloat(num.replace(/\./g, '').replace(',', '.')); // 1.000.000,5
      else if (seps > 1) return NaN; // vd 1.000.00 (gõ thiếu số) → báo chưa hiểu, không ghi nhầm thành 1 ₫
      else total += parseFloat(num.replace(',', '.'));
    }
    return Math.round(total);
  }

  // ─────────────────────────── Thêm / sửa / xóa ───────────────────────────
  function saveEntry() {
    const amount = parseAmount($('mnAmount').value);
    if (!(amount > 0)) {
      showToast('Nhập số tiền, vd: 35k, 1tr2, 150000', 'warning');
      $('mnAmount').focus();
      return;
    }
    const date = $('mnDate').value || todayKey();
    if (date > todayKey()) { showToast('Ngày chi không thể ở tương lai – kiểm tra lại ô ngày', 'warning'); return; }
    const note = $('mnNote').value.trim().slice(0, 120);
    const items = store().items;
    const old = editingId && items.find(x => x.id === editingId);
    if (old) Object.assign(old, { amount, date, cat: pickedCat, note });
    else items.push({ id: uid(), date, amount, cat: pickedCat, note });
    saveDB();
    showToast(`${old ? 'Đã sửa' : 'Đã ghi'} ${money(amount)} – ${catOf(pickedCat).name}`, 'success');
    month = date.slice(0, 7); // xem đúng tháng vừa ghi
    resetForm(true);
    render();
  }
  function resetForm(keepDate) {
    const wasEditing = !!editingId;
    editingId = null;
    $('mnAmount').value = '';
    $('mnNote').value = '';
    if (!keepDate) $('mnDate').value = todayKey();
    else if (wasEditing) $('mnDate').value = dateBeforeEdit || todayKey(); // sửa xong → trả lại ngày đang dùng trước đó
    $('mnSave').textContent = '＋ Ghi lại';
    $('mnCancel').classList.add('hidden');
    $('mnForm').classList.remove('editing');
    renderPreview();
    renderDateHint();
  }
  function startEdit(id) {
    const it = store().items.find(x => x.id === id);
    if (!it) return;
    if (!editingId) dateBeforeEdit = $('mnDate').value;
    editingId = id;
    pickedCat = CAT[it.cat] ? it.cat : 'khac';
    $('mnAmount').value = NF.format(it.amount);
    $('mnNote').value = it.note || '';
    $('mnDate').value = it.date;
    $('mnSave').textContent = '✓ Lưu thay đổi';
    $('mnCancel').classList.remove('hidden');
    $('mnForm').classList.add('editing');
    renderCats();
    renderPreview();
    renderDateHint();
    render(); // tô sáng dòng đang sửa
    $('mnForm').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    $('mnAmount').focus();
  }
  function removeEntry(id) {
    const items = store().items;
    const i = items.findIndex(x => x.id === id);
    if (i < 0) return;
    const [it] = items.splice(i, 1);
    if (editingId === id) resetForm(true);
    saveDB();
    render();
    showUndoToast(`Đã xóa ${money(it.amount)} – ${catOf(it.cat).name}`, () => {
      store().items.push(it);
      saveDB();
      render();
    });
  }

  // ─────────────────────────── Hiển thị ───────────────────────────
  function renderPreview() {
    const v = parseAmount($('mnAmount').value);
    $('mnPreview').textContent = !$('mnAmount').value.trim() ? '' : v > 0 ? `= ${money(v)}` : 'Chưa hiểu số tiền này';
    $('mnPreview').classList.toggle('bad', !(v > 0) && !!$('mnAmount').value.trim());
  }
  function renderDateHint() {
    const d = $('mnDate').value, t = todayKey();
    const y = new Date(); y.setDate(y.getDate() - 1);
    $('mnDateHint').textContent = !d || d === t ? 'Hôm nay' : d === dayKey(y) ? 'Hôm qua' : '';
    $('mnDate').classList.toggle('not-today', !!d && d !== t);
    $('mnDate').max = t; // không chọn được ngày tương lai
  }
  function renderCats() {
    $('mnCats').innerHTML = CATS.map(([k, icon, name]) =>
      `<button type="button" class="mn-cat${k === pickedCat ? ' active' : ''}" data-cat="${k}" title="${name}"><span>${icon}</span>${name}</button>`).join('');
  }
  const monthLabel = m => `Tháng ${Number(m.slice(5))}/${m.slice(0, 4)}`;
  const shiftMonth = (m, n) => { const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5)) - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const daysInMonth = m => new Date(Number(m.slice(0, 4)), Number(m.slice(5)), 0).getDate();
  function dayLabel(key) {
    const t = todayKey(), y = new Date(); y.setDate(y.getDate() - 1);
    if (key === t) return 'Hôm nay';
    if (key === dayKey(y)) return 'Hôm qua';
    const d = new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8)));
    return `${['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][d.getDay()]}, ${d.getDate()}/${d.getMonth() + 1}`;
  }

  function render() {
    if (!ready || !viewVisible()) return;
    const { items, budget } = store();
    const now = new Date(), t = todayKey(), thisMonth = t.slice(0, 7);
    if (!month) month = thisMonth;
    const sumWhere = fn => items.reduce((s, x) => (fn(x) ? s + x.amount : s), 0);

    // Tổng nhanh: hôm nay / tuần này (từ thứ 2) / tháng này
    const mon = new Date(now); mon.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    const monKey = dayKey(mon);
    $('mnToday').textContent = money(sumWhere(x => x.date === t));
    $('mnWeek').textContent = money(sumWhere(x => x.date >= monKey && x.date <= t));
    $('mnMonthNow').textContent = money(sumWhere(x => x.date.startsWith(thisMonth)));

    // Tháng đang xem
    const inMonth = items.filter(x => x.date.startsWith(month));
    const total = inMonth.reduce((s, x) => s + x.amount, 0);
    const isNow = month === thisMonth;
    const daysPassed = isNow ? now.getDate() : daysInMonth(month);
    // So với tháng trước: tháng đang dở thì so cùng kỳ (từ ngày 1 tới ngày hôm nay của tháng trước)
    const prev = shiftMonth(month, -1), prevUpTo = `${prev}-${pad(Math.min(daysPassed, daysInMonth(prev)))}`;
    const prevTotal = sumWhere(x => x.date.startsWith(prev) && (!isNow || x.date <= prevUpTo));
    $('mnMonthLabel').textContent = monthLabel(month);
    $('mnNext').disabled = month >= thisMonth;
    $('mnMonthTotal').textContent = money(total);
    let sub = inMonth.length ? `${inMonth.length} khoản · TB ${money(total / daysPassed)}/ngày` : 'Chưa có khoản chi nào';
    if (prevTotal && total) {
      const diff = Math.round(((total - prevTotal) / prevTotal) * 100);
      sub += ` · ${diff >= 0 ? '▲' : '▼'} ${Math.abs(diff)}% so với ${isNow ? 'cùng kỳ ' : ''}${monthLabel(prev).toLowerCase()}`;
    }
    $('mnMonthSub').textContent = sub;

    // Ngân sách tháng
    $('mnBudgetBox').classList.toggle('hidden', !budget);
    if (budget) {
      const pct = (total / budget) * 100;
      $('mnBudgetFill').style.width = `${Math.min(100, pct).toFixed(1)}%`;
      $('mnBudgetFill').className = pct > 100 ? 'over' : pct > 85 ? 'warn' : '';
      const left = budget - total;
      let txt = `${money(total)} / ${money(budget)} ngân sách`;
      if (left < 0) txt += ` · ⚠️ vượt ${money(-left)}`;
      else if (isNow) {
        const daysLeft = daysInMonth(month) - now.getDate() + 1;
        txt += ` · còn ${money(left)} (~${money(left / daysLeft)}/ngày, ${daysLeft} ngày)`;
      } else txt += ` · còn ${money(left)}`;
      $('mnBudgetText').textContent = txt;
    }
    if (document.activeElement !== $('mnBudget')) $('mnBudget').value = budget ? NF.format(budget) : '';

    // Theo danh mục
    const byCat = new Map();
    inMonth.forEach(x => { const k = CAT[x.cat] ? x.cat : 'khac'; byCat.set(k, (byCat.get(k) || 0) + x.amount); });
    const rows = [...byCat].sort((a, b) => b[1] - a[1]);
    if (filterCat && !byCat.has(filterCat)) filterCat = '';
    $('mnByCat').innerHTML = rows.length ? rows.map(([k, v]) => `
      <button type="button" class="mn-catrow${k === filterCat ? ' active' : ''}" data-filter="${k}" title="Bấm để chỉ xem các khoản ${catOf(k).name}">
        <span class="mn-catname">${catOf(k).icon} ${catOf(k).name}</span>
        <span class="mn-track"><span style="width:${((v / rows[0][1]) * 100).toFixed(1)}%"></span></span>
        <b>${money(v)}</b><small>${Math.round((v / total) * 100)}%</small>
      </button>`).join('') : '<p class="mn-muted">Chưa có khoản chi nào trong tháng này.</p>';

    // Danh sách theo ngày (mới nhất lên đầu)
    const list = inMonth.filter(x => {
      if (filterCat && (CAT[x.cat] ? x.cat : 'khac') !== filterCat) return false;
      if (searchQuery) {
        const hay = `${x.note || ''} ${catOf(x.cat).name}`.toLocaleLowerCase('vi');
        if (!hay.includes(searchQuery)) return false;
      }
      return true;
    }).sort((a, b) => (a.date === b.date ? (a.id < b.id ? 1 : -1) : a.date < b.date ? 1 : -1));
    let html = '', curDay = '';
    for (const x of list) {
      if (x.date !== curDay) {
        curDay = x.date;
        const dayTotal = list.reduce((s, y) => (y.date === curDay ? s + y.amount : s), 0);
        html += `<div class="mn-day"><span>${dayLabel(curDay)}</span><b>${money(dayTotal)}</b></div>`;
      }
      const c = catOf(x.cat);
      html += `<div class="mn-item${x.id === editingId ? ' editing' : ''}" data-id="${escHtml(x.id)}">
          <span class="mn-ico" title="${c.name}">${c.icon}</span>
          <span class="mn-what" title="${escHtml(x.note ? `${x.note} – ${c.name}` : c.name)}">${escHtml(x.note || c.name)}${x.note ? `<small>${c.name}</small>` : ''}</span>
          <b class="mn-amt">${money(x.amount)}</b>
          <button type="button" class="mn-btn" data-edit title="Sửa">✎</button>
          <button type="button" class="mn-btn" data-del title="Xóa">✕</button>
        </div>`;
    }
    $('mnFilterNote').classList.toggle('hidden', !filterCat);
    if (filterCat) $('mnFilterNote').innerHTML = `Đang xem: ${catOf(filterCat).icon} ${catOf(filterCat).name} · <button type="button" class="mn-link" data-clear-filter>Xem tất cả</button>`;
    const emptyMsg = searchQuery ? 'Không tìm thấy khoản chi nào khớp từ khóa.' : 'Chưa có khoản chi nào – ghi khoản đầu tiên ở ô bên cạnh nhé.';
    $('mnList').innerHTML = html || `<p class="mn-muted">${emptyMsg}</p>`;
  }

  function renderMoneyView() {
    if (!viewVisible()) return;
    // App mở qua đêm (app.js tự vẽ lại lúc sang ngày): ô ngày và tháng đang xem chuyển theo ngày mới
    const t = todayKey();
    if (lastToday && t !== lastToday) {
      if (!editingId && $('mnDate').value === lastToday) $('mnDate').value = t;
      if (month === lastToday.slice(0, 7)) month = t.slice(0, 7);
    }
    lastToday = t;
    renderCats();
    renderPreview();
    renderDateHint();
    render();
  }
  window.renderMoneyView = renderMoneyView;

  // ─────────────────────────── Sự kiện ───────────────────────────
  document.addEventListener('memoflash:view', e => {
    if (e.detail !== 'money') return;
    if (!editingId) { $('mnDate').value = todayKey(); month = todayKey().slice(0, 7); }
    renderMoneyView();
  });
  function onReady() {
    if (ready) return;
    ready = true;
    store();
    if (viewVisible()) renderMoneyView();
  }
  document.addEventListener('memoflash:ready', onReady);

  $('mnForm')?.addEventListener('submit', e => { e.preventDefault(); saveEntry(); });
  $('mnCancel')?.addEventListener('click', () => { resetForm(true); render(); });
  $('mnAmount')?.addEventListener('input', renderPreview);
  $('mnQuickAmts')?.addEventListener('click', e => {
    const b = e.target.closest('[data-amt]');
    if (!b) return;
    $('mnAmount').value = b.dataset.amt;
    renderPreview();
    $('mnNote')?.focus();
  });
  $('mnSearch')?.addEventListener('input', e => {
    searchQuery = e.target.value.trim().toLocaleLowerCase('vi');
    render();
  });
  $('mnDate')?.addEventListener('change', renderDateHint);
  $('mnCats')?.addEventListener('click', e => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    pickedCat = b.dataset.cat;
    renderCats();
    $('mnAmount').focus();
  });
  $('mnPrev')?.addEventListener('click', () => { month = shiftMonth(month, -1); filterCat = ''; searchQuery = ''; if ($('mnSearch')) $('mnSearch').value = ''; render(); });
  $('mnNext')?.addEventListener('click', () => { month = shiftMonth(month, 1); filterCat = ''; searchQuery = ''; if ($('mnSearch')) $('mnSearch').value = ''; render(); });
  $('mnByCat')?.addEventListener('click', e => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    filterCat = filterCat === b.dataset.filter ? '' : b.dataset.filter; // bấm lại → bỏ lọc
    render();
  });
  $('mnFilterNote')?.addEventListener('click', e => { if (e.target.closest('[data-clear-filter]')) { filterCat = ''; render(); } });
  $('mnList')?.addEventListener('click', e => {
    const row = e.target.closest('.mn-item');
    if (!row) return;
    if (e.target.closest('[data-del]')) removeEntry(row.dataset.id);
    else if (e.target.closest('[data-edit]')) startEdit(row.dataset.id);
  });
  $('mnBudget')?.addEventListener('change', e => {
    const v = e.target.value.trim() ? parseAmount(e.target.value) : 0;
    if (!(v >= 0)) { showToast('Ngân sách chưa đúng, vd: 5tr hoặc 5000000', 'warning'); return; }
    store().budget = v;
    saveDB();
    e.target.value = v ? NF.format(v) : '';
    render();
  });

  // Dữ liệu đã nạp xong trước khi file này chạy (sự kiện 'memoflash:ready' đã qua) → bắt đầu luôn
  if (typeof appReady !== 'undefined' && appReady) onReady();

  window.moneyApi = { parseAmount, CATS };
})();
