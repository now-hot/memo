/* 桌面便利贴页面：基于 RichCore 的所见即所得富文本编辑、多便签切换与防抖无损 HTML 同步 */
'use strict';
(function () {
  const host = window.chrome && window.chrome.webview;
  const post = msg => { if (host) host.postMessage(msg); };
  const q = s => document.querySelector(s);

  const bar = q('#st-bar');
  const switcherBtn = q('#st-switcher-btn');
  const titleEl = q('#st-title');
  const switcherChev = q('#st-switcher-chev');
  const newBtn = q('#st-new');
  const colorBtn = q('#st-color');
  const pinBtn = q('#st-pin');
  const openBtn = q('#st-open');
  const collapseBtn = q('#st-collapse');

  const ed = q('#st-editor');
  const lockState = q('#st-lock-state');
  const lockMsg = q('#st-lock-msg');
  const unlockOpenBtn = q('#st-unlock-open');
  const drawer = q('#st-drawer');
  const drawerQuery = q('#st-drawer-query');
  const drawerClearBtn = q('#st-drawer-clear');
  const drawerNewBtn = q('#st-drawer-new');
  const drawerList = q('#st-drawer-list');
  const foot = q('#st-foot');
  const tools = q('#st-tools');
  const todoBadge = q('#st-todo-badge');
  const statusEl = q('#st-status');
  const hintEl = q('#st-hint');

  const COLORS = [
    { id: 'auto',     name: '跟随备忘录主题', swatch: 'var(--accent-fill)' },
    { id: 'paper',    name: '纯净纯白',       swatch: '#FFFFFF' },
    { id: 'butter',   name: '暖沙黄',         swatch: '#E5C27D' },
    { id: 'mint',     name: '鼠尾草绿',       swatch: '#859483' },
    { id: 'sky',      name: '雾霾灰蓝',       swatch: '#7B96A8' },
    { id: 'lavender', name: '烟熏丁香',       swatch: '#9B84AD' },
    { id: 'rose',     name: '赤陶暖粉',       swatch: '#C85A3B' },
  ];

  let currentNoteId = null;
  let currentColor = 'auto';
  let currentPinned = false;
  let prevExpanded = false;
  let openingFocusUntil = 0;
  let editable = false;
  let lockedOut = false;
  let autoSortChecklist = true;
  let composing = false;
  let suppressInput = false;
  let statusTimer = 0;
  let deferredStatus = null;
  let sendTimer = 0;
  let drawerSearchTimer = 0;
  let fmtRaf = 0;
  let lastChildCount = 0;
  let pendingGroupType = null;
  let pendingSkipHistory = false;
  let editSeq = 0;
  let pendingEditSeq = 0;
  let closingRequest = null;
  let readingImages = 0;
  let lastSentHtml = '';
  let pendingFocusNew = false;
  let allNotes = [];
  let drawerItems = [];
  let drawerFocusIdx = -1;
  let undoStack = [];
  let redoStack = [];
  let lastGroupType = null;
  let lastGroupTime = 0;
  const pendingImageSaves = new Map();
  const pendingCopyReqs = new Map();
  let imgReqSeq = 1;
  let copyReqSeq = 1;

  document.execCommand('defaultParagraphSeparator', false, 'div');

  /* ---------------- 图标初始化 ---------------- */
  function initIcons() {
    switcherChev.innerHTML = icon('chevD');
    newBtn.innerHTML = icon('plus');
    pinBtn.innerHTML = icon('pin');
    openBtn.innerHTML = icon('external');
    collapseBtn.innerHTML = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/></svg>';
    q('#st-lock-icon').innerHTML = icon('lock');
    q('#st-drawer-search-ic').innerHTML = icon('search');
    if (drawerClearBtn) drawerClearBtn.innerHTML = icon('x');
    tools.querySelector('[data-action="dash"]').innerHTML = icon('list');
    tools.querySelector('[data-action="checklist"]').innerHTML = icon('checklist');
    tools.querySelector('[data-action="undo"]').innerHTML = icon('undo');
  }

  /* ---------------- 撤销栈 ---------------- */
  function resetHistory(html) {
    undoStack = [{ html: html || '', selection: null }];
    redoStack = [];
    lastGroupType = null;
    updateUndoBtn();
  }

  function pushHistory(html, groupType) {
    if (!undoStack.length) {
      resetHistory(html);
      return;
    }
    if (undoStack[undoStack.length - 1].html === html) return;
    const now = Date.now();
    const sel = RichCore.currentSelection(ed);
    const merge = groupType && groupType === lastGroupType && undoStack.length > 1 && (now - lastGroupTime < 850);
    if (merge) undoStack[undoStack.length - 1] = { html, selection: sel };
    else {
      undoStack.push({ html, selection: sel });
      if (undoStack.length > 50) undoStack.shift();
    }
    redoStack = [];
    lastGroupType = groupType || null;
    lastGroupTime = now;
    updateUndoBtn();
  }

  function applyHistoryEntry(entry) {
    if (!entry) return;
    suppressInput = true;
    ed.innerHTML = entry.html || '<div><br></div>';
    hydrateBody();
    suppressInput = false;
    ed.focus();
    if (entry.selection) {
      try {
        window.getSelection().setBaseAndExtent(
          ...RichCore.restorePoint(ed, entry.selection.anchor),
          ...RichCore.restorePoint(ed, entry.selection.focus)
        );
      } catch (e) {
        RichCore.setCaretEnd(ed.lastElementChild || ed);
      }
    } else {
      RichCore.setCaretEnd(ed.lastElementChild || ed);
    }
    lastGroupType = null;
    updateUndoBtn();
    sendCurrentHtml(true, null, true);
  }

  function undo() {
    if (!editable) return;
    if (sendTimer) flushPendingEdit();
    if (undoStack.length <= 1) return;
    redoStack.push(undoStack.pop());
    applyHistoryEntry(undoStack[undoStack.length - 1]);
  }

  function redo() {
    if (!editable) return;
    if (sendTimer) flushPendingEdit();
    if (!redoStack.length) return;
    const entry = redoStack.pop();
    undoStack.push(entry);
    applyHistoryEntry(entry);
  }

  function updateUndoBtn() {
    const btn = tools.querySelector('[data-action="undo"]');
    if (btn) btn.disabled = !editable || undoStack.length <= 1;
  }

  /* ---------------- 清洗、水合与状态指示 ---------------- */
  function getCleanHtml() {
    return RichCore.getCleanHtml(ed, { wrapBareTopNodes: true });
  }

  function updateTitleOptimistic() {
    if (!editable || lockedOut) return;
    let firstLine = '';
    for (let node = ed.firstChild; node; node = node.nextSibling) {
      const txt = (node.textContent || '').replace(/\u200b/g, '').trim();
      if (txt) { firstLine = txt.split(/\r?\n/)[0].trim(); break; }
    }
    if (firstLine) {
      titleEl.textContent = firstLine.length > 60 ? firstLine.slice(0, 60) + '…' : firstLine;
    } else if (!currentNoteId) {
      titleEl.textContent = '桌面便利贴';
    }
  }

  function hydrateBody() {
    RichCore.mergeAdjacentLists(ed);
    for (const g of ed.querySelectorAll('.sec-fold-gutter')) g.remove();
    for (const hidden of ed.querySelectorAll('.sec-hidden')) hidden.classList.remove('sec-hidden');
    for (const img of ed.querySelectorAll('img')) {
      if (typeof MediaViewer !== 'undefined') MediaViewer.attachImageFallback(img);
    }
    for (const card of ed.querySelectorAll('.att-card')) {
      card.setAttribute('contenteditable', 'false');
      if (!card.firstElementChild) {
        const name = card.getAttribute('data-name') || card.getAttribute('data-file') || '附件';
        card.innerHTML = '<span class="st-card-ic">' + icon('paperclip') + '</span><span class="st-card-txt">' + esc(name) + '</span>';
      }
    }
    for (const card of ed.querySelectorAll('.link-card')) {
      card.setAttribute('contenteditable', 'false');
      if (!card.firstElementChild) {
        const label = card.getAttribute('data-title') || card.getAttribute('data-url') || '网页链接';
        card.innerHTML = '<span class="st-card-ic">' + icon('globe') + '</span><span class="st-card-txt">' + esc(label) + '</span>';
      }
    }
    lastChildCount = ed.childElementCount;
    updateMetaIndicators();
  }

  function updateFooterVisibility() {
    foot.hidden = lockedOut || !drawer.hidden;
  }

  function updateMetaIndicators() {
    const isEmpty = editable && !ed.textContent.trim() && !ed.querySelector('img,li,hr,table,.att-card,.link-card,h1,h2,h3,blockquote,.mono');
    ed.classList.toggle('is-empty', isEmpty);
    const items = ed.querySelectorAll('ul.checklist > li');
    if (items.length > 0) {
      let done = 0;
      for (const li of items) if (li.getAttribute('data-checked') === 'true') done++;
      const badgeText = done + '/' + items.length;
      if (todoBadge.textContent !== badgeText) todoBadge.textContent = badgeText;
      todoBadge.hidden = false;
    } else {
      todoBadge.hidden = true;
    }
  }

  function scheduleFormatButtons() {
    if (fmtRaf) return;
    fmtRaf = requestAnimationFrame(() => {
      fmtRaf = 0;
      updateFormatButtons();
    });
  }

  function renderHtml(html) {
    suppressInput = true;
    ed.innerHTML = (html && html.trim()) ? html : '<div><br></div>';
    hydrateBody();
    if (editable && !ed.firstElementChild) {
      ed.innerHTML = '<div><br></div>';
      lastChildCount = ed.childElementCount;
    }
    suppressInput = false;
    scheduleFormatButtons();
  }

  /* ---------------- 同步发送与接收（连续输入 120ms 防抖单次序列化，关键节点立即 flush） ---------------- */
  function flushPendingEdit() {
    if (!sendTimer) return;
    clearTimeout(sendTimer);
    sendTimer = 0;
    const g = pendingGroupType;
    const skip = pendingSkipHistory;
    pendingGroupType = null;
    pendingSkipHistory = false;
    if (!editable) return;
    const html = getCleanHtml();
    if (!skip) pushHistory(html, g);
    postLatestHtml(html);
  }

  function postLatestHtml(precomputedHtml) {
    if (!editable) return;
    const html = precomputedHtml != null ? precomputedHtml : getCleanHtml();
    const delayed = deferredStatus;
    deferredStatus = null;
    if (html === lastSentHtml && currentNoteId) {
      if (delayed) onStatus(delayed);
      return;
    }
    lastSentHtml = html;
    const seq = ++editSeq;
    pendingEditSeq = seq;
    clearTimeout(statusTimer);
    statusEl.classList.remove('fade', 'error');
    statusEl.textContent = '保存中…';
    post({ type: 'editHtml', noteId: currentNoteId, html, seq });
  }

  function sendCurrentHtml(skipHistory, groupType, immediate) {
    updateMetaIndicators();
    updateTitleOptimistic();
    scheduleFormatButtons();
    if (!editable) return;
    if (immediate || !groupType) {
      clearTimeout(sendTimer);
      sendTimer = 0;
      pendingGroupType = null;
      pendingSkipHistory = false;
      const html = getCleanHtml();
      if (!skipHistory) pushHistory(html, groupType);
      postLatestHtml(html);
      return;
    }
    pendingGroupType = groupType;
    pendingSkipHistory = !!skipHistory;
    clearTimeout(sendTimer);
    sendTimer = setTimeout(() => {
      sendTimer = 0;
      const g = pendingGroupType;
      const skip = pendingSkipHistory;
      pendingGroupType = null;
      pendingSkipHistory = false;
      if (!editable) return;
      const html = getCleanHtml();
      if (!skip) pushHistory(html, g);
      postLatestHtml(html);
    }, 120);
  }

  function applyColor(color) {
    currentColor = COLORS.some(c => c.id === color) ? color : 'auto';
    document.documentElement.setAttribute('data-sticky-color', currentColor);
  }

  function updatePinState(pinned) {
    currentPinned = !!pinned;
    pinBtn.classList.toggle('active', currentPinned);
    pinBtn.setAttribute('aria-pressed', String(currentPinned));
    pinBtn.setAttribute('data-tip', currentPinned ? '取消固定前端（恢复自动贴边）' : '固定在屏幕前端');
  }

  function onState(m) {
    autoSortChecklist = m.autoSortChecklist !== false;
    updatePinState(m.pinned);
    if (Array.isArray(m.notes)) {
      allNotes = m.notes;
      if (!drawer.hidden) renderDrawerList();
    }

    const n = m.note || {};
    const prevNoteId = currentNoteId;
    const nextId = n.id || null;
    const switchedNote = nextId !== prevNoteId;
    currentNoteId = nextId;

    const incoming = n.html || '';
    const ackSeq = typeof n.ackSeq === 'number' ? n.ackSeq : -1;
    if (ackSeq === pendingEditSeq || (switchedNote && prevNoteId !== null)) pendingEditSeq = 0;
    const localEditInFlight = !switchedNote && (sendTimer || ackSeq < editSeq) && document.activeElement === ed;

    applyColor(n.color || 'auto');
    if (!localEditInFlight) titleEl.textContent = n.title || '桌面便利贴';

    const lockedBlocked = !!m.sealed || !!n.lockedBlocked;
    lockedOut = lockedBlocked;
    editable = !lockedBlocked && n.editable !== false;
    // 只读状态下无法再发送编辑，未确认的编号不能继续阻止退出。
    if (!editable) pendingEditSeq = 0;
    ed.contentEditable = editable ? 'true' : 'false';
    ed.classList.toggle('readonly', !editable);
    lockState.hidden = !lockedBlocked;
    if (lockedBlocked) lockMsg.textContent = n.hint || '已锁定，请先在备忘录中解锁';
    updateFooterVisibility();
    hintEl.textContent = (!lockedBlocked && n.hint) ? n.hint : '';
    hintEl.hidden = !hintEl.textContent;

    if (!lockedBlocked) {
      const createdFromHere = switchedNote && prevNoteId === null && nextId !== null && ackSeq > 0;
      if (createdFromHere) {
        lastSentHtml = incoming;
        if (ackSeq >= editSeq && !sendTimer && incoming !== getCleanHtml()) {
          renderHtml(incoming);
          resetHistory(getCleanHtml());
        }
      } else if (switchedNote) {
        clearTimeout(statusTimer);
        deferredStatus = null;
        statusEl.textContent = '';
        statusEl.classList.remove('error');
        clearTimeout(sendTimer);
        sendTimer = 0;
        pendingGroupType = null;
        pendingSkipHistory = false;
        lastSentHtml = incoming;
        renderHtml(incoming);
        resetHistory(getCleanHtml());
        if (pendingFocusNew) {
          pendingFocusNew = false;
          setTimeout(() => {
            if (!editable) return;
            ed.focus();
            const first = ed.firstElementChild;
            if (first) RichCore.setCaret(first, 0);
          }, 20);
        }
      } else if (localEditInFlight) {
        // Newer local edits are still pending or in flight.
      } else if (incoming !== lastSentHtml) {
        lastSentHtml = incoming;
        renderHtml(incoming);
        if (!undoStack.length || undoStack[undoStack.length - 1].html !== getCleanHtml()) {
          pushHistory(getCleanHtml(), null);
        }
      }
    }
    updateUndoBtn();
  }

  function onStatus(m) {
    if (m.seq !== editSeq || (m.noteId || null) !== currentNoteId) return;
    if (sendTimer) { deferredStatus = m; return; }
    const saved = !!m.saved;
    if (saved) pendingEditSeq = 0;
    clearTimeout(statusTimer);
    statusEl.classList.remove('fade');
    statusEl.classList.toggle('error', !saved);
    statusEl.textContent = saved ? '已保存' : '保存失败';
    if (saved) statusTimer = setTimeout(() => statusEl.classList.add('fade'), 1500);
  }

  /* ---------------- 格式控制（复用 RichCore） ---------------- */
  const stickyHooks = {
    refresh: () => hydrateBody(),
    emit: () => sendCurrentHtml(false, null, true),
    wrapBareText: true,
  };

  function updateFormatButtons() {
    const sel = window.getSelection();
    const inEd = sel && sel.rangeCount && ed.contains(sel.anchorNode);
    let isHeading = false, isBold = false, isHl = false, listKind = null;
    if (inEd) {
      const blk = RichCore.topBlockOf(ed, sel.anchorNode, true);
      if (blk && /^H[1-3]$/.test(blk.tagName)) isHeading = true;
      try {
        isBold = !!RichCore.closestInRoot(ed, sel.anchorNode, 'b, strong') || (!isHeading && document.queryCommandState('bold'));
      } catch (e) { }
      isHl = !!RichCore.closestInRoot(ed, sel.anchorNode, 'mark');
      const li = RichCore.closestInRoot(ed, sel.anchorNode, 'li');
      if (li && li.parentElement) {
        const p = li.parentElement;
        listKind = p.tagName === 'OL' ? 'ol' : p.classList.contains('checklist') ? 'checklist' : 'dash';
      }
    }
    tools.querySelector('[data-action="h1"]').classList.toggle('active', isHeading && !listKind);
    tools.querySelector('[data-action="bold"]').classList.toggle('active', isBold);
    tools.querySelector('[data-action="highlight"]').classList.toggle('active', isHl);
    tools.querySelector('[data-action="dash"]').classList.toggle('active', listKind === 'dash');
    tools.querySelector('[data-action="checklist"]').classList.toggle('active', listKind === 'checklist');
    updateUndoBtn();
  }

  function ensureSelectionInEd() {
    if (document.activeElement !== ed) {
      ed.focus();
      RichCore.setCaretEnd(ed.lastElementChild || ed);
    }
    const sel = window.getSelection();
    if (!sel.rangeCount || !ed.contains(sel.anchorNode)) {
      RichCore.setCaretEnd(ed.lastElementChild || ed);
    }
  }

  function toggleHeading() {
    if (!editable) return;
    ensureSelectionInEd();
    const sel = window.getSelection();
    const li = RichCore.closestInRoot(ed, sel.anchorNode, 'li');
    if (li) {
      const ul = li.parentElement;
      const h1 = h('h1');
      while (li.firstChild) h1.appendChild(li.firstChild);
      if (!h1.firstChild) h1.appendChild(h('br'));
      RichCore.splitOutList(ul, li, h1);
      RichCore.setCaretEnd(h1);
      sendCurrentHtml(false, null, true);
      return;
    }
    const blk = RichCore.topBlockOf(ed, sel.anchorNode, true);
    if (!blk || blk.tagName === 'TABLE') return;
    RichCore.convertBlockTag(ed, blk, /^H[1-3]$/.test(blk.tagName) ? 'div' : 'h1', stickyHooks);
  }

  function toggleBold() {
    if (!editable) return;
    ensureSelectionInEd();
    document.execCommand('bold', false, null);
    sendCurrentHtml(false, null, true);
  }

  function toggleInlineCmd(cmd) {
    if (!editable) return;
    ensureSelectionInEd();
    document.execCommand(cmd, false, null);
    sendCurrentHtml(false, null, true);
  }

  function toggleHighlight() {
    if (!editable) return;
    ensureSelectionInEd();
    const sel = window.getSelection();
    const mk = sel && sel.rangeCount ? RichCore.closestInRoot(ed, sel.anchorNode, 'mark') : null;
    RichCore.toggleHighlight(ed, mk ? 'none' : 'orange', stickyHooks);
  }

  function toggleList(kind) {
    if (!editable) return;
    ensureSelectionInEd();
    RichCore.toggleList(ed, kind, stickyHooks);
  }

  /* ---------------- 便利贴列表抽屉 & 颜色面板 ---------------- */
  function openDrawer(open) {
    const show = open == null ? drawer.hidden : !!open;
    if (show) flushPendingEdit();
    else {
      clearTimeout(drawerSearchTimer);
      drawerSearchTimer = 0;
    }
    drawer.hidden = !show;
    switcherBtn.setAttribute('aria-expanded', String(show));
    updateFooterVisibility();
    if (show) {
      post({ type: 'activate' });
      post({ type: 'requestNotesIndex' });
      drawerQuery.value = '';
      if (drawerClearBtn) drawerClearBtn.hidden = true;
      drawerFocusIdx = -1;
      renderDrawerList();
      drawerQuery.focus({ preventScroll: true });
      setTimeout(() => { if (!drawer.hidden && document.activeElement !== drawerQuery) drawerQuery.focus({ preventScroll: true }); }, 10);
    } else if (editable) {
      ed.focus({ preventScroll: true });
    }
  }

  function syncDrawerFocus() {
    const rows = drawerList.querySelectorAll('.st-drawer-item');
    rows.forEach((row, idx) => {
      const focused = idx === drawerFocusIdx;
      row.classList.toggle('kbd-focus', focused);
      row.setAttribute('aria-selected', String(focused || row.classList.contains('active')));
      if (focused) row.scrollIntoView({ block: 'nearest' });
    });
  }

  function selectDrawerNote(noteId) {
    openDrawer(false);
    post({ type: 'selectNote', noteId });
  }

  function renderDrawerList() {
    clearTimeout(drawerSearchTimer);
    drawerSearchTimer = 0;
    const query = (drawerQuery.value || '').trim().toLowerCase();
    if (drawerClearBtn) drawerClearBtn.hidden = !query;
    const filtered = allNotes.filter(n => !query ||
      (n.title || '').toLowerCase().includes(query) ||
      (n.preview || '').toLowerCase().includes(query));
    const pinnedList = filtered.filter(n => n.pinned);
    const otherList = filtered.filter(n => !n.pinned);

    drawerItems = [];
    drawerList.replaceChildren();
    if (!filtered.length) {
      drawerFocusIdx = -1;
      drawerList.appendChild(h('div', { class: 'st-drawer-empty', text: query ? '没有匹配的备忘录' : '暂无其他备忘录' }));
      return;
    }

    const frag = document.createDocumentFragment();
    const appendSection = (label, items, canUnpin) => {
      if (!items.length) return;
      frag.appendChild(h('div', { class: 'st-drawer-sec', text: label }));
      for (const n of items) {
        const col = COLORS.find(c => c.id === n.color) || COLORS[0];
        const isCur = n.id === currentNoteId;
        const itemIndex = drawerItems.length;
        drawerItems.push(n);
        const row = h('div', {
          class: 'st-drawer-item' + (isCur ? ' active' : ''),
          role: 'option',
          'aria-selected': String(isCur),
          onclick: () => selectDrawerNote(n.id),
          onmouseenter: () => {
            if (drawerFocusIdx !== itemIndex) {
              drawerFocusIdx = itemIndex;
              syncDrawerFocus();
            }
          },
        },
          h('span', { class: 'st-di-dot', style: { background: col.swatch } }),
          h('div', { class: 'st-di-body' },
            h('div', { class: 'st-di-title', text: n.title || '新备忘录' }),
            h('div', { class: 'st-di-prev', text: (n.folderName ? '[' + n.folderName + '] ' : '') + (n.preview || '无附加文本') })
          ),
          n.todoTotal > 0 ? h('span', { class: 'st-di-badge', text: n.todoDone + '/' + n.todoTotal }) : null,
          canUnpin ? h('button', {
            type: 'button',
            class: 'st-di-unpin',
            html: icon('x'),
            'data-tip': '从桌面便利贴移除',
            onclick: e => {
              e.stopPropagation();
              post({ type: 'unpinNote', noteId: n.id });
            },
          }) : null
        );
        frag.appendChild(row);
      }
    };

    appendSection('已钉在桌面', pinnedList, true);
    appendSection('备忘录库', otherList, false);
    drawerList.appendChild(frag);
    if (query) drawerFocusIdx = 0;
    else if (drawerFocusIdx >= drawerItems.length) drawerFocusIdx = drawerItems.length - 1;
    syncDrawerFocus();
  }

  function openColorPopover() {
    post({ type: 'activate' });
    const pop = h('div', { class: 'st-color-pop', role: 'radiogroup', 'aria-label': '选择便签颜色' });
    for (const c of COLORS) {
      pop.appendChild(h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': String(c.id === currentColor),
        class: 'st-swatch' + (c.id === 'auto' ? ' is-auto' : '') + (c.id === currentColor ? ' active' : ''),
        style: c.id === 'auto' ? null : { background: c.swatch },
        'aria-label': c.name,
        'data-tip': c.name,
        onclick: () => {
          applyColor(c.id);
          UI.closeMenus(0);
          post({ type: 'setColor', noteId: currentNoteId, color: c.id });
        },
      }));
    }
    pop.addEventListener('keydown', e => {
      const btns = Array.from(pop.children);
      const idx = btns.indexOf(document.activeElement);
      if (idx < 0) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); btns[(idx + 1) % btns.length].focus(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); btns[(idx - 1 + btns.length) % btns.length].focus(); }
    });
    const menu = UI.popover(pop, colorBtn, { cls: 'st-color-menu', alignRight: true, allowFocus: true });
    if (menu) {
      const act = pop.querySelector('.st-swatch.active') || pop.firstElementChild;
      if (act && document.activeElement === colorBtn && colorBtn.matches(':focus-visible')) act.focus();
    }
  }

  function requestPasteImage(file, dropRange) {
    if (!editable || !file) return;
    if (file.size > 12 * 1024 * 1024) { UI.toast('图片超过 12 MB 限制'); return; }
    const noteId = currentNoteId;
    const sel = window.getSelection();
    const range = dropRange || (sel.rangeCount && sel.getRangeAt(0).cloneRange());
    if (!range || !ed.contains(range.commonAncestorContainer)) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (!editable || noteId !== currentNoteId) return;
      const dataUrl = String(reader.result || '');
      const comma = dataUrl.indexOf(',');
      if (comma < 0) return;
      const base64 = dataUrl.slice(comma + 1);
      const mime = (file.type || 'image/png').toLowerCase();
      const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'png';
      const reqId = 'stimg_' + (imgReqSeq++);
      const timer = setTimeout(() => {
        pendingImageSaves.delete(reqId);
        if (statusEl.textContent === '正在插入图片…') {
          statusEl.classList.add('error');
          statusEl.textContent = '插入图片超时';
        }
      }, 15000);
      pendingImageSaves.set(reqId, { timer, noteId, range });
      statusEl.classList.remove('fade', 'error');
      statusEl.textContent = '正在插入图片…';
      post({ type: 'pasteImage', reqId, noteId, base64, ext });
    };
    readingImages++;
    reader.onloadend = () => { readingImages--; };
    try { reader.readAsDataURL(file); }
    catch (e) { readingImages--; UI.toast('图片读取失败'); }
  }

  function onImageSaved(m) {
    const reqId = String(m.reqId || '');
    const entry = pendingImageSaves.get(reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingImageSaves.delete(reqId);
    if (!editable || entry.noteId !== currentNoteId || !ed.contains(entry.range.commonAncestorContainer)) return;
    if (m.error || !m.url) {
      UI.toast(m.error || '图片插入失败');
      return;
    }
    ed.focus();
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(entry.range);
    const imgHtml = '<img src="' + esc(m.url) + '"' + (m.fileName ? ' data-file="' + esc(m.fileName) + '"' : '') + '>';
    document.execCommand('insertHTML', false, imgHtml);
    hydrateBody();
    sendCurrentHtml(false, null, true);
  }

  function requestCopyImage(p) {
    if (!host) return Promise.resolve(false);
    return new Promise(resolve => {
      const reqId = 'stcp_' + (copyReqSeq++);
      const timer = setTimeout(() => {
        pendingCopyReqs.delete(reqId);
        resolve(false);
      }, 15000);
      pendingCopyReqs.set(reqId, { resolve, timer });
      post({ type: 'copyImage', reqId, fileName: p.fileName || '', base64: p.base64 || '' });
    });
  }

  function onCopyImageResult(m) {
    const reqId = String(m.reqId || '');
    const entry = pendingCopyReqs.get(reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingCopyReqs.delete(reqId);
    entry.resolve(!!m.ok);
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindEvents() {
    let pastePlainNext = false;
    const redoBtn = tools.querySelector('button[data-action="redo"]');
    if (redoBtn) redoBtn.innerHTML = icon('redo');
    for (const btn of tools.querySelectorAll('button[data-action]')) {
      btn.addEventListener('mousedown', e => e.preventDefault());
      btn.addEventListener('click', () => {
        const act = btn.dataset.action;
        if (act === 'h1') toggleHeading();
        else if (act === 'bold') toggleBold();
        else if (act === 'highlight') toggleHighlight();
        else if (act === 'dash') toggleList('dash');
        else if (act === 'checklist') toggleList('checklist');
        else if (act === 'undo') undo();
        else if (act === 'redo') redo();
      });
    }

    ed.addEventListener('beforeinput', e => {
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
        if (e.cancelable) {
          e.preventDefault();
          if (e.inputType === 'historyUndo') undo(); else redo();
        }
      }
    });

    ed.addEventListener('mousedown', e => {
      const li = e.target.closest && e.target.closest('ul.checklist > li');
      if (editable && li) {
        const rect = li.getBoundingClientRect();
        if (e.clientX - rect.left <= 26 && e.clientY - rect.top <= 28) {
          e.preventDefault();
          RichCore.toggleChecklistItem(li, autoSortChecklist);
          sendCurrentHtml(false, null, true);
          return;
        }
      }
      if (editable && e.target === ed) {
        const last = ed.lastElementChild;
        if (last && e.clientY > last.getBoundingClientRect().bottom) {
          e.preventDefault();
          ed.focus();
          if (last.tagName === 'TABLE' || last.tagName === 'HR') {
            const d = h('div', null, h('br'));
            ed.appendChild(d);
            RichCore.setCaret(d, 0);
          } else {
            RichCore.setCaretEnd(last);
          }
        }
      }
    });

    ed.addEventListener('click', e => {
      const card = e.target.closest && e.target.closest('.att-card, .link-card');
      if (card) {
        e.preventDefault();
        if (card.classList.contains('link-card')) {
          const u = card.getAttribute('data-url');
          if (u) post({ type: 'openExternal', url: u });
        } else {
          flushPendingEdit();
          post({ type: 'open', noteId: currentNoteId });
        }
        return;
      }
      const a = e.target.closest && e.target.closest('a');
      if (a) {
        e.preventDefault();
        const linkedId = a.getAttribute('data-note-id') || ((a.getAttribute('href') || '').startsWith('#note:') ? a.getAttribute('href').slice(6) : '');
        const href = a.getAttribute('href') || '';
        if (linkedId) { flushPendingEdit(); post({ type: 'open', noteId: linkedId }); }
        else if (/^(https?:|mailto:)/i.test(href)) post({ type: 'openExternal', url: href });
        else { flushPendingEdit(); post({ type: 'open', noteId: currentNoteId }); }
      }
    });

    ed.addEventListener('dblclick', e => {
      if (e.target && e.target.tagName === 'IMG' && ed.contains(e.target) && typeof MediaViewer !== 'undefined') {
        e.preventDefault();
        const imgs = Array.from(ed.querySelectorAll('img'));
        const items = imgs.map(im => ({
          url: im.getAttribute('src') || im.src,
          fileName: im.getAttribute('data-file') || '',
          name: im.getAttribute('alt') || im.getAttribute('data-file') || '图片',
          isSketch: im.hasAttribute('data-sketch'),
        }));
        MediaViewer.openImage(items, Math.max(0, imgs.indexOf(e.target)), { compact: true });
      }
    });

    ed.addEventListener('keydown', e => {
      if (!editable || e.isComposing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'z' || (k === 'y' && !e.shiftKey)) {
          e.preventDefault();
          if (k === 'y' || e.shiftKey) redo(); else undo();
          return;
        }
        if (e.shiftKey) {
          const uk = e.key.toUpperCase();
          if (uk === 'V') { pastePlainNext = true; setTimeout(() => { pastePlainNext = false; }, 120); return; }
          if (uk === 'T') { e.preventDefault(); toggleHeading(); return; }
          if (uk === 'L') { e.preventDefault(); toggleList('checklist'); return; }
          if (uk === '7' || e.code === 'Digit7') { e.preventDefault(); toggleList('bullet'); return; }
          if (uk === '8' || e.code === 'Digit8') { e.preventDefault(); toggleList('dash'); return; }
          if (uk === '9' || e.code === 'Digit9') { e.preventDefault(); toggleList('ol'); return; }
          if (uk === 'E') { e.preventDefault(); toggleHighlight(); return; }
          if (uk === 'S' || uk === 'X') { e.preventDefault(); toggleInlineCmd('strikeThrough'); return; }
        } else {
          if (k === 'b') { e.preventDefault(); toggleBold(); return; }
          if (k === 'i') { e.preventDefault(); toggleInlineCmd('italic'); return; }
          if (k === 'u') { e.preventDefault(); toggleInlineCmd('underline'); return; }
          if (k === 'n') { e.preventDefault(); newBtn.click(); return; }
        }
      }

      if (e.key === 'Tab') {
        const sel = window.getSelection();
        if (sel.anchorNode && RichCore.closestInRoot(ed, sel.anchorNode, 'li')) {
          e.preventDefault();
          RichCore.indentList(ed, e.shiftKey);
          sendCurrentHtml(false, null, true);
          return;
        }
        e.preventDefault();
        document.execCommand('insertText', false, '    ');
        return;
      }

      if (e.key === ' ') {
        if (RichCore.tryAutoMarkdownPrefix(ed, stickyHooks)) { e.preventDefault(); return; }
        RichCore.tryAutoUrlBeforeCaret(ed);
      }

      if (e.key === 'Enter' && !e.shiftKey) {
        RichCore.tryAutoUrlBeforeCaret(ed);
        if (RichCore.tryAutoHrOrFence(ed, stickyHooks)) { e.preventDefault(); return; }
        const sel = window.getSelection();
        if (sel.rangeCount && sel.isCollapsed) {
          const li = RichCore.closestInRoot(ed, sel.anchorNode, 'li');
          if (li && RichCore.handleChecklistEnter(li, sel.getRangeAt(0), stickyHooks)) {
            e.preventDefault();
            return;
          }
          const hd = RichCore.closestInRoot(ed, sel.anchorNode, 'h1, h2, h3');
          if (hd && hd.parentElement === ed) {
            const r = sel.getRangeAt(0);
            const tail = r.cloneRange();
            tail.selectNodeContents(hd);
            tail.setStart(r.endContainer, r.endOffset);
            if (tail.toString().trim() === '') {
              e.preventDefault();
              const div = h('div', null, h('br'));
              hd.after(div);
              RichCore.setCaret(div, 0);
              sendCurrentHtml(false, null, true);
              return;
            }
          }
        }
      }

      if (e.key === 'Backspace') {
        const sel = window.getSelection();
        if (sel.rangeCount && sel.isCollapsed) {
          const r = sel.getRangeAt(0);
          const blk = RichCore.topBlockOf(ed, r.startContainer, true);
          if (blk && (/^H[1-3]$/.test(blk.tagName) || blk.tagName === 'BLOCKQUOTE' || blk.classList.contains('mono'))) {
            const pre = r.cloneRange();
            pre.selectNodeContents(blk);
            pre.setEnd(r.startContainer, r.startOffset);
            if (pre.toString().replace(/\u200b/g, '') === '') {
              e.preventDefault();
              RichCore.convertBlockTag(ed, blk, 'div', stickyHooks);
              return;
            }
          }
        }
      }
    });

    ed.addEventListener('paste', e => {
      if (!editable) return;
      const cd = e.clipboardData;
      if (!cd) return;
      const items = Array.from(cd.items || []);
      const imgItem = items.find(it => it.kind === 'file' && /^image\//i.test(it.type));
      if (imgItem) {
        e.preventDefault();
        const file = imgItem.getAsFile();
        if (file) requestPasteImage(file);
        return;
      }
      const plainOnly = pastePlainNext;
      pastePlainNext = false;
      const html = !plainOnly ? cd.getData('text/html') : '';
      if (html) {
        e.preventDefault();
        document.execCommand('insertHTML', false, sanitizeHtml(html));
        hydrateBody();
        sendCurrentHtml(false, null, true);
        return;
      }
      const text = cd.getData('text/plain');
      if (text) {
        e.preventDefault();
        document.execCommand('insertText', false, text);
      }
    });

    ed.addEventListener('dragover', e => {
      if (editable && e.dataTransfer && e.dataTransfer.types && e.dataTransfer.types.includes('Files')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }
    });
    ed.addEventListener('drop', e => {
      e.preventDefault();
      if (!editable || !e.dataTransfer || !e.dataTransfer.files) return;
      const imgFile = Array.from(e.dataTransfer.files).find(f => /^image\//i.test(f.type));
      if (!imgFile) return;
      let range = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (!range || !ed.contains(range.startContainer)) {
        range = document.createRange();
        range.selectNodeContents(ed);
        range.collapse(false);
      }
      requestPasteImage(imgFile, range);
    });
    ed.addEventListener('blur', () => flushPendingEdit());
    ed.addEventListener('compositionstart', () => { composing = true; });
    ed.addEventListener('compositionend', () => {
      composing = false;
      sendCurrentHtml(false, 'composition', false);
    });
    ed.addEventListener('input', e => {
      if (suppressInput || !editable) return;
      if (!ed.firstChild) {
        ed.innerHTML = '<div><br></div>';
        RichCore.setCaret(ed.firstChild, 0);
      }
      const plainTyping = e.inputType === 'insertText' || e.inputType === 'deleteContentBackward' || e.inputType === 'insertCompositionText';
      if (!plainTyping || ed.childElementCount !== lastChildCount) {
        hydrateBody();
      }
      if (!composing) {
        const g = (e.inputType === 'insertText' || e.inputType === 'deleteContentBackward') ? e.inputType : null;
        sendCurrentHtml(false, g, !g);
      } else {
        updateMetaIndicators();
        updateTitleOptimistic();
      }
    });

    document.addEventListener('selectionchange', () => {
      if (document.activeElement === ed) scheduleFormatButtons();
    });

    switcherBtn.addEventListener('click', () => openDrawer());
    drawerQuery.addEventListener('input', () => {
      if (drawerClearBtn) drawerClearBtn.hidden = !drawerQuery.value.trim();
      clearTimeout(drawerSearchTimer);
      drawerSearchTimer = setTimeout(renderDrawerList, 80);
    });
    if (drawerClearBtn) {
      drawerClearBtn.addEventListener('click', () => {
        drawerQuery.value = '';
        drawerClearBtn.hidden = true;
        renderDrawerList();
        drawerQuery.focus();
      });
    }
    drawerQuery.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (drawerQuery.value) {
          drawerQuery.value = '';
          if (drawerClearBtn) drawerClearBtn.hidden = true;
          renderDrawerList();
        } else {
          openDrawer(false);
        }
        return;
      }
      if (drawerSearchTimer && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter')) {
        renderDrawerList();
      }
      if (e.key === 'ArrowDown' && drawerItems.length) {
        e.preventDefault();
        drawerFocusIdx = (drawerFocusIdx + 1) % drawerItems.length;
        syncDrawerFocus();
      } else if (e.key === 'ArrowUp' && drawerItems.length) {
        e.preventDefault();
        drawerFocusIdx = drawerFocusIdx <= 0 ? drawerItems.length - 1 : drawerFocusIdx - 1;
        syncDrawerFocus();
      } else if (e.key === 'Enter' && drawerItems.length) {
        e.preventDefault();
        const target = drawerItems[drawerFocusIdx >= 0 ? drawerFocusIdx : 0];
        if (target) selectDrawerNote(target.id);
      }
    });

    const triggerNew = () => {
      flushPendingEdit();
      openDrawer(false);
      pendingFocusNew = true;
      post({ type: 'activate' });
      post({ type: 'createNote', color: currentColor });
    };
    newBtn.addEventListener('click', triggerNew);
    drawerNewBtn.addEventListener('click', triggerNew);

    colorBtn.addEventListener('click', e => {
      e.stopPropagation();
      openColorPopover();
    });
    pinBtn.addEventListener('click', () => {
      const next = !currentPinned;
      updatePinState(next);
      post({ type: 'togglePinOnTop', pinned: next });
    });
    openBtn.addEventListener('click', () => { flushPendingEdit(); post({ type: 'open', noteId: currentNoteId }); });
    unlockOpenBtn.addEventListener('click', () => post({ type: 'open', noteId: currentNoteId }));
    collapseBtn.addEventListener('click', () => { flushPendingEdit(); post({ type: 'dismiss' }); });

    bar.addEventListener('mousedown', e => {
      if (e.button !== 0 || e.target.closest('button')) return;
      e.preventDefault();
      post({ type: 'dragStart' });
    });
    for (const handle of document.querySelectorAll('.st-resize[data-dir]')) {
      handle.addEventListener('mousedown', e => {
        if (e.button !== 0) return;
        e.preventDefault();
        post({ type: 'resizeStart', dir: handle.dataset.dir });
      });
    }
    window.addEventListener('mouseup', () => {
      post({ type: 'dragEnd' });
      post({ type: 'resizeEnd' });
    });
    window.addEventListener('blur', () => flushPendingEdit());
    window.addEventListener('pagehide', () => flushPendingEdit());
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushPendingEdit(); });

    document.addEventListener('keydown', e => {
      if (e.key === 'Tab') openingFocusUntil = 0;
      if (e.key === 'Escape' && !composing) {
        e.preventDefault();
        if (typeof MediaViewer !== 'undefined' && MediaViewer.isOpen()) { MediaViewer.close(); return; }
        if (UI.isMenuOpen()) { UI.closeMenus(0); return; }
        if (!drawer.hidden) { openDrawer(false); return; }
        flushPendingEdit();
        ed.blur();
        post({ type: 'escape' });
      }
    });
    switcherBtn.addEventListener('focus', () => {
      if (Date.now() > openingFocusUntil) return;
      openingFocusUntil = 0;
      if (editable && drawer.hidden) ed.focus({ preventScroll: true });
      else switcherBtn.blur();
    });
    document.addEventListener('contextmenu', e => {
      e.preventDefault();
      if (e.target && e.target.tagName === 'IMG' && ed.contains(e.target)) {
        const img = e.target;
        UI.menu([
          { label: '大图预览', icon: 'image', action: () => {
            if (typeof MediaViewer !== 'undefined') {
              const imgs = Array.from(ed.querySelectorAll('img'));
              const items = imgs.map(im => ({ url: im.getAttribute('src') || im.src, fileName: im.getAttribute('data-file') || '', name: im.getAttribute('alt') || '图片' }));
              MediaViewer.openImage(items, Math.max(0, imgs.indexOf(img)), { compact: true });
            }
          } },
          { label: '复制图片', icon: 'copy', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.copyImageToClipboard(img); } },
          editable ? { sep: true } : null,
          editable ? { label: '删除图片', icon: 'trash', danger: true, action: () => { img.remove(); sendCurrentHtml(false, null, true); } } : null,
        ], e.clientX, e.clientY);
        return;
      }
      if (ed.contains(e.target)) {
        const sel = window.getSelection();
        const hasSel = !!(sel && !sel.isCollapsed && ed.contains(sel.anchorNode));
        UI.menu([
          editable ? { label: '剪切', icon: 'scissors', shortcut: 'Ctrl+X', disabled: !hasSel, action: () => { ed.focus(); document.execCommand('cut'); } } : null,
          { label: '复制', icon: 'copy', shortcut: 'Ctrl+C', disabled: !hasSel, action: () => { ed.focus(); document.execCommand('copy'); } },
          editable ? { label: '粘贴', icon: 'clipboard', shortcut: 'Ctrl+V', action: async () => {
            ed.focus();
            try { const t = await navigator.clipboard.readText(); if (t) document.execCommand('insertText', false, t); }
            catch (err) { document.execCommand('paste'); }
          } } : null,
          editable ? { label: '粘贴为纯文本', icon: 'plainText', shortcut: 'Ctrl+Shift+V', action: async () => {
            ed.focus();
            try { const t = await navigator.clipboard.readText(); if (t) document.execCommand('insertText', false, t); }
            catch (err) { UI.toast('请使用 Ctrl+Shift+V'); }
          } } : null,
          { sep: true },
          { label: '全选', shortcut: 'Ctrl+A', action: () => { ed.focus(); document.execCommand('selectAll'); } },
        ], e.clientX, e.clientY);
      }
    });
  }

  if (host) {
    host.addEventListener('message', ev => {
      const m = ev.data;
      if (!m || typeof m !== 'object') return;
      if (m.type === 'theme') {
        document.documentElement.setAttribute('data-theme', m.dark ? 'dark' : 'light');
        if (m.style) document.documentElement.setAttribute('data-style', String(m.style));
        if (m.accent) document.documentElement.setAttribute('data-accent', String(m.accent));
      }
      else if (m.type === 'state') onState(m);
      else if (m.type === 'status') onStatus(m);
      else if (m.type === 'prepareClose') {
        if (composing || readingImages || pendingImageSaves.size) {
          UI.toast('便利贴仍在输入或插入图片，请完成后再退出。');
          post({ type: 'closePrepared', request: m.request, ok: false });
          return;
        }
        closingRequest = m.request;
        document.body.inert = true;
        const unconfirmed = pendingEditSeq;
        flushPendingEdit();
        // 主窗口重载或上次保存失败时，旧序号不会再被确认。用新序号重发当前内容一次。
        if (unconfirmed && pendingEditSeq === unconfirmed && editable) {
          lastSentHtml = null;
          postLatestHtml();
        }
        // WebView preserves ordering: editHtml reaches the host before closePrepared.
        post({ type: 'closePrepared', request: m.request, ok: true, stickySeq: pendingEditSeq });
      }
      else if (m.type === 'cancelCloseSave' && closingRequest === m.request) {
        closingRequest = null;
        document.body.inert = false;
      }
      else if (m.type === 'imageSaved') onImageSaved(m);
      else if (m.type === 'copyImageResult') onCopyImageResult(m);
      else if (m.type === 'toast' && m.message) UI.toast(String(m.message));
      else if (m.type === 'viewState') {
        updatePinState(!!m.pinned);
        const exp = !!m.expanded;
        if (exp && !prevExpanded) {
          openingFocusUntil = Date.now() + 300;
          if (editable && drawer.hidden) ed.focus({ preventScroll: true });
          else if (document.activeElement && document.activeElement.closest('.st-bar')) document.activeElement.blur();
        }
        prevExpanded = exp;
      }
    });
  }

  if (typeof MediaViewer !== 'undefined' && host) {
    MediaViewer.configureHost({
      isNative: true,
      copyImage: requestCopyImage,
      saveMediaAs: (p) => post({ type: 'saveMediaAs', fileName: p.fileName || '', name: p.name || '', base64: p.base64 || '' }),
      openMediaFile: (p) => post({ type: 'openMediaFile', fileName: p.fileName || '', name: p.name || '' }),
      revealMediaFile: (p) => post({ type: 'revealMediaFile', fileName: p.fileName || '', name: p.name || '' }),
    });
  }

  initIcons();
  bindEvents();
  post({ type: 'ready' });
})();
