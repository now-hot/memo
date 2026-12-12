/* 共享富文本内核：供主编辑器 (editor.js) 与桌面便利贴 (sticky.js) 共同复用 */
'use strict';

const RichCore = (function () {
  const BLOCK_RE = /^(DIV|P|H[1-6]|UL|OL|BLOCKQUOTE|TABLE|HR|PRE)$/;

  function setCaret(node, offset) {
    const sel = window.getSelection();
    const r = document.createRange();
    r.setStart(node, offset);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function setCaretEnd(node) {
    const sel = window.getSelection();
    const r = document.createRange();
    r.selectNodeContents(node);
    r.collapse(false);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function setCaretAfter(node) {
    const r = document.createRange();
    r.setStartAfter(node);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function selectionPoint(root, node, offset) {
    const path = [];
    let cur = node;
    while (cur && cur !== root) {
      if (!cur.parentNode) return null;
      let idx = 0;
      for (let p = cur.previousSibling; p; p = p.previousSibling) idx++;
      path.push(idx);
      cur = cur.parentNode;
    }
    if (cur !== root) return null;
    path.reverse();
    return { path, offset };
  }

  function currentSelection(root) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !root.contains(sel.anchorNode)) return null;
    const anchor = selectionPoint(root, sel.anchorNode, sel.anchorOffset);
    if (!anchor) return null;
    if (sel.isCollapsed) return { anchor, focus: anchor };
    if (!root.contains(sel.focusNode)) return null;
    const focus = selectionPoint(root, sel.focusNode, sel.focusOffset);
    return focus ? { anchor, focus } : null;
  }

  function restorePoint(root, point) {
    let node = root;
    for (const index of point.path) {
      if (index < 0 || index >= node.childNodes.length) break;
      node = node.childNodes[index];
    }
    const limit = node.nodeType === 3 ? node.length : node.childNodes.length;
    return [node, Math.min(point.offset, limit)];
  }

  function closestInRoot(root, node, selector) {
    const start = node && (node.nodeType === 3 ? node.parentElement : node);
    if (!start) return null;
    const m = start.closest(selector);
    return (m && root.contains(m)) ? m : null;
  }

  function topBlockOf(root, node, wrapBareText) {
    if (!node) return null;
    if (node === root) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const off = Math.min(sel.anchorOffset, Math.max(0, root.childNodes.length - 1));
        const child = root.childNodes[off];
        if (child && child.nodeType === 1 && BLOCK_RE.test(child.tagName)) return child;
      }
      return root.firstElementChild || null;
    }
    if (wrapBareText && node.nodeType === 3 && node.parentNode === root) {
      const d = document.createElement('div');
      const sel = window.getSelection();
      const off = sel && sel.anchorNode === node ? sel.anchorOffset : 0;
      node.replaceWith(d);
      d.appendChild(node);
      if (sel && document.activeElement === root) {
        try { setCaret(node, off); } catch (e) { }
      }
      return d;
    }
    let cur = node.nodeType === 3 ? node.parentNode : node;
    while (cur && cur !== root && cur.parentNode !== root) cur = cur.parentNode;
    return (cur && cur.parentNode === root) ? cur : null;
  }

  function mergeAdjacentLists(root) {
    for (const ch of Array.from(root.children)) {
      if ((ch.tagName === 'UL' || ch.tagName === 'OL') && ch.previousElementSibling) {
        const prev = ch.previousElementSibling;
        if (prev.tagName === ch.tagName && prev.className === ch.className) {
          while (ch.firstChild) prev.appendChild(ch.firstChild);
          ch.remove();
        }
      }
    }
  }

  // Splits a list cleanly in-place around `li` so turning a middle item into a paragraph/heading preserves document order.
  function splitOutList(list, li, replacementNode) {
    const rest = list.cloneNode(false);
    while (li.nextSibling) rest.appendChild(li.nextSibling);
    li.remove();
    list.after(replacementNode);
    if (rest.firstChild) replacementNode.after(rest);
    if (!list.firstChild) list.remove();
  }

  function getCleanHtml(root, opts) {
    return serializeCleanHtml(root, opts);
  }

  function convertBlockTag(root, blk, style, hooks) {
    if (!blk || !root.contains(blk) || blk.tagName === 'TABLE') return null;
    $$('.sec-fold-gutter', blk).forEach(g => g.remove());
    let next;
    if (style === 'mono') next = h('div', { class: 'mono' });
    else if (style === 'h1' || style === 'h2' || style === 'h3' || style === 'blockquote') next = h(style);
    else next = h('div');
    while (blk.firstChild) next.appendChild(blk.firstChild);
    if (!next.textContent && !next.querySelector('br,img')) next.appendChild(h('br'));
    blk.replaceWith(next);
    if (hooks && hooks.refresh) hooks.refresh();
    if (hooks && hooks.caret === 'start') setCaret(next, 0);
    else setCaretEnd(next);
    if (hooks && hooks.emit) hooks.emit();
    return next;
  }

  function toggleList(root, kind, hooks) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const li = closestInRoot(root, sel.anchorNode, 'li');
    if (li && li.parentElement) {
      const parent = li.parentElement;
      const curKind = parent.tagName === 'OL' ? 'ol' : parent.classList.contains('checklist') ? 'checklist' : parent.classList.contains('dash') ? 'dash' : 'bullet';
      if (curKind === kind) {
        const div = h('div');
        while (li.firstChild) div.appendChild(li.firstChild);
        if (!div.firstChild) div.appendChild(h('br'));
        splitOutList(parent, li, div);
        setCaretEnd(div);
        if (hooks && hooks.emit) hooks.emit();
        return true;
      }
      const newList = kind === 'ol' ? h('ol') : h('ul', { class: kind });
      Array.from(parent.children).forEach(item => {
        if (item.tagName === 'LI') {
          if (kind === 'checklist') { if (!item.hasAttribute('data-checked')) item.setAttribute('data-checked', 'false'); }
          else item.removeAttribute('data-checked');
        }
        newList.appendChild(item);
      });
      parent.replaceWith(newList);
      setCaretEnd(li);
      if (hooks && hooks.emit) hooks.emit();
      return true;
    }

    const blk = topBlockOf(root, sel.anchorNode, hooks && hooks.wrapBareText);
    if (!blk || blk.tagName === 'TABLE') return false;
    $$('.sec-fold-gutter', blk).forEach(g => g.remove());
    const listEl = kind === 'ol' ? h('ol') : h('ul', { class: kind });
    const newLi = h('li', kind === 'checklist' ? { 'data-checked': 'false' } : null);
    const hasContent = blk.textContent.trim().length > 0 || !!blk.querySelector('img');
    if (hasContent) {
      while (blk.firstChild) newLi.appendChild(blk.firstChild);
    } else {
      newLi.appendChild(h('br'));
    }
    listEl.appendChild(newLi);
    blk.replaceWith(listEl);
    if (hooks && hooks.refresh) hooks.refresh();
    if (hasContent) setCaretEnd(newLi);
    else setCaret(newLi, 0);
    if (hooks && hooks.emit) hooks.emit();
    return true;
  }

  function unwrapMarkNode(mk) {
    const p = mk.parentNode;
    if (!p) return;
    while (mk.firstChild) p.insertBefore(mk.firstChild, mk);
    p.removeChild(mk);
  }

  function mergeAdjacentMarks(container) {
    if (!container) return;
    const marks = Array.from(container.querySelectorAll('mark'));
    for (const mk of marks) {
      if (!mk.isConnected) continue;
      if (!mk.textContent && !mk.querySelector('img,br')) { mk.remove(); continue; }
      let next = mk.nextSibling;
      while (next && next.nodeType === 1 && next.tagName === 'MARK' && next.className === mk.className) {
        const toMerge = next;
        next = toMerge.nextSibling;
        while (toMerge.firstChild) mk.appendChild(toMerge.firstChild);
        toMerge.remove();
      }
    }
  }

  // 将 mark 拆成「前 / 文本节点 / 后」三段并去掉包住文本节点的 mark。
  // 文本节点可能被 <b>/<i>/<a> 等行内元素包在 mark 里，Range.extractContents 会克隆这些中间层。
  function splitMarkAroundTextNode(textNode, mk) {
    if (!mk || mk.tagName !== 'MARK' || !mk.contains(textNode)) return false;
    const parent = mk.parentNode;
    if (!parent) return false;
    const keepSel = 'img,br,hr,table,input,iframe,video,audio';
    const hasContent = (frag) => !!(frag.textContent || frag.querySelector(keepSel));
    // extractContents 克隆的中间层可能是空壳（如 <b></b>），在片段和 mark 里都清掉
    const pruneEmpty = (node) => {
      Array.from(node.querySelectorAll('*')).reverse().forEach(el => {
        if (!el.textContent && !el.matches(keepSel) && !el.querySelector(keepSel)) el.remove();
      });
    };
    const before = document.createRange();
    before.setStart(mk, 0);
    before.setEndBefore(textNode);
    const beforeFrag = before.extractContents();
    const after = document.createRange();
    after.setStartAfter(textNode);
    after.setEnd(mk, mk.childNodes.length);
    const afterFrag = after.extractContents();
    pruneEmpty(beforeFrag);
    pruneEmpty(afterFrag);
    if (hasContent(beforeFrag)) {
      const m1 = h('mark', { class: mk.className });
      m1.appendChild(beforeFrag);
      parent.insertBefore(m1, mk);
    }
    while (mk.firstChild) parent.insertBefore(mk.firstChild, mk);
    if (hasContent(afterFrag)) {
      const m2 = h('mark', { class: mk.className });
      m2.appendChild(afterFrag);
      parent.insertBefore(m2, mk);
    }
    parent.removeChild(mk);
    return true;
  }

  function toggleHighlight(root, color, hooks) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const r = sel.getRangeAt(0);
    if (!root.contains(r.commonAncestorContainer)) return false;

    if (r.collapsed) {
      const mk = closestInRoot(root, sel.anchorNode, 'mark');
      if (!mk) return false;
      const caretNode = sel.anchorNode;
      const caretOff = sel.anchorOffset;
      if (!color || color === 'none' || mk.classList.contains('hl-' + color)) {
        const p = mk.parentNode;
        unwrapMarkNode(mk);
        if (caretNode && caretNode.isConnected) setCaret(caretNode, Math.min(caretOff, caretNode.nodeType === 3 ? caretNode.nodeValue.length : caretNode.childNodes.length));
        if (p) p.normalize();
        if (hooks && hooks.emit) hooks.emit();
        return true;
      }
      mk.className = 'hl-' + color;
      if (hooks && hooks.emit) hooks.emit();
      return true;
    }

    // Collect intersecting text nodes inside editable content (skipping contenteditable="false" nodes)
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (!n.nodeValue || !r.intersectsNode(n)) return NodeFilter.FILTER_REJECT;
        if (n.parentElement && n.parentElement.closest('[contenteditable="false"]')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const rawNodes = [];
    let cur;
    while ((cur = walker.nextNode())) rawNodes.push(cur);
    if (!rawNodes.length) return false;

    const slices = [];
    for (const tn of rawNodes) {
      let node = tn;
      let start = (tn === r.startContainer) ? r.startOffset : 0;
      let end = (tn === r.endContainer) ? r.endOffset : tn.nodeValue.length;
      if (start >= end) continue;
      if (end < node.nodeValue.length) node.splitText(end);
      if (start > 0) node = node.splitText(start);
      slices.push(node);
    }
    if (!slices.length) return false;

    const clearOnly = !color || color === 'none';
    const allSameColor = !clearOnly && slices.every(s => {
      const mk = closestInRoot(root, s, 'mark');
      return mk && mk.classList.contains('hl-' + color);
    });
    const shouldClear = clearOnly || allSameColor;

    let firstWrapped = null, lastWrapped = null;
    for (const s of slices) {
      let mk = closestInRoot(root, s, 'mark');
      for (let guard = 0; mk && guard < 32; guard++) {
        if (!splitMarkAroundTextNode(s, mk)) break;
        mk = closestInRoot(root, s, 'mark');
      }
      if (!shouldClear) {
        const mark = h('mark', { class: 'hl-' + color });
        s.parentNode.insertBefore(mark, s);
        mark.appendChild(s);
        if (!firstWrapped) firstWrapped = s;
        lastWrapped = s;
      } else {
        if (!firstWrapped) firstWrapped = s;
        lastWrapped = s;
      }
    }
    mergeAdjacentMarks(root);

    if (firstWrapped && lastWrapped && firstWrapped.isConnected && lastWrapped.isConnected) {
      sel.removeAllRanges();
      const nr = document.createRange();
      nr.setStart(firstWrapped, 0);
      nr.setEnd(lastWrapped, lastWrapped.nodeValue.length);
      sel.addRange(nr);
    }
    if (hooks && hooks.emit) hooks.emit();
    return true;
  }

  function sortChecklistUl(ul) {
    const groups = [];
    const children = Array.from(ul.children);
    for (let i = 0; i < children.length; i++) {
      const c = children[i];
      if (c.tagName === 'LI') {
        const grp = [c];
        while (i + 1 < children.length && (children[i + 1].tagName === 'UL' || children[i + 1].tagName === 'OL')) {
          grp.push(children[++i]);
        }
        groups.push(grp);
      }
    }
    const unchecked = groups.filter(g => g[0].getAttribute('data-checked') !== 'true');
    const checked = groups.filter(g => g[0].getAttribute('data-checked') === 'true');
    unchecked.concat(checked).forEach(g => g.forEach(node => ul.appendChild(node)));
  }

  function toggleChecklistItem(li, autoSort) {
    const checked = li.getAttribute('data-checked') !== 'true';
    li.setAttribute('data-checked', checked ? 'true' : 'false');
    if (autoSort && li.parentElement) sortChecklistUl(li.parentElement);
  }

  function indentList(root, outdent) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const li = sel.anchorNode && closestInRoot(root, sel.anchorNode, 'li');
    const ul = li && li.parentElement;
    if (li && ul && ul.tagName === 'UL' && ul.classList.contains('checklist')) {
      const caretNode = sel.anchorNode;
      const caretOff = sel.anchorOffset;
      if (!outdent) {
        const prev = li.previousElementSibling;
        if (!prev || prev.tagName !== 'LI') return;
        let sub = Array.from(prev.children).find(c => c.tagName === 'UL' && c.classList.contains('checklist'));
        if (!sub) {
          sub = h('ul', { class: 'checklist' });
          prev.appendChild(sub);
        }
        sub.appendChild(li);
      } else {
        const parentLi = ul.parentElement && ul.parentElement.tagName === 'LI' ? ul.parentElement : null;
        if (parentLi && parentLi.parentElement) {
          const trailing = [];
          let sib = li.nextElementSibling;
          while (sib) { trailing.push(sib); sib = sib.nextElementSibling; }
          if (trailing.length) {
            let sub = Array.from(li.children).find(c => c.tagName === 'UL' && c.classList.contains('checklist'));
            if (!sub) { sub = h('ul', { class: 'checklist' }); li.appendChild(sub); }
            trailing.forEach(t => sub.appendChild(t));
          }
          parentLi.after(li);
          if (!ul.children.length) ul.remove();
        } else {
          const div = h('div');
          while (li.firstChild) div.appendChild(li.firstChild);
          if (!div.firstChild) div.appendChild(h('br'));
          splitOutList(ul, li, div);
          setCaret(div, 0);
          return;
        }
      }
      if (caretNode && caretNode.isConnected) setCaret(caretNode, caretOff);
      else setCaret(li, 0);
      return;
    }
    const parentClass = ul ? ul.className : '';
    document.execCommand(outdent ? 'outdent' : 'indent', false, null);
    if (parentClass) {
      const newLi = sel.anchorNode && closestInRoot(root, sel.anchorNode, 'li');
      if (newLi && newLi.parentElement && newLi.parentElement.tagName === 'UL' && !newLi.parentElement.className) {
        newLi.parentElement.className = parentClass;
      }
    }
  }

  function tryAutoMarkdownPrefix(root, hooks) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const r = sel.getRangeAt(0);
    // Support `- [ ] ` / `- [x] ` when `- ` already created a `ul.dash > li`
    const curLi = closestInRoot(root, r.startContainer, 'li');
    if (curLi && curLi.parentElement && curLi.parentElement.classList.contains('dash')) {
      const preLi = r.cloneRange();
      preLi.selectNodeContents(curLi);
      preLi.setEnd(r.startContainer, r.startOffset);
      const liPrefix = preLi.toString().replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
      if (liPrefix === '[]' || liPrefix === '[ ]' || liPrefix === '[x]' || liPrefix === '[X]') {
        const checked = liPrefix === '[x]' || liPrefix === '[X]';
        preLi.deleteContents();
        const ul = curLi.parentElement;
        ul.className = 'checklist';
        Array.from(ul.children).forEach(item => {
          if (item.tagName === 'LI' && !item.hasAttribute('data-checked')) item.setAttribute('data-checked', 'false');
        });
        curLi.setAttribute('data-checked', checked ? 'true' : 'false');
        if (!curLi.textContent && !curLi.querySelector('br,img')) curLi.appendChild(h('br'));
        setCaret(curLi, 0);
        if (hooks && hooks.refresh) hooks.refresh();
        if (hooks && hooks.emit) hooks.emit();
        return true;
      }
    }
    const blk = topBlockOf(root, r.startContainer, hooks && hooks.wrapBareText);
    if (!blk || blk.tagName === 'UL' || blk.tagName === 'OL' || blk.tagName === 'TABLE') return false;
    const pre = r.cloneRange();
    pre.selectNodeContents(blk);
    pre.setEnd(r.startContainer, r.startOffset);
    const prefix = pre.toString().replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
    const convertBlock = (style) => {
      pre.deleteContents();
      if (!blk.textContent && !blk.querySelector('br')) blk.appendChild(h('br'));
      convertBlockTag(root, blk, style, hooks);
    };
    const convertList = (listKind, checked) => {
      pre.deleteContents();
      const ul = listKind === 'ol' ? h('ol') : h('ul', { class: listKind });
      const li = h('li', listKind === 'checklist' ? { 'data-checked': checked ? 'true' : 'false' } : null);
      $$('.sec-fold-gutter', blk).forEach(g => g.remove());
      while (blk.firstChild) li.appendChild(blk.firstChild);
      if (!li.textContent && !li.querySelector('br')) li.appendChild(h('br'));
      ul.appendChild(li);
      blk.replaceWith(ul);
      setCaret(li, 0);
      if (hooks && hooks.refresh) hooks.refresh();
      if (hooks && hooks.emit) hooks.emit();
    };
    const map = {
      '#': () => convertBlock('h1'),
      '##': () => convertBlock('h2'),
      '###': () => convertBlock('h3'),
      '>': () => convertBlock('blockquote'),
      '-': () => convertList('dash'),
      '*': () => convertList('bullet'),
      '+': () => convertList('bullet'),
      '1.': () => convertList('ol'),
      '[]': () => convertList('checklist', false),
      '[ ]': () => convertList('checklist', false),
      '[x]': () => convertList('checklist', true),
      '[X]': () => convertList('checklist', true),
    };
    if (map[prefix]) { map[prefix](); return true; }
    return false;
  }

  function tryAutoHrOrFence(root, hooks) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const blk = topBlockOf(root, sel.anchorNode, hooks && hooks.wrapBareText);
    if (!blk || blk.tagName !== 'DIV' || blk.classList.contains('mono')) return false;
    const txt = blk.textContent.trim();
    if (txt === '---' || txt === '***') {
      const hr = h('hr');
      const next = h('div', null, h('br'));
      blk.replaceWith(hr, next);
      setCaret(next, 0);
      if (hooks && hooks.emit) hooks.emit();
      return true;
    }
    if (/^```[\w+-]*$/.test(txt)) {
      blk.className = 'mono';
      blk.innerHTML = '<br>';
      setCaret(blk, 0);
      if (hooks && hooks.emit) hooks.emit();
      return true;
    }
    return false;
  }

  function tryAutoUrlBeforeCaret(root) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== 3 || closestInRoot(root, node, 'a')) return false;
    const off = sel.anchorOffset;
    const before = node.nodeValue.slice(0, off);
    const m = before.match(/(https?:\/\/[^\s<>()]+)$/i);
    if (!m) return false;
    const rawUrl = m[1];
    const url = rawUrl.replace(/[.,;:!?。，；：！？】」)\]]+$/, '');
    if (!/^https?:\/\/[^/]+/i.test(url)) return false;
    const startOff = off - rawUrl.length;
    const r = document.createRange();
    r.setStart(node, startOff);
    r.setEnd(node, startOff + url.length);
    r.deleteContents();
    const a = h('a', { href: url, text: url });
    r.insertNode(a);
    setCaretAfter(a);
    return true;
  }

  function handleChecklistEnter(li, range, hooks) {
    if (!range.collapsed) {
      range.deleteContents();
      range.collapse(true);
    }
    const ul = li.parentElement;
    const childList = Array.from(li.children).find(c => c.tagName === 'UL' || c.tagName === 'OL');
    let ownText = '';
    for (let c = li.firstChild; c; c = c.nextSibling) {
      if (c === childList) break;
      ownText += c.textContent || '';
    }
    const txt = ownText.replace(/\u200b/g, '').trim();
    if (!txt && !childList && !li.querySelector('img')) {
      // If nested inside another LI, outdent one level instead of inserting invalid <div> inside <ul>
      const parentLi = ul && ul.parentElement && ul.parentElement.tagName === 'LI' ? ul.parentElement : null;
      if (parentLi && parentLi.parentElement) {
        parentLi.after(li);
        if (!ul.children.length) ul.remove();
        setCaret(li, 0);
        if (hooks && hooks.emit) hooks.emit();
        return true;
      }
      const div = h('div', null, h('br'));
      splitOutList(ul, li, div);
      setCaret(div, 0);
      if (hooks && hooks.emit) hooks.emit();
      return true;
    }
    const isChecklist = ul && ul.classList.contains('checklist');
    if (!isChecklist) return false;
    const tail = range.cloneRange();
    if (childList) {
      tail.setStart(range.endContainer, range.endOffset);
      tail.setEndBefore(childList);
    } else {
      tail.selectNodeContents(li);
      tail.setStart(range.endContainer, range.endOffset);
    }
    const frag = tail.extractContents();
    if (!ownText.trim() && !li.querySelector('br,img')) li.insertBefore(h('br'), childList || null);
    const newLi = h('li', { 'data-checked': 'false' });
    if (frag.textContent || frag.querySelector('img,br')) newLi.appendChild(frag);
    else newLi.appendChild(h('br'));
    li.after(newLi);
    setCaret(newLi, 0);
    if (hooks && hooks.emit) hooks.emit();
    return true;
  }

  // Hydrates empty stored .att-card / .link-card shells in read-only contexts (e.g. history preview & HTML export).
  function renderReadonlyCards(container) {
    $$('.att-card', container).forEach(card => {
      if (card.firstElementChild) return;
      const fn = card.getAttribute('data-file') || '';
      const name = card.getAttribute('data-name') || fn || '附件';
      const size = Number(card.getAttribute('data-size')) || 0;
      const ext = (card.getAttribute('data-ext') || name.split('.').pop() || 'file').toLowerCase();
      const isPdf = ext === 'pdf';
      card.appendChild(h('div', { class: 'att-card-head' },
        h('div', { class: 'att-badge' + (isPdf ? ' is-pdf' : ''), text: (ext || 'FILE').slice(0, 4) }),
        h('div', { class: 'att-info' },
          h('div', { class: 'att-name', text: name }),
          h('div', { class: 'att-sub', text: (isPdf ? 'PDF 文稿' : (ext.toUpperCase() + ' 文件')) + (size ? ' · ' + fmtBytes(size) : '') })
        )
      ));
    });
    $$('.link-card', container).forEach(lc => {
      if (lc.firstElementChild) return;
      const url = lc.getAttribute('data-url') || '';
      const title = lc.getAttribute('data-title') || url;
      const desc = lc.getAttribute('data-desc') || '';
      let host = lc.getAttribute('data-host') || '';
      if (!host) { try { host = new URL(url).hostname; } catch (e) { host = url; } }
      lc.append(
        h('div', { class: 'lc-icon', html: icon('globe') }),
        h('div', { class: 'lc-body' },
          h('div', { class: 'lc-title', text: title }),
          desc ? h('div', { class: 'lc-desc', text: desc }) : null,
          h('div', { class: 'lc-host', text: host })
        )
      );
    });
  }

  return {
    BLOCK_RE,
    setCaret,
    setCaretEnd,
    setCaretAfter,
    selectionPoint,
    currentSelection,
    restorePoint,
    closestInRoot,
    topBlockOf,
    mergeAdjacentLists,
    splitOutList,
    getCleanHtml,
    convertBlockTag,
    toggleList,
    toggleHighlight,
    sortChecklistUl,
    toggleChecklistItem,
    indentList,
    tryAutoMarkdownPrefix,
    tryAutoHrOrFence,
    tryAutoUrlBeforeCaret,
    handleChecklistEnter,
    renderReadonlyCards,
  };
})();
