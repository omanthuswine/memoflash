/* ================================================================
   HỆ THỐNG GHI CHÚ KHOA HỌC – KIỂU WINDOWS EXPLORER (notes-organizer.js)
   • Cây thư mục + file ghi chú lồng nhau trực quan như Windows Explorer
   • Kéo-thả cả Ghi chú lẫn Thư mục con để sắp xếp lại (chống vòng lặp)
   • Bộ lọc nhanh (Cây thư mục / Đã ghim / Cần ôn / Viết tay), #Tag & Sắp xếp
   • Đường dẫn Breadcrumb, Mẫu ghi chú (Cornell, Bài giảng, Tuần, Viết tay), Mục lục H1–H3
   ================================================================ */
(() => {
  const $ = id => document.getElementById(id);
  const TREE_OPEN_KEY = 'memoflash_note_tree_open';
  const SORT_KEY = 'memoflash_note_sort';
  const UNFILED_NODE = '__unfiled__';

  let smartFilter = 'all'; // all (Explorer Tree) | pinned | due | ink
  let activeFolderId = '';  // thư mục đang chọn làm nơi tạo ghi chú mới / lọc
  let activeTag = '';
  let sortMode = (() => { try { return localStorage.getItem(SORT_KEY) || 'updated'; } catch { return 'updated'; } })();
  let outlineOpen = false;
  let openFolders = (() => {
    try {
      const arr = JSON.parse(localStorage.getItem(TREE_OPEN_KEY) || 'null');
      return new Set(Array.isArray(arr) ? arr : [UNFILED_NODE]);
    } catch { return new Set([UNFILED_NODE]); }
  })();

  const saveOpenFolders = () => {
    try { localStorage.setItem(TREE_OPEN_KEY, JSON.stringify([...openFolders])); } catch {}
  };

  const bridge = () => window.notesCoreBridge;
  const esc = s => (typeof escHtml === 'function' ? escHtml(String(s ?? '')) : String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])));
  const keyNorm = s => (typeof searchKey === 'function' ? searchKey(s) : String(s || '').toLowerCase());

  function normTag(raw) {
    return String(raw || '').trim().replace(/^#+/, '').replace(/\s+/g, '-').slice(0, 32);
  }

  function hasInkContent(note) {
    const hasUnified = Boolean(note?.ink && ((note.ink.strokes?.length || 0) > 0 || (note.ink.texts?.length || 0) > 0));
    const hasLegacy = Array.isArray(note?.inkPages) && note.inkPages.some(p => (p.strokes?.length || 0) > 0 || (p.texts?.length || 0) > 0);
    return hasUnified || hasLegacy;
  }

  function countForFolderTree(folderId) {
    const b = bridge();
    if (!b || !db?.notes) return 0;
    const ids = new Set(b.getDescendantFolderIds(folderId));
    return db.notes.filter(n => ids.has(n.folderId)).length;
  }

  function folderPath(folderId) {
    const out = [];
    const seen = new Set();
    let cur = (db?.folders || []).find(f => f.id === folderId);
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      out.unshift(cur);
      cur = cur.parentId ? db.folders.find(f => f.id === cur.parentId) : null;
    }
    return out;
  }

  function sortNotes(arr) {
    const b = bridge();
    return [...arr].sort((a, bNote) => {
      const pinDiff = (bNote.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      if (pinDiff) return pinDiff;
      if (sortMode === 'title') return String(a.title || '').localeCompare(String(bNote.title || ''), 'vi');
      if (sortMode === 'created') return new Date(bNote.createdAt || bNote.updatedAt || 0) - new Date(a.createdAt || a.updatedAt || 0);
      if (sortMode === 'due') {
        const dA = b?.isNoteDue?.(a) ? 0 : 1;
        const dB = b?.isNoteDue?.(bNote) ? 0 : 1;
        if (dA !== dB) return dA - dB;
      }
      return new Date(bNote.updatedAt || 0) - new Date(a.updatedAt || 0);
    });
  }

  function renderSmartNav() {
    const wrap = $('notesSmartNav');
    const b = bridge();
    if (!wrap || !db?.notes) return;
    const all = db.notes.length;
    const pinned = db.notes.filter(n => n.pinned).length;
    const due = db.notes.filter(n => b?.isNoteDue?.(n)).length;
    const ink = db.notes.filter(n => n.defaultMode === 'ink' || hasInkContent(n)).length;

    const items = [
      ['all', '📂 Cây thư mục', all],
      ['pinned', '📌 Ghim', pinned],
      ['due', '🔥 Cần ôn', due],
      ['ink', '✍️ Viết tay', ink],
    ];
    wrap.innerHTML = items.map(([k, label, cnt]) => {
      const active = smartFilter === k && !activeTag;
      return `<button type="button" class="ns-chip${active ? ' active' : ''}" data-smart="${k}"><span>${label}</span><b>${cnt}</b></button>`;
    }).join('');
  }

  function getAllTagCounts() {
    const map = new Map();
    (db?.notes || []).forEach(n => {
      if (!Array.isArray(n.tags)) return;
      n.tags.forEach(t => {
        const clean = normTag(t);
        if (clean) map.set(clean, (map.get(clean) || 0) + 1);
      });
    });
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'vi'));
  }

  function renderTagCloud() {
    const cloud = $('notesTagCloud');
    const dl = $('noteTagDatalist');
    const tags = getAllTagCounts();
    if (dl) dl.innerHTML = tags.map(([t]) => `<option value="${esc(t)}">`).join('');
    if (!cloud) return;
    if (!tags.length) {
      cloud.innerHTML = '';
      cloud.classList.add('hidden');
      return;
    }
    cloud.classList.remove('hidden');
    cloud.innerHTML = (activeTag ? `<button type="button" class="nt-chip clear" data-tag-filter="">✕ #${esc(activeTag)}</button>` : '')
      + tags.slice(0, 18).map(([t, cnt]) =>
        `<button type="button" class="nt-chip${activeTag === t ? ' active' : ''}" data-tag-filter="${esc(t)}">#${esc(t)} <small>${cnt}</small></button>`
      ).join('');
  }

  function renderSidebar() {
    renderSmartNav();
    renderTagCloud();
    const sortEl = $('notesSortSelect');
    if (sortEl) sortEl.value = sortMode;
    const expBtn = $('notesExpandAllBtn');
    if (expBtn) {
      const noteFlds = (db?.folders || []).filter(f => (bridge()?.isNoteFolder ? bridge().isNoteFolder(f) : true));
      const allOpen = noteFlds.length > 0 && noteFlds.every(f => openFolders.has(f.id));
      expBtn.textContent = allOpen ? '⊟' : '⊞';
      expBtn.title = allOpen ? 'Thu gọn tất cả thư mục' : 'Mở tất cả thư mục';
    }
  }

  function noteModeIcon(note) {
    const b = bridge();
    const hasInk = hasInkContent(note) || note.defaultMode === 'ink';
    const hasText = !!b?.getNoteFullText?.(note).trim() || !!note.content?.includes('<img');
    return hasInk && hasText ? '📑' : hasInk ? '✍️' : '📝';
  }

  function renderExplorerNoteRow(note, depth) {
    const b = bridge();
    const curId = b?.getActiveNoteId?.();
    const due = b?.isNoteDue?.(note);
    const modeIco = noteModeIcon(note);
    const tagsHtml = Array.isArray(note.tags) && note.tags.length
      ? note.tags.slice(0, 2).map(t => `<span class="ni-tag">#${esc(normTag(t))}</span>`).join('')
      : '';
    return `
      <div class="note-item exp-file-row${note.id === curId ? ' active' : ''}${note.pinned ? ' pinned' : ''}" data-note-id="${esc(note.id)}" draggable="true" style="--exp-depth:${depth}">
        <span class="exp-file-ico">${note.pinned ? '📌' : modeIco}</span>
        <span class="exp-file-name">${esc(note.title) || 'Chưa có tiêu đề'}</span>
        ${tagsHtml}
        ${due ? '<span class="note-item-due-badge" title="Cần ôn hôm nay">🔥</span>' : ''}
      </div>`;
  }

  function renderExplorerFolderNode(folder, depth, out) {
    const b = bridge();
    const isNoteFld = f => (b?.isNoteFolder ? b.isNoteFolder(f) : true);
    const childFolders = (db?.folders || [])
      .filter(f => (f.parentId || null) === folder.id && isNoteFld(f))
      .sort((a, bF) => String(a.name || '').localeCompare(String(bF.name || ''), 'vi'));
    const childNotes = sortNotes((db?.notes || []).filter(n => n.folderId === folder.id));
    const hasChildren = childFolders.length > 0 || childNotes.length > 0;
    const isOpen = openFolders.has(folder.id);
    const isActive = activeFolderId === folder.id;
    const totalCnt = countForFolderTree(folder.id);
    const ico = folder.emoji && folder.emoji !== '📁' ? folder.emoji : (isOpen ? '📂' : '📁');

    out.push(`
      <div class="exp-folder-row${isActive ? ' active' : ''}" data-drop-folder="${esc(folder.id)}" data-drag-folder="${esc(folder.id)}" draggable="true" style="--exp-depth:${depth}">
        <button type="button" class="nf-caret${hasChildren ? '' : ' empty'}" data-toggle-folder="${esc(folder.id)}" title="${isOpen ? 'Thu gọn' : 'Mở rộng'}">${hasChildren ? (isOpen ? '▾' : '▸') : '•'}</button>
        <button type="button" class="nf-pick" data-pick-folder="${esc(folder.id)}">
          <span class="nf-ico">${esc(ico)}</span>
          <span class="nf-name">${esc(folder.name)}</span>
          <span class="nf-cnt">${totalCnt}</span>
        </button>
        <span class="nf-ops">
          <button type="button" data-new-in-folder="${esc(folder.id)}" title="Tạo ghi chú trong thư mục này">＋📝</button>
          <button type="button" data-sub-folder="${esc(folder.id)}" title="Tạo thư mục con">＋📁</button>
          <button type="button" data-edit-folder="${esc(folder.id)}" title="Đổi tên / sửa thư mục">✎</button>
          <button type="button" data-del-folder="${esc(folder.id)}" title="Xóa thư mục">🗑️</button>
        </span>
      </div>`);

    if (isOpen && hasChildren) {
      out.push(`<div class="exp-children" style="--exp-depth:${depth}">`);
      for (const cf of childFolders) renderExplorerFolderNode(cf, depth + 1, out);
      for (const n of childNotes) out.push(renderExplorerNoteRow(n, depth + 1));
      out.push('</div>');
    }
  }

  function renderExplorerTree() {
    const b = bridge();
    const isNoteFld = f => (b?.isNoteFolder ? b.isNoteFolder(f) : true);
    const rootFolders = (db?.folders || [])
      .filter(f => !f.parentId && isNoteFld(f))
      .sort((a, bF) => String(a.name || '').localeCompare(String(bF.name || ''), 'vi'));
    const unfiledNotes = sortNotes((db?.notes || []).filter(n => !n.folderId));

    const out = ['<div class="exp-tree">'];
    for (const f of rootFolders) renderExplorerFolderNode(f, 0, out);

    if (unfiledNotes.length > 0 || rootFolders.length > 0) {
      const openUnfiled = openFolders.has(UNFILED_NODE);
      out.push(`
        <div class="exp-folder-row exp-unfiled-row${activeFolderId === '' ? '' : ''}" data-drop-folder="">
          <button type="button" class="nf-caret${unfiledNotes.length ? '' : ' empty'}" data-toggle-folder="${UNFILED_NODE}">${unfiledNotes.length ? (openUnfiled ? '▾' : '▸') : '•'}</button>
          <button type="button" class="nf-pick" data-toggle-folder="${UNFILED_NODE}">
            <span class="nf-ico">📄</span>
            <span class="nf-name">Chưa phân loại</span>
            <span class="nf-cnt">${unfiledNotes.length}</span>
          </button>
          <span class="nf-ops">
            <button type="button" data-new-in-folder="" title="Tạo ghi chú mới">＋📝</button>
          </span>
        </div>`);
      if (openUnfiled && unfiledNotes.length) {
        out.push('<div class="exp-children" style="--exp-depth:0">');
        for (const n of unfiledNotes) out.push(renderExplorerNoteRow(n, 1));
        out.push('</div>');
      }
    }

    if (!rootFolders.length && !unfiledNotes.length) {
      out.push('<div class="notes-empty"><div class="empty-icon">📭</div><p>Chưa có thư mục hoặc ghi chú nào</p></div>');
    }
    out.push('</div>');
    return out.join('');
  }

  function renderList() {
    const container = $('notesList');
    const b = bridge();
    if (!container || !b || !db?.notes) return;

    const searchQ = keyNorm(($('notesSearchInput')?.value || '').trim());
    const legacyFolderEl = $('notesFolderFilter');
    const legacyFolder = legacyFolderEl ? legacyFolderEl.value : '__all__';

    const useFlatFiltered = Boolean(searchQ || activeTag || smartFilter !== 'all' || (legacyFolder && legacyFolder !== '__all__'));
    if (!useFlatFiltered) {
      container.innerHTML = renderExplorerTree();
      return;
    }

    let notes = [...db.notes];
    if (legacyFolder === '__none__') {
      notes = notes.filter(n => !n.folderId);
    } else if (legacyFolder && legacyFolder !== '__all__') {
      notes = notes.filter(n => n.folderId === legacyFolder);
    } else {
      if (smartFilter === 'pinned') notes = notes.filter(n => n.pinned);
      else if (smartFilter === 'due') notes = notes.filter(n => b.isNoteDue(n));
      else if (smartFilter === 'ink') notes = notes.filter(n => n.defaultMode === 'ink' || hasInkContent(n));
    }

    if (activeTag) {
      notes = notes.filter(n => Array.isArray(n.tags) && n.tags.some(t => normTag(t).toLowerCase() === activeTag.toLowerCase()));
    }
    if (searchQ) {
      notes = notes.filter(n =>
        keyNorm(n.title).includes(searchQ) ||
        keyNorm(b.getNoteFullText(n)).includes(searchQ) ||
        (Array.isArray(n.tags) && n.tags.some(t => keyNorm(t).includes(searchQ)))
      );
    }

    notes = sortNotes(notes);
    if (!notes.length) {
      container.innerHTML = '<div class="notes-empty"><div class="empty-icon">📭</div><p>Không tìm thấy ghi chú phù hợp</p></div>';
      return;
    }

    const curId = b.getActiveNoteId();
    const folderMap = new Map((db.folders || []).map(f => [f.id, f]));

    container.innerHTML = notes.map(note => {
      const due = b.isNoteDue(note);
      const modeIco = noteModeIcon(note);
      const folder = note.folderId ? folderMap.get(note.folderId) : null;
      const tagsHtml = Array.isArray(note.tags) && note.tags.length
        ? note.tags.slice(0, 3).map(t => `<span class="ni-tag">#${esc(normTag(t))}</span>`).join('')
        : '';
      const preview = b.getNotePreviewText(note).trim()
        || (hasInkContent(note) ? '✍️ Ghi chú viết tay' : 'Ghi chú trống...');
      const reviewInfo = note.noReview ? 'Nháp' : note.totalReviews > 0 ? `Ôn ${note.totalReviews}l` : 'Mới';

      return `
        <div class="note-item ${note.id === curId ? 'active' : ''}${note.pinned ? ' pinned' : ''}" data-note-id="${esc(note.id)}" draggable="true">
          <div class="note-item-header">
            <div class="note-item-title">${note.pinned ? '📌 ' : ''}${modeIco} ${esc(note.title) || 'Chưa có tiêu đề'}</div>
            ${due ? '<span class="note-item-due-badge">🔥 Ôn</span>' : ''}
          </div>
          <div class="note-item-preview">${esc(preview)}</div>
          ${folder || tagsHtml ? `<div class="note-item-badges">${folder ? `<span class="ni-folder">${esc(folder.emoji || '📁')} ${esc(folder.name)}</span>` : ''}${tagsHtml}</div>` : ''}
          <div class="note-item-date">${b.formatNoteDate(note.updatedAt)} · ${reviewInfo}</div>
        </div>`;
    }).join('');
  }

  function renderBreadcrumb(note) {
    const el = $('noteBreadcrumb');
    if (!el) return;
    if (!note) { el.innerHTML = ''; return; }
    const path = note.folderId ? folderPath(note.folderId) : [];
    const crumbs = [`<button type="button" class="nb-crumb" data-crumb-folder="">📂 Ghi chú</button>`];
    path.forEach(f => {
      crumbs.push('<span class="nb-sep">›</span>');
      crumbs.push(`<button type="button" class="nb-crumb" data-crumb-folder="${esc(f.id)}">${esc(f.emoji || '📁')} ${esc(f.name)}</button>`);
    });
    if (!path.length) {
      crumbs.push('<span class="nb-sep">›</span><span class="nb-plain">Chưa phân loại</span>');
    }
    el.innerHTML = crumbs.join('');
  }

  function renderNoteTags(note) {
    const list = $('noteTagsList');
    if (!list) return;
    if (!note || !Array.isArray(note.tags)) { list.innerHTML = ''; return; }
    list.innerHTML = note.tags.map(t => {
      const clean = normTag(t);
      return `<span class="note-tag-chip"><span>#${esc(clean)}</span><button type="button" data-rm-tag="${esc(clean)}" title="Xóa tag">✕</button></span>`;
    }).join('');
  }

  function addTagToActive(raw) {
    const b = bridge();
    const note = b?.getActiveNote();
    const tag = normTag(raw);
    if (!note || !tag) return false;
    if (!Array.isArray(note.tags)) note.tags = [];
    if (note.tags.some(t => normTag(t).toLowerCase() === tag.toLowerCase())) return false;
    note.tags.push(tag);
    note.updatedAt = new Date().toISOString();
    saveDB();
    renderNoteTags(note);
    renderSidebar();
    renderList();
    return true;
  }

  function removeTagFromActive(tag) {
    const b = bridge();
    const note = b?.getActiveNote();
    if (!note || !Array.isArray(note.tags)) return;
    note.tags = note.tags.filter(t => normTag(t).toLowerCase() !== normTag(tag).toLowerCase());
    note.updatedAt = new Date().toISOString();
    saveDB();
    renderNoteTags(note);
    renderSidebar();
    renderList();
  }

  function updateOutline() {
    const panel = $('noteOutlinePanel');
    const list = $('noteOutlineList');
    const contentEl = $('noteContent');
    if (!panel || !list || !contentEl) return;
    if (!outlineOpen) { panel.classList.add('hidden'); return; }
    panel.classList.remove('hidden');

    const heads = [...contentEl.querySelectorAll('h1, h2, h3')];
    if (!heads.length) {
      list.innerHTML = '<p class="no-outline">Chưa có đề mục (H1–H3). Dùng nút Tiêu đề hoặc gõ "# " ở đầu dòng.</p>';
      return;
    }
    list.innerHTML = heads.map((h, idx) => {
      const lvl = h.tagName.toLowerCase();
      const txt = (h.textContent || '').trim() || '(Đề mục trống)';
      return `<button type="button" class="outline-item lvl-${lvl}" data-outline-idx="${idx}">${esc(txt)}</button>`;
    }).join('');
  }

  const TEMPLATES = {
    blank: () => ({ title: 'Ghi chú mới', content: '' }),
    ink: () => ({
      title: `Sổ viết tay ${new Date().toLocaleDateString('vi-VN')}`,
      content: '',
      defaultMode: 'ink',
      paperPattern: 'lined',
      ink: { strokes: [], texts: [], minHeight: 920 },
    }),
    cornell: () => ({
      title: 'Cornell Notes – ',
      tags: ['cornell'],
      content:
        '<h1>📌 Chủ đề bài học</h1><p>Ngày: ' + new Date().toLocaleDateString('vi-VN') + '</p>' +
        '<table><tbody><tr><th style="width:32%">🔑 Ý chính / Câu hỏi gợi nhớ</th><th>📝 Nội dung chi tiết &amp; ví dụ</th></tr>' +
        '<tr><td><p>• Từ khóa 1</p><p>• Câu hỏi tự kiểm tra?</p></td><td><p>Ghi diễn giải, công thức, ví dụ tại đây...</p></td></tr>' +
        '<tr><td><p>• Từ khóa 2</p></td><td><p><br></p></td></tr></tbody></table>' +
        '<h2>✨ Tóm tắt cuối buổi (3–5 câu bằng lời của mình)</h2><p>...</p>',
    }),
    lecture: () => ({
      title: 'Bài giảng – ',
      tags: ['bai-giang'],
      content:
        '<h1>📚 Tên bài học</h1>' +
        '<h2>🎯 Mục tiêu cần nắm</h2><ul><li>...</li></ul>' +
        '<h2>📐 Kiến thức trọng tâm &amp; Công thức</h2><p>...</p>' +
        '<h2>💡 Ví dụ minh họa</h2><p>...</p>' +
        '<h2>❓ Điểm dễ nhầm / Cần xem lại</h2><ul><li>...</li></ul>',
    }),
    weekly: () => ({
      title: 'Tổng kết tuần ' + new Date().toLocaleDateString('vi-VN'),
      tags: ['review-tuan'],
      content:
        '<h1>🗓️ Tổng kết tuần</h1>' +
        '<h2>✅ Đã hoàn thành tốt</h2><ul><li>...</li></ul>' +
        '<h2>⚠️ Việc còn tồn &amp; nguyên nhân</h2><ul><li>...</li></ul>' +
        '<h2>🚀 3 ưu tiên tuần tới</h2><ol><li>...</li><li>...</li><li>...</li></ol>',
    }),
  };

  function createFromTemplate(tplKey, explicitFolderId = undefined) {
    const b = bridge();
    const factory = TEMPLATES[tplKey] || TEMPLATES.blank;
    const opts = factory();
    const targetFolder = explicitFolderId !== undefined ? explicitFolderId : activeFolderId;
    if (targetFolder) {
      opts.folderId = targetFolder;
      openFolders.add(targetFolder);
      saveOpenFolders();
    } else if (smartFilter === 'ink' && tplKey === 'blank') {
      return b?.createNote(TEMPLATES.ink());
    }
    return b?.createNote(opts);
  }

  function expandPathToNote(note) {
    if (!note) return;
    if (!note.folderId) {
      openFolders.add(UNFILED_NODE);
    } else {
      folderPath(note.folderId).forEach(f => openFolders.add(f.id));
      activeFolderId = note.folderId;
    }
    saveOpenFolders();
  }

  function onNoteOpened(note) {
    if (note?.folderId) {
      folderPath(note.folderId).forEach(f => openFolders.add(f.id));
      saveOpenFolders();
    }
    renderBreadcrumb(note);
    renderNoteTags(note);
    updateOutline();
  }

  function setSmartFilter(filter) {
    smartFilter = filter || 'all';
    renderSidebar();
    renderList();
  }

  function setFolderFilter(folderId) {
    activeFolderId = folderId || '';
    if (activeFolderId) openFolders.add(activeFolderId);
    saveOpenFolders();
    renderSidebar();
    renderList();
  }

  function setTagFilter(tag) {
    activeTag = normTag(tag);
    renderSidebar();
    renderList();
  }

  function setSortMode(mode) {
    sortMode = mode || 'updated';
    try { localStorage.setItem(SORT_KEY, sortMode); } catch {}
    renderList();
  }

  function moveNoteToFolder(noteId, targetFolderId) {
    const b = bridge();
    const note = db?.notes?.find(n => n.id === noteId);
    if (!note || (note.folderId || '') === (targetFolderId || '')) return false;
    note.folderId = targetFolderId || '';
    note.updatedAt = new Date().toISOString();
    openFolders.add(targetFolderId || UNFILED_NODE);
    saveOpenFolders();
    saveDB();
    renderSidebar();
    renderList();
    if (b?.getActiveNoteId() === noteId) {
      const sel = $('noteFolderSelect');
      if (sel) sel.value = note.folderId;
      renderBreadcrumb(note);
    }
    return true;
  }

  function moveFolderToParent(folderId, targetParentId) {
    const b = bridge();
    const folder = db?.folders?.find(f => f.id === folderId);
    const nextParent = targetParentId || null;
    if (!folder || (folder.parentId || null) === nextParent) return false;
    if (nextParent && b?.getDescendantFolderIds?.(folderId).includes(nextParent)) {
      if (typeof showToast === 'function') showToast('Không thể chuyển thư mục vào bên trong chính nó', 'warning');
      return false;
    }
    folder.parentId = nextParent;
    if (nextParent) openFolders.add(nextParent);
    saveOpenFolders();
    saveDB();
    renderSidebar();
    renderList();
    const curNote = b?.getActiveNote();
    if (curNote) renderBreadcrumb(curNote);
    return true;
  }

  function bindEvents() {
    $('notesSmartNav')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-smart]');
      if (btn) setSmartFilter(btn.dataset.smart);
    });

    $('notesAddFolderBtn')?.addEventListener('click', () => {
      bridge()?.openFolderModal?.(null, activeFolderId || null, 'note');
    });

    $('notesQuickNewBtn')?.addEventListener('click', () => {
      createFromTemplate('blank', activeFolderId || '');
    });

    $('notesExpandAllBtn')?.addEventListener('click', () => {
      const b = bridge();
      const noteFlds = (db?.folders || []).filter(f => (b?.isNoteFolder ? b.isNoteFolder(f) : true));
      const allOpen = noteFlds.length > 0 && noteFlds.every(f => openFolders.has(f.id));
      if (allOpen) {
        noteFlds.forEach(f => openFolders.delete(f.id));
      } else {
        noteFlds.forEach(f => openFolders.add(f.id));
        openFolders.add(UNFILED_NODE);
      }
      saveOpenFolders();
      renderSidebar();
      renderList();
    });

    $('notesTagCloud')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-tag-filter]');
      if (!btn) return;
      const t = btn.dataset.tagFilter;
      setTagFilter(activeTag === t ? '' : t);
    });

    $('notesSortSelect')?.addEventListener('change', e => setSortMode(e.target.value));

    const listEl = $('notesList');
    listEl?.addEventListener('click', async e => {
      const b = bridge();

      const newIn = e.target.closest('[data-new-in-folder]');
      if (newIn) {
        e.stopPropagation();
        createFromTemplate('blank', newIn.dataset.newInFolder || '');
        return;
      }

      const addSub = e.target.closest('[data-sub-folder]');
      if (addSub) {
        e.stopPropagation();
        b?.openFolderModal?.(null, addSub.dataset.subFolder, 'note');
        return;
      }

      const editFld = e.target.closest('[data-edit-folder]');
      if (editFld) {
        e.stopPropagation();
        b?.openFolderModal?.(editFld.dataset.editFolder, null, 'note');
        return;
      }

      const delFld = e.target.closest('[data-del-folder]');
      if (delFld) {
        e.stopPropagation();
        const fid = delFld.dataset.delFolder;
        const folder = db?.folders?.find(f => f.id === fid);
        if (!folder) return;
        const ok = typeof showConfirm === 'function'
          ? await showConfirm('Xóa thư mục', `Xóa thư mục "${folder.name}"? Ghi chú và thư mục con bên trong sẽ được chuyển ra ngoài.`)
          : true;
        if (!ok) return;
        db.decks.filter(d => d.folderId === fid).forEach(d => { d.folderId = folder.parentId || null; });
        db.notes.filter(n => n.folderId === fid).forEach(n => { n.folderId = folder.parentId || ''; });
        db.folders.filter(f => f.parentId === fid).forEach(f => { f.parentId = folder.parentId || null; });
        db.folders = db.folders.filter(f => f.id !== fid);
        if (activeFolderId === fid) activeFolderId = folder.parentId || '';
        saveDB();
        b?.renderNotesView?.();
        if (typeof showToast === 'function') showToast('Đã xóa thư mục', 'success');
        return;
      }

      const tog = e.target.closest('[data-toggle-folder]');
      if (tog) {
        const fid = tog.dataset.toggleFolder;
        if (openFolders.has(fid)) openFolders.delete(fid); else openFolders.add(fid);
        saveOpenFolders();
        renderSidebar();
        renderList();
        return;
      }

      const pick = e.target.closest('[data-pick-folder]');
      if (pick) {
        const fid = pick.dataset.pickFolder;
        if (activeFolderId === fid) {
          if (openFolders.has(fid)) openFolders.delete(fid); else openFolders.add(fid);
        } else {
          activeFolderId = fid;
          openFolders.add(fid);
        }
        saveOpenFolders();
        renderSidebar();
        renderList();
        return;
      }

      const item = e.target.closest('.note-item');
      if (item && b) {
        b.saveActiveNote();
        b.setActiveNoteId(item.dataset.noteId);
        b.collapseNotesSidebarOnMobile?.();
        b.renderNotesView();
      }
    });

    // Kéo thả Explorer (kéo cả ghi chú lẫn thư mục con)
    listEl?.addEventListener('dragstart', e => {
      if (!e.dataTransfer) return;
      const noteEl = e.target.closest('.note-item[data-note-id]');
      if (noteEl) {
        e.dataTransfer.setData('text/memo-note-id', noteEl.dataset.noteId);
        e.dataTransfer.effectAllowed = 'move';
        return;
      }
      const fldEl = e.target.closest('[data-drag-folder]');
      if (fldEl) {
        e.dataTransfer.setData('text/memo-folder-id', fldEl.dataset.dragFolder);
        e.dataTransfer.effectAllowed = 'move';
      }
    });
    listEl?.addEventListener('dragover', e => {
      const row = e.target.closest('[data-drop-folder]');
      if (!row) return;
      e.preventDefault();
      row.classList.add('drag-over');
    });
    listEl?.addEventListener('dragleave', e => {
      e.target.closest('[data-drop-folder]')?.classList.remove('drag-over');
    });
    listEl?.addEventListener('drop', e => {
      const row = e.target.closest('[data-drop-folder]');
      if (!row) return;
      row.classList.remove('drag-over');
      const targetId = row.dataset.dropFolder || '';
      const noteId = e.dataTransfer?.getData('text/memo-note-id');
      if (noteId) {
        e.preventDefault();
        if (moveNoteToFolder(noteId, targetId) && typeof showToast === 'function') {
          showToast('📁 Đã chuyển ghi chú vào thư mục', 'success');
        }
        return;
      }
      const dragFldId = e.dataTransfer?.getData('text/memo-folder-id');
      if (dragFldId) {
        e.preventDefault();
        if (moveFolderToParent(dragFldId, targetId) && typeof showToast === 'function') {
          showToast('📂 Đã di chuyển thư mục', 'success');
        }
      }
    });

    $('noteBreadcrumb')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-crumb-folder]');
      if (!btn) return;
      const fid = btn.dataset.crumbFolder;
      activeFolderId = fid || '';
      smartFilter = 'all';
      if (fid) expandPathToNote({ folderId: fid });
      renderSidebar();
      renderList();
    });

    $('noteTagInput')?.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ',') {
        e.preventDefault();
        const inp = e.target;
        if (addTagToActive(inp.value)) inp.value = '';
      }
    });
    $('noteTagsList')?.addEventListener('click', e => {
      const rm = e.target.closest('[data-rm-tag]');
      if (rm) removeTagFromActive(rm.dataset.rmTag);
    });

    $('noteTemplateBtn')?.addEventListener('click', e => {
      e.stopPropagation();
      $('noteTemplateMenu')?.classList.toggle('hidden');
    });
    $('noteTemplateMenu')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-tpl]');
      if (!btn) return;
      $('noteTemplateMenu')?.classList.add('hidden');
      createFromTemplate(btn.dataset.tpl);
    });
    document.addEventListener('click', e => {
      if (!e.target.closest('.note-template-wrap')) $('noteTemplateMenu')?.classList.add('hidden');
    });

    $('noteOutlineBtn')?.addEventListener('click', () => {
      outlineOpen = !outlineOpen;
      $('noteOutlineBtn')?.classList.toggle('active', outlineOpen);
      updateOutline();
    });
    $('noteOutlineCloseBtn')?.addEventListener('click', () => {
      outlineOpen = false;
      $('noteOutlineBtn')?.classList.remove('active');
      updateOutline();
    });
    $('noteOutlineList')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-outline-idx]');
      if (!btn) return;
      const heads = $('noteContent')?.querySelectorAll('h1, h2, h3');
      const target = heads?.[Number(btn.dataset.outlineIdx)];
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    let olTimer = 0;
    $('noteContent')?.addEventListener('input', () => {
      if (!outlineOpen) return;
      clearTimeout(olTimer);
      olTimer = setTimeout(updateOutline, 400);
    });
  }

  function onReady() {
    bindEvents();
    renderSidebar();
    renderList();
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('memoflash:ready', onReady);
    if (typeof appReady !== 'undefined' && appReady) onReady();
  }

  window.notesOrgApi = {
    getActiveFolderId: () => activeFolderId,
    renderSidebar,
    renderList,
    onNoteOpened,
    updateOutline,
    setSmartFilter,
    setFolderFilter,
    setTagFilter,
    setSortMode,
    addTagToActive,
    removeTagFromActive,
    createFromTemplate,
    moveNoteToFolder,
    moveFolderToParent,
    normTag,
  };
})();
