// Web pages in panes. A page runs in its own sandboxed process, keeps its
// sign-ins apart from the app, and can reach nothing of it.
const { Menu, app, clipboard, session } = require('electron');
const { follow } = require('./browser');
const { followDownloads, isLocated } = require('./browser-page');
const { keysHeld } = require('./keys');

const isMac = process.platform === 'darwin';
const PARTITION = 'persist:browser';
// What a page may do without asking. The rest, such as the camera, is refused.
const ALLOWED = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
const PAGE = { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true };

const isPage = (url) => {
  try { return ['http:', 'https:'].includes(new URL(url).protocol) || url === 'about:blank'; } catch { return false; }
};

let ready = false;
function prepareSession() {
  if (ready) return;
  ready = true;
  const pages = session.fromPartition(PARTITION);
  pages.setPermissionRequestHandler((page, permission, answer) => answer(ALLOWED.has(permission) || (permission === 'geolocation' && isLocated(page))));
  pages.setPermissionCheckHandler((page, permission) => ALLOWED.has(permission) || (permission === 'geolocation' && isLocated(page)));
  followDownloads(pages);
  // Some sites turn away anything that doesn't name itself a plain Chrome.
  pages.setUserAgent(pages.getUserAgent().replace(new RegExp(` (${app.getName()}|atc|Electron)/\\S+`, 'gi'), ''));
}

/** Sets the rules for the web pages `win` shows. `openExternal` opens an address in the default browser. */
function hostPages(win, { openExternal, keys }) {
  prepareSession();
  const tell = (channel, ...args) => { if (!win.isDestroyed()) win.webContents.send(channel, ...args); };
  win.webContents.on('will-attach-webview', (event, preferences, { partition, src }) => {
    delete preferences.preload;
    Object.assign(preferences, PAGE);
    if (partition !== PARTITION || !isPage(src)) event.preventDefault();
  });
  win.webContents.on('did-attach-webview', (_event, page) => {
    const { id } = page;
    follow(page);
    guard(page, openExternal);
    page.setWindowOpenHandler(({ url, disposition }) => {
      if (!isPage(url)) { openExternal(url); return { action: 'deny' }; }
      // A sign-in window talks to the page that opened it, so it has to be a window.
      if (disposition === 'new-window') {
        return { action: 'allow', overrideBrowserWindowOptions: { parent: win, autoHideMenuBar: true, webPreferences: { ...PAGE, partition: PARTITION } } };
      }
      tell('web:open', id, url, disposition === 'background-tab');
      return { action: 'deny' };
    });
    page.on('did-create-window', (child) => {
      guard(child.webContents, openExternal);
      child.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
    });
    // The app's own shortcuts work while the page has the keyboard.
    page.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const held = keysHeld({ code: input.code, ctrl: input.control, alt: input.alt, shift: input.shift, meta: input.meta }, isMac);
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

module.exports = { PARTITION, hostPages };
