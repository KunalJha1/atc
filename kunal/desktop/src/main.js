const { app, BrowserWindow, Menu, Notification, clipboard, dialog, ipcMain, nativeTheme, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { fileURLToPath } = require('node:url');
const { listAgents, readAgent } = require('./agents');
const terminals = require('./terminals');

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const icon = path.join(__dirname, 'icon.png');
const MARKDOWN = /\.(md|markdown|mdx|mkd)$/i;
const MAX_RECENT = 60;

if (process.env.ATC_DATA) app.setPath('userData', process.env.ATC_DATA);
nativeTheme.themeSource = 'dark'; // the app has one look, whatever the system's
app.setAppUserModelId('io.github.kunaljha1.kunal-cmux');
if (!app.requestSingleInstanceLock()) app.quit();

let win;
const watchers = new Map();

// ---------- state ----------

const stateFile = () => path.join(app.getPath('userData'), 'state.json');
let state = { recent: [], vscodeTop: null, session: null, zoom: 0, bounds: null, shell: null };

function loadState() {
  try {
    state = { ...state, ...JSON.parse(fs.readFileSync(stateFile(), 'utf8')) };
  } catch (error) {
    // Keep an unreadable file for inspection instead of overwriting it.
    if (error.code !== 'ENOENT') fs.renameSync(stateFile(), `${stateFile()}.bad`);
  }
}

let saveTimer;
function writeState() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const temporary = `${stateFile()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(state, null, 2));
  fs.renameSync(temporary, stateFile());
}
function saveState() {
  saveTimer ??= setTimeout(writeState, 300);
}

const { isDirectory } = terminals;
const samePath = (a, b) => (isWin ? a.toLowerCase() === b.toLowerCase() : a === b);

function repoRoot(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return dir;
  }
}

function addRecent(dir) {
  if (!dir || !isDirectory(dir)) return;
  const folder = repoRoot(path.resolve(dir));
  if (samePath(folder, os.homedir()) || path.dirname(folder) === folder) return;
  if (state.recent[0] && samePath(state.recent[0], folder)) return;
  state.recent = [folder, ...state.recent.filter((r) => !samePath(r, folder))].slice(0, MAX_RECENT);
  saveState();
}

/** VS Code's recent local folders, newest first. Its database is only ever read. */
function vscodeRecent() {
  // VS Code has kept the list in both places.
  const files = process.env.ATC_VSCODE_DB ? [process.env.ATC_VSCODE_DB] : [
    path.join(os.homedir(), '.vscode-shared', 'sharedStorage', 'state.vscdb'),
    path.join(app.getPath('appData'), 'Code', 'User', 'globalStorage', 'state.vscdb'),
  ];
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const row = db.prepare("select value from ItemTable where key = 'history.recentlyOpenedPathsList'").get();
      if (!row) continue;
      const value = typeof row.value === 'string' ? row.value : Buffer.from(row.value).toString('utf8');
      return JSON.parse(value).entries
        .filter((entry) => entry.folderUri?.startsWith('file:///'))
        .map((entry) => fileURLToPath(entry.folderUri).replace(/^[a-z]:/, (drive) => drive.toUpperCase()));
    } catch (error) {
      console.error('Could not read recent folders from VS Code:', error.message);
    } finally {
      db?.close();
    }
  }
  return [];
}

/**
 * Neither list has dates. Folders ahead of the one that led VS Code's list last
 * time were opened since, so they go on top; the first time, all go at the end.
 */
function syncVscodeRecent() {
  const theirs = vscodeRecent();
  if (!theirs.length || (state.vscodeTop && samePath(theirs[0], state.vscodeTop))) return;
  const seen = state.vscodeTop ? theirs.findIndex((p) => samePath(p, state.vscodeTop)) : 0;
  const fresh = theirs.slice(0, seen < 0 ? 1 : seen);
  state.recent = [...fresh, ...state.recent, ...theirs]
    .filter((p, i, all) => all.findIndex((q) => samePath(p, q)) === i).slice(0, MAX_RECENT);
  state.vscodeTop = theirs[0];
  saveState();
}

// ---------- terminals and agents ----------

const send = (channel, ...args) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
};

ipcMain.handle('term:create', (_event, options) => terminals.create(options, { shell: state.shell, send }));
ipcMain.on('term:write', (_event, id, data) => terminals.write(id, data));
ipcMain.on('term:drawn', (_event, id, count) => terminals.drawn(id, count));
ipcMain.on('term:resize', (_event, id, cols, rows) => terminals.resize(id, cols, rows));
ipcMain.on('term:kill', (_event, id) => terminals.kill(id));
ipcMain.handle('term:running', (_event, id) => terminals.running(id));
ipcMain.on('term:cwd', (_event, id, cwd) => {
  if (!terminals.get(id) || !isDirectory(cwd)) return;
  terminals.setDirectory(id, path.resolve(cwd));
  addRecent(path.resolve(cwd));
});
ipcMain.handle('term:cwd', async (_event, id) => {
  const cwd = await terminals.currentDirectory(id);
  addRecent(cwd);
  return cwd;
});
ipcMain.handle('agents:list', (_event, titles) => listAgents(terminals.shells, titles));
ipcMain.handle('agents:read', (_event, file, version) => readAgent(file, version));

// What each terminal showed, so it is there again after a restart.
const historyDir = () => path.join(app.getPath('userData'), 'history');
const historyFile = (id) => (/^[\w-]+$/.test(id) ? path.join(historyDir(), `${id}.txt`) : null);
ipcMain.handle('history:read', (_event, id) => fs.promises.readFile(historyFile(id), 'utf8').catch(() => ''));
/** Writes the histories in `changed`, and drops those of terminals not in `open`. */
async function saveHistory(changed, open) {
  await fs.promises.mkdir(historyDir(), { recursive: true });
  await Promise.all(Object.entries(changed).map(([id, text]) => historyFile(id) && fs.promises.writeFile(historyFile(id), text)));
  const keep = new Set(open.map((id) => `${id}.txt`));
  for (const name of await fs.promises.readdir(historyDir())) {
    if (!keep.has(name)) await fs.promises.rm(path.join(historyDir(), name), { force: true });
  }
}
ipcMain.handle('history:save', (_event, changed, open) => saveHistory(changed, open));

// ---------- files and links ----------

function resolveMarkdown(text, base) {
  let file = text;
  if (/^file:/i.test(file)) {
    try { file = fileURLToPath(file); } catch { return null; }
  }
  if (file.startsWith('~')) file = path.join(os.homedir(), file.slice(1));
  file = path.resolve(base, file);
  // UNC paths would make Windows contact another machine.
  if (isWin && file.startsWith('\\\\')) return null;
  if (!MARKDOWN.test(file)) return null;
  try { return fs.statSync(file).isFile() ? file : null; } catch { return null; }
}
ipcMain.handle('md:resolve', async (_event, text, from) => {
  const base = from.terminal ? await terminals.currentDirectory(from.terminal) : path.dirname(from.file);
  return resolveMarkdown(text, base);
});
ipcMain.handle('md:read', (_event, file) => {
  if (!MARKDOWN.test(file)) throw new Error('Not a Markdown file');
  return fs.promises.readFile(file, 'utf8');
});
/** Saves an edit, unless the file is no longer what the editor started from. */
ipcMain.handle('md:write', async (_event, file, text, before) => {
  if (!MARKDOWN.test(file)) throw new Error('Not a Markdown file');
  const now = await fs.promises.readFile(file, 'utf8').catch(() => null);
  if (now !== before && now !== text) return false;
  if (now !== text) await fs.promises.writeFile(file, text);
  return true;
});
ipcMain.on('md:watch', (_event, id, file) => {
  const listener = (now, before) => {
    if (now.mtimeMs !== before.mtimeMs || now.size !== before.size) send('md:changed', id);
  };
  fs.watchFile(file, { interval: 500 }, listener);
  watchers.set(id, () => fs.unwatchFile(file, listener));
});
ipcMain.on('md:unwatch', (_event, id) => {
  watchers.get(id)?.();
  watchers.delete(id);
});

const openedUrls = []; // read by the end-to-end test
function openExternal(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return; }
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return;
  if (process.env.ATC_TEST) openedUrls.push(parsed.href);
  else shell.openExternal(parsed.href);
}
if (process.env.ATC_TEST) global.openedUrls = openedUrls;
ipcMain.on('open:url', (_event, url) => openExternal(url));

// ---------- everything else ----------

ipcMain.handle('app:init', () => ({
  platform: process.platform,
  windowsBuild: isWin ? Number(os.release().split('.')[2]) : 0,
  home: os.homedir(),
  session: state.session,
  zoom: state.zoom,
  resumeChats: state.resumeChats !== false,
}));
ipcMain.on('app:session', (_event, session) => { state.session = session; saveState(); });
ipcMain.on('app:zoom', (_event, zoom) => { state.zoom = zoom; saveState(); });
ipcMain.handle('recent:list', () => { syncVscodeRecent(); return state.recent.filter(isDirectory); });
ipcMain.on('recent:add', (_event, dir) => addRecent(dir));
ipcMain.handle('folder:pick', async () => {
  const result = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});
/** The checked-out branch, or a short commit when detached. */
ipcMain.handle('git:branch', (_event, folder) => {
  try {
    let git = path.join(repoRoot(folder), '.git');
    // A worktree's .git is a file that points at the real folder.
    if (fs.statSync(git).isFile()) git = path.resolve(path.dirname(git), fs.readFileSync(git, 'utf8').replace(/^gitdir:\s*/, '').trim());
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    return head.startsWith('ref: refs/heads/') ? head.slice(16) : head.slice(0, 7);
  } catch { return null; }
});
ipcMain.handle('menu', (_event, items) => new Promise((resolve) => {
  let chosen = -1;
  // The test names the item to choose, as a path of labels, instead of clicking.
  if (process.env.ATC_TEST && global.menuChoice) {
    const labels = global.menuChoice;
    global.menuChoice = null;
    global.menuShown = items.map((item) => item?.label ?? '-');
    let list = items;
    const at = [];
    for (const label of labels) {
      const index = (list || []).findIndex((item) => item?.label === label && item.enabled !== false);
      if (index < 0) return resolve(-1);
      at.push(index);
      list = list[index].submenu;
    }
    return resolve(at.length > 1 ? at : at[0]);
  }
  // An item with `submenu` opens a list; a choice there reports as [item, choice].
  const build = (list, at = []) => list.map((item, index) => {
    if (!item) return { type: 'separator' };
    if (item.submenu) return { label: item.label, enabled: item.enabled && item.submenu.length > 0, submenu: build(item.submenu, [...at, index]) };
    return { label: item.label, enabled: item.enabled, click: () => { chosen = at.length ? [...at, index] : index; } };
  });
  Menu.buildFromTemplate(build(items))
    // On some systems the menu reports closing before the click.
    .popup({ window: win, callback: () => setTimeout(() => resolve(chosen), 50) });
}));
// A terminal only takes text, so a copied image pastes as the path of a file.
// Claude Code attaches an image when its path is pasted.
const pastedDir = path.join(app.getPath('temp'), 'atc-pasted-images');
async function clipboardData(type) {
  for (const item of await clipboard.read()) {
    if (item.types.includes(type)) return Buffer.from(await (await item.getType(type)).arrayBuffer());
  }
  return null;
}
async function pastedImage() {
  const png = await clipboardData('image/png');
  if (!png?.length) return '';
  fs.mkdirSync(pastedDir, { recursive: true });
  for (const name of fs.readdirSync(pastedDir)) {
    const old = path.join(pastedDir, name);
    if (Date.now() - fs.statSync(old).mtimeMs > 24 * 60 * 60 * 1000) fs.rmSync(old, { force: true });
  }
  const file = path.join(pastedDir, `image-${Date.now()}.png`);
  fs.writeFileSync(file, png);
  return file;
}
// A file copied in Explorer.
async function copiedFile() {
  const links = (await clipboardData('text/uri-list'))?.toString() ?? '';
  const link = links.split(/\r?\n/).find((line) => line.startsWith('file:'));
  return link ? fileURLToPath(link) : '';
}
ipcMain.handle('clip:read', async () => {
  const text = await clipboard.readText();
  if (text) return text;
  const file = await copiedFile().catch(() => '') || await pastedImage();
  return /\s/.test(file) ? `"${file}"` : file;
});
ipcMain.handle('confirm', async (_event, { message, detail, ok }) => {
  // The test has no one to answer, so it takes the default answer.
  if (process.env.ATC_TEST) {
    (global.confirmed ??= []).push(message);
    return true;
  }
  const { response } = await dialog.showMessageBox(win, { type: 'question', message, detail, buttons: [ok, 'Cancel'], defaultId: 0, cancelId: 1 });
  return response === 0;
});
ipcMain.on('clip:write', (_event, text) => clipboard.writeText(text));
ipcMain.on('notify', (_event, { title, body, id }) => {
  if (!win || win.isFocused()) return;
  win.flashFrame(true);
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body, icon });
  notification.on('click', () => {
    win.show();
    win.focus();
    send('tab:focus', id);
  });
  notification.show();
});

let leaving = false;
ipcMain.on('app:close', () => { leaving = true; win.close(); });
ipcMain.on('window:fullscreen', () => win.setFullScreen(!win.isFullScreen()));

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    ...state.bounds,
    minWidth: 560,
    minHeight: 360,
    title: 'ATC',
    icon,
    backgroundColor: '#1e1e1e',
    titleBarStyle: 'hidden',
    ...(isMac ? { trafficLightPosition: { x: 10, y: 8 } } : { titleBarOverlay: { color: '#1e1e1e', symbolColor: '#d6d6d6', height: 27 } }),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.on('focus', () => win.flashFrame(false));
  // Closing the window quits, so ask first, as Cmd+Q does on the Mac. The page
  // answers once it has saved what the terminals show.
  win.on('close', (event) => {
    state.bounds = win.getNormalBounds();
    writeState();
    if (leaving || win.webContents.isCrashed()) return;
    event.preventDefault();
    send('app:closing');
  });
  // A page that hangs can't answer; let its window close.
  win.on('unresponsive', () => { leaving = true; });
  win.on('responsive', () => { leaving = false; });
  // Windows is shutting down or signing out: don't stand in its way.
  win.on('query-session-end', () => { leaving = true; });
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), process.env.ATC_TEST ? { query: { test: '1' } } : {});
}

// Every shortcut belongs to the renderer; macOS still needs an Edit menu.
Menu.setApplicationMenu(isMac
  ? Menu.buildFromTemplate([
    { label: 'ATC', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
  ])
  : null);

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});
app.whenReady().then(() => { loadState(); createWindow(); });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => terminals.killAll());
