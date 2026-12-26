const { app, BrowserWindow, Menu, Notification, clipboard, dialog, ipcMain, nativeTheme, session, shell, webContents } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { fileURLToPath } = require('node:url');
const { listAgents, readAgent, terminalOf } = require('./agents');
const browserImport = require('./browser-import');
const { listChats } = require('./chats');
const { createCommands } = require('./commands');
const control = require('./control');
const design = require('./design');
const folder = require('./folder');
const git = require('./git');
const hooked = require('./hooked');
const naming = require('./naming');
const profiles = require('./profiles');
const reactGrab = require('./react-grab');
const requests = require('./requests');
const terminals = require('./terminals');
const turns = require('./turns');
const { hostPages, setFocusMode } = require('./web');

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const icon = path.join(__dirname, 'icon.png');
const MARKDOWN = /\.(md|markdown|mdx|mkd)$/i;
const MAX_RECENT = 60;

if (process.env.ATC_DATA) app.setPath('userData', process.env.ATC_DATA);
nativeTheme.themeSource = 'dark'; // the app has one look, whatever the system's
app.setAppUserModelId('io.github.kunaljha1.kunal-cmux');
if (!app.requestSingleInstanceLock()) app.quit();

const windows = new Map(); // webContents id -> { id, win, saved, ... }
const owners = new Map(); // terminal id -> the window that shows it
let quitting = false;
const from = (event) => windows.get(event.sender.id);
const lastFocused = () => [...windows.values()].sort((a, b) => b.focusedAt - a.focusedAt)[0];

// ---------- state ----------

const stateFile = () => path.join(app.getPath('userData'), 'state.json');
let state = { recent: [], vscodeTop: null, windows: [], zoom: 0, shell: null };

function loadState() {
  try {
    state = { ...state, ...JSON.parse(fs.readFileSync(stateFile(), 'utf8')) };
  } catch (error) {
    // Keep an unreadable file for inspection instead of overwriting it.
    if (error.code !== 'ENOENT') fs.renameSync(stateFile(), `${stateFile()}.bad`);
  }
  // Before 0.8 there was one window.
  const { session, bounds, ...rest } = state;
  state = rest;
  if (session && !state.windows.length) state.windows = [{ session, bounds }];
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

/** Sends news of a terminal to the window that shows it. */
const send = (channel, id, ...args) => {
  const win = owners.get(id)?.win;
  if (win && !win.isDestroyed()) win.webContents.send(channel, id, ...args);
};

ipcMain.handle('term:create', (event, options) => {
  owners.set(options.id, from(event));
  return terminals.create(options, { shell: state.shell, send });
});
ipcMain.on('term:attach', (_event, id) => terminals.release(id));
ipcMain.on('term:write', (_event, id, data) => terminals.write(id, data));
ipcMain.on('term:drawn', (_event, id, count) => terminals.drawn(id, count));
ipcMain.on('term:resize', (_event, id, cols, rows) => terminals.resize(id, cols, rows));
ipcMain.on('term:kill', (_event, id) => { owners.delete(id); terminals.kill(id); });
ipcMain.handle('term:shell', (_event, id) => terminals.get(id)?.shell || '');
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
const working = new Map(); // terminal id -> when its agent was first seen at work, or its prompt came
ipcMain.handle('agents:list', async (_event, titles) => {
  const agents = { ...await hooked.listHooked((id) => Boolean(terminals.get(id))), ...await listAgents(terminals.shells, titles) };
  for (const [id, { status, cwd }] of Object.entries(agents)) {
    if (status === 'idle') { if (Date.now() - (working.get(id) || 0) > 5000) working.delete(id); continue; }
    // Claude says so itself where the app starts it; elsewhere this is how a turn shows.
    if (!working.has(id) && cwd) { working.set(id, Date.now()); turns.begin(id, cwd); }
  }
  return agents;
});
// Its prompt is back, so what ran in the terminal is over.
ipcMain.on('agents:over', (_event, id) => hooked.report('', 'end', id));
// A name for the chat in a terminal, or null to leave the one it has.
ipcMain.handle('agents:name', (_event, id, { agent, sessionId, cwd }) => {
  const chat = agent ? hooked.chatIn(id) : { agent: 'claude', id: sessionId, cwd };
  return chat && state.autoName && /^[\w-]+$/.test(chat.id || '') ? naming.suggest(chat, state.namingAgent) : null;
});
// macOS keeps little memory free by design, so there this says nothing.
ipcMain.handle('memory:low', () => (process.env.ATC_TEST && global.memoryLow) || (!isMac && os.freemem() < Math.min(os.totalmem() * 0.05, 1024 ** 3)));
ipcMain.handle('agents:read', (_event, file, version) => readAgent(file, version));
ipcMain.handle('chats:list', listChats);

// What each terminal showed, so it is there again after a restart.
const historyDir = () => path.join(app.getPath('userData'), 'history');
const historyFile = (id) => (/^[\w-]+$/.test(id) ? path.join(historyDir(), `${id}.txt`) : null);
ipcMain.handle('history:read', (_event, id) => fs.promises.readFile(historyFile(id), 'utf8').catch(() => ''));
const tabIds = (node) => (node.split ? [...tabIds(node.a), ...tabIds(node.b)] : node.tabs.map((tab) => tab.id));
/** Writes the histories in `changed`, and drops those of terminals neither in `open` nor in another window. */
async function saveHistory(own, changed, open) {
  await fs.promises.mkdir(historyDir(), { recursive: true });
  await Promise.all(Object.entries(changed).map(([id, text]) => historyFile(id) && fs.promises.writeFile(historyFile(id), text)));
  const others = state.windows.filter((saved) => saved !== own.saved).flatMap(({ session }) => [...(session?.workspaces || []), ...(session?.dock?.root ? [session.dock] : [])].flatMap((w) => tabIds(w.root)));
  const keep = new Set([...open, ...others].map((id) => `${id}.txt`));
  for (const name of await fs.promises.readdir(historyDir())) {
    if (!keep.has(name)) await fs.promises.rm(path.join(historyDir(), name), { force: true });
  }
}
ipcMain.handle('history:save', (event, changed, open) => saveHistory(from(event), changed, open));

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
ipcMain.on('md:watch', (event, id, file) => {
  const { win, watchers } = from(event);
  const listener = (now, before) => {
    if (now.mtimeMs !== before.mtimeMs || now.size !== before.size) win.webContents.send('md:changed', id);
  };
  fs.watchFile(file, { interval: 500 }, listener);
  watchers.set(id, () => fs.unwatchFile(file, listener));
});
ipcMain.on('md:unwatch', (event, id) => {
  const { watchers } = from(event);
  watchers.get(id)?.();
  watchers.delete(id);
});

ipcMain.handle('folder:list', (_event, dir) => folder.list(dir));
ipcMain.handle('folder:names', (_event, dir) => folder.names(dir));
ipcMain.handle('folder:search', (_event, dir, query, options) => folder.search(dir, query, options));
ipcMain.handle('file:read', (_event, file) => folder.read(file));
ipcMain.handle('file:write', (_event, file, text, before) => folder.write(file, text, before));
ipcMain.on('file:show', (_event, file) => { if (!process.env.ATC_TEST) shell.showItemInFolder(folder.local(file)); });
ipcMain.handle('file:pick', async (event) => {
  if (process.env.ATC_TEST) return global.filesPicked || [];
  const result = await dialog.showOpenDialog(from(event).win, { properties: ['openFile', 'multiSelections'] });
  return result.canceled ? [] : result.filePaths;
});
ipcMain.handle('git:status', (_event, dir) => git.status(dir));
ipcMain.handle('git:diff', (_event, dir, source, terminal) => git.diff(dir, source, (root, options) => turns.diff(root, terminal, options)));
// The keys that stay the app's while a web page has the keyboard.
ipcMain.on('web:keys', (event, keys) => { from(event).webKeys = new Set(keys); });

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
/** Opens the folder a file:// link names, or shows its file there. It is never run: any program's output can hold a link. */
ipcMain.on('open:file', (_event, url) => {
  let file;
  try { file = path.resolve(fileURLToPath(url.split('#')[0])); } catch { return; }
  // UNC paths would make Windows contact another machine.
  if ((isWin && file.startsWith('\\\\')) || !fs.existsSync(file)) return;
  const folder = isDirectory(file);
  if (process.env.ATC_TEST) openedUrls.push(`${folder ? 'folder' : 'shown'}: ${file}`);
  // On the Mac an app is a folder, and opening it would run it.
  else if (folder && !(isMac && path.extname(file))) shell.openPath(file);
  else shell.showItemInFolder(file);
});

// ---------- everything else ----------

const settings = () => ({ shell: state.shell, resumeChats: state.resumeChats !== false, confirmQuit: state.confirmQuit !== false, shortcuts: state.shortcuts || {},
  linksInside: Boolean(state.linksInside), textBox: Boolean(state.textBox), textBoxAction: state.textBoxAction || 'text', templates: state.templates || [],
  hibernate: Boolean(state.hibernate), hibernateLimit: state.hibernateLimit || 12, hibernateSeconds: state.hibernateSeconds || 5,
  autoName: Boolean(state.autoName), namingAgent: state.namingAgent || 'auto' });
ipcMain.handle('settings:read', () => ({ settings: settings(), shells: terminals.knownShells(), namers: naming.agents(), namingTrouble: naming.trouble(), file: stateFile() }));
ipcMain.handle('settings:save', (event, change) => {
  for (const name of Object.keys(settings())) if (name in change) state[name] = change[name];
  writeState();
  for (const own of windows.values()) if (own !== from(event)) own.win.webContents.send('settings:changed', settings());
  return settings();
});

ipcMain.handle('app:init', (event) => ({
  platform: process.platform,
  windowsBuild: isWin ? Number(os.release().split('.')[2]) : 0,
  home: os.homedir(),
  session: from(event).saved.session,
  live: from(event).live,
  zoom: state.zoom,
  settings: settings(),
}));
ipcMain.on('app:session', (event, session) => {
  const own = from(event);
  if (own) { own.saved.session = session; saveState(); }
});
ipcMain.on('app:zoom', (_event, zoom) => { state.zoom = zoom; saveState(); });
ipcMain.handle('recent:list', () => { syncVscodeRecent(); return state.recent.filter(isDirectory); });
ipcMain.on('recent:add', (_event, dir) => addRecent(dir));
ipcMain.handle('folder:pick', async (event) => {
  const result = await dialog.showOpenDialog(from(event).win, { properties: ['openDirectory', 'createDirectory'] });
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
ipcMain.handle('menu', (event, items) => new Promise((resolve) => {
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
    .popup({ window: from(event).win, callback: () => setTimeout(() => resolve(chosen), 50) });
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
ipcMain.handle('confirm', async (event, { message, detail, ok }) => {
  // The test has no one to answer, so it takes the default answer.
  if (process.env.ATC_TEST) {
    (global.confirmed ??= []).push(message);
    return true;
  }
  const { response } = await dialog.showMessageBox(from(event).win, { type: 'question', message, detail, buttons: [ok, 'Cancel'], defaultId: 0, cancelId: 1 });
  return response === 0;
});
ipcMain.on('clip:write', (_event, text) => clipboard.writeText(text));
ipcMain.on('notify', (event, { title, body, id }) => {
  const { win } = from(event);
  if (win.isFocused()) return;
  win.flashFrame(true);
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body, icon });
  notification.on('click', () => {
    // The terminal may have moved to another window since.
    const shown = owners.get(id)?.win ?? win;
    if (shown.isDestroyed()) return;
    shown.show();
    shown.focus();
    shown.webContents.send('tab:focus', id);
  });
  notification.show();
});

// ---------- browser profiles ----------

profiles.open({ read: () => state.profiles || [], write(list) {
  state.profiles = list;
  writeState();
  for (const { win } of windows.values()) if (!win.isDestroyed()) win.webContents.send('profiles:changed', profiles.list());
} });
/** What `work` gives, or what went wrong as words to show. */
const told = async (work) => { try { return { value: await work() }; } catch (error) { return { error: error.message }; } };
ipcMain.handle('profiles:list', () => profiles.list());
ipcMain.handle('profiles:change', (_event, what, ...args) => told(() => ({ add: profiles.add, rename: profiles.rename })[what](...args)));
ipcMain.handle('browsers:list', () => browserImport.sources().map(({ id, name }) => ({ id, name })));
ipcMain.handle('browsers:import', (_event, id, profile) => told(() => browserImport.importFrom(id, profile)));
/** What the bar over a page has it do. */
ipcMain.handle('web:act', (event, id, kind, what, value) => {
  const page = webContents.fromId(id);
  if (page?.hostWebContents !== event.sender) return { error: 'The page is not there any more.' };
  return told(() => ({ design: () => design.act(page, what, value), grab: () => reactGrab.toggle(page, value), focus: () => setFocusMode(page) })[kind]());
});
ipcMain.on('notice', (event, message) => { if (!process.env.ATC_TEST) dialog.showMessageBox(from(event).win, { type: 'info', message }); });

// ---------- the cmux command, and Claude's hooks ----------

const asked = new Map(); // number -> { resolve, reject, timer }
let asking = 0;
/** Has a window do something for a command. */
function ask(id, method, params, ms = 20000) {
  const { win } = windows.get(id) || {};
  if (!win || win.isDestroyed()) return Promise.reject(new Error('That window is closed.'));
  return new Promise((resolve, reject) => {
    const number = ++asking;
    asked.set(number, { resolve, reject, timer: setTimeout(() => { asked.delete(number); reject(new Error('The window did not answer.')); }, ms) });
    win.webContents.send('control:ask', number, method, params);
  });
}
ipcMain.on('control:answer', (_event, number, { value, error }) => {
  const { resolve, reject, timer } = asked.get(number) || {};
  if (!timer) return;
  clearTimeout(timer);
  asked.delete(number);
  if (error) reject(new Error(error)); else resolve(value);
});
const listed = () => { const front = lastFocused(); return [...windows.values()].filter((own) => own.started).map((own) => ({ id: own.id, focused: own === front })); };
let repl = null;
const command = createCommands({ ask, version: app.getVersion(), windows: listed,
  // Loaded when an agent first uses it.
  repl: () => { repl ??= require('./repl').createRepl({ ask, windows: listed }); return repl; },
  openPath: (file) => (isWin && file.startsWith('\\\\') ? 'none' : isDirectory(file) ? 'folder' : fs.existsSync(file) ? 'file' : 'none') });
async function hook(name, surface, input, response, pid) {
  if (name === 'permission' && owners.has(surface)) return requests.add(surface, input, response);
  const isAgent = name === 'codex' || Object.hasOwn(hooked.AGENTS, name);
  // The hook has to run until its terminal is found.
  if (isAgent && !surface && pid && input.input) surface = await hooked.placeOf(name, input.input, input.event, () => terminalOf(pid, terminals.shells));
  if (isAgent && input.event === 'ask' && owners.has(surface) && input.input) return askFor(name, surface, input.input, response);
  response.end('{}');
  if (isAgent) {
    if (!terminals.get(surface) || !input.input || !hooked.report(name, input.event, surface, input.input) || input.event !== 'prompt') return;
    [name, input] = ['prompt', { ...input.input, cwd: input.input.cwd || terminals.get(surface).cwd }];
  }
  if (name !== 'prompt' || !terminals.get(surface) || !input.cwd) return;
  working.set(surface, Date.now());
  turns.begin(surface, input.cwd);
}
/** Shows what another agent asks for in the feed. Its hook gets the answer. */
function askFor(name, surface, input, response) {
  const agent = hooked.AGENTS[name].name;
  hooked.report(name, 'permission', surface, input);
  requests.add(surface, input, response, agent);
  // A plugin tells itself when it was answered; a hook only runs until then.
  if (hooked.AGENTS[name].format !== 'plugin') response.on('close', () => hooked.report(name, 'working', surface, input));
  ask(owners.get(surface).id, 'notify', { surface, body: `${agent} needs your answer` }).catch(() => { /* the feed shows it */ });
}
requests.onChange(() => { for (const own of windows.values()) if (!own.win.isDestroyed()) own.win.webContents.send('requests:changed', requests.list().filter(({ surface }) => owners.get(surface) === own)); });
ipcMain.on('requests:answer', (_event, id, answer) => requests.answer(id, answer));

// ---------- windows ----------

/** Closes every window, asking once. All of them come back at the next start. */
function quit() {
  const first = lastFocused();
  if (!first) return app.quit();
  if (!answers(first)) { first.win.destroy(); return quit(); }
  if (first.win.isMinimized()) first.win.restore();
  first.win.focus();
  first.win.webContents.send('app:closing', 'quit');
}
ipcMain.on('app:quit', quit);
ipcMain.on('app:ready', (event) => { const own = from(event); own.started = true; own.ready(); });
// A page that crashed, or never started, has nothing to save and can't answer.
const answers = (own) => own.started && !own.win.webContents.isCrashed();
// The page saved what it shows and may close. `why` is what it was asked:
// 'quit', 'window' for one of several, or 'rest' for the others when quitting.
ipcMain.on('app:close', (event, why) => {
  const own = from(event);
  if (!own) return;
  // The last window's workspaces are kept, however it closes.
  if (why === 'window' && windows.size > 1 && !quitting) forget(own);
  if (why === 'quit' && !quitting) {
    quitting = true;
    for (const other of windows.values()) {
      if (other === own) continue;
      if (!answers(other)) other.win.destroy();
      else other.win.webContents.send('app:closing', 'rest');
    }
  }
  own.leaving = true;
  own.win.close();
});
// A file that could not be saved keeps its window open.
ipcMain.on('app:stay', () => { quitting = false; });
ipcMain.on('window:close', (event) => from(event)?.win.close());
ipcMain.on('window:new', (event) => {
  const { x, y, width, height } = from(event).win.getNormalBounds();
  createWindow({ session: null, bounds: { x: x + 24, y: y + 24, width, height } });
});
ipcMain.on('window:fullscreen', (event) => { const { win } = from(event); win.setFullScreen(!win.isFullScreen()); });

/** The other windows, named by the workspace each shows. */
ipcMain.handle('window:others', (event) => [...windows.values()].filter((w) => w !== from(event)).map(({ id, saved }) => {
  const open = saved.session?.workspaces || [];
  const name = open.find((w) => w.id === saved.session.current)?.name || 'ATC';
  return { id, name: open.length > 1 ? `${name} and ${open.length - 1} more` : name };
}));

/** Holds a terminal's output while it moves to another window. */
ipcMain.handle('term:hold', (_event, id) => terminals.hold(id));
/**
 * Moves workspaces to window `to`, or to a new one. `live` is what their running
 * terminals show; those keep running and belong to that window from now on.
 */
ipcMain.handle('window:move', async (event, workspaces, live, to) => {
  let target = windows.get(to);
  if (target) {
    // Saved at once, so the terminals' histories always belong to a window.
    const session = target.saved.session || { groups: [] };
    target.saved.session = { ...session, workspaces: [...(session.workspaces || []), ...workspaces] };
    await target.isReady;
    if (target.win.isDestroyed()) target = null;
  }
  if (target) {
    for (const id of Object.keys(live)) owners.set(id, target);
    target.win.webContents.send('window:adopt', workspaces, live);
    if (target.win.isMinimized()) target.win.restore();
    target.win.focus();
  } else {
    const { x, y, width, height } = from(event).win.getNormalBounds();
    const opened = createWindow({ session: { current: workspaces[0].id, groups: [], workspaces }, bounds: { x: x + 24, y: y + 24, width, height } }, live);
    for (const id of Object.keys(live)) owners.set(id, opened);
  }
  saveState();
});

function forget(own) {
  state.windows = state.windows.filter((saved) => saved !== own.saved);
}

/** Opens a window on `saved`, its `{ session, bounds }` in the state file. */
function createWindow(saved = { session: null, bounds: null }, live = {}) {
  if (!state.windows.includes(saved)) state.windows.push(saved);
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    ...saved.bounds,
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
      webviewTag: true,
    },
  });
  const { id } = win.webContents;
  const own = { id, win, saved, live, leaving: false, focusedAt: Date.now(), watchers: new Map(), webKeys: new Set() };
  own.isReady = new Promise((resolve) => { own.ready = resolve; });
  windows.set(id, own);
  win.once('ready-to-show', () => win.show());
  win.on('focus', () => { own.focusedAt = Date.now(); win.flashFrame(false); });
  // Ask first, as the Mac does. The page answers once it has saved what the
  // terminals show.
  win.on('close', (event) => {
    saved.bounds = win.getNormalBounds();
    writeState();
    if (own.leaving || !answers(own)) return;
    event.preventDefault();
    win.webContents.send('app:closing', windows.size > 1 ? 'window' : 'quit');
  });
  win.on('closed', () => {
    windows.delete(id);
    own.ready();
    for (const stop of own.watchers.values()) stop();
    for (const [terminal, owner] of owners) if (owner === own) { owners.delete(terminal); terminals.kill(terminal); }
    writeState();
  });
  // A page that hangs can't answer; let its window close.
  win.on('unresponsive', () => { own.leaving = true; });
  win.on('responsive', () => { own.leaving = false; });
  // Windows is shutting down or signing out: don't stand in its way.
  win.on('query-session-end', () => { quitting = true; for (const each of windows.values()) each.leaving = true; });
  hostPages(win, { openExternal, keys: () => own.webKeys });
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), process.env.ATC_TEST ? { query: { test: '1' } } : {});
  return own;
}

// Every shortcut belongs to the renderer; macOS still needs an Edit menu.
Menu.setApplicationMenu(isMac
  ? Menu.buildFromTemplate([
    { label: 'ATC', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
  ])
  : null);

app.on('second-instance', () => {
  const win = lastFocused()?.win;
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});
app.whenReady().then(async () => {
  loadState();
  turns.open(path.join(app.getPath('userData'), 'turns'));
  // Without it terminals still work, only `cmux` in them does not.
  await control.start(app.getPath('userData'), { command, hook }).catch((error) => console.error('Could not start the cmux command:', error.message));
  for (const saved of state.windows.length ? [...state.windows] : [undefined]) createWindow(saved);
});
app.on('before-quit', (event) => {
  if (quitting || !windows.size) return;
  event.preventDefault();
  quit();
});
app.on('window-all-closed', () => app.quit());
// On Windows the process now and then hangs as it ends, after a terminal was
// closed, and stays behind unseen. So once all is saved, it ends itself.
app.on('will-quit', async (event) => {
  requests.closeAll();
  repl?.end();
  naming.stop();
  terminals.killAll();
  control.stop();
  if (!isWin || !app.isReady()) return;
  event.preventDefault();
  const stores = [session.defaultSession, ...profiles.sessions()];
  for (const store of stores) store.flushStorageData();
  await Promise.race([Promise.allSettled(stores.map((store) => store.cookies.flushStore())), new Promise((done) => { setTimeout(done, 1000); })]);
  // The storage process writes on its own; there is nothing to wait for but time.
  setTimeout(() => process.kill(process.pid, 'SIGKILL'), 300);
});
