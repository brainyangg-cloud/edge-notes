'use strict';
/* Shared helpers for all renderer pages. Exposed as window.EN. */
(function () {
  const COLORS = ['yellow', 'green', 'blue', 'pink', 'purple', 'gray'];
  const COLOR_NAMES = { yellow: '黄', green: '绿', blue: '蓝', pink: '粉', purple: '紫', gray: '灰' };
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const pad = (n) => String(n).padStart(2, '0');

  function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }

  function fmtTime(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const days = Math.round((startOfDay(d) - startOfDay(new Date())) / 86400000);
    const hm = `${d.getHours()}:${pad(d.getMinutes())}`;
    if (days === 0) return `今天 ${hm}`;
    if (days === 1) return `明天 ${hm}`;
    if (days === 2) return `后天 ${hm}`;
    if (days === -1) return `昨天 ${hm}`;
    if (days > 0 && days < 7) return `${WEEK[d.getDay()]} ${hm}`;
    return `${d.getMonth() + 1}/${d.getDate()} ${WEEK[d.getDay()]} ${hm}`;
  }
  function fmtAgo(ms) {
    const s = (Date.now() - ms) / 1000;
    if (s < 60) return '刚刚';
    if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
    if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
    const d = Math.floor(s / 86400);
    if (d === 1) return '昨天';
    if (d < 7) return `${d} 天前`;
    const x = new Date(ms);
    return `${x.getMonth() + 1}/${x.getDate()}`;
  }
  function toLocalInput(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  const CN_NUM = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  function cnToNum(s) {
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    if (s === '十') return 10;
    if (s.startsWith('十')) return 10 + (CN_NUM[s[1]] || 0);
    if (s.includes('十')) { const [a, b] = s.split('十'); return (CN_NUM[a] || 0) * 10 + (CN_NUM[b] || 0); }
    return CN_NUM[s] ?? NaN;
  }

  /**
   * Find a reminder time in Chinese free text.
   * Returns { at: ms, match: string } or null.
   * Handles: 10分钟后 / 2小时后 / 半小时后 / 今天|明天|后天|今晚|明早|明晚|下周一 + 上午|下午|晚上 + 3点(半|15分) | 15:30
   */
  function parseTime(text, now = new Date()) {
    const N = '(\\d{1,3}|[一二两三四五六七八九十]{1,3})';
    let m = text.match(new RegExp(`${N}\\s*分钟(?:之)?后`));
    if (m) return { at: now.getTime() + cnToNum(m[1]) * 60000, match: m[0] };
    m = text.match(/半(?:个)?小时(?:之)?后/);
    if (m) return { at: now.getTime() + 30 * 60000, match: m[0] };
    m = text.match(new RegExp(`${N}\\s*(?:个)?小时(?:之)?后`));
    if (m) return { at: now.getTime() + cnToNum(m[1]) * 3600000, match: m[0] };

    const dayRe = /(今天|今晚|今早|明天|明早|明晚|后天|下?周[一二三四五六日天])/;
    const timeRe = new RegExp(`(上午|早上|中午|下午|傍晚|晚上)?\\s*(?:(\\d{1,2})[:：](\\d{2})|${N}\\s*点\\s*(半|${N}\\s*分?)?)`);
    const dm = text.match(dayRe);
    const tm = text.match(timeRe);
    if (!dm && !tm) return null;

    const d = new Date(now);
    let defaultHour = 9;
    if (dm) {
      const w = dm[1];
      if (w.startsWith('明')) d.setDate(d.getDate() + 1);
      else if (w === '后天') d.setDate(d.getDate() + 2);
      else if (w.includes('周')) {
        const target = '日一二三四五六'.indexOf(w.slice(-1) === '天' ? '日' : w.slice(-1));
        const cur = d.getDay();
        let add;
        if (w.startsWith('下')) add = (((8 - cur) % 7) || 7) + (target + 6) % 7; // next week's Monday + offset
        else add = (target - cur + 7) % 7;
        d.setDate(d.getDate() + add);
      }
      if (/晚/.test(w)) defaultHour = 20;
    }
    let h = defaultHour, min = 0;
    if (tm) {
      if (tm[2]) { h = parseInt(tm[2], 10); min = parseInt(tm[3], 10); }
      else {
        h = cnToNum(tm[4]);
        if (tm[5] === '半') min = 30;
        else if (tm[6]) min = cnToNum(tm[6]);
      }
      const period = tm[1] || (dm && /晚/.test(dm[1]) ? '晚上' : '');
      if (/下午|傍晚|晚上/.test(period) && h < 12) h += 12;
      if (period === '中午' && h < 6) h += 12;
      if (isNaN(h) || h > 23 || isNaN(min) || min > 59) return null;
    }
    d.setHours(h, min, 0, 0);
    if (!dm && d.getTime() <= now.getTime()) {
      // bare time already passed: if it could be PM, use that, else tomorrow
      if (!tm[1] && h < 12 && h + 12 > now.getHours()) d.setHours(h + 12);
      else d.setDate(d.getDate() + 1);
    }
    if (dm && /^周/.test(dm[1]) && d.getTime() <= now.getTime()) d.setDate(d.getDate() + 7);
    if (d.getTime() <= now.getTime()) return null;
    const match = [dm && dm[0], tm && tm[0]].filter(Boolean).join(' ');
    return { at: d.getTime(), match };
  }

  /**
   * 提醒弹窗里直接打字：在 parseTime 基础上再认“每天 / 工作日 / 每周 / 每月”、“12月31日 / 12/31”、“3天后”。
   * 返回 { at, repeat? } 或 null。
   */
  function parseWhen(text, now = new Date()) {
    let t = String(text || '').trim().replace(/\s+/g, ' ');
    if (!t) return null;
    let repeat = null;
    if (/每天|每日|天天/.test(t)) repeat = 'daily';
    else if (/工作日|每个?工作日/.test(t)) repeat = 'weekdays';
    else if (/每个?(周|星期|礼拜)/.test(t)) repeat = 'weekly';
    else if (/每个?月/.test(t)) repeat = 'monthly';
    let monthDay = 0;
    const md = t.match(/每个?月\s*(\d{1,2})\s*[日号]/);
    if (md) monthDay = parseInt(md[1], 10);
    t = t.replace(/每个?工作日|工作日|每天|每日|天天|每个?月(?:\s*\d{1,2}\s*[日号])?/g, ' ').replace(/每个?(?:星期|礼拜|周)/g, '周').replace(/星期|礼拜/g, '周').trim();
    if (repeat === 'monthly' || repeat === 'daily' || repeat === 'weekdays') {
      // “每天 8 点”就是早上 8 点：按字面时间算，今天过了就从明天开始
      const day0 = startOfDay(now);
      if (repeat === 'monthly' && monthDay) day0.setDate(Math.min(monthDay, 28));
      const r = parseTime(t || '9点', day0);
      const d = new Date(r ? r.at : day0.setHours(9, 0, 0, 0));
      if (!r && t) return null;
      if (repeat === 'monthly') { while (d.getTime() <= now.getTime()) d.setMonth(d.getMonth() + 1); }
      else while (d.getTime() <= now.getTime() || (repeat === 'weekdays' && (d.getDay() === 0 || d.getDay() === 6))) d.setDate(d.getDate() + 1);
      return { at: d.getTime(), repeat };
    }
    const N = '(\\d{1,3}|[一二两三四五六七八九十]{1,3})';
    let m = t.match(new RegExp(`${N}\\s*天(?:之)?后`));
    if (m) { const d = new Date(now.getTime() + cnToNum(m[1]) * 86400000); const r = parseTime(t.replace(m[0], ''), startOfDay(d)); return { at: r ? r.at : d.getTime(), repeat }; }
    // 具体日期：12月31日 / 12月31号 / 12/31
    m = t.match(/(\d{1,2})\s*(?:月\s*(\d{1,2})\s*[日号]?|\/\s*(\d{1,2}))/);
    if (m) {
      const mon = parseInt(m[1], 10) - 1, day = parseInt(m[2] || m[3], 10);
      if (mon < 0 || mon > 11 || day < 1 || day > 31) return null;
      const base = new Date(now.getFullYear(), mon, day);
      const rest = t.replace(m[0], ' ').replace(/周[一二三四五六日天]/, ' ');
      const r = parseTime(rest, base);
      const d = new Date(base);
      if (r) d.setTime(r.at); else d.setHours(9, 0, 0, 0);
      if (d.getTime() <= now.getTime()) d.setFullYear(d.getFullYear() + 1);
      return { at: d.getTime(), repeat };
    }
    const r = parseTime(t, now);
    if (!r) return null;
    // 只写了时间、没被认出的多余文字太多：不算
    const left = t.replace(r.match.replace(/ /g, ''), '').replace(r.match, '').replace(/[\s,，。、提醒我的在到时候开会]/g, '');
    if (left.length > 6) return null;
    return { at: r.at, repeat };
  }
  // 放回输入框里的写法（能被 parseWhen 再读回来）
  function whenText(ms) {
    const d = new Date(ms);
    const days = Math.round((startOfDay(d) - startOfDay(new Date())) / 86400000);
    if (days >= 0 && days < 7) return fmtTime(ms);
    return `${d.getMonth() + 1}月${d.getDate()}日 ${d.getHours()}:${pad(d.getMinutes())}`;
  }
  function fullTime(ms) {
    const d = new Date(ms);
    const days = Math.round((startOfDay(d) - startOfDay(new Date())) / 86400000);
    const rel = days === 0 ? '今天' : days === 1 ? '明天' : days === 2 ? '后天' : '';
    return `${rel ? rel + '（' : ''}${d.getMonth() + 1}月${d.getDate()}日 ${WEEK[d.getDay()]}${rel ? '）' : ''} ${d.getHours()}:${pad(d.getMinutes())}`;
  }
  function fromNow(ms) {
    const s = Math.round((ms - Date.now()) / 60000);
    if (s < 1) return '马上';
    if (s < 60) return `${s} 分钟后`;
    if (s < 1440) { const h = Math.floor(s / 60), mm = s % 60; return `${h} 小时${mm ? ' ' + mm + ' 分钟' : ''}后`; }
    return `${Math.round(s / 1440)} 天后`;
  }
  // 到点后的“稍后”：10 分钟 / 1 小时 / 今晚（太晚了就换成明天中午）/ 明早
  function snoozeOptions(now = new Date()) {
    const late = now.getHours() * 60 + now.getMinutes() >= 19 * 60 + 30;
    return [
      { k: '10m', label: '10 分钟' },
      { k: '1h', label: '1 小时' },
      late ? { k: 'noon', label: '明天中午' } : { k: 'eve', label: '今晚 8 点' },
      { k: 'am', label: '明早 9 点' }
    ];
  }
  function snoozeAt(kind, now = new Date()) {
    const d = new Date(now);
    if (kind === '1h') return now.getTime() + 3600000;
    if (kind === 'eve') { d.setHours(20, 0, 0, 0); return d > now ? d.getTime() : now.getTime() + 3600000; }
    if (kind === 'noon') { d.setDate(d.getDate() + 1); d.setHours(12, 0, 0, 0); return d.getTime(); }
    if (kind === 'am') { d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.getTime(); }
    return now.getTime() + 10 * 60000;
  }

  function quickPicks(now = new Date()) {
    const at = (fn) => { const d = new Date(now); fn(d); return d.getTime(); };
    const evening = at(d => { d.setHours(18, 0, 0, 0); if (d <= now) d.setDate(d.getDate() + 1); });
    return [
      { label: '20 分钟后', at: now.getTime() + 20 * 60000 },
      { label: '1 小时后', at: now.getTime() + 3600000 },
      { label: fmtTime(evening), at: evening },
      { label: '明早 9:00', at: at(d => { d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); }) },
      { label: '下周一 9:00', at: at(d => { const add = ((8 - d.getDay()) % 7) || 7; d.setDate(d.getDate() + add); d.setHours(9, 0, 0, 0); }) }
    ];
  }

  function textOf(html) {
    const div = document.createElement('div');
    div.innerHTML = html || '';
    div.querySelectorAll('img').forEach(i => i.replaceWith('[图片]'));
    div.querySelectorAll('div,p,br').forEach(b => b.append('\n'));
    return div.textContent.replace(/\n{2,}/g, '\n').trim();
  }
  function stats(note) {
    const h = note.html || '';
    const imgs = (h.match(/<img/g) || []).length;
    const tasks = (h.match(/class="task"/g) || []).length;
    const done = (h.match(/class="task"[^>]*data-done="1"/g) || []).length;
    return { imgs, tasks, done };
  }
  function firstImage(note) {
    const m = (note.html || '').match(/data-img="([^"]+)"/);
    return m ? m[1] : null;
  }
  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fixImages(root, imgBase) {
    root.querySelectorAll('img[data-img]').forEach(img => { img.src = imgBase + encodeURIComponent(img.dataset.img); img.draggable = false; });
  }
  function applyTheme() { /* theme is driven by nativeTheme → prefers-color-scheme */ }

  window.EN = { COLORS, COLOR_NAMES, fmtTime, fmtAgo, toLocalInput, parseTime, parseWhen, whenText, fullTime, fromNow, snoozeOptions, snoozeAt, quickPicks, textOf, stats, firstImage, esc, fixImages, applyTheme, pad };
})();
