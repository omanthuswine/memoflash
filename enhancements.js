/* ================================================================
   NÂNG CẤP TRẢI NGHIỆM (enhancements.js)
   • Command Palette (Ctrl+K): tìm nhanh deck, ghi chú, thẻ học, việc hôm nay & lệnh nhanh
   • Âm thanh tập trung ngoại tuyến (Web Audio API): mưa rơi, ồn nâu, gió rừng, sóng Alpha
   • Bảng màu chủ đạo (Accent presets) & Bảng phím tắt toàn cục (?)
   ================================================================ */
(() => {
  const $ = id => document.getElementById(id);
  const norm = s => (typeof searchKey === 'function' ? searchKey(s) : String(s || '').toLocaleLowerCase('vi'));
  const safeEsc = s => (typeof escHtml === 'function' ? escHtml(s) : String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));

  // ─────────────────────────── 1. Màu chủ đạo & Giao diện ───────────────────────────
  const ACCENT_KEY = 'memoflash_accent';
  const ACCENTS = {
    indigo:  { dark: ['#7c6ff7', '#8f84ff', 'rgba(124,111,247,0.28)'], light: ['#635bff', '#5248f0', 'rgba(99,91,255,0.22)'] },
    ocean:   { dark: ['#3b82f6', '#60a5fa', 'rgba(59,130,246,0.28)'],  light: ['#2563eb', '#1d4ed8', 'rgba(37,99,235,0.22)'] },
    emerald: { dark: ['#10b981', '#34d399', 'rgba(16,185,129,0.28)'],  light: ['#059669', '#047857', 'rgba(5,150,105,0.22)'] },
    sunset:  { dark: ['#f97316', '#fb923c', 'rgba(249,115,22,0.28)'],  light: ['#ea580c', '#c2410c', 'rgba(234,88,12,0.22)'] },
    sakura:  { dark: ['#ec4899', '#f472b6', 'rgba(236,72,153,0.28)'],  light: ['#db2777', '#be185d', 'rgba(219,39,119,0.22)'] },
  };

  function applyAccent(name = localStorage.getItem(ACCENT_KEY) || 'indigo') {
    const key = ACCENTS[name] ? name : 'indigo';
    const isLight = document.documentElement.dataset.theme === 'light';
    const [primary, hover, glow] = ACCENTS[key][isLight ? 'light' : 'dark'];
    const root = document.documentElement.style;
    root.setProperty('--primary', primary);
    root.setProperty('--primary-hover', hover);
    root.setProperty('--primary-glow', glow);
    try { localStorage.setItem(ACCENT_KEY, key); } catch {}
    document.querySelectorAll('#accentColorPicker .accent-swatch').forEach(b => {
      b.classList.toggle('active', b.dataset.accent === key);
    });
    return key;
  }

  function syncSettingsThemeUI() {
    const cur = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    document.querySelectorAll('#settingsThemeGroup [data-set-theme]').forEach(b => {
      b.classList.toggle('active', b.dataset.setTheme === cur);
    });
  }

  applyAccent();
  syncSettingsThemeUI();
  document.addEventListener('memoflash:theme', () => {
    applyAccent();
    syncSettingsThemeUI();
  });
  $('accentColorPicker')?.addEventListener('click', e => {
    const b = e.target.closest('[data-accent]');
    if (!b) return;
    applyAccent(b.dataset.accent);
  });
  $('settingsThemeGroup')?.addEventListener('click', e => {
    const b = e.target.closest('[data-set-theme]');
    if (!b || typeof window.memoApplyTheme !== 'function') return;
    window.memoApplyTheme(b.dataset.setTheme);
  });

  // ─────────────────────────── 2. Âm thanh tập trung ngoại tuyến ───────────────────────────
  const VOL_KEY = 'memoflash_ambient_vol';
  const TRACK_META = {
    rain:  { label: 'Mưa rơi',    icon: '🌧️', gain: 0.34 },
    brown: { label: 'Ồn nâu',     icon: '🌊', gain: 0.42 },
    wind:  { label: 'Gió rừng',   icon: '🍃', gain: 0.32 },
    alpha: { label: 'Sóng Alpha', icon: '🧠', gain: 0.08 },
  };
  let ctx = null;
  let masterGain = null;
  let masterVol = Math.min(1, Math.max(0.05, (Number(localStorage.getItem(VOL_KEY)) || 45) / 100));
  const activeTracks = new Map(); // name -> { gainNode, stopNodes: [] }

  function ensureAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    if (!ctx) {
      ctx = new AC();
      masterGain = ctx.createGain();
      masterGain.gain.value = masterVol;
      masterGain.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return true;
  }

  function createNoiseBuffer(kind) {
    const len = ctx.sampleRate * 3;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const out = buf.getChannelData(0);
    if (kind === 'brown') {
      let last = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        last = (last + 0.02 * w) / 1.02;
        out[i] = last * 3.2;
      }
      // Làm mượt điểm nối lặp 3 giây
      for (let i = 0; i < 400; i++) {
        const t = i / 400;
        out[i] = out[i] * t + out[len - 400 + i] * (1 - t);
      }
    } else {
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856;
        b4 = 0.55000 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.0168980;
        out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      }
    }
    return buf;
  }

  function startTrack(name) {
    if (!TRACK_META[name] || activeTracks.has(name)) return;
    if (!ensureAudio()) {
      if (typeof showToast === 'function') showToast('Trình duyệt không hỗ trợ Web Audio', 'warning');
      return;
    }
    const trackGain = ctx.createGain();
    const t0 = ctx.currentTime;
    trackGain.gain.setValueAtTime(0.0001, t0);
    trackGain.gain.linearRampToValueAtTime(TRACK_META[name].gain, t0 + 0.25);
    trackGain.connect(masterGain);

    const stopNodes = [];
    if (name === 'alpha') {
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 340;
      lpf.connect(trackGain);
      [200, 210].forEach(freq => {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = freq;
        osc.connect(lpf);
        osc.start();
        stopNodes.push(osc);
      });
    } else {
      const src = ctx.createBufferSource();
      src.buffer = createNoiseBuffer(name === 'brown' ? 'brown' : 'pink');
      src.loop = true;

      const filter = ctx.createBiquadFilter();
      if (name === 'rain') {
        filter.type = 'lowpass';
        filter.frequency.value = 1150;
        const modGain = ctx.createGain();
        modGain.gain.value = 1;
        const lfo = ctx.createOscillator();
        const lfoDepth = ctx.createGain();
        lfo.frequency.value = 0.38;
        lfoDepth.gain.value = 0.12;
        lfo.connect(lfoDepth).connect(modGain.gain);
        src.connect(filter).connect(modGain).connect(trackGain);
        lfo.start();
        stopNodes.push(lfo);
      } else if (name === 'brown') {
        filter.type = 'lowpass';
        filter.frequency.value = 320;
        src.connect(filter).connect(trackGain);
      } else {
        // wind
        filter.type = 'bandpass';
        filter.frequency.value = 420;
        filter.Q.value = 1.6;
        const lfo = ctx.createOscillator();
        const lfoDepth = ctx.createGain();
        lfo.frequency.value = 0.11;
        lfoDepth.gain.value = 160;
        lfo.connect(lfoDepth).connect(filter.frequency);
        src.connect(filter).connect(trackGain);
        lfo.start();
        stopNodes.push(lfo);
      }
      src.start();
      stopNodes.push(src);
    }

    activeTracks.set(name, { gainNode: trackGain, stopNodes });
    syncAmbientUI();
  }

  function stopTrack(name) {
    const tr = activeTracks.get(name);
    if (!tr) return;
    activeTracks.delete(name);
    if (ctx) {
      const t0 = ctx.currentTime;
      try {
        tr.gainNode.gain.cancelScheduledValues(t0);
        tr.gainNode.gain.setValueAtTime(tr.gainNode.gain.value, t0);
        tr.gainNode.gain.linearRampToValueAtTime(0.0001, t0 + 0.22);
      } catch {}
      setTimeout(() => {
        tr.stopNodes.forEach(n => { try { n.stop(); n.disconnect(); } catch {} });
        try { tr.gainNode.disconnect(); } catch {}
      }, 260);
    }
    syncAmbientUI();
  }

  function toggleTrack(name) {
    if (activeTracks.has(name)) stopTrack(name);
    else startTrack(name);
    return activeTracks.has(name);
  }

  function stopAllTracks() {
    [...activeTracks.keys()].forEach(stopTrack);
  }

  function setVolume(pct) {
    const val = Math.min(100, Math.max(5, Math.round(Number(pct) || 45)));
    masterVol = val / 100;
    try { localStorage.setItem(VOL_KEY, String(val)); } catch {}
    if (masterGain && ctx) masterGain.gain.setTargetAtTime(masterVol, ctx.currentTime, 0.04);
    if ($('ambientVolSlider')) $('ambientVolSlider').value = String(val);
    if ($('ambientVolVal')) $('ambientVolVal').textContent = `${val}%`;
  }

  function syncAmbientUI() {
    const names = [...activeTracks.keys()];
    document.querySelectorAll('#ambientGrid [data-sound]').forEach(btn => {
      btn.classList.toggle('active', activeTracks.has(btn.dataset.sound));
    });
    $('ambientStopAllBtn')?.classList.toggle('hidden', names.length === 0);
    const mini = $('ambientMini');
    if (mini) {
      mini.classList.toggle('hidden', names.length === 0);
      const lbl = $('ambientMiniLabel');
      if (lbl) {
        lbl.textContent = names.length === 1
          ? TRACK_META[names[0]].label
          : `${names.length} âm thanh`;
      }
    }
  }

  setVolume(Math.round(masterVol * 100));
  syncAmbientUI();

  $('ambientGrid')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-sound]');
    if (btn) toggleTrack(btn.dataset.sound);
  });
  $('ambientStopAllBtn')?.addEventListener('click', stopAllTracks);
  $('ambientVolSlider')?.addEventListener('input', e => setVolume(e.target.value));
  $('ambientMini')?.addEventListener('click', e => {
    if (e.target.closest('#ambientMiniStop')) { stopAllTracks(); return; }
    if (typeof navigateTo === 'function') navigateTo('focus');
  });
  $('ambientMini')?.addEventListener('keydown', e => {
    if (e.key === 'Enter' && typeof navigateTo === 'function') navigateTo('focus');
  });

  window.ambientApi = {
    toggle: toggleTrack,
    start: startTrack,
    stop: stopTrack,
    stopAll: stopAllTracks,
    setVolume,
    getActive: () => [...activeTracks.keys()],
  };

  // ─────────────────────────── 3. Command Palette (Ctrl + K) ───────────────────────────
  let cmdSel = 0;
  let cmdItems = [];

  function buildCmdItems(query) {
    const q = norm(query).trim();
    const out = [];
    const pushIfMatch = (group, item) => {
      const hay = norm(`${item.title} ${item.sub || ''} ${item.keys || ''}`);
      if (!q || hay.includes(q)) out.push({ group, ...item });
    };

    // Hành động nhanh
    const timerRunning = !!window.focusApi?.timer?.running;
    pushIfMatch('⚡ Hành động nhanh', {
      icon: timerRunning ? '⏸' : '▶',
      title: timerRunning ? 'Tạm dừng đồng hồ tập trung' : 'Bắt đầu bấm giờ tập trung',
      sub: 'Góc học tập',
      run: () => { window.focusApi?.toggle?.(); if (typeof navigateTo === 'function') navigateTo('focus'); },
    });
    pushIfMatch('⚡ Hành động nhanh', {
      icon: '📚',
      title: 'Tạo Deck mới',
      sub: 'Flashcard',
      run: () => { if (typeof openDeckModal === 'function') openDeckModal(); },
    });
    pushIfMatch('⚡ Hành động nhanh', {
      icon: '📝',
      title: 'Tạo ghi chú mới',
      sub: 'Ghi chú & Sổ tay',
      run: () => { if (typeof navigateTo === 'function') navigateTo('notes'); if (typeof createNote === 'function') createNote(); },
    });
    const isLight = document.documentElement.dataset.theme === 'light';
    pushIfMatch('⚡ Hành động nhanh', {
      icon: isLight ? '🌙' : '☀️',
      title: isLight ? 'Chuyển sang giao diện Tối' : 'Chuyển sang giao diện Sáng',
      sub: 'Giao diện',
      run: () => window.memoApplyTheme?.(isLight ? 'dark' : 'light'),
    });
    pushIfMatch('⚡ Hành động nhanh', {
      icon: '🌧️',
      title: activeTracks.has('rain') ? 'Tắt tiếng Mưa rơi' : 'Bật tiếng Mưa rơi khi học',
      sub: 'Âm thanh tập trung',
      run: () => toggleTrack('rain'),
    });
    pushIfMatch('⚡ Hành động nhanh', {
      icon: '🌊',
      title: activeTracks.has('brown') ? 'Tắt tiếng Ồn nâu' : 'Bật tiếng Ồn nâu (Brown Noise)',
      sub: 'Âm thanh tập trung',
      run: () => toggleTrack('brown'),
    });
    pushIfMatch('⚡ Hành động nhanh', {
      icon: '⌨️',
      title: 'Xem bảng phím tắt',
      sub: 'Phím ?',
      run: () => openShortcutsModal(),
    });

    // Chuyển trang
    const views = [
      ['home', '🏠', 'Trang chủ', 'Alt+1'],
      ['study', '🧠', 'Học ngay', 'Alt+2'],
      ['focus', '⏱️', 'Góc học tập', 'Alt+3'],
      ['decks', '📚', 'Thư viện Deck', 'Alt+4'],
      ['notes', '📝', 'Ghi chú & Sổ tay', 'Alt+5'],
      ['money', '💰', 'Chi tiêu', 'Alt+6'],
      ['settings', '⚙️', 'Cài đặt', 'Alt+7'],
      ['timetable', '📅', 'Thời khóa biểu', 'Alt+8'],
    ];
    views.forEach(([v, icon, title, hint]) => {
      pushIfMatch('🧭 Chuyển trang', {
        icon, title, sub: hint, keys: v,
        run: () => { if (typeof navigateTo === 'function') navigateTo(v); },
      });
    });

    // Decks
    const data = typeof db !== 'undefined' && db ? db : { decks: [], notes: [], cards: [], focus: {} };
    let deckCount = 0;
    for (const d of (data.decks || [])) {
      if (deckCount >= 6) break;
      const hay = norm(`${d.name} ${d.desc || ''}`);
      if (!q || hay.includes(q)) {
        deckCount++;
        out.push({
          group: '📚 Bộ thẻ (Decks)',
          icon: d.emoji || '📚',
          title: d.name,
          sub: d.desc || 'Mở chi tiết bộ thẻ',
          run: () => {
            if (typeof navigateTo === 'function') navigateTo('decks');
            if (typeof openDeckDetail === 'function') openDeckDetail(d.id);
          },
        });
      }
    }

    // Notes
    let noteCount = 0;
    const sortedNotes = [...(data.notes || [])].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || new Date(b.updatedAt) - new Date(a.updatedAt));
    for (const n of sortedNotes) {
      if (noteCount >= 6) break;
      const preview = typeof getNoteFullText === 'function' ? getNoteFullText(n) : '';
      const hay = norm(`${n.title || ''} ${preview}`);
      if (!q || hay.includes(q)) {
        noteCount++;
        out.push({
          group: '📝 Ghi chú',
          icon: n.pinned ? '📌' : '📝',
          title: n.title || 'Chưa có tiêu đề',
          sub: preview.slice(0, 60) || 'Ghi chú trống',
          run: () => { if (typeof window.memoOpenNote === 'function') window.memoOpenNote(n.id); },
        });
      }
    }

    // Cards (chỉ tìm khi gõ từ 2 ký tự để giữ danh sách gọn)
    if (q.length >= 2) {
      let cardCount = 0;
      const deckMap = new Map((data.decks || []).map(d => [d.id, d]));
      for (const c of (data.cards || [])) {
        if (cardCount >= 6) break;
        const hay = norm(`${c.front || ''} ${c.back || ''} ${c.example || ''}`);
        if (hay.includes(q)) {
          cardCount++;
          const dk = deckMap.get(c.deckId);
          out.push({
            group: '🃏 Thẻ học',
            icon: c.starred ? '⭐' : '🃏',
            title: c.front || '(trống)',
            sub: `${dk ? dk.name + ' · ' : ''}${c.back || ''}`.slice(0, 70),
            run: () => {
              if (typeof openDeckDetail === 'function') {
                openDeckDetail(c.deckId);
                const inp = $('cardSearchInput');
                if (inp) {
                  inp.value = query.trim();
                  if (typeof renderCardList === 'function') renderCardList(c.deckId, query.trim());
                }
              }
            },
          });
        }
      }
    }

    // Kế hoạch hôm nay
    const tasks = window.focusPlanApi?.getTodayTasks?.().filter(t => !t.done) || [];
    let taskCount = 0;
    for (const t of tasks) {
      if (taskCount >= 4) break;
      const hay = norm(`${t.text} ${t.subject || ''}`);
      if (!q || hay.includes(q)) {
        taskCount++;
        out.push({
          group: '🗓️ Kế hoạch hôm nay',
          icon: '☑️',
          title: t.text,
          sub: t.subject || 'Việc hôm nay',
          run: () => { if (typeof navigateTo === 'function') navigateTo('focus'); },
        });
      }
    }

    return out;
  }

  function renderCmdList() {
    const listEl = $('cmdPaletteList');
    if (!listEl) return;
    cmdItems = buildCmdItems($('cmdPaletteInput')?.value || '');
    if (cmdSel >= cmdItems.length) cmdSel = Math.max(0, cmdItems.length - 1);
    if (!cmdItems.length) {
      listEl.innerHTML = '<div class="cmd-empty">Không tìm thấy kết quả phù hợp.</div>';
      return;
    }
    let html = '', lastGroup = '';
    cmdItems.forEach((it, idx) => {
      if (it.group !== lastGroup) {
        lastGroup = it.group;
        html += `<div class="cmd-group">${safeEsc(lastGroup)}</div>`;
      }
      html += `<button type="button" class="cmd-item${idx === cmdSel ? ' selected' : ''}" data-cmd-idx="${idx}">
        <span class="cmd-item-ico">${safeEsc(it.icon)}</span>
        <span class="cmd-item-main">
          <b>${safeEsc(it.title)}</b>
          ${it.sub ? `<small>${safeEsc(it.sub)}</small>` : ''}
        </span>
      </button>`;
    });
    listEl.innerHTML = html;
    listEl.querySelector('.cmd-item.selected')?.scrollIntoView({ block: 'nearest' });
  }

  function openCmdPalette() {
    const modal = $('cmdPaletteModal');
    if (!modal) return;
    modal.classList.remove('hidden');
    cmdSel = 0;
    if ($('cmdPaletteInput')) {
      $('cmdPaletteInput').value = '';
      renderCmdList();
      setTimeout(() => $('cmdPaletteInput')?.focus(), 10);
    }
  }

  function closeCmdPalette() {
    $('cmdPaletteModal')?.classList.add('hidden');
  }

  function execCmd(idx) {
    const it = cmdItems[idx];
    if (!it) return;
    closeCmdPalette();
    it.run();
  }

  $('cmdPaletteTrigger')?.addEventListener('click', openCmdPalette);
  $('cmdPaletteInput')?.addEventListener('input', () => { cmdSel = 0; renderCmdList(); });
  $('cmdPaletteInput')?.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (cmdItems.length) { cmdSel = (cmdSel + 1) % cmdItems.length; renderCmdList(); }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (cmdItems.length) { cmdSel = (cmdSel - 1 + cmdItems.length) % cmdItems.length; renderCmdList(); }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      execCmd(cmdSel);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeCmdPalette();
    }
  });
  $('cmdPaletteList')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-cmd-idx]');
    if (btn) execCmd(Number(btn.dataset.cmdIdx));
  });
  $('cmdPaletteModal')?.addEventListener('click', e => {
    if (e.target === $('cmdPaletteModal')) closeCmdPalette();
  });

  // ─────────────────────────── 4. Bảng phím tắt toàn cục (?) ───────────────────────────
  function openShortcutsModal() {
    const m = $('appShortcutsModal');
    if (!m) return;
    if (typeof openModal === 'function') openModal('appShortcutsModal');
    else m.classList.remove('hidden');
  }
  function closeShortcutsModal() {
    const m = $('appShortcutsModal');
    if (!m) return;
    if (typeof closeModal === 'function') closeModal('appShortcutsModal');
    else m.classList.add('hidden');
  }
  $('openShortcutsBtn')?.addEventListener('click', openShortcutsModal);
  $('appShortcutsModalClose')?.addEventListener('click', closeShortcutsModal);
  $('appShortcutsModal')?.addEventListener('click', e => {
    if (e.target === $('appShortcutsModal')) closeShortcutsModal();
  });

  // Phím tắt toàn cục: Ctrl+K, ? và Esc
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      const modal = $('cmdPaletteModal');
      if (modal && !modal.classList.contains('hidden')) closeCmdPalette();
      else openCmdPalette();
      return;
    }
    if (e.key === 'Escape') {
      if ($('cmdPaletteModal') && !$('cmdPaletteModal').classList.contains('hidden')) {
        e.preventDefault();
        closeCmdPalette();
        return;
      }
      if ($('appShortcutsModal') && !$('appShortcutsModal').classList.contains('hidden')) {
        e.preventDefault();
        closeShortcutsModal();
      }
      return;
    }
    if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('.modal-overlay:not(.hidden)')) return;
      if ($('cmdPaletteModal') && !$('cmdPaletteModal').classList.contains('hidden')) return;
      e.preventDefault();
      openShortcutsModal();
    }
  });

  window.cmdPaletteApi = {
    open: openCmdPalette,
    close: closeCmdPalette,
    buildItems: buildCmdItems,
    applyAccent,
  };
})();
