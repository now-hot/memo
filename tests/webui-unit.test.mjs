import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const repoRoot = process.cwd();
const jsDir = join(repoRoot, 'src', 'WebUI', 'js');

// Lightweight DOM stub sufficient for util.js / store.js unit tests in Node (no external packages).
function createMockDom(webview) {
  class MockNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.childNodes = [];
      this.parentNode = null;
    }
    get firstChild() { return this.childNodes[0] || null; }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] || null) : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx > 0 ? this.parentNode.childNodes[idx - 1] : null;
    }
    get children() { return this.childNodes.filter(c => c.nodeType === 1); }
    appendChild(child) {
      if (child.nodeType === 11) {
        for (const c of [...child.childNodes]) this.appendChild(c);
        return child;
      }
      if (child.parentNode) {
        const i = child.parentNode.childNodes.indexOf(child);
        if (i >= 0) child.parentNode.childNodes.splice(i, 1);
      }
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.childNodes.indexOf(this);
      if (i >= 0) this.parentNode.childNodes.splice(i, 1);
      this.parentNode = null;
    }
    cloneNode(deep) {
      if (this.nodeType === 3) return new MockText(this.nodeValue);
      const copy = this.nodeType === 11 ? new MockFragment() : new MockElement(this.tagName.toLowerCase());
      if (this.attrs) copy.attrs = new Map(this.attrs);
      if (deep) for (const c of this.childNodes) copy.appendChild(c.cloneNode(true));
      return copy;
    }
    get textContent() {
      if (this.nodeType === 3) return this.nodeValue;
      return this.childNodes.map(c => c.textContent).join('');
    }
    set textContent(v) {
      if (this.nodeType === 3) { this.nodeValue = String(v ?? ''); return; }
      this.childNodes = [];
      if (v !== '' && v != null) this.appendChild(new MockText(String(v)));
    }
  }

  class MockText extends MockNode {
    constructor(val) { super(3); this.nodeValue = String(val ?? ''); }
  }

  class MockFragment extends MockNode {
    constructor() { super(11); }
    querySelector(sel) { return queryAll(this, sel)[0] || null; }
    querySelectorAll(sel) { return queryAll(this, sel); }
  }

  class MockElement extends MockNode {
    constructor(tag) {
      super(1);
      this.tagName = String(tag).toUpperCase();
      this.attrs = new Map();
      this.style = {};
      this.listeners = {};
      this.hidden = false;
      this.classList = {
        contains: (cls) => this.className.split(/\s+/).filter(Boolean).includes(cls),
        add: (...cs) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          cs.forEach(c => set.add(c));
          this.className = [...set].join(' ');
        },
        remove: (...cs) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          cs.forEach(c => set.delete(c));
          this.className = [...set].join(' ');
        },
      };
    }
    get className() { return this.attrs.get('class') || ''; }
    set className(v) { if (v) this.attrs.set('class', String(v)); else this.attrs.delete('class'); }
    get href() { return this.attrs.get('href') || ''; }
    set href(v) { this.attrs.set('href', String(v)); }
    get src() { return this.attrs.get('src') || ''; }
    set src(v) { this.attrs.set('src', String(v)); }
    get attributes() {
      return Array.from(this.attrs.entries(), ([name, value]) => ({ name, value }));
    }
    setAttribute(k, v) { this.attrs.set(k.toLowerCase(), String(v)); }
    getAttribute(k) { const v = this.attrs.get(k.toLowerCase()); return v === undefined ? null : v; }
    hasAttribute(k) { return this.attrs.has(k.toLowerCase()); }
    removeAttribute(k) { this.attrs.delete(k.toLowerCase()); }
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
    removeEventListener(ev, fn) { if (this.listeners[ev]) this.listeners[ev] = this.listeners[ev].filter(f => f !== fn); }
    querySelector(sel) { return queryAll(this, sel)[0] || null; }
    querySelectorAll(sel) { return queryAll(this, sel); }
    get innerHTML() { return serializeChildren(this); }
    set innerHTML(html) {
      this.childNodes = [];
      const frag = parseHtmlFragment(String(html || ''));
      for (const c of [...frag.childNodes]) this.appendChild(c);
    }
  }

  class MockTemplate extends MockElement {
    constructor() { super('template'); this.content = new MockFragment(); }
    get innerHTML() { return serializeChildren(this.content); }
    set innerHTML(html) {
      this.content.childNodes = [];
      const frag = parseHtmlFragment(String(html || ''));
      for (const c of [...frag.childNodes]) this.content.appendChild(c);
    }
  }

  const VOID_TAGS = new Set(['BR', 'HR', 'IMG', 'INPUT', 'META', 'LINK']);

  function unescHtml(s) {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  }
  function escAttr(s) {
    return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  }
  function escText(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function serializeChildren(node) {
    return node.childNodes.map(c => {
      if (c.nodeType === 3) return escText(c.nodeValue);
      if (c.nodeType !== 1) return '';
      const tag = c.tagName.toLowerCase();
      let attrs = '';
      for (const [k, v] of c.attrs.entries()) attrs += ` ${k}="${escAttr(v)}"`;
      if (VOID_TAGS.has(c.tagName)) return `<${tag}${attrs}>`;
      return `<${tag}${attrs}>${serializeChildren(c)}</${tag}>`;
    }).join('');
  }

  function parseHtmlFragment(html) {
    const root = new MockFragment();
    const stack = [root];
    const re = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9]*)\s*>|<([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^<>'"=]+(?:=(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>|([^<]+)/g;
    let m;
    while ((m = re.exec(html))) {
      const parent = stack[stack.length - 1];
      if (m[5] !== undefined) {
        parent.appendChild(new MockText(unescHtml(m[5])));
      } else if (m[1]) {
        const closeTag = m[1].toUpperCase();
        for (let i = stack.length - 1; i >= 1; i--) {
          if (stack[i].tagName === closeTag) { stack.length = i; break; }
        }
      } else if (m[2]) {
        const el = new MockElement(m[2]);
        const attrStr = m[3] || '';
        const attrRe = /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
        let am;
        while ((am = attrRe.exec(attrStr))) {
          const val = am[2] ?? am[3] ?? am[4] ?? '';
          el.setAttribute(am[1], unescHtml(val));
        }
        parent.appendChild(el);
        if (!m[4] && !VOID_TAGS.has(el.tagName)) stack.push(el);
      }
    }
    return root;
  }

  function matchesSimple(el, part) {
    if (el.nodeType !== 1) return false;
    let rest = part.trim();
    const tagMatch = rest.match(/^([a-zA-Z0-9]+)/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[1].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    for (const cm of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
      if (!el.classList.contains(cm[1])) return false;
    }
    for (const am of rest.matchAll(/\[([^\]=]+)(?:=["']?([^"'\]]*)["']?)?\]/g)) {
      if (am[2] !== undefined) {
        if (el.getAttribute(am[1]) !== am[2]) return false;
      } else if (!el.hasAttribute(am[1])) return false;
    }
    return true;
  }

  function matchesSelector(el, sel) {
    return sel.split(',').some(group => {
      const s = group.trim();
      if (s.includes('>')) {
        const [pSel, cSel] = s.split('>').map(x => x.trim());
        return matchesSimple(el, cSel) && el.parentNode && matchesSimple(el.parentNode, pSel);
      }
      return matchesSimple(el, s);
    });
  }

  function queryAll(root, sel) {
    const out = [];
    (function walk(n) {
      for (const c of n.childNodes) {
        if (c.nodeType === 1) {
          if (matchesSelector(c, sel)) out.push(c);
          walk(c);
        }
      }
    })(root);
    return out;
  }

  const toastEl = new MockElement('div');
  const tooltipEl = new MockElement('div');
  const popoverEl = new MockElement('div');
  const modalEl = new MockElement('div');

  const document = {
    body: new MockElement('body'),
    createElement(tag) { return tag.toLowerCase() === 'template' ? new MockTemplate() : new MockElement(tag); },
    createTextNode(t) { return new MockText(t); },
    createDocumentFragment() { return new MockFragment(); },
    addEventListener() {},
    removeEventListener() {},
    querySelector(sel) {
      if (sel === '#toast') return toastEl;
      if (sel === '#tooltip') return tooltipEl;
      if (sel === '#popover-layer') return popoverEl;
      if (sel === '#modal-layer') return modalEl;
      return null;
    },
    querySelectorAll() { return []; },
  };

  class MockDOMParser {
    parseFromString(html) {
      const body = new MockElement('body');
      body.innerHTML = html;
      return { body };
    }
  }

  const storage = new Map();
  const localStorage = {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
    removeItem: k => { storage.delete(k); },
    clear: () => { storage.clear(); },
  };

  const sandbox = {
    console,
    chrome: webview ? { webview } : undefined,
    CustomEvent: class extends Event {
      constructor(type, { detail }) { super(type); this.detail = detail; }
    },
    setTimeout: (fn, ms, ...args) => { const t = setTimeout(fn, ms, ...args); if (t && typeof t.unref === 'function') t.unref(); return t; },
    clearTimeout,
    URL,
    Blob,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
    Map,
    Set,
    WeakMap,
    Promise,
    Date,
    Math,
    JSON,
    RegExp,
    Error,
    Number,
    String,
    Boolean,
    Array,
    Object,
    parseFloat,
    isFinite,
    btoa: str => Buffer.from(str, 'binary').toString('base64'),
    atob: str => Buffer.from(str, 'base64').toString('binary'),
    crypto: globalThis.crypto,
    document,
    DOMParser: MockDOMParser,
    localStorage,
    Element: MockElement,
    HTMLElement: MockElement,
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    window: null,
  };
  sandbox.window = sandbox;
  const events = new EventTarget();
  sandbox.addEventListener = events.addEventListener.bind(events);
  sandbox.removeEventListener = events.removeEventListener.bind(events);
  sandbox.dispatchEvent = events.dispatchEvent.bind(events);
  sandbox.innerWidth = 1280;
  sandbox.innerHeight = 800;

  vm.createContext(sandbox);
  for (const file of ['util.js', 'folder-media.js', 'store.js', 'desktop-sticky-sync.js']) {
    const code = readFileSync(join(jsDir, file), 'utf8');
    vm.runInContext(code, sandbox, { filename: file });
  }
  // Expose top-level const bindings from script scope.
  return vm.runInContext('({ esc, uid, extractTags, titleAndPreview, htmlToText, domToText, serializeCleanHtml, sanitizeHtml, htmlToMarkdown, markdownToHtml, textToHtml, MathEval, Bridge, CryptoBox, FolderMedia, Store, DesktopStickySync, window, document, localStorage, storage })', Object.assign(sandbox, { storage }));
}

test('MathEval evaluates expressions, functions, variables, and Chinese operators', () => {
  const ctx = createMockDom();
  assert.equal(ctx.MathEval.evaluate('2 + 3 * 4').value, 14);
  assert.equal(ctx.MathEval.evaluate('(2 + 3) × 4 ÷ 2').value, 10);
  assert.equal(ctx.MathEval.evaluate('5!').value, 120);
  assert.equal(ctx.MathEval.evaluate('50% * 200').value, 100);
  assert.equal(ctx.MathEval.evaluate('sqrt(16) + 2^3').value, 12);
  assert.equal(ctx.MathEval.lineResult('月费 * 12 * 0.85 =', ['月费 = 28']), '285.6');
  assert.equal(ctx.MathEval.lineResult('合计：单价 * 数量 =', ['单价 = 15', '数量 = 4']), '60');
  assert.equal(ctx.MathEval.lineResult('42 =', []), null);
});

test('Tag extraction, title/preview, and Markdown conversion preserve core semantics', () => {
  const ctx = createMockDom();
  const tags = ctx.extractTags('项目计划 #工作 #设计/UI，#待读 #工作');
  assert.deepEqual([...tags], ['工作', '设计/ui', '待读']);

  const html = ctx.markdownToHtml('# 会议纪要\n\n- [x] 已完成\n- [ ] 待跟进\n\n> 引用一段\n\n**加粗** 与 ~~删除线~~');
  assert.match(html, /<h1>会议纪要<\/h1>/);
  assert.match(html, /data-checked="true"/);
  assert.match(html, /data-checked="false"/);
  assert.match(html, /<blockquote>引用一段<\/blockquote>/);
  assert.match(html, /<b>加粗<\/b>/);

  const md = ctx.htmlToMarkdown(html);
  assert.match(md, /# 会议纪要/);
  assert.match(md, /- \[x\] 已完成/);
  assert.match(md, /- \[ \] 待跟进/);
  assert.match(md, /> 引用一段/);
  assert.match(md, /\*\*加粗\*\*/);
});

test('Folder traversal is breadth-first, cycle-safe, and scans a large tree only once', async () => {
  const { Store } = createMockDom();
  await Store.init();
  const folders = Store.data.folders;
  folders.push(
    { id: 'root', parentId: 'leaf' },
    { id: 'other-leaf', parentId: 'b' },
    { id: 'a', parentId: 'root' },
    { id: 'b', parentId: 'root' },
    { id: 'leaf', parentId: 'a' },
  );
  const tail = Array.from({ length: 2000 }, (_, i) => 'child-' + i);
  tail.forEach(id => folders.push({ id, parentId: 'leaf' }));
  let reads = 0;
  Store.data.folders = new Proxy(folders, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key) && ++reads > folders.length) {
        assert.fail('descendant lookup rescanned the folder table');
      }
      return target[key];
    },
  });
  assert.deepEqual([...Store.descendantFolderIds('root')], ['root', 'a', 'b', 'leaf', 'other-leaf', ...tail]);
  Store.data.folders = folders;
});

test('Batch import reuses paths by parent, keeps the first name match and preserves both note orders', async () => {
  const { Store } = createMockDom();
  await Store.init();
  const first = Store.createFolder('Project', null);
  Store.createFolder('PROJECT', null);
  const other = Store.createFolder('Other', null);
  const notes = Store.data.notes;
  const original = [...notes];
  const created = Store.importParsedNotes([
    { folders: [' project ', 'Child'], content: 'First' },
    { folders: ['PROJECT', 'child'], content: 'Second' },
    { folders: ['Other', 'Child'], content: 'Third' },
    { folders: [Store.getFolder('notes').name], content: 'Fourth' },
    { folders: [], content: 'Fifth' },
  ], other.id);
  assert.deepEqual(Array.from(created, n => n.title), ['First', 'Second', 'Third', 'Fourth', 'Fifth']);
  assert.equal(Store.data.notes, notes);
  assert.deepEqual([...notes], [...created].reverse().concat(original));
  for (const note of created) assert.equal(Store.getNote(note.id), note);
  assert.equal(Store.getFolder(created[0].folderId).parentId, first.id);
  assert.equal(created[0].folderId, created[1].folderId);
  assert.equal(Store.getFolder(created[2].folderId).parentId, other.id);
  assert.notEqual(created[3].folderId, 'notes');
  assert.equal(created[4].folderId, other.id);
});

test('Batch import indexes existing folder names once and does not publish a failed batch', async () => {
  const { Store } = createMockDom();
  await Store.init();
  const count = 1000;
  let reads = 0;
  let last;
  for (let i = 0; i < count; i++) {
    last = Store.createFolder('Folder ' + i, null);
    const name = last.name;
    Object.defineProperty(last, 'name', { get() { reads++; return name; } });
  }
  const item = { folders: ['folder 999'], content: 'Imported' };
  const batch = Store.importParsedNotes(Array(64).fill(item), 'notes');
  assert.ok(batch.every(n => n.folderId === last.id));
  assert.ok(reads <= count, 'folder names should not be rescanned for every imported item');

  const before = JSON.stringify(Store.data);
  assert.throws(() => Store.importParsedNotes([
    { folders: ['New parent', 'New child'], content: 'Not committed' },
    { get content() { throw new Error('bad item'); } },
  ], 'notes'), /bad item/);
  assert.equal(JSON.stringify(Store.data), before);
});

test('sanitizeHtml strips scripts/iframes/javascript hrefs/SVG data URIs and validates data-file', () => {
  const ctx = createMockDom();
  const dirty = '<div>Hello<script>alert(1)</script><iframe src="https://evil.test"></iframe><a href="javascript:alert(1)">bad</a><a href="https://example.com">ok</a><img src="data:image/svg+xml;base64,PHN2Zz4="><img src="https://media.memo/20261207_120000_aabbccdd.png" data-file="../../evil.png"><img src="https://media.memo/20261207_120000_aabbccdd.png" data-file="20261207_120000_aabbccdd.png"></div>';
  const clean = ctx.sanitizeHtml(dirty);
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /<iframe/i);
  assert.doesNotMatch(clean, /javascript:/i);
  assert.doesNotMatch(clean, /svg\+xml/i);
  assert.doesNotMatch(clean, /\.\.\/evil\.png/);
  assert.match(clean, /https:\/\/example\.com/);
  assert.match(clean, /data-file="20261207_120000_aabbccdd\.png"/);
});

test('serializeCleanHtml strips editor scaffolding without cloning heavy card internals', () => {
  const ctx = createMockDom();
  const root = ctx.document.createElement('div');
  root.innerHTML = '<h1><span class="sec-fold-gutter">svg</span>标题<span class="find-hit current">命中</span></h1>' +
    '<div class="sec-hidden">正文</div>' +
    '<div><img src="https://media.memo/20261207_120000_aabbccdd.png" class="img-md sel"></div>' +
    '<div class="att-card" contenteditable="false" data-file="20261207_120000_aabbccdd.pdf" data-name="spec.pdf"><iframe class="pdf-frame" src="https://media.memo/20261207_120000_aabbccdd.pdf"></iframe><button>打开</button></div>';
  const out = ctx.serializeCleanHtml(root);
  assert.doesNotMatch(out, /sec-fold-gutter/);
  assert.doesNotMatch(out, /find-hit/);
  assert.doesNotMatch(out, /sec-hidden/);
  assert.doesNotMatch(out, /\bsel\b/);
  assert.doesNotMatch(out, /<iframe/);
  assert.doesNotMatch(out, /<button/);
  assert.match(out, /<h1>标题命中<\/h1>/);
  assert.match(out, /data-name="spec\.pdf"[^>]*><\/div>/);
});

test('CryptoBox maintains backward compatibility with legacy 120k/no-AAD ciphertexts and binds AAD on v2', async () => {
  const ctx = createMockDom();
  // Simulate a legacy v0.0.6 vault (120,000 iterations, no iterations field, no v:2 AAD)
  const enc = new TextEncoder();
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const rawVault = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const km = await globalThis.crypto.subtle.importKey('raw', enc.encode('legacy-pw'), 'PBKDF2', false, ['deriveKey']);
  const wrapKey = await globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' },
    km, { name: 'AES-GCM', length: 256 }, false, ['encrypt']
  );
  const wrapped = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, rawVault);
  const legacyKey = await globalThis.crypto.subtle.importKey('raw', rawVault, { name: 'AES-GCM' }, false, ['encrypt']);
  const ctIv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ctBuf = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: ctIv }, legacyKey, enc.encode('<p>legacy</p>'));
  const toB64 = b => Buffer.from(b).toString('base64');

  const legacyCfg = { salt: toB64(salt), iv: toB64(iv), wrapped: toB64(wrapped), hint: 'old' };
  const unlocked = await ctx.CryptoBox.unlockVault('legacy-pw', legacyCfg);
  const legacyPack = { iv: toB64(ctIv), ct: toB64(ctBuf) };
  assert.equal(await ctx.CryptoBox.decryptText(unlocked, legacyPack, 'note:n1'), '<p>legacy</p>');

  // v2 ciphertext must bind AAD and reject swapping to another note id
  const v2Pack = await ctx.CryptoBox.encryptText(unlocked, '<p>v2</p>', 'note:n1');
  assert.equal(v2Pack.v, 2);
  assert.equal(await ctx.CryptoBox.decryptText(unlocked, v2Pack, 'note:n1'), '<p>v2</p>');
  await assert.rejects(() => ctx.CryptoBox.decryptText(unlocked, v2Pack, 'note:n2'));
});

test('Store lockNote triggers secureBackup and caches unmodified folder vault ciphertexts', async () => {
  const ctx = createMockDom();
  const { Store } = ctx;
  const saveCalls = [];
  let savedStore = null;
  Store.setStorageAdapter({
    async load(backup) { return { storeJson: backup ? null : savedStore, migratedNotes: [], dataPath: 'mem' }; },
    async save(payload) { saveCalls.push(payload); savedStore = payload.json; return { ok: true }; },
  });
  await Store.init();
  await Store.setupPassword('pw-strong', 'h');
  const note = Store.createNote('notes', '<h1>机密</h1><div>敏感明文</div>');
  await Store.flush(true);
  const beforeCalls = saveCalls.length;
  await Store.lockNote(note);
  const lockCall = saveCalls[saveCalls.length - 1];
  assert.ok(saveCalls.length > beforeCalls);
  assert.equal(lockCall.secureBackup, true, 'lockNote must rotate backup securely');
  assert.doesNotMatch(lockCall.json, /敏感明文/);

  // Protect a folder and verify unmodified vault ciphertext is reused on subsequent saves
  const pf = Store.createFolder('加密库', null);
  Store.createNote(pf.id, '<h1>隐私笔记</h1>');
  await Store.protectFolder(pf.id);
  const disk1 = JSON.parse(saveCalls[saveCalls.length - 1].json);
  const vault1 = disk1.folders.find(x => x.id === pf.id).vault;
  // Edit an unrelated public note
  const pubNote = Store.createNote('notes', '<h1>公开笔记</h1>');
  await Store.updateNoteHtml(pubNote, '<h1>公开笔记2</h1>', true);
  await Store.flush(true);
  const disk2 = JSON.parse(saveCalls[saveCalls.length - 1].json);
  const vault2 = disk2.folders.find(x => x.id === pf.id).vault;
  assert.deepEqual(vault2, vault1, 'unmodified protected folder should reuse cached ciphertext');
});

test('Store duplicates locked notes under a new ID without publishing plaintext, even mid-save', async () => {
  const { Store, CryptoBox, FolderMedia, localStorage } = createMockDom();
  await Store.init();
  await Store.setupPassword('copy-password', '');
  const image = '20261207_120000_aabbccdd.png';
  const html = '<h1>标题</h1><div>私密正文 #私密标签</div><img src="https://media.memo/' + image + '">';
  const original = Store.createNote('notes', html);
  original.paper = 'grid';
  await Store.lockNote(original);
  const before = Store.data.notes.length;
  const encrypt = CryptoBox.encryptText;
  CryptoBox.encryptText = async (...args) => {
    assert.equal(Store.data.notes.length, before);
    await Store.flush(true);
    assert.doesNotMatch(localStorage.getItem('memo_v2_store'), /私密正文|私密标签|aabbccdd/);
    return encrypt(...args);
  };
  const copy = await Store.duplicateNote(original);
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.paper, original.paper);
  assert.equal(copy.locked, true);
  assert.equal(copy.html, '');
  assert.equal(copy.plain, original.title);
  assert.equal(copy.thumb, null);
  assert.equal(copy.attachments.length, 0);
  assert.equal(copy.history.length, 0);
  await Store.flushForUpdate();
  for (const key of ['memo_v2_store', 'memo_v2_store_backup']) {
    assert.doesNotMatch(localStorage.getItem(key), /私密正文|私密标签|aabbccdd/);
  }
  const vaultKey = await CryptoBox.unlockVault('copy-password', Store.data.lockConfig);
  assert.equal(await CryptoBox.decryptText(vaultKey, copy.enc, 'note:' + copy.id), html);
  await assert.rejects(() => CryptoBox.decryptText(vaultKey, copy.enc, 'note:' + original.id));
  assert.deepEqual([...(await FolderMedia.collectAllReferences([copy], vaultKey))], [image]);

  CryptoBox.encryptText = async (...args) => {
    await Store.lockSessionNow();
    return encrypt(...args);
  };
  await assert.rejects(() => Store.duplicateNote(original), /锁定状态/);
  await assert.rejects(() => Store.duplicateNote(original), /请先解锁/);
  assert.equal(Store.data.notes.length, before + 1);
  assert.equal(await Store.getNoteHtml(copy), null);
});

test('Store password change replaces both the current and backup key wrapping', async () => {
  const { Store, CryptoBox, localStorage } = createMockDom();
  await Store.init();
  await Store.setupPassword('old-password', 'old-hint');
  const note = Store.createNote('notes', '<h1>标题</h1><div>私密正文</div>');
  await Store.lockNote(note);
  await Store.flushForUpdate();
  await Store.changePassword('old-password', 'new-password', 'new-hint');
  const primary = localStorage.getItem('memo_v2_store');
  assert.equal(localStorage.getItem('memo_v2_store_backup'), primary);
  const { lockConfig } = JSON.parse(primary);
  assert.equal(lockConfig.hint, 'new-hint');
  await assert.rejects(() => CryptoBox.unlockVault('old-password', lockConfig));
  const key = await CryptoBox.unlockVault('new-password', lockConfig);
  assert.match(await CryptoBox.decryptText(key, note.enc, 'note:' + note.id), /私密正文/);
});

test('Failed password setup and rotation cannot leak into a later queued save', async () => {
  const { Store, Bridge, localStorage, window } = createMockDom();
  await Store.init();
  window.console = { error() {} };
  const call = Bridge.call;
  let fail = true;
  let queued;
  Bridge.call = async (cmd, payload) => {
    if (cmd === 'saveStore' && fail) {
      fail = false;
      const candidate = JSON.parse(payload.json).lockConfig;
      assert.equal(Store.getPasswordHint(), candidate.hint === 'new-hint' ? 'old-hint' : '');
      Store.createNote('notes', '<div>Other edit</div>');
      queued = Store.flush(true);
      throw new Error('disk full');
    }
    return call(cmd, payload);
  };
  const disk = () => JSON.parse(localStorage.getItem('memo_v2_store'));
  await assert.rejects(Store.setupPassword('failed', 'failed-hint'), /密码未保存.*disk full/);
  await queued;
  assert.equal(Store.hasPassword(), false);
  assert.equal(Store.isUnlockedSession(), false);
  assert.ok(!disk().lockConfig);
  await Store.setupPassword('old', 'old-hint');
  const before = disk().lockConfig;
  await assert.rejects(Store.changePassword('wrong', 'new', 'new-hint'), { code: 'PASSWORD_INVALID' });
  fail = true;
  await assert.rejects(Store.changePassword('old', 'new', 'new-hint'), /密码未保存.*disk full/);
  await queued;
  assert.deepEqual(disk().lockConfig, before);
  assert.equal(Store.getPasswordHint(), 'old-hint');
  assert.equal(await Store.unlockWithPassword('old'), true);
  assert.equal(await Store.unlockWithPassword('new'), false);
});

test('Password committed before media failure stays valid and reports a warning', async () => {
  const { Store, FolderMedia, localStorage, window } = createMockDom();
  await Store.init();
  window.console = { error() {} };
  const unlock = FolderMedia.unlock;
  FolderMedia.unlock = async () => { throw new Error('media unavailable'); };
  const setup = await Store.setupPassword('old', 'old-hint');
  assert.match(setup.warning, /新密码已生效.*media unavailable/);
  assert.equal(Store.hasPassword(), true);
  assert.equal(Store.isUnlockedSession(), false);
  FolderMedia.unlock = unlock;
  assert.equal(await Store.unlockWithPassword('old'), true);

  let attempts = 0;
  FolderMedia.prepare = async () => async () => {
    if (++attempts === 1) throw new Error('media finalize failed');
  };
  const result = await Store.changePassword('old', 'new', 'new-hint');
  assert.match(result.warning, /新密码已生效.*media finalize failed/);
  assert.equal(Store.getPasswordHint(), 'new-hint');
  assert.equal(Store.getSaveStatus().status, 'error');
  await Store.flushForUpdate();
  assert.equal(attempts, 2);
  assert.equal(JSON.parse(localStorage.getItem('memo_v2_store')).lockConfig.hint, 'new-hint');
  assert.equal(await Store.unlockWithPassword('new'), true);
});

test('Changing the password preserves sealed folders until they are explicitly unlocked', async () => {
  const { Store } = createMockDom();
  await Store.init();
  await Store.setupPassword('old', '');
  const folder = Store.createFolder('Private', null);
  const note = Store.createNote(folder.id, '<div>Private content</div>');
  await Store.protectFolder(folder.id);
  await Store.lockSessionNow();
  await Store.changePassword('old', 'new', '');
  assert.equal(Store.isFolderSealed(folder.id), true);
  assert.equal(Store.isUnlockedSession(), false);
  assert.equal(Store.getNote(note.id), null);
  assert.equal(await Store.unlockWithPassword('new'), true);
  assert.equal(Store.getNote(note.id).html, note.html);
});

test('A browser backup failure after committing the new password is not reported as a failed rotation', async () => {
  const { Store, localStorage, window } = createMockDom();
  await Store.init();
  window.console = { error() {} };
  await Store.setupPassword('old', 'old-hint');
  const set = localStorage.setItem;
  localStorage.setItem = (key, value) => {
    if (key === 'memo_v2_store_backup') throw new DOMException('No room', 'QuotaExceededError');
    set(key, value);
  };
  const result = await Store.changePassword('old', 'new', 'new-hint');
  assert.match(result.warning, /新密码已生效.*备份/);
  assert.equal(Store.getPasswordHint(), 'new-hint');
  assert.equal(JSON.parse(localStorage.getItem('memo_v2_store')).lockConfig.hint, 'new-hint');
  assert.equal(localStorage.getItem('memo_v2_store_backup'), null);
});

test('A delayed native password save blocks later snapshots and still accepts a late reply', async () => {
  let receive, hold, heldId;
  const writes = [];
  const webview = {
    addEventListener(type, cb) { if (type === 'message') receive = cb; },
    postMessage(raw) {
      const { reqId, cmd, payload } = JSON.parse(raw);
      if (cmd === 'saveStore') {
        writes.push(JSON.parse(payload.json));
        if (hold) { heldId = reqId; hold(); hold = null; return; }
      }
      receive({ data: { reqId, ok: true, data: cmd === 'loadStore' ? { storeJson: null } : { ok: true } } });
    },
  };
  const { Store, window, document } = createMockDom(webview);
  await Store.init();
  const timers = new Map();
  window.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn; };
  window.clearTimeout = fn => timers.delete(fn);
  const started = new Promise(resolve => { hold = resolve; });
  const setup = Store.setupPassword('password', 'hint');
  await started;
  const advisory = [...timers.keys()].find(fn => timers.get(fn) === 30000);
  advisory();
  assert.match(document.querySelector('#toast').textContent, /尚未收到保存确认/);
  assert.equal(Store.hasPassword(), false);
  Store.createNote('notes', '<div>Later edit</div>');
  const later = Store.flushForUpdate();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 2, 'only initialization and the unconfirmed setup have been sent');
  assert.equal(Store.getSaveStatus().status, 'saving');
  receive({ data: { reqId: heldId, ok: true, data: { ok: true } } });
  assert.equal((await setup).warning, '');
  await later;
  assert.equal(writes.length, 3);
  assert.equal(writes[2].lockConfig.hint, 'hint');
  assert.equal(writes[2].notes[0].html, '<div>Later edit</div>');
});

test('Sticky edits share one autosave, suppress stale replies and recover after failure', async () => {
  const { Store, Bridge, DesktopStickySync, window } = createMockDom();
  await Store.init();
  const note = Store.createNote('notes', '<div>Initial</div>');
  Store.settings.desktopNoteId = note.id;
  await Store.flushForUpdate();
  const timers = new Map();
  window.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn; };
  window.clearTimeout = fn => timers.delete(fn);
  window.Editor = {};
  window.console = { error() {} };
  const sync = DesktopStickySync.create({ refreshNoteRowInList() {} });
  const edits = [], statuses = [];
  let slow, fail;
  Bridge.call = async (cmd, payload) => {
    if (cmd === 'setDesktopNoteStatus') statuses.push([payload.noteId, payload.seq, payload.saved]);
    if (cmd !== 'saveStore') return;
    edits.push(JSON.parse(payload.json).notes[0].html);
    if (slow) await slow;
    if (fail) throw new Error('disk full');
  };
  const edit = seq => sync.handleDesktopNoteAction({ type: 'editHtml', seq, noteId: note.id, html: '<div>' + seq + '</div>' });
  const autosave = () => {
    const timer = [...timers.keys()].find(fn => timers.get(fn) === 700);
    return timer();
  };
  await edit(1);
  await edit(2);
  assert.deepEqual([...timers.values()], [700]);
  await autosave();
  assert.deepEqual(edits, ['<div>2</div>']);
  assert.deepEqual(statuses, [[note.id, 2, true]]);
  let release;
  slow = new Promise(resolve => { release = resolve; });
  await edit(3);
  const pending = autosave();
  await Promise.resolve();
  assert.equal(edits[1], '<div>3</div>');
  await edit(4);
  const queued = autosave();
  await edit(5);
  release();
  await Promise.all([pending, queued]);
  assert.equal(edits.length, 2, 'an obsolete queued autosave should not rewrite the latest edit');
  assert.equal(statuses.length, 1);
  assert.equal(Store.getSaveStatus().status, 'saving');
  fail = true;
  await autosave();
  assert.deepEqual(statuses[1], [note.id, 5, false]);
  fail = false;
  await Store.flush(false);
  assert.deepEqual(statuses[2], [note.id, 5, true]);
  Store.updateNoteHtml = async () => { throw new Error('rejected'); };
  await edit(6);
  await Store.flushForUpdate();
  assert.deepEqual(statuses.slice(3), [[note.id, 6, false]]);
});

test('History reuses plain text and falls back for older notes without a plain field', async () => {
  const { Store, document } = createMockDom();
  await Store.init();
  const first = Store.createNote('notes', '<div>abc def</div>');
  const legacy = Store.createNote('notes', '<div>ghi jkl</div>');
  delete legacy.plain;
  const create = document.createElement;
  let parses = 0;
  document.createElement = tag => { if (tag === 'template') parses++; return create(tag); };
  await Store.updateNoteHtml(first, '<div>new</div>');
  assert.equal(parses, 1);
  assert.equal(first.history[0].chars, 6);
  await Store.updateNoteHtml(legacy, '<div>new</div>');
  assert.equal(parses, 3);
  assert.equal(legacy.history[0].chars, 6);
});

test('Store updates the active idle timer immediately when the setting changes', async () => {
  const { Store, window } = createMockDom();
  const timers = new Map();
  window.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn; };
  window.clearTimeout = fn => timers.delete(fn);
  await Store.init();
  await Store.setupPassword('timer-password', '');
  assert.deepEqual([...timers.values()], [15 * 60000]);
  Store.setAutoLockMinutes(0);
  assert.equal(timers.size, 0);
  Store.setAutoLockMinutes(5);
  assert.deepEqual([...timers.values()], [5 * 60000]);
  Store.setAutoLockMinutes(30);
  assert.deepEqual([...timers.values()], [30 * 60000]);
  await timers.keys().next().value();
  assert.equal(Store.isUnlockedSession(), false);
});

test('CryptoBox encrypts, decrypts, rewraps, and rejects wrong passwords', async () => {
  const ctx = createMockDom();
  const { config, vaultKey } = await ctx.CryptoBox.createVault('s3cr3t!', 'test-hint');
  assert.equal(config.hint, 'test-hint');
  const ct = await ctx.CryptoBox.encryptText(vaultKey, '<h1>机密内容</h1>');
  const pt = await ctx.CryptoBox.decryptText(vaultKey, ct);
  assert.equal(pt, '<h1>机密内容</h1>');

  await assert.rejects(() => ctx.CryptoBox.unlockVault('wrong', config));
  const unlocked = await ctx.CryptoBox.unlockVault('s3cr3t!', config);
  assert.equal(await ctx.CryptoBox.decryptText(unlocked, ct), '<h1>机密内容</h1>');

  const rewrapped = await ctx.CryptoBox.rewrapVault(unlocked, 'new-pass', 'new-hint');
  const unlocked2 = await ctx.CryptoBox.unlockVault('new-pass', rewrapped);
  assert.equal(await ctx.CryptoBox.decryptText(unlocked2, ct), '<h1>机密内容</h1>');
});

test('Store CRUD, smart folders, single-note lock, protected folder vault, and backup recovery', async () => {
  const ctx = createMockDom();
  const { Store, localStorage } = ctx;
  await Store.init();
  assert.ok(Store.data.notes.length >= 1);

  const f = Store.createFolder('私密项目', null);
  const n = Store.createNote(f.id, '<h1>计划</h1><div>内容 #重要</div><ul class="checklist"><li data-checked="false">任务一</li></ul>');
  assert.equal(Store.getNote(n.id), n);
  assert.equal(n.title, '计划');
  assert.equal(n.hasUnchecked, true);
  assert.deepEqual([...n.tags], ['重要']);

  const sf = { id: 'sf_1', name: '待办', mode: 'all', rules: [{ field: 'tag', op: 'is', value: '重要' }, { field: 'checklist', op: 'unchecked' }] };
  assert.equal(Store.matchSmartFolder(n, sf), true);

  await Store.setupPassword('pw1234', 'hint');
  await Store.lockNote(n);
  assert.equal(n.locked, true);
  assert.equal(n.html, '');
  assert.equal(await Store.getNoteHtml(n), '<h1>计划</h1><div>内容 #重要</div><ul class="checklist"><li data-checked="false">任务一</li></ul>');

  const n2 = Store.createNote(f.id, '<h1>文件夹内普通笔记</h1><div>正文</div>');
  await Store.protectFolder(f.id);
  await Store.lockSessionNow();
  assert.equal(Store.isUnlockedSession(), false);
  assert.equal(Store.isFolderSealed(f.id), true);
  assert.equal(Store.getNote(n2.id), null);

  assert.equal(await Store.unlockWithPassword('wrong'), false);
  assert.equal(await Store.unlockWithPassword('pw1234'), true);
  assert.equal(Store.isFolderSealed(f.id), false);
  assert.ok(Store.getNote(n2.id));

  // Verify corrupted primary store falls back to backup on re-init.
  const validJson = localStorage.getItem('memo_v2_store');
  localStorage.setItem('memo_v2_store_backup', validJson);
  localStorage.setItem('memo_v2_store', '{corrupted');
  await Store.init();
  assert.ok(Store.data.folders.some(x => x.id === f.id));
});

test('Audit P0 regressions: MathEval max/min/vars, sanitizeHtml fidelity, tag extraction, and locked note todo scrubbing', async () => {
  const ctx = createMockDom();
  const { MathEval, sanitizeHtml, extractTags, Store } = ctx;

  // MathEval P0 fixes: max(), min(1,200), x1 variable, Chinese multiply, full-width operators
  assert.equal(MathEval.evaluate('max(3, 5)', {}).value, 5);
  assert.equal(MathEval.evaluate('min(1,200)', {}).value, 1);
  assert.equal(MathEval.evaluate('min(1,2)', {}).value, 1);
  assert.equal(MathEval.evaluate('x1 + 2', { x1: 10 }).value, 12);
  assert.equal(MathEval.evaluate('月费 × 数量', { 月费: 28, 数量: 12 }).value, 336);
  assert.equal(MathEval.evaluate('1,200 + 3,400', {}).value, 4600);
  assert.equal(MathEval.lineResult('年费 = 28 * 12 =', []), '336');

  // sanitizeHtml preserves Memo rich semantics while still stripping dangerous markup
  const pasted = '<h1>标题</h1><div class="mono">const a = 1;</div><ul class="checklist"><li data-checked="true">Done</li></ul><mark class="hl-mint">Note</mark><a class="note-link" href="#note:n1" data-note-id="n1">Link</a><script>alert(1)</script>';
  const clean = sanitizeHtml(pasted);
  assert.ok(clean.includes('<h1>标题</h1>'));
  assert.ok(clean.includes('class="mono"'));
  assert.ok(clean.includes('class="checklist"'));
  assert.ok(clean.includes('data-checked="true"'));
  assert.ok(clean.includes('class="hl-mint"'));
  assert.ok(clean.includes('href="#note:n1"'));
  assert.ok(!clean.includes('<script>'));

  // extractTags supports Chinese delimiters and ignores hex colors that mix digits and letters;
  // pure numbers and hex-letter words (#123, #2024, #cafe, #add) stay as real tags
  const tags = extractTags('计划 #工作、#生活 颜色 #FF5733 #fff #1a2b3c 编号 #123');
  assert.deepEqual(tags, ['工作', '生活', '123']);
  assert.deepEqual(extractTags('#2024 #cafe #add #ff00ff80'), ['2024', 'cafe', 'add']);
  assert.deepEqual(extractTags('#B2B #B2C #b2b #f00 #0f0'), ['b2b', 'b2c']);

  // Locked note zeroes todoTotal and todoDone on disk
  await Store.init();
  await Store.setupPassword('pw1234', 'hint');
  const note = Store.createNote('notes', '<h1>Secret</h1><ul class="checklist"><li data-checked="false">Task 1</li><li data-checked="true">Task 2</li></ul>');
  assert.equal(note.todoTotal, 2);
  assert.equal(note.todoDone, 1);
  await Store.lockNote(note);
  assert.equal(note.todoTotal, 0);
  assert.equal(note.todoDone, 0);
});
