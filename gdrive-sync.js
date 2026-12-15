/* ================================================================
   GOOGLE DRIVE SYNC & PWA (gdrive-sync.js)
   • Đồng bộ 2 chiều dữ liệu (memoflash_data.json) + ảnh ghi chú (img_<id>)
     vào thư mục ẩn appDataFolder của Google Drive cá nhân.
   • Hai máy cùng sửa → gộp từng ghi chú/từng thẻ (sync-merge.js), không ghi đè cả bộ dữ liệu.
   • Mỗi bản trên Drive có mã (_sync.rev) và danh sách mã tổ tiên (_sync.history) → biết hai bản tách ra từ đâu.
   • Trước khi nhận thay đổi từ Drive, bản trên máy này được sao lưu lại (khôi phục trong Cài đặt).
   • Hoạt động với mọi trình duyệt (PC localhost + GitHub Pages trên Android).
   • Đăng ký Service Worker (PWA) khi chạy HTTPS để cài thành app & học offline.
   ================================================================ */
(() => {
  const $ = id => document.getElementById(id);
  const LS_CLIENT_ID = 'memoflash_gdrive_client_id';
  const LS_WEB_URL = 'memoflash_gdrive_web_url';
  const LS_TOKEN = 'memoflash_gdrive_token';
  const LS_LAST_SYNCED = 'memoflash_gdrive_last_synced';
  const LS_CONNECTED = 'memoflash_gdrive_connected';

  const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
  const GIS_SRC = 'https://accounts.google.com/gsi/client';
  const DRIVE_API = 'https://www.googleapis.com/drive/v3';
  const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
  const DATA_FILENAME = 'memoflash_data.json';
  const REC_KEY = 'memoflash_sync';       // IndexedDB: các bản gốc chung gần đây
  const BACKUP_KEY = 'memoflash_backups'; // IndexedDB: bản sao lưu trước mỗi lần nhận dữ liệu
  const HISTORY_MAX = 60;
  const DEFAULT_WEB_URL = 'https://omanthuswine.github.io/memoflash/';
  const DEFAULT_CLIENT_ID = '571742695494-esimpffld3k7t0j1510bj8sieqqr0rgb.apps.googleusercontent.com';

  let statusState = 'idle'; // idle | ok | syncing | expired | offline | error
  let statusDetail = '';
  let syncInProgress = false;
  let syncQueued = false;
  let pushTimer = 0;
  let lastAutoSyncAt = 0;
  let deferredInstallPrompt = null;
  let gisPromise = null;
  let authPending = null;       // đang tự xin lại phiên
  let lastAuthError = '';
  let timerAuthFailed = false; // thử không cần chạm mà không được (trình duyệt chặn cửa sổ)
  let tapAuthFailed = false;   // người dùng đóng cửa sổ / Google từ chối → thôi, không mở lại liên tục
  let imageFileMap = new Map(); // imgId -> drive fileId
  let dataFileId = '';

  const lsGet = (k, fb = '') => { try { return localStorage.getItem(k) ?? fb; } catch { return fb; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, String(v)); } catch {} };
  const lsDel = k => { try { localStorage.removeItem(k); } catch {} };

  function readTokenObj() {
    try {
      const raw = lsGet(LS_TOKEN, '');
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }
  function saveTokenObj(obj) {
    if (!obj) { lsDel(LS_TOKEN); return; }
    lsSet(LS_TOKEN, JSON.stringify(obj));
  }
  function getClientId() { return (lsGet(LS_CLIENT_ID, '') || DEFAULT_CLIENT_ID).trim(); }
  function getLastSynced() { return Number(lsGet(LS_LAST_SYNCED, '0')) || 0; }
  function setLastSynced(ts) { lsSet(LS_LAST_SYNCED, String(Number(ts) || 0)); }

  function getValidToken() {
    const t = readTokenObj();
    if (!t || !t.token) return '';
    if ((Number(t.expiresAt) || 0) <= Date.now() + 60000) return '';
    return t.token;
  }
  function isConnected() {
    return Boolean(getClientId() && getValidToken());
  }

  function bridge() { return window.memoCloudBridge || null; }

  // Nhận Client ID từ link chia sẻ ?gdrive_cid=...
  function bootstrapFromUrl() {
    try {
      const u = new URL(location.href);
      const cid = (u.searchParams.get('gdrive_cid') || '').trim();
      if (!cid) return;
      if (/^[a-z0-9._-]+\.apps\.googleusercontent\.com$/i.test(cid)) {
        lsSet(LS_CLIENT_ID, cid);
        u.searchParams.delete('gdrive_cid');
        history.replaceState(null, '', u.pathname + u.search + u.hash);
        if (typeof showToast === 'function') {
          showToast('✅ Đã nạp cấu hình Google Drive! Hãy bấm Đăng nhập Google trong Cài đặt.', 'success');
        }
      }
    } catch {}
  }

  function loadGisScript() {
    if (window.google?.accounts?.oauth2) return Promise.resolve(true);
    if (gisPromise) return gisPromise;
    gisPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = GIS_SRC;
      s.async = true;
      s.defer = true;
      const timer = setTimeout(() => { gisPromise = null; reject(new Error('Hết thời gian tải Google Sign-In')); }, 12000);
      s.onload = () => { clearTimeout(timer); resolve(true); };
      s.onerror = () => { clearTimeout(timer); gisPromise = null; reject(new Error('Không tải được Google Sign-In (kiểm tra mạng)')); };
      document.head.appendChild(s);
    });
    return gisPromise;
  }

  async function requestAccessToken(interactive = true) {
    const cid = getClientId();
    if (!cid) {
      if (interactive && typeof showToast === 'function') {
        showToast('Hãy dán Google Client ID và bấm Lưu trước khi đăng nhập', 'warning');
      }
      return '';
    }
    const existing = getValidToken();
    if (existing) return existing;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return '';

    await loadGisScript();
    const email = readTokenObj()?.email || '';
    const hint = email.includes('@') ? email : ''; // tài khoản đã dùng gần nhất → Google không hỏi chọn lại
    lastAuthError = '';
    return new Promise((resolve, reject) => {
      const timer = interactive ? 0 : setTimeout(() => { lastAuthError = 'timeout'; resolve(''); }, 60000);
      // Mỗi lần xin phiên tạo client riêng: client dùng lại giữ error_callback của LẦN ĐẦU, nên lần sau bị chặn
      // cửa sổ thì lời hứa không bao giờ kết thúc → đồng bộ kẹt "đang đồng bộ" tới khi tải lại trang
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: cid,
        scope: SCOPE,
        ...(hint ? { login_hint: hint } : {}),
        callback: resp => {
          clearTimeout(timer);
          if (resp?.error) {
            lastAuthError = resp.error;
            if (interactive && resp.error !== 'popup_closed_by_user') {
              reject(new Error(resp.error_description || resp.error));
            } else {
              resolve('');
            }
            return;
          }
          const token = resp?.access_token || '';
          const expiresIn = Number(resp?.expires_in) || 3500;
          const cur = readTokenObj() || {};
          saveTokenObj({ token, expiresAt: Date.now() + expiresIn * 1000, email: cur.email || '' });
          lsSet(LS_CONNECTED, '1');
          timerAuthFailed = false;
          tapAuthFailed = false;
          resolve(token);
        },
        error_callback: err => {
          clearTimeout(timer);
          lastAuthError = err?.type || 'unknown';
          if (interactive) reject(new Error(err?.message || 'Đăng nhập Google bị hủy hoặc bị chặn'));
          else resolve('');
        },
      });
      client.requestAccessToken({ prompt: hint || !interactive ? '' : 'select_account' });
    });
  }

  // ── Tự đăng nhập lại bằng tài khoản gần nhất ─────────────────────
  // Phiên Google chỉ sống ~1 giờ. Cho phép cửa sổ bật lên thì app tự xin lại ngay khi mở;
  // không thì trình duyệt chỉ cho mở ngay sau một thao tác → mượn lần bấm đầu tiên vào app.
  function autoSignIn(fromTap) {
    const token = getValidToken();
    if (token) return Promise.resolve(token);
    if (authPending) return authPending;
    if (tapAuthFailed || (!fromTap && timerAuthFailed)) return Promise.resolve('');
    lastAuthError = '';
    authPending = requestAccessToken(false).catch(() => '').then(got => {
      authPending = null;
      if (!got && lastAuthError) {
        timerAuthFailed = true;
        if (lastAuthError !== 'popup_failed_to_open') tapAuthFailed = true;
      }
      if (!got && statusState === 'expired') { statusDetail = expiredDetail(); renderUI(); }
      return got;
    });
    return authPending;
  }

  function expiredDetail() {
    return tapAuthFailed
      ? 'Chưa tự đăng nhập lại được — bấm Đăng nhập lại Google'
      : 'Phiên Google đã hết hạn — sẽ tự đăng nhập lại khi bạn bấm vào app';
  }

  // Không mượn cú bấm lúc đang viết tay / gõ chữ: cửa sổ bật lên sẽ làm đứt nét, mất con trỏ
  const NO_TAP_SIGNIN = 'canvas, input, textarea, select, [contenteditable="true"], #gdriveSyncGroup';
  function onTapSignIn(e) {
    if (!e.isTrusted || lsGet(LS_CONNECTED) !== '1' || !getClientId() || getValidToken() || tapAuthFailed) return;
    if (navigator.onLine === false || e.target.closest?.(NO_TAP_SIGNIN)) return;
    // Chưa tải xong thư viện Google thì tải trước, lần bấm sau mới mở (chờ lâu trình duyệt sẽ chặn cửa sổ)
    if (!window.google?.accounts?.oauth2) { loadGisScript().catch(() => {}); return; }
    autoSignIn(true).then(got => { if (got) syncNow(false); else renderUI(); });
  }

  async function driveFetch(url, opts = {}) {
    const token = getValidToken();
    if (!token) throw new Error('AUTH_REQUIRED');
    const headers = { ...(opts.headers || {}), Authorization: `Bearer ${token}` };
    const res = await fetch(url, {
      ...opts,
      headers,
      signal: opts.signal || (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(45000) : undefined),
    });
    if (res.status === 401) {
      const cur = readTokenObj() || {};
      saveTokenObj(cur.email ? { token: '', expiresAt: 0, email: cur.email } : null);
      statusState = 'expired';
      statusDetail = expiredDetail();
      renderUI();
      throw new Error('AUTH_EXPIRED');
    }
    return res;
  }

  async function fetchUserEmail() {
    try {
      const res = await driveFetch(`${DRIVE_API}/about?fields=user(emailAddress,displayName)`);
      if (!res.ok) return '';
      const j = await res.json();
      const email = j?.user?.emailAddress || j?.user?.displayName || '';
      if (email) {
        const cur = readTokenObj() || {};
        saveTokenObj({ ...cur, email });
      }
      return email;
    } catch { return ''; }
  }

  async function listAppDataFiles() {
    const files = [];
    let pageToken = '';
    do {
      const q = `${DRIVE_API}/files?spaces=appDataFolder&fields=nextPageToken,files(id,name,modifiedTime,size)&pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
      const res = await driveFetch(q);
      if (!res.ok) throw new Error(`Drive list HTTP ${res.status}`);
      const json = await res.json();
      if (Array.isArray(json.files)) files.push(...json.files);
      pageToken = json.nextPageToken || '';
    } while (pageToken);

    let dataFile = null;
    const nextImgMap = new Map();
    for (const f of files) {
      if (f.name === DATA_FILENAME) {
        if (!dataFile || String(f.modifiedTime) > String(dataFile.modifiedTime)) dataFile = f;
      } else if (f.name && f.name.startsWith('img_')) {
        const id = f.name.slice(4);
        if (/^[a-f0-9]{32}$/.test(id)) nextImgMap.set(id, f.id);
      }
    }
    dataFileId = dataFile?.id || '';
    imageFileMap = nextImgMap;
    return dataFile;
  }

  async function uploadMultipart(existingId, name, mimeType, bodyBlob) {
    const boundary = 'mf_drive_' + Math.random().toString(36).slice(2);
    const meta = existingId ? { name } : { name, parents: ['appDataFolder'] };
    const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`;
    const tail = `\r\n--${boundary}--`;
    const body = new Blob([head, bodyBlob, tail], { type: `multipart/related; boundary=${boundary}` });
    const url = existingId
      ? `${UPLOAD_API}/files/${encodeURIComponent(existingId)}?uploadType=multipart&fields=id,modifiedTime`
      : `${UPLOAD_API}/files?uploadType=multipart&fields=id,modifiedTime`;
    const res = await driveFetch(url, {
      method: existingId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
    if (!res.ok) throw new Error(`Drive upload HTTP ${res.status}`);
    return await res.json();
  }

  function dataUrlToBlob(dataUrl) {
    const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl || '');
    if (!m) return null;
    const bin = atob(m[2]);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new Blob([u8], { type: m[1] });
  }

  async function blobToDataUrlSafe(blob, fallbackMime = 'image/png') {
    const b = bridge();
    if (b?.blobToDataUrl) {
      try { return await b.blobToDataUrl(blob); } catch {}
    }
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) {
      bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    }
    return `data:${blob.type || fallbackMime};base64,${btoa(bin)}`;
  }

  async function uploadImage(id, dataUrl) {
    if (!isConnected() || !/^[a-f0-9]{32}$/.test(id) || !dataUrl) return false;
    if (imageFileMap.has(id)) return true;
    const blob = dataUrlToBlob(dataUrl);
    if (!blob) return false;
    try {
      const created = await uploadMultipart('', `img_${id}`, blob.type || 'image/png', blob);
      if (created?.id) {
        imageFileMap.set(id, created.id);
        return true;
      }
    } catch (e) {
      console.warn('Upload ảnh lên Drive thất bại:', id, e);
    }
    return false;
  }

  async function downloadImage(id) {
    if (!isConnected() || !/^[a-f0-9]{32}$/.test(id)) return null;
    try {
      let fileId = imageFileMap.get(id);
      if (!fileId) {
        await listAppDataFiles();
        fileId = imageFileMap.get(id);
      }
      if (!fileId) return null;
      const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`);
      if (!res.ok) return null;
      const blob = await res.blob();
      return await blobToDataUrlSafe(blob, 'image/png');
    } catch (e) {
      console.warn('Tải ảnh từ Drive thất bại:', id, e);
      return null;
    }
  }

  async function syncMissingImages(dbObj) {
    const b = bridge();
    if (!b || !dbObj || !Array.isArray(dbObj.notes)) return 0;
    const needed = new Set();
    dbObj.notes.forEach(n => {
      for (const m of (n.content || '').matchAll(/data-img-id="([a-f0-9]{32})"/g)) needed.add(m[1]);
    });
    let uploaded = 0;
    for (const id of needed) {
      if (imageFileMap.has(id)) continue;
      let dataUrl = b.noteImageCache?.get(id) || '';
      if (!dataUrl && b.idbGetImage) {
        const rec = await b.idbGetImage(id);
        dataUrl = rec?.dataUrl || '';
      }
      if (!dataUrl && b.isServerOnline?.()) {
        try {
          const r = await fetch(`${b.getServerUrl()}/api/images/${id}`);
          if (r.ok) dataUrl = await blobToDataUrlSafe(await r.blob());
        } catch {}
      }
      if (dataUrl && await uploadImage(id, dataUrl)) uploaded++;
    }
    return uploaded;
  }

  async function downloadRemoteText(fileId) {
    const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`);
    if (!res.ok) throw new Error(`Drive download HTTP ${res.status}`);
    return res.text();
  }

  async function remoteModifiedTime(fileId) {
    const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=modifiedTime`);
    return res.ok ? (await res.json()).modifiedTime || '' : '';
  }

  function parseDB(text) {
    const parsed = JSON.parse(text);
    if (!parsed || !Array.isArray(parsed.decks) || !Array.isArray(parsed.cards)) {
      throw new Error('Dữ liệu trên Google Drive không hợp lệ');
    }
    return parsed;
  }

  // ── Phả hệ các bản dữ liệu ───────────────────────────────────────
  const uniq = list => [...new Set(list.filter(Boolean))];
  // Bản app cũ giữ nguyên _sync nhưng đổi _lastSaved → khi đó mã không còn đúng với nội dung, dùng giờ lưu làm mã
  const revOf = d => (d._sync?.rev && d._sync.ts === d._lastSaved ? d._sync.rev : `ts${Number(d._lastSaved) || 0}`);
  const lineageOf = d => uniq([revOf(d), ...(d._sync?.history || [])]);
  function localLineage(d) {
    const last = getLastSynced(); // mốc do bản app cũ để lại
    return uniq([last > (Number(d._sync?.ts) || 0) ? `ts${last}` : '', ...(d._sync?.history || [])]);
  }

  async function loadRec() {
    const rec = await bridge().loadRecord(REC_KEY);
    return rec && Array.isArray(rec.bases) ? rec : { bases: [] };
  }
  const saveRec = rec => bridge().saveRecord(REC_KEY, rec);
  function addBase(rec, rev, blob) {
    rec.bases = [{ rev, blob }, ...rec.bases.filter(x => x.rev !== rev)].slice(0, 3);
  }

  // Bản gốc chung của máy này và Drive. null = không biết → gộp kiểu "giữ tất cả"
  async function findBase(rec, dbObj, remote) {
    const localTs = Number(dbObj._lastSaved) || 0;
    // Lần đầu sau khi nâng cấp và máy này chưa sửa gì từ lần đồng bộ trước → chính nó là bản gốc
    if (!dbObj._sync && localTs && localTs === getLastSynced() && (Number(remote._lastSaved) || 0) >= localTs) {
      return JSON.parse(JSON.stringify(dbObj));
    }
    const theirs = new Set(lineageOf(remote));
    const common = localLineage(dbObj).find(rev => theirs.has(rev));
    if (!common) return null;
    if (common === revOf(remote)) return remote;
    const stored = rec.bases.find(x => x.rev === common);
    if (!stored) return null;
    try { return bridge().migrateDB(JSON.parse(await stored.blob.text())); } catch { return null; }
  }

  // ── Sao lưu trước khi nhận dữ liệu ───────────────────────────────
  async function loadBackups() {
    const list = await bridge()?.loadRecord(BACKUP_KEY);
    return Array.isArray(list) ? list : [];
  }
  async function addBackup(json, counts) {
    const now = Date.now();
    const day = ts => new Date(ts).toDateString();
    const list = [{ ts: now, ...counts, blob: new Blob([json], { type: 'application/json' }) }, ...await loadBackups()];
    // Giữ 3 bản mới nhất + bản đầu tiên của mỗi ngày trong 7 ngày
    const keep = list.filter((x, i) => i < 3
      || (now - x.ts < 7 * 864e5 && !list.slice(i + 1).some(y => day(y.ts) === day(x.ts))));
    if (!await bridge().saveRecord(BACKUP_KEY, keep)) console.warn('Không lưu được bản sao lưu trước khi đồng bộ');
    renderBackups();
  }

  async function renderBackups() {
    const row = $('syncBackupRow'), sel = $('syncBackupSelect');
    if (!row || !sel) return;
    const list = await loadBackups();
    row.classList.toggle('hidden', !list.length);
    sel.replaceChildren(...list.map(x => {
      const when = new Date(x.ts).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      return new Option(`${when} · ${x.notes} ghi chú · ${x.cards} thẻ`, String(x.ts));
    }));
  }

  async function restoreBackup() {
    const b = bridge();
    const pick = (await loadBackups()).find(x => String(x.ts) === $('syncBackupSelect')?.value);
    if (!b || !pick) return;
    const ok = await showConfirm('Khôi phục bản sao lưu',
      `Dữ liệu hiện tại sẽ được thay bằng bản lúc ${new Date(pick.ts).toLocaleString('vi-VN')} (${pick.notes} ghi chú, ${pick.cards} thẻ), máy kia cũng nhận theo khi đồng bộ. Bản hiện tại được sao lưu lại trước khi thay.`);
    if (!ok) return;
    let data;
    try { data = parseDB(await pick.blob.text()); } catch { showToast('❌ Không đọc được bản sao lưu này', 'error'); return; }
    b.flushEditsForSync();
    const cur = b.getDB();
    await addBackup(JSON.stringify(cur), { notes: cur.notes.length, cards: cur.cards.length });
    b.restoreDB(data);
  }

  // ── Đẩy / nhận dữ liệu ───────────────────────────────────────────
  async function pushLocalDB(b, rec, fileId) {
    clearTimeout(pushTimer);
    const dbObj = b.getDB();
    if (!dbObj._lastSaved) dbObj._lastSaved = Date.now();
    const ts = Number(dbObj._lastSaved);
    const rev = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const sync = { rev, ts, history: uniq([rev, ...localLineage(dbObj)]).slice(0, HISTORY_MAX) };
    const blob = new Blob([JSON.stringify({ ...dbObj, _sync: sync })], { type: 'application/json' });
    // Mạng rớt ngay sau khi Drive đã nhận: lần sau thấy mã này trên Drive là biết bản của chính mình
    rec.pending = rev;
    await saveRec(rec);
    const uploaded = await uploadMultipart(fileId, DATA_FILENAME, 'application/json', blob);
    if (uploaded?.id) dataFileId = uploaded.id;
    // Trong lúc tải lên người dùng có thể đã sửa tiếp: _lastSaved khác localTs → lần sau đẩy tiếp phần đó
    dbObj._sync = sync;
    addBase(rec, rev, blob);
    Object.assign(rec, { fileId: uploaded?.id || fileId, modifiedTime: uploaded?.modifiedTime || '', localTs: ts, pending: '' });
    await saveRec(rec);
    await b.persistDB();
    setLastSynced(ts);
    await syncMissingImages(dbObj);
  }

  /** Một vòng đồng bộ. Trả về { pushed, received, copies } hoặc null nếu phải hẹn lại */
  async function syncOnce(b) {
    const { merge, same } = window.memoSyncMerge;
    let received = false;
    const copies = [];
    for (let attempt = 0; attempt < 4; attempt++) {
      const dataFile = await listAppDataFiles();
      const rec = await loadRec();
      const dbObj = b.getDB();

      if (!dataFile) {
        if (!b.hasAnyData(dbObj)) return { empty: true, copies };
        b.flushEditsForSync();
        await pushLocalDB(b, rec, '');
        return { pushed: true, received, copies };
      }

      const unchangedRemote = Boolean(rec.bases[0]) && rec.fileId === dataFile.id && rec.modifiedTime === dataFile.modifiedTime;
      if (unchangedRemote && dbObj._sync?.rev === rec.bases[0].rev) {
        // Trên Drive vẫn là bản máy này đã biết → không cần tải về
        b.flushEditsForSync();
        if (dbObj._lastSaved === rec.localTs) {
          await syncMissingImages(dbObj);
          return { received, copies };
        }
        await pushLocalDB(b, rec, dataFile.id);
        return { pushed: true, received, copies };
      }

      const text = unchangedRemote ? await rec.bases[0].blob.text() : await downloadRemoteText(dataFile.id);
      const remote = parseDB(text);
      const remoteRev = revOf(remote);
      const remoteTs = Number(remote._lastSaved) || 0;
      const remoteLineage = lineageOf(remote);
      b.migrateDB(remote);
      if (rec.pending && rec.pending === remoteRev && dbObj._sync?.rev !== remoteRev) {
        dbObj._sync = { rev: remoteRev, ts: remoteTs, history: uniq([...remoteLineage, ...localLineage(dbObj)]).slice(0, HISTORY_MAX) };
      }
      b.flushEditsForSync(); // để _lastSaved phản ánh đúng "máy này có sửa gì chưa"
      const base = await findBase(rec, dbObj, remote);

      // Đang đặt bút viết dở một nét → đợi nhấc bút
      for (let i = 0; window.notesInkApi?.isDrawing?.(); i++) {
        if (i > 100) return null;
        await new Promise(r => setTimeout(r, 150));
      }

      // Từ đây tới khi áp dụng xong KHÔNG có await: chữ gõ trong lúc chờ mạng đều đã nằm trong db
      const since = getLastSynced();
      const combine = () => {
        b.flushEditsForSync();
        if (!b.hasAnyData(dbObj)) return { db: { ...remote }, copies: [] };
        if (!b.hasAnyData(remote)) return { db: { ...dbObj }, copies: [] };
        return merge(base, dbObj, remote, { since });
      };
      let res = combine();
      const open = b.getOpenNote();
      if (open && !res.db.notes.includes(open) && window.notesInkApi?.releaseTextBox?.()) res = combine();

      const takeRemote = !same(res.db, dbObj), sendLocal = !same(res.db, remote);
      const sync = { rev: remoteRev, ts: remoteTs, history: uniq([...remoteLineage, ...localLineage(dbObj)]).slice(0, HISTORY_MAX) };
      let backup = '', counts = null, saved;
      if (takeRemote) {
        if (b.hasAnyData(dbObj)) {
          backup = JSON.stringify(dbObj);
          counts = { notes: dbObj.notes.length, cards: dbObj.cards.length };
        }
        saved = b.applyCloudDB(res.db, sync, sendLocal ? Math.max(Date.now(), remoteTs) : remoteTs);
        received = true;
        copies.push(...res.copies);
      } else {
        dbObj._sync = sync;
        saved = b.persistDB();
      }
      const localTs = dbObj._lastSaved;
      clearTimeout(pushTimer);

      addBase(rec, remoteRev, new Blob([text], { type: 'application/json' }));
      Object.assign(rec, { fileId: dataFile.id, modifiedTime: dataFile.modifiedTime, localTs: sendLocal ? 0 : localTs, pending: '' });
      await saveRec(rec);
      await saved;
      if (backup) await addBackup(backup, counts);
      setLastSynced(remoteTs);

      if (!sendLocal) {
        await syncMissingImages(dbObj);
        if (dbObj._lastSaved !== localTs) schedulePush(); // vừa sửa tiếp trong lúc lưu
        return { received, copies };
      }
      // Máy kia vừa đẩy bản khác lên trong lúc mình gộp → gộp lại với bản đó trước đã
      if (await remoteModifiedTime(dataFile.id) !== dataFile.modifiedTime) continue;
      await pushLocalDB(b, rec, dataFile.id);
      return { pushed: true, received, copies };
    }
    return null;
  }

  // Nhiều tab cùng mở: chỉ một tab đồng bộ tại một thời điểm
  function withSyncLock(fn) {
    if (!navigator.locks?.request) return fn();
    return navigator.locks.request('memoflash_gdrive_sync', { ifAvailable: true }, lock => (lock ? fn() : null));
  }

  async function syncNow(interactive = false) {
    const b = bridge();
    if (!b) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      statusState = 'offline';
      statusDetail = 'Đang ngoại tuyến — sẽ tự đồng bộ khi có mạng';
      renderUI();
      return false;
    }
    if (!getClientId()) {
      if (interactive && typeof showToast === 'function') {
        showToast('Hãy nhập Google Client ID trong Cài đặt trước.', 'warning');
      }
      renderUI();
      return false;
    }
    if (syncInProgress) { syncQueued = true; return false; }

    syncInProgress = true;
    statusState = 'syncing';
    statusDetail = 'Đang đồng bộ với Google Drive…';
    renderUI();

    try {
      const token = getValidToken() || await (interactive ? requestAccessToken(true) : autoSignIn(false));
      if (!token) {
        statusState = getClientId() ? 'expired' : 'idle';
        statusDetail = lsGet(LS_CONNECTED) === '1'
          ? expiredDetail()
          : 'Chưa đăng nhập Google';
        renderUI();
        return false;
      }

      const curTokenObj = readTokenObj();
      if (!curTokenObj?.email) await fetchUserEmail();

      const done = await withSyncLock(() => syncOnce(b));
      if (!done) { // tab khác đang đồng bộ, hoặc đang viết liên tục
        clearTimeout(pushTimer);
        pushTimer = setTimeout(() => { syncNow(false); }, 4000);
        statusState = 'ok';
        statusDetail = 'Sẽ đồng bộ lại sau vài giây';
        renderUI();
        return false;
      }
      statusState = 'ok';
      statusDetail = done.empty ? 'Đã kết nối Google Drive (chưa có dữ liệu)'
        : done.received && done.pushed ? 'Đã gộp thay đổi của hai máy'
        : done.received ? 'Đã nhận thay đổi từ Google Drive'
        : done.pushed ? 'Đã đẩy thay đổi lên Google Drive'
        : 'Đã đồng bộ';
      if (done.copies.length) {
        const names = done.copies.map(n => `"${n.title}"`).join(', ');
        showToast(`⚠️ Có ghi chú bị sửa ở cả hai máy: đã giữ bản mới hơn, bản còn lại lưu thành ${names}`, 'warning');
      } else if (done.received) {
        showToast('☁️ Đã nhận thay đổi từ Google Drive!', 'success');
      } else if (interactive) {
        showToast(done.pushed ? '☁️ Đã đồng bộ lên Google Drive!' : '✅ Dữ liệu đã đồng bộ mới nhất', 'success');
      }

      lastAutoSyncAt = Date.now();
      renderUI();
      return true;
    } catch (e) {
      if (e?.message !== 'AUTH_EXPIRED') {
        console.warn('Đồng bộ Drive lỗi:', e);
        statusState = 'error';
        statusDetail = `Lỗi đồng bộ: ${e?.message || 'không rõ'}`;
        if (interactive && typeof showToast === 'function') {
          showToast(`❌ ${statusDetail}`, 'error');
        }
      }
      renderUI();
      return false;
    } finally {
      syncInProgress = false;
      if (syncQueued) {
        syncQueued = false;
        setTimeout(() => { syncNow(false); }, 400);
      }
    }
  }

  function schedulePush() {
    clearTimeout(pushTimer);
    if (!isConnected()) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    pushTimer = setTimeout(() => { syncNow(false); }, 2500);
  }

  async function connect() {
    try {
      const token = await requestAccessToken(true);
      if (!token) return false;
      await fetchUserEmail();
      renderUI();
      return await syncNow(true);
    } catch (e) {
      statusState = 'error';
      statusDetail = e?.message || 'Đăng nhập thất bại';
      if (typeof showToast === 'function') showToast(`❌ ${statusDetail}`, 'error');
      renderUI();
      return false;
    }
  }

  function disconnect() {
    const t = readTokenObj();
    if (t?.token && window.google?.accounts?.oauth2?.revoke) {
      try { window.google.accounts.oauth2.revoke(t.token, () => {}); } catch {}
    }
    saveTokenObj(null);
    lsDel(LS_CONNECTED);
    imageFileMap = new Map();
    dataFileId = '';
    statusState = 'idle';
    statusDetail = '';
    renderUI();
    if (typeof showToast === 'function') showToast('Đã ngắt kết nối Google Drive trên máy này', 'info');
  }

  function buildShareUrl() {
    const cid = getClientId();
    if (!cid) return '';
    const customWeb = ($('gdriveWebUrlInput')?.value || lsGet(LS_WEB_URL, '')).trim();
    let base = customWeb;
    if (!base && bridge()?.isLocalHost?.() === false) {
      base = location.origin + location.pathname;
    }
    if (!base) base = DEFAULT_WEB_URL;
    if (!base) return '';
    if (!/^https?:\/\//i.test(base)) base = 'https://' + base;
    try {
      const u = new URL(base);
      u.searchParams.set('gdrive_cid', cid);
      return u.toString();
    } catch { return ''; }
  }

  function renderUI() {
    const cid = getClientId();
    const tokenObj = readTokenObj();
    const connected = isConnected();
    const lastSynced = getLastSynced();

    const cidInput = $('gdriveClientIdInput');
    if (cidInput && document.activeElement !== cidInput && cidInput.value !== cid) cidInput.value = cid;
    const webInput = $('gdriveWebUrlInput');
    const savedWeb = lsGet(LS_WEB_URL, '');
    if (webInput && document.activeElement !== webInput && !webInput.value) {
      webInput.value = savedWeb || (bridge()?.isLocalHost?.() === false ? location.origin + location.pathname : DEFAULT_WEB_URL);
    }

    const badge = $('gdriveStatusBadge');
    if (badge) {
      const cls = connected && statusState === 'ok' ? 'ok'
        : statusState === 'syncing' ? 'syncing'
        : (statusState === 'expired' || statusState === 'offline') ? 'warn'
        : statusState === 'error' ? 'error'
        : 'idle';
      badge.className = `gdrive-status ${cls}`;
      badge.textContent = statusState === 'syncing' ? '🔄 Đang đồng bộ…'
        : statusState === 'expired' ? '🔑 Cần đăng nhập lại'
        : statusState === 'offline' ? '📡 Ngoại tuyến'
        : statusState === 'error' ? '❌ Lỗi đồng bộ'
        : connected ? '🟢 Đã kết nối Google Drive'
        : cid ? '⚪ Chưa đăng nhập Google'
        : '⚪ Chưa cấu hình';
    }

    const info = $('gdriveAccountInfo');
    if (info) {
      const parts = [];
      if (tokenObj?.email) parts.push(`Tài khoản: ${tokenObj.email}`);
      if (lastSynced) parts.push(`Lần cuối: ${new Date(lastSynced).toLocaleString('vi-VN')}`);
      if (statusDetail) parts.push(statusDetail);
      info.textContent = parts.length ? parts.join(' · ') : 'Đồng bộ toàn bộ thẻ, ghi chú (kèm ảnh), lịch học và chi tiêu.';
    }

    const connectBtn = $('gdriveConnectBtn');
    const syncBtn = $('gdriveSyncNowBtn');
    const discBtn = $('gdriveDisconnectBtn');
    if (connectBtn) {
      connectBtn.classList.toggle('hidden', connected);
      connectBtn.textContent = statusState === 'expired' ? '🔑 Đăng nhập lại Google' : '🔑 Đăng nhập Google';
    }
    if (syncBtn) {
      syncBtn.classList.toggle('hidden', !connected);
      syncBtn.disabled = syncInProgress;
    }
    if (discBtn) discBtn.classList.toggle('hidden', !connected && lsGet(LS_CONNECTED) !== '1');

    const guide = $('gdriveGuide');
    if (guide && connected) guide.open = false;

    const pill = $('cloudSyncPill');
    const dot = $('cloudSyncDot');
    const text = $('cloudSyncText');
    if (pill) {
      pill.classList.toggle('hidden', !cid && !connected);
      pill.dataset.state = statusState;
      if (dot) {
        dot.style.background = statusState === 'syncing' ? 'var(--primary)'
          : (statusState === 'expired' || statusState === 'offline') ? 'var(--accent-orange)'
          : statusState === 'error' ? 'var(--danger)'
          : connected ? 'var(--accent-green)'
          : 'var(--text-3)';
      }
      if (text) {
        text.textContent = statusState === 'syncing' ? 'Đang đồng bộ…'
          : statusState === 'expired' ? 'Đăng nhập Drive lại'
          : statusState === 'offline' ? 'Ngoại tuyến'
          : connected ? 'Drive đã đồng bộ'
          : 'Drive chưa đăng nhập';
      }
    }

    const installRow = $('pwaInstallRow');
    if (installRow) installRow.classList.toggle('hidden', !deferredInstallPrompt);
  }

  function bindUI() {
    $('gdriveSaveClientIdBtn')?.addEventListener('click', () => {
      const val = ($('gdriveClientIdInput')?.value || '').trim();
      if (val && !val.includes('.apps.googleusercontent.com')) {
        if (typeof showToast === 'function') showToast('Client ID thường kết thúc bằng .apps.googleusercontent.com', 'warning');
        return;
      }
      if (val) lsSet(LS_CLIENT_ID, val);
      else lsDel(LS_CLIENT_ID);
      renderUI();
      if (typeof showToast === 'function') showToast(val ? '✅ Đã lưu Google Client ID' : 'Đã xóa Client ID', 'success');
    });

    $('gdriveWebUrlInput')?.addEventListener('change', e => {
      lsSet(LS_WEB_URL, (e.target.value || '').trim());
    });

    $('gdriveShareLinkBtn')?.addEventListener('click', async () => {
      const webVal = ($('gdriveWebUrlInput')?.value || '').trim();
      if (webVal) lsSet(LS_WEB_URL, webVal);
      const url = buildShareUrl();
      if (!url) {
        if (typeof showToast === 'function') showToast('Hãy nhập cả Google Client ID và địa chỉ GitHub Pages trước', 'warning');
        return;
      }
      try {
        await navigator.clipboard.writeText(url);
        if (typeof showToast === 'function') showToast('📋 Đã copy link cài nhanh — mở link này trên máy tính bảng Android!', 'success');
      } catch {
        if (typeof showToast === 'function') showToast(url, 'info');
      }
    });

    $('gdriveConnectBtn')?.addEventListener('click', connect);
    $('gdriveSyncNowBtn')?.addEventListener('click', () => syncNow(true));
    $('gdriveDisconnectBtn')?.addEventListener('click', disconnect);
    $('syncBackupRestoreBtn')?.addEventListener('click', restoreBackup);
    $('cloudSyncPill')?.addEventListener('click', () => {
      if (isConnected()) syncNow(true);
      else if (!authPending && typeof navigateTo === 'function') navigateTo('settings');
    });
    $('pwaInstallBtn')?.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      try { await deferredInstallPrompt.userChoice; } catch {}
      deferredInstallPrompt = null;
      renderUI();
    });
  }

  function registerServiceWorker() {
    if (typeof location === 'undefined' || location.protocol !== 'https:') return;
    if (!('serviceWorker' in navigator)) return;
    const hadController = Boolean(navigator.serviceWorker.controller);
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || refreshing) return;
      refreshing = true;
      location.reload();
    });
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(reg => {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) reg.update().catch(() => {});
      });
    }).catch(() => {});
  }

  function onReady() {
    bootstrapFromUrl();
    bindUI();
    registerServiceWorker();
    renderUI();
    renderBackups();

    if (typeof window !== 'undefined') {
      window.addEventListener('beforeinstallprompt', e => {
        e.preventDefault();
        deferredInstallPrompt = e;
        renderUI();
      });
      window.addEventListener('appinstalled', () => {
        deferredInstallPrompt = null;
        renderUI();
      });
      window.addEventListener('online', () => {
        if (getClientId() && lsGet(LS_CONNECTED) === '1') syncNow(false);
      });
      window.addEventListener('focus', () => {
        if (getClientId() && lsGet(LS_CONNECTED) === '1' && Date.now() - lastAutoSyncAt > 8000) syncNow(false);
      });
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && getClientId() && lsGet(LS_CONNECTED) === '1') {
          if (Date.now() - lastAutoSyncAt > 8000) syncNow(false);
        }
      });
    }

    document.addEventListener?.('click', onTapSignIn, true);

    // Chờ initServerSync() ổn định rồi mới tự động đồng bộ Drive
    if (getClientId() && lsGet(LS_CONNECTED) === '1') {
      loadGisScript().catch(() => {}); // để lần bấm đầu tiên mở được cửa sổ ngay
      setTimeout(() => { syncNow(false); }, 1200);
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('memoflash:ready', onReady);
    if (typeof appReady !== 'undefined' && appReady) onReady();
  }

  window.gdriveSync = {
    isConnected,
    syncNow,
    schedulePush,
    uploadImage,
    downloadImage,
    connect,
    disconnect,
    buildShareUrl,
    bootstrapFromUrl,
    getState: () => ({ status: statusState, detail: statusDetail, lastSynced: getLastSynced(), connected: isConnected() }),
  };
})();
