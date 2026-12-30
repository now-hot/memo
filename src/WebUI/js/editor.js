/* 备忘录 v2 · 富文本编辑器（基于 RichCore / EditorFind / EditorSketch） */
'use strict';

const Editor = (function () {
  let el, scrollEl, tableBar, mathGhost;
  let currentNote = null;
  let readOnly = false;
  let suppressInput = false;
  let lastHighlightColor = 'orange';
  let activeTableCell = null;
  let selectedImg = null;
  let imgFloatBar = null;
  let pendingMath = null; // { result, range }
  let linkTriggerInfo = null;
  let linkMenuEl = null;
  let linkMenuGen = 0;
  let pastePlainNext = false;
  let finder = null;
  const pendingTransfers = new Set();
  const histories = new Map();
  let history = null;
  let inputGroup = null;
  let lastInput = null;
  let lastChildCount = 0;
  let pendingEmitTimer = 0;
  let pendingEmitGroup = null;
  let scrollRaf = 0;
  let selRaf = 0;
  let tagHighlightRaf = 0;

  const HL_COLORS = [
    { id: 'purple', name: '烟熏紫' },
    { id: 'pink',   name: '赤陶粉' },
    { id: 'orange', name: '暖沙黄' },
    { id: 'mint',   name: '鼠尾草绿' },
    { id: 'blue',   name: '雾霾蓝' },
  ];

  const ASSIGN_LINE_RE = /^\s*([\p{L}_][\p{L}\p{N}_]*)\s*[=＝]\s*(.+?)\s*(?:[=＝]\s*)?$/u;

  function init() {
    el = $('#editor');
    scrollEl = $('#note-scroll');
    tableBar = $('#table-bar');
    mathGhost = $('#math-ghost');

    document.execCommand('defaultParagraphSeparator', false, 'div');

    el.addEventListener('beforeinput', onBeforeInput);
    el.addEventListener('compositionstart', () => { lastInput = null; });
    el.addEventListener('compositionend', () => { lastInput = null; });
    el.addEventListener('input', onInput);
    el.addEventListener('keydown', onKeyDown);
    el.addEventListener('mousedown', onMouseDown);
    el.addEventListener('click', onClick);
    el.addEventListener('dblclick', onDblClick);
    el.addEventListener('paste', trackTransfer);
    document.addEventListener('dragenter', handleFileDrag);
    document.addEventListener('dragover', handleFileDrag);
    document.addEventListener('drop', handleFileDrag);
    document.addEventListener('dragleave', e => {
      if (!scrollEl.contains(e.relatedTarget)) scrollEl.classList.remove('file-drop-target');
    });
    document.addEventListener('dragend', () => scrollEl.classList.remove('file-drop-target'));
    el.addEventListener('blur', () => { flushPendingChange(); hideMathGhost(); });
    el.addEventListener('contextmenu', onContextMenu);

    document.addEventListener('selectionchange', onSelectionChange);
    scrollEl.addEventListener('scroll', () => {
      hideMathGhost();
      if ((!activeTableCell && !selectedImg) || scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        if (activeTableCell) updateTableBarPos();
        if (selectedImg) updateImgFloatBarPos();
      });
    }, { passive: true });
    const onViewportResize = () => {
      hideMathGhost();
      if (activeTableCell) updateTableBarPos();
      if (selectedImg) updateImgFloatBarPos();
    };
    window.addEventListener('resize', onViewportResize);
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(onViewportResize).observe(scrollEl);
    }
    document.addEventListener('mousedown', (e) => {
      if (!selectedImg) return;
      if (el.contains(e.target)) return;
      if (imgFloatBar && imgFloatBar.contains(e.target)) return;
      if (e.target.closest && e.target.closest('.menu')) return;
      clearSelectedImg();
    }, true);
    $('#editor-tail').addEventListener('mousedown', (e) => {
      if (readOnly || !currentNote) return;
      e.preventDefault();
      focusEnd();
    });

    mathGhost.addEventListener('mousedown', (e) => {
      e.preventDefault();
      acceptMathSuggestion();
    });

    buildTableBar();
    finder = EditorFind.create({
      getEl: () => el,
      hasNote: () => !!currentNote,
      isReadOnly: () => readOnly,
      setSuppressInput: (v) => { suppressInput = v; },
      expandSectionForNode: (node) => expandCollapsedForNodeVisual(node),
      emitChange: () => emitChange(),
    });
    finder.init();
  }

  /* ---------------- 加载与非克隆序列化 ---------------- */
  function load(note, html, isReadOnly) {
    flushPendingChange();
    recalcMathDebounced.cancel();
    if (finder) finder.clear();
    hideMathGhost();
    clearSelectedImg();
    $$('audio, video', el).forEach(m => { try { m.pause(); } catch (e) { } });
    currentNote = note;
    readOnly = !!isReadOnly;
    el.contentEditable = readOnly ? 'false' : 'true';
    el.setAttribute('aria-readonly', String(readOnly));
    suppressInput = true;
    const tag = (Store.settings && Store.settings.newNoteStart) || 'h1';
    el.innerHTML = (html && html.trim()) ? html : ('<' + tag + '><br></' + tag + '>');
    refreshStructure();
    suppressInput = false;
    updatePaper(note ? note.paper : 'none');
    scrollEl.scrollTop = 0;
    activeTableCell = null;
    tableBar.hidden = true;
    lastInput = inputGroup = null;
    history = null;
    if (note && !readOnly) {
      const initialHtml = getCleanHtml();
      history = histories.get(note);
      if (!history || history.entries[history.index].html !== initialHtml) {
        history = { entries: [{ html: initialHtml, selection: null }], index: 0 };
      }
      histories.delete(note);
      histories.set(note, history);
      if (histories.size > 12) histories.delete(histories.keys().next().value);
    }
    notifyHistory();
  }

  function syncExternalHtml(note, html) {
    if (!note || !currentNote || currentNote.id !== note.id || readOnly) return;
    if (pendingEmitTimer) {
      clearTimeout(pendingEmitTimer);
      pendingEmitTimer = 0;
      pendingEmitGroup = null;
    }
    const clean = (html && html.trim()) ? html : '<div><br></div>';
    if (getCleanHtml() === clean) return;
    if (finder) finder.clear();
    const prevScroll = scrollEl.scrollTop;
    suppressInput = true;
    el.innerHTML = clean;
    refreshStructure();
    suppressInput = false;
    scrollEl.scrollTop = prevScroll;
    if (history && clean !== history.entries[history.index].html) {
      history.entries.splice(history.index + 1);
      history.entries.push({ html: clean, selection: null });
      history.index++;
      notifyHistory();
    }
  }

  function updatePaper(paper) {
    scrollEl.className = 'note-scroll' + (paper && paper !== 'none' ? ' bg-' + paper : '');
  }

  function getCleanHtml() {
    return RichCore.getCleanHtml(el);
  }

  function notifyHistory() {
    el.dispatchEvent(new Event('memo-history-change'));
  }

  function clearHistory() {
    histories.clear();
    history = lastInput = inputGroup = null;
    notifyHistory();
  }

  function canUndo(noteId) {
    return !!history && (noteId == null || currentNote.id === noteId) && history.index > 0;
  }

  function canRedo(noteId) {
    return !!history && (noteId == null || currentNote.id === noteId) && history.index < history.entries.length - 1;
  }

  function sameSelection(a, b) {
    if (!a || !b) return a === b;
    const eqPt = (p, q) => p.offset === q.offset && p.path.length === q.path.length && p.path.every((v, i) => v === q.path[i]);
    return eqPt(a.anchor, b.anchor) && eqPt(a.focus, b.focus);
  }

  function rememberSelection() {
    const selection = history && RichCore.currentSelection(el);
    if (selection) history.entries[history.index].selection = selection;
    return selection;
  }

  function applyHistory(index) {
    const entry = history.entries[index];
    if (finder) finder.close();
    hideMathGhost();
    clearSelectedImg();
    activeTableCell = linkTriggerInfo = null;
    tableBar.hidden = true;
    history.index = index;
    lastInput = inputGroup = null;
    el.innerHTML = entry.html;
    refreshStructure();
    el.focus();
    if (entry.selection) {
      window.getSelection().setBaseAndExtent(
        ...RichCore.restorePoint(el, entry.selection.anchor),
        ...RichCore.restorePoint(el, entry.selection.focus)
      );
    } else {
      RichCore.setCaretEnd(el.lastElementChild || el);
    }
    if (window.App && App.onEditorChange) App.onEditorChange(currentNote, entry.html);
    notifyHistory();
  }

  function undo() { flushPendingChange(); if (canUndo()) applyHistory(history.index - 1); }
  function redo() { flushPendingChange(); if (canRedo()) applyHistory(history.index + 1); }

  function onBeforeInput(e) {
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      if (e.cancelable) {
        e.preventDefault();
        if (e.inputType === 'historyUndo') undo(); else redo();
      }
      return;
    }
    if (!history) return;
    const type = e.inputType;
    const grouped = type === 'insertText' || type === 'insertCompositionText' || type === 'deleteContentBackward' || type === 'deleteContentForward';
    if (pendingEmitTimer && grouped && pendingEmitGroup && pendingEmitGroup.type === type) {
      inputGroup = { type, merge: true };
      return;
    }
    const selection = rememberSelection();
    inputGroup = grouped ? {
      type,
      merge: lastInput && lastInput.type === type && (type === 'insertCompositionText' ||
        (Date.now() - lastInput.time < 900 && sameSelection(selection, lastInput.selection))),
    } : null;
  }

  function flushPendingChange() {
    if (!pendingEmitTimer) return;
    clearTimeout(pendingEmitTimer);
    pendingEmitTimer = 0;
    const grp = pendingEmitGroup;
    pendingEmitGroup = null;
    emitChange(grp);
  }

  function scheduleEmitChange(group) {
    if (suppressInput || readOnly || !currentNote) return;
    if (!pendingEmitGroup) pendingEmitGroup = group || null;
    clearTimeout(pendingEmitTimer);
    pendingEmitTimer = setTimeout(() => {
      pendingEmitTimer = 0;
      const grp = pendingEmitGroup;
      pendingEmitGroup = null;
      emitChange(grp);
    }, 120);
  }

  function emitChange(group) {
    if (pendingEmitTimer) {
      clearTimeout(pendingEmitTimer);
      pendingEmitTimer = 0;
      const prevGrp = pendingEmitGroup;
      pendingEmitGroup = null;
      // Flush pending typing snapshot before recording a separate non-grouped command so Ctrl+Z doesn't merge them
      if (!group && prevGrp && history && !suppressInput && !readOnly && currentNote) {
        const snap = getCleanHtml();
        if (snap !== history.entries[history.index].html) {
          const selection = RichCore.currentSelection(el);
          const entry = { html: snap, selection };
          history.entries.splice(history.index + 1);
          if (prevGrp.merge && history.index > 0) history.entries[history.index] = entry;
          else { history.entries.push(entry); history.index++; }
        }
      }
    }
    if (suppressInput || readOnly || !currentNote) return;
    syncEmptyState();
    scheduleTagHighlights();
    const html = getCleanHtml();
    if (history && html !== history.entries[history.index].html) {
      const selection = RichCore.currentSelection(el);
      const entry = { html, selection };
      history.entries.splice(history.index + 1);
      if (group && group.merge && history.index > 0) history.entries[history.index] = entry;
      else {
        history.entries.push(entry);
        history.index++;
      }
      let size = 0;
      for (let i = history.index; i >= 0; i--) {
        size += history.entries[i].html.length;
        if (i < history.index - 1 && (size > 2 * 1024 * 1024 || history.index - i >= 60)) {
          history.entries.splice(0, i + 1);
          history.index -= i + 1;
          break;
        }
      }
      lastInput = group ? { type: group.type, time: Date.now(), selection } : null;
      notifyHistory();
    }
    if (window.App && App.onEditorChange) App.onEditorChange(currentNote, html);
  }

  function focusEnd() {
    el.focus();
    const last = el.lastElementChild;
    if (!last || last.tagName === 'TABLE' || last.tagName === 'HR' || last.classList.contains('sec-hidden')) {
      const d = h('div', null, h('br'));
      el.appendChild(d);
      RichCore.setCaret(d, 0);
    } else {
      RichCore.setCaretEnd(last);
    }
  }

  function topBlockOf(node) { return RichCore.topBlockOf(el, node, false); }
  function closestInEditor(node, selector) { return RichCore.closestInRoot(el, node, selector); }

  /* ---------------- 章节折叠与卡片水合 ---------------- */
  function headingLevel(node) {
    if (!node || !node.tagName) return 0;
    const m = node.tagName.match(/^H([1-3])$/);
    return m ? Number(m[1]) : 0;
  }

  function syncEmptyState() {
    if (!el) return;
    // Ignore editor controls and stop at the first meaningful text or media node.
    function hasContent(parent) {
      for (let node = parent.firstChild; node; node = node.nextSibling) {
        if (node.nodeType === 3) {
          if (/[^\s\u200b]/.test(node.nodeValue)) return true;
        } else if (node.nodeType === 1 && !node.classList.contains('sec-fold-gutter')) {
          if (node.matches('img, table, hr, .att-card, .link-card') || hasContent(node)) return true;
        }
      }
      return false;
    }
    const isEmpty = !hasContent(el);
    el.classList.toggle('is-empty', isEmpty);
    if (isEmpty && el.firstElementChild) {
      const firstTag = el.firstElementChild.tagName;
      el.setAttribute('data-placeholder', /^H[1-3]$/.test(firstTag) ? '标题' : '开始记录…');
    }
  }

  function scheduleTagHighlights() {
    if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') return;
    if (tagHighlightRaf) return;
    tagHighlightRaf = requestAnimationFrame(() => {
      tagHighlightRaf = 0;
      if (!el) return;
      const highlights = new Highlight();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
        acceptNode(n) {
          if (!n.nodeValue || n.nodeValue.indexOf('#') < 0) return NodeFilter.FILTER_REJECT;
          const p = n.parentElement;
          if (p && p.closest('.mono, .att-card, .link-card, .sec-fold-gutter, .math-res, a, code, pre')) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      let tn;
      while ((tn = walker.nextNode())) {
        const val = tn.nodeValue;
        TAG_RE.lastIndex = 0;
        let m;
        while ((m = TAG_RE.exec(val))) {
          const tag = m[2].toLowerCase();
          if (HEX_OR_NUM_TAG_RE.test(tag)) continue;
          const start = m.index + m[1].length;
          const end = start + 1 + m[2].length;
          try {
            const rg = document.createRange();
            rg.setStart(tn, start);
            rg.setEnd(tn, end);
            highlights.add(rg);
          } catch (e) { }
        }
      }
      if (highlights.size) CSS.highlights.set('memo-hashtag', highlights);
      else CSS.highlights.delete('memo-hashtag');
    });
  }

  function headingHasContent(hd) {
    const lv = headingLevel(hd);
    if (!lv) return false;
    let cur = hd.nextElementSibling;
    while (cur) {
      const clv = headingLevel(cur);
      if (clv > 0 && clv <= lv) return false;
      return true;
    }
    return false;
  }

  function expandCollapsedAncestorOf(block) {
    if (!block || !el.contains(block)) return false;
    const top = topBlockOf(block) || block;
    let changed = false;
    let curLv = headingLevel(top);
    let prev = top.previousElementSibling;
    while (prev) {
      const lv = headingLevel(prev);
      if (lv > 0) {
        if (prev.getAttribute('data-collapsed') === 'true' && (curLv === 0 || lv < curLv)) {
          prev.removeAttribute('data-collapsed');
          changed = true;
        }
        if (curLv === 0 || lv < curLv) curLv = lv;
        if (curLv === 1) break;
      }
      prev = prev.previousElementSibling;
    }
    if (changed) applyCollapsedVisibility();
    return changed;
  }

  function expandCollapsedForNodeVisual(node) {
    const top = topBlockOf(node);
    if (!top || !top.classList.contains('sec-hidden')) return;
    let curLv = headingLevel(top);
    let prev = top.previousElementSibling;
    while (prev) {
      const lv = headingLevel(prev);
      if (lv > 0 && prev.getAttribute('data-collapsed') === 'true' && (curLv === 0 || lv < curLv)) {
        prev.removeAttribute('data-collapsed');
        const btn = prev.querySelector(':scope > .sec-fold-gutter');
        if (btn) { btn.dataset.icon = 'chevD'; btn.innerHTML = icon('chevD'); btn.setAttribute('data-tip', '折叠章节'); }
        curLv = lv;
        if (curLv === 1) break;
      }
      prev = prev.previousElementSibling;
    }
    applyCollapsedVisibility();
  }

  function refreshStructure() {
    RichCore.mergeAdjacentLists(el);
    $$('.sec-fold-gutter', el).forEach(g => {
      if (!headingLevel(g.parentElement)) g.remove();
    });
    $$('span.math-res', el).forEach(sp => {
      if (sp.getAttribute('contenteditable') !== 'false') sp.setAttribute('contenteditable', 'false');
    });
    const usedSecIds = new Set();
    for (const child of Array.from(el.children)) {
      if (!headingLevel(child)) continue;
      let secId = child.getAttribute('data-sec-id');
      if (!secId || usedSecIds.has(secId)) {
        secId = 's' + uid().slice(-6);
        child.setAttribute('data-sec-id', secId);
      }
      usedSecIds.add(secId);
      const hasBody = headingHasContent(child);
      if (!hasBody && child.getAttribute('data-collapsed') === 'true') {
        child.removeAttribute('data-collapsed');
      }
      let btn = child.querySelector(':scope > .sec-fold-gutter');
      const collapsed = child.getAttribute('data-collapsed') === 'true';
      const wantedIcon = collapsed ? 'chevR' : 'chevD';
      if (!btn) {
        btn = h('span', { class: 'sec-fold-gutter', contenteditable: 'false', 'data-tip': collapsed ? '展开章节' : '折叠章节' });
        child.insertBefore(btn, child.firstChild);
      }
      btn.hidden = !hasBody;
      if (btn.dataset.icon !== wantedIcon) {
        btn.dataset.icon = wantedIcon;
        btn.innerHTML = icon(wantedIcon);
        btn.setAttribute('data-tip', collapsed ? '展开章节' : '折叠章节');
      }
    }
    hydrateRichCards();
    applyCollapsedVisibility();
    syncEmptyState();
    scheduleTagHighlights();
    lastChildCount = el.childElementCount;
  }

  function isSafePdfUrl(url) {
    return /^(?:https:\/\/media\.memo\/|data:application\/pdf;base64,)/i.test(url || '');
  }

  function hydrateRichCards() {
    $$('img', el).forEach(img => {
      if (typeof MediaViewer !== 'undefined') MediaViewer.attachImageFallback(img);
    });
    $$('.att-card', el).forEach(card => {
      if (card.firstElementChild) return;
      card.contentEditable = 'false';
      const fn = card.getAttribute('data-file') || '';
      const rawUrl = card.getAttribute('data-url') || '';
      const url = rawUrl || (fn && Bridge.isWV2 ? 'https://media.memo/' + fn : '');
      const name = card.getAttribute('data-name') || fn || '附件';
      const size = Number(card.getAttribute('data-size')) || 0;
      const ext = (card.getAttribute('data-ext') || (name.includes('.') ? name.split('.').pop() : 'file')).toLowerCase();
      const info = typeof MediaViewer !== 'undefined'
        ? MediaViewer.classifyExt(ext)
        : { category: ext === 'pdf' ? 'pdf' : 'file', label: ext === 'pdf' ? 'PDF 文稿' : (ext.toUpperCase() + ' 文件'), badgeClass: ext === 'pdf' ? 'is-pdf' : '', previewable: ext === 'pdf' };
      const isPdf = info.category === 'pdf';
      const isAudio = info.category === 'audio';
      const expanded = card.getAttribute('data-expanded') === 'true';
      const canSafeUrl = typeof MediaViewer !== 'undefined' ? MediaViewer.isSafeMediaUrl(url) : isSafePdfUrl(url);
      const openQuickLook = () => {
        if (typeof MediaViewer !== 'undefined') {
          MediaViewer.openAttachment({ url, fileName: fn, name, ext, size });
        } else if (fn) {
          Bridge.call('openMediaFile', { fileName: fn, name });
        }
      };

      const actions = h('div', { class: 'att-actions' });
      if (info.previewable && canSafeUrl && typeof MediaViewer !== 'undefined') {
        actions.appendChild(h('button', {
          class: 'pill-btn',
          text: '预览',
          'data-tip': '应用内快速预览',
          onclick: (e) => { e.stopPropagation(); openQuickLook(); },
        }));
      }
      if ((isPdf && isSafePdfUrl(url)) || (isAudio && canSafeUrl)) {
        actions.appendChild(h('button', {
          class: 'pill-btn',
          text: expanded ? '收起' : (isAudio ? '播放' : '内嵌'),
          'data-tip': expanded ? '收起内嵌预览' : (isAudio ? '在卡片内播放音频' : '在正文中展开 PDF'),
          onclick: (e) => {
            e.stopPropagation();
            card.setAttribute('data-expanded', expanded ? 'false' : 'true');
            card.innerHTML = '';
            hydrateRichCards();
            emitChange();
          },
        }));
      }
      actions.appendChild(h('button', {
        class: 'pill-btn', text: '打开', 'data-tip': '用系统默认程序打开',
        onclick: (e) => {
          e.stopPropagation();
          if (typeof MediaViewer !== 'undefined') MediaViewer.openMediaFile(fn, name, url);
          else if (fn) Bridge.call('openMediaFile', { fileName: fn, name }).catch(err => UI.toast('打开附件失败：' + err.message));
          else if (url) Bridge.call('openExternal', { url });
        },
      }));
      if (fn || url) {
        actions.appendChild(h('button', {
          class: 'tb-btn small', html: icon('download'), 'aria-label': '另存为', 'data-tip': '另存为…',
          onclick: (e) => {
            e.stopPropagation();
            if (typeof MediaViewer !== 'undefined') MediaViewer.saveMediaAs({ fileName: fn, name, url });
          },
        }));
      }
      if (Bridge.isWV2 && fn) {
        actions.appendChild(h('button', {
          class: 'tb-btn small', html: icon('folder'), 'aria-label': '在文件夹中显示', 'data-tip': '在文件夹中显示',
          onclick: (e) => {
            e.stopPropagation();
            if (typeof MediaViewer !== 'undefined') MediaViewer.revealMediaFile(fn, name);
            else Bridge.call('revealMediaFile', { fileName: fn, name }).catch(err => UI.toast('定位附件失败：' + err.message));
          },
        }));
      }
      if (!readOnly) {
        actions.appendChild(h('button', {
          class: 'tb-btn small', html: icon('trash'), 'aria-label': '移除附件', 'data-tip': '移除附件',
          onclick: async (e) => {
            e.stopPropagation();
            const owner = currentNote;
            const ok = await UI.confirm('移除附件？', '“' + name + '”将从这篇备忘录中移除。', '移除', true);
            if (!ok || readOnly || owner !== currentNote || !card.isConnected) return;
            card.remove();
            emitChange();
          },
        }));
      }

      const head = h('div', {
        class: 'att-card-head',
        onclick: (e) => {
          if (e.target.closest('button')) return;
          e.stopPropagation();
          openQuickLook();
        },
      },
        h('div', { class: 'att-badge ' + info.badgeClass, text: (ext || 'FILE').slice(0, 4) }),
        h('div', { class: 'att-info' },
          h('div', { class: 'att-name', text: name }),
          h('div', { class: 'att-sub', text: info.label + (size ? ' · ' + fmtBytes(size) : '') })
        ),
        actions
      );
      card.appendChild(head);

      if (isPdf && expanded && isSafePdfUrl(url)) {
        card.appendChild(h('div', { class: 'att-pdf-wrap' },
          h('iframe', { class: 'pdf-frame', src: url })
        ));
      } else if (isAudio && expanded && canSafeUrl) {
        card.appendChild(h('div', { class: 'att-audio-wrap' },
          h('audio', { controls: 'controls', preload: 'metadata', src: url })
        ));
      }
    });

    $$('.link-card', el).forEach(lc => {
      if (lc.firstElementChild) return;
      lc.contentEditable = 'false';
      const url = lc.getAttribute('data-url') || '';
      const title = lc.getAttribute('data-title') || url;
      const desc = lc.getAttribute('data-desc') || '';
      let host = lc.getAttribute('data-host') || '';
      if (!host) { try { host = new URL(url).hostname; } catch (e) { host = url; } }

      const btns = h('div', { class: 'lc-btns' });
      if (!readOnly) {
        btns.appendChild(h('button', {
          type: 'button', class: 'tb-btn small', html: icon('plainText'), 'aria-label': '转为普通文本链接', 'data-tip': '转为普通文本链接',
          onclick: (e) => {
            e.stopPropagation();
            const d = h('div', null, h('a', { href: url, text: title }));
            lc.replaceWith(d);
            emitChange();
          },
        }));
        btns.appendChild(h('button', {
          class: 'tb-btn small', html: icon('trash'), 'aria-label': '删除网页卡片', 'data-tip': '删除卡片',
          onclick: async (e) => {
            e.stopPropagation();
            const owner = currentNote;
            const ok = await UI.confirm('删除网页卡片？', '“' + title + '”卡片将从这篇备忘录中删除。', '删除', true);
            if (!ok || readOnly || owner !== currentNote || !lc.isConnected) return;
            lc.remove();
            emitChange();
          },
        }));
      }

      lc.append(
        h('div', { class: 'lc-icon', html: icon('globe') }),
        h('div', { class: 'lc-body' },
          h('div', { class: 'lc-title', text: title }),
          desc ? h('div', { class: 'lc-desc', text: desc }) : null,
          h('div', { class: 'lc-host', text: host })
        ),
        btns
      );
      lc.onclick = () => { if (url) Bridge.call('openExternal', { url }); };
    });
  }

  let explicitFold = false;
  function applyCollapsedVisibility() {
    // Ensure the block containing the active caret is never silently hidden by a collapsed ancestor
    // (主动折叠时跳过此保护，折叠后再把光标移到可见的标题上)
    const sel = window.getSelection();
    const caretBlk = (!explicitFold && sel && sel.rangeCount && el.contains(sel.anchorNode)) ? topBlockOf(sel.anchorNode) : null;
    let hideUntilLevel = 0;
    let curCollapsedHd = null;
    let needSecondPass = false;
    for (const child of Array.from(el.children)) {
      const lv = headingLevel(child);
      if (hideUntilLevel > 0) {
        if (lv > 0 && lv <= hideUntilLevel) {
          hideUntilLevel = 0;
          curCollapsedHd = null;
        } else {
          if (child === caretBlk && curCollapsedHd) {
            curCollapsedHd.removeAttribute('data-collapsed');
            needSecondPass = true;
            hideUntilLevel = 0;
            curCollapsedHd = null;
          } else {
            child.classList.add('sec-hidden');
            continue;
          }
        }
      }
      child.classList.remove('sec-hidden');
      if (lv > 0 && child.getAttribute('data-collapsed') === 'true') {
        hideUntilLevel = lv;
        curCollapsedHd = child;
      }
    }
    if (needSecondPass) {
      for (const child of Array.from(el.children)) {
        if (!headingLevel(child)) continue;
        const btn = child.querySelector(':scope > .sec-fold-gutter');
        if (btn && child.getAttribute('data-collapsed') !== 'true' && btn.dataset.icon !== 'chevD') {
          btn.dataset.icon = 'chevD';
          btn.innerHTML = icon('chevD');
          btn.setAttribute('data-tip', '折叠章节');
        }
      }
      applyCollapsedVisibility();
    }
  }

  function refreshAfterFold() {
    explicitFold = true;
    try { refreshStructure(); } finally { explicitFold = false; }
    const sel = window.getSelection();
    const blk = (sel && sel.rangeCount && el.contains(sel.anchorNode)) ? topBlockOf(sel.anchorNode) : null;
    if (!blk || !blk.classList.contains('sec-hidden')) return;
    let prev = blk.previousElementSibling;
    while (prev && (!headingLevel(prev) || prev.classList.contains('sec-hidden'))) prev = prev.previousElementSibling;
    if (prev) RichCore.setCaretEnd(prev);
  }

  function toggleHeadingCollapse(hd) {
    const next = hd.getAttribute('data-collapsed') !== 'true';
    if (next) hd.setAttribute('data-collapsed', 'true');
    else hd.removeAttribute('data-collapsed');
    refreshAfterFold();
    emitChange();
  }

  function collapseAllSections(collapse) {
    for (const hd of Array.from(el.children)) {
      if (!headingLevel(hd)) continue;
      if (collapse) hd.setAttribute('data-collapsed', 'true');
      else hd.removeAttribute('data-collapsed');
    }
    refreshAfterFold();
    emitChange();
  }

  /* ---------------- 输入、快捷键与 Markdown 自动转换 ---------------- */
  function onInput(e) {
    if (suppressInput || readOnly) return;
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      if (history) applyHistory(Math.max(0, Math.min(history.entries.length - 1,
        history.index + (e.inputType === 'historyUndo' ? -1 : 1))));
      return;
    }
    if (!el.firstChild) {
      el.innerHTML = '<div><br></div>';
      RichCore.setCaret(el.firstChild, 0);
    }
    if (selectedImg && !el.contains(selectedImg)) clearSelectedImg();
    if (finder && finder.onEditorInput) finder.onEditorInput();
    const plainTyping = e.inputType === 'insertText' || e.inputType === 'deleteContentBackward' ||
      e.inputType === 'deleteContentForward' || e.inputType === 'insertCompositionText';
    if (!plainTyping || el.childElementCount !== lastChildCount) {
      refreshStructure();
    } else {
      // The pending emitChange refreshes tags once after this burst of typing.
      syncEmptyState();
    }
    recalcMathDebounced();
    checkMathAtCaret();
    checkNoteLinkTrigger();
    const grp = inputGroup && inputGroup.type === e.inputType ? inputGroup : null;
    inputGroup = null;
    if (plainTyping) scheduleEmitChange(grp);
    else emitChange(grp);
  }

  const richHooks = {
    refresh: () => refreshStructure(),
    emit: () => emitChange(),
    wrapBareText: false,
  };

  function onKeyDown(e) {
    if (selectedImg) {
      if (e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        openImageLightbox(selectedImg);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) {
          e.preventDefault();
          if (typeof MediaViewer !== 'undefined') MediaViewer.copyImageToClipboard(selectedImg);
          return;
        }
      }
      if (!readOnly && (e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) {
          e.preventDefault();
          const img = selectedImg;
          clearSelectedImg();
          img.remove();
          emitChange();
          return;
        }
      }
    }
    if (readOnly) return;
    if (e.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === 'z' || (key === 'y' && !e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        if (key === 'y' || e.shiftKey) redo(); else undo();
        return;
      }
    }

    if (linkMenuEl && linkMenuEl.isConnected && linkTriggerInfo) {
      const rows = Array.from(linkMenuEl.children).filter(row => row.matches('.menu-item:not(.disabled)'));
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        UI.closeMenus(0);
        linkTriggerInfo = null;
        linkMenuEl = null;
        return;
      }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length) {
        e.preventDefault();
        e.stopPropagation();
        const curIdx = rows.findIndex(r => r.classList.contains('active'));
        const nextIdx = e.key === 'ArrowDown'
          ? (curIdx < 0 ? 0 : (curIdx + 1) % rows.length)
          : (curIdx <= 0 ? rows.length - 1 : curIdx - 1);
        rows.forEach((r, i) => r.classList.toggle('active', i === nextIdx));
        rows[nextIdx].scrollIntoView({ block: 'nearest' });
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && rows.length) {
        e.preventDefault();
        e.stopPropagation();
        const active = rows.find(r => r.classList.contains('active')) || rows[0];
        active.click();
        return;
      }
    }

    if (pendingMath && !mathGhost.hidden) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        hideMathGhost();
        return;
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault();
        acceptMathSuggestion();
        return;
      }
    }

    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.shiftKey && !e.altKey) {
      const k = e.key.toUpperCase();
      if (k === 'V') { pastePlainNext = true; setTimeout(() => { pastePlainNext = false; }, 120); return; }
      if (k === 'T') { e.preventDefault(); setBlockStyle('h1'); return; }
      if (k === 'H') { e.preventDefault(); setBlockStyle('h2'); return; }
      if (k === 'J') { e.preventDefault(); setBlockStyle('h3'); return; }
      if (k === 'B') { e.preventDefault(); setBlockStyle('div'); return; }
      if (k === 'M') { e.preventDefault(); setBlockStyle('mono'); return; }
      if (k === 'L') { e.preventDefault(); toggleList('checklist'); return; }
      if (k === '7' || e.code === 'Digit7') { e.preventDefault(); toggleList('bullet'); return; }
      if (k === '8' || e.code === 'Digit8') { e.preventDefault(); toggleList('dash'); return; }
      if (k === '9' || e.code === 'Digit9') { e.preventDefault(); toggleList('ol'); return; }
      if (k === 'S' || k === 'X') { e.preventDefault(); toggleInline('strikeThrough'); return; }
      if (k === 'E') { e.preventDefault(); toggleHighlight(lastHighlightColor); return; }
    }
    if (mod && !e.shiftKey && !e.altKey) {
      if (e.key === "'") { e.preventDefault(); setBlockStyle('blockquote'); return; }
      if (e.key === ']') { e.preventDefault(); indent(false); return; }
      if (e.key === '[') { e.preventDefault(); indent(true); return; }
      if (e.key.toLowerCase() === 'k') { e.preventDefault(); openAddLinkDialog(); return; }
    }
    if (mod && e.altKey && !e.shiftKey && !e.getModifierState('AltGraph')) {
      if (e.key.toLowerCase() === 't') { e.preventDefault(); insertTable(2, 2); return; }
      if (e.key === '[' || e.key === ']') {
        const sel = window.getSelection();
        const hd = sel && sel.anchorNode && closestInEditor(sel.anchorNode, 'h1, h2, h3');
        if (hd && hd.parentElement === el && headingHasContent(hd)) {
          e.preventDefault();
          const wantCollapse = e.key === '[';
          if ((hd.getAttribute('data-collapsed') === 'true') !== wantCollapse) toggleHeadingCollapse(hd);
          return;
        }
      }
    }

    if (e.key === 'Tab') {
      const sel = window.getSelection();
      const td = sel.anchorNode && closestInEditor(sel.anchorNode, 'td,th');
      if (td) { e.preventDefault(); moveTableCell(td, e.shiftKey ? -1 : 1); return; }
      const li = sel.anchorNode && closestInEditor(sel.anchorNode, 'li');
      if (li) { e.preventDefault(); indent(e.shiftKey); return; }
      e.preventDefault();
      document.execCommand('insertText', false, '    ');
      return;
    }

    if (e.key === ' ') {
      if (RichCore.tryAutoMarkdownPrefix(el, richHooks)) { e.preventDefault(); return; }
      RichCore.tryAutoUrlBeforeCaret(el);
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      RichCore.tryAutoUrlBeforeCaret(el);
      if (RichCore.tryAutoHrOrFence(el, richHooks)) { e.preventDefault(); return; }
      const sel = window.getSelection();
      if (sel.rangeCount) {
        const li = closestInEditor(sel.anchorNode, 'ul.checklist > li');
        if (li) {
          e.preventDefault();
          RichCore.handleChecklistEnter(li, sel.getRangeAt(0), richHooks);
          return;
        }
        if (sel.isCollapsed) {
          const hd = closestInEditor(sel.anchorNode, 'h1, h2, h3');
          if (hd && hd.parentElement === el) {
            if (hd.getAttribute('data-collapsed') === 'true') hd.removeAttribute('data-collapsed');
            const r = sel.getRangeAt(0);
            const tailRange = r.cloneRange();
            tailRange.selectNodeContents(hd);
            tailRange.setStart(r.endContainer, r.endOffset);
            if (tailRange.toString().trim() === '') {
              e.preventDefault();
              const div = h('div', null, h('br'));
              hd.after(div);
              refreshStructure();
              RichCore.setCaret(div, 0);
              emitChange();
              return;
            }
          }
        }
      }
    }

    if (e.key === 'Backspace') {
      const sel = window.getSelection();
      if (sel.rangeCount && sel.isCollapsed) {
        const r = sel.getRangeAt(0);
        const li = closestInEditor(r.startContainer, 'li');
        if (li && li.parentElement) {
          const preLi = r.cloneRange();
          preLi.selectNodeContents(li);
          preLi.setEnd(r.startContainer, r.startOffset);
          if (preLi.toString().replace(/\u200b/g, '') === '') {
            e.preventDefault();
            RichCore.indentList(el, true);
            refreshStructure();
            emitChange();
            return;
          }
        }
        const blk = topBlockOf(r.startContainer);
        if (blk && (headingLevel(blk) > 0 || blk.tagName === 'BLOCKQUOTE' || blk.classList.contains('mono'))) {
          const pre = r.cloneRange();
          pre.selectNodeContents(blk);
          pre.setEnd(r.startContainer, r.startOffset);
          if (pre.toString().replace(/\u200b/g, '') === '') {
            e.preventDefault();
            expandCollapsedAncestorOf(blk);
            RichCore.convertBlockTag(el, blk, 'div', Object.assign({}, richHooks, { caret: 'start' }));
            return;
          }
        }
      }
    }
  }

  /* ---------------- 数学备忘录（单遍 O(L) 增量变量求值，支持列表/表格/多行） ---------------- */
  function blockTextWithoutMathRes(node) {
    let out = '';
    (function walk(n) {
      for (let c = n.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) { out += c.nodeValue; continue; }
        if (c.nodeType !== 1) continue;
        if (c.classList.contains('sec-fold-gutter') || c.classList.contains('math-res')) continue;
        if (c.tagName === 'BR') { out += '\n'; continue; }
        const isLineBreakEl = c.tagName === 'LI' || c.tagName === 'TR' || c.tagName === 'TD' || c.tagName === 'TH' || c.tagName === 'DIV' || c.tagName === 'P';
        if (isLineBreakEl && out && !out.endsWith('\n')) out += '\n';
        walk(c);
        if (isLineBreakEl && !out.endsWith('\n')) out += '\n';
      }
    })(node);
    return out.replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
  }

  function updateVarsFromLine(line, vars) {
    const m = line.match(ASSIGN_LINE_RE);
    if (!m) return;
    if (MathEval.isReserved && MathEval.isReserved(m[1])) return;
    try {
      const r = MathEval.evaluate(m[2], vars);
      vars[m[1]] = r.value;
    } catch (e) { }
  }

  function evalLineWithVars(line, vars) {
    const m = line.match(/^(.*?)[=＝]\s*$/);
    if (!m) return null;
    let exprStr = m[1];
    const cut = Math.max(exprStr.lastIndexOf(':'), exprStr.lastIndexOf('：'));
    if (cut >= 0) exprStr = exprStr.slice(cut + 1);
    const assignCut = Math.max(exprStr.lastIndexOf('='), exprStr.lastIndexOf('＝'));
    if (assignCut >= 0) exprStr = exprStr.slice(assignCut + 1);
    if (!exprStr.trim()) return null;
    try {
      const r = MathEval.evaluate(exprStr, vars);
      if (!r.hasOp) return null;
      return MathEval.format(r.value);
    } catch (e) { return null; }
  }

  function collectVarsBeforeNode(targetContainer, precedingTextInContainer) {
    const vars = {};
    const topTarget = topBlockOf(targetContainer);
    for (const child of el.children) {
      if (child === topTarget) break;
      const lines = blockTextWithoutMathRes(child).split('\n');
      for (const l of lines) {
        const trimmed = l.trim();
        if (trimmed) updateVarsFromLine(trimmed, vars);
      }
    }
    if (topTarget && targetContainer !== topTarget) {
      const preRange = document.createRange();
      preRange.selectNodeContents(topTarget);
      preRange.setEndBefore(targetContainer);
      const frag = preRange.cloneContents();
      const lines = blockTextWithoutMathRes(frag).split('\n');
      for (const l of lines) {
        const trimmed = l.trim();
        if (trimmed) updateVarsFromLine(trimmed, vars);
      }
    }
    if (precedingTextInContainer) {
      const prevLines = precedingTextInContainer.split('\n');
      prevLines.pop(); // exclude current line
      for (const l of prevLines) {
        const trimmed = l.trim();
        if (trimmed) updateVarsFromLine(trimmed, vars);
      }
    }
    return vars;
  }

  function recalcExistingMath() {
    if (!el || !el.querySelector('span.math-res')) return;
    const vars = {};
    let changed = false;
    for (const child of el.children) {
      const spans = $$('span.math-res', child);
      if (spans.length) {
        for (const sp of spans) {
          const lineScope = closestInEditor(sp, 'li, td, th') || child;
          let exprPart = '';
          (function walk(n) {
            for (let c = n.firstChild; c; c = c.nextSibling) {
              if (c === sp) return true;
              if (c.nodeType === 3) exprPart += c.nodeValue;
              else if (c.nodeType === 1) {
                if (c.tagName === 'BR') exprPart += '\n';
                else if (c.classList.contains('sec-fold-gutter') || c.classList.contains('math-res')) continue;
                else if (walk(c)) return true;
              }
            }
            return false;
          })(lineScope);
          const allLines = exprPart.replace(/\u00a0/g, ' ').replace(/\u200b/g, '').split('\n');
          const curLine = (allLines.pop() || '').trim();
          const localVars = Object.assign({}, vars);
          // 与 checkMathAtCaret / collectVarsBeforeNode 一致：同一列表或表格中前面的项目、单元格里定义的变量也要计入。
          if (lineScope !== child) {
            const preRange = document.createRange();
            preRange.selectNodeContents(child);
            preRange.setEndBefore(lineScope);
            for (const l of blockTextWithoutMathRes(preRange.cloneContents()).split('\n')) {
              const t = l.trim();
              if (t) updateVarsFromLine(t, localVars);
            }
          }
          for (const prevL of allLines) {
            const t = prevL.trim();
            if (t) updateVarsFromLine(t, localVars);
          }
          const res = evalLineWithVars(curLine, localVars);
          if (res != null) {
            sp.classList.remove('is-invalid');
            if (sp.textContent.trim() !== res) {
              sp.textContent = ' ' + res;
              changed = true;
            }
          } else if (!sp.classList.contains('is-invalid') || sp.textContent.trim() !== '?') {
            sp.classList.add('is-invalid');
            sp.textContent = ' ?';
            changed = true;
          }
        }
      }
      const lines = blockTextWithoutMathRes(child).split('\n');
      for (const l of lines) {
        const trimmed = l.trim();
        if (trimmed) updateVarsFromLine(trimmed, vars);
      }
    }
    if (changed) emitChange();
  }

  const recalcMathDebounced = debounce(recalcExistingMath, 140);

  function checkMathAtCaret() {
    hideMathGhost();
    const mode = (Store.settings && Store.settings.mathMode) || 'suggest';
    if (mode === 'off') return;
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const r = sel.getRangeAt(0);
    if (!el.contains(r.startContainer)) return;
    // O(1) fast-path prune: skip Range cloning & string scans when caret does not follow '=' or '＝'.
    if (r.startContainer.nodeType === 3 && r.startOffset > 0) {
      const nv = r.startContainer.nodeValue;
      let i = r.startOffset - 1;
      while (i >= 0 && (nv[i] === ' ' || nv[i] === '\u00a0' || nv[i] === '\u200b')) i--;
      if (i >= 0 && nv[i] !== '=' && nv[i] !== '＝') return;
    }
    const lineContainer = closestInEditor(r.startContainer, 'li, td, th') || topBlockOf(r.startContainer);
    if (!lineContainer || lineContainer.classList.contains('mono')) return;

    const pre = r.cloneRange();
    pre.selectNodeContents(lineContainer);
    pre.setEnd(r.startContainer, r.startOffset);
    const preFrag = pre.cloneContents();
    const preText = blockTextWithoutMathRes(preFrag);
    const currentLine = preText.split('\n').pop() || '';
    if (!/[=＝]\s*$/.test(currentLine)) return;

    const post = r.cloneRange();
    post.selectNodeContents(lineContainer);
    post.setStart(r.endContainer, r.endOffset);
    const postFrag = post.cloneContents();
    const firstPostLine = blockTextWithoutMathRes(postFrag).split('\n')[0] || '';
    if (firstPostLine.trim() !== '' || postFrag.querySelector('span.math-res')) return;

    const vars = collectVarsBeforeNode(lineContainer, preText);
    const res = evalLineWithVars(currentLine, vars);
    if (res == null) return;

    pendingMath = { result: res, range: r.cloneRange() };
    if (mode === 'insert') {
      acceptMathSuggestion();
      return;
    }
    const rect = r.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    mathGhost.innerHTML = esc(res) + '<small>Tab 填入</small>';
    mathGhost.hidden = false;
    const gw = mathGhost.offsetWidth || 120;
    const gh = mathGhost.offsetHeight || 28;
    const left = Math.max(8, Math.min(rect.right + 6, window.innerWidth - gw - 8));
    const top = Math.max(46, Math.min(rect.top - 3, window.innerHeight - gh - 8));
    mathGhost.style.left = Math.round(left) + 'px';
    mathGhost.style.top = Math.round(top) + 'px';
  }

  function acceptMathSuggestion() {
    if (!pendingMath) return;
    const { result, range } = pendingMath;
    hideMathGhost();
    if (!el.contains(range.startContainer)) return;
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const sp = h('span', { class: 'math-res', contenteditable: 'false', text: ' ' + result });
    const space = document.createTextNode('\u00a0');
    range.insertNode(space);
    range.insertNode(sp);
    RichCore.setCaretAfter(space);
    emitChange();
  }

  function hideMathGhost() {
    pendingMath = null;
    if (mathGhost) mathGhost.hidden = true;
  }

  /* ---------------- >> 备忘录与章节快速链接 ---------------- */
  function closeLinkSuggest() {
    if (linkMenuEl && linkMenuEl.isConnected) UI.closeMenus(0);
    linkTriggerInfo = null;
    linkMenuEl = null;
  }

  function checkNoteLinkTrigger() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== 3 || closestInEditor(node, 'a')) {
      closeLinkSuggest();
      return;
    }
    if (node.nodeValue.indexOf('>>') < 0) {
      closeLinkSuggest();
      return;
    }
    const before = node.nodeValue.slice(0, sel.anchorOffset);
    const m = before.match(/>>([^\s<>]{0,30})$/);
    if (!m) {
      closeLinkSuggest();
      return;
    }
    const query = m[1].toLowerCase();
    const startOffset = sel.anchorOffset - m[0].length;
    const snap = { node, startOffset, endOffset: sel.anchorOffset };
    linkTriggerInfo = snap;
    const gen = ++linkMenuGen;

    const items = [];
    const headings = getHeadingsInCurrentNote();
    const matchedHeads = headings.filter(hd => !query || hd.text.toLowerCase().includes(query)).slice(0, 5);
    if (matchedHeads.length) {
      items.push({ header: '链接到本篇章节' });
      matchedHeads.forEach(hd => {
        const attrs = { class: 'sec-link', href: '#sec:' + encodeURIComponent(hd.text), 'data-sec': hd.text, text: '§ ' + hd.text };
        if (hd.secId) attrs['data-sec-id'] = hd.secId;
        items.push({
          icon: 'hash',
          label: hd.text,
          action: () => insertLinkFromTrigger(h('a', attrs), snap),
        });
      });
    }
    const notes = Store.data.notes
      .filter(n => !n.deletedAt && (!currentNote || n.id !== currentNote.id) && (!query || n.title.toLowerCase().includes(query)))
      .sort((a, b) => b.modified - a.modified)
      .slice(0, 8);
    if (notes.length) {
      if (items.length) items.push({ sep: true });
      items.push({ header: '链接到备忘录' });
      notes.forEach(n => {
        items.push({
          icon: 'note',
          label: n.title || '新备忘录',
          action: () => insertLinkFromTrigger(h('a', { class: 'note-link', href: '#note:' + n.id, 'data-note-id': n.id, text: n.title || '新备忘录' }), snap),
        });
      });
    }
    if (!items.length) {
      items.push({ label: '无匹配备忘录或章节', disabled: true });
    }
    const r = sel.getRangeAt(0).getBoundingClientRect();
    linkMenuEl = UI.menu(items, r.left, r.bottom + 6, {
      cls: 'link-suggest',
      keepFocus: true,
      onClose: () => {
        if (linkMenuGen === gen) {
          linkTriggerInfo = null;
          linkMenuEl = null;
        }
      },
    });
    const firstRow = linkMenuEl && linkMenuEl.querySelector('.menu-item:not(.disabled)');
    if (firstRow) firstRow.classList.add('active');
  }

  function insertLinkFromTrigger(linkEl, snap) {
    const info = snap || linkTriggerInfo;
    linkTriggerInfo = null;
    linkMenuEl = null;
    if (!linkEl || !info) return;
    const { node, startOffset, endOffset } = info;
    if (!el.contains(node)) return;
    const r = document.createRange();
    r.setStart(node, Math.min(node.nodeValue.length, startOffset));
    r.setEnd(node, Math.min(node.nodeValue.length, endOffset));
    r.deleteContents();
    const space = document.createTextNode(' ');
    r.insertNode(space);
    r.insertNode(linkEl);
    RichCore.setCaretAfter(space);
    emitChange();
  }

  function getHeadingsInCurrentNote() {
    const out = [];
    for (const hd of Array.from(el.children)) {
      const lv = headingLevel(hd);
      if (!lv) continue;
      const txt = domToText(hd).trim();
      if (txt) out.push({ el: hd, text: txt, level: lv, secId: hd.getAttribute('data-sec-id') || '' });
    }
    return out;
  }

  function scrollToSection(secText, secId) {
    const heads = getHeadingsInCurrentNote();
    const hd = (secId && heads.find(x => x.secId === secId)) || heads.find(x => x.text === secText);
    if (!hd) { UI.toast('未找到章节“' + secText + '”'); return; }
    // Expand only ancestor collapsed headings (level < target level)
    let curLv = hd.level;
    let prev = hd.el.previousElementSibling;
    while (prev) {
      const lv = headingLevel(prev);
      if (lv > 0 && lv < curLv) {
        if (prev.getAttribute('data-collapsed') === 'true') prev.removeAttribute('data-collapsed');
        curLv = lv;
        if (curLv === 1) break;
      }
      prev = prev.previousElementSibling;
    }
    if (hd.el.getAttribute('data-collapsed') === 'true') hd.el.removeAttribute('data-collapsed');
    refreshStructure();
    hd.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ---------------- 点击交互 ---------------- */
  function onMouseDown(e) {
    const foldBtn = e.target.closest('.sec-fold-gutter');
    if (foldBtn && el.contains(foldBtn)) {
      e.preventDefault();
      e.stopPropagation();
      toggleHeadingCollapse(foldBtn.parentElement);
      return;
    }
    const chkLi = !readOnly && closestInEditor(e.target, 'ul.checklist > li');
    if (chkLi) {
      const rect = chkLi.getBoundingClientRect();
      if (e.clientX - rect.left <= 26 && e.clientY - rect.top <= 28) {
        e.preventDefault();
        RichCore.toggleChecklistItem(chkLi, !!(Store.settings && Store.settings.autoSortChecklist));
        emitChange();
        return;
      }
    }
    if (e.target.tagName === 'IMG' && el.contains(e.target)) selectImg(e.target);
    else clearSelectedImg();
  }

  function hashtagAtPoint(clientX, clientY) {
    let range = null;
    if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(clientX, clientY);
    if (!range || range.startContainer.nodeType !== 3 || !el.contains(range.startContainer)) return null;
    const p = range.startContainer.parentElement;
    if (p && p.closest('.mono, .att-card, .link-card, .sec-fold-gutter, .math-res, a, code, pre')) return null;
    const val = range.startContainer.nodeValue || '';
    const off = range.startOffset;
    TAG_RE.lastIndex = 0;
    let m;
    while ((m = TAG_RE.exec(val))) {
      const tag = m[2].toLowerCase();
      if (HEX_OR_NUM_TAG_RE.test(tag)) continue;
      const start = m.index + m[1].length;
      const end = start + 1 + m[2].length;
      if (off >= start && off <= end) return tag;
    }
    return null;
  }

  function onClick(e) {
    const a = closestInEditor(e.target, 'a');
    if (a) {
      e.preventDefault();
      const noteId = a.getAttribute('data-note-id') || ((a.getAttribute('href') || '').startsWith('#note:') ? a.getAttribute('href').slice(6) : '');
      const sec = a.getAttribute('data-sec') || ((a.getAttribute('href') || '').startsWith('#sec:') ? decodeURIComponent(a.getAttribute('href').slice(5)) : '');
      const secId = a.getAttribute('data-sec-id') || '';
      const href = a.getAttribute('href') || '';
      if (noteId && window.App) App.openNoteById(noteId);
      else if (sec || secId) scrollToSection(sec, secId);
      else if (/^(https?:|mailto:)/i.test(href)) Bridge.call('openExternal', { url: href });
      return;
    }
    if ((e.ctrlKey || e.metaKey || readOnly) && window.App && App.filterByTag) {
      const tag = hashtagAtPoint(e.clientX, e.clientY);
      if (tag) {
        e.preventDefault();
        App.filterByTag(tag);
      }
    }
  }

  function onDblClick(e) {
    if (e.target && e.target.tagName === 'IMG' && el.contains(e.target)) {
      e.preventDefault();
      openImageLightbox(e.target);
    }
  }

  function openImageLightbox(targetImg) {
    if (typeof MediaViewer === 'undefined' || !targetImg) return;
    if (imgFloatBar) imgFloatBar.hidden = true;
    const imgs = $$('img', el);
    const items = imgs.map(img => {
      const fn = img.getAttribute('data-file') || '';
      const isSketch = img.hasAttribute('data-sketch') || fn.startsWith('sketch_');
      return {
        url: img.getAttribute('src') || img.src,
        fileName: fn,
        name: img.getAttribute('alt') || (isSketch ? '手绘涂鸦' : fn) || '图片',
        isSketch,
        imgEl: img,
      };
    });
    const idx = Math.max(0, imgs.indexOf(targetImg));
    MediaViewer.openImage(items, idx, {
      onEditSketch: !readOnly ? (it) => { if (it && it.imgEl) openSketchModal(it.imgEl); } : null,
      onClose: () => { if (selectedImg && el.contains(selectedImg)) updateImgFloatBarPos(); },
    });
  }

  function ensureImgFloatBar() {
    if (imgFloatBar) return imgFloatBar;
    imgFloatBar = h('div', { class: 'img-float-bar', hidden: true });
    imgFloatBar.addEventListener('mousedown', e => e.preventDefault());
    document.body.appendChild(imgFloatBar);
    return imgFloatBar;
  }

  function updateImgFloatBarPos() {
    if (!imgFloatBar || !selectedImg || !el.contains(selectedImg)) {
      if (imgFloatBar) imgFloatBar.hidden = true;
      return;
    }
    const r = selectedImg.getBoundingClientRect();
    const sr = scrollEl.getBoundingClientRect();
    if (r.width === 0 || r.bottom < sr.top + 8 || r.top > sr.bottom - 8) {
      imgFloatBar.hidden = true;
      return;
    }
    imgFloatBar.hidden = false;
    const bw = imgFloatBar.offsetWidth || 220;
    const bh = imgFloatBar.offsetHeight || 32;
    const insideTop = r.height >= bh + 20;
    const top = insideTop
      ? Math.max(sr.top + 6, Math.min(r.bottom - bh - 6, r.top + 8))
      : ((r.top - bh - 6 >= sr.top + 4) ? (r.top - bh - 6) : Math.max(sr.top + 6, r.top + 8));
    const left = Math.max(8, Math.min(Math.max(sr.left + 8, r.right - bw - (insideTop ? 8 : 0)), window.innerWidth - bw - 10));
    imgFloatBar.style.top = Math.round(top) + 'px';
    imgFloatBar.style.left = Math.round(left) + 'px';
  }

  function setImgSize(img, cls) {
    img.classList.remove('img-sm', 'img-md', 'img-lg');
    img.classList.add(cls);
    if (selectedImg === img) img.classList.add('sel');
    emitChange();
    if (selectedImg === img) {
      renderImgFloatBar(img);
      requestAnimationFrame(updateImgFloatBarPos);
    }
  }

  function renderImgFloatBar(img) {
    const bar = ensureImgFloatBar();
    bar.replaceChildren();
    const fn = img.getAttribute('data-file') || '';
    const isSketch = img.hasAttribute('data-sketch') || fn.startsWith('sketch_');
    const setSize = (cls) => setImgSize(img, cls);
    const iconBtn = (name, label, tip, onclick, cls) => h('button', {
      type: 'button', class: 'ifb-icon' + (cls ? ' ' + cls : ''), html: icon(name),
      'aria-label': label, 'data-tip': tip, onclick,
    });
    bar.appendChild(iconBtn('expand', '放大预览', '放大预览 (双击 / 空格)', () => openImageLightbox(img)));
    if (!readOnly) {
      const isSm = img.classList.contains('img-sm');
      const isMd = img.classList.contains('img-md');
      const isLg = img.classList.contains('img-lg') || (!isSm && !isMd);
      bar.append(
        h('span', { class: 'ifb-sep' }),
        h('div', { class: 'ifb-seg', role: 'group', 'aria-label': '图片显示尺寸' },
          h('button', { type: 'button', class: isSm ? 'active' : '', text: '小', 'aria-pressed': String(isSm), 'data-tip': '小图宽度', onclick: () => setSize('img-sm') }),
          h('button', { type: 'button', class: isMd ? 'active' : '', text: '中', 'aria-pressed': String(isMd), 'data-tip': '适中宽度', onclick: () => setSize('img-md') }),
          h('button', { type: 'button', class: isLg ? 'active' : '', text: '原', 'aria-pressed': String(isLg), 'data-tip': '原始宽度', onclick: () => setSize('img-lg') })
        )
      );
      if (isSketch) {
        bar.append(
          h('span', { class: 'ifb-sep' }),
          iconBtn('sketch', '继续编辑涂鸦', '继续编辑涂鸦', () => openSketchModal(img))
        );
      }
    }
    bar.append(
      h('span', { class: 'ifb-sep' }),
      iconBtn('copy', '复制图片', '复制图片 (Ctrl+C)', () => {
        if (typeof MediaViewer !== 'undefined') MediaViewer.copyImageToClipboard(img);
      }),
      iconBtn('download', '另存为', '另存为本地图片', () => {
        if (typeof MediaViewer !== 'undefined') MediaViewer.saveMediaAs({ fileName: fn, name: fn || 'image.png', url: img.getAttribute('src') || img.src });
      })
    );
    if (!readOnly) {
      bar.append(h('span', { class: 'ifb-sep' }), h('button', {
        type: 'button', class: 'ifb-icon danger', html: icon('trash'), 'aria-label': '删除图片', 'data-tip': '删除图片 (Delete)',
        onclick: async () => {
          const owner = currentNote;
          const ok = await UI.confirm('删除图片？', '这张图片将从这篇备忘录中删除。', '删除', true);
          if (!ok || readOnly || owner !== currentNote || !img.isConnected) return;
          img.remove(); clearSelectedImg(); emitChange();
        },
      }));
    }
    updateImgFloatBarPos();
  }

  function selectImg(img) {
    clearSelectedImg();
    selectedImg = img;
    img.classList.add('sel');
    renderImgFloatBar(img);
  }

  function clearSelectedImg() {
    if (selectedImg) selectedImg.classList.remove('sel');
    selectedImg = null;
    if (imgFloatBar) imgFloatBar.hidden = true;
  }

  /* ---------------- 清单批量操作与段落样式 ---------------- */
  async function checklistBatch(action) {
    if (readOnly) return;
    let lists = $$('ul.checklist', el);
    if (!lists.length) { UI.toast('当前备忘录中没有清单'); return; }
    if (action === 'deleteChecked') {
      const checkedCount = lists.reduce((n, ul) => n + Array.from(ul.children).filter(li => li.tagName === 'LI' && li.getAttribute('data-checked') === 'true').length, 0);
      if (!checkedCount) { UI.toast('没有已勾选的项目'); return; }
      const owner = currentNote;
      const ok = await UI.confirm('删除已勾选项目？', '将删除当前备忘录中已勾选的 ' + checkedCount + ' 个待办项。', '删除', true);
      if (!ok || readOnly || owner !== currentNote) return;
      lists = $$('ul.checklist', el);
    }
    lists.forEach(ul => {
      const items = Array.from(ul.children).filter(c => c.tagName === 'LI');
      if (action === 'checkAll') items.forEach(li => li.setAttribute('data-checked', 'true'));
      else if (action === 'uncheckAll') items.forEach(li => li.setAttribute('data-checked', 'false'));
      else if (action === 'deleteChecked') {
        items.filter(li => li.getAttribute('data-checked') === 'true').forEach(li => {
          const subUnchecked = $$('ul.checklist > li[data-checked="false"], ul.checklist > li:not([data-checked])', li);
          if (subUnchecked.length) {
            subUnchecked.forEach(sub => ul.insertBefore(sub, li));
          }
          li.remove();
        });
        if (!ul.children.length) ul.replaceWith(h('div', null, h('br')));
      } else if (action === 'sort') RichCore.sortChecklistUl(ul);
    });
    emitChange();
  }

  function getCurrentFormatState() {
    const sel = window.getSelection();
    const state = {
      block: 'div',
      list: null,
      bold: false, italic: false, underline: false, strike: false,
      highlight: null,
    };
    if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) return state;
    try {
      state.bold = document.queryCommandState('bold');
      state.italic = document.queryCommandState('italic');
      state.underline = document.queryCommandState('underline');
      state.strike = document.queryCommandState('strikeThrough');
    } catch (e) { }
    const mk = closestInEditor(sel.anchorNode, 'mark');
    if (mk) {
      const m = (mk.className || '').match(/hl-(\w+)/);
      state.highlight = m ? m[1] : 'orange';
    }
    const li = closestInEditor(sel.anchorNode, 'li');
    if (li && li.parentElement) {
      const p = li.parentElement;
      state.list = p.tagName === 'OL' ? 'ol' : p.classList.contains('checklist') ? 'checklist' : p.classList.contains('dash') ? 'dash' : 'bullet';
    }
    const blk = topBlockOf(sel.anchorNode);
    if (blk) {
      const t = blk.tagName.toLowerCase();
      if (t === 'h1' || t === 'h2' || t === 'h3' || t === 'blockquote') state.block = t;
      else if (blk.classList.contains('mono')) state.block = 'mono';
    }
    return state;
  }

  function setBlockStyle(style) {
    if (readOnly) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const li = closestInEditor(sel.anchorNode, 'li');
    if (li) {
      const ul = li.parentElement;
      const d = h('div');
      while (li.firstChild) d.appendChild(li.firstChild);
      RichCore.splitOutList(ul, li, d);
      RichCore.convertBlockTag(el, d, style, richHooks);
      return;
    }
    const blk = topBlockOf(sel.anchorNode);
    if (blk && blk.tagName !== 'TABLE') RichCore.convertBlockTag(el, blk, style, richHooks);
  }

  function toggleList(kind) {
    if (readOnly) return;
    el.focus();
    RichCore.toggleList(el, kind, richHooks);
  }

  function toggleInline(cmd) {
    if (readOnly) return;
    el.focus();
    document.execCommand(cmd, false, null);
    emitChange();
  }

  function toggleHighlight(color) {
    if (readOnly) return;
    el.focus();
    if (color && color !== 'none') lastHighlightColor = color;
    RichCore.toggleHighlight(el, color, richHooks);
  }

  function indent(outdent) {
    if (readOnly) return;
    el.focus();
    RichCore.indentList(el, outdent);
    emitChange();
  }

  function insertDivider() {
    if (readOnly) return;
    el.focus();
    const sel = window.getSelection();
    const blk = (sel.rangeCount && topBlockOf(sel.anchorNode)) || el.lastElementChild;
    if (blk) {
      if (headingLevel(blk) > 0 && blk.getAttribute('data-collapsed') === 'true') blk.removeAttribute('data-collapsed');
      expandCollapsedAncestorOf(blk);
    }
    const hr = h('hr');
    const next = h('div', null, h('br'));
    if (blk) blk.after(hr, next);
    else el.append(hr, next);
    refreshStructure();
    RichCore.setCaret(next, 0);
    emitChange();
  }

  /* ---------------- 格式面板（Aa 弹出框） ---------------- */
  function openFormatPopover(btn) {
    if (readOnly || !currentNote) return;
    const keyboardOpen = document.activeElement === btn && btn.matches(':focus-visible');
    const box = h('div', { class: 'fmt-pop' });

    const styleDefs = [
      { id: 'h1', label: '标题', cls: 's-h1', tip: 'Ctrl+Shift+T' },
      { id: 'h2', label: '小标题', cls: 's-h2', tip: 'Ctrl+Shift+H' },
      { id: 'h3', label: '副标题', cls: 's-h3', tip: 'Ctrl+Shift+J' },
      { id: 'div', label: '正文', cls: '', tip: 'Ctrl+Shift+B' },
      { id: 'mono', label: '等宽', cls: 's-mono', tip: 'Ctrl+Shift+M' },
    ];
    const styleBtns = {};
    const stylesRow = h('div', { class: 'fmt-styles' },
      styleDefs.map(s => {
        const b = h('button', {
          type: 'button',
          class: s.cls,
          text: s.label,
          'data-tip': s.tip,
          onclick: () => { setBlockStyle(s.id); refreshAll(); },
        });
        styleBtns[s.id] = b;
        return b;
      })
    );

    const inlineDefs = [
      { key: 'bold', cmd: 'bold', html: '<b>B</b>', label: '粗体', tip: '粗体 (Ctrl+B)' },
      { key: 'italic', cmd: 'italic', html: '<i>I</i>', label: '斜体', tip: '斜体 (Ctrl+I)' },
      { key: 'underline', cmd: 'underline', html: '<u>U</u>', label: '下划线', tip: '下划线 (Ctrl+U)' },
      { key: 'strike', cmd: 'strikeThrough', html: '<s style="font-weight:600">S</s>', label: '删除线', tip: '删除线 (Ctrl+Shift+S)' },
    ];
    const inlineBtns = {};
    const inlineRow = h('div', { class: 'fmt-row' },
      inlineDefs.map(d => {
        const b = h('button', {
          type: 'button',
          class: 'fmt-btn',
          html: d.html,
          'aria-label': d.label,
          'data-tip': d.tip,
          onclick: () => { toggleInline(d.cmd); refreshAll(); },
        });
        inlineBtns[d.key] = b;
        return b;
      })
    );

    const hlBtns = {};
    const applyHl = (colorId) => {
      el.focus();
      if (colorId && colorId !== 'none') lastHighlightColor = colorId;
      const ok = RichCore.toggleHighlight(el, colorId, richHooks);
      if (!ok) UI.toast('请先选中要高亮的文字');
      refreshAll();
    };
    const hlNoneBtn = h('button', { type: 'button', class: 'hl-dot d-none', text: '无', 'aria-label': '清除高亮', 'data-tip': '清除高亮', onclick: () => applyHl('none') });
    const hlRow = h('div', { class: 'hl-dots' },
      h('span', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: '高亮' }),
      hlNoneBtn,
      HL_COLORS.map(c => {
        const b = h('button', {
          type: 'button',
          class: 'hl-dot d-' + c.id,
          'aria-label': c.name + '高亮',
          'data-tip': c.name + '高亮',
          onclick: () => applyHl(c.id),
        });
        hlBtns[c.id] = b;
        return b;
      })
    );

    const listBtns = {};
    const mkListBtn = (key, icName, label, tip, onclick) => {
      const b = h('button', { type: 'button', class: 'fmt-btn', html: icon(icName), 'aria-label': label, 'data-tip': tip, onclick });
      listBtns[key] = b;
      return b;
    };
    const listRow = h('div', { class: 'fmt-row' },
      mkListBtn('bullet', 'bulletList', '项目符号列表', '项目符号列表 (Ctrl+Shift+7)', () => { toggleList('bullet'); refreshAll(); }),
      mkListBtn('dash', 'dashList', '短划线列表', '短划线列表 (Ctrl+Shift+8)', () => { toggleList('dash'); refreshAll(); }),
      mkListBtn('ol', 'olList', '编号列表', '编号列表 (Ctrl+Shift+9)', () => { toggleList('ol'); refreshAll(); }),
      mkListBtn('blockquote', 'quote', '块引用', "块引用 (Ctrl+')", () => {
        const cur = getCurrentFormatState();
        setBlockStyle(cur.block === 'blockquote' ? 'div' : 'blockquote');
        refreshAll();
      })
    );

    const extraRow = h('div', { class: 'fmt-row' },
      h('button', { type: 'button', class: 'fmt-btn', html: icon('indentL'), 'aria-label': '减少缩进', 'data-tip': '减少缩进 (Ctrl+[)', onclick: () => { indent(true); refreshAll(); } }),
      h('button', { type: 'button', class: 'fmt-btn', html: icon('indentR'), 'aria-label': '增加缩进', 'data-tip': '增加缩进 (Ctrl+])', onclick: () => { indent(false); refreshAll(); } }),
      h('button', { type: 'button', class: 'fmt-btn', html: icon('divider'), 'aria-label': '插入分隔线', 'data-tip': '插入分隔线', onclick: () => { UI.closeMenus(); insertDivider(); } }),
      h('button', { type: 'button', class: 'fmt-btn', html: icon('link'), 'aria-label': '添加链接', 'data-tip': '添加链接 (Ctrl+K)', onclick: () => { UI.closeMenus(); openAddLinkDialog(); } })
    );

    const refreshAll = () => {
      const cur = getCurrentFormatState();
      styleDefs.forEach(s => {
        const active = cur.block === s.id && !cur.list;
        styleBtns[s.id].classList.toggle('active', active);
        styleBtns[s.id].setAttribute('aria-pressed', String(active));
      });
      inlineDefs.forEach(d => {
        const active = !!cur[d.key];
        inlineBtns[d.key].classList.toggle('active', active);
        inlineBtns[d.key].setAttribute('aria-pressed', String(active));
      });
      hlNoneBtn.classList.toggle('active', !cur.highlight);
      hlNoneBtn.setAttribute('aria-pressed', String(!cur.highlight));
      HL_COLORS.forEach(c => {
        const active = cur.highlight === c.id;
        hlBtns[c.id].classList.toggle('active', active);
        hlBtns[c.id].setAttribute('aria-pressed', String(active));
      });
      ['bullet', 'dash', 'ol'].forEach(k => {
        const active = cur.list === k;
        listBtns[k].classList.toggle('active', active);
        listBtns[k].setAttribute('aria-pressed', String(active));
      });
      const isBq = cur.block === 'blockquote';
      listBtns.blockquote.classList.toggle('active', isBq);
      listBtns.blockquote.setAttribute('aria-pressed', String(isBq));
    };

    refreshAll();
    box.append(stylesRow, inlineRow, hlRow, listRow, extraRow);
    const onSelSync = () => refreshAll();
    document.addEventListener('selectionchange', onSelSync);
    const pop = UI.popover(box, btn, {
      onClose: () => document.removeEventListener('selectionchange', onSelSync),
    });
    if (!pop) {
      document.removeEventListener('selectionchange', onSelSync);
      return;
    }
    if (keyboardOpen) stylesRow.querySelector('button').focus();
  }

  /* ---------------- 添加/编辑链接对话框 ---------------- */
  async function openAddLinkDialog() {
    if (readOnly || !currentNote) return;
    const sel = window.getSelection();
    const inEditor = sel && sel.rangeCount && el.contains(sel.anchorNode);
    const savedRange = inEditor ? sel.getRangeAt(0).cloneRange() : null;
    const existingLink = inEditor ? closestInEditor(sel.anchorNode, 'a') : null;
    const selText = existingLink ? existingLink.textContent.trim() : (savedRange ? savedRange.toString().trim() : '');
    const isSelUrl = /^https?:\/\/\S+$/i.test(selText);

    let initType = 'url';
    let initUrl = isSelUrl ? selText : '';
    let initNoteId = '';
    let initSec = '';
    if (existingLink) {
      const eh = existingLink.getAttribute('href') || '';
      if (existingLink.classList.contains('note-link') || eh.startsWith('#note:')) {
        initType = 'note';
        initNoteId = existingLink.getAttribute('data-note-id') || eh.slice(6);
      } else if (existingLink.classList.contains('sec-link') || eh.startsWith('#sec:')) {
        initType = 'sec';
        initSec = existingLink.getAttribute('data-sec') || decodeURIComponent(eh.slice(5));
      } else {
        initType = 'url';
        initUrl = eh;
      }
    }

    const typeSel = h('select', { class: 'modal-input', 'aria-label': '链接类型' },
      h('option', { value: 'url', text: '网页链接 (URL)' }),
      h('option', { value: 'note', text: '其他备忘录' }),
      h('option', { value: 'sec', text: '本篇章节标题 (目录跳转)' })
    );
    typeSel.value = initType;

    const urlInput = h('input', { class: 'modal-input', type: 'text', value: initUrl, placeholder: 'https://example.com', 'aria-label': '网址' });

    const sortedNotes = Store.data.notes
      .filter(n => !n.deletedAt && n.id !== currentNote.id)
      .sort((a, b) => (b.modified || 0) - (a.modified || 0));
    const noteFilter = h('input', { class: 'modal-input', type: 'text', placeholder: '筛选目标备忘录…', hidden: true, 'aria-label': '筛选备忘录' });
    const noteSel = h('select', { class: 'modal-input', hidden: true, 'aria-label': '选择备忘录' });
    const renderNoteOptions = (q) => {
      const kw = (q || '').trim().toLowerCase();
      const filtered = kw ? sortedNotes.filter(n => (n.title || '').toLowerCase().includes(kw)) : sortedNotes;
      const curVal = noteSel.value || initNoteId;
      noteSel.replaceChildren();
      if (!filtered.length) {
        noteSel.appendChild(h('option', { value: '', text: sortedNotes.length ? '（无匹配备忘录）' : '（暂无其他备忘录）' }));
      } else {
        filtered.forEach(n => noteSel.appendChild(h('option', { value: n.id, text: n.title || '新备忘录' })));
        if (curVal && filtered.some(n => n.id === curVal)) noteSel.value = curVal;
      }
    };
    renderNoteOptions('');
    noteFilter.addEventListener('input', () => renderNoteOptions(noteFilter.value));

    const heads = getHeadingsInCurrentNote();
    const secSel = h('select', { class: 'modal-input', hidden: true, 'aria-label': '选择章节' },
      heads.length ? heads.map(hd => h('option', { value: hd.text, 'data-sec-id': hd.secId || '', text: hd.text })) : [h('option', { value: '', text: '（本篇暂无标题章节）' })]
    );
    if (initSec && heads.some(hd => hd.text === initSec)) secSel.value = initSec;

    const titleInput = h('input', { class: 'modal-input', type: 'text', value: isSelUrl ? '' : selText, placeholder: '显示名称（可选）', 'aria-label': '显示名称' });
    const cardChkInput = h('input', { type: 'checkbox' });
    const cardChk = h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', cursor: 'pointer' } },
      cardChkInput,
      '显示为网页预览卡片（自动抓取标题与摘要）'
    );

    const syncCardChk = () => {
      const isMail = /^mailto:/i.test(urlInput.value.trim());
      cardChkInput.disabled = isMail;
      if (isMail) cardChkInput.checked = false;
      cardChk.style.opacity = isMail ? '0.5' : '';
    };
    urlInput.addEventListener('input', syncCardChk);

    const syncTypeUI = (moveFocus) => {
      const v = typeSel.value;
      urlInput.hidden = v !== 'url';
      cardChk.hidden = v !== 'url' || !!existingLink;
      noteFilter.hidden = v !== 'note';
      noteSel.hidden = v !== 'note';
      secSel.hidden = v !== 'sec';
      syncCardChk();
      if (moveFocus) {
        if (v === 'url') urlInput.focus();
        else if (v === 'note') noteFilter.focus();
        else secSel.focus();
      }
    };
    typeSel.onchange = () => syncTypeUI(true);
    syncTypeUI(false);

    const body = h('div', { class: 'form-grid' }, typeSel, urlInput, noteFilter, noteSel, secSel, titleInput, cardChk);
    const res = await UI.modal({
      title: existingLink ? '编辑链接' : '添加链接',
      body,
      initialFocus: initType === 'url' ? urlInput : (initType === 'note' ? noteFilter : secSel),
      buttons: [
        { label: '取消', value: null },
        { label: existingLink ? '保存' : '添加', primary: true, value: () => {
          const opt = secSel.selectedOptions && secSel.selectedOptions[0];
          return {
            type: typeSel.value,
            url: urlInput.value.trim(),
            noteId: noteSel.value,
            sec: secSel.value,
            secId: opt ? (opt.getAttribute('data-sec-id') || '') : '',
            label: titleInput.value.trim(),
            asCard: !existingLink && cardChkInput.checked && !cardChkInput.disabled,
          };
        } },
      ],
      validate: v => {
        if (v.type === 'url') {
          if (!v.url) return '请输入网址';
          if (/\s/.test(v.url)) return '网址不能包含空格';
          const normalized = /^(https?:|mailto:)/i.test(v.url) ? v.url : ('https://' + v.url);
          try {
            const u = new URL(normalized);
            if (u.protocol !== 'mailto:' && !u.hostname.includes('.') && u.hostname !== 'localhost'
                && !/^https?:\/\//i.test(v.url)) return '请输入有效的网址（如 https://example.com）';
          } catch (e) { return '请输入有效的网址'; }
        }
        if (v.type === 'note' && !v.noteId) return '请选择目标备忘录';
        if (v.type === 'sec' && !v.sec) return '本篇还没有标题或小标题章节';
        return null;
      },
    });
    if (!res) return;

    el.focus();
    if (savedRange && el.contains(savedRange.commonAncestorContainer)) {
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(savedRange);
    }
    let a;
    if (res.type === 'url') {
      const href = /^(https?:|mailto:)/i.test(res.url) ? res.url : ('https://' + res.url);
      if (res.asCard && /^https?:\/\//i.test(href)) {
        const s2 = window.getSelection();
        if (s2.rangeCount && el.contains(s2.anchorNode) && !s2.isCollapsed) s2.getRangeAt(0).deleteContents();
        await insertLinkCardAtSelection(href, res.label);
        return;
      }
      a = h('a', { href, text: res.label || res.url });
    } else if (res.type === 'note') {
      const target = Store.getNote(res.noteId);
      const tName = res.label || (target ? target.title : '备忘录');
      a = h('a', { class: 'note-link', href: '#note:' + res.noteId, 'data-note-id': res.noteId, text: tName });
    } else {
      const attrs = { class: 'sec-link', href: '#sec:' + encodeURIComponent(res.sec), 'data-sec': res.sec, text: res.label || ('§ ' + res.sec) };
      if (res.secId) attrs['data-sec-id'] = res.secId;
      a = h('a', attrs);
    }
    if (existingLink && el.contains(existingLink)) {
      existingLink.replaceWith(a);
      RichCore.setCaretAfter(a);
    } else {
      const s2 = window.getSelection();
      if (s2.rangeCount && el.contains(s2.anchorNode)) {
        const r = s2.getRangeAt(0);
        r.deleteContents();
        r.insertNode(a);
        RichCore.setCaretAfter(a);
      } else {
        el.appendChild(a);
      }
    }
    emitChange();
  }

  /* ---------------- 表格与悬浮工具条 ---------------- */
  function buildTableBar() {
    const mkBtn = (icName, tip, op, cls) => h('button', {
      type: 'button', class: cls || '', html: icon(icName), 'aria-label': tip, 'data-tip': tip,
      onclick: () => tableOp(op),
    });
    tableBar.append(
      mkBtn('rowAbove', '上方插入行', 'rowBefore'),
      mkBtn('rowBelow', '下方插入行', 'rowAfter'),
      mkBtn('rowDel', '删除当前行', 'delRow'),
      h('span', { class: 'tb-sep' }),
      mkBtn('colLeft', '左侧插入列', 'colBefore'),
      mkBtn('colRight', '右侧插入列', 'colAfter'),
      mkBtn('colDel', '删除当前列', 'delCol'),
      h('span', { class: 'tb-sep' }),
      mkBtn('trash', '删除整个表格', 'delTable', 'danger')
    );
    tableBar.addEventListener('mousedown', e => e.preventDefault());
  }

  function insertTable(rows, cols) {
    if (readOnly || !currentNote) return;
    el.focus();
    const tbody = h('tbody');
    for (let r = 0; r < (rows || 2); r++) {
      const tr = h('tr');
      for (let c = 0; c < (cols || 2); c++) tr.appendChild(h('td', null, h('br')));
      tbody.appendChild(tr);
    }
    const tbl = h('table', null, tbody);
    const after = h('div', null, h('br'));
    const sel = window.getSelection();
    const blk = (sel.rangeCount && topBlockOf(sel.anchorNode)) || el.lastElementChild;
    if (blk) {
      if (headingLevel(blk) > 0 && blk.getAttribute('data-collapsed') === 'true') blk.removeAttribute('data-collapsed');
      expandCollapsedAncestorOf(blk);
    }
    if (blk) blk.after(tbl, after);
    else el.append(tbl, after);
    refreshStructure();
    const firstTd = $('td', tbl);
    if (firstTd) RichCore.setCaret(firstTd, 0);
    updateTableBarPos();
    emitChange();
  }

  function moveTableCell(td, dir) {
    const tbl = td.closest('table');
    const cells = $$('td,th', tbl);
    const idx = cells.indexOf(td);
    if (idx + dir >= 0 && idx + dir < cells.length) {
      RichCore.setCaretEnd(cells[idx + dir]);
    } else if (dir > 0) {
      activeTableCell = td;
      tableOp('rowAfter');
    }
  }

  function tableOp(op) {
    if (!activeTableCell || !el.contains(activeTableCell)) return;
    const td = activeTableCell;
    const tr = td.parentElement;
    const tbody = tr.parentElement;
    const tbl = td.closest('table');
    const colIdx = Array.from(tr.children).indexOf(td);
    const colCount = tr.children.length;

    if (op === 'rowBefore' || op === 'rowAfter') {
      const newTr = h('tr');
      for (let i = 0; i < colCount; i++) newTr.appendChild(h('td', null, h('br')));
      if (op === 'rowBefore') tr.before(newTr); else tr.after(newTr);
      RichCore.setCaret(newTr.children[Math.min(colIdx, newTr.children.length - 1)], 0);
    } else if (op === 'delRow') {
      if (tbody.children.length <= 1) { tbl.remove(); activeTableCell = null; tableBar.hidden = true; emitChange(); return; }
      const nextTr = tr.nextElementSibling || tr.previousElementSibling;
      tr.remove();
      if (nextTr) RichCore.setCaret(nextTr.children[Math.min(colIdx, nextTr.children.length - 1)], 0);
    } else if (op === 'colBefore' || op === 'colAfter') {
      Array.from(tbody.children).forEach(row => {
        const ref = row.children[colIdx];
        const ntd = h('td', null, h('br'));
        if (!ref) row.appendChild(ntd);
        else if (op === 'colBefore') ref.before(ntd);
        else ref.after(ntd);
      });
    } else if (op === 'delCol') {
      if (colCount <= 1) { tbl.remove(); activeTableCell = null; tableBar.hidden = true; emitChange(); return; }
      Array.from(tbody.children).forEach(row => { if (row.children[colIdx]) row.children[colIdx].remove(); });
      const curRow = tbody.children[0];
      if (curRow && curRow.children[0]) RichCore.setCaret(curRow.children[Math.max(0, colIdx - 1)], 0);
    } else if (op === 'delTable') {
      const next = tbl.nextElementSibling || h('div', null, h('br'));
      if (!next.parentNode) tbl.after(next);
      tbl.remove();
      activeTableCell = null;
      tableBar.hidden = true;
      RichCore.setCaret(next, 0);
    }
    updateTableBarPos();
    emitChange();
  }

  function onSelectionChange() {
    if (selRaf) return;
    selRaf = requestAnimationFrame(() => {
      selRaf = 0;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode) || readOnly) {
        activeTableCell = null;
        if (tableBar) tableBar.hidden = true;
        hideMathGhost();
        closeLinkSuggest();
        return;
      }
      if (pendingMath && !mathGhost.hidden) {
        const r = sel.getRangeAt(0);
        if (!r.collapsed || r.startContainer !== pendingMath.range.startContainer || r.startOffset !== pendingMath.range.startOffset) {
          hideMathGhost();
        }
      }
      if (linkTriggerInfo) {
        if (!sel.isCollapsed || sel.anchorNode !== linkTriggerInfo.node || sel.anchorOffset < linkTriggerInfo.startOffset || sel.anchorOffset > linkTriggerInfo.endOffset + 1) {
          closeLinkSuggest();
        }
      }
      if (!pendingEmitTimer) rememberSelection();
      const td = closestInEditor(sel.anchorNode, 'td,th');
      activeTableCell = td;
      updateTableBarPos();
    });
  }

  function updateTableBarPos() {
    if (!activeTableCell || !el.contains(activeTableCell) || readOnly) {
      tableBar.hidden = true;
      return;
    }
    const tbl = activeTableCell.closest('table');
    const r = tbl.getBoundingClientRect();
    const sr = scrollEl.getBoundingClientRect();
    if (r.bottom < sr.top || r.top > sr.bottom) { tableBar.hidden = true; return; }
    tableBar.hidden = false;
    const barW = tableBar.offsetWidth || 320;
    const top = r.top - 36 >= sr.top ? (r.top - 36) : Math.min(sr.bottom - 36, r.bottom + 4);
    tableBar.style.left = Math.max(8, Math.min(Math.max(sr.left + 8, r.left), window.innerWidth - barW - 8)) + 'px';
    tableBar.style.top = Math.round(top) + 'px';
  }

  /* ---------------- 图片、附件、链接卡片与涂鸦 ---------------- */
  async function insertImagesFromPicker() {
    if (readOnly || !currentNote) return;
    const owner = currentNote;
    const files = await Bridge.call('pickImages', { privateMedia: Store.isFolderProtected(owner.folderId) });
    if (owner !== currentNote || readOnly || !files || !files.length) return;
    el.focus();
    for (const f of files) insertImgElement(f.url, f.fileName, false);
    emitChange();
  }

  function imageBlock(src, fileName, isSketch) {
    const attrs = { src, 'data-file': fileName || '', class: isSketch ? 'img-lg' : 'img-md', loading: 'lazy', decoding: 'async' };
    if (isSketch) attrs['data-sketch'] = 'true';
    const img = h('img', attrs);
    if (typeof MediaViewer !== 'undefined') MediaViewer.attachImageFallback(img);
    return h('div', null, img);
  }

  function insertImgElement(src, fileName, isSketch) {
    const after = h('div', null, h('br'));
    const sel = window.getSelection();
    const blk = (sel.rangeCount && el.contains(sel.anchorNode) && topBlockOf(sel.anchorNode)) || el.lastElementChild;
    if (blk) {
      if (headingLevel(blk) > 0 && blk.getAttribute('data-collapsed') === 'true') blk.removeAttribute('data-collapsed');
      expandCollapsedAncestorOf(blk);
    }
    const block = imageBlock(src, fileName, isSketch);
    if (blk) blk.after(block, after);
    else el.append(block, after);
    refreshStructure();
    RichCore.setCaret(after, 0);
  }

  async function insertFilesFromPicker() {
    if (readOnly || !currentNote) return;
    const owner = currentNote;
    const files = await Bridge.call('pickFiles', { privateMedia: Store.isFolderProtected(owner.folderId) });
    if (owner !== currentNote || readOnly || !files || !files.length) return;
    el.focus();
    for (const f of files) {
      const ext = (f.ext || '').toLowerCase();
      if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) {
        insertImgElement(f.url, f.fileName, false);
      } else {
        insertAttachmentCard(f);
      }
    }
    emitChange();
  }

  function attachmentCard(f) {
    const ext = (f.ext || '').toLowerCase();
    return h('div', {
      class: 'att-card',
      contenteditable: 'false',
      'data-file': f.fileName || '',
      'data-url': f.url || '',
      'data-name': f.origName || f.fileName || '附件',
      'data-size': String(f.size || 0),
      'data-ext': ext,
      'data-expanded': 'false',
    });
  }

  function insertAttachmentCard(f) {
    const card = attachmentCard(f);
    const after = h('div', null, h('br'));
    const sel = window.getSelection();
    const blk = (sel.rangeCount && el.contains(sel.anchorNode) && topBlockOf(sel.anchorNode)) || el.lastElementChild;
    if (blk) {
      if (headingLevel(blk) > 0 && blk.getAttribute('data-collapsed') === 'true') blk.removeAttribute('data-collapsed');
      expandCollapsedAncestorOf(blk);
    }
    if (blk) blk.after(card, after);
    else el.append(card, after);
    refreshStructure();
    RichCore.setCaret(after, 0);
  }

  async function insertLinkCardAtSelection(url, customTitle, replaceNode) {
    const owner = currentNote;
    let host = url;
    try { host = new URL(url).hostname; } catch (e) { }
    const cardId = 'lc_' + uid();
    // Persist a usable fallback even if the app closes before the preview arrives.
    const initialTitle = customTitle || host;
    const card = h('div', {
      class: 'link-card',
      contenteditable: 'false',
      'data-lc-id': cardId,
      'data-url': url,
      'data-title': initialTitle,
      'data-desc': '',
      'data-host': host,
    });
    const after = h('div', null, h('br'));
    if (replaceNode && el.contains(replaceNode)) {
      const blk = topBlockOf(replaceNode);
      if (blk) expandCollapsedAncestorOf(blk);
      if (blk && blk.textContent.trim() === replaceNode.textContent.trim()) {
        blk.replaceWith(card, after);
      } else {
        replaceNode.remove();
        if (blk) blk.after(card, after); else el.append(card, after);
      }
    } else {
      const sel = window.getSelection();
      const blk = (sel.rangeCount && el.contains(sel.anchorNode) && topBlockOf(sel.anchorNode)) || el.lastElementChild;
      if (blk) {
        if (headingLevel(blk) > 0 && blk.getAttribute('data-collapsed') === 'true') blk.removeAttribute('data-collapsed');
        expandCollapsedAncestorOf(blk);
      }
      if (blk) blk.after(card, after); else el.append(card, after);
    }
    refreshStructure();
    if (!customTitle) $('.lc-title', card).textContent = '正在获取网页信息…';
    emitChange();

    let finalTitle = initialTitle;
    let finalDesc = '';
    let finalHost = host;
    try {
      const meta = host.includes('.') ? await Bridge.call('fetchUrlMeta', { url }) : null;
      if (meta) {
        finalTitle = customTitle || meta.title || host;
        finalDesc = meta.desc || '';
        finalHost = meta.host || host;
      }
    } catch (e) { }

    if (!owner || owner.deletedAt || Store.getNote(owner.id) !== owner) return;

    // Undo/redo rebuilds the DOM. Resolve the original request, never a card with
    // just the same URL, and amend its existing undo entries instead of adding one.
    function resolveCard(root) {
      const target = root.querySelector('.link-card[data-lc-id="' + cardId + '"]');
      if (!target || target.getAttribute('data-url') !== url || target.getAttribute('data-title') !== initialTitle) return false;
      target.setAttribute('data-title', finalTitle);
      target.setAttribute('data-desc', finalDesc);
      target.setAttribute('data-host', finalHost);
      target.removeAttribute('data-lc-id');
      target.replaceChildren();
      return true;
    }
    function resolveHtml(html) {
      if (!html || !html.includes(cardId)) return html;
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      return resolveCard(tpl.content) ? RichCore.getCleanHtml(tpl.content) : html;
    }
    const savedHistory = histories.get(owner);
    if (savedHistory) {
      for (const entry of savedHistory.entries) entry.html = resolveHtml(entry.html);
    }
    if (owner === currentNote) {
      if (readOnly || !resolveCard(el)) return;
      hydrateRichCards();
      if (!pendingEmitTimer && window.App) App.onEditorChange(owner, getCleanHtml());
    } else {
      try {
        const stored = owner.locked ? await Store.getNoteHtml(owner) : owner.html;
        if (owner === currentNote || owner.deletedAt || Store.getNote(owner.id) !== owner) return;
        const updated = resolveHtml(stored);
        if (updated !== stored) await Store.updateNoteHtml(owner, updated, false);
      } catch (e) { UI.toast('无法更新网页卡片：' + e.message, { type: 'error' }); }
    }
  }

  function openSketchModal(targetImg) {
    return EditorSketch.open(targetImg, {
      getCurrentNote: () => currentNote,
      isReadOnly: () => readOnly,
      onSaved: (img, saved) => {
        if (img && el.contains(img)) {
          img.src = saved.url;
          img.setAttribute('data-file', saved.fileName);
          img.setAttribute('data-sketch', 'true');
        } else {
          el.focus();
          insertImgElement(saved.url, saved.fileName, true);
        }
        emitChange();
      },
    });
  }

  async function saveFileBlobToMedia(file, owner) {
    const dataUrl = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = fr.onabort = () => reject(new Error('无法读取图片。'));
      fr.readAsDataURL(file);
    });
    const m = String(dataUrl).match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
    if (!m) return null;
    let ext = m[1].toLowerCase().replace('jpeg', 'jpg');
    if (!['png', 'jpg', 'gif', 'webp', 'bmp'].includes(ext)) ext = 'png';
    if (owner !== currentNote || readOnly) return null;
    return Bridge.call('saveMedia', { ext, base64: m[2], privateMedia: Store.isFolderProtected(owner.folderId) });
  }

  async function onPaste(e) {
    if (readOnly || !currentNote) return;
    const owner = currentNote;
    const cd = e.clipboardData;
    if (!cd) return;
    const imgFiles = Array.from(cd.files || []).filter(f => f.type.startsWith('image/'));
    if (imgFiles.length) {
      e.preventDefault();
      for (const f of imgFiles) {
        const saved = await saveFileBlobToMedia(f, owner);
        if (owner !== currentNote || readOnly) return;
        if (saved) insertImgElement(saved.url, saved.fileName);
      }
      emitChange();
      return;
    }
    const plainOnly = pastePlainNext;
    pastePlainNext = false;
    const html = !plainOnly ? cd.getData('text/html') : '';
    if (html) {
      e.preventDefault();
      const sel = window.getSelection();
      const blk = sel && sel.rangeCount && topBlockOf(sel.anchorNode);
      if (blk) {
        if (headingLevel(blk) > 0 && blk.getAttribute('data-collapsed') === 'true') blk.removeAttribute('data-collapsed');
        expandCollapsedAncestorOf(blk);
      }
      const clean = sanitizeHtml(html);
      document.execCommand('insertHTML', false, clean);
      refreshStructure();
      emitChange();
      return;
    }
    const text = cd.getData('text/plain');
    if (text) {
      e.preventDefault();
      document.execCommand('insertText', false, text);
    }
  }

  async function saveAnyFileBlobToMedia(file, owner) {
    const dataUrl = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = fr.onabort = () => reject(new Error('无法读取附件。'));
      fr.readAsDataURL(file);
    });
    const idx = String(dataUrl).indexOf(';base64,');
    if (idx < 0) return null;
    if (owner !== currentNote || readOnly) return null;
    return Bridge.call('saveFile', { origName: file.name || 'attachment.bin', base64: String(dataUrl).slice(idx + 8), privateMedia: Store.isFolderProtected(owner.folderId) });
  }

  function handleFileDrag(e) {
    const transfer = e.dataTransfer;
    if (!transfer) return;
    const inside = scrollEl.contains(e.target);
    if (inside && transfer.types.includes('application/x-memo-item')) {
      e.preventDefault();
      transfer.dropEffect = 'none';
      return;
    }
    if (!transfer.types.includes('Files')) return;
    e.preventDefault();
    const editable = inside && currentNote && !readOnly && scrollEl.getClientRects().length > 0;
    transfer.dropEffect = editable ? 'copy' : 'none';
    scrollEl.classList.toggle('file-drop-target', !!editable && e.type !== 'drop');
    if (editable && e.type === 'drop') trackTransfer(e);
  }

  async function onDrop(e) {
    const owner = currentNote;
    const files = Array.from(e.dataTransfer.files);
    if (!files.length) return;
    const before = Array.from(el.children).find(block => {
      const rect = block.getBoundingClientRect();
      return rect.height > 0 && e.clientY < rect.top + rect.height / 2;
    });
    const blocks = [];
    for (const f of files) {
      const hasImageType = /^image\/(?:png|jpe?g|gif|webp|bmp)$/i.test(f.type);
      const isImage = hasImageType || /\.(?:png|jpe?g|gif|webp|bmp)$/i.test(f.name);
      const saved = hasImageType ? await saveFileBlobToMedia(f, owner) : await saveAnyFileBlobToMedia(f, owner);
      if (owner !== currentNote || readOnly || !scrollEl.getClientRects().length) return;
      if (!saved) throw new Error('无法读取“' + f.name + '”');
      blocks.push(isImage ? imageBlock(saved.url, saved.fileName, false) : attachmentCard(saved));
    }
    if (before && before.parentNode !== el) return;
    if (before) expandCollapsedAncestorOf(before);
    else if (el.lastElementChild) {
      if (headingLevel(el.lastElementChild) > 0 && el.lastElementChild.getAttribute('data-collapsed') === 'true') {
        el.lastElementChild.removeAttribute('data-collapsed');
      }
      expandCollapsedAncestorOf(el.lastElementChild);
    }
    el.focus({ preventScroll: true });
    RichCore.setCaret(el, before ? Array.prototype.indexOf.call(el.childNodes, before) : el.childNodes.length);
    rememberSelection();
    const after = h('div', null, h('br'));
    const batch = document.createDocumentFragment();
    batch.append(...blocks, after);
    el.insertBefore(batch, before || null);
    refreshStructure();
    RichCore.setCaret(after, 0);
    emitChange();
  }

  function trackTransfer(e) {
    const transfer = e.type === 'paste' ? onPaste(e) : onDrop(e);
    pendingTransfers.add(transfer);
    transfer.catch(error => UI.toast('未能插入附件：' + error.message))
      .finally(() => pendingTransfers.delete(transfer));
  }

  /* ---------------- 编辑器右键菜单 ---------------- */
  function onContextMenu(e) {
    if (!currentNote) return;
    e.preventDefault();
    const items = [];
    if (e.target.tagName === 'IMG' && el.contains(e.target)) {
      const img = e.target;
      selectImg(img);
      const fn = img.getAttribute('data-file') || '';
      const isSketch = img.hasAttribute('data-sketch') || fn.startsWith('sketch_');
      items.push(
        { label: '大图预览', icon: 'image', action: () => openImageLightbox(img) },
        { label: '复制图片', icon: 'copy', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.copyImageToClipboard(img); } },
        { label: '另存为…', icon: 'download', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.saveMediaAs({ fileName: fn, name: fn || 'image.png', url: img.getAttribute('src') || img.src }); } },
        (Bridge.isWV2 && fn) ? { label: '用系统默认查看器打开', icon: 'share', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.openMediaFile(fn, fn); } } : null,
        { sep: true }
      );
      if (isSketch && !readOnly) {
        items.push({ label: '继续编辑涂鸦…', icon: 'sketch', action: () => openSketchModal(img) }, { sep: true });
      }
      items.push(
        { header: '图片显示尺寸' },
        { label: '小图', checked: img.classList.contains('img-sm'), action: () => setImgSize(img, 'img-sm') },
        { label: '适中', checked: img.classList.contains('img-md'), action: () => setImgSize(img, 'img-md') },
        { label: '原始宽度', checked: img.classList.contains('img-lg') || (!img.classList.contains('img-sm') && !img.classList.contains('img-md')), action: () => setImgSize(img, 'img-lg') },
        { sep: true },
        { label: '删除图片', icon: 'trash', danger: true, disabled: readOnly, action: async () => {
          const owner = currentNote;
          const ok = await UI.confirm('删除图片？', '这张图片将从这篇备忘录中删除。', '删除', true);
          if (!ok || readOnly || owner !== currentNote || !img.isConnected) return;
          img.remove(); clearSelectedImg(); emitChange();
        } }
      );
      UI.menu(items, e.clientX, e.clientY);
      return;
    }
    const sel = window.getSelection();
    const hasSel = !!(sel && !sel.isCollapsed && el.contains(sel.anchorNode));
    const ctxTag = hashtagAtPoint(e.clientX, e.clientY);
    if (ctxTag && window.App && App.filterByTag) {
      items.push(
        { label: '筛选标签 #' + ctxTag, icon: 'hash', action: () => App.filterByTag(ctxTag) },
        { sep: true }
      );
    }
    items.push(
      !readOnly ? { label: '剪切', icon: 'scissors', shortcut: 'Ctrl+X', disabled: !hasSel, action: () => { el.focus(); document.execCommand('cut'); } } : null,
      { label: '复制', icon: 'copy', shortcut: 'Ctrl+C', disabled: !hasSel, action: () => { el.focus(); document.execCommand('copy'); } },
      !readOnly ? { label: '粘贴', icon: 'clipboard', shortcut: 'Ctrl+V', action: async () => {
        el.focus();
        try {
          const text = await navigator.clipboard.readText();
          if (text) document.execCommand('insertText', false, text);
        } catch (err) { document.execCommand('paste'); }
      } } : null,
      !readOnly ? { label: '粘贴为纯文本', icon: 'plainText', shortcut: 'Ctrl+Shift+V', action: async () => {
        el.focus();
        try {
          const text = await navigator.clipboard.readText();
          if (text) document.execCommand('insertText', false, text);
        } catch (err) { UI.toast('请使用 Ctrl+Shift+V 粘贴纯文本'); }
      } } : null,
      { label: '全选', shortcut: 'Ctrl+A', action: () => { el.focus(); document.execCommand('selectAll'); } },
      { sep: true }
    );
    const ctxLink = !readOnly && closestInEditor(e.target, 'a[href]');
    if (ctxLink && /^https?:\/\//i.test(ctxLink.getAttribute('href') || '')) {
      items.push(
        { label: '转为网页预览卡片', icon: 'globe', action: () => insertLinkCardAtSelection(ctxLink.getAttribute('href'), ctxLink.textContent.trim(), ctxLink) },
        { sep: true }
      );
    }
    if (!readOnly) {
      items.push(
        { label: '段落与文字格式…', icon: 'format', action: () => $('#btn-format').click() },
        { label: '添加链接…', icon: 'link', shortcut: 'Ctrl+K', action: () => openAddLinkDialog() },
        { label: '插入清单', icon: 'checklist', shortcut: 'Ctrl+Shift+L', action: () => toggleList('checklist') },
        { label: '插入表格', icon: 'table', action: () => insertTable(2, 2) },
        { label: '插入 PDF / 文件附件…', icon: 'paperclip', action: () => insertFilesFromPicker() },
        { label: '新建手绘涂鸦…', icon: 'sketch', action: () => openSketchModal(null) },
        { label: '插入分隔线', icon: 'divider', action: () => insertDivider() },
      );
      if ($('ul.checklist', el)) {
        items.push(
          { sep: true },
          {
            label: '清单操作', icon: 'checkCircle', submenu: [
              { label: '全部勾选', action: () => checklistBatch('checkAll') },
              { label: '全部取消勾选', action: () => checklistBatch('uncheckAll') },
              { label: '将已勾选项移到底部', action: () => checklistBatch('sort') },
              { sep: true },
              { label: '删除已勾选项目', danger: true, action: () => checklistBatch('deleteChecked') },
            ]
          }
        );
      }
      if ($('h1, h2, h3', el)) {
        items.push(
          { sep: true },
          { label: '折叠所有章节', icon: 'collapse', action: () => collapseAllSections(true) },
          { label: '展开所有章节', icon: 'expand', action: () => collapseAllSections(false) }
        );
      }
      items.push({ sep: true });
    }
    items.push({ label: '在备忘录中查找…', icon: 'search', shortcut: 'Ctrl+F', action: () => openFindBar(false) });
    UI.menu(items, e.clientX, e.clientY);
  }

  function openFindBar(withReplace, initialQuery) { if (finder) finder.open(withReplace, initialQuery); }
  function closeFindBar() { if (finder) finder.close(); }
  function runFind(query) { if (finder) finder.run(query); }

  return {
    init,
    load,
    syncExternalHtml,
    flushPendingChange,
    get currentNoteId() { return currentNote && currentNote.id; },
    undo, redo, canUndo, canRedo, clearHistory,
    getCleanHtml,
    finishTransfers: () => { flushPendingChange(); return Promise.all(pendingTransfers); },
    updatePaper,
    focusEnd,
    openFormatPopover,
    setBlockStyle,
    toggleList,
    toggleInline,
    toggleHighlight,
    insertTable,
    insertImagesFromPicker,
    insertFilesFromPicker,
    openSketchModal,
    insertDivider,
    checklistBatch,
    collapseAllSections,
    openAddLinkDialog,
    openFindBar,
    closeFindBar,
    runFind,
  };
})();
