/* 导入导出、历史版本预览（含卡片水合）与备忘录统计信息 */
'use strict';

const NoteExportHistory = (function () {
  function create(ctx) {
    async function exportNote(note, format) {
      if (!note) return;
      const protectedNote = note.locked || Store.isFolderProtected(note.folderId);
      const canExport = () => Store.getNote(note.id) === note &&
        (!(note.locked || Store.isFolderProtected(note.folderId)) || (protectedNote && Store.isUnlockedSession()));
      if (!canExport()) { UI.toast('请重新打开并解锁备忘录'); return; }
      if (protectedNote && !await UI.confirm('导出未加密的副本？',
        '导出的文件不受备忘录密码保护。任何能访问该文件的人都可以阅读其中的内容。', '继续导出', true)) return;
      const html = await Store.getNoteHtml(note);
      if (html == null || !canExport()) { UI.toast('备忘录状态已改变，已取消导出'); return; }
      const safeName = (note.title || '备忘录').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
      if (format === 'md') {
        const md = htmlToMarkdown(html);
        const r = await Bridge.call('exportFile', { defaultName: safeName + '.md', content: md, filter: 'Markdown 文件 (*.md)|*.md|所有文件 (*.*)|*.*' });
        if (r && r.saved) UI.toast('已导出 Markdown');
      } else if (format === 'txt') {
        const txt = htmlToText(html);
        const r = await Bridge.call('exportFile', { defaultName: safeName + '.txt', content: txt, filter: '文本文件 (*.txt)|*.txt|所有文件 (*.*)|*.*' });
        if (r && r.saved) UI.toast('已导出纯文本');
      } else if (format === 'html') {
        const renderedBody = await buildSelfContainedExportHtml(html);
        if (!canExport()) { UI.toast('备忘录状态已改变，已取消导出'); return; }
        const exportCss = [
          ':root{color-scheme:light dark;--bg:#ffffff;--fg:#232624;--muted:#585d59;--subtle:#f4f5f6;--line:#d8dcd8;--accent:#495e47;--accent-soft:rgba(133,148,131,.18);--check-bg:#647762}',
          '@media(prefers-color-scheme:dark){:root{--bg:#1e1f21;--fg:#f0efea;--muted:#b9bcb6;--subtle:#27292c;--line:#3b3e42;--accent:#a9bca6;--accent-soft:rgba(133,148,131,.24);--check-bg:#859483}}',
          '*{box-sizing:border-box}body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI Variable","Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif;max-width:780px;margin:32px auto;padding:0 22px 48px;line-height:1.65;color:var(--fg);background:var(--bg);font-size:15.5px}',
          'h1,h2,h3{line-height:1.32;margin:0.8em 0 0.3em}h1{font-size:25px}h2{font-size:20px}h3{font-size:17.5px}',
          'p,div{margin:0 0 4px}a{color:var(--accent);text-underline-offset:2px}',
          'a.note-link,a.sec-link,.hashtag{text-decoration:none;background:var(--accent-soft);color:var(--accent);padding:1px 7px;border-radius:5px;font-weight:500}',
          'code{font-family:"SF Mono","Cascadia Mono",Consolas,monospace;font-size:.88em;background:var(--subtle);border:1px solid var(--line);border-radius:4px;padding:1px 5px}',
          '.mono{font-family:"SF Mono","Cascadia Mono",Consolas,monospace;font-size:13.5px;line-height:1.6;background:var(--subtle);padding:5px 12px;border-radius:7px;border:1px solid var(--line);white-space:pre-wrap;margin:0;tab-size:4}',
          '.mono:has(+.mono){border-bottom-left-radius:0;border-bottom-right-radius:0;border-bottom:none;padding-bottom:2px}',
          '.mono+.mono{border-top-left-radius:0;border-top-right-radius:0;border-top:none;padding-top:2px}',
          'blockquote{border-left:3px solid var(--check-bg);margin:8px 0;padding:6px 14px;color:var(--muted);background:var(--subtle);border-radius:0 7px 7px 0}',
          'hr{border:none;border-top:1px solid var(--line);margin:14px 0}',
          'ul,ol{margin:4px 0;padding-left:26px}ul.dash{list-style:none;padding-left:22px}ul.dash>li{position:relative}ul.dash>li::before{content:"–";position:absolute;left:-16px;color:var(--muted)}',
          'ul.checklist{list-style:none;padding-left:2px}ul.checklist ul.checklist{padding-left:26px}',
          'ul.checklist>li{position:relative;padding:2px 0 2px 28px}',
          'ul.checklist>li::before{content:"";position:absolute;left:2px;top:.3em;width:18px;height:18px;border-radius:50%;border:1.7px solid var(--muted);box-sizing:border-box}',
          'ul.checklist>li[data-checked="true"]{color:var(--muted)}',
          'ul.checklist>li[data-checked="true"]::before{background:var(--check-bg);border-color:var(--check-bg);background-image:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 16 16\' fill=\'none\' stroke=\'%23FFFFFF\' stroke-width=\'2.2\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Cpath d=\'M3.5 8.3l3 3 6-6.5\'/%3E%3C/svg%3E");background-size:13px 13px;background-position:center;background-repeat:no-repeat;-webkit-print-color-adjust:exact;print-color-adjust:exact}',
          'table{border-collapse:separate;border-spacing:0;margin:10px 0;display:block;width:max-content;max-width:100%;overflow-x:auto;border:1px solid var(--line);border-radius:7px}',
          'td,th{border-right:1px solid var(--line);border-bottom:1px solid var(--line);padding:7px 11px;min-width:64px;vertical-align:top;font-size:14px}',
          'tr:last-child td,tr:last-child th{border-bottom:none}td:last-child,th:last-child{border-right:none}tr:first-child td,th{background:var(--subtle);font-weight:600}',
          'img{max-width:100%;height:auto;border-radius:8px;margin:6px 0;display:block}img.img-sm{max-width:min(220px,100%)}img.img-md{max-width:min(420px,100%)}img.img-lg{max-width:100%}',
          'mark{border-radius:3px;padding:1px 3px;-webkit-print-color-adjust:exact;print-color-adjust:exact}',
          'mark.hl-purple{color:#644a78;background:rgba(155,132,173,.22)}mark.hl-pink{color:#9e402e;background:rgba(200,90,59,.18)}mark.hl-orange,mark:not([class]){color:#825219;background:rgba(229,194,125,.38)}mark.hl-mint{color:#3f5b42;background:rgba(133,148,131,.26)}mark.hl-blue{color:#365b73;background:rgba(116,150,173,.22)}',
          '.math-res{color:var(--accent);font-weight:600}',
          '.export-card{border:1px solid var(--line);border-radius:10px;padding:10px 14px;margin:10px 0;background:var(--subtle);font-size:13px}',
          '.export-card a{color:var(--accent);text-decoration:none;font-weight:600}.export-card small{display:block;color:var(--muted);margin-top:2px}',
          '@media print{:root{--bg:#fff;--fg:#111;--muted:#444;--subtle:#f4f4f4;--line:#ccc}body{margin:0;max-width:100%}}',
        ].join('');
        const doc = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
          '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
          '<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(note.title) +
          '</title><style>' + exportCss + '</style></head><body>' +
          renderedBody + '</body></html>';
        const r = await Bridge.call('exportFile', { defaultName: safeName + '.html', content: doc, filter: '网页文件 (*.html)|*.html' });
        if (r && r.saved) UI.toast('已导出 HTML');
      }
    }

    function fmtFullSec(ts) {
      if (!ts) return '';
      const d = new Date(ts);
      const pad = n => String(n).padStart(2, '0');
      return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    function fmtRelative(ts) {
      if (!ts) return '';
      const diff = Date.now() - ts;
      if (diff < 60000) return '刚刚';
      if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
      if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
      return Math.floor(diff / 86400000) + ' 天前';
    }

    function computeLineDiff(oldText, newText) {
      const a = (oldText || '').split('\n');
      const b = (newText || '').split('\n');
      const m = a.length, n = b.length;
      if (m * n > 40000) {
        return [
          ...a.map(t => ({ kind: 'del', text: t })),
          ...b.map(t => ({ kind: 'add', text: t })),
        ];
      }
      const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      const ops = [];
      let i = 0, j = 0;
      while (i < m && j < n) {
        if (a[i] === b[j]) { ops.push({ kind: 'eq', text: a[i] }); i++; j++; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ kind: 'del', text: a[i] }); i++; }
        else { ops.push({ kind: 'add', text: b[j] }); j++; }
      }
      while (i < m) { ops.push({ kind: 'del', text: a[i++] }); }
      while (j < n) { ops.push({ kind: 'add', text: b[j++] }); }
      return ops;
    }

    // Inline local https://media.memo/* images as data URIs and render .att-card / .link-card statically for offline HTML viewing.
    async function buildSelfContainedExportHtml(html) {
      const t = document.createElement('template');
      t.innerHTML = html || '';
      const mediaNames = Array.from(extractMediaNamesFromHtml(html));
      let dataUris = {};
      if (Bridge.isWV2 && mediaNames.length) {
        try { dataUris = (await Bridge.call('readMediaDataUris', { names: mediaNames })) || {}; } catch (e) { }
      }
      const localImages = new Map(Object.entries(dataUris).map(([name, uri]) => [name.toLowerCase(), uri]));
      $$('source[srcset]', t.content).forEach(source => source.removeAttribute('srcset'));
      $$('img', t.content).forEach(im => {
        const { file, data, link, label } = exportImageSource(im);
        const embedded = (file && localImages.get(file.toLowerCase())) || data;
        im.removeAttribute('srcset');
        if (embedded) im.setAttribute('src', embedded);
        else if (link && !im.closest('a')) im.replaceWith(h('a', { href: link, rel: 'noopener noreferrer', text: label }));
        else im.replaceWith(document.createTextNode(label || '图片未嵌入'));
      });
      $$('.att-card', t.content).forEach(card => {
        const name = card.getAttribute('data-name') || card.getAttribute('data-file') || '附件';
        const size = Number(card.getAttribute('data-size')) || 0;
        const ext = (card.getAttribute('data-ext') || '').toUpperCase();
        card.replaceWith(h('div', { class: 'export-card' },
          h('strong', { html: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:6px"><path d="M21.44 11.05l-8.49 8.49a5.5 5.5 0 0 1-7.78-7.78l8.84-8.84a3.67 3.67 0 0 1 5.19 5.19l-8.84 8.84a1.83 1.83 0 0 1-2.59-2.59l7.78-7.78"/></svg>' + esc(name) }),
          h('small', { text: (ext ? ext + ' 附件' : '本地附件') + (size ? ' · ' + fmtBytes(size) : '') })
        ));
      });
      $$('.link-card', t.content).forEach(lc => {
        const url = lc.getAttribute('data-url') || '';
        const title = lc.getAttribute('data-title') || url;
        const desc = lc.getAttribute('data-desc') || '';
        lc.replaceWith(h('div', { class: 'export-card' },
          /^https?:\/\//i.test(url) ? h('a', { href: url, target: '_blank', rel: 'noopener', text: title }) : h('strong', { text: title }),
          desc ? h('small', { text: desc }) : null
        ));
      });
      return t.innerHTML;
    }

    async function showNoteHistoryModal(note) {
      if (!note || note.locked) { UI.toast('锁定备忘录不保留明文历史快照'); return; }
      const snaps = Array.isArray(note.history) ? note.history : [];
      if (!snaps.length) {
        UI.toast('此备忘录暂无早期历史版本（编辑修改后将自动记录）');
        return;
      }

      let selIdx = 0;
      let diffMode = false;
      const curText = htmlToText(note.html || '');
      const listBox = h('div', { class: 'hist-list', role: 'listbox', 'aria-label': '历史快照列表' });
      const prevBox = h('div', { class: 'hist-prev editor' });
      const deltaLabel = h('span', { class: 'muted' });
      const diffBtn = h('button', {
        type: 'button',
        class: 'tb-btn small',
        html: icon('diff'),
        'aria-label': '对比当前版本 (Diff)',
        'aria-pressed': 'false',
        'data-tip': '对比当前版本 (Diff)',
        onclick: () => {
          diffMode = !diffMode;
          diffBtn.classList.toggle('active', diffMode);
          diffBtn.setAttribute('aria-pressed', String(diffMode));
          diffBtn.setAttribute('data-tip', diffMode ? '返回渲染预览' : '对比当前版本 (Diff)');
          renderPrev();
        },
      });
      const topBar = h('div', { class: 'hist-toolbar' },
        h('span', { text: '恢复前会自动保留当前版本 · 可用 ↑/↓ 切换' }),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, deltaLabel, diffBtn)
      );

      const renderPrev = () => {
        const snap = snaps[selIdx];
        const snapText = htmlToText(snap.html || '');
        const ops = computeLineDiff(snapText, curText);
        const added = ops.filter(o => o.kind === 'add').length;
        const removed = ops.filter(o => o.kind === 'del').length;
        deltaLabel.textContent = (added || removed) ? (`相对当前：+${added} / -${removed} 行`) : '与当前内容一致';
        prevBox.replaceChildren();
        if (diffMode) {
          ops.forEach(op => {
            const prefix = op.kind === 'add' ? '+ ' : (op.kind === 'del' ? '- ' : '  ');
            prevBox.appendChild(h('div', { class: 'hist-diff-line hist-diff-' + op.kind, text: prefix + op.text }));
          });
        } else {
          prevBox.innerHTML = snap.html || '';
          RichCore.renderReadonlyCards(prevBox);
          if (typeof MediaViewer !== 'undefined') {
            $$('img', prevBox).forEach(im => MediaViewer.attachImageFallback(im));
          }
        }
      };

      const renderSel = (focusActive) => {
        listBox.replaceChildren();
        snaps.forEach((sn, idx) => {
          const btn = h('button', {
            type: 'button',
            role: 'option',
            'aria-selected': String(idx === selIdx),
            class: 'hist-item' + (idx === selIdx ? ' active' : ''),
            onclick: () => { selIdx = idx; renderSel(false); },
          },
            fmtFullSec(sn.ts),
            h('small', { text: (sn.chars || 0) + ' 字 · ' + fmtRelative(sn.ts) })
          );
          listBox.appendChild(btn);
        });
        renderPrev();
        if (focusActive) {
          const activeBtn = listBox.children[selIdx];
          if (activeBtn) { activeBtn.focus(); activeBtn.scrollIntoView({ block: 'nearest' }); }
        }
      };
      listBox.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); selIdx = Math.min(snaps.length - 1, selIdx + 1); renderSel(true); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); selIdx = Math.max(0, selIdx - 1); renderSel(true); }
      });
      renderSel(false);
      prevBox.addEventListener('dblclick', (e) => {
        if (e.target && e.target.tagName === 'IMG' && typeof MediaViewer !== 'undefined') {
          const imgs = $$('img', prevBox);
          const items = imgs.map(im => ({ url: im.getAttribute('src') || im.src, fileName: im.getAttribute('data-file') || '', name: im.getAttribute('data-file') || '历史图片' }));
          MediaViewer.openImage(items, Math.max(0, imgs.indexOf(e.target)));
        }
      });

      const body = h('div', { class: 'form-grid' }, topBar, h('div', { class: 'hist-wrap' }, listBox, prevBox));
      const restore = await UI.modal({
        cls: 'hist-modal',
        title: '历史版本记录（保留最近 ' + snaps.length + ' 个版本）',
        body,
        buttons: [
          { label: '关闭', value: false },
          { label: '恢复到此版本', primary: true, value: true },
        ],
      });
      if (!restore) return;
      Store.restoreNoteHistory(note, snaps[selIdx].html);
      ctx.renderAll(false);
      UI.toast('已恢复到所选历史版本');
    }

    async function showNoteInfoModal(note) {
      const sealed = note.locked && !Store.isUnlockedSession();
      const html = sealed ? '' : (await Store.getNoteHtml(note));
      const tpl = document.createElement('template');
      tpl.innerHTML = html || '';
      const txt = htmlToText(html || '');
      const chars = txt.replace(/\s/g, '').length;
      const cjkCount = (txt.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
      const latinWords = (txt.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ').match(/[a-zA-Z0-9_]+/g) || []).length;
      const words = cjkCount + latinWords;
      const readMin = Math.max(1, Math.ceil(words / 300));
      const headings = $$('h1, h2, h3', tpl.content).length;
      const paras = Array.from(tpl.content.children).filter(c => (c.textContent || '').trim()).length;
      const checkItems = $$('ul.checklist > li', tpl.content);
      const todoDone = checkItems.filter(li => li.getAttribute('data-checked') === 'true').length;
      const imgCount = $$('img', tpl.content).length;
      const fileCount = $$('.att-card', tpl.content).length;
      const linkCount = $$('.link-card', tpl.content).length + $$('a[href^="http"]', tpl.content).length;
      const tableCount = $$('table', tpl.content).length;
      const attBytes = $$('.att-card', tpl.content).reduce((s, c) => s + (Number(c.getAttribute('data-size')) || 0), 0);
      const htmlBytes = new Blob([html || '']).size;
      const tags = sealed ? [] : extractTags(txt);
      const backlinks = Store.backlinksFor ? Store.backlinksFor(note.id) : [];
      const folder = Store.getFolder(note.folderId);
      const mediaParts = [];
      if (imgCount) mediaParts.push(imgCount + ' 图');
      if (fileCount) mediaParts.push(fileCount + ' 附件');
      if (linkCount) mediaParts.push(linkCount + ' 链接');
      if (tableCount) mediaParts.push(tableCount + ' 表格');

      const tagVal = tags.length
        ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px', justifyContent: 'flex-end' } },
          tags.map(t => h('span', { class: 'bl-chip', text: '#' + t }))
        )
        : h('span', { class: 'muted', text: sealed ? '已锁定' : '无' });

      const body = h('div', { class: 'form-grid', style: { fontSize: '13px' } },
        h('div', { class: 'form-row' }, h('span', { class: 'muted', text: '所属文件夹' }), h('span', { text: folder ? folder.name : '备忘录' })),
        h('div', { class: 'form-row' }, h('span', { class: 'muted', text: '创建时间' }), h('span', { text: fmtFull(note.created) + '（' + fmtRelative(note.created) + '）' })),
        h('div', { class: 'form-row' }, h('span', { class: 'muted', text: '最后编辑' }), h('span', { text: fmtFull(note.modified) + '（' + fmtRelative(note.modified) + '）' })),
        h('div', { class: 'form-row' }, h('span', { class: 'muted', text: '字数 / 词数' }), h('span', { text: sealed ? '已锁定' : `${chars} 字 / ${words} 词（约 ${readMin} 分钟阅读）` })),
        h('div', { class: 'form-row' }, h('span', { class: 'muted', text: '结构' }), h('span', { text: sealed ? '已锁定' : `${paras} 块 · ${headings} 标题` + (checkItems.length ? ` · 待办 ${todoDone}/${checkItems.length}` : '') })),
        h('div', { class: 'form-row' }, h('span', { class: 'muted', text: '媒体与元素' }), h('span', { text: sealed ? '已锁定' : (mediaParts.length ? mediaParts.join(' · ') : '纯文本') })),
        h('div', { class: 'form-row' }, h('span', { class: 'muted', text: '体积 / 历史' }), h('span', { text: sealed ? '已加密' : `${fmtBytes(htmlBytes + attBytes)} · ${(note.history || []).length} 个历史版本` })),
        backlinks.length ? h('div', { class: 'form-row' }, h('span', { class: 'muted', text: '反向链接' }), h('span', { text: `被 ${backlinks.length} 篇备忘录引用` })) : null,
        h('div', { class: 'form-row', style: { alignItems: 'flex-start' } }, h('span', { class: 'muted', text: '标签' }), tagVal)
      );
      UI.modal({ wide: true, icon: 'info', title: '备忘录信息', body, buttons: [{ label: '完成', primary: true, value: true }] });
    }

    function buildImportSubmenu() {
      return [
        { label: '导入文件 (.html / .md / .rtf / .txt / .zip)…', icon: 'doc', action: () => importApple('files') },
        { label: '导入 Apple 隐私导出整包 (.zip)…', icon: 'upload', action: () => importApple('zip') },
        { label: '导入导出文件夹 / .rtfd 包…', icon: 'folder', action: () => importApple('folder') },
      ];
    }

    async function importApple(mode) {
      const nav = ctx.getNav();
      const targetFolder = nav.kind === 'folder' ? nav.id : 'notes';
      if (Store.isFolderSealed(targetFolder) && !(await ctx.ensureUnlockedSession())) return;
      const items = await Bridge.call('importAppleNotes', { mode: mode || 'files', privateMedia: Store.isFolderProtected(targetFolder) });
      if (!items || !items.length) return;
      if (!Store.getFolder(targetFolder) || Store.isFolderSealed(targetFolder)) { UI.toast('文件夹已锁定或已移除，请重新导入。'); return; }
      const created = Store.importParsedNotes(items, targetFolder);
      if (created.length) {
        ctx.selectImportedNote(created[0]);
        UI.toast('成功导入 ' + created.length + ' 条备忘录');
      } else {
        UI.toast('未在所选位置发现可导入的备忘录');
      }
    }

    return { exportNote, showNoteHistoryModal, showNoteInfoModal, buildImportSubmenu, importApple };
  }

  return { create };
})();
