'use strict';
/*
 * 边缘便签端到端测试：用 Playwright 启动真正的 Electron 程序（假数据目录，不碰真实便签）。
 *   npm test            （Linux 需要 xvfb：xvfb-run -a node test/run.cjs）
 *   node test/run.cjs core images editing safety   只跑其中几组
 * 截图放在 test/.out/。需要能 require('playwright')。
 */
const { _electron: electron } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, '.out');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-notes-test-'));
fs.mkdirSync(OUT, { recursive: true });
const ELECTRON = require(path.join(ROOT, 'node_modules', 'electron'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const WALL = 'radial-gradient(ellipse 900px 600px at 30% 40%, #4f8fd6 0%, transparent 70%), #0e2a4a';

let fails = 0, passes = 0;
const errors = [];
function check(name, ok, extra = '') {
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
  ok ? passes++ : fails++;
}

// ---------- helpers ----------
const now = Date.now();
function note(id, title, color, order, extra = {}) {
  return Object.assign({ id, title, color, order, createdAt: now, updatedAt: now, html: '<div>内容</div>', remindAt: null, repeat: 'none', remindMode: 'notify', due: false, pinned: false, archived: false }, extra);
}
function makeData(name, { notes, settings, files } = {}) {
  const dir = path.join(TMP, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
  if (settings !== null) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(Object.assign({ welcomed: true, autostart: false, autoUpdate: false }, settings || {})));
  if (notes) fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify(notes));
  for (const [f, c] of Object.entries(files || {})) fs.writeFileSync(path.join(dir, f), c);
  return dir;
}
async function launch(dir) {
  const app = await electron.launch({ executablePath: ELECTRON, args: [ROOT, '--no-sandbox'], env: Object.assign({}, process.env, { EDGE_NOTES_DATA: dir, EDGE_NOTES_TEST: '1' }) });
  await sleep(2200);
  for (const w of app.windows()) watch(w);
  app.on('window', watch);
  return app;
}
function watch(w) {
  const name = () => { try { return path.basename(new URL(w.url()).pathname); } catch { return '?'; } };
  w.on('pageerror', e => errors.push(`[${name()}] ${e.message}`));
  w.on('console', m => { if (m.type() === 'error') errors.push(`[${name()}] ${m.text()}`); });
}
const win = (app, file) => app.windows().find(w => w.url().includes(file));
async function waitWin(app, file, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const w = win(app, file); if (w) { await w.waitForLoadState(); return w; } await sleep(100); }
  throw new Error('window not found: ' + file);
}
async function prep(edge) {
  await edge.emulateMedia({ colorScheme: 'no-override' });
  await edge.evaluate((w) => { document.documentElement.style.background = w; }, WALL);
}
async function hover(edge) {
  await edge.mouse.move(300, 980);
  await sleep(800);
  const sb = await edge.locator('#strip').boundingBox();
  await edge.mouse.move(sb.x + 4, sb.y + sb.height / 2);
  await sleep(700);
}
async function openFirst(edge) { await hover(edge); await edge.locator('.tab[data-id]').first().click(); await sleep(500); }
const notesOf = (edge) => edge.evaluate(async () => (await window.api.init()).notes);
const select = (edge, fn) => edge.evaluate(fn);

// ---------- groups ----------
const groups = {};

groups.core = async () => {
  const dir = makeData('core', { settings: null });
  const app = await launch(dir);
  const edge = win(app, 'edge.html'), welcome = win(app, 'welcome.html');
  check('首次运行：弹出欢迎窗口', !!welcome);
  check('首次运行：放了一张欢迎便签', (await notesOf(edge)).length === 1);
  await welcome.click('#go'); await sleep(500);
  await prep(edge);
  await edge.evaluate(async () => {
    const mk = (t, c, html) => window.api.createNote({ title: t, color: c, html });
    await mk('周五交报价单', 'yellow', '<div>王总要新版折扣表。</div>');
    await mk('购物清单', 'green', '<div class="task" data-done="1"><span class="cb" contenteditable="false"></span>牛奶</div>');
    await mk('会议纪要', 'pink', '<div>首页改版延后一周</div>');
    await mk('灵感', 'purple', '<div>设置页加个搜索框</div>');
    await mk('快递单号', 'blue', '<div>SF 1402 8833 2071</div>');
  });
  await sleep(300);
  await hover(edge);
  check('鼠标移到细条 → 展开标签', (await edge.evaluate(() => document.body.className)).includes('st-fan'));
  check('标签显示竖排标题', (await edge.locator('.tab[data-id] .lbl i').count()) > 10);
  check('标签最多显示 4 个字', (await edge.locator('.tab[data-id]').first().locator('.lbl i').count()) <= 4);
  check('超过 5 张：显示翻页滚动条', await edge.locator('#pager.on').count() === 1);
  const tabOrder = () => edge.$$eval('.tab[data-id]:not(.gone)', els => els.sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top)).map(e => e.dataset.id));
  const firstIds = await tabOrder();
  await edge.locator('.tab[data-id]').nth(2).hover(); await edge.mouse.wheel(0, 120); await sleep(500);
  const pagedIds = await tabOrder();
  check('在标签上滚滚轮 → 翻到后面的便签', pagedIds[0] === firstIds[1] && pagedIds.length === 5, (await edge.textContent('#pager .lbl')));
  await edge.mouse.wheel(0, -120); await sleep(500);
  check('往回滚 → 回到前面', (await tabOrder())[0] === firstIds[0]);
  // 展开时直接打字 = 搜索
  await edge.locator('.tab[data-id]').nth(0).hover(); await sleep(100);
  await edge.keyboard.type('SF'); await sleep(400);
  check('展开时直接打字 → 搜索，只留下搜到的标签', (await edge.locator('.tab[data-id]:not(.gone)').count()) === 1 && /1 张/.test(await edge.textContent('#qCount')));
  await edge.keyboard.press('Escape'); await sleep(400);
  check('Esc 清空搜索', (await edge.locator('.tab[data-id]:not(.gone)').count()) === 5 && (await edge.inputValue('#q')) === '');
  const shopTab = edge.locator('.tab[data-id]').filter({ hasText: '购' });
  await shopTab.hover(); await sleep(600);
  check('悬停标签 → 预览卡', await edge.locator('#preview.show').count() === 1);
  await edge.locator('#preview .pv-task').first().click(); await sleep(400);
  check('预览卡里直接勾清单', (await notesOf(edge)).find(n => n.title === '购物清单').html.includes('data-done="0"'));
  // 拖标签排序：其他标签让位
  const order0 = await edge.$$eval('.tab[data-id]:not(.gone)', els => els.sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top)).map(e => e.dataset.id));
  const t0 = await edge.locator(`.tab[data-id="${order0[0]}"]`).boundingBox();
  const t2 = await edge.locator(`.tab[data-id="${order0[2]}"]`).boundingBox();
  await edge.mouse.move(t0.x + 20, t0.y + 30); await edge.mouse.down();
  await edge.mouse.move(t0.x + 20, t2.y + 40, { steps: 8 }); await sleep(300);
  const moved1 = await edge.evaluate((id) => parseFloat(document.querySelector(`.tab[data-id="${id}"]`).style.top), order0[1]);
  check('拖标签：别的标签实时让位', moved1 < t0.y + 2, `${Math.round(moved1)} vs ${Math.round(t0.y)}`);
  await edge.mouse.up(); await sleep(500);
  const order1 = (await notesOf(edge)).filter(n => !n.archived).sort((a, b) => a.order - b.order).map(n => n.id);
  check('拖标签：松手后顺序变了', order1[2] === order0[0] && order1[0] === order0[1], JSON.stringify([order0.slice(0, 3), order1.slice(0, 3)]));
  await edge.screenshot({ path: path.join(OUT, 'core-fan.png') });
  await edge.locator('.tab[data-id]').first().click(); await sleep(500);
  check('点标签 → 打开便签', (await edge.evaluate(() => document.body.className)).includes('st-open'));
  await edge.click('#editor'); await edge.keyboard.press('Control+End'); await edge.keyboard.press('Enter');
  await edge.keyboard.press('Control+t'); await edge.keyboard.type('更新折扣表'); await edge.keyboard.press('Enter'); await edge.keyboard.type('发邮件');
  const png = fs.readFileSync(path.join(ROOT, 'assets', 'icon.png')).toString('base64');
  await edge.evaluate(async (b64) => {
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const dt = new DataTransfer(); dt.items.add(new File([bin], 'shot.png', { type: 'image/png' }));
    document.getElementById('editor').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, png);
  await sleep(1200);
  const html = await edge.evaluate(() => document.getElementById('editor').innerHTML);
  check('清单：Ctrl+T 后回车延续', (html.match(/class="task"/g) || []).length === 2);
  check('在清单行里粘贴截图：图片另起一行，不多出空清单', !/<div class="task"[^>]*>(?:(?!<\/div>).)*<img/.test(html));
  check('粘贴截图 → 存成文件插进便签', /data-img="[^"]+\.png"/.test(html) && fs.readdirSync(path.join(dir, 'images')).length === 1);
  await edge.screenshot({ path: path.join(OUT, 'core-open.png') });
  await edge.click('#bAlarm'); await sleep(200);
  check('提醒弹窗', await edge.locator('#alarmPop.show').count() === 1);
  await edge.click('#picks .q >> nth=0'); await edge.click('#alarmSave'); await sleep(300);
  const n0 = (await notesOf(edge)).find(n => n.title === '快递单号');
  check('设置提醒：20 分钟后', n0 && Math.abs(n0.remindAt - Date.now() - 20 * 60000) < 90000);
  await edge.click('#chipRow .chip.alarm'); await sleep(200);
  check('点提醒小签 → 直接改提醒', await edge.locator('#alarmPop.show').count() === 1);
  await edge.fill('#when', '明天下午3点'); await sleep(150);
  check('直接写“明天下午3点” → 下面显示会在几点提醒', /明天.*15:00/.test(await edge.textContent('#whenOut')), await edge.textContent('#whenOut'));
  await edge.press('#when', 'Enter'); await sleep(300);
  const n1 = new Date((await notesOf(edge)).find(n => n.title === '快递单号').remindAt);
  const tmr = new Date(); tmr.setDate(tmr.getDate() + 1);
  check('回车保存：明天 15:00', n1.getDate() === tmr.getDate() && n1.getHours() === 15 && n1.getMinutes() === 0, n1.toString());
  await edge.click('#bAlarm'); await sleep(150);
  await edge.fill('#when', '随便写写'); await sleep(100);
  check('看不懂的时间：提示换个说法', /没看懂/.test(await edge.textContent('#whenOut')));
  await edge.press('#when', 'Escape'); await sleep(150);
  check('Esc 关掉提醒弹窗', await edge.locator('#alarmPop.show').count() === 0);
  await edge.keyboard.press('Escape'); await edge.mouse.move(300, 980); await sleep(900);
  const id = await edge.evaluate(async () => { const n = (await window.api.init()).notes.find(x => x.title === '会议纪要'); await window.api.updateNote(n.id, { remindAt: Date.now() + 1000 }); return n.id; });
  await sleep(11500);
  const due = (await notesOf(edge)).find(n => n.id === id);
  check('到点：标成提醒到了 + 弹出提醒卡片', due.due && await edge.locator('#remindCard.show').count() === 1);
  check('到点：细条发光', await edge.locator('#strip.glow').count() === 1);
  check('到点卡片：稍后有 4 个选项', await edge.locator('#rcChips button').count() === 4);
  await edge.screenshot({ path: path.join(OUT, 'core-remind.png') });
  await edge.click('#rcChips [data-snooze="1h"]'); await sleep(400);
  const sn = (await notesOf(edge)).find(n => n.id === id);
  check('点“1 小时” → 一小时后再提醒', !sn.due && Math.abs(sn.snoozeAt - Date.now() - 3600000) < 60000);
  await hover(edge);
  await edge.locator('.tab[data-id]').nth(2).click({ button: 'right' }); await sleep(200);
  check('右键标签 → 菜单', await edge.locator('#menu .mi').count() >= 6);
  await edge.keyboard.press('Escape');
  await edge.evaluate(() => window.api.openCapture());
  const cap = await waitWin(app, 'capture.html');
  await cap.fill('#t', '明早9点给房东转账'); await sleep(150);
  check('快速记录：识别时间', /明天 9:00/.test(await cap.textContent('#hint')));
  await cap.press('#t', 'Enter'); await sleep(400);
  const cn = (await notesOf(edge)).find(n => n.title.startsWith('明早'));
  check('快速记录：建便签并设提醒', cn && new Date(cn.remindAt).getHours() === 9);
  await edge.evaluate(() => window.api.openManager('notes'));
  const mgr = await waitWin(app, 'manager.html'); await sleep(500);
  check('全部便签：每张一张卡片', (await mgr.locator('.card').count()) === (await notesOf(edge)).filter(n => !n.archived).length);
  await mgr.fill('#q', '房东'); await sleep(300);
  check('全部便签：搜索', (await mgr.locator('.card').count()) === 1);
  await mgr.fill('#q', ''); await sleep(300);
  await mgr.click('#navs [data-f="task"]'); await sleep(300);
  check('全部便签：左边“清单”筛选', (await mgr.locator('.card').count()) === (await notesOf(edge)).filter(n => !n.archived && /class="task"/.test(n.html)).length && (await mgr.locator('.card .prog').count()) >= 1);
  await mgr.click('#navs [data-f="all"]'); await sleep(300);
  await mgr.screenshot({ path: path.join(OUT, 'core-manager.png') });
  await edge.evaluate(() => window.api.openSettings());
  const st = await waitWin(app, 'settings.html'); await sleep(500);
  await st.screenshot({ path: path.join(OUT, 'core-settings.png') });
  check('设置窗口打开', (await st.locator('h1').count()) >= 5);
  const img = await edge.evaluate(async () => { const n = (await window.api.init()).notes.find(x => /data-img/.test(x.html)); return [n.id, n.html.match(/data-img="([^"]+)"/)[1]]; });
  await edge.evaluate(([a, b]) => window.api.openViewer(a, b), img);
  const v = await waitWin(app, 'viewer.html'); await sleep(800);
  check('看大图窗口', /1 \/ 1/.test(await v.textContent('#info')));
  await edge.evaluate(() => window.api.setSettings({ dock: 'left', theme: 'dark' })); await sleep(500);
  await prep(edge);
  await openFirst(edge);
  check('停靠左侧 + 深色模式', (await edge.evaluate(() => document.body.className)).includes('left') && await edge.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches));
  await edge.screenshot({ path: path.join(OUT, 'core-left-dark.png') });
  await app.close();
};

groups.images = async () => {
  fs.mkdirSync(path.join(TMP, 'img-src'), { recursive: true });
  const dir = makeData('images', { notes: [note('n1', '配色参考', 'blue', 0, { html: '<div>第一行文字，下面是一张图。</div><img data-img="pic.png" alt="图片"><div>图片下面的文字，用来看环绕和自由摆放的效果。这里多写一点字让它换行。</div><div>最后一行</div>' })] });
  fs.copyFileSync(path.join(ROOT, 'build', 'icon.png'), path.join(dir, 'images', 'pic.png'));
  const app = await launch(dir);
  const edge = win(app, 'edge.html'); await prep(edge);
  await openFirst(edge);
  const img = edge.locator('#editor img');
  await img.click(); await sleep(200);
  check('点图片 → 出现控制点和工具条', await edge.evaluate(() => getComputedStyle(document.getElementById('imgLayer')).display === 'block' && getComputedStyle(document.getElementById('imgBar')).display === 'flex'));
  const se = await edge.locator('.ih[data-dir=se]').boundingBox();
  await edge.mouse.move(se.x + 5, se.y + 5); await edge.mouse.down(); await edge.mouse.move(se.x - 160, se.y - 60, { steps: 8 }); await edge.mouse.up(); await sleep(200);
  let r = await img.boundingBox();
  check('拖角：等比缩放', Math.abs(r.width / r.height - 1) < 0.02 && r.width < 300, `${Math.round(r.width)}×${Math.round(r.height)}`);
  await edge.click('#imgBar [data-align=wrap-left]');
  const e1 = await edge.locator('.ih[data-dir=e]').boundingBox();
  await edge.mouse.move(e1.x + 5, e1.y + 5); await edge.mouse.down(); await edge.mouse.move(e1.x + 45, e1.y + 5, { steps: 5 }); await edge.mouse.up(); await sleep(200);
  const r2 = await img.boundingBox();
  check('拖边：单向拉伸', r2.width > r.width + 30 && Math.abs(r2.height - r.height) < 2);
  const bx = await edge.locator('#imgBox').boundingBox();
  await edge.mouse.move(bx.x + bx.width / 2, bx.y + bx.height / 2); await edge.mouse.down(); await edge.mouse.move(bx.x + bx.width / 2 + 120, bx.y + bx.height / 2 + 100, { steps: 10 }); await edge.mouse.up(); await sleep(700);
  check('拖图片 → 自由摆放', await img.evaluate(i => i.dataset.mode === 'free' && !!i.style.left));
  await edge.keyboard.press('Shift+ArrowDown'); await sleep(700);
  const saved = (await notesOf(edge))[0].html;
  check('大小和位置随便签保存', /data-mode="free"/.test(saved) && /width: \d+px/.test(saved));
  await edge.screenshot({ path: path.join(OUT, 'images-free.png') });
  await edge.keyboard.press('Delete'); await sleep(200);
  check('Delete 删除图片', await edge.locator('#editor img').count() === 0);
  await app.close();
};

groups.editing = async () => {
  const dir = makeData('editing', { notes: [note('a', '账台', 'blue', 0), note('b', 'APP', 'green', 1), note('c', '代办', 'yellow', 2)] });
  const app = await launch(dir);
  const edge = win(app, 'edge.html'); await prep(edge);
  await app.evaluate(({ shell }) => { global.__opened = []; shell.openExternal = (u) => { global.__opened.push(u); return Promise.resolve(); }; });
  await hover(edge);
  const before = await edge.locator('.tab[data-id]').count();
  await edge.click('#addBtn'); await sleep(1200);
  check('新建只多一个标签', (await edge.locator('.tab[data-id]').count()) === before + 1);
  const gap = await select(edge, () => { const p = document.getElementById('panel').getBoundingClientRect(); const t = document.querySelector('.tab.active').getBoundingClientRect(); return Math.round(t.left - p.right); });
  check('便签贴着标签，没有间隙', Math.abs(gap) <= 1, `gap=${gap}`);
  // 打字保存时标签不重建
  const tabRef = await edge.evaluateHandle(() => document.querySelector('.tab[data-id]'));
  await edge.click('#editor');
  await edge.keyboard.type('第一行'); await edge.keyboard.press('Enter'); await edge.keyboard.type('第二行'); await edge.keyboard.press('Enter'); await edge.keyboard.type('第三行');
  await sleep(900);
  check('打字保存时不重画整排标签', await tabRef.evaluate(t => t.isConnected));
  let lines = await edge.$$eval('#editor > *', els => els.map(e => e.textContent));
  check('回车在当前行后换行', JSON.stringify(lines) === '["第一行","第二行","第三行"]', JSON.stringify(lines));
  await edge.keyboard.press('Home'); await edge.keyboard.press('ArrowRight'); await edge.keyboard.press('Enter'); await edge.keyboard.type('X');
  lines = await edge.$$eval('#editor > *', els => els.map(e => e.textContent));
  check('行中间回车拆成两行', JSON.stringify(lines) === '["第一行","第二行","第","X三行"]', JSON.stringify(lines));
  await edge.keyboard.press('Control+a'); await edge.click('#bTask'); await sleep(100);
  check('框选多行 → 全部变清单', (await edge.$$eval('#editor > .task', e => e.length)) === 4);
  await edge.click('#bTask'); await sleep(100);
  check('再点 → 全部取消', (await edge.$$eval('#editor > .task', e => e.length)) === 0);
  // 行首快捷输入
  await edge.keyboard.press('Control+End'); await edge.keyboard.press('Enter');
  await edge.keyboard.type('[] 买牛奶'); await sleep(50);
  let last = await select(edge, () => { const l = document.getElementById('editor').lastElementChild; return [l.className, l.textContent]; });
  check('行首 “[] ” → 清单', last[0] === 'task' && last[1] === '买牛奶', JSON.stringify(last));
  await edge.keyboard.press('Enter'); await edge.keyboard.press('Enter');
  await edge.keyboard.type('- 苹果'); await sleep(50);
  check('清单行连按两次回车：只取消新的空行，上一行还是清单', await select(edge, () => [...document.querySelectorAll('#editor > .task')].some(t => t.textContent === '买牛奶')));
  check('行首 “- ” → 项目符号', await select(edge, () => { const l = document.getElementById('editor').lastElementChild; return l.tagName === 'UL' && l.textContent === '苹果'; }));
  await edge.keyboard.press('Enter'); await edge.keyboard.press('Enter');
  await edge.keyboard.type('1. 第一步'); await sleep(50);
  check('行首 “1. ” → 编号', await select(edge, () => { const l = document.getElementById('editor').lastElementChild; return l.tagName === 'OL' && l.textContent === '第一步'; }));
  await edge.keyboard.press('Enter'); await edge.keyboard.press('Enter');
  await edge.keyboard.type('[x] 已完成的事'); await sleep(50);
  check('行首 “[x] ” → 已勾选的清单', await select(edge, () => { const l = document.getElementById('editor').lastElementChild; return l.className === 'task' && l.dataset.done === '1'; }));
  // 链接
  await edge.keyboard.press('Enter'); await edge.keyboard.press('Enter');
  await edge.keyboard.type('看 https://example.com/a?b=1 这个'); await sleep(50);
  const link = await select(edge, () => { const a = document.querySelector('#editor a'); return a && [a.getAttribute('href'), a.textContent]; });
  check('打网址加空格 → 变成链接', link && link[0] === 'https://example.com/a?b=1', JSON.stringify(link));
  await edge.click('#editor a', { modifiers: ['Control'] }); await sleep(200);
  check('Ctrl + 点击链接 → 系统浏览器打开', (await app.evaluate(() => global.__opened))[0] === 'https://example.com/a?b=1');
  await edge.click('#editor a'); await sleep(200);
  check('普通点击链接不打开（方便编辑）', (await app.evaluate(() => global.__opened)).length === 1);
  await edge.evaluate(() => { const ed = document.getElementById('editor'); const d = document.createElement('div'); d.appendChild(document.createElement('br')); ed.appendChild(d); const r = document.createRange(); r.setStart(d, 0); getSelection().removeAllRanges(); getSelection().addRange(r); const dt = new DataTransfer(); dt.setData('text/plain', 'https://claude.ai'); ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); });
  check('粘贴网址 → 链接', await select(edge, () => [...document.querySelectorAll('#editor a')].some(a => a.getAttribute('href') === 'https://claude.ai')));
  // 文字格式
  await edge.click('#bFmt');
  await edge.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('editor').children[0]); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await edge.click('#fmtBar [data-cmd=bold]'); await edge.selectOption('#fSize', '24'); await edge.selectOption('#fFont', 'KaiTi');
  await edge.click('#fmtBar [data-pick=color]'); await edge.click('#menu [data-c="#d13438"]'); await sleep(700);
  const st = await select(edge, () => { let n = document.getElementById('editor').children[0]; while (n.firstElementChild) n = n.firstElementChild; const c = getComputedStyle(n); return [c.fontWeight, c.fontSize, c.fontFamily, c.color]; });
  check('选中文字改 加粗 / 字号 / 字体 / 颜色', Number(st[0]) >= 700 && st[1] === '24px' && /KaiTi/.test(st[2]) && st[3] === 'rgb(209, 52, 56)', JSON.stringify(st));
  await edge.screenshot({ path: path.join(OUT, 'editing.png') });
  await edge.evaluate(() => window.api.setSettings({ noteFont: 'SimSun', noteFontSize: 18 })); await sleep(300);
  check('默认字体 / 字号设置生效', (await select(edge, () => getComputedStyle(document.getElementById('editor')).fontSize)) === '18px');
  // 选中文字 → 浮出格式条
  await edge.click('#bFmt'); // 收起 Aa 格式条
  await edge.evaluate(() => { const ed = document.getElementById('editor'); ed.focus(); const r = document.createRange(); r.selectNodeContents(ed.children[1]); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await sleep(300);
  check('选中文字 → 上方浮出格式条', await edge.locator('#selBar.show').count() === 1);
  await edge.click('#selBar [data-cmd=italic]'); await sleep(100);
  check('浮出格式条：斜体', await select(edge, () => /italic/.test(document.getElementById('editor').children[1].innerHTML)));
  await edge.click('#selBar [data-act=link]'); await edge.fill('#linkIn', 'example.net'); await edge.press('#linkIn', 'Enter'); await sleep(100);
  check('浮出格式条：加链接（自动补 https://）', await select(edge, () => !!document.querySelector('#editor a[href="https://example.net"]')));
  // “/” 插入菜单
  await edge.click('#editor'); await edge.keyboard.press('Control+End'); await edge.keyboard.press('Enter');
  await edge.keyboard.type('/'); await sleep(150);
  check('行首打 “/” → 弹出插入菜单', await edge.locator('#slash.show .si').count() === 8);
  await edge.keyboard.type('qd'); await sleep(100);
  check('接着打字筛选（拼音首字母）', await edge.locator('#slash.show .si').count() === 1 && /清单/.test(await edge.textContent('#slash .si')));
  await edge.keyboard.press('Enter'); await edge.keyboard.type('从菜单加的清单'); await sleep(100);
  check('回车 → 插入清单，“/qd” 被删掉', await select(edge, () => { const l = document.getElementById('editor').lastElementChild; return l.className === 'task' && l.textContent === '从菜单加的清单'; }));
  await edge.keyboard.press('Enter'); await edge.keyboard.press('Enter');
  await edge.keyboard.type('/fgx'); await edge.keyboard.press('Enter'); await sleep(100);
  check('“/fgx” → 分隔线', await edge.locator('#editor > hr').count() === 1);
  await edge.keyboard.type('a/b'); await sleep(100);
  check('字中间的 “/” 不弹菜单', await edge.locator('#slash.show').count() === 0);
  // Alt + ↑：整行上移
  const beforeMove = await edge.$$eval('#editor > *', els => els.map(e => e.textContent));
  await edge.keyboard.press('Alt+ArrowUp'); await sleep(250);
  const afterMove = await edge.$$eval('#editor > *', els => els.map(e => e.textContent));
  check('Alt + ↑ 把这一行往上移', afterMove[afterMove.length - 2] === 'a/b' && afterMove.length === beforeMove.length, JSON.stringify(afterMove.slice(-3)));
  // 拖把手换行
  const rows = edge.locator('#editor > *');
  const r0 = await rows.nth(0).boundingBox();
  await edge.mouse.move(r0.x + 40, r0.y + 8); await sleep(150);
  check('鼠标停在一行上 → 左边出现拖动把手', await edge.locator('#lineHandle.show').count() === 1);
  const hb = await edge.locator('#lineHandle').boundingBox();
  const r2b = await rows.nth(2).boundingBox();
  const firstText = await rows.nth(0).textContent();
  await edge.mouse.move(hb.x + 8, hb.y + 10); await edge.mouse.down();
  await edge.mouse.move(hb.x + 8, r2b.y + r2b.height - 2, { steps: 8 }); await sleep(100);
  check('拖动时显示落点线', await select(edge, () => document.getElementById('dropLine').style.display === 'block'));
  await edge.mouse.up(); await sleep(300);
  check('松手 → 这一行换到新位置', (await rows.nth(2).textContent()) === firstText && (await rows.nth(0).textContent()) !== firstText);
  // 勾清单 → 进度小签跟着变
  await edge.evaluate(() => { const ed = document.getElementById('editor'); ed.insertAdjacentHTML('beforeend', '<div class="task" data-done="0"><span class="cb" contenteditable="false"></span>甲</div><div class="task" data-done="0"><span class="cb" contenteditable="false"></span>乙</div>'); ed.dispatchEvent(new InputEvent('input', { bubbles: true })); });
  await sleep(100);
  const prog0 = await edge.textContent('#chipRow .prog');
  await edge.locator('#editor .task .cb').last().click(); await sleep(150);
  const prog1 = await edge.textContent('#chipRow .prog');
  check('勾清单 → 进度小签跟着变', prog0 !== prog1 && /\d+ \/ \d+/.test(prog1), `${prog0} → ${prog1}`);
  // 标题前的小圆点换颜色
  await edge.click('#bColor'); await sleep(150);
  await edge.click('#menu [data-color="pink"]'); await sleep(400);
  check('点标题前的小圆点 → 换颜色', (await notesOf(edge)).find(n => n.title === '新便签').color === 'pink');
  check('底部显示“已保存”', /已保存|正在保存/.test(await edge.textContent('#saved')));
  // 页面不能弹新窗口
  const n0 = app.windows().length;
  await edge.evaluate(() => window.open('https://example.org/x')); await sleep(400);
  check('页面不能弹出新窗口（交给浏览器）', app.windows().length === n0 && (await app.evaluate(() => global.__opened)).includes('https://example.org/x'));
  await app.close();
};

groups.safety = async () => {
  // 1. 退出前把正在打的字存好
  let dir = makeData('flush', { notes: [note('a', '测试', 'yellow', 0, { html: '<div>原来的</div>' })] });
  let app = await launch(dir);
  let edge = win(app, 'edge.html');
  await openFirst(edge);
  await edge.click('#editor'); await edge.keyboard.press('Control+End'); await edge.keyboard.type('刚打的字');
  await edge.fill('#title', '刚改的标题');
  await app.evaluate(({ app: a }) => { a.quit(); });
  await sleep(2500);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'notes.json'), 'utf8'))[0];
  check('马上退出：最后打的字也存上了', /刚打的字/.test(saved.html), saved.html);
  check('马上退出：标题也存上了', saved.title === '刚改的标题', saved.title);

  // 2. notes.json 坏了：从备份恢复，不被欢迎便签覆盖
  dir = makeData('corrupt', { files: { 'notes.json': '{"broken": tru' } });
  fs.writeFileSync(path.join(dir, 'backups', 'notes-2026-12-01.json'), JSON.stringify([note('x', '备份里的便签', 'green', 0)]));
  app = await launch(dir);
  edge = win(app, 'edge.html');
  let ns = await notesOf(edge);
  check('文件损坏：从备份恢复，不当成第一次运行', ns.length === 1 && ns[0].title === '备份里的便签', JSON.stringify(ns.map(n => n.title)));
  check('文件损坏：坏文件另存一份', fs.readdirSync(dir).some(f => /^notes\.corrupt-/.test(f)));
  await sleep(2000);
  check('文件损坏：告诉用户', /2026-12-01 的备份/.test(await edge.textContent('#notice')));
  await edge.screenshot({ path: path.join(OUT, 'safety-notice.png') });
  // 3. 设置里从备份恢复
  await edge.evaluate(() => window.api.createNote({ title: '后来加的' })); await sleep(300);
  await edge.evaluate(() => window.api.openSettings());
  const st = await waitWin(app, 'settings.html'); await sleep(600);
  const rows = await st.locator('#bkList .bk').count();
  check('设置：列出备份', rows >= 1);
  st.on('dialog', d => d.accept());
  await st.locator('#bkList [data-file="notes-2026-12-01.json"]').click(); await sleep(600);
  ns = await notesOf(edge);
  check('恢复备份：换成备份里的便签', ns.length === 1 && ns[0].title === '备份里的便签');
  check('恢复备份：先存了“恢复前”的备份', fs.readdirSync(path.join(dir, 'backups')).some(f => /before-restore/.test(f)));
  await st.screenshot({ path: path.join(OUT, 'safety-backups.png'), fullPage: true });
  await app.close();

  // 4. 每月重复：31 号 → 下个月没有 31 号时用最后一天
  dir = makeData('monthly', { notes: [note('m', '交房租', 'yellow', 0, { remindAt: new Date(2026, 0, 31, 10, 0).getTime(), repeat: 'monthly' })] });
  app = await launch(dir);
  edge = win(app, 'edge.html');
  const m = (await notesOf(edge))[0];
  const nx = new Date(m.remindAt);
  const exp = (() => { const d = new Date(); let y = d.getFullYear(), mo = d.getMonth(); for (;;) { const last = new Date(y, mo + 1, 0).getDate(); const c = new Date(y, mo, Math.min(31, last), 10, 0); if (c > d) return c; mo++; if (mo > 11) { mo = 0; y++; } } })();
  check('每月重复：错过的提醒到了，下一次按 31 号（月底）', m.due && nx.getTime() === exp.getTime(), nx.toString());
  // 5. 细条位置 + 整条边缘触发
  await prep(edge);
  const y1 = (await edge.locator('#strip').boundingBox()).y;
  await edge.evaluate(() => window.api.setSettings({ stripPos: 0.7, edgeHot: true })); await sleep(300);
  const y2 = (await edge.locator('#strip').boundingBox()).y;
  check('细条高度位置可调', y2 > y1 + 150, `${Math.round(y1)} → ${Math.round(y2)}`);
  await edge.mouse.move(300, 980); await sleep(800);
  const hot = await edge.locator('#edgeHot').boundingBox();
  await edge.mouse.move(hot.x + 1, 60); await sleep(700);
  check('整条边缘都能展开', (await edge.evaluate(() => document.body.className)).includes('st-fan'));
  // 6. 全部便签：卡片上的归档
  await edge.evaluate(() => window.api.openManager('notes'));
  const mgr = await waitWin(app, 'manager.html'); await sleep(500);
  await mgr.locator('.card').first().hover();
  await mgr.locator('.card [data-act=archive]').first().click(); await sleep(500);
  check('全部便签：卡片上直接归档', (await notesOf(edge))[0].archived === true);
  await app.close();
};

(async () => {
  const want = process.argv.slice(2);
  const list = want.length ? want : Object.keys(groups);
  for (const g of list) {
    console.log(`\n== ${g}`);
    try { await groups[g](); } catch (e) { fails++; console.log('  CRASH ', e.message.split('\n')[0]); }
  }
  const errs = errors.filter(e => !/Autofill|DevTools/.test(e));
  if (errs.length) { console.log('\n页面报错：'); errs.forEach(e => console.log('  ' + e)); }
  console.log(`\n${passes} 项通过，${fails} 项失败${errs.length ? `，页面报错 ${errs.length} 条` : ''}`);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(fails || errs.length ? 1 : 0);
})();
