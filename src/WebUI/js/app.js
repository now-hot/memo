/* 备忘录 v2 · 主控制器（三栏导航、智能文件夹、虚拟列表与画廊、密码锁、快捷键协调） */
'use strict';

const App = (function () {
  let nav = { kind: 'all' };
  let selectedIds = new Set();
  let activeNoteId = null;
  let lastClickedId = null;
  let rangeEndId = null;
  let galleryEditing = false;
  let searchQuery = '';
  let searchCache = null;
  let cachedSearchChars = 0;
  let searchQuickFilter = null; // 'pinned' | 'locked' | 'checklist' | 'attachment'
  let resultWindow = null;
  let cachedVisibleList = [];
  let showCreatedDate = false;
  let dragPayload = null;
  let quickNoteSequence = 0;
  let editorSelectionGeneration = 0;
  let folderBeforeLock = null;
  let hotkeyStatus = { active: true, spec: 'ctrl+alt+n' };

  const PAPER_OPTIONS = [
    { id: 'none',    label: '空白',   cls: '' },
    { id: 'lines-s', label: '窄横线', cls: 'bg-lines-s' },
    { id: 'lines-m', label: '中横线', cls: 'bg-lines-m' },
    { id: 'lines-l', label: '宽横线', cls: 'bg-lines-l' },
    { id: 'grid-s',  label: '小方格', cls: 'bg-grid-s' },
    { id: 'grid-m',  label: '中方格', cls: 'bg-grid-m' },
    { id: 'grid-l',  label: '大方格', cls: 'bg-grid-l' },
  ];

  const desktopSync = DesktopStickySync.create({
    renderNoteList: () => renderNoteList(),
    renderNoteSelectionClasses: () => renderNoteSelectionClasses(),
    updateToolbarDisabledState: () => updateToolbarDisabledState(),
    renderAll: (autoSelect) => renderAll(autoSelect),
    refreshNoteRowInList: (note) => refreshNoteRowInList(note),
    openEditorForSelection: () => openEditorForSelection(),
    openNoteById: (id) => openNoteById(id),
    ensureUnlockedSession: () => ensureUnlockedSession(),
  });

  const attachmentsView = AttachmentsView.create({
    openNoteById: (id) => openNoteById(id),
  });

  const exportHistory = NoteExportHistory.create({
    getNav: () => nav,
    ensureUnlockedSession: () => ensureUnlockedSession(),
    renderAll: (autoSelect) => renderAll(autoSelect),
    selectImportedNote: (note) => {
      if (nav.kind === 'attachments' || nav.kind === 'trash') nav = { kind: 'all' };
      selectedIds = new Set([note.id]);
      activeNoteId = note.id;
      lastClickedId = note.id;
      updateViewModeClasses();
      renderAll(false);
    },
  });

  const settingsModal = SettingsModal.create({
    paperOptions: PAPER_OPTIONS,
    getHotkeyStatus: () => hotkeyStatus,
    getQuickNoteSequence: () => quickNoteSequence,
    promptCreatePassword: () => promptCreatePassword(),
    syncTraySettings: (announce) => syncTraySettings(announce),
    syncDesktopNote: (en) => desktopSync.syncDesktopNote(en),
    applyTheme: () => applyTheme(),
    applyEditorLayout: () => applyEditorLayout(),
    pushDesktopNote: (seq, includeIndex) => desktopSync.pushDesktopNote(seq, includeIndex),
    renderAll: (autoSelect) => renderAll(autoSelect),
  });

  async function boot() {
    paintStaticIcons();
    try {
      await Store.init();
    } catch (e) {
      const actions = h('div', { class: 'multi-actions' });
      if (Bridge.isWV2) actions.appendChild(h('button', { class: 'pill-btn', text: '打开数据目录', onclick: () => Bridge.call('openDataFolder') }));
      actions.appendChild(h('button', { class: 'primary-btn', text: '重新加载', onclick: () => location.reload() }));
      $('#app').replaceChildren(h('section', { class: 'center-state', role: 'alert' },
        h('div', { class: 'cs-title', text: '无法打开笔记库' }),
        h('div', { class: 'cs-sub muted', text: e.message }), actions));
      return;
    }
    Editor.init();

    applyTheme();
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (Store.settings.theme === 'system') applyTheme();
    });

    applyLayoutSettings();
    syncTraySettings(false);
    bindToolbarEvents();
    attachmentsView.bindEvents();
    bindResizers();
    bindGlobalShortcuts();

    let closingRequest = null;
    window.onHostEvent = async (ev, payload) => {
      if (ev === 'beforeClose') {
        const request = payload?.request ?? 0;
        closingRequest = request;
        const sequence = quickNoteSequence;
        document.body.inert = true;
        let ok = false;
        try {
          await Editor.finishTransfers();
          if (payload?.stickySeq && payload.stickySeq !== desktopSync.acknowledgedEdit)
            throw new Error('便利贴的最后一次编辑尚未接收，请检查便利贴后重试。');
          await Store.flushForUpdate();
          if (Store.getSaveStatus().status !== 'saved') throw new Error('保存期间内容发生变化，请重试。');
          ok = true;
        } catch (e) { UI.toast('保存失败，应用将保持打开：' + e.message); }
        if (closingRequest !== request) return;
        try {
          await Bridge.call('finishCloseSave', { ok, sequence, request });
        } finally {
          if (closingRequest === request) {
            document.body.inert = false;
            closingRequest = null;
          }
        }
      } else if (ev === 'cancelCloseSave' && payload?.request === closingRequest) {
        closingRequest = null;
        document.body.inert = false;
      } else if (ev === 'desktopNoteEnabled' && payload && typeof payload.enabled === 'boolean') {
        for (const control of $$('input[name="desktopNoteEnabled"]')) control.checked = payload.enabled;
        await desktopSync.syncDesktopNote(payload.enabled);
      } else if (ev === 'desktopNoteAction' && payload) {
        await desktopSync.handleDesktopNoteAction(payload);
      } else if (ev === 'quickNote') {
        let saved = false;
        try {
          saved = await handleIncomingQuickNote(payload || {});
        } catch (e) {
          UI.toast('速记保存失败：' + e.message);
        } finally {
          if (payload && Number.isInteger(payload.sequence)) {
            quickNoteSequence = Math.max(quickNoteSequence, payload.sequence);
            await Bridge.call('finishQuickNote', { sequence: payload.sequence, saved });
          }
        }
      }
    };
    window.addEventListener('beforeunload', () => { Editor.flushPendingChange(); Store.flush(); });

    desktopSync.syncDesktopNote();
    restoreLastSessionState();
    renderAll(selectedIds.size === 0);
  }

  function restoreLastSessionState() {
    const s = Store.settings || {};
    if (s.lastNav && typeof s.lastNav === 'object') {
      const k = s.lastNav.kind;
      if (k === 'all' || k === 'trash' || k === 'attachments') nav = { kind: k };
      else if (k === 'folder' && Store.getFolder(s.lastNav.id)) nav = { kind: 'folder', id: s.lastNav.id };
      else if (k === 'smart' && Store.getSmartFolder(s.lastNav.id)) nav = { kind: 'smart', id: s.lastNav.id };
    }
    if (s.lastNoteId) {
      const n = Store.getNote(s.lastNoteId);
      if (n && !n.deletedAt && !Store.isFolderSealed(n.folderId)) {
        selectedIds = new Set([n.id]);
        activeNoteId = n.id;
        lastClickedId = n.id;
      }
    }
    updateViewModeClasses();
  }

  function paintStaticIcons() {
    $('#btn-sidebar').innerHTML = icon('sidebar');
    $('#btn-sidebar2').innerHTML = icon('sidebar');
    $('#btn-sidebar3').innerHTML = icon('sidebar');
    $('#view-seg button[data-view="list"]').innerHTML = icon('list');
    $('#view-seg button[data-view="gallery"]').innerHTML = icon('gallery');
    $('#btn-delete').innerHTML = icon('trash');
    $('#btn-list-more').innerHTML = icon('more');
    $('.search-ic', $('#listpane')).innerHTML = icon('search');
    $('.search-ic', $('#findbar')).innerHTML = icon('search');
    $('#att-search-ic').innerHTML = icon('search');
    $('#search-clear').innerHTML = icon('xfill');

    $('#btn-back').innerHTML = icon('chevL');
    $('#btn-compose').innerHTML = icon('compose');
    for (const button of $$('.editor-actions [data-tool-icon]')) {
      button.innerHTML = icon(button.dataset.toolIcon);
    }
    $('#btn-more').innerHTML = icon('more');

    $('#btn-new-folder').innerHTML = icon('folderPlus');
    $('#btn-settings').innerHTML = icon('gear');
    if ($('#btn-empty-trash')) $('#btn-empty-trash').innerHTML = icon('trash');
    if ($('#gm-move')) $('#gm-move').innerHTML = icon('move');
    if ($('#gm-pin')) $('#gm-pin').innerHTML = icon('pin');
    if ($('#gm-delete')) $('#gm-delete').innerHTML = icon('trash');
    if ($('#gm-cancel')) $('#gm-cancel').innerHTML = icon('x');
    if ($('#esb-focus')) $('#esb-focus').innerHTML = icon('focus');
    if ($('#esb-shortcuts')) $('#esb-shortcuts').innerHTML = icon('keyboard');

    $('.lock-big').innerHTML = icon('lock');
    $('.empty-ic').innerHTML = '<img class="empty-brand-icon" src="assets/memo-icon.svg" alt="" aria-hidden="true">';
    $('.multi-stack').innerHTML = icon('copy');
  }

  /* ---------------- 主题、布局与托盘热键 ---------------- */
  const VALID_THEME_STYLES = new Set(['pure-white', 'warm-paper', 'stationery', 'sage']);
  const VALID_ACCENT_COLORS = new Set(['sage', 'sand', 'terracotta', 'slate']);

  function applyTheme() {
    const pref = Store.settings.theme || 'system';
    const isDark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const style = VALID_THEME_STYLES.has(Store.settings.themeStyle) ? Store.settings.themeStyle : 'pure-white';
    const accent = VALID_ACCENT_COLORS.has(Store.settings.accentColor) ? Store.settings.accentColor : 'sage';
    const root = document.documentElement;
    root.setAttribute('data-theme', isDark ? 'dark' : 'light');
    root.setAttribute('data-style', style);
    root.setAttribute('data-accent', accent);
    Bridge.call('setTheme', { dark: isDark, style, accent });
  }

  function applyEditorLayout() {
    const s = Store.settings;
    const fs = Math.max(12, Math.min(24, Number(s.editorFontSize) || 15.5));
    s.editorFontSize = fs;
    const widthMap = { standard: '780px', wide: '1040px', full: 'none' };
    const maxW = widthMap[s.editorWidth] || '780px';
    document.documentElement.style.setProperty('--editor-font-size', fs + 'px');
    document.documentElement.style.setProperty('--editor-max-w', maxW);
    $('#app').classList.toggle('list-collapsed', !!s.listCollapsed && s.viewMode !== 'gallery');
    const zoomEl = $('#esb-zoom');
    if (zoomEl) zoomEl.textContent = Math.round((fs / 15.5) * 100) + '%';
    const focusEl = $('#esb-focus');
    if (focusEl) {
      focusEl.classList.toggle('active', !!s.listCollapsed);
      focusEl.setAttribute('aria-pressed', String(!!s.listCollapsed));
      focusEl.setAttribute('data-tip', s.listCollapsed ? '退出专注（显示列表）' : '专注模式（隐藏列表）');
    }
  }

  function adjustEditorFontSize(delta) {
    const cur = Number(Store.settings.editorFontSize) || 15.5;
    const next = delta === 0 ? 15.5 : Math.max(12, Math.min(24, Math.round((cur + delta) * 2) / 2));
    if (next === cur && delta !== 0) return;
    Store.settings.editorFontSize = next;
    applyEditorLayout();
    Store.save();
    UI.toast('正文字号：' + next + 'px');
  }

  function applyLayoutSettings() {
    const s = Store.settings;
    document.documentElement.style.setProperty('--sb-w', (s.sidebarWidth || 224) + 'px');
    document.documentElement.style.setProperty('--list-w', (s.listWidth || 296) + 'px');
    $('#app').classList.toggle('sb-collapsed', !!s.sidebarCollapsed);
    applyEditorLayout();
    updateViewModeClasses();
  }

  async function syncTraySettings(announceConflict) {
    const hotkey = Store.settings.quickNoteHotkey || 'ctrl+alt+n';
    try {
      const res = await Bridge.call('setTrayConfig', {
        closeToTray: Store.settings.closeToTray !== false,
        hotkey,
      });
      const active = hotkey === 'off' ? true : (res && typeof res.hotkeyActive === 'boolean' ? res.hotkeyActive : true);
      hotkeyStatus = { active, spec: hotkey };
      if (announceConflict && Bridge.isWV2 && hotkey !== 'off' && !active) {
        UI.toast('全局快捷键已被其他应用占用，请切换其他组合键');
      }
    } catch (e) { }
  }

  async function handleIncomingQuickNote(p) {
    const text = String(p.content || '').trim();
    if (Store.isFolderSealed('notes')) {
      await Bridge.call('showMainWindow');
      if (!(await ensureUnlockedSession())) return false;
    }
    if (!text && p.openInMain) {
      if (nav.kind === 'attachments' || nav.kind === 'trash') nav = { kind: 'all' };
      updateViewModeClasses();
      await handleNewNote();
      return true;
    }
    if (!text) return true;
    const note = Store.createNote('notes', textToHtml(text));
    await Store.flushForUpdate();
    if (p.openInMain) {
      nav = { kind: 'all' };
      selectedIds = new Set([note.id]);
      activeNoteId = note.id;
      lastClickedId = note.id;
      if (Store.settings.viewMode === 'gallery') galleryEditing = true;
      updateViewModeClasses();
      renderAll(false);
      if (Store.settings.viewMode !== 'gallery') revealNoteRow(note);
    } else {
      renderAll(false);
      UI.toast('已保存快速备忘录');
    }
    return true;
  }

  function updateViewModeClasses() {
    const vm = Store.settings.viewMode || 'list';
    const isAtt = nav.kind === 'attachments';
    $$('#view-seg button').forEach(b => {
      const selected = b.getAttribute('data-view') === vm;
      b.classList.toggle('active', selected);
      b.setAttribute('aria-pressed', String(selected));
    });
    const app = $('#app');
    app.classList.toggle('att-mode', isAtt);
    $('#attpane').hidden = !isAtt;
    const sealed = nav.kind === 'folder' && Store.isFolderSealed(nav.id);
    app.classList.toggle('gallery-grid', !isAtt && vm === 'gallery' && !galleryEditing && !sealed);
    app.classList.toggle('gallery-open', !isAtt && vm === 'gallery' && galleryEditing);
    const editorOpen = app.classList.contains('gallery-open');
    const compose = $('#btn-compose');
    compose.disabled = nav.kind === 'trash';
    const composeBar = isAtt ? $('.att-toolbar') : editorOpen ? $('.editor-toolbar') : $('.list-head');
    if (compose.parentElement !== composeBar) composeBar.insertBefore(compose, editorOpen ? $('.editor-actions') : null);
    const sidebarToggle = $('#btn-sidebar2');
    const toggleBar = editorOpen ? $('.editor-toolbar') : $('.list-toolbar');
    if (sidebarToggle.parentElement !== toggleBar) toggleBar.prepend(sidebarToggle);
    $('#btn-back').hidden = !(!isAtt && vm === 'gallery' && galleryEditing);
    $('#notelist').classList.toggle('gallery', vm === 'gallery');
  }

  /* ---------------- 侧边栏：文件夹、智能文件夹、最近删除、标签 ---------------- */
  function renderSidebar() {
    const tree = $('#folder-tree');
    tree.innerHTML = '';
    const notes = Store.data.notes;
    const activeNotes = notes.filter(n => !n.deletedAt);
    const trashCount = notes.length - activeNotes.length;
    const folderCounts = new Map();
    const childrenByParent = new Map();
    for (const folder of Store.data.folders) {
      const siblings = childrenByParent.get(folder.parentId) || [];
      siblings.push(folder);
      childrenByParent.set(folder.parentId, siblings);
    }
    for (const note of activeNotes) {
      let folder = Store.getFolder(note.folderId);
      const seen = new Set();
      while (folder && !seen.has(folder.id)) {
        seen.add(folder.id);
        folderCounts.set(folder.id, (folderCounts.get(folder.id) || 0) + 1);
        folder = Store.getFolder(folder.parentId);
      }
    }
    const folderStats = { counts: folderCounts, children: childrenByParent };

    const library = h('div', { class: 'sb-group' });
    tree.appendChild(library);
    library.appendChild(makeSidebarRow({
      active: nav.kind === 'all',
      iconName: 'tray',
      name: '所有备忘录',
      count: activeNotes.length,
      onclick: () => switchNav({ kind: 'all' }),
    }));

    const attCount = Store.attachmentCount();
    library.appendChild(makeSidebarRow({
      active: nav.kind === 'attachments',
      iconName: 'paperclip',
      name: '附件浏览',
      count: attCount,
      onclick: () => switchNav({ kind: 'attachments' }),
    }));

    const rootSection = h('div', {
      class: 'sb-sec-title sb-hdr',
      ondragover: e => { if (dragPayload && dragPayload.type === 'folder') { e.preventDefault(); rootSection.classList.add('drop-target'); } },
      ondragleave: e => { if (!rootSection.contains(e.relatedTarget)) rootSection.classList.remove('drop-target'); },
      ondrop: e => {
        rootSection.classList.remove('drop-target');
        if (dragPayload && dragPayload.type === 'folder') {
          e.preventDefault();
          moveFolderTo(dragPayload.folderId, null);
        }
      },
    }, '本机文件夹');

    tree.appendChild(rootSection);
    const localFolders = h('div', { class: 'sb-group' });
    tree.appendChild(localFolders);
    const defaultFolder = Store.getFolder('notes');
    if (defaultFolder) renderFolderSubtree(localFolders, defaultFolder, 0, folderStats);
    const topUserFolders = Store.data.folders.filter(f => !f.system && !f.parentId);
    topUserFolders.forEach(f => renderFolderSubtree(localFolders, f, 0, folderStats));

    if (Store.data.smartFolders.length) {
      tree.appendChild(h('div', { class: 'sb-sec-title' }, '智能文件夹'));
      const smartFolders = h('div', { class: 'sb-group' });
      tree.appendChild(smartFolders);
      Store.data.smartFolders.forEach(sf => {
        const cnt = activeNotes.filter(n => Store.matchSmartFolder(n, sf)).length;
        smartFolders.appendChild(makeSidebarRow({
          active: nav.kind === 'smart' && nav.id === sf.id,
          iconName: 'smart',
          name: sf.name,
          count: cnt,
          onclick: () => switchNav({ kind: 'smart', id: sf.id }),
          onmore: (btn) => openSmartFolderMenu(sf, btn),
        }));
      });
    }

    $('#sidebar-trash').replaceChildren(makeSidebarRow({
      cls: 'trash',
      active: nav.kind === 'trash',
      iconName: 'trash',
      name: '最近删除',
      count: trashCount,
      onclick: () => switchNav({ kind: 'trash' }),
      ondropNote: (ids) => { deleteNotesWithConfirm(ids); },
      onmore: trashCount > 0 ? (btn) => {
        UI.menuFor(btn, [
          { label: '清空“最近删除”…', icon: 'trash', danger: true, action: () => emptyTrash() },
        ]);
      } : null,
    }));

    const tags = Store.allTags();
    if (tags.length) {
      const heading = h('div', { class: 'sb-sec-title' }, '标签');
      tree.appendChild(heading);
      if (nav.kind === 'tags' && nav.tags.length > 1) {
        const mode = h('select', { id: 'tag-match', 'aria-label': '标签匹配方式' },
          h('option', { value: 'all', text: '匹配全部' }), h('option', { value: 'any', text: '匹配任一' }));
        mode.value = nav.match || 'all';
        mode.onchange = () => {
          nav.match = mode.value;
          renderAll(true);
          $('#tag-match').focus();
        };
        heading.appendChild(mode);
      }
      const cloud = h('div', { class: 'tag-cloud' });
      const allActive = nav.kind === 'tags' && (!nav.tags || nav.tags.length === 0);
      cloud.appendChild(h('button', {
        type: 'button', 'aria-pressed': String(allActive),
        class: 'tag-chip' + (allActive ? ' active' : ''),
        text: '所有标签',
        onclick: () => switchNav({ kind: 'tags', tags: [] }),
      }));
      tags.forEach(([tag, cnt]) => {
        const isSel = nav.kind === 'tags' && (nav.tags || []).includes(tag);
        const chip = h('button', {
          type: 'button', 'aria-pressed': String(isSel),
          class: 'tag-chip' + (isSel ? ' active' : ''),
          text: '#' + tag,
          'data-tip': cnt + ' 个备忘录 · 可拖入备忘录打标 · 右键管理',
          'data-tag': tag,
          onclick: () => toggleTagFilter(tag),
          oncontextmenu: (e) => { e.preventDefault(); openTagContextMenu(tag, e.clientX, e.clientY); },
          ondragover: (e) => { if (dragPayload && dragPayload.type === 'notes') { e.preventDefault(); chip.classList.add('drop-target'); } },
          ondragleave: () => chip.classList.remove('drop-target'),
          ondrop: async (e) => {
            chip.classList.remove('drop-target');
            if (!dragPayload || dragPayload.type !== 'notes') return;
            e.preventDefault();
            let applied = 0;
            for (const id of dragPayload.ids) {
              const n = Store.getNote(id);
              if (!n || n.deletedAt || (n.locked && !Store.isUnlockedSession())) continue;
              if ((n.tags || []).includes(tag)) continue;
              const html = await Store.getNoteHtml(n);
              const nextHtml = (html || '') + '<div>#' + esc(tag) + '</div>';
              await Store.updateNoteHtml(n, nextHtml, true);
              applied++;
            }
            if (applied) { renderAll(false); UI.toast('已为 ' + applied + ' 篇备忘录添加 #' + tag); }
          },
        });
        cloud.appendChild(chip);
      });
      tree.appendChild(cloud);
    }
  }

  function renderFolderSubtree(container, folder, depth, folderStats) {
    container.appendChild(makeFolderNode(folder, depth, folderStats));
    if (!folder.collapsed) {
      const children = folderStats.children.get(folder.id) || [];
      children.forEach(ch => renderFolderSubtree(container, ch, depth + 1, folderStats));
    }
  }

  function makeFolderNode(folder, depth, folderStats) {
    const sealed = Store.isFolderSealed(folder.id);
    const secured = Store.isFolderProtected(folder.id);
    const children = folderStats.children.get(folder.id) || [];
    const cnt = folderStats.counts.get(folder.id) || 0;
    return makeSidebarRow({
      active: nav.kind === 'folder' && nav.id === folder.id,
      depth,
      hasChildren: children.length > 0,
      collapsed: !!folder.collapsed,
      onToggleCollapse: () => { folder.collapsed = !folder.collapsed; Store.save(); renderSidebar(); },
      iconName: secured ? (sealed ? 'lock' : 'unlock') : 'folder',
      name: folder.name,
      count: sealed ? '' : cnt,
      draggable: !folder.system && !sealed,
      folderId: folder.id,
      onclick: () => switchNav({ kind: 'folder', id: folder.id }),
      ondropNote: ids => moveNotesTo(ids, folder.id),
      ondropFolder: !folder.system ? srcId => moveFolderTo(srcId, folder.id) : null,
      onmore: btn => openFolderMenu(folder, btn),
    });
  }

  function makeSidebarRow(o) {
    const row = h('div', {
      class: 'sb-row' + (o.active ? ' active' : '') + (o.cls ? ' ' + o.cls : ''),
      style: o.depth ? { paddingLeft: (8 + o.depth * 16) + 'px' } : null,
      draggable: o.draggable ? 'true' : null,
      onclick: o.onclick,
      oncontextmenu: o.onmore ? (e) => { e.preventDefault(); o.onmore({ getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) }); } : null,
    });

    const open = h('button', {
      type: 'button', class: 'sb-open', 'aria-current': o.active ? 'page' : null,
    }, h('span', { class: 'sb-ic', html: icon(o.iconName) }), h('span', { class: 'sb-name', text: o.name }),
      h('span', { class: 'sb-cnt' + (o.onmore ? ' has-more' : ''), text: String(o.count) }));
    row.appendChild(open);
    if (o.hasChildren) {
      const chev = h('button', {
        type: 'button', class: 'sb-chev',
        'aria-label': (o.collapsed ? '展开' : '折叠') + o.name, 'aria-expanded': String(!o.collapsed),
        html: icon(o.collapsed ? 'chevR' : 'chevD'),
        onclick: e => { e.stopPropagation(); o.onToggleCollapse(); },
      });
      row.appendChild(chev);
    }
    if (o.onmore) {
      const moreBtn = h('button', {
        class: 'sb-more',
        'aria-label': o.name + '的更多操作',
        html: icon('dots'),
        onclick: (e) => { e.stopPropagation(); o.onmore(moreBtn); },
      });
      row.appendChild(moreBtn);
    }

    if (o.draggable && o.folderId) {
      row.addEventListener('dragstart', (e) => {
        dragPayload = { type: 'folder', folderId: o.folderId };
        row.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', o.folderId);
        e.dataTransfer.setData('application/x-memo-item', 'folder');
      });
      row.addEventListener('dragend', () => { row.classList.remove('dragging'); dragPayload = null; });
    }

    const isDescendantFolder = (ancestorId, targetId) => {
      let cur = Store.getFolder(targetId);
      while (cur) {
        if (cur.id === ancestorId) return true;
        cur = cur.parentId ? Store.getFolder(cur.parentId) : null;
      }
      return false;
    };

    if (o.ondropNote || o.ondropFolder) {
      row.addEventListener('dragover', (e) => {
        if (!dragPayload) return;
        if (dragPayload.type === 'notes' && o.ondropNote) { e.preventDefault(); row.classList.add('drop-target'); }
        else if (dragPayload.type === 'folder' && o.ondropFolder && dragPayload.folderId !== o.folderId && !isDescendantFolder(dragPayload.folderId, o.folderId)) {
          e.preventDefault(); row.classList.add('drop-target');
        }
      });
      row.addEventListener('dragleave', (e) => { if (!row.contains(e.relatedTarget)) row.classList.remove('drop-target'); });
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drop-target');
        if (!dragPayload) return;
        if (dragPayload.type === 'notes' && o.ondropNote) o.ondropNote(dragPayload.ids);
        else if (dragPayload.type === 'folder' && o.ondropFolder && !isDescendantFolder(dragPayload.folderId, o.folderId)) o.ondropFolder(dragPayload.folderId);
        dragPayload = null;
      });
    }
    return row;
  }

  function switchNav(nextNav) {
    cleanupEmptyActiveNote();
    nav = nextNav;
    galleryEditing = false;
    if (nextNav && (nextNav.kind === 'all' || nextNav.kind === 'folder' || nextNav.kind === 'smart' || nextNav.kind === 'trash' || nextNav.kind === 'attachments')) {
      Store.settings.lastNav = Object.assign({}, nextNav);
      Store.save();
    }
    updateViewModeClasses();
    renderAll(true);
  }

  function toggleTagFilter(tag) {
    cleanupEmptyActiveNote();
    let cur = nav.kind === 'tags' ? (nav.tags || []).slice() : [];
    if (cur.includes(tag)) cur = cur.filter(t => t !== tag);
    else cur.push(tag);
    nav = cur.length ? { kind: 'tags', tags: cur, match: nav.match || 'all' } : { kind: 'all' };
    galleryEditing = false;
    updateViewModeClasses();
    renderAll(true);
    const chip = $$('.tag-chip').find(button => button.dataset.tag === tag);
    if (chip) chip.focus({ preventScroll: true });
  }

  /* ---------------- 笔记过滤、排序与虚拟列表/画廊 ---------------- */
  function getFilteredNotes() {
    const q = searchQuery.trim().toLowerCase();
    const folderIds = nav.kind === 'folder' ? new Set(Store.descendantFolderIds(nav.id)) : null;
    const smartFolder = nav.kind === 'smart' ? Store.getSmartFolder(nav.id) : null;
    let list = Store.data.notes.filter(n => {
      if (nav.kind === 'trash') return !!n.deletedAt;
      if (n.deletedAt) return false;
      if (nav.kind === 'folder') {
        if (!folderIds.has(n.folderId)) return false;
      } else if (nav.kind === 'smart') {
        if (!smartFolder || !Store.matchSmartFolder(n, smartFolder)) return false;
      } else if (nav.kind === 'tags') {
        if (n.locked) return false;
        const tags = nav.tags || [];
        if (!tags.length) return n.tags && n.tags.length > 0;
        const hasTag = t => (n.tags || []).includes(t);
        return nav.match === 'any' ? tags.some(hasTag) : tags.every(hasTag);
      }
      return true;
    });

    if (searchQuickFilter) {
      list = list.filter(n => {
        if (searchQuickFilter === 'pinned') return !!n.pinned;
        if (searchQuickFilter === 'locked') return !!n.locked;
        if (n.locked) return false;
        if (searchQuickFilter === 'checklist') return !!n.hasChecklist;
        if (searchQuickFilter === 'attachment') return !!n.hasAttachment;
        return true;
      });
    }

    if (q) {
      // Cache only during an active search. Never serialize the index or retain protected text.
      if (!searchCache) searchCache = new WeakMap();
      list = list.filter(n => {
        const title = n.title || '';
        const plain = n.plain || '';
        if (n.locked) {
          searchCache.delete(n);
          return title.toLowerCase().includes(q);
        }
        let entry = searchCache.get(n);
        if (!entry || entry.plain !== plain || entry.title !== title || entry.folderId !== n.folderId) {
          if (entry) {
            cachedSearchChars -= entry.plain.length + entry.title.length;
            searchCache.delete(n);
          }
          entry = { plain, title, folderId: n.folderId, body: plain.toLowerCase(), heading: title.toLowerCase() };
          if (cachedSearchChars + plain.length + title.length <= 4 * 1024 * 1024 &&
              (!Store.hasPassword() || !Store.isFolderProtected(n.folderId))) {
            cachedSearchChars += plain.length + title.length;
            searchCache.set(n, entry);
          }
        }
        return entry.body.includes(q) || entry.heading.includes(q);
      });
    } else {
      searchCache = null;
      cachedSearchChars = 0;
    }

    const { sortBy, sortDir } = getActiveSort();
    const mul = sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (nav.kind !== 'trash' && !!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      if (sortBy === 'title') return mul * (a.title || '').localeCompare(b.title || '', 'zh-CN');
      if (sortBy === 'created') return mul * (a.created - b.created);
      return mul * (a.modified - b.modified);
    });
    return list;
  }

  function getActiveSort() {
    let sortBy = Store.settings.sortBy || 'edited';
    let sortDir = Store.settings.sortDir || 'desc';
    if (nav.kind === 'folder') {
      const f = Store.getFolder(nav.id);
      if (f && f.sortBy) sortBy = f.sortBy;
      if (f && f.sortDir) sortDir = f.sortDir;
    } else if (nav.kind === 'smart') {
      const sf = Store.getSmartFolder(nav.id);
      if (sf && sf.sortBy) sortBy = sf.sortBy;
      if (sf && sf.sortDir) sortDir = sf.sortDir;
    }
    return { sortBy, sortDir };
  }

  function getNavTitle() {
    if (nav.kind === 'all') return '所有备忘录';
    if (nav.kind === 'trash') return '最近删除';
    if (nav.kind === 'folder') { const f = Store.getFolder(nav.id); return f ? f.name : '备忘录'; }
    if (nav.kind === 'smart') { const sf = Store.getSmartFolder(nav.id); return sf ? sf.name : '智能文件夹'; }
    if (nav.kind === 'tags') {
      const t = nav.tags || [];
      return t.length ? t.map(x => '#' + x).join(' ') : '所有标签';
    }
    return '备忘录';
  }

  function highlightMatchHtml(str, q) {
    const s = str || '';
    if (!q) return esc(s);
    const lq = q.toLowerCase();
    const ls = s.toLowerCase();
    let pos = 0, idx, out = '';
    while ((idx = ls.indexOf(lq, pos)) >= 0) {
      out += esc(s.slice(pos, idx)) + '<mark>' + esc(s.slice(idx, idx + q.length)) + '</mark>';
      pos = idx + q.length;
    }
    out += esc(s.slice(pos));
    return out;
  }

  function buildSearchSnippet(note, q) {
    if (note.locked) return '已锁定';
    if (!q) return esc(note.preview || '无附加文本');
    const plain = (note.plain || '').replace(/\n+/g, ' ');
    const idx = plain.toLowerCase().indexOf(q.toLowerCase());
    if (idx < 0) return esc(note.preview || '无附加文本');
    const start = Math.max(0, idx - 14);
    const sub = (start > 0 ? '…' : '') + plain.slice(start, start + 68);
    return highlightMatchHtml(sub, q);
  }

  function renderNoteList() {
    const box = $('#notelist');
    const list = getFilteredNotes();
    cachedVisibleList = list;
    const stickySet = desktopSync.getDesktopStickySet();
    const previousWindow = resultWindow;
    const scrollTop = previousWindow && previousWindow.nav === nav &&
      previousWindow.query === searchQuery && previousWindow.filter === searchQuickFilter &&
      previousWindow.gallery === (Store.settings.viewMode === 'gallery') ? box.scrollTop : 0;
    resultWindow = null;
    $('#list-title').textContent = getNavTitle();
    $('#list-count').textContent = list.length + ' 个备忘录';

    renderSearchQuickTokens();

    box.innerHTML = '';
    if (nav.kind === 'folder' && Store.isFolderSealed(nav.id)) {
      $('#list-count').textContent = '已锁定';
      return list;
    }
    if (!list.length) {
      box.appendChild(h('div', { style: { padding: '44px 16px', textAlign: 'center', color: 'var(--text-3)', fontSize: '13px' }, text: searchQuery || searchQuickFilter ? '无匹配结果' : '没有备忘录' }));
      return list;
    }

    const pinned = nav.kind === 'trash' ? [] : list.filter(n => n.pinned);
    const others = nav.kind === 'trash' ? list : list.filter(n => !n.pinned);
    const { sortBy } = getActiveSort();
    const useDateGroups = Store.settings.groupByDate && sortBy !== 'title' && nav.kind !== 'trash';
    const isGallery = (Store.settings.viewMode === 'gallery');
    const makeItem = isGallery
      ? (n, vis) => makeGalleryCard(n, vis)
      : (n, vis) => makeNoteRow(n, vis, stickySet);

    if (list.length > 120) {
      const showFolder = ['all', 'smart', 'tags'].includes(nav.kind) || !!searchQuery.trim();
      resultWindow = {
        box, list, nav, query: searchQuery, filter: searchQuickFilter, gallery: isGallery,
        makeItem, groups: [], width: -1, columns: 1, gap: 0,
        rowHeight: isGallery ? 196 : showFolder ? 78 : 64,
      };
      box.style.setProperty('--result-row-height', resultWindow.rowHeight + 'px');
    }

    const renderGroup = (title, groupIcon, items) => {
      if (!items.length) return;
      if (title) {
        box.appendChild(h('div', { class: 'nl-group' }, groupIcon ? h('span', { html: icon(groupIcon) }) : null, title));
      }
      const rows = h('div', { class: isGallery ? 'gal-grid' : '' });
      if (resultWindow) {
        const space = h('div', { class: 'result-space' }, rows);
        resultWindow.groups.push({ items, space, rows, first: 0, end: 0 });
        box.appendChild(space);
      } else {
        items.forEach(n => rows.appendChild(makeItem(n, list)));
        box.appendChild(rows);
      }
    };

    if (pinned.length) renderGroup('置顶', 'pin', pinned);

    if (useDateGroups) {
      const groups = [];
      let cur = null;
      for (const n of others) {
        const ts = sortBy === 'created' ? n.created : n.modified;
        const g = dateGroup(ts);
        if (!cur || cur.key !== g.key) { cur = { key: g.key, label: g.label, items: [] }; groups.push(cur); }
        cur.items.push(n);
      }
      groups.forEach(g => renderGroup(g.label, null, g.items));
    } else {
      renderGroup(pinned.length ? '备忘录' : null, null, others);
    }

    if (resultWindow) updateResultWindow(scrollTop);
    else if (previousWindow) box.scrollTop = 0;
    return list;
  }

  function updateResultWindow(restoreTop) {
    const state = resultWindow;
    if (!state || !state.box.clientWidth) return;
    const { box, groups, rowHeight } = state;
    if (state.width !== box.clientWidth) {
      state.width = box.clientWidth;
      if (state.gallery) {
        const grid = getComputedStyle(groups[0].rows);
        state.columns = grid.gridTemplateColumns.split(' ').length;
        state.gap = parseFloat(grid.rowGap) || 0;
      }
      for (const group of groups) {
        const lines = Math.ceil(group.items.length / state.columns);
        group.space.style.height = (lines * (rowHeight + state.gap) - state.gap) + 'px';
      }
    }
    if (typeof restoreTop === 'number') box.scrollTop = restoreTop;
    const viewport = box.getBoundingClientRect();
    const pitch = rowHeight + state.gap;
    const starts = groups.map(group => group.space.getBoundingClientRect().top);
    groups.forEach((group, i) => {
      const lines = Math.ceil(group.items.length / state.columns);
      const firstLine = Math.max(0, Math.min(lines, Math.floor((viewport.top - starts[i]) / pitch) - 3));
      const endLine = Math.max(0, Math.min(lines, Math.ceil((viewport.bottom - starts[i]) / pitch) + 3));
      const first = Math.min(group.items.length, firstLine * state.columns);
      const end = Math.min(group.items.length, endLine * state.columns);
      group.rows.style.top = (firstLine * pitch - (firstLine === lines ? state.gap : 0)) + 'px';
      if (first === group.first && end === group.end) return;
      while (group.first < first && group.rows.firstChild) {
        group.rows.firstChild.remove();
        group.first++;
      }
      while (group.end > end && group.rows.lastChild) {
        group.rows.lastChild.remove();
        group.end--;
      }
      if (!group.rows.firstChild) group.first = group.end = first;
      while (group.first > first) group.rows.prepend(state.makeItem(group.items[--group.first], state.list));
      while (group.end < end) group.rows.appendChild(state.makeItem(group.items[group.end++], state.list));
    });
  }

  function revealNoteRow(note) {
    const selector = '#notelist [data-id="' + CSS.escape(note.id) + '"]';
    let row = $(selector);
    if (!row && resultWindow) {
      const { box, groups, columns, rowHeight, gap } = resultWindow;
      for (const group of groups) {
        const index = group.items.indexOf(note);
        if (index === -1) continue;
        const offset = group.space.getBoundingClientRect().top - box.getBoundingClientRect().top;
        updateResultWindow(box.scrollTop + offset + Math.floor(index / columns) * (rowHeight + gap));
        row = $(selector);
        break;
      }
    }
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  function renderSearchQuickTokens() {
    let bar = $('#search-tokens');
    const show = document.activeElement === $('#search') || (bar && bar.contains(document.activeElement)) ||
      !!searchQuickFilter || !!searchQuery;
    if (!show) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = h('div', { id: 'search-tokens', class: 'search-tokens', role: 'group', 'aria-label': '快速筛选' });
      bar.addEventListener('focusout', () => setTimeout(renderSearchQuickTokens, 0));
      $('.search-wrap').after(bar);
      [
        { id: 'pinned', label: '置顶', ic: 'pin' },
        { id: 'locked', label: '已锁定', ic: 'lock' },
        { id: 'checklist', label: '清单', ic: 'checklist' },
        { id: 'attachment', label: '附件与表格', ic: 'image' },
      ].forEach(tok => {
        bar.appendChild(h('button', {
          type: 'button', class: 's-tok', 'data-filter': tok.id,
          html: icon(tok.ic) + '<span>' + tok.label + '</span>',
          onmousedown: e => e.preventDefault(),
          onclick: () => {
            searchQuickFilter = searchQuickFilter === tok.id ? null : tok.id;
            renderFilteredOnly(true);
          },
        }));
      });
    }
    Array.from(bar.children).forEach(button => {
      const selected = button.dataset.filter === searchQuickFilter;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
  }

  function makeNoteRow(note, visibleList, stickySet) {
    const q = searchQuery.trim();
    const sel = selectedIds.has(note.id);
    const showFolderBadge = nav.kind === 'all' || nav.kind === 'smart' || nav.kind === 'tags' || !!q;
    const folder = Store.getFolder(note.folderId);
    const ts = getActiveSort().sortBy === 'created' ? note.created : note.modified;

    const todoBadge = (!note.locked && note.todoTotal > 0)
      ? h('span', { class: 'note-todo-pill' + (note.todoDone >= note.todoTotal ? ' done' : ''), text: note.todoDone + '/' + note.todoTotal })
      : null;

    const row = h('div', {
      class: 'note-item' + (sel ? ' sel' : ''),
      'data-id': note.id,
      draggable: 'true',
      onclick: (e) => onNoteItemClick(e, note, visibleList),
      oncontextmenu: (e) => { e.preventDefault(); onNoteContextMenu(e, note, visibleList); },
    },
      h('div', { class: 'ni-body' },
        h('div', { class: 'ni-row1' },
          note.locked ? h('span', { class: 'ni-lock', html: icon(Store.isUnlockedSession() ? 'unlock' : 'lock') }) : null,
          Bridge.isWV2 && desktopSync.isDesktopStickyNote(note, stickySet) ? h('span', { class: 'ni-sticky', title: '桌面便利贴', html: icon('sticky') }) : null,
          h('span', { class: 'ni-title', html: highlightMatchHtml(note.title || '新备忘录', q) }),
          todoBadge
        ),
        h('div', { class: 'ni-row2' },
          h('span', { class: 'ni-date', text: nav.kind === 'trash' ? restDaysText(note.deletedAt) : fmtListDate(ts) }),
          h('span', { class: 'ni-prev', html: buildSearchSnippet(note, q) })
        ),
        showFolderBadge && folder ? h('div', { class: 'ni-folder' }, h('span', { html: icon('folder') }), h('span', { text: folder.name })) : null
      ),
      (!note.locked && note.thumb) ? h('img', { class: 'ni-thumb', src: note.thumb, loading: 'lazy' }) : null
    );

    bindNoteDrag(row, note);
    return row;
  }

  function makeGalleryCard(note, visibleList) {
    const q = searchQuery.trim();
    const sel = selectedIds.has(note.id);
    const ts = getActiveSort().sortBy === 'created' ? note.created : note.modified;
    const folder = Store.getFolder(note.folderId);
    let prevBox;
    if (note.locked) {
      prevBox = h('div', { class: 'gcard-preview locked-prev', html: icon(Store.isUnlockedSession() ? 'unlock' : 'lock') });
    } else if (note.thumb) {
      prevBox = h('div', { class: 'gcard-preview' }, h('img', { class: 'gp-img', src: note.thumb, loading: 'lazy' }));
    } else {
      const lines = (note.plain || '').split('\n').filter(Boolean).slice(1, 6);
      prevBox = h('div', { class: 'gcard-preview' },
        lines.length ? lines.map(l => h('div', { html: highlightMatchHtml(l, q) })) : h('div', { class: 'muted', text: '无附加文本' })
      );
    }

    const metaParts = [nav.kind === 'trash' ? restDaysText(note.deletedAt) : fmtListDate(ts)];
    if (folder && (nav.kind === 'all' || nav.kind === 'smart' || nav.kind === 'tags' || !!q)) metaParts.push(folder.name);
    if (!note.locked && note.todoTotal > 0) metaParts.push('待办 ' + note.todoDone + '/' + note.todoTotal);

    const card = h('div', {
      class: 'gcard' + (sel ? ' sel' : ''),
      'data-id': note.id,
      draggable: 'true',
      onclick: (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          onNoteItemClick(e, note, visibleList);
        } else {
          selectedIds = new Set([note.id]);
          activeNoteId = note.id;
          lastClickedId = note.id;
          galleryEditing = true;
          updateViewModeClasses();
          renderNoteSelectionClasses();
          openEditorForSelection();
        }
      },
      oncontextmenu: (e) => { e.preventDefault(); onNoteContextMenu(e, note, visibleList); },
    },
      prevBox,
      h('div', { class: 'gcard-meta' },
        h('div', { class: 'gcard-title', html: (note.pinned ? '<span class="gcard-pin">' + icon('pin') + '</span>' : '') + highlightMatchHtml(note.title || '新备忘录', q) }),
        h('div', { class: 'gcard-date', text: metaParts.join(' · ') })
      )
    );
    bindNoteDrag(card, note);
    return card;
  }

  function bindNoteDrag(elItem, note) {
    elItem.addEventListener('dragstart', (e) => {
      const ids = selectedIds.has(note.id) ? Array.from(selectedIds) : [note.id];
      dragPayload = { type: 'notes', ids };
      elItem.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', ids.join(','));
      e.dataTransfer.setData('application/x-memo-item', 'notes');
    });
    elItem.addEventListener('dragend', () => { elItem.classList.remove('dragging'); dragPayload = null; });
  }

  function restDaysText(deletedAt) {
    const left = Math.max(1, Math.ceil((30 * 86400000 - (Date.now() - deletedAt)) / 86400000));
    return '剩余 ' + left + ' 天';
  }

  /* ---------------- 选择逻辑与右侧编辑器状态 ---------------- */
  function onNoteItemClick(e, note, visibleList) {
    rangeEndId = note.id;
    if (e.shiftKey && lastClickedId) {
      const ids = visibleList.map(x => x.id);
      const a = ids.indexOf(lastClickedId), b = ids.indexOf(note.id);
      if (a >= 0 && b >= 0) {
        const [s, end] = a < b ? [a, b] : [b, a];
        selectedIds = new Set(ids.slice(s, end + 1));
      } else selectedIds = new Set([note.id]);
    } else if (e.ctrlKey || e.metaKey) {
      if (selectedIds.has(note.id)) selectedIds.delete(note.id);
      else selectedIds.add(note.id);
      lastClickedId = note.id;
    } else {
      if (activeNoteId && activeNoteId !== note.id) cleanupEmptyActiveNote();
      selectedIds = new Set([note.id]);
      lastClickedId = note.id;
    }
    activeNoteId = selectedIds.size === 1 ? Array.from(selectedIds)[0] : null;
    renderNoteSelectionClasses();
    openEditorForSelection();
  }

  function renderNoteSelectionClasses() {
    $$('#notelist [data-id]').forEach(el => {
      el.classList.toggle('sel', selectedIds.has(el.getAttribute('data-id')));
    });
    updateGalleryMultiBar();
  }

  function updateGalleryMultiBar() {
    const bar = $('#gallery-multi-bar');
    if (!bar) return;
    const show = Store.settings.viewMode === 'gallery' && !galleryEditing && selectedIds.size > 1;
    bar.hidden = !show;
    if (show) {
      $('#gallery-multi-text').textContent = '已选择 ' + selectedIds.size + ' 篇';
      const gmMove = $('#gm-move');
      if (gmMove) {
        gmMove.innerHTML = icon(nav.kind === 'trash' ? 'recover' : 'move');
        gmMove.setAttribute('data-tip', nav.kind === 'trash' ? '恢复所选' : '移到文件夹…');
        gmMove.setAttribute('aria-label', nav.kind === 'trash' ? '恢复所选' : '移到文件夹');
      }
      $('#gm-pin').hidden = nav.kind === 'trash';
    }
  }

  function updateEditorStatusBar(note, analyzed = false) {
    const bar = $('#editor-statusbar');
    if (!bar) return;
    if (!note || (note.locked && !Store.isUnlockedSession())) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    // Only freshly analyzed, unlocked notes have a complete plaintext index.
    const reuse = analyzed && !note.locked && typeof note.plain === 'string' &&
      Number.isFinite(note.todoTotal) && Number.isFinite(note.todoDone);
    const txt = reuse ? note.plain : domToText($('#editor')) || '';
    const chars = txt.replace(/\s/g, '').length;
    $('#esb-words').textContent = chars + ' 字';
    const todoEl = $('#esb-todo');
    const items = reuse ? null : $$('#editor ul.checklist > li');
    const total = reuse ? note.todoTotal : items.length;
    if (total) {
      const done = reuse ? note.todoDone : items.filter(li => li.getAttribute('data-checked') === 'true').length;
      todoEl.textContent = '待办 ' + done + '/' + total;
      todoEl.hidden = false;
    } else {
      todoEl.hidden = true;
    }
  }

  function renderBacklinks(note) {
    const box = $('#note-backlinks');
    if (!box) return;
    if (!note || note.deletedAt || (note.locked && !Store.isUnlockedSession()) || !Store.backlinksFor) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    const links = Store.backlinksFor(note.id);
    if (!links.length) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    box.hidden = false;
    box.replaceChildren(
      h('div', { class: 'bl-hdr', text: '被 ' + links.length + ' 篇备忘录引用' }),
      h('div', { class: 'bl-list' }, links.map(n => h('button', {
        type: 'button', class: 'bl-chip', text: n.title || '新备忘录',
        onclick: () => openNoteById(n.id),
      })))
    );
  }

  function cleanupEmptyActiveNote() {
    if (!activeNoteId) return;
    const prev = Store.getNote(activeNoteId);
    if (prev && !prev.deletedAt && Store.isNoteEmpty(prev) && !Editor.canUndo(prev.id) && !Editor.canRedo(prev.id)) {
      Store.purgeNotes([prev.id]);
      selectedIds.delete(prev.id);
      activeNoteId = null;
    }
  }

  async function openEditorForSelection() {
    const generation = ++editorSelectionGeneration;
    const scroll = $('#note-scroll');
    const lockSc = $('#lockscreen');
    const emptySc = $('#emptystate');
    const multiSc = $('#multistate');
    Editor.closeFindBar();

    const count = selectedIds.size;
    updateToolbarDisabledState();
    const sealed = nav.kind === 'folder' && Store.isFolderSealed(nav.id);
    const note = count === 1 ? Store.getNote(Array.from(selectedIds)[0]) : null;
    if (sealed || (note && note.locked && !Store.isUnlockedSession())) {
      Editor.load(null, '', true);
      updateEditorStatusBar(null);
      renderBacklinks(null);
      scroll.hidden = true; emptySc.hidden = true; multiSc.hidden = true; lockSc.hidden = false;
      $('.cs-title', lockSc).textContent = sealed ? '此文件夹已锁定' : '此备忘录已锁定';
      $('#lock-note-title').textContent = sealed ? getNavTitle() : note.title;
      $('button[type="submit"]', lockSc).textContent = sealed ? '解锁文件夹' : '查看备忘录';
      $('#lock-pw').value = '';
      $('#lock-msg').textContent = '';
      $('#lock-hint-btn').hidden = !Store.getPasswordHint();
      return;
    }

    if (count === 0) {
      Editor.load(null, '', true);
      updateEditorStatusBar(null);
      renderBacklinks(null);
      scroll.hidden = true; lockSc.hidden = true; multiSc.hidden = true; emptySc.hidden = false;
      $('#empty-text').textContent = Store.data.notes.every(n => n.deletedAt) ? '点按笔记列表中的新建按钮，写下第一条备忘录' : '未选择备忘录';
      return;
    }

    if (count > 1) {
      Editor.load(null, '', true);
      updateEditorStatusBar(null);
      renderBacklinks(null);
      scroll.hidden = true; lockSc.hidden = true; emptySc.hidden = true; multiSc.hidden = false;
      $('#multi-text').textContent = '已选择 ' + count + ' 个备忘录';
      $('#multi-move').textContent = nav.kind === 'trash' ? '恢复所选' : '移到…';
      $('#multi-pin').hidden = nav.kind === 'trash';
      return;
    }

    if (!note) { selectedIds.clear(); return openEditorForSelection(); }
    activeNoteId = note.id;
    if (!note.deletedAt && Store.settings.lastNoteId !== note.id) {
      Store.settings.lastNoteId = note.id;
      Store.save();
    }
    if (Editor.currentNoteId !== note.id) Editor.load(null, '', true);

    lockSc.hidden = true; emptySc.hidden = true; multiSc.hidden = true; scroll.hidden = false;
    const isTrash = !!note.deletedAt;
    $('#trash-banner').hidden = !isTrash;
    updateDateHeader(note);

    const html = await Store.getNoteHtml(note);
    if (generation !== editorSelectionGeneration || Store.getNote(note.id) !== note) return;
    Editor.load(note, html || '', isTrash);
    updateToolbarDisabledState();
    updateEditorStatusBar(note);
    renderBacklinks(note);
    const activeQuery = searchQuery.trim();
    if (activeQuery && !isTrash) Editor.runFind(activeQuery);
  }

  function updateDateHeader(note) {
    if (!note) return;
    const prefix = showCreatedDate ? '创建于 ' : '';
    const ts = showCreatedDate ? note.created : note.modified;
    $('#note-date').textContent = prefix + fmtFull(ts);
  }

  function updateHistoryButtons() {
    const id = selectedIds.size === 1 ? selectedIds.values().next().value : null;
    $('#btn-undo').disabled = !id || !Editor.canUndo(id);
    $('#btn-redo').disabled = !id || !Editor.canRedo(id);
  }

  function updateToolbarDisabledState() {
    const single = selectedIds.size === 1 ? Store.getNote(Array.from(selectedIds)[0]) : null;
    const inTrash = nav.kind === 'trash' || !!(single && single.deletedAt);
    const lockedScreen = !!(single && single.locked && !Store.isUnlockedSession());
    const canEdit = !!(single && !inTrash && !lockedScreen);
    updateHistoryButtons();

    $('#btn-delete').disabled = selectedIds.size === 0;
    $('#btn-format').disabled = !canEdit;
    $('#btn-checklist').disabled = !canEdit;
    $('#btn-table').disabled = !canEdit;
    $('#btn-image').disabled = !canEdit;
    $('#btn-attach').disabled = !canEdit;
    $('#btn-sketch').disabled = !canEdit;
    $('#btn-lock').disabled = !single || inTrash;
    $('#btn-share').disabled = !single || lockedScreen;
    $('#btn-more').disabled = !single;

    const stickyBtn = $('#btn-sticky');
    if (stickyBtn) {
      stickyBtn.hidden = !Bridge.isWV2;
      const canSticky = !!(single && !inTrash && !desktopSync.desktopBlockReason(single));
      const onDesktop = canSticky && desktopSync.isDesktopStickyNote(single);
      stickyBtn.disabled = !canSticky;
      stickyBtn.classList.toggle('accent', onDesktop);
      stickyBtn.setAttribute('aria-pressed', String(onDesktop));
      const stickyLabel = onDesktop ? '取消钉到桌面便利贴' : '钉到桌面便利贴';
      stickyBtn.setAttribute('aria-label', stickyLabel);
      stickyBtn.dataset.tip = stickyLabel;
    }

    const lockButton = $('#btn-lock');
    const protectedNote = !!(single && single.locked);
    const unlocked = protectedNote && Store.isUnlockedSession();
    const lockLabel = unlocked ? '笔记已临时解锁，查看锁定选项' :
      protectedNote ? '笔记已锁定，查看解锁选项' : '笔记锁定选项';
    lockButton.dataset.toolIcon = unlocked ? 'unlock' : 'lock';
    lockButton.innerHTML = icon(lockButton.dataset.toolIcon);
    lockButton.classList.toggle('accent', protectedNote);
    lockButton.setAttribute('aria-label', lockLabel);
    lockButton.dataset.tip = lockLabel;
  }

  // Targeted refresh for search/filter updates: skips sidebar rebuild and desktop sticky push.
  function renderFilteredOnly(autoSelectFirst) {
    if (nav.kind === 'attachments') {
      attachmentsView.render();
      return;
    }
    const list = renderNoteList();
    const visibleSet = new Set(list.map(n => n.id));
    for (const id of Array.from(selectedIds)) {
      if (!visibleSet.has(id)) selectedIds.delete(id);
    }
    if (selectedIds.size === 0 && autoSelectFirst && list.length > 0 && Store.settings.viewMode !== 'gallery') {
      selectedIds.add(list[0].id);
      lastClickedId = list[0].id;
      renderNoteSelectionClasses();
    } else {
      updateGalleryMultiBar();
    }
    activeNoteId = selectedIds.size === 1 ? Array.from(selectedIds)[0] : null;
    if (!activeNoteId || activeNoteId !== Editor.currentNoteId) {
      return openEditorForSelection();
    }
    if (nav.kind !== 'trash' && $('#findbar').hidden) Editor.runFind(searchQuery.trim());
    updateToolbarDisabledState();
  }

  function renderAll(autoSelectFirst) {
    if (nav.kind === 'folder') {
      if (!Store.getFolder(nav.id)) nav = folderBeforeLock && Store.getFolder(folderBeforeLock) ? { kind: 'folder', id: folderBeforeLock } : { kind: 'all' };
      let folder = Store.getFolder(nav.id);
      folderBeforeLock = null;
      while (folder) {
        if (folder.protected) folderBeforeLock = folder.id;
        folder = Store.getFolder(folder.parentId);
      }
    }
    renderSidebar();
    desktopSync.pushDesktopNote(null, true);
    if (nav.kind === 'attachments') {
      resultWindow = null;
      cachedVisibleList = [];
      $('#notelist').replaceChildren();
      ++editorSelectionGeneration;
      Editor.load(null, '', true);
      attachmentsView.render();
      return;
    }
    const list = renderNoteList();

    const visibleSet = new Set(list.map(n => n.id));
    for (const id of Array.from(selectedIds)) {
      if (!visibleSet.has(id)) selectedIds.delete(id);
    }
    const emptyTrashBtn = $('#btn-empty-trash');
    if (emptyTrashBtn) emptyTrashBtn.hidden = !(nav.kind === 'trash' && list.length > 0);
    const searchInp = $('#search');
    if (searchInp) {
      const scope = nav.kind === 'all' ? '全部备忘录' : getNavTitle();
      searchInp.placeholder = scope ? ('在「' + scope + '」中搜索') : '搜索';
    }
    if (selectedIds.size === 0 && autoSelectFirst && list.length > 0 && Store.settings.viewMode !== 'gallery') {
      selectedIds.add(list[0].id);
      activeNoteId = list[0].id;
      lastClickedId = list[0].id;
      renderNoteSelectionClasses();
    } else {
      updateGalleryMultiBar();
    }
    return openEditorForSelection();
  }

  function refreshNoteRowInList(note) {
    if (Store.settings.viewMode === 'gallery' && galleryEditing) return; // list pane is hidden while editing in gallery mode
    const itemEl = $('#notelist [data-id="' + CSS.escape(note.id) + '"]');
    if (itemEl && Store.settings.viewMode !== 'gallery') {
      const tEl = $('.ni-title', itemEl);
      const dEl = $('.ni-date', itemEl);
      const pEl = $('.ni-prev', itemEl);
      if (tEl) tEl.innerHTML = highlightMatchHtml(note.title || '新备忘录', searchQuery.trim());
      if (dEl) dEl.textContent = fmtListDate(note.modified);
      if (pEl) pEl.innerHTML = buildSearchSnippet(note, searchQuery.trim());
      const r1 = $('.ni-row1', itemEl);
      if (r1) {
        let pill = $('.note-todo-pill', r1);
        if (!note.locked && note.todoTotal > 0) {
          if (!pill) { pill = h('span', { class: 'note-todo-pill' }); r1.appendChild(pill); }
          pill.textContent = note.todoDone + '/' + note.todoTotal;
          pill.classList.toggle('done', note.todoDone >= note.todoTotal);
        } else if (pill) {
          pill.remove();
        }
      }
    } else if (!resultWindow) {
      renderNoteList();
      renderNoteSelectionClasses();
    }
  }

  async function onEditorChange(note, html) {
    const oldTags = (note.tags || []).join(',');
    const oldAttLen = (note.attachments || []).length;
    const oldHasChk = !!note.hasChecklist;
    const oldHasUnchk = !!note.hasUnchecked;
    try {
      await Store.updateNoteHtml(note, html, true);
    } catch (e) {
      UI.toast('无法保存笔记修改：' + e.message, { type: 'error' });
      return;
    }
    if (Store.getNote(note.id) !== note) return;
    if (Editor.currentNoteId === note.id) {
      updateDateHeader(note);
      updateEditorStatusBar(note, true);
    }
    refreshNoteRowInList(note);
    const newTags = (note.tags || []).join(',');
    if (oldTags !== newTags || oldAttLen !== (note.attachments || []).length ||
        oldHasChk !== !!note.hasChecklist || oldHasUnchk !== !!note.hasUnchecked) {
      renderSidebar();
    }
    if (note.id === Store.settings.desktopNoteId) desktopSync.pushDesktopNote(null, false);
  }

  /* ---------------- 新建、删除、移动、链接打开 ---------------- */
  async function handleNewNote() {
    const targetFolder = nav.kind === 'folder' ? nav.id : 'notes';
    if (Store.isFolderSealed(targetFolder) && !(await ensureUnlockedSession())) return;
    if (nav.kind === 'trash' || nav.kind === 'attachments') {
      nav = { kind: 'all' };
      updateViewModeClasses();
    }
    searchQuery = '';
    searchQuickFilter = null;
    $('#search').value = '';
    $('#search-clear').hidden = true;
    if (activeNoteId) {
      const cur = Store.getNote(activeNoteId);
      if (cur && !cur.deletedAt && cur.folderId === targetFolder && Store.isNoteEmpty(cur)) {
        if (Store.settings.viewMode === 'gallery') { galleryEditing = true; updateViewModeClasses(); }
        selectedIds = new Set([cur.id]);
        await renderAll(false);
        Editor.focusEnd();
        return;
      }
    }
    let initHtml = null;
    if (nav.kind === 'tags' && nav.tags && nav.tags.length) {
      const tag = Store.settings.newNoteStart || 'h1';
      initHtml = '<' + tag + '><br></' + tag + '><div>' + nav.tags.map(t => '#' + esc(t)).join(' ') + '</div>';
    }
    const note = Store.createNote(targetFolder, initHtml);
    const smart = nav.kind === 'smart' && Store.getSmartFolder(nav.id);
    if ((smart && !Store.matchSmartFolder(note, smart)) || (nav.kind === 'tags' && !nav.tags.length)) {
      nav = { kind: 'folder', id: note.folderId };
      updateViewModeClasses();
    }
    selectedIds = new Set([note.id]);
    activeNoteId = note.id;
    lastClickedId = note.id;
    if (Store.settings.viewMode === 'gallery') {
      galleryEditing = true;
      updateViewModeClasses();
    }
    await renderAll(false);
    if (Store.settings.viewMode !== 'gallery') revealNoteRow(note);
    setTimeout(() => {
      const firstBlk = $('#editor').firstElementChild;
      if (firstBlk) {
        $('#editor').focus();
        RichCore.setCaret(firstBlk, 0);
      }
    }, 20);
  }

  async function deleteNotesWithConfirm(ids) {
    if (!ids || !ids.length) return;
    const prevList = cachedVisibleList.slice();
    const removed = new Set(ids);
    const firstIdx = prevList.findIndex(n => removed.has(n.id));
    if (nav.kind === 'trash') {
      const ok = await UI.confirm('永久删除备忘录？', '此操作无法撤销，这 ' + ids.length + ' 个备忘录将被彻底清除。', '永久删除', true);
      if (!ok) return;
      Store.purgeNotes(ids);
      UI.toast('已永久删除');
    } else {
      const trashedIds = ids.filter(id => {
        const n = Store.getNote(id);
        return n && !Store.isNoteEmpty(n);
      });
      Store.trashNotes(ids);
      if (trashedIds.length) {
        UI.toast(trashedIds.length > 1 ? '已移到“最近删除” (' + trashedIds.length + ')' : '已移到“最近删除”', {
          action: {
            label: '撤销',
            onClick: () => {
              Store.recoverNotes(trashedIds);
              selectedIds = new Set([trashedIds[0]]);
              activeNoteId = trashedIds[0];
              renderAll(false);
            },
          },
        });
      } else {
        UI.toast('已移除空白备忘录');
      }
    }
    ids.forEach(id => selectedIds.delete(id));
    if (galleryEditing && selectedIds.size === 0) { galleryEditing = false; updateViewModeClasses(); }
    if (selectedIds.size === 0 && firstIdx >= 0 && Store.settings.viewMode !== 'gallery') {
      const remain = prevList.filter(n => !removed.has(n.id));
      const adj = remain[Math.min(firstIdx, remain.length - 1)];
      if (adj) {
        selectedIds = new Set([adj.id]);
        activeNoteId = adj.id;
        lastClickedId = adj.id;
      }
    }
    renderAll(selectedIds.size === 0);
  }

  async function emptyTrash() {
    const trashed = Store.data.notes.filter(n => !!n.deletedAt).map(n => n.id);
    if (!trashed.length) return;
    const ok = await UI.confirm('清空“最近删除”？', '永久删除其中的全部 ' + trashed.length + ' 个备忘录，此操作不可恢复。', '全部删除', true);
    if (!ok) return;
    Store.purgeNotes(trashed);
    selectedIds.clear();
    renderAll(true);
  }

  async function openNoteById(noteId) {
    let n = Store.getNote(noteId);
    if (!n && Store.data.folders.some(f => Store.isFolderSealed(f.id))) {
      const unlocked = await ensureUnlockedSession();
      if (unlocked) n = Store.getNote(noteId);
    }
    if (!n || n.deletedAt) { UI.toast('目标备忘录不存在或已删除'); return; }
    nav = { kind: 'all' };
    searchQuery = '';
    searchQuickFilter = null;
    $('#search').value = '';
    $('#search-clear').hidden = true;
    selectedIds = new Set([n.id]);
    activeNoteId = n.id;
    lastClickedId = n.id;
    if (Store.settings.viewMode === 'gallery') galleryEditing = true;
    updateViewModeClasses();
    await renderAll(false);
    if (Store.settings.viewMode !== 'gallery') revealNoteRow(n);
  }

  function filterByTag(tag) {
    const clean = String(tag || '').replace(/^#+/, '').toLowerCase();
    if (!clean) return;
    nav = { kind: 'tags', tags: [clean], match: 'all' };
    galleryEditing = false;
    updateViewModeClasses();
    renderAll(true);
  }

  /* ---------------- 右键菜单与工具栏菜单 ---------------- */
  function moveSubmenuItems(ids) {
    return Store.data.folders.map(f => ({
      icon: 'folder',
      label: f.name,
      checked: ids.length === 1 && Store.getNote(ids[0]) && Store.getNote(ids[0]).folderId === f.id,
      action: () => moveNotesTo(ids, f.id),
    }));
  }

  async function moveNotesTo(ids, targetId) {
    if (Store.isFolderSealed(targetId) && !(await ensureUnlockedSession())) return;
    if (!Store.isFolderProtected(targetId) && ids.some(id => {
      const n = Store.getNote(id);
      return n && Store.isFolderProtected(n.folderId);
    }) && !(await UI.confirm('移出加密文件夹？', '移出的笔记将按目标文件夹的保护方式保存。', '移出'))) return;
    if (Store.moveNotes(ids, targetId)) renderAll(true);
  }

  async function moveFolderTo(id, parentId) {
    if (parentId && Store.isFolderSealed(parentId) && !(await ensureUnlockedSession())) return;
    const folder = Store.getFolder(id);
    if (!folder) return;
    if (Store.isFolderProtected(id) && !folder.protected && !Store.isFolderProtected(parentId) &&
        !(await UI.confirm('移出加密文件夹？', '此文件夹将不再继承上级的加密保护。', '移出'))) return;
    if (Store.moveFolder(id, parentId)) {
      const parent = Store.getFolder(parentId);
      if (parent) parent.collapsed = false;
      renderAll(true);
    }
  }

  function recoverToOriginal(ids) {
    const fallbackUsed = ids.some(id => {
      const n = Store.getNote(id);
      return n && !Store.getFolder(n.folderId);
    });
    Store.recoverNotes(ids);
    renderAll(true);
    UI.toast(fallbackUsed ? '原文件夹已删除，已恢复到「备忘录」' : '笔记已恢复');
  }

  function onNoteContextMenu(e, note) {
    if (!selectedIds.has(note.id)) {
      selectedIds = new Set([note.id]);
      activeNoteId = note.id;
      renderNoteSelectionClasses();
      openEditorForSelection();
    }
    const ids = Array.from(selectedIds);
    if (nav.kind === 'trash') {
      UI.menu([
        { label: '恢复到原文件夹', icon: 'recover', action: () => recoverToOriginal(ids) },
        { label: '恢复到文件夹…', icon: 'move', submenu: moveSubmenuItems(ids) },
        { sep: true },
        { label: '永久删除…', icon: 'trash', danger: true, action: () => deleteNotesWithConfirm(ids) },
      ], e.clientX, e.clientY);
      return;
    }

    const allPinned = ids.every(id => Store.getNote(id) && Store.getNote(id).pinned);
    const items = [
      {
        label: allPinned ? '取消置顶' : '置顶备忘录',
        icon: allPinned ? 'pinOff' : 'pin',
        action: () => {
          ids.forEach(id => { const x = Store.getNote(id); if (x) x.pinned = !allPinned; });
          Store.save();
          renderAll(false);
        },
      },
      { label: '移到…', icon: 'move', submenu: moveSubmenuItems(ids) },
    ];
    if (ids.length === 1) {
      items.push(
        Bridge.isWV2 && !desktopSync.desktopBlockReason(note)
          ? (desktopSync.isDesktopStickyNote(note)
            ? { label: '取消钉到桌面', icon: 'pinOff', action: () => desktopSync.pinNoteToDesktop(null, note.id) }
            : { label: '钉到桌面便利贴', icon: 'sticky', action: () => desktopSync.pinNoteToDesktop(note) })
          : null,
        { label: note.locked ? '移除备忘录锁' : '锁定备忘录', icon: note.locked ? 'unlock' : 'lock', action: () => toggleNoteLock(note) },
        { label: '创建副本', icon: 'copy', action: () => duplicateNote(note) },
        { label: '导出为 Markdown…', icon: 'download', action: () => exportHistory.exportNote(note, 'md') }
      );
    }
    items.push(
      { sep: true },
      { label: '删除', icon: 'trash', danger: true, action: () => deleteNotesWithConfirm(ids) }
    );
    UI.menu(items, e.clientX, e.clientY);
  }

  async function duplicateNote(note) {
    let copy;
    try { copy = await Store.duplicateNote(note); }
    catch (e) { UI.toast('创建副本失败：' + e.message); return; }
    selectedIds = new Set([copy.id]);
    activeNoteId = copy.id;
    renderAll(false);
    UI.toast('已创建备忘录副本');
  }

  /* ---------------- 锁定备忘录与密码管理 ---------------- */
  async function promptCreatePassword() {
    const pw1 = h('input', { class: 'modal-input', type: 'password', placeholder: '输入密码' });
    const pw2 = h('input', { class: 'modal-input', type: 'password', placeholder: '再次验证密码' });
    const hint = h('input', { class: 'modal-input', type: 'text', placeholder: '密码提示（选填，推荐设置）' });
    const body = h('div', { class: 'form-grid' }, pw1, pw2, hint);
    const res = await UI.modal({
      icon: 'lock',
      title: '创建备忘录密码',
      message: '这个密码用于解锁加密文件夹和单篇备忘录。请妥善保管，忘记密码后无法恢复加密内容。',
      body,
      buttons: [
        { label: '取消', value: null },
        { label: '设好密码', primary: true, value: () => ({ pw1: pw1.value, pw2: pw2.value, hint: hint.value.trim() }) },
      ],
      validate: async v => {
        if (!v.pw1) return '密码不能为空';
        if (v.pw1 !== v.pw2) return '两次输入的密码不一致';
        v.warning = (await Store.setupPassword(v.pw1, v.hint)).warning;
        return null;
      },
    });
    if (!res) return false;
    if (res.warning) { UI.toast(res.warning, { type: 'error' }); return false; }
    UI.toast('备忘录密码已启用');
    return true;
  }

  async function ensureUnlockedSession() {
    if (!Store.hasPassword()) return promptCreatePassword();
    if (Store.isUnlockedSession()) return true;
    const pw = h('input', { class: 'modal-input', type: 'password', placeholder: '输入备忘录密码' });
    const hintStr = Store.getPasswordHint();
    const res = await UI.modal({
      icon: 'lock',
      title: '输入备忘录密码',
      message: hintStr ? ('密码提示：' + hintStr) : '输入密码以操作锁定的备忘录',
      body: pw,
      buttons: [{ label: '取消', value: null }, { label: '解锁', primary: true, value: () => pw.value }],
      validate: async (val) => {
        if (!val) return '请输入密码';
        try {
          const ok = await Store.unlockWithPassword(val);
          if (!ok) { pw.select(); return '密码不正确，请重试'; }
          return null;
        } catch (e) {
          return (e && e.message) || '解锁失败';
        }
      },
    });
    if (!res) return false;
    renderAll(false);
    return true;
  }

  async function toggleNoteLock(note) {
    if (!note) return;
    if (!note.locked) {
      if (!(await ensureUnlockedSession())) return;
      try {
        await Store.lockNote(note);
        UI.toast('已为此备忘录加锁');
        renderAll(false);
      } catch (e) { UI.toast('锁定失败：' + e.message); }
    } else {
      if (!(await ensureUnlockedSession())) return;
      try {
        await Store.unlockRemoveNoteLock(note);
        UI.toast('已移除此备忘录的密码锁');
        renderAll(false);
      } catch (e) { UI.toast('移除密码锁失败：' + e.message); }
    }
  }

  function openLockMenu(btn) {
    const note = activeNoteId ? Store.getNote(activeNoteId) : null;
    if (!note) return;
    const items = [];
    if (!note.locked) {
      items.push({ label: '锁定此备忘录', icon: 'lock', action: () => toggleNoteLock(note) });
    } else {
      if (!Store.isUnlockedSession()) {
        items.push({ label: '输入密码查看…', icon: 'unlock', action: () => $('#lock-pw').focus() });
      } else {
        items.push({ label: '立即锁定', icon: 'lock', action: lockWorkspace });
        items.push({ label: '移除此备忘录的锁', icon: 'unlock', action: () => toggleNoteLock(note) });
      }
    }
    if (Store.hasPassword() && Store.isUnlockedSession() && !note.locked) {
      items.push({ sep: true });
      items.push({ label: '立即锁定', icon: 'lock', action: lockWorkspace });
    }
    UI.menuFor(btn, items, { alignRight: true });
  }

  async function lockWorkspace() {
    try {
      await Editor.finishTransfers();
      await Store.lockSessionNow();
      onSessionLocked();
    } catch (e) { UI.toast('锁定未完成：' + e.message); }
  }

  function onSessionLocked() {
    resultWindow = null;
    cachedVisibleList = [];
    ++editorSelectionGeneration;
    Editor.clearHistory();
    if (typeof MediaViewer !== 'undefined') MediaViewer.close();
    UI.closeMenus(0);
    $$('#modal-layer .modal').reverse().forEach(box => { if (box._finish) box._finish(null); });
    Editor.load(null, '', true);
    $('#notelist').replaceChildren();
    $('#list-title').textContent = '';
    $('#list-count').textContent = '';
    $('#lock-note-title').textContent = '';
    $('#note-date').textContent = '';
    $('#att-body').replaceChildren();
    attachmentsView.resetSearch();
    $('#find-input').value = '';
    $('#replace-input').value = '';
    $('#search').value = searchQuery = '';
    $('#search-clear').hidden = true;
    if (nav.kind === 'tags') nav = { kind: 'all' };
    activeNoteId = null;
    selectedIds.clear();
    galleryEditing = false;
    renderAll(false);
    updateViewModeClasses();
    UI.toast('加密内容已锁定');
  }

  /* ---------------- 共享菜单、更多菜单与列表选项 ---------------- */
  function openShareMenu(btn) {
    const note = activeNoteId ? Store.getNote(activeNoteId) : null;
    if (!note) return;
    UI.menuFor(btn, [
      { header: '导出与共享' },
      { label: '导出为 Markdown (.md)…', icon: 'download', action: () => exportHistory.exportNote(note, 'md') },
      { label: '导出为纯文本 (.txt)…', icon: 'doc', action: () => exportHistory.exportNote(note, 'txt') },
      { label: '导出为网页 (.html)…', icon: 'share', action: () => exportHistory.exportNote(note, 'html') },
      { sep: true },
      {
        label: '拷贝全文为 Markdown', icon: 'copy', action: async () => {
          const html = await Store.getNoteHtml(note);
          await navigator.clipboard.writeText(htmlToMarkdown(html));
          UI.toast('已拷贝 Markdown 到剪贴板');
        },
      },
      {
        label: '拷贝纯文本', icon: 'copy', action: async () => {
          const html = await Store.getNoteHtml(note);
          await navigator.clipboard.writeText(htmlToText(html));
          UI.toast('已拷贝纯文本到剪贴板');
        },
      },
      { sep: true },
      { label: '从 Apple 备忘录 / 本地导入', icon: 'upload', submenu: exportHistory.buildImportSubmenu() },
      { label: '打印…', icon: 'print', shortcut: 'Ctrl+P', action: () => Bridge.call('print') },
    ], { alignRight: true });
  }

  function openLinesAndGridsPopover(anchor) {
    const note = activeNoteId ? Store.getNote(activeNoteId) : null;
    if (!note) return;
    const curPaper = note.paper || 'none';
    const grid = h('div', { class: 'lg-grid', role: 'radiogroup', 'aria-label': '选择信纸横线与网格' });
    PAPER_OPTIONS.forEach(opt => {
      const isCur = curPaper === opt.id;
      const cell = h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': String(isCur),
        class: 'lg-cell ' + opt.cls + (isCur ? ' active' : ''),
        onclick: () => {
          note.paper = opt.id;
          Editor.updatePaper(opt.id);
          Store.save();
          UI.closeMenus();
          if (anchor && anchor.isConnected) anchor.focus();
        },
      }, h('span', { text: opt.label }));
      grid.appendChild(cell);
    });
    grid.addEventListener('keydown', (e) => {
      const cells = Array.from(grid.children);
      const idx = cells.indexOf(document.activeElement);
      if (idx < 0) return;
      let next = -1;
      if (e.key === 'ArrowRight') next = (idx + 1) % cells.length;
      else if (e.key === 'ArrowLeft') next = (idx - 1 + cells.length) % cells.length;
      else if (e.key === 'ArrowDown') next = Math.min(cells.length - 1, idx + 4);
      else if (e.key === 'ArrowUp') next = Math.max(0, idx - 4);
      if (next >= 0) { e.preventDefault(); cells[next].focus(); }
    });
    UI.popover(grid, anchor, { alignRight: true, allowFocus: true });
    const activeCell = grid.querySelector('.lg-cell.active') || grid.firstElementChild;
    if (activeCell) activeCell.focus();
  }

  function openNoteMoreMenu(btn) {
    const note = activeNoteId ? Store.getNote(activeNoteId) : null;
    if (!note) return;
    const hiddenTools = $$('.editor-actions [data-tool-icon]').filter(tool => tool.id !== 'btn-sticky' && !tool.hidden && !tool.getClientRects().length);
    const toolbarItems = hiddenTools.map(tool => ({
      label: tool.getAttribute('aria-label'), icon: tool.dataset.toolIcon,
      disabled: tool.disabled, action: () => tool.click(),
    }));
    if (toolbarItems.length) toolbarItems.push({ sep: true });
    if (note.deletedAt) {
      UI.menuFor(btn, [
        ...toolbarItems,
        { label: '恢复此备忘录', icon: 'recover', action: () => recoverToOriginal([note.id]) },
        { label: '永久删除…', icon: 'trash', danger: true, action: () => deleteNotesWithConfirm([note.id]) },
      ], { alignRight: true });
      return;
    }
    const lockedOut = note.locked && !Store.isUnlockedSession();
    UI.menuFor(btn, [
      ...toolbarItems,
      { label: note.pinned ? '取消置顶' : '置顶备忘录', icon: note.pinned ? 'pinOff' : 'pin', action: () => { note.pinned = !note.pinned; Store.save(); renderAll(false); } },
      Bridge.isWV2 && !desktopSync.desktopBlockReason(note)
        ? (desktopSync.isDesktopStickyNote(note)
          ? { label: '取消钉到桌面', icon: 'pinOff', action: () => desktopSync.pinNoteToDesktop(null, note.id) }
          : { label: '钉到桌面便利贴', icon: 'sticky', action: () => desktopSync.pinNoteToDesktop(note) })
        : null,
      { label: '在备忘录中查找…', icon: 'search', shortcut: 'Ctrl+F', disabled: lockedOut, action: () => Editor.openFindBar(false) },
      { label: '查找与替换…', icon: 'rename', shortcut: 'Ctrl+H', disabled: lockedOut, action: () => Editor.openFindBar(true) },
      { label: '移到文件夹…', icon: 'move', submenu: moveSubmenuItems([note.id]) },
      { label: '横线与网格…', icon: 'lines', disabled: lockedOut, action: () => openLinesAndGridsPopover(btn) },
      { sep: true },
      {
        label: '清单批量操作', icon: 'checklist', disabled: lockedOut, submenu: [
          { label: '全部勾选', action: () => Editor.checklistBatch('checkAll') },
          { label: '全部取消勾选', action: () => Editor.checklistBatch('uncheckAll') },
          { label: '将已勾选项移到底部', action: () => Editor.checklistBatch('sort') },
          { sep: true },
          { label: '删除已勾选项目', danger: true, action: () => Editor.checklistBatch('deleteChecked') },
        ],
      },
      { label: '折叠所有章节', icon: 'collapse', disabled: lockedOut, action: () => Editor.collapseAllSections(true) },
      { label: '展开所有章节', icon: 'expand', disabled: lockedOut, action: () => Editor.collapseAllSections(false) },
      { sep: true },
      { label: '创建副本', icon: 'copy', disabled: lockedOut, action: () => duplicateNote(note) },
      { label: '历史版本记录…', icon: 'history', disabled: note.locked, action: () => exportHistory.showNoteHistoryModal(note) },
      { label: '备忘录统计信息…', icon: 'info', action: () => exportHistory.showNoteInfoModal(note) },
      { sep: true },
      { label: '删除备忘录', icon: 'trash', danger: true, action: () => deleteNotesWithConfirm([note.id]) },
    ], { alignRight: true });
  }

  function openListOptionsMenu(btn) {
    const cur = getActiveSort();
    const setSort = (by, dir) => {
      if (nav.kind === 'folder') {
        const f = Store.getFolder(nav.id);
        if (f) { f.sortBy = by; f.sortDir = dir || (by === 'title' ? 'asc' : 'desc'); }
      } else if (nav.kind === 'smart') {
        const sf = Store.getSmartFolder(nav.id);
        if (sf) { sf.sortBy = by; sf.sortDir = dir || (by === 'title' ? 'asc' : 'desc'); }
      } else {
        Store.settings.sortBy = by;
        Store.settings.sortDir = dir || (by === 'title' ? 'asc' : 'desc');
      }
      Store.save();
      renderAll(false);
    };

    UI.menuFor(btn, [
      { header: '视图方式' },
      { label: '以列表显示', icon: 'list', checked: Store.settings.viewMode === 'list', action: () => setViewMode('list') },
      { label: '以画廊显示', icon: 'gallery', checked: Store.settings.viewMode === 'gallery', action: () => setViewMode('gallery') },
      { sep: true },
      { header: '排列方式' },
      { label: '按编辑日期（最新最前）', checked: cur.sortBy === 'edited' && cur.sortDir === 'desc', action: () => setSort('edited', 'desc') },
      { label: '按编辑日期（最旧最前）', checked: cur.sortBy === 'edited' && cur.sortDir === 'asc', action: () => setSort('edited', 'asc') },
      { label: '按创建日期（最新最前）', checked: cur.sortBy === 'created' && cur.sortDir === 'desc', action: () => setSort('created', 'desc') },
      { label: '按创建日期（最旧最前）', checked: cur.sortBy === 'created' && cur.sortDir === 'asc', action: () => setSort('created', 'asc') },
      { label: '按标题（A → Z）', checked: cur.sortBy === 'title' && cur.sortDir === 'asc', action: () => setSort('title', 'asc') },
      { label: '按标题（Z → A）', checked: cur.sortBy === 'title' && cur.sortDir === 'desc', action: () => setSort('title', 'desc') },
      { sep: true },
      {
        label: '按日期分组',
        checked: !!Store.settings.groupByDate,
        action: () => { Store.settings.groupByDate = !Store.settings.groupByDate; Store.save(); renderAll(false); },
      },
      { sep: true },
      { label: '从 Apple 备忘录 / 本地导入', icon: 'upload', submenu: exportHistory.buildImportSubmenu() },
      Bridge.isWV2 ? { label: '打开悬浮快速备忘录小窗', icon: 'bolt', action: () => Bridge.call('openQuickNote') } : null,
    ], { alignRight: true });
  }

  function setViewMode(mode) {
    Store.settings.viewMode = mode;
    galleryEditing = false;
    Store.save();
    updateViewModeClasses();
    renderAll(mode === 'list');
  }

  /* ---------------- 文件夹、智能文件夹、标签管理对话框 ---------------- */
  function openNewFolderMenu(btn) {
    UI.menuFor(btn, [
      { label: '新建文件夹…', icon: 'folderPlus', action: () => createFolderPrompt(null) },
      { label: '新建智能文件夹…', icon: 'smart', action: () => openSmartFolderDialog(null) },
    ], { flipY: btn.getBoundingClientRect().top - 6 });
  }

  async function createFolderPrompt(parentId) {
    const name = await UI.prompt(parentId ? '新建子文件夹' : '新建文件夹', '输入此文件夹的名称', '', '创建', '例如：账号、灵感、工作');
    if (!name) return;
    const f = Store.createFolder(name, parentId);
    if (parentId) { const p = Store.getFolder(parentId); if (p) p.collapsed = false; }
    nav = { kind: 'folder', id: f.id };
    renderAll(true);
  }

  function openFolderMenu(folder, btn) {
    const sealed = Store.isFolderSealed(folder.id);
    const protectedHere = !!folder.protected;
    const inherited = !protectedHere && Store.isFolderProtected(folder.id);
    const encrypt = async () => {
      try {
        if (!(await ensureUnlockedSession())) return;
        await Editor.finishTransfers();
        if (protectedHere) {
          if (!(await UI.confirm('移除文件夹加密？', '此文件夹中仅由它保护的内容将以明文保存。独立设置的密码锁仍然有效。', '移除加密'))) return;
          await Store.unprotectFolder(folder.id);
          renderAll(false);
          UI.toast('已移除文件夹加密');
        } else {
          await Store.protectFolder(folder.id);
          nav = { kind: 'folder', id: folder.id };
          await lockWorkspace();
        }
      } catch (e) { UI.toast('文件夹操作未完成：' + e.message); }
    };
    UI.menuFor(btn, [
      sealed ? { label: '解锁文件夹…', icon: 'unlock', action: async () => {
        if (await ensureUnlockedSession()) switchNav({ kind: 'folder', id: folder.id });
      } } : null,
      !sealed && Store.isFolderProtected(folder.id) ? { label: '立即锁定', icon: 'lock', action: lockWorkspace } : null,
      { label: protectedHere ? '移除文件夹加密…' : inherited ? '已继承上级文件夹加密' : '加密文件夹…',
        icon: protectedHere ? 'unlock' : 'lock', disabled: inherited, action: encrypt },
      !sealed ? { sep: true } : null,
      !sealed ? { label: '新建子文件夹…', icon: 'folderPlus', action: () => createFolderPrompt(folder.id) } : null,
      !folder.system && !sealed ? {
        label: '重命名文件夹…', icon: 'rename', action: async () => {
          const name = await UI.prompt('重命名文件夹', '', folder.name, '存储');
          if (name) { folder.name = name; Store.save(); renderAll(false); }
        },
      } : null,
      folder.parentId && !sealed ? { label: '移至顶层文件夹', icon: 'move', action: () => moveFolderTo(folder.id, null) } : null,
      !folder.system && !sealed ? {
        label: '删除文件夹…', icon: 'trash', danger: true, action: async () => {
          const ok = await UI.confirm('删除“' + folder.name + '”？', '文件夹中的备忘录将被移入“最近删除”（30 天内可恢复）。', '删除', true);
          if (!ok) return;
          if (!Store.deleteFolder(folder.id)) { UI.toast('请先移除此目录中单独设置的文件夹加密，再删除。'); return; }
          if (nav.kind === 'folder' && nav.id === folder.id) nav = { kind: 'all' };
          renderAll(true);
        },
      } : null,
    ]);
  }

  function openSmartFolderMenu(sf, btn) {
    UI.menuFor(btn, [
      { label: '编辑智能文件夹筛选条件…', icon: 'smart', action: () => openSmartFolderDialog(sf) },
      { sep: true },
      {
        label: '删除智能文件夹', icon: 'trash', danger: true, action: async () => {
          const ok = await UI.confirm('删除智能文件夹“' + sf.name + '”？', '这不会删除任何备忘录本身。', '删除', true);
          if (!ok) return;
          Store.deleteSmartFolder(sf.id);
          if (nav.kind === 'smart' && nav.id === sf.id) nav = { kind: 'all' };
          renderAll(true);
        },
      },
    ]);
  }

  async function openSmartFolderDialog(existing, preset) {
    const initial = existing || preset;
    const nameInp = h('input', { class: 'modal-input', type: 'text', value: initial ? initial.name : '', placeholder: '智能文件夹名称（如：待办清单、近期灵感）' });
    const modeSel = h('select', { class: 'modal-input' },
      h('option', { value: 'all', text: '包含满足所有筛选条件的备忘录' }),
      h('option', { value: 'any', text: '包含满足任一筛选条件的备忘录' })
    );
    modeSel.value = initial ? initial.mode : 'all';

    const tagListId = 'sf-tags-' + uid();
    const tagDatalist = h('datalist', { id: tagListId }, Store.allTags().map(([t]) => h('option', { value: t })));
    const matchBadge = h('span', { class: 'sf-match-badge' });
    const rulesBox = h('div', { class: 'sf-rules' });
    const rules = (initial && initial.rules && initial.rules.length)
      ? JSON.parse(JSON.stringify(initial.rules))
      : [{ field: 'checklist', op: 'unchecked', value: '' }];

    const updateMatchPreview = () => {
      const candidate = { mode: modeSel.value, rules };
      const cnt = Store.data.notes.filter(n => !n.deletedAt && Store.matchSmartFolder(n, candidate)).length;
      matchBadge.textContent = '当前匹配 ' + cnt + ' 篇';
    };
    modeSel.onchange = updateMatchPreview;

    function renderRules(focusRowIdx) {
      rulesBox.replaceChildren();
      rules.forEach((r, idx) => {
        const fieldSel = h('select', { style: { flex: '1' }, 'aria-label': '筛选字段' },
          h('option', { value: 'tag', text: '标签' }),
          h('option', { value: 'checklist', text: '清单' }),
          h('option', { value: 'edited', text: '编辑时间' }),
          h('option', { value: 'created', text: '创建时间' }),
          h('option', { value: 'attachment', text: '附件/媒体/表格' }),
          h('option', { value: 'pinned', text: '置顶状态' }),
          h('option', { value: 'locked', text: '锁定状态' }),
          h('option', { value: 'text', text: '包含关键词' })
        );
        fieldSel.value = r.field;

        const opSel = h('select', { style: { flex: '1' }, 'aria-label': '筛选条件' });
        const valInp = h('input', { class: 'modal-input', style: { flex: '1' }, type: 'text', value: r.value || '', 'aria-label': '筛选值' });

        const syncControls = () => {
          opSel.replaceChildren();
          valInp.hidden = true;
          valInp.type = 'text';
          valInp.removeAttribute('min');
          valInp.removeAttribute('list');
          if (r.field === 'tag') {
            [['is', '包含指定标签'], ['not', '不含指定标签'], ['any_tag', '带有任意标签'], ['no_tag', '没有任何标签']].forEach(([v, t]) => opSel.appendChild(h('option', { value: v, text: t })));
            opSel.value = ['is', 'not', 'any_tag', 'no_tag'].includes(r.op) ? r.op : 'is';
            r.op = opSel.value;
            valInp.hidden = !(r.op === 'is' || r.op === 'not');
            valInp.placeholder = '标签名（不含#）';
            valInp.setAttribute('list', tagListId);
          } else if (r.field === 'checklist') {
            [['has', '包含清单'], ['unchecked', '有未完成项'], ['checked_only', '全部已完成'], ['none', '不含清单']].forEach(([v, t]) => opSel.appendChild(h('option', { value: v, text: t })));
            opSel.value = ['has', 'unchecked', 'checked_only', 'none'].includes(r.op) ? r.op : 'has';
            r.op = opSel.value;
          } else if (r.field === 'edited' || r.field === 'created') {
            [['within', '过去 N 天内'], ['older', '早于 N 天前']].forEach(([v, t]) => opSel.appendChild(h('option', { value: v, text: t })));
            opSel.value = r.op === 'older' ? 'older' : 'within';
            r.op = opSel.value;
            valInp.hidden = false;
            valInp.type = 'number';
            valInp.min = '1';
            if (!r.value) { r.value = '7'; valInp.value = '7'; }
            valInp.placeholder = '天数';
          } else if (r.field === 'attachment') {
            [['has', '包含图片、文件或表格'], ['none', '无附件']].forEach(([v, t]) => opSel.appendChild(h('option', { value: v, text: t })));
            opSel.value = r.op === 'none' ? 'none' : 'has';
            r.op = opSel.value;
          } else if (r.field === 'pinned' || r.field === 'locked') {
            [['yes', '是'], ['no', '否']].forEach(([v, t]) => opSel.appendChild(h('option', { value: v, text: t })));
            opSel.value = r.op === 'no' ? 'no' : 'yes';
            r.op = opSel.value;
          } else if (r.field === 'text') {
            [['has', '包含文字'], ['not', '不含文字']].forEach(([v, t]) => opSel.appendChild(h('option', { value: v, text: t })));
            opSel.value = r.op === 'not' ? 'not' : 'has';
            r.op = opSel.value;
            valInp.hidden = false;
            valInp.placeholder = '输入关键词';
          }
          updateMatchPreview();
        };
        syncControls();

        fieldSel.onchange = () => { r.field = fieldSel.value; r.op = ''; r.value = ''; valInp.value = ''; syncControls(); };
        opSel.onchange = () => { r.op = opSel.value; syncControls(); };
        valInp.oninput = () => { r.value = valInp.value; updateMatchPreview(); };

        const delBtn = h('button', {
          type: 'button',
          class: 'tb-btn small', html: icon('x'), 'aria-label': '删除此条件',
          disabled: rules.length <= 1,
          onclick: () => { rules.splice(idx, 1); renderRules(Math.max(0, idx - 1)); },
        });
        rulesBox.appendChild(h('div', { class: 'sf-rule-row' }, fieldSel, opSel, valInp, delBtn));
      });
      if (focusRowIdx != null && rulesBox.children[focusRowIdx]) {
        const sel = rulesBox.children[focusRowIdx].querySelector('select');
        if (sel) sel.focus();
      }
      updateMatchPreview();
    }
    renderRules();

    const addRuleBtn = h('button', {
      type: 'button',
      class: 'pill-btn', text: '+ 添加筛选条件',
      onclick: () => { rules.push({ field: 'tag', op: 'any_tag', value: '' }); renderRules(rules.length - 1); },
    });
    const footerBar = h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } }, addRuleBtn, matchBadge);

    const body = h('div', { class: 'form-grid' }, nameInp, modeSel, rulesBox, footerBar, tagDatalist);
    const res = await UI.modal({
      wide: true,
      icon: 'smart',
      title: existing ? '编辑智能文件夹' : '新建智能文件夹',
      body,
      buttons: [{ label: '取消', value: null }, { label: '好', primary: true, value: () => ({ name: nameInp.value.trim(), mode: modeSel.value, rules }) }],
      validate: v => {
        if (!v.name) return '请输入智能文件夹名称';
        for (const r of v.rules) {
          if (r.field === 'tag' && (r.op === 'is' || r.op === 'not') && !String(r.value || '').trim()) return '请填写要筛选的标签名';
          if (r.field === 'text' && !String(r.value || '').trim()) return '请填写要筛选的关键词';
          if (r.field === 'edited' || r.field === 'created') {
            const d = Number(r.value);
            if (!Number.isFinite(d) || d <= 0) return '天数必须为大于 0 的数字';
          }
        }
        return null;
      },
    });
    if (!res) return;
    const sf = { id: existing ? existing.id : ('sf_' + uid()), name: res.name, mode: res.mode, rules: res.rules, sortBy: existing ? existing.sortBy : null, sortDir: existing ? existing.sortDir : null };
    Store.saveSmartFolder(sf);
    nav = { kind: 'smart', id: sf.id };
    renderAll(true);
  }

  function openTagContextMenu(tag, x, y) {
    const selected = nav.kind === 'tags' && nav.tags.includes(tag);
    const tags = selected ? nav.tags : [tag];
    UI.menu([
      { label: '用标签创建智能文件夹…', icon: 'smart', action: () => openSmartFolderDialog(null, {
        name: tags.map(t => '#' + t).join(' '), mode: selected && nav.match === 'any' ? 'any' : 'all',
        rules: tags.map(value => ({ field: 'tag', op: 'is', value })),
      }) },
      { sep: true },
      {
        label: '重命名标签“#' + tag + '”…', icon: 'rename', action: async () => {
          const next = await UI.prompt('重命名标签', '所有未锁定备忘录中的 #' + tag + ' 都将同步更新', tag, '重命名');
          if (!next) return;
          const cnt = Store.renameTagEverywhere(tag, next);
          if (nav.kind === 'tags' && nav.tags) nav.tags = nav.tags.map(t => t === tag ? next.replace(/^#+/, '').toLowerCase() : t);
          renderAll(false);
          UI.toast('已在 ' + cnt + ' 个备忘录中更新标签');
        },
      },
      {
        label: '移除标签“#' + tag + '”…', icon: 'trash', danger: true, action: async () => {
          const ok = await UI.confirm('移除标签“#' + tag + '”？', '将从所有未锁定备忘录正文中移除该标签符号，不会删除备忘录本身。', '移除标签', true);
          if (!ok) return;
          const cnt = Store.removeTagEverywhere(tag);
          if (nav.kind === 'tags') nav = { kind: 'all' };
          renderAll(false);
          UI.toast('已从 ' + cnt + ' 个备忘录中移除标签');
        },
      },
    ], x, y);
  }

  /* ---------------- 事件绑定与全局快捷键 ---------------- */
  function bindToolbarEvents() {
    const toggleSb = () => {
      Store.settings.sidebarCollapsed = !Store.settings.sidebarCollapsed;
      $('#app').classList.toggle('sb-collapsed', Store.settings.sidebarCollapsed);
      Store.save();
    };
    $('#btn-sidebar').onclick = toggleSb;
    $('#btn-sidebar2').onclick = toggleSb;
    $('#btn-sidebar3').onclick = toggleSb;

    $('#btn-new-folder').onclick = (e) => openNewFolderMenu(e.currentTarget);
    $('#btn-settings').onclick = () => settingsModal.open();

    $$('#view-seg button').forEach(b => {
      b.onclick = () => setViewMode(b.getAttribute('data-view'));
    });

    $('#btn-delete').onclick = () => deleteNotesWithConfirm(Array.from(selectedIds));
    $('#btn-list-more').onclick = (e) => openListOptionsMenu(e.currentTarget);

    const searchInp = $('#search');
    const clearBtn = $('#search-clear');
    let searchComposing = false;
    const applySearchDebounced = debounce(() => renderFilteredOnly(true), 120);
    searchInp.addEventListener('focus', () => renderSearchQuickTokens());
    searchInp.addEventListener('blur', () => setTimeout(renderSearchQuickTokens, 150));
    searchInp.addEventListener('compositionstart', () => { searchComposing = true; });
    searchInp.addEventListener('compositionend', () => {
      searchComposing = false;
      searchQuery = searchInp.value;
      clearBtn.hidden = !searchQuery;
      renderFilteredOnly(true);
    });
    searchInp.addEventListener('input', (e) => {
      searchQuery = searchInp.value;
      clearBtn.hidden = !searchQuery;
      if (searchComposing || e.isComposing) return;
      applySearchDebounced();
    });
    searchInp.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        applySearchDebounced.cancel();
        searchInp.value = ''; searchQuery = ''; searchQuickFilter = null; clearBtn.hidden = true;
        searchInp.blur();
        renderFilteredOnly(true);
      } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault();
        applySearchDebounced.flush();
        $('#notelist').focus();
      }
    });
    clearBtn.onclick = () => {
      applySearchDebounced.cancel();
      searchInp.value = ''; searchQuery = ''; searchQuickFilter = null; clearBtn.hidden = true;
      searchInp.focus();
      renderFilteredOnly(true);
    };

    const noteList = $('#notelist');
    noteList.addEventListener('scroll', () => updateResultWindow(), { passive: true });
    new ResizeObserver(() => updateResultWindow()).observe(noteList);
    noteList.addEventListener('keydown', (e) => {
      const list = cachedVisibleList.length ? cachedVisibleList : getFilteredNotes();
      if (!list.length) return;
      const isGalleryGrid = Store.settings.viewMode === 'gallery' && !galleryEditing;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || (isGalleryGrid && (e.key === 'ArrowLeft' || e.key === 'ArrowRight'))) {
        e.preventDefault();
        let stepDelta = 1;
        if (isGalleryGrid && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
          const cards = $$('.gcard', noteList);
          if (cards.length > 1) {
            const top0 = cards[0].offsetTop;
            const cols = cards.findIndex(c => c.offsetTop > top0);
            stepDelta = cols > 0 ? cols : 1;
          }
        }
        const dir = (e.key === 'ArrowDown' || e.key === 'ArrowRight') ? stepDelta : -stepDelta;
        const cursorId = activeNoteId || (selectedIds.has(rangeEndId) ? rangeEndId : lastClickedId);
        const curIdx = list.findIndex(n => n.id === cursorId);
        const nextIdx = Math.max(0, Math.min(list.length - 1, (curIdx < 0 ? 0 : curIdx + dir)));
        const next = list[nextIdx];
        if (next) {
          const anchor = e.shiftKey ? list.findIndex(n => n.id === lastClickedId && selectedIds.has(n.id)) : -1;
          if (anchor >= 0) {
            selectedIds = new Set(list.slice(Math.min(anchor, nextIdx), Math.max(anchor, nextIdx) + 1).map(n => n.id));
          } else {
            if (activeNoteId !== next.id) cleanupEmptyActiveNote();
            selectedIds = new Set([next.id]);
            lastClickedId = next.id;
          }
          rangeEndId = next.id;
          activeNoteId = selectedIds.size === 1 ? next.id : null;
          renderNoteSelectionClasses();
          revealNoteRow(next);
          openEditorForSelection();
        }
      } else if (e.key === 'Delete') {
        e.preventDefault();
        deleteNotesWithConfirm(Array.from(selectedIds));
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        selectedIds = new Set(list.map(n => n.id));
        activeNoteId = list.length === 1 ? list[0].id : null;
        renderNoteSelectionClasses();
        openEditorForSelection();
      } else if (e.key === 'Enter' && activeNoteId) {
        e.preventDefault();
        if (Store.settings.viewMode === 'gallery') { galleryEditing = true; updateViewModeClasses(); }
        Editor.focusEnd();
      }
    });

    $('#btn-back').onclick = () => {
      cleanupEmptyActiveNote();
      galleryEditing = false;
      updateViewModeClasses();
      renderAll(false);
    };
    $('#btn-compose').onclick = () => handleNewNote();
    $('#editor').addEventListener('memo-history-change', updateHistoryButtons);
    for (const command of ['undo', 'redo']) {
      const button = $('#btn-' + command);
      button.addEventListener('mousedown', e => e.preventDefault());
      button.onclick = () => Editor[command]();
    }
    const visibleAnchor = button => button.getClientRects().length ? button : $('#btn-more');
    $('#btn-format').onclick = (e) => Editor.openFormatPopover(visibleAnchor(e.currentTarget));
    $('#btn-checklist').onclick = () => Editor.toggleList('checklist');
    $('#btn-table').onclick = () => Editor.insertTable(2, 2);
    $('#btn-image').onclick = () => Editor.insertImagesFromPicker();
    $('#btn-attach').onclick = () => Editor.insertFilesFromPicker();
    $('#btn-sketch').onclick = () => Editor.openSketchModal(null);
    $('#btn-sticky').onclick = () => {
      const note = activeNoteId ? Store.getNote(activeNoteId) : null;
      if (!note || note.deletedAt || desktopSync.desktopBlockReason(note)) return;
      desktopSync.pinNoteToDesktop(desktopSync.isDesktopStickyNote(note) ? null : note, note.id);
    };
    $('#btn-lock').onclick = (e) => openLockMenu(visibleAnchor(e.currentTarget));
    $('#btn-share').onclick = (e) => openShareMenu(visibleAnchor(e.currentTarget));
    $('#btn-more').addEventListener('mousedown', e => {
      if (document.activeElement === $('#editor')) e.preventDefault();
    });
    $('#btn-more').onclick = (e) => openNoteMoreMenu(e.currentTarget);

    $('#note-date').onclick = () => {
      showCreatedDate = !showCreatedDate;
      const note = activeNoteId ? Store.getNote(activeNoteId) : null;
      updateDateHeader(note);
    };
    $('#btn-recover').onclick = () => {
      if (!activeNoteId) return;
      recoverToOriginal([activeNoteId]);
    };
    const permDelBtn = $('#btn-perm-delete');
    if (permDelBtn) permDelBtn.onclick = () => { if (activeNoteId) deleteNotesWithConfirm([activeNoteId]); };
    const emptyTrashBtn = $('#btn-empty-trash');
    if (emptyTrashBtn) emptyTrashBtn.onclick = () => emptyTrash();

    // Gallery multi-select bar
    const gmMove = $('#gm-move');
    if (gmMove) gmMove.onclick = (e) => {
      const ids = Array.from(selectedIds);
      if (nav.kind === 'trash') recoverToOriginal(ids);
      else UI.menuFor(e.currentTarget, moveSubmenuItems(ids));
    };
    const gmPin = $('#gm-pin');
    if (gmPin) gmPin.onclick = () => {
      const ids = Array.from(selectedIds);
      const allPinned = ids.every(id => Store.getNote(id) && Store.getNote(id).pinned);
      ids.forEach(id => { const n = Store.getNote(id); if (n) n.pinned = !allPinned; });
      Store.save();
      renderAll(false);
    };
    const gmDel = $('#gm-delete');
    if (gmDel) gmDel.onclick = () => deleteNotesWithConfirm(Array.from(selectedIds));
    const gmCancel = $('#gm-cancel');
    if (gmCancel) gmCancel.onclick = () => { selectedIds.clear(); activeNoteId = null; renderNoteSelectionClasses(); };

    // Editor status bar controls
    const esbFocus = $('#esb-focus');
    if (esbFocus) esbFocus.onclick = () => {
      Store.settings.listCollapsed = !Store.settings.listCollapsed;
      applyEditorLayout();
      Store.save();
    };
    const esbZoom = $('#esb-zoom');
    if (esbZoom) esbZoom.onclick = (e) => {
      UI.menuFor(e.currentTarget, [
        { header: '正文字号与页宽' },
        { label: '放大字号', shortcut: 'Ctrl+=', action: () => adjustEditorFontSize(1.5) },
        { label: '缩小字号', shortcut: 'Ctrl+-', action: () => adjustEditorFontSize(-1.5) },
        { label: '重置默认 (15.5px)', shortcut: 'Ctrl+0', action: () => adjustEditorFontSize(0) },
        { sep: true },
        { label: '标准页宽 (780px)', checked: (Store.settings.editorWidth || 'standard') === 'standard', action: () => { Store.settings.editorWidth = 'standard'; applyEditorLayout(); Store.save(); } },
        { label: '宽屏页宽 (1040px)', checked: Store.settings.editorWidth === 'wide', action: () => { Store.settings.editorWidth = 'wide'; applyEditorLayout(); Store.save(); } },
        { label: '全宽铺满', checked: Store.settings.editorWidth === 'full', action: () => { Store.settings.editorWidth = 'full'; applyEditorLayout(); Store.save(); } },
      ], { alignRight: true });
    };
    const esbShortcuts = $('#esb-shortcuts');
    if (esbShortcuts) esbShortcuts.onclick = () => openShortcutsModal();

    window.addEventListener('memo:save-status', (e) => {
      // A protection change can cover a whole subtree without changing note IDs.
      if (searchCache && Store.hasPassword() && e.detail?.status === 'saving') {
        searchCache = null;
        cachedSearchChars = 0;
      }
      const saveEl = $('#esb-save');
      if (!saveEl) return;
      const st = e.detail && e.detail.status;
      if (st === 'saving') { saveEl.textContent = '保存中…'; saveEl.classList.remove('is-err'); saveEl.onclick = null; }
      else if (st === 'error') {
        saveEl.textContent = '保存失败 · 点击重试';
        saveEl.classList.add('is-err');
        saveEl.onclick = () => Store.flush(false);
      } else { saveEl.textContent = '已保存'; saveEl.classList.remove('is-err'); saveEl.onclick = null; }
    });

    window.addEventListener('memo:save-stalled', () => {
      const saveEl = $('#esb-save');
      if (!saveEl) return;
      saveEl.textContent = '保存无响应 · 请重启应用';
      saveEl.classList.add('is-err');
      saveEl.onclick = null;
    });

    $('#lock-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pw = $('#lock-pw').value;
      if (!pw) return;
      let ok;
      try { ok = await Store.unlockWithPassword(pw); }
      catch (err) { $('#lock-msg').textContent = err.message; return; }
      if (!ok) {
        $('#lock-msg').textContent = '密码不正确，请重试';
        $('#lock-pw').select();
        return;
      }
      $('#lock-pw').value = '';
      updateViewModeClasses();
      renderAll(true);
    });
    $('#lock-hint-btn').onclick = () => {
      $('#lock-msg').style.color = 'var(--text-2)';
      $('#lock-msg').textContent = '密码提示：' + (Store.getPasswordHint() || '未设置提示');
    };

    $('#multi-move').onclick = (e) => {
      const ids = Array.from(selectedIds);
      if (nav.kind === 'trash') recoverToOriginal(ids);
      else UI.menuFor(e.currentTarget, moveSubmenuItems(ids));
    };
    $('#multi-pin').onclick = () => {
      const ids = Array.from(selectedIds);
      const allPinned = ids.every(id => Store.getNote(id) && Store.getNote(id).pinned);
      ids.forEach(id => { const n = Store.getNote(id); if (n) n.pinned = !allPinned; });
      Store.save();
      renderAll(false);
    };
    $('#multi-delete').onclick = () => deleteNotesWithConfirm(Array.from(selectedIds));
  }

  function bindResizers() {
    const MIN_EDITOR = 320;
    const setupDrag = (resizer, onMove, onReset, onKeyDelta) => {
      resizer.addEventListener('mousedown', (e) => {
        e.preventDefault();
        resizer.classList.add('dragging');
        const move = (ev) => onMove(ev.clientX);
        const up = () => {
          resizer.classList.remove('dragging');
          window.removeEventListener('mousemove', move);
          window.removeEventListener('mouseup', up);
          window.removeEventListener('blur', up);
          Store.save();
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
        window.addEventListener('blur', up);
      });
      resizer.addEventListener('dblclick', () => { onReset(); Store.save(); });
      resizer.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          onKeyDelta(e.key === 'ArrowRight' ? 16 : -16);
          Store.save();
        }
      });
    };
    const applySbWidth = (raw) => {
      const listW = Store.settings.listCollapsed ? 0 : ($('#listpane').offsetWidth + 1);
      const maxSb = Math.max(170, Math.min(360, window.innerWidth - listW - MIN_EDITOR));
      const w = Math.max(170, Math.min(maxSb, raw));
      Store.settings.sidebarWidth = w;
      document.documentElement.style.setProperty('--sb-w', w + 'px');
    };
    const applyListWidth = (raw) => {
      const sbW = Store.settings.sidebarCollapsed ? 0 : ($('#sidebar').offsetWidth + 1);
      const maxList = Math.max(230, Math.min(500, window.innerWidth - sbW - MIN_EDITOR));
      const w = Math.max(230, Math.min(maxList, raw));
      Store.settings.listWidth = w;
      document.documentElement.style.setProperty('--list-w', w + 'px');
    };
    setupDrag($('#rs-sidebar'), (x) => applySbWidth(x), () => applySbWidth(224), (d) => applySbWidth((Store.settings.sidebarWidth || 224) + d));
    setupDrag($('#rs-list'), (x) => {
      const sbW = Store.settings.sidebarCollapsed ? 0 : ($('#sidebar').offsetWidth + 1);
      applyListWidth(x - sbW);
    }, () => applyListWidth(296), (d) => applyListWidth((Store.settings.listWidth || 296) + d));
  }

  function openShortcutsModal() {
    const groups = [
      ['全局与导航', [
        ['新建备忘录', 'Ctrl + N'],
        ['立即保存', 'Ctrl + S'],
        ['隐藏/显示文件夹栏', 'Ctrl + Alt + S'],
        ['列表 / 画廊视图', 'Ctrl + 1 / 2'],
        ['全局搜索', 'Ctrl + Shift + F'],
        ['篇内查找 / 替换', 'Ctrl + F / H'],
        ['打印当前备忘录', 'Ctrl + P'],
        ['放大 / 缩小 / 重置字号', 'Ctrl + = / - / 0'],
        ['立即锁定加密库', 'Ctrl + L'],
        ['打开设置 / 快捷键速查', 'Ctrl + , / /'],
      ]],
      ['富文本与标记', [
        ['标题 / 小标题 / 副标题 / 正文', 'Ctrl + Shift + T/H/J/B'],
        ['等宽代码块 / 块引用', 'Ctrl + Shift + M / Ctrl + \''],
        ['待办清单 / 符号 / 短划 / 编号', 'Ctrl + Shift + L/7/8/9'],
        ['粗体 / 斜体 / 下划线 / 删除线', 'Ctrl + B/I/U / Shift+S'],
        ['五色高亮 / 插入链接', 'Ctrl + Shift + E / Ctrl + K'],
        ['纯文本粘贴 / 插入表格', 'Ctrl + Shift + V / Alt + T'],
        ['折叠 / 展开当前章节', 'Ctrl + Alt + [ / ]'],
        ['快速链接 / 数学求值', '输入 >> / 算式后输入 ='],
      ]],
    ];
    const body = h('div', { class: 'form-grid' }, groups.map(([title, rows]) =>
      h('div', null,
        h('div', { class: 'form-sec', text: title }),
        h('div', { class: 'kbd-grid' }, rows.map(([label, key]) =>
          h('div', { class: 'kbd-row' }, h('span', { text: label }), h('kbd', { class: 'kbd-key', text: key }))
        ))
      )
    ));
    UI.modal({ wide: true, title: '快捷键与魔法语法速查', body, buttons: [{ label: '知道了', primary: true, value: true }] });
  }

  function bindGlobalShortcuts() {
    const focusSearch = () => {
      if ($('#app').classList.contains('list-collapsed')) {
        Store.settings.listCollapsed = false;
        applyEditorLayout();
        Store.save();
      }
      $('#search').focus();
      $('#search').select();
    };
    // Provide native-like Cut/Copy/Paste/Select All context menu for all <input>/<textarea> controls
    document.addEventListener('contextmenu', (e) => {
      const inp = e.target && e.target.closest ? e.target.closest('input, textarea') : null;
      if (!inp || inp.type === 'checkbox' || inp.type === 'radio') return;
      e.preventDefault();
      const hasSel = inp.selectionStart !== inp.selectionEnd;
      const isPw = inp.type === 'password';
      const ro = inp.readOnly || inp.disabled;
      UI.menu([
        !ro && !isPw ? { label: '剪切', icon: 'scissors', shortcut: 'Ctrl+X', disabled: !hasSel, action: () => { inp.focus(); document.execCommand('cut'); } } : null,
        !isPw ? { label: '复制', icon: 'copy', shortcut: 'Ctrl+C', disabled: !hasSel, action: () => { inp.focus(); document.execCommand('copy'); } } : null,
        !ro ? { label: '粘贴', icon: 'clipboard', shortcut: 'Ctrl+V', action: async () => {
          inp.focus();
          try {
            const text = await navigator.clipboard.readText();
            if (text != null) {
              const s = inp.selectionStart || 0, en = inp.selectionEnd || 0;
              inp.setRangeText(text, s, en, 'end');
              inp.dispatchEvent(new Event('input', { bubbles: true }));
            }
          } catch (err) { document.execCommand('paste'); }
        } } : null,
        { sep: true },
        { label: '全选', shortcut: 'Ctrl+A', action: () => { inp.focus(); inp.select(); } },
      ], e.clientX, e.clientY);
    });

    document.addEventListener('keydown', async (e) => {
      if ($('#modal-layer').firstChild) return;
      if (typeof MediaViewer !== 'undefined' && MediaViewer.isOpen()) return;
      // 主界面不使用 Tab 切换焦点；编辑器等自行处理 Tab 的组件已先 preventDefault
      if (e.key === 'Tab') { e.preventDefault(); return; }
      if (e.key === 'Escape' && Store.settings.viewMode === 'gallery' && galleryEditing && !UI.isMenuOpen() && $('#findbar').hidden) {
        e.preventDefault();
        $('#btn-back').click();
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();

      if (k === 'n' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        handleNewNote();
      } else if (k === 's' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (e.repeat) return;
        try {
          await Editor.finishTransfers();
          await Store.flushForUpdate();
          UI.toast('已保存');
        } catch (err) {
          UI.toast('保存失败：' + err.message, { type: 'error' });
        }
      } else if (k === 's' && e.altKey && !e.shiftKey) {
        e.preventDefault();
        $('#btn-sidebar').click();
      } else if (k === '1' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setViewMode('list');
      } else if (k === '2' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setViewMode('gallery');
      } else if ((k === 'f' && e.altKey) || (k === 'f' && e.shiftKey)) {
        e.preventDefault();
        if (nav.kind !== 'all' || galleryEditing || searchQuickFilter) {
          searchQuickFilter = null;
          switchNav({ kind: 'all' });
        }
        focusSearch();
      } else if (k === 'f' && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        if (nav.kind === 'attachments') {
          $('#att-search').focus();
          $('#att-search').select();
        } else {
          const inEditorOrFind = $('#editor').contains(document.activeElement)
            || document.activeElement === $('#editor')
            || $('#findbar').contains(document.activeElement)
            || (Store.settings.viewMode === 'gallery' && galleryEditing);
          if (inEditorOrFind && activeNoteId) Editor.openFindBar(false);
          else focusSearch();
        }
      } else if (k === 'h' && !e.shiftKey && !e.altKey) {
        if (activeNoteId && nav.kind !== 'attachments') { e.preventDefault(); Editor.openFindBar(true); }
      } else if (k === 'p' && !e.shiftKey && !e.altKey) {
        const curNote = activeNoteId ? Store.getNote(activeNoteId) : null;
        const canPrint = !!curNote && nav.kind !== 'attachments'
          && !(Store.settings.viewMode === 'gallery' && !galleryEditing)
          && !(curNote.locked && !Store.isUnlockedSession());
        if (canPrint) { e.preventDefault(); Bridge.call('print'); }
      } else if ((e.key === '=' || e.key === '+') && !e.altKey) {
        e.preventDefault();
        adjustEditorFontSize(1.5);
      } else if (e.key === '-' && !e.altKey) {
        e.preventDefault();
        adjustEditorFontSize(-1.5);
      } else if (e.key === '0' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        adjustEditorFontSize(0);
      } else if (k === 'l' && !e.shiftKey && !e.altKey) {
        if (Store.hasPassword() && Store.isUnlockedSession()) {
          e.preventDefault();
          lockWorkspace();
        }
      } else if (k === '/' && !e.altKey) {
        e.preventDefault();
        openShortcutsModal();
      } else if (k === ',' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        settingsModal.open();
      }
    });
  }

  return {
    boot,
    onEditorChange,
    openNoteById,
    filterByTag,
    onSessionLocked,
  };
})();

window.App = App;
document.addEventListener('DOMContentLoaded', () => App.boot());
