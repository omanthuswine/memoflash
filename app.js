/* ================================================================
   MemoFlash v2 – Enhanced Flashcard App
   Features: Folder system, SM-2, Type Answer, Quiz, Audio,
             Interleaved study, Weak card analytics
   Storage: localStorage only (no backend)
   ================================================================ */

// ================================================================
// DATA LAYER
// ================================================================
const DB_KEY = 'memoflash_v2';

// ── Multi-Tab Session & Realtime Sync ──────────────────────────────
const TAB_ID = (() => {
  let id = sessionStorage.getItem('memoflash_tab_id');
  if (!id) {
    id = 'tab_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now();
    sessionStorage.setItem('memoflash_tab_id', id);
  }
  return id;
})();

const syncChannel = ('BroadcastChannel' in window) ? new BroadcastChannel('memoflash_sync_channel') : null;

function hasAnyData(d) {
  return !!d && ((d.cards?.length || 0) + (d.notes?.length || 0) + (d.decks?.length || 0)
    + (d.money?.items?.length || 0) + Object.keys(d.focus?.days || {}).length // cả chi tiêu, giờ học,
    + (d.focus?.tasks?.length || 0) + (d.focus?.goals?.length || 0) + (d.focus?.rules?.length || 0) // kế hoạch, nguyên tắc
    + (d.timetable?.items?.length || 0)) > 0; // thời khóa biểu
}

// Thay toàn bộ nội dung db (Object.assign đơn thuần sẽ giữ lại các key cũ không có trong bản mới)
function replaceDB(next) {
  Object.keys(db).forEach(k => delete db[k]);
  Object.assign(db, next);
}

// Nhận dữ liệu mới hơn từ tab khác
let lastSyncToastAt = 0;
function applyIncomingDB(incoming) {
  // Tab kia vừa đồng bộ xong với Drive, nội dung y như tab này → chỉ ghi nhớ mốc đồng bộ
  if (incoming?._sync && incoming._lastSaved === db._lastSaved) db._sync = incoming._sync;
  if (!incoming || (incoming._lastSaved || 0) <= (db._lastSaved || 0)) return false;
  replaceDB(incoming);
  refreshCurrentView();
  // Tab kia đang gõ ghi chú sẽ lưu mỗi ~1 giây → không hiện thông báo dồn dập
  if (Date.now() - lastSyncToastAt > 30000) {
    lastSyncToastAt = Date.now();
    showToast('🔄 Đã đồng bộ dữ liệu mới từ tab khác', 'info');
  }
  return true;
}

// Ghi nguyên trạng db xuống mọi nơi lưu mà KHÔNG tính là một lần sửa mới (_lastSaved giữ nguyên)
async function persistDB() {
  let json = '';
  try { json = JSON.stringify(db); } catch { return false; }
  const ts = db._lastSaved, sync = db._sync;
  let localOk = false;
  if (json.length <= LOCAL_STORAGE_MAX_CHARS) {
    try { localStorage.setItem(DB_KEY, json); localOk = true; } catch {}
  }
  if (!localOk) { try { localStorage.removeItem(DB_KEY); } catch {} }
  const blob = new Blob([json], { type: 'application/json' });
  saveToServer(blob);
  const idbOk = await saveToIDB(blob);
  if (!localOk && idbOk && syncChannel) {
    try { syncChannel.postMessage({ type: 'DB_UPDATED', tabId: TAB_ID, ts, sync }); } catch {}
  }
  return localOk || idbOk;
}

// Trước khi gộp: đưa hết những gì đang gõ/đang viết dở vào db, và chuẩn hóa db giống như khi vừa mở app
function flushEditsForSync() {
  if (currentView === 'notes' && activeNoteId && noteEditedSinceRender) { clearTimeout(noteAutoSaveTimer); saveActiveNote(); }
  else window.notesInkApi?.flushInkSave?.();
  migrateDB(db);
}

// Nhận kết quả đồng bộ Google Drive (đã gộp với dữ liệu trên máy này, xem sync-merge.js)
function applyCloudDB(next, sync, savedTs) {
  const openBefore = activeNoteId ? db.notes.find(n => n.id === activeNoteId) : null;
  next._sync = sync;
  next._lastSaved = Math.max(Number(savedTs) || 0, (Number(db._lastSaved) || 0) + 1);
  replaceDB(migrateDB(next));

  const openAfter = activeNoteId ? db.notes.find(n => n.id === activeNoteId) : null;
  let editorChanged = !openAfter, inkChanged = false;
  if (openBefore && openAfter && openBefore !== openAfter) {
    const { eq } = window.memoSyncMerge;
    inkChanged = !eq(openBefore.ink, openAfter.ink);
    if (!inkChanged) openAfter.ink = openBefore.ink; // hộp chữ trên trang đang giữ đúng đối tượng này
    editorChanged = ['title', 'content', 'folderId', 'paperTheme', 'paperPattern', 'pageWidth', 'fontFamily', 'fontSize']
      .some(k => !eq(openBefore[k], openAfter[k]));
  }

  const saved = persistDB();
  updateGreeting();
  updateStreak();
  refreshCurrentView(editorChanged);
  // Nét viết của ghi chú đang mở vừa đổi (hoặc chữ đổi làm trang cao thấp khác đi) → vẽ lại
  if (openAfter && (inkChanged || editorChanged)) window.notesInkApi?.onInkReplaced?.(openAfter.id, inkChanged);
  document.dispatchEvent(new CustomEvent('memoflash:focus-changed'));
  return saved;
}

// openNoteChanged: ghi chú đang mở có đổi không (không truyền = chưa biết → chỉ nạp lại khi không gõ dở)
function refreshCurrentView(openNoteChanged) {
  try {
    if (currentView === 'home' && typeof renderHome === 'function') {
      renderHome();
    } else if (currentView === 'decks' && typeof renderDecks === 'function') {
      renderDecks();
    } else if (currentView === 'settings' && typeof renderSettings === 'function') {
      renderSettings();
    } else if (currentView === 'focus' && typeof renderFocusView === 'function') {
      renderFocusView();
    } else if (currentView === 'money' && typeof renderMoneyView === 'function') {
      renderMoneyView();
    } else if (currentView === 'timetable') {
      window.renderTimetable?.();
    } else if (currentView === 'notes' && typeof renderNotesView === 'function') {
      const noteContentEl = document.getElementById('noteContent');
      const titleInputEl = document.getElementById('noteTitleInput');
      const isTyping = (noteContentEl && document.activeElement === noteContentEl) ||
                       (titleInputEl && document.activeElement === titleInputEl);

      renderNotesList();
      populateNoteFolderOptions();

      if (activeNoteId) {
        const updatedNote = db.notes.find(n => n.id === activeNoteId);
        if (!updatedNote) {
          // Ghi chú đang mở đã bị xóa ở tab khác
          renderNoteEditor();
        } else if (openNoteChanged === false) {
          // Không đụng vào trang đang xem / con trỏ đang gõ
        } else if (!isTyping || openNoteChanged) {
          if (titleInputEl) titleInputEl.value = updatedNote.title || '';
          if (noteContentEl) showNoteContent(noteContentEl, updatedNote.content);
          noteEditedSinceRender = false;
          applyNoteStyling(updatedNote);
          updateNoteStats();
          setupNoteImages();
        } else {
          const statusEl = document.getElementById('noteSaveStatus');
          if (statusEl) statusEl.textContent = '🔄 Đã có dữ liệu mới từ tab khác';
        }
      }
    }
    updateStudyBadge();
  } catch (err) {
    console.warn('Sync refresh error:', err);
  }
}

// Lắng nghe sự kiện storage & BroadcastChannel từ các tab khác
window.addEventListener('storage', e => {
  if (e.key !== DB_KEY || !e.newValue) return;
  try {
    applyIncomingDB(migrateDB(JSON.parse(e.newValue)));
  } catch (err) {}
});

// BroadcastChannel chỉ dùng khi localStorage đầy (khi đó tab khác không nhận được sự kiện 'storage').
// Dữ liệu được đọc từ IndexedDB – trước đây đọc từ localStorage (đã trống) nên tab kia bị xóa trắng dữ liệu.
if (syncChannel) {
  syncChannel.onmessage = async e => {
    const msg = e.data;
    if (!msg || msg.type !== 'DB_UPDATED' || msg.tabId === TAB_ID) return;
    if (msg.sync && msg.ts === db._lastSaved) db._sync = msg.sync;
    if ((msg.ts || 0) <= (db._lastSaved || 0)) return;
    try {
      const latest = await loadFromIDB();
      if (latest) applyIncomingDB(migrateDB(latest));
    } catch (err) {}
  };
}

function migrateDB(d) {
  if (!d) return freshDB();
  if (!d.folders) d.folders = [];
  if (!d.decks) d.decks = [];
  if (!d.cards) d.cards = [];
  if (!d.reviews) d.reviews = [];
  if (!d.activity) d.activity = {};
  if (!d.streak) d.streak = 0;
  if (!d.notes) d.notes = [];
  // Bổ sung các cài đặt còn thiếu (file cũ / file nhập từ phiên bản trước)
  d.settings = { ...defaultSettings(), ...(d.settings || {}) };
  repairFolderTree(d.folders);
  compactReviewHistory(d);
  // Migrate cards
  d.cards.forEach(c => {
    if (!c.state) c.state = 'new';
    if (!c.repetitions) c.repetitions = 0;
    if (!c.interval) c.interval = 1;
    if (!c.easeFactor) c.easeFactor = 2.5;
    if (!c.totalReviews) c.totalReviews = 0;
    if (!c.againCount) c.againCount = 0;
    if (c.hasAudio === undefined) c.hasAudio = true;
  });
  // Migrate notes SR fields & ink/tags fields
  d.notes.forEach(n => {
    if (n.state === undefined) n.state = 'new';
    if (!n.repetitions) n.repetitions = 0;
    if (!n.interval) n.interval = 1;
    if (!n.easeFactor) n.easeFactor = 2.5;
    if (n.dueDate === undefined) n.dueDate = null;
    if (!n.totalReviews) n.totalReviews = 0;
    if (!Array.isArray(n.tags)) n.tags = [];
    if (!Array.isArray(n.inkPages)) n.inkPages = [];
    if (!n.ink || typeof n.ink !== 'object') n.ink = { strokes: [], texts: [], minHeight: 0 };
    if (!Array.isArray(n.ink.strokes)) n.ink.strokes = [];
    if (!Array.isArray(n.ink.texts)) n.ink.texts = [];
  });
  return d;
}

// Lịch sử từng lượt ôn chỉ dùng để tính "Lượt ôn tập" và "Tỉ lệ nhớ" → gộp các lượt cũ hơn 180 ngày
// thành số tổng, để dữ liệu không phình mãi (~2MB/năm) và làm đầy localStorage
const REVIEW_HISTORY_DAYS = 180;
function compactReviewHistory(d) {
  if (!d.reviewArchive) d.reviewArchive = { total: 0, good: 0 };
  const cutoff = addDays(todayStr(), -REVIEW_HISTORY_DAYS);
  if (!d.reviews.some(r => !(r.date >= cutoff))) return;
  const keep = [];
  d.reviews.forEach(r => {
    if (r.date >= cutoff) { keep.push(r); return; }
    d.reviewArchive.total++;
    if (r.rating >= 3) d.reviewArchive.good++;
  });
  d.reviews = keep;
}

// Sửa cây thư mục hỏng: thư mục cha không tồn tại, hoặc vòng lặp A→B→A (gây treo trình duyệt)
function repairFolderTree(folders) {
  const byId = new Map(folders.map(f => [f.id, f]));
  folders.forEach(f => {
    if (f.parentId && (!byId.has(f.parentId) || f.parentId === f.id)) f.parentId = null;
  });
  folders.forEach(f => {
    const seen = new Set([f.id]);
    let cur = byId.get(f.parentId);
    while (cur) {
      if (seen.has(cur.id)) { f.parentId = null; break; }
      seen.add(cur.id);
      cur = byId.get(cur.parentId);
    }
  });
}

function loadDB() {
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) {
      return migrateDB(JSON.parse(raw));
    }
  } catch (e) {}
  return freshDB();
}

// Trả về dữ liệu "tươi" nhất từ tất cả nguồn (IDB > localStorage)
// Dùng timestamp _lastSaved để so sánh ai mới hơn
async function loadBestDB() {
  const localData = loadDB();
  let idbData = null;
  try {
    idbData = await loadFromIDB();
  } catch {}

  if (!idbData) return localData;
  migrateDB(idbData);

  // Một bên trống hoàn toàn còn bên kia có dữ liệu → lấy bên có dữ liệu
  if (!hasAnyData(localData) && hasAnyData(idbData)) return idbData;
  if (!hasAnyData(idbData)) return localData;

  // Còn lại: bản nào lưu sau cùng thì dùng bản đó.
  // (Trước đây "bản nào có ghi chú dài hơn thì thắng" → ghi chú/ảnh đã xóa có thể sống lại
  //  và các thay đổi khác mới hơn bị mất.)
  return (idbData._lastSaved || 0) > (localData._lastSaved || 0) ? idbData : localData;
}

function defaultSettings() {
  return {
    notifEnabled: false, notifTime: '08:00',
    newCardsPerDay: 20, reviewsPerDay: 100,
    shuffle: true, autoPlay: false,
    noteZoom: 100,
  };
}

function freshDB() {
  return {
    folders: [], decks: [], cards: [],
    reviews: [], activity: {},
    streak: 0, lastStudyDate: null,
    settings: defaultSettings(),
    notes: [],
  };
}

// ── INDEXEDDB PERSISTENCE (Hỗ trợ hàng Gigabyte dung lượng) ────────
const IDB_NAME = 'MemoFlashDB';
const IDB_STORE = 'appData';
const IDB_IMAGE_STORE = 'images'; // ảnh ghi chú lưu riêng (phiên bản 2)
const IDB_VERSION = 2;

// Dùng lại 1 kết nối (trước đây mỗi lần lưu lại mở thêm 1 kết nối mới và không bao giờ đóng)
let idbPromise = null;

function openIDB() {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise(resolve => {
    if (!window.indexedDB) { resolve(null); return; }
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = e => {
        const idb = e.target.result;
        if (!idb.objectStoreNames.contains(IDB_STORE)) {
          idb.createObjectStore(IDB_STORE);
        }
        if (!idb.objectStoreNames.contains(IDB_IMAGE_STORE)) {
          idb.createObjectStore(IDB_IMAGE_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const idb = req.result;
        idb.onclose = () => { idbPromise = null; };
        idb.onversionchange = () => { idb.close(); idbPromise = null; };
        resolve(idb);
      };
      req.onerror = () => { idbPromise = null; resolve(null); };
    } catch {
      resolve(null);
    }
  });
  return idbPromise;
}

async function saveToIDB(data, key = DB_KEY) {
  try {
    const idb = await openIDB();
    if (!idb) return false;
    return await new Promise(resolve => {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(data, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
  } catch {
    idbPromise = null;
    return false;
  }
}

async function loadIDBRecord(key) {
  try {
    const idb = await openIDB();
    if (!idb) return null;
    return await new Promise(resolve => {
      const req = idb.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
  } catch { return null; }
}

async function loadFromIDB() {
  try {
    const idb = await openIDB();
    if (!idb) return null;
    return await new Promise(resolve => {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(DB_KEY);
      req.onsuccess = () => {
        const r = req.result;
        // Hiện lưu dạng Blob (file JSON); bản trước lưu dạng chuỗi JSON; bản cũ nữa lưu dạng object
        if (r instanceof Blob) {
          r.text().then(t => resolve(JSON.parse(t))).catch(() => resolve(null));
        } else if (typeof r === 'string') {
          try { resolve(JSON.parse(r)); } catch { resolve(null); }
        } else {
          resolve(r || null);
        }
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    idbPromise = null;
    return null;
  }
}

// ── ẢNH GHI CHÚ LƯU RIÊNG ──────────────────────────────────────────
// Ghi chú chỉ lưu "mã ảnh": <img data-img-id="…">. Nội dung ảnh nằm riêng ở:
//   • ổ cứng: Documents\MemoFlash\images\<mã>.<đuôi> (qua server)   • IndexedDB (kho 'images')
//   • bộ nhớ (noteImageCache), nạp sẵn lúc mở app → ảnh hiện cùng lúc với chữ, trang không bị nhảy
// Nhờ vậy mỗi lần tự lưu chỉ ghi phần chữ thay vì cả mấy MB ảnh. Mã ảnh = mã băm nội dung → ảnh trùng
// chỉ lưu 1 lần, ảnh không bao giờ bị ghi đè; chất lượng ảnh giữ nguyên từng byte.
// An toàn: ảnh chỉ được gỡ khỏi ghi chú SAU KHI đã ghi chắc vào cả ổ cứng lẫn IndexedDB
// (noteImageCache chỉ chứa những ảnh đó). Server không chạy → ảnh vẫn nằm trong ghi chú như trước.
const noteImageCache = new Map(); // mã ảnh → data URL
const IMG_ID_RE = /^[a-f0-9]{32}$/;
const STORABLE_IMAGE_RE = /^data:image\/(png|jpeg|gif|webp|bmp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const IMAGE_KEEP_MS = 7 * 24 * 3600 * 1000; // ảnh không còn ghi chú nào dùng: giữ thêm 7 ngày rồi mới dọn

// Một giao dịch trên kho ảnh IndexedDB; trả về kết quả của request (get/getAll), true (ghi xong) hoặc null (lỗi)
function idbImages(mode, run) {
  return openIDB().then(idb => new Promise(resolve => {
    if (!idb || !idb.objectStoreNames.contains(IDB_IMAGE_STORE)) { resolve(null); return; }
    const tx = idb.transaction(IDB_IMAGE_STORE, mode);
    const req = run(tx.objectStore(IDB_IMAGE_STORE));
    tx.oncomplete = () => resolve(req ? req.result : true);
    tx.onerror = tx.onabort = () => resolve(null);
  })).catch(() => null);
}
const idbGetAllImages = () => idbImages('readonly', s => s.getAll());
const idbGetImage = id => idbImages('readonly', s => s.get(id));
const idbPutImages = items => idbImages('readwrite', s => { items.forEach(it => s.put({ id: it.id, dataUrl: it.dataUrl, savedAt: Date.now() })); });
const idbDeleteImages = ids => idbImages('readwrite', s => { ids.forEach(id => s.delete(id)); });

async function preloadNoteImages() {
  (await idbGetAllImages() || []).forEach(it => noteImageCache.set(it.id, it.dataUrl));
}

async function imageIdOf(dataUrl) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(dataUrl));
  return [...new Uint8Array(hash, 0, 16)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const blobToDataUrl = blob => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = reject;
  r.readAsDataURL(blob);
});

// Lưu riêng các ảnh: ổ cứng trước (bền nhất), rồi IndexedDB (hoặc Google Drive khi dùng bản Web/Tablet). Trả về Map data URL → mã ảnh.
async function storeNoteImages(dataUrls) {
  const done = new Map();
  const driveReady = Boolean(window.gdriveSync?.isConnected?.());
  if ((!serverOnline && !driveReady) || !window.crypto?.subtle) return done;
  const toSend = [];
  for (const dataUrl of new Set(dataUrls)) {
    if (!STORABLE_IMAGE_RE.test(dataUrl)) continue; // định dạng lạ → để nguyên trong ghi chú
    const id = await imageIdOf(dataUrl);
    if (noteImageCache.get(id) === dataUrl) {
      done.set(dataUrl, id);
      if (driveReady) window.gdriveSync.uploadImage(id, dataUrl).catch(() => {});
    } else {
      toSend.push({ id, dataUrl });
    }
  }
  if (!toSend.length) return done;
  try {
    let ok = [];
    if (serverOnline) {
      const res = await fetch(`${SERVER_URL}/api/images`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ images: toSend }), signal: AbortSignal.timeout(120000),
      });
      if (!res.ok) return done;
      const saved = new Set((await res.json()).saved || []);
      ok = toSend.filter(it => saved.has(it.id));
    } else if (driveReady) {
      for (const it of toSend) {
        if (await window.gdriveSync.uploadImage(it.id, it.dataUrl)) ok.push(it);
      }
    }
    if (!ok.length || !(await idbPutImages(ok))) return done;
    ok.forEach(it => {
      noteImageCache.set(it.id, it.dataUrl);
      done.set(it.dataUrl, it.id);
      if (serverOnline && driveReady) window.gdriveSync.uploadImage(it.id, it.dataUrl).catch(() => {});
    });
  } catch (e) {
    console.warn('Chưa lưu riêng được ảnh (ảnh vẫn nằm trong ghi chú):', e);
  }
  return done;
}

// Khi lưu: bỏ phần dữ liệu ảnh của những ảnh đã lưu riêng, chỉ giữ mã ảnh
function dehydrateNoteImages(html) {
  if (!html || !html.includes('data-img-id')) return html;
  return html.replace(/<img\b[^>]*>/g, tag => {
    const id = (tag.match(/\sdata-img-id="([a-f0-9]{32})"/) || [])[1];
    return id && noteImageCache.has(id) ? tag.replace(/\ssrc="data:[^"]*"/, '') : tag;
  });
}

// Khi xuất file: gắn lại dữ liệu ảnh vào ghi chú → file xuất tự chứa đủ ảnh, mở ở đâu cũng xem được
function inlineNoteImages(html) {
  if (!html || !html.includes('data-img-id')) return html;
  return html.replace(/<img\b[^>]*>/g, tag => {
    const id = (tag.match(/\sdata-img-id="([a-f0-9]{32})"/) || [])[1];
    const url = id && !/\ssrc="/.test(tag) && noteImageCache.get(id);
    return url ? tag.replace(/^<img\b/, `<img src="${url}"`) : tag;
  });
}

// Khi hiển thị: điền ảnh từ bộ nhớ (ngay lập tức); ảnh chưa có thì tìm trong IndexedDB rồi ổ cứng
function hydrateNoteImages(root) {
  if (!root) return;
  const missing = [];
  root.querySelectorAll('img[data-img-id]').forEach(img => {
    if (img.getAttribute('src')) return;
    const url = noteImageCache.get(img.getAttribute('data-img-id'));
    if (url) img.setAttribute('src', url);
    else missing.push(img.getAttribute('data-img-id'));
  });
  if (missing.length) loadMissingNoteImages(missing);
}

const loadingImageIds = new Set();
async function loadMissingNoteImages(ids) {
  const want = [...new Set(ids)].filter(id => IMG_ID_RE.test(id) && !noteImageCache.has(id) && !loadingImageIds.has(id));
  if (!want.length) return;
  want.forEach(id => loadingImageIds.add(id));
  try {
    for (const id of want) {
      const rec = await idbGetImage(id);
      if (rec?.dataUrl) { noteImageCache.set(id, rec.dataUrl); continue; }
      if (serverOnline) {
        try {
          const res = await fetch(`${SERVER_URL}/api/images/${id}`);
          if (res.ok) {
            const dataUrl = await blobToDataUrl(await res.blob());
            await idbPutImages([{ id, dataUrl }]);
            noteImageCache.set(id, dataUrl);
            continue;
          }
        } catch {}
      }
      if (window.gdriveSync?.isConnected?.()) {
        try {
          const dataUrl = await window.gdriveSync.downloadImage(id);
          if (dataUrl) {
            await idbPutImages([{ id, dataUrl }]);
            noteImageCache.set(id, dataUrl);
            if (serverOnline) {
              fetch(`${SERVER_URL}/api/images`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ images: [{ id, dataUrl }] }),
              }).catch(() => {});
            }
          }
        } catch {}
      }
    }
  } finally {
    want.forEach(id => loadingImageIds.delete(id));
  }
  document.getElementById('noteContent')?.querySelectorAll('img[data-img-id]:not([src])').forEach(img => {
    const url = noteImageCache.get(img.getAttribute('data-img-id'));
    if (url) img.setAttribute('src', url);
  });
}

// Ảnh vừa dán vào ghi chú đang mở: lưu riêng rồi gắn mã → lần lưu sau chỉ còn mã ảnh
let storingLiveImages = false;
async function storeLiveNoteImages() {
  const content = document.getElementById('noteContent');
  if (storingLiveImages || (!serverOnline && !window.gdriveSync?.isConnected?.()) || !content) return;
  const imgs = [...content.querySelectorAll('img[src^="data:image/"]')].filter(img => !noteImageCache.has(img.getAttribute('data-img-id')));
  if (!imgs.length) return;
  storingLiveImages = true;
  try {
    const stored = await storeNoteImages(imgs.map(img => img.getAttribute('src')));
    let tagged = 0;
    imgs.forEach(img => {
      const id = img.isConnected && stored.get(img.getAttribute('src'));
      if (id) { img.setAttribute('data-img-id', id); tagged++; }
    });
    if (tagged && activeNoteId) saveActiveNote();
  } finally {
    storingLiveImages = false;
  }
}

// Chuyển ảnh đang nằm trong các ghi chú ra lưu riêng (dữ liệu cũ, ảnh dán lúc server tắt, file nhập vào...)
let movingNoteImages = false;
async function moveNoteImagesToFiles() {
  if (movingNoteImages || !serverOnline || !window.crypto?.subtle) return;
  const SRC_RE = /<img\b[^>]*?\ssrc="(data:image\/[^"]+)"/g;
  const urls = new Set();
  db.notes.forEach(n => { for (const m of (n.content || '').matchAll(SRC_RE)) urls.add(m[1]); });
  if (!urls.size) return;
  movingNoteImages = true;
  try {
    // Giữ riêng 1 bản sao lưu đầy đủ (ảnh còn nằm trong ghi chú) trước khi chuyển
    const backup = await fetch(`${SERVER_URL}/api/backup?reason=truoc_khi_tach_anh`, { method: 'POST' }).catch(() => null);
    if (!backup?.ok) return;
    const stored = await storeNoteImages([...urls]);
    if (!stored.size) return;
    let changed = 0;
    db.notes.forEach(n => {
      if (!n.content) return;
      const next = n.content.replace(/<img\b[^>]*>/g, tag => {
        const src = (tag.match(/\ssrc="(data:image\/[^"]+)"/) || [])[1];
        const id = src && stored.get(src);
        if (!id) return tag;
        return tag.replace(/\ssrc="data:[^"]*"/, '').replace(/\sdata-img-id="[^"]*"/, '').replace(/^<img\b/, `<img data-img-id="${id}"`);
      });
      if (next !== n.content) { n.content = next; changed++; }
    });
    // Ghi chú đang mở: gắn mã cho ảnh trên trang để lần tự lưu sau không đưa ảnh trở lại
    document.getElementById('noteContent')?.querySelectorAll('img[src^="data:image/"]').forEach(img => {
      const id = stored.get(img.getAttribute('src'));
      if (id) img.setAttribute('data-img-id', id);
    });
    if (changed) {
      saveDB();
      console.log(`🗂️ Đã chuyển ${stored.size} ảnh của ${changed} ghi chú ra thư mục images`);
    }
  } finally {
    movingNoteImages = false;
  }
}

// Dọn ảnh không còn ghi chú nào dùng khỏi IndexedDB (ổ cứng vẫn giữ ảnh còn nằm trong bản sao lưu)
async function pruneUnusedNoteImages() {
  if (!serverOnline) return;
  const used = new Set();
  const collect = html => { for (const m of (html || '').matchAll(/data-img-id="([a-f0-9]{32})"/g)) used.add(m[1]); };
  db.notes.forEach(n => collect(n.content));
  collect(document.getElementById('noteContent')?.innerHTML);
  const old = (await idbGetAllImages() || []).filter(it => !used.has(it.id) && Date.now() - (it.savedAt || 0) > IMAGE_KEEP_MS).map(it => it.id);
  if (old.length && await idbDeleteImages(old)) old.forEach(id => noteImageCache.delete(id));
}

// ── SMART IMAGE COMPRESSION (Canvas WebP/JPEG) ─────────────────────
// Tự động nén ảnh giữ nguyên độ nét nhưng giảm 90-95% dung lượng
function compressImageDataUrl(dataUrl, maxWidth = 1200, quality = 0.82) {
  return new Promise(resolve => {
    if (!dataUrl || !dataUrl.startsWith('data:image/')) {
      resolve(dataUrl);
      return;
    }
    // Ảnh nhỏ (< 60KB) không cần nén. GIF (mất hoạt ảnh) và SVG (ảnh vector) giữ nguyên.
    if (dataUrl.length < 60000 || /^data:image\/(gif|svg)/i.test(dataUrl)) {
      resolve(dataUrl);
      return;
    }

    const img = new Image();
    img.onload = () => {
      let w = img.naturalWidth || img.width;
      let h = img.naturalHeight || img.height;
      if (w > maxWidth) {
        h = Math.round((h * maxWidth) / w);
        w = maxWidth;
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);

      // Thử WebP trước, nếu trình duyệt không hỗ trợ chuyển sang JPEG
      let compressed = null;
      try {
        compressed = canvas.toDataURL('image/webp', quality);
      } catch (e) {}
      if (!compressed || !compressed.startsWith('data:image/webp')) {
        // JPEG không có nền trong suốt → tô nền trắng phía sau để ảnh PNG trong suốt không bị nền đen
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        try { compressed = canvas.toDataURL('image/jpeg', quality); } catch (e) { compressed = null; }
      }

      if (compressed && compressed.length < dataUrl.length) {
        resolve(compressed);
      } else {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

// Quét và tối ưu hóa nén lại các ảnh cũ khổng lồ đang có trong ghi chú
async function optimizeDatabaseImages() {
  if (!db || !db.notes || db.notes.length === 0) return;
  let changed = false;

  for (const snapshot of [...db.notes]) {
    const original = snapshot.content;
    if (!original || !original.includes('data:image/')) continue;

    const matches = [...original.matchAll(/src=["'](data:image\/[^"']+)["']/g)];
    let newContent = original;
    let noteUpdated = false;

    for (const m of matches) {
      const oldSrc = m[1];
      // Chỉ nén ảnh lớn hơn 100KB và chưa phải WebP (ảnh app đã nén sẵn).
      // Nén lại ảnh đã nén làm ảnh mờ dần sau mỗi lần mở app.
      if (oldSrc.length <= 100000 || oldSrc.startsWith('data:image/webp')) continue;
      const newSrc = await compressImageDataUrl(oldSrc, 1200, 0.8);
      // Chỉ thay khi giảm được đáng kể (≥ 30%)
      if (newSrc && newSrc.length < oldSrc.length * 0.7) {
        newContent = newContent.replaceAll(oldSrc, newSrc);
        noteUpdated = true;
      }
    }
    if (!noteUpdated) continue;

    // Việc nén chạy bất đồng bộ: trong lúc đó ghi chú có thể đã được sửa, đồng bộ từ tab khác,
    // hoặc đang mở trong trình soạn thảo → không ghi đè để tránh mất chữ vừa gõ
    const current = db.notes.find(n => n.id === snapshot.id);
    if (!current || current.content !== original || current.id === activeNoteId) continue;
    current.content = newContent;
    changed = true;
  }

  if (changed) {
    saveDB();
    console.log('✅ Đã nén và giải phóng dung lượng ảnh ghi chú thành công!');
    const statusEl = document.getElementById('noteSaveStatus');
    if (statusEl) statusEl.textContent = '✅ Đã tối ưu hóa bộ nhớ!';
  }
}

let lastStorageWarnAt = 0;
// localStorage của Chromium chứa tối đa ~5 triệu ký tự / trang. Dữ liệu lớn hơn thì chỉ lưu ở IndexedDB + file.
const LOCAL_STORAGE_MAX_CHARS = 4500000;
// Chỉ cho lưu sau khi đã nạp xong dữ liệu lúc mở app (xem startApp) – tránh lưu "bộ dữ liệu trống" đè lên dữ liệu thật
let appReady = false;

function saveDB() {
  if (!appReady) {
    console.warn('Bỏ qua lưu: dữ liệu chưa nạp xong');
    return;
  }
  // Ghi timestamp lưu cuối để so sánh freshness giữa các nguồn
  // (luôn tăng: đồng hồ máy này chạy chậm hơn máy kia thì bản vừa sửa vẫn phải mới hơn bản vừa tải về)
  db._lastSaved = Math.max(Date.now(), (Number(db._lastSaved) || 0) + 1);
  const ts = db._lastSaved;

  // Chỉ chuyển sang JSON 1 lần rồi dùng chung cho localStorage, IndexedDB và server
  // (trước đây 3 lần – rất chậm khi ghi chú có nhiều ảnh)
  let json;
  try {
    json = JSON.stringify(db);
  } catch (e) {
    // Chỉ xảy ra khi dữ liệu vượt ~500MB – phải báo rõ, không được im lặng (thay đổi sẽ không được lưu)
    console.error('Không thể chuyển dữ liệu sang JSON:', e);
    showToast('❌ KHÔNG LƯU ĐƯỢC: dữ liệu quá lớn. Hãy Xuất dữ liệu ngay và xóa bớt ảnh không cần thiết.', 'error');
    return;
  }

  let localOk = false;
  if (json.length <= LOCAL_STORAGE_MAX_CHARS) {
    try {
      localStorage.setItem(DB_KEY, json);
      localOk = true;
    } catch (e) {
      console.warn('localStorage đầy, dữ liệu được bảo vệ qua IndexedDB và File:', e);
    }
  }
  if (!localOk) {
    // Không để lại bản CŨ trong localStorage: lần mở app sau sẽ nạp nhầm bản cũ đó
    try { localStorage.removeItem(DB_KEY); } catch {}
  }

  // Luôn lưu vào IndexedDB. Lưu dạng Blob (như 1 file JSON): không vướng giới hạn kích thước 1 giá trị
  // của trình duyệt, và nhẹ bằng một nửa so với lưu chuỗi (chuỗi có tiếng Việt tốn 2 byte / ký tự)
  const blob = new Blob([json], { type: 'application/json' });
  saveToIDB(blob).then(idbOk => {
    // localStorage đầy → tab khác không nhận được sự kiện 'storage' → báo qua BroadcastChannel.
    // Gửi SAU khi IDB ghi xong để tab kia đọc được đúng bản mới.
    if (!localOk && idbOk && syncChannel) {
      try { syncChannel.postMessage({ type: 'DB_UPDATED', tabId: TAB_ID, ts }); } catch (e) {}
    }
    // Chỉ cảnh báo nếu CẢ localStorage, IndexedDB và Server đều không thể lưu
    if (!localOk && !idbOk && !serverOnline && Date.now() - lastStorageWarnAt > 60000) {
      lastStorageWarnAt = Date.now();
      showToast('Bộ nhớ trình duyệt đã đầy – hãy khởi động start.bat để lưu vào máy!', 'warning');
    }
  });

  // Luôn lưu vào file nếu server đang chạy. Gửi luôn Blob vừa tạo: gửi chuỗi thì trình duyệt phải mã hoá lại
  // cả chuỗi JSON (vài MB khi ghi chú có ảnh) ngay trên luồng giao diện ở mỗi lần tự lưu
  saveToServer(blob);
  window.gdriveSync?.schedulePush?.();
}

// ================================================================
// SERVER SYNC
// Đồng bộ dữ liệu qua server local (node server.js / start.bat)
// Hoạt động với mọi trình duyệt: Brave, Chrome, Edge, Firefox...
// Dữ liệu lưu tại: Documents\MemoFlash\memoflash_data.json
// ================================================================
// Dùng đúng server đã mở trang (mặc định cổng 7823); khi mở trực tiếp index.html (file://) thì dùng cổng mặc định
const SERVER_URL = location.protocol.startsWith('http') ? location.origin : 'http://localhost:7823';
const IS_LOCAL_HOST = location.protocol === 'file:' || ['localhost', '127.0.0.1'].includes(location.hostname);
let serverOnline = false;
let serverDataPath = '';

async function checkServer() {
  if (!IS_LOCAL_HOST) { serverOnline = false; return false; }
  try {
    const res = await fetch(`${SERVER_URL}/api/info`, { signal: AbortSignal.timeout(1200) });
    if (res.ok) {
      const info = await res.json();
      serverDataPath = info.dataFile || '';
      serverOnline = true;
    } else { serverOnline = false; }
  } catch { serverOnline = false; }
  return serverOnline;
}

async function loadFromServer() {
  try {
    // Dữ liệu nhiều ảnh có thể hàng chục MB → chờ lâu hơn
    const res = await fetch(`${SERVER_URL}/api/data`, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) return false;
    const data = await res.json();
    if (!data || !Array.isArray(data.decks) || !Array.isArray(data.cards)) {
      // Chưa có file dữ liệu (lần đầu chạy server) → đẩy dữ liệu hiện có lên luôn
      if (hasAnyData(db)) saveToServer();
      return false;
    }
    migrateDB(data);
    // So sánh timestamp: chỉ ghi đè nếu server data mới hơn.
    // (Trước đây kiểm tra "local không có thẻ nào" → người chỉ dùng Ghi chú bị file cũ ghi đè mất bản mới.)
    const serverTs = data._lastSaved || 0;
    const localTs = db._lastSaved || 0;
    if (serverTs > localTs || (!hasAnyData(db) && hasAnyData(data))) {
      replaceDB(data);
      const json = JSON.stringify(db);
      let localOk = false;
      if (json.length <= LOCAL_STORAGE_MAX_CHARS) {
        try { localStorage.setItem(DB_KEY, json); localOk = true; } catch {}
      }
      if (!localOk) { try { localStorage.removeItem(DB_KEY); } catch {} }
      saveToIDB(new Blob([json], { type: 'application/json' }));
      return true;
    }
    if (localTs > serverTs) {
      // Local mới hơn → push local lên server thay vì ghi đè
      console.log('📤 Local data mới hơn server, đẩy lên server...');
      saveToServer();
    }
    return false;
  } catch { return false; }
}

// Gửi lên server lần lượt từng bản (không gửi song song): các request song song có thể đến
// server lệch thứ tự → bản cũ ghi đè bản mới. Trong lúc đang gửi, chỉ giữ lại bản mới nhất.
let serverSaveInFlight = false;
let serverSavePending = null;

function saveToServer(body) { // body: Blob hoặc chuỗi JSON (không có → tự tạo)
  if (!serverOnline) return;
  serverSavePending = body || JSON.stringify(db);
  if (!serverSaveInFlight) flushServerSave();
}

async function flushServerSave() {
  serverSaveInFlight = true;
  while (serverSavePending && serverOnline) {
    const body = serverSavePending;
    serverSavePending = null;
    try {
      const res = await fetch(`${SERVER_URL}/api/data`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(120000), // dữ liệu lớn (nhiều ảnh) cần thời gian gửi
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      console.warn('Không lưu được vào file:', e);
      markServerOffline();
    }
  }
  serverSaveInFlight = false;
}

function markServerOffline() {
  if (!serverOnline) return;
  serverOnline = false;
  updateServerUI(false);
  showToast('⚠️ Mất kết nối server – dữ liệu vẫn được lưu trong trình duyệt. Nếu không tự kết nối lại, hãy mở lại MemoFlash.vbs.', 'warning');
}

// ── HEARTBEAT & AUTO-SHUTDOWN ────────────────────────────────────
// Gửi tín hiệu định kỳ 2.5s để server biết trang web vẫn đang mở.
// Khi người dùng tắt tab hoặc tắt trình duyệt, server sẽ tự tắt sau vài giây.
let heartbeatInterval = null;
let heartbeatTick = 0;

function sendHeartbeat() {
  return fetch(`${SERVER_URL}/api/heartbeat?tabId=${encodeURIComponent(TAB_ID)}`, {
    method: 'POST', keepalive: true, signal: AbortSignal.timeout(5000),
  })
    .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); })
    .catch(() => markServerOffline());
}

function startHeartbeat() {
  // Báo ngay cho server (trước đây phải chờ 2.5s → nhấn F5 là server tự tắt)
  sendHeartbeat();
  if (heartbeatInterval) return;

  heartbeatInterval = setInterval(() => {
    if (serverOnline) { sendHeartbeat(); return; }
    // Mất kết nối → cứ ~10 giây thử kết nối lại
    if (++heartbeatTick % 4 === 0) reconnectServer(false);
  }, 2500);

  // Chỉ cần pagehide (luôn chạy khi đóng tab/tải lại trang); dùng thêm beforeunload sẽ báo trùng
  window.addEventListener('pagehide', () => {
    if (!serverOnline) return;
    const url = `${SERVER_URL}/api/shutdown?tabId=${encodeURIComponent(TAB_ID)}`;
    if (navigator.sendBeacon) navigator.sendBeacon(url);
    else fetch(url, { method: 'POST', keepalive: true }).catch(() => {});
  });

  // Tab nền bị trình duyệt làm chậm timer → khi quay lại tab thì báo ngay cho server
  const wake = () => { if (serverOnline) sendHeartbeat(); else reconnectServer(false); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(); });
  window.addEventListener('pageshow', e => { if (e.persisted) wake(); });
}

let reconnectInProgress = false;

async function reconnectServer(interactive = true) {
  if (reconnectInProgress) return serverOnline;
  reconnectInProgress = true;
  try {
    if (interactive) showToast('Đang thử kết nối server...', 'info');
    const online = await checkServer();
    updateServerUI(online);
    if (online) {
      startHeartbeat();
      // So sánh 2 phía: bản nào mới hơn thì dùng (không đẩy mù dữ liệu cũ lên đè file)
      const loaded = await loadFromServer();
      if (loaded) refreshCurrentView();
      showToast('✅ Đã kết nối server! Dữ liệu đã đồng bộ.', 'success');
      moveNoteImagesToFiles(); // ảnh dán lúc server tắt → giờ mới lưu riêng được
    } else if (interactive) {
      showToast('❌ Server chưa chạy. Hãy mở start.bat trước.', 'error');
    }
    return online;
  } finally {
    reconnectInProgress = false;
  }
}

async function initServerSync() {
  // ── BƯỚC 1: Nạp dữ liệu tốt nhất từ IDB/localStorage ──────────
  try {
    const best = await loadBestDB();
    // Nếu IDB có dữ liệu mới hơn, cập nhật
    if ((best._lastSaved || 0) > (db._lastSaved || 0) || (!hasAnyData(db) && hasAnyData(best))) {
      replaceDB(best);
      refreshCurrentView();
      console.log('📦 Đã nạp dữ liệu mới nhất từ IndexedDB');
    }
  } catch (e) {
    console.warn('Không thể nạp từ IDB:', e);
  }

  // ── BƯỚC 2: Server sync ─────────────────────────────────────────
  const online = await checkServer();
  updateServerUI(online);
  if (online) {
    startHeartbeat();
    const loaded = await loadFromServer();
    if (loaded) {
      showToast('✅ Dữ liệu đã đồng bộ từ file!', 'success');
      refreshCurrentView();
    }
  }

  // Tự động quét và nén các ảnh lớn cũ, rồi chuyển ảnh trong ghi chú ra lưu riêng, dọn ảnh không còn dùng
  setTimeout(async () => {
    await optimizeDatabaseImages();
    await moveNoteImagesToFiles();
    await pruneUnusedNoteImages();
    prewarmMathCache();
  }, 1200);
}

function updateServerUI(online) {
  const statusEl = document.getElementById('fileStorageStatus');
  const pathEl   = document.getElementById('fileSavePath');
  const pickBtn  = document.getElementById('pickFolderBtn');
  const hintEl   = document.querySelector('#fileStorageInfo .file-storage-hint');
  if (!IS_LOCAL_HOST) {
    if (statusEl) {
      statusEl.textContent = '🌐 Đang dùng bản Web / Tablet — lưu trong trình duyệt & đồng bộ Google Drive';
      statusEl.className = 'file-status-badge status-ok';
    }
    if (pathEl) pathEl.textContent = 'Dữ liệu được lưu cục bộ (IndexedDB) và đồng bộ qua Google Drive bên trên.';
    if (pickBtn) pickBtn.classList.add('hidden');
    if (hintEl) hintEl.textContent = 'Mẹo: Bấm "Cài thành App" hoặc menu trình duyệt → Thêm vào màn hình chính để dùng toàn màn hình trên máy tính bảng Android.';
    return;
  }
  if (pickBtn) pickBtn.classList.remove('hidden');
  if (statusEl) {
    statusEl.textContent = online ? '✅ Server đang chạy – dữ liệu tự lưu vào file' : '⚠️ Server chưa chạy – đang dùng localStorage';
    statusEl.className = `file-status-badge ${online ? 'status-ok' : 'status-warn'}`;
  }
  if (pathEl) {
    pathEl.textContent = online
      ? `💾 ${serverDataPath || 'Documents\\MemoFlash\\memoflash_data.json'}`
      : 'Chưa kết nối – nhấp đúp vào start.bat trong thư mục app để khởi động';
  }
  // Update server status in sidebar
  const dot = document.getElementById('serverDot');
  if (dot) {
    dot.style.background = online ? 'var(--accent-green)' : 'var(--accent-orange)';
    dot.title = online ? 'Server đang chạy' : 'Server chưa chạy';
  }
}

// Nút "Thử kết nối lại" – trước đây không bật heartbeat nên server tự tắt sau ít giây
function retryServerConnect() {
  return reconnectServer(true);
}

// Placeholder so saveDB() doesn't crash if called before server module loads
function saveToFile() {}
function setPermissionBanner() {}
function updateFileStorageUI() {}


// Try loading from old key and migrate
function migrateFromV1() {
  try {
    const old = localStorage.getItem('memoflash_v1');
    if (old && !localStorage.getItem(DB_KEY)) {
      const d = JSON.parse(old);
      d.folders = d.folders || [];
      localStorage.setItem(DB_KEY, JSON.stringify(d));
      showToast('Đã chuyển dữ liệu cũ sang phiên bản mới!', 'success');
    }
  } catch (e) {}
}

migrateFromV1();
let db = loadDB();

// ================================================================
// SM-2 SPACED REPETITION
// ================================================================
function todayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDays(dateStr, days) {
  const parts = dateStr.split('-').map(Number);
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  date.setDate(date.getDate() + days);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatInterval(days) {
  if (days < 1) return '<1 ngày';
  if (days === 1) return '1 ngày';
  if (days < 30) return `${days} ngày`;
  if (days < 365) return `~${Math.round(days/30)} tháng`;
  return `~${Math.round(days/365)} năm`;
}

function sm2Review(card, rating, isSameDayExtra = false) {
  let { repetitions = 0, interval = 1, easeFactor = 2.5 } = card;

  // 1: Quên (Again) -> Reset chu kỳ, học lại vào ngày mai
  if (rating === 1) {
    repetitions = 0;
    interval = 1;
    easeFactor = Math.max(1.3, Number((easeFactor - 0.2).toFixed(2)));
    const dueDate = addDays(todayStr(), 1);
    return { ...card, repetitions, interval, easeFactor, dueDate, state: 'learning' };
  }

  // Nếu là lượt ôn tự do trong cùng ngày khi thẻ đã xong lịch hôm nay:
  // Giữ nguyên lịch hẹn đã xếp trước đó, không nhân dồn ngày để tránh nhảy cóc nhiều tháng
  if (isSameDayExtra) {
    return { ...card };
  }

  // 2: Khó (Hard) -> Nhớ nhưng cần cố gắng, giảm nhẹ easeFactor, dãn cách ngắn
  if (rating === 2) {
    easeFactor = Math.max(1.3, Number((easeFactor - 0.15).toFixed(2)));
    if (repetitions === 0) interval = 1;
    else if (repetitions === 1) interval = 2;
    else if (repetitions === 2) interval = 4;
    else if (repetitions === 3) interval = 8;
    else interval = Math.max(1, Math.round(interval * 1.2));
    repetitions++;
  }
  // 3: Tốt (Good) -> Nhớ chuẩn, dãn cách tự nhiên (1 -> 3 -> 7 -> 14 -> 30 ngày)
  else if (rating === 3) {
    if (repetitions === 0) interval = 1;
    else if (repetitions === 1) interval = 3;
    else if (repetitions === 2) interval = 7;
    else if (repetitions === 3) interval = 14;
    else interval = Math.round(interval * easeFactor);
    repetitions++;
  }
  // 4: Dễ (Easy) -> Nhớ lập tức, tăng easeFactor, dãn cách thưởng
  else if (rating === 4) {
    easeFactor = Math.min(3.0, Number((easeFactor + 0.15).toFixed(2)));
    if (repetitions === 0) interval = 3;
    else if (repetitions === 1) interval = 5;
    else if (repetitions === 2) interval = 10;
    else if (repetitions === 3) interval = 21;
    else interval = Math.round(interval * easeFactor * 1.3);
    repetitions++;
  }

  const dueDate = addDays(todayStr(), interval);
  return { ...card, repetitions, interval, easeFactor, dueDate, state: 'review' };
}

function previewInterval(card, rating) {
  // Thẻ chưa đến hạn (ôn tự do): Khó/Tốt/Dễ giữ nguyên lịch cũ – xem sm2Review(isSameDayExtra)
  if (rating > 1 && card.dueDate && card.dueDate > todayStr()) return 'giữ lịch';
  return formatInterval(sm2Review(card, rating, false).interval);
}

// ── RESET STUDY PROGRESS (DAY 1) ─────────────────────────────────
function resetCardProgress(cardId) {
  const card = db.cards.find(c => c.id === cardId);
  if (!card) return;
  card.state = 'new';
  card.repetitions = 0;
  card.interval = 1;
  card.easeFactor = 2.5;
  card.dueDate = null;
  card.totalReviews = 0;
  card.againCount = 0;
  delete card.introducedOn;
  delete card.lastReviewedOn;
  saveDB();
  if (currentView === 'home') renderHome();
}

function resetDeckProgress(deckId) {
  const cards = db.cards.filter(c => c.deckId === deckId);
  cards.forEach(card => {
    card.state = 'new';
    card.repetitions = 0;
    card.interval = 1;
    card.easeFactor = 2.5;
    card.dueDate = null;
    card.totalReviews = 0;
    card.againCount = 0;
    delete card.introducedOn;
    delete card.lastReviewedOn;
  });
  saveDB();
  if (currentView === 'home') renderHome();
}

function resetNoteProgress(noteId) {
  const note = db.notes.find(n => n.id === noteId);
  if (!note) return;
  note.state = 'new';
  note.repetitions = 0;
  note.interval = 1;
  note.easeFactor = 2.5;
  note.dueDate = null;
  note.totalReviews = 0;
  saveDB();

  updateNoteSrUI(note);
  renderNotesList();
  refreshAfterNoteReview();
  showToast('Đã đặt lại tiến độ ôn tập ghi chú về Ngày 1!', 'success');
}

// ================================================================
// CARD / DECK HELPERS
// ================================================================
function isDue(card) { const t = todayStr(); return !card.dueDate || card.dueDate <= t; }
function isNew(card) { return !card.dueDate || card.state === 'new'; }

function getDueCards(deckId) {
  return db.cards.filter(c => c.deckId === deckId && !isNew(c) && isDue(c));
}
function getNewCards(deckId) {
  return db.cards.filter(c => c.deckId === deckId && isNew(c));
}
// Số thẻ thực sự cần học HÔM NAY của 1 deck, đã trừ phần đã học trong ngày.
// (Trước đây giới hạn "thẻ mới / ngày" chỉ áp cho từng lượt học: học xong 20 thẻ,
//  bấm học tiếp lại được thêm 20 thẻ mới.)
function getDeckTodayCounts(deckId) {
  const s = db.settings;
  const today = todayStr();
  let due = 0, fresh = 0, newDoneToday = 0, reviewedToday = 0;
  db.cards.forEach(c => {
    if (c.deckId !== deckId) return;
    if (c.introducedOn === today) newDoneToday++;
    else if (c.lastReviewedOn === today) reviewedToday++;
    if (isNew(c)) fresh++;
    else if (isDue(c)) due++;
  });
  return {
    due: Math.min(due, Math.max(0, s.reviewsPerDay - reviewedToday)),
    newC: Math.min(fresh, Math.max(0, s.newCardsPerDay - newDoneToday)),
  };
}

function getStudyQueue(deckIds) {
  let queue = [];
  (Array.isArray(deckIds) ? deckIds : [deckIds]).forEach(did => {
    const { due, newC } = getDeckTodayCounts(did);
    queue.push(...getDueCards(did).slice(0, due), ...getNewCards(did).slice(0, newC));
  });
  if (db.settings.shuffle) queue = shuffleArray(queue);
  return queue;
}
function getTotalDue() {
  return db.decks.reduce((acc, d) => {
    const { due, newC } = getDeckTodayCounts(d.id);
    return acc + due + newC;
  }, 0);
}
function updateStudyBadge() {
  const total = getTotalDue() + getDueNotes().length;
  const badge = document.getElementById('studyBadge');
  if (badge) badge.textContent = total > 0 ? total : '';
}
function shuffleArray(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2); }
function escHtml(s) {
  if (!s) return '';
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// Ảnh "cùng dòng" có độ rộng theo % trang giấy, nên khoảng cách hai bên cũng phải theo % (0.5% mỗi bên).
// Trước đây khoảng cách cố định 16px/ảnh → 2 ảnh 48% chỉ đứng cạnh nhau khi trang giấy rộng ≥ ~800px:
// xếp ảnh lúc thu gọn danh sách / toàn màn hình, mở lại (trang hẹp hơn) là ảnh rơi xuống từng dòng.
const INLINE_IMG_MARGIN = '0.35rem 0.5%';
function normalizeInlineImageSpacing(root) {
  if (!root) return;
  root.querySelectorAll('img').forEach(img => {
    const s = img.style;
    const floated = s.float === 'left' || s.float === 'right';
    if (s.display !== 'inline-block' || floated) return; // ảnh căn giữa / căn trái-phải giữ nguyên
    if (s.marginLeft !== '0.5%' || s.marginRight !== '0.5%') {
      s.marginLeft = '0.5%';
      s.marginRight = '0.5%';
    }
  });
}

// Tiêu đề (h1–h6) lỡ chứa cả đoạn văn / bảng / danh sách bên trong (do dán khi con trỏ đang ở dòng tiêu đề):
// trình duyệt hiển thị cả phần đó như tiêu đề (chữ to, đậm) và chia trang không tách được → gỡ ra thành khối thường.
const HEADING_BLOCK_CHILDREN = new Set(['P', 'DIV', 'UL', 'OL', 'TABLE', 'BLOCKQUOTE', 'PRE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR']);
function unwrapBlockHeadings(root) {
  if (!root) return false;
  let changed = false;
  root.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach(h => {
    if (![...h.children].some(c => HEADING_BLOCK_CHILDREN.has(c.tagName))) return;
    const out = [];
    let inline = [];
    let seenBlock = false;
    const flush = () => {
      if (inline.some(n => n.nodeType === 1 || n.textContent.trim())) {
        // chữ trước khối đầu tiên vẫn là tiêu đề; chữ lẻ sau đó thành đoạn thường
        const wrap = document.createElement(seenBlock ? 'p' : h.tagName.toLowerCase());
        wrap.append(...inline);
        out.push(wrap);
      }
      inline = [];
    };
    [...h.childNodes].forEach(n => {
      if (n.nodeType === 1 && HEADING_BLOCK_CHILDREN.has(n.tagName)) { flush(); seenBlock = true; out.push(n); }
      else inline.push(n);
    });
    flush();
    h.replaceWith(...out);
    changed = true;
  });
  return changed;
}

// Lớp tạm của trình soạn thảo (ảnh đang chọn / đang kéo) không được lưu vào ghi chú – trước đây
// đổi cỡ ảnh rồi để nguyên ~1 giây là lớp này bị lưu, lần sau mở ra ảnh vẫn viền tím như đang chọn
// ('tracker-today': tô hàng "hôm nay" của bảng theo dõi – mỗi lần mở tính lại)
const TRANSIENT_IMG_CLASSES = ['selected-note-img', 'img-dragging', 'tracker-today'];
// (Cũng gỡ khoảng "đẩy sang trang sau" của chế độ chia trang – chỉ để hiển thị, không lưu)
// (và phần vẽ của công thức toán – rất nặng, chỉ lưu mã LaTeX rồi vẽ lại khi mở)
function stripTransientClasses(html) {
  if (!html) return '';
  const hasClasses = TRANSIENT_IMG_CLASSES.some(c => html.includes(c));
  const hasPagePush = html.includes('data-pg-val');
  const hasMath = html.includes('data-tex');
  if (!hasClasses && !hasPagePush && !hasMath) return html;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  tpl.content.querySelectorAll(TRANSIENT_IMG_CLASSES.map(c => '.' + c).join(',')).forEach(el => {
    el.classList.remove(...TRANSIENT_IMG_CLASSES);
    if (!el.classList.length) el.removeAttribute('class');
  });
  if (hasPagePush) clearPagePushes(tpl.content);
  if (hasMath) tpl.content.querySelectorAll('.math-inline[data-tex], .math-block[data-tex]').forEach(el => {
    el.textContent = el.getAttribute('data-tex');
    el.removeAttribute('contenteditable');
  });
  return tpl.innerHTML;
}

// Gỡ khoảng đẩy trang đã đặt: trả margin-top về như cũ (nếu chưa bị thao tác khác đổi)
function clearPagePushes(root) {
  root.querySelectorAll('[data-pg-val]').forEach(el => {
    if (el.style.marginTop === el.getAttribute('data-pg-val')) el.style.marginTop = el.getAttribute('data-pg-orig') || '';
    el.removeAttribute('data-pg-val');
    el.removeAttribute('data-pg-orig');
    if (!el.getAttribute('style')) el.removeAttribute('style');
  });
}

// Loại bỏ mã độc khỏi HTML ghi chú (vd. file JSON nhập từ người khác chứa <img onerror=...>)
function sanitizeNoteHtml(html) {
  if (!html) return '';
  // Đường tắt: phần lớn ghi chú không có gì đáng ngờ → không cần phân tích lại
  if (!/<(script|iframe|object|embed|link|meta|base)\b|\son[a-z]+\s*=|javascript:/i.test(html)) return html;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  tpl.content.querySelectorAll('script,iframe,object,embed,link,meta,base').forEach(el => el.remove());
  tpl.content.querySelectorAll('*').forEach(el => {
    [...el.attributes].forEach(attr => {
      const name = attr.name.toLowerCase();
      const isJsUrl = /^(href|src|xlink:href|action|formaction)$/.test(name) && /^\s*javascript:/i.test(attr.value);
      if (name.startsWith('on') || isJsUrl) el.removeAttribute(attr.name);
    });
  });
  return tpl.innerHTML;
}

// ================================================================
// AUDIO & TTS SERVICE (Online Dictionary API + Web Speech Fallback)
// ================================================================
function cleanWordForAudio(text) {
  if (!text) return '';
  // Remove IPA /.../ or [...]
  let s = text.replace(/\/.*?\//g, '').replace(/\[.*?\]/g, '');
  // Take the first non-empty line (in case front has word on line 1 and IPA/example on line 2)
  const lines = s.split(/[\r\n]+/).map(l => l.trim()).filter(Boolean);
  s = lines[0] || '';
  // Remove parentheses e.g. (n), (v), (adj)
  s = s.replace(/\(.*?\)/g, '').trim();
  // Strip any lingering phonetic marks and quotes
  s = s.replace(/[\/\[\]ˈˌː"“”'’]/g, '').trim();
  return s || text.trim();
}

async function fetchOnlineDictionaryAudio(word) {
  const clean = cleanWordForAudio(word).toLowerCase();
  if (!clean) return null;
  try {
    const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(clean)}`);
    if (!res.ok) return null;
    const data = await res.json();
    if (!Array.isArray(data) || !data[0]) return null;

    const entry = data[0];
    const phonetics = entry.phonetics || [];
    // Prioritize US/UK audio mp3
    const audioObj = phonetics.find(p => p.audio && (p.audio.includes('-us.mp3') || p.audio.includes('-uk.mp3')))
                  || phonetics.find(p => p.audio && p.audio.endsWith('.mp3'))
                  || phonetics.find(p => p.audio && p.audio.length > 0);

    const ipa = entry.phonetic || phonetics.find(p => p.text)?.text || '';

    return {
      word: entry.word || clean,
      audioUrl: audioObj?.audio || null,
      ipa: ipa || '',
    };
  } catch (err) {
    console.warn('Dictionary API fetch error:', err);
    return null;
  }
}

// ================================================================
// FUZZY MATCH (Levenshtein & Smart Meaning Matching)
// ================================================================
function stripAccents(str) {
  return (str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

// Chuẩn hóa để tìm kiếm không phân biệt hoa/thường và có dấu/không dấu ("qua tao" tìm ra "Quả táo")
function searchKey(s) {
  return stripAccents(String(s || '').toLowerCase());
}

function cleanAnswerText(s) {
  if (!s) return '';
  return s
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/\[.*?\]/g, ' ')
    .replace(/(^|\s)\/[^/]*\/(?=\s|$)/g, ' ')   // phiên âm /…/ (không đụng "đi/đến/tới")
    .replace(/[.,!?;:'"“”„—–_~`\\|{}/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMeaningSegments(target) {
  if (!target) return [];
  const segments = [];
  const rawClean = cleanAnswerText(target);
  if (rawClean) segments.push(rawClean);

  const parts = target.split(/[\n\r\/;,•\t]|(?:\s+hoặc\s+)|(?:\s+hay\s+)|(?:\s+or\s+)/i);
  parts.forEach(part => {
    if (!part) return;
    const cleaned = cleanAnswerText(part);
    if (cleaned.length >= 2 && !segments.includes(cleaned)) {
      segments.push(cleaned);
    }
  });
  return segments;
}

function normalizeAnswer(s) {
  return cleanAnswerText(s);
}

function similarity(a, b) {
  const na = normalizeAnswer(a), nb = normalizeAnswer(b);
  if (na === nb) return 1;
  if (!na.length || !nb.length) return 0;
  const m = [];
  for (let i = 0; i <= nb.length; i++) { m[i] = [i]; }
  for (let j = 0; j <= na.length; j++) { m[0][j] = j; }
  for (let i = 1; i <= nb.length; i++) {
    for (let j = 1; j <= na.length; j++) {
      m[i][j] = nb[i-1] === na[j-1]
        ? m[i-1][j-1]
        : Math.min(m[i-1][j-1]+1, m[i][j-1]+1, m[i-1][j]+1);
    }
  }
  return 1 - m[nb.length][na.length] / Math.max(na.length, nb.length);
}

function containsWholeWords(text, part) {
  return ` ${text} `.includes(` ${part} `);
}

// Từ phủ định làm nghĩa đảo ngược: "không tốt" ≠ "tốt". Bỏ qua "không/chưa" đứng cuối câu vì đó là từ để hỏi ("bạn khỏe không").
function hasNegation(clean) {
  const words = clean.split(' ');
  return words.some((w, i) => /^(not|no|never|cannot|đừng|chẳng)$/.test(w)
    || (/^(không|khong|chưa)$/.test(w) && i < words.length - 1)
    || (w === 't' && /n$/.test(words[i - 1] || '')));
}

function evaluateTypeAnswer(userInput, target) {
  const userClean = cleanAnswerText(userInput);
  if (!userClean) return { pct: 0, status: 'empty' };

  const segments = extractMeaningSegments(target);
  let bestScore = 0;

  for (const seg of segments) {
    if (userClean === seg) {
      return { pct: 100, status: 'perfect' };
    }

    // Accent-insensitive match
    if (stripAccents(userClean) === stripAccents(seg)) {
      bestScore = Math.max(bestScore, 95);
    }

    // Thừa / thiếu từ phủ định là sai nghĩa, dù chữ gần giống hệt
    if (hasNegation(userClean) !== hasNegation(seg)) {
      bestScore = Math.max(bestScore, Math.min(40, Math.round(similarity(userClean, seg) * 100)));
      continue;
    }

    // Substring / contained meaning match (e.g. user typed "đại lộ", seg is "đại lộ đường lớn")
    // Chỉ tính khi khớp TRỌN TỪ – tránh gõ "ion" lại được chấm đúng "information"
    // và đủ khoảng 40% số từ – tránh gõ mỗi "the" lại đúng "the United Kingdom"
    const nUser = userClean.split(' ').length, nSeg = seg.split(' ').length;
    const enoughWords = Math.min(nUser, nSeg) / Math.max(nUser, nSeg) >= 0.4;
    if (enoughWords && userClean.length >= 3 && containsWholeWords(seg, userClean)) {
      const lenRatio = userClean.length / seg.length;
      const subScore = Math.max(88, Math.round(lenRatio * 100));
      bestScore = Math.max(bestScore, subScore);
    } else if (enoughWords && seg.length >= 3 && containsWholeWords(userClean, seg)) {
      bestScore = Math.max(bestScore, 88);
    }

    // Levenshtein fuzzy similarity
    const sim = similarity(userClean, seg);
    bestScore = Math.max(bestScore, Math.round(sim * 100));
  }

  const status = bestScore >= 80 ? 'perfect' : bestScore >= 55 ? 'ok' : 'bad';
  return { pct: bestScore, status };
}

// ================================================================
// TOAST & CONFIRM
// ================================================================
function showToast(msg, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  const icons = { success:'✅', error:'❌', info:'ℹ️', warning:'⚠️' };
  const icon = document.createElement('span');
  icon.textContent = icons[type] || '';
  // textContent: thông báo có thể chứa chữ người dùng gõ (tên thẻ, từ vựng...) → không chèn HTML
  el.append(icon, document.createTextNode(msg));
  document.getElementById('toastContainer').appendChild(el);
  setTimeout(() => {
    el.classList.add('toast-out');
    setTimeout(() => el.remove(), 300);
  }, 3000);
}

// Thông báo kèm nút "Hoàn tác" – dùng sau khi xóa. onUndo trả về false nếu không hoàn tác được.
// Tham số thứ 3: số mili-giây, hoặc { ms, label, done } để đổi thời gian / chữ trên nút / thông báo sau khi bấm
function showUndoToast(msg, onUndo, opts = 8000) {
  const { ms = 8000, label = '↩ Hoàn tác', done = 'Đã hoàn tác' } = typeof opts === 'number' ? { ms: opts } : opts;
  const el = document.createElement('div');
  el.className = 'toast toast-info';
  const text = document.createElement('span');
  text.textContent = msg;
  const btn = document.createElement('button');
  btn.className = 'btn btn-ghost btn-sm';
  btn.style.cssText = 'margin-left:auto;white-space:nowrap;';
  btn.textContent = label;
  let finished = false;
  const close = () => {
    finished = true;
    el.classList.add('toast-out');
    setTimeout(() => el.remove(), 300);
  };
  btn.addEventListener('click', () => {
    if (finished) return;
    close();
    if (onUndo() !== false) showToast(done, 'success');
  });
  el.append(text, btn);
  document.getElementById('toastContainer').appendChild(el);
  setTimeout(() => { if (!finished) close(); }, ms);
}

// Vẽ lại mọi nơi có thể đang hiển thị dữ liệu vừa được khôi phục
function refreshAfterUndo() {
  if (!document.getElementById('deckDetailModal').classList.contains('hidden') && currentDeckId) {
    renderCardList(currentDeckId, document.getElementById('cardSearchInput').value.trim());
  }
  refreshCurrentView();
}

function showConfirm(title, message) {
  return new Promise(resolve => {
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    openModal('confirmModal');
    document.getElementById('confirmOk').onclick = () => { closeModal('confirmModal'); resolve(true); };
    document.getElementById('confirmCancel').onclick = () => { closeModal('confirmModal'); resolve(false); };
  });
}

// ================================================================
// MODAL MANAGEMENT
// ================================================================
function openModal(id) { document.getElementById(id).classList.remove('hidden'); document.body.style.overflow='hidden'; }
function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
  // Modal chồng nhau (Thêm thẻ nằm trên Chi tiết deck) → chỉ mở khóa cuộn khi không còn modal nào
  document.body.style.overflow = document.querySelector('.modal-overlay:not(.hidden)') ? 'hidden' : '';
  if (id === 'cardModal') stopAudioRecording();
  // Vừa thêm/sửa/xóa thẻ trong deck → cập nhật lại số thẻ, % thuộc ở màn hình phía sau
  if (id === 'deckDetailModal' && (currentView === 'home' || currentView === 'decks')) refreshCurrentView();
}

// Đóng modal – dùng cho nút ✕, click ra ngoài và phím Esc
function dismissModal(id) {
  closeModal(id);
}

// Modal soạn thẻ không đóng khi lỡ click ra ngoài (tránh mất nội dung đang gõ)
const MODALS_KEEP_ON_OUTSIDE_CLICK = new Set(['confirmModal', 'cardModal', 'bulkAddModal', 'mathModal', 'trackerModal']);
document.addEventListener('click', e => {
  if (e.target.classList.contains('modal-overlay') && !MODALS_KEEP_ON_OUTSIDE_CLICK.has(e.target.id)) dismissModal(e.target.id);
});

// ================================================================
// NAVIGATION
// ================================================================
const LAST_VIEW_KEY = 'memoflash_lastView';
let currentView = 'home';

function navigateTo(view) {
  if (!document.getElementById(`view-${view}`)) view = 'home';
  // Lưu note đang edit trước khi rời notes view
  if (currentView === 'notes' && view !== 'notes') {
    try {
      clearTimeout(noteAutoSaveTimer); // Hủy timer cũ
      saveActiveNote(); // Lưu ngay lập tức
    } catch {}
    hideNoteImageBar();
    stopNoteTts();
    setNoteFullscreen(false);
    if (reviewingNoteId) endNoteReview(); // rời trang Ghi chú giữa chừng → thôi ôn (chưa chấm điểm)
  }

  if (view !== 'study') setStudyZen(false);
  document.body.classList.toggle('view-notes-active', view === 'notes');
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  document.getElementById(`view-${view}`).classList.add('active');
  document.getElementById(`nav-${view}`)?.classList.add('active');
  sidebar.classList.remove('mobile-open');
  document.getElementById('sidebarBackdrop')?.classList.add('hidden');
  currentView = view;
  try { localStorage.setItem(LAST_VIEW_KEY, view); } catch {}
  if (view === 'home') renderHome();
  if (view === 'study') renderStudySetup();
  if (view === 'decks') renderDecks();
  if (view === 'notes') renderNotesView();
  if (view === 'settings') renderSettings();
  document.dispatchEvent(new CustomEvent('memoflash:view', { detail: view })); // các module riêng (focus.js) tự vẽ trang của mình
}

document.querySelectorAll('.nav-item[data-view]').forEach(btn =>
  btn.addEventListener('click', () => navigateTo(btn.dataset.view))
);

const sidebar = document.getElementById('sidebar');
const sidebarBackdrop = document.getElementById('sidebarBackdrop');
const SIDEBAR_KEY = 'memoflash_sidebar_collapsed';
if (localStorage.getItem(SIDEBAR_KEY) === '1') {
  sidebar.classList.add('collapsed');
  document.body.classList.add('sidebar-collapsed');
}
document.getElementById('sidebarToggle').addEventListener('click', () => {
  sidebar.classList.toggle('collapsed');
  document.body.classList.toggle('sidebar-collapsed');
  try { localStorage.setItem(SIDEBAR_KEY, sidebar.classList.contains('collapsed') ? '1' : '0'); } catch {}
});
document.getElementById('mobileMenuBtn')?.addEventListener('click', () => {
  const open = !sidebar.classList.contains('mobile-open');
  sidebar.classList.toggle('mobile-open', open);
  sidebarBackdrop?.classList.toggle('hidden', !open);
});
sidebarBackdrop?.addEventListener('click', () => {
  sidebar.classList.remove('mobile-open');
  sidebarBackdrop.classList.add('hidden');
});

// Giao diện Sáng / Tối
const THEME_KEY = 'memoflash_theme';
function applyTheme(theme) {
  const t = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  const ico = document.getElementById('themeToggleIcon');
  const lbl = document.getElementById('themeToggleLabel');
  if (ico) ico.textContent = t === 'light' ? '🌙' : '☀️';
  if (lbl) lbl.textContent = t === 'light' ? 'Chế độ tối' : 'Chế độ sáng';
  document.dispatchEvent(new CustomEvent('memoflash:theme', { detail: t }));
}
window.memoApplyTheme = theme => {
  applyTheme(theme);
  try { localStorage.setItem(THEME_KEY, document.documentElement.dataset.theme); } catch {}
};
applyTheme(localStorage.getItem(THEME_KEY) || 'dark');
document.getElementById('themeToggleBtn')?.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  window.memoApplyTheme(next);
});

document.querySelectorAll('[data-home-goto]').forEach(card => {
  card.addEventListener('click', () => navigateTo(card.dataset.homeGoto));
});

// Phím tắt chuyển nhanh trang (Alt + 1..8; Thời khóa biểu thêm sau nên là Alt+8, không đổi phím cũ)
const ALT_VIEWS = ['home', 'study', 'focus', 'decks', 'notes', 'money', 'settings', 'timetable'];
document.addEventListener('keydown', e => {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (document.querySelector('.modal-overlay:not(.hidden)')) return;
  const idx = Number(e.key) - 1;
  if (idx >= 0 && idx < ALT_VIEWS.length) {
    e.preventDefault();
    navigateTo(ALT_VIEWS[idx]);
  }
});

// ================================================================
// GREETING & STREAK
// ================================================================
function updateGreeting() {
  const h = new Date().getHours();
  document.getElementById('greetingText').textContent =
    h < 5 ? 'Khuya rồi đấy! 🌙' :
    h < 12 ? 'Chào buổi sáng! ☀️' :
    h < 18 ? 'Chào buổi chiều! 🌤️' : 'Chào buổi tối! 🌙';
}

function calculateCurrentStreak() {
  const activity = db.activity || {};
  const today = todayStr();
  let streak = 0;
  let checkDate = today;

  // Nếu hôm nay đã học ít nhất 1 thẻ -> tính chuỗi từ hôm nay
  if ((activity[checkDate] || 0) > 0) {
    streak = 1;
    checkDate = addDays(checkDate, -1);
  } else {
    // Nếu hôm nay chưa học, kiểm tra hôm qua (để duy trì chuỗi cho tới hết ngày hôm nay)
    checkDate = addDays(checkDate, -1);
    if ((activity[checkDate] || 0) > 0) {
      streak = 1;
      checkDate = addDays(checkDate, -1);
    } else {
      return 0;
    }
  }

  // Đếm tiếp các ngày học liên tục trước đó
  while ((activity[checkDate] || 0) > 0) {
    streak++;
    checkDate = addDays(checkDate, -1);
  }

  return streak;
}

function updateStreak() {
  db.streak = calculateCurrentStreak();
  document.getElementById('streakCount').textContent = db.streak || 0;
}

// Không tự lưu – nơi gọi sẽ saveDB() một lần (trước đây mỗi lượt đánh giá lưu toàn bộ dữ liệu 2 lần)
function recordStudyDay() {
  const today = todayStr();
  db.lastStudyDate = today;
  db.streak = calculateCurrentStreak();
  document.getElementById('streakCount').textContent = db.streak || 0;
}

// ================================================================
// HOME VIEW
// ================================================================
const HOME_WD = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
function updateHomeHeroClock() {
  const now = new Date();
  const pad2 = n => String(n).padStart(2, '0');
  const clockEl = document.getElementById('homeLiveClock');
  const dateEl = document.getElementById('homeDatePill');
  if (clockEl) clockEl.textContent = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  if (dateEl) dateEl.textContent = `${HOME_WD[now.getDay()]}, ${now.getDate()} tháng ${now.getMonth() + 1}`;
}
setInterval(() => { if (currentView === 'home') updateHomeHeroClock(); }, 15000);
document.getElementById('homeFocusCtaBtn')?.addEventListener('click', () => navigateTo('focus'));

function renderHome() {
  updateGreeting(); updateStreak(); updateHomeHeroClock();
  const today = todayStr();
  let due = 0, newC = 0;
  db.decks.forEach(d => { const c = getDeckTodayCounts(d.id); due += c.due; newC += c.newC; });
  const dueNotesCount = getDueNotes().length;
  const totalDue = due + dueNotesCount;
  document.getElementById('statDueToday').textContent = totalDue;
  document.getElementById('statNewCards').textContent = newC;
  document.getElementById('statReviewedToday').textContent = db.activity[today] || 0;
  document.getElementById('statTotalDecks').textContent = db.decks.length;
  updateStudyBadge();

  // Render quick focus & today's tasks strip + Hero ring & summary
  renderHomeFocusStrip(totalDue);
  window.renderHomeTimetable?.();

  // Render "Today's review" section
  renderTodayReview();

  const grid = document.getElementById('homeDeckGrid');
  grid.querySelectorAll('.deck-card').forEach(el => el.remove());
  const empty = document.getElementById('homeEmptyState');
  if (db.decks.length === 0) { empty.classList.remove('hidden'); return; }
  empty.classList.add('hidden');
  db.decks.slice(0, 8).forEach(deck => grid.appendChild(createDeckCard(deck)));
  // Trang chủ chỉ hiện 8 deck – trước đây không có dấu hiệu gì là còn deck khác
  if (db.decks.length > 8) {
    const more = document.createElement('div');
    more.className = 'deck-card';
    more.style.cssText = 'display:flex;align-items:center;justify-content:center;font-weight:600;color:var(--text-2);';
    more.textContent = `Xem tất cả ${db.decks.length} deck →`;
    more.addEventListener('click', () => navigateTo('decks'));
    grid.appendChild(more);
  }
}

function renderHomeFocusStrip(dueTotalOverride) {
  const strip = document.getElementById('homeFocusStrip');
  const fSum = window.focusApi?.getTodaySummary?.();
  const tasks = window.focusPlanApi?.getTodayTasks?.() || [];
  const pending = tasks.filter(t => !t.done);
  const doneCount = tasks.length - pending.length;

  const fmtMinShort = sec => window.focusApi?.fmtDur ? window.focusApi.fmtDur(sec) : `${Math.round(sec / 60)}p`;
  const todaySec = fSum ? fSum.todaySec : 0;
  const goalSec = fSum ? fSum.goalSec : 7200;
  const pct = goalSec > 0 ? Math.min(100, Math.round((todaySec / goalSec) * 100)) : 0;

  // Cập nhật vòng tròn mục tiêu + phụ đề trên Hero Banner
  const ringFg = document.getElementById('homeHeroRingFg');
  if (ringFg) {
    const C = 2 * Math.PI * 42;
    ringFg.style.strokeDasharray = C.toFixed(2);
    ringFg.style.strokeDashoffset = (C * (1 - pct / 100)).toFixed(2);
    ringFg.classList.toggle('done', pct >= 100);
  }
  const heroPct = document.getElementById('homeHeroPct');
  if (heroPct) heroPct.textContent = `${pct}%`;
  const heroTxt = document.getElementById('homeHeroFocusText');
  if (heroTxt) heroTxt.textContent = fmtMinShort(todaySec);

  const heroSub = document.getElementById('homeHeroSub');
  if (heroSub) {
    let dueCount = dueTotalOverride;
    if (dueCount === undefined) {
      let dSum = 0;
      db.decks.forEach(d => { const c = getDeckTodayCounts(d.id); dSum += c.due + c.newC; });
      dueCount = dSum + getDueNotes().length;
    }
    const parts = [];
    if (dueCount > 0) parts.push(`${dueCount} mục cần ôn`);
    if (pending.length > 0) parts.push(`${pending.length} việc hôm nay`);
    heroSub.textContent = parts.length
      ? `Hôm nay còn ${parts.join(' và ')} — bắt đầu một phiên tập trung ngay nhé.`
      : 'Tuyệt vời! Bạn đã hoàn thành gọn gàng các mục cần ôn hôm nay.';
  }

  if (!strip) return;
  if (!fSum && !window.focusPlanApi) { strip.innerHTML = ''; return; }

  const statusText = fSum?.running
    ? `Đang ${fSum.phase === 'focus' ? 'tập trung' : 'giải lao'}${fSum.label ? ` · ${escHtml(fSum.label)}` : ''}`
    : fSum?.inSession ? 'Đang tạm dừng phiên' : 'Chưa bấm giờ';

  const tToday = todayStr();
  const homeDueBadge = deadline => {
    if (!deadline) return '';
    const diff = Math.round((new Date(deadline + 'T00:00:00') - new Date(tToday + 'T00:00:00')) / 864e5);
    if (diff < 0) return `<small class="home-due-tag overdue">Quá hạn ${-diff}n</small>`;
    if (diff === 0) return '<small class="home-due-tag today">Hôm nay</small>';
    if (diff === 1) return '<small class="home-due-tag soon">Ngày mai</small>';
    const [, mm, dd] = deadline.split('-');
    return `<small class="home-due-tag normal">${Number(dd)}/${Number(mm)}</small>`;
  };
  const taskHtml = pending.length
    ? pending.slice(0, 4).map(t => `<label class="home-task-row">
        <input type="checkbox" data-home-task="${escHtml(t.id)}" />
        ${t.priority ? `<i class="home-prio-dot p-${escHtml(t.priority)}" title="Ưu tiên"></i>` : ''}
        <span>${escHtml(t.text)}</span>
        ${t.daily ? '<small class="home-daily-tag" title="Lặp lại hàng ngày">🔁 Hàng ngày</small>' : homeDueBadge(t.deadline)}
        ${t.subject ? `<small>${escHtml(t.subject)}</small>` : ''}
      </label>`).join('') + (pending.length > 4 ? `<div class="home-task-more">+${pending.length - 4} việc nữa…</div>` : '')
    : `<p class="home-focus-empty">${tasks.length ? `🎉 Đã hoàn thành ${doneCount}/${tasks.length} việc hôm nay!` : 'Chưa có việc nào cho hôm nay.'}</p>`;

  strip.innerHTML = `
    <div class="home-focus-card">
      <div class="home-focus-head">
        <span>⏱️ Tập trung hôm nay</span>
        <button type="button" class="btn btn-ghost btn-xs" id="homeOpenFocusBtn">Mở Góc học tập →</button>
      </div>
      <div class="home-focus-main">
        <b>${fmtMinShort(todaySec)}</b>
        <span>/ ${fmtMinShort(goalSec)} mục tiêu (${pct}%)</span>
      </div>
      <div class="home-focus-bar"><div class="${pct >= 100 ? 'done' : ''}" style="width:${pct}%"></div></div>
      <div class="home-focus-status${fSum?.running ? ' running' : ''}">${statusText}</div>
    </div>
    <div class="home-focus-card">
      <div class="home-focus-head">
        <span>🗓️ Kế hoạch hôm nay${pending.length ? ` (${pending.length} còn lại)` : ''}</span>
        <button type="button" class="btn btn-ghost btn-xs" id="homeOpenPlanBtn">+ Quản lý</button>
      </div>
      <div class="home-task-list">${taskHtml}</div>
    </div>
  `;

  strip.querySelector('#homeOpenFocusBtn')?.addEventListener('click', () => navigateTo('focus'));
  strip.querySelector('#homeOpenPlanBtn')?.addEventListener('click', () => navigateTo('focus'));
  strip.querySelectorAll('[data-home-task]').forEach(cb => {
    cb.addEventListener('change', () => {
      window.focusPlanApi?.toggleTask(cb.dataset.homeTask);
    });
  });
}

document.addEventListener('memoflash:focus-changed', () => { if (currentView === 'home') renderHomeFocusStrip(); });
document.addEventListener('memoflash:ready', () => { if (currentView === 'home') renderHomeFocusStrip(); });

// ================================================================
// TODAY'S REVIEW (HOME)
// ================================================================
function isNoteDue(note) {
  // Ghi chú nháp (đã tắt "Ôn tập") không bao giờ vào danh sách cần ôn.
  // Ghi chú chỉ viết tay có content rỗng → phải hỏi noteHasContent, không được xét riêng note.content
  if (!note || note.noReview || !noteHasContent(note)) return false;
  const t = todayStr();
  return !note.dueDate || note.dueDate <= t;
}

function getDueNotes() {
  return db.notes.filter(n => isNoteDue(n));
}

function renderTodayReview() {
  const section = document.getElementById('todayReviewSection');
  const list = document.getElementById('todayReviewList');
  list.innerHTML = '';

  const items = [];

  // Decks with due cards
  db.decks.forEach(deck => {
    const { due: dueCount, newC: newCount } = getDeckTodayCounts(deck.id);
    const total = dueCount + newCount;
    if (total > 0) {
      items.push({
        type: 'deck',
        id: deck.id,
        name: deck.name,
        icon: deck.emoji || '🃏',
        detail: `${dueCount} cần ôn · ${newCount} mới`,
        count: total,
        deck,
      });
    }
  });

  // Notes due for review
  const dueNotes = getDueNotes();
  dueNotes.forEach(note => {
    const isNew = !note.dueDate;
    items.push({
      type: 'note',
      id: note.id,
      name: note.title || 'Chưa có tiêu đề',
      icon: '📝',
      detail: isNew ? 'Chưa ôn lần nào' : `Đến hạn ôn lại · đã ôn ${note.totalReviews || 0} lần`,
      count: isNew ? 'Mới' : 'Ôn',
      note,
    });
  });

  if (items.length === 0) {
    section.classList.add('hidden');
    return;
  }

  section.classList.remove('hidden');

  items.forEach(item => {
    const el = document.createElement('div');
    el.className = 'today-review-item';
    el.innerHTML = `
      <span class="today-review-icon">${escHtml(item.icon)}</span>
      <div class="today-review-info">
        <div class="today-review-name">${escHtml(item.name)}</div>
        <div class="today-review-detail">${item.detail}</div>
      </div>
      <span class="today-review-badge ${item.type === 'note' ? 'note-badge' : ''}">${item.count}</span>
      <button class="today-review-action ${item.type === 'note' ? 'note-action' : ''}">${item.type === 'deck' ? '🧠 Học' : '📖 Ôn'}</button>
    `;

    const actionBtn = el.querySelector('.today-review-action');
    if (item.type === 'deck') {
      const launchDeckStudy = () => {
        navigateTo('study');
        goToModeSelect([item.id]);
      };
      actionBtn.addEventListener('click', e => {
        e.stopPropagation();
        launchDeckStudy();
      });
      el.addEventListener('click', launchDeckStudy);
    } else {
      actionBtn.addEventListener('click', e => {
        e.stopPropagation();
        openNoteReview(item.id);
      });
      el.addEventListener('click', () => openNoteReview(item.id));
    }

    list.appendChild(el);
  });
}

// ================================================================
// NOTE REVIEW (SPACED REPETITION)
// ================================================================
let reviewingNoteId = null;
let noteReviewReturnView = null; // bấm "Ôn" từ Học ngay / Trang chủ → chấm xong quay lại đó

// Ôn ghi chú ngay trên trang Ghi chú khổ lớn (đủ công cụ, chia trang như lúc soạn), thanh chấm điểm ở đáy trang.
// (Trước đây mở trong 1 khung nhỏ giữa màn hình, đọc ghi chú dài nhiều ảnh rất chật)
function openNoteReview(noteId) {
  const note = db.notes.find(n => n.id === noteId);
  if (!note) return;
  noteReviewReturnView = currentView === 'notes' ? null : currentView;
  reviewingNoteId = noteId;
  if (currentView !== 'notes' || activeNoteId !== noteId) {
    if (currentView === 'notes') { clearTimeout(noteAutoSaveTimer); saveActiveNote(); }
    activeNoteId = noteId;
    navigateTo('notes');
    const wrapper = document.getElementById('notePaperWrapper');
    if (wrapper) wrapper.scrollTop = 0; // ôn từ đầu bài
  }
  const like = { repetitions: note.repetitions || 0, interval: note.interval || 1, easeFactor: note.easeFactor || 2.5, dueDate: note.dueDate };
  [['noteRatingAgainNext', 1], ['noteRatingHardNext', 2], ['noteRatingGoodNext', 3], ['noteRatingEasyNext', 4]].forEach(([id, r]) => {
    const el = document.getElementById(id);
    if (el) el.textContent = previewInterval(like, r);
  });
  const bar = document.getElementById('noteReviewBar');
  bar?.classList.remove('hidden');
  // Đẩy thông báo lên trên thanh chấm điểm (thanh có thể xuống 2 dòng khi màn hình hẹp) → không che nút
  if (bar) document.body.style.setProperty('--review-bar-space', `${Math.round(window.innerHeight - bar.getBoundingClientRect().top + 12)}px`);
  document.body.classList.add('note-reviewing');
}

function endNoteReview() {
  reviewingNoteId = null;
  noteReviewReturnView = null;
  document.getElementById('noteReviewBar')?.classList.add('hidden');
  document.body.classList.remove('note-reviewing');
}

function reviewNote(rating) {
  if (!reviewingNoteId) return;
  const note = db.notes.find(n => n.id === reviewingNoteId);
  if (!note) return;
  // Lưu luôn những gì vừa sửa trong lúc ôn
  if (currentView === 'notes' && activeNoteId === note.id) { clearTimeout(noteAutoSaveTimer); saveActiveNote(); }

  const isSameDayExtra = (note.dueDate && note.dueDate > todayStr());
  // Apply SM-2 algorithm (reuse same logic as flashcards)
  const updated = sm2Review({
    repetitions: note.repetitions || 0,
    interval: note.interval || 1,
    easeFactor: note.easeFactor || 2.5,
    dueDate: note.dueDate,
  }, rating, isSameDayExtra);

  note.repetitions = updated.repetitions;
  note.interval = updated.interval;
  note.easeFactor = updated.easeFactor;
  note.dueDate = updated.dueDate;
  note.state = updated.state;
  note.totalReviews = (note.totalReviews || 0) + 1;

  const today = todayStr();
  db.activity[today] = (db.activity[today] || 0) + 1;
  db.reviews.push({ noteId: note.id, date: today, rating, type: 'note' });
  recordStudyDay();

  saveDB();
  const back = noteReviewReturnView;
  endNoteReview();

  const nextInterval = formatInterval(updated.interval);
  showToast(isSameDayExtra && rating > 1 ? 'Đã ôn tập củng cố ghi chú!' : `Đã ôn! Lần tiếp: ${nextInterval}`, 'success');

  if (back) navigateTo(back); // về Học ngay / Trang chủ – danh sách cần ôn đã cập nhật
  // Trước đây không cập nhật số trên menu "Học ngay" (vẫn báo còn ghi chú cần ôn)
  refreshAfterNoteReview();
}

// Note review rating buttons
document.querySelectorAll('[data-note-rating]').forEach(btn => {
  btn.addEventListener('click', () => {
    reviewNote(parseInt(btn.dataset.noteRating));
  });
});

// Thoát ôn tập (không chấm điểm): ẩn thanh chấm điểm, vẫn ở lại ghi chú
document.getElementById('noteReviewExitBtn')?.addEventListener('click', endNoteReview);

// ================================================================
// FOLDER SYSTEM
// ================================================================
let selectedFolderId = '__all__'; // '__all__' | '__none__' | folderId
const expandedFolderIds = new Set(); // thư mục đang mở trong cây (cây được vẽ lại sau mỗi lần bấm)
let lastTreeSelection = '__all__';

function getDescendantFolderIds(folderId, seen = new Set()) {
  if (seen.has(folderId)) return []; // chặn vòng lặp cha-con
  seen.add(folderId);
  const ids = [folderId];
  db.folders.filter(f => f.parentId === folderId).forEach(f => ids.push(...getDescendantFolderIds(f.id, seen)));
  return ids;
}

// Tách thư mục Thư viện (Deck) và thư mục Ghi chú (Note): thư mục chỉ chứa ghi chú không hiện ở Thư viện và ngược lại
function folderContentCounts(folderId) {
  const ids = new Set(getDescendantFolderIds(folderId));
  return {
    decks: db.decks.filter(d => ids.has(d.folderId)).length,
    notes: db.notes.filter(n => ids.has(n.folderId)).length,
  };
}
function isDeckFolder(folder) {
  if (!folder) return false;
  const { decks, notes } = folderContentCounts(folder.id);
  if (folder.scope === 'deck') return true;
  if (folder.scope === 'note') return decks > 0;
  return decks > 0 || notes === 0;
}
function isNoteFolder(folder) {
  if (!folder) return false;
  const { decks, notes } = folderContentCounts(folder.id);
  if (folder.scope === 'note') return true;
  if (folder.scope === 'deck') return notes > 0;
  return notes > 0 || decks === 0;
}

function getDecksInView(folderId) {
  if (folderId === '__all__') return db.decks;
  if (folderId === '__none__') return db.decks.filter(d => !d.folderId);
  const ids = getDescendantFolderIds(folderId);
  return db.decks.filter(d => ids.includes(d.folderId));
}

function buildBreadcrumb(folderId) {
  if (folderId === '__all__') return [{ label: '📚 Tất cả', id: '__all__' }];
  if (folderId === '__none__') return [{ label: '📚 Tất cả', id: '__all__' }, { label: '📂 Chưa phân loại', id: '__none__' }];
  const crumbs = [];
  const visited = new Set();
  let cur = folderId;
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    const folder = db.folders.find(f => f.id === cur);
    if (!folder) break;
    crumbs.unshift({ label: `${folder.emoji || '📁'} ${folder.name}`, id: folder.id });
    cur = folder.parentId;
  }
  crumbs.unshift({ label: '📚 Tất cả', id: '__all__' });
  return crumbs;
}

function renderDecks() {
  renderFolderTree();
  renderDeckGrid();
}

function renderFolderTree() {
  const tree = document.getElementById('folderTree');
  tree.innerHTML = '';

  if (selectedFolderId !== '__all__' && selectedFolderId !== '__none__') {
    const selFolder = db.folders.find(f => f.id === selectedFolderId);
    if (!selFolder || !isDeckFolder(selFolder)) selectedFolderId = '__all__';
  }
  // Vừa chọn thư mục khác → mở các thư mục cha để luôn thấy thư mục đang chọn
  if (selectedFolderId !== lastTreeSelection) {
    lastTreeSelection = selectedFolderId;
    buildBreadcrumb(selectedFolderId).slice(0, -1).forEach(c => expandedFolderIds.add(c.id));
  }

  // "All" entry
  const allEl = makeFolderTreeItem({
    id: '__all__', emoji: '📚', name: 'Tất cả',
    count: db.decks.length, isSpecial: true,
  });
  tree.appendChild(allEl);

  // Root folders (chỉ hiện thư mục của Thư viện / Deck)
  const rootFolders = db.folders.filter(f => !f.parentId && isDeckFolder(f));
  if (rootFolders.length > 0) {
    const div = document.createElement('div');
    div.className = 'folder-tree-divider'; tree.appendChild(div);
    rootFolders.forEach(f => tree.appendChild(renderFolderTreeNode(f)));
  }

  // Uncategorized
  const uncat = db.decks.filter(d => !d.folderId).length;
  if (uncat > 0) {
    const div = document.createElement('div');
    div.className = 'folder-tree-divider'; tree.appendChild(div);
    const uncatEl = makeFolderTreeItem({
      id: '__none__', emoji: '📂', name: 'Chưa phân loại',
      count: uncat, isSpecial: true,
    });
    tree.appendChild(uncatEl);
  }
}

function renderFolderTreeNode(folder, depth = 0) {
  const children = db.folders.filter(f => f.parentId === folder.id && isDeckFolder(f));
  const totalDecks = folderContentCounts(folder.id).decks;

  const wrapper = document.createElement('div');
  wrapper.className = 'folder-tree-item';

  const row = document.createElement('div');
  row.className = 'folder-item-row';
  if (selectedFolderId === folder.id) row.classList.add('selected');

  const toggle = document.createElement('span');
  toggle.className = `folder-item-toggle ${children.length ? '' : 'leaf'}`;
  toggle.textContent = '▶';
  let expanded = expandedFolderIds.has(folder.id);
  toggle.classList.toggle('expanded', expanded);

  const emoji = document.createElement('span');
  emoji.className = 'folder-item-emoji';
  emoji.textContent = folder.emoji || '📁';

  const name = document.createElement('span');
  name.className = 'folder-item-name';
  name.textContent = folder.name;

  const count = document.createElement('span');
  count.className = 'folder-item-count';
  count.textContent = totalDecks > 0 ? totalDecks : '';

  const actions = document.createElement('div');
  actions.className = 'folder-item-actions';

  const addSubBtn = document.createElement('button');
  addSubBtn.textContent = '+'; addSubBtn.title = 'Thêm thư mục con';
  addSubBtn.addEventListener('click', e => { e.stopPropagation(); openFolderModal(null, folder.id, 'deck'); });

  const editBtn = document.createElement('button');
  editBtn.textContent = '✏️'; editBtn.title = 'Sửa';
  editBtn.addEventListener('click', e => { e.stopPropagation(); openFolderModal(folder.id, null, 'deck'); });

  const delBtn = document.createElement('button');
  delBtn.textContent = '🗑️'; delBtn.title = 'Xóa'; delBtn.className = 'del';
  delBtn.addEventListener('click', async e => {
    e.stopPropagation();
    const ok = await showConfirm('Xóa thư mục', `Xóa thư mục "${folder.name}"? Deck và ghi chú bên trong sẽ được chuyển ra ngoài.`);
    if (!ok) return;
    // Move decks to parent or root
    db.decks.filter(d => d.folderId === folder.id).forEach(d => d.folderId = folder.parentId || null);
    // Ghi chú cũng chuyển ra ngoài (trước đây bị "mồ côi": không hiện trong bộ lọc thư mục nào)
    db.notes.filter(n => n.folderId === folder.id).forEach(n => n.folderId = folder.parentId || '');
    // Move subfolders to parent
    db.folders.filter(f => f.parentId === folder.id).forEach(f => f.parentId = folder.parentId || null);
    db.folders = db.folders.filter(f => f.id !== folder.id);
    if (selectedFolderId === folder.id) selectedFolderId = folder.parentId || '__all__';
    saveDB(); renderDecks(); showToast('Đã xóa thư mục', 'success');
  });

  actions.appendChild(addSubBtn); actions.appendChild(editBtn); actions.appendChild(delBtn);
  row.appendChild(toggle); row.appendChild(emoji); row.appendChild(name); row.appendChild(count); row.appendChild(actions);

  // Children container
  const childrenEl = document.createElement('div');
  childrenEl.className = `folder-children${expanded ? '' : ' collapsed'}`;
  children.forEach(child => childrenEl.appendChild(renderFolderTreeNode(child, depth + 1)));

  toggle.addEventListener('click', e => {
    e.stopPropagation();
    expanded = !expanded;
    if (expanded) expandedFolderIds.add(folder.id); else expandedFolderIds.delete(folder.id);
    childrenEl.classList.toggle('collapsed', !expanded);
    toggle.classList.toggle('expanded', expanded);
  });

  row.addEventListener('click', () => {
    selectedFolderId = folder.id;
    renderFolderTree(); renderDeckGrid();
  });

  wrapper.appendChild(row);
  if (children.length) wrapper.appendChild(childrenEl);
  return wrapper;
}

function makeFolderTreeItem({ id, emoji, name, count, isSpecial }) {
  const row = document.createElement('div');
  row.className = 'folder-item-row';
  if (selectedFolderId === id) row.classList.add('selected');

  const toggle = document.createElement('span');
  toggle.className = 'folder-item-toggle leaf';
  toggle.textContent = '▶';

  const emojiEl = document.createElement('span');
  emojiEl.className = 'folder-item-emoji';
  emojiEl.textContent = emoji;

  const nameEl = document.createElement('span');
  nameEl.className = 'folder-item-name';
  nameEl.textContent = name;

  const countEl = document.createElement('span');
  countEl.className = 'folder-item-count';
  countEl.textContent = count > 0 ? count : '';

  row.appendChild(toggle); row.appendChild(emojiEl); row.appendChild(nameEl); row.appendChild(countEl);
  row.addEventListener('click', () => { selectedFolderId = id; renderFolderTree(); renderDeckGrid(); });

  const wrapper = document.createElement('div');
  wrapper.className = 'folder-tree-item';
  wrapper.appendChild(row);
  return wrapper;
}

let deckSearchQuery = '';
let deckSortMode = 'default';
document.getElementById('deckSearchInput')?.addEventListener('input', e => {
  deckSearchQuery = searchKey(e.target.value.trim());
  renderDeckGrid();
});
document.getElementById('deckSortSelect')?.addEventListener('change', e => {
  deckSortMode = e.target.value || 'default';
  renderDeckGrid();
});

function renderDeckGrid() {
  const allDecks = getDecksInView(selectedFolderId);
  let decks = deckSearchQuery
    ? allDecks.filter(d =>
        searchKey(d.name).includes(deckSearchQuery) ||
        searchKey(d.desc).includes(deckSearchQuery)
      )
    : [...allDecks];
  if (deckSortMode === 'due') {
    decks.sort((a, b) => {
      const ca = getDeckTodayCounts(a.id), cb = getDeckTodayCounts(b.id);
      return (cb.due + cb.newC) - (ca.due + ca.newC);
    });
  } else if (deckSortMode === 'name') {
    decks.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'vi'));
  } else if (deckSortMode === 'progress') {
    const pctOf = d => {
      const cards = db.cards.filter(c => c.deckId === d.id);
      return cards.length ? cards.filter(c => c.state === 'review').length / cards.length : 1;
    };
    decks.sort((a, b) => pctOf(a) - pctOf(b));
  }
  const grid = document.getElementById('deckGrid');
  grid.innerHTML = '';

  // Breadcrumb
  const bc = document.getElementById('deckBreadcrumb');
  bc.innerHTML = '';
  buildBreadcrumb(selectedFolderId).forEach((item, i, arr) => {
    const span = document.createElement('span');
    span.className = `breadcrumb-item${i === arr.length-1 ? ' current' : ''}`;
    span.textContent = item.label;
    if (i < arr.length-1) span.addEventListener('click', () => { selectedFolderId = item.id; renderDecks(); });
    bc.appendChild(span);
    if (i < arr.length-1) {
      const sep = document.createElement('span'); sep.className = 'breadcrumb-sep'; sep.textContent = '/'; bc.appendChild(sep);
    }
  });

  if (decks.length === 0) {
    const msg = deckSearchQuery ? 'Không tìm thấy deck nào khớp với từ khóa.' : 'Chưa có deck nào ở đây.';
    grid.innerHTML = `<div class="empty-state"><div class="empty-icon">${deckSearchQuery ? '🔍' : '📭'}</div><p>${msg}</p></div>`;
    return;
  }
  decks.forEach(deck => grid.appendChild(createDeckCard(deck)));
}

function createDeckCard(deck) {
  const cards = db.cards.filter(c => c.deckId === deck.id);
  const todayCounts = getDeckTodayCounts(deck.id);
  const due = todayCounts.due + todayCounts.newC;
  const learned = cards.filter(c => c.state === 'review').length;
  const pct = cards.length > 0 ? Math.round((learned / cards.length) * 100) : 0;

  const el = document.createElement('div');
  el.className = 'deck-card';
  el.style.setProperty('--deck-color', deck.color || '#6C63FF');
  el.dataset.deckId = deck.id;
  el.innerHTML = `
    <div class="deck-card-top">
      <span class="deck-emoji">${escHtml(deck.emoji || '📚')}</span>
      <span class="deck-due-badge">${due > 0 ? `${due} cần ôn` : ''}</span>
    </div>
    <div class="deck-name">${escHtml(deck.name)}</div>
    <div class="deck-desc">${escHtml(deck.desc || '')}</div>
    <div class="deck-meta"><span>${cards.length} thẻ</span><span>${pct}% thuộc</span></div>
    <div class="deck-progress-bar-wrap"><div class="deck-progress-fill" style="width:${pct}%"></div></div>
  `;
  el.addEventListener('click', () => openDeckDetail(deck.id));
  return el;
}

// ================================================================
// FOLDER MODAL
// ================================================================
let editingFolderId = null;
let folderSelectedColor = '#6C63FF';
let folderSelectedEmoji = '📁';
let folderPresetParentId = null;
let folderModalScope = 'deck';

function openFolderModal(folderId = null, presetParentId = null, scope = null) {
  editingFolderId = folderId;
  folderPresetParentId = presetParentId;
  const folder = folderId ? db.folders.find(f => f.id === folderId) : null;
  folderModalScope = scope || folder?.scope || (currentView === 'notes' ? 'note' : 'deck');

  document.getElementById('folderModalTitle').textContent = folder ? 'Sửa thư mục' : 'Tạo thư mục mới';
  document.getElementById('folderModalSave').textContent = folder ? 'Lưu' : 'Tạo thư mục';
  document.getElementById('folderNameInput').value = folder?.name || '';

  folderSelectedColor = folder?.color || '#6C63FF';
  folderSelectedEmoji = folder?.emoji || '📁';
  updatePickerSelection('folderColorPicker', folderSelectedColor, 'color');
  updatePickerSelection('folderEmojiPicker', folderSelectedEmoji, 'emoji');

  // Populate parent select – không cho chọn chính nó hoặc thư mục con của nó làm cha (tạo vòng lặp → treo app)
  const select = document.getElementById('folderParentSelect');
  select.innerHTML = '<option value="">— Gốc —</option>';
  const blocked = new Set(folderId ? getDescendantFolderIds(folderId) : []);
  db.folders.filter(f => !blocked.has(f.id) && (
    f.id === folder?.parentId || f.id === presetParentId ||
    (folderModalScope === 'note' ? isNoteFolder(f) : isDeckFolder(f))
  )).forEach(f => {
    const opt = document.createElement('option');
    opt.value = f.id; opt.textContent = `${f.emoji || '📁'} ${f.name}`;
    if (folder?.parentId === f.id || presetParentId === f.id) opt.selected = true;
    select.appendChild(opt);
  });

  openModal('folderModal');
  setTimeout(() => document.getElementById('folderNameInput').focus(), 100);
}

function saveFolder() {
  const name = document.getElementById('folderNameInput').value.trim();
  if (!name) { showToast('Vui lòng nhập tên thư mục', 'warning'); return; }
  const parentId = document.getElementById('folderParentSelect').value || null;
  if (editingFolderId && parentId && getDescendantFolderIds(editingFolderId).includes(parentId)) {
    showToast('Không thể chuyển thư mục vào bên trong chính nó', 'warning');
    return;
  }

  if (editingFolderId) {
    const folder = db.folders.find(f => f.id === editingFolderId);
    if (folder) {
      Object.assign(folder, {
        name, parentId, color: folderSelectedColor, emoji: folderSelectedEmoji,
        scope: folder.scope || folderModalScope,
      });
    }
    showToast('Đã cập nhật thư mục', 'success');
  } else {
    db.folders.push({ id: uid(), name, parentId, scope: folderModalScope, color: folderSelectedColor, emoji: folderSelectedEmoji, createdAt: new Date().toISOString() });
    if (parentId) expandedFolderIds.add(parentId); // để thấy ngay thư mục con vừa tạo
    showToast('Đã tạo thư mục!', 'success');
  }

  saveDB(); closeModal('folderModal'); renderDecks();
  if (currentView === 'notes') renderNotesView();
}

document.getElementById('folderModalSave').addEventListener('click', saveFolder);
document.getElementById('folderModalCancel').addEventListener('click', () => closeModal('folderModal'));
document.getElementById('folderModalClose').addEventListener('click', () => closeModal('folderModal'));
document.getElementById('createFolderBtn').addEventListener('click', () => openFolderModal(null, null, 'deck'));
document.getElementById('folderNameInput').addEventListener('keydown', e => { if (e.key === 'Enter') saveFolder(); });

document.getElementById('folderColorPicker').addEventListener('click', e => {
  const btn = e.target.closest('.color-option');
  if (!btn) return;
  folderSelectedColor = btn.dataset.color;
  updatePickerSelection('folderColorPicker', folderSelectedColor, 'color');
});
document.getElementById('folderEmojiPicker').addEventListener('click', e => {
  const btn = e.target.closest('.emoji-option');
  if (!btn) return;
  folderSelectedEmoji = btn.dataset.emoji;
  updatePickerSelection('folderEmojiPicker', folderSelectedEmoji, 'emoji');
});

// ================================================================
// DECK MODAL
// ================================================================
let editingDeckId = null;
let deckSelectedColor = '#6C63FF';
let deckSelectedEmoji = '📚';

function updatePickerSelection(pickerId, value, type) {
  const attr = type === 'color' ? 'data-color' : 'data-emoji';
  document.querySelectorAll(`#${pickerId} .${type === 'color' ? 'color' : 'emoji'}-option`).forEach(btn => {
    btn.classList.toggle('selected', btn.getAttribute(attr) === value);
  });
}

function openDeckModal(deckId = null) {
  editingDeckId = deckId;
  const deck = deckId ? db.decks.find(d => d.id === deckId) : null;

  document.getElementById('deckModalTitle').textContent = deck ? 'Chỉnh sửa Deck' : 'Tạo Deck mới';
  document.getElementById('deckModalSave').textContent = deck ? 'Lưu' : 'Tạo Deck';
  document.getElementById('deckNameInput').value = deck?.name || '';
  document.getElementById('deckDescInput').value = deck?.desc || '';

  deckSelectedColor = deck?.color || '#6C63FF';
  deckSelectedEmoji = deck?.emoji || '📚';
  updatePickerSelection('deckColorPicker', deckSelectedColor, 'color');
  updatePickerSelection('deckEmojiPicker', deckSelectedEmoji, 'emoji');

  // Populate folder select (chỉ thư mục của Thư viện / Deck)
  const sel = document.getElementById('deckFolderSelect');
  sel.innerHTML = '<option value="">— Không có thư mục —</option>';
  db.folders.filter(f => isDeckFolder(f) || deck?.folderId === f.id).forEach(f => {
    const opt = document.createElement('option');
    opt.value = f.id; opt.textContent = `${f.emoji || '📁'} ${f.name}`;
    if (deck?.folderId === f.id) opt.selected = true;
    // If currently in a folder view, pre-select
    if (!deck && selectedFolderId && selectedFolderId !== '__all__' && selectedFolderId !== '__none__' && f.id === selectedFolderId) opt.selected = true;
    sel.appendChild(opt);
  });

  openModal('deckModal');
  setTimeout(() => document.getElementById('deckNameInput').focus(), 100);
}

function saveDeck() {
  const name = document.getElementById('deckNameInput').value.trim();
  if (!name) { showToast('Vui lòng nhập tên Deck', 'warning'); return; }
  const folderId = document.getElementById('deckFolderSelect').value || null;

  if (editingDeckId) {
    const deck = db.decks.find(d => d.id === editingDeckId);
    if (deck) Object.assign(deck, { name, desc: document.getElementById('deckDescInput').value.trim(), color: deckSelectedColor, emoji: deckSelectedEmoji, folderId });
    showToast('Đã cập nhật Deck', 'success');
  } else {
    db.decks.push({ id: uid(), name, desc: document.getElementById('deckDescInput').value.trim(), color: deckSelectedColor, emoji: deckSelectedEmoji, folderId, createdAt: new Date().toISOString() });
    showToast('Đã tạo Deck mới!', 'success');
  }

  saveDB(); closeModal('deckModal');
  if (currentView === 'home') renderHome();
  else renderDecks();
}

document.getElementById('deckModalSave').addEventListener('click', saveDeck);
document.getElementById('deckModalCancel').addEventListener('click', () => closeModal('deckModal'));
document.getElementById('deckModalClose').addEventListener('click', () => closeModal('deckModal'));
document.getElementById('createDeckBtn').addEventListener('click', () => openDeckModal());
document.getElementById('createDeckBtnHome').addEventListener('click', () => openDeckModal());
document.getElementById('createFirstDeckBtn').addEventListener('click', () => openDeckModal());
document.getElementById('quickStudyBtn').addEventListener('click', () => navigateTo('study'));
document.getElementById('deckNameInput').addEventListener('keydown', e => { if (e.key === 'Enter') saveDeck(); });

document.getElementById('deckColorPicker').addEventListener('click', e => {
  const btn = e.target.closest('.color-option'); if (!btn) return;
  deckSelectedColor = btn.dataset.color;
  updatePickerSelection('deckColorPicker', deckSelectedColor, 'color');
});
document.getElementById('deckEmojiPicker').addEventListener('click', e => {
  const btn = e.target.closest('.emoji-option'); if (!btn) return;
  deckSelectedEmoji = btn.dataset.emoji;
  updatePickerSelection('deckEmojiPicker', deckSelectedEmoji, 'emoji');
});

// ================================================================
// DECK DETAIL MODAL
// ================================================================
let currentDeckId = null;

let cardStarFilterOnly = false;
function openDeckDetail(deckId) {
  currentDeckId = deckId;
  cardStarFilterOnly = false;
  document.getElementById('cardStarFilterBtn')?.classList.remove('active');
  const deck = db.decks.find(d => d.id === deckId);
  if (!deck) return;
  document.getElementById('deckDetailEmoji').textContent = deck.emoji || '📚';
  document.getElementById('deckDetailName').textContent = deck.name;
  // Ô tìm kiếm còn chữ của deck trước nhưng danh sách lại không lọc → lệch nhau
  document.getElementById('cardSearchInput').value = '';
  renderCardList(deckId);
  openModal('deckDetailModal');
}

function updateStarredDeckBtn(deckId) {
  const btn = document.getElementById('studyStarredDeckBtn');
  if (!btn) return;
  const count = db.cards.filter(c => c.deckId === deckId && c.starred).length;
  btn.classList.toggle('hidden', count === 0);
  btn.textContent = `⭐ Học thẻ đánh dấu (${count})`;
}

function renderCardList(deckId, search = '') {
  const cardList = document.getElementById('cardList');
  let cards = db.cards.filter(c => c.deckId === deckId);
  updateStarredDeckBtn(deckId);
  if (cardStarFilterOnly) {
    cards = cards.filter(c => c.starred);
  }
  if (search) {
    const q = searchKey(search);
    cards = cards.filter(c => searchKey(c.front).includes(q) || searchKey(c.back).includes(q) || searchKey(c.example).includes(q) || (c.tags||[]).some(t => searchKey(t).includes(q)));
  }
  if (cards.length === 0) {
    cardList.innerHTML = `<div class="empty-state" style="padding:2rem"><div class="empty-icon">${cardStarFilterOnly ? '⭐' : '🃏'}</div><p>${cardStarFilterOnly ? 'Chưa có thẻ nào được đánh dấu sao' : search ? 'Không tìm thấy thẻ nào' : 'Chưa có thẻ nào'}</p></div>`;
    return;
  }
  cardList.innerHTML = '';
  cards.forEach(card => cardList.appendChild(createCardListItem(card)));
}

function createCardListItem(card) {
  const el = document.createElement('div');
  el.className = 'card-item';
  const today = todayStr();
  const dueStr = card.dueDate ? (card.dueDate <= today ? '<span style="color:var(--accent-green)">Cần ôn</span>' : `Ôn: ${card.dueDate}`) : '<span style="color:var(--text-3)">Mới</span>';
  const tags = (card.tags||[]).map(t => `<span class="card-tag">${escHtml(t)}</span>`).join('');
  const hasAudio = card.hasAudio !== false;
  el.innerHTML = `
    <div class="card-item-content">
      <div class="card-item-front">
        ${card.frontImage ? '🖼️ ' : ''}
        ${hasAudio ? `<button class="card-speak-btn" title="Nhấn để nghe phát âm" type="button">🔊</button>` : ''}
        <span>${escHtml(card.front) || '(trống)'}</span>
      </div>
      <div class="card-item-back">${card.backImage ? '🖼️ ' : ''}${escHtml(card.back) || '(trống)'}</div>
      ${card.example ? `<div class="card-item-example">💬 ${escHtml(card.example)}</div>` : ''}
      ${tags ? `<div class="card-item-tags">${tags}</div>` : ''}
    </div>
    <div class="card-srs-info">${dueStr}</div>
    <div class="card-item-actions">
      <button class="star-card${card.starred ? ' starred' : ''}" title="${card.starred ? 'Bỏ đánh dấu sao' : 'Đánh dấu thẻ quan trọng'}">${card.starred ? '⭐' : '☆'}</button>
      <button class="reset-card" title="Đặt lại tiến độ thẻ này về Ngày 1 (thẻ mới)">↺</button>
      <button class="edit-card" title="Sửa">✏️</button>
      <button class="delete-card" title="Xóa">🗑️</button>
    </div>`;

  const speakBtn = el.querySelector('.card-speak-btn');
  if (speakBtn) {
    speakBtn.addEventListener('click', e => {
      e.stopPropagation();
      playAudioForCard(card, () => {
        speakBtn.classList.add('playing');
      }, () => {
        speakBtn.classList.remove('playing');
      });
    });
  }

  el.querySelector('.star-card').addEventListener('click', e => {
    e.stopPropagation();
    card.starred = !card.starred;
    saveDB();
    renderCardList(currentDeckId, document.getElementById('cardSearchInput').value.trim());
  });
  el.querySelector('.reset-card').addEventListener('click', async e => {
    e.stopPropagation();
    const cardTitle = card.front ? `"${card.front.slice(0, 30)}${card.front.length > 30 ? '...' : ''}"` : 'thẻ này';
    const ok = await showConfirm('Đặt lại tiến độ thẻ', `Đặt lại bộ đếm ngày học của ${cardTitle} về Ngày 1 (thẻ mới)?`);
    if (ok) {
      resetCardProgress(card.id);
      renderCardList(currentDeckId, document.getElementById('cardSearchInput').value);
      showToast('Đã đặt lại thẻ về trạng thái Mới!', 'success');
    }
  });

  el.querySelector('.edit-card').addEventListener('click', e => { e.stopPropagation(); openCardModal(currentDeckId, card.id); });
  el.querySelector('.delete-card').addEventListener('click', async e => {
    e.stopPropagation();
    const ok = await showConfirm('Xóa thẻ', 'Bạn chắc chắn muốn xóa thẻ này?');
    if (!ok) return;
    const idx = db.cards.findIndex(c => c.id === card.id);
    if (idx < 0) return;
    const [removed] = db.cards.splice(idx, 1);
    saveDB();
    renderCardList(currentDeckId, document.getElementById('cardSearchInput').value.trim());
    showUndoToast('🗑️ Đã xóa thẻ', () => {
      if (db.cards.some(c => c.id === removed.id)) return false;
      db.cards.splice(Math.min(idx, db.cards.length), 0, removed);
      saveDB();
      refreshAfterUndo();
    });
  });
  return el;
}

document.getElementById('deckDetailClose').addEventListener('click', () => closeModal('deckDetailModal'));
document.getElementById('addCardBtn').addEventListener('click', () => openCardModal(currentDeckId));
document.getElementById('resetDeckBtn')?.addEventListener('click', async () => {
  const deck = db.decks.find(d => d.id === currentDeckId);
  const deckCards = db.cards.filter(c => c.deckId === currentDeckId);
  if (deckCards.length === 0) {
    showToast('Bộ thẻ này chưa có thẻ nào', 'info');
    return;
  }
  const ok = await showConfirm(
    'Đặt lại tất cả thẻ',
    `Bạn có chắc muốn đặt lại toàn bộ ${deckCards.length} thẻ trong "${deck?.name || 'bộ này'}" về Ngày 1 (thẻ mới)?`
  );
  if (ok) {
    resetDeckProgress(currentDeckId);
    renderCardList(currentDeckId, document.getElementById('cardSearchInput').value);
    showToast(`Đã đặt lại toàn bộ ${deckCards.length} thẻ về Ngày 1!`, 'success');
  }
});
document.getElementById('studyDeckBtn').addEventListener('click', () => { 
  closeModal('deckDetailModal'); 
  navigateTo('study');
  goToModeSelect([currentDeckId]); 
});
document.getElementById('studyStarredDeckBtn')?.addEventListener('click', () => {
  const starred = db.cards.filter(c => c.deckId === currentDeckId && c.starred);
  if (!starred.length) { showToast('Chưa có thẻ nào được đánh dấu sao', 'info'); return; }
  closeModal('deckDetailModal');
  const queue = db.settings.shuffle ? shuffleArray([...starred]) : [...starred];
  startStudySession([currentDeckId], db.settings.lastStudyMode || 'flip', queue);
  showToast(`⭐ Đang ôn ${queue.length} thẻ đánh dấu`, 'info');
});
document.getElementById('cardStarFilterBtn')?.addEventListener('click', () => {
  cardStarFilterOnly = !cardStarFilterOnly;
  document.getElementById('cardStarFilterBtn').classList.toggle('active', cardStarFilterOnly);
  renderCardList(currentDeckId, document.getElementById('cardSearchInput').value.trim());
});
document.getElementById('editDeckBtn').addEventListener('click', () => { closeModal('deckDetailModal'); openDeckModal(currentDeckId); });
document.getElementById('deleteDeckBtn').addEventListener('click', async () => {
  const deck = db.decks.find(d => d.id === currentDeckId);
  const ok = await showConfirm('Xóa Deck', `Xóa "${deck?.name}" và ${db.cards.filter(c=>c.deckId===currentDeckId).length} thẻ?`);
  if (!ok || !deck) return;
  const deckIdx = db.decks.indexOf(deck);
  const removedCards = db.cards.filter(c => c.deckId === deck.id);
  db.decks = db.decks.filter(d => d.id !== deck.id);
  db.cards = db.cards.filter(c => c.deckId !== deck.id);
  saveDB();
  closeModal('deckDetailModal'); // tự vẽ lại Trang chủ / Thư viện
  showUndoToast(`🗑️ Đã xóa deck "${deck.name}" (${removedCards.length} thẻ)`, () => {
    if (db.decks.some(d => d.id === deck.id)) return false;
    // Thư mục chứa deck có thể đã bị xóa trong lúc chờ → đưa deck ra ngoài
    if (deck.folderId && !db.folders.some(f => f.id === deck.folderId)) deck.folderId = null;
    db.decks.splice(Math.min(deckIdx, db.decks.length), 0, deck);
    db.cards.push(...removedCards.filter(c => !db.cards.some(x => x.id === c.id)));
    saveDB();
    refreshAfterUndo();
  });
});
document.getElementById('cardSearchInput').addEventListener('input', e => renderCardList(currentDeckId, e.target.value.trim()));

// ================================================================
// CARD MODAL
// ================================================================
let editingCardId = null;
let cardModalDeckId = null;
let frontImageData = null, backImageData = null, cardAudioData = null;
let mediaRecorder = null, audioChunks = [], isRecording = false;

function openCardModal(deckId, cardId = null) {
  cardModalDeckId = deckId; editingCardId = cardId;
  const card = cardId ? db.cards.find(c => c.id === cardId) : null;

  document.getElementById('cardModalTitle').textContent = card ? 'Chỉnh sửa thẻ' : 'Thêm thẻ mới';
  document.getElementById('cardFrontInput').value = card?.front || '';
  document.getElementById('cardBackInput').value = card?.back || '';
  document.getElementById('cardExampleInput').value = card?.example || '';
  document.getElementById('cardTagsInput').value = (card?.tags||[]).join(', ');
  resetCardDict();

  frontImageData = card?.frontImage || null;
  backImageData = card?.backImage || null;
  cardAudioData = card?.audio || null;

  const hasAudio = card ? (card.hasAudio !== false) : true;
  const audioCheckbox = document.getElementById('cardHasAudioCheckbox');
  if (audioCheckbox) {
    audioCheckbox.checked = hasAudio;
    const body = document.getElementById('cardAudioBody');
    const fetchBtn = document.getElementById('autoFetchAudioBtn');
    if (body) body.style.display = hasAudio ? '' : 'none';
    if (fetchBtn) fetchBtn.style.display = hasAudio ? '' : 'none';
  }

  updateImagePreview('front', frontImageData);
  updateImagePreview('back', backImageData);
  updateAudioPreview(cardAudioData);

  const resetBtn = document.getElementById('cardModalResetBtn');
  if (resetBtn) {
    if (card) {
      resetBtn.style.display = '';
      resetBtn.onclick = async () => {
        const cardTitle = card.front ? `"${card.front.slice(0, 30)}${card.front.length > 30 ? '...' : ''}"` : 'thẻ này';
        const ok = await showConfirm('Đặt lại tiến độ thẻ', `Đặt lại bộ đếm ngày học của ${cardTitle} về Ngày 1 (thẻ mới)?`);
        if (ok) {
          resetCardProgress(card.id);
          renderCardList(currentDeckId, document.getElementById('cardSearchInput')?.value || '');
          showToast('Đã đặt lại thẻ về trạng thái Mới!', 'success');
          closeModal('cardModal');
        }
      };
    } else {
      resetBtn.style.display = 'none';
      resetBtn.onclick = null;
    }
  }

  openModal('cardModal');
  setTimeout(() => document.getElementById('cardFrontInput').focus(), 100);
}

function updateAudioPreview(data) {
  const preview = document.getElementById('audioPreview');
  const content = document.getElementById('audioUploadContent');
  if (data) {
    document.getElementById('audioPreviewEl').src = data;
    preview.classList.remove('hidden'); content.classList.add('hidden');
  } else {
    preview.classList.add('hidden'); content.classList.remove('hidden');
  }
}

function updateImagePreview(side, data) {
  const preview = document.getElementById(`${side}ImagePreview`);
  const placeholder = document.getElementById(`${side}ImagePlaceholder`);
  const removeBtn = document.getElementById(`${side}ImageRemove`);
  if (data) {
    preview.src = data; preview.classList.remove('hidden');
    placeholder.classList.add('hidden'); removeBtn.classList.remove('hidden');
  } else {
    preview.src = ''; preview.classList.add('hidden');
    placeholder.classList.remove('hidden'); removeBtn.classList.add('hidden');
  }
}

function setupImageUpload(side) {
  const zone = document.getElementById(`${side}ImageZone`);
  const input = document.getElementById(`${side}ImageInput`);
  const remove = document.getElementById(`${side}ImageRemove`);

  zone.addEventListener('click', e => { if (!remove.contains(e.target)) input.click(); });
  input.addEventListener('change', () => {
    if (input.files[0]) handleImageFile(side, input.files[0]);
    input.value = ''; // cho phép chọn lại cùng 1 file ở thẻ khác
  });
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault(); zone.classList.remove('drag-over');
    if (e.dataTransfer.files[0]?.type.startsWith('image/')) handleImageFile(side, e.dataTransfer.files[0]);
  });
  remove.addEventListener('click', e => {
    e.stopPropagation();
    if (side === 'front') frontImageData = null; else backImageData = null;
    input.value = ''; updateImagePreview(side, null);
  });
}

function handleImageFile(side, file) {
  if (file.size > 25 * 1024 * 1024) { showToast('Ảnh quá lớn (tối đa 25MB)', 'warning'); return; }
  const reader = new FileReader();
  reader.onload = async e => {
    // Nén giống ảnh trong ghi chú – ảnh gốc vài MB sẽ nhanh chóng làm đầy bộ nhớ trình duyệt
    const data = await compressImageDataUrl(e.target.result, 1000, 0.85);
    if (side === 'front') frontImageData = data; else backImageData = data;
    updateImagePreview(side, data);
  };
  reader.readAsDataURL(file);
}

// Audio setup
document.getElementById('audioUploadBtn').addEventListener('click', () => document.getElementById('audioFileInput').click());
document.getElementById('audioFileInput').addEventListener('change', e => {
  const file = e.target.files[0]; if (!file) return;
  if (file.size > 10 * 1024 * 1024) { showToast('File âm thanh quá lớn (tối đa 10MB)', 'warning'); return; }
  const reader = new FileReader();
  reader.onload = ev => { cardAudioData = ev.target.result; updateAudioPreview(cardAudioData); showToast('Đã tải lên âm thanh', 'success'); };
  reader.readAsDataURL(file);
  e.target.value = '';
});

// Dừng ghi âm (cũng gọi khi đóng modal – trước đây micro vẫn bật sau khi đóng)
function stopAudioRecording() {
  if (!isRecording) return;
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  isRecording = false;
  document.getElementById('audioRecordBtn').innerHTML = '🎤 Ghi âm';
}

document.getElementById('audioRecordBtn').addEventListener('click', async () => {
  if (isRecording) {
    stopAudioRecording();
  } else {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioChunks = [];
      mediaRecorder = new MediaRecorder(stream);
      mediaRecorder.ondataavailable = e => audioChunks.push(e.data);
      mediaRecorder.onstop = () => {
        // Safari ghi ra audio/mp4, không phải webm
        const blob = new Blob(audioChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
        const reader = new FileReader();
        reader.onload = ev => { cardAudioData = ev.target.result; updateAudioPreview(cardAudioData); showToast('Đã ghi âm thành công!', 'success'); };
        reader.readAsDataURL(blob);
        stream.getTracks().forEach(t => t.stop());
      };
      mediaRecorder.start(); isRecording = true;
      document.getElementById('audioRecordBtn').innerHTML = '⏹ Dừng ghi (<span class="record-dot" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--danger);animation:blink 1s infinite"></span>)';
    } catch (e) { showToast('Không thể truy cập microphone', 'error'); }
  }
});

document.getElementById('audioRemoveBtn').addEventListener('click', () => { cardAudioData = null; updateAudioPreview(null); });

document.getElementById('cardHasAudioCheckbox')?.addEventListener('change', e => {
  const isChecked = e.target.checked;
  const body = document.getElementById('cardAudioBody');
  const fetchBtn = document.getElementById('autoFetchAudioBtn');
  if (body) body.style.display = isChecked ? '' : 'none';
  if (fetchBtn) fetchBtn.style.display = isChecked ? '' : 'none';
});

document.getElementById('autoFetchAudioBtn')?.addEventListener('click', async () => {
  const frontText = document.getElementById('cardFrontInput').value.trim();
  const word = cleanWordForAudio(frontText);
  if (!word) {
    showToast('Hãy nhập từ vựng tiếng Anh ở mặt trước trước nhé!', 'warning');
    document.getElementById('cardFrontInput').focus();
    return;
  }

  const btn = document.getElementById('autoFetchAudioBtn');
  const originalHtml = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '⏳ Đang tìm phát âm...';

  try {
    const dict = await fetchOnlineDictionaryAudio(word);
    if (dict && dict.audioUrl) {
      cardAudioData = dict.audioUrl;
      updateAudioPreview(dict.audioUrl);

      // Auto-fill IPA transcription if user hasn't added it
      if (dict.ipa && !frontText.includes('/')) {
        const cleanIpa = dict.ipa.replace(/\//g, '');
        document.getElementById('cardFrontInput').value = `${frontText}\n/${cleanIpa}/`;
      }
      showToast(`✅ Đã lấy phát âm chuẩn bản xứ cho "${word}"!`, 'success');
      const audioEl = document.getElementById('audioPreviewEl');
      if (audioEl) {
        audioEl.src = dict.audioUrl;
        audioEl.play().catch(() => {});
      }
    } else {
      // Fallback: Google TTS
      const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=en&q=${encodeURIComponent(word)}`;
      cardAudioData = ttsUrl;
      updateAudioPreview(ttsUrl);
      showToast(`✅ Đã tạo phát âm online cho "${word}"!`, 'success');
      const audioEl = document.getElementById('audioPreviewEl');
      if (audioEl) {
        audioEl.src = ttsUrl;
        audioEl.play().catch(() => {});
      }
    }
  } catch (err) {
    showToast('Không thể kết nối lấy âm thanh online', 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
  }
});

// ================================================================
// TRA TỪ KHI SOẠN THẺ: loại từ, phiên âm, cấp độ CEFR, câu ví dụ, cụm từ / collocations
// - Wiktionary (miễn phí, API chính thức): loại từ, phiên âm, ví dụ. Thẻ mới: gõ xong từ ở mặt trước là tự tra.
// - Cambridge (không có API, chặn truy cập tự động): người dùng tự copy cả trang (Ctrl+A, Ctrl+C) rồi Ctrl+V
//   vào khung soạn thẻ → app đọc nội dung vừa copy, lấy đúng loại từ, phiên âm UK/US, CEFR, ví dụ, collocations.
// Kết quả: mặt trước "presume (v. · C1)" + dòng phiên âm; ví dụ & cụm từ vào ô "Câu ví dụ".
// ================================================================
const POS_ABBR = {
  noun: 'n.', 'proper noun': 'n.', verb: 'v.', 'phrasal verb': 'phr. v.', 'modal verb': 'modal v.', 'auxiliary verb': 'aux. v.',
  adjective: 'adj.', adverb: 'adv.', preposition: 'prep.', conjunction: 'conj.', pronoun: 'pron.', determiner: 'det.',
  predeterminer: 'det.', exclamation: 'excl.', interjection: 'excl.', number: 'num.', numeral: 'num.', particle: 'part.',
  idiom: 'idiom', phrase: 'phrase', prefix: 'prefix', suffix: 'suffix',
};
const posAbbr = p => POS_ABBR[String(p).toLowerCase().trim()] || String(p).toLowerCase().trim();
// Phần "(v. · C1)" app đã thêm ở cuối dòng đầu – nhận ra để lần tra sau thay thế, không nhầm với "(sb)" người dùng tự ghi
const DICT_TAG_RE = (() => {
  const abbr = [...new Set(Object.values(POS_ABBR))].map(a => a.replace(/[.]/g, '\\.')).join('|');
  return new RegExp(`\\s*\\(((${abbr})(, (${abbr}))*)?(\\s*·\\s*)?([ABC][12](\\/[ABC][12])*)?\\)\\s*$`);
})();
const uniqText = arr => {
  const seen = new Set();
  return arr.filter(s => { const k = s.toLowerCase().replace(/[’‘]/g, "'"); if (!s || seen.has(k)) return false; seen.add(k); return true; });
};
const htmlToText = h => new DOMParser().parseFromString(h, 'text/html').body.textContent.replace(/\s+/g, ' ').trim();

function ipaLine({ ipaUK, ipaUS }) {
  const wrap = s => (s ? `/${s.replace(/^\/|\/$/g, '')}/` : '');
  const uk = wrap(ipaUK), us = wrap(ipaUS);
  return uk && us && uk !== us ? `(UK) ${uk}  (US) ${us}` : (uk || us);
}

// Phiên âm trong mã nguồn Wiktionary: * {{IPA|en|/pɹɪˈzjuːm/|a=UK}}
function parseWiktionaryIpa(wikitext) {
  const english = (wikitext.split(/^==English==\s*$/m)[1] || '').split(/^==[^=].*==\s*$/m)[0];
  let uk = '', us = '', plain = '';
  english.split('\n').forEach(line => {
    const m = line.match(/\{\{IPA\|en\|(\/[^|}]+\/)/);
    if (!m) return;
    const ipa = m[1].replace(/ɹ/g, 'r').replace(/\./g, ''); // Wiktionary ghi "ɹ", từ điển cho người học ghi "r"
    const accent = (line.match(/\ba=([^|}]+)/) || line.match(/\{\{a\|([^}]+)\}\}/) || [])[1] || '';
    if (/\b(UK|RP)\b|British/i.test(accent)) uk = uk || ipa;
    else if (/\b(US|GA)\b|American/i.test(accent)) us = us || ipa;
    else if (!accent) plain = plain || ipa;
  });
  return { ipaUK: uk || (us ? '' : plain), ipaUS: us };
}

async function lookupWiktionary(word) {
  const base = 'https://en.wiktionary.org';
  const [defRes, srcRes] = await Promise.all([
    fetch(`${base}/api/rest_v1/page/definition/${encodeURIComponent(word.replace(/ /g, '_'))}`).catch(() => null),
    fetch(`${base}/w/api.php?action=parse&format=json&formatversion=2&prop=wikitext&origin=*&page=${encodeURIComponent(word)}`).catch(() => null),
  ]);
  const info = { word, pos: [], cefr: [], ipaUK: '', ipaUS: '', examples: [], phrases: [], collocations: [] };
  if (defRes?.ok) {
    const data = await defRes.json();
    (data.en || []).forEach(m => {
      info.pos.push(posAbbr(m.partOfSpeech));
      (m.definitions || []).forEach(d => (d.examples || []).forEach(ex => info.examples.push(htmlToText(ex))));
    });
  }
  if (srcRes?.ok) Object.assign(info, parseWiktionaryIpa((await srcRes.json()).parse?.wikitext || ''));
  info.pos = uniqText(info.pos).slice(0, 3);
  info.examples = uniqText(info.examples).filter(e => e.length <= 160).slice(0, 2);
  return info.pos.length || info.ipaUK || info.ipaUS ? info : null;
}

// Đọc nội dung copy từ trang Cambridge (giữ nguyên cấu trúc HTML của trang khi copy).
// Mỗi trang một kiểu: có từ có ví dụ ngay dưới nghĩa, có từ chỉ có "More examples" / "Examples of …",
// trang cụm động từ / thành ngữ không có mục từ thường, chỉ một số từ có "Collocations with …" → lấy theo thứ tự dự phòng.
function parseCambridgeHtml(html, wordHint) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const txt = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const headword = e => txt(e.querySelector('.hw.dhw, .headword, .dhw')).toLowerCase();
  // Mục từ: mục thường; trang cụm động từ ("look after") / thành ngữ thì chính khối đó là mục từ
  const candidates = [...doc.querySelectorAll('.entry-body__el, .pv-block, .idiom-block')];
  const word = (wordHint || (candidates[0] && headword(candidates[0])) || '').toLowerCase();
  // "look after" khớp "look after someone/something"; "presume" không khớp "presumably"
  const isWord = e => { const h = headword(e); return h === word || h.startsWith(word + ' '); };
  let entries = word ? candidates.filter(isWord) : [];
  if (!entries.length) entries = candidates.filter(e => e.matches('.entry-body__el'));
  if (!entries.length) entries = [doc.body]; // chỉ copy một phần trang
  entries = entries.filter(e => !entries.some(o => o !== e && o.contains(e)));
  // Phần của từ khác nằm trong mục (từ phái sinh "presumably", cụm động từ, thành ngữ) → loại từ / cấp độ khác, bỏ qua
  const ownOf = entry => el => { const b = el.closest('.runon, .pv-block, .idiom-block, .phrase-block'); return !b || b.contains(entry); };
  const all = sel => entries.flatMap(e => [...e.querySelectorAll(sel)].filter(ownOf(e)));
  const first = entries[0];

  // Câu ví dụ: dưới từng nghĩa → "More examples" → "Examples of …" (kho ví dụ của Cambridge)
  const clean = list => uniqText(list.map(s => s.replace(/\s+/g, ' ').trim()).filter(s => s && s.length <= 160));
  const inline = clean(all('.examp').filter(x => !x.querySelector('.lu')).map(x => txt(x.querySelector('.eg, .deg'))));
  const more = clean(all('li.eg').map(txt));
  const corpus = clean([...doc.querySelectorAll('.degs .deg, [data-id="examples"] .deg')].map(txt));
  const isSentence = s => s.split(' ').length >= 5;
  const info = {
    word: word || txt(doc.querySelector('.hw.dhw')),
    pos: uniqText(all('.pos.dpos').map(p => posAbbr(txt(p)))),
    cefr: uniqText(all('.epp-xref').map(txt)).filter(l => /^[ABC][12]$/.test(l)).sort(),
    ipaUK: txt(first.querySelector('.uk.dpron-i .ipa')),
    ipaUS: txt(first.querySelector('.us.dpron-i .ipa')),
    examples: uniqText([...inline, ...more, ...corpus].filter(isSentence)).slice(0, 3),
    // Cụm từ in đậm trong nghĩa ("presume not") + ví dụ dạng cụm ngắn ("an apple pie/tree")
    phrases: uniqText([...all('.lu.dlu').map(txt), ...inline.filter(s => !isSentence(s))]).slice(0, 8),
    collocations: [],
  };
  // Mục "Collocations with …" (chỉ một số từ có): lấy các cụm ngắn có chứa từ đang tra
  const head = [...doc.querySelectorAll('h2, h3')].find(h => /^collocations\b/i.test(txt(h)));
  const section = head && (head.closest('.dataset') || head.parentElement?.parentElement);
  if (section && info.word) {
    const stem = info.word.slice(0, Math.max(3, info.word.length - 2));
    const named = [...section.querySelectorAll('[class*="coll"]')].map(txt);
    const leaves = [...section.querySelectorAll('*')]
      .filter(el => !el.children.length && !el.closest('h2, h3, p, .deg, .dsource, .eg'))
      .map(txt);
    info.collocations = uniqText([...named, ...leaves])
      .filter(t => t.length >= 3 && t.length <= 40 && t.toLowerCase().includes(stem) && t.toLowerCase() !== info.word
        && !/collocations?|examples?|see (all|more)/i.test(t))
      .slice(0, 10);
  }
  const found = info.pos.length || info.ipaUK || info.ipaUS || info.examples.length;
  return found ? info : null;
}

let cardDictAutoExample = null; // nội dung ô ví dụ do app tự điền mà người dùng chưa sửa → lần tra sau được thay
let cardDictSeq = 0;
const cardDictCache = new Map();
const setCardDictStatus = text => { const el = document.getElementById('cardDictStatus'); if (el) { el.textContent = text; el.title = text; } };

// override: dữ liệu Cambridge thay phần app đã tự điền trước đó (loại từ, phiên âm, ví dụ)
function applyDictInfo(info, override) {
  const frontEl = document.getElementById('cardFrontInput');
  const exEl = document.getElementById('cardExampleInput');
  const lines = frontEl.value.split('\n');
  let first = (lines[0] || '').trim() || info.word;
  const tag = [info.pos.join(', '), info.cefr.join('/')].filter(Boolean).join(' · ');
  if (tag && (override || !DICT_TAG_RE.test(first))) first = first.replace(DICT_TAG_RE, '') + ` (${tag})`;
  const rest = lines.slice(1);
  const ipa = ipaLine(info);
  const ipaIdx = rest.findIndex(l => /\/[^/]+\//.test(l));
  if (ipa && ipaIdx < 0) rest.unshift(ipa);
  else if (ipa && override) rest[ipaIdx] = ipa;
  frontEl.value = [first, ...rest].join('\n').replace(/\n+$/, '');

  const block = [
    ...info.examples,
    info.phrases.length ? 'Cụm từ: ' + info.phrases.join(' · ') : '',
    info.collocations.length ? 'Collocations: ' + info.collocations.join(' · ') : '',
  ].filter(Boolean).join('\n');
  if (!block) return;
  const cur = exEl.value.trim();
  if (!cur || cur === cardDictAutoExample) { exEl.value = block; cardDictAutoExample = block; }
  else if (override && !cur.includes(info.examples[0] || block)) { exEl.value = `${cur}\n${block}`; cardDictAutoExample = null; }
}

// Từ / cụm từ tiếng Anh ở dòng đầu mặt trước (bỏ phiên âm, phần trong ngoặc)
function cardDictWord() {
  const w = cleanWordForAudio(document.getElementById('cardFrontInput').value).toLowerCase();
  return /^[a-z][a-z' -]*$/.test(w) && w.split(/\s+/).length <= 4 ? w : '';
}

async function cardDictLookup(manual) {
  const word = cardDictWord();
  if (!word) { if (manual) setCardDictStatus('Gõ từ / cụm từ tiếng Anh ở mặt trước trước đã'); return; }
  const seq = ++cardDictSeq;
  setCardDictStatus(`🔎 Đang tra "${word}"…`);
  let info = cardDictCache.get(word);
  if (manual || info === undefined) {
    try { info = await lookupWiktionary(word); } catch { info = null; }
    cardDictCache.set(word, info);
  }
  // Trong lúc chờ đã đổi từ khác / đóng khung / bấm "Lưu & thêm tiếp" → bỏ kết quả cũ
  if (seq !== cardDictSeq || document.getElementById('cardModal').classList.contains('hidden') || cardDictWord() !== word) return;
  if (!info) { setCardDictStatus(`Không tìm thấy "${word}" trên Wiktionary – thử nút Cambridge`); return; }
  applyDictInfo(info, manual);
  setCardDictStatus(`✅ Đã thêm loại từ, phiên âm${info.examples.length ? ', ví dụ' : ''} (Wiktionary). Cần CEFR & collocations → nút Cambridge`);
}

function resetCardDict() {
  cardDictSeq++;
  cardDictAutoExample = null;
  setCardDictStatus('');
}

document.getElementById('cardDictLookupBtn')?.addEventListener('click', () => cardDictLookup(true));
// Thẻ mới: gõ xong từ (rời ô mặt trước) là tự tra – chỉ khi chưa có loại từ / phiên âm
document.getElementById('cardFrontInput')?.addEventListener('blur', () => {
  const v = document.getElementById('cardFrontInput').value;
  if (editingCardId || DICT_TAG_RE.test(v.split('\n')[0]) || /\/[^/]+\//.test(v)) return;
  cardDictLookup(false);
});
document.getElementById('cardOpenCambridgeBtn')?.addEventListener('click', () => {
  const word = cardDictWord();
  cardDictSeq++; // bấm nút làm ô mặt trước mất focus → hủy lượt tự tra Wiktionary (sẽ dán dữ liệu Cambridge)
  window.open(word ? `https://dictionary.cambridge.org/dictionary/english/${encodeURIComponent(word.replace(/ /g, '-'))}` : 'https://dictionary.cambridge.org/', '_blank', 'noopener');
  setCardDictStatus('Trên trang Cambridge: Ctrl+A rồi Ctrl+C → quay lại đây bấm Ctrl+V');
});
// Ctrl+V nội dung copy từ Cambridge vào bất kỳ ô nào của khung soạn thẻ
document.getElementById('cardModal')?.addEventListener('paste', e => {
  const html = e.clipboardData?.getData('text/html') || '';
  if (!/dictionary\.cambridge\.org|class="[^"]*\b(dpos|dpron-i|ddef_d)\b/.test(html)) return;
  const info = parseCambridgeHtml(html, cardDictWord());
  if (!info) return; // không nhận ra → dán bình thường
  e.preventDefault();
  cardDictSeq++; // bỏ kết quả Wiktionary đang chờ (nếu có)
  applyDictInfo(info, true);
  const got = [info.pos.length && 'loại từ', (info.ipaUK || info.ipaUS) && 'phiên âm', info.cefr.length && `CEFR ${info.cefr.join('/')}`,
    info.examples.length && 'ví dụ', info.phrases.length && 'cụm từ', info.collocations.length && 'collocations'].filter(Boolean);
  const missing = [!info.examples.length && 'câu ví dụ', !info.cefr.length && 'CEFR', !info.collocations.length && 'collocations'].filter(Boolean);
  setCardDictStatus(`✅ Cambridge: đã lấy ${got.join(', ')}` + (missing.length ? ` · trang này không có ${missing.join(', ')}` : ''));
});

function saveCard(keepOpen = false) {
  const front = document.getElementById('cardFrontInput').value.trim();
  const back = document.getElementById('cardBackInput').value.trim();
  if (!front || !back) { showToast('Vui lòng điền mặt trước và mặt sau', 'warning'); return false; }

  // Cảnh báo (vẫn lưu) khi deck đã có thẻ cùng mặt trước – hay gặp khi nhập nhanh nhiều thẻ
  const frontKey = searchKey(front);
  const duplicate = db.cards.find(c => c.deckId === cardModalDeckId && c.id !== editingCardId && searchKey(c.front) === frontKey);
  if (duplicate) showToast(`Lưu ý: deck đã có thẻ "${front.slice(0, 40)}" rồi`, 'warning');

  const example = document.getElementById('cardExampleInput').value.trim();
  const tagsRaw = document.getElementById('cardTagsInput').value.trim();
  const tags = tagsRaw ? tagsRaw.split(',').map(t => t.trim()).filter(Boolean) : [];
  const hasAudio = document.getElementById('cardHasAudioCheckbox')?.checked !== false;

  if (editingCardId) {
    const card = db.cards.find(c => c.id === editingCardId);
    if (card) Object.assign(card, { front, back, example, tags, frontImage: frontImageData, backImage: backImageData, audio: hasAudio ? cardAudioData : null, hasAudio, updatedAt: new Date().toISOString() });
    showToast('Đã cập nhật thẻ', 'success');
  } else {
    db.cards.push({ id: uid(), deckId: cardModalDeckId, front, back, example, tags, frontImage: frontImageData, backImage: backImageData, audio: hasAudio ? cardAudioData : null, hasAudio, state: 'new', repetitions: 0, interval: 1, easeFactor: 2.5, dueDate: null, totalReviews: 0, againCount: 0, createdAt: new Date().toISOString() });
    showToast('Đã thêm thẻ!', 'success');
  }

  saveDB(); renderCardList(currentDeckId || cardModalDeckId, document.getElementById('cardSearchInput').value.trim());
  refreshStudyCardAfterEdit();

  if (keepOpen) {
    editingCardId = null; frontImageData = null; backImageData = null; cardAudioData = null;
    // Đang thêm thẻ mới → ẩn nút đặt lại (nếu không, bấm nút sẽ đặt lại nhầm thẻ vừa sửa)
    document.getElementById('cardModalTitle').textContent = 'Thêm thẻ mới';
    const resetBtn = document.getElementById('cardModalResetBtn');
    if (resetBtn) { resetBtn.style.display = 'none'; resetBtn.onclick = null; }
    document.getElementById('cardFrontInput').value = '';
    document.getElementById('cardBackInput').value = '';
    document.getElementById('cardExampleInput').value = '';
    document.getElementById('cardTagsInput').value = '';
    resetCardDict();
    const audioCheckbox = document.getElementById('cardHasAudioCheckbox');
    if (audioCheckbox) {
      audioCheckbox.checked = true;
      const body = document.getElementById('cardAudioBody');
      const fetchBtn = document.getElementById('autoFetchAudioBtn');
      if (body) body.style.display = '';
      if (fetchBtn) fetchBtn.style.display = '';
    }
    updateImagePreview('front', null); updateImagePreview('back', null); updateAudioPreview(null);
    document.getElementById('cardFrontInput').focus();
    return true;
  }
  closeModal('cardModal'); return true;
}

document.getElementById('cardModalSave').addEventListener('click', () => saveCard(false));
document.getElementById('cardModalSaveAdd').addEventListener('click', () => saveCard(true));
document.getElementById('cardModalCancel').addEventListener('click', () => closeModal('cardModal'));

// ================================================================
// BULK ADD – dán cả danh sách từ vựng, mỗi dòng 1 thẻ
// ================================================================
// Cột rõ ràng (Tab khi dán từ Excel/Sheets, dấu |) → cột thứ 3 là câu ví dụ.
// Các dấu còn lại chỉ tách 2 phần, tại dấu xuất hiện SỚM NHẤT
// (vd. "to be up to sb: tùy ai đó - idiom" → tách ở dấu ":").
const BULK_COLUMN_SEPARATORS = ['\t', '|'];
const BULK_PAIR_SEPARATORS = [' - ', ' – ', ' — ', ':', '='];
let bulkDeckId = null;

function parseBulkLine(raw) {
  // Bỏ ký hiệu đầu dòng khi dán từ danh sách: "- ", "• ", "* ", "1. ", "2) "
  const line = raw.trim().replace(/^(?:[-•*+]|\d+[.)])\s+/, '');
  if (!line) return null;
  const colSep = BULK_COLUMN_SEPARATORS.find(s => line.includes(s));
  if (colSep) {
    const parts = line.split(colSep).map(p => p.trim());
    return { front: parts[0], back: parts[1] || '', example: parts.slice(2).filter(Boolean).join(' ') };
  }
  let at = -1, sepLen = 0;
  BULK_PAIR_SEPARATORS.forEach(s => {
    const i = line.indexOf(s);
    if (i > 0 && (at < 0 || i < at)) { at = i; sepLen = s.length; }
  });
  if (at < 0) return { front: line, back: '', example: '' };
  return { front: line.slice(0, at).trim(), back: line.slice(at + sepLen).trim(), example: '' };
}

function parseBulkCards(text, deckId, skipDuplicates) {
  const existing = new Set(db.cards.filter(c => c.deckId === deckId).map(c => searchKey(c.front)));
  const seen = new Set();
  const result = { cards: [], invalid: [], duplicates: 0 };
  text.split(/\r?\n/).forEach(raw => {
    if (!raw.trim()) return;
    const p = parseBulkLine(raw);
    if (!p || !p.front || !p.back) { result.invalid.push(raw.trim()); return; }
    const key = searchKey(p.front);
    if (skipDuplicates && (existing.has(key) || seen.has(key))) { result.duplicates++; return; }
    seen.add(key);
    result.cards.push(p);
  });
  return result;
}

function readBulkForm() {
  return parseBulkCards(
    document.getElementById('bulkAddInput').value,
    bulkDeckId,
    document.getElementById('bulkSkipDuplicates').checked,
  );
}

function updateBulkPreview() {
  const { cards, invalid, duplicates } = readBulkForm();
  const parts = [];
  if (cards.length) parts.push(`✅ Sẽ thêm <b>${cards.length}</b> thẻ`);
  if (duplicates) parts.push(`⏭️ Bỏ qua ${duplicates} từ đã có`);
  if (invalid.length) parts.push(`⚠️ ${invalid.length} dòng không tách được mặt trước / mặt sau (vd: "${escHtml(invalid[0].slice(0, 50))}")`);
  document.getElementById('bulkAddPreview').innerHTML = parts.join(' · ') || 'Dán danh sách từ vựng vào ô phía trên.';
  const saveBtn = document.getElementById('bulkAddSave');
  saveBtn.disabled = cards.length === 0;
  saveBtn.textContent = cards.length ? `Thêm ${cards.length} thẻ` : 'Thêm thẻ';
}

function openBulkAdd(deckId) {
  bulkDeckId = deckId;
  document.getElementById('bulkAddInput').value = '';
  updateBulkPreview();
  openModal('bulkAddModal');
  setTimeout(() => document.getElementById('bulkAddInput').focus(), 100);
}

function saveBulkCards() {
  const { cards } = readBulkForm();
  if (!cards.length || !db.decks.some(d => d.id === bulkDeckId)) return;
  const now = new Date().toISOString();
  const created = cards.map(p => ({
    id: uid(), deckId: bulkDeckId, front: p.front, back: p.back, example: p.example, tags: [],
    frontImage: null, backImage: null, audio: null, hasAudio: true,
    state: 'new', repetitions: 0, interval: 1, easeFactor: 2.5, dueDate: null, totalReviews: 0, againCount: 0,
    createdAt: now,
  }));
  db.cards.push(...created);
  saveDB();
  closeModal('bulkAddModal');
  renderCardList(bulkDeckId, document.getElementById('cardSearchInput').value.trim());
  const ids = new Set(created.map(c => c.id));
  showUndoToast(`✅ Đã thêm ${created.length} thẻ`, () => {
    db.cards = db.cards.filter(c => !ids.has(c.id));
    saveDB();
    refreshAfterUndo();
  });
}

document.getElementById('bulkAddCardBtn').addEventListener('click', () => openBulkAdd(currentDeckId));
document.getElementById('bulkAddInput').addEventListener('input', updateBulkPreview);
document.getElementById('bulkSkipDuplicates').addEventListener('change', updateBulkPreview);
document.getElementById('bulkAddSave').addEventListener('click', saveBulkCards);
document.getElementById('bulkAddCancel').addEventListener('click', () => closeModal('bulkAddModal'));
document.getElementById('bulkAddClose').addEventListener('click', () => closeModal('bulkAddModal'));
// Ctrl+Enter: lưu nhanh ở cửa sổ soạn thẻ ("Lưu & thêm tiếp") và cửa sổ thêm nhiều thẻ.
// Bắt ở cấp toàn trang để vẫn chạy khi con trỏ không nằm trong ô nhập (vd. vừa bấm vào chỗ trống)
document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.key !== 'Enter') return;
  if (!document.getElementById('cardModal').classList.contains('hidden')) {
    e.preventDefault();
    saveCard(true);
  } else if (!document.getElementById('bulkAddModal').classList.contains('hidden')) {
    e.preventDefault();
    saveBulkCards();
  } else if (!document.getElementById('mathModal').classList.contains('hidden')) {
    e.preventDefault();
    saveMathEditor();
  } else if (!document.getElementById('trackerModal').classList.contains('hidden')) {
    e.preventDefault();
    saveTrackerModal();
  }
});
document.getElementById('cardModalClose').addEventListener('click', () => closeModal('cardModal'));
setupImageUpload('front'); setupImageUpload('back');

// ================================================================
// STUDY VIEW
// ================================================================
let studyInterleavedMode = false;
let studySelectedDecks = new Set();
let pendingStudyDeckIds = [];
let studyMode = 'flip';
// 'back-to-front': Nhìn nghĩa -> Gõ tiếng Anh | 'front-to-back': Nhìn tiếng Anh -> Gõ nghĩa
let studyDirection = db.settings.studyDirection || 'back-to-front';

function updateInterleavedSelectionUI() {
  document.getElementById('selectedDeckCount').textContent = studySelectedDecks.size;
  document.getElementById('continueToModeBtn').disabled = studySelectedDecks.size === 0;
}

function renderStudySetup() {
  document.getElementById('studySetup').classList.remove('hidden');
  document.getElementById('studyModeSelect').classList.add('hidden');
  document.getElementById('studySession').classList.add('hidden');
  studyInterleavedMode = false;
  studySelectedDecks.clear();
  updateInterleavedSelectionUI();
  document.getElementById('interleavedBar').classList.add('hidden');
  document.getElementById('interleavedToggleBtn').textContent = '🔀 Học xen kẽ';

  renderStudyNotes();
  const list = document.getElementById('studyDeckList');
  list.innerHTML = '';

  if (db.decks.length === 0) {
    list.innerHTML = `<div class="empty-state"><div class="empty-icon">📭</div><p>Chưa có deck nào.</p><button class="btn btn-primary" onclick="navigateTo('decks')">Tạo Deck</button></div>`;
    return;
  }

  let hasAny = false;
  db.decks.forEach(deck => {
    const queue = getStudyQueue([deck.id]);
    const deckCards = db.cards.filter(c => c.deckId === deck.id);
    const el = document.createElement('div');
    el.className = 'study-deck-option';
    el.dataset.deckId = deck.id;

    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.style.display = 'none';
    cb.addEventListener('change', () => {
      if (cb.checked) studySelectedDecks.add(deck.id); else studySelectedDecks.delete(deck.id);
      updateInterleavedSelectionUI();
    });

    let statusText = '';
    if (deckCards.length === 0) {
      statusText = 'Chưa có thẻ nào (hãy thêm thẻ)';
    } else if (queue.length > 0) {
      statusText = `${queue.length} thẻ cần học hôm nay`;
    } else {
      statusText = `✅ Đã xong lịch hôm nay · Bấm để ôn tự do (${deckCards.length} thẻ)`;
    }

    el.innerHTML = `
      <span class="deck-emoji">${escHtml(deck.emoji || '📚')}</span>
      <div class="study-deck-info">
        <strong>${escHtml(deck.name)}</strong>
        <span>${statusText}</span>
      </div>
      <span style="color:var(--text-3)">▶</span>`;

    el.prepend(cb);

    el.addEventListener('click', e => {
      if (e.target === cb) return;
      if (studyInterleavedMode) {
        cb.checked = !cb.checked; cb.dispatchEvent(new Event('change'));
      } else {
        if (deckCards.length === 0) {
          showToast('Deck này chưa có thẻ nào! Hãy thêm thẻ trước khi học.', 'warning');
          return;
        }
        goToModeSelect([deck.id]);
      }
    });

    list.appendChild(el);
    if (deckCards.length > 0) hasAny = true;
  });

  if (!hasAny && db.decks.length > 0) {
    const msg = document.createElement('div');
    msg.className = 'empty-state';
    msg.innerHTML = `<div class="empty-icon">📭</div><p>Các deck của bạn chưa có thẻ nào.</p><p style="font-size:.85rem;color:var(--text-3);margin-top:.5rem">Vào mục Thư viện để thêm thẻ từ vựng nhé.</p>`;
    list.appendChild(msg);
  }
}

// Ghi chú đến hạn ôn trên trang "Học ngay" (trước đây chỉ có ở Trang chủ: số trên menu có đếm ghi chú,
// vào "Học ngay" lại chỉ thấy deck flashcard)
function renderStudyNotes() {
  const list = document.getElementById('studyNoteList');
  const title = document.getElementById('studyNotesTitle');
  if (!list || !title) return;
  const due = getDueNotes();
  title.textContent = due.length ? `📝 Ghi chú cần ôn hôm nay (${due.length})` : '📝 Ghi chú';
  list.innerHTML = '';
  if (!due.length) {
    const reviewable = db.notes.some(n => !n.noReview && noteHasContent(n));
    list.innerHTML = `<div class="study-notes-empty">✅ Không có ghi chú nào cần ôn hôm nay${reviewable ? ' · <a href="#" id="studyGoNotesLink">Mở Ghi chú</a> để ôn tự do' : ''}</div>`;
    list.querySelector('#studyGoNotesLink')?.addEventListener('click', e => { e.preventDefault(); navigateTo('notes'); });
    return;
  }
  due.forEach(note => {
    const el = document.createElement('div');
    el.className = 'study-deck-option study-note-option';
    el.innerHTML = `
      <span class="deck-emoji">📝</span>
      <div class="study-deck-info">
        <strong>${escHtml(note.title || 'Chưa có tiêu đề')}</strong>
        <span>${!note.dueDate ? 'Chưa ôn lần nào' : `Đến hạn ôn lại · đã ôn ${note.totalReviews || 0} lần`}</span>
      </div>
      <span class="study-note-go">📖 Ôn</span>`;
    el.addEventListener('click', () => openNoteReview(note.id));
    list.appendChild(el);
  });
}

// Sau khi ôn / đặt lại ghi chú: cập nhật số trên menu và danh sách đang mở
function refreshAfterNoteReview() {
  updateStudyBadge();
  if (currentView === 'home') renderHome();
  if (currentView === 'notes') renderNotesView();
  if (currentView === 'study') {
    renderStudyNotes();
    updateCompleteNotesBtn();
  }
}

function updateCompleteNotesBtn() {
  const btn = document.getElementById('completeNotesBtn');
  if (!btn) return;
  const n = getDueNotes().length;
  btn.classList.toggle('hidden', n === 0);
  btn.textContent = `📝 Ôn ${n} ghi chú đến hạn`;
}
document.getElementById('completeNotesBtn')?.addEventListener('click', () => {
  renderStudySetup();
  document.getElementById('studyNotesTitle')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

document.getElementById('interleavedToggleBtn').addEventListener('click', () => {
  studyInterleavedMode = !studyInterleavedMode;
  const bar = document.getElementById('interleavedBar');
  bar.classList.toggle('hidden', !studyInterleavedMode);
  document.getElementById('interleavedToggleBtn').textContent = studyInterleavedMode ? '✕ Hủy xen kẽ' : '🔀 Học xen kẽ';
  document.querySelectorAll('.study-deck-option input[type=checkbox]').forEach(cb => {
    cb.style.display = studyInterleavedMode ? '' : 'none';
  });
  if (!studyInterleavedMode) { studySelectedDecks.clear(); document.querySelectorAll('.study-deck-option input[type=checkbox]').forEach(cb => cb.checked = false); }
  // Trước đây tắt rồi bật lại vẫn hiện "Đã chọn 2 deck" và nút Tiếp tục bấm được dù chưa chọn gì
  updateInterleavedSelectionUI();
});

document.getElementById('continueToModeBtn').addEventListener('click', () => {
  if (studySelectedDecks.size === 0) return;
  goToModeSelect([...studySelectedDecks]);
});

function goToModeSelect(deckIds) {
  pendingStudyDeckIds = deckIds;
  const names = deckIds.map(id => db.decks.find(d => d.id === id)?.name || '').filter(Boolean).join(', ');
  const queue = getStudyQueue(deckIds);
  const totalCards = db.cards.filter(c => deckIds.includes(c.deckId)).length;
  const statusNote = queue.length > 0 
    ? `${queue.length} thẻ cần ôn theo lịch SM-2` 
    : `Ôn tập tự do (${totalCards} thẻ)`;
  document.getElementById('modeSelectedInfo').textContent = `Deck: ${names} · ${statusNote}`;
  document.getElementById('studySetup').classList.add('hidden');
  document.getElementById('studyModeSelect').classList.remove('hidden');
  // Chọn sẵn chế độ đã dùng lần trước (trước đây lần nào cũng bị đặt lại về "Lật thẻ")
  studyMode = db.settings.lastStudyMode || 'flip';
  document.querySelectorAll('.mode-btn').forEach(b => b.classList.toggle('selected', b.dataset.mode === studyMode));
  // Sync study direction buttons
  document.querySelectorAll('.study-direction-btn').forEach(b => {
    b.classList.toggle('selected', b.dataset.direction === studyDirection);
  });
}

document.getElementById('backToSetupBtn').addEventListener('click', () => {
  document.getElementById('studySetup').classList.remove('hidden');
  document.getElementById('studyModeSelect').classList.add('hidden');
});

document.querySelectorAll('.mode-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected'); studyMode = btn.dataset.mode;
  });
});

document.querySelectorAll('.study-direction-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.study-direction-btn').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
    studyDirection = btn.dataset.direction || 'back-to-front';
    db.settings.studyDirection = studyDirection;
  });
});

document.getElementById('startStudyConfirmBtn').addEventListener('click', () => {
  // Nhớ chế độ & hướng học cho lần sau (được lưu cùng lượt chấm thẻ đầu tiên)
  db.settings.lastStudyMode = studyMode;
  db.settings.studyDirection = studyDirection;
  let queue = getStudyQueue(pendingStudyDeckIds);
  if (queue.length === 0) {
    const allCards = db.cards.filter(c => pendingStudyDeckIds.includes(c.deckId));
    if (allCards.length === 0) {
      showToast('Deck này chưa có thẻ nào để học! Hãy thêm thẻ trước.', 'warning');
      return;
    }
    queue = db.settings.shuffle ? shuffleArray(allCards) : allCards;
    showToast('Chế độ ôn tập tự do (toàn bộ thẻ)', 'info');
  }
  startStudySession(pendingStudyDeckIds, studyMode, queue);
});

// ================================================================
// STUDY SESSION
// ================================================================
let studyState = {
  deckIds: [], mode: 'flip', queue: [], currentIndex: 0,
  isAnswerShown: false, stats: {}, currentCardMode: null,
  againQueue: [], ratings: new Map(),
};

function startStudySession(deckIds, mode, queue) {
  navigateTo('study');
  studyState = {
    deckIds, mode, queue, currentIndex: 0, isAnswerShown: false,
    stats: { again: 0, hard: 0, good: 0, easy: 0 },
    currentCardMode: null, againQueue: [],
    ratings: new Map(), // cardId → lần chấm trong buổi này (để chấm lại thì thay kết quả cũ)
  };

  const modeBadges = { flip: '🃏 Lật thẻ', type: '⌨️ Nhập đáp án', write: '✍️ Viết tay', quiz: '🎯 Trắc nghiệm', mixed: '🔀 Hỗn hợp' };
  document.getElementById('studyModeBadge').textContent = modeBadges[mode] || '';
  const modeSwitch = document.getElementById('studyModeSwitch');
  if (modeSwitch) modeSwitch.value = mode;

  document.getElementById('studySetup').classList.add('hidden');
  document.getElementById('studyModeSelect').classList.add('hidden');
  document.getElementById('studySession').classList.remove('hidden');
  document.getElementById('sessionComplete').classList.add('hidden');
  document.getElementById('flipModeArea').classList.remove('hidden');
  document.getElementById('typeModeArea').classList.add('hidden');
  document.getElementById('writeModeArea')?.classList.add('hidden');
  document.getElementById('quizModeArea').classList.add('hidden');
  document.getElementById('ratingPanel').classList.add('hidden');

  showStudyCard(0);
}

function getCardMode(mode) {
  if (mode === 'mixed') return ['flip','type','quiz'][Math.floor(Math.random()*3)];
  return mode;
}

function goToStudyCard(targetIndex) {
  if (!studyState.queue || studyState.queue.length === 0) return;
  if (targetIndex < 0) {
    showToast('Đang ở thẻ đầu tiên', 'info');
    return;
  }
  if (targetIndex >= studyState.queue.length) {
    showToast('Đang ở thẻ cuối cùng', 'info');
    return;
  }
  studyState.currentIndex = targetIndex;
  showStudyCard(targetIndex);
}

function showStudyCard(index) {
  const card = studyState.queue[index];
  if (!card) { endStudySession(); return; }

  studyState.isAnswerShown = false;
  studyState.currentCardMode = getCardMode(studyState.mode);

  // Quay lại thẻ đã chấm (phím ←) → cho biết chấm lại sẽ thay kết quả cũ
  const ratedNote = document.getElementById('studyRatedNote');
  const prevRating = studyState.ratings.get(card.id)?.rating;
  if (ratedNote) {
    ratedNote.textContent = prevRating ? `✓ Đã chấm thẻ này: ${RATING_LABELS[prevRating]} – chấm lại sẽ thay kết quả cũ` : '';
    ratedNote.classList.toggle('hidden', !prevRating);
  }

  // Progress
  const total = studyState.queue.length;
  const current1Based = index + 1;
  const pct = Math.round((current1Based / total) * 100);
  document.getElementById('studyProgressFill').style.width = `${pct}%`;
  document.getElementById('studyProgressText').textContent = `${current1Based} / ${total}`;

  // Quick navigation controls
  const jumpInput = document.getElementById('studyCardJumpInput');
  if (jumpInput) {
    jumpInput.value = current1Based;
    jumpInput.max = total;
  }
  const totalNav = document.getElementById('studyTotalCardsNav');
  if (totalNav) totalNav.textContent = total;

  const prevBtn = document.getElementById('studyPrevCardBtn');
  if (prevBtn) prevBtn.disabled = (index === 0);
  const nextBtn = document.getElementById('studyNextCardBtn');
  if (nextBtn) nextBtn.disabled = (index === total - 1);
  const floatPrev = document.getElementById('floatPrevCardBtn');
  if (floatPrev) floatPrev.disabled = (index === 0);
  const floatNext = document.getElementById('floatNextCardBtn');
  if (floatNext) floatNext.disabled = (index === total - 1);

  const starBtn = document.getElementById('studyStarCardBtn');
  if (starBtn) {
    starBtn.textContent = card.starred ? '⭐' : '☆';
    starBtn.classList.toggle('starred', !!card.starred);
  }

  // Audio
  const audioBar = document.getElementById('audioPlayerBar');
  const sourceInfo = document.getElementById('audioSourceInfo');
  const isAudioEnabled = (card.hasAudio !== false);
  if (isAudioEnabled) {
    audioBar.classList.remove('hidden');
    if (sourceInfo) {
      const isActiveRecallBack = studyDirection === 'back-to-front' && (studyState.currentCardMode === 'type' || studyState.currentCardMode === 'write');
      if (isActiveRecallBack) {
        sourceInfo.textContent = card.audio ? '💡 Gợi ý nghe âm thanh riêng (Phím P)' : '💡 Gợi ý nghe phát âm (Phím P)';
      } else {
        sourceInfo.textContent = card.audio ? '🔊 Âm thanh riêng' : '🔊 Nhấn để nghe (Phím P)';
      }
    }
  } else {
    audioBar.classList.add('hidden');
  }

  // Ô nhập của thẻ trước (chế độ Hỗn hợp) bị ẩn nhưng vẫn giữ focus → phím tắt tưởng đang gõ chữ
  const focused = document.activeElement;
  if (focused && focused !== document.body && document.getElementById('studySession').contains(focused)) focused.blur();

  // Hide all mode areas first
  window.MemoWriteStudy?.cancelPending?.();
  document.getElementById('flipModeArea').classList.add('hidden');
  document.getElementById('typeModeArea').classList.add('hidden');
  document.getElementById('writeModeArea')?.classList.add('hidden');
  document.getElementById('quizModeArea').classList.add('hidden');
  document.getElementById('ratingPanel').classList.add('hidden');

  if (studyState.currentCardMode === 'flip') showFlipCard(card);
  else if (studyState.currentCardMode === 'type') showTypeCard(card);
  else if (studyState.currentCardMode === 'write' && window.MemoWriteStudy) window.MemoWriteStudy.showCard(card);
  else if (studyState.currentCardMode === 'quiz') showQuizCard(card);
}

// Cài đặt "Tự phát âm khi học" (trước đây bật/tắt đều không có tác dụng).
// Chỉ gọi khi mặt tiếng Anh đang hiện – không đọc trước khi người học trả lời (lộ đáp án).
function autoPlayCardAudio(card) {
  if (!db.settings.autoPlay || !card || card.hasAudio === false) return;
  setTimeout(() => {
    if (currentView === 'study' && studyState.queue[studyState.currentIndex] === card) playStudyAudio();
  }, 150);
}

// --- FLIP MODE ---
function showFlipCard(card) {
  document.getElementById('flipModeArea').classList.remove('hidden');
  const flipHint = document.getElementById('flipHint');
  if (flipHint) {
    flipHint.style.opacity = '1';
    flipHint.innerHTML = (card.hasAudio !== false)
      ? 'Nhấn vào thẻ hoặc <kbd>Space</kbd> để lật · Phím <kbd>←</kbd> <kbd>→</kbd> chuyển thẻ · Phím <kbd>P</kbd> phát âm'
      : 'Nhấn vào thẻ hoặc <kbd>Space</kbd> để lật · Phím <kbd>←</kbd> <kbd>→</kbd> chuyển thẻ';
  }
  const flashcard = document.getElementById('flashcard');
  flashcard.classList.remove('flipped');

  renderCardContent('cardFront', card.front, card.frontImage);
  renderCardContent('cardBack', card.back, card.backImage);

  const exEl = document.getElementById('cardExampleDisplay');
  if (card.example) { exEl.textContent = card.example; exEl.classList.remove('hidden'); }
  else exEl.classList.add('hidden');

  const base = cardBeforeSessionRating(card);
  autoPlayCardAudio(card);
  document.getElementById('ratingAgainNext').textContent = previewInterval(base, 1);
  document.getElementById('ratingHardNext').textContent = previewInterval(base, 2);
  document.getElementById('ratingGoodNext').textContent = previewInterval(base, 3);
  document.getElementById('ratingEasyNext').textContent = previewInterval(base, 4);

  flashcard.focus();
}

// Bấm vào thẻ là lật NGAY – trừ khi lần bấm đó là để bôi đen chữ copy (kéo chuột, nhấp ba chọn cả dòng).
// Nhấp đúp để chọn từ: lần bấm đầu đã lật → lần bấm thứ hai hoàn lại (thẻ chỉ nhích nhẹ rồi về), giữ chữ vừa chọn.
// (Trước đây chờ 0,23 giây mới lật để phân biệt nhấp đúp → mỗi lần lật thẻ đều có cảm giác trễ)
let selectionAtMouseDown = '';
let lastClickFlip = null; // { at, wasShown }
let ratingPanelTimer = null;
document.getElementById('flashcard').addEventListener('mousedown', () => {
  selectionAtMouseDown = window.getSelection().toString();
});
document.getElementById('flashcard').addEventListener('click', e => {
  if (e.detail === 2 && lastClickFlip && performance.now() - lastClickFlip.at < 700) { undoClickFlip(); return; }
  if (e.detail > 1) return;
  const sel = window.getSelection().toString();
  if (sel.trim() && sel !== selectionAtMouseDown) return; // vừa kéo chuột bôi đen
  if (sel) window.getSelection().removeAllRanges();
  lastClickFlip = { at: performance.now(), wasShown: studyState.isAnswerShown };
  flipStudyCard();
});

function undoClickFlip() {
  const { wasShown } = lastClickFlip;
  lastClickFlip = null;
  document.getElementById('flashcard').classList.toggle('flipped');
  if (!wasShown) { // chưa thực sự xem đáp án → trả lại trạng thái chưa lật
    studyState.isAnswerShown = false;
    clearTimeout(ratingPanelTimer);
    document.getElementById('ratingPanel').classList.add('hidden');
    document.getElementById('flipHint').style.opacity = '';
  }
}

function flipStudyCard() {
  const flashcard = document.getElementById('flashcard');
  flashcard.classList.toggle('flipped');
  if (!studyState.isAnswerShown) {
    studyState.isAnswerShown = true;
    document.getElementById('flipHint').style.opacity = '0';
    clearTimeout(ratingPanelTimer);
    ratingPanelTimer = setTimeout(() => document.getElementById('ratingPanel').classList.remove('hidden'), 200);
  }
}

// --- TYPE MODE ---
function showTypeCard(card) {
  document.getElementById('typeModeArea').classList.remove('hidden');
  studyState.isAnswerShown = false; // nút "Đổi chiều" gọi lại hàm này sau khi đã xem đáp án
  const isBackToFront = studyDirection === 'back-to-front';

  const qText = isBackToFront ? card.back : card.front;
  const qImage = isBackToFront ? card.backImage : card.frontImage;
  renderCardContent('typeCardFront', qText, qImage);

  const sideLabel = document.getElementById('typeSideLabel');
  if (sideLabel) {
    sideLabel.textContent = isBackToFront ? '🇻🇳 Nghĩa tiếng Việt' : '🇬🇧 Từ tiếng Anh';
  }
  const dirLabel = document.getElementById('typeDirectionLabel');
  if (dirLabel) {
    dirLabel.textContent = isBackToFront ? '🇻🇳 Nhìn nghĩa ➔ 🇬🇧 Gõ tiếng Anh' : '🇬🇧 Nhìn tiếng Anh ➔ 🇻🇳 Gõ nghĩa';
  }

  const inputEl = document.getElementById('typeAnswerInput');
  inputEl.placeholder = isBackToFront ? 'Gõ từ tiếng Anh tương ứng...' : 'Gõ nghĩa tiếng Việt tương ứng...';
  inputEl.value = '';

  document.getElementById('typeInputWrap').classList.remove('hidden');
  document.getElementById('typeResultWrap').classList.add('hidden');
  inputEl.focus();
  if (!isBackToFront) autoPlayCardAudio(card);
}

function checkTypeAnswerAndShow() {
  const card = studyState.queue[studyState.currentIndex];
  if (!card || studyState.isAnswerShown) return;
  const isBackToFront = studyDirection === 'back-to-front';
  const targetAnswer = isBackToFront ? card.front : card.back;
  const answerInput = document.getElementById('typeAnswerInput');
  const userInput = answerInput.value;
  answerInput.blur(); // để phím Enter / 1 / 3 ở màn kết quả hoạt động
  const result = evaluateTypeAnswer(userInput, targetAnswer);
  const pct = result.pct;

  document.getElementById('typeInputWrap').classList.add('hidden');
  document.getElementById('typeResultWrap').classList.remove('hidden');

  const badge = document.getElementById('typeMatchBadge');
  if (pct >= 80) {
    badge.textContent = `✅ Chính xác ${pct}%`;
    badge.className = 'type-match-badge match-perfect';
  } else if (pct >= 55) {
    badge.textContent = `🟡 Gần đúng ${pct}% (Chấp nhận)`;
    badge.className = 'type-match-badge match-ok';
  } else {
    badge.textContent = `❌ Chưa khớp (${pct}%)`;
    badge.className = 'type-match-badge match-bad';
  }

  document.getElementById('typeYourAnswer').textContent = userInput || '(trống)';
  document.getElementById('typeCorrectAnswer').textContent = targetAnswer;

  const ex = document.getElementById('typeExampleDisplay');
  if (card.example) { ex.textContent = card.example; ex.classList.remove('hidden'); } else ex.classList.add('hidden');

  // Phím Enter ở màn kết quả sẽ chọn theo gợi ý này
  studyState.typeSuggestedRating = result.status === 'bad' ? 1 : 3;
  studyState.isAnswerShown = true;
  if (isBackToFront) autoPlayCardAudio(card);
}

document.getElementById('typeSubmitBtn').addEventListener('click', checkTypeAnswerAndShow);
document.getElementById('typeAnswerInput').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  // Chặn lan ra phím tắt toàn trang: nếu không, cùng 1 lần Enter vừa kiểm tra vừa chuyển luôn sang thẻ sau
  e.preventDefault();
  e.stopPropagation();
  checkTypeAnswerAndShow();
});

const typeSwitchBtn = document.getElementById('typeSwitchDirectionBtn');
if (typeSwitchBtn) {
  typeSwitchBtn.addEventListener('click', () => {
    studyDirection = studyDirection === 'back-to-front' ? 'front-to-back' : 'back-to-front';
    db.settings.studyDirection = studyDirection;
    document.querySelectorAll('.study-direction-btn').forEach(b => {
      b.classList.toggle('selected', b.dataset.direction === studyDirection);
    });
    const currentCard = studyState.queue[studyState.currentIndex];
    if (currentCard) {
      showTypeCard(currentCard);
    }
    showToast(studyDirection === 'back-to-front' ? 'Chuyển sang: Nhìn nghĩa ➔ Gõ tiếng Anh' : 'Chuyển sang: Nhìn tiếng Anh ➔ Gõ nghĩa', 'info');
  });
}

// --- QUIZ MODE ---
function showQuizCard(card) {
  document.getElementById('quizModeArea').classList.remove('hidden');
  const isBackToFront = studyDirection === 'back-to-front';

  const qText = isBackToFront ? card.back : card.front;
  const qImage = isBackToFront ? card.backImage : card.frontImage;
  renderCardContent('quizCardFront', qText, qImage);

  // Target answer text:
  const correctText = isBackToFront ? card.front : card.back;
  // Chọn 3 đáp án nhiễu KHÁC NHAU và khác đáp án đúng (thẻ trùng nghĩa từng tạo ra 2 lựa chọn
  // giống hệt nhau, 1 cái bị chấm sai)
  const seen = new Set([normalizeAnswer(correctText)]);
  const wrong3 = [];
  for (const c of shuffleArray(db.cards.filter(c => studyState.deckIds.includes(c.deckId) && c.id !== card.id))) {
    const text = isBackToFront ? c.front : c.back;
    const key = normalizeAnswer(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    wrong3.push({ text, correct: false });
    if (wrong3.length === 3) break;
  }
  // Deck ít hơn 4 thẻ → mượn thêm phương án nhiễu từ các deck khác để đủ 4 lựa chọn
  if (wrong3.length < 3) {
    for (const c of shuffleArray(db.cards.filter(c => !studyState.deckIds.includes(c.deckId) && c.id !== card.id))) {
      const text = isBackToFront ? c.front : c.back;
      const key = normalizeAnswer(text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      wrong3.push({ text, correct: false });
      if (wrong3.length === 3) break;
    }
  }
  const options = shuffleArray([{ text: correctText, correct: true }, ...wrong3]);

  document.getElementById('quizResult').classList.add('hidden');
  const optEls = document.querySelectorAll('.quiz-opt');
  optEls.forEach((el, i) => {
    el.textContent = options[i]?.text || '';
    el.className = 'quiz-opt';
    el.disabled = false;
    el.onclick = () => handleQuizAnswer(card, options[i]?.correct, el, optEls, options, correctText);
  });

  // If not enough options, hide extras
  for (let i = wrong3.length + 1; i < 4; i++) { optEls[i].style.display = 'none'; }
  for (let i = 0; i <= wrong3.length; i++) { optEls[i].style.display = ''; }
  if (!isBackToFront) autoPlayCardAudio(card);
}

function handleQuizAnswer(card, isCorrect, clickedEl, allEls, options, correctText) {
  allEls.forEach(el => { el.disabled = true; });
  allEls.forEach((el, i) => { if (options[i]?.correct) el.classList.add('correct'); });
  if (!isCorrect) clickedEl.classList.add('wrong');

  const rating = isCorrect ? 3 : 1;
  applyRating(card, rating);

  document.getElementById('quizResultIcon').textContent = isCorrect ? '🎉' : '❌';
  document.getElementById('quizResultText').textContent = isCorrect ? 'Chính xác!' : `Đáp án: ${correctText || card.back}`;
  const ex = document.getElementById('quizExampleDisplay');
  if (card.example) { ex.textContent = card.example; ex.classList.remove('hidden'); } else ex.classList.add('hidden');
  document.getElementById('quizResult').classList.remove('hidden');
  studyState.isAnswerShown = true;
  if (studyDirection === 'back-to-front') autoPlayCardAudio(card);
}

document.getElementById('quizNextBtn').addEventListener('click', nextStudyCard);

// --- RATING & NAVIGATION ---
// Chỉ các nút có data-rating (bảng đánh giá lật thẻ + nhập đáp án). Trước đây chọn cả '.rating-btn'
// → nút đánh giá trong modal "Ôn ghi chú" cũng chấm luôn 1 flashcard đang dở trong phiên học (rating NaN).
document.querySelectorAll('.rating-btn[data-rating]').forEach(btn => {
  btn.addEventListener('click', () => {
    const rating = parseInt(btn.dataset.rating, 10);
    const card = studyState.queue[studyState.currentIndex];
    if (!card || !studyState.isAnswerShown) return; // chặn bấm đúp chấm luôn thẻ sau
    applyRating(card, rating);
    nextStudyCard();
  });
});

const RATING_LABELS = { 1: '😵 Quên / Sai', 2: '😓 Khó', 3: '🙂 Tốt / Đúng', 4: '😄 Dễ' };
const STAT_KEYS = ['', 'again', 'hard', 'good', 'easy'];
// Các trường lịch ôn của thẻ – lưu lại trước khi chấm để có thể chấm lại
const CARD_SCHEDULE_FIELDS = ['state', 'repetitions', 'interval', 'easeFactor', 'dueDate', 'totalReviews', 'againCount', 'introducedOn', 'lastReviewedOn'];

// Trạng thái thẻ TRƯỚC lần chấm trong buổi học này (dùng để xem trước khoảng cách ôn khi chấm lại)
function cardBeforeSessionRating(card) {
  const prev = studyState.ratings.get(card.id);
  return prev ? { ...card, ...prev.snapshot } : card;
}

function applyRating(card, rating) {
  if (!card || ![1, 2, 3, 4].includes(rating)) return;
  const today = todayStr();
  const cardInDB = db.cards.find(c => c.id === card.id);
  const target = cardInDB || card;
  const prev = studyState.ratings.get(card.id);

  // Quay lại thẻ đã chấm (phím ←) rồi chấm lại → hoàn tác lần chấm trước, coi như chấm lần đầu.
  // Trước đây bị cộng dồn thống kê, và đổi ý từ "Quên" sang "Tốt" không có tác dụng.
  if (prev) {
    CARD_SCHEDULE_FIELDS.forEach(k => {
      if (prev.snapshot[k] === undefined) delete target[k]; else target[k] = prev.snapshot[k];
    });
    const prevKey = STAT_KEYS[prev.rating];
    if (studyState.stats[prevKey] > 0) studyState.stats[prevKey]--;
    // Vừa đồng bộ xong thì lượt ôn là một đối tượng khác cùng nội dung → so nội dung
    const same = r => r === prev.review || (r.cardId === card.id && r.date === prev.review.date && r.rating === prev.review.rating);
    let idx = db.reviews.length - 1;
    while (idx >= 0 && !same(db.reviews[idx])) idx--;
    if (idx >= 0) db.reviews.splice(idx, 1);
    studyState.againQueue = studyState.againQueue.filter(c => c.id !== card.id);
  }

  const snapshot = {};
  CARD_SCHEDULE_FIELDS.forEach(k => { snapshot[k] = target[k]; });

  const isSameDayExtra = (target.dueDate && target.dueDate > today);
  const updated = sm2Review(target, rating, isSameDayExtra);
  // Ghi nhận ngày học để tính giới hạn thẻ mới / thẻ ôn theo NGÀY
  if (isNew(target)) target.introducedOn = today;
  target.lastReviewedOn = today;
  Object.assign(target, {
    state: updated.state,
    repetitions: updated.repetitions,
    interval: updated.interval,
    easeFactor: updated.easeFactor,
    dueDate: updated.dueDate,
  });
  target.totalReviews = (target.totalReviews || 0) + 1;
  if (rating === 1) {
    target.againCount = (target.againCount || 0) + 1;
    studyState.againQueue.push({ ...target });
  }

  const statKey = STAT_KEYS[rating];
  if (studyState.stats[statKey] !== undefined) studyState.stats[statKey]++;

  if (!prev) db.activity[today] = (db.activity[today] || 0) + 1;
  const review = { cardId: card.id, date: today, rating };
  db.reviews.push(review);
  studyState.ratings.set(card.id, { snapshot, rating, review });
  recordStudyDay();
  saveDB();

  updateStudyBadge();
}

function nextStudyCard() {
  studyState.currentIndex++;
  if (studyState.currentIndex >= studyState.queue.length) endStudySession();
  else showStudyCard(studyState.currentIndex);
}

function endStudySession() {
  setStudyZen(false);
  document.getElementById('flipModeArea').classList.add('hidden');
  document.getElementById('typeModeArea').classList.add('hidden');
  document.getElementById('writeModeArea')?.classList.add('hidden');
  document.getElementById('quizModeArea').classList.add('hidden');
  document.getElementById('ratingPanel').classList.add('hidden');
  document.getElementById('sessionComplete').classList.remove('hidden');
  document.getElementById('studyProgressFill').style.width = '100%';
  document.getElementById('studyProgressText').textContent = `${studyState.queue.length} / ${studyState.queue.length}`;

  document.getElementById('completeAgain').textContent = studyState.stats.again || 0;
  document.getElementById('completeHard').textContent = studyState.stats.hard || 0;
  document.getElementById('completeGood').textContent = studyState.stats.good || 0;
  document.getElementById('completeEasy').textContent = studyState.stats.easy || 0;
  updateCompleteNotesBtn(); // học xong flashcard → nhắc luôn ghi chú đến hạn (nếu có)
}

document.getElementById('exitStudyBtn').addEventListener('click', () => { setStudyZen(false); renderStudySetup(); });
document.getElementById('studyModeSwitch')?.addEventListener('change', e => {
  const next = e.target.value;
  if (!next || !studyState.queue || studyState.queue.length === 0) return;
  if (!document.getElementById('sessionComplete')?.classList.contains('hidden')) return;
  studyState.mode = next;
  studyMode = next;
  if (db?.settings) db.settings.lastStudyMode = next;
  const modeBadges = { flip: '🃏 Lật thẻ', type: '⌨️ Nhập đáp án', write: '✍️ Viết tay', quiz: '🎯 Trắc nghiệm', mixed: '🔀 Hỗn hợp' };
  const badge = document.getElementById('studyModeBadge');
  if (badge) badge.textContent = modeBadges[next] || '';
  showStudyCard(studyState.currentIndex);
});
// Nút ghi "Về thư viện" nhưng trước đây lại quay về màn chọn deck
document.getElementById('backToDecksBtn').addEventListener('click', () => navigateTo('decks'));
document.getElementById('studyAgainBtn').addEventListener('click', () => {
  if (studyState.againQueue.length === 0) { showToast('Không có thẻ nào cần học lại!', 'info'); return; }
  startStudySession(studyState.deckIds, studyState.mode, shuffleArray(studyState.againQueue));
});

// Audio playback (Instant response on manual click)
let preferredEnVoice = null;
function initSpeechVoices() {
  if (!('speechSynthesis' in window)) return;
  const pick = () => {
    try {
      const voices = window.speechSynthesis.getVoices();
      if (!voices || !voices.length) return;
      preferredEnVoice = voices.find(v => (v.lang === 'en-US' || v.lang === 'en-GB') && (v.name.includes('Natural') || v.name.includes('Online') || v.name.includes('Google') || v.name.includes('Jenny') || v.name.includes('Guy') || v.name.includes('Aria') || v.name.includes('Samantha')))
                      || voices.find(v => v.lang.startsWith('en'))
                      || null;
    } catch (e) {}
  };
  pick();
  if (typeof window.speechSynthesis.onvoiceschanged !== 'undefined') {
    window.speechSynthesis.onvoiceschanged = pick;
  }
}
initSpeechVoices();

let currentPlayingAudio = null;

function playAudioForCard(card, startAnim, stopAnim) {
  if (!card) return;

  if (card.hasAudio === false) {
    showToast('Thẻ này đã tắt âm thanh phát âm', 'info');
    if (stopAnim) stopAnim();
    return;
  }

  const cleanText = cleanWordForAudio(card.front);

  // Dừng bất kỳ âm thanh / speech nào đang phát trước đó
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  if (currentPlayingAudio) {
    currentPlayingAudio.pause();
    currentPlayingAudio.currentTime = 0;
    currentPlayingAudio = null;
  }
  const studyAudio = document.getElementById('studyAudio');
  if (studyAudio) {
    studyAudio.pause();
    studyAudio.currentTime = 0;
  }

  // 1. Nếu thẻ có file âm thanh riêng (base64 data/blob hoặc link)
  if (card.audio) {
    const audio = new Audio(card.audio);
    currentPlayingAudio = audio;
    if (startAnim) startAnim();
    audio.onended = () => {
      currentPlayingAudio = null;
      if (stopAnim) stopAnim();
    };
    audio.onerror = () => {
      currentPlayingAudio = null;
      speakWithWebSpeech(cleanText, startAnim, stopAnim);
    };
    audio.play().catch(() => {
      currentPlayingAudio = null;
      speakWithWebSpeech(cleanText, startAnim, stopAnim);
    });
    return;
  }

  // 2. Phát âm bản ngữ tức thì 0ms (Web Speech API)
  speakWithWebSpeech(cleanText, startAnim, stopAnim);
}

function playStudyAudio() {
  const card = studyState.queue[studyState.currentIndex];
  if (!card) return;

  const btn = document.getElementById('audioPlayBtn');
  const wave = document.getElementById('audioWave');

  const startAnim = () => { btn?.classList.add('playing'); wave?.classList.add('animating'); };
  const stopAnim = () => { btn?.classList.remove('playing'); wave?.classList.remove('animating'); };

  playAudioForCard(card, startAnim, stopAnim);
}

function speakWithWebSpeech(cleanText, startAnim, stopAnim) {
  if (!cleanText) {
    if (stopAnim) stopAnim();
    return;
  }

  if (!('speechSynthesis' in window)) {
    const audio = document.getElementById('studyAudio');
    if (audio) {
      audio.src = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=en&q=${encodeURIComponent(cleanText)}`;
      audio.onended = stopAnim;
      audio.onerror = stopAnim;
      audio.play().catch(stopAnim);
    }
    return;
  }

  // Critical for Chromium: cancel + resume prevents frozen/delayed audio queue
  window.speechSynthesis.cancel();
  window.speechSynthesis.resume();

  const utter = new SpeechSynthesisUtterance(cleanText);
  utter.lang = 'en-US';
  utter.rate = 0.95;

  if (preferredEnVoice) {
    utter.voice = preferredEnVoice;
  } else {
    try {
      const voices = window.speechSynthesis.getVoices();
      const en = voices.find(v => (v.lang === 'en-US' || v.lang === 'en-GB') && (v.name.includes('Natural') || v.name.includes('Google') || v.name.includes('Samantha') || v.name.includes('David') || v.name.includes('Zira')))
              || voices.find(v => v.lang.startsWith('en'));
      if (en) {
        preferredEnVoice = en;
        utter.voice = en;
      }
    } catch (e) {}
  }

  utter.onstart = () => { if (startAnim) startAnim(); };
  utter.onend = () => { if (stopAnim) stopAnim(); };
  utter.onerror = () => { if (stopAnim) stopAnim(); };

  window.speechSynthesis.speak(utter);
}

document.getElementById('audioPlayBtn').addEventListener('click', playStudyAudio);

// Quick navigation button listeners
document.getElementById('studyPrevCardBtn')?.addEventListener('click', () => {
  goToStudyCard(studyState.currentIndex - 1);
});
document.getElementById('studyNextCardBtn')?.addEventListener('click', () => {
  goToStudyCard(studyState.currentIndex + 1);
});
document.getElementById('floatPrevCardBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  goToStudyCard(studyState.currentIndex - 1);
});
document.getElementById('floatNextCardBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  goToStudyCard(studyState.currentIndex + 1);
});
document.getElementById('studyCardJumpInput')?.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    // Không để phím Enter này lan ra phím tắt toàn trang (có thể "sang câu sau" thêm lần nữa)
    e.stopPropagation();
    const val = parseInt(e.target.value);
    if (!isNaN(val)) goToStudyCard(val - 1);
    e.target.blur();
  }
});
document.getElementById('studyJumpGoBtn')?.addEventListener('click', () => {
  const val = parseInt(document.getElementById('studyCardJumpInput').value);
  if (!isNaN(val)) goToStudyCard(val - 1);
});

// Helper: render card content
function renderCardContent(containerId, text, imageData) {
  const container = document.getElementById(containerId);
  container.innerHTML = '';
  if (imageData) {
    const img = document.createElement('img');
    img.src = imageData; img.className = 'card-content-img'; container.appendChild(img);
  }
  if (text) {
    const div = document.createElement('div');
    div.className = 'card-content-text'; div.textContent = text; container.appendChild(div);
  }
}

// Keyboard shortcuts
document.addEventListener('keydown', e => {
  if (currentView !== 'study') return;
  if (!document.getElementById('studySession') || document.getElementById('studySession').classList.contains('hidden')) return;
  if (!document.getElementById('sessionComplete').classList.contains('hidden')) return;
  // Đang mở cửa sổ (vd. sửa thẻ) → phím bấm thuộc về cửa sổ đó, không lật/chấm thẻ phía sau
  if (document.querySelector('.modal-overlay:not(.hidden)')) return;

  const inTypeInput = document.activeElement === document.getElementById('typeAnswerInput')
    || document.activeElement === document.getElementById('writeRecognizedInput');
  const isTyping = (document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA'));

  // Quick Card Navigation via Arrow keys:
  // Allowed when not typing text inside input (or with Alt+Arrow if typing in Type Mode)
  if (!isTyping) {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      goToStudyCard(studyState.currentIndex - 1);
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      goToStudyCard(studyState.currentIndex + 1);
      return;
    }
  } else if (inTypeInput) {
    if (e.altKey && e.key === 'ArrowLeft') {
      e.preventDefault();
      goToStudyCard(studyState.currentIndex - 1);
      return;
    }
    if (e.altKey && e.key === 'ArrowRight') {
      e.preventDefault();
      goToStudyCard(studyState.currentIndex + 1);
      return;
    }
  }

  // Phím tắt phát âm chủ động:
  // - P hoặc A khi không nhập văn bản
  // - Alt+P hoặc Alt+A khi đang trong ô nhập
  // (Không bắt Ctrl+A / Ctrl+P: để còn chọn hết chữ trên thẻ để copy)
  const isAudioShortcut = !e.ctrlKey && !e.metaKey && (
    (!isTyping && (e.key === 'p' || e.key === 'P' || e.key === 'a' || e.key === 'A'))
    || (isTyping && e.altKey && (e.key === 'p' || e.key === 'P' || e.key === 'a' || e.key === 'A')));
  if (isAudioShortcut) {
    e.preventDefault();
    playStudyAudio();
    return;
  }

  if (e.code === 'Space' && !inTypeInput && !isTyping) {
    e.preventDefault();
    if (studyState.currentCardMode === 'flip') flipStudyCard();
  }
  if (studyState.isAnswerShown && studyState.currentCardMode === 'flip' && !isTyping) {
    if (['1', '2', '3', '4'].includes(e.key)) {
      document.querySelector(`#ratingPanel .rating-btn[data-rating="${e.key}"]`)?.click();
    }
  }
  // Nhập đáp án – sau khi xem kết quả: Enter = theo gợi ý, 1 = Sai, 3 = Đúng
  if (studyState.isAnswerShown && studyState.currentCardMode === 'type' && !isTyping) {
    const key = e.key === 'Enter' ? String(studyState.typeSuggestedRating || 3) : e.key;
    if (key === '1' || key === '3') {
      e.preventDefault();
      document.querySelector(`#typeResultWrap .rating-btn[data-rating="${key}"]`)?.click();
      return;
    }
  }
  // Viết tay – Ctrl+Z hoàn tác nét, Enter kiểm tra / chấm điểm, 1–4 chấm điểm
  if (studyState.currentCardMode === 'write' && !isTyping) {
    if (!studyState.isAnswerShown && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      window.MemoWriteStudy?.undo();
      return;
    }
    if (!studyState.isAnswerShown && e.key === 'Enter') {
      e.preventDefault();
      window.MemoWriteStudy?.checkAnswer();
      return;
    }
    if (studyState.isAnswerShown) {
      const key = e.key === 'Enter' ? String(studyState.typeSuggestedRating || 3) : e.key;
      if (['1', '2', '3', '4'].includes(key)) {
        e.preventDefault();
        document.querySelector(`#writeResultWrap .rating-btn[data-rating="${key}"]`)?.click();
        return;
      }
    }
  }
  // Trắc nghiệm: 1–4 chọn đáp án, Enter = câu tiếp theo
  if (studyState.currentCardMode === 'quiz' && !isTyping) {
    if (!studyState.isAnswerShown && ['1', '2', '3', '4'].includes(e.key)) {
      const opt = document.querySelectorAll('.quiz-opt')[Number(e.key) - 1];
      if (opt && opt.style.display !== 'none' && !opt.disabled) opt.click();
      return;
    }
    if (studyState.isAnswerShown && e.key === 'Enter') {
      e.preventDefault();
      document.getElementById('quizNextBtn').click();
      return;
    }
  }
  if ((e.key === 'e' || e.key === 'E') && !isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    editCurrentStudyCard();
    return;
  }
  if ((e.key === 's' || e.key === 'S') && !isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    toggleStarCurrentStudyCard();
    return;
  }
  if ((e.key === 'z' || e.key === 'Z') && !isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    setStudyZen(!document.body.classList.contains('study-zen'));
    return;
  }
});

function setStudyZen(on) {
  document.body.classList.toggle('study-zen', !!on);
  const btn = document.getElementById('studyZenBtn');
  if (btn) {
    btn.classList.toggle('active', !!on);
    btn.textContent = on ? '✕ Thoát tập trung' : '🎯 Tập trung';
  }
}
document.getElementById('studyZenBtn')?.addEventListener('click', () => {
  setStudyZen(!document.body.classList.contains('study-zen'));
});

function toggleStarCurrentStudyCard() {
  if (!document.getElementById('sessionComplete').classList.contains('hidden')) return;
  const cur = studyState.queue[studyState.currentIndex];
  if (!cur) return;
  const card = db.cards.find(c => c.id === cur.id);
  if (!card) return;
  card.starred = !card.starred;
  cur.starred = card.starred;
  saveDB();
  const btn = document.getElementById('studyStarCardBtn');
  if (btn) {
    btn.textContent = card.starred ? '⭐' : '☆';
    btn.classList.toggle('starred', card.starred);
  }
  showToast(card.starred ? '⭐ Đã đánh dấu thẻ quan trọng' : 'Đã bỏ đánh dấu sao', 'info');
}
document.getElementById('studyStarCardBtn')?.addEventListener('click', toggleStarCurrentStudyCard);

// Sửa thẻ ngay trong lúc học (thấy gõ sai nghĩa/chính tả là sửa luôn, không phải thoát ra)
function editCurrentStudyCard() {
  if (!document.getElementById('sessionComplete').classList.contains('hidden')) return;
  const cur = studyState.queue[studyState.currentIndex];
  if (!cur) return;
  const card = db.cards.find(c => c.id === cur.id);
  if (!card) { showToast('Thẻ này đã bị xóa', 'warning'); return; }
  openCardModal(card.deckId, card.id);
}
document.getElementById('studyEditCardBtn').addEventListener('click', editCurrentStudyCard);

// Sau khi lưu thẻ vừa sửa → hiện lại thẻ đang học với nội dung mới
function refreshStudyCardAfterEdit() {
  if (currentView !== 'study' || document.getElementById('studySession').classList.contains('hidden')) return;
  if (!document.getElementById('sessionComplete').classList.contains('hidden')) return;
  const i = studyState.currentIndex;
  const cur = studyState.queue[i];
  if (!cur) return;
  studyState.queue[i] = db.cards.find(c => c.id === cur.id) || cur;
  showStudyCard(i);
}

// ================================================================
// SETTINGS VIEW
// ================================================================
function renderSettings() {
  const s = db.settings;
  document.getElementById('notifToggle').checked = s.notifEnabled;
  document.getElementById('notifTime').value = s.notifTime;
  document.getElementById('newCardsPerDay').value = s.newCardsPerDay;
  document.getElementById('reviewsPerDay').value = s.reviewsPerDay;
  document.getElementById('shuffleToggle').checked = s.shuffle;
  document.getElementById('autoPlayToggle').checked = s.autoPlay || false;
}

function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function saveSettings() {
  const notifTime = document.getElementById('notifTime').value;
  Object.assign(db.settings, {
    notifEnabled: document.getElementById('notifToggle').checked,
    // Ô giờ bị xóa trống → trước đây hẹn giờ lỗi (NaN) và bắn thông báo liên tục
    notifTime: /^\d{2}:\d{2}$/.test(notifTime) ? notifTime : '08:00',
    // Số âm từng làm "slice(0, -5)" bỏ mất thẻ cuối danh sách
    newCardsPerDay: clampInt(document.getElementById('newCardsPerDay').value, 0, 1000, 20),
    reviewsPerDay: clampInt(document.getElementById('reviewsPerDay').value, 0, 10000, 100),
    shuffle: document.getElementById('shuffleToggle').checked,
    autoPlay: document.getElementById('autoPlayToggle').checked,
  });
  saveDB();
  renderSettings(); // hiện lại giá trị đã chuẩn hóa
  scheduleNotification();
  updateStudyBadge();
}

document.getElementById('notifToggle').addEventListener('change', async e => {
  if (e.target.checked) {
    const ok = await requestNotifPermission();
    if (!ok) { e.target.checked = false; showToast('Quyền thông báo bị từ chối', 'error'); return; }
    showToast('Đã bật thông báo', 'success');
  }
  saveSettings();
});
['notifTime','newCardsPerDay','reviewsPerDay'].forEach(id => document.getElementById(id).addEventListener('change', saveSettings));
['shuffleToggle','autoPlayToggle'].forEach(id => document.getElementById(id).addEventListener('change', saveSettings));

document.getElementById('exportBtn').addEventListener('click', async () => {
  // File xuất phải tự chứa đủ ảnh (ảnh ghi chú đang lưu riêng → gắn lại vào ghi chú)
  const data = JSON.parse(JSON.stringify(db));
  const ids = data.notes.flatMap(n => [...(n.content || '').matchAll(/data-img-id="([a-f0-9]{32})"/g)].map(m => m[1]));
  await loadMissingNoteImages(ids);
  data.notes.forEach(n => { n.content = inlineNoteImages(n.content); });
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = `memoflash_${todayStr()}.json`; a.click();
  // Thu hồi ngay lập tức có thể làm hủy tải xuống trên một số trình duyệt (Firefox)
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  showToast('Đã xuất dữ liệu', 'success');
});

document.getElementById('importFile').addEventListener('change', async e => {
  const file = e.target.files[0]; if (!file) return;
  const ok = await showConfirm('Nhập dữ liệu', 'Dữ liệu trong file sẽ THAY THẾ toàn bộ deck, thẻ, ghi chú, giờ học và chi tiêu hiện có. Tiếp tục?');
  if (!ok) { e.target.value = ''; return; }
  const reader = new FileReader();
  reader.onload = ev => {
    let d;
    try {
      d = JSON.parse(ev.target.result);
      if (!d || !Array.isArray(d.decks) || !Array.isArray(d.cards)) throw new Error('Invalid');
    } catch { showToast('File không hợp lệ', 'error'); return; }
    // Thay THẬT SỰ toàn bộ dữ liệu. Trước đây Object.assign giữ lại các phần file không có
    // (vd. file cũ không có ghi chú → ghi chú hiện tại vẫn còn, trộn lẫn 2 bộ dữ liệu).
    replaceWholeDB(migrateDB(d), '📥 Đã nhập dữ liệu từ file');
  };
  reader.readAsText(file); e.target.value = '';
});

// Thay toàn bộ dữ liệu (Nhập file / Xóa toàn bộ), cho 15 giây để hoàn tác
function replaceWholeDB(next, message) {
  const before = JSON.stringify(db);
  const swapIn = data => { // giữ mốc đồng bộ Drive hiện tại: thay dữ liệu là một lần sửa, không phải quay về mốc cũ
    const sync = db._sync;
    replaceDB(data);
    if (sync) db._sync = sync; else delete db._sync;
  };
  resetEditingState();
  swapIn(next);
  saveDB();
  navigateTo(currentView === 'study' ? 'home' : currentView);
  showUndoToast(message, () => {
    resetEditingState();
    swapIn(migrateDB(JSON.parse(before)));
    saveDB();
    navigateTo(currentView === 'study' ? 'home' : currentView);
  }, 15000);
}

// Bỏ trạng thái đang mở/đang sửa trước khi thay toàn bộ dữ liệu (ghi chú đang mở có thể không còn)
function resetEditingState() {
  clearTimeout(noteAutoSaveTimer);
  activeNoteId = null;
  selectedFolderId = '__all__';
  hideNoteImageBar();
}

document.getElementById('resetBtn').addEventListener('click', async () => {
  const ok = await showConfirm('Xóa toàn bộ', 'Tất cả deck, thẻ, ghi chú, giờ học, chi tiêu và lịch sử sẽ bị xóa! (Bạn có 15 giây để bấm Hoàn tác ngay sau đó.)');
  if (!ok) return;
  replaceWholeDB(freshDB(), '🗑️ Đã xóa toàn bộ dữ liệu');
});

// ================================================================
// NOTES MODULE
// ================================================================
let activeNoteId = null;
let noteAutoSaveTimer = null;
let selectedNoteImg = null;
let currentHighlightColor = 'rgba(255, 235, 59, 0.45)';
let currentHighlightHex = '#fff59d';
let noteTtsSpeaking = false;
let noteTtsSession = 0;
// Người dùng đã tự sửa nội dung kể từ lúc mở ghi chú chưa (xem saveActiveNote)
let noteEditedSinceRender = false;
let lastNotePageCount = 1;
// Số ảnh người dùng CỐ Ý xóa/cắt (nút Xóa, phím Delete, Cắt) kể từ lần lưu trước – không tính là "mất ảnh"
let intentionalImageRemovals = 0;

function countImages(html) {
  return html ? (html.match(/<img\b/gi) || []).length : 0;
}

// Ghi chú vừa bị bớt ảnh mà không phải do bấm Xóa ảnh (vd. Ctrl+Z gỡ ảnh vừa dán, bôi đen xóa cả đoạn...)
// → báo ngay và cho lấy lại nguyên trạng ghi chú ngay trước lúc mất ảnh.
function warnLostImages(noteId, previousContent, lost) {
  showUndoToast(`⚠️ Ghi chú vừa mất ${lost} ảnh. Nếu không cố ý, bấm "Lấy lại" để khôi phục ghi chú như ngay trước lúc mất ảnh.`, () => {
    const note = db.notes.find(n => n.id === noteId);
    if (!note) return false;
    if (activeNoteId === noteId) clearTimeout(noteAutoSaveTimer); // không để bản thiếu ảnh ghi đè lại
    note.content = previousContent;
    note.updatedAt = new Date().toISOString();
    saveDB();
    if (activeNoteId === noteId && currentView === 'notes') renderNoteEditor();
    renderNotesList();
  }, { ms: 20000, label: '↩ Lấy lại ảnh', done: 'Đã lấy lại ảnh' });
}

function createNote(rawOpts = {}) {
  const opts = (rawOpts && typeof rawOpts === 'object' && !('target' in rawOpts)) ? rawOpts : {};
  // Lưu ngay ghi chú đang soạn – nếu không, những gì vừa gõ trong ~1 giây cuối sẽ mất
  clearTimeout(noteAutoSaveTimer);
  saveActiveNote();
  const folderId = opts.folderId !== undefined ? opts.folderId : (window.notesOrgApi?.getActiveFolderId?.() || '');
  const note = {
    id: uid(),
    title: opts.title || 'Ghi chú mới',
    content: opts.content || '',
    folderId,
    tags: Array.isArray(opts.tags) ? [...opts.tags] : [],
    defaultMode: opts.defaultMode || 'text',
    inkPages: Array.isArray(opts.inkPages) ? opts.inkPages : [],
    ink: opts.ink || { strokes: [], texts: [], minHeight: 0 },
    paperTheme: opts.paperTheme || 'modern',
    paperPattern: opts.paperPattern || 'none',
    fontFamily: 'inter',
    fontSize: '16',
    pageWidth: 'standard',
    // Spaced Repetition fields
    state: 'new',
    repetitions: 0,
    interval: 1,
    easeFactor: 2.5,
    dueDate: null,
    totalReviews: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  db.notes.push(note);
  saveDB();
  activeNoteId = note.id;
  renderNotesView();
  // Focus title input
  setTimeout(() => {
    const ti = document.getElementById('noteTitleInput');
    if (ti) { ti.focus(); ti.select(); }
  }, 50);
  return note;
}

function deleteNote(noteId) {
  // Lưu nốt những gì vừa gõ để bản khôi phục (Hoàn tác) không thiếu chữ
  clearTimeout(noteAutoSaveTimer);
  saveActiveNote();
  const idx = db.notes.findIndex(n => n.id === noteId);
  if (idx < 0) return;
  const [removed] = db.notes.splice(idx, 1);
  if (activeNoteId === noteId) activeNoteId = null;
  saveDB();
  renderNotesView();
  showUndoToast(`🗑️ Đã xóa ghi chú "${removed.title || 'Chưa có tiêu đề'}"`, () => {
    if (db.notes.some(n => n.id === removed.id)) return false;
    if (removed.folderId && !db.folders.some(f => f.id === removed.folderId)) removed.folderId = '';
    db.notes.splice(Math.min(idx, db.notes.length), 0, removed);
    saveDB();
    if (currentView === 'notes') {
      clearTimeout(noteAutoSaveTimer);
      saveActiveNote();
      activeNoteId = removed.id;
      renderNotesView();
    } else {
      refreshAfterUndo();
    }
  });
}

// Toàn bộ chữ trong ghi chú (bỏ thẻ HTML), có bộ nhớ đệm theo từng ghi chú.
// Dùng <template> vì nội dung bên trong "trơ": không tải/giải mã ảnh base64, không chạy onerror/onload.
// (Trước đây dùng div.innerHTML → mỗi lần vẽ Trang chủ / danh sách ghi chú đều giải mã lại toàn bộ ảnh.)
const noteTextCache = new WeakMap();
function getNoteFullText(note) {
  const html = note?.content || '';
  const inkTxt = Array.isArray(note?.ink?.texts) ? note.ink.texts.map(t => t.text || '').join(' ').trim() : '';
  const hit = noteTextCache.get(note);
  let htmlText = '';
  if (html) {
    if (hit && hit.html === html) {
      htmlText = hit.text;
    } else {
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      // Chữ ở các ô bảng / đoạn / tiêu đề liền kề không bị dính vào nhau khi tìm kiếm / xem trước
      tpl.content.querySelectorAll('td, th, p, div, li, h1, h2, h3, h4, h5, h6, br').forEach(el => el.after(' '));
      htmlText = tpl.content.textContent || '';
      noteTextCache.set(note, { html, text: htmlText });
    }
  }
  return inkTxt ? `${htmlText} ${inkTxt}`.trim() : htmlText;
}

function getNotePreviewText(note) {
  return getNoteFullText(note).slice(0, 80);
}

function noteHasContent(note) {
  const hasUnifiedInk = Boolean(note?.ink && ((note.ink.strokes?.length || 0) > 0 || (note.ink.texts?.length || 0) > 0));
  const hasInkPages = Array.isArray(note?.inkPages) && note.inkPages.some(p => (p.strokes?.length || 0) > 0 || (p.texts?.length || 0) > 0);
  return hasUnifiedInk || hasInkPages || !!getNoteFullText(note).trim() || !!note?.content?.includes('<img');
}

function formatNoteDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const diff = now - d;
  if (diff < 60000) return 'Vừa xong';
  if (diff < 3600000) return `${Math.floor(diff/60000)} phút trước`;
  if (diff < 86400000) return `${Math.floor(diff/3600000)} giờ trước`;
  if (diff < 604800000) return `${Math.floor(diff/86400000)} ngày trước`;
  return d.toLocaleDateString('vi-VN');
}

// Biểu tượng nét đơn (bộ <symbol> ở đầu index.html)
function svgIcon(name) {
  return `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}
// Đổi biểu tượng / chữ của một nút mà không phá cấu trúc bên trong
function setBtnFace(btn, { icon, label } = {}) {
  if (!btn) return;
  if (icon) btn.querySelector('use')?.setAttribute('href', '#i-' + icon);
  const lbl = btn.querySelector('.lbl');
  if (label && lbl) lbl.textContent = label;
}

function renderNotesView() {
  window.notesOrgApi?.renderSidebar?.();
  renderNotesList();
  renderNoteEditor();
  populateNoteFolderOptions();
  applyNoteToolbarsCollapsed();
  applyNotesListCollapsed();
}

// "Ẩn thanh công cụ" (menu ⋯): ẩn thanh định dạng + chân trang để trang giấy rộng hơn.
// Định dạng vẫn dùng được bằng phím tắt (Ctrl+B/I/U) và dán ảnh (Ctrl+V). Trạng thái được ghi nhớ.
function applyNoteToolbarsCollapsed() {
  const collapsed = !!db.settings.noteToolbarsCollapsed;
  document.getElementById('noteEditor')?.classList.toggle('toolbars-collapsed', collapsed);
  const btn = document.getElementById('toggleNoteToolbarsBtn');
  if (btn) {
    setBtnFace(btn, { label: collapsed ? 'Hiện thanh công cụ' : 'Ẩn thanh công cụ' });
    btn.title = collapsed
      ? 'Hiện lại thanh định dạng (Ctrl+Shift+F)'
      : 'Ẩn thanh định dạng để trang giấy rộng hơn (Ctrl+Shift+F). Định dạng vẫn dùng được bằng phím tắt – xem Ctrl+/';
  }
}

document.getElementById('toggleNoteToolbarsBtn')?.addEventListener('click', () => {
  db.settings.noteToolbarsCollapsed = !db.settings.noteToolbarsCollapsed;
  applyNoteToolbarsCollapsed();
  saveDB();
  // Trang giấy dịch lên/xuống → cập nhật lại khung chỉnh ảnh đang chọn
  if (selectedNoteImg) requestAnimationFrame(updateSelectedImageOverlay);
});

function populateNoteFolderOptions() {
  const activeNote = activeNoteId ? db.notes.find(n => n.id === activeNoteId) : null;
  const activeNoteFolderId = activeNote?.folderId || '';

  // Folder filter dropdown in sidebar (chỉ thư mục của Ghi chú)
  const filterSel = document.getElementById('notesFolderFilter');
  if (filterSel) {
    const currentFilter = filterSel.value;
    filterSel.innerHTML = '<option value="__all__">📁 Tất cả</option><option value="__none__">📄 Chưa phân loại</option>';
    db.folders.filter(f => isNoteFolder(f)).forEach(f => {
      filterSel.innerHTML += `<option value="${escHtml(f.id)}">${escHtml(f.name)}</option>`;
    });
    filterSel.value = currentFilter || '__all__';
    // Thư mục đang lọc vừa bị xóa → quay về "Tất cả" (nếu không, danh sách trống trơn)
    if (!filterSel.value) { filterSel.value = '__all__'; renderNotesList(); }
  }

  // Folder select in editor
  const editorSel = document.getElementById('noteFolderSelect');
  if (editorSel) {
    editorSel.innerHTML = '<option value="">Chưa phân loại</option>';
    db.folders.filter(f => isNoteFolder(f) || f.id === activeNoteFolderId).forEach(f => {
      editorSel.innerHTML += `<option value="${escHtml(f.id)}">${escHtml(f.name)}</option>`;
    });

    if (activeNote) editorSel.value = activeNoteFolderId;
  }
}

function renderNotesList() {
  if (window.notesOrgApi?.renderList) {
    window.notesOrgApi.renderList();
    return;
  }
  const container = document.getElementById('notesList');
  if (!container) return;
  const searchInput = document.getElementById('notesSearchInput');
  const searchQuery = searchKey((searchInput ? searchInput.value : '').trim());
  const folderFilterEl = document.getElementById('notesFolderFilter');
  const folderFilter = folderFilterEl ? folderFilterEl.value : '__all__';

  // Filter notes
  let notes = [...db.notes];

  if (folderFilter === '__none__') {
    notes = notes.filter(n => !n.folderId);
  } else if (folderFilter !== '__all__') {
    notes = notes.filter(n => n.folderId === folderFilter);
  }

  if (searchQuery) {
    notes = notes.filter(n =>
      searchKey(n.title).includes(searchQuery) ||
      searchKey(getNoteFullText(n)).includes(searchQuery) // tìm trong toàn bộ nội dung, không chỉ 80 ký tự đầu
    );
  }

  // Sort pinned notes first, then by updatedAt desc
  notes.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (new Date(b.updatedAt) - new Date(a.updatedAt)));

  if (notes.length === 0) {
    container.innerHTML = `<div class="notes-empty"><div class="empty-icon">📭</div><p>${searchQuery ? 'Không tìm thấy ghi chú' : 'Chưa có ghi chú nào'}</p></div>`;
    return;
  }

  container.innerHTML = notes.map(note => {
    const due = isNoteDue(note);
    const reviewInfo = note.noReview ? '📝 Nháp' : note.totalReviews > 0 ? `Đã ôn ${note.totalReviews} lần` : 'Chưa ôn';
    const pinPrefix = note.pinned ? '📌 ' : '';
    return `
    <div class="note-item ${note.id === activeNoteId ? 'active' : ''}${note.pinned ? ' pinned' : ''}" data-note-id="${escHtml(note.id)}">
      <div class="note-item-header">
        <div class="note-item-title">${pinPrefix}${escHtml(note.title) || 'Chưa có tiêu đề'}</div>
        ${due ? '<span class="note-item-due-badge">🔥 Cần ôn</span>' : ''}
      </div>
      <div class="note-item-preview">${escHtml(getNotePreviewText(note)) || 'Ghi chú trống...'}</div>
      <div class="note-item-date">${formatNoteDate(note.updatedAt)} · ${reviewInfo}</div>
    </div>
  `;
  }).join('');

  // Click handlers
  container.querySelectorAll('.note-item').forEach(el => {
    el.addEventListener('click', () => {
      // Save current note first
      clearTimeout(noteAutoSaveTimer);
      saveActiveNote();
      activeNoteId = el.dataset.noteId;
      renderNotesView();
    });
  });
}

function applyNoteStyling(note) {
  const sheet = document.getElementById('notePaperSheet');
  if (!sheet) return;
  let paper = note.paperTheme || 'modern';
  if (paper === 'lined' || paper === 'grid') paper = 'modern';
  const pattern = note.paperPattern || 'none';
  const width = note.pageWidth || 'standard';
  const font = note.fontFamily || 'inter';
  const size = note.fontSize || '16';

  sheet.className = `note-paper-sheet paper-${paper} pattern-${pattern} width-${width} font-${font} size-${size}${isNotePaged() ? ' paged' : ''}`;

  const paperSel = document.getElementById('notePaperThemeSelect');
  if (paperSel) paperSel.value = paper;
  const patternSel = document.getElementById('notePaperPatternSelect');
  if (patternSel) patternSel.value = pattern;
  const fontSel = document.getElementById('noteFontFamilySelect');
  if (fontSel) fontSel.value = font;
  const sizeSel = document.getElementById('noteFontSizeSelect');
  if (sizeSel) sizeSel.value = size;
  const widthSel = document.getElementById('notePageWidthSelect');
  if (widthSel) widthSel.value = width;

  // Apply saved page zoom level (riêng theo từng thiết bị & hướng màn hình ngang/dọc)
  const savedZoom = getSavedDeviceNoteZoom();
  setNotePageZoom(savedZoom, false);
  window.notesInkApi?.onPaperThemeChanged?.(paper);

  const modeSel = document.getElementById('notePageModeSelect');
  if (modeSel) modeSel.value = isNotePaged() ? 'paged' : 'scroll';
  schedulePaginate(0); // đổi giấy / phông / khổ trang → chia lại trang
}

function getSortedInkText(note) {
  if (!note || !Array.isArray(note.ink?.texts)) return '';
  return note.ink.texts
    .filter(t => t && typeof t.text === 'string' && t.text.trim())
    .slice()
    .sort((a, b) => (a.y || 0) - (b.y || 0) || (a.x || 0) - (b.x || 0))
    .map(t => t.text.trim())
    .join('\n');
}

// Đếm chữ bằng cách duyệt các đoạn chữ, KHÔNG dùng innerText: innerText bắt trình duyệt tính lại bố cục cả trang giấy
// – ghi chú dài (nhiều ảnh, bảng, công thức) mất 100–150 ms mỗi lần, mà hàm này chạy sau mỗi lần lưu và mỗi lần chia trang.
function countNoteText(el) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    // Bỏ bản MathML ẩn của công thức (KaTeX vẽ 2 bản: một bản hiển thị, một bản cho trình đọc màn hình)
    acceptNode: n => (n.parentElement?.closest('.katex-mathml') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  let chars = 0, words = 0;
  while (walker.nextNode()) {
    const t = walker.currentNode.data.replace(/\s+/g, ' ');
    if (!t.trim()) continue;
    chars += t.length;
    words += (t.match(/\S+/g) || []).length;
  }
  return { chars, words };
}

function updateNoteStats() {
  const el = document.getElementById('noteContent');
  if (!el) return;
  const baseStats = countNoteText(el);
  const note = activeNoteId ? db.notes.find(n => n.id === activeNoteId) : null;
  const inkText = getSortedInkText(note).replace(/\s+/g, ' ').trim();
  const inkChars = inkText ? inkText.length : 0;
  const inkWords = inkText ? (inkText.match(/\S+/g) || []).length : 0;
  const chars = baseStats.chars + inkChars;
  const words = baseStats.words + inkWords;

  // Tính số trang dựa vào chiều cao thực tế
  const sheet = document.getElementById('notePaperSheet');
  // Chế độ chia trang: lấy đúng số trang đã chia; cuộn liền: ước lượng theo chiều cao A4
  const pages = notePagination.count || Math.max(1, Math.ceil((el.scrollHeight || el.offsetHeight || 0) / 1123));

  const statsEl = document.getElementById('noteWordCount');
  if (statsEl) statsEl.textContent = `${words} từ · ${chars} ký tự · ${pages} trang`;

  // Update floating page counter
  lastNotePageCount = pages;
  updatePageCounter(pages);
  window.notesOrgApi?.updateOutline?.();
}

// Floating page counter badge
function updatePageCounter(totalPages) {
  const wrapper = document.getElementById('notePaperWrapper');
  if (!wrapper) return;

  let counter = document.getElementById('notePageCounter');
  if (!counter) {
    counter = document.createElement('div');
    counter.id = 'notePageCounter';
    counter.className = 'note-page-counter';
    counter.innerHTML = `
      <span class="note-page-jump hidden" id="notePageJump">
        <button type="button" id="notePagePrevBtn" title="Trang trước">◀</button>
        Trang <input type="number" min="1" id="notePageJumpInput" title="Gõ số trang rồi Enter"> / <span id="notePageJumpTotal"></span>
        <button type="button" id="notePageNextBtn" title="Trang sau">▶</button>
      </span>
      <span class="note-page-counter-badge" id="notePageCounterBadge" title="Bấm để nhảy tới trang… (Ctrl+G)"></span>`;
    wrapper.appendChild(counter);
    setupPageJump();
  }

  const currentPage = currentNotePage(totalPages);
  const badge = document.getElementById('notePageCounterBadge');
  if (badge) {
    badge.textContent = `Trang ${currentPage} / ${totalPages}`;
  }
}

function currentNotePage(totalPages = lastNotePageCount || 1) {
  const wrapper = document.getElementById('notePaperWrapper');
  const pageHeight = notePagination.count ? notePagination.pitch * noteEffectiveZoom() : 1123 * noteEffectiveZoom();
  return Math.max(1, Math.min(totalPages, Math.floor((wrapper.scrollTop + wrapper.clientHeight / 3) / pageHeight) + 1));
}

// ── Nhảy nhanh tới trang (bấm "Trang x / y" hoặc Ctrl+G như Word) ──
function scrollToNotePage(p) {
  const wrapper = document.getElementById('notePaperWrapper');
  const total = lastNotePageCount || 1;
  p = Math.max(1, Math.min(total, p || 1));
  const pageEl = document.querySelectorAll('#notePaperSheet .note-page')[p - 1];
  if (pageEl) wrapper.scrollTop += pageEl.getBoundingClientRect().top - wrapper.getBoundingClientRect().top - 16;
  else wrapper.scrollTop = (p - 1) * 1123 * noteEffectiveZoom(); // chế độ cuộn liền: trang ước lượng theo khổ A4
  updatePageCounter(total);
  return p;
}

function openPageJump() {
  if (!document.getElementById('notePageJump')) updatePageCounter(lastNotePageCount || 1);
  const box = document.getElementById('notePageJump');
  const input = document.getElementById('notePageJumpInput');
  document.getElementById('notePageJumpTotal').textContent = lastNotePageCount || 1;
  input.max = lastNotePageCount || 1;
  input.value = currentNotePage();
  box.classList.remove('hidden');
  document.getElementById('notePageCounterBadge').classList.add('hidden');
  input.focus();
  input.select();
}

function closePageJump() {
  document.getElementById('notePageJump')?.classList.add('hidden');
  document.getElementById('notePageCounterBadge')?.classList.remove('hidden');
}

function setupPageJump() {
  const input = document.getElementById('notePageJumpInput');
  document.getElementById('notePageCounterBadge').addEventListener('click', openPageJump);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); scrollToNotePage(parseInt(input.value, 10)); closePageJump(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePageJump(); }
  });
  input.addEventListener('blur', () => setTimeout(() => {
    if (!document.getElementById('notePageJump').contains(document.activeElement)) closePageJump();
  }, 150));
  const step = d => { input.value = scrollToNotePage(currentNotePage() + d); input.focus(); };
  document.getElementById('notePagePrevBtn').addEventListener('mousedown', e => e.preventDefault());
  document.getElementById('notePageNextBtn').addEventListener('mousedown', e => e.preventDefault());
  document.getElementById('notePagePrevBtn').addEventListener('click', () => step(-1));
  document.getElementById('notePageNextBtn').addEventListener('click', () => step(1));
}


// Đưa nội dung ghi chú lên trang soạn thảo. Mọi bước chuẩn bị (điền ảnh, vẽ công thức, bảng theo dõi...) làm trên
// bản nháp NGOÀI trang rồi mới gắn vào 1 lần: sửa từng phần tử ngay trên trang soạn thảo bắt trình duyệt tính lại
// trạng thái soạn thảo mỗi lần (ghi chú ~160 công thức mất thêm ~50 ms). Ảnh được điền trước khi hiện → trang không nhảy.
function showNoteContent(target, html) {
  const draft = document.createElement('div');
  draft.innerHTML = stripTransientClasses(sanitizeNoteHtml(html));
  hydrateNoteImages(draft);
  // Ảnh cũ còn khoảng cách cố định → chuyển sang %, tiêu đề bọc sai → gỡ ra (được lưu lại ở lần lưu kế tiếp)
  normalizeInlineImageSpacing(draft);
  unwrapBlockHeadings(draft);
  stripUnreadableColors(draft); // ghi chú lỡ dán nền tối từ trang khác → tự sạch khi mở (lưu lại ở lần lưu sau)
  stripForeignFonts(draft);     // … và cỡ chữ / phông của trang nguồn → theo cỡ chữ của ghi chú
  renderMath(draft);
  renderTrackers(draft);
  target.replaceChildren(...draft.childNodes);
}

// Nhớ ghi chú đang xem & vị trí cuộn (riêng trên máy này) → tải lại trang vẫn giữ nguyên chỗ
const LAST_NOTE_KEY = 'memoflash_lastNoteId';
const NOTE_SCROLL_KEY = 'memoflash_note_scroll_v1';
let lastRenderedNoteId = null;

function saveNoteScrollPos() {
  if (!activeNoteId) return;
  const wp = document.getElementById('notePaperWrapper');
  if (!wp) return;
  try {
    localStorage.setItem(NOTE_SCROLL_KEY, JSON.stringify({ id: activeNoteId, top: Math.round(wp.scrollTop) }));
  } catch {}
}

function restoreNoteScrollPos(noteId) {
  const wp = document.getElementById('notePaperWrapper');
  if (!wp || !noteId) return;
  try {
    const raw = JSON.parse(localStorage.getItem(NOTE_SCROLL_KEY) || 'null');
    if (raw && raw.id === noteId && Number.isFinite(raw.top) && raw.top > 0) {
      wp.scrollTop = raw.top;
    } else {
      wp.scrollTop = 0;
    }
  } catch {}
}

function renderNoteEditor() {
  const emptyState = document.getElementById('noteEmptyState');
  const editor = document.getElementById('noteEditor');

  if (!activeNoteId) {
    let last = null;
    try { last = localStorage.getItem(LAST_NOTE_KEY); } catch {}
    if (last && db.notes.some(n => n.id === last)) activeNoteId = last;
  }
  const switchedNote = lastRenderedNoteId !== (activeNoteId || null);
  if (lastRenderedNoteId && lastRenderedNoteId !== activeNoteId) stopNoteTts();
  lastRenderedNoteId = activeNoteId || null;
  if (activeNoteId) { try { localStorage.setItem(LAST_NOTE_KEY, activeNoteId); } catch {} }
  if (reviewingNoteId && reviewingNoteId !== activeNoteId) endNoteReview(); // chuyển sang ghi chú khác → thôi ôn bài trước

  if (!activeNoteId) {
    emptyState?.classList.remove('hidden');
    editor?.classList.add('hidden');
    hideNoteImageBar();
    return;
  }

  const note = db.notes.find(n => n.id === activeNoteId);
  if (!note) {
    activeNoteId = null;
    emptyState?.classList.remove('hidden');
    editor?.classList.add('hidden');
    hideNoteImageBar();
    return;
  }

  emptyState?.classList.add('hidden');
  editor?.classList.remove('hidden');
  hideNoteImageBar();

  document.getElementById('noteTitleInput').value = note.title || '';
  showNoteContent(document.getElementById('noteContent'), note.content);
  noteEditedSinceRender = false;
  intentionalImageRemovals = 0;
  document.getElementById('noteFolderSelect').value = note.folderId || '';
  document.getElementById('noteSaveStatus').textContent = 'Đã lưu';
  document.getElementById('noteSaveStatus').classList.remove('saving');

  // Apply styling & stats
  applyNoteStyling(note);
  updateNoteStats();
  setupNoteImages();

  updateNoteSrUI(note);
  const pinBtn = document.getElementById('pinNoteBtn');
  if (pinBtn) {
    pinBtn.classList.toggle('active', !!note.pinned);
  }
  window.notesOrgApi?.onNoteOpened?.(note);
  window.notesInkApi?.onNoteOpened?.(note);
  if (switchedNote) setTimeout(() => restoreNoteScrollPos(note.id), 75);
}

window.memoOpenNote = id => {
  if (!db.notes.some(n => n.id === id)) return;
  if (currentView === 'notes') { clearTimeout(noteAutoSaveTimer); saveActiveNote(); }
  activeNoteId = id;
  navigateTo('notes');
  renderNotesView();
};

window.notesCoreBridge = {
  getActiveNoteId: () => activeNoteId,
  setActiveNoteId: id => { activeNoteId = id; },
  getActiveNote: () => db.notes.find(n => n.id === activeNoteId) || null,
  createNote,
  saveActiveNote,
  renderNotesView,
  renderNotesList,
  renderNoteEditor,
  updateNoteSrUI,
  collapseNotesSidebarOnMobile: () => {
    if (!isPortraitOrNarrowViewport()) return;
    db.settings.notesListCollapsed = true;
    applyNotesListCollapsed();
  },
  getDescendantFolderIds,
  isDeckFolder,
  isNoteFolder,
  openFolderModal,
  isNoteDue,
  getNoteFullText,
  getNotePreviewText,
  noteHasContent,
  formatNoteDate,
  storeNoteImages,
  noteImageCache,
  loadMissingNoteImages,
  hydrateNoteImages,
  schedulePaginate: typeof schedulePaginate === 'function' ? schedulePaginate : (() => {}),
  setNotePageZoom: typeof setNotePageZoom === 'function' ? setNotePageZoom : (() => {}),
  getNotePageZoom: () => currentNoteZoom,
  previewNoteZoom, commitNoteZoom, cancelNoteZoom,
  getPagePitch: () => (notePagination.count ? notePagination.pitch : 0),
  triggerNoteAutoSave: typeof triggerNoteAutoSave === 'function' ? triggerNoteAutoSave : (() => {}),
  setupNoteImages: typeof setupNoteImages === 'function' ? setupNoteImages : (() => {}),
  lightCleanPastedHtml: typeof lightCleanPastedHtml === 'function' ? lightCleanPastedHtml : (s => s),
  compressImageDataUrl: typeof compressImageDataUrl === 'function' ? compressImageDataUrl : null,
};

document.getElementById('pinNoteBtn')?.addEventListener('click', () => {
  if (!activeNoteId) return;
  const note = db.notes.find(n => n.id === activeNoteId);
  if (!note) return;
  note.pinned = !note.pinned;
  saveDB();
  const pinBtn = document.getElementById('pinNoteBtn');
  if (pinBtn) {
    pinBtn.classList.toggle('active', note.pinned);
  }
  renderNotesList();
  showToast(note.pinned ? 'Đã ghim ghi chú lên đầu danh sách' : 'Đã bỏ ghim ghi chú', 'info');
});

// Trạng thái ôn tập của ghi chú đang mở: nhãn, công tắc "Ôn tập" và các nút ôn/đặt lại
function updateNoteSrUI(note) {
  if (!note || note.id !== activeNoteId) return;
  const draft = !!note.noReview;
  const toggle = document.getElementById('noteReviewToggle');
  if (toggle) toggle.checked = !draft;
  // Ghi chú nháp không cần nút "Ôn tập" / "Đặt lại ôn" → ẩn cho gọn
  ['reviewThisNoteBtn', 'noteMenuReviewBtn', 'resetNoteSrMetaBtn'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = draft ? 'none' : '';
  });

  document.getElementById('reviewThisNoteBtn')?.classList.toggle('is-due', !draft && isNoteDue(note));
  window.notesOrgApi?.renderInfoLine?.(note);

  const pill = document.getElementById('noteSrPill');
  if (!pill) return;
  if (draft) {
    pill.textContent = 'Nháp – không ôn';
    pill.className = 'note-sr-pill';
  } else if (!noteHasContent(note)) {
    pill.textContent = 'Trống';
    pill.className = 'note-sr-pill';
  } else if (isNoteDue(note)) {
    pill.textContent = note.totalReviews > 0 ? 'Cần ôn hôm nay' : 'Mới – cần ôn';
    pill.className = 'note-sr-pill due';
  } else {
    pill.textContent = `Ôn sau ${formatInterval(note.interval || 1)} (${note.dueDate || ''})`;
    pill.className = 'note-sr-pill scheduled';
  }
}

document.getElementById('noteReviewToggle')?.addEventListener('change', e => {
  const note = db.notes.find(n => n.id === activeNoteId);
  if (!note) return;
  note.noReview = !e.target.checked; // giữ nguyên tiến độ ôn cũ, bật lại là ôn tiếp
  saveDB();
  updateNoteSrUI(note);
  renderNotesList();
  updateStudyBadge();
  showToast(note.noReview
    ? 'Đã chuyển thành ghi chú nháp – không đưa vào danh sách ôn tập'
    : 'Đã bật ôn tập cho ghi chú này', 'success');
});

function saveActiveNote() {
  window.notesInkApi?.flushInkSave?.();
  if (!activeNoteId) return;
  const note = db.notes.find(n => n.id === activeNoteId);
  if (!note) return;

  const titleEl = document.getElementById('noteTitleInput');
  const contentEl = document.getElementById('noteContent');
  const folderEl = document.getElementById('noteFolderSelect');
  const paperEl = document.getElementById('notePaperThemeSelect');
  const patternEl = document.getElementById('notePaperPatternSelect');
  const widthEl = document.getElementById('notePageWidthSelect');
  const fontEl = document.getElementById('noteFontFamilySelect');
  const sizeEl = document.getElementById('noteFontSizeSelect');

  // Guard: không lưu nếu DOM elements không tồn tại hoặc view đang ẩn
  if (!contentEl || !titleEl) return;

  // Tiêu đề để trống → lưu là "Ghi chú mới" (so sánh cùng giá trị để không lưu lại vô ích mỗi lần)
  const title = titleEl.value.trim() || 'Ghi chú mới';
  // Ảnh đã lưu riêng chỉ giữ mã ảnh (xem "ẢNH GHI CHÚ LƯU RIÊNG")
  const content = dehydrateNoteImages(stripTransientClasses(contentEl.innerHTML));

  // 🔒 CRITICAL GUARD: Không ghi đè nội dung có sẵn bằng chuỗi rỗng khi DOM bị stale.
  // Nhưng nếu chính người dùng vừa xóa hết nội dung (có sự kiện gõ phím) thì vẫn cho lưu –
  // trước đây không thể xóa trắng một ghi chú (mở lại thì nội dung cũ hiện về).
  const domEmpty = !content || content === '<br>' || content.trim() === '';
  if (note.content && note.content.length > 0 && domEmpty && !noteEditedSinceRender) {
    console.warn('⚠️ Bỏ qua save: DOM content rỗng nhưng note đã có dữ liệu – có thể view đang ẩn');
    return;
  }

  // Không dùng "||" – giá trị '' (Chưa phân loại) là hợp lệ; trước đây không chuyển ghi chú ra khỏi thư mục được
  const folderId = folderEl ? folderEl.value : (note.folderId || '');
  const paperTheme = paperEl?.value || note.paperTheme || 'modern';
  const paperPattern = patternEl?.value || note.paperPattern || 'none';
  const pageWidth = widthEl?.value || note.pageWidth || 'standard';
  const fontFamily = fontEl?.value || note.fontFamily || 'inter';
  const fontSize = sizeEl?.value || note.fontSize || '16';

  const statusEl = document.getElementById('noteSaveStatus');

  // Only save if something changed
  // (ghi chú cũ chưa có các trường kiểu giấy/phông → so với giá trị mặc định, nếu không chỉ mở xem cũng bị tính là sửa)
  const sameMeta = (note.title || 'Ghi chú mới') === title &&
      (note.folderId || '') === folderId &&
      (note.paperTheme || 'modern') === paperTheme &&
      (note.paperPattern || 'none') === paperPattern &&
      (note.pageWidth || 'standard') === pageWidth &&
      (note.fontFamily || 'inter') === fontFamily &&
      String(note.fontSize || '16') === fontSize;
  if (sameMeta && note.content === content) {
    // Gõ rồi xóa đi (nội dung như cũ) → trước đây trạng thái kẹt mãi ở "Đang chỉnh sửa..."
    if (statusEl) { statusEl.textContent = 'Đã lưu'; statusEl.classList.remove('saving'); }
    intentionalImageRemovals = 0; // vd. xóa ảnh rồi bấm Hoàn tác → không còn gì "cố ý xóa" nữa
    return;
  }

  // Ảnh biến mất mà không phải do bấm Xóa/Cắt ảnh (Ctrl+Z, bôi đen xóa cả đoạn...) → sẽ cảnh báo sau khi lưu
  const previousContent = note.content;
  const lostImages = countImages(previousContent) - countImages(content) - intentionalImageRemovals;
  intentionalImageRemovals = 0;

  note.title = title;
  note.content = content;
  note.folderId = folderId;
  note.paperTheme = paperTheme;
  note.paperPattern = paperPattern;
  note.pageWidth = pageWidth;
  note.fontFamily = fontFamily;
  note.fontSize = fontSize;
  // App tự dọn HTML cũ khi mở ghi chú (người dùng không gõ gì) → lưu lại nhưng không tính là "vừa sửa":
  // nếu không, mở xem bản cũ trên máy này sẽ thắng bản mới hơn ở máy kia khi đồng bộ
  if (noteEditedSinceRender || !sameMeta) note.updatedAt = new Date().toISOString();
  saveDB();

  if (statusEl) {
    statusEl.textContent = 'Đã lưu';
    statusEl.classList.remove('saving');
  }

  updateNoteStats();
  updateNoteSrUI(note); // vd. ghi chú trống vừa có nội dung → "Trống" thành "Mới – cần ôn"
  renderNotesList();
  if (lostImages > 0) warnLostImages(note.id, previousContent, lostImages);
  storeLiveNoteImages(); // ảnh vừa dán → lưu riêng (chạy nền)
}

let noteStatsTimer = null;
function triggerNoteAutoSave() {
  if (!activeNoteId) return;
  noteEditedSinceRender = true;
  const statusEl = document.getElementById('noteSaveStatus');
  if (statusEl) {
    statusEl.textContent = 'Đang sửa…';
    statusEl.classList.add('saving');
  }
  // Đếm lại số từ/trang (phải đo lại bố cục) khi ngừng gõ một chút, không phải mỗi phím bấm
  clearTimeout(noteStatsTimer);
  noteStatsTimer = setTimeout(updateNoteStats, 250);
  clearTimeout(noteAutoSaveTimer);
  noteAutoSaveTimer = setTimeout(() => saveActiveNote(), 1200);
}

// ================================================================
// ================================================================
// WORD-LIKE PAGE ZOOM (THU PHÓNG TRANG GIẤY)
// ================================================================
let currentNoteZoom = 100;
let noteZoomSaveTimer = null;

function isPortraitOrNarrowViewport() {
  if (typeof window === 'undefined') return false;
  return window.innerWidth <= 900 || Boolean(window.matchMedia?.('(orientation: portrait) and (max-width: 1200px)')?.matches);
}

function noteZoomStorageKey() {
  return isPortraitOrNarrowViewport() ? 'memoflash_note_zoom_portrait' : 'memoflash_note_zoom_landscape';
}

function getSavedDeviceNoteZoom() {
  try {
    const raw = localStorage.getItem(noteZoomStorageKey());
    if (raw) {
      const n = Math.round(Number(raw));
      if (Number.isFinite(n) && n >= 30 && n <= 250) return n;
    }
  } catch {}
  return 100;
}

// Tờ giấy có KHỔ CỐ ĐỊNH (như Word / GoodNotes): thu phóng là phóng cả tờ, gồm chữ, ảnh, nét viết tay, ô chữ, dòng kẻ.
// Trước đây tờ giấy rộng "100% màn hình" nên khi phóng to nó bị co lại theo màn hình: chữ gõ to lên nhưng nét viết tay
// và ô chữ đứng yên, lệch hẳn khỏi nhau; xoay máy hay mở/đóng danh sách cũng bị lệch như vậy.
const NOTE_SHEET_WIDTHS = { standard: 820, wide: 1120 };
let noteSheetFit = 1; // màn hình hẹp hơn tờ giấy → 100% nghĩa là "vừa khít bề ngang màn hình"

function noteEffectiveZoom() {
  return (currentNoteZoom / 100) * noteSheetFit;
}

function layoutNoteSheet() {
  const sheet = document.getElementById('notePaperSheet');
  const wrapper = document.getElementById('notePaperWrapper');
  if (!sheet || !wrapper) return;
  const cs = getComputedStyle(wrapper);
  const avail = wrapper.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  if (avail > 0) {
    const fixed = sheet.classList.contains('width-full') ? 0 : (sheet.classList.contains('width-wide') ? NOTE_SHEET_WIDTHS.wide : NOTE_SHEET_WIDTHS.standard);
    // Điện thoại + ghi chú chỉ có chữ: dàn chữ theo màn hình cho dễ đọc (không có nét vẽ nào để bị lệch)
    const ink = db.notes.find(n => n.id === activeNoteId)?.ink;
    const reflow = fixed > 0 && avail < 560 && sheet.classList.contains('pattern-none')
      && !ink?.strokes?.length && !ink?.texts?.length && window.notesInkApi?.getMode?.() !== 'ink';
    const base = fixed && !reflow ? fixed : Math.floor(avail);
    sheet.classList.toggle('sheet-reflow', reflow);
    sheet.style.width = `${base}px`;
    sheet.style.maxWidth = 'none';
    noteSheetFit = Math.min(1, avail / base);
  }
  sheet.style.zoom = noteEffectiveZoom();
}

// anchor: điểm trên màn hình phải đứng yên khi thu phóng (con trỏ chuột / giữa 2 ngón tay); mặc định là mép trên vùng xem
function setNotePageZoom(percent, save = true, anchor = null) {
  clearZoomPreview();
  percent = Math.round(Number(percent) * 10) / 10;
  if (!percent || isNaN(percent)) percent = currentNoteZoom || 100; // ô % để trống → giữ nguyên (trước đây tụt xuống 30%)
  percent = Math.max(30, Math.min(250, percent));
  currentNoteZoom = percent;

  const sheet = document.getElementById('notePaperSheet');
  const wrapper = document.getElementById('notePaperWrapper');
  if (sheet && wrapper) {
    const w = wrapper.getBoundingClientRect();
    const ax = anchor ? anchor.x : w.left + wrapper.clientWidth / 2;
    const ay = anchor ? anchor.y : w.top;
    const before = sheet.getBoundingClientRect();
    const zoomBefore = before.width / (sheet.offsetWidth || 1);
    layoutNoteSheet();
    const after = sheet.getBoundingClientRect();
    const zoomAfter = after.width / (sheet.offsetWidth || 1);
    if (before.width > 0 && after.width > 0 && zoomBefore > 0) {
      wrapper.scrollLeft += after.left + ((ax - before.left) / before.width) * after.width - ax;
      if (anchor || wrapper.scrollTop > 2) wrapper.scrollTop += after.top + ((ay - before.top) / zoomBefore) * zoomAfter - ay;
    }
  }

  showNoteZoomPercent(percent);

  if (selectedNoteImg) {
    updateSelectedImageOverlay();
  }
  window.notesInkApi?.syncCanvasSize?.();

  if (save) {
    clearTimeout(noteZoomSaveTimer);
    noteZoomSaveTimer = setTimeout(() => {
      try { localStorage.setItem(noteZoomStorageKey(), String(Math.round(percent))); } catch {}
    }, 250);
  }
}

function showNoteZoomPercent(percent) {
  const slider = document.getElementById('noteZoomSlider');
  const input = document.getElementById('noteZoomInput');
  if (slider) slider.value = Math.max(50, Math.min(200, percent));
  if (input) input.value = Math.round(percent);
}

// ── Thu phóng mượt khi đang chụm ngón / lăn chuột / kéo thanh trượt ──
// Đổi "zoom" thật bắt trình duyệt dàn lại toàn bộ chữ của ghi chú ở MỖI nhịp tay → giật. Trong lúc thao tác chỉ kéo giãn
// hình ảnh tờ giấy (transform, do card đồ họa làm), dừng tay mới đổi zoom thật đúng 1 lần, ở đúng vị trí đang thấy.
let zoomGesture = null;
let zoomCommitTimer = 0;

function previewNoteZoom(percent, at = null) {
  const sheet = document.getElementById('notePaperSheet');
  const wrapper = document.getElementById('notePaperWrapper');
  if (!sheet || !wrapper || !(percent > 0)) return;
  clearTimeout(zoomCommitTimer);
  if (!zoomGesture) {
    const r = sheet.getBoundingClientRect(), w = wrapper.getBoundingClientRect(), cs = getComputedStyle(wrapper);
    const p = at || { x: w.left + wrapper.clientWidth / 2, y: w.top };
    zoomGesture = {
      from: currentNoteZoom, css: noteEffectiveZoom(), at: p, grabX: p.x - r.left, grabY: p.y - r.top,
      left: r.left, top: r.top, width: r.width, height: r.height, sl: wrapper.scrollLeft, st: wrapper.scrollTop,
      viewL: w.left + (parseFloat(cs.paddingLeft) || 0), viewR: w.left + wrapper.clientWidth - (parseFloat(cs.paddingRight) || 0),
      viewB: w.top + wrapper.clientHeight - (parseFloat(cs.paddingBottom) || 0), raf: 0,
    };
    sheet.style.transformOrigin = '0 0';
    sheet.style.willChange = 'transform';
  }
  const g = zoomGesture;
  g.percent = Math.max(30, Math.min(250, Math.round(percent * 10) / 10));
  if (at) g.at = at;
  if (!g.raf) g.raf = requestAnimationFrame(drawZoomPreview);
}

// Vị trí tờ giấy trên màn hình – giữ đúng giới hạn cuộn như khi đổi zoom thật, để lúc thả tay không bị nhảy
function zoomPreviewBox(g) {
  const k = g.percent / g.from, w = g.width * k, avail = g.viewR - g.viewL, restTop = g.top + g.st;
  const left = w <= avail ? g.viewL + (avail - w) / 2 : Math.max(g.viewR - w, Math.min(g.viewL, g.at.x - g.grabX * k));
  const top = Math.max(Math.min(restTop, g.viewB - g.height * k), Math.min(restTop, g.at.y - g.grabY * k));
  return { k, left, top };
}

function drawZoomPreview() {
  const g = zoomGesture;
  const sheet = document.getElementById('notePaperSheet');
  const wrapper = document.getElementById('notePaperWrapper');
  if (!g || !sheet || !wrapper) return;
  g.raf = 0;
  const box = zoomPreviewBox(g);
  for (let i = 0; i < 2; i++) { // thu nhỏ có thể làm trình duyệt tự cuộn lại → bù 1 lần
    const sl = wrapper.scrollLeft, st = wrapper.scrollTop;
    const dx = box.left - (g.left + g.sl - sl), dy = box.top - (g.top + g.st - st);
    sheet.style.transform = `translate(${dx / g.css}px, ${dy / g.css}px) scale(${box.k})`;
    if (wrapper.scrollLeft === sl && wrapper.scrollTop === st) break;
  }
  showNoteZoomPercent(g.percent);
  if (selectedNoteImg) updateSelectedImageOverlay();
  window.notesInkApi?.syncCanvasSize?.(true);
}

function clearZoomPreview() {
  clearTimeout(zoomCommitTimer);
  if (!zoomGesture) return;
  cancelAnimationFrame(zoomGesture.raf);
  zoomGesture = null;
  const sheet = document.getElementById('notePaperSheet');
  if (sheet) sheet.style.transform = sheet.style.transformOrigin = sheet.style.willChange = '';
}

function cancelNoteZoom() {
  if (!zoomGesture) return;
  clearZoomPreview();
  setNotePageZoom(currentNoteZoom, false);
}

function commitNoteZoom() {
  const g = zoomGesture;
  if (!g) return;
  const box = zoomPreviewBox(g);
  clearZoomPreview();
  currentNoteZoom = g.percent;
  layoutNoteSheet();
  const wrapper = document.getElementById('notePaperWrapper');
  const r = document.getElementById('notePaperSheet').getBoundingClientRect();
  wrapper.scrollLeft += r.left - box.left;
  wrapper.scrollTop += r.top - box.top;
  setNotePageZoom(g.percent, true);
}

function commitNoteZoomSoon() {
  clearTimeout(zoomCommitTimer);
  zoomCommitTimer = setTimeout(commitNoteZoom, 160);
}

// Vùng xem đổi bề rộng (xoay máy, mở/đóng danh sách, toàn màn hình...) → canh lại tờ giấy cho vừa
if ('ResizeObserver' in window) {
  const wrapperEl = document.getElementById('notePaperWrapper');
  let lastWrapperWidth = 0;
  if (wrapperEl) new ResizeObserver(() => {
    if (currentView !== 'notes' || !wrapperEl.clientWidth) return;
    if (wrapperEl.clientWidth !== lastWrapperWidth) {
      lastWrapperWidth = wrapperEl.clientWidth;
      setNotePageZoom(currentNoteZoom, false);
    } else window.notesInkApi?.syncCanvasSize?.();
  }).observe(wrapperEl);
}

let noteOrientResizeTimer = null;
let lastNoteOrientKey = noteZoomStorageKey();
window.addEventListener('resize', () => {
  if (currentView !== 'notes') return;
  clearTimeout(noteOrientResizeTimer);
  noteOrientResizeTimer = setTimeout(() => {
    const key = noteZoomStorageKey();
    if (key !== lastNoteOrientKey) {
      lastNoteOrientKey = key;
      setNotePageZoom(getSavedDeviceNoteZoom(), false);
    } else {
      window.notesInkApi?.syncCanvasSize?.();
    }
  }, 180);
});

// Zoom event listeners
document.getElementById('noteZoomSlider')?.addEventListener('input', e => {
  previewNoteZoom(Number(e.target.value));
  commitNoteZoomSoon();
});

document.getElementById('noteZoomOutBtn')?.addEventListener('click', () => {
  setNotePageZoom(Math.round(currentNoteZoom) - 10);
});

document.getElementById('noteZoomInBtn')?.addEventListener('click', () => {
  setNotePageZoom(Math.round(currentNoteZoom) + 10);
});

document.getElementById('noteZoomResetBtn')?.addEventListener('click', () => {
  setNotePageZoom(100);
});

document.getElementById('noteZoomInput')?.addEventListener('change', e => {
  setNotePageZoom(e.target.value);
});
document.getElementById('noteZoomInput')?.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    setNotePageZoom(e.target.value);
    e.target.blur();
  }
});

// Ctrl + Mouse Wheel zooming (Word-like)
document.getElementById('notePaperWrapper')?.addEventListener('wheel', e => {
  if (e.ctrlKey) {
    e.preventDefault();
    if (!e.deltaY) return;
    const delta = e.deltaY < 0 ? 5 : -5;
    previewNoteZoom((zoomGesture?.percent ?? currentNoteZoom) + delta, zoomGesture ? null : { x: e.clientX, y: e.clientY });
    commitNoteZoomSoon();
  } else commitNoteZoom(); // cuộn tiếp ngay sau khi phóng: chốt mức phóng trước đã
}, { passive: false });

// Chụm 2 ngón khi đang Gõ chữ (chế độ Viết tay đã có xử lý riêng trong notes-ink.js)
(() => {
  const wrapper = document.getElementById('notePaperWrapper');
  if (!wrapper) return;
  let pinch = null;
  const read = e => {
    const [a, b] = e.touches;
    return { dist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) || 1, x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
  };
  wrapper.addEventListener('touchstart', e => {
    if (e.touches.length !== 2 || e.target.id === 'inkLiveCanvas') { pinch = null; return; }
    e.preventDefault();
    commitNoteZoom();
    const p = read(e);
    pinch = { ...p, zoom: currentNoteZoom };
  }, { passive: false });
  wrapper.addEventListener('touchmove', e => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const p = read(e);
    previewNoteZoom(pinch.zoom * (p.dist / pinch.dist), p);
  }, { passive: false });
  const end = e => {
    if (!pinch || e.touches.length >= 2) return;
    pinch = null;
    commitNoteZoom();
  };
  wrapper.addEventListener('touchend', end);
  wrapper.addEventListener('touchcancel', end);
})();

// Cuộn trang: chỉ cập nhật số trang & vị trí khung ảnh, tối đa 1 lần mỗi khung hình.
// (Trước đây mỗi sự kiện cuộn lại đếm lại toàn bộ chữ của ghi chú → giật khi ghi chú dài)
let noteScrollRaf = 0;
let noteScrollSaveTimer = null;
document.getElementById('notePaperWrapper')?.addEventListener('scroll', () => {
  if (!noteScrollRaf) {
    noteScrollRaf = requestAnimationFrame(() => {
      noteScrollRaf = 0;
      updatePageCounter(lastNotePageCount);
      window.notesInkApi?.syncCanvasSize?.();
      if (selectedNoteImg) updateSelectedImageOverlay();
    });
  }
  clearTimeout(noteScrollSaveTimer);
  noteScrollSaveTimer = setTimeout(saveNoteScrollPos, 250);
}, { passive: true });

// ================================================================
// CHIA TRANG NHƯ WORD
// Vẫn 1 vùng soạn thảo duy nhất (dữ liệu & cách lưu không đổi). Chỉ HIỂN THỊ thành từng trang A4:
// vẽ các tờ giấy phía sau, khối nào (đoạn, tiêu đề, bảng, ảnh...) sắp tràn qua mép dưới thì đẩy
// sang đầu trang sau bằng margin-top tạm thời. Khoảng đẩy này được gỡ ra trước khi lưu.
// ================================================================
const A4_RATIO = 297 / 210;
const PAGE_GAP = 28;           // khe giữa 2 trang
let notePagination = { count: 0, pitch: 0, zoom: 1, key: '' };
let paginateTimer = null;

const PAGE_CONTAINER_TAGS = new Set(['DIV', 'UL', 'OL', 'BLOCKQUOTE', 'SECTION', 'ARTICLE']);
const PAGE_BLOCK_TAGS = new Set([...PAGE_CONTAINER_TAGS, 'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'PRE', 'TABLE', 'HR', 'FIGURE']);

function isNotePaged() {
  return db.settings.notePaged !== false;
}

// Các "khối" có thể đẩy sang trang sau, theo thứ tự trên trang. Khối chứa khối con thì đi vào trong
// (ghi chú hay bị lồng nhiều <div> – nếu coi cả cụm là 1 khối thì không bao giờ vừa 1 trang).
function collectPageUnits(el, out = []) {
  for (const child of el.children) {
    const hasBlockChildren = [...child.children].some(c => PAGE_BLOCK_TAGS.has(c.tagName));
    // Tiêu đề lỡ chứa cả đoạn văn / bảng bên trong (dán khi con trỏ đang ở dòng tiêu đề) cũng phải đi vào trong,
    // nếu không cả phần đó thành 1 khối khổng lồ không tách được
    const isContainer = PAGE_CONTAINER_TAGS.has(child.tagName) || /^H[1-6]$/.test(child.tagName);
    if (isContainer && hasBlockChildren) collectPageUnits(child, out);
    else if (PAGE_BLOCK_TAGS.has(child.tagName) || child.tagName === 'IMG') out.push(child);
  }
  return out;
}

function ensurePagesLayer(sheet) {
  let layer = sheet.querySelector(':scope > .note-pages-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'note-pages-layer';
    layer.setAttribute('aria-hidden', 'true');
    sheet.prepend(layer);
  }
  return layer;
}

// Đặt margin-top tạm để đẩy khối xuống vị trí target; đo lại & bù nếu margin bị "gộp" với khối phía trên.
// Trả về vị trí mới (đầu khối).
function pushPageUnit(el, top, target, yOf) {
  const orig = el.style.marginTop;
  let mt = parseFloat(getComputedStyle(el).marginTop) || 0;
  let now = top;
  for (let tries = 0; tries < 3 && now < target - 0.5; tries++) {
    mt += target - now;
    el.style.marginTop = `${mt}px`;
    now = yOf(el).top;
  }
  el.setAttribute('data-pg-orig', orig);
  el.setAttribute('data-pg-val', el.style.marginTop);
  return now;
}

function paginateNote() {
  const sheet = document.getElementById('notePaperSheet');
  const content = document.getElementById('noteContent');
  if (!sheet || !content) return;
  const layer = ensurePagesLayer(sheet);

  if (!isNotePaged()) {
    clearPagePushes(content);
    sheet.classList.remove('paged');
    const inkH = window.notesInkApi?.getInkBottomPx?.() || 0;
    sheet.style.minHeight = inkH ? `${Math.ceil(inkH)}px` : '';
    layer.innerHTML = '';
    notePagination = { count: 0, pitch: 0, zoom: 1, key: '' };
    window.notesInkApi?.syncCanvasSize?.();
    return;
  }
  // Trang ghi chú đang ẩn → không đo được, để lần hiện ra sau
  if (currentView !== 'notes' || !activeNoteId || !sheet.offsetParent) return;

  // Chốt an toàn: nếu vì lý do nào đó bị chia lại liên tục (không do người dùng thao tác) thì dừng,
  // thay vì nhấp nháy mãi. Mỗi lần gõ phím / bấm chuột / cuộn lại cho phép chia tiếp.
  if (++paginateRunsSinceInput > 6) return;

  const wrapper = document.getElementById('notePaperWrapper');
  const keepScroll = wrapper ? wrapper.scrollTop : 0;
  // Giữ nguyên chiều cao trong lúc gỡ & đặt lại khoảng đẩy: nếu trang ngắn đi dù chỉ tạm thời,
  // trình duyệt sẽ tự kéo vị trí cuộn lên → màn hình giật (và trước đây còn làm đo sai vị trí).
  content.style.minHeight = `${content.offsetHeight}px`;

  sheet.classList.add('paged');
  clearPagePushes(content);

  // Tọa độ tính theo px của tờ giấy (đã trừ thu phóng). Luôn đo SO VỚI TỜ GIẤY tại cùng thời điểm
  // (không dùng vị trí tờ giấy đo từ trước): nếu vị trí cuộn thay đổi giữa chừng thì vẫn đúng.
  const zoom = parseFloat(sheet.style.zoom) || 1;
  const scale = sheet.getBoundingClientRect().width / sheet.offsetWidth || zoom;
  const width = sheet.offsetWidth;
  const H = Math.round(width * A4_RATIO);
  const pitch = H + PAGE_GAP;
  const cs = getComputedStyle(sheet);
  const padTop = parseFloat(cs.paddingTop) || 0;
  const padBottom = parseFloat(cs.paddingBottom) || 0;
  const usable = H - padTop - padBottom;
  const yOf = el => {
    const r = el.getBoundingClientRect();
    const s = sheet.getBoundingClientRect().top;
    return { top: (r.top - s) / scale, bottom: (r.bottom - s) / scale };
  };

  const units = collectPageUnits(content);
  const pos = units.map(yOf); // đo 1 lần; sau mỗi lần đẩy chỉ đo lại khối vừa đẩy
  let shift = 0;
  for (let i = 0; i < units.length; i++) {
    const el = units[i];
    const top = pos[i].top + shift;
    const bottom = pos[i].bottom + shift;
    const h = bottom - top;
    if (h <= 0) continue;
    const k = Math.floor(top / pitch);
    const usableTop = k * pitch + padTop;
    const usableBottom = k * pitch + H - padBottom;
    let target = null;
    if (top >= usableBottom - 0.5) target = (k + 1) * pitch + padTop;           // bắt đầu trong lề dưới / khe
    else if (k > 0 && top < usableTop - 0.5) target = usableTop;               // bắt đầu trong lề trên
    else if (bottom > usableBottom + 0.5 && h <= usable) target = (k + 1) * pitch + padTop; // tràn qua mép dưới
    else if (bottom > usableBottom + 0.5 && el.tagName !== 'IMG') {
      // Khối cao hơn 1 trang (vd. đoạn có nhiều hàng ảnh): đẩy từng ảnh/hàng ảnh bên trong nếu được
      const imgs = [...el.querySelectorAll('img')];
      if (imgs.length) { units.splice(i + 1, 0, ...imgs); pos.splice(i + 1, 0, ...imgs.map(im => { const p = yOf(im); return { top: p.top - shift, bottom: p.bottom - shift }; })); }
      continue;
    }
    if (target === null) continue;

    // Như Word: tiêu đề ngay phía trên không bị bỏ lại một mình ở cuối trang → đẩy tiêu đề cùng sang trang sau
    const prev = units[i - 1];
    if (prev && /^H[1-6]$/.test(prev.tagName) && !prev.hasAttribute('data-pg-val')) {
      const prevTop = pos[i - 1].top + shift;
      if (Math.floor(prevTop / pitch) === k && prevTop > usableTop + 1) {
        shift = pushPageUnit(prev, prevTop, target, yOf) - pos[i - 1].top;
        i -= 2; // xét lại tiêu đề (giờ đã ở đầu trang) và khối hiện tại với vị trí mới
        continue;
      }
    }
    shift = pushPageUnit(el, top, target, yOf) - pos[i].top;
  }

  content.style.minHeight = '';
  const contentBottom = Math.max(yOf(content).bottom, window.notesInkApi?.getInkBottomPx?.() || 0);
  const count = Math.max(1, Math.floor(Math.max(0, contentBottom - 1) / pitch) + 1);
  sheet.style.minHeight = `${count * pitch - PAGE_GAP}px`;
  const key = `${count}|${H}`;
  if (key !== notePagination.key) {
    layer.innerHTML = Array.from({ length: count }, (_, p) =>
      `<div class="note-page" style="top:${p * pitch}px;height:${H}px"><span class="note-page-num">${p + 1} / ${count}</span></div>`).join('');
  }
  if (wrapper && wrapper.scrollTop !== keepScroll) wrapper.scrollTop = keepScroll;
  notePagination = { count, pitch, zoom: scale, key };
  // Ghi nhớ kích thước sau khi chia: thay đổi kích thước do CHÍNH lần chia này gây ra không kích hoạt chia lại
  paginatedSize = `${content.offsetHeight}|${sheet.offsetWidth}`;
  updateNoteStats();
  window.notesInkApi?.syncCanvasSize?.();
}

let paginatedSize = '';
let paginateRunsSinceInput = 0;

let rangeSliderActive = false;

function schedulePaginate(delay = 120) {
  // Đang kéo đổi cỡ ảnh / kéo thanh trượt: chờ thả chuột rồi mới chia trang (tránh trang nhảy liên tục)
  if (isResizingImage || rangeSliderActive) return;
  clearTimeout(paginateTimer);
  paginateTimer = setTimeout(() => requestAnimationFrame(paginateNote), delay);
}

// Nội dung đổi chiều cao (gõ chữ, ảnh tải xong, đổi cỡ ảnh/phông...) hoặc tờ giấy đổi bề rộng → chia lại trang.
if ('ResizeObserver' in window) {
  const contentEl = document.getElementById('noteContent');
  const sheetEl = document.getElementById('notePaperSheet');
  const pageObserver = new ResizeObserver(() => {
    if (contentEl && sheetEl && `${contentEl.offsetHeight}|${sheetEl.offsetWidth}` === paginatedSize) return;
    schedulePaginate();
  });
  if (contentEl) pageObserver.observe(contentEl);
  if (sheetEl) pageObserver.observe(sheetEl);
}
['imgSizeSlider', 'noteZoomSlider'].forEach(id => {
  document.getElementById(id)?.addEventListener('pointerdown', () => { rangeSliderActive = true; });
});
window.addEventListener('pointerup', () => {
  if (!rangeSliderActive) return;
  rangeSliderActive = false;
  paginateRunsSinceInput = 0;
  schedulePaginate(0);
});
['keydown', 'mousedown', 'input', 'paste', 'drop'].forEach(ev =>
  document.getElementById('noteContent')?.addEventListener(ev, () => { paginateRunsSinceInput = 0; }));
document.getElementById('notePaperWrapper')?.addEventListener('wheel', () => { paginateRunsSinceInput = 0; }, { passive: true });

// ── In / xuất PDF ──
// Dựng sẵn từng trang A4 đúng như đang thấy trên màn hình (chữ, ảnh, nét viết tay, ô chữ, dòng kẻ) rồi in đúng các trang đó.
// Trước đây in thẳng giao diện đang cuộn: chỉ ra 1 trang đầu, dính cả thanh menu, nét viết tay lệch khỏi chữ.
const PRINT_PAGE_W = 793.7; // 210 mm ở 96 dpi

// Vị trí cắt trang: chế độ chia trang có sẵn; cuộn liền thì cắt theo A4 nhưng né, không cắt ngang dòng chữ / ảnh
function notePrintSlices(sheet, content) {
  const H = Math.round(sheet.offsetWidth * A4_RATIO);
  if (notePagination.count) {
    return Array.from({ length: notePagination.count }, (_, k) => ({ top: k * notePagination.pitch, height: H, inset: 0 }));
  }
  const zoom = sheet.getBoundingClientRect().width / sheet.offsetWidth || 1;
  const y0 = sheet.getBoundingClientRect().top;
  const blocks = collectPageUnits(content).map(el => { const r = el.getBoundingClientRect(); return { top: (r.top - y0) / zoom, bottom: (r.bottom - y0) / zoom }; });
  const bottom = Math.max((content.getBoundingClientRect().bottom - y0) / zoom, window.notesInkApi?.getInkBottomPx?.() || 0);
  const slices = [];
  let top = 0;
  while (top < bottom - 1 && slices.length < 500) {
    const inset = top ? 40 : 0;
    const limit = top + H - inset - 40;
    let end = limit;
    if (limit < bottom) for (const b of blocks) if (b.top < limit && b.bottom > limit && b.top > top + H * 0.5) end = Math.min(end, b.top);
    slices.push({ top, height: end - top, inset });
    top = end;
  }
  return slices.length ? slices : [{ top: 0, height: H, inset: 0 }];
}

function buildNotePrintPages() {
  const sheet = document.getElementById('notePaperSheet');
  const content = document.getElementById('noteContent');
  const note = db.notes.find(n => n.id === activeNoteId);
  if (!sheet || !content || !note || !sheet.offsetWidth) return false;
  if (isNotePaged()) { paginateRunsSinceInput = 0; paginateNote(); }
  hideNoteImageBar();

  const zoom = sheet.getBoundingClientRect().width / sheet.offsetWidth || 1;
  const origin = sheet.getBoundingClientRect();
  const local = r => ({ top: (r.top - origin.top) / zoom, bottom: (r.bottom - origin.top) / zoom });
  // Mỗi trang chỉ chép những khối nằm trên trang đó (ghi chú dài chép cả bài × số trang sẽ treo máy)
  const kids = [...content.childNodes].map(node => {
    let r;
    if (node.nodeType === 1) r = node.getBoundingClientRect();
    else { const g = document.createRange(); g.selectNode(node); r = g.getBoundingClientRect(); }
    const box = local(r);
    if (node.nodeType === 1) node.querySelectorAll('img').forEach(im => { box.bottom = Math.max(box.bottom, local(im.getBoundingClientRect()).bottom); }); // ảnh trôi lề cao hơn đoạn chữ
    return { node, ...box, plain: node.nodeType !== 1 || getComputedStyle(node).display.startsWith('inline') };
  });
  const contentBox = content.getBoundingClientRect();
  const overlay = document.getElementById('inkTextOverlay');
  const W = sheet.offsetWidth;
  const slices = notePrintSlices(sheet, content);
  const res = slices.length > 15 ? 1.4 : 2;

  document.getElementById('notePrintRoot')?.remove();
  const root = document.createElement('div');
  root.id = 'notePrintRoot';
  for (const sl of slices) {
    const page = document.createElement('div');
    page.className = 'note-print-page';
    const paper = document.createElement('div');
    paper.className = `${sheet.className.replace('sheet-reflow', '')} paged`;
    paper.style.cssText = `width:${W}px;max-width:none;height:${Math.ceil(W * A4_RATIO)}px;zoom:${PRINT_PAGE_W / W};padding:0`;
    paper.innerHTML = '<div class="note-pages-layer"><div class="note-page" style="height:100%"></div></div>';
    paper.firstChild.style.height = '100%';
    const win = document.createElement('div'); // ô cửa sổ nhìn vào đúng đoạn giấy của trang này
    win.style.cssText = `position:absolute;left:0;right:0;top:${sl.inset}px;height:${sl.height}px;overflow:hidden`;
    paper.append(win);

    let first = kids.findIndex(k => k.bottom > sl.top + 0.5);
    let last = first;
    if (first >= 0) {
      for (let i = first; i < kids.length; i++) if (kids[i].top < sl.top + sl.height) last = i;
      // Chữ nằm trần (không bọc trong đoạn) chảy nối tiếp nhau → phải chép từ đầu cụm mới giữ đúng chỗ xuống dòng
      while (first > 0 && kids[first].plain) first--;
      const c = content.cloneNode(false);
      c.removeAttribute('id'); c.removeAttribute('contenteditable');
      for (let i = first; i <= last; i++) c.append(kids[i].node.cloneNode(true));
      const lead = [...c.children].find(x => x === c.firstChild);
      if (lead) lead.style.setProperty('margin-top', '0', 'important');
      const cTop = lead || first > 0 ? kids[first].top : local(contentBox).top;
      c.style.cssText += `;position:absolute;display:flow-root;min-height:0;padding-top:0;margin:0;left:${(contentBox.left - origin.left) / zoom}px;width:${contentBox.width / zoom}px;top:${cTop - sl.top}px`;
      win.append(c);
    }

    const cv = document.createElement('canvas');
    cv.width = Math.round(W * res); cv.height = Math.round(sl.height * res);
    // Đổi thành ảnh: Chrome/Edge in thẳng thẻ <canvas> bị co sai tỉ lệ → nét viết lệch khỏi chữ
    if (window.notesInkApi?.paintInkRange?.(cv.getContext('2d'), note, sl.top, sl.height, res)) {
      const im = document.createElement('img');
      im.decoding = 'sync';
      im.src = cv.toDataURL('image/png');
      im.style.cssText = `position:absolute;left:0;top:0;width:${W}px;height:${sl.height}px;max-width:none;z-index:4`;
      win.append(im);
    }
    cv.width = cv.height = 0; // trả bộ nhớ ngay, ghi chú dài có thể tới hàng chục trang

    if (overlay?.children.length) {
      const o = overlay.cloneNode(true);
      o.removeAttribute('id');
      o.querySelectorAll('.ink-tb-bar, .ink-tb-resize').forEach(x => x.remove());
      o.style.cssText = `inset:auto;left:0;width:${W}px;top:${-sl.top}px;z-index:5`;
      win.append(o);
    }
    page.append(paper);
    root.append(page);
  }
  const style = document.createElement('style');
  style.textContent = '@page { size: A4 portrait; margin: 0; }';
  root.append(style);
  document.body.append(root);
  document.body.classList.add('note-printing');
  return true;
}

function clearNotePrintPages() {
  document.body.classList.remove('note-printing');
  document.getElementById('notePrintRoot')?.remove();
}

window.addEventListener('beforeprint', () => {
  if (currentView === 'notes' && activeNoteId && !document.getElementById('notePrintRoot')) buildNotePrintPages();
});
window.addEventListener('afterprint', clearNotePrintPages);

document.getElementById('notePageModeSelect')?.addEventListener('change', e => {
  db.settings.notePaged = e.target.value === 'paged';
  saveDB();
  notePagination.key = '';
  paginateNote();
});


// ================================================================
// FLOATING IMAGE CONTROLS & INTERACTIVE RESIZE HANDLES
// ================================================================
let draggedNoteImg = null;
let isResizingImage = false;
let resizeHandleType = null;
let resizeStartX = 0;
let resizeStartWidth = 0;
let resizePaperWidth = 0;
let cutNoteImgHtml = null;

function setupNoteImages() {
  const content = document.getElementById('noteContent');
  if (!content) return;
  content.querySelectorAll('img').forEach(img => {
    img.setAttribute('draggable', 'true');
  });
  setupImageResizeHandles();
}

function updateSelectedImageOverlay() {
  const overlay = document.getElementById('imageResizeOverlay');
  const bar = document.getElementById('noteImageBar');
  const wrapper = document.getElementById('notePaperWrapper');
  if (!selectedNoteImg || !selectedNoteImg.isConnected || !overlay || !bar || !wrapper) {
    if (overlay) overlay.classList.add('hidden');
    if (bar) bar.classList.add('hidden');
    return;
  }

  const wrapRect = wrapper.getBoundingClientRect();
  const imgRect = selectedNoteImg.getBoundingClientRect();

  if (imgRect.width === 0 || imgRect.height === 0) {
    overlay.classList.add('hidden');
    bar.classList.add('hidden');
    return;
  }

  // Position overlay exactly around the image inside the scrolling wrapper
  const top = imgRect.top - wrapRect.top + wrapper.scrollTop;
  const left = imgRect.left - wrapRect.left + wrapper.scrollLeft;

  overlay.style.top = `${top}px`;
  overlay.style.left = `${left}px`;
  overlay.style.width = `${imgRect.width}px`;
  overlay.style.height = `${imgRect.height}px`;
  overlay.classList.remove('hidden');

  // Read current width percentage
  let pct = 48;
  if (selectedNoteImg.style.width && selectedNoteImg.style.width.endsWith('%')) {
    pct = parseInt(selectedNoteImg.style.width) || 48;
  } else {
    const content = document.getElementById('noteContent');
    if (content && content.clientWidth > 0) {
      pct = Math.round((imgRect.width / content.clientWidth) * 100);
    }
  }
  pct = Math.max(15, Math.min(100, pct));

  const badge = document.getElementById('imageResizeBadge');
  if (badge) badge.textContent = `${pct}%`;

  // Position floating bar above the image, or below if near top
  const barHeight = 48;
  let barTop = top - barHeight - 10;
  if (barTop < wrapper.scrollTop + 6) {
    barTop = top + imgRect.height + 10;
  }
  let barLeft = left + (imgRect.width / 2) - 230;
  barLeft = Math.max(10, Math.min(wrapper.clientWidth - 480, barLeft));

  bar.style.top = `${barTop}px`;
  bar.style.left = `${barLeft}px`;
  bar.classList.remove('hidden');

  // Update controls state
  const isLeft = selectedNoteImg.style.float === 'left';
  const isRight = selectedNoteImg.style.float === 'right';
  const isBlock = selectedNoteImg.style.display === 'block';
  const isInline = !isLeft && !isRight && !isBlock;

  document.getElementById('imgAlignInline')?.classList.toggle('active', isInline);
  document.getElementById('imgAlignCenter')?.classList.toggle('active', isBlock);
  document.getElementById('imgAlignLeft')?.classList.toggle('active', isLeft);
  document.getElementById('imgAlignRight')?.classList.toggle('active', isRight);

  const slider = document.getElementById('imgSizeSlider');
  const numInput = document.getElementById('imgSizeNumberInput');
  if (slider) slider.value = pct;
  if (numInput) numInput.value = pct;

  document.querySelectorAll('[data-img-size]').forEach(b => {
    b.classList.toggle('active', parseInt(b.dataset.imgSize) === pct);
  });
}

function showNoteImageBar(img) {
  if (selectedNoteImg && selectedNoteImg !== img) {
    selectedNoteImg.classList.remove('selected-note-img');
  }
  selectedNoteImg = img;
  selectedNoteImg.classList.add('selected-note-img');
  updateSelectedImageOverlay();
}

function hideNoteImageBar() {
  const bar = document.getElementById('noteImageBar');
  const overlay = document.getElementById('imageResizeOverlay');
  if (bar) bar.classList.add('hidden');
  if (overlay) overlay.classList.add('hidden');
  if (selectedNoteImg) {
    selectedNoteImg.classList.remove('selected-note-img');
    if (!selectedNoteImg.classList.length) selectedNoteImg.removeAttribute('class'); // không để lại class=""
    selectedNoteImg = null;
  }
}

// Keep floating overlay and bar in lock-step on resize (cuộn trang: xem listener 'scroll' ở phần Zoom)
window.addEventListener('resize', () => {
  if (selectedNoteImg) updateSelectedImageOverlay();
});

// Setup interactive corner/edge resize handles
let resizeHandlesInitialized = false;
function setupImageResizeHandles() {
  if (resizeHandlesInitialized) return;
  resizeHandlesInitialized = true;

  const overlay = document.getElementById('imageResizeOverlay');
  if (!overlay) return;

  overlay.querySelectorAll('.resize-handle').forEach(handle => {
    handle.style.touchAction = 'none';
    handle.addEventListener('pointerdown', e => { // pointer* thay cho mouse*: ngón tay / bút trên tablet cũng kéo được
      if (!selectedNoteImg) return;
      e.preventDefault();
      e.stopPropagation();

      isResizingImage = true;
      resizeHandleType = handle.dataset.handle;
      resizeStartX = e.clientX;
      resizeStartWidth = selectedNoteImg.offsetWidth;

      const content = document.getElementById('noteContent');
      resizePaperWidth = content ? content.clientWidth : 800;

      document.body.style.userSelect = 'none';
      document.body.style.cursor = window.getComputedStyle(handle).cursor;
    });
  });

  window.addEventListener('pointermove', e => {
    if (!isResizingImage || !selectedNoteImg) return;
    e.preventDefault();

    let deltaX = 0;
    if (['se', 'ne', 'e'].includes(resizeHandleType)) {
      deltaX = e.clientX - resizeStartX;
    } else {
      deltaX = resizeStartX - e.clientX;
    }
    deltaX /= noteEffectiveZoom(); // px màn hình → px trên giấy (nếu không, phóng 200% thì ảnh chạy nhanh gấp đôi tay kéo)

    const newWidthPx = Math.max(80, Math.min(resizePaperWidth, resizeStartWidth + deltaX));
    const pct = Math.max(15, Math.min(100, Math.round((newWidthPx / resizePaperWidth) * 100)));

    selectedNoteImg.style.width = `${pct}%`;

    const badge = document.getElementById('imageResizeBadge');
    if (badge) badge.textContent = `${pct}%`;

    const slider = document.getElementById('imgSizeSlider');
    const numInput = document.getElementById('imgSizeNumberInput');
    if (slider) slider.value = pct;
    if (numInput) numInput.value = pct;

    updateSelectedImageOverlay();
  });

  const endImageResize = () => {
    if (isResizingImage) {
      isResizingImage = false;
      schedulePaginate(0); // kéo xong mới chia lại trang (1 lần)
      resizeHandleType = null;
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      // Sự kiện click ngay sau khi thả chuột không được đóng thanh công cụ ảnh
      suppressImageBarHide = true;
      setTimeout(() => { suppressImageBarHide = false; }, 0);
      triggerNoteAutoSave();
    }
  };
  window.addEventListener('pointerup', endImageResize);
  window.addEventListener('pointercancel', endImageResize);
}
let suppressImageBarHide = false;

// Alignment handlers
document.getElementById('imgAlignInline')?.addEventListener('click', () => {
  if (!selectedNoteImg) return;
  selectedNoteImg.style.display = 'inline-block';
  selectedNoteImg.style.float = 'none';
  selectedNoteImg.style.verticalAlign = 'middle';
  selectedNoteImg.style.margin = INLINE_IMG_MARGIN;
  updateSelectedImageOverlay();
  triggerNoteAutoSave();
});

document.getElementById('imgAlignCenter')?.addEventListener('click', () => {
  if (!selectedNoteImg) return;
  selectedNoteImg.style.display = 'block';
  selectedNoteImg.style.float = 'none';
  selectedNoteImg.style.margin = '1rem auto';
  updateSelectedImageOverlay();
  triggerNoteAutoSave();
});

document.getElementById('imgAlignLeft')?.addEventListener('click', () => {
  if (!selectedNoteImg) return;
  selectedNoteImg.style.display = 'inline-block';
  selectedNoteImg.style.float = 'left';
  selectedNoteImg.style.margin = '0.5rem 1.2rem 0.8rem 0';
  updateSelectedImageOverlay();
  triggerNoteAutoSave();
});

document.getElementById('imgAlignRight')?.addEventListener('click', () => {
  if (!selectedNoteImg) return;
  selectedNoteImg.style.display = 'inline-block';
  selectedNoteImg.style.float = 'right';
  selectedNoteImg.style.margin = '0.5rem 0 0.8rem 1.2rem';
  updateSelectedImageOverlay();
  triggerNoteAutoSave();
});

// Position Move handlers (Up / Down / Cut)
document.getElementById('imgMoveUpBtn')?.addEventListener('click', () => {
  if (!selectedNoteImg) return;
  const prev = selectedNoteImg.previousElementSibling;
  if (prev) {
    selectedNoteImg.parentNode.insertBefore(selectedNoteImg, prev);
    updateSelectedImageOverlay();
    triggerNoteAutoSave();
    showToast('Đã di chuyển ảnh lên trên', 'success');
  } else if (selectedNoteImg.parentNode && selectedNoteImg.parentNode !== document.getElementById('noteContent')) {
    const parentPrev = selectedNoteImg.parentNode.previousElementSibling;
    if (parentPrev) {
      parentPrev.parentNode.insertBefore(selectedNoteImg, parentPrev);
      updateSelectedImageOverlay();
      triggerNoteAutoSave();
      showToast('Đã di chuyển ảnh lên trên', 'success');
    }
  }
});

document.getElementById('imgMoveDownBtn')?.addEventListener('click', () => {
  if (!selectedNoteImg) return;
  const next = selectedNoteImg.nextElementSibling;
  if (next) {
    selectedNoteImg.parentNode.insertBefore(selectedNoteImg, next.nextSibling);
    updateSelectedImageOverlay();
    triggerNoteAutoSave();
    showToast('Đã di chuyển ảnh xuống dưới', 'success');
  } else if (selectedNoteImg.parentNode && selectedNoteImg.parentNode !== document.getElementById('noteContent')) {
    const parentNext = selectedNoteImg.parentNode.nextElementSibling;
    if (parentNext) {
      parentNext.parentNode.insertBefore(selectedNoteImg, parentNext.nextSibling);
      updateSelectedImageOverlay();
      triggerNoteAutoSave();
      showToast('Đã di chuyển ảnh xuống dưới', 'success');
    }
  }
});

document.getElementById('imgCutBtn')?.addEventListener('click', () => {
  if (!selectedNoteImg) return;
  cutNoteImgHtml = stripTransientClasses(selectedNoteImg.outerHTML);
  intentionalImageRemovals++;
  selectedNoteImg.remove();
  hideNoteImageBar();
  triggerNoteAutoSave();
  showToast('✂️ Đã cắt ảnh! Hãy nhấp chuột vào vị trí bất kỳ rồi nhấn Ctrl+V để dán.', 'info');
});

// Size presets, slider, step buttons, and numeric % input
function setNoteImageSizePercent(size) {
  if (!selectedNoteImg) return;
  const pct = Math.max(10, Math.min(100, Math.round(Number(size))));
  selectedNoteImg.style.width = `${pct}%`;
  const slider = document.getElementById('imgSizeSlider');
  const numInput = document.getElementById('imgSizeNumberInput');
  if (slider) slider.value = pct;
  if (numInput) numInput.value = pct;
  document.querySelectorAll('[data-img-size]').forEach(b => {
    b.classList.toggle('active', parseInt(b.dataset.imgSize) === pct);
  });
  updateSelectedImageOverlay();
  triggerNoteAutoSave();
}

document.querySelectorAll('[data-img-size]').forEach(btn => {
  btn.addEventListener('click', () => {
    setNoteImageSizePercent(btn.dataset.imgSize);
  });
});

document.getElementById('imgSizeSlider')?.addEventListener('input', e => {
  setNoteImageSizePercent(e.target.value);
});

document.getElementById('imgSizeNumberInput')?.addEventListener('change', e => {
  setNoteImageSizePercent(e.target.value);
});
document.getElementById('imgSizeNumberInput')?.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    setNoteImageSizePercent(e.target.value);
    e.target.blur();
  }
});

document.getElementById('imgSizeMinusBtn')?.addEventListener('click', () => {
  if (!selectedNoteImg) return;
  let cur = parseInt(selectedNoteImg.style.width) || 48;
  setNoteImageSizePercent(cur - 5);
});

document.getElementById('imgSizePlusBtn')?.addEventListener('click', () => {
  if (!selectedNoteImg) return;
  let cur = parseInt(selectedNoteImg.style.width) || 48;
  setNoteImageSizePercent(cur + 5);
});

// Xóa ảnh đang chọn. Ảnh bị gỡ khỏi trang bằng code nên Ctrl+Z của trình duyệt không lấy lại được
// → cho nút Hoàn tác (lỡ bấm Backspace khi đang chọn ảnh là mất ảnh ngay)
function deleteSelectedNoteImage() {
  if (!selectedNoteImg) return;
  const img = selectedNoteImg;
  const parent = img.parentNode;
  const next = img.nextSibling;
  const noteId = activeNoteId;
  intentionalImageRemovals++; // đã có thông báo Hoàn tác riêng → không cảnh báo "mất ảnh" nữa
  img.remove();
  hideNoteImageBar();
  triggerNoteAutoSave();
  showUndoToast('🗑️ Đã xóa ảnh khỏi ghi chú', () => {
    if (activeNoteId !== noteId || !parent || !parent.isConnected) {
      showToast('Không hoàn tác được vì đã chuyển sang ghi chú khác', 'warning');
      return false;
    }
    parent.insertBefore(img, next && next.parentNode === parent ? next : null);
    setupNoteImages();
    triggerNoteAutoSave();
  });
}

document.getElementById('imgDeleteBtn')?.addEventListener('click', deleteSelectedNoteImage);

// Click in note content to select image
document.getElementById('noteContent')?.addEventListener('click', e => {
  if (e.target.tagName === 'IMG') {
    e.stopPropagation();
    showNoteImageBar(e.target);
  } else {
    if (!e.target.closest('#noteImageBar') && !e.target.closest('#imageResizeOverlay')) {
      hideNoteImageBar();
    }
  }
});

// Delete/Backspace / Ctrl+X key on selected image
document.addEventListener('keydown', e => {
  if (!selectedNoteImg || currentView !== 'notes') return;
  if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'TEXTAREA') return;
  if (document.querySelector('.modal-overlay:not(.hidden)')) return;

  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    deleteSelectedNoteImage();
  } else if ((e.ctrlKey || e.metaKey) && (e.key === 'x' || e.key === 'X')) {
    e.preventDefault();
    cutNoteImgHtml = stripTransientClasses(selectedNoteImg.outerHTML);
    intentionalImageRemovals++;
    selectedNoteImg.remove();
    hideNoteImageBar();
    triggerNoteAutoSave();
    showToast('✂️ Đã cắt ảnh! Hãy nhấp chuột vào vị trí cần đặt rồi nhấn Ctrl+V để dán.', 'info');
  } else if (!['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) {
    // Gõ chữ / di chuyển con trỏ bằng bàn phím = không còn làm việc với ảnh nữa → bỏ chọn ảnh.
    // Trước đây ảnh vẫn "được chọn" nên lần nhấn Backspace sửa lỗi gõ sau đó lại XÓA MẤT ẢNH.
    hideNoteImageBar();
  }
});

// Gõ bằng bộ gõ tiếng Việt / dán chữ... cũng bỏ chọn ảnh (phòng khi không qua sự kiện phím ở trên)
document.getElementById('noteContent')?.addEventListener('input', () => {
  if (selectedNoteImg && selectedNoteImg.isConnected) hideNoteImageBar();
});

// Handle checkboxes in note content
document.getElementById('noteContent')?.addEventListener('change', e => {
  if (e.target.type === 'checkbox') {
    // Ghi trạng thái vào HTML (thuộc tính checked) để được lưu – cả checklist lẫn ô tích trong bảng theo dõi
    if (e.target.checked) e.target.setAttribute('checked', 'checked');
    else e.target.removeAttribute('checked');
    e.target.closest('.note-checklist-item')?.classList.toggle('checked', e.target.checked);
    const tracker = e.target.closest('.tracker-table');
    if (tracker) updateTrackerTotals(tracker);
    triggerNoteAutoSave();
  }
});

// ================================================================
// HIGHLIGHTER & TEXT COLOR
// ================================================================
function applyHighlight(color) {
  const contentEl = document.getElementById('noteContent');
  contentEl.focus();

  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
    showToast('Hãy bôi đen đoạn chữ cần highlight trước', 'info');
    return;
  }

  document.execCommand('hiliteColor', false, color);
  triggerNoteAutoSave();
}

document.getElementById('highlightTriggerBtn')?.addEventListener('click', e => {
  e.preventDefault();
  applyHighlight(currentHighlightColor);
});

document.getElementById('highlightDropdownArrow')?.addEventListener('click', e => {
  e.stopPropagation();
  const popover = document.getElementById('highlightPalettePopover');
  const willOpen = popover?.classList.contains('hidden');
  closeToolbarMenus();
  popover?.classList.toggle('hidden', !willOpen);
  if (willOpen) placeToolbarMenu(popover);
});

document.querySelectorAll('.hl-color-btn').forEach(btn => {
  btn.addEventListener('click', e => {
    e.stopPropagation();
    currentHighlightColor = btn.dataset.hl;
    currentHighlightHex = btn.style.background;
    const dot = document.getElementById('hlCurrentDot');
    if (dot) dot.style.background = currentHighlightHex;

    document.querySelectorAll('.hl-color-btn').forEach(b => b.classList.toggle('active', b === btn));
    document.getElementById('highlightPalettePopover')?.classList.add('hidden');
    applyHighlight(currentHighlightColor);
  });
});

document.getElementById('clearHighlightBtn')?.addEventListener('click', e => {
  e.stopPropagation();
  const contentEl = document.getElementById('noteContent');
  contentEl.focus();
  document.execCommand('removeFormat', false, null);
  document.getElementById('highlightPalettePopover')?.classList.add('hidden');
  triggerNoteAutoSave();
});

// Text Color
document.getElementById('textColorTriggerBtn')?.addEventListener('click', e => {
  e.stopPropagation();
  const popover = document.getElementById('textColorPopover');
  const willOpen = popover?.classList.contains('hidden');
  closeToolbarMenus();
  popover?.classList.toggle('hidden', !willOpen);
  if (willOpen) placeToolbarMenu(popover);
});

document.querySelectorAll('.text-color-btn').forEach(btn => {
  btn.addEventListener('click', e => {
    e.stopPropagation();
    const color = btn.dataset.color;
    const contentEl = document.getElementById('noteContent');
    contentEl.focus();
    if (color === 'inherit') {
      resetTextColor(contentEl);
    } else {
      document.execCommand('foreColor', false, color);
    }
    document.getElementById('textColorPopover')?.classList.add('hidden');
    triggerNoteAutoSave();
  });
});

// Nút "Mặc định": trước đây gửi 'var(--text)' cho execCommand → trình duyệt không hiểu nên không đổi được màu.
// Cách làm: tô 1 màu đánh dấu cho đoạn đang chọn rồi gỡ bỏ màu đó → chữ trở về màu mặc định của giấy.
const RESET_COLOR_MARK = '#010203';
function resetTextColor(contentEl) {
  document.execCommand('foreColor', false, RESET_COLOR_MARK);
  contentEl.querySelectorAll('font[color]').forEach(f => {
    if (f.getAttribute('color').toLowerCase() === RESET_COLOR_MARK) f.replaceWith(...f.childNodes);
  });
  contentEl.querySelectorAll('[style*="color"]').forEach(el => {
    if (el.style.color === 'rgb(1, 2, 3)') {
      el.style.removeProperty('color');
      if (!el.getAttribute('style')) el.removeAttribute('style');
      if (el.tagName === 'SPAN' && !el.attributes.length) el.replaceWith(...el.childNodes);
    }
  });
}

// Bấm nút trên thanh công cụ không lấy mất focus/vùng chọn của trang giấy
// (nếu không, định dạng đôi khi không áp vào đúng đoạn chữ đã bôi đen)
document.getElementById('noteToolbar')?.addEventListener('mousedown', e => {
  if (e.target.closest('button')) e.preventDefault();
});

// Menu ⋯ ở đầu trang cũng vậy: "Đọc to" cần giữ nguyên đoạn đang bôi đen
document.getElementById('noteMoreMenu')?.addEventListener('mousedown', e => e.preventDefault());

// Menu thả xuống: đầu trang, thanh gõ chữ, thanh viết tay
function closeToolbarMenus() {
  document.querySelectorAll('.toolbar-menu, #highlightPalettePopover, #textColorPopover').forEach(m => m.classList.add('hidden'));
}
// Giữ menu nằm trọn trong khung soạn thảo (khung cắt phần tràn ra ngoài), dài quá thì cuộn bên trong
function placeToolbarMenu(menu) {
  const area = document.getElementById('noteEditorArea')?.getBoundingClientRect();
  if (!area || !menu) return;
  menu.style.translate = '';
  menu.style.maxHeight = '';
  const r = menu.getBoundingClientRect();
  let dx = Math.min(0, area.right - 8 - r.right);
  if (r.left + dx < area.left + 8) dx = area.left + 8 - r.left;
  if (dx) menu.style.translate = `${Math.round(dx)}px 0`;
  menu.style.maxHeight = Math.max(150, Math.round(area.bottom - r.top - 10)) + 'px';
}
document.querySelectorAll('.toolbar-menu-trigger').forEach(trigger => {
  trigger.addEventListener('click', e => {
    e.stopPropagation();
    const menu = document.getElementById(trigger.dataset.menu);
    const willOpen = menu.classList.contains('hidden');
    closeToolbarMenus();
    menu.classList.toggle('hidden', !willOpen);
    if (willOpen) placeToolbarMenu(menu);
  });
});
document.querySelectorAll('.toolbar-menu').forEach(menu => menu.addEventListener('click', e => {
  // data-keep: công tắc bật/tắt thì để menu mở cho thấy kết quả
  if (e.target.closest('.toolbar-menu-item:not([data-keep]), [data-ink-color], [data-ink-size]')) menu.classList.add('hidden');
}));
// Đặt bút / chạm vào giấy → đóng menu ngay, không đợi nhấc tay
document.getElementById('notePaperWrapper')?.addEventListener('pointerdown', closeToolbarMenus, true);
// Màn hình nhỏ: hai nút này nằm trong menu ⋯
document.getElementById('noteMenuReviewBtn')?.addEventListener('click', () => document.getElementById('reviewThisNoteBtn')?.click());
document.getElementById('noteMenuFullscreenBtn')?.addEventListener('click', () => document.getElementById('noteInlineFullscreenBtn')?.click());

// Close popovers when clicking outside
document.addEventListener('click', e => {
  // composedPath: nút vừa bấm có thể đã bị vẽ lại (xóa nhãn, chọn màu…) nên closest() không tìm ra menu nữa
  if (!e.composedPath().some(n => n.classList?.contains('toolbar-menu-wrap'))) {
    document.querySelectorAll('.toolbar-menu').forEach(m => m.classList.add('hidden'));
  }
  if (!e.target.closest('#hlDropdownContainer')) {
    document.getElementById('highlightPalettePopover')?.classList.add('hidden');
  }
  if (!e.target.closest('#textColorContainer')) {
    document.getElementById('textColorPopover')?.classList.add('hidden');
  }
  if (!suppressImageBarHide && !e.target.closest('#noteImageBar, #imageResizeOverlay') && e.target.tagName !== 'IMG') {
    hideNoteImageBar();
  }
});

// ================================================================
// PAPER THEME & FONT SELECTORS
// ================================================================
// Chỉ xem trước trên giao diện; saveActiveNote() đọc giá trị từ ô chọn rồi mới ghi vào ghi chú.
// (Trước đây sửa thẳng vào ghi chú → saveActiveNote thấy "không có gì thay đổi" nên không bao giờ lưu xuống)
[
  ['notePaperThemeSelect', 'paperTheme'],
  ['notePaperPatternSelect', 'paperPattern'],
  ['notePageWidthSelect', 'pageWidth'],
  ['noteFontFamilySelect', 'fontFamily'],
  ['noteFontSizeSelect', 'fontSize'],
].forEach(([selectId, field]) => {
  document.getElementById(selectId)?.addEventListener('change', () => {
    if (!activeNoteId) return;
    const note = db.notes.find(n => n.id === activeNoteId);
    if (!note) return;
    applyNoteStyling({
      ...note,
      paperTheme: document.getElementById('notePaperThemeSelect').value,
      paperPattern: document.getElementById('notePaperPatternSelect')?.value || note.paperPattern || 'none',
      pageWidth: document.getElementById('notePageWidthSelect').value,
      fontFamily: document.getElementById('noteFontFamilySelect').value,
      fontSize: document.getElementById('noteFontSizeSelect').value,
      [field]: document.getElementById(selectId).value,
    });
    triggerNoteAutoSave();
  });
});

// ================================================================
// SIDEBAR COLLAPSE & FULLSCREEN FOCUS
// ================================================================
// Trạng thái ẩn / hiện danh sách được ghi nhớ – trên màn hình dọc tự thu gọn khi đã có ghi chú để nhường chỗ viết
function applyNotesListCollapsed() {
  let collapsed = db.settings.notesListCollapsed;
  if (collapsed === undefined && isPortraitOrNarrowViewport() && activeNoteId) {
    collapsed = true;
  }
  collapsed = !!collapsed;
  document.getElementById('notesLayout')?.classList.toggle('sidebar-collapsed', collapsed);
  const inlineBtn = document.getElementById('noteInlineSidebarBtn');
  if (inlineBtn) inlineBtn.classList.toggle('active', !collapsed);
}

function toggleNotesSidebar() {
  const layout = document.getElementById('notesLayout');
  const nextCollapsed = !(layout?.classList.contains('sidebar-collapsed'));
  db.settings.notesListCollapsed = nextCollapsed;
  applyNotesListCollapsed();
  saveDB();
  window.notesInkApi?.syncCanvasSize?.();
  if (selectedNoteImg) setTimeout(updateSelectedImageOverlay, 300);
}

document.getElementById('emptyOpenListBtn')?.addEventListener('click', toggleNotesSidebar);
document.getElementById('noteInlineSidebarBtn')?.addEventListener('click', toggleNotesSidebar);
document.getElementById('notesDrawerCloseBtn')?.addEventListener('click', () => {
  db.settings.notesListCollapsed = true;
  applyNotesListCollapsed();
  saveDB();
});

// Chạm vào vùng trang giấy khi ngăn DS đang mở trên màn hình dọc → tự đóng ngăn DS
document.getElementById('noteEditorArea')?.addEventListener('pointerdown', e => {
  if (!isPortraitOrNarrowViewport()) return;
  const layout = document.getElementById('notesLayout');
  if (!layout || layout.classList.contains('sidebar-collapsed')) return;
  if (e.target.closest('#noteInlineSidebarBtn')) return;
  db.settings.notesListCollapsed = true;
  applyNotesListCollapsed();
});

function setNoteFullscreen(on) {
  const layout = document.getElementById('notesLayout');
  if (!layout) return;
  const isFullscreen = !!on;
  layout.classList.toggle('fullscreen-focus', isFullscreen);
  ['noteInlineFullscreenBtn', 'noteMenuFullscreenBtn'].forEach(id => setBtnFace(document.getElementById(id), {
    icon: isFullscreen ? 'shrink' : 'expand',
    label: isFullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình',
  }));
  window.notesInkApi?.syncCanvasSize?.();
  schedulePaginate(40);
}

document.getElementById('noteInlineFullscreenBtn')?.addEventListener('click', () => {
  const layout = document.getElementById('notesLayout');
  const next = !(layout?.classList.contains('fullscreen-focus'));
  setNoteFullscreen(next);
});

// Escape: đóng modal đang mở trên cùng, hoặc thoát toàn màn hình
// (Không đóng modal soạn thẻ/deck/thư mục bằng Esc để tránh mất nội dung đang gõ)
const MODALS_CLOSE_ON_ESC = new Set(['confirmModal', 'deckDetailModal', 'shortcutsModal', 'appShortcutsModal']);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    const openModals = [...document.querySelectorAll('.modal-overlay:not(.hidden)')];
    if (openModals.length) {
      const top = openModals[openModals.length - 1];
      if (!MODALS_CLOSE_ON_ESC.has(top.id)) return;
      e.preventDefault();
      if (top.id === 'confirmModal') document.getElementById('confirmCancel').click();
      else dismissModal(top.id);
      return;
    }
    const layout = document.getElementById('notesLayout');
    if (layout?.classList.contains('fullscreen-focus')) {
      setNoteFullscreen(false);
    }
  }
});

// ================================================================
// TEXT TO SPEECH (TTS) & PRINT & COPY
// ================================================================
function stopNoteTts() {
  noteTtsSession++; // vô hiệu hóa các đoạn còn chờ đọc
  noteTtsSpeaking = false;
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  setBtnFace(document.getElementById('noteTtsBtn'), { icon: 'sound', label: 'Đọc to' });
}

// Chrome tự ngắt giọng đọc sau ~15 giây nếu đọc 1 đoạn dài → chia nhỏ theo câu rồi đọc nối tiếp
function splitTextForSpeech(text, maxLen = 220) {
  const chunks = [];
  text.split(/(?<=[.!?…;:])\s+|\n+/).forEach(part => {
    part = part.trim();
    while (part.length > maxLen) {
      let cut = part.lastIndexOf(' ', maxLen);
      if (cut < maxLen / 3) cut = maxLen;
      chunks.push(part.slice(0, cut));
      part = part.slice(cut).trim();
    }
    if (part) chunks.push(part);
  });
  return chunks;
}

function toggleNoteTts(btn, plainText = null) {
  if (!('speechSynthesis' in window)) {
    showToast('Trình duyệt không hỗ trợ phát âm (SpeechSynthesis)', 'warning');
    return;
  }

  if (noteTtsSpeaking) {
    stopNoteTts();
    return;
  }

  let text = plainText;
  if (!text) {
    const sel = window.getSelection();
    if (sel && sel.toString().trim()) {
      text = sel.toString();
    } else {
      const contentEl = document.getElementById('noteContent');
      const mainTxt = (contentEl ? contentEl.innerText : '').trim();
      const note = activeNoteId ? db.notes.find(n => n.id === activeNoteId) : null;
      const inkTxt = getSortedInkText(note);
      text = [mainTxt, inkTxt].filter(Boolean).join('\n');
    }
  }
  text = (text || '').trim();

  if (!text) {
    showToast('Không có nội dung để đọc', 'info');
    return;
  }

  // Detect language: simple heuristic for Vietnamese accents
  const isVi = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(text);
  const chunks = splitTextForSpeech(text);
  if (window.speechSynthesis.speaking) window.speechSynthesis.cancel();

  const session = ++noteTtsSession;
  const finish = () => {
    if (session !== noteTtsSession) return;
    noteTtsSpeaking = false;
    setBtnFace(btn, { icon: 'sound', label: 'Đọc to' });
  };
  let i = 0;
  const speakNext = () => {
    if (session !== noteTtsSession) return;
    if (i >= chunks.length) { finish(); return; }
    const u = new SpeechSynthesisUtterance(chunks[i++]);
    u.lang = isVi ? 'vi-VN' : 'en-US';
    u.rate = 0.95;
    u.onend = speakNext;
    u.onerror = finish;
    window.speechSynthesis.speak(u);
  };

  noteTtsSpeaking = true;
  setBtnFace(btn, { icon: 'stop', label: 'Dừng đọc' });
  speakNext();
}

document.getElementById('noteTtsBtn')?.addEventListener('click', () => {
  toggleNoteTts(document.getElementById('noteTtsBtn'));
});

document.getElementById('notePrintBtn')?.addEventListener('click', async () => {
  clearNotePrintPages();
  if (buildNotePrintPages()) {
    // Chờ ảnh giải mã xong, nếu không trang in có thể bị trắng chỗ ảnh
    await Promise.race([
      Promise.all([...document.querySelectorAll('#notePrintRoot img')].map(im => im.decode().catch(() => {}))),
      new Promise(r => setTimeout(r, 4000)),
    ]);
  }
  window.print();
});

document.getElementById('noteCopyContentBtn')?.addEventListener('click', () => {
  const contentEl = document.getElementById('noteContent');
  if (!contentEl) return;
  const mainTxt = (contentEl.innerText || '').trim();
  const note = activeNoteId ? db.notes.find(n => n.id === activeNoteId) : null;
  const inkTxt = getSortedInkText(note);
  const text = [mainTxt, inkTxt].filter(Boolean).join('\n');
  navigator.clipboard.writeText(text).then(() => {
    showToast('Đã sao chép nội dung ghi chú!', 'success');
  }).catch(() => {
    showToast('Không thể sao chép văn bản', 'error');
  });
});

function clearNoteFormatting() {
  document.getElementById('noteContent').focus();
  document.execCommand('removeFormat', false, null);
  triggerNoteAutoSave();
}
document.getElementById('noteClearFormattingBtn')?.addEventListener('click', clearNoteFormatting);

// Checklist: chèn 1 mục, bôi đen sẵn chữ gợi ý để gõ đè luôn (withHint = false: mục trống, con trỏ đặt sẵn để gõ)
const CHECKLIST_HINT = 'Việc cần làm';
function insertChecklist(withHint = true) {
  const content = document.getElementById('noteContent');
  content.focus();
  document.execCommand('insertHTML', false, `<div class="note-checklist-item"><input type="checkbox">&nbsp;${withHint ? CHECKLIST_HINT : ''}</div>`);
  const sel = window.getSelection();
  const n = sel.anchorNode;
  const item = n && (n.nodeType === 1 ? n : n.parentElement)?.closest('.note-checklist-item');
  const text = item && [...item.childNodes].reverse().find(c => c.nodeType === 3);
  if (withHint && text && text.data.endsWith(CHECKLIST_HINT)) {
    const r = document.createRange();
    r.setStart(text, text.data.length - CHECKLIST_HINT.length);
    r.setEnd(text, text.data.length);
    sel.removeAllRanges();
    sel.addRange(r);
  }
  triggerNoteAutoSave();
}
document.getElementById('insertChecklistBtn')?.addEventListener('click', () => insertChecklist());

// Enter trong checklist: tạo mục mới có sẵn ô tích (phần chữ sau con trỏ chuyển xuống mục mới);
// Enter ở mục còn trống: thoát khỏi checklist, về dòng thường (như Google Docs / Notion)
function handleChecklistEnter(item) {
  const sel = window.getSelection();
  const placeCaret = (node, offset) => { const r = document.createRange(); r.setStart(node, offset); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); };
  if (!item.textContent.replace(/ /g, ' ').trim()) {
    const p = document.createElement('p');
    p.innerHTML = '<br>';
    item.replaceWith(p);
    placeCaret(p, 0);
  } else {
    const r = sel.getRangeAt(0);
    r.deleteContents();
    const tail = document.createRange();
    tail.setStart(r.endContainer, r.endOffset);
    tail.setEnd(item, item.childNodes.length);
    const rest = tail.extractContents();
    rest.querySelectorAll?.('input').forEach(i => i.remove());
    const next = document.createElement('div');
    next.className = 'note-checklist-item';
    const box = document.createElement('input');
    box.type = 'checkbox';
    const lead = document.createTextNode(' ');
    next.append(box, lead, rest);
    item.after(next);
    placeCaret(lead, 1);
  }
  triggerNoteAutoSave();
}

// Code block button
document.getElementById('insertCodeBlockBtn')?.addEventListener('click', () => {
  const html = '<pre><code>// Gõ ghi chú mã nguồn hoặc công thức ở đây...</code></pre><p><br></p>';
  document.getElementById('noteContent').focus();
  document.execCommand('insertHTML', false, html);
  triggerNoteAutoSave();
});

// ================================================================
// MẪU GHI CHÚ & BẢNG THEO DÕI THEO NGÀY
// ================================================================
let noteInsertRange = null; // vị trí con trỏ trước khi mở hộp thoại (hộp thoại lấy mất vùng chọn)
function rememberNoteCaret() {
  const content = document.getElementById('noteContent');
  const sel = window.getSelection();
  noteInsertRange = sel && sel.rangeCount && content.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
}

// Chèn một khối HTML (mẫu, bảng) tại con trỏ – bằng execCommand để Ctrl+Z hoàn tác được
function insertBlockHtml(html) {
  const content = document.getElementById('noteContent');
  content.focus();
  const sel = window.getSelection();
  const setCaret = r => { sel.removeAllRanges(); sel.addRange(r); };
  if (noteInsertRange && content.contains(noteInsertRange.startContainer)) setCaret(noteInsertRange);
  else if (!sel.rangeCount || !content.contains(sel.anchorNode)) {
    const r = document.createRange(); r.selectNodeContents(content); r.collapse(false); setCaret(r);
  }
  noteInsertRange = null;
  // Con trỏ đang ở trong bảng → chèn xuống dưới bảng, không lồng bảng vào trong ô
  const node = sel.anchorNode;
  const table = (node.nodeType === 1 ? node : node.parentElement)?.closest('table');
  if (table && content.contains(table)) {
    const p = document.createElement('p');
    p.innerHTML = '<br>';
    table.after(p);
    const r = document.createRange(); r.setStart(p, 0); r.collapse(true); setCaret(r);
  }
  document.execCommand('insertHTML', false, html);
  unwrapBlockHeadings(content);
  renderTrackers(content);
  setupNoteImages();
  triggerNoteAutoSave();
}

// ── Bảng theo dõi: mỗi hàng 1 ngày (data-date), cột tích (.tracker-cell) hoặc cột chữ, hàng cuối tự đếm ──
const WEEKDAY_VI = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const TRACKER_MAX_ROWS = 31; // bảng được chia trang nguyên khối → tối đa ~1 tháng/bảng để vừa 1 trang A4
function dayLabel(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${WEEKDAY_VI[new Date(y, m - 1, d).getDay()]} ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`;
}
function trackerRowHtml(iso, cols) {
  return `<tr data-date="${iso}"><td>${dayLabel(iso)}</td>`
    + cols.map(c => (c === 'tick' ? '<td class="tracker-cell"><input type="checkbox"></td>' : '<td><br></td>')).join('') + '</tr>';
}
// headers: tên các cột sau cột "Ngày"; cols: 'tick' (ô tích) | 'text' (ô chữ) tương ứng
function trackerTablesHtml(headers, cols, startIso, days) {
  const head = '<thead><tr><th>Ngày</th>' + headers.map((h, i) => `<th${cols[i] === 'text' ? ' class="tracker-note"' : ''}>${escHtml(h)}</th>`).join('') + '</tr></thead>';
  const total = '<tr class="tracker-total"><td>Đã xong</td>' + cols.map(c => (c === 'tick' ? '<td class="tracker-sum"></td>' : '<td></td>')).join('') + '</tr>';
  const chunk = days <= TRACKER_MAX_ROWS ? days : 30;
  let html = '';
  for (let k = 0; k < days; k += chunk) {
    const rows = [];
    for (let i = k; i < Math.min(days, k + chunk); i++) rows.push(trackerRowHtml(addDays(startIso, i), cols));
    html += `<table class="tracker-table">${head}<tbody>${rows.join('')}${total}</tbody></table>`;
  }
  return html;
}

function updateTrackerTotals(table) {
  const rows = [...table.querySelectorAll('tr[data-date]')];
  table.querySelectorAll('tr.tracker-total td.tracker-sum').forEach(td => {
    const boxes = rows.map(r => r.cells[td.cellIndex]?.querySelector('input[type="checkbox"]')).filter(Boolean);
    const done = boxes.filter(b => b.checked).length;
    const text = `${done}/${boxes.length}` + (boxes.length ? ` · ${Math.round(done * 100 / boxes.length)}%` : '');
    if (td.textContent !== text) td.textContent = text;
  });
}

// Mở ghi chú: tính lại số ngày đã xong + tô hàng hôm nay
function renderTrackers(root) {
  if (!root) return;
  const today = todayStr();
  root.querySelectorAll('.tracker-table').forEach(table => {
    updateTrackerTotals(table);
    table.querySelectorAll('tr[data-date]').forEach(tr => tr.classList.toggle('tracker-today', tr.dataset.date === today));
  });
}

// Bấm vào chỗ trống trong ô tích cũng tích được (không cần nhắm đúng ô vuông nhỏ)
document.getElementById('noteContent')?.addEventListener('click', e => {
  const cell = e.target.closest('.tracker-cell');
  if (!cell || e.target.matches('input')) return;
  const box = cell.querySelector('input[type="checkbox"]');
  if (!box) return;
  box.checked = !box.checked;
  box.dispatchEvent(new Event('change', { bubbles: true }));
});

let trackerExtendTable = null; // con trỏ đang ở trong bảng theo dõi → thêm ngày vào bảng đó thay vì tạo mới
function openTrackerModal() {
  rememberNoteCaret();
  const n = noteInsertRange?.startContainer;
  trackerExtendTable = (n && (n.nodeType === 1 ? n : n.parentElement)?.closest('.tracker-table')) || null;
  const extend = !!trackerExtendTable;
  ['trackerItemsGroup', 'trackerStartGroup', 'trackerNoteColLabel'].forEach(id => document.getElementById(id).classList.toggle('hidden', extend));
  document.getElementById('trackerExtendInfo').classList.toggle('hidden', !extend);
  document.getElementById('trackerModalTitle').textContent = extend ? '✅ Thêm ngày vào bảng theo dõi' : '✅ Bảng theo dõi theo ngày';
  document.getElementById('trackerSaveBtn').textContent = extend ? 'Thêm ngày' : 'Tạo bảng';
  document.getElementById('trackerStartInput').value = todayStr();
  document.getElementById('trackerItemsInput').value = '';
  openModal('trackerModal');
  setTimeout(() => document.getElementById(extend ? 'trackerDaysSelect' : 'trackerItemsInput').focus(), 50);
}

function extendTracker(table, days) {
  const dated = [...table.querySelectorAll('tr[data-date]')];
  const lastRow = dated[dated.length - 1];
  if (!lastRow) return;
  const cols = [...lastRow.cells].slice(1).map(td => (td.classList.contains('tracker-cell') ? 'tick' : 'text'));
  const startIso = addDays(lastRow.dataset.date, 1);
  if (dated.length + days <= TRACKER_MAX_ROWS) {
    lastRow.insertAdjacentHTML('afterend', Array.from({ length: days }, (_, i) => trackerRowHtml(addDays(startIso, i), cols)).join(''));
  } else { // bảng đã đủ ~1 tháng → nối thêm bảng mới ngay bên dưới (để mỗi bảng vừa 1 trang)
    const headers = [...table.querySelectorAll('thead th')].slice(1).map(th => th.textContent);
    table.insertAdjacentHTML('afterend', trackerTablesHtml(headers, cols, startIso, days));
  }
  const content = document.getElementById('noteContent');
  renderTrackers(content);
  triggerNoteAutoSave();
  showToast(`Đã thêm ${days} ngày (đến ${dayLabel(addDays(startIso, days - 1))})`, 'success');
}

function saveTrackerModal() {
  const days = parseInt(document.getElementById('trackerDaysSelect').value, 10) || 30;
  const extendTable = trackerExtendTable;
  closeModal('trackerModal');
  if (extendTable && extendTable.isConnected) { noteInsertRange = null; extendTracker(extendTable, days); return; }
  const items = document.getElementById('trackerItemsInput').value.split('\n').map(s => s.trim()).filter(Boolean);
  if (!items.length) items.push('Đã làm');
  const startIso = document.getElementById('trackerStartInput').value || todayStr();
  const withNote = document.getElementById('trackerNoteColCheckbox').checked;
  const headers = withNote ? [...items, 'Ghi chú'] : items;
  const cols = items.map(() => 'tick').concat(withNote ? ['text'] : []);
  insertBlockHtml(`<h3>✅ Theo dõi ${dayLabel(startIso)} – ${dayLabel(addDays(startIso, days - 1))}</h3>`
    + trackerTablesHtml(headers, cols, startIso, days) + '<p><br></p>');
  showToast('Đã tạo bảng – bấm vào ô để tích, hàng hôm nay được tô màu', 'success');
}

document.getElementById('trackerSaveBtn')?.addEventListener('click', saveTrackerModal);
document.getElementById('trackerCancelBtn')?.addEventListener('click', () => closeModal('trackerModal'));
document.getElementById('trackerModalClose')?.addEventListener('click', () => closeModal('trackerModal'));

// ── Các mẫu có sẵn ──
const TPL_ROW = (...cells) => '<tr>' + cells.map(c => `<td>${c || '<br>'}</td>`).join('') + '</tr>';
const TPL_HEAD = (...cells) => '<thead><tr>' + cells.map(c => `<th>${c}</th>`).join('') + '</tr></thead>';
const NOTE_TEMPLATES = {
  week() {
    const today = todayStr();
    const [y, m, d] = today.split('-').map(Number);
    const monday = addDays(today, -((new Date(y, m - 1, d).getDay() + 6) % 7));
    const goals = [1, 2, 3].map(i => `<div class="note-checklist-item"><input type="checkbox"> <span>Mục tiêu ${i}</span></div>`).join('');
    return `<h2>🗓️ Kế hoạch tuần ${dayLabel(monday).slice(3)} – ${dayLabel(addDays(monday, 6)).slice(3)}</h2>`
      + `<h3>🎯 Mục tiêu tuần</h3>${goals}`
      + trackerTablesHtml(['Việc cần làm', 'Xong'], ['text', 'tick'], monday, 7)
      + '<h3>💭 Nhìn lại cuối tuần</h3><p><strong>Làm tốt:</strong> …</p><p><strong>Cần cải thiện:</strong> …</p><p><br></p>';
  },
  paper: () => '<h2>📄 Tên bài báo / tài liệu</h2>'
    + '<p><strong>Tác giả · Năm · Nơi đăng:</strong> …</p><p><strong>Link / code:</strong> …</p>'
    + '<h3>1. Bài toán &amp; động lực</h3><p>Giải quyết vấn đề gì? Cách cũ còn thiếu gì?</p>'
    + '<h3>2. Ý tưởng chính</h3><ul><li>…</li></ul>'
    + '<h3>3. Phương pháp</h3><p>…</p>'
    + '<h3>4. Thí nghiệm &amp; kết quả</h3><table>' + TPL_HEAD('Dữ liệu', 'Chỉ số', 'Kết quả', 'So với') + '<tbody>' + TPL_ROW('', '', '', '') + '</tbody></table>'
    + '<h3>5. Hạn chế</h3><ul><li>…</li></ul>'
    + '<h3>6. Ghi chú cho mình / ý tưởng áp dụng</h3><ul><li>…</li></ul><p><br></p>',
  cornell: () => '<h2>📚 Chủ đề bài học</h2><table>'
    + '<thead><tr><th style="width:32%">❓ Câu hỏi / Từ khóa</th><th>📝 Ghi chép</th></tr></thead><tbody>'
    + TPL_ROW('…', '…').repeat(4) + '</tbody></table>'
    + '<h3>🧠 Tóm tắt (viết lại bằng lời của mình)</h3><p>…</p><p><br></p>',
  compare: () => '<h2>⚖️ So sánh: A và B</h2><table>' + TPL_HEAD('Tiêu chí', 'A', 'B') + '<tbody>'
    + ['Ý tưởng chính', 'Ưu điểm', 'Nhược điểm', 'Khi nào nên dùng'].map(c => TPL_ROW(c, '', '')).join('')
    + '</tbody></table><p><strong>Kết luận:</strong> …</p><p><br></p>',
};

document.querySelectorAll('[data-template]').forEach(btn => btn.addEventListener('click', () => {
  if (btn.dataset.template === 'tracker') { openTrackerModal(); return; }
  insertBlockHtml(NOTE_TEMPLATES[btn.dataset.template]());
  showToast('📋 Đã chèn mẫu – thay các chữ "…" bằng nội dung của bạn', 'success');
}));

function insertEmptyTable() {
  insertBlockHtml('<table>' + TPL_HEAD('Cột 1', 'Cột 2', 'Cột 3') + '<tbody>' + TPL_ROW('', '', '').repeat(2) + '</tbody></table><p><br></p>');
}
document.getElementById('insertTableBtn')?.addEventListener('click', insertEmptyTable);

// ================================================================
// PHÍM TẮT & GÕ NHANH TRONG GHI CHÚ (không cần mở thanh công cụ)
// Dùng e.code (vị trí phím) thay vì e.key: bàn phím tiếng Việt / Shift đổi ký tự của phím số
// ================================================================
const NOTE_SHORTCUTS = {
  'Ctrl+Alt+Digit0': () => execNoteCmd('p'),
  'Ctrl+Alt+Digit1': () => execNoteCmd('h1'),
  'Ctrl+Alt+Digit2': () => execNoteCmd('h2'),
  'Ctrl+Alt+Digit3': () => execNoteCmd('h3'),
  'Ctrl+Shift+Digit7': () => execNoteCmd('insertOrderedList'),
  'Ctrl+Shift+Digit8': () => execNoteCmd('insertUnorderedList'),
  'Ctrl+Shift+Digit9': () => insertChecklist(),
  'Ctrl+Shift+KeyX': () => execNoteCmd('strikeThrough'),
  'Alt+Shift+Digit5': () => execNoteCmd('strikeThrough'),
  'Ctrl+Shift+KeyH': () => applyHighlight(currentHighlightColor),
  'Ctrl+Backslash': clearNoteFormatting,
  'Ctrl+Shift+KeyE': () => openMathEditor(null),
  'Ctrl+Alt+KeyT': insertEmptyTable,
};
const shortcutOf = e => (e.ctrlKey || e.metaKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + e.code;

// Gõ nhanh ở đầu dòng như Markdown (gõ ký hiệu rồi Space / Enter)
const MD_SPACE_SHORTCUTS = [
  [/^#$/, () => execNoteCmd('h1')],
  [/^##$/, () => execNoteCmd('h2')],
  [/^###$/, () => execNoteCmd('h3')],
  [/^[-*+]$/, () => execNoteCmd('insertUnorderedList')],
  [/^1[.)]$/, () => execNoteCmd('insertOrderedList')],
  [/^\[ ?\]$/, () => insertChecklist(false)],
  [/^>$/, () => execNoteCmd('blockquote')],
];
const MD_ENTER_SHORTCUTS = [
  [/^(-{3,}|_{3,}|\*{3,})$/, () => document.execCommand('insertHTML', false, '<hr><p><br></p>')],
  [/^```[\w+-]*$/, () => document.execCommand('formatBlock', false, 'PRE')],
];

// Dòng chứa con trỏ: { before: đầu dòng → con trỏ, after: con trỏ → cuối dòng }.
// null = không áp dụng gõ nhanh ở đây (trong bảng, code, danh sách, tiêu đề, checklist, công thức – gõ ký hiệu ở đó là có chủ ý)
const isLineBreakNode = n => n.nodeType === 1 && (n.tagName === 'BR' || PAGE_BLOCK_TAGS.has(n.tagName));
function caretLine(content) {
  const sel = window.getSelection();
  if (!sel.rangeCount || !sel.isCollapsed || !content.contains(sel.anchorNode)) return null;
  const el = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
  if (el.closest('td, th, pre, code, li, h1, h2, h3, h4, h5, h6, blockquote, .note-checklist-item, .math-inline, .math-block')) return null;
  const block = el.closest('p, div');
  const before = document.createRange(), after = document.createRange();
  if (block && block !== content && content.contains(block)) {
    before.setStart(block, 0);
    after.setEnd(block, block.childNodes.length);
  } else { // chữ nằm thẳng trong trang giấy: dòng nằm giữa 2 khối / <br> gần nhất
    let prev, next;
    if (sel.anchorNode === content) { // con trỏ đứng giữa 2 phần tử con (vd. ngay sau công thức vừa dán)
      prev = content.childNodes[sel.anchorOffset - 1] || null;
      next = content.childNodes[sel.anchorOffset] || null;
    } else {
      let top = sel.anchorNode;
      while (top.parentNode !== content) top = top.parentNode;
      prev = top.previousSibling;
      next = top.nextSibling;
    }
    while (prev && !isLineBreakNode(prev)) prev = prev.previousSibling;
    while (next && !isLineBreakNode(next)) next = next.nextSibling;
    if (prev) before.setStartAfter(prev); else before.setStart(content, 0);
    if (next) after.setEndBefore(next); else after.setEnd(content, content.childNodes.length);
  }
  before.setEnd(sel.anchorNode, sel.anchorOffset);
  after.setStart(sel.anchorNode, sel.anchorOffset);
  return { before, after };
}

// Vừa tự đổi định dạng → Ctrl+Z ngay sau đó trả lại đúng chữ đã gõ ("- " chứ không phải danh sách), như Google Docs.
// (Nếu chỉ hoàn tác từng bước thì phải bấm 2-3 lần, và gõ Space lại thì bị đổi tiếp → không cách nào gõ "- " thường)
let lastAutoFormat = null; // { steps: số bước hoàn tác, key: ' ' | 'Enter' }

function runLineShortcut(e, rules) {
  const content = document.getElementById('noteContent');
  const line = caretLine(content);
  if (!line) return false;
  const rule = rules.find(([re]) => re.test(line.before.toString()));
  if (!rule) return false;
  if (e.key === 'Enter' && line.after.toString().trim()) return false; // Enter: ký hiệu phải chiếm trọn dòng
  e.preventDefault();
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(line.before);
  // Mỗi lệnh soạn thảo = 1 sự kiện input = 1 bước trong lịch sử hoàn tác → đếm để Ctrl+Z trả lại đúng
  let steps = 0;
  const count = () => steps++;
  content.addEventListener('input', count);
  try {
    document.execCommand('delete'); // xoá ký hiệu
    rule[1]();
  } finally {
    content.removeEventListener('input', count);
  }
  lastAutoFormat = { steps, key: e.key };
  triggerNoteAutoSave();
  return true;
}

function undoAutoFormat() {
  const { steps, key } = lastAutoFormat;
  lastAutoFormat = null;
  for (let i = 0; i < steps; i++) document.execCommand('undo');
  window.getSelection().collapseToEnd(); // ký hiệu được khôi phục ở trạng thái đang bôi đen
  if (key === 'Enter') document.execCommand('insertParagraph');
  else document.execCommand('insertText', false, ' ');
  triggerNoteAutoSave();
}
document.getElementById('noteContent')?.addEventListener('mousedown', () => { lastAutoFormat = null; });

document.getElementById('noteContent')?.addEventListener('keydown', e => {
  if (e.isComposing || e.keyCode === 229) return; // đang gõ bộ gõ (IME)
  if (lastAutoFormat && !['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) {
    if (shortcutOf(e) === 'Ctrl+KeyZ') { e.preventDefault(); undoAutoFormat(); return; }
    lastAutoFormat = null;
  }
  const action = NOTE_SHORTCUTS[shortcutOf(e)];
  if (action) { e.preventDefault(); action(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === ' ' && !e.shiftKey) { runLineShortcut(e, MD_SPACE_SHORTCUTS); return; }
  if (e.key === 'Enter' && !e.shiftKey) {
    if (runLineShortcut(e, MD_ENTER_SHORTCUTS)) return;
    const n = window.getSelection()?.anchorNode;
    const item = n && (n.nodeType === 1 ? n : n.parentElement)?.closest('.note-checklist-item');
    if (item && document.getElementById('noteContent').contains(item)) { e.preventDefault(); handleChecklistEnter(item); }
  }
});

// Phím tắt chung của trang Ghi chú (kể cả khi con trỏ không ở trong trang giấy)
document.addEventListener('keydown', e => {
  if (currentView !== 'notes' || !activeNoteId || document.querySelector('.modal-overlay:not(.hidden)')) return;
  const key = shortcutOf(e);
  if (key === 'Ctrl+Slash' || key === 'Ctrl+NumpadDivide') { e.preventDefault(); openModal('shortcutsModal'); }
  else if (key === 'Ctrl+KeyG') { e.preventDefault(); openPageJump(); }
  else if (key === 'Ctrl+Shift+KeyF') { e.preventDefault(); document.getElementById('toggleNoteToolbarsBtn')?.click(); }
});
document.getElementById('noteShortcutsBtn')?.addEventListener('click', () => openModal('shortcutsModal'));
document.getElementById('shortcutsModalClose')?.addEventListener('click', () => closeModal('shortcutsModal'));

// --- General Toolbar commands ---
function execNoteCmd(cmd, val = null) {
  const contentEl = document.getElementById('noteContent');
  contentEl.focus();

  if (cmd === 'p') {
    document.execCommand('formatBlock', false, 'P');
  } else if (cmd === 'h1' || cmd === 'h2' || cmd === 'h3') {
    document.execCommand('formatBlock', false, cmd.toUpperCase());
  } else if (cmd === 'blockquote') {
    document.execCommand('formatBlock', false, 'BLOCKQUOTE');
  } else if (cmd === 'insertUnorderedList' || cmd === 'insertOrderedList') {
    // Chrome tạo danh sách trong <p> thành <p><ul>…</ul></p> (HTML sai: lưu rồi mở lại bị thừa dòng trống)
    // → đổi đoạn thành <div> trước (vẫn là lệnh của trình soạn thảo nên Ctrl+Z hoàn tác được)
    const n = window.getSelection()?.anchorNode;
    if ((n?.nodeType === 1 ? n : n?.parentElement)?.closest('#noteContent p')) document.execCommand('formatBlock', false, 'DIV');
    document.execCommand(cmd, false, null);
  } else if (cmd === 'insertImage') {
    // Hộp chọn file làm mất vị trí con trỏ → nhớ lại để chèn ảnh đúng chỗ đang đặt con trỏ
    const sel = window.getSelection();
    const savedRange = (sel && sel.rangeCount && contentEl.contains(sel.anchorNode)) ? sel.getRangeAt(0).cloneRange() : null;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      if (file.size > 25 * 1024 * 1024) { showToast('Ảnh quá lớn (tối đa 25MB)', 'warning'); return; }
      const reader = new FileReader();
      reader.onload = async ev => {
        const compressed = await compressImageDataUrl(ev.target.result, 1200, 0.82);
        const imgHtml = `<img src="${compressed}" style="width:48%; display:inline-block; vertical-align:middle; margin:0.35rem 0.5%;" draggable="true" />`;
        contentEl.focus();
        if (savedRange) {
          const s = window.getSelection();
          s.removeAllRanges();
          s.addRange(savedRange);
        }
        document.execCommand('insertHTML', false, imgHtml);
        setupNoteImages();
        triggerNoteAutoSave();
      };
      reader.readAsDataURL(file);
    };
    input.click();
  } else {
    document.execCommand(cmd, false, val);
  }

  triggerNoteAutoSave();
}

// Toolbar buttons (cả các mục trong menu thả xuống có data-cmd)
document.getElementById('noteToolbar')?.addEventListener('click', e => {
  const btn = e.target.closest('.toolbar-btn, .toolbar-menu-item');
  if (!btn || btn.id === 'highlightTriggerBtn' || btn.id === 'textColorTriggerBtn' || btn.id === 'insertChecklistBtn' || btn.id === 'insertCodeBlockBtn') return;
  e.preventDefault();
  if (btn.dataset.cmd) {
    execNoteCmd(btn.dataset.cmd, btn.dataset.val || null);
  }
});

// --- Basic Note Event Listeners ---
document.getElementById('emptyCreateNoteBtn')?.addEventListener('click', createNote);

document.getElementById('deleteNoteBtn')?.addEventListener('click', async () => {
  if (!activeNoteId) return;
  const ok = await showConfirm('Xóa ghi chú', 'Bạn có chắc muốn xóa ghi chú này?');
  if (ok) deleteNote(activeNoteId);
});

document.getElementById('reviewThisNoteBtn')?.addEventListener('click', () => {
  if (!activeNoteId) return;
  saveActiveNote();
  openNoteReview(activeNoteId);
});

const handleResetActiveNote = async () => {
  if (!activeNoteId) return;
  const note = db.notes.find(n => n.id === activeNoteId);
  if (!note) return;
  const ok = await showConfirm(
    'Đặt lại tiến độ ôn tập',
    `Đặt lại bộ đếm ngày học của bài "${note.title || 'Ghi chú'}" về Ngày 1 (bài mới chưa ôn)?`
  );
  if (ok) {
    resetNoteProgress(activeNoteId);
  }
};
document.getElementById('resetNoteSrBtn')?.addEventListener('click', handleResetActiveNote);
document.getElementById('resetNoteSrMetaBtn')?.addEventListener('click', handleResetActiveNote);

// Auto-save on content change
document.getElementById('noteContent')?.addEventListener('input', triggerNoteAutoSave);
document.getElementById('noteTitleInput')?.addEventListener('input', triggerNoteAutoSave);
document.getElementById('noteFolderSelect')?.addEventListener('change', () => {
  saveActiveNote();
  const moved = db.notes.find(n => n.id === activeNoteId);
  if (moved) window.notesOrgApi?.onNoteOpened?.(moved);
  window.notesOrgApi?.renderSidebar?.();
  renderNotesList();
});

// Ctrl+S: lưu ngay thay vì mở hộp thoại "Lưu trang web" của trình duyệt
document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return;
  e.preventDefault();
  // Đang soạn thẻ / dán danh sách thẻ → Ctrl+S = bấm nút Lưu của cửa sổ đó
  if (!document.getElementById('cardModal').classList.contains('hidden')) { saveCard(false); return; }
  if (!document.getElementById('bulkAddModal').classList.contains('hidden')) { saveBulkCards(); return; }
  if (document.querySelector('.modal-overlay:not(.hidden)')) return;
  // Trang Chi tiêu đang gõ dở một khoản → Ctrl+S = bấm "Ghi lại"
  if (currentView === 'money' && document.getElementById('mnAmount')?.value.trim()) { document.getElementById('mnForm').requestSubmit(); return; }
  if (currentView === 'notes' && activeNoteId) {
    window.notesInkApi?.flushInkSave?.();
    clearTimeout(noteAutoSaveTimer);
    saveActiveNote();
    const statusEl = document.getElementById('noteSaveStatus');
    if (statusEl) { statusEl.textContent = 'Đã lưu'; statusEl.classList.remove('saving'); }
  }
  showToast('Đã lưu (app cũng tự động lưu mọi thay đổi)', 'success');
});

// Search & filter
document.getElementById('notesSearchInput')?.addEventListener('input', renderNotesList);
document.getElementById('notesFolderFilter')?.addEventListener('change', renderNotesList);

// ================================================================
// DÁN GIỮ NGUYÊN BẢNG: từ web (ChatGPT, Claude...), Word, Excel/Google Sheets,
// văn bản Markdown (nút "Copy" của ChatGPT/Claude) hoặc dữ liệu cột cách nhau bằng Tab
// ================================================================
// ================================================================
// CÔNG THỨC TOÁN (LaTeX → vẽ bằng KaTeX, cùng thư viện ChatGPT / Claude dùng)
// Ghi chú lưu công thức gọn: <span class="math-inline" data-tex="…">…</span> hoặc <div class="math-block" …>,
// chữ bên trong là mã LaTeX (KaTeX không tải được vẫn đọc được). Hiển thị thì vẽ lại, lưu thì chỉ giữ mã LaTeX.
// contenteditable="false" chỉ gắn lúc vẽ: đưa sẵn vào HTML thì execCommand('insertHTML') của Chrome làm rơi mất
// công thức trong dòng và cả phần chữ phía sau.
// ================================================================
function mathHtml(tex, display) {
  const tag = display ? 'div' : 'span';
  return `<${tag} class="${display ? 'math-block' : 'math-inline'}" data-tex="${escHtml(tex)}">${escHtml(tex)}</${tag}>`;
}

function makeMathElement(tex, display) {
  const el = document.createElement(display ? 'div' : 'span');
  el.className = display ? 'math-block' : 'math-inline';
  el.setAttribute('data-tex', tex);
  el.textContent = tex;
  return el;
}

// Công thức đã vẽ (theo mã LaTeX) → mở lại ghi chú không phải vẽ lại từ đầu (ghi chú ~160 công thức: ~470 ms → vài chục ms)
const mathRenderCache = new Map();

// Lúc trình duyệt rảnh (sau khi mở app): vẽ sẵn công thức của mọi ghi chú vào bộ đệm, từng ít một
// → mở ghi chú nhiều công thức lần đầu cũng nhanh, không làm khựng thao tác đang dùng
function prewarmMathCache() {
  if (!window.katex || !window.requestIdleCallback) return;
  const tpl = document.createElement('template');
  const queue = [];
  db.notes.forEach(n => {
    if (!n.content || !n.content.includes('data-tex')) return;
    tpl.innerHTML = n.content;
    tpl.content.querySelectorAll('.math-inline[data-tex], .math-block[data-tex]').forEach(el => {
      const key = (el.classList.contains('math-block') ? '1|' : '0|') + el.getAttribute('data-tex');
      if (!mathRenderCache.has(key)) queue.push(key);
    });
  });
  const step = deadline => {
    while (queue.length && deadline.timeRemaining() > 3) {
      const key = queue.shift();
      if (mathRenderCache.has(key)) continue;
      try { mathRenderCache.set(key, katex.renderToString(key.slice(2), { displayMode: key[0] === '1', throwOnError: false, strict: 'ignore' })); } catch {}
    }
    if (queue.length) requestIdleCallback(step, { timeout: 5000 });
  };
  if (queue.length) requestIdleCallback(step, { timeout: 5000 });
}
function renderMath(root) {
  if (!root) return;
  convertTextMath(root);
  root.querySelectorAll('.math-inline[data-tex], .math-block[data-tex]').forEach(el => {
    if (el.querySelector('.katex, .math-error')) return; // đã vẽ
    const tex = el.getAttribute('data-tex') || '';
    el.setAttribute('contenteditable', 'false');
    if (!window.katex) { el.textContent = tex; return; }
    const display = el.classList.contains('math-block');
    const key = (display ? '1|' : '0|') + tex;
    let html = mathRenderCache.get(key);
    if (html === undefined) {
      try {
        // throwOnError: false → LaTeX sai chỉ hiện chữ đỏ, không làm hỏng ghi chú
        html = katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: 'ignore' });
      } catch {
        html = `<span class="math-error">${escHtml(tex)}</span>`;
      }
      if (mathRenderCache.size > 3000) mathRenderCache.clear();
      mathRenderCache.set(key, html);
    }
    el.innerHTML = html;
  });
}

// Công thức còn nằm dạng chữ $…$, $$…$$, \(…\), \[…\] (dán từ trang không vẽ công thức, ghi chú cũ) → công thức.
// Chỉ làm khi ghi chú thật sự có công thức (hasLatexMath), và không đụng vào code.
const MATH_TEXT_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\((.+?)\\\)|(?<![\\$\w])\$(?!\s)([^$\n]*?[^\s$\\])\$(?![\d$])/g;
function convertTextMath(root) {
  if (!hasLatexMath(root.textContent)) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const found = [];
  while (walker.nextNode()) {
    const t = walker.currentNode;
    if (/[$\\]/.test(t.data) && !t.parentElement?.closest('pre, code, math, .katex, .math-inline, .math-block')) found.push(t);
  }
  const sel = window.getSelection();
  found.forEach(t => {
    const s = t.data;
    const parts = [];
    let last = 0;
    for (const m of s.matchAll(MATH_TEXT_RE)) {
      const tex = (m[1] ?? m[2] ?? m[3] ?? m[4]).trim();
      if (!tex) continue;
      const before = s.slice(0, m.index), after = s.slice(m.index + m[0].length);
      // $$…$$ / \[…\] đứng riêng một dòng (không nằm trong đoạn văn) → công thức riêng dòng, căn giữa
      const display = (m[1] != null || m[2] != null) && !t.parentElement.closest('p, h1, h2, h3, h4, h5, h6')
        && (!before.trim() || /\n\s*$/.test(before)) && (!after.trim() || /^\s*\n/.test(after));
      parts.push(s.slice(last, m.index), makeMathElement(tex, display));
      last = m.index + m[0].length;
    }
    if (!parts.length) return;
    parts.push(s.slice(last));
    const nodes = parts.filter(p => p !== '').map(p => (typeof p === 'string' ? document.createTextNode(p) : p));
    const hadCaret = sel && sel.rangeCount && sel.anchorNode === t;
    t.replaceWith(...nodes);
    if (hadCaret) { // vừa dán xong: giữ con trỏ ở cuối phần vừa dán
      const r = document.createRange();
      r.setStartAfter(nodes[nodes.length - 1]);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    }
  });
}

// Chèn xong con trỏ nằm trong chữ LaTeX của công thức; vẽ xong công thức thành vùng không sửa được
// → con trỏ bị kẹt, gõ / dán tiếp không được. Đưa con trỏ ra ngay sau công thức.
function moveCaretOutOfMath() {
  const sel = window.getSelection();
  const n = sel && sel.rangeCount ? sel.anchorNode : null;
  const m = (n?.nodeType === 1 ? n : n?.parentElement)?.closest('.math-inline, .math-block');
  if (!m) return;
  const r = document.createRange();
  r.setStartAfter(m);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
}

// Dán từ trang có công thức: lấy lại mã LaTeX gốc thay vì phần chữ đã vẽ (dán thẳng sẽ ra chữ lộn xộn)
function convertPastedMath(root) {
  // Công thức copy từ chính MemoFlash: chỉ giữ mã LaTeX
  root.querySelectorAll('.math-inline[data-tex], .math-block[data-tex]').forEach(el =>
    el.replaceWith(makeMathElement(el.getAttribute('data-tex'), el.classList.contains('math-block'))));
  // Gemini: mã LaTeX nằm sẵn ở thuộc tính data-math
  root.querySelectorAll('[data-math]').forEach(el =>
    el.replaceWith(makeMathElement(el.getAttribute('data-math'), el.classList.contains('math-block') || el.tagName === 'DIV')));
  // MathJax 2: mã LaTeX nằm trong <script type="math/tex">, phần vẽ đứng ngay trước → bỏ phần vẽ
  root.querySelectorAll('script[type^="math/tex"]').forEach(s => {
    while (s.previousElementSibling && /MathJax/.test(s.previousElementSibling.className)) s.previousElementSibling.remove();
    s.replaceWith(makeMathElement(s.textContent.trim(), /mode=display/.test(s.type)));
  });
  // Wikipedia: ảnh dự phòng của công thức (bị ẩn trên web) → bỏ, tránh hiện 2 lần
  root.querySelectorAll('img.mwe-math-fallback-image-inline, img.mwe-math-fallback-image-display').forEach(el => el.remove());
  // MathJax 3: bỏ phần vẽ sẵn, giữ bản MathML đi kèm
  root.querySelectorAll('mjx-container').forEach(c => { const m = c.querySelector('math'); if (m) c.replaceWith(m); });
  // KaTeX (ChatGPT, Claude...) và MathML có kèm mã LaTeX (Wikipedia...) → công thức LaTeX
  root.querySelectorAll('.katex-display, .katex, math').forEach(el => {
    if (!root.contains(el)) return; // đã được thay cùng khối bao ngoài
    const ann = el.querySelector('annotation[encoding="application/x-tex"]');
    if (!ann) return; // MathML không kèm LaTeX: giữ nguyên, trình duyệt tự vẽ
    const display = el.classList.contains('katex-display') || el.getAttribute('display') === 'block';
    el.replaceWith(makeMathElement(ann.textContent.trim(), display));
  });
}

// Công thức trong văn bản thường / Markdown (nút "Copy" của ChatGPT, Claude):
// \( … \) và $…$ trong dòng (quy tắc của Pandoc để "$5 và $10" không bị nhầm), $$…$$ và \[ … \] riêng dòng
const MATH_INLINE_RE = /\$\$(.+?)\$\$|\\\((.+?)\\\)|(?<![\\$\w])\$(?!\s)([^$\n]*?[^\s$\\])\$(?![\d$])/g;

// Có công thức thì mới tự xử lý việc dán. Riêng $…$ phải trông giống toán ($x$, $x^2$, $\alpha$...)
// để dán code kiểu "$a=$b" không bị nhầm.
function hasLatexMath(text) {
  if (/\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\(.+?\\\)/.test(text)) return true;
  return [...text.matchAll(MATH_INLINE_RE)].some(m => m[3] && (/[\\^_{]/.test(m[3]) || /^[A-Za-z]$/.test(m[3])));
}

// ── Bộ sửa / chèn công thức (nhấp đúp vào công thức, hoặc nút ∑) ──
let mathEditTarget = null;  // công thức đang sửa (null = chèn mới)
let mathInsertRange = null; // vị trí con trỏ để chèn công thức mới

function updateMathPreview() {
  const tex = document.getElementById('mathInput').value.trim();
  const preview = document.getElementById('mathPreview');
  if (!tex) { preview.textContent = 'Công thức sẽ hiện ở đây'; return; }
  if (!window.katex) { preview.textContent = tex; return; }
  katex.render(tex, preview, { displayMode: document.getElementById('mathDisplayCheckbox').checked, throwOnError: false, strict: 'ignore' });
}

function openMathEditor(target) {
  const content = document.getElementById('noteContent');
  mathEditTarget = target;
  mathInsertRange = null;
  if (!target) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && content.contains(sel.anchorNode)) mathInsertRange = sel.getRangeAt(0).cloneRange();
  }
  document.getElementById('mathInput').value = target ? target.getAttribute('data-tex') : '';
  document.getElementById('mathDisplayCheckbox').checked = target ? target.classList.contains('math-block') : false;
  document.getElementById('mathDeleteBtn').style.display = target ? '' : 'none';
  updateMathPreview();
  openModal('mathModal');
  setTimeout(() => document.getElementById('mathInput').focus(), 50);
}

function saveMathEditor() {
  const tex = document.getElementById('mathInput').value.trim();
  const display = document.getElementById('mathDisplayCheckbox').checked;
  const content = document.getElementById('noteContent');
  closeModal('mathModal');
  if (!tex) return;
  if (mathEditTarget && mathEditTarget.isConnected) {
    mathEditTarget.replaceWith(makeMathElement(tex, display));
  } else {
    content.focus();
    const sel = window.getSelection();
    sel.removeAllRanges();
    if (mathInsertRange && content.contains(mathInsertRange.startContainer)) sel.addRange(mathInsertRange);
    else { const r = document.createRange(); r.selectNodeContents(content); r.collapse(false); sel.addRange(r); }
    // Chèn bằng execCommand để Ctrl+Z hoàn tác được; thêm khoảng trắng để con trỏ gõ tiếp được sau công thức
    document.execCommand('insertHTML', false, mathHtml(tex, display) + (display ? '' : '&nbsp;'));
    moveCaretOutOfMath();
  }
  renderMath(content);
  triggerNoteAutoSave();
}

document.getElementById('insertMathBtn')?.addEventListener('click', () => openMathEditor(null));
document.getElementById('mathInput')?.addEventListener('input', updateMathPreview);
document.getElementById('mathDisplayCheckbox')?.addEventListener('change', updateMathPreview);
document.getElementById('mathSaveBtn')?.addEventListener('click', saveMathEditor);
document.getElementById('mathCancelBtn')?.addEventListener('click', () => closeModal('mathModal'));
document.getElementById('mathModalClose')?.addEventListener('click', () => closeModal('mathModal'));
document.getElementById('mathDeleteBtn')?.addEventListener('click', () => {
  if (mathEditTarget && mathEditTarget.isConnected) { mathEditTarget.remove(); triggerNoteAutoSave(); }
  closeModal('mathModal');
});
document.getElementById('noteContent')?.addEventListener('dblclick', e => {
  const m = e.target.closest('.math-inline, .math-block');
  if (!m || !document.getElementById('noteContent').contains(m)) return;
  e.preventDefault();
  openMathEditor(m);
});

// ── Màu của trang nguồn khi dán (giao diện tối của Claude / ChatGPT...) ──
// Nền tối + chữ tối/sáng dán lên giấy trắng thành các dải đen không đọc được. Công cụ của app không bao giờ
// tạo nền tối hay chữ gần trắng → bỏ 2 loại này là an toàn; bôi màu dạ quang & màu chữ thường vẫn giữ.
const colorProbe = document.createElement('canvas').getContext('2d');
function cssColorLuminance(value) {
  if (!value || /^(transparent|inherit|initial|currentcolor)$/i.test(value)) return null;
  let m = value.match(/rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?/i);
  if (!m) {
    colorProbe.fillStyle = '#010203';
    colorProbe.fillStyle = value;
    const hex = colorProbe.fillStyle;
    if (hex === '#010203' && !/^#010203$/i.test(value)) return null;
    m = hex.startsWith('#') ? [0, parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)] : hex.match(/rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?/i);
    if (!m) return null;
  }
  let a = m[4] === undefined ? 1 : (String(m[4]).endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
  if (!(a > 0)) return null;
  const mix = c => a * Number(c) + (1 - a) * 255; // pha lên nền giấy trắng
  return (0.299 * mix(m[1]) + 0.587 * mix(m[2]) + 0.114 * mix(m[3])) / 255;
}

function stripUnreadableColors(root) {
  let changed = false;
  root.querySelectorAll('[style]').forEach(el => {
    if (el.closest('.katex, .math-inline, .math-block')) return;
    const s = el.style;
    const bg = cssColorLuminance(s.backgroundColor);
    if (bg !== null && bg < 0.5) { s.removeProperty('background'); s.removeProperty('background-color'); s.removeProperty('color'); changed = true; }
    const fg = cssColorLuminance(s.color);
    if (fg !== null && fg > 0.8) { s.removeProperty('color'); changed = true; }
    if (!el.getAttribute('style')) el.removeAttribute('style');
  });
  return changed;
}

// Dán HTML thường (không có bảng / công thức): giữ nguyên định dạng nhưng bỏ màu không đọc được và phông chữ của trang nguồn.
// Tự chèn bằng 1 lệnh → Ctrl+Z gỡ đúng 1 lần dán (trước đây để trình duyệt tự dán rồi app sửa lại → hoàn tác bị rối).
function lightCleanPastedHtml(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const root = tpl.content;
  root.querySelectorAll('meta,style,script,link,title,button,svg,textarea,select,iframe,object,embed,noscript').forEach(el => el.remove());
  root.querySelectorAll('input:not([type="checkbox"])').forEach(el => el.remove());
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  const drop = [];
  while (walker.nextNode()) drop.push(walker.currentNode);
  drop.forEach(c => c.remove());
  stripUnreadableColors(root);
  stripForeignFonts(root);
  root.querySelectorAll('[style]').forEach(el => {
    el.style.removeProperty('white-space');
    if (!el.getAttribute('style')) el.removeAttribute('style');
  });
  return tpl.innerHTML.trim();
}

// Cỡ chữ / phông của trang nguồn → bỏ, để chữ theo cỡ chữ & phông của ghi chú đang mở.
// (Công cụ của app không bao giờ đặt cỡ chữ riêng cho từng đoạn – cỡ chữ là thiết lập chung của cả ghi chú)
function stripForeignFonts(root) {
  let changed = false;
  root.querySelectorAll('[style]').forEach(el => {
    if (el.closest('.katex, .math-inline, .math-block')) return;
    ['font', 'font-size', 'font-family', 'line-height', 'letter-spacing'].forEach(p => {
      if (el.style.getPropertyValue(p)) { el.style.removeProperty(p); changed = true; }
    });
    if (!el.getAttribute('style')) el.removeAttribute('style');
  });
  root.querySelectorAll('font[size], font[face]').forEach(f => { f.removeAttribute('size'); f.removeAttribute('face'); changed = true; });
  return changed;
}

const PASTE_KEEP_TAGS = new Set(['TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TH', 'TD', 'CAPTION', 'P', 'DIV', 'BR',
  'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'CODE', 'PRE', 'A', 'UL', 'OL', 'LI',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'SUP', 'SUB', 'HR', 'IMG']);

// Giữ cấu trúc (bảng, danh sách, tiêu đề, đậm/nghiêng...) nhưng bỏ màu, nền, phông chữ của trang nguồn:
// chữ màu sáng của giao diện tối dán lên giấy trắng sẽ gần như không đọc được.
function cleanPastedHtml(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const root = tpl.content;
  convertPastedMath(root); // trước khi xoá <svg>/<style>: cần đọc cấu trúc KaTeX / MathJax
  root.querySelectorAll('meta,style,script,link,title,colgroup,col,button,svg,input,textarea,select,iframe,object,embed,noscript').forEach(el => el.remove());
  const comments = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  const drop = [];
  while (comments.nextNode()) drop.push(comments.currentNode);
  drop.forEach(c => c.remove());

  // Duyệt từ trong ra ngoài (thẻ con trước thẻ cha)
  [...root.querySelectorAll('*')].reverse().forEach(el => {
    // Công thức: giữ nguyên (đã chuẩn hoá ở trên); MathML thuần để trình duyệt tự vẽ
    if (el.matches('.math-inline[data-tex], .math-block[data-tex]') || el.closest('math')) return;
    const weight = el.style?.fontWeight;
    const isBoldStyle = weight === 'bold' || parseInt(weight, 10) >= 600;
    const isNormalWeight = weight === 'normal' || weight === '400';
    // Google Docs bọc cả đoạn trong <b style="font-weight:normal"> → không được làm đậm toàn bộ
    if ((el.tagName === 'B' || el.tagName === 'STRONG') && isNormalWeight) { el.replaceWith(...el.childNodes); return; }
    if (!PASTE_KEEP_TAGS.has(el.tagName)) {
      // Chữ đậm/nghiêng khai báo bằng style (Google Docs, Word) → đổi thành thẻ tương ứng
      let children = [...el.childNodes];
      if (isBoldStyle) { const b = document.createElement('strong'); b.append(...children); children = [b]; }
      if (el.style?.fontStyle === 'italic') { const i = document.createElement('em'); i.append(...children); children = [i]; }
      el.replaceWith(...children);
      return;
    }
    [...el.attributes].forEach(a => {
      const n = a.name.toLowerCase();
      const keep = ((el.tagName === 'TD' || el.tagName === 'TH') && (n === 'colspan' || n === 'rowspan'))
        || (el.tagName === 'A' && n === 'href' && /^(https?:|mailto:)/i.test(a.value))
        || (el.tagName === 'IMG' && ((n === 'src' && /^(https?:|data:image\/)/i.test(a.value)) || n === 'alt'));
      if (!keep) el.removeAttribute(a.name);
    });
  });
  return tpl.innerHTML.trim();
}

// ── Markdown → HTML (bảng, tiêu đề, danh sách, đậm/nghiêng, code...) ──
const MD_TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function isMdTableStart(lines, i) {
  return lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') && MD_TABLE_SEPARATOR.test(lines[i + 1]);
}

function hasMarkdownTable(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  return lines.some((_, i) => isMdTableStart(lines, i));
}

function splitMdRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
}

function markdownInline(s) {
  // Code và công thức được cất riêng trước, để dấu * _ bên trong không bị hiểu thành đậm/nghiêng
  const held = [];
  const hold = h => `\u0000${held.push(h) - 1}\u0000`;
  s = s.replace(/`([^`]+)`/g, (_, c) => hold(`<code>${escHtml(c)}</code>`))
    .replace(MATH_INLINE_RE, (_, a, b, c) => hold(mathHtml((a ?? b ?? c).trim(), false)));
  return escHtml(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\u0000(\d+)\u0000/g, (_, i) => held[i]);
}

function markdownToHtml(md) {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const LIST_ITEM = /^([-*+•]|\d+[.)])\s+(.*)$/;
  const out = [];
  let para = [];
  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(markdownInline).join('<br>')}</p>`);
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t) { flushPara(); continue; }
    if (t.startsWith('```')) { // khối code
      flushPara();
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith('```'); i++) code.push(lines[i]);
      out.push(`<pre><code>${escHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    const mathClose = t.startsWith('$$') ? '$$' : t.startsWith('\\[') ? '\\]' : '';
    if (mathClose) { // công thức riêng dòng: $$ … $$ hoặc \[ … \] (có thể nhiều dòng)
      const rest = [t.slice(2), ...lines.slice(i + 1)].join('\n');
      const end = rest.indexOf(mathClose);
      if (end > 0 && !rest.slice(end + 2).split('\n')[0].trim()) {
        flushPara();
        out.push(mathHtml(rest.slice(0, end).trim(), true));
        i += (rest.slice(0, end).match(/\n/g) || []).length;
        continue;
      }
    }
    if (isMdTableStart(lines, i)) { // bảng
      flushPara();
      const head = splitMdRow(t);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].trim().includes('|'); i++) rows.push(splitMdRow(lines[i]));
      i--;
      out.push('<table><thead><tr>' + head.map(c => `<th>${markdownInline(c)}</th>`).join('') + '</tr></thead><tbody>'
        + rows.map(r => '<tr>' + head.map((_, k) => `<td>${markdownInline(r[k] || '')}</td>`).join('') + '</tr>').join('')
        + '</tbody></table>');
      continue;
    }
    let m = t.match(/^(#{1,6})\s+(.*)$/);
    if (m) { flushPara(); const lv = Math.min(m[1].length, 3); out.push(`<h${lv}>${markdownInline(m[2])}</h${lv}>`); continue; }
    if (/^([-*_])\1{2,}$/.test(t.replace(/\s/g, ''))) { flushPara(); out.push('<hr>'); continue; }
    m = t.match(LIST_ITEM);
    if (m) { // danh sách (gộp các dòng liên tiếp cùng loại)
      flushPara();
      const ordered = /\d/.test(m[1]);
      const items = [];
      for (; i < lines.length; i++) {
        const mm = lines[i].trim().match(LIST_ITEM);
        if (!mm || /\d/.test(mm[1]) !== ordered) break;
        items.push(mm[2]);
      }
      i--;
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map(x => `<li>${markdownInline(x)}</li>`).join('')}</${tag}>`);
      continue;
    }
    m = t.match(/^>\s?(.*)$/);
    if (m) { flushPara(); out.push(`<blockquote>${markdownInline(m[1])}</blockquote>`); continue; }
    para.push(t);
  }
  flushPara();
  return out.join('');
}

// Dữ liệu cột cách nhau bằng Tab (dán từ bảng tính / file văn bản), mỗi dòng cùng số cột
function looksLikeTsv(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').filter(l => l.trim());
  if (lines.length < 2 || lines.some(l => l.startsWith('\t'))) return false;
  const tabs = lines.map(l => (l.match(/\t/g) || []).length);
  return tabs[0] > 0 && tabs.every(n => n === tabs[0]);
}

function tsvToTable(text) {
  const rows = text.replace(/\r\n?/g, '\n').split('\n').filter(l => l.trim()).map(l => l.split('\t'));
  return '<table><tbody>' + rows.map(r => '<tr>' + r.map(c => `<td>${escHtml(c.trim())}</td>`).join('') + '</tr>').join('') + '</tbody></table>';
}

// Dấu hiệu HTML có công thức đã vẽ (KaTeX, MathJax, MathML, Gemini, chính MemoFlash)
const PASTED_MATH_HTML = /class="[^"]*\b(katex|MathJax)|<math[\s>]|<mjx-container|\sdata-(math|tex)=|math\/tex/i;

// Trả về true nếu đã tự xử lý việc dán (có bảng hoặc công thức)
function handleSmartPaste(e) {
  const cd = e.clipboardData;
  if (!cd) return false;
  const html = cd.getData('text/html');
  const text = cd.getData('text/plain');
  let out = null;
  const textHasMath = !!text && hasLatexMath(text);
  // HTML có cấu trúc (trang web đã hiển thị) nhưng công thức còn dạng chữ $…$ → giữ HTML, đổi công thức sau khi chèn.
  // HTML chỉ là chữ bọc thẻ (VS Code, trình soạn code) → coi như Markdown.
  const htmlHasStructure = !!html && /<(h[1-6]|p|li|table|strong|b|em|blockquote)[\s>]/i.test(html);
  if (html && (/<table[\s>]/i.test(html) || PASTED_MATH_HTML.test(html) || (htmlHasStructure && textHasMath))) out = cleanPastedHtml(html);
  else if (text && (hasMarkdownTable(text) || textHasMath)) out = markdownToHtml(text);
  else if (text && !html && looksLikeTsv(text)) out = tsvToTable(text);
  if (!out) return false;
  e.preventDefault();
  if (/<\/(table|div)>$/i.test(out)) out += '<p><br></p>'; // chừa 1 dòng dưới bảng / công thức riêng dòng để gõ tiếp
  document.execCommand('insertHTML', false, out);
  moveCaretOutOfMath();
  renderMath(document.getElementById('noteContent'));
  setupNoteImages();
  triggerNoteAutoSave();
  showToast(out.includes('data-tex') || textHasMath ? '📋 Đã dán, hiển thị đúng công thức' : '📋 Đã dán, giữ nguyên dạng bảng', 'success');
  return true;
}

// Tab / Shift+Tab trong bảng: nhảy sang ô sau / ô trước (thay vì nhảy ra khỏi trang ghi chú)
// Trong danh sách: thụt vào / lùi ra một cấp
document.getElementById('noteContent')?.addEventListener('keydown', e => {
  if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey) return;
  const sel = window.getSelection();
  const node = sel && sel.rangeCount ? sel.anchorNode : null;
  const el = node && (node.nodeType === 1 ? node : node.parentElement);
  const cell = el?.closest('td, th');
  if (!cell && el?.closest('#noteContent li')) {
    e.preventDefault();
    document.execCommand(e.shiftKey ? 'outdent' : 'indent');
    triggerNoteAutoSave();
    return;
  }
  if (!cell || !document.getElementById('noteContent').contains(cell)) return;
  e.preventDefault();
  const cells = [...cell.closest('table').querySelectorAll('td, th')];
  let target = cells[cells.indexOf(cell) + (e.shiftKey ? -1 : 1)];
  if (!target && !e.shiftKey && !cell.closest('.tracker-table')) {
    // Tab ở ô cuối cùng: thêm 1 hàng mới như Word (bảng theo dõi thì thêm ngày qua menu Mẫu)
    const lastRow = cell.closest('tr');
    const tr = document.createElement('tr');
    for (let i = 0; i < lastRow.cells.length; i++) tr.insertCell().innerHTML = '<br>';
    lastRow.after(tr);
    target = tr.cells[0];
    triggerNoteAutoSave();
  }
  if (!target) return;
  const r = document.createRange();
  r.selectNodeContents(target);
  r.collapse(false);
  sel.removeAllRanges();
  sel.addRange(r);
});

// Sau khi dán: nếu nội dung bị lồng vào trong dòng tiêu đề thì gỡ ra (giữ nguyên vị trí con trỏ)
function fixHeadingsAfterPaste() {
  setTimeout(() => {
    const content = document.getElementById('noteContent');
    const sel = window.getSelection();
    const r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    const caret = r ? { node: r.endContainer, offset: r.endOffset } : null;
    if (!unwrapBlockHeadings(content)) return;
    if (caret && caret.node.isConnected) {
      try { const nr = document.createRange(); nr.setStart(caret.node, caret.offset); nr.collapse(true); sel.removeAllRanges(); sel.addRange(nr); } catch {}
    }
    triggerNoteAutoSave();
  }, 0);
}

// Paste image from clipboard (Ctrl+V) or paste cut image
document.getElementById('noteContent')?.addEventListener('paste', e => {
  fixHeadingsAfterPaste();
  // Bảng / công thức được xử lý trước cả ảnh: Excel/Word khi copy còn kèm thêm "ảnh chụp" của vùng chọn
  if (handleSmartPaste(e)) return;

  if (cutNoteImgHtml) {
    const items = e.clipboardData?.items;
    let hasImageFile = false;
    if (items) {
      for (const it of items) {
        if (it.type.startsWith('image/')) { hasImageFile = true; break; }
      }
    }
    if (!hasImageFile) {
      e.preventDefault();
      document.execCommand('insertHTML', false, cutNoteImgHtml);
      cutNoteImgHtml = null;
      setupNoteImages();
      triggerNoteAutoSave();
      showToast('Đã dán ảnh vào vị trí mới!', 'success');
      return;
    }
  }

  const items = e.clipboardData?.items;
  if (!items) return;

  // HTML thường (không kèm file ảnh): tự dán bản đã lọc màu / phông của trang nguồn
  const pastedHtml = e.clipboardData.getData('text/html');
  if (pastedHtml && ![...items].some(it => it.kind === 'file')) {
    e.preventDefault();
    document.execCommand('insertHTML', false, lightCleanPastedHtml(pastedHtml));
    setupNoteImages();
    triggerNoteAutoSave();
    return;
  }

  for (const item of items) {
    if (item.type.startsWith('image/')) {
      e.preventDefault();
      const blob = item.getAsFile();
      if (blob.size > 25 * 1024 * 1024) { showToast('Ảnh quá lớn (tối đa 25MB)', 'warning'); return; }
      const reader = new FileReader();
      reader.onload = async ev => {
        const compressed = await compressImageDataUrl(ev.target.result, 1200, 0.82);
        const imgHtml = `<img src="${compressed}" style="width:48%; display:inline-block; vertical-align:middle; margin:0.35rem 0.5%;" draggable="true" />`;
        document.execCommand('insertHTML', false, imgHtml);
        setupNoteImages();
        triggerNoteAutoSave();
      };
      reader.readAsDataURL(blob);
      return;
    }
  }
});

// Image drag & drop repositioning inside note
document.getElementById('noteContent')?.addEventListener('dragstart', e => {
  if (e.target.tagName === 'IMG') {
    draggedNoteImg = e.target;
    draggedNoteImg.classList.add('img-dragging');
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('text/html', draggedNoteImg.outerHTML);
      e.dataTransfer.setData('text/plain', 'memoflash_img');
    } catch (err) {}
    hideNoteImageBar();
  }
});

document.getElementById('noteContent')?.addEventListener('dragend', e => {
  const indicator = document.getElementById('imageDropIndicator');
  if (indicator) indicator.classList.add('hidden');

  if (e.target.tagName === 'IMG') {
    e.target.classList.remove('img-dragging');
    document.getElementById('noteContent')?.classList.remove('drag-over-active');
    if (draggedNoteImg) {
      showNoteImageBar(draggedNoteImg);
      draggedNoteImg = null;
    }
    triggerNoteAutoSave();
  }
});

document.getElementById('noteContent')?.addEventListener('dragover', e => {
  e.preventDefault();
  if (draggedNoteImg) {
    e.dataTransfer.dropEffect = 'move';
    document.getElementById('noteContent')?.classList.add('drag-over-active');

    // Visual drop indicator line
    const indicator = document.getElementById('imageDropIndicator');
    const wrapper = document.getElementById('notePaperWrapper');
    if (indicator && wrapper) {
      const wrapRect = wrapper.getBoundingClientRect();
      const target = document.elementFromPoint(e.clientX, e.clientY);
      if (target && document.getElementById('noteContent').contains(target)) {
        const tRect = target.getBoundingClientRect();
        const isAfter = (e.clientY - tRect.top) > (tRect.height / 2);
        const y = (isAfter ? tRect.bottom : tRect.top) - wrapRect.top + wrapper.scrollTop;
        const x = tRect.left - wrapRect.left + wrapper.scrollLeft;
        indicator.style.top = `${y}px`;
        indicator.style.left = `${x}px`;
        indicator.style.width = `${Math.min(tRect.width, wrapper.clientWidth - 40)}px`;
        indicator.classList.remove('hidden');
      }
    }
  }
});

document.getElementById('noteContent')?.addEventListener('dragleave', e => {
  if (!e.relatedTarget || !document.getElementById('noteContent')?.contains(e.relatedTarget)) {
    document.getElementById('noteContent')?.classList.remove('drag-over-active');
    const indicator = document.getElementById('imageDropIndicator');
    if (indicator) indicator.classList.add('hidden');
  }
});

// Drop handler: Move existing images OR drop image file from computer
document.getElementById('noteContent')?.addEventListener('drop', e => {
  document.getElementById('noteContent')?.classList.remove('drag-over-active');
  const indicator = document.getElementById('imageDropIndicator');
  if (indicator) indicator.classList.add('hidden');

  // Case 1: Moving existing image within the note
  if (draggedNoteImg) {
    e.preventDefault();
    const noteContent = document.getElementById('noteContent');
    let inserted = false;

    if (document.caretRangeFromPoint) {
      const range = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (range && noteContent.contains(range.startContainer)) {
        range.insertNode(draggedNoteImg);
        inserted = true;
      }
    } else if (document.caretPositionFromPoint) {
      const pos = document.caretPositionFromPoint(e.clientX, e.clientY);
      if (pos && noteContent.contains(pos.offsetNode)) {
        const range = document.createRange();
        range.setStart(pos.offsetNode, pos.offset);
        range.collapse(true);
        range.insertNode(draggedNoteImg);
        inserted = true;
      }
    }

    if (!inserted) {
      const target = document.elementFromPoint(e.clientX, e.clientY);
      if (target && target !== draggedNoteImg && noteContent.contains(target)) {
        const tRect = target.getBoundingClientRect();
        const isAfter = (e.clientY - tRect.top) > (tRect.height / 2);
        if (isAfter) {
          target.parentNode.insertBefore(draggedNoteImg, target.nextSibling);
        } else {
          target.parentNode.insertBefore(draggedNoteImg, target);
        }
        inserted = true;
      }
    }

    draggedNoteImg.classList.remove('img-dragging');
    const moved = draggedNoteImg;
    draggedNoteImg = null;
    showNoteImageBar(moved);
    triggerNoteAutoSave();
    showToast('Đã di chuyển vị trí ảnh!', 'success');
    return;
  }

  // Case 2: Dropping image files from computer
  const files = e.dataTransfer?.files;
  if (!files || files.length === 0) return;

  for (const file of files) {
    if (file.type.startsWith('image/')) {
      e.preventDefault();
      if (file.size > 25 * 1024 * 1024) { showToast('Ảnh quá lớn (tối đa 25MB)', 'warning'); return; }
      const reader = new FileReader();
      reader.onload = async ev => {
        const compressed = await compressImageDataUrl(ev.target.result, 1200, 0.82);
        const imgHtml = `<img src="${compressed}" style="width:48%; display:inline-block; vertical-align:middle; margin:0.35rem 0.5%;" draggable="true" />`;
        document.execCommand('insertHTML', false, imgHtml);
        setupNoteImages();
        triggerNoteAutoSave();
      };
      reader.readAsDataURL(file);
      return;
    }
  }
});

// ================================================================
// NOTIFICATIONS
// ================================================================
async function requestNotifPermission() {
  if (!('Notification' in window)) return false;
  if (Notification.permission === 'granted') return true;
  return (await Notification.requestPermission()) === 'granted';
}

let notifTimer = null;
function scheduleNotification() {
  if (notifTimer) clearTimeout(notifTimer);
  // Trình duyệt không có Notification API → trước đây lỗi ngay khi khởi động app
  if (!('Notification' in window) || !db.settings.notifEnabled || Notification.permission !== 'granted') return;
  const [h, m] = String(db.settings.notifTime || '').split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return;
  const now = new Date(), target = new Date();
  target.setHours(h, m, 0, 0);
  if (target <= now) target.setDate(target.getDate() + 1);
  notifTimer = setTimeout(() => {
    const cards = getTotalDue(), notes = getDueNotes().length;
    const parts = [cards && `${cards} thẻ`, notes && `${notes} ghi chú`].filter(Boolean);
    if (parts.length) new Notification('⚡ MemoFlash', { body: `Bạn có ${parts.join(' và ')} cần ôn hôm nay!` });
    scheduleNotification();
  }, target - now);
}

// ================================================================
// INIT
// ================================================================
function init() {
  updateGreeting(); updateStreak();
  renderHome(); renderSettings(); scheduleNotification();
  updateStudyBadge();
  applyNoteToolbarsCollapsed();
  applyNotesListCollapsed();

  // File storage & server sync handlers
  document.getElementById('pickFolderBtn')?.addEventListener('click', retryServerConnect);
  document.getElementById('permissionGrantBtn')?.addEventListener('click', retryServerConnect);
  document.getElementById('permissionBannerClose')?.addEventListener('click', () => {
    document.getElementById('permissionBanner')?.classList.add('hidden');
  });

  // ── CRITICAL: Lưu ngay khi tắt tab/trình duyệt ──────────────────
  window.addEventListener('beforeunload', () => {
    // Lưu note đang edit & vị trí cuộn ngay lập tức (không chờ auto-save timer)
    if (typeof saveNoteScrollPos === 'function' && currentView === 'notes') {
      try { saveNoteScrollPos(); } catch {}
    }
    if (typeof saveActiveNote === 'function') {
      try { saveActiveNote(); } catch {}
    }
    // Ghi đồng bộ vào localStorage (ghi IndexedDB là bất đồng bộ, có thể không kịp xong khi đóng tab).
    // Bỏ qua nếu dữ liệu chưa nạp xong hoặc quá lớn cho localStorage (khi đó dựa vào IndexedDB + file).
    if (!appReady) return;
    try {
      const json = JSON.stringify(db);
      if (json.length <= LOCAL_STORAGE_MAX_CHARS) localStorage.setItem(DB_KEY, json);
    } catch {}
  });

  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      // Tab ẩn – lưu ngay để tránh mất dữ liệu
      if (typeof saveActiveNote === 'function') {
        try { saveActiveNote(); } catch {}
      }
    }
  });

  // Để app mở qua nửa đêm → số thẻ "cần ôn hôm nay", streak... vẫn là của hôm qua. Tự làm mới khi sang ngày.
  let renderedDay = todayStr();
  setInterval(() => {
    if (todayStr() === renderedDay) return;
    renderedDay = todayStr();
    updateStreak();
    updateStudyBadge();
    // Không làm mới khi đang học dở / đang soạn ghi chú
    if (currentView !== 'study' && currentView !== 'notes') refreshCurrentView();
  }, 60000);

  // Initialize server sync (async – runs in background after app renders)
  setTimeout(initServerSync, 300);

  // Máy tính bảng / điện thoại không có bàn phím → không nhắc
  if (window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) showToast('Nhấn ? để xem phím tắt', 'info');
}

// Dữ liệu lớn hơn ~5MB không nằm trong localStorage mà chỉ ở IndexedDB (đọc bất đồng bộ).
// Trước đây app hiện "dữ liệu trống" trong lúc chờ đọc → nếu người dùng kịp thao tác (tạo ghi chú, thêm thẻ...)
// thì bộ dữ liệu gần như trống được lưu ĐÈ lên dữ liệu thật. Giờ: nạp xong mới hiện app & cho lưu.
async function startApp() {
  if (!hasAnyData(db)) {
    document.body.classList.add('app-loading');
    try {
      const best = await loadBestDB();
      if (hasAnyData(best)) replaceDB(best);
    } catch (e) {
      console.warn('Không nạp được dữ liệu từ IndexedDB:', e);
    }
    document.body.classList.remove('app-loading');
  }
  // Nạp sẵn ảnh ghi chú vào bộ nhớ → mở ghi chú là thấy ảnh ngay, trang không bị nhảy
  await preloadNoteImages();
  appReady = true;
  // Xin trình duyệt giữ dữ liệu lâu dài (không tự xóa khi ổ đĩa sắp đầy)
  try { navigator.storage?.persist?.().catch(() => {}); } catch {}
  window.memoCloudBridge = {
    getDB: () => db,
    hasAnyData,
    applyCloudDB,
    persistDB,
    flushEditsForSync,
    migrateDB,
    loadRecord: loadIDBRecord,
    saveRecord: (key, value) => saveToIDB(value, key),
    restoreDB: data => replaceWholeDB(migrateDB(data), '🛟 Đã khôi phục bản sao lưu'),
    getOpenNote: () => (currentView === 'notes' && activeNoteId ? db.notes.find(n => n.id === activeNoteId) : null),
    noteImageCache,
    idbGetImage,
    idbPutImages,
    isServerOnline: () => serverOnline,
    getServerUrl: () => SERVER_URL,
    isLocalHost: () => IS_LOCAL_HOST,
    blobToDataUrl,
  };
  init();
  document.dispatchEvent(new Event('memoflash:ready')); // dữ liệu đã nạp – các module riêng (focus.js) bắt đầu dùng db
  // Khôi phục đúng màn hình đang dùng trước khi tải lại trang (Ghi chú, Học ngay, Góc học tập...)
  try {
    const savedView = localStorage.getItem(LAST_VIEW_KEY);
    if (savedView && savedView !== 'home' && document.getElementById(`view-${savedView}`)) {
      navigateTo(savedView);
    }
  } catch {}
}

startApp();

