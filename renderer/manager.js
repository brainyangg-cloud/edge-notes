'use strict';
const $ = (s) => document.querySelector(s);
const { esc, fmtTime, fmtAgo, stats, textOf, firstImage, COLORS, COLOR_NAMES } = EN;
let notes = [], imgBase = '', tab = 'notes', filter = 'all', color = null;

function setTab(t) {
  tab = t;
  if (t === 'archive') filter = 'all';
  document.title = t === 'notes' ? '全部便签' : '归档';
  render();
}
$('#q').oninput = render;
$('#sort').onchange = render;
$('#newNote').onclick = async () => { const n = await window.api.createNote({ title: '新便签' }); window.api.openNote(n.id); };
$('#exportAll').onclick = () => window.api.exportMarkdown(tab === 'archive' ? notes.filter(n => n.archived).map(n => n.id) : null);

function highlight(text, q) {
  const e = esc(text);
  if (!q) return e;
  const qe = esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return e.replace(new RegExp(qe, 'gi'), (m) => `<mark>${m}</mark>`);
}

function renderSide() {
  const live = notes.filter(n => !n.archived);
  const c = (f) => live.filter(f).length;
  const defs = [
    ['all', '全部', live.length], ['remind', '有提醒', c(n => n.remindAt || n.due)], ['task', '清单', c(n => stats(n).tasks)],
    ['img', '含图片', c(n => stats(n).imgs)], ['pinned', '已钉住', c(n => n.pinned)]
  ];
  const on = (k) => tab === 'notes' && filter === k;
  $('#navs').innerHTML = defs.map(([k, l, num]) => `<button class="nav${on(k) ? ' on' : ''}" data-f="${k}">${l}<small>${num}</small></button>`).join('') +
    `<div class="sep"></div><button class="nav${tab === 'archive' ? ' on' : ''}" id="tArchive" data-tab="archive">归档<small>${notes.length - live.length}</small></button>`;
  $('#colors').innerHTML = COLORS.map(cl => `<button class="cdot${color === cl ? ' on' : ''}" data-c="${cl}" style="background:rgb(var(--c-${cl}))" aria-label="只看${COLOR_NAMES[cl]}色" title="只看${COLOR_NAMES[cl]}色"></button>`).join('');
}
$('#navs').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.tab) return setTab('archive');
  filter = b.dataset.f;
  setTab('notes');
};
$('#colors').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  color = color === b.dataset.c ? null : b.dataset.c;
  render();
};
function taskLines(html) {
  const d = document.createElement('div');
  d.innerHTML = html || '';
  return [...d.querySelectorAll('.task')].map(t => ({ text: t.textContent.trim(), done: t.dataset.done === '1' }));
}

function render() {
  const q = $('#q').value.trim().toLowerCase();
  const base = notes.filter(n => (tab === 'archive') === !!n.archived);
  renderSide();
  let list = base.filter(n => {
    if (q && !((n.title || '').toLowerCase().includes(q) || textOf(n.html).toLowerCase().includes(q))) return false;
    if (color && n.color !== color) return false;
    const st = stats(n);
    if (filter === 'remind' && !(n.remindAt || n.due)) return false;
    if (filter === 'img' && !st.imgs) return false;
    if (filter === 'task' && !st.tasks) return false;
    if (filter === 'pinned' && !n.pinned) return false;
    return true;
  });
  const s = $('#sort').value;
  list.sort((a, b) => s === 'updated' ? b.updatedAt - a.updatedAt : s === 'created' ? b.createdAt - a.createdAt
    : s === 'remind' ? (a.remindAt || 9e15) - (b.remindAt || 9e15) : a.order - b.order);

  if (!list.length) {
    $('#list').innerHTML = `<div class="empty">${base.length ? '没有符合条件的便签' : (tab === 'archive' ? '归档是空的。做完但想留着的便签，右键标签选“归档”。' : '还没有便签，点右上角“新建”。')}</div>`;
    return;
  }
  if (tab === 'archive') {
    $('#list').innerHTML = list.map(n => {
      const st = stats(n);
      const extra = [st.imgs ? `${st.imgs} 张图片` : '', st.tasks ? `清单 ${st.done}/${st.tasks}` : ''].filter(Boolean).join(' · ');
      return `<div class="row"><span class="sw" style="background:rgb(var(--c-${n.color}))"></span><div class="grow"><div class="t">${highlight(n.title || '无标题', q)}</div><div class="s">修改于 ${esc(fmtAgo(n.updatedAt))}${extra ? ' · ' + extra : ''}</div></div>` +
        `<button class="btn" data-restore="${n.id}">恢复到边缘</button><button class="btn danger" data-del="${n.id}">彻底删除</button></div>`;
    }).join('');
    return;
  }
  const REP = { daily: '每天重复', weekdays: '工作日重复', weekly: '每周重复', monthly: '每月重复' };
  $('#list').innerHTML = '<div class="grid">' + list.map(n => {
    const st = stats(n);
    const img = firstImage(n);
    const tasks = taskLines(n.html);
    const text = textOf((n.html || '').replace(/<div class="task"[\s\S]*?<\/div>/g, '')).slice(0, 160);
    const meta = [];
    if (n.due) meta.push('<span class="al">提醒到了</span>');
    else if (n.remindAt) meta.push(`<span class="al">${esc(fmtTime(n.remindAt))}</span>`);
    if (REP[n.repeat] && n.remindAt) meta.push(REP[n.repeat]);
    if (st.tasks) meta.push(`${st.done}/${st.tasks}`);
    if (st.imgs > 1 || (st.imgs && !img)) meta.push(`${st.imgs} 张图片`);
    if (n.pinned) meta.push('已钉住');
    meta.push(esc(fmtAgo(n.updatedAt)));
    return `<div class="card" role="button" tabindex="0" data-id="${n.id}" style="--tc:var(--c-${n.color});--tt:var(--t-${n.color});--tr:var(--r-${n.color});--tk:var(--k-${n.color})" title="双击在边缘打开">` +
      `<div class="acts"><button data-act="open" title="在边缘打开">打开</button><button data-act="archive" title="归档">归档</button><button data-act="del" title="删除（会先确认，删除前自动备份）">删除</button></div>` +
      `<b>${highlight(n.title || '无标题', q)}</b>` +
      (img ? `<img src="${imgBase + encodeURIComponent(img)}" alt="" loading="lazy" decoding="async">` : '') +
      (text ? `<p>${highlight(text, q)}</p>` : '') +
      tasks.slice(0, 5).map(t => `<span class="tk${t.done ? ' done' : ''}"><i></i>${highlight(t.text || '（空）', q)}</span>`).join('') +
      (tasks.length > 5 ? `<span class="meta">还有 ${tasks.length - 5} 项</span>` : '') +
      (st.tasks ? `<div class="prog"><b style="width:${Math.round(st.done / st.tasks * 100)}%"></b></div>` : '') +
      `<div class="meta">${meta.join('<span>·</span>')}</div></div>`;
  }).join('') + '</div>';
}

$('#list').addEventListener('dblclick', (e) => { const c = e.target.closest('.card'); if (c) window.api.openNote(c.dataset.id); });
$('#list').addEventListener('keydown', (e) => { const c = e.target.closest('.card'); if (c && e.key === 'Enter') window.api.openNote(c.dataset.id); });
$('#list').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]');
  if (act) {
    const id = act.closest('.card').dataset.id;
    const n = notes.find(x => x.id === id);
    if (act.dataset.act === 'open') window.api.openNote(id);
    else if (act.dataset.act === 'archive') await window.api.updateNote(id, { archived: true, due: false });
    else if (act.dataset.act === 'del' && confirm(`删除“${n ? n.title || '便签' : ''}”？删除前会自动备份一份，可以在 设置 → 数据与备份 里恢复。`)) { await window.api.backupNow(); await window.api.deleteNote(id); }
    return;
  }
  const r = e.target.closest('[data-restore]');
  const d = e.target.closest('[data-del]');
  if (r) await window.api.updateNote(r.dataset.restore, { archived: false });
  if (d) {
    const n = notes.find(x => x.id === d.dataset.del);
    if (confirm(`彻底删除“${n ? n.title || '便签' : ''}”？删除前会自动备份一份，可以在 设置 → 数据与备份 里恢复。`)) { await window.api.backupNow(); await window.api.deleteNote(d.dataset.del); }
  }
});

// 打字时边缘窗口每半秒保存一次：这里合并成一次重画，窗口在后台时先不画
let renderTimer = 0, dirty = false;
function scheduleRender() {
  dirty = true;
  if (document.hidden) return;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => { dirty = false; const y = document.querySelector('main').scrollTop; render(); document.querySelector('main').scrollTop = y; }, 150);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && dirty) scheduleRender(); });
window.api.on('notes:changed', (l) => { notes = l; scheduleRender(); });
window.api.on('manager:tab', (t) => setTab(t || 'notes'));
document.addEventListener('keydown', (e) => { if (e.ctrlKey && (e.key === 'f' || e.key === 'k')) { e.preventDefault(); $('#q').focus(); } if (e.key === 'Escape') window.api.closeWindow(); });
(async () => { const d = await window.api.init(); notes = d.notes; imgBase = d.imgBase; render(); })();
