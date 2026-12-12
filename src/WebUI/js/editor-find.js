/* 篇内查找与替换模块（跨内联标签匹配 + 区分大小写/全词/正则 + 安全跳过不可编辑节点） */
'use strict';

const EditorFind = (function () {
  function create(opts) {
    let findHits = []; // Array of { spans: HTMLElement[] }
    let findIdx = -1;
    let matchCase = false;
    let wholeWord = false;
    let useRegex = false;

    function init() {
      const inp = $('#find-input');
      const repRow = $('#replace-row');
      inp.addEventListener('input', () => run(inp.value));
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === 'F3') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
        else if (e.key === 'Escape') { e.preventDefault(); close(); }
      });
      $('#replace-input').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); replaceOne(); }
        else if (e.key === 'Escape') { e.preventDefault(); close(); }
      });
      const bindOpt = (id, getter, setter) => {
        const b = $(id);
        if (!b) return;
        b.onclick = () => {
          setter(!getter());
          b.classList.toggle('active', getter());
          b.setAttribute('aria-pressed', String(getter()));
          run(inp.value);
        };
      };
      bindOpt('#find-opt-case', () => matchCase, v => { matchCase = v; });
      bindOpt('#find-opt-word', () => wholeWord, v => { wholeWord = v; });
      bindOpt('#find-opt-regex', () => useRegex, v => { useRegex = v; });

      $('#find-prev').innerHTML = icon('chevU');
      $('#find-next').innerHTML = icon('chevD');
      $('#find-prev').onclick = () => step(-1);
      $('#find-next').onclick = () => step(1);
      $('#find-toggle-replace').onclick = () => { repRow.hidden = !repRow.hidden; if (!repRow.hidden) $('#replace-input').focus(); };
      $('#find-done').onclick = () => close();
      $('#replace-one').onclick = () => replaceOne();
      $('#replace-all').onclick = () => replaceAll();

      document.addEventListener('keydown', (e) => {
        if (e.key === 'F3' && !e.defaultPrevented && !$('#findbar').hidden) {
          e.preventDefault();
          step(e.shiftKey ? -1 : 1);
        }
      });
    }

    function open(withReplace, initialQuery) {
      if (!opts.hasNote()) return;
      const ro = opts.isReadOnly();
      $('#findbar').hidden = false;
      $('#replace-row').hidden = !withReplace || ro;
      $('#find-toggle-replace').hidden = ro;
      const inp = $('#find-input');
      if (initialQuery != null) {
        inp.value = initialQuery;
      } else {
        const sel = window.getSelection();
        const el = opts.getEl();
        if (sel && !sel.isCollapsed && el && el.contains(sel.anchorNode)) {
          const s = sel.toString().replace(/[\r\n]+/g, ' ').slice(0, 80);
          if (s) inp.value = s;
        }
      }
      inp.focus();
      inp.select();
      run(inp.value);
    }

    function close() {
      $('#findbar').hidden = true;
      clear();
      $('#find-count').textContent = '';
    }

    function clear() {
      const el = opts.getEl();
      if (!el) return;
      const spans = $$('span.find-hit', el);
      if (!spans.length) { findHits = []; findIdx = -1; return; }
      opts.setSuppressInput(true);
      // 移动文本节点会把落在其中的光标重置到 span 前；先记下选区，拆完 span 后再恢复，最后再合并文本节点。
      const sel = window.getSelection();
      let saved = null;
      if (sel && sel.rangeCount && el.contains(sel.anchorNode)) {
        saved = { an: sel.anchorNode, ao: sel.anchorOffset, fn: sel.focusNode, fo: sel.focusOffset };
      }
      const parents = new Set();
      spans.forEach(sp => {
        const p = sp.parentNode;
        if (!p) return;
        while (sp.firstChild) p.insertBefore(sp.firstChild, sp);
        p.removeChild(sp);
        parents.add(p);
      });
      if (saved && saved.an.isConnected && saved.fn.isConnected) {
        try { sel.setBaseAndExtent(saved.an, saved.ao, saved.fn, saved.fo); } catch (e) { /* 节点已变化时保留浏览器的默认选区 */ }
      }
      parents.forEach(p => { if (p.isConnected) p.normalize(); });
      opts.setSuppressInput(false);
      findHits = [];
      findIdx = -1;
    }

    function buildRegex(q) {
      const inNote = !$('#findbar').hidden;
      let pat = inNote && useRegex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (inNote && wholeWord) pat = '(?<![\\p{L}\\p{N}_])(?:' + pat + ')(?![\\p{L}\\p{N}_])';
      return new RegExp(pat, inNote && matchCase ? 'gu' : 'giu');
    }

    // 把一个查找范围拆成若干段连续文本：<br> 和嵌套列表处断开，嵌套列表项由自己的范围单独查找，
    // 这样匹配不会跨行、跨列表项，嵌套项也不会被重复计数。
    function collectBlockTextRuns(block) {
      const runs = [];
      let cur = [];
      const flush = () => { if (cur.length) runs.push(cur); cur = []; };
      (function walk(node) {
        for (let c = node.firstChild; c; c = c.nextSibling) {
          if (c.nodeType === 3) {
            if (c.nodeValue.length) cur.push(c);
          } else if (c.nodeType === 1) {
            if (c.tagName === 'BR') { flush(); continue; }
            if (c.tagName === 'UL' || c.tagName === 'OL') { flush(); continue; }
            if (c.getAttribute('contenteditable') === 'false' ||
                c.classList.contains('sec-fold-gutter') ||
                c.classList.contains('att-card') ||
                c.classList.contains('link-card') ||
                c.classList.contains('math-res')) continue;
            walk(c);
          }
        }
      })(block);
      flush();
      return runs;
    }

    function run(query) {
      clear();
      const el = opts.getEl();
      const q = String(query || '');
      if (!el || !q) { $('#find-count').textContent = ''; return; }
      let re;
      try { re = buildRegex(q); }
      catch (e) { $('#find-count').textContent = '正则无效'; return; }

      opts.setSuppressInput(true);
      const scopes = [];
      for (const child of Array.from(el.children)) {
        if (child.tagName === 'UL' || child.tagName === 'OL') {
          $$('li', child).forEach(li => scopes.push(li));
        } else if (child.tagName === 'TABLE') {
          $$('td, th', child).forEach(cell => scopes.push(cell));
        } else {
          scopes.push(child);
        }
      }

      for (const nodes of scopes.flatMap(collectBlockTextRuns)) {
        // Build combined text and offset map across inline tags (<b>, <i>, <mark>, etc.)
        const segs = [];
        let full = '';
        for (const tn of nodes) {
          const start = full.length;
          full += tn.nodeValue;
          segs.push({ node: tn, start, end: full.length });
        }
        const matches = [];
        // matchAll advances by a full Unicode code point after a zero-width match.
        for (const m of full.matchAll(re)) {
          if (!m[0].length) continue;
          matches.push({ start: m.index, end: m.index + m[0].length });
          if (matches.length >= 2000) break;
        }
        if (!matches.length) continue;

        // Wrap matches from right to left so earlier offsets remain intact
        const blockHits = [];
        for (let mi = matches.length - 1; mi >= 0; mi--) {
          const { start, end } = matches[mi];
          const hitSpans = [];
          for (let si = segs.length - 1; si >= 0; si--) {
            const seg = segs[si];
            if (seg.end <= start || seg.start >= end) continue;
            const localStart = Math.max(0, start - seg.start);
            const localEnd = Math.min(seg.node.nodeValue.length, end - seg.start);
            if (localStart >= localEnd) continue;
            let target = seg.node;
            if (localEnd < target.nodeValue.length) target.splitText(localEnd);
            if (localStart > 0) target = target.splitText(localStart);
            const sp = h('span', { class: 'find-hit' });
            target.parentNode.insertBefore(sp, target);
            sp.appendChild(target);
            hitSpans.unshift(sp);
          }
          if (hitSpans.length) blockHits.unshift({ spans: hitSpans });
        }
        blockHits.forEach(bh => findHits.push(bh));
      }
      opts.setSuppressInput(false);
      if (findHits.length) {
        findIdx = 0;
        highlightCurrent();
      } else {
        $('#find-count').textContent = '0 项';
      }
    }

    function highlightCurrent() {
      findHits.forEach((hit, i) => hit.spans.forEach(sp => sp.classList.toggle('current', i === findIdx)));
      const cur = findHits[findIdx];
      if (cur && cur.spans[0]) {
        const hiddenParent = cur.spans[0].closest('.sec-hidden');
        if (hiddenParent) {
          if (opts.expandSectionForNode) opts.expandSectionForNode(cur.spans[0]);
          else if (opts.expandAllSections) opts.expandAllSections();
        }
        cur.spans[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
        $('#find-count').textContent = (findIdx + 1) + ' / ' + findHits.length;
      }
    }

    function step(delta) {
      if (!findHits.length) return;
      findIdx = (findIdx + delta + findHits.length) % findHits.length;
      highlightCurrent();
    }

    function replaceHit(hit, rep) {
      if (!hit || !hit.spans.length) return;
      const first = hit.spans[0];
      if (!first.isConnected) return;
      first.replaceWith(document.createTextNode(rep));
      for (let i = 1; i < hit.spans.length; i++) {
        if (hit.spans[i].isConnected) hit.spans[i].remove();
      }
    }

    function replaceOne() {
      if (opts.isReadOnly() || !findHits.length || findIdx < 0) return;
      const hit = findHits[findIdx];
      const rep = $('#replace-input').value;
      opts.setSuppressInput(true);
      replaceHit(hit, rep);
      findHits.splice(findIdx, 1);
      opts.setSuppressInput(false);
      opts.emitChange();
      if (findHits.length) {
        findIdx = findIdx % findHits.length;
        highlightCurrent();
      } else {
        findIdx = -1;
        $('#find-count').textContent = '0 项';
      }
    }

    function replaceAll() {
      if (opts.isReadOnly() || !findHits.length) return;
      const rep = $('#replace-input').value;
      const n = findHits.length;
      opts.setSuppressInput(true);
      findHits.forEach(hit => replaceHit(hit, rep));
      opts.setSuppressInput(false);
      findHits = [];
      findIdx = -1;
      $('#find-count').textContent = '已替换 ' + n + ' 处';
      opts.emitChange();
    }

    function onEditorInput() {
      if (findHits.length) {
        clear();
        $('#find-count').textContent = '';
      }
    }

    return { init, open, close, clear, run, onEditorInput };
  }

  return { create };
})();
