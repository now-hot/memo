/* 备忘录 · 通用工具 */
'use strict';

const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const k in attrs) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
  }
  return el;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function uid() {
  const a = new Uint8Array(8); crypto.getRandomValues(a);
  return Date.now().toString(36) + Array.from(a, b => b.toString(16).padStart(2, '0')).join('').slice(0, 10);
}

function debounce(fn, ms) {
  let t;
  const d = function (...args) { clearTimeout(t); t = setTimeout(() => fn.apply(this, args), ms); };
  d.flush = () => { clearTimeout(t); fn(); };
  d.cancel = () => clearTimeout(t);
  return d;
}

/* ---------------- 图标（SF Symbols 风格） ---------------- */
const ICON_PATHS = {
  undo: '<path d="m8 4-5 5 5 5M3 9h11a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="m16 4 5 5-5 5m5-5H10a6 6 0 0 0 0 12h3"/>',
  sidebar: '<rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="M9.5 4.5v15M5.5 8h2M5.5 11h2"/>',
  list: '<path d="M9 6.5h11M9 12h11M9 17.5h11"/><circle cx="4.8" cy="6.5" r="1.1" fill="currentColor"/><circle cx="4.8" cy="12" r="1.1" fill="currentColor"/><circle cx="4.8" cy="17.5" r="1.1" fill="currentColor"/>',
  gallery: '<rect x="3.5" y="3.5" width="7.5" height="7.5" rx="2"/><rect x="13" y="3.5" width="7.5" height="7.5" rx="2"/><rect x="3.5" y="13" width="7.5" height="7.5" rx="2"/><rect x="13" y="13" width="7.5" height="7.5" rx="2"/>',
  trash: '<path d="M4 6.5h16M9.5 6.5V4.5h5v2M6.2 6.5l.9 13a1.5 1.5 0 0 0 1.5 1.4h6.8a1.5 1.5 0 0 0 1.5-1.4l.9-13M10 10.5v6.5M14 10.5v6.5"/>',
  compose: '<path d="M11.5 4H6.5A2.5 2.5 0 0 0 4 6.5v11A2.5 2.5 0 0 0 6.5 20h11a2.5 2.5 0 0 0 2.5-2.5v-5"/><path d="M17.6 3.6a2 2 0 0 1 2.8 2.8L12.3 14.5 8.8 15.3l.8-3.5z"/>',
  format: '<text x="12" y="17.2" text-anchor="middle" font-size="14.5" font-weight="650" fill="currentColor" stroke="none" font-family="-apple-system, Segoe UI, sans-serif">Aa</text>',
  checklist: '<circle cx="5.5" cy="7" r="2.6"/><path d="M4.3 7l.9.9 1.6-1.8"/><circle cx="5.5" cy="17" r="2.6"/><path d="M11 7h10M11 17h10"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9.5h18M3 14.8h18M9 4v16M15 4v16"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="8.5" cy="10" r="1.6"/><path d="M21 15.5l-4.8-4.8L7 19"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8.2 10.5V7.4a3.8 3.8 0 0 1 7.6 0v3.1"/>',
  unlock: '<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8.2 10.5V7.4a3.8 3.8 0 0 1 7.3-1.5"/>',
  share: '<path d="M12 3.5v11.5M8.2 7.2L12 3.5l3.8 3.7"/><path d="M8 10.5H6.5A1.5 1.5 0 0 0 5 12v7a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-7a1.5 1.5 0 0 0-1.5-1.5H16"/>',
  more: '<circle cx="12" cy="12" r="9"/><circle cx="8" cy="12" r=".9" fill="currentColor"/><circle cx="12" cy="12" r=".9" fill="currentColor"/><circle cx="16" cy="12" r=".9" fill="currentColor"/>',
  dots: '<circle cx="6" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.3"/><path d="M15.5 15.5l4.8 4.8"/>',
  xfill: '<circle cx="12" cy="12" r="9" fill="currentColor" stroke="none"/><path d="M9 9l6 6M15 9l-6 6" stroke="var(--xfill-x, #fff)"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  chevR: '<path d="M9.5 5.5L16 12l-6.5 6.5"/>',
  chevD: '<path d="M5.5 9.5L12 16l6.5-6.5"/>',
  chevU: '<path d="M5.5 14.5L12 8l6.5 6.5"/>',
  chevL: '<path d="M14.5 5.5L8 12l6.5 6.5"/>',
  folder: '<path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h3.9l2 2.2h7.7A2.2 2.2 0 0 1 21 9.4v8.4a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 17.8z"/>',
  smart: '<path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h3.9l2 2.2h7.7A2.2 2.2 0 0 1 21 9.4v8.4a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 17.8z"/><circle cx="12" cy="13.6" r="2.1"/><path d="M12 9.8v1.3M12 16.1v1.3M8.2 13.6h1.3M14.5 13.6h1.3"/>',
  tray: '<path d="M3.5 13.5L6.3 5.5h11.4l2.8 8v4.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><path d="M3.5 13.5h4.8l1.2 2.2h5l1.2-2.2h4.8"/>',
  pin: '<path d="M9 3.8h6l-.9 5.6 3.4 3.3v1.6H6.5v-1.6l3.4-3.3z"/><path d="M12 14.3v6.2"/>',
  pinOff: '<path d="M9 3.8h6l-.9 5.6 3.4 3.3v1.6H6.5v-1.6l3.4-3.3z"/><path d="M12 14.3v6.2M4 4l16 16"/>',
  hash: '<path d="M5 9h15M4 15h15M10.5 3.5l-2 17M15.5 3.5l-2 17"/>',
  gear: '<path d="M10.4 4.9l.3-2.5h2.6l.3 2.5 2.2 1 2-1.6 1.9 1.9-1.6 2 1 2.2 2.5.3v2.6l-2.5.3-1 2.2 1.6 2-1.9 1.9-2-1.6-2.2 1-.3 2.5h-2.6l-.3-2.5-2.2-1-2 1.6-1.9-1.9 1.6-2-1-2.2-2.5-.3v-2.6l2.5-.3 1-2.2-1.6-2 1.9-1.9 2 1.6z"/><circle cx="12" cy="12" r="3.2"/>',
  appearance: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  folderPlus: '<path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h3.9l2 2.2h7.7A2.2 2.2 0 0 1 21 9.4v8.4a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 17.8z"/><path d="M12 10.5v6M9 13.5h6"/>',
  recover: '<path d="M9 14.5L4 9.5l5-5"/><path d="M4 9.5h10.5a5.5 5.5 0 0 1 0 11H12"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.66 0l3.17-3.17a4 4 0 0 0-5.66-5.66l-1.1 1.1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3.17 3.17a4 4 0 0 0 5.66 5.66l1.1-1.1"/>',
  divider: '<path d="M3 12h18"/><path d="M7 7.5h10M7 16.5h10" opacity=".35"/>',
  doc: '<path d="M7 3.5h6.5L18.5 8.5v11a1.5 1.5 0 0 1-1.5 1.5H7a1.5 1.5 0 0 1-1.5-1.5v-14A1.5 1.5 0 0 1 7 3.5z"/><path d="M13.5 3.5v5h5M9 13h6M9 16.5h6"/>',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2"/><path d="M15.5 8.5V5.5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/>',
  print: '<path d="M7 9V3.5h10V9"/><rect x="3.5" y="9" width="17" height="8" rx="2"/><path d="M7 14.5h10v6H7z"/>',
  move: '<path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h3.9l2 2.2h7.7A2.2 2.2 0 0 1 21 9.4v8.4a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 17.8z"/><path d="M9 13.5h6M12.8 11.2l2.3 2.3-2.3 2.3"/>',
  note: '<rect x="4.5" y="3" width="15" height="18" rx="2.5"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  sticky: '<path d="M5.5 3.5h13a2 2 0 0 1 2 2v9l-6 6h-9a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z"/><path d="M14.5 20.5v-4a2 2 0 0 1 2-2h4"/>',
  lines: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M3.5 9h17M3.5 14.5h17"/>',
  grid: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M3.5 9.2h17M3.5 14.8h17M9.2 3.5v17M14.8 3.5v17"/>',
  collapse: '<path d="M7 9l5-5 5 5M7 15l5 5 5-5"/>',
  expand: '<path d="M7 4l5 5 5-5M7 20l5-5 5 5"/>',
  calc: '<rect x="5" y="3" width="14" height="18" rx="2.5"/><path d="M8 7h8M8.5 12h1M11.5 12h1M14.5 12h1M8.5 15.5h1M11.5 15.5h1M14.5 15.5h1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.6v.1"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l2.5 2.5M14 9l2 2"/>',
  download: '<path d="M12 3.5v12M7.5 11l4.5 4.5 4.5-4.5M4.5 19.5h15"/>',
  upload: '<path d="M12 15.5v-12M7.5 8L12 3.5 16.5 8M4.5 19.5h15"/>',
  rename: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="M8 12.3l2.8 2.8L16.5 9"/>',
  circle: '<circle cx="12" cy="12" r="9"/>',
  strike: '<path d="M4 12h16M16 7.5c-.6-1.6-2.2-2.5-4.3-2.5-2.4 0-4.2 1.3-4.2 3.2 0 1.2.7 2 1.8 2.6M8 16.5c.6 1.6 2.3 2.5 4.3 2.5 2.6 0 4.2-1.3 4.2-3.2 0-.5-.1-.9-.3-1.3"/>',
  indentR: '<path d="M10 6h10M10 12h10M10 18h10M4 9l3 3-3 3"/>',
  indentL: '<path d="M10 6h10M10 12h10M10 18h10M7 9l-3 3 3 3"/>',
  paperclip: '<path d="M21.44 11.05l-8.49 8.49a5.5 5.5 0 0 1-7.78-7.78l8.84-8.84a3.67 3.67 0 0 1 5.19 5.19l-8.84 8.84a1.83 1.83 0 0 1-2.59-2.59l7.78-7.78"/>',
  sketch: '<path d="M16.86 3.49a2.1 2.1 0 0 1 2.97 2.97L8.5 17.8 4 19l1.2-4.5z"/><path d="M14.5 5.85l3 3M4 21h16"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3.5 2"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14.5 14.5 0 0 1 0 18M12 3a14.5 14.5 0 0 0 0 18"/>',
  bolt: '<path d="M13 2.5L4.5 13.5h6.5L10 21.5l9.5-11.5H13z"/>',
  zoomOut: '<circle cx="10.8" cy="10.8" r="6.5"/><path d="M15.6 15.6L20.5 20.5M8 10.8h5.6"/>',
  zoomIn: '<circle cx="10.8" cy="10.8" r="6.5"/><path d="M15.6 15.6L20.5 20.5M8 10.8h5.6M10.8 8v5.6"/>',
  rotateCcw: '<path d="M5.2 8.8a7.5 7.5 0 1 1 1.5 8.5"/><path d="M4.8 4.8v4.4h4.4"/>',
  rotateCw: '<path d="M18.8 8.8a7.5 7.5 0 1 0-1.5 8.5"/><path d="M19.2 4.8v4.4h-4.4"/>',
  fitScreen: '<path d="M4.5 9V6a1.5 1.5 0 0 1 1.5-1.5h3M15 4.5h3A1.5 1.5 0 0 1 19.5 6v3M19.5 15v3a1.5 1.5 0 0 1-1.5 1.5h-3M9 19.5H6A1.5 1.5 0 0 1 4.5 18v-3"/>',
  external: '<path d="M14 4.5h5.5V10M19.5 4.5L11 13M10 5.5H6.5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V14"/>',
  focus: '<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/><rect x="8.5" y="8.5" width="7" height="7" rx="1.2"/>',
  keyboard: '<rect x="2.5" y="5.5" width="19" height="13" rx="2.5"/><path d="M6 9.5h1M9.5 9.5h1M13 9.5h1M16.5 9.5h1M6 12.5h1M9.5 12.5h1M13 12.5h1M16.5 12.5h1M8 15.5h8"/>',
  eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  diff: '<path d="M12 4v16M4.5 9.5h5M7 7v5M14.5 14.5h5"/>',
  bulletList: '<path d="M9.5 6.5h10.5M9.5 12h10.5M9.5 17.5h10.5"/><circle cx="5" cy="6.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="5" cy="17.5" r="1.2" fill="currentColor" stroke="none"/>',
  dashList: '<path d="M9.5 6.5h10.5M9.5 12h10.5M9.5 17.5h10.5M4 6.5h3M4 12h3M4 17.5h3"/>',
  olList: '<path d="M10 6.5h10M10 12h10M10 17.5h10M4.5 5.5h1.5v3M4.5 8.5h3M4.2 11c0-.8.7-1.3 1.5-1.3s1.5.5 1.5 1.2c0 .6-.4 1-1.3 1.5l-1.7 1.1h3M4.5 16.5c.4-.5 1-.7 1.6-.7.8 0 1.4.4 1.4 1 0 .5-.4.9-.9 1 .6.1 1 .5 1 1.1 0 .7-.7 1.1-1.6 1.1-.7 0-1.3-.3-1.6-.7"/>',
  quote: '<path d="M5 11.5h4.5V17H4.5v-5.5c0-3 1.6-4.8 4.2-5.5M14.5 11.5H19V17h-5v-5.5c0-3 1.6-4.8 4.2-5.5"/>',
  pen: '<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8.5 17.5 4 19l1.5-4.5z"/>',
  marker: '<path d="M14.5 4.5l5 5-9.5 9.5H5v-5zM12 7l5 5M4 20.5h7"/>',
  lineTool: '<path d="M5 19L19 5"/><circle cx="5" cy="19" r="1.5" fill="currentColor" stroke="none"/><circle cx="19" cy="5" r="1.5" fill="currentColor" stroke="none"/>',
  arrowTool: '<path d="M5 19L19 5M12 5h7v7"/>',
  rectTool: '<rect x="4" y="5.5" width="16" height="13" rx="1.8"/>',
  ellipseTool: '<ellipse cx="12" cy="12" rx="8.5" ry="6"/>',
  eraser: '<path d="M16.5 4.5l4 4-9 9H6.5l-3-3zM11 10l4 4M11.5 17.5h8.5"/>',
  rowAbove: '<rect x="3.5" y="10.5" width="17" height="9.5" rx="1.5"/><path d="M3.5 15.2h17M12 3.5v4.5M9.8 5.8h4.4"/>',
  rowBelow: '<rect x="3.5" y="4" width="17" height="9.5" rx="1.5"/><path d="M3.5 8.8h17M12 16v4.5M9.8 18.2h4.4"/>',
  rowDel: '<rect x="3.5" y="7" width="17" height="10" rx="1.5"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"/>',
  colLeft: '<rect x="10.5" y="3.5" width="9.5" height="17" rx="1.5"/><path d="M15.2 3.5v17M3.5 12H8M5.8 9.8v4.4"/>',
  colRight: '<rect x="4" y="3.5" width="9.5" height="17" rx="1.5"/><path d="M8.8 3.5v17M16 12h4.5M18.2 9.8v4.4"/>',
  colDel: '<rect x="7" y="3.5" width="10" height="17" rx="1.5"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"/>',
  scissors: '<circle cx="6.5" cy="7.5" r="2.5"/><circle cx="6.5" cy="16.5" r="2.5"/><path d="M8.7 9l10.8 7.5M8.7 15L19.5 7.5"/>',
  clipboard: '<rect x="5" y="4.5" width="14" height="16.5" rx="2"/><path d="M9 4.5V3h6v1.5M9 11h6M9 15h4"/>',
  plainText: '<path d="M5 6h14M12 6v12M8.5 18h7"/>',
};

function icon(name, cls) {
  return '<svg class="ic ' + (cls || '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICON_PATHS[name] || '') + '</svg>';
}

/* ---------------- 日期 ---------------- */
const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const pad2 = n => String(n).padStart(2, '0');
function startOfDay(t) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
function hm(d) { return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }

function fmtListDate(ts) {
  const d = new Date(ts), today = startOfDay(Date.now()), day = startOfDay(ts);
  const diff = Math.round((today - day) / 86400000);
  if (diff <= 0) return hm(d);
  if (diff === 1) return '昨天';
  if (diff < 7) return WEEK[d.getDay()];
  return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
}

function fmtFull(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm(d);
}

function fmtBytes(n) {
  const b = Number(n) || 0;
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(b < 10240 ? 1 : 0) + ' KB';
  return (b / 1048576).toFixed(1) + ' MB';
}

function dateGroup(ts) {
  const today = startOfDay(Date.now()), day = startOfDay(ts);
  const diff = Math.round((today - day) / 86400000);
  const d = new Date(ts), now = new Date();
  if (diff <= 0) return { key: 'd0', label: '今天' };
  if (diff === 1) return { key: 'd1', label: '昨天' };
  if (diff < 7) return { key: 'd7', label: '过去 7 天' };
  if (diff < 30) return { key: 'd30', label: '过去 30 天' };
  if (d.getFullYear() === now.getFullYear()) return { key: 'm' + d.getMonth(), label: (d.getMonth() + 1) + '月' };
  return { key: 'y' + d.getFullYear(), label: d.getFullYear() + '年' };
}

/* ---------------- 文本提取与高性能 DOM 序列化 ---------------- */
const BLOCK_TAGS = new Set(['DIV', 'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'TR', 'PRE', 'UL', 'OL', 'TABLE', 'HR']);
const VOID_HTML_TAGS = new Set(['BR', 'HR', 'IMG', 'INPUT', 'WBR']);
const MEDIA_NAME_RE = /^(?:sketch_)?\d{8}_\d{6}_[0-9a-f]{8}\.[a-z0-9]+$/i;
const MEDIA_REF_GLOBAL_RE = /(?:https:\/\/media\.memo\/|\bdata-file\s*=\s*["'])((?:sketch_)?\d{8}_\d{6}_[0-9a-f]{8}\.[a-z0-9]+)(?=["'\s<>)?#]|$)/gi;

function extractMediaNamesFromHtml(html, targetSet) {
  const out = targetSet || new Set();
  if (!html) return out;
  MEDIA_REF_GLOBAL_RE.lastIndex = 0;
  let match;
  while ((match = MEDIA_REF_GLOBAL_RE.exec(html))) out.add(match[1].toLowerCase());
  return out;
}

function domToText(root) {
  if (!root) return '';
  let out = '';
  (function walk(n) {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) { out += c.nodeValue; continue; }
      if (c.nodeType !== 1) continue;
      const tag = c.tagName;
      if (tag === 'BR') { out += '\n'; continue; }
      if (tag === 'IMG') continue;
      if (c.classList && c.classList.contains('sec-fold-gutter')) continue;
      if (c.classList && c.classList.contains('att-card')) {
        out += '\n[附件: ' + (c.getAttribute('data-name') || '文件') + ']\n';
        continue;
      }
      if (c.classList && c.classList.contains('link-card')) {
        out += '\n' + (c.getAttribute('data-title') || c.getAttribute('data-url') || '') + '\n';
        continue;
      }
      if (c.classList && c.classList.contains('math-res')) { out += c.textContent; continue; }
      const block = BLOCK_TAGS.has(tag);
      if (block && out && !out.endsWith('\n')) out += '\n';
      walk(c);
      if (tag === 'TD' || tag === 'TH') out += '\t';
      if (block && !out.endsWith('\n')) out += '\n';
    }
  })(root);
  return out.replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
}

function htmlToText(html) {
  const t = document.createElement('template');
  t.innerHTML = html || '';
  return domToText(t.content);
}

// Non-cloning clean HTML serializer: avoids cloning heavy DOM subtrees (like embedded PDF iframes) on every keystroke.
function serializeCleanHtml(root, opts) {
  if (!root) return '';
  const wrapBare = !!(opts && opts.wrapBareTopNodes);
  const TOP_BLOCK_RE = /^(DIV|P|H[1-6]|UL|OL|BLOCKQUOTE|TABLE|HR|PRE)$/;

  function escAttrVal(v) {
    return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  }
  function escTextNode(v) {
    return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function serializeNode(node) {
    if (node.nodeType === 3) return escTextNode(node.nodeValue || '');
    if (node.nodeType !== 1) return '';
    const cl = node.classList;
    if (cl && cl.contains('sec-fold-gutter')) return '';
    const tag = node.tagName;
    if (tag === 'SPAN' && cl && cl.contains('find-hit')) {
      let inner = '';
      for (let c = node.firstChild; c; c = c.nextSibling) inner += serializeNode(c);
      return inner;
    }
    const isRichCard = cl && (cl.contains('att-card') || cl.contains('link-card'));
    const lowerTag = tag.toLowerCase();
    let attrs = '';
    const rawAttrs = node.attributes ? Array.from(node.attributes) : [];
    for (let i = 0; i < rawAttrs.length; i++) {
      const name = rawAttrs[i].name;
      if (name === 'style') continue;
      let val = rawAttrs[i].value;
      if (name === 'class') {
        const cleaned = val.split(/\s+/).filter(c => c && c !== 'sec-hidden' && c !== 'img-broken' && !(tag === 'IMG' && c === 'sel')).join(' ');
        if (!cleaned) continue;
        val = cleaned;
      }
      attrs += ' ' + name + '="' + escAttrVal(val) + '"';
    }
    if (isRichCard && !node.hasAttribute('contenteditable')) {
      attrs += ' contenteditable="false"';
    }
    if (VOID_HTML_TAGS.has(tag)) return '<' + lowerTag + attrs + '>';
    if (isRichCard) return '<' + lowerTag + attrs + '></' + lowerTag + '>';
    let inner = '';
    for (let c = node.firstChild; c; c = c.nextSibling) inner += serializeNode(c);
    return '<' + lowerTag + attrs + '>' + inner + '</' + lowerTag + '>';
  }

  if (!wrapBare) {
    let out = '';
    for (let c = root.firstChild; c; c = c.nextSibling) out += serializeNode(c);
    return out;
  }

  let out = '';
  let bareBuf = '';
  const flushBare = () => {
    if (bareBuf) { out += '<div>' + bareBuf + '</div>'; bareBuf = ''; }
  };
  for (let c = root.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 1 && TOP_BLOCK_RE.test(c.tagName)) {
      flushBare();
      out += serializeNode(c);
    } else {
      bareBuf += serializeNode(c);
    }
  }
  flushBare();
  return out;
}

function titleAndPreview(text) {
  const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
  return { title: (lines[0] || '').slice(0, 120), preview: (lines[1] || '').slice(0, 160) };
}

const TAG_RE = /(^|[\s(（,，、。;；:：【「《])#([\p{L}\p{N}_\-\/]+)/gu;
// 只把明显的色值当成非标签：同时含数字和字母的 3/6/8 位十六进制（#1a2b3c），或同一字母重复（#fff、#eeeeee）。
// 保留纯数字、单词及字母夹数字的缩写（#2024、#cafe、#B2B、#B2C）。
const HEX_OR_NUM_TAG_RE = /^(?:(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])(?:(?![a-f]\d[a-f]$)[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})|([a-f])\1{2}|([a-f])\2{5})$/i;
function extractTags(text) {
  const set = new Set();
  let m; TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(text))) {
    const t = m[2].toLowerCase();
    if (HEX_OR_NUM_TAG_RE.test(t)) continue;
    set.add(t);
  }
  return Array.from(set);
}

/* ---------------- 粘贴内容清理 ---------------- */
const VALID_HL_RE = /^hl-(purple|pink|orange|mint|blue)$/;
function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = document.createDocumentFragment();
  const INLINE = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', S: 'strike', STRIKE: 'strike', DEL: 'strike' };
  function conv(node, parent) {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) { parent.appendChild(document.createTextNode(c.nodeValue.replace(/[\r\n]+/g, ' '))); continue; }
      if (c.nodeType !== 1) continue;
      const tag = c.tagName;
      if (/^(SCRIPT|STYLE|META|LINK|TITLE|HEAD|NOSCRIPT|IFRAME|OBJECT|svg|SVG|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(tag)) continue;
      if (c.classList && c.classList.contains('sec-fold-gutter')) continue;
      let el = null;
      if (INLINE[tag]) el = document.createElement(INLINE[tag]);
      else if (tag === 'MARK') {
        el = document.createElement('mark');
        const hlCls = String(c.className || '').split(/\s+/).find(cl => VALID_HL_RE.test(cl));
        el.className = hlCls || 'hl-orange';
      }
      else if (tag === 'SPAN' || tag === 'FONT') {
        if (c.classList && c.classList.contains('math-res')) {
          el = document.createElement('span');
          el.className = 'math-res';
          el.setAttribute('contenteditable', 'false');
        } else {
          const st = c.getAttribute('style') || '';
          if (/font-weight:\s*(bold|[6-9]00)/.test(st)) el = document.createElement('b');
          else if (/font-style:\s*italic/.test(st)) el = document.createElement('i');
        }
      }
      else if (tag === 'A') {
        const href = (c.getAttribute('href') || '').trim();
        if (/^(https?:|mailto:)/i.test(href)) {
          el = document.createElement('a');
          el.setAttribute('href', href);
        } else if (/^#note:[a-zA-Z0-9_-]+$/.test(href)) {
          el = document.createElement('a');
          el.className = 'note-link';
          el.setAttribute('href', href);
          el.setAttribute('data-note-id', c.getAttribute('data-note-id') || href.slice(6));
        } else if (/^#sec:.+/.test(href)) {
          el = document.createElement('a');
          el.className = 'sec-link';
          el.setAttribute('href', href);
          let sec = c.getAttribute('data-sec');
          if (!sec) { try { sec = decodeURIComponent(href.slice(5)); } catch (_) { sec = href.slice(5); } }
          el.setAttribute('data-sec', sec);
          const secId = c.getAttribute('data-sec-id');
          if (secId && /^[a-zA-Z0-9_-]+$/.test(secId)) el.setAttribute('data-sec-id', secId);
        }
      }
      else if (tag === 'H1') el = document.createElement('h1');
      else if (tag === 'H2') el = document.createElement('h2');
      else if (/^H[3-6]$/.test(tag)) el = document.createElement('h3');
      else if (tag === 'P' || tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'HEADER' || tag === 'FOOTER') {
        el = document.createElement('div');
        if (c.classList && c.classList.contains('mono')) el.className = 'mono';
      }
      else if (tag === 'PRE') {
        c.textContent.split(/\r?\n/).forEach(line => parent.appendChild(h('div', { class: 'mono' }, line || h('br'))));
        continue;
      }
      else if (tag === 'CODE') { el = document.createElement('code'); }
      else if (tag === 'BLOCKQUOTE') el = document.createElement('blockquote');
      else if (tag === 'UL') {
        el = document.createElement('ul');
        const listCls = c.classList && c.classList.contains('checklist') ? 'checklist' : (c.classList && c.classList.contains('dash') ? 'dash' : 'bullet');
        el.className = listCls;
      }
      else if (tag === 'OL') el = document.createElement('ol');
      else if (tag === 'LI') {
        el = document.createElement('li');
        const chk = c.getAttribute('data-checked');
        if (chk === 'true' || chk === 'false') el.setAttribute('data-checked', chk);
      }
      else if (tag === 'TABLE') el = document.createElement('table');
      else if (tag === 'TBODY' || tag === 'THEAD' || tag === 'TFOOT') { conv(c, parent); continue; }
      else if (tag === 'TR') el = document.createElement('tr');
      else if (tag === 'TD' || tag === 'TH') el = document.createElement('td');
      else if (tag === 'BR') { parent.appendChild(document.createElement('br')); continue; }
      else if (tag === 'HR') { parent.appendChild(document.createElement('hr')); continue; }
      else if (tag === 'IMG') {
        const src = (c.getAttribute('src') || '').trim();
        if (/^(?:https?:\/\/|data:image\/(?:png|jpe?g|gif|webp|bmp);base64,)/i.test(src)) {
          const im = document.createElement('img');
          im.setAttribute('src', src);
          const alt = c.getAttribute('alt');
          if (alt) im.setAttribute('alt', alt.slice(0, 200));
          const sz = String(c.className || '').split(/\s+/).find(cl => cl === 'img-sm' || cl === 'img-md' || cl === 'img-lg');
          if (sz) im.className = sz;
          const df = c.getAttribute('data-file');
          if (df && MEDIA_NAME_RE.test(df)) im.setAttribute('data-file', df);
          if (c.getAttribute('data-sketch') === '1') im.setAttribute('data-sketch', '1');
          parent.appendChild(im);
        }
        continue;
      }
      if (el) {
        if (el.tagName === 'TABLE') { const tb = document.createElement('tbody'); el.appendChild(tb); conv(c, tb); }
        else conv(c, el);
        parent.appendChild(el);
      } else conv(c, parent);
    }
  }
  conv(doc.body, out);
  const box = document.createElement('div');
  box.appendChild(out);
  return box.innerHTML;
}

// Preserve the destination without requesting external images when an export is opened.
function exportImageSource(im) {
  const src = (im.getAttribute('src') || '').trim();
  const file = im.getAttribute('data-file') || (src.startsWith('https://media.memo/') ? src.slice('https://media.memo/'.length).split(/[?#]/)[0] : '');
  const label = im.getAttribute('alt') || '';
  if (/^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/=\s]+$/i.test(src)) {
    return { data: src, file: MEDIA_NAME_RE.test(file) ? file : '', label };
  }
  if ((!src || src.startsWith('https://media.memo/')) && MEDIA_NAME_RE.test(file)) return { file, label };
  if (/^https?:\/\//i.test(src)) {
    try {
      const url = new URL(src);
      if (url.hostname !== 'media.memo') return { link: url.href, label: label || '外部图片' };
    } catch (e) { }
  }
  return { label: label || '图片未嵌入' };
}

/* ---------------- Markdown ---------------- */
function inlineToMd(node, single = false, inLink = false) {
  let s = '';
  for (let c = single ? node : node.firstChild; c; c = single ? null : c.nextSibling) {
    if (c.nodeType === 3) { s += c.nodeValue.replace(/\u00a0/g, ' ').replace(/\u200b/g, ''); continue; }
    if (c.nodeType !== 1) continue;
    const t = c.tagName, inner = () => inlineToMd(c, false, inLink || t === 'A');
    if (t === 'BR') s += '  \n';
    else if (t === 'B' || t === 'STRONG') { const x = inner(); s += x.trim() ? '**' + x + '**' : x; }
    else if (t === 'I' || t === 'EM') { const x = inner(); s += x.trim() ? '*' + x + '*' : x; }
    else if (t === 'STRIKE' || t === 'S' || t === 'DEL') { const x = inner(); s += x.trim() ? '~~' + x + '~~' : x; }
    else if (t === 'MARK') { const x = inner(); s += x.trim() ? '==' + x + '==' : x; }
    else if (t === 'CODE') { const x = inner(); s += x ? '`' + x + '`' : ''; }
    else if (t === 'A') {
      const href = c.getAttribute('href') || '';
      if (/^https?:|^mailto:/.test(href)) s += '[' + inner() + '](' + href + ')';
      else s += inner();
    }
    else if (t === 'IMG') {
      const { file, data, link, label } = exportImageSource(c);
      if (file || data) s += '![](' + (file || data) + ')';
      else {
        const text = label.replace(/[\r\n]+/g, ' ').replace(/[\\[\]<>!~*_\x60]/g, '\\$&');
        s += link && !inLink ? '（[' + text + '](<' + link + '>)）' : text;
      }
    }
    else s += inner();
  }
  return s;
}

function htmlToMarkdown(html) {
  const t = document.createElement('template');
  t.innerHTML = html;
  const out = [];
  let inCode = false;
  const closeCode = () => { if (inCode) { out.push('```'); inCode = false; } };
  function list(el, depth) {
    const type = el.tagName === 'OL' ? 'ol' : (el.classList.contains('checklist') ? 'check' : 'ul');
    let n = 1;
    for (const li of el.children) {
      if (li.tagName === 'UL' || li.tagName === 'OL') { list(li, depth + 1); continue; }
      if (li.tagName !== 'LI') continue;
      const ind = '    '.repeat(depth);
      const clone = li.cloneNode(true);
      $$('ul,ol', clone).forEach(x => x.remove());
      const text = inlineToMd(clone).trim();
      const mark = type === 'ol' ? (n++) + '. ' : type === 'check' ? (li.getAttribute('data-checked') === 'true' ? '- [x] ' : '- [ ] ') : '- ';
      out.push(ind + mark + text);
      for (const sub of li.children) if (sub.tagName === 'UL' || sub.tagName === 'OL') list(sub, depth + 1);
    }
  }
  for (const el of t.content.children) {
    const tag = el.tagName;
    if (tag === 'DIV' && el.classList.contains('att-card')) {
      closeCode();
      out.push('[' + (el.getAttribute('data-name') || '附件') + '](' + (el.getAttribute('data-file') || el.getAttribute('data-url') || '') + ')');
      continue;
    }
    if (tag === 'DIV' && el.classList.contains('link-card')) {
      closeCode();
      const u = el.getAttribute('data-url') || '';
      out.push('[' + (el.getAttribute('data-title') || u) + '](' + u + ')');
      continue;
    }
    if (tag === 'DIV' && el.classList.contains('mono')) {
      if (!inCode) { out.push('```'); inCode = true; }
      out.push(el.textContent.replace(/\u00a0/g, ' '));
      continue;
    }
    closeCode();
    if (tag === 'H1') out.push('# ' + inlineToMd(el).trim());
    else if (tag === 'H2') out.push('## ' + inlineToMd(el).trim());
    else if (tag === 'H3') out.push('### ' + inlineToMd(el).trim());
    else if (tag === 'UL' || tag === 'OL') list(el, 0);
    else if (tag === 'BLOCKQUOTE') {
      const txt = htmlToText(el.innerHTML).trim() ? inlineToMd(el).split('\n') : [''];
      txt.forEach(l => out.push('> ' + l.trim()));
    }
    else if (tag === 'HR') out.push('---');
    else if (tag === 'TABLE') {
      const rows = $$('tr', el).map(tr => $$('td,th', tr).map(td => inlineToMd(td).replace(/\|/g, '\\|').replace(/\n/g, ' ').trim()));
      if (rows.length) {
        const cols = Math.max(...rows.map(r => r.length));
        rows.forEach((r, i) => {
          while (r.length < cols) r.push('');
          out.push('| ' + r.join(' | ') + ' |');
          if (i === 0) out.push('|' + ' --- |'.repeat(cols));
        });
      }
    }
    else {
      const line = inlineToMd(el, tag === 'IMG' || tag === 'A');
      out.push(line.trim() ? line.replace(/\s+$/, '') : '');
    }
  }
  closeCode();
  return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

function mdInline(s) {
  s = esc(s);
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, src) => /^https?:\/\//i.test(src) ? '<img src="' + src + '">' : m);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, txt, href) => /^(https?:|mailto:)/i.test(href) ? '<a href="' + href + '">' + txt + '</a>' : txt);
  s = s.replace(/\*\*(.+?)\*\*|__(.+?)__/g, (m, a, b) => '<b>' + (a || b) + '</b>');
  s = s.replace(/(^|[^*])\*([^*\s][^*]*?)\*/g, '$1<i>$2</i>');
  s = s.replace(/(^|\W)_([^_\s][^_]*?)_(?=\W|$)/g, '$1<i>$2</i>');
  s = s.replace(/~~(.+?)~~/g, '<strike>$1</strike>');
  s = s.replace(/==(.+?)==/g, '<mark class="hl-orange">$1</mark>');
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  return s;
}

function markdownToHtml(md) {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  const stack = []; // {type, indent, el-string parts}
  let i = 0;
  const closeLists = (toIndent) => {
    while (stack.length && stack[stack.length - 1].indent >= toIndent) {
      const s = stack.pop();
      out.push(s.type === 'ol' ? '</ol>' : '</ul>');
    }
  };
  while (i < lines.length) {
    let line = lines[i];
    if (/^\s*```/.test(line)) {
      closeLists(0);
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) { out.push('<div class="mono">' + (esc(lines[i]) || '<br>') + '</div>'); i++; }
      i++; continue;
    }
    const lm = line.match(/^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/);
    if (lm) {
      const indent = lm[1].replace(/\t/g, '    ').length;
      const type = lm[3] ? 'check' : /\d/.test(lm[2]) ? 'ol' : 'ul';
      while (stack.length && (stack[stack.length - 1].indent > indent || (stack[stack.length - 1].indent === indent && stack[stack.length - 1].type !== type))) {
        const s = stack.pop(); out.push(s.type === 'ol' ? '</ol>' : '</ul>');
      }
      if (!stack.length || stack[stack.length - 1].indent < indent) {
        stack.push({ type, indent });
        out.push(type === 'ol' ? '<ol>' : type === 'check' ? '<ul class="checklist">' : '<ul class="' + (lm[2] === '-' ? 'dash' : 'bullet') + '">');
      }
      const checked = lm[3] && /x/i.test(lm[3]);
      out.push('<li' + (type === 'check' ? ' data-checked="' + (checked ? 'true' : 'false') + '"' : '') + '>' + (mdInline(lm[4]) || '<br>') + '</li>');
      i++; continue;
    }
    closeLists(0);
    if (/^\s*$/.test(line)) { i++; continue; }
    let m;
    if ((m = line.match(/^#\s+(.*)$/))) out.push('<h1>' + mdInline(m[1]) + '</h1>');
    else if ((m = line.match(/^##\s+(.*)$/))) out.push('<h2>' + mdInline(m[1]) + '</h2>');
    else if ((m = line.match(/^#{3,6}\s+(.*)$/))) out.push('<h3>' + mdInline(m[1]) + '</h3>');
    else if (/^\s*([-*_])\s*\1\s*\1[\s\1]*$/.test(line)) out.push('<hr>');
    else if (/^\s*>/.test(line)) {
      const q = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(mdInline(lines[i].replace(/^\s*>\s?/, ''))); i++; }
      out.push('<blockquote>' + q.join('<br>') + '</blockquote>');
      continue;
    }
    else if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split(/(?<!\\)\|/).map(c => mdInline(c.trim().replace(/\\\|/g, '|'))));
        i++;
      }
      out.push('<table><tbody>' + rows.map(r => '<tr>' + r.map(c => '<td>' + (c || '<br>') + '</td>').join('') + '</tr>').join('') + '</tbody></table>');
      continue;
    }
    else out.push('<div>' + mdInline(line.replace(/\s{2,}$/, '')) + '</div>');
    i++;
  }
  closeLists(0);
  return out.join('');
}

function textToHtml(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[0].trim()) lines.shift();
  return lines.map((l, i) => (i === 0 ? '<h1>' : '<div>') + (esc(l) || '<br>') + (i === 0 ? '</h1>' : '</div>')).join('') || '<h1><br></h1>';
}

/* ---------------- 数学计算（数学备忘录） ---------------- */
const MathEval = (function () {
  const FUNCS = {
    sqrt: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil,
    sin: x => Math.sin(x), cos: x => Math.cos(x), tan: x => Math.tan(x),
    asin: Math.asin, acos: Math.acos, atan: Math.atan,
    log: Math.log10, lg: Math.log10, ln: Math.log, exp: Math.exp,
    min: Math.min, max: Math.max,
  };
  const CONSTS = { pi: Math.PI, 'π': Math.PI, e: Math.E };
  function tokenize(s) {
    const toks = []; let i = 0;
    s = s
      .replace(/×/g, '*')
      .replace(/([\d)])\s*[xX]\s*(?=[\d(])/g, '$1*')
      .replace(/÷/g, '/').replace(/（/g, '(').replace(/）/g, ')').replace(/，/g, ',')
      .replace(/−/g, '-').replace(/＋/g, '+').replace(/－/g, '-').replace(/＊/g, '*').replace(/／/g, '/').replace(/％/g, '%').replace(/＝/g, '=');
    const fnCallStack = [];
    let parenDepth = 0;
    while (i < s.length) {
      const c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      const inFnCall = fnCallStack.length > 0 && fnCallStack[fnCallStack.length - 1] === parenDepth;
      let m = inFnCall
        ? s.slice(i).match(/^(\d+(\.\d+)?|\.\d+)([eE][-+]?\d+)?/)
        : s.slice(i).match(/^(\d[\d,]*(\.\d+)?|\.\d+)([eE][-+]?\d+)?/);
      if (m) {
        const raw = m[0];
        if (!inFnCall && /,\d{1,2}(?!\d)|,\d{4,}/.test(raw)) throw new Error('num');
        toks.push({ t: 'n', v: parseFloat(raw.replace(/,/g, '')) }); i += raw.length; continue;
      }
      m = s.slice(i).match(/^[\p{L}_][\p{L}\p{N}_]*/u);
      if (m) { toks.push({ t: 'id', v: m[0] }); i += m[0].length; continue; }
      if ('+-*/^%(),!√'.includes(c)) {
        if (c === '(') {
          parenDepth++;
          const prev = toks[toks.length - 1];
          if (prev && prev.t === 'id' && FUNCS[prev.v.toLowerCase()]) fnCallStack.push(parenDepth);
        } else if (c === ')') {
          if (fnCallStack.length && fnCallStack[fnCallStack.length - 1] === parenDepth) fnCallStack.pop();
          parenDepth = Math.max(0, parenDepth - 1);
        }
        toks.push({ t: 'op', v: c }); i++; continue;
      }
      throw new Error('char');
    }
    return toks;
  }
  function evaluate(src, vars) {
    const toks = tokenize(src); let p = 0;
    const peek = () => toks[p], next = () => toks[p++];
    const isOp = (v) => toks[p] && toks[p].t === 'op' && toks[p].v === v;
    function expr() {
      let v = term();
      while (isOp('+') || isOp('-')) { const o = next().v; const r = term(); v = o === '+' ? v + r : v - r; }
      return v;
    }
    function term() {
      let v = unary();
      for (;;) {
        if (isOp('*') || isOp('/')) { const o = next().v; const r = unary(); v = o === '*' ? v * r : v / r; }
        else if (peek() && (peek().t === 'n' || peek().t === 'id' || isOp('(') || isOp('√'))) { v *= unary(); }
        else break;
      }
      return v;
    }
    function unary() {
      if (isOp('-')) { next(); return -unary(); }
      if (isOp('+')) { next(); return unary(); }
      if (isOp('√')) { next(); return Math.sqrt(unary()); }
      return power();
    }
    function power() {
      const b = postfix();
      if (isOp('^')) { next(); return Math.pow(b, unary()); }
      return b;
    }
    function postfix() {
      let v = primary();
      for (;;) {
        if (isOp('%')) { next(); v = v / 100; }
        else if (isOp('!')) { next(); if (v < 0 || v > 170 || v !== Math.floor(v)) throw new Error('fact'); let f = 1; for (let k = 2; k <= v; k++) f *= k; v = f; }
        else break;
      }
      return v;
    }
    function primary() {
      const tk = next();
      if (!tk) throw new Error('eof');
      if (tk.t === 'n') return tk.v;
      if (tk.t === 'op' && tk.v === '(') { const v = expr(); if (!isOp(')')) throw new Error(')'); next(); return v; }
      if (tk.t === 'id') {
        const name = tk.v, lname = name.toLowerCase();
        if (FUNCS[lname] && isOp('(')) {
          next(); const args = [];
          if (!isOp(')')) { args.push(expr()); while (isOp(',')) { next(); args.push(expr()); } }
          if (!isOp(')')) throw new Error(')'); next();
          return FUNCS[lname].apply(null, args);
        }
        if (vars && Object.prototype.hasOwnProperty.call(vars, name)) return vars[name];
        if (CONSTS[lname] != null) return CONSTS[lname];
        throw new Error('var');
      }
      throw new Error('tok');
    }
    const v = expr();
    if (p < toks.length) throw new Error('trail');
    if (!isFinite(v)) throw new Error('nan');
    return { value: v, hasOp: toks.some(t => t.t === 'op' && t.v !== '(' && t.v !== ')') || toks.some(t => t.t === 'id') || toks.length > 1 };
  }
  function format(v) {
    if (Math.abs(v) >= 1e15 || (Math.abs(v) < 1e-9 && v !== 0)) return v.toPrecision(10).replace(/\.?0+e/, 'e');
    const r = parseFloat(v.toPrecision(12));
    return Number.isInteger(r) ? String(r) : String(r);
  }
  const ASSIGN_RE = /^\s*([\p{L}_][\p{L}\p{N}_]*)\s*=\s*([^=]+?)\s*$/u;
  // 从多行文本中收集变量（只用当前行之前的行）
  function collectVars(lines) {
    const vars = {};
    for (const line of lines) {
      const m = line.match(ASSIGN_RE);
      if (!m || CONSTS[m[1].toLowerCase()] != null || FUNCS[m[1].toLowerCase()]) continue;
      try { vars[m[1]] = evaluate(m[2], vars).value; } catch (e) { }
    }
    return vars;
  }
  // 如果这一行以“=”或“＝”结尾并且左边是可计算的式子，返回结果字符串
  function lineResult(line, prevLines) {
    const m = line.match(/^(.*?)[=＝]\s*$/);
    if (!m) return null;
    let exprStr = m[1];
    const cut = Math.max(exprStr.lastIndexOf(':'), exprStr.lastIndexOf('：'));
    if (cut >= 0) exprStr = exprStr.slice(cut + 1);
    const assignCut = Math.max(exprStr.lastIndexOf('='), exprStr.lastIndexOf('＝'));
    if (assignCut >= 0) exprStr = exprStr.slice(assignCut + 1);
    if (!exprStr.trim()) return null;
    try {
      const r = evaluate(exprStr, collectVars(prevLines));
      if (!r.hasOp) return null;
      return format(r.value);
    } catch (e) { return null; }
  }
  function isReserved(name) {
    const k = String(name || '').trim().toLowerCase();
    return !!(CONSTS[k] || FUNCS[k]);
  }
  return { evaluate, format, lineResult, collectVars, isReserved };
})();

/* ---------------- 提示、菜单、对话框 ---------------- */
const UI = (function () {
  let openMenus = [];
  let tipTimer = null;
  let currentTipEl = null;
  let lastTouchTs = 0;
  let lastClosedTrigger = null;
  let lastClosedTriggerTs = 0;
  let subCloseTimer = null;

  function closeMenus(depth) {
    depth = depth || 0;
    clearTimeout(subCloseTimer);
    while (openMenus.length > depth) {
      const m = openMenus.pop();
      if (m.parentRow) m.parentRow.classList.remove('sub-open');
      m.el.remove();
      if (m.onClose) m.onClose();
    }
  }

  function placeAt(el, x, y, opts) {
    opts = opts || {};
    const vw = window.innerWidth, vh = window.innerHeight;
    el.style.maxHeight = '';
    const r = el.getBoundingClientRect();
    let left = x;
    if (opts.alignRight) left = x - r.width;
    if (left + r.width > vw - 6) left = opts.flipX != null ? opts.flipX - r.width : vw - r.width - 6;
    left = Math.max(6, Math.min(left, vw - r.width - 6));

    const spaceBelow = vh - y - 6;
    const spaceAbove = opts.flipY != null ? (opts.flipY - 6) : (vh - 12);
    let top = y;
    if (r.height > spaceBelow) {
      if (opts.flipY != null && spaceAbove > spaceBelow) {
        const avail = Math.max(120, spaceAbove);
        if (r.height > avail) el.style.maxHeight = avail + 'px';
        const usedH = Math.min(r.height, avail);
        top = Math.max(6, opts.flipY - usedH);
      } else {
        const avail = Math.max(120, spaceBelow);
        if (r.height > avail) el.style.maxHeight = avail + 'px';
        top = Math.max(6, Math.min(y, vh - Math.min(r.height, avail) - 6));
      }
    }
    el.style.left = Math.max(6, left) + 'px';
    el.style.top = Math.max(6, top) + 'px';
  }

  // items: [{label, icon, shortcut, checked, disabled, danger, action, submenu, sep, header}]
  function menu(items, x, y, opts) {
    opts = opts || {};
    const depth = opts.depth || 0;
    closeMenus(depth);
    const el = h('div', { class: 'menu' + (opts.cls ? ' ' + opts.cls : ''), role: 'menu' });
    let anyIcon = items.some(it => it && (it.icon || it.checked != null));
    items.filter(Boolean).forEach(it => {
      if (it.sep) { el.appendChild(h('div', { class: 'menu-sep' })); return; }
      if (it.header) { el.appendChild(h('div', { class: 'menu-header', text: it.header })); return; }
      if (it.custom) { el.appendChild(it.custom); return; }
      const row = h('div', {
        class: 'menu-item' + (it.disabled ? ' disabled' : '') + (it.danger ? ' danger' : '') + (it.submenu ? ' has-sub' : ''),
        role: it.checked != null ? 'menuitemcheckbox' : 'menuitem', tabindex: '-1',
        'aria-checked': it.checked != null ? String(it.checked) : null, 'aria-disabled': it.disabled ? 'true' : null,
        'aria-haspopup': it.submenu ? 'menu' : null,
      });
      if (anyIcon) row.appendChild(h('span', { class: 'mi-icon', html: it.checked ? icon('check') : (it.icon ? icon(it.icon) : '') }));
      row.appendChild(h('span', { class: 'mi-label' + (it.labelCls ? ' ' + it.labelCls : ''), text: it.label }));
      if (it.shortcut) row.appendChild(h('span', { class: 'mi-short', text: it.shortcut }));
      if (it.submenu) row.appendChild(h('span', { class: 'mi-sub', html: icon('chevR') }));
      if (!it.disabled) {
        if (it.submenu) {
          const openSub = (focusFirst) => {
            clearTimeout(subCloseTimer);
            const rr = row.getBoundingClientRect();
            const sub = typeof it.submenu === 'function' ? it.submenu() : it.submenu;
            const subMenu = menu(sub, rr.right - 4, rr.top - 6, {
              depth: depth + 1, flipX: rr.left + 4, trigger: opts.trigger, parentRow: row,
            });
            row.classList.add('sub-open');
            if (focusFirst) {
              const first = subMenu.querySelector('.menu-item:not(.disabled)');
              if (first) first.focus();
            }
          };
          row._openSub = openSub;
          row.addEventListener('mouseenter', () => openSub(false));
          row.addEventListener('click', (e) => { e.stopPropagation(); openSub(false); });
        } else {
          row.addEventListener('mouseenter', () => {
            if (openMenus.length > depth + 1) {
              clearTimeout(subCloseTimer);
              subCloseTimer = setTimeout(() => closeMenus(depth + 1), 120);
            }
          });
          row.addEventListener('click', (e) => { e.stopPropagation(); closeMenus(0); if (it.action) it.action(); });
        }
      }
      el.appendChild(row);
    });
    el.addEventListener('mouseenter', () => clearTimeout(subCloseTimer));
    el.addEventListener('mousedown', e => e.preventDefault());
    el.addEventListener('keydown', (e) => {
      const current = e.target.closest('.menu-item');
      if (!current || current.parentElement !== el) return;
      const rows = Array.from(el.children).filter(row => row.matches('.menu-item:not(.disabled)'));
      if (!rows.length) return;
      const index = rows.indexOf(current);
      let next = null;
      if (e.key === 'ArrowDown') next = rows[(index + 1) % rows.length];
      else if (e.key === 'ArrowUp') next = rows[(index - 1 + rows.length) % rows.length];
      else if (e.key === 'Home') next = rows[0];
      else if (e.key === 'End') next = rows[rows.length - 1];
      else if (e.key === 'ArrowRight' && current._openSub) current._openSub(true);
      else if (e.key === 'ArrowLeft' && opts.parentRow) {
        closeMenus(depth);
        opts.parentRow.focus();
      } else if ((e.key === 'Enter' || e.key === ' ') && current._openSub) current._openSub(true);
      else if (e.key === 'Enter' || e.key === ' ') {
        if (opts.trigger instanceof HTMLElement && opts.trigger.isConnected) opts.trigger.focus();
        current.click();
      } else if (e.key === 'Escape' || e.key === 'Tab') {
        closeMenus(0);
        if (opts.trigger instanceof HTMLElement && opts.trigger.isConnected) opts.trigger.focus();
        if (e.key === 'Tab') return;
      } else return;
      e.preventDefault();
      e.stopPropagation();
      if (next) next.focus();
    });
    $('#popover-layer').appendChild(el);
    placeAt(el, x, y, opts);
    openMenus.push({
      el,
      onClose: opts.onClose,
      trigger: opts.trigger || null,
      parentRow: opts.parentRow || null,
      isPopover: false,
      keepFocus: !!opts.keepFocus,
    });
    return el;
  }

  function menuFor(btn, items, opts) {
    if (btn && lastClosedTrigger === btn && (Date.now() - lastClosedTriggerTs) < 250) {
      lastClosedTrigger = null;
      return null;
    }
    if (openMenus.length && openMenus[0].trigger === btn) {
      closeMenus(0);
      return null;
    }
    const r = btn.getBoundingClientRect();
    const keyboardOpen = btn instanceof HTMLElement && btn === document.activeElement && btn.matches(':focus-visible');
    opts = Object.assign({ flipY: r.top - 4, trigger: btn }, opts || {});
    const el = opts.alignRight ? menu(items, r.right, r.bottom + 4, opts) : menu(items, r.left, r.bottom + 4, opts);
    if (keyboardOpen) {
      const first = el.querySelector('.menu-item:not(.disabled)');
      if (first) first.focus();
    }
    return el;
  }

  // 自由内容的弹出面板
  function popover(content, anchor, opts) {
    opts = opts || {};
    const trigger = opts.trigger || (anchor instanceof Element ? anchor : null);
    if (trigger && lastClosedTrigger === trigger && (Date.now() - lastClosedTriggerTs) < 250) {
      lastClosedTrigger = null;
      return null;
    }
    if (trigger && openMenus.length && openMenus[0].trigger === trigger) {
      closeMenus(0);
      return null;
    }
    closeMenus(0);
    const el = h('div', { class: 'menu popover' + (opts.cls ? ' ' + opts.cls : ''), role: opts.role || 'dialog' });
    el.appendChild(content);
    if (!opts.allowFocus) el.addEventListener('mousedown', e => { if (!e.target.closest('input,textarea,select')) e.preventDefault(); });
    $('#popover-layer').appendChild(el);
    if (anchor instanceof Element) {
      const r = anchor.getBoundingClientRect();
      placeAt(el, opts.alignRight ? r.right : r.left, r.bottom + 6, { alignRight: opts.alignRight, flipY: r.top - 6 });
    } else placeAt(el, anchor.x, anchor.y, { flipY: anchor.flipY });
    openMenus.push({ el, onClose: opts.onClose, trigger, isPopover: true, keepFocus: !!opts.keepFocus });
    return el;
  }

  function isMenuOpen() { return openMenus.length > 0; }

  document.addEventListener('mousedown', (e) => {
    if (!openMenus.length) return;
    if (e.target.closest('.menu')) return;
    const trig = openMenus[0].trigger;
    if (trig && (e.target === trig || (trig.contains && trig.contains(e.target)))) {
      lastClosedTrigger = trig;
      lastClosedTriggerTs = Date.now();
    }
    closeMenus(0);
  }, true);

  document.addEventListener('keydown', (e) => {
    if (!openMenus.length) return;
    const top = openMenus[openMenus.length - 1];
    if (top.keepFocus) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      const trig = openMenus[0] && openMenus[0].trigger;
      closeMenus(0);
      if (trig instanceof HTMLElement && trig.isConnected) trig.focus();
      return;
    }
    if (!top.isPopover && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      if (!top.el.contains(document.activeElement)) {
        const rows = Array.from(top.el.children).filter(row => row.matches('.menu-item:not(.disabled)'));
        if (rows.length) {
          e.preventDefault();
          e.stopPropagation();
          (e.key === 'ArrowDown' ? rows[0] : rows[rows.length - 1]).focus();
        }
      }
    }
  }, true);

  window.addEventListener('blur', () => closeMenus(0));
  window.addEventListener('resize', () => closeMenus(0));

  /* ---- 对话框 ---- */
  function modal(opts) {
    return new Promise((resolve) => {
      closeMenus(0);
      hideTooltip();
      const layer = $('#modal-layer');
      const previousFocus = document.activeElement;
      const openBacks = $$('.modal-back:not(.closing)', layer);
      const previousDialog = openBacks[openBacks.length - 1] || null;
      if (previousDialog) previousDialog.inert = true;
      const back = h('div', { class: 'modal-back' });
      const box = h('div', { class: 'modal' + (opts.wide ? ' wide' : '') + (opts.cls ? ' ' + opts.cls : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.ariaLabel || opts.title, tabindex: -1 });
      if (opts.icon) box.appendChild(h('div', { class: 'modal-icon', html: icon(opts.icon) }));
      if (opts.title) box.appendChild(h('div', { class: 'modal-title', text: opts.title }));
      if (opts.message) box.appendChild(h('div', { class: 'modal-msg', text: opts.message }));
      if (opts.body) box.appendChild(opts.body);
      const btns = h('div', { class: 'modal-btns' + ((opts.buttons || []).length > 2 ? ' vertical' : '') });
      let done = false;
      let busy = false;
      const clearErr = () => { const m = box.querySelector('.modal-err'); if (m) m.remove(); };
      box.addEventListener('input', clearErr);
      box.addEventListener('change', clearErr);
      const finish = async (val) => {
        if (done || busy || (opts.canClose && !opts.canClose())) return;
        const cancelVal = opts.cancelValue !== undefined ? opts.cancelValue : null;
        if (opts.beforeClose && (val === cancelVal || val === null || val === false)) {
          busy = true;
          try {
            const ok = await opts.beforeClose(val);
            if (ok === false) { busy = false; return; }
          } catch (e) { busy = false; return; }
          busy = false;
        }
        if (opts.validate && val !== null && val !== false) {
          busy = true;
          let err = null;
          try { err = await opts.validate(val); }
          catch (e) { err = (e && e.message) || '校验失败'; }
          busy = false;
          if (err) {
            const m = box.querySelector('.modal-err') || box.insertBefore(h('div', { class: 'modal-err', role: 'alert' }), btns);
            m.textContent = err;
            return;
          }
        }
        done = true;
        back.classList.add('closing');
        back.inert = true;
        if (previousDialog) previousDialog.inert = false;
        if (previousFocus && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
        setTimeout(() => back.remove(), 120);
        document.removeEventListener('keydown', onKey, true);
        resolve(val);
      };
      (opts.buttons || [{ label: '好', value: true, primary: true }]).forEach(b => {
        btns.appendChild(h('button', {
          type: 'button',
          class: 'modal-btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : ''),
          text: b.label,
          onclick: () => finish(typeof b.value === 'function' ? b.value() : b.value),
        }));
      });
      box.appendChild(btns);
      back.appendChild(box);
      layer.appendChild(back);
      const onKey = (e) => {
        if (back.inert || done) return;
        if (typeof MediaViewer !== 'undefined' && MediaViewer.isOpen()) return;
        if (e.key === 'Tab') {
          const fields = $$('button, input, select, textarea, a[href], [tabindex]', box)
            .filter(el => el.tabIndex >= 0 && !el.disabled && !el.closest('[inert]') && el.getClientRects().length);
          const first = fields[0], last = fields[fields.length - 1];
          if (!fields.length || !box.contains(document.activeElement) ||
              (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
            e.preventDefault();
            ((e.shiftKey ? last : first) || box).focus();
          }
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault(); e.stopPropagation(); finish(opts.cancelValue !== undefined ? opts.cancelValue : null);
        }
        else if (e.key === 'Enter' && !e.shiftKey && e.target.matches('input:not([type=radio]):not([type=checkbox])') && !e.isComposing && e.keyCode !== 229) {
          const p = (opts.buttons || []).find(b => b.primary);
          if (p) { e.preventDefault(); e.stopPropagation(); finish(typeof p.value === 'function' ? p.value() : p.value); }
        }
      };
      document.addEventListener('keydown', onKey, true);
      back.addEventListener('mousedown', (e) => { if (e.target === back && opts.dismissable !== false) finish(opts.cancelValue !== undefined ? opts.cancelValue : null); });
      box._finish = finish;
      setTimeout(() => {
        if (done || back.inert) return;
        const f = opts.initialFocus
          || box.querySelector('[autofocus]:not([hidden]):not(:disabled)')
          || box.querySelector('input:not([hidden]):not(:disabled), textarea:not([hidden]):not(:disabled), select:not([hidden]):not(:disabled)')
          || (opts.focusCancel ? box.querySelector('.modal-btn:not(.primary)') : null)
          || box.querySelector('.modal-btn.primary')
          || box;
        f.focus();
        if (typeof f.select === 'function') f.select();
      }, 30);
      if (opts.onOpen) opts.onOpen(box, finish);
    });
  }

  function confirm(title, message, okLabel, danger) {
    return modal({
      title, message,
      buttons: [{ label: '取消', value: false }, { label: okLabel || '好', value: true, primary: true, danger }],
      cancelValue: false,
      focusCancel: !!danger,
    });
  }

  function prompt(title, message, value, okLabel, placeholder) {
    const input = h('input', { class: 'modal-input', type: 'text', value: value || '', placeholder: placeholder || '' });
    return modal({
      title, message, body: input,
      buttons: [{ label: '取消', value: null }, { label: okLabel || '好', primary: true, value: () => input.value.trim() }],
      validate: v => v === '' ? '名称不能为空' : null,
    });
  }

  function toast(msg, optsOrMs) {
    const host = $('#toast');
    if (!host) return;
    const opts = typeof optsOrMs === 'number' ? { ms: optsOrMs } : (optsOrMs || {});
    const isErr = opts.type === 'error';
    const defaultMs = isErr || opts.action ? 4000 : Math.max(1800, Math.min(3600, String(msg || '').length * 85 + 1200));
    const ms = opts.ms || defaultMs;
    host.hidden = false;
    if (host.classList && typeof host.classList.toggle === 'function') {
      host.classList.toggle('above-mv', typeof MediaViewer !== 'undefined' && MediaViewer.isOpen());
    }
    if (!host.children || typeof host.appendChild !== 'function') {
      host.textContent = msg;
      return;
    }
    while (host.children.length >= 3 && host.firstElementChild) host.firstElementChild.remove();
    const item = h('div', { class: 'toast-item' + (isErr ? ' is-error' : ''), role: isErr ? 'alert' : 'status', 'aria-atomic': 'true' });
    item.appendChild(h('span', { class: 'toast-text', text: msg }));
    const dismiss = () => {
      clearTimeout(item._tm);
      item.classList.remove('show');
      setTimeout(() => {
        item.remove();
        if (!host.children.length) host.hidden = true;
      }, 180);
    };
    if (opts.action && opts.action.label) {
      item.appendChild(h('button', {
        type: 'button',
        class: 'toast-act',
        text: opts.action.label,
        onclick: () => { dismiss(); if (opts.action.onClick) opts.action.onClick(); },
      }));
    }
    host.appendChild(item);
    void item.offsetWidth;
    item.classList.add('show');
    item._tm = setTimeout(dismiss, ms);
    return dismiss;
  }

  // 悬停与键盘聚焦提示
  function hideTooltip() {
    clearTimeout(tipTimer);
    currentTipEl = null;
    const tip = $('#tooltip');
    if (tip) tip.hidden = true;
  }
  function scheduleTooltip(el, delay) {
    const tip = $('#tooltip');
    if (!tip) return;
    if (!el) { hideTooltip(); return; }
    if (currentTipEl === el && !tip.hidden) return;
    clearTimeout(tipTimer);
    currentTipEl = el;
    tipTimer = setTimeout(() => {
      if (!document.body.contains(el) || currentTipEl !== el) return;
      const txt = el.getAttribute('data-tip');
      if (!txt) return;
      tip.setAttribute('role', 'tooltip');
      tip.textContent = txt;
      tip.hidden = false;
      const r = el.getBoundingClientRect(), tr = tip.getBoundingClientRect();
      let left = r.left + r.width / 2 - tr.width / 2;
      left = Math.max(6, Math.min(left, window.innerWidth - tr.width - 6));
      let top = r.bottom + 6;
      if (top + tr.height > window.innerHeight - 4) top = Math.max(4, r.top - tr.height - 6);
      tip.style.left = left + 'px'; tip.style.top = top + 'px';
    }, delay);
  }
  document.addEventListener('mouseover', (e) => {
    if (Date.now() - lastTouchTs < 700) return;
    const el = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    if (!el) { hideTooltip(); return; }
    if (el === currentTipEl) return;
    scheduleTooltip(el, 550);
  });
  document.addEventListener('focusin', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    if (el && el.matches && el.matches(':focus-visible')) scheduleTooltip(el, 250);
  });
  document.addEventListener('focusout', hideTooltip);
  document.addEventListener('mouseleave', hideTooltip);
  document.addEventListener('scroll', hideTooltip, true);
  document.addEventListener('wheel', hideTooltip, { passive: true });
  document.addEventListener('keydown', hideTooltip, true);
  document.addEventListener('touchstart', () => { lastTouchTs = Date.now(); hideTooltip(); }, { passive: true });
  window.addEventListener('blur', hideTooltip);
  document.addEventListener('mousedown', hideTooltip, true);

  return { menu, menuFor, popover, closeMenus, isMenuOpen, modal, confirm, prompt, toast, hideTooltip };
})();
