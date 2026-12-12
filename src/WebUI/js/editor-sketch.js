/* 内置手绘涂鸦画板（离屏缓存层 + 真橡皮擦 + 暗色/网格画纸 + Esc 防误丢） */
'use strict';

const EditorSketch = (function () {
  const LOGICAL_W = 880;
  const LOGICAL_H = 480;

  async function open(targetImg, hooks) {
    const owner = hooks.getCurrentNote();
    if (hooks.isReadOnly() || !owner) return;

    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const isDarkTheme = document.documentElement.getAttribute('data-theme') === 'dark';
    let tool = 'pen'; // pen | marker | eraser | line | arrow | rect | ellipse
    let paperBg = targetImg ? 'white' : (isDarkTheme ? 'dark' : 'white'); // white | dark | grid | transparent
    let color = paperBg === 'dark' ? '#F0EFEA' : '#2B2E2A';
    let size = 3.5;

    let baseImage = null;
    const strokes = [];
    const redoStrokes = [];
    let activeStroke = null;

    const canvas = h('canvas', { width: String(LOGICAL_W * dpr), height: String(LOGICAL_H * dpr) });
    const ctx = canvas.getContext('2d');
    const inkCanvas = document.createElement('canvas');
    inkCanvas.width = LOGICAL_W * dpr;
    inkCanvas.height = LOGICAL_H * dpr;
    const inkCtx = inkCanvas.getContext('2d');

    if (targetImg && targetImg.src) {
      baseImage = await new Promise((resolve) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => resolve(im);
        im.onerror = () => resolve(null);
        im.src = targetImg.src;
      });
    }

    function drawStrokeOn(targetCtx, st) {
      if (st.tool === 'clear') {
        targetCtx.save();
        targetCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        targetCtx.clearRect(0, 0, LOGICAL_W, LOGICAL_H);
        targetCtx.restore();
        return;
      }
      targetCtx.save();
      targetCtx.lineCap = 'round';
      targetCtx.lineJoin = 'round';
      if (st.tool === 'pen' || st.tool === 'eraser' || st.tool === 'marker') {
        const pts = st.points;
        if (!pts || !pts.length) { targetCtx.restore(); return; }
        if (st.tool === 'eraser') {
          targetCtx.globalCompositeOperation = 'destination-out';
          targetCtx.strokeStyle = 'rgba(0,0,0,1)';
          targetCtx.lineWidth = st.size * 5;
        } else {
          targetCtx.globalAlpha = st.tool === 'marker' ? 0.32 : 1;
          targetCtx.strokeStyle = st.color;
          targetCtx.lineWidth = st.tool === 'marker' ? st.size * 4.5 : st.size;
        }
        targetCtx.beginPath();
        targetCtx.moveTo(pts[0].x, pts[0].y);
        if (pts.length === 1) {
          targetCtx.lineTo(pts[0].x + 0.01, pts[0].y + 0.01);
        } else {
          for (let i = 1; i < pts.length; i++) targetCtx.lineTo(pts[i].x, pts[i].y);
        }
        targetCtx.stroke();
      } else {
        targetCtx.strokeStyle = st.color;
        targetCtx.lineWidth = st.size;
        targetCtx.beginPath();
        if (st.tool === 'line' || st.tool === 'arrow') {
          targetCtx.moveTo(st.x1, st.y1);
          targetCtx.lineTo(st.x2, st.y2);
          if (st.tool === 'arrow') {
            const ang = Math.atan2(st.y2 - st.y1, st.x2 - st.x1);
            const hl = 12 + st.size * 1.5;
            targetCtx.moveTo(st.x2, st.y2);
            targetCtx.lineTo(st.x2 - hl * Math.cos(ang - Math.PI / 6), st.y2 - hl * Math.sin(ang - Math.PI / 6));
            targetCtx.moveTo(st.x2, st.y2);
            targetCtx.lineTo(st.x2 - hl * Math.cos(ang + Math.PI / 6), st.y2 - hl * Math.sin(ang + Math.PI / 6));
          }
          targetCtx.stroke();
        } else if (st.tool === 'rect') {
          targetCtx.strokeRect(st.x1, st.y1, st.x2 - st.x1, st.y2 - st.y1);
        } else if (st.tool === 'ellipse') {
          const cx = (st.x1 + st.x2) / 2, cy = (st.y1 + st.y2) / 2;
          const rx = Math.abs(st.x2 - st.x1) / 2, ry = Math.abs(st.y2 - st.y1) / 2;
          targetCtx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
          targetCtx.stroke();
        }
      }
      targetCtx.restore();
    }

    function drawBackground() {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, LOGICAL_W, LOGICAL_H);
      if (paperBg === 'white' || paperBg === 'grid') {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
        if (paperBg === 'grid') {
          ctx.strokeStyle = 'rgba(133, 148, 131, 0.22)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let x = 24; x < LOGICAL_W; x += 24) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, LOGICAL_H); }
          for (let y = 24; y < LOGICAL_H; y += 24) { ctx.moveTo(0, y + 0.5); ctx.lineTo(LOGICAL_W, y + 0.5); }
          ctx.stroke();
        }
      } else if (paperBg === 'dark') {
        ctx.fillStyle = '#1E1F21';
        ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
      }
    }

    function rebuildInkCache() {
      inkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      inkCtx.clearRect(0, 0, LOGICAL_W, LOGICAL_H);
      if (baseImage) {
        const scale = Math.min(LOGICAL_W / baseImage.width, LOGICAL_H / baseImage.height);
        const w = baseImage.width * scale, hh = baseImage.height * scale;
        inkCtx.drawImage(baseImage, (LOGICAL_W - w) / 2, (LOGICAL_H - hh) / 2, w, hh);
      }
      for (const st of strokes) drawStrokeOn(inkCtx, st);
    }

    function composite() {
      drawBackground();
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(inkCanvas, 0, 0);
      ctx.restore();
      if (activeStroke) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (activeStroke.tool === 'eraser') {
          // Preview eraser against cached ink directly
          const tmp = document.createElement('canvas');
          tmp.width = inkCanvas.width; tmp.height = inkCanvas.height;
          const tc = tmp.getContext('2d');
          tc.drawImage(inkCanvas, 0, 0);
          tc.setTransform(dpr, 0, 0, dpr, 0, 0);
          drawStrokeOn(tc, activeStroke);
          drawBackground();
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.drawImage(tmp, 0, 0);
          ctx.restore();
        } else {
          drawStrokeOn(ctx, activeStroke);
        }
      }
    }

    const toolDefs = [
      { id: 'pen', label: '钢笔', ic: 'pen' },
      { id: 'marker', label: '马克笔', ic: 'marker' },
      { id: 'line', label: '直线', ic: 'lineTool' },
      { id: 'arrow', label: '箭头', ic: 'arrowTool' },
      { id: 'rect', label: '矩形', ic: 'rectTool' },
      { id: 'ellipse', label: '椭圆', ic: 'ellipseTool' },
      { id: 'eraser', label: '橡皮擦', ic: 'eraser' },
    ];
    const colors = ['#2B2E2A', '#F0EFEA', '#C85A3B', '#D08B46', '#D8B366', '#6B8068', '#5B7A8C', '#886D99'];

    const toolBtns = toolDefs.map(t => h('button', {
      type: 'button',
      class: 'sk-tool' + (t.id === tool ? ' active' : ''),
      html: icon(t.ic),
      'aria-label': t.label,
      'data-tip': t.label,
      onclick: () => { tool = t.id; toolBtns.forEach((b, i) => b.classList.toggle('active', toolDefs[i].id === tool)); },
    }));

    const swatchBtns = colors.map(c => h('button', {
      type: 'button',
      class: 'sk-swatch' + (c === color ? ' active' : ''),
      style: { background: c, borderColor: c === '#F0EFEA' ? 'rgba(0,0,0,0.22)' : '' },
      'aria-label': '画笔颜色 ' + c,
      onclick: () => {
        color = c;
        if (tool === 'eraser') { tool = 'pen'; toolBtns.forEach((b, i) => b.classList.toggle('active', toolDefs[i].id === tool)); }
        swatchBtns.forEach((b, i) => b.classList.toggle('active', colors[i] === color));
      },
    }));

    const sizeSel = h('select', { style: { width: '68px', height: '28px', fontSize: '12px' }, 'aria-label': '线条粗细' },
      h('option', { value: '2', text: '细线' }),
      h('option', { value: '3.5', text: '中线' }),
      h('option', { value: '7', text: '粗线' })
    );
    sizeSel.value = '3.5';
    sizeSel.onchange = () => { size = Number(sizeSel.value) || 3.5; };

    const bgSel = h('select', { style: { width: '74px', height: '28px', fontSize: '12px' }, 'aria-label': '画纸背景' },
      h('option', { value: 'white', text: '白纸' }),
      h('option', { value: 'grid', text: '方格纸' }),
      h('option', { value: 'dark', text: '深色纸' }),
      h('option', { value: 'transparent', text: '透明底' })
    );
    bgSel.value = paperBg;
    bgSel.onchange = () => { paperBg = bgSel.value; composite(); };

    let undoBtn, redoBtn;
    const syncHistoryBtns = () => {
      if (undoBtn) undoBtn.disabled = strokes.length === 0;
      if (redoBtn) redoBtn.disabled = redoStrokes.length === 0;
    };

    const doUndo = () => {
      if (!strokes.length) return;
      redoStrokes.push(strokes.pop());
      rebuildInkCache();
      composite();
      syncHistoryBtns();
    };
    const doRedo = () => {
      if (!redoStrokes.length) return;
      strokes.push(redoStrokes.pop());
      rebuildInkCache();
      composite();
      syncHistoryBtns();
    };
    const doClear = () => {
      strokes.push({ tool: 'clear' });
      redoStrokes.length = 0;
      rebuildInkCache();
      composite();
      syncHistoryBtns();
    };

    undoBtn = h('button', { type: 'button', class: 'sk-tool', html: icon('undo'), 'aria-label': '撤销', 'data-tip': '撤销 (Ctrl+Z)', onclick: doUndo });
    redoBtn = h('button', { type: 'button', class: 'sk-tool', html: icon('redo'), 'aria-label': '重做', 'data-tip': '重做 (Ctrl+Y)', onclick: doRedo });
    const bar = h('div', { class: 'sketch-bar' },
      toolBtns,
      h('span', { class: 'tb-sep' }),
      swatchBtns,
      h('span', { class: 'tb-sep' }),
      sizeSel,
      bgSel,
      h('div', { class: 'flex1' }),
      undoBtn,
      redoBtn,
      h('button', { type: 'button', class: 'sk-tool', html: icon('trash'), 'aria-label': '清空画布', 'data-tip': '清空画布', onclick: doClear })
    );

    rebuildInkCache();
    composite();
    syncHistoryBtns();

    const pt = (ev) => {
      const r = canvas.getBoundingClientRect();
      return { x: (ev.clientX - r.left) * (LOGICAL_W / r.width), y: (ev.clientY - r.top) * (LOGICAL_H / r.height) };
    };

    canvas.addEventListener('pointerdown', (ev) => {
      if (!ev.isPrimary) return;
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      ev.preventDefault();
      canvas.setPointerCapture(ev.pointerId);
      const p = pt(ev);
      if (tool === 'pen' || tool === 'marker' || tool === 'eraser') {
        activeStroke = { tool, color, size, points: [p] };
      } else {
        activeStroke = { tool, color, size, x1: p.x, y1: p.y, x2: p.x, y2: p.y };
      }
      composite();
    });

    canvas.addEventListener('pointermove', (ev) => {
      if (!activeStroke || !ev.isPrimary) return;
      const p = pt(ev);
      if (activeStroke.points) activeStroke.points.push(p);
      else { activeStroke.x2 = p.x; activeStroke.y2 = p.y; }
      composite();
    });

    const endStroke = () => {
      if (!activeStroke) return;
      strokes.push(activeStroke);
      inkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawStrokeOn(inkCtx, activeStroke);
      activeStroke = null;
      redoStrokes.length = 0;
      composite();
      syncHistoryBtns();
    };
    canvas.addEventListener('pointerup', endStroke);
    canvas.addEventListener('pointercancel', endStroke);

    const onKey = (ev) => {
      if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
      const k = ev.key.toLowerCase();
      if (k === 'z') { ev.preventDefault(); ev.stopPropagation(); if (ev.shiftKey) doRedo(); else doUndo(); }
      else if (k === 'y') { ev.preventDefault(); ev.stopPropagation(); doRedo(); }
    };
    document.addEventListener('keydown', onKey, true);

    const body = h('div', { class: 'form-grid' }, bar, h('div', { class: 'sketch-stage' }, canvas));
    let ok = false;
    try {
      ok = await UI.modal({
        cls: 'sketch-modal',
        title: targetImg ? '编辑手绘涂鸦' : '新建手绘涂鸦',
        body,
        dismissable: false,
        beforeClose: async () => {
          if (!strokes.length) return true;
          return UI.confirm('放弃未保存的涂鸦？', '关闭后当前绘制的笔画将会丢失。', '放弃', true);
        },
        buttons: [
          { label: '取消', value: false },
          { label: targetImg ? '更新涂鸦' : '插入备忘录', primary: true, value: true },
        ],
      });
    } finally {
      document.removeEventListener('keydown', onKey, true);
    }
    if (!ok) return;

    const dataUrl = canvas.toDataURL('image/png');
    const b64 = dataUrl.split(',')[1];
    if (!owner || owner !== hooks.getCurrentNote() || hooks.isReadOnly()) return;
    try {
      const saved = await Bridge.call('saveMedia', { ext: 'png', base64: b64, sketch: true, privateMedia: Store.isFolderProtected(owner.folderId) });
      if (owner !== hooks.getCurrentNote() || hooks.isReadOnly() || !saved) return;
      hooks.onSaved(targetImg, saved);
    } catch (e) {
      UI.toast('保存涂鸦失败：' + (e && e.message ? e.message : '写入错误'), { type: 'error' });
    }
  }

  return { open };
})();
