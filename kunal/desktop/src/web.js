// Web pages in panes. A page runs in its own sandboxed process, keeps its
// sign-ins apart from the app, and can reach nothing of it.
const { Menu, app, clipboard, ipcMain, session } = require('electron');
const path = require('node:path');
const { follow } = require('./browser');
const { followDownloads, hold, isLocated, stateOf } = require('./browser-page');
const design = require('./design');
const { keysHeld } = require('./keys');
const { isKnown } = require('./profiles');
const reactGrab = require('./react-grab');

const isMac = process.platform === 'darwin';
// What a page may do without asking. The rest, such as the camera, is refused.
const ALLOWED = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
const PAGE = { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true };

const isPage = (url) => {
  try { return ['http:', 'https:'].includes(new URL(url).protocol) || url === 'about:blank'; } catch { return false; }
};

const ready = new Set();
function prepareSession(partition) {
  if (ready.has(partition)) return;
  ready.add(partition);
  const pages = session.fromPartition(partition);
  pages.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'page-preload.js') });
  const may = (page, permission) => ALLOWED.has(permission) || (permission === 'geolocation' && isLocated(page)) || Boolean(page && stateOf(page).repl?.permits(permission));
  pages.setPermissionRequestHandler((page, permission, answer) => answer(may(page, permission)));
  pages.setPermissionCheckHandler(may);
  followDownloads(pages);
  // Some sites turn away anything that doesn't name itself a plain Chrome.
  pages.setUserAgent(pages.getUserAgent().replace(new RegExp(` (${app.getName()}|atc|Electron)/\\S+`, 'gi'), ''));
}

// ---------- prompt() ----------

const askers = new WeakMap(); // web page -> how its window is told something
const prompts = new Map(); // number -> what is done with your answer
let last = 0;
ipcMain.on('page:prompt', (event, message, value) => {
  const page = event.sender;
  const tell = askers.get(page);
  if (!tell) { event.returnValue = null; return; }
  const answer = (text) => { if (!page.isDestroyed()) event.returnValue = text; };
  hold(page, { type: 'prompt', message, defaultValue: value }, (yes, text) => answer(yes ? text ?? value : null), () => {
    const number = ++last;
    prompts.set(number, { page, answer });
    let site = 'This page';
    try { site = new URL(page.getURL()).host || site; } catch { /* no address yet */ }
    tell('web:prompt', number, { title: `${site} asks`, message: message.slice(0, 2000), value });
  });
});
ipcMain.on('web:prompted', (_event, number, text) => { prompts.get(number)?.answer(text); prompts.delete(number); });

ipcMain.on('page:design', (event, message) => design.heard(event.sender, message));
ipcMain.on('page:grab', (event, message) => reactGrab.heard(event.sender, message));

// ---------- focus mode: the page gets every key ----------

const TWICE_MS = 1600;
const FOCUS_KEYS = 'Mod+Alt+Enter';
/** Turns focus mode of a page on or off; without `on`, the other of the two. Gives whether it is on. */
function setFocusMode(page, on) {
  const state = stateOf(page);
  Object.assign(state, { focusMode: on ?? !state.focusMode, escapedAt: 0 });
  askers.get(page)?.('web:state', page.id, { focusMode: state.focusMode });
  return state.focusMode;
}
/** Escape pressed twice ends it. True when the page must not get the key. */
function leaves(page, input) {
  const state = stateOf(page);
  if (input.key !== 'Escape' || input.control || input.alt || input.shift || input.meta || input.isAutoRepeat) { state.escapedAt = 0; return false; }
  if (Date.now() - state.escapedAt > TWICE_MS) { state.escapedAt = Date.now(); return false; }
  setFocusMode(page, false);
  return true;
}

/** Sets the rules for the web pages `win` shows. `openExternal` opens an address in the default browser. */
function hostPages(win, { openExternal, keys }) {
  const tell = (channel, ...args) => { if (!win.isDestroyed()) win.webContents.send(channel, ...args); };
  win.webContents.on('will-attach-webview', (event, preferences, { partition, src }) => {
    delete preferences.preload;
    Object.assign(preferences, PAGE);
    if (!isKnown(partition) || !isPage(src)) return event.preventDefault();
    prepareSession(partition);
  });
  win.webContents.on('did-attach-webview', (_event, page) => {
    const { id } = page;
    follow(page);
    askers.set(page, tell);
    design.follow(page, (state) => tell('web:state', id, { design: state }));
    reactGrab.follow(page, (state) => tell('web:state', id, { grab: state }));
    page.on('blur', () => { if (stateOf(page).focusMode) setFocusMode(page, false); });
    guard(page, openExternal);
    page.setWindowOpenHandler(({ url, disposition }) => {
      if (stateOf(page).repl?.opens(isPage(url) ? url : '')) return { action: 'deny' };
      if (!isPage(url)) { openExternal(url); return { action: 'deny' }; }
      // A sign-in window talks to the page that opened it, so it has to be a window.
      if (disposition === 'new-window') {
        return { action: 'allow', overrideBrowserWindowOptions: { parent: win, autoHideMenuBar: true, webPreferences: { ...PAGE, session: page.session } } };
      }
      tell('web:open', id, url, disposition === 'background-tab');
      return { action: 'deny' };
    });
    page.on('did-create-window', (child) => {
      guard(child.webContents, openExternal);
      askers.set(child.webContents, tell);
      child.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
    });
    // The app's own shortcuts work while the page has the keyboard.
    page.on('before-input-event', (event, input) => {
      const { typing, kept } = stateOf(page);
      if (typing) return;
      // An agent's click has the keyboard for a moment: what you type then is still yours.
      if (kept) {
        event.preventDefault();
        const modifiers = [input.shift && 'shift', input.control && 'control', input.alt && 'alt', input.meta && 'meta', input.isAutoRepeat && 'isAutoRepeat'].filter(Boolean);
        const keyCode = input.code.replace(/^(Key|Digit|Arrow)/, '').replace(/^Enter$/, 'Return');
        page.hostWebContents?.sendInputEvent({ type: input.type === 'keyUp' ? 'keyUp' : 'rawKeyDown', keyCode: input.key.length === 1 ? input.key : keyCode, modifiers });
        if (input.type === 'keyDown' && [...input.key].length === 1 && !input.control && !input.meta) page.hostWebContents?.sendInputEvent({ type: 'char', keyCode: input.key, modifiers });
        return;
      }
      if (input.type !== 'keyDown') return;
      const held = keysHeld({ code: input.code, ctrl: input.control, alt: input.alt, shift: input.shift, meta: input.meta }, isMac);
      if (stateOf(page).focusMode && held !== FOCUS_KEYS) { if (leaves(page, input)) event.preventDefault(); return; }
      if (!held || !keys().has(held)) return;
      event.preventDefault();
      tell('web:key', { code: input.code, key: input.key, ctrlKey: input.control, altKey: input.alt, shiftKey: input.shift, metaKey: input.meta, repeat: input.isAutoRepeat });
    });
    page.on('context-menu', (_event, at) => {
      const item = (label, click, enabled = true) => ({ label, click, enabled });
      const line = { type: 'separator' };
      const link = isPage(at.linkURL) ? [
        item('Open Link in New Tab', () => tell('web:open', id, at.linkURL, false)),
        item('Open Link in Default Browser', () => openExternal(at.linkURL)),
        item('Copy Link', () => clipboard.writeText(at.linkURL)), line] : [];
      const text = at.isEditable
        ? [item('Cut', () => page.cut(), at.editFlags.canCut), item('Copy', () => page.copy(), at.editFlags.canCopy), item('Paste', () => page.paste(), at.editFlags.canPaste), line]
        : at.selectionText ? [item('Copy', () => page.copy()), line] : [];
      const { navigationHistory: past } = page;
      Menu.buildFromTemplate([...link, ...text,
        item('Back', () => past.goBack(), past.canGoBack()), item('Forward', () => past.goForward(), past.canGoForward()), item('Reload', () => page.reload()), line,
        item('Open Page in Default Browser', () => openExternal(page.getURL())), item('Inspect', () => page.inspectElement(at.x, at.y))]).popup({ window: win });
    });
  });
}
/** Keeps a page on the web: no files, and no other programs but the mail one. */
function guard(page, openExternal) {
  page.on('will-navigate', (event) => {
    if (isPage(event.url)) return;
    event.preventDefault();
    if (/^mailto:/i.test(event.url)) openExternal(event.url);
  });
}

module.exports = { hostPages, setFocusMode };
