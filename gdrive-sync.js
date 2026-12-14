/* ================================================================
   GOOGLE DRIVE SYNC & PWA (gdrive-sync.js)
   • Đồng bộ 2 chiều dữ liệu (memoflash_data.json) + ảnh ghi chú (img_<id>)
     vào thư mục ẩn appDataFolder của Google Drive cá nhân.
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
  const CONFLICT_BACKUP_NAME = 'memoflash_conflict_backup.json';
  const DEFAULT_WEB_URL = 'https://omanthuswine.github.io/memoflash/';
  const DEFAULT_CLIENT_ID = '571742695494-esimpffld3k7t0j1510bj8sieqqr0rgb.apps.googleusercontent.com';

  let statusState = 'idle'; // idle | ok | syncing | expired | conflict | offline | error
  let statusDetail = '';
  let syncInProgress = false;
  let syncQueued = false;
  let pushTimer = 0;
  let lastAutoSyncAt = 0;
  let deferredInstallPrompt = null;
  let gisPromise = null;
  let tokenClient = null;
  let tokenClientId = '';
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
    return new Promise((resolve, reject) => {
      const finish = resp => {
        if (resp?.error) {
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
        resolve(token);
      };

      if (!tokenClient || tokenClientId !== cid) {
        tokenClientId = cid;
        tokenClient = window.google.accounts.oauth2.initTokenClient({
          client_id: cid,
          scope: SCOPE,
          callback: finish,
          error_callback: err => {
            if (interactive) reject(new Error(err?.message || 'Đăng nhập Google bị hủy hoặc bị chặn'));
            else resolve('');
          },
        });
      } else {
        tokenClient.callback = finish;
      }
      tokenClient.requestAccessToken({ prompt: interactive ? 'select_account' : '' });
    });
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
      statusDetail = 'Phiên đăng nhập Google đã hết hạn — bấm Đăng nhập lại';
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
    let conflictBackupId = '';
    const nextImgMap = new Map();
    for (const f of files) {
      if (f.name === DATA_FILENAME) {
        if (!dataFile || String(f.modifiedTime) > String(dataFile.modifiedTime)) dataFile = f;
      } else if (f.name === CONFLICT_BACKUP_NAME) {
        conflictBackupId = f.id;
      } else if (f.name && f.name.startsWith('img_')) {
        const id = f.name.slice(4);
        if (/^[a-f0-9]{32}$/.test(id)) nextImgMap.set(id, f.id);
      }
    }
    dataFileId = dataFile?.id || '';
    imageFileMap = nextImgMap;
    return { dataFile, conflictBackupId, imageMap: nextImgMap };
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

  async function downloadRemoteDB(fileId) {
    const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`);
    if (!res.ok) throw new Error(`Drive download HTTP ${res.status}`);
    const text = await res.text();
    const parsed = JSON.parse(text);
    if (!parsed || !Array.isArray(parsed.decks) || !Array.isArray(parsed.cards)) {
      throw new Error('Dữ liệu trên Google Drive không hợp lệ');
    }
    return parsed;
  }

  async function pushLocalDB(dbObj, existingId) {
    if (!dbObj._lastSaved) dbObj._lastSaved = Date.now();
    const blob = new Blob([JSON.stringify(dbObj)], { type: 'application/json' });
    const uploaded = await uploadMultipart(existingId || dataFileId, DATA_FILENAME, 'application/json', blob);
    if (uploaded?.id) dataFileId = uploaded.id;
    await syncMissingImages(dbObj);
    setLastSynced(dbObj._lastSaved);
    return Number(dbObj._lastSaved);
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
      const token = getValidToken() || await requestAccessToken(interactive);
      if (!token) {
        statusState = getClientId() ? 'expired' : 'idle';
        statusDetail = lsGet(LS_CONNECTED) === '1'
          ? 'Cần bấm Đăng nhập Google để tiếp tục đồng bộ'
          : 'Chưa đăng nhập Google';
        renderUI();
        return false;
      }

      const curTokenObj = readTokenObj();
      if (!curTokenObj?.email) await fetchUserEmail();

      const { dataFile, conflictBackupId } = await listAppDataFiles();
      const dbObj = b.getDB();
      const localTs = Number(dbObj?._lastSaved) || 0;
      const lastSynced = getLastSynced();

      if (!dataFile) {
        if (b.hasAnyData(dbObj)) {
          await pushLocalDB(dbObj, '');
          statusState = 'ok';
          statusDetail = 'Đã tải dữ liệu lên Google Drive';
          if (interactive && typeof showToast === 'function') showToast('☁️ Đã đẩy dữ liệu lên Google Drive!', 'success');
        } else {
          setLastSynced(Date.now());
          statusState = 'ok';
          statusDetail = 'Đã kết nối Google Drive (chưa có dữ liệu)';
        }
        renderUI();
        return true;
      }

      const remote = await downloadRemoteDB(dataFile.id);
      const remoteTs = Number(remote?._lastSaved) || 0;
      const localHas = b.hasAnyData(dbObj);
      const remoteHas = b.hasAnyData(remote);

      if ((!localHas && remoteHas) || (remoteTs > localTs && localTs <= lastSynced)) {
        b.applyCloudDB(remote);
        setLastSynced(remoteTs || Date.now());
        statusState = 'ok';
        statusDetail = 'Đã tải bản mới nhất từ Google Drive';
        if (typeof showToast === 'function') showToast('☁️ Đã đồng bộ dữ liệu mới từ Google Drive!', 'success');
      } else if (localTs > remoteTs && remoteTs <= lastSynced) {
        await pushLocalDB(dbObj, dataFile.id);
        statusState = 'ok';
        statusDetail = 'Đã đẩy thay đổi lên Google Drive';
        if (interactive && typeof showToast === 'function') showToast('☁️ Đã đồng bộ lên Google Drive!', 'success');
      } else if (localTs === remoteTs) {
        await syncMissingImages(dbObj);
        setLastSynced(remoteTs || localTs || Date.now());
        statusState = 'ok';
        statusDetail = 'Đã đồng bộ';
        if (interactive && typeof showToast === 'function') showToast('✅ Dữ liệu đã đồng bộ mới nhất', 'success');
      } else {
        // Cả 2 máy đều sửa kể từ lần đồng bộ gần nhất
        if (!interactive) {
          statusState = 'conflict';
          statusDetail = 'Xung đột dữ liệu PC ↔ Tablet — bấm "Đồng bộ ngay" để chọn bản giữ lại';
          if (typeof showToast === 'function') {
            showToast('⚠️ Dữ liệu trên máy này và Google Drive đều có thay đổi mới. Vào Cài đặt → Đồng bộ ngay để chọn.', 'warning');
          }
          renderUI();
          return false;
        }
        const remoteDate = remoteTs ? new Date(remoteTs).toLocaleString('vi-VN') : 'không rõ';
        const localDate = localTs ? new Date(localTs).toLocaleString('vi-VN') : 'không rõ';
        const keepLocal = typeof showConfirm === 'function'
          ? await showConfirm(
              'Chọn dữ liệu đồng bộ',
              `Cả máy này (${localDate}) và Google Drive (${remoteDate}) đều có thay đổi mới.\n\n• Bấm "Xác nhận" để GIỮ bản trên máy này (bản Drive sẽ được sao lưu dự phòng).\n• Bấm "Hủy" để TẢI bản từ Google Drive về máy này.`
            )
          : localTs >= remoteTs;
        if (keepLocal) {
          const bakBlob = new Blob([JSON.stringify(remote)], { type: 'application/json' });
          await uploadMultipart(conflictBackupId, CONFLICT_BACKUP_NAME, 'application/json', bakBlob).catch(() => {});
          await pushLocalDB(dbObj, dataFile.id);
          statusState = 'ok';
          statusDetail = 'Đã giữ bản trên máy này và đồng bộ lên Drive';
          if (typeof showToast === 'function') showToast('☁️ Đã giữ bản máy này và đẩy lên Google Drive!', 'success');
        } else {
          b.applyCloudDB(remote);
          setLastSynced(remoteTs || Date.now());
          statusState = 'ok';
          statusDetail = 'Đã tải bản từ Google Drive về máy này';
          if (typeof showToast === 'function') showToast('☁️ Đã cập nhật dữ liệu từ Google Drive!', 'success');
        }
      }

      lastAutoSyncAt = Date.now();
      renderUI();
      return true;
    } catch (e) {
      if (e?.message !== 'AUTH_EXPIRED') {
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
        : (statusState === 'conflict' || statusState === 'expired' || statusState === 'offline') ? 'warn'
        : statusState === 'error' ? 'error'
        : 'idle';
      badge.className = `gdrive-status ${cls}`;
      badge.textContent = statusState === 'syncing' ? '🔄 Đang đồng bộ…'
        : statusState === 'conflict' ? '⚠️ Cần chọn bản đồng bộ'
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
      syncBtn.classList.toggle('hidden', !connected && statusState !== 'conflict');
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
          : (statusState === 'conflict' || statusState === 'expired' || statusState === 'offline') ? 'var(--accent-orange)'
          : statusState === 'error' ? 'var(--danger)'
          : connected ? 'var(--accent-green)'
          : 'var(--text-3)';
      }
      if (text) {
        text.textContent = statusState === 'syncing' ? 'Đang đồng bộ…'
          : statusState === 'conflict' ? 'Cần xử lý xung đột'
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
    $('cloudSyncPill')?.addEventListener('click', () => {
      if (isConnected()) syncNow(true);
      else if (typeof navigateTo === 'function') navigateTo('settings');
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

    // Chờ initServerSync() ổn định rồi mới tự động đồng bộ Drive
    if (getClientId() && lsGet(LS_CONNECTED) === '1') {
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
