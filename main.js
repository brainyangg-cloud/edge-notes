'use strict';
const {
  app, BrowserWindow, ipcMain, screen, Tray, Menu, globalShortcut, nativeImage,
  Notification, nativeTheme, shell, clipboard, dialog
} = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const updater = require('./updater');

const APP_ID = 'com.edgenotes.app';
const isWin = process.platform === 'win32';

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
if (isWin) app.setAppUserModelId(APP_ID);

// ---------- storage ----------
if (process.env.EDGE_NOTES_DATA) app.setPath('userData', process.env.EDGE_NOTES_DATA);
const DATA = app.getPath('userData');
const IMG_DIR = path.join(DATA, 'images');
const BK_DIR = path.join(DATA, 'backups');
const NOTES_FILE = path.join(DATA, 'notes.json');
const SETTINGS_FILE = path.join(DATA, 'settings.json');
for (const d of [DATA, IMG_DIR, BK_DIR]) fs.mkdirSync(d, { recursive: true });

const LOG_DIR = path.join(DATA, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
const LOG_FILE = path.join(LOG_DIR, 'main.log');
// 出错写进 logs/main.log（超过 1 MB 换一个新文件），方便以后查问题
function log(...args) {
  const line = `[${new Date().toISOString()}] ` + args.map(a => (a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ') + '\n';
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 1024 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + '.old');
    fs.appendFileSync(LOG_FILE, line, 'utf8');
  } catch { /* ignore */ }
  if (!app.isPackaged) console.error(line.trim());
}
process.on('uncaughtException', (e) => log('uncaughtException', e));
process.on('unhandledRejection', (e) => log('unhandledRejection', e instanceof Error ? e : String(e)));

// 只给自动测试用：虚拟屏幕下切换鼠标穿透会冒出假的“鼠标离开”，测试时关掉穿透
const NO_CLICK_THROUGH = process.env.EDGE_NOTES_TEST === '1';
const DEFAULT_SETTINGS = {
  dock: 'right', displayId: null, deckStyle: 'tabs', deckScale: 1, keepOpen: false,
  opacity: 0.82, hoverDelay: 150, leaveDelay: 600, theme: 'system', autostart: true,
  defaultRemindMode: 'notify', welcomed: false, autoUpdate: true, noteFont: '', noteFontSize: 15, uiVersion: 2,
  stripPos: 0.38, edgeHot: false,
  shortcuts: { newNote: 'Ctrl+Alt+N', capture: 'Ctrl+Shift+Space', toggle: 'Ctrl+Alt+Space', all: 'Ctrl+Alt+A' }
};

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function sleepSync(ms) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ } }
// 先写临时文件并刷到磁盘，再整体替换：写到一半断电也不会把原文件弄坏。
// Windows 上杀毒软件 / 同步盘偶尔会占住文件，替换失败就重试几次，最后退回直接复制。
function writeJSON(file, data) {
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, JSON.stringify(data, null, 1)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (i >= 5 || !/EPERM|EBUSY|EACCES/.test(e.code || '')) {
        log('writeJSON rename failed, copying instead', file, e);
        fs.copyFileSync(tmp, file);
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        return;
      }
      sleepSync(60 * (i + 1));
    }
  }
}
// 读便签：notes.json 坏了（断电、磁盘错误）不能当成第一次运行，否则会被欢迎便签覆盖。
// 依次试 临时文件 → 最近的备份；坏文件改名留着。
let recoveredFrom = null;
function loadNotes() {
  if (!fs.existsSync(NOTES_FILE)) {
    const tmp = readJSON(NOTES_FILE + '.tmp', null);
    if (Array.isArray(tmp)) { recoveredFrom = '临时文件'; return tmp; }
    return null; // 真的是第一次运行
  }
  const cur = readJSON(NOTES_FILE, null);
  if (Array.isArray(cur)) return cur;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  try { fs.copyFileSync(NOTES_FILE, path.join(DATA, `notes.corrupt-${stamp}.json`)); } catch { /* ignore */ }
  log('notes.json unreadable, trying to recover');
  const tmp = readJSON(NOTES_FILE + '.tmp', null);
  if (Array.isArray(tmp)) { recoveredFrom = '临时文件'; return tmp; }
  const bks = listBackups();
  for (const b of bks) {
    const d = readJSON(path.join(BK_DIR, b.file), null);
    if (Array.isArray(d)) { recoveredFrom = `${b.label} 的备份`; return d; }
  }
  recoveredFrom = '空白（没有可用的备份）';
  return [];
}
function listBackups() {
  try {
    return fs.readdirSync(BK_DIR).filter(n => /^notes-.*\.json$/.test(n)).map(file => {
      const st = fs.statSync(path.join(BK_DIR, file));
      const m = file.match(/^notes-(\d{4}-\d{2}-\d{2})(?:-(\d{2})-?(\d{2}))?/);
      const label = m ? m[1] + (m[2] ? ` ${m[2]}:${m[3]}` : '') : file;
      return { file, label, size: st.size, mtime: st.mtimeMs, kind: /before-restore/.test(file) ? 'restore' : /^notes-\d{4}-\d{2}-\d{2}\.json$/.test(file) ? 'daily' : 'manual' };
    }).sort((a, b) => b.mtime - a.mtime);
  } catch { return []; }
}
function localDate(d = new Date()) { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; }
function localStamp(d = new Date()) { const p = (n) => String(n).padStart(2, '0'); return `${localDate(d)}-${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`; }

let settings = Object.assign({}, DEFAULT_SETTINGS, readJSON(SETTINGS_FILE, {}));
settings.shortcuts = Object.assign({}, DEFAULT_SETTINGS.shortcuts, settings.shortcuts || {});
// 1.1 新样式：老用户没改过的正文字号从 14 换成 15
if (!(settings.uiVersion >= 2)) { if (Number(settings.noteFontSize) === 14) settings.noteFontSize = 15; settings.uiVersion = 2; }
let notes = loadNotes();
const firstRun = !Array.isArray(notes);
if (firstRun) {
  const now = Date.now();
  notes = [{
    id: uid(), title: '欢迎使用边缘便签', color: 'yellow', order: 0,
    html: '<div>鼠标移到屏幕边缘，便签就会滑出来。</div><div class="task" data-done="1"><span class="cb" contenteditable="false"></span>打开这张便签</div><div class="task" data-done="0"><span class="cb" contenteditable="false"></span>按 Ctrl+V 粘贴一张截图试试</div><div class="task" data-done="0"><span class="cb" contenteditable="false"></span>点上面的闹钟，设一个提醒</div>',
    createdAt: now, updatedAt: now, remindAt: null, repeat: 'none', remindMode: 'notify',
    due: false, pinned: false, archived: false
  }];
}

let saveTimer = null;
function saveNotes() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { writeJSON(NOTES_FILE, notes); } catch (e) { log('save notes', e); } }, 200);
}
let settingsTimer = null;
function saveSettings() { clearTimeout(settingsTimer); settingsTimer = setTimeout(() => { try { writeJSON(SETTINGS_FILE, settings); } catch (e) { log('save settings', e); } }, 250); }
function uid() { return Date.now().toString(36) + crypto.randomBytes(3).toString('hex'); }

// 每天第一次运行时备份一份（按本地日期），保留最近 30 天；手动备份 / 恢复前的备份另外最多留 20 份
function dailyBackup() {
  try {
    const f = path.join(BK_DIR, `notes-${localDate()}.json`);
    if (!fs.existsSync(f) && Array.isArray(notes) && notes.length) writeJSON(f, notes);
    const daily = fs.readdirSync(BK_DIR).filter(n => /^notes-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort();
    while (daily.length > 30) fs.unlinkSync(path.join(BK_DIR, daily.shift()));
    const other = fs.readdirSync(BK_DIR).filter(n => /^notes-.+\.json$/.test(n) && !/^notes-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort();
    while (other.length > 20) fs.unlinkSync(path.join(BK_DIR, other.shift()));
  } catch (e) { log('backup', e); }
}
function backupNow(tag) {
  const f = path.join(BK_DIR, `notes-${localStamp()}${tag ? '-' + tag : ''}.json`);
  writeJSON(f, notes);
  return f;
}

// ---------- windows ----------
let edgeWin = null, captureWin = null, managerWin = null, settingsWin = null, viewerWin = null, welcomeWin = null;
let tray = null;
const EDGE_W = 640;
const iconPath = path.join(__dirname, 'assets', 'icon.png');

function targetDisplay() {
  const all = screen.getAllDisplays();
  return all.find(d => d.id === settings.displayId) || screen.getPrimaryDisplay();
}

function placeEdge() {
  if (!edgeWin) return;
  const wa = targetDisplay().workArea;
  const x = settings.dock === 'left' ? wa.x : wa.x + wa.width - EDGE_W;
  edgeWin.setBounds({ x, y: wa.y, width: EDGE_W, height: wa.height });
}

function createEdge() {
  edgeWin = new BrowserWindow({
    width: EDGE_W, height: 800, frame: false, transparent: true, resizable: false,
    movable: false, minimizable: false, maximizable: false, skipTaskbar: true,
    alwaysOnTop: true, hasShadow: false, focusable: true, show: false,
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), spellcheck: false }
  });
  edgeWin.setAlwaysOnTop(true, 'pop-up-menu');
  edgeWin.setVisibleOnAllWorkspaces(true);
  placeEdge();
  if (!NO_CLICK_THROUGH) edgeWin.setIgnoreMouseEvents(true, { forward: true });
  edgeWin.loadFile(path.join(__dirname, 'renderer', 'edge.html'));
  edgeWin.once('ready-to-show', () => edgeWin.showInactive());
  edgeWin.on('blur', () => send(edgeWin, 'edge:blur'));
  // 边缘窗口万一崩溃 / 卡死：重新建一个，免得细条消失后只能重启软件
  edgeWin.webContents.on('render-process-gone', (_e, d) => {
    log('edge renderer gone', d);
    if (app.isQuiting) return;
    try { edgeWin.destroy(); } catch { /* ignore */ }
    edgeWin = null;
    setTimeout(createEdge, 500);
  });
  edgeWin.on('unresponsive', () => log('edge window unresponsive'));
}

function baseWin(opts, file) {
  const w = new BrowserWindow(Object.assign({
    icon: iconPath, autoHideMenuBar: true, show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#202020' : '#f3f3f3',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), spellcheck: false }
  }, opts));
  w.setMenu(null);
  w.loadFile(path.join(__dirname, 'renderer', file));
  w.once('ready-to-show', () => w.show());
  return w;
}

function openCapture() {
  if (captureWin && !captureWin.isDestroyed()) { captureWin.show(); captureWin.focus(); send(captureWin, 'capture:reset'); return; }
  const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  captureWin = new BrowserWindow({
    width: 560, height: 170, x: Math.round(wa.x + (wa.width - 560) / 2), y: Math.round(wa.y + wa.height * 0.22),
    frame: false, transparent: true, resizable: false, skipTaskbar: true, alwaysOnTop: true, show: false,
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), spellcheck: false }
  });
  captureWin.loadFile(path.join(__dirname, 'renderer', 'capture.html'));
  captureWin.once('ready-to-show', () => { captureWin.show(); captureWin.focus(); });
  captureWin.on('blur', () => { if (captureWin && !captureWin.isDestroyed()) captureWin.hide(); });
}

function openManager(tab) {
  if (managerWin && !managerWin.isDestroyed()) { managerWin.show(); managerWin.focus(); send(managerWin, 'manager:tab', tab || 'notes'); return; }
  managerWin = baseWin({ width: 1080, height: 720, minWidth: 640, minHeight: 420, title: '全部便签' }, 'manager.html');
  managerWin.webContents.once('did-finish-load', () => send(managerWin, 'manager:tab', tab || 'notes'));
}

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = baseWin({ width: 940, height: 720, minWidth: 720, minHeight: 500, title: '边缘便签 · 设置' }, 'settings.html');
}

function openWelcome() {
  welcomeWin = baseWin({ width: 880, height: 560, resizable: false, title: '欢迎使用边缘便签' }, 'welcome.html');
}

function openViewer(noteId, img) {
  if (viewerWin && !viewerWin.isDestroyed()) viewerWin.close();
  viewerWin = baseWin({ width: 1200, height: 800, title: '查看图片', backgroundColor: '#111111' }, 'viewer.html');
  viewerWin.maximize();
  viewerWin.webContents.once('did-finish-load', () => send(viewerWin, 'viewer:load', { noteId, img }));
}

function send(win, ch, data) {
  if (win && !win.isDestroyed()) win.webContents.send(ch, data);
}
function broadcast(ch, data) {
  for (const w of BrowserWindow.getAllWindows()) send(w, ch, data);
}
function notesChanged() { saveNotes(); broadcast('notes:changed', notes); updateTray(); }

// ---------- tray ----------
function updateTray() {
  if (!tray) return;
  const active = notes.filter(n => !n.archived).length;
  const due = notes.filter(n => n.due && !n.archived).length;
  tray.setToolTip(`边缘便签 · ${active} 张${due ? ` · ${due} 个提醒` : ''}`);
  const sc = settings.shortcuts;
  const up = updater.getStatus();
  const upItems = up.state === 'ready'
    ? [{ label: `重启并更新到 ${up.version}`, click: () => updater.install() }, { type: 'separator' }]
    : [];
  tray.setContextMenu(Menu.buildFromTemplate([
    ...upItems,
    { label: '新建便签', accelerator: sc.newNote, click: () => newNoteAndOpen() },
    { label: '快速记录', accelerator: sc.capture, click: openCapture },
    { label: '全部便签', accelerator: sc.all, click: () => openManager('notes') },
    { label: '归档', click: () => openManager('archive') },
    { type: 'separator' },
    { label: '停靠在', submenu: [
      { label: '右侧', type: 'radio', checked: settings.dock === 'right', click: () => setSettings({ dock: 'right' }) },
      { label: '左侧', type: 'radio', checked: settings.dock === 'left', click: () => setSettings({ dock: 'left' }) }
    ] },
    { label: '标签样式', submenu: [
      { label: '带标题的标签', type: 'radio', checked: settings.deckStyle === 'tabs', click: () => setSettings({ deckStyle: 'tabs' }) },
      { label: '只显示色块', type: 'radio', checked: settings.deckStyle === 'chips', click: () => setSettings({ deckStyle: 'chips' }) }
    ] },
    { label: '保持展开', type: 'checkbox', checked: settings.keepOpen, click: (i) => setSettings({ keepOpen: i.checked }) },
    { label: '开机自动启动', type: 'checkbox', checked: settings.autostart, click: (i) => setSettings({ autostart: i.checked }) },
    { type: 'separator' },
    { label: '设置', click: openSettings },
    { label: up.state === 'downloading' ? `正在下载更新 ${up.percent}%` : '检查更新', enabled: up.state !== 'downloading' && up.state !== 'dev', click: () => { updater.check(); openSettings(); } },
    { label: '打开数据文件夹', click: () => shell.openPath(DATA) },
    { label: '打开日志文件夹', click: () => shell.openPath(LOG_DIR) },
    { label: '退出', click: () => { app.isQuiting = true; app.quit(); } }
  ]));
}

function createTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
  tray = new Tray(img);
  tray.on('click', () => send(edgeWin, 'edge:toggle'));
  tray.on('double-click', () => openManager('notes'));
  updateTray();
}

// ---------- settings ----------
function applyAutostart() {
  try { app.setLoginItemSettings({ openAtLogin: !!settings.autostart, path: process.execPath }); } catch (e) { console.error(e); }
}
function registerShortcuts() {
  globalShortcut.unregisterAll();
  const sc = settings.shortcuts;
  const map = {
    newNote: () => newNoteAndOpen(),
    capture: openCapture,
    toggle: () => send(edgeWin, 'edge:toggle'),
    all: () => openManager('notes')
  };
  const failed = [];
  for (const k of Object.keys(map)) {
    if (!sc[k]) continue;
    try { if (!globalShortcut.register(sc[k], map[k])) failed.push(sc[k]); } catch { failed.push(sc[k]); }
  }
  return failed;
}
function setSettings(patch) {
  const old = settings;
  settings = Object.assign({}, settings, patch);
  if (patch.shortcuts) settings.shortcuts = Object.assign({}, old.shortcuts, patch.shortcuts);
  saveSettings();
  if ('theme' in patch) nativeTheme.themeSource = settings.theme;
  if ('autostart' in patch) applyAutostart();
  if ('autoUpdate' in patch) updater.setEnabled(!!settings.autoUpdate);
  if ('dock' in patch || 'displayId' in patch) placeEdge();
  let failed = [];
  if (patch.shortcuts) failed = registerShortcuts();
  broadcast('settings:changed', settings);
  updateTray();
  return { settings, failed };
}

// ---------- notes ----------
function activeNotes() { return notes.filter(n => !n.archived).sort((a, b) => a.order - b.order); }
function createNote(fields) {
  const now = Date.now();
  const minOrder = notes.reduce((m, n) => Math.min(m, n.order), 0);
  const colors = ['yellow', 'green', 'blue', 'pink', 'purple'];
  const n = Object.assign({
    id: uid(), title: '', html: '', color: colors[notes.length % colors.length], order: minOrder - 1,
    createdAt: now, updatedAt: now, remindAt: null, repeat: 'none', remindMode: settings.defaultRemindMode,
    due: false, pinned: false, archived: false
  }, fields);
  notes.push(n);
  notesChanged();
  return n;
}
function newNoteAndOpen() {
  const n = createNote({ title: '新便签' });
  send(edgeWin, 'edge:open', n.id);
}
function updateNote(id, patch) {
  const n = notes.find(x => x.id === id);
  if (!n) return null;
  Object.assign(n, patch, { updatedAt: Date.now() });
  if ('remindAt' in patch && !('due' in patch)) n.due = false;
  if ('remindAt' in patch) n.remindDay = patch.remindAt ? new Date(patch.remindAt).getDate() : null;
  notesChanged();
  return n;
}
function deleteNote(id) {
  const i = notes.findIndex(x => x.id === id);
  if (i < 0) return null;
  const [n] = notes.splice(i, 1);
  notesChanged();
  return n;
}
function cleanupImages() {
  try {
    const used = new Set();
    for (const n of notes) for (const m of (n.html || '').matchAll(/data-img="([^"]+)"/g)) used.add(m[1]);
    // 没被用到的图片 31 天后才删：从备份恢复（备份留 30 天）时图片还在
    const cutoff = Date.now() - 31 * 24 * 3600 * 1000;
    for (const f of fs.readdirSync(IMG_DIR)) {
      const p = path.join(IMG_DIR, f);
      if (!used.has(f) && fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
    }
  } catch (e) { log('cleanup', e); }
}

// ---------- reminders ----------
function nextOccurrence(t, repeat, day) {
  const d = new Date(t);
  const now = Date.now();
  const want = day || d.getDate();
  do {
    if (repeat === 'daily') d.setDate(d.getDate() + 1);
    else if (repeat === 'weekdays') { do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6); }
    else if (repeat === 'weekly') d.setDate(d.getDate() + 7);
    else if (repeat === 'monthly') {
      d.setDate(1); d.setMonth(d.getMonth() + 1);
      const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(want, last));
    } else return null;
  } while (d.getTime() <= now);
  return d.getTime();
}
function checkReminders() {
  const now = Date.now();
  let changed = false;
  for (const n of notes) {
    if (n.archived) continue;
    if (n.snoozeAt && n.snoozeAt <= now) {
      n.snoozeAt = null; n.due = true; n.dueAt = now; changed = true;
      fireReminder(n);
      continue;
    }
    if (!n.remindAt || n.remindAt > now) continue;
    n.due = true;
    n.dueAt = n.remindAt;
    if (n.repeat === 'monthly' && !n.remindDay) n.remindDay = new Date(n.remindAt).getDate();
    n.remindAt = n.repeat && n.repeat !== 'none' ? nextOccurrence(n.remindAt, n.repeat, n.remindDay) : null;
    changed = true;
    fireReminder(n);
  }
  if (changed) notesChanged();
}
const liveNotifs = new Set(); // 留住通知对象：被回收以后在 Windows 上点通知没反应
function fireReminder(n) {
  send(edgeWin, 'edge:remind', n.id);
  if (n.remindMode === 'glow' || !Notification.isSupported()) return;
  const text = htmlToText(n.html).slice(0, 120);
  const notif = new Notification({
    title: `提醒 · ${n.title || '便签'}`, body: text || '到时间了', silent: n.remindMode !== 'loud',
    icon: iconPath, timeoutType: n.remindMode === 'loud' ? 'never' : 'default'
  });
  liveNotifs.add(notif);
  const drop = () => liveNotifs.delete(notif);
  notif.on('click', () => { drop(); send(edgeWin, 'edge:open', n.id); });
  notif.on('close', drop);
  notif.on('failed', (_e, err) => { drop(); log('notification failed', err); });
  notif.show();
  setTimeout(drop, 24 * 3600 * 1000);
}
function htmlToText(html) {
  return (html || '').replace(/<img[^>]*>/g, '[图片]').replace(/<\/(div|p|li)>/g, '\n').replace(/<br\s*\/?>/g, '\n')
    .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
}

// ---------- export ----------
function noteToMarkdown(n, imgPrefix) {
  let md = `# ${n.title || '便签'}\n\n`;
  const html = n.html || '';
  const blocks = html.split(/(?=<div)/);
  for (const b of blocks) {
    const done = /class="task"[^>]*data-done="1"/.test(b);
    const isTask = /class="task"/.test(b);
    let s = b.replace(/<img[^>]*data-img="([^"]+)"[^>]*>/g, (_, f) => `![](${imgPrefix}${f})`);
    s = htmlToText(s);
    if (!s && !/!\[/.test(s)) continue;
    md += (isTask ? (done ? '- [x] ' : '- [ ] ') : '') + s + '\n';
  }
  if (n.remindAt) md += `\n> 提醒：${new Date(n.remindAt).toLocaleString('zh-CN')}\n`;
  return md;
}
async function exportMarkdown(ids) {
  const r = await dialog.showOpenDialog({ title: '选择导出文件夹', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const dir = path.join(r.filePaths[0], `边缘便签导出-${new Date().toISOString().slice(0, 10)}`);
  const imgOut = path.join(dir, 'images');
  fs.mkdirSync(imgOut, { recursive: true });
  const list = ids ? notes.filter(n => ids.includes(n.id)) : notes;
  const used = new Set();
  for (const n of list) {
    let name = (n.title || '便签').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '便签';
    while (used.has(name)) name += '_';
    used.add(name);
    fs.writeFileSync(path.join(dir, name + '.md'), noteToMarkdown(n, 'images/'), 'utf8');
    for (const m of (n.html || '').matchAll(/data-img="([^"]+)"/g)) {
      const src = path.join(IMG_DIR, m[1]);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(imgOut, m[1]));
    }
  }
  shell.openPath(dir);
  return dir;
}

// ---------- IPC ----------
ipcMain.handle('init', () => ({
  notes, settings, imgBase: pathToFileURL(IMG_DIR + path.sep).href, dataDir: DATA, logDir: LOG_DIR, platform: process.platform,
  displays: screen.getAllDisplays().map((d, i) => ({ id: d.id, label: `显示器 ${i + 1}（${d.size.width}×${d.size.height}）${d.id === screen.getPrimaryDisplay().id ? ' · 主显示器' : ''}` })),
  version: app.getVersion()
}));
ipcMain.on('edge:ignore', (_e, ignore) => {
  if (NO_CLICK_THROUGH) return;
  if (!edgeWin) return;
  if (ignore) edgeWin.setIgnoreMouseEvents(true, { forward: true });
  else edgeWin.setIgnoreMouseEvents(false);
});
ipcMain.on('edge:focus', () => { if (edgeWin) { edgeWin.focus(); } });
ipcMain.handle('note:create', (_e, f) => createNote(f || {}));
ipcMain.handle('note:update', (_e, id, patch) => updateNote(id, patch));
ipcMain.handle('note:delete', (_e, id) => deleteNote(id));
ipcMain.handle('note:restore', (_e, n) => { if (n && !notes.find(x => x.id === n.id)) { notes.push(n); notesChanged(); } return true; });
ipcMain.handle('note:reorder', (_e, ids) => {
  ids.forEach((id, i) => { const n = notes.find(x => x.id === id); if (n) n.order = i; });
  notesChanged();
});
ipcMain.handle('note:open', (_e, id) => {
  const n = notes.find(x => x.id === id);
  if (n && n.archived) updateNote(id, { archived: false });
  send(edgeWin, 'edge:open', id);
});
ipcMain.handle('img:save', (_e, buf, ext) => {
  const name = uid() + '.' + (/^(png|jpg|jpeg|gif|webp|bmp)$/i.test(ext || '') ? ext.toLowerCase() : 'png');
  fs.writeFileSync(path.join(IMG_DIR, name), Buffer.from(buf));
  return name;
});
ipcMain.handle('img:copy', (_e, name) => {
  const img = nativeImage.createFromPath(path.join(IMG_DIR, path.basename(name)));
  if (img.isEmpty()) return false;
  clipboard.writeImage(img);
  return true;
});
ipcMain.handle('img:saveAs', async (_e, name) => {
  const src = path.join(IMG_DIR, path.basename(name));
  const r = await dialog.showSaveDialog({ defaultPath: path.basename(name), filters: [{ name: '图片', extensions: [path.extname(name).slice(1) || 'png'] }] });
  if (r.canceled || !r.filePath) return false;
  fs.copyFileSync(src, r.filePath);
  return true;
});
ipcMain.handle('viewer:open', (_e, noteId, img) => openViewer(noteId, img));
ipcMain.handle('settings:set', (_e, patch) => setSettings(patch));
ipcMain.handle('shortcuts:pause', (_e, pause) => { if (pause) globalShortcut.unregisterAll(); else registerShortcuts(); });
ipcMain.handle('open:manager', (_e, tab) => openManager(tab));
ipcMain.handle('open:settings', () => openSettings());
ipcMain.handle('open:capture', () => openCapture());
ipcMain.handle('open:dataDir', () => shell.openPath(DATA));
ipcMain.handle('export:md', (_e, ids) => exportMarkdown(ids));
ipcMain.handle('backup:now', () => backupNow('manual'));
ipcMain.handle('backup:list', () => listBackups().map(b => {
  const d = readJSON(path.join(BK_DIR, b.file), null);
  return Object.assign(b, { count: Array.isArray(d) ? d.filter(n => !n.archived).length : null, archived: Array.isArray(d) ? d.filter(n => n.archived).length : null, ok: Array.isArray(d) });
}));
// 从备份恢复：先把现在的便签另存一份（恢复前的备份），再整份换成备份里的
ipcMain.handle('backup:restore', (_e, file) => {
  const f = path.join(BK_DIR, path.basename(String(file || '')));
  const d = readJSON(f, null);
  if (!Array.isArray(d)) return { ok: false, message: '这个备份文件读不出来' };
  backupNow('before-restore');
  notes = d;
  notesChanged();
  try { writeJSON(NOTES_FILE, notes); } catch (e) { log('restore write', e); }
  return { ok: true, count: d.length };
});
ipcMain.handle('open:logs', () => shell.openPath(LOG_DIR));
// 便签里的链接：只用系统浏览器打开 http / https / mailto
ipcMain.handle('open:external', (_e, url) => {
  try { const u = new URL(String(url)); if (['http:', 'https:', 'mailto:'].includes(u.protocol)) { shell.openExternal(u.href); return true; } } catch { /* ignore */ }
  return false;
});
ipcMain.on('edge:flushed', () => { if (flushWaiter) { flushWaiter(); flushWaiter = null; } });
ipcMain.handle('capture:save', (_e, text, remindAt) => {
  const t = (text || '').trim();
  if (!t) return null;
  const lines = t.split('\n');
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const n = createNote({
    title: lines[0].slice(0, 24),
    html: lines.map(l => `<div>${esc(l) || '<br>'}</div>`).join(''),
    remindAt: remindAt || null
  });
  if (captureWin && !captureWin.isDestroyed()) captureWin.hide();
  send(edgeWin, 'edge:flash', n.id);
  return n;
});
ipcMain.handle('capture:hide', () => { if (captureWin && !captureWin.isDestroyed()) captureWin.hide(); });
ipcMain.handle('welcome:done', (_e, patch) => {
  setSettings(Object.assign({ welcomed: true }, patch || {}));
  if (welcomeWin && !welcomeWin.isDestroyed()) welcomeWin.close();
  send(edgeWin, 'edge:hint');
});
ipcMain.handle('update:status', () => updater.getStatus());
ipcMain.handle('update:check', () => updater.check());
ipcMain.handle('update:install', () => updater.install());
ipcMain.handle('win:close', (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (w) w.close(); });

// ---------- 退出前先让编辑中的便签存好 ----------
let flushWaiter = null;
function flushEdge(timeout = 1200) {
  return new Promise((resolve) => {
    if (!edgeWin || edgeWin.isDestroyed() || edgeWin.webContents.isCrashed()) return resolve();
    const done = () => { clearTimeout(t); resolve(); };
    const t = setTimeout(() => { flushWaiter = null; resolve(); }, timeout);
    flushWaiter = done;
    send(edgeWin, 'edge:flush');
  });
}
let quitFlushed = false;
app.on('before-quit', (e) => {
  app.isQuiting = true;
  if (quitFlushed) return;
  e.preventDefault();
  flushEdge().finally(() => {
    quitFlushed = true;
    clearTimeout(saveTimer);
    try { writeJSON(NOTES_FILE, notes); } catch (err) { log('final save', err); }
    app.quit();
  });
});

// ---------- 安全：不让任何窗口跳转到别的网页或弹出新窗口，链接交给系统浏览器 ----------
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(({ url }) => {
    try { const u = new URL(url); if (['http:', 'https:', 'mailto:'].includes(u.protocol)) shell.openExternal(u.href); } catch { /* ignore */ }
    return { action: 'deny' };
  });
  wc.on('will-navigate', (ev, url) => { if (!url.startsWith('file://')) ev.preventDefault(); });
});

// ---------- lifecycle ----------
app.on('second-instance', () => openManager('notes'));
app.on('window-all-closed', (e) => { /* keep running in tray */ });

app.whenReady().then(() => {
  nativeTheme.themeSource = settings.theme;
  if (firstRun) writeJSON(NOTES_FILE, notes);
  createEdge();
  createTray();
  const failed = registerShortcuts();
  if (failed.length) console.warn('shortcut register failed', failed);
  applyAutostart();
  dailyBackup();
  cleanupImages();
  if (!settings.welcomed) openWelcome();
  updater.init({ enabled: settings.autoUpdate !== false, icon: iconPath, beforeInstall: () => flushEdge(), onStatus: (st) => { broadcast('update:status', st); updateTray(); } });
  if (recoveredFrom) {
    log('notes recovered from', recoveredFrom);
    setTimeout(() => {
      const msg = recoveredFrom.startsWith('空白')
        ? '便签文件损坏了，也没有找到能用的备份。坏掉的文件另存为 notes.corrupt-*.json，在数据文件夹里。'
        : `便签文件损坏了，已经从${recoveredFrom}恢复。坏掉的文件另存为 notes.corrupt-*.json，在数据文件夹里。`;
      send(edgeWin, 'edge:notice', msg);
      if (Notification.isSupported()) new Notification({ title: '边缘便签', body: msg, icon: iconPath }).show();
    }, 2500);
  }
  checkReminders();
  setInterval(checkReminders, 10 * 1000);
  setInterval(dailyBackup, 3600 * 1000);
  screen.on('display-metrics-changed', placeEdge);
  screen.on('display-added', placeEdge);
  screen.on('display-removed', placeEdge);
  nativeTheme.on('updated', () => broadcast('theme:changed', nativeTheme.shouldUseDarkColors));
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  clearTimeout(saveTimer);
  clearTimeout(settingsTimer);
  try { writeJSON(NOTES_FILE, notes); writeJSON(SETTINGS_FILE, settings); } catch (e) { log('will-quit save', e); }
});
