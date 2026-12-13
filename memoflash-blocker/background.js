const STATE_KEY = 'memoflash_block_state';
const SERVER_API = 'http://localhost:7823/api/focus-block';
const ALARM_POLL = 'mf_poll';
const ALARM_END = 'mf_end';

function normalizeDomain(raw) {
  let s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^[a-z]+:\/\//, '').split(/[/?#]/)[0].split(':')[0].replace(/^www\./, '').replace(/\.$/, '');
  if (!s || s === 'localhost' || s === '127.0.0.1') return '';
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s)) return '';
  return s;
}

function hostMatchesDomain(hostname, domain) {
  const h = String(hostname || '').toLowerCase().replace(/^www\./, '');
  return h === domain || h.endsWith('.' + domain);
}

async function applyBlockState(nextState) {
  const rawDomains = Array.isArray(nextState?.domains) ? nextState.domains : [];
  const domains = [...new Set(rawDomains.map(normalizeDomain).filter(Boolean))].slice(0, 50);
  const paused = Boolean(nextState?.paused);
  const strict = Boolean(nextState?.strict);
  const endsAt = Number(nextState?.endsAt) || 0;
  const remainingMs = Math.max(0, Number(nextState?.remainingMs) || 0);
  const expired = !paused && endsAt > 0 && Date.now() > endsAt + 15000;
  const active = Boolean(nextState?.active) && domains.length > 0 && !expired;

  const state = {
    active,
    paused: active && paused,
    strict: active && strict,
    domains,
    blockOpenTabs: nextState?.blockOpenTabs !== false,
    label: String(nextState?.label || '').slice(0, 60),
    mode: String(nextState?.mode || 'pomodoro'),
    phase: String(nextState?.phase || 'focus'),
    endsAt,
    remainingMs,
    updatedAt: Number(nextState?.updatedAt) || Date.now(),
  };

  const prevWrap = await chrome.storage.local.get(STATE_KEY);
  const wasActive = Boolean(prevWrap[STATE_KEY]?.active);

  await chrome.storage.local.set({ [STATE_KEY]: state });

  // Cập nhật declarativeNetRequest rules
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.map(r => r.id);
  const addRules = active
    ? domains.map((d, i) => ({
        id: i + 1,
        priority: 1,
        action: {
          type: 'redirect',
          redirect: { extensionPath: `/blocked.html?site=${encodeURIComponent(d)}` },
        },
        condition: {
          requestDomains: [d],
          resourceTypes: ['main_frame'],
        },
      }))
    : [];

  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });

  // Badge trên thanh công cụ trình duyệt
  const badgeText = active ? (state.paused ? 'HOLD' : state.strict ? 'LOCK' : 'ON') : '';
  await chrome.action.setBadgeText({ text: badgeText });
  if (active) {
    await chrome.action.setBadgeBackgroundColor({ color: state.strict ? '#f59e0b' : '#7c6ff7' });
  }

  // Quản lý alarms an toàn
  await chrome.alarms.clear(ALARM_POLL);
  await chrome.alarms.clear(ALARM_END);
  if (active) {
    chrome.alarms.create(ALARM_POLL, { periodInMinutes: 1 });
    if (!state.paused && endsAt > Date.now()) {
      chrome.alarms.create(ALARM_END, { when: endsAt + 1000 });
    }
  }

  // Khi vừa chuyển sang trạng thái chặn → chuyển hướng luôn các tab gây xao nhãng đang mở sẵn
  if (!wasActive && active && state.blockOpenTabs) {
    try {
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        if (!tab.id || !tab.url || !/^https?:/i.test(tab.url)) continue;
        let host = '';
        try { host = new URL(tab.url).hostname; } catch { continue; }
        const matched = domains.find(d => hostMatchesDomain(host, d));
        if (matched) {
          const target = chrome.runtime.getURL(`blocked.html?site=${encodeURIComponent(matched)}&from=${encodeURIComponent(tab.url)}`);
          chrome.tabs.update(tab.id, { url: target }).catch(() => {});
        }
      }
    } catch {}
  }

  return state;
}

async function syncFromServer() {
  const prevWrap = await chrome.storage.local.get(STATE_KEY);
  const prev = prevWrap[STATE_KEY] || null;
  const keepStrictFallback = () => {
    if (!prev?.active || !prev?.strict) return false;
    if (prev.paused) return true;
    return prev.endsAt > 0 && Date.now() < prev.endsAt;
  };

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    const res = await fetch(SERVER_API, { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      // Server vừa khởi động lại (updatedAt === 0) trong khi phiên Pomodoro khóa vẫn đang còn giờ → giữ trạng thái khóa
      if (!data.updatedAt && keepStrictFallback()) {
        return prev;
      }
      return await applyBlockState(data);
    }
  } catch {}

  if (keepStrictFallback()) {
    chrome.alarms.create(ALARM_POLL, { periodInMinutes: 1 });
    if (!prev.paused && prev.endsAt > Date.now()) {
      chrome.alarms.create(ALARM_END, { when: prev.endsAt + 1000 });
    }
    return prev;
  }
  // Không kết nối được server (và không còn phiên Pomodoro khóa nào đang chạy) → tự mở khóa để không bị kẹt chặn
  return await applyBlockState({ active: false, domains: [], updatedAt: Date.now() });
}

async function focusMemoFlashTab() {
  try {
    const tabs = await chrome.tabs.query({ url: ['http://localhost:7823/*', 'http://127.0.0.1:7823/*'] });
    if (tabs.length) {
      const t = tabs[0];
      await chrome.tabs.update(t.id, { active: true });
      if (t.windowId) await chrome.windows.update(t.windowId, { focused: true });
      return;
    }
  } catch {}
  await chrome.tabs.create({ url: 'http://localhost:7823/' });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.type === 'SYNC_STATE') {
    applyBlockState(msg.payload).then(s => sendResponse({ ok: true, state: s }));
    return true;
  }
  if (msg.type === 'GET_STATE') {
    chrome.storage.local.get(STATE_KEY).then(d => sendResponse(d[STATE_KEY] || { active: false, domains: [] }));
    return true;
  }
  if (msg.type === 'SYNC_SERVER') {
    syncFromServer().then(s => sendResponse({ ok: true, state: s }));
    return true;
  }
  if (msg.type === 'FOCUS_MEMOFLASH') {
    focusMemoFlashTab().then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === ALARM_POLL || alarm.name === ALARM_END) {
    syncFromServer();
  }
});

chrome.tabs.onRemoved.addListener(async () => {
  const wrap = await chrome.storage.local.get(STATE_KEY);
  if (!wrap[STATE_KEY]?.active) return;
  const mfTabs = await chrome.tabs.query({ url: ['http://localhost:7823/*', 'http://127.0.0.1:7823/*'] });
  if (mfTabs.length === 0) {
    setTimeout(() => { syncFromServer(); }, 2500);
  }
});

chrome.runtime.onInstalled.addListener(() => { syncFromServer(); });
chrome.runtime.onStartup.addListener(() => { syncFromServer(); });
