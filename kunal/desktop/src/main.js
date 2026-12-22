const { app, BrowserWindow, Menu, Notification, clipboard, dialog, ipcMain, shell } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { fileURLToPath } = require('node:url');
const pty = require('node-pty');

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const icon = path.join(__dirname, 'icon.png');
const MARKDOWN = /\.(md|markdown|mdx|mkd)$/i;
const MAX_RECENT = 60;

if (process.env.ATC_DATA) app.setPath('userData', process.env.ATC_DATA);
app.setAppUserModelId('io.github.kunaljha1.kunal-cmux');
if (!app.requestSingleInstanceLock()) app.quit();

let win;
const terminals = new Map();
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

const isDirectory = (p) => {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
};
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

// ---------- terminals ----------

function onPath(command) {
  return (process.env.PATH || '').split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, command)));
}

// Reports the folder after every prompt, so relative paths and recents work.
const POWERSHELL_INIT = [
  '$global:__kunalPrompt = $function:prompt',
  'function global:prompt {',
  '  $out = & $global:__kunalPrompt',
  '  if ($PWD.Provider.Name -eq "FileSystem") { $out = "$([char]27)]9;9;$($PWD.ProviderPath)$([char]7)$out" }',
  '  $out',
  '}',
].join('\n');

function shellCommand() {
  if (state.shell?.file) return { file: state.shell.file, args: state.shell.args || [] };
  if (isWin) {
    const encoded = Buffer.from(POWERSHELL_INIT, 'utf16le').toString('base64');
    return {
      file: onPath('pwsh.exe') ? 'pwsh.exe' : 'powershell.exe',
      args: ['-NoLogo', '-NoExit', '-EncodedCommand', encoded],
    };
  }
  return { file: process.env.SHELL || '/bin/bash', args: ['-l'] };
}

const send = (channel, ...args) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
};

ipcMain.handle('term:create', (_event, { id, cwd, cols, rows }) => {
  if (terminals.has(id)) return;
  const dir = cwd && isDirectory(cwd) ? cwd : os.homedir();
  const { file, args } = shellCommand();
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'ATC' };
  delete env.ELECTRON_RUN_AS_NODE;
  const proc = pty.spawn(file, args, { name: 'xterm-256color', cols, rows, cwd: dir, env });
  terminals.set(id, { proc, cwd: dir });
  proc.onData((data) => send('term:data', id, data));
  proc.onExit(() => {
    if (terminals.delete(id)) send('term:exit', id);
  });
});
ipcMain.on('term:write', (_event, id, data) => terminals.get(id)?.proc.write(data));
ipcMain.on('term:resize', (_event, id, cols, rows) => {
  if (cols > 0 && rows > 0) terminals.get(id)?.proc.resize(cols, rows);
});
ipcMain.on('term:kill', (_event, id) => {
  const terminal = terminals.get(id);
  terminals.delete(id);
  terminal?.proc.kill();
});
ipcMain.on('term:cwd', (_event, id, cwd) => {
  const terminal = terminals.get(id);
  if (!terminal || !isDirectory(cwd)) return;
  terminal.cwd = path.resolve(cwd);
  addRecent(terminal.cwd);
});

// Shells that do not report their folder are asked through the OS instead.
async function currentDirectory(id) {
  const terminal = terminals.get(id);
  if (!terminal) return os.homedir();
  if (process.platform === 'linux') {
    try { terminal.cwd = fs.readlinkSync(`/proc/${terminal.proc.pid}/cwd`); } catch { /* exited */ }
  } else if (isMac) {
    const out = await new Promise((resolve) => {
      execFile('/usr/sbin/lsof', ['-a', '-p', String(terminal.proc.pid), '-d', 'cwd', '-Fn'], (_e, stdout) => resolve(stdout || ''));
    });
    const match = out.match(/^n(.+)$/m);
    if (match) terminal.cwd = match[1];
  }
  return terminal.cwd;
}
ipcMain.handle('term:cwd', async (_event, id) => {
  const cwd = await currentDirectory(id);
  addRecent(cwd);
  return cwd;
});

// ---------- agents ----------
// What each Claude Code chat is doing, from the files it keeps in ~/.claude,
// as the Mac app reads them. A chat belongs to the terminal whose shell
// started it.

const claudeDir = () => process.env.ATC_CLAUDE_DIR || path.join(os.homedir(), '.claude');
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const isAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};
// A subagent that stopped writing this long ago, unfinished, has died with its chat.
const STALE_MS = 15 * 60 * 1000;
// A finished subagent is listed this long.
const FINISHED_MS = 60 * 1000;

let processTable = new Map(); // pid -> parent pid
let tableAt = 0;
let tableReading = null;
function readProcessTable() {
  tableReading ??= new Promise((resolve) => {
    const done = (stdout) => {
      const table = new Map();
      for (const line of String(stdout || '').split(/\r?\n/)) {
        const [pid, parent] = line.trim().split(/\s+/).map(Number);
        if (pid) table.set(pid, parent);
      }
      processTable = table;
      tableAt = Date.now();
      tableReading = null;
      resolve();
    };
    if (isWin) {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'],
      { windowsHide: true, timeout: 15000 }, (_error, stdout) => done(stdout));
    } else {
      execFile('ps', ['-A', '-o', 'pid=,ppid='], { timeout: 5000 }, (_error, stdout) => done(stdout));
    }
  });
  return tableReading;
}
const chatTerminal = new Map(); // chat pid -> terminal id, or null when it is in none of ours
function terminalOfPid(pid) {
  const shells = new Map([...terminals].map(([id, t]) => [t.proc.pid, id]));
  for (let at = pid, hops = 0; at && hops < 64; at = processTable.get(at), hops++) {
    if (shells.has(at)) return shells.get(at);
  }
  return null;
}

// Where a chat's transcript folder is, found once.
const sessionFolders = new Map();
function sessionFolder(sessionId) {
  if (sessionFolders.has(sessionId)) return sessionFolders.get(sessionId);
  const projects = path.join(claudeDir(), 'projects');
  let found = null;
  try {
    for (const project of fs.readdirSync(projects)) {
      const folder = path.join(projects, project, sessionId);
      if (isDirectory(folder)) { found = folder; break; }
    }
  } catch { /* no projects yet */ }
  if (found) sessionFolders.set(sessionId, found);
  return found;
}

const startedAt = new Map(); // subagent record -> when its first line was written
function firstStamp(file, fallback) {
  if (startedAt.has(file)) return startedAt.get(file);
  let stamp = fallback;
  try {
    const head = Buffer.alloc(4096);
    const fd = fs.openSync(file, 'r');
    const read = fs.readSync(fd, head, 0, head.length, 0);
    fs.closeSync(fd);
    const time = Date.parse(JSON.parse(head.subarray(0, read).toString().split('\n')[0]).timestamp);
    if (time) stamp = time;
  } catch { /* use the fallback */ }
  startedAt.set(file, stamp);
  return stamp;
}

/** The subagents a chat started, from the records Claude keeps beside its transcript. */
function subagentsOf(sessionId, alive) {
  const folder = sessionFolder(sessionId);
  if (!folder) return [];
  const dir = path.join(folder, 'subagents');
  let names = [];
  try { names = fs.readdirSync(dir).filter((name) => name.endsWith('.meta.json')); } catch { return []; }
  const now = Date.now();
  const list = [];
  for (const name of names) {
    const file = path.join(dir, name.slice(0, -'.meta.json'.length) + '.jsonl');
    let changed;
    try { changed = fs.statSync(file).mtimeMs; } catch { continue; }
    if (now - changed > STALE_MS) continue;
    const meta = readJson(path.join(dir, name)) || {};
    const finished = Boolean(meta.finished);
    if (!finished && !alive) continue;
    if (finished && now - changed > FINISHED_MS) continue;
    list.push({ id: name, label: meta.description || meta.name || 'Subagent', file, running: !finished,
      started: firstStamp(file, changed), ended: finished ? changed : null });
  }
  return list;
}

const SIDEBAR_STATUS = { busy: 'working', shell: 'working', idle: 'idle', waiting: 'needs_input' };
async function agents() {
  const dir = path.join(claudeDir(), 'sessions');
  let files = [];
  try { files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')); } catch { return {}; }
  const chats = [];
  for (const name of files) {
    const entry = readJson(path.join(dir, name));
    if (!entry || !Number.isInteger(entry.pid) || typeof entry.sessionId !== 'string' || !isAlive(entry.pid)) continue;
    chats.push(entry);
  }
  // Ask the system for its processes only when a chat is new to us.
  if (chats.some((c) => !chatTerminal.has(c.pid) || chatTerminal.get(c.pid) === null) && Date.now() - tableAt > 3000) {
    await readProcessTable();
    for (const c of chats) chatTerminal.set(c.pid, terminalOfPid(c.pid));
  }
  for (const pid of chatTerminal.keys()) if (!chats.some((c) => c.pid === pid)) chatTerminal.delete(pid);

  const result = {};
  for (const own of chats) {
    const terminal = chatTerminal.get(own.pid);
    if (!terminal) continue;
    // A terminal showing a background chat reports for that chat.
    const chat = (own.parkedJobId && chats.find((c) => c.jobId === own.parkedJobId)) || own;
    let blocked = false;
    let children = null;
    if (/^[\w-]+$/.test(chat.jobId || '')) {
      const state = readJson(path.join(claudeDir(), 'jobs', chat.jobId, 'state.json'));
      blocked = state?.state === 'blocked';
    }
    children ??= subagentsOf(chat.sessionId, true);
    const status = blocked ? 'needs_input' : SIDEBAR_STATUS[chat.status];
    if (!status) continue;
    const since = Number(chat.statusUpdatedAt) || null;
    const other = result[terminal];
    if (other && (other.since || 0) > (since || 0)) continue;
    result[terminal] = { status, since: status === 'idle' ? null : since, name: chat.name || '', sessionId: chat.sessionId, children };
  }
  return result;
}
ipcMain.handle('agents:list', () => agents());

// A subagent's record as readable lines. Only records under ~/.claude/projects are read.
ipcMain.handle('agents:read', (_event, file) => {
  const projects = path.join(claudeDir(), 'projects') + path.sep;
  const resolved = path.resolve(String(file));
  if (!resolved.startsWith(projects) || !resolved.endsWith('.jsonl')) return null;
  let text;
  try { text = fs.readFileSync(resolved, 'utf8'); } catch { return null; }
  const meta = readJson(resolved.replace(/\.jsonl$/, '.meta.json')) || {};
  const lines = [];
  const KEYS = ['description', 'command', 'file_path', 'pattern', 'url', 'query', 'prompt', 'skill'];
  for (const raw of text.split('\n')) {
    let row;
    try { row = JSON.parse(raw); } catch { continue; }
    const content = row.message?.content;
    const items = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    for (const item of items) {
      if (item.type === 'text' && item.text?.trim()) lines.push({ kind: row.type === 'user' ? 'user' : 'text', text: item.text });
      else if (item.type === 'tool_use') {
        const input = item.input || {};
        const key = KEYS.find((k) => typeof input[k] === 'string');
        lines.push({ kind: 'tool', text: `${item.name}${key ? ` ${input[key]}` : ''}` });
      } else if (item.type === 'tool_result') {
        const body = typeof item.content === 'string' ? item.content
          : Array.isArray(item.content) ? item.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n') : '';
        lines.push({ kind: item.is_error ? 'error' : 'result', text: body });
      }
    }
  }
  return { label: meta.description || meta.name || 'Subagent', finished: Boolean(meta.finished), lines };
});

// ---------- files and links ----------

function resolveMarkdown(text, base) {
  let file = text;
  if (/^file:/i.test(file)) {
    try { file = require('node:url').fileURLToPath(file); } catch { return null; }
  }
  if (file.startsWith('~')) file = path.join(os.homedir(), file.slice(1));
  file = path.resolve(base, file);
  // UNC paths would make Windows contact another machine.
  if (isWin && file.startsWith('\\\\')) return null;
  if (!MARKDOWN.test(file)) return null;
  try { return fs.statSync(file).isFile() ? file : null; } catch { return null; }
}
ipcMain.handle('md:resolve', async (_event, text, from) => {
  const base = from.terminal ? await currentDirectory(from.terminal) : path.dirname(from.file);
  return resolveMarkdown(text, base);
});
ipcMain.handle('md:read', (_event, file) => {
  if (!MARKDOWN.test(file)) throw new Error('Not a Markdown file');
  return fs.promises.readFile(file, 'utf8');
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
  if (process.env.ATC_TEST) return true;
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
  win.on('close', () => { state.bounds = win.getNormalBounds(); writeState(); });
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), process.env.ATC_TEST ? { query: { test: '1' } } : {});
}

// Every shortcut belongs to the renderer; macOS still needs an Edit menu.
Menu.setApplicationMenu(isMac
  ? Menu.buildFromTemplate([
    { label: 'ATC', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
  ])
  : null);

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});
app.whenReady().then(() => { loadState(); createWindow(); });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  for (const { proc } of terminals.values()) {
    try { proc.kill(); } catch { /* already gone */ }
  }
  terminals.clear();
});
