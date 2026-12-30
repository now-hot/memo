import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join, extname } from 'node:path';
import assert from 'node:assert/strict';

const repoRoot = process.cwd();
const webDir = join(repoRoot, 'src', 'WebUI');
const appVersion = readFileSync(join(repoRoot, 'VERSION'), 'utf8').trim();

function resolvePlaywrightPath() {
  const candidates = [
    process.env.PLAYWRIGHT_PATH,
    'C:/Users/kele/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs',
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

const pwPath = resolvePlaywrightPath();
if (!pwPath) {
  console.log('[e2e] Playwright not found locally; skipping browser E2E.');
  process.exit(0);
}

const { chromium } = await import(pathToFileURL(pwPath).href);
const chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const launchOpts = existsSync(chromePath) ? { headless: true, executablePath: chromePath } : { headless: true };

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const server = createServer((req, res) => {
  const rel = (req.url || '/').split('?')[0].replace(/^\/+/, '') || 'index.html';
  if (rel.includes('..')) { res.writeHead(404).end(); return; }
  const full = join(webDir, rel);
  if (!existsSync(full)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[extname(full)] || 'application/octet-stream' });
  res.end(readFileSync(full));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch(launchOpts);
const pageErrors = [];

try {
  // 1. Core workflow E2E on index.html
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.on('pageerror', e => pageErrors.push('index: ' + e.message));

    await page.goto(`${baseUrl}/index.html`);
    await page.locator('#editor').waitFor();
    await page.locator('#notelist .note-item').first().waitFor();

    // Create a new note and type title + checklist + math expression
    await page.click('#btn-compose');
    await page.waitForTimeout(80);
    await page.locator('#editor').click();
    await page.keyboard.type('E2E 回归测试笔记 #自动化');
    await page.keyboard.press('Enter');
    await page.keyboard.type('价格 = 30');
    await page.keyboard.press('Enter');
    await page.keyboard.type('总计：价格 * 4 =');
    await page.waitForTimeout(100);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.keyboard.type('[] 完成回归验证');
    await page.keyboard.press('Space');

    const editorHtml = await page.locator('#editor').innerHTML();
    assert.match(editorHtml, /E2E 回归测试笔记/);
    assert.match(editorHtml, /120/);
    assert.match(editorHtml, /class="checklist"/);

    // Undo / redo check
    await page.click('#btn-undo');
    await page.waitForTimeout(40);
    assert.equal(await page.locator('#btn-redo').isDisabled(), false);
    await page.click('#btn-redo');

    // Global search reveals the list and refreshes hits without reloading the selected note.
    await page.focus('#editor');
    await page.keyboard.press('Control+f');
    await page.click('#find-opt-case');
    await page.click('#find-done');
    await page.click('#esb-focus');
    assert.equal(await page.isVisible('#search'), false);
    await page.keyboard.press('Control+Shift+f');
    assert.equal(await page.isVisible('#search:focus'), true);
    const beforeSearch = await page.textContent('#editor');
    await page.fill('#search', 'e2e 回归');
    await page.locator('#editor .find-hit').filter({ hasText: 'E2E' }).first().waitFor();
    const hitCount = await page.locator('#notelist .note-item').count();
    assert.equal(hitCount, 1);
    await page.fill('#search', '价格');
    await page.locator('#editor .find-hit').filter({ hasText: '价格' }).first().waitFor();
    assert.equal(await page.locator('#editor .find-hit').count(), 2);
    await page.click('#search-clear');
    assert.equal(await page.locator('#editor .find-hit').count(), 0);
    assert.equal(await page.textContent('#editor'), beforeSearch);
    assert.equal(await page.isEnabled('#btn-undo'), true);

    // Filtering a gallery selection must also update the bulk action bar.
    await page.click('#view-seg button[data-view="gallery"]');
    await page.locator('#notelist .gcard').first().waitFor();
    for (const [query, count] of [['E2E 回归', 1], ['no-gallery-match-XYZ', 0]]) {
      await page.focus('#notelist');
      await page.keyboard.press('Control+a');
      assert.equal(await page.isVisible('#gallery-multi-bar'), true);
      await page.fill('#search', query);
      await page.waitForFunction(n => document.querySelectorAll('#notelist .gcard').length === n, count);
      assert.equal(await page.isVisible('#gallery-multi-bar'), false);
      await page.click('#search-clear');
    }
    await page.click('#view-seg button[data-view="list"]');
    await page.locator('#notelist .note-item').first().waitFor();

    // Find & replace inside editor (must skip non-editable cards and computed math spans)
    await page.locator('#editor').click();
    await page.keyboard.press('Control+f');
    const waitForCount = expected => page.waitForFunction(value =>
      document.querySelector('#find-count').textContent === value, expected);
    await page.fill('#find-input', '价格');
    await waitForCount('1 / 2');
    // Searching for computed math value "120" inside .math-res must NOT match or allow replacing it
    await page.fill('#find-input', '120');
    await waitForCount('0 项');
    // A zero-width Unicode match must advance past a surrogate pair.
    await page.locator('#editor').evaluate(ed => { ed.innerHTML = '<div>\u{20000}x</div>'; });
    await page.click('#find-opt-regex');
    await page.fill('#find-input', '(?=.)|x$');
    await waitForCount('0 项');
    await page.fill('#find-input', 'x|(?=.)');
    await waitForCount('1 / 1');
    await page.click('#find-done');

    // Enter on an empty parent must not discard its child checklist.
    await page.locator('#editor').evaluate(ed => {
      ed.innerHTML = '<ul class="checklist"><li><br><ul class="checklist"><li>子任务</li></ul></li></ul>';
      ed.focus();
      window.getSelection().collapse(ed.querySelector('li'), 0);
    });
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#editor li li').textContent(), '子任务');

    // Middle list item split preserves order (RichCore.splitOutList regression check)
    await page.evaluate(() => {
      const ed = document.querySelector('#editor');
      ed.innerHTML = '<h1>列表测试</h1><ul class="bullet"><li>第一项</li><li>第二项</li><li>第三项</li></ul>';
      const secondLi = ed.querySelectorAll('li')[1];
      const r = document.createRange();
      r.selectNodeContents(secondLi);
      r.collapse(false);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      Editor.toggleList('bullet');
    });
    const splitOrder = await page.evaluate(() =>
      Array.from(document.querySelector('#editor').children).map(el => el.tagName + ':' + el.textContent.trim())
    );
    assert.deepEqual(splitOrder, ['H1:列表测试', 'UL:第一项', 'DIV:第二项', 'UL:第三项']);

    // Re-enter our E2E note title so reload persistence check still matches
    await page.evaluate(() => {
      const ed = document.querySelector('#editor');
      ed.innerHTML = '<h1>E2E 回归测试笔记 #自动化</h1><div>正文验证</div>';
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Settings modal opens, defaults to pure-white + sage, switches theme style & accent color, and switches categories
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-style')), 'pure-white');
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-accent')), 'sage');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#editorpane')).backgroundColor), 'rgb(255, 255, 255)');
    await page.click('#btn-settings');
    await page.locator('.settings-sheet').waitFor();
    await page.locator('input[name="settings-style"][value="stationery"]').evaluate(el => el.click());
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-style')), 'stationery');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#editorpane')).backgroundColor), 'rgb(248, 245, 235)');
    await page.locator('input[name="settings-style"][value="sage"]').evaluate(el => el.click());
    await page.locator('input[name="settings-accent"][value="terracotta"]').evaluate(el => el.click());
    await page.locator('input[name="settings-theme"][value="dark"]').evaluate(el => el.click());
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-style')), 'sage');
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-accent')), 'terracotta');
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
    await page.click('#settings-tab-quick');
    await page.locator('#settings-panel-quick:not([hidden])').waitFor();
    await page.click('#settings-tab-privacy');
    await page.locator('#settings-panel-privacy:not([hidden])').waitFor();
    await page.click('.settings-sheet .modal-btn.primary');

    // Reload persistence verification (note + theme style/accent/mode)
    await page.waitForTimeout(1300);
    await page.reload();
    await page.locator('#notelist .note-item').first().waitFor();
    const listText = await page.locator('#notelist').textContent();
    assert.match(listText || '', /E2E 回归测试笔记/);
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-style')), 'sage');
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-accent')), 'terracotta');
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');

    await context.close();
  }

  // Long notes, IME composition, undo, and delayed link previews in a separate library.
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('pageerror', e => pageErrors.push('editor: ' + e.message));
    await page.goto(`${baseUrl}/index.html`);
    await page.waitForFunction(() => !!Editor.currentNoteId);
    const typing = await page.evaluate(async () => {
      const ed = $('#editor');
      const note = Store.createNote('notes', '<h1>\u200b&nbsp;<br></h1>');
      Editor.load(note, note.html, false);
      const emptyTitle = ed.classList.contains('is-empty') && ed.dataset.placeholder === '标题';
      Editor.load(note, '<div><hr></div>', false);
      const mediaOnly = !ed.classList.contains('is-empty');
      Editor.load(note, '<div>#草稿</div>' + '<div>正文</div>'.repeat(100), false);
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await frame();
      const original = domToText;
      let editorScans = 0;
      domToText = root => { if (root === ed) editorScans++; return original(root); };
      try {
        ed.firstChild.firstChild.appendData('本');
        ed.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: '本' }));
        Editor.flushPendingChange();
        await frame();
        const tags = Array.from(CSS.highlights.get('memo-hashtag') || [], range => range.toString());
        const indexedTags = note.tags;
        Editor.load(note, '<h1 data-collapsed="true">题</h1><ul class="checklist"><li data-checked="true">甲</li><li>乙</li></ul>', false);
        ed.querySelector('h1').lastChild.appendData('头');
        ed.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: '头' }));
        Editor.flushPendingChange();
        await frame();
        return { emptyTitle, mediaOnly, editorScans, tags, indexedTags, collapsed: !!ed.querySelector('ul.sec-hidden'),
          words: $('#esb-words').textContent, todo: $('#esb-todo').textContent };
      } finally { domToText = original; }
    });
    assert.deepEqual(typing, { emptyTitle: true, mediaOnly: true, editorScans: 0, tags: ['#草稿本'], indexedTags: ['草稿本'],
      collapsed: true, words: '4 字', todo: '待办 1/2' });
    const longFind = await page.evaluate(async () => {
      const note = Store.createNote('notes', '<div>' + '中'.repeat(2050) + '</div><div>中</div>');
      Editor.load(note, note.html, false);
      Editor.openFindBar(true, '');
      const input = $('#find-input');
      input.dispatchEvent(new CompositionEvent('compositionstart'));
      input.value = '中';
      input.dispatchEvent(new InputEvent('input', { isComposing: true }));
      const imeEnter = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, cancelable: true });
      input.dispatchEvent(imeEnter);
      await new Promise(resolve => setTimeout(resolve, 120));
      const duringIme = $('#find-count').textContent;
      input.dispatchEvent(new CompositionEvent('compositionend'));
      // A command before the debounce elapses must use the new query.
      $('#find-prev').click();
      const last = $('#find-count').textContent;
      const lastInSecond = !!$('#editor > div:last-child .find-hit.current');
      $('#find-next').click();
      const painted = $$('#editor .find-hit').length;
      $('#replace-input').value = 'ONE';
      $('#replace-one').click();
      $('#replace-input').value = 'A';
      $('#replace-all').click();
      const count = $('#find-count').textContent;
      const after = $('#editor').textContent;
      Editor.undo();
      const undo = $('#editor').textContent;
      Editor.undo();
      const original = $('#editor').textContent;
      Editor.redo();
      Editor.redo();
      return { duringIme, prevented: imeEnter.defaultPrevented, last, lastInSecond, painted, count,
        after, undo, original, redo: $('#editor').textContent, persisted: !note.html.includes('find-hit') && !note.html.includes('中') };
    });
    assert.equal(longFind.duringIme, '');
    assert.equal(longFind.prevented, false);
    assert.equal(longFind.last, '2051 / 2051');
    assert.equal(longFind.lastInSecond, true);
    assert.ok(longFind.painted > 0 && longFind.painted < 2051);
    assert.equal(longFind.count, '已替换 2050 处');
    assert.equal(longFind.after, 'ONE' + 'A'.repeat(2050));
    assert.equal(longFind.undo, 'ONE' + '中'.repeat(2050));
    assert.equal(longFind.original, '中'.repeat(2051));
    assert.equal(longFind.redo, longFind.after);
    assert.equal(longFind.persisted, true);

    const inline = await page.evaluate(() => {
      const note = Store.createNote('notes', '<h1 data-collapsed="true">标题</h1><div><b>a</b><i>bab</i></div>' +
        '<div>a<br>b</div><table><tr><td>ab</td><td>a</td><td>b</td></tr></table>' +
        '<ul><li>ab<ul><li>ab</li></ul></li></ul><div contenteditable="false">ab</div>');
      Editor.load(note, note.html, false);
      const ed = $('#editor');
      ed.focus();
      window.getSelection().collapse($('h1', ed).lastChild, 0);
      const bracket = new KeyboardEvent('keydown', { key: ']', ctrlKey: true, altKey: true,
        modifierAltGraph: true, bubbles: true, cancelable: true });
      ed.dispatchEvent(bracket);
      const collapsed = $('h1', ed).dataset.collapsed;
      Editor.openFindBar(true, 'ab');
      const expanded = !$('.find-hit.current').closest('.sec-hidden');
      const count = $('#find-count').textContent;
      $('#replace-input').value = 'XYZ';
      $('#replace-one').click();
      $('#replace-input').value = 'Q';
      $('#replace-all').click();
      return { count, collapsed, expanded, prevented: bracket.defaultPrevented, html: Editor.getCleanHtml() };
    });
    assert.equal(inline.prevented, false);
    assert.equal(inline.collapsed, 'true');
    assert.equal(inline.expanded, true);
    assert.equal(inline.count, '1 / 5');
    assert.match(inline.html, /<b>XYZ<\/b><i>Q<\/i>/);
    assert.match(inline.html, /a<br>b/);
    assert.match(inline.html, /<td>Q<\/td><td>a<\/td><td>b<\/td>/);
    assert.match(inline.html, /<li>Q<ul><li>Q<\/li>/);
    assert.match(inline.html, /contenteditable="false">ab/);
    const cardResults = await page.evaluate(async () => {
      const originalModal = UI.modal;
      const oldCall = Bridge.call;
      let resolveMeta;
      let validation;
      const urls = ['http://nas:5000', 'https://[::1]:5001', 'nas', 'https://bad port.invalid'];
      UI.modal = async opts => {
        const input = { type: 'url', url: 'https://card.invalid/demo', label: '', asCard: true };
        validation = urls.map(url => opts.validate({ ...input, url }) === null);
        return input;
      };
      Bridge.call = (cmd, payload) => cmd === 'fetchUrlMeta'
        ? new Promise(resolve => { resolveMeta = resolve; }) : oldCall(cmd, payload);
      const results = [];
      try {
        Editor.closeFindBar();
        for (const when of ['before-redo', 'after-redo', 'during-input', 'abandoned', 'background']) {
          const note = Store.createNote('notes', '<div>original</div>');
          Editor.load(note, note.html, false);
          Editor.focusEnd();
          const done = Editor.openAddLinkDialog();
          await Promise.resolve();
          if (when === 'background') {
            const other = Store.createNote('notes', '<div>other</div>');
            Editor.load(other, other.html, false);
          } else {
            Editor.undo();
            if (when === 'after-redo' || when === 'during-input') Editor.redo();
            if (when === 'abandoned' || when === 'during-input') {
              Editor.focusEnd();
              document.execCommand('insertText', false, ' keep');
            }
          }
          resolveMeta({ title: 'Final title', desc: 'preview', host: 'card.invalid' });
          await done;
          const resolvedEarly = !!$('#editor .link-card');
          if (when === 'before-redo') Editor.redo();
          if (when === 'background') Editor.load(note, note.html, false);
          Editor.flushPendingChange();
          const title = $('#editor .lc-title')?.textContent || '';
          const kept = $('#editor').textContent.includes('keep');
          const saved = note.html.includes('Final title');
          const stale = note.html.includes('data-lc-id');
          Editor.undo();
          const undoTitle = $('#editor .lc-title')?.textContent || '';
          results.push({ when, resolvedEarly, title, kept, saved, stale, undoTitle });
        }
      } finally { UI.modal = originalModal; Bridge.call = oldCall; }
      return { validation, results };
    });
    assert.deepEqual(cardResults.validation, [true, true, false, false]);
    for (const result of cardResults.results) {
      assert.equal(result.resolvedEarly, ['after-redo', 'during-input'].includes(result.when), result.when);
      assert.equal(result.title, result.when === 'abandoned' ? '' : 'Final title', result.when);
      assert.equal(result.saved, result.when !== 'abandoned', result.when);
      assert.equal(result.stale, false, result.when);
      assert.equal(result.kept, ['abandoned', 'during-input'].includes(result.when), result.when);
      assert.equal(result.undoTitle, result.when === 'during-input' ? 'Final title' : '', result.when);
    }
    await context.close();
  }

  // 2. Desktop sticky page E2E (sticky.html with mock webview host)
  {
    const context = await browser.newContext({ viewport: { width: 380, height: 420 } });
    const page = await context.newPage();
    page.on('pageerror', e => pageErrors.push('sticky: ' + e.message));
    page.on('requestfailed', req => {
      if (req.resourceType() === 'script') console.error('[sticky]', req.url(), req.failure());
    });
    await page.addInitScript(() => {
      const listeners = [];
      window.__sent = [];
      window.__emitHost = (data) => listeners.forEach(fn => fn({ data }));
      window.chrome = {
        webview: {
          addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
          postMessage(msg) { window.__sent.push(msg); },
        },
      };
    });
    await page.goto(`${baseUrl}/sticky.html`);
    assert.deepEqual(pageErrors, [], 'sticky scripts should initialize without errors');
    await page.evaluate(() => {
      window.__emitHost({
        type: 'state',
        pinned: false,
        sealed: false,
        autoSortChecklist: true,
        note: { id: 'n1', title: '测试便签', html: '<h1>测试便签</h1><ul class="checklist"><li data-checked="false">买牛奶</li></ul>', color: 'auto', editable: true, ackSeq: 0 },
        notes: [
          { id: 'n1', title: '测试便签', preview: '买牛奶', color: 'auto', pinned: true, todoDone: 0, todoTotal: 1 },
          { id: 'n2', title: '第二条便签', preview: '键盘切换验证', color: 'mint', pinned: true, todoDone: 0, todoTotal: 0 },
        ],
      });
    });
    await page.locator('#st-editor h1').waitFor();
    await page.locator('#st-editor h1').click();
    await page.keyboard.press('End');
    await page.keyboard.type('X');
    // Optimistic title updates immediately without waiting for host ack
    const optTitle = await page.locator('#st-title').textContent();
    assert.equal(optTitle, '测试便签X');
    await page.keyboard.press('Enter');
    await page.keyboard.type('补充一条');
    await page.waitForTimeout(220);
    const edits = await page.evaluate(() => window.__sent.filter(m => m.type === 'editHtml'));
    assert.ok(edits.length >= 1);
    assert.match(edits[edits.length - 1].html, /补充一条/);
    const statuses = await page.evaluate(({ seq, noteId }) => {
      const report = (id, version, saved) => {
        window.__emitHost({ type: 'status', noteId: id, seq: version, saved });
        return document.querySelector('#st-status').textContent;
      };
      return [report(noteId, seq - 1, true), report('n2', seq, true), report(noteId, seq, false),
        report(noteId, seq - 1, true), report(noteId, seq, true)];
    }, edits.at(-1));
    assert.deepEqual(statuses, ['保存中…', '保存中…', '保存失败', '保存失败', '已保存']);

    // Verify sticky note in default 'auto' mode live-syncs background & accent with main app theme
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-sticky-color')), 'auto');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.st-card')).backgroundColor), 'rgb(255, 255, 255)');
    await page.evaluate(() => {
      window.__emitHost({ type: 'theme', dark: false, style: 'stationery', accent: 'terracotta' });
    });
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.st-card')).backgroundColor), 'rgb(248, 245, 235)');
    await page.evaluate(() => {
      window.__emitHost({ type: 'theme', dark: true, style: 'sage', accent: 'terracotta' });
    });
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-style')), 'sage');
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-accent')), 'terracotta');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.st-card')).backgroundColor), 'rgb(36, 46, 37)');

    // Verify color popover activates window for Escape support
    await page.click('#st-color');
    const activated = await page.evaluate(() => window.__sent.some(m => m.type === 'activate'));
    assert.ok(activated);
    await page.keyboard.press('Escape');

    // Verify drawer keyboard navigation (ArrowDown x2 -> Enter selects n2)
    await page.click('#st-switcher-btn');
    await page.locator('#st-drawer:not([hidden])').waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    const selected = await page.evaluate(() => window.__sent.filter(m => m.type === 'selectNote'));
    assert.ok(selected.length >= 1 && selected[selected.length - 1].noteId === 'n2');

    // Dispatch input and Enter in one task, before the drawer's search timer can run.
    await page.click('#st-switcher-btn');
    await page.locator('#st-drawer-query').evaluate(input => {
      for (const query of ['no-drawer-match-XYZ', '第二条']) {
        input.value = query;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      }
    });
    const quickSelections = await page.evaluate(() => window.__sent.filter(m => m.type === 'selectNote'));
    assert.equal(quickSelections.length, selected.length + 1);
    assert.equal(quickSelections.at(-1).noteId, 'n2');

    // Drop an image away from selected text and acknowledge the actual host request.
    const dropImage = () => page.locator('#st-editor').evaluate(ed => {
      ed.focus();
      window.getSelection().selectAllChildren(ed.querySelector('h1'));
      const box = ed.querySelector('li').getBoundingClientRect();
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['png'], 'demo.png', { type: 'image/png' }));
      ed.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer,
        clientX: box.left + 40, clientY: box.top + box.height / 2,
      }));
    });
    await dropImage();
    await page.waitForFunction(() => window.__sent.some(m => m.type === 'pasteImage'));
    await page.evaluate(() => {
      const request = window.__sent.find(m => m.type === 'pasteImage');
      window.__emitHost({ type: 'imageSaved', reqId: request.reqId, url: 'https://media.memo/demo.png', fileName: 'demo.png' });
    });
    assert.equal(await page.locator('#st-editor h1').textContent(), '测试便签X');
    const insertedImg = await page.locator('#st-editor img[data-file="demo.png"]').count();
    assert.equal(insertedImg, 1);
    await page.locator('#st-editor img[data-file="demo.png"]').dblclick();
    await page.locator('.mv-lightbox').waitFor();
    await page.locator('.mv-bottom [data-mv-action="copy"]').click();
    await page.waitForTimeout(30);
    const failedCopyReq = await page.evaluate(() => window.__sent.filter(m => m.type === 'copyImage').pop());
    assert.ok(failedCopyReq && failedCopyReq.reqId, 'sticky lightbox copy includes reqId');
    await page.evaluate((reqId) => window.__emitHost({ type: 'copyImageResult', reqId, ok: false }), failedCopyReq.reqId);
    await page.waitForTimeout(30);
    assert.equal(await page.locator('.mv-bottom [data-mv-action="copy"]').evaluate(el => el.classList.contains('is-done')), false, 'failed copy must not flash done icon');

    await page.locator('.mv-bottom [data-mv-action="copy"]').click();
    await page.waitForTimeout(30);
    const okCopyReq = await page.evaluate(() => window.__sent.filter(m => m.type === 'copyImage').pop());
    await page.evaluate((reqId) => window.__emitHost({ type: 'copyImageResult', reqId, ok: true }), okCopyReq.reqId);
    await page.waitForTimeout(30);
    assert.equal(await page.locator('.mv-bottom [data-mv-action="copy"]').evaluate(el => el.classList.contains('is-done')), true, 'confirmed copy flashes done icon');

    await page.locator('.mv-bottom [data-mv-action="save"]').click();
    const stickyHostActions = await page.evaluate(() => window.__sent.map(m => m.type));
    assert.ok(stickyHostActions.includes('copyImage'), 'sticky lightbox copy routes to host');
    assert.ok(stickyHostActions.includes('saveMediaAs'), 'sticky lightbox saveAs routes to host');
    await page.evaluate(() => window.__emitHost({ type: 'toast', message: '已复制图片到剪贴板' }));
    assert.match((await page.locator('#toast').textContent()) || '', /已复制图片到剪贴板/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.mv-lightbox').count(), 0);

    await dropImage();
    await page.waitForFunction(() => window.__sent.filter(m => m.type === 'pasteImage').length === 2);
    assert.deepEqual(await page.evaluate(() => {
      window.__emitHost({ type: 'prepareClose', request: 40 });
      return [window.__sent.at(-1), document.body.inert];
    }), [{ type: 'closePrepared', request: 40, ok: false }, false]);
    await page.evaluate(() => {
      const request = window.__sent.filter(m => m.type === 'pasteImage').pop();
      window.__emitHost({ type: 'state', note: { id: 'n2', title: '第二条便签', html: '<h1>第二条便签</h1>', editable: true } });
      window.__emitHost({ type: 'imageSaved', reqId: request.reqId, url: 'https://media.memo/late.png', fileName: 'late.png' });
    });
    assert.equal(await page.locator('#st-editor img').count(), 0, 'late image must not appear in another note');

    const closing = await page.locator('#st-editor').evaluate(ed => {
      ed.focus();
      ed.querySelector('h1').append('最后一个字');
      ed.dispatchEvent(new InputEvent('input', { inputType: 'insertText', bubbles: true }));
      window.__emitHost({ type: 'prepareClose', request: 42 });
      const [edit, receipt] = window.__sent.slice(-2);
      window.__emitHost({ type: 'cancelCloseSave', request: 41 });
      const waiting = document.body.inert;
      window.__emitHost({ type: 'cancelCloseSave', request: 42 });
      return { edit, receipt, waiting, restored: !document.body.inert };
    });
    assert.equal(closing.edit.type, 'editHtml');
    assert.match(closing.edit.html, /最后一个字/);
    assert.deepEqual(closing.receipt, { type: 'closePrepared', request: 42, stickySeq: closing.edit.seq, ok: true });
    assert.ok(closing.waiting && closing.restored);

    await context.close();
  }

  // 3. Large dataset (1,200 notes) virtual list & search responsiveness check
  {
    const folders = [{ id: 'notes', name: '备忘录', parentId: null, system: true }];
    for (let i = 0; i < 20; i++) folders.push({ id: `f-${i}`, name: `目录 ${i}`, parentId: i < 5 ? null : `f-${i % 5}` });
    const now = Date.now();
    const notes = Array.from({ length: 1200 }, (_, i) => ({
      id: `note-${i}`,
      folderId: i % 6 === 0 ? 'notes' : `f-${i % 20}`,
      html: `<h1>笔记 ${i}</h1><div>第 ${i} 条正文内容 ${i === 777 ? '特殊命中词XYZ' : ''}</div>`,
      plain: `笔记 ${i}\n第 ${i} 条正文内容 ${i === 777 ? '特殊命中词XYZ' : ''}`,
      title: `笔记 ${i}`,
      preview: `第 ${i} 条正文内容`,
      created: now - i * 1000,
      modified: now - i * 1000,
      deletedAt: null, pinned: i < 3, locked: false, tags: i % 10 === 0 ? ['tag' + (i % 5)] : [],
      attachments: [], hasAttachment: false, hasChecklist: false,
    }));
    const dataset = JSON.stringify({ version: 2, notes, folders, smartFolders: [{ id: 'sf1', name: '全部', rules: [] }], settings: { viewMode: 'list', groupByDate: false } });

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(val => localStorage.setItem('memo_v2_store', val), dataset);
    const page = await context.newPage();
    page.on('pageerror', e => pageErrors.push('perf: ' + e.message));
    await page.goto(`${baseUrl}/index.html`);
    await page.locator('#notelist .note-item').first().waitFor();

    const mountedRows = await page.locator('#notelist .note-item').count();
    assert.ok(mountedRows > 0 && mountedRows < 60, `Expected virtualized row count, got ${mountedRows}`);

    const t0 = Date.now();
    await page.fill('#search', '特殊命中词XYZ');
    await page.waitForFunction(() => document.querySelectorAll('#notelist .note-item').length === 1);
    const searchCount = await page.locator('#notelist .note-item').count();
    assert.equal(searchCount, 1);
    const elapsed = Date.now() - t0;
    console.log(`[e2e] 1200-note virtualized rows=${mountedRows}, search elapsed=${elapsed}ms`);
    await page.evaluate(async () => {
      const note = Store.getNote('note-777');
      await Store.updateNoteHtml(note, '<h1>更新后</h1><div>newMixedCase</div>');
    });
    await page.fill('#search', '特殊命中词xyz');
    await page.getByText('无匹配结果', { exact: true }).waitFor();
    await page.fill('#search', 'NEWMIXEDCASE');
    await page.locator('#notelist .note-item').first().waitFor();
    assert.equal(await page.locator('#notelist .note-item').count(), 1);
    await page.evaluate(async () => {
      await Store.setupPassword('test-password', '');
      await Store.lockNote(Store.getNote('note-777'));
    });
    await page.fill('#search', 'newmixedcase');
    await page.getByText('无匹配结果', { exact: true }).waitFor();
    await page.fill('#search', '更新后');
    await page.locator('#notelist .note-item').first().waitFor();
    assert.equal(await page.locator('#notelist .note-item').count(), 1, 'a locked note remains searchable by title only');
    assert.equal(await page.evaluate(() => JSON.stringify(Store.data).includes('newMixedCase')), false);
    await context.close();
  }

  // Measure synchronous click-to-layout time, not paint or disk I/O. Avoid a machine-specific timing gate.
  {
    const folders = Array.from({ length: 3000 }, (_, i) => ({
      id: 'f' + i, name: 'Folder ' + i, parentId: i ? 'f' + Math.floor((i - 1) / 8) : null, collapsed: true,
    }));
    folders.push({ id: 'notes', name: '备忘录', system: true, parentId: null });
    const notes = Array.from({ length: 1200 }, (_, i) => ({
      id: 'n' + i, folderId: i % 2 === 0 ? 'notes' : 'f' + i, title: 'note ' + i,
      plain: 'note ' + i, html: '<h1>note ' + i + '</h1>', attachments: [], tags: [],
      created: Date.now() - i * 1000, modified: Date.now() - i * 1000,
    }));
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.on('pageerror', e => pageErrors.push('folders: ' + e.message));
    await page.addInitScript(data => localStorage.setItem('memo_v2_store', JSON.stringify(data)),
      { version: 2, notes, folders, settings: { groupByDate: false }, smartFolders: [] });
    await page.goto(baseUrl + '/index.html');
    await page.locator('#notelist .note-item').first().waitFor();
    const timings = await page.evaluate(async () => {
      const row = name => [...document.querySelectorAll('.sb-name')].find(el => el.textContent === name).closest('button');
      const times = [];
      for (let i = -3; i < 11; i++) {
        row('所有备忘录').click();
        await new Promise(requestAnimationFrame);
        const folder = row('Folder 0');
        const start = performance.now();
        folder.click();
        const height = document.querySelector('#notelist').offsetHeight;
        if (i >= 0) times.push(performance.now() - start);
        if (!height || !document.querySelector('#notelist .note-item') ||
            document.querySelector('.sb-row.active .sb-cnt').textContent !== '600') throw Error('Incorrect folder contents');
        await new Promise(requestAnimationFrame);
      }
      return times.sort((a, b) => a - b);
    });
    console.log('[e2e] 3000-folder click to layout, median of 11: ' + timings[5].toFixed(1) + 'ms');
    await context.close();
  }

  // 4. WebView2 host bridge E2E (desktop settings, hotkey conflict notice, orphan cleanup, sticky sync)
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.on('pageerror', e => pageErrors.push('wv2: ' + e.message));
    await page.addInitScript((ver) => {
      const listeners = [];
      window.__hostCalls = [];
      let savedStore = null;
      window.chrome = {
        webview: {
          addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
          postMessage(raw) {
            const msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
            window.__hostCalls.push(msg);
            let data = { ok: true };
            if (msg.cmd === 'loadStore') {
              data = { storeJson: savedStore, migratedNotes: [], dataPath: 'C:\\MockMemo', appVersion: ver };
            } else if (msg.cmd === 'saveStore') {
              savedStore = msg.payload.json;
              data = { ok: true };
            } else if (msg.cmd === 'setTrayConfig') {
              data = { ok: true, hotkeyActive: false };
            } else if (msg.cmd === 'cleanupOrphanMedia') {
              data = { ok: true, deletedCount: 2, freedBytes: 4096 };
            } else if (msg.cmd === 'syncFolderMediaFiles') {
              data = { ok: true };
            } else if (msg.cmd === 'setDesktopNote') {
              data = { ok: true, enabled: false };
            } else if (msg.cmd === 'copyMediaImage') {
              data = { copied: true };
            }
            const resp = JSON.stringify({ reqId: msg.reqId, ok: true, data });
            queueMicrotask(() => listeners.forEach(fn => fn({ data: resp })));
          },
        },
      };
    }, appVersion);
    await page.goto(`${baseUrl}/index.html`);
    await page.locator('#editor').waitFor();

    // Verify desktop sticky description & hotkey conflict notice in settings
    await page.click('#btn-settings');
    await page.locator('.settings-sheet').waitFor();
    await page.click('#settings-tab-quick');
    const quickText = await page.locator('#settings-panel-quick').textContent();
    assert.match(quickText || '', /点击即可展开编辑/);
    assert.match(quickText || '', /已被系统或其他应用占用/);

    // Verify orphan media cleanup button calls host and shows toast
    await page.click('#settings-tab-privacy');
    const privacyText = await page.locator('#settings-panel-privacy').textContent();
    assert.match(privacyText, /笔记和附件保存在此目录/);
    assert.match(privacyText, /网页预览.*GitHub/);
    await page.click('#settings-tab-updates');
    assert.ok((await page.locator('#settings-panel-updates').textContent()).includes('当前版本 v' + appVersion));
    await page.click('#settings-tab-privacy');
    await page.locator('#settings-panel-privacy button:has-text("清理未引用附件")').click();
    await page.waitForTimeout(150);
    const cleanupCalls = await page.evaluate(() => window.__hostCalls.filter(c => c.cmd === 'cleanupOrphanMedia'));
    assert.equal(cleanupCalls.length, 1);
    const toastText = await page.locator('#toast').textContent();
    assert.match(toastText || '', /已清理 2 个孤儿附件/);

    await page.click('.settings-sheet .modal-btn.primary');

    // Verify WV2 native copyMediaImage from editor floating bar & Ctrl+C + lightbox Ctrl+C
    await page.evaluate(() => {
      const ed = document.querySelector('#editor');
      ed.innerHTML = '<h1>复制测试</h1><div><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==" data-file="20261208_000100_11223344.png" class="img-md"></div>';
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.locator('#editor img').first().click();
    await page.locator('.img-float-bar:not([hidden])').waitFor();
    await page.locator('.img-float-bar button[aria-label="复制图片"]').click();
    await page.waitForTimeout(100);
    const copyCalls1 = await page.evaluate(() => window.__hostCalls.filter(c => c.cmd === 'copyMediaImage'));
    assert.equal(copyCalls1.length, 1);
    assert.equal(copyCalls1[0].payload.fileName, '20261208_000100_11223344.png');
    assert.match((await page.locator('#toast').textContent()) || '', /已复制图片到剪贴板/);

    // Clicking outside editor hides floating image bar
    await page.click('#search');
    await page.waitForTimeout(50);
    const floatHidden = await page.locator('.img-float-bar').evaluate(el => el.hidden);
    assert.equal(floatHidden, true);

    // Complete save 2 before save 1 and check both replies plus the close handshake.
    const receipts = await page.evaluate(async () => {
      const flush = Store.flushForUpdate;
      let release;
      Store.flushForUpdate = () => new Promise(resolve => { release = resolve; });
      const first = window.onHostEvent('quickNote', { content: 'first', sequence: 1 });
      Store.flushForUpdate = flush;
      await window.onHostEvent('quickNote', { content: 'second', sequence: 2 });
      release();
      await first;
      await window.onHostEvent('beforeClose');
      return window.__hostCalls.filter(c => ['finishQuickNote', 'finishCloseSave'].includes(c.cmd))
        .map(c => [c.cmd, c.payload.sequence, c.payload.saved ?? c.payload.ok]);
    });
    assert.deepEqual(receipts, [['finishQuickNote', 2, true], ['finishQuickNote', 1, true], ['finishCloseSave', 2, true]]);

    // A timed-out request may return while a second close attempt is waiting.
    const closeState = await page.evaluate(async () => {
      const original = Store.flushForUpdate;
      const pending = [];
      Store.flushForUpdate = () => new Promise(resolve => pending.push(resolve));
      try {
        const first = window.onHostEvent('beforeClose', { request: 31 });
        await window.onHostEvent('cancelCloseSave', { request: 31 });
        const interactive = !document.body.inert;
        const second = window.onHostEvent('beforeClose', { request: 32 });
        await Promise.resolve();
        pending[0]();
        await first;
        const stillWaiting = document.body.inert;
        pending[1]();
        await second;
        const replies = window.__hostCalls.filter(c => c.cmd === 'finishCloseSave' && c.payload.request);
        return [interactive, stillWaiting, !document.body.inert, replies.map(c => c.payload.request)];
      } finally { Store.flushForUpdate = original; }
    });
    assert.deepEqual(closeState, [true, true, true, [32]]);

    const stickyClose = await page.evaluate(async () => {
      const note = Store.createNote('notes', '<div>before</div>');
      await window.onHostEvent('beforeClose', { request: 41, stickySeq: 8 });
      await window.onHostEvent('desktopNoteAction', { type: 'editHtml', noteId: note.id, html: '<div>last sticky edit</div>', seq: 8 });
      await window.onHostEvent('beforeClose', { request: 42, stickySeq: 8 });
      const saves = window.__hostCalls.filter(c => c.cmd === 'saveStore');
      return [
        window.__hostCalls.filter(c => c.cmd === 'finishCloseSave' && c.payload.request >= 41).map(c => c.payload.ok),
        JSON.parse(saves.at(-1).payload.json).notes.find(n => n.id === note.id).html,
      ];
    });
    assert.deepEqual(stickyClose, [[false, true], '<div>last sticky edit</div>']);

    await page.evaluate(async () => {
      await Store.setupPassword('mock-password', '');
      const note = Store.createNote('notes', '<h1>Private</h1><div>secret text</div>');
      await Store.lockNote(note);
      window.pendingExport = NoteExportHistory.create({}).exportNote(note, 'txt');
    });
    await page.getByText('导出未加密的副本？').waitFor();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.evaluate(() => window.pendingExport);
    assert.equal(await page.evaluate(() => window.__hostCalls.some(c => c.cmd === 'exportFile')), false);

    const exported = await page.evaluate(async () => {
      const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==';
      const name = '20261208_000100_aabbccdd.png';
      const html = '<div>Images!<img alt="原图" src="https://image.invalid/photo.png" srcset="https://image.invalid/2x.png 2x">' +
        '<img src="https://media.memo/' + name + '"><img src="' + image + '"></div>' +
        '<a href="https://example.invalid/article"><b><img alt="封面" src="https://image.invalid/cover.png"></b></a>' +
        '<img alt="特殊[图]!" src="https://image.invalid/solo(1).png">';
      const note = Store.createNote('notes', html);
      const call = Bridge.call;
      const files = {};
      try {
        Bridge.call = async (cmd, p) => {
          if (cmd === 'readMediaDataUris') return { [name]: image };
          if (cmd === 'exportFile') { files[p.defaultName.split('.').pop()] = p.content; return { saved: true }; }
          return call(cmd, p);
        };
        const exporter = NoteExportHistory.create({});
        for (const format of ['html', 'md']) await exporter.exportNote(note, format);
        return { ...files, unchanged: note.html === html };
      } finally { Bridge.call = call; }
    });
    assert.equal(exported.unchanged, true);
    assert.match(exported.md, /\[原图\]\(<https:\/\/image\.invalid\/photo\.png>\)/);
    assert.doesNotMatch(exported.md, /!\[[^\]]*\]\(<?https?:/);
    assert.match(exported.md, /!\[\]\(20261208_000100_aabbccdd\.png\)/);
    assert.ok(exported.md.includes('[**封面**](https://example.invalid/article)'));
    assert.ok(exported.md.includes('[特殊\\[图\\]\\!](<https://image.invalid/solo(1).png>)'));
    assert.doesNotMatch(exported.md, /cover\.png/);
    const offline = await context.newPage();
    const attempted = [];
    await offline.route('**/*', route => { attempted.push(route.request().url()); return route.abort(); });
    await offline.setContent(exported.html);
    assert.deepEqual(attempted, []);
    assert.equal(await offline.locator('img[srcset], img[src^="http"]').count(), 0);
    assert.deepEqual(await offline.locator('img').evaluateAll(imgs => imgs.map(im => im.naturalWidth)), [4, 4]);
    assert.equal(await offline.getByRole('link', { name: '原图' }).getAttribute('href'), 'https://image.invalid/photo.png');
    assert.equal(await offline.getByRole('link', { name: '封面' }).getAttribute('href'), 'https://example.invalid/article');
    assert.equal(await offline.getByRole('link', { name: '特殊[图]!' }).getAttribute('href'), 'https://image.invalid/solo(1).png');
    await offline.close();

    await context.close();
  }

  // 5. Image Lightbox, Floating Toolbar, Attachment Quick Look (CSV/JSON), and Attachments Browser E2E
  {
    const png1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==';
    const png2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGNg+M8ABYwMCgAf7gP9w4X43AAAAABJRU5ErkJggg==';
    const csvDataUrl = 'data:text/csv;base64,' + Buffer.from('姓名,部门,进度\n张三,研发,90%\n李四,设计,100%', 'utf8').toString('base64');
    const jsonDataUrl = 'data:application/json;base64,' + Buffer.from(`{"app":"Memo","version":"${appVersion}","ok":true}`, 'utf8').toString('base64');
    const html = [
      '<h1>媒体查看体验测试</h1>',
      `<div><img src="${png1}" data-file="shot1.png" class="img-md"></div>`,
      `<div><img src="${png2}" data-file="sketch_1.png" data-sketch="true" class="img-lg"></div>`,
      `<div class="att-card" contenteditable="false" data-file="report.csv" data-url="${csvDataUrl}" data-name="项目进度.csv" data-size="128" data-ext="csv" data-expanded="false"></div>`,
      `<div class="att-card" contenteditable="false" data-file="cfg.json" data-url="${jsonDataUrl}" data-name="config.json" data-size="64" data-ext="json" data-expanded="false"></div>`,
      '<div class="att-card" contenteditable="false" data-file="doc.docx" data-url="" data-name="方案说明.docx" data-size="2048" data-ext="docx" data-expanded="false"></div>',
    ].join('');
    const now = Date.now();
    const dataset = JSON.stringify({
      version: 2,
      folders: [{ id: 'notes', name: '备忘录', parentId: null, system: true }],
      notes: [{ id: 'n-media', folderId: 'notes', html, created: now, modified: now, deletedAt: null, pinned: false, locked: false }],
      smartFolders: [],
      settings: { viewMode: 'list' },
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(val => localStorage.setItem('memo_v2_store', val), dataset);
    const page = await context.newPage();
    page.on('pageerror', e => pageErrors.push('media: ' + e.message));
    await page.goto(`${baseUrl}/index.html`);
    await page.locator('#editor img').first().waitFor();

    // Click image -> floating action bar appears and size button toggles img-sm
    await page.locator('#editor img').first().click();
    await page.locator('.img-float-bar:not([hidden])').waitFor();
    await page.locator('.img-float-bar button:has-text("小")').click();
    const isSmall = await page.locator('#editor img').first().evaluate(el => el.classList.contains('img-sm'));
    assert.equal(isSmall, true);

    // Double-click image -> Lightbox opens, supports dock prev/next, rotate CCW/CW, zoom, fit reset & backdrop click close
    await page.locator('#editor img').first().dblclick();
    await page.locator('.mv-lightbox').waitFor();
    assert.match((await page.locator('.mv-meta').textContent()) || '', /1 \/ 2/);
    assert.equal(await page.locator('.mv-dock-count').textContent(), '1/2');
    await page.locator('.mv-bottom [data-mv-action="next"]').click();
    assert.match((await page.locator('.mv-meta').textContent()) || '', /2 \/ 2/);
    assert.equal(await page.locator('.mv-dock-count').textContent(), '2/2');
    await page.locator('.mv-bottom [data-mv-action="prev"]').click();
    assert.equal(await page.locator('.mv-dock-count').textContent(), '1/2');
    await page.keyboard.press('ArrowRight');
    assert.match((await page.locator('.mv-meta').textContent()) || '', /2 \/ 2/);
    await page.locator('.mv-bottom [data-mv-action="rotate-cw"]').click();
    assert.match((await page.locator('.mv-meta').textContent()) || '', /90°/);
    await page.locator('.mv-bottom [data-mv-action="rotate-ccw"]').click();
    assert.doesNotMatch((await page.locator('.mv-meta').textContent()) || '', /90°/);
    await page.keyboard.press('+');
    assert.equal(await page.locator('.mv-zoom-pct').textContent(), '125%');
    await page.locator('.mv-bottom [data-mv-action="fit"]').click();
    assert.equal(await page.locator('.mv-zoom-pct').textContent(), '100%');
    // Click dark stage backdrop closes lightbox
    await page.locator('.mv-stage').click({ position: { x: 10, y: 100 } });
    assert.equal(await page.locator('.mv-lightbox').count(), 0);

    // Semantic attachment badges rendered properly
    assert.equal(await page.locator('#editor .att-badge.is-excel').count(), 1);
    assert.equal(await page.locator('#editor .att-badge.is-code').count(), 1);
    assert.equal(await page.locator('#editor .att-badge.is-word').count(), 1);

    // Click CSV attachment card -> Quick Look renders CSV table & toggles source code
    await page.locator('#editor .att-card[data-ext="csv"] .att-card-head').click();
    await page.locator('.ql-csv-table').waitFor();
    const csvText = await page.locator('.ql-csv-table').textContent();
    assert.match(csvText || '', /张三/);
    await page.locator('.ql-text-bar button:has-text("切换源码")').click();
    await page.locator('.ql-code').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.ql-sheet').count(), 0);

    // Click JSON attachment card -> Quick Look renders formatted JSON
    await page.locator('#editor .att-card[data-ext="json"] .att-card-head').click();
    await page.locator('.ql-code').waitFor();
    assert.match((await page.locator('.ql-code').textContent()) || '', /"app": "Memo"/);
    await page.keyboard.press('Escape');

    // Attachments Browser: search clear button + Esc + clicking media card opens Lightbox directly
    await page.locator('.sb-row:has-text("附件浏览")').click();
    await page.locator('.att-mcard').first().waitFor();
    assert.equal(await page.locator('.att-mcard.is-sketch').count(), 1);
    await page.fill('#att-search', '手绘');
    await page.waitForTimeout(160);
    assert.equal(await page.locator('#att-search-clear').evaluate(el => el.hidden), false);
    assert.equal(await page.locator('.att-mcard').count(), 1);
    await page.locator('#att-search').press('Escape');
    await page.waitForTimeout(60);
    assert.equal(await page.locator('.att-mcard').count(), 2);
    await page.locator('.att-mcard').first().click();
    await page.locator('.mv-lightbox').waitFor();
    await page.keyboard.press('Escape');

    await context.close();
  }

  // 6. Destructive in-note actions require confirmation (delete checked items, remove attachment)
  {
    const now = Date.now();
    const html = [
      '<h1>删除确认测试</h1>',
      '<ul class="checklist"><li data-checked="true">已完成一</li><li data-checked="true">已完成二</li><li data-checked="false">未完成</li></ul>',
      '<div class="att-card" contenteditable="false" data-file="plan.docx" data-url="" data-name="计划书.docx" data-size="2048" data-ext="docx" data-expanded="false"></div>',
    ].join('');
    const dataset = JSON.stringify({
      version: 2,
      folders: [{ id: 'notes', name: '备忘录', parentId: null, system: true }],
      notes: [{ id: 'n-confirm', folderId: 'notes', html, created: now, modified: now, deletedAt: null, pinned: false, locked: false }],
      smartFolders: [],
      settings: { viewMode: 'list' },
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(val => localStorage.setItem('memo_v2_store', val), dataset);
    const page = await context.newPage();
    page.on('pageerror', e => pageErrors.push('confirm: ' + e.message));
    await page.goto(`${baseUrl}/index.html`);
    await page.locator('#editor ul.checklist li').first().waitFor();

    const dialog = page.locator('#modal-layer .modal-back:not(.closing) .modal');
    const liCount = () => page.locator('#editor ul.checklist li').count();
    const cardCount = () => page.locator('#editor .att-card').count();

    // Delete checked items: dialog shows count, cancel keeps items, confirm removes only checked ones
    await page.evaluate(() => { Editor.checklistBatch('deleteChecked'); });
    await dialog.waitFor();
    assert.match((await dialog.textContent()) || '', /2 个待办项/);
    assert.equal(await liCount(), 3, 'nothing deleted while confirm dialog is open');
    await dialog.locator('.modal-btn:has-text("取消")').click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await liCount(), 3, 'cancel keeps checked items');
    await page.evaluate(() => { Editor.checklistBatch('deleteChecked'); });
    await dialog.waitFor();
    await dialog.locator('.modal-btn.danger').click();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(await page.locator('#editor ul.checklist li').allTextContents(), ['未完成']);

    // No checked items left: no dialog, just a toast
    await page.evaluate(() => { Editor.checklistBatch('deleteChecked'); });
    await page.waitForTimeout(80);
    assert.equal(await dialog.count(), 0, 'no confirm dialog when nothing is checked');
    assert.match((await page.locator('#toast').textContent()) || '', /没有已勾选的项目/);

    // Remove attachment: dialog names the file, Esc keeps it, confirm removes it
    await page.locator('#editor .att-card button[data-tip="移除附件"]').click();
    await dialog.waitFor();
    assert.match((await dialog.textContent()) || '', /计划书\.docx/);
    assert.equal(await cardCount(), 1, 'attachment kept while confirm dialog is open');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await cardCount(), 1, 'Esc keeps attachment');
    await page.locator('#editor .att-card button[data-tip="移除附件"]').click();
    await dialog.waitFor();
    await dialog.locator('.modal-btn.danger').click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await cardCount(), 0, 'confirm removes attachment');

    await context.close();
  }

  assert.equal(pageErrors.length, 0, `Unexpected page errors:\n${pageErrors.join('\n')}`);
  console.log('[e2e] All browser E2E regression tests passed.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
