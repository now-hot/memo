/* 篇内查找与替换模块（跨内联标签匹配 + 区分大小写/全词/正则 + 安全跳过不可编辑节点） */
'use strict';

const EditorFind = (function () {
  function create(opts) {
    const PAGE_SIZE = 400;
    // Matches use offsets in unwrapped text nodes. Only the visible batch gets spans.
    let findHits = [];
    let findIdx = -1;
    let pageStart = -1;
    let pageSpans = [];
    let currentSpans = [];
    let timer = 0;
    let composing = false;
    let matchCase = false;
    let wholeWord = false;
    let useRegex = false;

    function init() {
      const inp = $('#find-input');
      const repRow = $('#replace-row');
      function scheduleFind() {
        clear();
        if (inp.value && !$('#findbar').hidden) timer = setTimeout(() => run(inp.value), 80);
      }
      inp.addEventListener('compositionstart', () => { composing = true; clear(); });
      inp.addEventListener('compositionend', () => { composing = false; scheduleFind(); });
      inp.addEventListener('input', e => {
        if (!composing && !e.isComposing) scheduleFind();
      });
      inp.addEventListener('keydown', (e) => {
        if (composing || e.isComposing) return;
        if (e.key === 'Enter' || e.key === 'F3') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
        else if (e.key === 'Escape') { e.preventDefault(); close(); }
      });
      $('#replace-input').addEventListener('keydown', (e) => {
        if (e.isComposing) return;
        if (e.key === 'Enter') { e.preventDefault(); replace(false); }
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
      $('#replace-one').onclick = () => replace(false);
      $('#replace-all').onclick = () => replace(true);

      document.addEventListener('keydown', (e) => {
        if (e.key === 'F3' && !e.defaultPrevented && !e.isComposing && !$('#findbar').hidden) {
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
      composing = false;
      clear();
    }

    function clear() {
      clearTimeout(timer);
      timer = 0;
      clearPage();
      findHits = [];
      findIdx = -1;
      $('#find-count').textContent = '';
    }

    function clearPage() {
      if (pageStart < 0) return;
      pageStart = -1;
      pageSpans = [];
      currentSpans = [];
      const el = opts.getEl();
      if (!el) return;
      const spans = $$('span.find-hit', el);
      if (!spans.length) return;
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
    }

    function buildRegex(q) {
      const inNote = !$('#findbar').hidden;
      let pat = inNote && useRegex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (inNote && wholeWord) pat = '(?<![\\p{L}\\p{N}_])(?:' + pat + ')(?![\\p{L}\\p{N}_])';
      return new RegExp(pat, inNote && matchCase ? 'gu' : 'giu');
    }

    function collectMatches(el, re) {
      let segments = [];
      let text = '';
      function flush() {
        if (!text) return;
        let i = 0;
        // Both the regex and text segments advance monotonically, even across inline tags.
        for (const match of text.matchAll(re)) {
          if (!match[0].length) continue;
          const end = match.index + match[0].length;
          while (segments[i].end <= match.index) i++;
          const parts = [];
          for (let j = i; j < segments.length && segments[j].start < end; j++) {
            const seg = segments[j];
            parts.push({
              node: seg.node,
              start: Math.max(0, match.index - seg.start),
              end: Math.min(end, seg.end) - seg.start,
            });
          }
          findHits.push(parts);
        }
        segments = [];
        text = '';
      }
      function walk(parent) {
        for (let c = parent.firstChild; c; c = c.nextSibling) {
          if (c.nodeType === 3 && c.length) {
            segments.push({ node: c, start: text.length, end: text.length + c.length });
            text += c.nodeValue;
          } else if (c.nodeType === 1) {
            if (c.matches('br, hr, img, [contenteditable="false"], .sec-fold-gutter, .att-card, .link-card, .math-res')) {
              flush();
              continue;
            }
            const block = /^(DIV|P|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE|TABLE|TR|TH|TD)$/.test(c.tagName);
            if (block) flush();
            walk(c);
            if (block) flush();
          }
        }
      }
      walk(el);
      flush();
    }

    function run(query) {
      clear();
      const el = opts.getEl();
      const q = String(query || '');
      if (!el || !q || composing) return;
      let re;
      try { re = buildRegex(q); }
      catch (e) { $('#find-count').textContent = '正则无效'; return; }

      // clearPage merges split text back into each original first node. Normalize
      // pre-existing adjacent text first so that offsets survive page changes.
      el.normalize();
      collectMatches(el, re);
      findIdx = findHits.length ? 0 : -1;
      highlightCurrent();
    }

    function paintPage(start) {
      clearPage();
      pageStart = start;
      const end = Math.min(start + PAGE_SIZE, findHits.length);
      // Work right to left so splitting a text node preserves earlier offsets.
      for (let i = end - 1; i >= start; i--) {
        pageSpans[i - start] = findHits[i].map(part => {
          let target = part.node;
          if (part.end < target.length) target.splitText(part.end);
          if (part.start) target = target.splitText(part.start);
          const span = h('span', { class: 'find-hit' });
          target.parentNode.insertBefore(span, target);
          span.appendChild(target);
          return span;
        });
      }
    }

    function highlightCurrent() {
      if (findIdx < 0) { $('#find-count').textContent = '0 项'; return; }
      const start = Math.floor(findIdx / PAGE_SIZE) * PAGE_SIZE;
      if (start !== pageStart) paintPage(start);
      currentSpans.forEach(sp => sp.classList.remove('current'));
      currentSpans = pageSpans[findIdx - start];
      currentSpans.forEach(sp => sp.classList.add('current'));
      const first = currentSpans[0];
      if (first.closest('.sec-hidden')) opts.expandSectionForNode(first);
      first.scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('#find-count').textContent = (findIdx + 1) + ' / ' + findHits.length;
    }

    function step(delta) {
      if (timer) run($('#find-input').value);
      if (composing || !findHits.length) return;
      findIdx = (findIdx + delta + findHits.length) % findHits.length;
      highlightCurrent();
    }

    function replace(all) {
      if (opts.isReadOnly() || composing) return;
      if (timer) run($('#find-input').value);
      if (!findHits.length) return;
      clearPage();
      const rep = $('#replace-input').value;
      const hits = all ? findHits : [findHits[findIdx]];
      const edits = new Map();
      const el = opts.getEl();
      // Assemble one replacement per text node, keeping each match's first style.
      // This also handles matches outside the currently highlighted batch.
      for (const hit of hits) {
        for (const part of hit) {
          const { node, start, end } = part;
          let edit = edits.get(node);
          if (!edit) {
            edit = { text: node.data, chunks: [], cursor: 0 };
            edits.set(node, edit);
          }
          if (!el.contains(node) || end > edit.text.length) { run($('#find-input').value); return; }
          if (start > edit.cursor) edit.chunks.push(edit.text.slice(edit.cursor, start));
          if (part === hit[0]) edit.chunks.push(rep);
          edit.cursor = end;
        }
      }
      for (const [node, edit] of edits) {
        edit.chunks.push(edit.text.slice(edit.cursor));
        const value = edit.chunks.join('');
        if (!all) {
          // Only subsequent hits beginning in this node can have shifted.
          const delta = value.length - edit.text.length;
          for (let i = findIdx + 1; i < findHits.length && findHits[i][0].node === node; i++) {
            findHits[i][0].start += delta;
            findHits[i][0].end += delta;
          }
        }
        node.data = value;
      }
      if (all) {
        $('#find-count').textContent = '已替换 ' + hits.length + ' 处';
        findHits = [];
        findIdx = -1;
      } else {
        findHits.splice(findIdx, 1);
        findIdx = findHits.length ? findIdx % findHits.length : -1;
      }
      opts.emitChange();
      if (!all) highlightCurrent();
    }

    function onEditorInput() {
      if (findHits.length || timer) clear();
    }

    return { init, open, close, clear, run, onEditorInput };
  }

  return { create };
})();
