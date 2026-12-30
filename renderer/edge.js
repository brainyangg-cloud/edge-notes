'use strict';
/* Edge window: strip → fanned deck → open note. */
const $ = (s, r = document) => r.querySelector(s);
const { esc, fmtTime, stats, textOf, firstImage, fixImages, quickPicks, toLocalInput, COLORS } = EN;

let notes = [];
let settings = {};
let imgBase = '';
let state = 'rest';          // rest | fan | open
let openId = null;
let overHit = false;
let sticky = false;          // opened by keyboard/tray: don't collapse on mouse-out until blur
let hoverTimer = 0, leaveTimer = 0, previewTimer = 0, saveTimer = 0, titleTimer = 0, cardTimer = 0, toastTimer = 0;
let pendingSave = false;
let drag = null;
let imgDragging = false;     // image move/resize in progress (see imgedit.js)
let tabTops = {};            // id -> top px (for panel placement)
let lastDeleted = null;
let lastStripHtml = '';
let pageStart = 0;           // 滚轮翻页：第几张开始显示
let searchQ = '';            // 展开时搜索
const MAX_TABS = 5;
const TAB_CHARS = 4;

const body = document.body;
const strip = $('#strip'), deck = $('#deck'), addBtn = $('#addBtn'), preview = $('#preview');
const panel = $('#panel'), titleEl = $('#title'), editor = $('#editor');
const menu = $('#menu'), alarmPop = $('#alarmPop');
const pager = $('#pager'), searchBox = $('#search'), qIn = $('#q');

const active = () => notes.filter(n => !n.archived).sort((a, b) => a.order - b.order);
const byId = (id) => notes.find(n => n.id === id);
const H = () => window.innerHeight;
const anchorY = () => Math.round(H() * Math.min(0.85, Math.max(0.1, Number(settings.stripPos) || 0.38)));
const S = () => Number(settings.deckScale) || 1;

// ---------------- hit testing / mouse pass-through ----------------
function setOver(v) {
  if (v === overHit) return;
  overHit = v;
  window.api.setIgnore(!v);
  if (v) {
    clearTimeout(leaveTimer);
  } else {
    clearTimeout(hoverTimer);
    hoverTimer = 0;
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(onLeave, Number(settings.leaveDelay) || 600);
  }
}
let lastX = -1, lastY = -1;
document.addEventListener('mousemove', (e) => {
  lastX = e.clientX; lastY = e.clientY;
  if (drag || imgDragging) return;
  const hit = !!e.target.closest('.hit');
  setOver(hit);
  if (hit && state === 'rest' && (e.target.closest('#strip') || e.target.closest('#edgeHot'))) {
    if (!hoverTimer) hoverTimer = setTimeout(() => { hoverTimer = 0; if (overHit) setState('fan'); }, Number(settings.hoverDelay) || 150);
  }
});
document.addEventListener('mouseleave', () => { if (!drag && !imgDragging) setOver(false); });

function onLeave() {
  if (overHit || sticky || drag) return;
  // 标签 / 面板在动画里滑到了鼠标下面，但鼠标没动、没有新的移动事件：再确认一次
  const under = lastX >= 0 ? document.elementFromPoint(lastX, lastY) : null;
  if (under && under.closest && under.closest('.hit')) { setOver(true); return; }
  hidePreview();
  if (menu.style.display !== 'none') return;
  if (state === 'fan') setState('rest');
  else if (state === 'open' && !document.hasFocus() && !(byId(openId) || {}).pinned) setState('rest');
}

window.api.on('edge:blur', () => {
  sticky = false;
  hideMenu();
  if (state === 'open' && (byId(openId) || {}).pinned) return;
  if (state !== 'rest') { flushSave(); setState('rest'); }
});

// ---------------- state ----------------
let enterTimer = 0;
function setState(s) {
  if (s === 'rest' && settings.keepOpen) s = 'fan';
  if (s !== 'open' && state === 'open') { flushSave(); closePops(); openId = null; if (window.EX) EX.hideAll(); }
  const prev = state;
  state = s;
  // 从收起到展开：标签一张接一张弹出（每张晚 30ms）
  if (prev === 'rest' && s !== 'rest') {
    body.classList.add('entering');
    clearTimeout(enterTimer);
    enterTimer = setTimeout(() => body.classList.remove('entering'), 30 * MAX_TABS + 320);
  } else if (s === 'rest') body.classList.remove('entering');
  body.classList.remove('st-rest', 'st-fan', 'st-open');
  body.classList.add('st-' + s);
  if (s !== 'fan') hidePreview();
  strip.classList.remove('wake');
  if (s === 'rest' && (searchQ || qIn.value)) clearSearch();
  if (s === 'open') requestAnimationFrame(() => requestAnimationFrame(() => panel.classList.add('in')));
  else panel.classList.remove('in');
  if (s !== 'rest') hideHint();
  renderDeck();
}

// ---------------- render ----------------
function render() {
  body.classList.toggle('left', settings.dock === 'left');
  body.classList.toggle('chips', settings.deckStyle === 'chips');
  body.style.setProperty('--alpha', String(settings.opacity ?? 0.82));
  body.style.setProperty('--s', String(S()));
  body.classList.toggle('edgehot', !!settings.edgeHot);
  renderStrip();
  renderDeck();
  if (state === 'open') {
    const n = byId(openId);
    if (!n || n.archived) setState(overHit ? 'fan' : 'rest');
    else renderPanelChrome(n);
  }
}

function renderStrip() {
  const list = active();
  const shown = list.slice(0, 8);
  const h = Math.max(60, Math.min(200, shown.length * 22 + 18));
  strip.style.height = h + 'px';
  strip.style.top = (anchorY() - h / 2) + 'px';
  const html = shown.map(n => `<i style="background:rgb(var(--c-${n.color}))"></i>`).join('') || '<i style="background:rgba(255,255,255,.6)"></i>';
  if (html !== lastStripHtml) { strip.innerHTML = html + '<span class="cnt"></span>'; lastStripHtml = html; }
  strip.querySelector('.cnt').textContent = `${list.length} 张`;
  strip.classList.toggle('glow', list.some(n => n.due));
  strip.setAttribute('aria-label', `${list.length} 张便签，鼠标移入展开`);
}
// 细条“醒来”：鼠标离边缘 34px 以内（还没停到细条上）先变宽、显示便签数
document.addEventListener('mousemove', (e) => {
  if (state !== 'rest') { strip.classList.remove('wake'); return; }
  const d = settings.dock === 'left' ? e.clientX : window.innerWidth - e.clientX;
  const r = strip.getBoundingClientRect();
  strip.classList.toggle('wake', d < 34 && e.clientY > r.top - 80 && e.clientY < r.bottom + 80);
});
document.addEventListener('mouseleave', () => strip.classList.remove('wake'));

// stacked vertical label (works with any font, CJK stays upright); search hits highlighted
function vlabel(text, tabH, q) {
  const chars = [...(text || '无标题')];
  // 最多 4 个字（完整标题在悬停预览和提示里）
  const max = Math.min(TAB_CHARS, Math.max(2, Math.floor((tabH - 34 * S()) / (13 * S() * 1.18))));
  const shown = chars.slice(0, max);
  let hit = -1;
  if (q) hit = (text || '').toLowerCase().indexOf(q.toLowerCase());
  return shown.map((c, i) => `<i${hit >= 0 && i >= hit && i < hit + q.length ? ' class="m"' : ''}>${c === ' ' ? '&nbsp;' : esc(c)}</i>`).join('');
}
function deckMetrics(vis) {
  const s = S();
  if (settings.deckStyle === 'chips') return { lap: 32 * s, tabH: 26 * s, tabW: 30 * s };
  const longest = Math.max(2, ...vis.map(x => [...(x.title || '无标题')].length));
  let lap = Math.max(64, Math.min(longest, TAB_CHARS) * 15.5 + 26) * s;
  const tabH = 150 * s;
  const slots = vis.length - 1;
  const room = H() - 200 - tabH;
  if (slots > 0 && lap * slots > room) lap = Math.max(36 * s, room / slots);
  return { lap, tabH, tabW: 48 * s };
}
function noteMatches(n, q) {
  q = q.toLowerCase();
  return (n.title || '').toLowerCase().includes(q) || textOf(n.html).toLowerCase().includes(q);
}
function deckList() {
  const list = active();
  return searchQ ? list.filter(n => noteMatches(n, searchQ)) : list;
}
const colorVars = (c) => `--tc:var(--c-${c});--tt:var(--t-${c});--tr:var(--r-${c});--tk:var(--k-${c})`;

// 标签：复用同一批元素，位置变了就过渡过去（删除 / 排序 / 翻页时其他标签会滑动补位）
const tabEls = new Map();
function renderDeck() {
  if (drag) return;
  const list = deckList();
  const total = list.length;
  pageStart = Math.max(0, Math.min(pageStart, Math.max(0, total - MAX_TABS)));
  const vis = list.slice(pageStart, pageStart + MAX_TABS);
  const m = deckMetrics(vis);
  const span = vis.length ? (vis.length - 1) * m.lap + m.tabH : 0;
  const top0 = Math.max(60, Math.min(H() - span - 120, anchorY() - Math.min(span, 260) / 2));
  tabTops = {};
  const seen = new Set();
  vis.forEach((n, i) => {
    let el = tabEls.get(n.id);
    if (!el || el.classList.contains('gone')) {
      if (el) el.remove();
      el = document.createElement('button');
      el.className = 'tab hit';
      el.dataset.id = n.id;
      if (state !== 'rest') { el.classList.add('new'); el.addEventListener('animationend', () => el.classList.remove('new'), { once: true }); }
      deck.appendChild(el);
      tabEls.set(n.id, el);
    }
    seen.add(n.id);
    const st = stats(n);
    const key = [n.title, n.color, n.due, n.pinned, st.tasks, st.done, m.tabH, searchQ, settings.deckStyle].join('|');
    if (el._key !== key) {
      el._key = key;
      el.setAttribute('style', el.style.cssText.replace(/--t[ctrk]:[^;]+;?/g, '') + ';' + colorVars(n.color));
      el.title = n.title || '无标题';
      el.setAttribute('aria-label', (n.title || '无标题') + (n.due ? '，提醒到了' : ''));
      el.innerHTML = (n.due ? '<span class="dot"></span>' : '') + `<span class="lbl">${vlabel(n.title, m.tabH, searchQ)}</span>` +
        (n.pinned ? '<svg class="pin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4h6l-1 6 4 3H6l4-3z"/><path d="M12 13v7"/></svg>'
          : st.tasks ? `<span class="prog"><b style="width:${Math.round(st.done / st.tasks * 100)}%"></b></span>` : '');
    }
    const top = top0 + i * m.lap;
    tabTops[n.id] = top;
    el.style.top = top + 'px';
    el.style.zIndex = String(i + 1);
    el.style.setProperty('--i', String(i));
    el.classList.toggle('active', n.id === openId && state === 'open');
  });
  for (const [id, el] of tabEls) {
    if (seen.has(id)) continue;
    tabEls.delete(id);
    el.classList.add('gone');
    el.classList.remove('hit');
    setTimeout(() => el.remove(), 240);
  }
  const bottom = vis.length ? top0 + (vis.length - 1) * m.lap + m.tabH : top0;
  // 翻页滚动条
  pager.classList.toggle('on', total > MAX_TABS);
  if (total > MAX_TABS) {
    pager.style.top = (bottom + 12) + 'px';
    const th = Math.max(8, 40 * MAX_TABS / total);
    pager.querySelector('i').style.height = th + 'px';
    pager.querySelector('i').style.top = ((40 - th) * pageStart / (total - MAX_TABS)) + 'px';
    pager.querySelector('.lbl').textContent = `${pageStart + 1}–${pageStart + vis.length} / ${total}`;
  }
  searchBox.style.top = Math.max(10, top0 - 46) + 'px';
  $('#qCount').textContent = searchQ ? (total ? `${total} 张 · 回车打开` : '没找到') : '';
  addBtn.style.top = Math.min(H() - 56, bottom + (total > MAX_TABS ? 64 : 14)) + 'px';
}

// ---------------- 翻页：在标签上滚滚轮 ----------------
let wheelAt = 0, pagerLblTimer = 0;
function pageBy(d) {
  const total = deckList().length;
  if (total <= MAX_TABS) return;
  const next = Math.max(0, Math.min(total - MAX_TABS, pageStart + d));
  if (next === pageStart) return;
  pageStart = next;
  hidePreview();
  renderDeck();
  pager.classList.add('show-lbl');
  clearTimeout(pagerLblTimer);
  pagerLblTimer = setTimeout(() => pager.classList.remove('show-lbl'), 1200);
}
document.addEventListener('wheel', (e) => {
  if (state === 'rest' || !e.target.closest || !(e.target.closest('.tab') || e.target.closest('#pager'))) return;
  const now = Date.now();
  if (now - wheelAt < 110) return;
  wheelAt = now;
  pageBy(e.deltaY > 0 ? 1 : -1);
}, { passive: true });
pager.addEventListener('click', () => window.api.openManager('notes'));

// ---------------- 搜索：展开时打字 ----------------
function setSearch(v) {
  searchQ = (v || '').trim();
  pageStart = 0;
  searchBox.classList.toggle('on', !!searchQ || document.activeElement === qIn);
  renderDeck();
}
function openSearch() {
  window.api.focusEdge();
  sticky = true;
  searchBox.classList.add('on');
  setTimeout(() => qIn.focus(), 30);
}
function clearSearch() { qIn.value = ''; setSearch(''); searchBox.classList.remove('on'); }
$('#searchBtn').addEventListener('click', () => (searchBox.classList.contains('on') && !qIn.value ? (clearSearch(), qIn.blur()) : openSearch()));
qIn.addEventListener('input', () => setSearch(qIn.value));
qIn.addEventListener('focus', () => searchBox.classList.add('on'));
qIn.addEventListener('blur', () => { if (!qIn.value) searchBox.classList.remove('on'); });
qIn.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (qIn.value) clearSearch(); else { qIn.blur(); setState(overHit ? 'fan' : 'rest'); } }
  else if (e.key === 'Enter') { e.preventDefault(); const n = deckList()[0]; if (n) { const q = qIn.value; clearSearch(); openNote(n.id, { focus: true }); if (q) flash(`打开“${n.title || '便签'}”`); } }
  else if (e.key === 'ArrowDown') { e.preventDefault(); focusFirstTab(); }
});

// ---------------- 悬停预览（能直接勾清单） ----------------
let previewId = null, previewHide = 0;
deck.addEventListener('mouseover', (e) => {
  const t = e.target.closest('.tab[data-id]');
  if (!t || state !== 'fan' || drag) return;
  clearTimeout(previewHide);
  if (previewId === t.dataset.id && preview.classList.contains('show')) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => showPreview(t.dataset.id), 250);
});
deck.addEventListener('mouseout', (e) => {
  const to = e.relatedTarget;
  if (to && to.closest && (to.closest('.tab') || to.closest('#preview'))) return;
  clearTimeout(previewTimer);
  previewHide = setTimeout(hidePreview, 140);
});
preview.addEventListener('mouseenter', () => { clearTimeout(previewHide); const el = tabEls.get(previewId); if (el) el.classList.add('hov'); });
preview.addEventListener('mouseleave', (e) => {
  const to = e.relatedTarget;
  if (to && to.closest && to.closest('.tab')) return;
  previewHide = setTimeout(hidePreview, 140);
});
function taskItems(html) {
  const d = document.createElement('div');
  d.innerHTML = html || '';
  return [...d.querySelectorAll('.task')].map(t => ({ text: t.textContent.trim(), done: t.dataset.done === '1' }));
}
function showPreview(id) {
  const n = byId(id);
  if (!n || state !== 'fan') return;
  previewId = id;
  const st = stats(n);
  const img = firstImage(n);
  const tasks = taskItems(n.html);
  const meta = [];
  if (n.remindAt) meta.push('提醒 ' + fmtTime(n.remindAt));
  if (st.imgs) meta.push(`${st.imgs} 张图片`);
  const text = textOf(n.html.replace(/<div class="task"[\s\S]*?<\/div>/g, '')).slice(0, 120);
  preview.innerHTML = `<div class="pv-h"><i style="background:rgb(var(--c-${n.color}))"></i><b>${esc(n.title || '无标题')}</b>${st.tasks ? `<small>${st.done} / ${st.tasks}</small>` : ''}</div>` +
    (st.tasks ? `<div class="pv-bar"><b style="width:${Math.round(st.done / st.tasks * 100)}%;background:rgb(var(--c-${n.color}))"></b></div>` : '') +
    (img ? `<img src="${imgBase + encodeURIComponent(img)}" alt="">` : '') +
    (text ? `<div class="pv-text">${esc(text)}</div>` : '') +
    tasks.slice(0, 6).map((t, i) => `<button class="pv-task${t.done ? ' done' : ''}" data-i="${i}">${t.done ? `<i style="background:rgb(var(--c-${n.color}));box-shadow:none"></i>` : '<i></i>'}${esc(t.text) || '（空）'}</button>`).join('') +
    (tasks.length > 6 ? `<div class="pv-meta">还有 ${tasks.length - 6} 项…</div>` : '') +
    `<div class="pv-meta">${meta.length ? esc(meta.join(' · ')) + ' · ' : ''}${tasks.length ? '在这里就能勾 · ' : ''}单击标签打开</div>`;
  const top = Math.max(10, Math.min(H() - preview.offsetHeight - 10, (tabTops[id] || anchorY()) + 6));
  preview.style.top = top + 'px';
  const gap = (settings.deckStyle === 'chips' ? 30 : 48) * S() + 18;
  if (settings.dock === 'left') { preview.style.left = gap + 'px'; preview.style.right = 'auto'; }
  else { preview.style.right = gap + 'px'; preview.style.left = 'auto'; }
  preview.classList.add('show');
}
preview.addEventListener('click', (e) => {
  const b = e.target.closest('.pv-task');
  if (!b || !previewId) return;
  const n = byId(previewId);
  const d = document.createElement('div');
  d.innerHTML = n.html || '';
  const t = d.querySelectorAll('.task')[Number(b.dataset.i)];
  if (!t) return;
  t.dataset.done = t.dataset.done === '1' ? '0' : '1';
  n.html = d.innerHTML;
  window.api.updateNote(n.id, { html: n.html });
  showPreview(n.id);
});
function hidePreview() {
  clearTimeout(previewTimer);
  preview.classList.remove('show');
  const el = tabEls.get(previewId);
  if (el) el.classList.remove('hov');
}

// ---------------- 拖动排序：别的标签实时让位 ----------------
deck.addEventListener('mousedown', (e) => {
  const t = e.target.closest('.tab[data-id]');
  if (!t || e.button !== 0) return;
  e.preventDefault();
  drag = { id: t.dataset.id, el: t, y0: e.clientY, top0: parseFloat(t.style.top), moved: false, idx: -1 };
});
document.addEventListener('mousemove', (e) => {
  if (!drag) return;
  const dy = e.clientY - drag.y0;
  if (!drag.moved && Math.abs(dy) < 6) return;
  if (!drag.moved) { drag.moved = true; drag.el.classList.add('dragging'); hidePreview(); }
  drag.el.style.top = (drag.top0 + dy) + 'px';
  // 算出要插到第几个，其余标签滑开让位
  const vis = deckList().slice(pageStart, pageStart + MAX_TABS);
  const others = vis.filter(n => n.id !== drag.id);
  const m = deckMetrics(vis);
  const firstTop = Math.min(...vis.map(n => tabTops[n.id]));
  let idx = Math.round((drag.top0 + dy - firstTop) / m.lap);
  idx = Math.max(0, Math.min(others.length, idx));
  if (idx === drag.idx) return;
  drag.idx = idx;
  others.forEach((n, i) => { const el = tabEls.get(n.id); if (el) el.style.top = (firstTop + (i >= idx ? i + 1 : i) * m.lap) + 'px'; });
});
document.addEventListener('mouseup', async (e) => {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (!d.moved) { openNote(d.id); return; }
  d.el.classList.remove('dragging');
  const list = active();
  const vis = deckList().slice(pageStart, pageStart + MAX_TABS).filter(n => n.id !== d.id);
  const ids = list.map(n => n.id).filter(id => id !== d.id);
  const anchor = vis[d.idx];
  const at = anchor ? ids.indexOf(anchor.id) : (vis.length ? ids.indexOf(vis[vis.length - 1].id) + 1 : 0);
  ids.splice(Math.max(0, at), 0, d.id);
  list.forEach(n => { n.order = ids.indexOf(n.id); });
  renderDeck();
  await window.api.reorder(ids);
  setOver(!!(e.target.closest && e.target.closest('.hit')));
});
deck.addEventListener('keydown', (e) => {
  const t = e.target.closest('.tab[data-id]');
  if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openNote(t.dataset.id, { focus: true }); }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const tabs = [...tabEls.values()].sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top));
    const i = tabs.indexOf(document.activeElement);
    if (e.key === 'ArrowUp' && i <= 0 && pageStart === 0) { e.preventDefault(); qIn.focus(); return; }
    if (i === tabs.length - 1 && e.key === 'ArrowDown') { pageBy(1); }
    else if (i === 0 && e.key === 'ArrowUp') { pageBy(-1); }
    const next = tabs[Math.max(0, Math.min(tabs.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) { e.preventDefault(); next.focus(); }
  }
});
deck.addEventListener('contextmenu', (e) => {
  const t = e.target.closest('.tab[data-id]');
  if (!t) return;
  e.preventDefault();
  showNoteMenu(t.dataset.id, e.clientX, e.clientY, true);
});
addBtn.addEventListener('click', async () => {
  const n = await window.api.createNote({ title: '新便签' });
  if (!byId(n.id)) notes.push(n);
  clearSearch();
  pageStart = 0;
  openNote(n.id, { focus: true, selectTitle: true });
});

// ---------------- menus ----------------
function showMenu(html, x, y) {
  menu.innerHTML = html;
  menu.style.display = 'flex';
  const r = menu.getBoundingClientRect();
  let left = settings.dock === 'left' ? x + 4 : x - r.width - 4;
  left = Math.max(6, Math.min(window.innerWidth - r.width - 6, left));
  const top = Math.max(6, Math.min(H() - r.height - 6, y - 10));
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
}
function hideMenu() { menu.style.display = 'none'; menu.innerHTML = ''; }
document.addEventListener('mousedown', (e) => {
  if (menu.style.display !== 'none' && !e.target.closest('#menu')) hideMenu();
  if (alarmPop.classList.contains('show') && !e.target.closest('#alarmPop') && !e.target.closest('#bAlarm') && !e.target.closest('.chip.alarm')) closePops();
}, true);

function showNoteMenu(id, x, y, fromTab) {
  const n = byId(id);
  if (!n) return;
  const sw = COLORS.map(c => `<button class="sw${n.color === c ? ' on' : ''}" data-color="${c}" style="background:rgb(var(--c-${c}))" aria-label="${EN.COLOR_NAMES[c]}"></button>`).join('');
  showMenu(`<div class="swatches">${sw}</div><div class="sep"></div>` +
    (fromTab ? `<button class="mi" data-act="open">打开</button><button class="mi" data-act="rename">重命名<span class="k">F2</span></button>` : '') +
    `<button class="mi" data-act="pin">${n.pinned ? '取消钉住' : '钉住（不自动收起）'}<span class="k">Ctrl+P</span></button>` +
    `<button class="mi" data-act="top">移到最上面</button>` +
    `<button class="mi" data-act="alarm">设置提醒…</button>` +
    `<button class="mi" data-act="export">导出为 Markdown</button>` +
    `<div class="sep"></div>` +
    `<button class="mi" data-act="archive">归档<span class="k">Ctrl+Shift+A</span></button>` +
    `<button class="mi danger" data-act="delete">删除<span class="k">Ctrl+Del</span></button>` +
    (fromTab ? '' : `<div class="sep"></div><button class="mi" data-act="all">全部便签</button><button class="mi" data-act="settings">设置</button>`), x, y);
  menu.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    hideMenu();
    if (b.dataset.color) return updateNote(id, { color: b.dataset.color });
    const act = b.dataset.act;
    if (act === 'open') openNote(id, { focus: true });
    else if (act === 'rename') openNote(id, { selectTitle: true });
    else if (act === 'pin') updateNote(id, { pinned: !n.pinned });
    else if (act === 'top') { const ids = active().map(x => x.id).filter(x => x !== id); ids.unshift(id); window.api.reorder(ids); }
    else if (act === 'alarm') { openNote(id); setTimeout(openAlarm, 60); }
    else if (act === 'export') window.api.exportMarkdown([id]);
    else if (act === 'archive') archiveNote(id);
    else if (act === 'delete') deleteNote(id);
    else if (act === 'all') window.api.openManager('notes');
    else if (act === 'settings') window.api.openSettings();
  };
}

// ---------------- note actions ----------------
async function updateNote(id, patch) {
  const n = byId(id);
  if (n) Object.assign(n, patch);
  render();
  await window.api.updateNote(id, patch);
}
async function archiveNote(id) {
  if (openId === id) setState(overHit ? 'fan' : 'rest');
  await updateNote(id, { archived: true, due: false });
  showToast(`已归档“${(byId(id) || {}).title || '便签'}”`, async () => { await updateNote(id, { archived: false }); });
}
async function deleteNote(id) {
  if (openId === id) { clearTimeout(saveTimer); pendingSave = false; setState(overHit ? 'fan' : 'rest'); }
  const n = await window.api.deleteNote(id);
  if (!n) return;
  lastDeleted = n;
  notes = notes.filter(x => x.id !== id);
  render();
  showToast(`已删除“${n.title || '便签'}”`, async () => { if (lastDeleted) { await window.api.restoreNote(lastDeleted); lastDeleted = null; } });
}
function showToast(text, undo) {
  const t = $('#toast');
  t.querySelector('span').textContent = text;
  const btn = t.querySelector('button');
  let left = 10;
  btn.textContent = `撤销 (${left})`;
  btn.onclick = () => { undo(); t.classList.remove('show'); clearInterval(toastTimer); };
  t.classList.add('show');
  clearInterval(toastTimer);
  toastTimer = setInterval(() => {
    left -= 1;
    btn.textContent = `撤销 (${left})`;
    if (left <= 0) { clearInterval(toastTimer); t.classList.remove('show'); }
  }, 1000);
}

// ---------------- open note：便签从标签里长出来 ----------------
function openNote(id, opts = {}) {
  const n = byId(id);
  if (!n) return;
  const switching = state === 'open' && openId !== id;
  if (switching) flushSave();
  hidePreview();
  hideMenu();
  closePops();
  if (window.EX) EX.hideAll();
  // 打开的便签不在当前这一页：翻到它所在的那一页
  const list = deckList();
  const idx = list.findIndex(x => x.id === id);
  if (idx >= 0 && (idx < pageStart || idx >= pageStart + MAX_TABS)) pageStart = Math.max(0, idx - 2);
  openId = id;
  setState('open');
  const h = Math.min(580, H() - 40);
  const tabTop = tabTops[id] ?? anchorY() - 75;
  const top = Math.max(16, Math.min(H() - h - 16, tabTop - 24));
  panel.style.height = h + 'px';
  panel.style.top = top + 'px';
  panel.style.setProperty('--oy', Math.round(tabTop + 75 * S() - top) + 'px');
  titleEl.value = n.title || '';
  editor.innerHTML = n.html || '<div><br></div>';
  fixImages(editor, imgBase);
  normalizeBlocks();
  updateBlank();
  renderPanelChrome(n);
  setSaved('idle');
  if (switching && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    panel.animate([{ opacity: 0.4, transform: 'scale(0.97)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.9,.3,1)' });
  }
  if (opts.external) { window.api.focusEdge(); sticky = true; }
  if (opts.selectTitle) setTimeout(() => { titleEl.focus(); titleEl.select(); }, 30);
  else if (opts.focus) setTimeout(() => focusEditorEnd(), 30);
}
const ALARM_ICON = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="13" r="7"/><path d="M12 10v3l2 2"/></svg>';
function renderPanelChrome(n) {
  panel.style.setProperty('--tc', `var(--c-${n.color})`);
  panel.style.setProperty('--nc', `var(--n-${n.color})`);
  panel.style.setProperty('--note-text', `var(--k-${n.color})`);
  $('#bColor').setAttribute('aria-label', '换颜色，现在是' + EN.COLOR_NAMES[n.color]);
  if (document.activeElement !== titleEl && titleEl.value !== (n.title || '')) titleEl.value = n.title || '';
  $('#bPin').classList.toggle('on', !!n.pinned);
  $('#bPin').title = n.pinned ? '已钉住：点一下取消 (Ctrl+P)' : '钉住：不自动收起 (Ctrl+P)';
  $('#bAlarm').classList.toggle('on', !!n.remindAt);
  const due = $('#dueBar');
  due.classList.toggle('show', !!n.due);
  if (n.due) due.querySelector('.grow').textContent = `提醒到了 · ${fmtTime(n.dueAt || Date.now())}`;
  // reload content if changed elsewhere and user isn't typing
  if (!pendingSave && document.activeElement !== editor && editorHtml() !== (n.html || '')) {
    editor.innerHTML = n.html || '<div><br></div>';
    fixImages(editor, imgBase);
    updateBlank();
  }
  renderChips(n);
}
// 小签：提醒时间（点了直接改）、清单进度（勾的时候跟着动）
function renderChips(n) {
  const chips = [];
  const rep = { daily: '每天', weekdays: '工作日', weekly: '每周', monthly: '每月' }[n.repeat];
  if (n.snoozeAt) chips.push(`<button class="chip alarm" title="点一下改提醒">${ALARM_ICON}稍后 ${esc(fmtTime(n.snoozeAt))}</button>`);
  if (n.remindAt) chips.push(`<button class="chip alarm" title="点一下改提醒">${ALARM_ICON}${esc(fmtTime(n.remindAt))}${rep ? ' · ' + rep : ''}</button>`);
  const tasks = editor.querySelectorAll(':scope > .task');
  if (tasks.length) {
    const done = editor.querySelectorAll(':scope > .task[data-done="1"]').length;
    chips.push(`<span class="chip soft prog" title="清单完成 ${done} / ${tasks.length}"><span class="bar"><b style="width:${Math.round(done / tasks.length * 100)}%"></b></span>${done} / ${tasks.length}</span>`);
  }
  if (n.pinned) chips.push('<span class="chip soft">已钉住</span>');
  const html = chips.join('');
  const row = $('#chipRow');
  if (row._html === html) return;
  // 进度条从旧宽度过渡到新宽度
  const oldBar = row.querySelector('.prog .bar b');
  const oldW = oldBar ? oldBar.style.width : '';
  row._html = html;
  row.innerHTML = html;
  const nb = row.querySelector('.prog .bar b');
  if (oldW && nb && oldW !== nb.style.width) { const w = nb.style.width; nb.style.width = oldW; nb.getBoundingClientRect(); nb.style.width = w; }
}
$('#chipRow').addEventListener('click', (e) => { if (e.target.closest('.chip.alarm')) openAlarm(); });
$('#bColor').addEventListener('click', (e) => {
  const n = byId(openId);
  if (!n) return;
  const r = e.currentTarget.getBoundingClientRect();
  const sw = COLORS.map(c => `<button class="sw${n.color === c ? ' on' : ''}" data-color="${c}" style="background:rgb(var(--c-${c}))" aria-label="${EN.COLOR_NAMES[c]}" title="${EN.COLOR_NAMES[c]}"></button>`).join('');
  showMenu(`<div class="swatches">${sw}</div>`, settings.dock === 'left' ? r.left : r.left + 200, r.bottom + 16);
  menu.onclick = (ev) => { const b = ev.target.closest('button[data-color]'); if (!b) return; hideMenu(); updateNote(openId, { color: b.dataset.color }); };
});
function focusEditorEnd() {
  editor.focus();
  const r = document.createRange();
  r.selectNodeContents(editor);
  r.collapse(false);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}

// ---------------- saving ----------------
function editorHtml() {
  const c = editor.cloneNode(true);
  c.querySelectorAll('img[data-img]').forEach(i => { i.removeAttribute('src'); i.classList.remove('sel'); i.removeAttribute('class'); i.removeAttribute('draggable'); });
  const h = c.innerHTML.replace(/ draggable="false"/g, '');
  return h === '<div><br></div>' ? '' : h;
}
function setSaved(st) {
  const el = $('#saved');
  el.classList.toggle('busy', st === 'busy');
  el.querySelector('span').textContent = st === 'busy' ? '正在保存…' : '已保存';
  el.style.visibility = st === 'idle' ? 'hidden' : '';
}
function scheduleSave() {
  pendingSave = true;
  setSaved('busy');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 500);
}
function flushTitle() {
  if (!titleTimer) return;
  clearTimeout(titleTimer); titleTimer = 0;
  if (openId) updateNote(openId, { title: titleEl.value.trim() });
}
function flushSave() {
  flushTitle();
  clearTimeout(saveTimer);
  if (!pendingSave || !openId) { pendingSave = false; return; }
  pendingSave = false;
  const html = editorHtml();
  const n = byId(openId);
  if (n) n.html = html;
  window.api.updateNote(openId, { html });
  setSaved('done');
}
editor.addEventListener('input', () => { scheduleSave(); const n = byId(openId); if (n) renderChips(n); });
titleEl.addEventListener('input', () => {
  const id = openId;
  const v = titleEl.value;
  clearTimeout(titleTimer);
  titleTimer = setTimeout(() => { titleTimer = 0; updateNote(id, { title: v.trim() }); }, 400);
});
titleEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); focusEditorEnd(); } });

// ---------------- editor: blocks, tasks ----------------
document.execCommand('defaultParagraphSeparator', false, 'div');
// ---- selection helpers ----
let lastRange = null; // last selection inside the editor (toolbar buttons steal focus)
document.addEventListener('selectionchange', () => {
  const s = getSelection();
  if (s.rangeCount && editor.contains(s.getRangeAt(0).commonAncestorContainer)) {
    lastRange = s.getRangeAt(0).cloneRange();
    if (typeof syncFmt === 'function') syncFmt();
  }
});
function restoreRange() {
  const s = getSelection();
  // 编辑框还拿着焦点：当前光标就是对的（按钮都不抢焦点），不要用旧记录覆盖（连按回车时会跳回上一行）
  if (document.activeElement === editor && s.rangeCount && editor.contains(s.anchorNode)) return;
  editor.focus({ preventScroll: true });
  if (lastRange && editor.contains(lastRange.startContainer) && editor.contains(lastRange.endContainer)) {
    s.removeAllRanges(); s.addRange(lastRange);
  } else if (!s.rangeCount || !editor.contains(s.anchorNode)) focusEditorEnd();
}
function saveSel() {
  const s = getSelection();
  if (!s.rangeCount) return null;
  const pt = (n, o) => (n === editor ? (editor.childNodes[o] ? [editor.childNodes[o], 0] : [editor, -1]) : [n, o]);
  const [an, ao] = pt(s.anchorNode, s.anchorOffset);
  const [fn, fo] = pt(s.focusNode, s.focusOffset);
  return { an, ao, fn, fo };
}
function restoreSel(p) {
  if (!p) return;
  const fix = (n, o) => (o === -1 ? [editor, editor.childNodes.length] : [n, Math.min(o, n.nodeType === 3 ? n.length : n.childNodes.length)]);
  if (!editor.contains(p.an) || !editor.contains(p.fn)) return;
  const [an, ao] = fix(p.an, p.ao);
  const [fn, fo] = fix(p.fn, p.fo);
  try { getSelection().setBaseAndExtent(an, ao, fn, fo); } catch (e) { /* ignore */ }
}

// ---- blocks (each line is a top-level <div>) ----
const BLOCK_RE = /^(DIV|P|UL|OL|H[1-6]|BLOCKQUOTE|PRE|TABLE|IMG|HR)$/;
const isBlock = (n) => n.nodeType === 1 && BLOCK_RE.test(n.tagName);
// Wrap stray top-level text / inline nodes into <div> lines, keeping the caret where it was.
function normalizeBlocks() {
  if (![...editor.childNodes].some(n => !isBlock(n) && !(n.nodeType === 3 && !n.textContent.trim() && /\n/.test(n.textContent)))) return;
  const sel = saveSel();
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const d = document.createElement('div');
    run[0].before(d);
    run.forEach(n => d.appendChild(n));
    if (!d.textContent && !d.querySelector('br,img')) d.appendChild(document.createElement('br'));
    run = [];
  };
  for (const n of [...editor.childNodes]) {
    if (isBlock(n)) { flush(); continue; }
    if (n.nodeType === 3 && !n.textContent.trim() && /\n/.test(n.textContent) && !run.length) continue;
    run.push(n);
    if (n.nodeName === 'BR') flush();
  }
  flush();
  restoreSel(sel);
}
function blockOf(node) {
  if (!node || node === editor || !editor.contains(node)) return null;
  while (node.parentNode !== editor) node = node.parentNode;
  return node;
}
// Non-mutating: the line the caret is on.
function currentBlock() {
  const s = getSelection();
  if (!s.rangeCount) return null;
  let n = s.anchorNode;
  if (n === editor) n = editor.childNodes[s.anchorOffset] || editor.childNodes[s.anchorOffset - 1];
  return blockOf(n);
}
// Lines touched by the selection (ignores a line the selection only reaches at its very start).
function selectedBlocks() {
  normalizeBlocks();
  const s = getSelection();
  if (!s.rangeCount) return [];
  const r = s.getRangeAt(0);
  if (!editor.contains(r.commonAncestorContainer) && r.commonAncestorContainer !== editor) return [];
  if (r.collapsed) { const b = currentBlock(); return b && b.tagName !== 'IMG' ? [b] : []; }
  const list = [...editor.childNodes].filter(c => c.nodeType === 1 && c.tagName !== 'IMG' && r.intersectsNode(c));
  if (list.length > 1) {
    const last = list[list.length - 1];
    const pre = document.createRange();
    pre.setStart(last, 0); pre.setEnd(r.endContainer, r.endOffset);
    if (!pre.toString().length && !pre.cloneContents().querySelector('img')) list.pop();
  }
  return list;
}
function makeCb() { const cb = document.createElement('span'); cb.className = 'cb'; cb.contentEditable = 'false'; return cb; }
function caretAfterCb(block) {
  const r = document.createRange();
  const idx = [...block.childNodes].indexOf(block.querySelector('.cb')) + 1;
  r.setStart(block, idx); r.collapse(true);
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
}
function setTask(b, on) {
  const is = b.classList.contains('task');
  if (on && !is) { b.classList.add('task'); b.dataset.done = '0'; b.prepend(makeCb()); }
  if (!on && is) {
    b.classList.remove('task'); b.removeAttribute('data-done');
    if (!b.className) b.removeAttribute('class');
    b.querySelectorAll('.cb').forEach(x => x.remove());
    if (!b.textContent && !b.querySelector('br,img')) b.appendChild(document.createElement('br'));
  }
}
// Toggle checklist on the caret line, or on every line in the selection.
function toggleTask() {
  restoreRange();
  const collapsed = getSelection().isCollapsed;
  let blocks = selectedBlocks();
  if (!blocks.length) {
    const d = document.createElement('div');
    d.appendChild(document.createElement('br'));
    editor.appendChild(d);
    blocks = [d];
  }
  const allTask = blocks.every(b => b.classList.contains('task'));
  const keep = saveSel();
  blocks.forEach(b => setTask(b, !allTask));
  if (collapsed && blocks.length === 1) {
    if (!allTask) caretAfterCb(blocks[0]);
    else { const r = document.createRange(); r.selectNodeContents(blocks[0]); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); }
  } else restoreSel(keep);
  scheduleSave();
  updateBlank();
}
function updateBlank() {
  editor.classList.toggle('blank', !editor.textContent.replace(/​/g, '').trim() && !editor.querySelector('img,.task,li'));
}
editor.addEventListener('input', () => { updateBlank(); });
editor.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    const b = currentBlock();
    if (b && b.classList && b.classList.contains('task')) {
      e.preventDefault();
      const textOnly = b.textContent.trim();
      if (!textOnly) { toggleTask(); return; }
      const s = getSelection(); const r = s.getRangeAt(0); r.deleteContents();
      const tail = document.createRange(); tail.setStart(r.endContainer, r.endOffset); tail.setEnd(b, b.childNodes.length);
      const frag = tail.extractContents();
      const nb = document.createElement('div'); nb.className = 'task'; nb.dataset.done = '0';
      nb.appendChild(makeCb()); nb.appendChild(frag);
      nb.querySelectorAll('.cb').forEach((x, i) => { if (i > 0) x.remove(); });
      if (!nb.textContent) nb.appendChild(document.createElement('br'));
      if (!b.textContent.trim() && !b.querySelector('br')) b.appendChild(document.createElement('br'));
      b.after(nb);
      caretAfterCb(nb);
      scheduleSave();
    }
  } else if (e.key === 'Backspace') {
    const b = currentBlock();
    const s = getSelection();
    if (b && b.classList && b.classList.contains('task') && s.isCollapsed) {
      const r = document.createRange(); r.setStart(b, 0); r.setEnd(s.anchorNode, s.anchorOffset);
      if (!r.toString().length) { e.preventDefault(); toggleTask(); }
    }
  }
});
editor.addEventListener('mousedown', (e) => {
  if (e.target.classList && e.target.classList.contains('cb')) {
    e.preventDefault();
    const t = e.target.parentElement;
    t.dataset.done = t.dataset.done === '1' ? '0' : '1';
    // 勾上：圆圈弹一下（1 → 1.28 → 1）
    if (t.dataset.done === '1' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      e.target.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.28)' }, { transform: 'scale(1)' }], { duration: 260, easing: 'cubic-bezier(.34,1.45,.64,1)' });
    }
    scheduleSave();
    const n = byId(openId);
    if (n) renderChips(n);
  }
});

// ---------------- 快捷输入：行首 [] / - / 1. 加空格；网址自动变链接 ----------------
const URL_RE = /(https?:\/\/[^\s<>"'，。、）)]+)$/i;
function makeLink(url) {
  const a = document.createElement('a');
  a.href = url; a.textContent = url; a.title = 'Ctrl + 点击用浏览器打开';
  a.rel = 'noreferrer'; a.target = '_blank';
  return a;
}
editor.addEventListener('input', (e) => {
  if (e.inputType !== 'insertText' || e.data !== ' ') return;
  const s = getSelection();
  if (!s.isCollapsed || !s.rangeCount) return;
  const b = currentBlock();
  if (!b || b.nodeType !== 1) return;
  // 1) 网址后面打空格 → 链接
  const node = s.anchorNode;
  if (node && node.nodeType === 3 && !(node.parentElement && node.parentElement.closest('a'))) {
    const before = node.textContent.slice(0, s.anchorOffset).replace(/\u00a0/g, ' ');
    const m = before.slice(0, -1).match(URL_RE);
    if (m && before.endsWith(' ')) {
      const end = s.anchorOffset - 1, start = end - m[1].length;
      const r = document.createRange(); r.setStart(node, start); r.setEnd(node, end);
      r.deleteContents();
      r.insertNode(makeLink(m[1]));
      s.collapse(node, Math.min(node.length, 1));
      scheduleSave();
      return;
    }
  }
  // 2) 行首标记 → 清单 / 项目符号 / 编号
  if (b.tagName !== 'DIV' || b.classList.contains('task')) return;
  const pre = document.createRange();
  pre.setStart(b, 0); pre.setEnd(s.anchorNode, s.anchorOffset);
  const t = pre.toString().replace(/\u00a0/g, ' ');
  let kind = null;
  if (/^(\[ ?\]|【 ?】) $/.test(t)) kind = 'task';
  else if (/^\[[xX]\] $/.test(t)) kind = 'done';
  else if (/^[-*·•] $/.test(t)) kind = 'ul';
  else if (/^1[.、)] $/.test(t)) kind = 'ol';
  if (!kind) return;
  pre.deleteContents();
  if (!b.textContent && !b.querySelector('br,img')) b.appendChild(document.createElement('br'));
  if (kind === 'task' || kind === 'done') {
    setTask(b, true);
    if (kind === 'done') b.dataset.done = '1';
    caretAfterCb(b);
  } else {
    const r = document.createRange(); r.setStart(b, 0); r.collapse(true);
    s.removeAllRanges(); s.addRange(r);
    document.execCommand(kind === 'ul' ? 'insertUnorderedList' : 'insertOrderedList');
    unwrapList();
  }
  scheduleSave();
  updateBlank();
});
// 浏览器把列表放进原来那一行的 <div> 里：拿出来，让列表自己就是一行（按行转清单等操作才对得上）
function unwrapList() {
  const s = getSelection();
  let n = s.anchorNode;
  while (n && n !== editor && !(n.nodeType === 1 && /^(UL|OL)$/.test(n.tagName))) n = n.parentNode;
  if (!n || n === editor) return;
  const p = n.parentNode;
  if (p && p !== editor && p.parentNode === editor && p.tagName === 'DIV' && p.children.length === 1 && !p.textContent.replace(n.textContent, '').trim()) {
    const keep = saveSel();
    p.replaceWith(n);
    restoreSel(keep);
  }
}
// Ctrl + 点击链接：用系统浏览器打开（普通点击还是移动光标，方便编辑）
editor.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a) return;
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) window.api.openExternal(a.href);
});

// ---------------- images ----------------
async function insertImageFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const buf = new Uint8Array(await file.arrayBuffer());
  const name = await window.api.saveImage(buf, (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg'));
  insertImage(name);
}
function insertImage(name) {
  if (document.activeElement !== editor) focusEditorEnd();
  // 光标在清单行里：图片另起一行放在这一行下面，不塞进清单行
  const b = currentBlock();
  if (b && b.nodeType === 1 && b.classList.contains('task')) {
    const d = document.createElement('div'); d.appendChild(document.createElement('br'));
    b.after(d);
    const r = document.createRange(); r.setStart(d, 0); r.collapse(true);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  }
  const html = `<img data-img="${esc(name)}" src="${imgBase + encodeURIComponent(name)}" alt="图片"><div><br></div>`;
  document.execCommand('insertHTML', false, html);
  fixImages(editor, imgBase);
  scheduleSave();
}
editor.addEventListener('paste', async (e) => {
  const items = [...(e.clipboardData ? e.clipboardData.items : [])];
  const imgs = items.filter(i => i.kind === 'file' && i.type.startsWith('image/'));
  e.preventDefault();
  if (imgs.length) { for (const it of imgs) await insertImageFile(it.getAsFile()); return; }
  const text = e.clipboardData.getData('text/plain');
  if (!text) return;
  if (/^https?:\/\/\S+$/i.test(text.trim())) {
    const s = getSelection();
    if (s.rangeCount) {
      const r = s.getRangeAt(0); r.deleteContents();
      const a = makeLink(text.trim());
      r.insertNode(a);
      const sp = document.createTextNode('\u00a0'); a.after(sp);
      s.collapse(sp, 1);
      scheduleSave();
      return;
    }
  }
  document.execCommand('insertText', false, text);
});
editor.addEventListener('dragover', (e) => e.preventDefault());
editor.addEventListener('drop', async (e) => {
  const files = [...(e.dataTransfer ? e.dataTransfer.files : [])].filter(f => f.type.startsWith('image/'));
  if (!files.length) return;
  e.preventDefault();
  for (const f of files) await insertImageFile(f);
});
$('#bImg').addEventListener('click', () => $('#file').click());
$('#file').addEventListener('change', async (e) => {
  for (const f of e.target.files) await insertImageFile(f);
  e.target.value = '';
});
// image double-click / right-click / move / resize: see imgedit.js

// ---------------- header buttons & shortcuts ----------------
$('#head').addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
$('#foot').addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
$('#bTask').addEventListener('click', toggleTask);
$('#bPin').addEventListener('click', () => { const n = byId(openId); if (n) updateNote(n.id, { pinned: !n.pinned }); });
$('#bMore').addEventListener('click', (e) => { const r = e.currentTarget.getBoundingClientRect(); showNoteMenu(openId, settings.dock === 'left' ? r.left : r.right, r.bottom + 4, false); });
$('#bAlarm').addEventListener('click', () => (alarmPop.classList.contains('show') ? closePops() : openAlarm()));
$('#dueBar').addEventListener('click', (e) => { const b = e.target.closest('button[data-snooze]'); if (b) snooze(openId, b.dataset.snooze); });
$('#dueDone').addEventListener('click', () => doneRemind(openId));

document.addEventListener('keydown', (e) => {
  const k = e.key;
  if (k === 'Escape') {
    if (menu.style.display !== 'none') return hideMenu();
    if (alarmPop.classList.contains('show')) return closePops();
    if (state === 'open') { flushSave(); setState(overHit ? 'fan' : (sticky ? 'fan' : 'rest')); if (sticky) focusFirstTab(); return; }
    sticky = false;
    if (state === 'fan') setState('rest');
    return;
  }
  if (state !== 'open') return;
  if (e.ctrlKey && !e.shiftKey && (k === 't' || k === 'T')) { e.preventDefault(); toggleTask(); }
  else if (e.ctrlKey && k === '.') { e.preventDefault(); const n = byId(openId); const c = COLORS[(COLORS.indexOf(n.color) + 1) % COLORS.length]; updateNote(n.id, { color: c }); }
  else if (e.ctrlKey && !e.shiftKey && (k === 'p' || k === 'P')) { e.preventDefault(); const n = byId(openId); updateNote(n.id, { pinned: !n.pinned }); }
  else if (e.ctrlKey && k === 'Delete') { e.preventDefault(); deleteNote(openId); }
  else if (e.ctrlKey && e.shiftKey && (k === 'a' || k === 'A')) { e.preventDefault(); archiveNote(openId); }
  else if (k === 'F2') { e.preventDefault(); titleEl.focus(); titleEl.select(); }
});
function focusFirstTab() { const t = deck.querySelector('.tab'); if (t) t.focus(); }

// ---------------- 提醒弹窗：直接写“明天下午3点” ----------------
let popRepeat = 'none', popMode = 'notify', popAt = 0;
function openAlarm() {
  const n = byId(openId);
  if (!n) return;
  hideMenu();
  if (window.EX) EX.hideAll();
  popRepeat = n.repeat || 'none';
  popMode = n.remindMode || settings.defaultRemindMode || 'notify';
  popAt = n.remindAt && n.remindAt > Date.now() ? n.remindAt : 0;
  const when = $('#when');
  when.value = popAt ? EN.whenText(popAt) : '';
  $('#picks').innerHTML = quickPicks().map(p => `<button class="q" data-at="${p.at}">${esc(p.label)}</button>`).join('') +
    '<button class="q" data-pick="1">选日期…</button>';
  alarmPop.querySelectorAll('#repeat button').forEach(b => b.classList.toggle('on', b.dataset.v === popRepeat));
  alarmPop.querySelectorAll('#modes button').forEach(b => b.classList.toggle('on', b.dataset.v === popMode));
  $('#alarmRemove').style.display = n.remindAt ? '' : 'none';
  $('#dt').hidden = true;
  showWhen();
  const pr = panel.getBoundingClientRect();
  alarmPop.style.top = '58px';
  if (settings.dock === 'left') { alarmPop.style.left = '40px'; alarmPop.style.right = 'auto'; }
  else { alarmPop.style.right = '18px'; alarmPop.style.left = 'auto'; }
  alarmPop.style.maxHeight = (pr.height - 70) + 'px';
  alarmPop.classList.add('show');
  setTimeout(() => { when.focus(); when.select(); }, 30);
}
// 把输入解析成时间，下面马上显示“会在几号几点提醒”
function showWhen() {
  const out = $('#whenOut');
  const v = $('#when').value.trim();
  if (v) {
    const r = EN.parseWhen(v);
    if (r) { popAt = r.at; if (r.repeat) { popRepeat = r.repeat; alarmPop.querySelectorAll('#repeat button').forEach(b => b.classList.toggle('on', b.dataset.v === popRepeat)); } }
    else popAt = 0;
  }
  out.classList.toggle('bad', !!v && !popAt);
  if (popAt) out.innerHTML = `会在 <b>${esc(EN.fullTime(popAt))}</b> 提醒 <small>${esc(EN.fromNow(popAt))}</small>`;
  else out.textContent = v ? '没看懂这个时间，换个说法，或者点下面的选项' : '可以写：明早、下午3点、半小时后、周五 9:00、每天 8 点';
  $('#picks').querySelectorAll('.q[data-at]').forEach(b => b.classList.toggle('on', !!popAt && Math.abs(Number(b.dataset.at) - popAt) < 60000));
}
$('#when').addEventListener('input', showWhen);
$('#when').addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Enter') { e.preventDefault(); $('#alarmSave').click(); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePops(); }
});
$('#picks').addEventListener('click', (e) => {
  const b = e.target.closest('.q');
  if (!b) return;
  if (b.dataset.pick) {
    const dt = $('#dt');
    dt.hidden = false;
    dt.min = toLocalInput(Date.now());
    dt.value = toLocalInput(popAt || (() => { const d = new Date(Date.now() + 3600000); d.setMinutes(0, 0, 0); return d.getTime(); })());
    dt.focus();
    try { dt.showPicker(); } catch (err) { /* ignore */ }
    return;
  }
  popAt = Number(b.dataset.at);
  $('#when').value = b.textContent;
  showWhen();
});
$('#dt').addEventListener('input', () => {
  const at = new Date($('#dt').value).getTime();
  if (!at) return;
  popAt = at;
  $('#when').value = EN.whenText(at);
  showWhen();
});
$('#repeat').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  popRepeat = b.dataset.v;
  $('#repeat').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
});
$('#modes').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  popMode = b.dataset.v;
  $('#modes').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
});
$('#alarmCancel').addEventListener('click', closePops);
$('#alarmRemove').addEventListener('click', () => { updateNote(openId, { remindAt: null, repeat: 'none', due: false, snoozeAt: null }); closePops(); });
$('#alarmSave').addEventListener('click', () => {
  if (!popAt || popAt <= Date.now()) {
    $('#when').focus();
    $('#whenOut').classList.add('bad');
    if (popAt) $('#whenOut').textContent = '这个时间已经过了，换一个';
    return;
  }
  updateNote(openId, { remindAt: popAt, repeat: popRepeat, remindMode: popMode, due: false, snoozeAt: null });
  closePops();
  flash('提醒已设好：' + fmtTime(popAt));
});
function closePops() { alarmPop.classList.remove('show'); }

// ---------------- 到点了：卡片 + 稍后四个选项 ----------------
function snooze(id, kind = '10m') {
  const at = EN.snoozeAt(kind);
  updateNote(id, { due: false, snoozeAt: at });
  hideCard();
  flash('会在 ' + fmtTime(at) + ' 再提醒');
}
function doneRemind(id) {
  updateNote(id, { due: false, snoozeAt: null });
  hideCard();
}
let cardId = null;
function showCard(id) {
  const n = byId(id);
  if (!n) return;
  if (state === 'open' && openId === id) return; // the due bar shows it
  cardId = id;
  const c = $('#remindCard');
  c.querySelector('.rc-time').textContent = '提醒 · ' + fmtTime(n.dueAt || Date.now()).replace(/^今天 /, '');
  c.querySelector('.rc-t').textContent = n.title || '便签';
  const st = stats(n);
  c.querySelector('.rc-b').textContent = textOf(n.html.replace(/<div class="task"[\s\S]*?<\/div>/g, '')).slice(0, 120);
  c.querySelector('.rc-more').textContent = st.tasks ? `清单还剩 ${st.tasks - st.done} 项没勾` : '';
  $('#rcChips').innerHTML = EN.snoozeOptions().map(x => `<button data-snooze="${x.k}" title="${esc(fmtTime(EN.snoozeAt(x.k)))}">${x.label}</button>`).join('');
  c.style.top = Math.max(12, anchorY() - 90) + 'px';
  c.classList.remove('show'); void c.offsetWidth; c.classList.add('show');
  // 到期的标签晃两下
  const el = tabEls.get(id);
  if (el) { el.classList.remove('wig'); void el.offsetWidth; el.classList.add('wig'); el.addEventListener('animationend', () => el.classList.remove('wig'), { once: true }); }
  clearTimeout(cardTimer);
  if (n.remindMode !== 'loud') cardTimer = setTimeout(hideCard, 15000);
}
function hideCard() { $('#remindCard').classList.remove('show'); cardId = null; }
$('#rcClose').addEventListener('click', hideCard);
$('#rcChips').addEventListener('click', (e) => { const b = e.target.closest('button[data-snooze]'); if (b && cardId) snooze(cardId, b.dataset.snooze); });
$('#rcDone').addEventListener('click', () => cardId && doneRemind(cardId));
$('#rcOpen').addEventListener('click', () => { const id = cardId; hideCard(); if (id) openNote(id, { focus: true }); });

// ---------------- misc ----------------
function flash(text) {
  const f = $('#flash');
  f.textContent = text;
  f.style.top = (anchorY() + 110) + 'px';
  f.classList.add('show');
  clearTimeout(f._t);
  f._t = setTimeout(() => f.classList.remove('show'), 2200);
}
function showHint() {
  const h = $('#hint');
  h.style.top = (anchorY() - 30) + 'px';
  h.classList.add('show');
  clearTimeout(h._t);
  h._t = setTimeout(hideHint, 9000);
}
function hideHint() { $('#hint').classList.remove('show'); }
$('#hint').addEventListener('click', () => { hideHint(); setState('fan'); });

// ---------------- IPC from main ----------------
window.api.on('notes:changed', (list) => { notes = list; render(); });
window.api.on('settings:changed', (s) => { settings = s; render(); });
window.api.on('edge:toggle', () => {
  if (state === 'rest' || (settings.keepOpen && state === 'fan' && !sticky)) {
    sticky = true; setState('fan'); window.api.focusEdge(); setTimeout(focusFirstTab, 50);
  } else { sticky = false; setState('rest'); }
});
window.api.on('edge:open', (id) => { openNote(id, { focus: true, external: true, selectTitle: (byId(id) || {}).title === '新便签' }); });
window.api.on('edge:remind', (id) => { showCard(id); });
window.api.on('edge:flash', () => { flash('已记到便签里'); strip.animate([{ transform: 'scaleY(1)' }, { transform: 'scaleY(1.15)' }, { transform: 'scaleY(1)' }], { duration: 400 }); });
// 展开后直接打字 = 搜索
document.addEventListener('keydown', (e) => {
  if (state !== 'fan' || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
  if (document.activeElement === qIn || (document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName))) return;
  if (e.key.length === 1 && e.key.trim()) { searchBox.classList.add('on'); qIn.focus(); }
  else if (e.key === 'Process') { searchBox.classList.add('on'); qIn.focus(); }
});
window.api.on('edge:hint', showHint);
// 退出 / 更新前：把还没存的内容马上存掉，再告诉主进程
window.api.on('edge:flush', () => { try { flushSave(); } finally { window.api.flushed(); } });
window.api.on('edge:notice', (msg) => showNotice(msg));
function showNotice(msg) {
  const n = $('#notice');
  n.querySelector('span').textContent = msg;
  n.style.top = Math.max(12, anchorY() - 60) + 'px';
  n.classList.add('show');
}
$('#notice').addEventListener('click', () => $('#notice').classList.remove('show'));
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'n' || e.key === 'N')) { e.preventDefault(); addBtn.click(); }
});
window.addEventListener('resize', render);

(async function init() {
  const d = await window.api.init();
  notes = d.notes; settings = d.settings; imgBase = d.imgBase;
  setState('rest');
  render();
  if (!settings.welcomed) setTimeout(showHint, 800);
})();
