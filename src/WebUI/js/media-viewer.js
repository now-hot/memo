/* 统一媒体查看器：图片灯箱（缩放/平移/旋转/翻页/复制/另存为）与附件 Quick Look（PDF/音视频/文本/代码/CSV） */
'use strict';

const MediaViewer = (function () {
  const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;
  const MAX_CSV_ROWS = 1500;
  let activeOverlay = null;
  let activeClose = null;
  let hostHooks = null;

  const EXT_MAP = {
    pdf: { category: 'pdf', label: 'PDF 文稿', badgeClass: 'is-pdf', previewable: true },
    doc: { category: 'word', label: 'Word 文档', badgeClass: 'is-word', previewable: false },
    docx: { category: 'word', label: 'Word 文档', badgeClass: 'is-word', previewable: false },
    rtf: { category: 'word', label: '富文本文档', badgeClass: 'is-word', previewable: false },
    odt: { category: 'word', label: '文档文件', badgeClass: 'is-word', previewable: false },
    pages: { category: 'word', label: 'Pages 文档', badgeClass: 'is-word', previewable: false },
    xls: { category: 'excel', label: 'Excel 表格', badgeClass: 'is-excel', previewable: false },
    xlsx: { category: 'excel', label: 'Excel 表格', badgeClass: 'is-excel', previewable: false },
    ods: { category: 'excel', label: '表格文件', badgeClass: 'is-excel', previewable: false },
    numbers: { category: 'excel', label: 'Numbers 表格', badgeClass: 'is-excel', previewable: false },
    ppt: { category: 'ppt', label: '演示文稿', badgeClass: 'is-ppt', previewable: false },
    pptx: { category: 'ppt', label: '演示文稿', badgeClass: 'is-ppt', previewable: false },
    odp: { category: 'ppt', label: '演示文稿', badgeClass: 'is-ppt', previewable: false },
    key: { category: 'ppt', label: 'Keynote 演示', badgeClass: 'is-ppt', previewable: false },
    mp3: { category: 'audio', label: '音频文件', badgeClass: 'is-audio', previewable: true },
    wav: { category: 'audio', label: '音频文件', badgeClass: 'is-audio', previewable: true },
    m4a: { category: 'audio', label: '音频文件', badgeClass: 'is-audio', previewable: true },
    ogg: { category: 'audio', label: '音频文件', badgeClass: 'is-audio', previewable: true },
    flac: { category: 'audio', label: '无损音频', badgeClass: 'is-audio', previewable: true },
    aac: { category: 'audio', label: '音频文件', badgeClass: 'is-audio', previewable: true },
    mp4: { category: 'video', label: '视频文件', badgeClass: 'is-video', previewable: true },
    webm: { category: 'video', label: '视频文件', badgeClass: 'is-video', previewable: true },
    mov: { category: 'video', label: '视频文件', badgeClass: 'is-video', previewable: true },
    csv: { category: 'csv', label: 'CSV 表格', badgeClass: 'is-excel', previewable: true },
    tsv: { category: 'csv', label: 'TSV 表格', badgeClass: 'is-excel', previewable: true },
    json: { category: 'json', label: 'JSON 数据', badgeClass: 'is-code', previewable: true },
    md: { category: 'text', label: 'Markdown 文档', badgeClass: 'is-text', previewable: true },
    markdown: { category: 'text', label: 'Markdown 文档', badgeClass: 'is-text', previewable: true },
    txt: { category: 'text', label: '纯文本文档', badgeClass: 'is-text', previewable: true },
    log: { category: 'text', label: '日志文件', badgeClass: 'is-text', previewable: true },
    zip: { category: 'archive', label: '压缩包', badgeClass: 'is-archive', previewable: false },
    rar: { category: 'archive', label: '压缩包', badgeClass: 'is-archive', previewable: false },
    '7z': { category: 'archive', label: '压缩包', badgeClass: 'is-archive', previewable: false },
    tar: { category: 'archive', label: '归档压缩包', badgeClass: 'is-archive', previewable: false },
    gz: { category: 'archive', label: '压缩包', badgeClass: 'is-archive', previewable: false },
  };

  const CODE_EXTS = new Set([
    'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'sql', 'py', 'cs', 'java',
    'go', 'rs', 'c', 'h', 'cpp', 'hpp', 'sh', 'ps1', 'bat', 'cmd', 'xml',
    'yaml', 'yml', 'ini', 'conf', 'toml', 'env',
  ]);

  function classifyExt(rawExt) {
    const ext = String(rawExt || '').toLowerCase().replace(/^\./, '');
    if (EXT_MAP[ext]) return Object.assign({ ext }, EXT_MAP[ext]);
    if (CODE_EXTS.has(ext)) {
      return { ext, category: 'code', label: ext.toUpperCase() + ' 代码', badgeClass: 'is-code', previewable: true };
    }
    return { ext: ext || 'file', category: 'file', label: ext ? ext.toUpperCase() + ' 文件' : '附件文件', badgeClass: '', previewable: false };
  }

  function isSafeMediaUrl(url) {
    const u = String(url || '').trim();
    if (!u) return false;
    if (/^https:\/\/media\.memo\//i.test(u)) return true;
    if (/^blob:/i.test(u)) return true;
    if (/^data:(?:image\/(?:png|jpe?g|gif|webp|bmp)|application\/pdf|audio\/|video\/|text\/plain|application\/json|text\/csv|application\/octet-stream)/i.test(u)) return true;
    return false;
  }

  function configureHost(hooks) {
    hostHooks = hooks || null;
  }

  function hasBridge() {
    return typeof Bridge !== 'undefined' && Bridge && typeof Bridge.call === 'function';
  }

  function isNativeHost() {
    return (hasBridge() && Bridge.isWV2) || !!(hostHooks && hostHooks.isNative);
  }

  function close() {
    if (activeClose) activeClose();
  }

  function isOpen() {
    return !!activeOverlay;
  }

  function attachImageFallback(img) {
    if (!img || img.tagName !== 'IMG') return;
    if (!img.getAttribute('decoding')) img.setAttribute('decoding', 'async');
    if (!img.getAttribute('loading')) img.setAttribute('loading', 'lazy');
    if (img.dataset.mvBound) return;
    img.dataset.mvBound = '1';
    img.addEventListener('load', () => img.classList.remove('img-broken'));
    img.addEventListener('error', () => {
      img.classList.add('img-broken');
      if (!img.getAttribute('alt')) img.setAttribute('alt', '图片加载失败');
    });
    if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) {
      img.classList.add('img-broken');
      if (!img.getAttribute('alt')) img.setAttribute('alt', '图片加载失败');
    }
  }

  function acquireOverlayIsolation(overlay) {
    if (typeof UI !== 'undefined') {
      if (UI.closeMenus) UI.closeMenus(0);
      if (UI.hideTooltip) UI.hideTooltip();
    }
    const inerted = [];
    const appEl = $('#app');
    if (appEl && !appEl.inert) { appEl.inert = true; inerted.push(appEl); }
    $$('#modal-layer .modal-back:not(.closing)').forEach(mb => {
      if (!mb.inert) { mb.inert = true; inerted.push(mb); }
    });
    const trapTab = (e) => {
      if (e.key !== 'Tab') return false;
      const fields = $$('button, input, select, textarea, a[href], iframe, video, audio, [tabindex]', overlay)
        .filter(el => el.tabIndex >= 0 && !el.disabled && !el.hidden && !el.closest('[hidden]') && el.getClientRects().length);
      const first = fields[0], last = fields[fields.length - 1];
      if (!fields.length || !overlay.contains(document.activeElement) ||
          (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
        e.preventDefault();
        e.stopPropagation();
        ((e.shiftKey ? last : first) || overlay).focus();
      }
      return true;
    };
    const release = () => {
      inerted.forEach(el => { if (el && el.isConnected) el.inert = false; });
      const toastHost = $('#toast');
      if (toastHost && toastHost.classList) toastHost.classList.remove('above-mv');
    };
    return { trapTab, release };
  }

  function extractMediaFileName(target) {
    if (!target) return '';
    let raw = '';
    if (typeof target === 'string') {
      if (target.startsWith('https://media.memo/')) raw = target.slice('https://media.memo/'.length);
    } else if (target instanceof HTMLImageElement) {
      raw = target.getAttribute('data-file') || '';
      const src = target.getAttribute('src') || target.src || '';
      if (!raw && src.startsWith('https://media.memo/')) raw = src.slice('https://media.memo/'.length);
    } else {
      raw = target.fileName || '';
      const src = target.url || '';
      if (!raw && src.startsWith('https://media.memo/')) raw = src.slice('https://media.memo/'.length);
    }
    raw = String(raw || '').split('?')[0].split('#')[0];
    return /^[A-Za-z0-9_.-]+$/.test(raw) ? raw : '';
  }

  function extractBase64FromDataUrl(url) {
    const s = String(url || '');
    if (!/^data:/i.test(s)) return '';
    const idx = s.indexOf(';base64,');
    return idx >= 0 ? s.slice(idx + 8) : '';
  }

  async function fetchImageToPngBlob(src) {
    if (!src) throw new Error('无有效图片来源');
    const res = await fetch(src, { cache: 'no-store' });
    if (!res.ok) throw new Error('图片读取失败（HTTP ' + res.status + '）');
    const rawBlob = await res.blob();
    if (rawBlob.type === 'image/png') return rawBlob;

    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(rawBlob);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        canvas.getContext('2d').drawImage(bmp, 0, 0);
        return await new Promise((resolve, reject) => {
          canvas.toBlob(b => b ? resolve(b) : reject(new Error('无法编码 PNG')), 'image/png');
        });
      } finally {
        if (typeof bmp.close === 'function') bmp.close();
      }
    }

    const objUrl = URL.createObjectURL(rawBlob);
    try {
      const im = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('图片解码失败'));
        img.src = objUrl;
      });
      const canvas = document.createElement('canvas');
      canvas.width = im.naturalWidth;
      canvas.height = im.naturalHeight;
      canvas.getContext('2d').drawImage(im, 0, 0);
      return await new Promise((resolve, reject) => {
        canvas.toBlob(b => b ? resolve(b) : reject(new Error('无法编码 PNG')), 'image/png');
      });
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => {
        const s = String(fr.result || '');
        const comma = s.indexOf(',');
        resolve(comma >= 0 ? s.slice(comma + 1) : '');
      };
      fr.onerror = fr.onabort = () => reject(new Error('无法编码图片数据'));
      fr.readAsDataURL(blob);
    });
  }

  async function copyImageToClipboard(target) {
    try {
      const src = typeof target === 'string'
        ? target
        : (target instanceof HTMLImageElement ? (target.getAttribute('src') || target.src) : (target && target.url));
      const fileName = extractMediaFileName(target);
      const ext = (fileName.split('.').pop() || '').toLowerCase();
      const gdiNativeExt = ['png', 'jpg', 'jpeg', 'bmp', 'gif'].includes(ext);

      // Native Windows clipboard copy (works for both plain and encrypted .memoenc media, zero CORS/canvas taint).
      if (hostHooks && typeof hostHooks.copyImage === 'function') {
        if (fileName && gdiNativeExt) {
          const ok = await hostHooks.copyImage({ fileName });
          return ok !== false;
        }
        const pngBlob = await fetchImageToPngBlob(src);
        const base64 = await blobToBase64(pngBlob);
        const ok = await hostHooks.copyImage({ base64 });
        return ok !== false;
      }

      if (hasBridge() && Bridge.isWV2) {
        if (fileName && gdiNativeExt) {
          try {
            const res = await Bridge.call('copyMediaImage', { fileName });
            if (res && res.copied) { UI.toast('已复制图片到剪贴板'); return true; }
          } catch (nativeErr) {
            // Fall through to CORS-clean PNG re-encode for exotic formats or mislabelled extensions.
            if (!src) throw nativeErr;
          }
        }
        const pngBlob = await fetchImageToPngBlob(src);
        const base64 = await blobToBase64(pngBlob);
        const res = await Bridge.call('copyMediaImage', { base64 });
        if (res && res.copied) { UI.toast('已复制图片到剪贴板'); return true; }
        throw new Error('剪贴板写入未完成');
      }

      // Browser preview fallback using CORS-clean fetch + Blob (never draws a tainted cross-origin <img>).
      const pngBlob = await fetchImageToPngBlob(src);
      if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
        throw new Error('当前环境不支持剪贴板图片写入');
      }
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      UI.toast('已复制图片到剪贴板');
      return true;
    } catch (e) {
      UI.toast('复制图片失败：' + (e && e.message ? e.message : '未知错误'));
      return false;
    }
  }

  async function openMediaFile(fileName, name, fallbackUrl) {
    try {
      if (hostHooks && typeof hostHooks.openMediaFile === 'function') {
        await hostHooks.openMediaFile({ fileName: fileName || '', name: name || fileName || '' });
        return;
      }
      if (hasBridge()) {
        if (fileName) await Bridge.call('openMediaFile', { fileName, name: name || fileName });
        else if (fallbackUrl) await Bridge.call('openExternal', { url: fallbackUrl });
      }
    } catch (e) {
      UI.toast('打开附件失败：' + (e && e.message ? e.message : '未知错误'));
    }
  }

  async function revealMediaFile(fileName, name) {
    try {
      if (hostHooks && typeof hostHooks.revealMediaFile === 'function') {
        await hostHooks.revealMediaFile({ fileName: fileName || '', name: name || fileName || '' });
        return;
      }
      if (hasBridge() && fileName) {
        await Bridge.call('revealMediaFile', { fileName, name: name || fileName });
      }
    } catch (e) {
      UI.toast('定位附件失败：' + (e && e.message ? e.message : '未知错误'));
    }
  }

  async function saveMediaAs(item) {
    if (!item) return;
    const fileName = extractMediaFileName(item);
    const name = item.name || fileName || 'attachment';
    const url = item.url || '';
    const base64 = !fileName ? extractBase64FromDataUrl(url) : '';
    try {
      if (hostHooks && typeof hostHooks.saveMediaAs === 'function') {
        await hostHooks.saveMediaAs({ fileName, name, base64 });
        return;
      }
      if (!hasBridge()) {
        if (url) {
          const a = h('a', { href: url, download: name });
          document.body.appendChild(a); a.click(); a.remove();
        }
        return;
      }
      const res = await Bridge.call('saveMediaAs', { fileName, name, url, base64 });
      if (res && res.saved) UI.toast('已保存至本机');
    } catch (e) {
      UI.toast('另存为失败：' + (e && e.message ? e.message : '未知错误'));
    }
  }

  /* ---------------- 1. 统一图片灯箱 (Lightbox) ---------------- */
  function createLightboxButton(spec) {
    const cls = 'mv-bar-btn' + (spec.icon ? ' is-icon' : '') + (spec.cls ? ' ' + spec.cls : '');
    const btn = h('button', {
      type: 'button',
      class: cls,
      'data-mv-action': spec.action,
      'aria-label': spec.label,
      'data-tip': spec.tip || spec.label,
      onclick: (e) => { e.stopPropagation(); spec.onClick(); },
    });
    if (spec.icon) btn.innerHTML = icon(spec.icon);
    if (spec.child) btn.appendChild(spec.child);
    return btn;
  }

  function openImage(items, startIndex, opts) {
    const list = (Array.isArray(items) ? items : [items]).filter(it => it && it.url);
    if (!list.length) return;
    close();
    opts = opts || {};

    let idx = Math.max(0, Math.min(list.length - 1, Number(startIndex) || 0));
    let scale = 1;
    let tx = 0;
    let ty = 0;
    let rot = 0;
    let dragging = false;
    let justDragged = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let baseTx = 0;
    let baseTy = 0;
    let copyResetTimer = 0;
    const prevFocus = document.activeElement;

    const overlay = h('div', {
      class: 'mv-overlay mv-lightbox' + (opts.compact ? ' is-compact' : ''),
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': '图片预览',
      tabindex: -1,
    });

    const titleEl = h('div', { class: 'mv-title' });
    const metaEl = h('div', { class: 'mv-meta' });
    const closeBtn = h('button', {
      type: 'button',
      class: 'mv-icon-btn',
      html: icon('x'),
      'aria-label': '关闭预览',
      'data-tip': '关闭 (Esc)',
      onclick: () => teardown(),
    });
    const topBar = h('div', { class: 'mv-top' },
      h('div', { class: 'mv-top-info' }, titleEl, metaEl),
      closeBtn
    );

    const imgEl = h('img', { class: 'mv-img', alt: '预览图片', draggable: 'false' });
    const errEl = h('div', { class: 'mv-error', hidden: true },
      h('div', { class: 'mv-err-ic', html: icon('image') }),
      h('div', { class: 'mv-err-txt', text: '图片无法加载（文件可能缺失或所在加密文件夹未解锁）' })
    );
    const stage = h('div', { class: 'mv-stage' }, imgEl, errEl);

    const prevBtn = h('button', {
      type: 'button',
      class: 'mv-nav mv-prev',
      html: icon('chevL'),
      'aria-label': '上一张',
      'data-tip': '上一张 (←)',
      onclick: (e) => { e.stopPropagation(); go(idx - 1); },
    });
    const nextBtn = h('button', {
      type: 'button',
      class: 'mv-nav mv-next',
      html: icon('chevR'),
      'aria-label': '下一张',
      'data-tip': '下一张 (→)',
      onclick: (e) => { e.stopPropagation(); go(idx + 1); },
    });

    const dockCountEl = h('span', { class: 'mv-dock-count', 'aria-live': 'polite' });
    const zoomLabel = h('span', { class: 'mv-zoom-pct', text: '100%' });

    const copyCurrent = async () => {
      if (!errEl.hidden) { UI.toast('图片加载失败，无法复制'); return; }
      const startIdx = idx;
      const it = list[idx];
      const ok = await copyImageToClipboard({ url: it.url, fileName: it.fileName });
      if (ok && overlay.isConnected && idx === startIdx) flashCopyDone();
    };
    const saveCurrent = () => {
      const it = list[idx];
      if (!it || (!it.fileName && !it.url)) return;
      saveMediaAs(it);
    };

    const btnDockPrev = createLightboxButton({ action: 'prev', icon: 'chevL', label: '上一张', tip: '上一张 (←)', onClick: () => go(idx - 1) });
    const btnDockNext = createLightboxButton({ action: 'next', icon: 'chevR', label: '下一张', tip: '下一张 (→)', onClick: () => go(idx + 1) });

    const btnZoomOut = createLightboxButton({ action: 'zoom-out', icon: 'zoomOut', label: '缩小', tip: '缩小 (-)', onClick: () => zoomBy(0.8, null, null, true) });
    const btnReset = createLightboxButton({ action: 'reset', label: '重置视图', tip: '重置视图 (0)', cls: 'mv-pct-btn', child: zoomLabel, onClick: () => resetTransform(false) });
    const btnZoomIn = createLightboxButton({ action: 'zoom-in', icon: 'zoomIn', label: '放大', tip: '放大 (+)', onClick: () => zoomBy(1.25, null, null, true) });
    const btnFit = createLightboxButton({ action: 'fit', icon: 'fitScreen', label: '适应窗口', tip: '适应窗口 / 重置 (0)', onClick: () => resetTransform(false) });

    const btnRotateCcw = createLightboxButton({ action: 'rotate-ccw', icon: 'rotateCcw', label: '向左旋转 90°', tip: '向左旋转 90° (Shift+R / L)', onClick: () => rotateBy(-90) });
    const btnRotateCw = createLightboxButton({ action: 'rotate-cw', icon: 'rotateCw', label: '向右旋转 90°', tip: '向右旋转 90° (R)', onClick: () => rotateBy(90) });

    const btnCopy = createLightboxButton({ action: 'copy', icon: 'copy', label: '复制图片', tip: '复制图片 (Ctrl+C)', onClick: copyCurrent });
    const btnSave = createLightboxButton({ action: 'save', icon: 'download', label: '另存为', tip: '另存为本地图片 (Ctrl+S)', onClick: saveCurrent });
    const btnSystem = createLightboxButton({
      action: 'system', icon: 'external', label: '系统打开', tip: '用系统默认查看器打开',
      onClick: () => {
        const it = list[idx];
        if (it.fileName) openMediaFile(it.fileName, it.name || it.fileName);
      },
    });
    const btnSketch = createLightboxButton({
      action: 'sketch', icon: 'sketch', label: '编辑涂鸦', tip: '在画板中继续编辑',
      onClick: () => {
        const it = list[idx];
        teardown();
        if (opts.onEditSketch) opts.onEditSketch(it);
      },
    });
    const btnJump = createLightboxButton({
      action: 'jump', icon: 'note', label: '查看备忘录', tip: '跳转到所在备忘录',
      onClick: () => {
        const it = list[idx];
        teardown();
        if (opts.onOpenNote && it.noteId) opts.onOpenNote(it.noteId);
      },
    });

    const grpNav = h('div', { class: 'mv-group', 'data-mv-group': 'nav' }, btnDockPrev, dockCountEl, btnDockNext);
    const grpZoom = h('div', { class: 'mv-group', 'data-mv-group': 'zoom' }, btnZoomOut, btnReset, btnZoomIn, btnFit);
    const grpRotate = h('div', { class: 'mv-group', 'data-mv-group': 'rotate' }, btnRotateCcw, btnRotateCw);
    const grpActions = h('div', { class: 'mv-group', 'data-mv-group': 'actions' }, btnCopy, btnSave, btnSystem, btnSketch, btnJump);

    const groups = [grpNav, grpZoom, grpRotate, grpActions];
    const seps = [h('span', { class: 'mv-sep', 'aria-hidden': 'true' }), h('span', { class: 'mv-sep', 'aria-hidden': 'true' }), h('span', { class: 'mv-sep', 'aria-hidden': 'true' })];
    const bottomBar = h('div', { class: 'mv-bottom', role: 'toolbar', 'aria-label': '图片预览工具栏' },
      grpNav, seps[0], grpZoom, seps[1], grpRotate, seps[2], grpActions
    );

    overlay.append(topBar, stage, prevBtn, nextBtn, bottomBar);
    document.body.appendChild(overlay);
    const isolation = acquireOverlayIsolation(overlay);

    function resetCopyIcon() {
      clearTimeout(copyResetTimer);
      copyResetTimer = 0;
      btnCopy.classList.remove('is-done');
      btnCopy.innerHTML = icon('copy');
    }

    function flashCopyDone() {
      clearTimeout(copyResetTimer);
      btnCopy.classList.add('is-done');
      btnCopy.innerHTML = icon('check');
      copyResetTimer = setTimeout(() => {
        copyResetTimer = 0;
        if (!overlay.isConnected) return;
        btnCopy.classList.remove('is-done');
        btnCopy.innerHTML = icon('copy');
      }, 1350);
    }

    function syncDockLayout() {
      const showDockNav = list.length > 1 && !opts.compact;
      const visibleFlags = groups.map((g, i) => (i === 0 ? showDockNav : Array.from(g.children).some(c => !c.hidden)));
      groups.forEach((g, i) => { g.hidden = !visibleFlags[i]; });
      for (let i = 0; i < seps.length; i++) {
        const hasBefore = visibleFlags.slice(0, i + 1).some(Boolean);
        const hasAfter = visibleFlags.slice(i + 1).some(Boolean);
        seps[i].hidden = !(hasBefore && hasAfter && visibleFlags[i]);
      }
    }

    function applyTransform(animate) {
      imgEl.classList.toggle('is-smooth', !!animate && !dragging);
      imgEl.style.transform = 'translate3d(' + tx.toFixed(1) + 'px, ' + ty.toFixed(1) + 'px, 0) scale(' + scale.toFixed(3) + ') rotate(' + rot + 'deg)';
      zoomLabel.textContent = Math.round(scale * 100) + '%';
      const transformed = Math.abs(scale - 1) > 0.02 || (rot % 360) !== 0 || Math.abs(tx) > 1 || Math.abs(ty) > 1;
      btnZoomOut.disabled = scale <= 0.251;
      btnZoomIn.disabled = scale >= 4.99;
      btnFit.classList.toggle('is-active', transformed);
      stage.classList.toggle('is-zoomed', scale > 1.02);
    }

    function resetTransform(instant) {
      scale = 1;
      tx = 0;
      ty = 0;
      rot = 0;
      applyTransform(!instant);
      updateMeta(list[idx]);
    }

    function rotateBy(deltaDeg) {
      rot += deltaDeg;
      applyTransform(true);
      updateMeta(list[idx]);
    }

    function zoomBy(factor, clientX, clientY, animate) {
      const next = Math.max(0.25, Math.min(5, scale * factor));
      if (next === scale) return;
      if (clientX != null && clientY != null) {
        const rect = stage.getBoundingClientRect();
        const cx = clientX - (rect.left + rect.width / 2);
        const cy = clientY - (rect.top + rect.height / 2);
        const ratio = next / scale;
        tx = cx - (cx - tx) * ratio;
        ty = cy - (cy - ty) * ratio;
      }
      scale = next;
      if (scale <= 1.01) { tx = 0; ty = 0; }
      applyTransform(!!animate);
    }

    function toggleDoubleClickZoom(e) {
      if (scale > 1.05) {
        scale = 1; tx = 0; ty = 0;
        applyTransform(true);
      } else {
        let target = 2;
        if (imgEl.naturalWidth && imgEl.clientWidth) {
          const natScale = imgEl.naturalWidth / imgEl.clientWidth;
          if (natScale > 1.2) target = Math.min(4, natScale);
        }
        zoomBy(target / scale, e.clientX, e.clientY, true);
      }
    }

    function preloadAdjacent() {
      [-1, 1].forEach(d => {
        const ni = idx + d;
        if (ni >= 0 && ni < list.length && list[ni].url) {
          const pre = new Image();
          pre.src = list[ni].url;
        }
      });
    }

    function updateMeta(it) {
      if (!it) return;
      const parts = [];
      if (list.length > 1) parts.push((idx + 1) + ' / ' + list.length);
      if (imgEl.naturalWidth > 0) parts.push(imgEl.naturalWidth + ' × ' + imgEl.naturalHeight);
      const normRot = ((rot % 360) + 360) % 360;
      if (normRot !== 0) parts.push(normRot + '°');
      if (it.noteTitle) parts.push('来自：' + it.noteTitle);
      metaEl.textContent = parts.join(' · ');
      dockCountEl.textContent = (idx + 1) + '/' + list.length;
    }

    function renderCurrent() {
      const it = list[idx];
      resetCopyIcon();
      resetTransform(true);
      errEl.hidden = true;
      imgEl.hidden = false;
      imgEl.classList.add('is-loading');
      titleEl.textContent = it.name || (it.isSketch ? '手绘涂鸦' : (it.fileName || '图片预览'));
      updateMeta(it);
      const multi = list.length > 1;
      prevBtn.hidden = !multi;
      nextBtn.hidden = !multi;
      btnSave.hidden = !it.fileName && !it.url;
      btnSystem.hidden = !(isNativeHost() && it.fileName);
      btnSketch.hidden = !(it.isSketch && opts.onEditSketch);
      btnJump.hidden = !(opts.onOpenNote && it.noteId);
      syncDockLayout();
      imgEl.src = it.url;
      preloadAdjacent();
    }

    function go(nextIndex) {
      if (list.length <= 1) return;
      idx = (nextIndex + list.length) % list.length;
      renderCurrent();
    }

    imgEl.onload = () => {
      imgEl.classList.remove('is-loading');
      updateMeta(list[idx]);
    };
    imgEl.onerror = () => {
      imgEl.classList.remove('is-loading');
      imgEl.hidden = true;
      errEl.hidden = false;
    };

    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.15 : 0.87, e.clientX, e.clientY, false);
    }, { passive: false });

    imgEl.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      toggleDoubleClickZoom(e);
    });

    imgEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || scale <= 1.02) return;
      e.preventDefault();
      dragging = true;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      baseTx = tx;
      baseTy = ty;
      imgEl.classList.remove('is-smooth');
      stage.classList.add('is-dragging');
    });

    const onMouseMove = (e) => {
      if (!dragging) return;
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) justDragged = true;
      tx = baseTx + dx;
      ty = baseTy + dy;
      applyTransform(false);
    };
    const onMouseUp = () => {
      if (!dragging) return;
      dragging = false;
      stage.classList.remove('is-dragging');
      if (justDragged) setTimeout(() => { justDragged = false; }, 0);
    };
    const onKeyDown = (e) => {
      if (isolation.trapTab(e)) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); teardown(); return; }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'c') { e.preventDefault(); e.stopPropagation(); copyCurrent(); return; }
        if (k === 's') { e.preventDefault(); e.stopPropagation(); saveCurrent(); return; }
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(idx - 1); return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); go(idx + 1); return; }
      if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(1.25, null, null, true); return; }
      if (e.key === '-') { e.preventDefault(); zoomBy(0.8, null, null, true); return; }
      if (e.key === '0') { e.preventDefault(); resetTransform(false); return; }
      if (e.key === 'r' || e.key === 'R') { e.preventDefault(); rotateBy(e.shiftKey ? -90 : 90); return; }
      if (e.key === 'l' || e.key === 'L') { e.preventDefault(); rotateBy(-90); return; }
    };

    stage.addEventListener('click', (e) => {
      if (e.target === stage && !justDragged) teardown();
    });
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('keydown', onKeyDown, true);

    function teardown() {
      if (!overlay.isConnected) return;
      clearTimeout(copyResetTimer);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('keydown', onKeyDown, true);
      imgEl.src = '';
      overlay.remove();
      isolation.release();
      if (activeOverlay === overlay) {
        activeOverlay = null;
        activeClose = null;
      }
      if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
        prevFocus.focus({ preventScroll: true });
      }
      if (opts.onClose) opts.onClose();
    }

    activeOverlay = overlay;
    activeClose = teardown;
    renderCurrent();
    overlay.focus({ preventScroll: true });
  }

  /* ---------------- 2. 附件 Quick Look（PDF / 音视频 / 文本代码 / CSV / 文件信息） ---------------- */
  function parseCsv(text, sep) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === sep) {
        row.push(field);
        field = '';
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(field);
        field = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
        if (rows.length >= MAX_CSV_ROWS) break;
      } else {
        field += ch;
      }
    }
    if (rows.length < MAX_CSV_ROWS && (field !== '' || row.length > 0)) {
      row.push(field);
      rows.push(row);
    }
    return rows;
  }

  function decodeSmartText(bytes) {
    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      return new TextDecoder('utf-8').decode(bytes.subarray(3));
    }
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
      return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    }
    if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    }
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (e) {
      try { return new TextDecoder('gb18030').decode(bytes); }
      catch (e2) { return new TextDecoder('utf-8', { fatal: false }).decode(bytes); }
    }
  }

  async function fetchTextSnippet(url) {
    if (/^data:/i.test(url)) {
      const comma = url.indexOf(',');
      if (comma < 0) throw new Error('无效的数据地址');
      const header = url.slice(0, comma);
      const body = url.slice(comma + 1);
      if (/;base64/i.test(header)) {
        const bin = atob(body);
        const cap = Math.min(bin.length, MAX_TEXT_PREVIEW_BYTES);
        const bytes = new Uint8Array(cap);
        for (let i = 0; i < cap; i++) bytes[i] = bin.charCodeAt(i);
        return {
          text: decodeSmartText(bytes),
          truncated: bin.length > MAX_TEXT_PREVIEW_BYTES,
          totalBytes: bin.length,
        };
      }
      const decoded = decodeURIComponent(body);
      return { text: decoded.slice(0, MAX_TEXT_PREVIEW_BYTES), truncated: decoded.length > MAX_TEXT_PREVIEW_BYTES, totalBytes: decoded.length };
    }

    const res = await fetch(url, {
      headers: { Range: 'bytes=0-' + (MAX_TEXT_PREVIEW_BYTES - 1) },
      cache: 'no-store',
    });
    if (!res.ok && res.status !== 206) throw new Error('文件读取失败（HTTP ' + res.status + '）');
    let totalBytes = 0;
    const cr = res.headers.get('Content-Range') || '';
    const cm = cr.match(/\/(\d+)$/);
    if (cm) totalBytes = Number(cm[1]) || 0;
    else totalBytes = Number(res.headers.get('Content-Length')) || 0;

    const buf = await res.arrayBuffer();
    const truncated = (totalBytes > buf.byteLength) || (buf.byteLength > MAX_TEXT_PREVIEW_BYTES);
    const bytes = new Uint8Array(buf.byteLength > MAX_TEXT_PREVIEW_BYTES ? buf.slice(0, MAX_TEXT_PREVIEW_BYTES) : buf);
    return { text: decodeSmartText(bytes), truncated, totalBytes: totalBytes || buf.byteLength };
  }

  function buildCodeView(text, wrap) {
    const pre = h('pre', { class: 'ql-code' + (wrap ? ' is-wrap' : '') });
    const lines = text.split(/\r?\n/);
    const frag = document.createDocumentFragment();
    for (let i = 0; i < lines.length; i++) {
      frag.appendChild(h('div', { class: 'ql-code-line' },
        h('span', { class: 'ql-ln', text: String(i + 1) }),
        h('span', { class: 'ql-lt', text: lines[i] || ' ' })
      ));
    }
    pre.appendChild(frag);
    return pre;
  }

  function buildCsvTable(rows) {
    if (!rows.length) return h('div', { class: 'ql-empty', text: '空表格文件' });
    const maxCols = Math.min(60, rows.reduce((m, r) => Math.max(m, r.length), 0));
    const table = h('table', { class: 'ql-csv-table' });
    const thead = h('thead');
    const headRow = h('tr');
    for (let c = 0; c < maxCols; c++) headRow.appendChild(h('th', { text: rows[0][c] || '' }));
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = h('tbody');
    const frag = document.createDocumentFragment();
    for (let r = 1; r < rows.length; r++) {
      const tr = h('tr');
      for (let c = 0; c < maxCols; c++) tr.appendChild(h('td', { text: rows[r][c] || '' }));
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
    table.appendChild(tbody);
    return h('div', { class: 'ql-csv-wrap' }, table);
  }

  function openAttachment(item, opts) {
    if (!item) return;
    close();
    opts = opts || {};

    const name = item.name || item.fileName || '附件';
    const rawExt = item.ext || (name.includes('.') ? name.split('.').pop() : '');
    const info = classifyExt(rawExt);
    const url = item.url || '';
    const safeUrl = isSafeMediaUrl(url);
    const prevFocus = document.activeElement;
    const mediaEls = [];

    const overlay = h('div', {
      class: 'mv-overlay mv-ql-back',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': '附件预览：' + name,
      tabindex: -1,
    });

    const isWideModal = info.category === 'pdf' || info.category === 'video' || info.category === 'csv' || info.category === 'json' || info.category === 'text' || info.category === 'code';
    const isInfoFallback = !isWideModal && !(info.category === 'audio' && safeUrl);
    const sheet = h('div', { class: 'ql-sheet' + (isWideModal ? ' is-wide' : ' is-compact') });

    const subParts = [info.label];
    if (item.size) subParts.push(fmtBytes(item.size));
    if (item.noteTitle) subParts.push('来自：' + item.noteTitle);

    const headActions = h('div', { class: 'ql-actions' });
    if (!isInfoFallback && (item.fileName || url)) {
      headActions.appendChild(h('button', {
        type: 'button', class: 'tb-btn small', html: icon('download'), 'aria-label': '另存为', 'data-tip': '另存为…',
        onclick: () => saveMediaAs({ fileName: item.fileName, name, url }),
      }));
    }
    if (!isInfoFallback && (hasBridge() || isNativeHost()) && (item.fileName || url)) {
      headActions.appendChild(h('button', {
        type: 'button', class: 'tb-btn small', html: icon('external'), 'aria-label': '用系统默认程序打开', 'data-tip': '用系统默认程序打开',
        onclick: () => openMediaFile(item.fileName, name, url),
      }));
    }
    if (isNativeHost() && item.fileName) {
      headActions.appendChild(h('button', {
        type: 'button', class: 'tb-btn small', html: icon('folder'), 'aria-label': '在文件夹中显示', 'data-tip': '在文件夹中显示',
        onclick: () => revealMediaFile(item.fileName, name),
      }));
    }
    if (opts.onOpenNote && item.noteId) {
      headActions.appendChild(h('button', {
        type: 'button', class: 'tb-btn small', html: icon('note'), 'aria-label': '查看所在备忘录', 'data-tip': '查看所在备忘录',
        onclick: () => { teardown(); opts.onOpenNote(item.noteId); },
      }));
    }
    headActions.appendChild(h('button', {
      type: 'button', class: 'tb-btn small', html: icon('x'), 'aria-label': '关闭预览', 'data-tip': '关闭 (Esc)',
      onclick: () => teardown(),
    }));

    const header = h('header', { class: 'ql-head' },
      h('div', { class: 'att-badge ' + info.badgeClass, text: info.ext.slice(0, 4).toUpperCase() }),
      h('div', { class: 'ql-title-wrap' },
        h('div', { class: 'ql-title', text: name }),
        h('div', { class: 'ql-sub', text: subParts.join(' · ') })
      ),
      headActions
    );

    const body = h('div', { class: 'ql-body' });

    if (info.category === 'pdf' && safeUrl) {
      const frame = h('iframe', { class: 'ql-pdf-frame', src: url, title: name });
      mediaEls.push(frame);
      body.classList.add('is-flush');
      body.appendChild(frame);
    } else if (info.category === 'video' && safeUrl) {
      const video = h('video', { class: 'ql-video', controls: 'controls', playsinline: 'playsinline', preload: 'metadata', src: url });
      mediaEls.push(video);
      body.classList.add('is-media');
      body.appendChild(video);
    } else if (info.category === 'audio' && safeUrl) {
      const audio = h('audio', { class: 'ql-audio', controls: 'controls', preload: 'metadata', src: url });
      mediaEls.push(audio);
      body.classList.add('is-center');
      body.appendChild(h('div', { class: 'ql-audio-stage' },
        h('div', { class: 'ql-big-badge att-badge ' + info.badgeClass, text: info.ext.slice(0, 4).toUpperCase() }),
        h('div', { class: 'ql-info-name', text: name }),
        h('div', { class: 'ql-info-sub', text: subParts.join(' · ') }),
        audio
      ));
    } else if ((info.category === 'csv' || info.category === 'json' || info.category === 'text' || info.category === 'code') && safeUrl) {
      body.classList.add('is-text');
      const loading = h('div', { class: 'ql-empty', text: '正在加载文件内容…' });
      body.appendChild(loading);
      fetchTextSnippet(url).then(({ text, truncated, totalBytes }) => {
        if (!overlay.isConnected) return;
        body.replaceChildren();
        const subBar = h('div', { class: 'ql-text-bar' });
        const contentHost = h('div', { class: 'ql-text-host' });

        let currentText = text;
        let mode = info.category === 'csv' ? 'table' : (info.category === 'json' ? 'pretty' : 'code');
        let wrap = info.category === 'text';

        let prettyJson = null;
        if (info.category === 'json') {
          try { prettyJson = JSON.stringify(JSON.parse(text), null, 2); } catch (e) { mode = 'code'; }
        }
        const csvSep = info.ext === 'tsv' ? '\t' : ',';
        let csvRows = null;
        if (info.category === 'csv') {
          csvRows = parseCsv(text, csvSep);
        }

        const renderTextView = () => {
          contentHost.replaceChildren();
          wrapBtn.hidden = mode === 'table';
          if (mode === 'table' && csvRows) {
            contentHost.appendChild(buildCsvTable(csvRows));
          } else {
            const shown = (mode === 'pretty' && prettyJson != null) ? prettyJson : text;
            currentText = shown;
            contentHost.appendChild(buildCodeView(shown, wrap));
          }
        };

        if (info.category === 'csv' && csvRows) {
          const toggleBtn = h('button', {
            type: 'button', class: 'pill-btn', text: '切换源码',
            onclick: () => {
              mode = mode === 'table' ? 'code' : 'table';
              toggleBtn.textContent = mode === 'table' ? '切换源码' : '切换表格';
              renderTextView();
            },
          });
          subBar.appendChild(toggleBtn);
        } else if (info.category === 'json' && prettyJson != null) {
          const toggleBtn = h('button', {
            type: 'button', class: 'pill-btn', text: '查看原文',
            onclick: () => {
              mode = mode === 'pretty' ? 'code' : 'pretty';
              toggleBtn.textContent = mode === 'pretty' ? '查看原文' : '格式化 JSON';
              renderTextView();
            },
          });
          subBar.appendChild(toggleBtn);
        }

        const wrapBtn = h('button', {
          type: 'button', class: 'pill-btn' + (wrap ? ' active' : ''), text: wrap ? '取消换行' : '自动换行',
          onclick: () => {
            wrap = !wrap;
            wrapBtn.textContent = wrap ? '取消换行' : '自动换行';
            wrapBtn.classList.toggle('active', wrap);
            if (mode !== 'table') renderTextView();
          },
        });
        const copyBtn = h('button', {
          type: 'button', class: 'pill-btn', text: '复制文本',
          onclick: async () => {
            try {
              await navigator.clipboard.writeText(currentText);
              UI.toast('已复制文件内容');
            } catch (e) { UI.toast('复制失败'); }
          },
        });
        subBar.append(wrapBtn, copyBtn);
        if (truncated) {
          subBar.appendChild(h('span', {
            class: 'ql-trunc-note',
            text: '仅预览前 512 KB（共 ' + fmtBytes(totalBytes) + '），完整查看请点右上角「系统打开」',
          }));
        }
        body.append(subBar, contentHost);
        renderTextView();
      }).catch((err) => {
        if (!overlay.isConnected) return;
        body.replaceChildren(h('div', { class: 'ql-empty', text: '无法在线预览：' + (err && err.message ? err.message : '读取失败') }));
      });
    } else {
      body.classList.add('is-center');
      const card = h('div', { class: 'ql-info-card' },
        h('div', { class: 'ql-big-badge att-badge ' + info.badgeClass, text: info.ext.slice(0, 4).toUpperCase() }),
        h('div', { class: 'ql-info-name', text: name }),
        h('div', { class: 'ql-info-sub', text: subParts.join(' · ') }),
        h('div', { class: 'ql-info-hint', text: '该格式暂不支持应用内直接渲染，可使用系统默认程序打开或另存为。' }),
        h('div', { class: 'ql-info-btns' },
          h('button', {
            type: 'button', class: 'primary-btn', text: '用系统默认程序打开',
            onclick: () => openMediaFile(item.fileName, name, url),
          }),
          h('button', {
            type: 'button', class: 'pill-btn', text: '另存为…',
            onclick: () => saveMediaAs({ fileName: item.fileName, name, url }),
          })
        )
      );
      body.appendChild(card);
    }

    sheet.append(header, body);
    overlay.appendChild(sheet);
    document.body.appendChild(overlay);
    const isolation = acquireOverlayIsolation(overlay);

    const onKeyDown = (e) => {
      if (isolation.trapTab(e)) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); teardown(); }
    };
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) teardown();
    });
    document.addEventListener('keydown', onKeyDown, true);

    function teardown() {
      if (!overlay.isConnected) return;
      document.removeEventListener('keydown', onKeyDown, true);
      for (const m of mediaEls) {
        try {
          if (m.tagName === 'VIDEO' || m.tagName === 'AUDIO') { m.pause(); m.removeAttribute('src'); m.load(); }
          else if (m.tagName === 'IFRAME') { m.src = 'about:blank'; }
        } catch (e) { }
      }
      overlay.remove();
      isolation.release();
      if (activeOverlay === overlay) {
        activeOverlay = null;
        activeClose = null;
      }
      if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
        prevFocus.focus({ preventScroll: true });
      }
      if (opts.onClose) opts.onClose();
    }

    activeOverlay = overlay;
    activeClose = teardown;
    overlay.focus({ preventScroll: true });
  }

  return {
    configureHost,
    classifyExt,
    isSafeMediaUrl,
    attachImageFallback,
    copyImageToClipboard,
    openMediaFile,
    revealMediaFile,
    saveMediaAs,
    openImage,
    openAttachment,
    close,
    isOpen,
  };
})();
