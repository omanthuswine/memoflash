/* ================================================================
   GỘP DỮ LIỆU KHI ĐỒNG BỘ (sync-merge.js)
   So sánh 3 bản: gốc chung (lần đồng bộ gần nhất), bản trên máy này, bản trên Drive.
   • Bên nào sửa thì lấy bên đó; hai bên sửa hai chỗ khác nhau → giữ cả hai.
   • Cùng một ghi chú bị sửa chữ ở cả hai máy → giữ bản mới hơn, bản kia lưu thành ghi chú riêng.
   • Bên này xóa còn bên kia vừa sửa → giữ lại bản vừa sửa.
   Chỉ tính toán, không đụng tới trang hay bộ nhớ → chạy thử được bằng Node.
   ================================================================ */
(() => {
  // Không phải nội dung người dùng: không dùng để so sánh "có gì khác không"
  const VOLATILE = new Set(['_lastSaved', '_sync', 'streak']);
  const CARD_SR = ['state', 'repetitions', 'interval', 'easeFactor', 'dueDate', 'totalReviews', 'againCount', 'introducedOn', 'lastReviewedOn'];
  const NOTE_SR = ['state', 'repetitions', 'interval', 'easeFactor', 'dueDate', 'totalReviews'];
  // Đồng hồ hai máy có thể lệch vài phút → khi đoán "có sửa sau lần đồng bộ trước không" thì chừa biên
  const CLOCK_MARGIN = 10 * 60 * 1000;

  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

  function eq(a, b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    const aa = Array.isArray(a);
    if (aa !== Array.isArray(b)) return false;
    if (aa) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !eq(a[i], b[i])) return false;
      return true;
    }
    for (const k in a) if (a[k] !== undefined && !eq(a[k], b[k])) return false;
    for (const k in b) if (b[k] !== undefined && a[k] === undefined) return false;
    return true;
  }

  const omit = (o, keys) => {
    const out = {};
    for (const k in o) if (!keys.includes(k)) out[k] = o[k];
    return out;
  };
  const keysOf = (...objs) => [...new Set(objs.flatMap(o => Object.keys(o || {})))];
  const timeOf = v => Date.parse(v || '') || 0;

  function hash(str) { // cyrb53 – cùng nội dung thì hai máy ra cùng một mã
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  }

  // Chọn khi chỉ một bên thay đổi. Trả về null nếu hai bên đổi khác nhau (phải gộp sâu hơn).
  function oneSided(b, l, r, ctx) {
    if (eq(l, r)) return { v: l };
    if (ctx.hasBase) {
      if (eq(l, b)) return { v: r };
      if (eq(r, b)) return { v: l };
    }
    return null;
  }

  // Dùng cho số cộng dồn: hai máy cùng tăng từ 5 lên 6 là hai lượt khác nhau (phải ra 7), nên "bằng nhau" chưa phải là xong
  function oneChanged(b, l, r, ctx) {
    if (!ctx.hasBase) return eq(l, r) ? { v: l } : null;
    return eq(l, b) ? { v: r } : eq(r, b) ? { v: l } : null;
  }

  function mergeValue(b, l, r, ctx) {
    const one = oneSided(b, l, r, ctx);
    if (one) return one.v;
    if (l === undefined) return r; // bên này xóa, bên kia sửa → giữ bản sửa
    if (r === undefined) return l;
    if (isObj(l) && isObj(r)) return mergeObject(b, l, r, ctx);
    if (Array.isArray(l) && Array.isArray(r)) return mergeArray(b, l, r, ctx);
    return ctx.prefer === 'r' ? r : l;
  }

  function mergeObject(b, l, r, ctx, special = {}) {
    const out = {};
    for (const k of keysOf(l, r)) {
      const v = (special[k] || mergeValue)(b?.[k], l[k], r[k], ctx);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }

  const hasIds = list => list.every(x => isObj(x) && x.id !== undefined);

  function mergeArray(b, l, r, ctx) {
    const base = Array.isArray(b) ? b : [];
    return hasIds(l) && hasIds(r) && hasIds(base) ? mergeById(base, l, r, ctx) : mergeBag(base, l, r, ctx);
  }

  // Danh sách không có mã. Nhãn: mỗi nhãn chỉ một lần; lượt ôn (counted): cộng số lượt giống nhau của hai máy
  function mergeBag(b, l, r, ctx, counted = false) {
    const count = list => {
      const m = new Map();
      (list || []).forEach(x => { const k = JSON.stringify(x); m.set(k, (m.get(k) || 0) + 1); });
      return m;
    };
    const cb = count(b), cl = count(l), cr = count(r);
    const want = new Map();
    for (const k of new Set([...cl.keys(), ...cr.keys()])) {
      const nl = cl.get(k) || 0, nr = cr.get(k) || 0;
      const nb = cb.get(k) || 0;
      want.set(k, !ctx.hasBase ? Math.max(nl, nr)
        : counted ? Math.max(0, nl + nr - nb)
        : (nl && nr) || !nb ? Math.max(nl, nr) : 0);
    }
    const out = [];
    for (const x of [...l, ...r]) {
      const k = JSON.stringify(x), n = want.get(k);
      if (n > 0) { out.push(x); want.set(k, n - 1); }
    }
    return out;
  }

  // itemMerge: cách gộp khi cùng một mục bị sửa ở cả hai bên; core: phần nội dung dùng để xét "đã sửa" khi bên kia xóa
  function mergeById(b, l, r, ctx, itemMerge = mergeValue, core = x => x) {
    const base = new Map((b || []).map(x => [x.id, x]));
    const remote = new Map((r || []).map(x => [x.id, x]));
    const localIds = new Set((l || []).map(x => x.id));
    const keepLonely = x => {
      if (!ctx.hasBase || !base.has(x.id)) return true; // mục mới
      return !eq(core(x), core(base.get(x.id)));          // bên kia xóa: chỉ giữ nếu bên này vừa sửa
    };
    const out = [];
    for (const x of l || []) {
      if (remote.has(x.id)) out.push(itemMerge(base.get(x.id), x, remote.get(x.id), ctx));
      else if (keepLonely(x)) out.push(x);
    }
    // Mục chỉ có bên kia: chèn ngay sau mục đứng trước nó bên đó → giữ đúng thứ tự
    const pos = new Map(out.map((x, i) => [x.id, i]));
    const inserts = new Map();
    let anchor = -1;
    for (const x of r || []) {
      if (pos.has(x.id)) { anchor = pos.get(x.id); continue; }
      if (localIds.has(x.id) || !keepLonely(x)) continue;
      if (!inserts.has(anchor)) inserts.set(anchor, []);
      inserts.get(anchor).push(x);
    }
    if (!inserts.size) return out;
    const res = [...(inserts.get(-1) || [])];
    out.forEach((x, i) => { res.push(x, ...(inserts.get(i) || [])); });
    return res;
  }

  // Bộ đếm (lượt ôn, giây học): cộng phần tăng thêm của cả hai máy
  function mergeCounter(b, l, r, ctx) {
    const one = oneChanged(b, l, r, ctx);
    if (one) return one.v;
    const nl = Number(l) || 0, nr = Number(r) || 0;
    return ctx.hasBase ? Math.max(0, nl + nr - (Number(b) || 0)) : Math.max(nl, nr);
  }
  const mapOf = fn => (b, l, r, ctx) => {
    const one = oneChanged(b, l, r, ctx);
    if (one) return one.v;
    const out = {};
    for (const k of keysOf(l, r)) {
      const v = fn(b?.[k], l?.[k], r?.[k], ctx);
      if (v !== undefined) out[k] = v;
    }
    return out;
  };
  const mergeCounterMap = mapOf(mergeCounter);

  // Lịch ôn là một khối (không trộn khoảng cách của máy này với ngày hẹn của máy kia): lấy bên ôn sau cùng
  function mergeSchedule(b, l, r, fields, ctx) {
    const pick = o => { const x = {}; fields.forEach(k => { if (o?.[k] !== undefined) x[k] = o[k]; }); return x; };
    const pb = pick(b), pl = pick(l), pr = pick(r);
    const one = oneChanged(pb, pl, pr, ctx);
    if (one) return one.v;
    const dl = String(pl.lastReviewedOn || ''), dr = String(pr.lastReviewedOn || '');
    const tl = pl.totalReviews || 0, tr = pr.totalReviews || 0;
    const side = dl !== dr ? (dl > dr ? pl : pr) : tl !== tr ? (tl > tr ? pl : pr) : ctx.prefer === 'r' ? pr : pl;
    const out = { ...side };
    ['totalReviews', 'againCount'].forEach(k => {
      if (pl[k] !== undefined || pr[k] !== undefined) out[k] = mergeCounter(pb[k], pl[k], pr[k], ctx);
    });
    return out;
  }

  function mergeCard(b, l, r, ctx) {
    const one = oneChanged(b, l, r, ctx);
    if (one) return one.v;
    return { ...mergeObject(b && omit(b, CARD_SR), omit(l, CARD_SR), omit(r, CARD_SR), ctx), ...mergeSchedule(b, l, r, CARD_SR, ctx) };
  }

  // Nét viết/hộp chữ gộp theo từng nét; cùng một nét bị đổi ở cả hai bên thì lấy bên mới hơn
  const atomic = (b, l, r, ctx) => {
    const one = oneSided(b, l, r, ctx);
    return one ? one.v : ctx.prefer === 'r' ? r : l;
  };
  const mergeStrokes = (b, l, r, ctx) => {
    const one = oneSided(b, l, r, ctx);
    if (one) return one.v;
    const [B, L, R] = [b, l, r].map(x => (Array.isArray(x) ? x : []));
    return hasIds(B) && hasIds(L) && hasIds(R) ? mergeById(B, L, R, ctx, atomic) : mergeBag(B, L, R, ctx);
  };
  function mergeInk(b, l, r, ctx) {
    const one = oneSided(b, l, r, ctx);
    if (one) return one.v;
    if (!isObj(l) || !isObj(r)) return isObj(l) ? l : r;
    return mergeObject(b, l, r, ctx, {
      strokes: mergeStrokes,
      texts: mergeStrokes,
      minHeight: (x, y, z) => Math.max(Number(y) || 0, Number(z) || 0),
    });
  }

  const plain = html => String(html || '').replace(/<(?!img\b)[^>]*>/gi, '').replace(/&nbsp;|\s/g, '');

  function saveCopy(loser, ctx) {
    const inkCount = (loser.ink?.strokes?.length || 0) + (loser.ink?.texts?.length || 0);
    if (!plain(loser.content) && !inkCount) return; // bản trống thì không cần giữ
    const when = new Date(timeOf(loser.updatedAt) || Date.now());
    const two = n => String(n).padStart(2, '0');
    ctx.copies.push({
      ...loser,
      id: 'cp' + hash(`${loser.id}|${loser.content || ''}|${JSON.stringify(loser.ink || null)}`),
      title: `${loser.title || 'Ghi chú'} (bản trùng ${two(when.getDate())}/${two(when.getMonth() + 1)} ${two(when.getHours())}:${two(when.getMinutes())})`,
      noReview: true,
    });
  }

  function mergeNote(b, l, r, ctx) {
    const one = oneSided(b, l, r, ctx);
    if (one) return one.v;
    const tl = timeOf(l.updatedAt), tr = timeOf(r.updatedAt);
    // Cùng giờ: so nội dung để hai máy luôn chọn giống nhau
    const prefer = tl !== tr ? (tl > tr ? 'l' : 'r') : String(l.content || '') >= String(r.content || '') ? 'l' : 'r';
    const my = { ...ctx, prefer };
    const [win, lose] = prefer === 'l' ? [l, r] : [r, l];

    if (!ctx.hasBase) {
      // Không biết bản gốc → không thể biết nét nào bị tẩy, nét nào mới: lấy trọn bản mới hơn, giữ bản kia thành bản trùng
      const differ = plain(l.content) !== plain(r.content) || !eq(l.ink, r.ink);
      if (differ && timeOf(lose.updatedAt) > ctx.since - CLOCK_MARGIN) saveCopy(lose, ctx);
      return { ...win, ...mergeSchedule(undefined, l, r, NOTE_SR, my) };
    }

    const special = {
      ink: mergeInk,
      updatedAt: () => win.updatedAt,
      content: (cb, cl, cr) => {
        const c = oneSided(cb, cl, cr, my);
        if (c) return c.v;
        // Chỉ mở xem thì app có thể dọn lại HTML nhưng không đổi updatedAt → không tính là người dùng sửa
        const el = l.updatedAt !== b?.updatedAt, er = r.updatedAt !== b?.updatedAt;
        if (el !== er) return el ? cl : cr;
        if (plain(cl) !== plain(cr)) saveCopy(lose, ctx);
        return prefer === 'l' ? cl : cr;
      },
    };
    const strip = o => o && omit(o, NOTE_SR);
    return { ...mergeObject(strip(b), strip(l), strip(r), my, special), ...mergeSchedule(b, l, r, NOTE_SR, my) };
  }

  const mergeTask = (b, l, r, ctx) => {
    const one = oneSided(b, l, r, ctx);
    return one ? one.v : mergeObject(b, l, r, ctx, { spent: mergeCounter });
  };
  const sameOrder = (a, b) => a.length === b.length && a.every((x, i) => x.id === b[i].id);
  const byId = (itemMerge, core) => (b, l, r, ctx) => {
    [b, l, r] = [b || [], l || [], r || []];
    // Chỉ xét cả danh sách một lượt khi có bên sắp xếp lại; còn lại so từng mục là đủ (đỡ so hai lần dữ liệu nét viết)
    if (!(sameOrder(b, l) && sameOrder(l, r))) {
      const one = oneSided(b, l, r, ctx);
      if (one) return one.v;
    }
    return mergeById(b, l, r, ctx, itemMerge, core);
  };

  function mergeFocus(b, l, r, ctx) {
    const one = oneChanged(b, l, r, ctx);
    if (one) return one.v;
    if (!isObj(l) || !isObj(r)) return isObj(l) ? l : r;
    return mergeObject(b, l, r, ctx, {
      days: mergeCounterMap,
      subj: mapOf(mergeCounterMap),
      tasks: byId(mergeTask),
      log: (x, y, z, c) => byId()(x, y, z, c)?.slice().sort((p, q) => (timeOf(q.start) || q.start || 0) - (timeOf(p.start) || p.start || 0)),
    });
  }

  const TOP = {
    cards: byId(mergeCard, c => omit(c, CARD_SR)),
    notes: byId(mergeNote, n => omit(n, NOTE_SR)),
    folders: byId(),
    decks: byId(),
    reviews: (b, l, r, ctx) => { const one = oneChanged(b, l, r, ctx); return one ? one.v : mergeBag(b, l || [], r || [], ctx, true); },
    reviewArchive: mergeCounterMap,
    activity: mergeCounterMap,
    focus: mergeFocus,
    lastStudyDate: (b, l, r) => (String(l || '') >= String(r || '') ? l : r),
  };

  // Một máy xóa bộ thẻ/thư mục trong lúc máy kia thêm đồ vào đó → đưa vỏ chứa trở lại, nếu không các mục bên trong bị lạc
  function restoreContainers(out, l, r) {
    const bring = (key, usedIds) => {
      const have = new Set((out[key] || []).map(x => x.id));
      for (const id of usedIds) {
        if (!id || have.has(id)) continue;
        const found = (l[key] || []).find(x => x.id === id) || (r[key] || []).find(x => x.id === id);
        if (!found) continue;
        have.add(id);
        out[key] = [...out[key], found];
      }
    };
    bring('decks', (out.cards || []).map(c => c.deckId));
    const folderIds = () => [...(out.decks || []), ...(out.notes || [])].map(x => x.folderId).concat((out.folders || []).map(f => f.parentId));
    let before;
    do { before = out.folders?.length; bring('folders', folderIds()); } while (out.folders?.length !== before);
  }

  /**
   * base: bản gốc chung (null nếu không biết), since: thời điểm đồng bộ gần nhất đã biết (chỉ dùng khi không có base).
   * Không sửa các bản đưa vào; mục nào không đổi thì trả về đúng đối tượng của bản local.
   */
  function merge(base, local, remote, { since = 0 } = {}) {
    const ctx = {
      hasBase: !!base, since, copies: [],
      prefer: (Number(remote._lastSaved) || 0) > (Number(local._lastSaved) || 0) ? 'r' : 'l',
    };
    const out = {};
    for (const k of keysOf(local, remote)) {
      if (VOLATILE.has(k)) continue;
      const v = (TOP[k] || mergeValue)(base?.[k], local[k], remote[k], ctx);
      if (v !== undefined) out[k] = v;
    }
    out.streak = Math.max(Number(local.streak) || 0, Number(remote.streak) || 0); // app tự tính lại từ activity
    const known = new Set([...(out.notes || []), ...(base?.notes || [])].map(n => n.id));
    const copies = ctx.copies.filter(n => !known.has(n.id));
    if (copies.length) out.notes = [...out.notes, ...copies];
    restoreContainers(out, local, remote);
    return { db: out, copies };
  }

  // Hai bộ dữ liệu có cùng nội dung không (bỏ qua giờ lưu)
  function same(a, b) {
    for (const k of keysOf(a, b)) if (!VOLATILE.has(k) && !eq(a[k], b[k])) return false;
    return true;
  }

  const api = { merge, same, eq };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.memoSyncMerge = api;
})();
