/* 附件总览视图模块（支持分批增量渲染、搜索防抖与加密附件原名保留） */
'use strict';

const AttachmentsView = (function () {
  const BATCH_SIZE = 60;

  function create(ctx) {
    let attTab = 'media';
    let attQuery = '';
    let observer = null;

    function disconnectObserver() {
      if (observer) { observer.disconnect(); observer = null; }
    }

    function bindEvents() {
      $$('#att-tabs button').forEach(b => {
        b.onclick = () => {
          attTab = b.getAttribute('data-tab');
          $$('#att-tabs button').forEach(x => {
            x.classList.toggle('active', x === b);
            x.setAttribute('aria-pressed', String(x === b));
          });
          render();
        };
      });
      const searchInp = $('#att-search');
      const clearBtn = $('#att-search-clear');
      if (clearBtn) {
        clearBtn.innerHTML = icon('x');
        clearBtn.onclick = () => {
          attQuery = '';
          searchInp.value = '';
          clearBtn.hidden = true;
          render();
          searchInp.focus();
        };
      }
      const onSearchDebounced = debounce(() => render(), 120);
      searchInp.addEventListener('input', (e) => {
        attQuery = e.target.value;
        if (clearBtn) clearBtn.hidden = !attQuery;
        onSearchDebounced();
      });
      searchInp.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && attQuery) {
          e.preventDefault();
          attQuery = '';
          searchInp.value = '';
          if (clearBtn) clearBtn.hidden = true;
          render();
        }
      });
    }

    function resetSearch() {
      attQuery = '';
      $('#att-search').value = '';
      const clearBtn = $('#att-search-clear');
      if (clearBtn) clearBtn.hidden = true;
      disconnectObserver();
    }

    function makeCard(a, idx, filtered) {
      if (attTab === 'media') {
        const openLightbox = () => {
          if (typeof MediaViewer === 'undefined') { ctx.openNoteById(a.noteId); return; }
          const items = filtered.map(x => ({
            url: x.url,
            fileName: x.fileName || '',
            name: x.name || (x.kind === 'sketch' ? '手绘涂鸦' : x.fileName) || '图片',
            isSketch: x.kind === 'sketch',
            noteId: x.noteId,
            noteTitle: x.noteTitle,
          }));
          MediaViewer.openImage(items, idx, { onOpenNote: id => ctx.openNoteById(id) });
        };
        const img = h('img', { src: a.url, loading: 'lazy', decoding: 'async', alt: a.name || a.noteTitle || '图片' });
        if (typeof MediaViewer !== 'undefined') MediaViewer.attachImageFallback(img);
        return h('div', {
          class: 'att-mcard' + (a.kind === 'sketch' ? ' is-sketch' : ''),
          onclick: (e) => {
            if (e.target.closest('button')) return;
            openLightbox();
          },
          oncontextmenu: (e) => {
            e.preventDefault();
            UI.menu([
              { label: '大图预览', icon: 'image', action: openLightbox },
              { label: '复制图片', icon: 'copy', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.copyImageToClipboard({ url: a.url, fileName: a.fileName }); } },
              { label: '另存为…', icon: 'download', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.saveMediaAs({ fileName: a.fileName, name: a.name || a.fileName || 'image.png', url: a.url }); } },
              { sep: true },
              { label: '跳转到所在备忘录（' + a.noteTitle + '）', icon: 'note', action: () => ctx.openNoteById(a.noteId) },
              a.fileName ? { label: '用系统默认查看器打开', icon: 'share', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.openMediaFile(a.fileName, a.name); } } : null,
              (Bridge.isWV2 && a.fileName) ? { label: '在文件夹中显示', icon: 'folder', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.revealMediaFile(a.fileName, a.name); } } : null,
            ], e.clientX, e.clientY);
          },
        },
          img,
          h('div', { class: 'att-mcard-overlay' },
            h('button', { type: 'button', class: 'att-mcard-ovbtn', text: '所在笔记', onclick: (e) => { e.stopPropagation(); ctx.openNoteById(a.noteId); } })
          ),
          h('div', { class: 'att-mcard-foot' },
            h('span', { class: 'att-mcard-note', text: a.noteTitle }),
            h('span', { class: 'muted', style: { fontSize: '11px' }, text: a.kind === 'sketch' ? '涂鸦' : '图片' })
          )
        );
      }
      if (attTab === 'docs') {
        const docUrl = a.url || (a.fileName && Bridge.isWV2 ? 'https://media.memo/' + a.fileName : '');
        const docItem = Object.assign({}, a, { url: docUrl });
        const info = typeof MediaViewer !== 'undefined'
          ? MediaViewer.classifyExt(a.ext || (a.name && a.name.includes('.') ? a.name.split('.').pop() : ''))
          : { label: a.kind === 'pdf' ? 'PDF 文稿' : '附件', badgeClass: a.kind === 'pdf' ? 'is-pdf' : '', previewable: a.kind === 'pdf' };
        const openQuickLook = () => {
          if (typeof MediaViewer !== 'undefined') {
            MediaViewer.openAttachment(docItem, { onOpenNote: id => ctx.openNoteById(id) });
          } else if (a.fileName) {
            Bridge.call('openMediaFile', { fileName: a.fileName, name: a.name }).catch(err => UI.toast('打开附件失败：' + err.message));
          }
        };
        return h('div', {
          class: 'att-row-card',
          style: { cursor: 'pointer' },
          onclick: (e) => {
            if (e.target.closest('button')) return;
            openQuickLook();
          },
          oncontextmenu: (e) => {
            e.preventDefault();
            UI.menu([
              { label: info.previewable ? '快速预览' : '查看详情', icon: 'doc', action: openQuickLook },
              { label: '用系统默认程序打开', icon: 'share', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.openMediaFile(a.fileName, a.name, docUrl); } },
              { label: '另存为…', icon: 'download', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.saveMediaAs(docItem); } },
              (Bridge.isWV2 && a.fileName) ? { label: '在文件夹中显示', icon: 'folder', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.revealMediaFile(a.fileName, a.name); } } : null,
              { sep: true },
              { label: '跳转到所在备忘录（' + a.noteTitle + '）', icon: 'note', action: () => ctx.openNoteById(a.noteId) },
            ], e.clientX, e.clientY);
          },
        },
          h('div', { class: 'att-badge ' + info.badgeClass, text: (a.ext || 'FILE').slice(0, 4) }),
          h('div', { class: 'att-info' },
            h('div', { class: 'att-name', text: a.name }),
            h('div', { class: 'att-sub', text: info.label + ' · 来自：' + a.noteTitle + (a.size ? ' · ' + fmtBytes(a.size) : '') })
          ),
          h('div', { class: 'att-actions' },
            info.previewable ? h('button', { type: 'button', class: 'tb-btn small', html: icon('eye'), 'aria-label': '快速预览', 'data-tip': '快速预览', onclick: (e) => { e.stopPropagation(); openQuickLook(); } }) : null,
            h('button', { type: 'button', class: 'tb-btn small', html: icon('external'), 'aria-label': '用系统程序打开', 'data-tip': '用系统程序打开', onclick: (e) => { e.stopPropagation(); if (typeof MediaViewer !== 'undefined') MediaViewer.openMediaFile(a.fileName, a.name, docUrl); } }),
            h('button', {
              type: 'button', class: 'tb-btn small', html: icon('download'), 'aria-label': '另存为', 'data-tip': '另存为…',
              onclick: (e) => { e.stopPropagation(); if (typeof MediaViewer !== 'undefined') MediaViewer.saveMediaAs(docItem); },
            }),
            h('button', { type: 'button', class: 'tb-btn small', html: icon('note'), 'aria-label': '查看所在备忘录', 'data-tip': '查看所在备忘录', onclick: (e) => { e.stopPropagation(); ctx.openNoteById(a.noteId); } })
          )
        );
      }
      const copyLink = async () => {
        try { await navigator.clipboard.writeText(a.url); UI.toast('已复制链接'); }
        catch (err) { UI.toast('复制失败'); }
      };
      return h('div', {
        class: 'att-row-card',
        oncontextmenu: (e) => {
          e.preventDefault();
          UI.menu([
            { label: '访问网页', icon: 'globe', action: () => Bridge.call('openExternal', { url: a.url }) },
            { label: '复制链接', icon: 'copy', action: copyLink },
            { sep: true },
            { label: '跳转到所在备忘录（' + a.noteTitle + '）', icon: 'note', action: () => ctx.openNoteById(a.noteId) },
          ], e.clientX, e.clientY);
        },
      },
        h('div', { class: 'lc-icon', html: icon('globe') }),
        h('div', { class: 'att-info' },
          h('div', { class: 'att-name', text: a.name }),
          h('div', { class: 'att-sub', text: a.url + ' · 来自：' + a.noteTitle })
        ),
        h('div', { class: 'att-actions' },
          h('button', { type: 'button', class: 'tb-btn small', html: icon('copy'), 'aria-label': '复制链接', 'data-tip': '复制链接', onclick: copyLink }),
          h('button', { type: 'button', class: 'tb-btn small', html: icon('external'), 'aria-label': '访问网页', 'data-tip': '在浏览器中打开', onclick: () => Bridge.call('openExternal', { url: a.url }) }),
          h('button', { type: 'button', class: 'tb-btn small', html: icon('note'), 'aria-label': '查看所在备忘录', 'data-tip': '查看所在备忘录', onclick: () => ctx.openNoteById(a.noteId) })
        )
      );
    }

    function render() {
      disconnectObserver();
      const box = $('#att-body');
      box.innerHTML = '';
      const all = Store.allAttachments().slice().sort((a, b) => {
        const na = Store.getNote(a.noteId), nb = Store.getNote(b.noteId);
        return ((nb && nb.modified) || 0) - ((na && na.modified) || 0);
      });
      const counts = { media: 0, docs: 0, links: 0 };
      all.forEach(a => {
        if (a.kind === 'image' || a.kind === 'sketch') counts.media++;
        else if (a.kind === 'pdf' || a.kind === 'file') counts.docs++;
        else if (a.kind === 'link') counts.links++;
      });
      const tabLabels = { media: '照片与涂鸦', docs: 'PDF 与文件', links: '网页链接' };
      $$('#att-tabs button').forEach(b => {
        const k = b.getAttribute('data-tab');
        if (tabLabels[k]) b.textContent = tabLabels[k] + (counts[k] ? ' (' + counts[k] + ')' : '');
      });
      const q = attQuery.trim().toLowerCase();

      const filtered = all.filter(a => {
        if (attTab === 'media' && a.kind !== 'image' && a.kind !== 'sketch') return false;
        if (attTab === 'docs' && a.kind !== 'pdf' && a.kind !== 'file') return false;
        if (attTab === 'links' && a.kind !== 'link') return false;
        return !q || String(a.name || '').toLowerCase().includes(q) ||
          String(a.noteTitle || '').toLowerCase().includes(q) ||
          (a.kind === 'link' && /^https?:\/\//i.test(a.url) && a.url.toLowerCase().includes(q));
      });

      if (!filtered.length) {
        box.appendChild(h('div', { class: 'center-state', style: { height: '280px' } },
          h('div', { class: 'empty-ic', html: icon(attTab === 'links' ? 'globe' : attTab === 'docs' ? 'doc' : 'image') }),
          h('div', { class: 'cs-title muted', text: q ? '没有匹配的附件' : '此分类暂无附件' })
        ));
        return;
      }

      const container = h('div', { class: attTab === 'media' ? 'att-grid-media' : 'att-list-rows' });
      box.appendChild(container);

      let offset = 0;
      const appendBatch = () => {
        const end = Math.min(filtered.length, offset + BATCH_SIZE);
        const frag = document.createDocumentFragment();
        for (let i = offset; i < end; i++) frag.appendChild(makeCard(filtered[i], i, filtered));
        container.appendChild(frag);
        offset = end;
      };
      appendBatch();

      if (offset < filtered.length && typeof IntersectionObserver !== 'undefined') {
        const sentinel = h('div', { style: { height: '1px' } });
        box.appendChild(sentinel);
        observer = new IntersectionObserver((entries) => {
          if (entries.some(e => e.isIntersecting)) {
            appendBatch();
            if (offset >= filtered.length) {
              disconnectObserver();
              sentinel.remove();
            }
          }
        }, { root: box, rootMargin: '200px' });
        observer.observe(sentinel);
      } else {
        while (offset < filtered.length) appendBatch();
      }
    }

    return { bindEvents, render, resetSearch };
  }

  return { create };
})();
