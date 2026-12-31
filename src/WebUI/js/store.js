/* 备忘录 v2 · 数据存储、原生桥接、AES-256 加密与智能文件夹引擎 */
'use strict';

const Bridge = (function () {
  const isWV2 = !!(window.chrome && window.chrome.webview);
  let seq = 1;
  const pending = new Map();

  // Interactive dialogs and long-running file transfers should not time out prematurely.
  const NO_TIMEOUT_CMDS = new Set([
    'pickImages', 'pickFiles', 'importAppleNotes', 'importMarkdown',
    'exportFile', 'changeDataFolder', 'openMediaFile', 'revealMediaFile', 'saveMediaAs',
    'saveMedia', 'saveFile', 'prepareFolderMedia', 'finishFolderMedia', 'cleanupOrphanMedia', 'retireDesktopDraft',
    'downloadUpdate', 'installUpdate', 'print',
  ]);
  const DEFAULT_TIMEOUT_MS = 30000;

  if (isWV2) {
    window.chrome.webview.addEventListener('message', (ev) => {
      const msg = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
      if (msg && msg.reqId && pending.has(msg.reqId)) {
        const entry = pending.get(msg.reqId);
        pending.delete(msg.reqId);
        if (entry.timer) clearTimeout(entry.timer);
        if (entry.stallTimer) clearTimeout(entry.stallTimer);
        if (entry.dismiss) entry.dismiss();
        if (msg.ok === false) entry.reject(new Error(msg.error || 'Host error'));
        else entry.resolve(msg.data);
      } else if (msg && msg.event && window.onHostEvent) {
        window.onHostEvent(msg.event, msg.data);
      }
    });
  }

  function call(cmd, payload, opts) {
    if (isWV2) {
      return new Promise((resolve, reject) => {
        const reqId = seq++;
        const timeoutMs = (opts && typeof opts.timeoutMs === 'number')
          ? opts.timeoutMs
          : (NO_TIMEOUT_CMDS.has(cmd) ? 0 : DEFAULT_TIMEOUT_MS);
        const timer = timeoutMs > 0 ? setTimeout(() => {
          if (!pending.has(reqId)) return;
          // A timeout is not a cancellation. Keep the write queue blocked until the host
          // confirms whether this snapshot (possibly a password change) was committed.
          if (cmd === 'saveStore') {
            const entry = pending.get(reqId);
            entry.dismiss = UI.toast('尚未收到保存确认，正在等待磁盘写入完成。请勿强制退出。', { ms: 8000 });
            // 再等 4 分钟仍无回复，就明确报错。队列继续保持阻塞，避免不同密码的快照交错写入。
            entry.stallTimer = setTimeout(() => {
              if (!pending.has(reqId)) return;
              if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                try { window.dispatchEvent(new CustomEvent('memo:save-stalled')); } catch (e) { }
              }
              UI.toast('保存长时间没有完成，后续修改无法写入磁盘。请复制重要内容后重启备忘录。', { type: 'error', ms: 15000 });
            }, 240000);
            return;
          }
          pending.delete(reqId);
          reject(new Error('宿主响应超时 (' + cmd + ')'));
        }, timeoutMs) : null;
        pending.set(reqId, { resolve, reject, timer });
        try {
          window.chrome.webview.postMessage(JSON.stringify({ reqId, cmd, payload: payload || {} }));
        } catch (err) {
          pending.delete(reqId);
          if (timer) clearTimeout(timer);
          reject(err);
        }
      });
    }
    return fallbackCall(cmd, payload || {});
  }

  // 浏览器环境兜底（用于独立调试预览与端到端测试）
  async function fallbackCall(cmd, p) {
    const LS_KEY = 'memo_v2_store';
    const LS_BACKUP = LS_KEY + '_backup';
    if (cmd === 'loadStore') {
      return { storeJson: localStorage.getItem(p.backup ? LS_BACKUP : LS_KEY), migratedNotes: [], dataPath: '浏览器本地存储 (LocalStorage)' };
    }
    if (cmd === 'saveStore') {
      const previous = localStorage.getItem(LS_KEY);
      try {
        localStorage.setItem(LS_KEY, p.json);
      } catch (e) {
        if (p.preserveBackup || e.name !== 'QuotaExceededError' || localStorage.getItem(LS_BACKUP) === null) throw e;
        localStorage.removeItem(LS_BACKUP);
        localStorage.setItem(LS_KEY, p.json);
      }
      if (!p.preserveBackup && previous !== null) {
        try {
          if (p.secureBackup) localStorage.removeItem(LS_BACKUP);
          localStorage.setItem(LS_BACKUP, p.secureBackup ? p.json : previous);
        } catch (e) {
          if (p.secureBackup || e.name !== 'QuotaExceededError') return { ok: true, backupWarning: true };
        }
      }
      return { ok: true };
    }
    if (cmd === 'saveMedia') {
      const url = 'data:image/' + (p.ext === 'jpg' ? 'jpeg' : p.ext) + ';base64,' + p.base64;
      return { fileName: uid() + '.' + p.ext, url };
    }
    if (cmd === 'pickImages') {
      return new Promise((resolve) => {
        const inp = h('input', { type: 'file', accept: 'image/*', multiple: true });
        inp.onchange = async () => {
          const out = [];
          for (const f of Array.from(inp.files || [])) {
            const dataUrl = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
            out.push({ fileName: f.name, url: dataUrl });
          }
          resolve(out);
        };
        inp.oncancel = () => resolve([]);
        inp.click();
      });
    }
    if (cmd === 'pickFiles') {
      return new Promise((resolve) => {
        const inp = h('input', { type: 'file', multiple: true });
        inp.onchange = async () => {
          const out = [];
          for (const f of Array.from(inp.files || [])) {
            const dataUrl = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
            const ext = (f.name.split('.').pop() || 'bin').toLowerCase();
            out.push({ fileName: f.name, origName: f.name, size: f.size, ext, url: dataUrl });
          }
          resolve(out);
        };
        inp.oncancel = () => resolve([]);
        inp.click();
      });
    }
    if (cmd === 'saveFile') {
      const ext = ((p.origName || '').split('.').pop() || 'bin').toLowerCase();
      const mime = ext === 'pdf' ? 'application/pdf' : 'application/octet-stream';
      return { fileName: p.origName || ('file.' + ext), origName: p.origName || 'file', size: Math.round((p.base64 || '').length * 0.75), ext, url: 'data:' + mime + ';base64,' + p.base64 };
    }
    if (cmd === 'fetchUrlMeta') {
      let host = p.url || '';
      try { host = new URL(p.url).hostname; } catch (e) { }
      return { url: p.url, title: host, desc: '', host };
    }
    if (cmd === 'readMediaDataUris') return {};
    if (cmd === 'cleanupOrphanMedia') return { deletedCount: 0, freedBytes: 0 };
    if (cmd === 'importAppleNotes' || cmd === 'importMarkdown') {
      return new Promise((resolve) => {
        const inp = h('input', { type: 'file', accept: '.md,.markdown,.html,.htm,.txt,.rtf', multiple: true });
        inp.onchange = async () => {
          const out = [];
          for (const f of Array.from(inp.files || [])) {
            const ext = (f.name.split('.').pop() || 'txt').toLowerCase();
            const fmt = (ext === 'html' || ext === 'htm') ? 'html' : (ext === 'md' || ext === 'markdown') ? 'md' : 'txt';
            out.push({ name: f.name.replace(/\.[^.]+$/, ''), format: fmt, content: await f.text(), folders: [], created: f.lastModified || Date.now(), modified: f.lastModified || Date.now(), extraAttachments: [] });
          }
          resolve(out);
        };
        inp.oncancel = () => resolve([]);
        inp.click();
      });
    }
    if (cmd === 'copyMediaImage') return { native: false };
    if (cmd === 'openMediaFile' || cmd === 'revealMediaFile') { UI.toast('桌面版可直接打开或定位本地附件'); return {}; }
    if (cmd === 'saveMediaAs') {
      if (p.url) {
        const a = h('a', { href: p.url, download: p.name || p.fileName || 'attachment' });
        document.body.appendChild(a); a.click(); a.remove();
        return { saved: true, path: p.name || p.fileName || 'attachment' };
      }
      UI.toast('桌面版可直接另存为本地附件');
      return { saved: false };
    }
    if (cmd === 'setTrayConfig') return { hotkeyActive: true, hotkeySpec: p.hotkey || 'ctrl+alt+n' };
    if (cmd === 'openQuickNote') return {};
    if (cmd === 'exportFile') {
      const blob = new Blob([p.content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: p.defaultName || '备忘录.md' });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return { saved: true, path: p.defaultName };
    }
    if (cmd === 'openExternal') { window.open(p.url, '_blank', 'noopener'); return {}; }
    if (cmd === 'openDataFolder') { UI.toast('桌面版可打开本地数据目录'); return {}; }
    if (cmd === 'setTheme') return {};
    if (cmd === 'print') { window.print(); return {}; }
    return {};
  }

  return { isWV2, call };
})();

/* ---------------- AES-256-GCM 密码学模块（向后兼容旧版 120k 与无 AAD 密文） ---------------- */
const CryptoBox = (function () {
  const LEGACY_ITERATIONS = 120000;
  const CURRENT_ITERATIONS = 600000;

  function b64(buf) {
    const bytes = new Uint8Array(buf);
    const parts = [];
    for (let i = 0; i < bytes.length; i += 32768) {
      parts.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
    }
    return btoa(parts.join(''));
  }
  const unb64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));
  const enc = new TextEncoder(), dec = new TextDecoder();

  async function deriveWrappingKey(password, saltBytes, iterations) {
    const iters = Math.max(LEGACY_ITERATIONS, Number(iterations) || LEGACY_ITERATIONS);
    const keyMat = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: saltBytes, iterations: iters, hash: 'SHA-256' },
      keyMat,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function createVault(password, hint) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const rawVault = crypto.getRandomValues(new Uint8Array(32));
    try {
      const wrapKey = await deriveWrappingKey(password, salt, CURRENT_ITERATIONS);
      const wrapped = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, rawVault);
      const vaultKey = await crypto.subtle.importKey('raw', rawVault, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
      return {
        config: { salt: b64(salt), iv: b64(iv), wrapped: b64(wrapped), hint: hint || '', iterations: CURRENT_ITERATIONS },
        vaultKey,
      };
    } finally {
      rawVault.fill(0);
    }
  }

  async function unlockVault(password, config) {
    const iterations = Number(config && config.iterations) || LEGACY_ITERATIONS;
    const wrapKey = await deriveWrappingKey(password, unb64(config.salt), iterations);
    const rawBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(config.iv) }, wrapKey, unb64(config.wrapped));
    const rawBytes = new Uint8Array(rawBuf);
    try {
      return await crypto.subtle.importKey('raw', rawBytes, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
    } finally {
      rawBytes.fill(0);
    }
  }

  async function rewrapVault(vaultKey, newPassword, newHint) {
    const rawBuf = await crypto.subtle.exportKey('raw', vaultKey);
    const rawBytes = new Uint8Array(rawBuf);
    try {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const wrapKey = await deriveWrappingKey(newPassword, salt, CURRENT_ITERATIONS);
      const wrapped = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, rawBytes);
      return { salt: b64(salt), iv: b64(iv), wrapped: b64(wrapped), hint: newHint || '', iterations: CURRENT_ITERATIONS };
    } finally {
      rawBytes.fill(0);
    }
  }

  async function encryptText(vaultKey, plainStr, aad) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const algo = aad ? { name: 'AES-GCM', iv, additionalData: enc.encode(String(aad)) } : { name: 'AES-GCM', iv };
    const ct = await crypto.subtle.encrypt(algo, vaultKey, enc.encode(plainStr));
    const pack = { iv: b64(iv), ct: b64(ct) };
    if (aad) pack.v = 2;
    return pack;
  }

  async function decryptText(vaultKey, pack, aad) {
    const iv = unb64(pack.iv);
    const ct = unb64(pack.ct);
    const useAad = pack && pack.v === 2 && aad;
    const algo = useAad ? { name: 'AES-GCM', iv, additionalData: enc.encode(String(aad)) } : { name: 'AES-GCM', iv };
    const pt = await crypto.subtle.decrypt(algo, vaultKey, ct);
    return dec.decode(pt);
  }

  return { createVault, unlockVault, rewrapVault, encryptText, decryptText, LEGACY_ITERATIONS, CURRENT_ITERATIONS };
})();

/* ---------------- Store（带存储接口抽象、O(1) 索引与脏标记增量加密） ---------------- */
const Store = (function () {
  const TRASH_TTL = 30 * 86400 * 1000;
  const AUTO_SAVE_DEBOUNCE_MS = 700;

  let adapter = {
    load: (backup) => Bridge.call('loadStore', { backup: !!backup }),
    save: (payload) => Bridge.call('saveStore', payload),
  };

  let data = null;
  let dataPath = '';
  let appVersion = '';
  let sessionVaultKey = null;
  const sessionHtml = new Map(); // noteId -> decrypted html in RAM
  const pendingEncryptedEdits = new Map(); // noteId -> latest encryption completion
  const noteById = new Map();
  const folderById = new Map();
  const smartFolderById = new Map();
  const vaultCipherCache = new Map(); // rootFolderId -> { plainJson, vault }
  let saveQueue = Promise.resolve();
  let saveGeneration = 0;
  let privacyRevision = 0;
  let savedPrivacyRevision = 0;
  // 隐私变更已提交，但宿主没能删掉旧的明文副本（store.json 等）。之后每次保存都带 secureBackup 重试，直到成功。
  let legacyCleanupPending = false;
  let mediaSyncDirty = true;
  let locking = null;
  let idleTimer = null;
  let lastIdleResetAt = 0;

  const DEFAULT_SETTINGS = {
    theme: 'system',
    themeStyle: 'pure-white',
    accentColor: 'sage',
    sortBy: 'edited',
    sortDir: 'desc',
    groupByDate: true,
    newNoteStart: 'h1',
    autoSortChecklist: true,
    defaultPaper: 'none',
    mathMode: 'suggest',
    autoLockMinutes: 15,
    sidebarWidth: 224,
    listWidth: 296,
    sidebarCollapsed: false,
    viewMode: 'list',
    closeToTray: true,
    quickNoteHotkey: 'ctrl+alt+n',
    desktopNoteEnabled: true,
    desktopNoteId: null,
    desktopStickyIds: [],
    desktopStickyPinned: false,
    desktopPendingColor: 'auto',
    themeSyncVersion: 2,
    editorFontSize: 15.5,
    editorWidth: 'standard',
    listCollapsed: false,
    lastNav: null,
    lastNoteId: null,
  };

  function rebuildIndexes() {
    noteById.clear();
    folderById.clear();
    smartFolderById.clear();
    if (!data) return;
    for (const n of data.notes || []) noteById.set(n.id, n);
    for (const f of data.folders || []) folderById.set(f.id, f);
    for (const sf of data.smartFolders || []) smartFolderById.set(sf.id, sf);
  }

  function makeInitialStore() {
    const now = Date.now();
    const welcomeHtml = [
      '<h1>欢迎使用备忘录</h1>',
      '<div>笔记和附件保存在你的电脑上。无需注册，离线也能记录、整理和搜索。 #使用指南</div>',
      '<h2>常用功能速览</h2>',
      '<ul class="checklist">',
      '<li data-checked="true">点击圆圈勾选待办事项（已勾选项可自动沉底）</li>',
      '<li data-checked="false">选中文字点击上方 <b>Aa</b> 试试五色双色调高亮：<mark class="hl-orange">重点账号</mark>、<mark class="hl-mint">灵感闪现</mark>、<mark class="hl-purple">待跟进</mark></li>',
      '<li data-checked="false">把鼠标移到标题左侧箭头，可一键折叠或展开整个章节</li>',
      '<li data-checked="false">输入 <b>&gt;&gt;</b> 可快速链接到其他备忘录或本篇章节</li>',
      '<li data-checked="false">单篇加锁会加密正文，标题仍可见。需要保护附件时，使用加密文件夹。</li>',
      '</ul>',
      '<h2>数学备忘录示例</h2>',
      '<div>月费 = 28</div>',
      '<div>年付参考：月费 * 12 * 0.85 = <span class="math-res">285.6</span></div>',
    ].join('');
    const note = buildNoteFromHtml({
      id: uid(),
      folderId: 'notes',
      html: welcomeHtml,
      created: now,
      modified: now,
    });
    return {
      version: 2,
      folders: [
        { id: 'notes', name: '备忘录', parentId: null, system: true, sortBy: null, sortDir: null, collapsed: false },
      ],
      smartFolders: [],
      notes: [note],
      lockConfig: null,
      settings: Object.assign({}, DEFAULT_SETTINGS),
    };
  }

  // Single-pass DOM parsing: reuses the parsed <template> for both metadata and text extraction.
  function domToTagText(root) {
    let out = '';
    const walk = (node) => {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) { out += c.nodeValue; continue; }
        if (c.nodeType !== 1) continue;
        if (c.classList && (c.classList.contains('mono') || c.classList.contains('att-card') || c.classList.contains('link-card') || c.classList.contains('sec-fold-gutter') || c.classList.contains('math-res'))) {
          out += '\n';
          continue;
        }
        if (c.tagName === 'CODE' || c.tagName === 'PRE') { out += ' '; continue; }
        if (c.tagName === 'BR') { out += '\n'; continue; }
        const isBlock = /^(DIV|P|H[1-6]|LI|TR|BLOCKQUOTE|HR)$/.test(c.tagName);
        if (isBlock && out && !out.endsWith('\n')) out += '\n';
        walk(c);
        if (isBlock && !out.endsWith('\n')) out += '\n';
      }
    };
    walk(root);
    return out;
  }

  function analyzeHtml(html) {
    const t = document.createElement('template');
    t.innerHTML = html || '';
    const text = domToText(t.content);
    const tp = titleAndPreview(text);
    const tags = extractTags(domToTagText(t.content));
    const checkItems = $$('ul.checklist > li', t.content);
    const hasChecklist = checkItems.length > 0;
    const todoTotal = checkItems.length;
    const todoDone = checkItems.filter(li => li.getAttribute('data-checked') === 'true').length;
    const hasUnchecked = todoDone < todoTotal;

    const attachments = [];
    const noteLinksSet = new Set();
    $$('img', t.content).forEach(im => {
      const src = im.getAttribute('src') || '';
      const rawFn = im.getAttribute('data-file') || (src.startsWith('https://media.memo/') ? src.slice('https://media.memo/'.length) : '');
      const fn = MEDIA_NAME_RE.test(rawFn) ? rawFn : '';
      const isSketch = im.hasAttribute('data-sketch') || fn.startsWith('sketch_');
      attachments.push({ kind: isSketch ? 'sketch' : 'image', url: src, fileName: fn, name: isSketch ? '手绘涂鸦' : (fn || '图片') });
    });
    $$('.att-card', t.content).forEach(card => {
      const ext = (card.getAttribute('data-ext') || '').toLowerCase();
      attachments.push({
        kind: ext === 'pdf' ? 'pdf' : 'file',
        url: card.getAttribute('data-url') || '',
        fileName: card.getAttribute('data-file') || '',
        name: card.getAttribute('data-name') || '附件',
        size: Number(card.getAttribute('data-size')) || 0,
        ext,
      });
    });
    $$('.link-card', t.content).forEach(lc => {
      const u = lc.getAttribute('data-url') || '';
      if (u) attachments.push({
        kind: 'link',
        url: u,
        name: lc.getAttribute('data-title') || u,
        desc: lc.getAttribute('data-desc') || '',
        host: lc.getAttribute('data-host') || '',
      });
    });
    $$('a[href]', t.content).forEach(a => {
      const href = a.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href)) {
        attachments.push({ kind: 'link', url: href, name: a.textContent.trim() || href, desc: '', host: '' });
      } else if (a.classList.contains('note-link') || /^#note:/.test(href)) {
        const nid = a.getAttribute('data-note-id') || href.replace(/^#note:/, '');
        if (nid) noteLinksSet.add(nid);
      }
    });

    const firstImg = $('img', t.content);
    const hasAttachment = attachments.length > 0 || !!$('table', t.content);
    const thumb = firstImg ? (firstImg.getAttribute('src') || null) : null;
    return {
      title: tp.title || '新备忘录',
      preview: tp.preview || '无附加文本',
      plain: text,
      tags,
      noteLinks: Array.from(noteLinksSet),
      attachments,
      hasChecklist,
      hasUnchecked,
      todoTotal,
      todoDone,
      hasAttachment,
      thumb,
    };
  }

  function buildNoteFromHtml(base) {
    const meta = analyzeHtml(base.html || '');
    return Object.assign({
      id: uid(),
      folderId: 'notes',
      html: '',
      paper: 'none',
      pinned: false,
      locked: false,
      enc: null,
      created: Date.now(),
      modified: Date.now(),
      deletedAt: null,
    }, base, meta);
  }

  const autoSave = debounce(() => persistNow(), AUTO_SAVE_DEBOUNCE_MS);
  function saveDebounced() {
    saveGeneration++;
    if (saveStatus !== 'saving') notifySaveStatus('saving', null);
    autoSave();
  }

  function protectionRoot(folderId, foldersMap) {
    let root = null;
    let folder = foldersMap.get(folderId);
    const visited = new Set();
    while (folder && !visited.has(folder.id)) {
      if (folder.protected) root = folder;
      visited.add(folder.id);
      folder = foldersMap.get(folder.parentId);
    }
    return root;
  }

  function folderProtection(id) {
    return protectionRoot(id, folderById);
  }
  function isFolderProtected(id) { return !!folderProtection(id); }
  function isFolderSealed(id) {
    const root = folderProtection(id);
    return !!(root && root.vault);
  }
  function requireOpenFolder(id) {
    if (isFolderSealed(id)) throw new Error('请先解锁文件夹。');
  }

  // Only the outermost protected folder is visible on disk.
  // Unmodified protected folders reuse their cached ciphertext to avoid re-encrypting the entire vault on every save.
  async function writeSnapshot(generation, passwordChange) {
    if (!data) return;
    if (passwordChange && passwordChange.previous !== data.lockConfig) {
      throw new Error('密码已变更，请重新确认。');
    }
    const revision = privacyRevision;
    const secureBackup = !!passwordChange || revision > savedPrivacyRevision || legacyCleanupPending;
    const forceMediaSync = mediaSyncDirty || secureBackup;
    const owners = new Map();
    const groups = new Map();

    for (const folder of data.folders) {
      const owner = protectionRoot(folder.id, folderById);
      if (!owner) continue;
      owners.set(folder.id, owner);
      if (owner.vault) continue;
      if (!groups.has(owner.id)) groups.set(owner.id, { rootId: owner.id, folders: [], notes: [] });
      groups.get(owner.id).folders.push(folder);
    }

    const diskNotes = [];
    for (const note of data.notes) {
      const owner = owners.get(note.folderId);
      if (!owner) {
        diskNotes.push(note);
        continue;
      }
      if (owner.vault) throw new Error('文件夹已锁定，无法写入新内容。');
      groups.get(owner.id).notes.push(note);
    }

    // 后面要 await 加密和附件准备，期间界面仍可修改 data。在第一次 await 之前同步定格要写盘的内容，
    // 否则中途移进加锁文件夹的笔记会以明文写进公开部分。
    const key = sessionVaultKey;
    const plan = [];
    for (const folder of data.folders) {
      const owner = owners.get(folder.id);
      if (owner && owner !== folder) continue;
      if (!owner || owner.vault) {
        plan.push({ folder: JSON.parse(JSON.stringify(folder)) });
        continue;
      }
      if (!key) throw new Error('请先解锁文件夹。');
      plan.push({
        folder: { id: folder.id, name: folder.name, parentId: folder.parentId, system: !!folder.system },
        plainJson: JSON.stringify(groups.get(folder.id)),
      });
    }
    // 笔记用浅拷贝：字段都是整体替换的，history 另拷一份。保留 enc 对象引用，FolderMedia 按它缓存解密结果。
    const copyNote = n => ({ ...n, history: Array.isArray(n.history) ? n.history.slice() : n.history });
    const frozenNotes = diskNotes.map(copyNote);
    const frozenPrivateNotes = Array.from(groups.values()).flatMap(g => g.notes.map(copyNote));
    const frozenRest = JSON.parse(JSON.stringify({
      version: data.version || 2,
      smartFolders: data.smartFolders,
      lockConfig: passwordChange ? passwordChange.config : data.lockConfig,
      settings: data.settings,
    }));

    const diskFolders = [];
    for (const { folder, plainJson } of plan) {
      if (!plainJson) {
        diskFolders.push(folder);
        continue;
      }
      const cached = vaultCipherCache.get(folder.id);
      let vault;
      if (cached && cached.key === key && cached.plainJson === plainJson) {
        vault = cached.vault;
      } else {
        vault = await CryptoBox.encryptText(key, plainJson, 'folder:' + folder.id);
        vaultCipherCache.set(folder.id, { key, plainJson, vault });
      }
      diskFolders.push({ ...folder, protected: true, vault });
    }

    const disk = {
      version: frozenRest.version,
      folders: diskFolders,
      smartFolders: frozenRest.smartFolders,
      notes: frozenNotes,
      lockConfig: frozenRest.lockConfig,
      settings: frozenRest.settings,
    };

    const finalizeMedia = key && forceMediaSync
      ? await FolderMedia.prepare(frozenPrivateNotes, frozenNotes, key, secureBackup)
      : null;

    const result = await adapter.save({ json: JSON.stringify(disk), secureBackup });
    savedPrivacyRevision = revision;
    if (secureBackup) legacyCleanupPending = !!(result && result.backupWarning);
    // Only publish the candidate configuration after the primary store commits.
    // Failures in subsequent media work must not roll it back.
    if (passwordChange) {
      data.lockConfig = passwordChange.config;
      passwordChange.committed = true;
      if (passwordChange.setupKey) {
        await FolderMedia.unlock(passwordChange.setupKey);
        sessionVaultKey = passwordChange.setupKey;
        resetIdleLockTimer(true);
      }
    }
    if (finalizeMedia) {
      mediaSyncDirty = true;
      await finalizeMedia();
    }
    if (generation === saveGeneration) mediaSyncDirty = false;
    if (result && result.backupWarning) throw new Error('自动备份未能更新，请检查存储空间或权限。');
    return disk;
  }

  let saveStatus = 'saved';
  let lastSaveError = null;
  function notifySaveStatus(st, err) {
    saveStatus = st;
    lastSaveError = err || null;
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try { window.dispatchEvent(new CustomEvent('memo:save-status', { detail: { status: st, error: err || null } })); } catch (e) { }
    }
  }

  function persistNow(requireSuccess = false, passwordChange = null) {
    autoSave.cancel();
    const generation = ++saveGeneration;
    notifySaveStatus('saving', null);
    const saving = saveQueue.then(() => {
      // A queued autosave may already be obsolete by the time a slow write returns.
      if (!requireSuccess && generation !== saveGeneration) return;
      return writeSnapshot(generation, passwordChange);
    }).then(res => {
      if (generation === saveGeneration) notifySaveStatus('saved', null);
      return res;
    });
    saveQueue = saving.catch(e => {
      console.error('Save failed:', e);
      if (generation !== saveGeneration) return;
      notifySaveStatus('error', e);
      if (!requireSuccess && typeof UI !== 'undefined' && UI.toast) {
        UI.toast('保存失败，请检查磁盘空间或文件占用', {
          type: 'error',
          action: { label: '重试', onClick: () => persistNow(false) },
        });
      }
    });
    return requireSuccess ? saving : saveQueue;
  }

  async function finishEncryptedEdits() {
    while (pendingEncryptedEdits.size) {
      const [id, pending] = pendingEncryptedEdits.entries().next().value;
      try {
        await pending;
      } catch (e) {
        if (pendingEncryptedEdits.get(id) !== pending) continue;
        if (!sessionVaultKey || !sessionHtml.has(id)) throw new Error('加锁笔记有未保存的修改，请先检查该笔记。');
        await encryptEdit(getNote(id), sessionHtml.get(id));
      }
    }
  }

  async function flushForUpdate() {
    if (!data) throw new Error('笔记仍在加载，请稍后再试。');
    await finishEncryptedEdits();
    return persistNow(true);
  }

  async function loadLibrary() {
    let readError = null;
    for (const backup of [false, true]) {
      let res, parsed;
      try {
        res = await adapter.load(backup);
        if (res.storeJson === null) {
          if (backup && !readError) return { res, parsed: null };
          continue;
        }
        parsed = JSON.parse(res.storeJson);
        const records = list => Array.isArray(list) && list.every(item => item && typeof item.id === 'string');
        if (!parsed || !records(parsed.notes) || (parsed.folders != null && !records(parsed.folders)) ||
            (parsed.smartFolders != null && !records(parsed.smartFolders))) {
          throw new Error('笔记库格式无效。');
        }
      } catch (e) {
        readError = e;
        continue;
      }
      if (backup) {
        // 写回失败不影响打开：内容已在内存里，下次保存会再写。
        try {
          await adapter.save({ json: res.storeJson, preserveBackup: true });
          UI.toast('已从上次备份恢复笔记库');
        } catch (e) {
          console.error('Restore write-back failed:', e);
          UI.toast('已从上次备份恢复笔记库，但写回磁盘失败，稍后会自动重试。', { type: 'error', ms: 10000 });
        }
      } else if (res.unreadableNotes > 0) {
        UI.toast('有 ' + res.unreadableNotes + ' 条笔记无法读取，文件已原样保留在数据目录的 library/notes 中。', { type: 'error', ms: 10000 });
      }
      return { res, parsed };
    }
    throw new Error('无法读取笔记库及其备份。请检查存储权限，或恢复可用的备份后重试。');
  }

  let idleListenersBound = false;

  async function init() {
    vaultCipherCache.clear();
    const { res, parsed } = await loadLibrary();
    dataPath = res.dataPath || '';
    if (res.appVersion) appVersion = res.appVersion;
    data = parsed;
    if (!data) {
      data = makeInitialStore();
      if (Array.isArray(res.migratedNotes) && res.migratedNotes.length > 0) {
        const migrated = res.migratedNotes.map(m => buildNoteFromHtml({
          id: uid(),
          folderId: 'notes',
          html: textToHtml(m.content || ''),
          created: m.modified || Date.now(),
          modified: m.modified || Date.now(),
          deletedAt: m.trashed ? (m.modified || Date.now()) : null,
        }));
        const hasActiveMigrated = migrated.some(n => !n.deletedAt);
        data.notes = hasActiveMigrated ? migrated : data.notes.concat(migrated);
      }
      rebuildIndexes();
      await persistNow(true);
    } else {
      data.settings = Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
      if ((Number(data.settings.themeSyncVersion) || 0) < 2) {
        if (data.settings.themeStyle === 'stationery') data.settings.themeStyle = 'pure-white';
        if (data.settings.desktopPendingColor === 'butter') data.settings.desktopPendingColor = 'auto';
        for (const n of data.notes || []) {
          if (n && n.stickyColor === 'butter') n.stickyColor = 'auto';
        }
        data.settings.themeSyncVersion = 2;
      }
      if (!data.folders || !data.folders.find(f => f.id === 'notes')) {
        data.folders = [{ id: 'notes', name: '备忘录', parentId: null, system: true }].concat(data.folders || []);
      }
      data.smartFolders = data.smartFolders || [];
      // 旧库里可能有重复的笔记编号。拆分存储一个编号只能存一个文件，会一直保存失败。
      // 给后出现的重复笔记换新编号，两条都保留，再保存一次。
      const seenIds = new Set();
      let renumbered = 0;
      for (const n of data.notes) {
        if (seenIds.has(n.id)) { n.id = uid(); renumbered++; }
        seenIds.add(n.id);
      }
      rebuildIndexes();
      if (renumbered) saveDebounced();
    }
    purgeExpiredTrash();
    resetIdleLockTimer(true);
    if (!idleListenersBound) {
      idleListenersBound = true;
      ['mousedown', 'keydown', 'mousemove', 'touchstart'].forEach(ev =>
        window.addEventListener(ev, () => { if (sessionVaultKey) resetIdleLockTimer(false); }, { passive: true })
      );
    }
    return data;
  }

  function purgeExpiredTrash() {
    const cutoff = Date.now() - TRASH_TTL;
    const before = data.notes.length;
    data.notes = data.notes.filter(n => !n.deletedAt || n.deletedAt > cutoff);
    if (data.notes.length !== before) {
      rebuildIndexes();
      mediaSyncDirty = true;
      saveDebounced();
    }
  }

  function resetIdleLockTimer(force) {
    const now = Date.now();
    if (!force && (now - lastIdleResetAt) < 5000) return;
    lastIdleResetAt = now;
    clearTimeout(idleTimer);
    const mins = Number(data && data.settings && data.settings.autoLockMinutes) || 0;
    if (mins > 0 && sessionVaultKey) {
      idleTimer = setTimeout(async () => {
        try {
          await lockSessionNow();
          if (window.App && App.onSessionLocked) App.onSessionLocked();
        } catch (e) {
          UI.toast('自动上锁失败：' + e.message);
          resetIdleLockTimer(true);
        }
      }, mins * 60 * 1000);
    }
  }

  /* ---------------- 锁定 / 解锁逻辑 ---------------- */
  function setAutoLockMinutes(minutes) {
    if (data.settings.autoLockMinutes === minutes) return;
    data.settings.autoLockMinutes = minutes;
    resetIdleLockTimer(true);
  }

  function hasPassword() { return !!(data && data.lockConfig); }
  function isUnlockedSession() { return !!sessionVaultKey; }
  function getPasswordHint() { return (data && data.lockConfig && data.lockConfig.hint) || ''; }

  async function savePassword(previous, config, setupKey) {
    const change = { previous, config, setupKey, committed: false };
    try {
      await persistNow(true, change);
      return { warning: '' };
    } catch (e) {
      if (change.committed) {
        const message = setupKey && !sessionVaultKey
          ? '新密码已生效，但附件会话未就绪，请重新解锁：'
          : '新密码已生效，但后续处理失败：';
        return { warning: message + e.message };
      }
      throw new Error('密码未保存：' + e.message);
    }
  }

  async function setupPassword(password, hint) {
    const previous = data.lockConfig;
    if (previous) throw new Error('已设置密码，请使用更改密码。');
    const res = await CryptoBox.createVault(password, hint);
    return savePassword(previous, res.config, res.vaultKey);
  }

  async function openFolderVaults(key) {
    if (locking) await locking;
    const shells = data.folders.filter(f => f.vault);
    const contents = [];
    for (const shell of shells) {
      const plainJson = await CryptoBox.decryptText(key, shell.vault, 'folder:' + shell.id);
      const group = JSON.parse(plainJson);
      if (group.rootId !== shell.id || !group.folders.some(f => f.id === shell.id) || !Array.isArray(group.notes)) {
        throw new Error('加密文件夹数据不完整。');
      }
      contents.push({ group, plainJson, vault: shell.vault });
    }
    await FolderMedia.unlock(key);
    for (const entry of contents) {
      const group = entry.group;
      const root = getFolder(group.rootId);
      if (!root || !root.vault) continue;
      delete root.vault;
      for (const folder of group.folders) {
        if (folder.id === root.id) Object.assign(root, folder);
        else data.folders.push(folder);
      }
      for (const note of group.notes) data.notes.push(note);
      vaultCipherCache.set(root.id, { key, plainJson: entry.plainJson, vault: entry.vault });
    }
    rebuildIndexes();
    sessionVaultKey = key;
    resetIdleLockTimer(true);
    purgeExpiredTrash();
    if (shells.length) {
      mediaSyncDirty = true;
      await persistNow(true);
    }
  }

  async function unlockWithPassword(password) {
    if (!data.lockConfig) return false;
    let key;
    try {
      key = await CryptoBox.unlockVault(password, data.lockConfig);
    } catch (e) {
      return false;
    }
    await openFolderVaults(key);
    return true;
  }

  async function changePassword(oldPw, newPw, newHint) {
    const previous = data.lockConfig;
    let vk;
    try {
      vk = await CryptoBox.unlockVault(oldPw, previous);
    } catch (e) {
      if (e.name !== 'OperationError') throw new Error('无法读取密码配置，请检查笔记库。');
      const error = new Error('当前密码不正确或密码数据已损坏。');
      error.code = 'PASSWORD_INVALID';
      throw error;
    }
    // Rewrap the same key without opening sealed folders or changing the session.
    const config = await CryptoBox.rewrapVault(vk, newPw, newHint);
    return savePassword(previous, config);
  }

  function lockSessionNow() {
    if (!locking) locking = sealSession().finally(() => { locking = null; });
    return locking;
  }

  async function sealSession() {
    if (!sessionVaultKey) return;
    if (typeof Editor !== 'undefined') await Editor.finishTransfers();
    let disk;
    let before;
    let attempts = 0;
    do {
      await finishEncryptedEdits();
      before = JSON.stringify(data);
      disk = await flushForUpdate();
      attempts++;
    } while (before !== JSON.stringify(data) && attempts < 5);
    // 一直有修改进来时不能照常上锁：下面会按最后一次落盘结果裁剪内存，之后的修改会丢失。
    if (before !== JSON.stringify(data)) throw new Error('仍有修改正在保存，请稍后再锁定。');

    const visible = new Map(disk.folders.map(f => [f.id, f]));
    data.folders = data.folders.filter(f => visible.has(f.id)).map(f => visible.get(f.id).vault ? visible.get(f.id) : f);
    const publicNotes = new Set(disk.notes.map(n => n.id));
    data.notes = data.notes.filter(n => publicNotes.has(n.id));
    rebuildIndexes();
    vaultCipherCache.clear();
    sessionVaultKey = null;
    sessionHtml.clear();
    clearTimeout(idleTimer);
    await FolderMedia.lock();
  }

  async function protectFolder(folderId) {
    if (locking) await locking;
    const folder = getFolder(folderId);
    if (!folder || !sessionVaultKey) throw new Error('请先输入备忘录密码。');
    const wasProtected = !!folder.protected;
    folder.protected = true;
    mediaSyncDirty = true;
    const revision = ++privacyRevision;
    try {
      await flushForUpdate();
    } catch (e) {
      if (!wasProtected && savedPrivacyRevision < revision) delete folder.protected;
      throw e;
    }
  }

  async function unprotectFolder(folderId) {
    if (locking) await locking;
    const folder = getFolder(folderId);
    if (!folder || !sessionVaultKey || folder.vault) throw new Error('请先解锁文件夹。');
    if (!folder.protected) throw new Error('此文件夹继承上级文件夹的保护。');
    delete folder.protected;
    vaultCipherCache.delete(folderId);
    mediaSyncDirty = true;
    const revision = ++privacyRevision;
    try {
      await flushForUpdate();
    } catch (e) {
      if (savedPrivacyRevision < revision) folder.protected = true;
      throw e;
    }
  }

  async function getNoteHtml(note) {
    if (getNote(note.id) !== note) return null;
    if (!note.locked) return note.html || '';
    const key = sessionVaultKey;
    if (!key) return null;
    if (sessionHtml.has(note.id)) return sessionHtml.get(note.id);
    if (!note.enc) return '';
    const html = await CryptoBox.decryptText(key, note.enc, 'note:' + note.id);
    if (sessionVaultKey !== key || getNote(note.id) !== note) return null;
    sessionHtml.set(note.id, html);
    return html;
  }

  function setLockedContent(note, title, html) {
    note.locked = true;
    note.title = title;
    note.html = '';
    note.preview = '已锁定';
    note.plain = note.title;
    note.hasChecklist = false;
    note.hasUnchecked = false;
    note.todoTotal = 0;
    note.todoDone = 0;
    note.hasAttachment = false;
    note.tags = [];
    note.noteLinks = [];
    note.attachments = [];
    note.history = [];
    note.thumb = null;
    sessionHtml.set(note.id, html);
    mediaSyncDirty = true;
  }

  async function lockNote(note) {
    if (!sessionVaultKey) throw new Error('未解锁会话');
    const html = note.locked ? (await getNoteHtml(note)) : (note.html || '');
    const meta = analyzeHtml(html);
    note.enc = await CryptoBox.encryptText(sessionVaultKey, html, 'note:' + note.id);
    setLockedContent(note, meta.title, html);
    privacyRevision++;
    await persistNow(true);
  }

  async function duplicateNote(note) {
    if (locking || !note || getNote(note.id) !== note || note.deletedAt || !getFolder(note.folderId)) {
      throw new Error('备忘录不可用，请重试。');
    }
    const { folderId, paper } = note;
    requireOpenFolder(folderId);
    if (!note.locked) {
      const copy = createNote(folderId, note.html || '');
      copy.paper = paper;
      if (copy.hasAttachment) mediaSyncDirty = true;
      return copy;
    }

    const key = sessionVaultKey;
    if (!key) throw new Error('请先解锁备忘录再创建副本');
    const html = await getNoteHtml(note);
    if (html == null || !note.enc) throw new Error('无法读取加锁备忘录。');
    // Bind the ciphertext to the new ID before any save can see the copy.
    const copy = buildNoteFromHtml({ folderId, paper });
    copy.enc = await CryptoBox.encryptText(key, html, 'note:' + copy.id);
    if (locking || sessionVaultKey !== key || getNote(note.id) !== note || note.deletedAt ||
        !note.locked || sessionHtml.get(note.id) !== html || note.folderId !== folderId ||
        !getFolder(folderId) || isFolderSealed(folderId)) {
      throw new Error('备忘录或锁定状态已更改，请重试。');
    }
    setLockedContent(copy, note.title, html);
    data.notes.unshift(copy);
    noteById.set(copy.id, copy);
    saveDebounced();
    return copy;
  }

  async function unlockRemoveNoteLock(note) {
    const html = await getNoteHtml(note);
    if (html == null) throw new Error('请先输入密码解锁');
    note.locked = false;
    note.enc = null;
    note.html = html;
    Object.assign(note, analyzeHtml(html));
    pendingEncryptedEdits.delete(note.id);
    sessionHtml.delete(note.id);
    mediaSyncDirty = true;
    await persistNow(true);
  }

  const MAX_HISTORY = 10;
  const SNAPSHOT_INTERVAL = 3 * 60 * 1000;

  function maybePushHistory(note, prevHtml, newHtml, force) {
    if (!note || note.locked || !prevHtml || prevHtml === newHtml) return;
    const last = Array.isArray(note.history) && note.history[0];
    if (last && last.html === prevHtml) return;
    const now = Date.now();
    const diffLen = Math.abs((newHtml || '').length - prevHtml.length);
    if (!force && last && (now - last.ts) < SNAPSHOT_INTERVAL && diffLen < 120) return;
    const prevTxt = (typeof note.plain === 'string' ? note.plain : htmlToText(prevHtml)).trim();
    if (!prevTxt) return;
    if (!Array.isArray(note.history)) note.history = [];
    note.history.unshift({
      ts: note.modified || now,
      html: prevHtml,
      chars: prevTxt.replace(/\s/g, '').length,
    });
    if (note.history.length > MAX_HISTORY) note.history.length = MAX_HISTORY;
  }

  function encryptEdit(note, html) {
    const pending = CryptoBox.encryptText(sessionVaultKey, html, 'note:' + note.id).then(ciphertext => {
      if (pendingEncryptedEdits.get(note.id) === pending) {
        note.enc = ciphertext;
        pendingEncryptedEdits.delete(note.id);
      }
    });
    pendingEncryptedEdits.set(note.id, pending);
    return pending;
  }

  async function updateNoteHtml(note, html, touchTime) {
    if (getNote(note.id) !== note) return;
    const prevAttCount = Array.isArray(note.attachments) ? note.attachments.length : 0;
    const meta = analyzeHtml(html);
    if (!note.locked && note.html) {
      maybePushHistory(note, note.html, html, false);
    }
    if (touchTime !== false) note.modified = Date.now();
    if (note.locked) {
      setLockedContent(note, meta.title, html);
      await encryptEdit(note, html);
    } else {
      if (meta.attachments.length !== prevAttCount || html.indexOf('https://media.memo/') >= 0) {
        mediaSyncDirty = true;
      }
      note.html = html;
      Object.assign(note, meta);
    }
    saveDebounced();
  }

  function restoreNoteHistory(note, snapHtml) {
    if (!note || note.locked || !snapHtml) return;
    maybePushHistory(note, note.html, snapHtml, true);
    note.html = snapHtml;
    note.modified = Date.now();
    Object.assign(note, analyzeHtml(snapHtml));
    mediaSyncDirty = true;
    saveDebounced();
  }

  function attachmentCount() {
    let count = 0;
    for (const note of data.notes) {
      if (note.deletedAt || note.locked) continue;
      if (!Array.isArray(note.attachments)) note.attachments = analyzeHtml(note.html || '').attachments;
      count += note.attachments.length;
    }
    return count;
  }

  function allAttachments() {
    const list = [];
    for (const n of data.notes) {
      if (n.deletedAt || n.locked) continue;
      const atts = Array.isArray(n.attachments) ? n.attachments : analyzeHtml(n.html || '').attachments;
      n.attachments = atts;
      for (const a of atts) {
        list.push(Object.assign({ noteId: n.id, noteTitle: n.title || '新备忘录', modified: n.modified }, a));
      }
    }
    return list;
  }

  async function cleanupOrphanMedia(force) {
    if (!Bridge.isWV2) return { deletedCount: 0, freedBytes: 0 };
    if (data.folders.some(f => !!f.vault)) {
      throw new Error('请先解锁所有加密文件夹，再清理未引用附件。');
    }
    if (data.notes.some(n => n.locked && n.enc) && !sessionVaultKey) {
      throw new Error('请先输入密码解锁加锁备忘录，再清理未引用附件。');
    }
    await flushForUpdate();
    const keepNames = await FolderMedia.collectAllReferences(data.notes, sessionVaultKey);
    return Bridge.call('cleanupOrphanMedia', { keepNames, force: !!force });
  }

  function ensureFolderPath(chain, fallbackFolderId, foldersByParent, newFolders) {
    if (!Array.isArray(chain) || !chain.length) {
      const dest = getFolder(fallbackFolderId) ? fallbackFolderId : 'notes';
      requireOpenFolder(dest);
      return dest;
    }
    let parentId = fallbackFolderId && isFolderProtected(fallbackFolderId) ? fallbackFolderId : null;
    requireOpenFolder(parentId);
    for (const rawName of chain) {
      const name = String(rawName || '').trim();
      if (!name) continue;
      if (!foldersByParent.has(parentId)) foldersByParent.set(parentId, new Map());
      const siblings = foldersByParent.get(parentId);
      const key = name.toLowerCase();
      let existing = siblings.get(key);
      if (!existing) {
        existing = { id: 'f_' + uid(), name, parentId, system: false, sortBy: null, sortDir: null, collapsed: false };
        newFolders.push(existing);
        siblings.set(key, existing);
      }
      requireOpenFolder(existing.id);
      parentId = existing.id;
    }
    const dest = parentId || 'notes';
    requireOpenFolder(dest);
    return dest;
  }

  function buildAttachmentCardHtml(att) {
    const ext = String(att.ext || '').toLowerCase();
    const isImg = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext);
    if (isImg) {
      return '<div><img src="' + esc(att.url) + '" data-file="' + esc(att.fileName) + '" class="img-md"></div>';
    }
    return '<div class="att-card" contenteditable="false" data-file="' + esc(att.fileName) + '" data-url="' + esc(att.url) + '" data-name="' + esc(att.origName || att.fileName) + '" data-size="' + esc(att.size || 0) + '" data-ext="' + esc(ext) + '"></div>';
  }

  function importParsedNotes(items, defaultFolderId) {
    if (!Array.isArray(items) || !items.length) return [];
    const foldersByParent = new Map();
    const newFolders = [];
    if (items.some(it => Array.isArray(it.folders) && it.folders.length)) {
      for (const folder of data.folders) {
        if (folder.system) continue;
        const { parentId } = folder;
        if (!foldersByParent.has(parentId)) foldersByParent.set(parentId, new Map());
        const siblings = foldersByParent.get(parentId);
        const key = folder.name.toLowerCase();
        if (!siblings.has(key)) siblings.set(key, folder);
      }
    }
    const created = [];
    for (const it of items) {
      const folderId = ensureFolderPath(it.folders, defaultFolderId, foldersByParent, newFolders);
      let html = '';
      if (it.format === 'html') html = sanitizeHtml(it.content || '');
      else if (it.format === 'md') html = markdownToHtml(it.content || '');
      else html = textToHtml(it.content || '');

      if (!html.trim() && it.name) {
        html = '<h1>' + esc(it.name) + '</h1>';
      } else if (it.name && it.format === 'html' && !/^<h[1-3]/i.test(html.trim()) && htmlToText(html).trim().split('\n')[0] !== it.name) {
        html = '<h1>' + esc(it.name) + '</h1>' + html;
      }

      if (Array.isArray(it.extraAttachments) && it.extraAttachments.length) {
        html += it.extraAttachments.map(buildAttachmentCardHtml).join('');
      }

      const n = buildNoteFromHtml({
        id: uid(),
        folderId,
        html: html || '<h1>' + esc(it.name || '导入备忘录') + '</h1>',
        paper: data.settings.defaultPaper || 'none',
        created: Number(it.created) || Date.now(),
        modified: Number(it.modified) || Date.now(),
      });
      created.push(n);
    }
    // 整批解析成功后再写入；一次移位保留数组引用和逐条前插的顺序。
    const notes = data.notes;
    const previousLength = notes.length;
    notes.length += created.length;
    notes.copyWithin(created.length, 0, previousLength);
    for (let i = 0; i < created.length; i++) {
      const note = created[i];
      notes[created.length - 1 - i] = note;
      noteById.set(note.id, note);
    }
    for (const folder of newFolders) {
      data.folders.push(folder);
      folderById.set(folder.id, folder);
    }
    mediaSyncDirty = true;
    saveDebounced();
    return created;
  }

  /* ---------------- 笔记与文件夹操作 ---------------- */
  function createNote(folderId, initialHtml) {
    const tag = data.settings.newNoteStart || 'h1';
    const html = initialHtml != null ? initialHtml : ('<' + tag + '><br></' + tag + '>');
    const validFolder = (folderId && folderById.has(folderId)) ? folderId : 'notes';
    requireOpenFolder(validFolder);
    const n = buildNoteFromHtml({
      id: uid(),
      folderId: validFolder,
      html,
      paper: data.settings.defaultPaper || 'none',
      created: Date.now(),
      modified: Date.now(),
    });
    data.notes.unshift(n);
    noteById.set(n.id, n);
    saveDebounced();
    return n;
  }

  function isNoteEmpty(note) {
    if (!note || note.locked) return false;
    if (note.hasAttachment) return false;
    const txt = (note.plain != null ? note.plain : htmlToText(note.html || '')).trim();
    if (txt) return false;
    if (note.html && /<(?:img|table)\b|class="[^"]*\b(?:att-card|link-card)\b/i.test(note.html)) return false;
    return true;
  }

  function trashNotes(ids) {
    const now = Date.now();
    const cleanDesktopRefs = (removedSet) => {
      if (Array.isArray(data.settings.desktopStickyIds)) {
        data.settings.desktopStickyIds = data.settings.desktopStickyIds.filter(id => !removedSet.has(id));
      }
      if (removedSet.has(data.settings.desktopNoteId)) {
        data.settings.desktopNoteId = (data.settings.desktopStickyIds && data.settings.desktopStickyIds[0]) || null;
      }
    };
    const trashedSet = new Set();
    const emptyToDrop = new Set();
    ids.forEach(id => {
      const n = getNote(id);
      if (!n) return;
      trashedSet.add(id);
      if (isNoteEmpty(n)) {
        emptyToDrop.add(id);
        noteById.delete(id);
      } else {
        n.deletedAt = now;
        n.pinned = false;
      }
    });
    if (emptyToDrop.size) {
      data.notes = data.notes.filter(x => !emptyToDrop.has(x.id));
    }
    cleanDesktopRefs(trashedSet);
    saveDebounced();
  }

  function recoverNotes(ids, toFolderId) {
    if (toFolderId && (!getFolder(toFolderId) || isFolderSealed(toFolderId))) return false;
    ids.forEach(id => {
      const n = getNote(id);
      if (!n) return;
      if (toFolderId && !isFolderProtected(n.folderId) && isFolderProtected(toFolderId)) {
        privacyRevision++;
        mediaSyncDirty = true;
      }
      n.deletedAt = null;
      if (toFolderId) n.folderId = toFolderId;
      else if (!folderById.has(n.folderId)) n.folderId = 'notes';
    });
    saveDebounced();
    return true;
  }

  function purgeNotes(ids) {
    const set = new Set(ids);
    data.notes = data.notes.filter(n => !set.has(n.id));
    if (Array.isArray(data.settings.desktopStickyIds)) {
      data.settings.desktopStickyIds = data.settings.desktopStickyIds.filter(id => !set.has(id));
    }
    if (set.has(data.settings.desktopNoteId)) {
      data.settings.desktopNoteId = (data.settings.desktopStickyIds && data.settings.desktopStickyIds[0]) || null;
    }
    ids.forEach(id => {
      noteById.delete(id);
      sessionHtml.delete(id);
      pendingEncryptedEdits.delete(id);
    });
    mediaSyncDirty = true;
    saveDebounced();
  }

  function moveNotes(ids, folderId) {
    if (!getFolder(folderId) || isFolderSealed(folderId)) return false;
    const targetProt = isFolderProtected(folderId);
    let privacyCrossed = false;
    ids.forEach(id => {
      const n = getNote(id);
      if (!n) return;
      const srcProt = isFolderProtected(n.folderId);
      if (srcProt !== targetProt) {
        mediaSyncDirty = true;
        if (targetProt) privacyCrossed = true;
      }
      n.folderId = folderId;
      n.deletedAt = null;
    });
    if (privacyCrossed) privacyRevision++;
    saveDebounced();
    return true;
  }

  function getNote(id) { return noteById.get(id) || null; }
  function getFolder(id) { return folderById.get(id) || null; }
  function getSmartFolder(id) { return smartFolderById.get(id) || null; }

  function createFolder(name, parentId) {
    requireOpenFolder(parentId);
    const f = { id: 'f_' + uid(), name, parentId: parentId || null, system: false, sortBy: null, sortDir: null, collapsed: false };
    data.folders.push(f);
    folderById.set(f.id, f);
    saveDebounced();
    return f;
  }

  function descendantFolderIds(folderId) {
    const children = new Map();
    for (const { parentId, id } of data.folders) {
      if (!children.has(parentId)) children.set(parentId, []);
      children.get(parentId).push(id);
    }
    // Set 按插入序遍历新增项，兼作广度优先队列和防环集合。
    const ids = new Set([folderId]);
    for (const parentId of ids) {
      for (const id of children.get(parentId) || []) ids.add(id);
    }
    return Array.from(ids);
  }

  function moveFolder(folderId, newParentId) {
    const f = getFolder(folderId);
    if (!f || f.system || isFolderSealed(folderId) || isFolderSealed(newParentId)) return false;
    if (newParentId) {
      const desc = descendantFolderIds(folderId);
      if (desc.includes(newParentId)) return false;
      const pf = getFolder(newParentId);
      if (!pf || pf.system) return false;
    }
    const srcProt = isFolderProtected(folderId);
    const dstProt = isFolderProtected(newParentId);
    if (srcProt !== dstProt) {
      mediaSyncDirty = true;
      if (dstProt) privacyRevision++;
    }
    f.parentId = newParentId || null;
    saveDebounced();
    return true;
  }

  function deleteFolder(folderId) {
    const f = getFolder(folderId);
    if (!f || f.system) return false;
    const ids = new Set(descendantFolderIds(folderId));
    if (data.folders.some(folder => ids.has(folder.id) && folder.protected)) return false;
    const trashFolder = isFolderProtected(f.id) ? f.parentId : 'notes';
    if (isFolderSealed(trashFolder)) return false;
    if (isFolderProtected(trashFolder)) privacyRevision++;
    const now = Date.now();
    data.notes.forEach(n => {
      if (ids.has(n.folderId)) { n.deletedAt = n.deletedAt || now; n.folderId = trashFolder; n.pinned = false; }
    });
    data.folders = data.folders.filter(x => !ids.has(x.id));
    ids.forEach(id => folderById.delete(id));
    mediaSyncDirty = true;
    saveDebounced();
    return true;
  }

  /* ---------------- 智能文件夹规则匹配 ---------------- */
  function matchRule(note, r) {
    const now = Date.now();
    switch (r.field) {
      case 'tag':
        if (note.locked) return false;
        if (r.op === 'any_tag') return note.tags && note.tags.length > 0;
        if (r.op === 'no_tag') return !note.tags || note.tags.length === 0;
        if (r.op === 'is') return (note.tags || []).includes(String(r.value || '').toLowerCase().replace(/^#/, ''));
        if (r.op === 'not') return !(note.tags || []).includes(String(r.value || '').toLowerCase().replace(/^#/, ''));
        return true;
      case 'edited': {
        const days = Math.max(1, Number(r.value) || 7);
        const within = (now - note.modified) <= days * 86400000;
        return r.op === 'older' ? !within : within;
      }
      case 'created': {
        const days = Math.max(1, Number(r.value) || 7);
        const within = (now - note.created) <= days * 86400000;
        return r.op === 'older' ? !within : within;
      }
      case 'checklist':
        if (note.locked) return false;
        if (r.op === 'has') return !!note.hasChecklist;
        if (r.op === 'unchecked') return !!note.hasChecklist && !!note.hasUnchecked;
        if (r.op === 'checked_only') return !!note.hasChecklist && !note.hasUnchecked;
        if (r.op === 'none') return !note.hasChecklist;
        return true;
      case 'attachment':
        if (note.locked) return false;
        return r.op === 'none' ? !note.hasAttachment : !!note.hasAttachment;
      case 'pinned':
        return r.op === 'no' ? !note.pinned : !!note.pinned;
      case 'locked':
        return r.op === 'no' ? !note.locked : !!note.locked;
      case 'folder':
        return r.op === 'not' ? note.folderId !== r.value : note.folderId === r.value;
      case 'text': {
        const kw = String(r.value || '').trim().toLowerCase();
        if (!kw) return true;
        const has = ((note.locked ? note.title : note.plain) || '').toLowerCase().includes(kw);
        return r.op === 'not' ? !has : has;
      }
      default: return true;
    }
  }

  function matchSmartFolder(note, sf) {
    if (note.deletedAt) return false;
    const rules = sf.rules || [];
    if (!rules.length) return true;
    return sf.mode === 'any' ? rules.some(r => matchRule(note, r)) : rules.every(r => matchRule(note, r));
  }

  function saveSmartFolder(sf) {
    const idx = data.smartFolders.findIndex(x => x.id === sf.id);
    if (idx >= 0) data.smartFolders[idx] = sf;
    else data.smartFolders.push(sf);
    smartFolderById.set(sf.id, sf);
    saveDebounced();
  }

  function deleteSmartFolder(id) {
    data.smartFolders = data.smartFolders.filter(x => x.id !== id);
    smartFolderById.delete(id);
    saveDebounced();
  }

  /* ---------------- 标签统计与批量重命名/删除 ---------------- */
  function allTags() {
    const map = new Map();
    for (const n of data.notes) {
      if (n.deletedAt || n.locked) continue;
      for (const t of (n.tags || [])) map.set(t, (map.get(t) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
  }

  function replaceTagInHtml(html, oldTag, newTagOrEmpty) {
    const t = document.createElement('template');
    t.innerHTML = html;
    const escRe = oldTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('(^|[\\s(（,，、。;；:：【「《])#' + escRe + '(?![\\p{L}\\p{N}_\\-\\/])', 'giu');
    (function walk(node) {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          c.nodeValue = c.nodeValue.replace(re, (m, p1) => newTagOrEmpty ? (p1 + '#' + newTagOrEmpty) : p1);
        } else if (c.nodeType === 1) {
          if (c.classList && (c.classList.contains('mono') || c.classList.contains('att-card') || c.classList.contains('link-card'))) continue;
          walk(c);
        }
      }
    })(t.content);
    return t.innerHTML;
  }

  function renameTagEverywhere(oldTag, newTag) {
    const clean = String(newTag || '').replace(/^#+/, '').trim();
    if (!clean || !/^[\p{L}\p{N}_\-\/]+$/u.test(clean)) return 0;
    let count = 0;
    for (const n of data.notes) {
      if (n.deletedAt || n.locked) continue;
      if ((n.tags || []).includes(oldTag.toLowerCase())) {
        n.html = replaceTagInHtml(n.html, oldTag, clean);
        Object.assign(n, analyzeHtml(n.html));
        count++;
      }
    }
    if (count) saveDebounced();
    return count;
  }

  function backlinksFor(noteId) {
    if (!noteId || !data || !data.notes) return [];
    return data.notes.filter(n => !n.deletedAt && !n.locked && n.id !== noteId && Array.isArray(n.noteLinks) && n.noteLinks.includes(noteId));
  }

  function removeTagEverywhere(oldTag) {
    let count = 0;
    for (const n of data.notes) {
      if (n.deletedAt || n.locked) continue;
      if ((n.tags || []).includes(oldTag.toLowerCase())) {
        n.html = replaceTagInHtml(n.html, oldTag, '');
        Object.assign(n, analyzeHtml(n.html));
        count++;
      }
    }
    if (count) saveDebounced();
    return count;
  }

  return {
    init,
    setStorageAdapter(next) { if (next && typeof next.load === 'function' && typeof next.save === 'function') adapter = next; },
    get data() { return data; },
    get settings() { return data.settings; },
    get dataPath() { return dataPath; },
    get appVersion() { return appVersion; },
    setDataPath(p) { if (p) dataPath = p; },
    save: saveDebounced,
    flush: requireSuccess => persistNow(requireSuccess),
    getSaveStatus() { return { status: saveStatus, error: lastSaveError }; },
    backlinksFor,
    flushForUpdate,
    analyzeHtml,
    buildNoteFromHtml,
    createNote,
    duplicateNote,
    isNoteEmpty,
    getNote,
    getFolder,
    getSmartFolder,
    updateNoteHtml,
    trashNotes,
    recoverNotes,
    purgeNotes,
    moveNotes,
    createFolder,
    descendantFolderIds,
    moveFolder,
    deleteFolder,
    matchSmartFolder,
    saveSmartFolder,
    deleteSmartFolder,
    allTags,
    renameTagEverywhere,
    removeTagEverywhere,
    restoreNoteHistory,
    allAttachments,
    attachmentCount,
    cleanupOrphanMedia,
    buildAttachmentCardHtml,
    importParsedNotes,
    // Lock APIs
    setAutoLockMinutes,
    hasPassword,
    isFolderProtected,
    isFolderSealed,
    protectFolder,
    unprotectFolder,
    isUnlockedSession,
    getPasswordHint,
    setupPassword,
    unlockWithPassword,
    changePassword,
    lockSessionNow,
    getNoteHtml,
    lockNote,
    unlockRemoveNoteLock,
  };
})();
