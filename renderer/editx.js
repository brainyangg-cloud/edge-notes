'use strict';
/*
 * 编辑交互（1.1）：
 * - 选中文字 → 上方浮出格式条（加粗、斜体、下划线、删除线、颜色、高亮、链接、字号）
 * - 行首或空格后打 “/” → 插入菜单（清单、项目符号、编号、小标题、图片、提醒、分隔线、今天日期），可接着打字筛选
 * - 鼠标停在一行上，左边出现把手，按住拖动整行换位置；也可以 Alt + ↑ / ↓
 */
(function () {
  const selBar = document.getElementById('selBar');
  const slash = document.getElementById('slash');
  const handle = document.getElementById('lineHandle');
  const dropLine = document.getElementById('dropLine');
  const linkIn = document.getElementById('linkIn');
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 相对便签面板的坐标
  function rel(r) {
    const pr = panel.getBoundingClientRect();
    return { left: r.left - pr.left, top: r.top - pr.top, right: r.right - pr.left, bottom: r.bottom - pr.top, width: r.width, height: r.height, pw: pr.width, ph: pr.height };
  }

  // ---------------- 选中浮出的格式条 ----------------
  let mouseSelecting = false;
  function selRange() {
    const s = getSelection();
    if (!s.rangeCount || s.isCollapsed) return null;
    const r = s.getRangeAt(0);
    if (!editor.contains(r.commonAncestorContainer)) return null;
    if (!r.toString().trim()) return null;
    return r;
  }
  function placeSelBar() {
    if (selBar.classList.contains('linking')) return;
    const r = state === 'open' && document.activeElement === editor && !mouseSelecting && !slashOpen() ? selRange() : null;
    if (!r) { selBar.classList.remove('show'); return; }
    const rects = r.getClientRects();
    const first = rel(rects.length ? rects[0] : r.getBoundingClientRect());
    const box = rel(r.getBoundingClientRect());
    const w = selBar.offsetWidth || 300, h = selBar.offsetHeight || 38;
    let left = Math.max(8, Math.min(box.pw - w - 8, first.left + Math.min(first.width, box.width) / 2 - w / 2));
    let top = first.top - h - 8;
    if (top < 8) top = box.bottom + 8;
    selBar.style.left = left + 'px';
    selBar.style.top = top + 'px';
    ['bold', 'italic', 'underline', 'strikeThrough'].forEach(c => {
      let on = false;
      try { on = document.queryCommandState(c); } catch (e) { /* ignore */ }
      const b = selBar.querySelector(`[data-cmd="${c}"]`);
      if (b) b.classList.toggle('on', on);
    });
    selBar.classList.add('show');
  }
  let selRaf = 0;
  const schedule = () => { cancelAnimationFrame(selRaf); selRaf = requestAnimationFrame(placeSelBar); };
  document.addEventListener('selectionchange', schedule);
  editor.addEventListener('mousedown', (e) => { if (e.button === 0) { mouseSelecting = true; selBar.classList.remove('show'); } });
  document.addEventListener('mouseup', () => { if (mouseSelecting) { mouseSelecting = false; setTimeout(schedule, 0); } });
  editor.addEventListener('blur', () => setTimeout(() => { if (!selBar.contains(document.activeElement)) selBar.classList.remove('show'); }, 0));
  editor.addEventListener('scroll', () => { if (selBar.classList.contains('show')) schedule(); });

  selBar.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  selBar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.cmd) { exec(b.dataset.cmd); schedule(); }
    else if (b.dataset.pick) openColorMenu(b, b.dataset.pick === 'hl');
    else if (b.dataset.act === 'size') {
      const r = b.getBoundingClientRect();
      const sizes = [12, 13, 14, 15, 16, 18, 20, 24, 28, 32];
      showMenu(sizes.map(px => `<button class="mi" data-px="${px}" style="font-size:${Math.min(px, 22)}px">${px}</button>`).join(''), settings.dock === 'left' ? r.left : r.right, r.bottom + 4);
      menu.onmousedown = (ev) => ev.preventDefault();
      menu.onclick = (ev) => { const x = ev.target.closest('[data-px]'); if (!x) return; hideMenu(); menu.onmousedown = null; applyFontSize(Number(x.dataset.px)); schedule(); };
    } else if (b.dataset.act === 'link') {
      const a = selLink();
      selBar.classList.add('linking');
      linkIn.value = a ? a.getAttribute('href') : '';
      setTimeout(() => { linkIn.focus(); linkIn.select(); }, 0);
    }
  });
  function selLink() {
    const s = getSelection();
    let n = s.anchorNode;
    if (n && n.nodeType === 3) n = n.parentElement;
    return n && n.closest ? n.closest('#editor a[href]') : null;
  }
  function endLink(apply) {
    const raw = linkIn.value.trim();
    selBar.classList.remove('linking');
    restoreRange();
    if (apply) {
      if (!raw) document.execCommand('unlink');
      else {
        const url = /^(https?:|mailto:)/i.test(raw) ? raw : 'https://' + raw;
        document.execCommand('createLink', false, url);
        editor.querySelectorAll(`a[href="${CSS.escape(url)}"]`).forEach(a => { a.title = 'Ctrl + 点击用浏览器打开'; a.rel = 'noreferrer'; a.target = '_blank'; });
      }
      scheduleSave();
    }
    schedule();
  }
  linkIn.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); endLink(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endLink(false); }
  });
  linkIn.addEventListener('blur', () => { if (selBar.classList.contains('linking')) { selBar.classList.remove('linking'); selBar.classList.remove('show'); } });

  // ---------------- “/” 插入菜单 ----------------
  const ICON = {
    task: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M8.5 12.5l2.3 2.3 4.7-5"/></svg>',
    ul: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="5" cy="7" r="1.3" fill="currentColor"/><circle cx="5" cy="12" r="1.3" fill="currentColor"/><circle cx="5" cy="17" r="1.3" fill="currentColor"/><path d="M10 7h10M10 12h10M10 17h10"/></svg>',
    ol: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M10 7h10M10 12h10M10 17h10M4 6l1.5-1v4M3.5 14.5c.5-1 2.5-1 2.5.3 0 1-2.5 1.7-2.5 2.7H6"/></svg>',
    img: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/></svg>',
    alarm: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="7"/><path d="M12 10v3l2 2M5 4l3 2M19 4l-3 2"/></svg>',
    hr: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M3 12h18"/></svg>',
    date: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>'
  };
  const ITEMS = [
    { k: 'task', label: '清单', key: '[ ] 空格', ic: ICON.task, words: 'qingdan qd todo check rw renwu 待办 任务 勾选' },
    { k: 'ul', label: '项目符号', key: '- 空格', ic: ICON.ul, words: 'xiangmu fuhao xm list ul dian 列表 圆点' },
    { k: 'ol', label: '编号', key: '1. 空格', ic: ICON.ol, words: 'bianhao bh number ol shuzi 数字 序号' },
    { k: 'h3', label: '小标题', key: '', ic: 'H', words: 'biaoti bt title heading h 标题' },
    { k: 'img', label: '图片', key: 'Ctrl+V', ic: ICON.img, words: 'tupian tp image img pic zhaopian 照片 截图' },
    { k: 'alarm', label: '提醒', key: '', ic: ICON.alarm, words: 'tixing tx remind alarm naozhong 闹钟 时间' },
    { k: 'hr', label: '分隔线', key: '', ic: ICON.hr, words: 'fengexian fgx line hr xian 分割线' },
    { k: 'date', label: '今天日期', key: '', ic: ICON.date, words: 'riqi rq date jintian 今天 日期' }
  ];
  let sl = null; // { node, offset, items, i }
  function slashOpen() { return !!sl; }
  function closeSlash() { sl = null; slash.classList.remove('show'); }
  function slashQuery() {
    if (!sl) return null;
    const s = getSelection();
    if (!s.rangeCount || s.anchorNode !== sl.node || s.anchorOffset <= sl.offset) return null;
    const q = sl.node.textContent.slice(sl.offset + 1, s.anchorOffset);
    if (sl.node.textContent[sl.offset] !== '/' || /\s/.test(q) || q.length > 10) return null;
    return q;
  }
  function renderSlash() {
    const q = slashQuery();
    if (q === null) return closeSlash();
    const ql = q.toLowerCase();
    sl.items = ITEMS.filter(it => !ql || it.label.includes(q) || it.words.split(' ').some(w => w.startsWith(ql) || w.includes(q)));
    sl.i = Math.min(sl.i, Math.max(0, sl.items.length - 1));
    slash.innerHTML = `<div class="sh">${q ? '插入：' + esc(q) : '插入'}</div>` + (sl.items.length
      ? sl.items.map((it, i) => `<button class="si${i === sl.i ? ' on' : ''}" role="option" aria-selected="${i === sl.i}" data-i="${i}"><span class="ic">${it.ic}</span>${it.label}${it.key ? `<span class="k">${esc(it.key)}</span>` : ''}</button>`).join('')
      : '<div class="none">没有匹配的，按 Esc 关闭</div>');
    // 跟着光标：放在这一行下面，放不下就放上面
    const s = getSelection();
    const cr = s.getRangeAt(0).cloneRange();
    let rect = cr.getBoundingClientRect();
    if (!rect.height) { const b = currentBlock(); if (b && b.getBoundingClientRect) rect = b.getBoundingClientRect(); }
    const p = rel(rect);
    slash.classList.add('show');
    const h = slash.offsetHeight, w = slash.offsetWidth;
    let top = p.bottom + 6;
    if (top + h > p.ph - 8) top = Math.max(8, p.top - h - 6);
    slash.style.top = top + 'px';
    slash.style.left = Math.max(8, Math.min(p.pw - w - 8, p.left - 8)) + 'px';
  }
  editor.addEventListener('input', (e) => {
    if (e.inputType === 'insertText' && e.data === '/') {
      const s = getSelection();
      const node = s.anchorNode;
      if (!node || node.nodeType !== 3) return;
      const off = s.anchorOffset - 1;
      const prev = node.textContent[off - 1];
      // 行首或空格后面的 “/” 才弹（网址里的不弹）
      if (off === 0 ? !(node.previousSibling && node.previousSibling.nodeType === 3 && node.previousSibling.textContent && !/\s$/.test(node.previousSibling.textContent)) : /[\s\u00a0]/.test(prev)) {
        selBar.classList.remove('show');
        sl = { node, offset: off, items: ITEMS, i: 0 };
        renderSlash();
        return;
      }
    }
    if (sl) renderSlash();
  });
  editor.addEventListener('keydown', (e) => {
    if (!sl || e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!sl.items.length) return;
      sl.i = (sl.i + (e.key === 'ArrowDown' ? 1 : -1) + sl.items.length) % sl.items.length;
      renderSlash();
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      if (!sl.items.length) { closeSlash(); return; }
      e.preventDefault(); e.stopImmediatePropagation();
      choose(sl.items[sl.i]);
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopImmediatePropagation();
      closeSlash();
    }
  }, true);
  editor.addEventListener('blur', () => setTimeout(() => { if (!slash.matches(':hover')) closeSlash(); }, 100));
  document.addEventListener('selectionchange', () => { if (sl && slashQuery() === null) closeSlash(); });
  slash.addEventListener('mousedown', (e) => e.preventDefault());
  slash.addEventListener('mousemove', (e) => { const b = e.target.closest('.si'); if (b && sl && Number(b.dataset.i) !== sl.i) { sl.i = Number(b.dataset.i); slash.querySelectorAll('.si').forEach((x, i) => x.classList.toggle('on', i === sl.i)); } });
  slash.addEventListener('click', (e) => { const b = e.target.closest('.si'); if (b && sl) choose(sl.items[Number(b.dataset.i)]); });

  function choose(it) {
    const s = getSelection();
    // 先把 “/查询词” 删掉
    const r = document.createRange();
    r.setStart(sl.node, sl.offset);
    r.setEnd(sl.node, Math.min(sl.node.length, s.anchorNode === sl.node ? s.anchorOffset : sl.offset + 1));
    closeSlash();
    s.removeAllRanges(); s.addRange(r);
    document.execCommand('delete');
    const b = currentBlock();
    if (b && b.nodeType === 1 && !b.textContent && !b.querySelector('br,img')) b.appendChild(document.createElement('br'));
    if (it.k === 'task') { const blk = currentBlock(); if (!(blk && blk.classList && blk.classList.contains('task'))) toggleTask(); }
    else if (it.k === 'ul') exec('insertUnorderedList');
    else if (it.k === 'ol') exec('insertOrderedList');
    else if (it.k === 'h3') {
      const blk = currentBlock();
      document.execCommand('formatBlock', false, blk && blk.tagName === 'H3' ? 'div' : 'h3');
    } else if (it.k === 'img') $('#file').click();
    else if (it.k === 'alarm') openAlarm();
    else if (it.k === 'hr') {
      const blk = currentBlock();
      const hr = document.createElement('hr');
      const nd = document.createElement('div'); nd.appendChild(document.createElement('br'));
      if (blk && !blk.textContent.trim() && !blk.querySelector('img')) { blk.replaceWith(hr); hr.after(nd); }
      else if (blk) { blk.after(hr); hr.after(nd); }
      else { editor.append(hr, nd); }
      const rr = document.createRange(); rr.setStart(nd, 0); rr.collapse(true);
      s.removeAllRanges(); s.addRange(rr);
    } else if (it.k === 'date') {
      const d = new Date();
      document.execCommand('insertText', false, `${d.getMonth() + 1}月${d.getDate()}日 ${['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]} `);
    }
    scheduleSave();
    updateBlank();
  }

  // ---------------- 拖动整行换位置 ----------------
  let hoverBlock = null, lineDrag = null;
  function topBlocks() { return [...editor.children].filter(c => !(c.tagName === 'IMG' && c.dataset.mode === 'free')); }
  function showHandle(b) {
    hoverBlock = b;
    const er = rel(editor.getBoundingClientRect());
    const br = rel(b.getBoundingClientRect());
    const lh = Math.min(br.height, parseFloat(getComputedStyle(b).lineHeight) || 26);
    const top = br.top + lh / 2 - 12;
    if (top < er.top - 6 || top > er.bottom - 12) { handle.classList.remove('show'); return; }
    handle.style.top = top + 'px';
    handle.style.left = (er.left - 22) + 'px';
    handle.classList.add('show');
  }
  editor.addEventListener('mousemove', (e) => {
    if (lineDrag || e.buttons || imgDragging) return;
    const b = blockOf(e.target);
    if (!b || b.nodeType !== 1 || (b.tagName === 'IMG' && b.dataset.mode === 'free') || topBlocks().length < 2) { handle.classList.remove('show'); hoverBlock = null; return; }
    if (b !== hoverBlock || !handle.classList.contains('show')) showHandle(b);
  });
  panel.addEventListener('mouseleave', () => { if (!lineDrag) handle.classList.remove('show'); });
  editor.addEventListener('keydown', () => { if (!lineDrag) handle.classList.remove('show'); });
  editor.addEventListener('scroll', () => { if (!lineDrag) handle.classList.remove('show'); });
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !hoverBlock) return;
    e.preventDefault();
    lineDrag = { el: hoverBlock, idx: -1 };
    imgDragging = true; // 拖动期间不切换鼠标穿透
    hoverBlock.classList.add('lifting');
    handle.classList.add('grab');
    document.body.style.cursor = 'grabbing';
  });
  document.addEventListener('mousemove', (e) => {
    if (!lineDrag) return;
    const blocks = topBlocks().filter(b => b !== lineDrag.el);
    let idx = blocks.length;
    for (let i = 0; i < blocks.length; i++) {
      const r = blocks[i].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) { idx = i; break; }
    }
    lineDrag.idx = idx;
    const er = rel(editor.getBoundingClientRect());
    let y;
    if (!blocks.length) y = er.top;
    else if (idx < blocks.length) y = rel(blocks[idx].getBoundingClientRect()).top - 2;
    else y = rel(blocks[blocks.length - 1].getBoundingClientRect()).bottom;
    dropLine.style.left = (er.left) + 'px';
    dropLine.style.width = (er.width - 12) + 'px';
    dropLine.style.top = Math.max(er.top, Math.min(er.bottom - 3, y)) + 'px';
    dropLine.style.display = 'block';
    // 拖到边上自动滚
    const ebr = editor.getBoundingClientRect();
    if (e.clientY < ebr.top + 20) editor.scrollTop -= 8;
    else if (e.clientY > ebr.bottom - 20) editor.scrollTop += 8;
  });
  document.addEventListener('mouseup', () => {
    if (!lineDrag) return;
    const d = lineDrag;
    lineDrag = null;
    imgDragging = false;
    dropLine.style.display = 'none';
    handle.classList.remove('grab', 'show');
    document.body.style.cursor = '';
    d.el.classList.remove('lifting');
    if (!d.el.className) d.el.removeAttribute('class');
    if (d.idx < 0) return;
    moveBlock(d.el, d.idx);
  });
  function moveBlock(el, idx) {
    const blocks = topBlocks().filter(b => b !== el);
    const before = blocks[idx];
    const firstRect = el.getBoundingClientRect();
    if (before) { if (before.previousElementSibling === el) return; before.before(el); }
    else { if (el === topBlocks()[topBlocks().length - 1]) return; blocks.length ? blocks[blocks.length - 1].after(el) : editor.appendChild(el); }
    // 落下时从原位置滑过去（160ms）
    if (!reduce()) {
      const dy = firstRect.top - el.getBoundingClientRect().top;
      el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 160, easing: 'cubic-bezier(.2,.9,.3,1)' });
    }
    scheduleSave();
    const n = byId(openId);
    if (n) renderChips(n);
  }
  // Alt + ↑ / ↓：把光标所在的行上下移动
  editor.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    const b = currentBlock();
    if (!b) return;
    e.preventDefault();
    const blocks = topBlocks();
    const i = blocks.indexOf(b);
    const keep = saveSel();
    if (e.key === 'ArrowUp' && i > 0) moveBlock(b, i - 1);
    else if (e.key === 'ArrowDown' && i < blocks.length - 1) moveBlock(b, i + 1);
    restoreSel(keep);
  });

  window.EX = {
    hideAll() { closeSlash(); selBar.classList.remove('show', 'linking'); handle.classList.remove('show'); dropLine.style.display = 'none'; },
    isSlashOpen: slashOpen
  };
})();
