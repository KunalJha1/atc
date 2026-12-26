// A web page in a tab. The page is drawn in a layer above the panes, over the
// space its tab leaves for it: moving a <webview> in the document reloads it.
import { askText } from './ask-text.js';
import { createDesignBar } from './design-bar.js';
import { el, tool } from './dom.js';
import { DEFAULT, known, profileName, remember, visited, watchProfiles } from './profiles.js';

const { host } = window;
const BLANK = 'about:blank';
const layer = document.getElementById('webs');
const pages = new Map(); // web contents id -> the view that shows it

/** What was typed in the address bar as an address, or as a search. */
export function addressOf(text) {
  const typed = text.trim();
  if (!typed) return BLANK;
  if (/^(https?:\/\/|about:blank$)/i.test(typed)) return typed;
  const isHost = /^(localhost|\[[\da-f:]+\]|[\w-]+(\.[\w-]+)+)(:\d+)?([/?#]|$)/i.test(typed) || /^[\w-]+:\d+([/?#]|$)/.test(typed);
  if (!isHost) return `https://www.google.com/search?q=${encodeURIComponent(typed)}`;
  const here = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|[\w-]+:\d)/i.test(typed);
  return `${here ? 'http' : 'https'}://${typed}`;
}

/** `rect` without what `covers` take, as separate rectangles. */
function uncovered(rect, covers) {
  let parts = [rect];
  for (const c of covers) {
    parts = parts.flatMap((p) => {
      const [left, top, right, bottom] = [Math.max(p.left, c.left), Math.max(p.top, c.top), Math.min(p.right, c.right), Math.min(p.bottom, c.bottom)];
      if (left >= right || top >= bottom) return [p];
      return [
        { left: p.left, top: p.top, right: p.right, bottom: top }, { left: p.left, top: bottom, right: p.right, bottom: p.bottom },
        { left: p.left, top, right: left, bottom }, { left: right, top, right: p.right, bottom },
      ].filter((q) => q.right - q.left > 0.5 && q.bottom - q.top > 0.5);
    });
  }
  return parts;
}

/** Puts every page on screen over its place, cut to what of it can be seen. */
export function placePages() {
  for (const view of pages.values()) view.place();
}
const watcher = new ResizeObserver(placePages);
watcher.observe(document.getElementById('stage'));
window.addEventListener('resize', placePages);
// While the mouse is held in the app, a page must not take the drag over.
window.addEventListener('pointerdown', () => document.body.classList.add('pressing'), true);
for (const end of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(end, () => document.body.classList.remove('pressing'), true);

/**
 * `changed` is called when the page's title or address does, `entered` when it
 * is clicked, and `opened` with an address it opens in a new tab.
 */
export function createWebView(tab, { changed, entered, opened, commandKeys, pickProfile, grabbed }) {
  const page = document.createElement('webview');
  const profile = known(tab.web.profile);
  if (profile === DEFAULT) delete tab.web.profile;
  page.setAttribute('partition', tab.web.partition || (profile === DEFAULT ? 'persist:browser' : `persist:browser-${profile}`));
  page.setAttribute('allowpopups', '');
  const slot = el('div', { className: 'web-slot', tabIndex: -1 });
  const note = el('p', { className: 'web-note', hidden: true });
  slot.append(note);
  let ready = false;
  let shown = false;
  let uncovering = false;
  let before = null; // what has your keyboard while an agent clicks in the page
  let driven = null; // the size an agent's session gives the page while it is out of sight
  let count = null;
  let finding = '';

  const back = tool('back', 'Back', () => page.goBack(), 'Mod+[');
  const forward = tool('forward', 'Forward', () => page.goForward(), 'Mod+]');
  const reload = tool('reload', 'Reload', () => (page.isLoading() ? page.stop() : page.reload()), 'Mod+R');
  const address = el('input', { type: 'text', className: 'address', value: tab.web.url === BLANK ? '' : tab.web.url, placeholder: 'Search or enter an address', spellcheck: false, ariaLabel: 'Address' });
  const choices = el('datalist', { id: `visited-${tab.id}` });
  address.setAttribute('list', choices.id);
  const person = tool('person', 'Browser profile', pickProfile);
  const drawProfile = () => {
    person.title = `Browser Profile: ${profileName(profile)}`;
    person.querySelector('span')?.remove();
    if (profile !== DEFAULT) person.append(el('span', { textContent: profileName(profile) }));
  };
  drawProfile();
  const unwatch = watchProfiles(drawProfile);
  /** Has the page do something for design mode ('design'), React Grab ('grab') or focus mode ('focus'). */
  const act = async (kind, what, value) => {
    const result = await host.pageAct(await view.pageId(), kind, what, value);
    if (result.error && what !== 'copy') host.notice(result.error);
    return result;
  };
  const designButton = tool('design', 'Design mode', () => act('design', 'toggle'), 'Mod+Alt+M');
  const designBar = createDesignBar((what, value) => act('design', what, value), () => focusPage());
  const focusNote = el('button', { className: 'web-focus', textContent: 'Focus mode', title: 'The page gets every key. Press Escape twice to leave.', hidden: true, onclick: () => act('focus') });
  const bar = el('div', { className: 'viewer-bar web-bar' }, back, forward, reload, address, choices, focusNote, person, designButton,
    tool('outside', 'Open in the default browser', () => host.openUrl(page.getURL())),
    tool('code', 'Developer tools', () => tools(), 'Mod+Alt+I'));
  const element = el('div', { className: 'viewer' }, bar, slot);

  const go = (url) => {
    tab.web.url = url;
    note.hidden = true;
    if (ready) page.loadURL(url).catch(() => { /* did-fail-load says why */ }); else page.src = url;
  };
  const update = () => {
    if (!ready) return;
    back.disabled = !page.canGoBack();
    forward.disabled = !page.canGoForward();
  };
  const moved = ({ url, isMainFrame = true }) => {
    if (!isMainFrame) return;
    tab.web.url = url;
    if (document.activeElement !== address) address.value = url === BLANK ? '' : url;
    update();
    changed();
  };
  const tools = () => { if (ready) { if (page.isDevToolsOpened()) page.closeDevTools(); else page.openDevTools(); } };
  const setZoom = (level) => zoomTo(level === null ? 0 : (tab.web.zoom || 0) + level);
  const zoomTo = (level) => {
    tab.web.zoom = Math.max(-7, Math.min(7, level)) || undefined;
    if (ready) page.setZoomLevel(tab.web.zoom || 0);
    changed();
  };

  page.addEventListener('dom-ready', () => {
    const id = page.getWebContentsId();
    pages.set(id, view);
    ready = true;
    page.setZoomLevel(tab.web.zoom || 0);
    update();
    view.place();
    if (document.activeElement === slot) focusPage();
  });
  page.addEventListener('did-start-loading', () => element.classList.add('loading'));
  page.addEventListener('did-stop-loading', () => { element.classList.remove('loading'); update(); });
  page.addEventListener('did-navigate', moved);
  page.addEventListener('did-navigate-in-page', moved);
  page.addEventListener('page-title-updated', ({ title }) => { tab.title = title; const url = page.getURL(); if (/^https?:/.test(url)) remember(profile, [{ url, title, at: Date.now() }]); changed(); });
  page.addEventListener('did-fail-load', ({ errorCode, errorDescription, validatedURL, isMainFrame }) => {
    if (!isMainFrame || errorCode === -3) return; // stopped, or became a download
    note.textContent = `Could not open ${validatedURL} (${errorDescription}).`;
    note.hidden = false;
    view.place();
    address.value = validatedURL;
  });
  page.addEventListener('did-start-navigation', ({ isMainFrame }) => { if (isMainFrame && !note.hidden) { note.hidden = true; view.place(); } });
  page.addEventListener('render-process-gone', () => { note.textContent = 'This page crashed. Reload it to go on.'; note.hidden = false; view.place(); });
  page.addEventListener('focus', () => { if (before) before.focus(); else entered(); });
  page.addEventListener('found-in-page', ({ result }) => count?.(result.activeMatchOrdinal, result.matches));

  address.addEventListener('focus', () => {
    choices.replaceChildren(...visited(profile).map(({ url, title }) => el('option', { value: url, textContent: title || '' })));
    setTimeout(() => address.select());
  });
  address.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); go(addressOf(address.value)); focusPage(); }
    if (event.key === 'Escape') { address.value = tab.web.url === BLANK ? '' : tab.web.url; focusPage(); }
  });

  // A page takes the keyboard once it is there; until then its place holds it.
  const focusPage = () => (ready && note.hidden ? page : slot).focus();
  const focusAddress = () => { address.focus(); address.select(); };
  const view = {
    element, page, go,
    opened,
    place() {
      const visible = shown && element.isConnected && note.hidden;
      const drawn = visible || uncovering || Boolean(driven);
      page.style.visibility = drawn ? 'visible' : 'hidden';
      Object.assign(page.style, drawn && !visible ? { opacity: '0', pointerEvents: 'none' } : { opacity: '', pointerEvents: '' });
      if (driven && !visible) Object.assign(page.style, { width: `${driven.width}px`, height: `${driven.height}px`, transform: '', clipPath: '' });
      if (!visible) return;
      const box = slot.getBoundingClientRect();
      const scale = slot.offsetWidth ? box.width / slot.offsetWidth : 1;
      Object.assign(page.style, { width: `${slot.offsetWidth}px`, height: `${slot.offsetHeight}px`, transform: `translate(${box.left}px, ${box.top}px) scale(${scale})` });
      const frame = slot.closest('.canvas');
      if (!frame) { page.style.clipPath = ''; return; }
      // On a canvas, what lies outside it or under another pane is cut away.
      const edge = frame.getBoundingClientRect();
      const mine = slot.closest('.canvas-pane');
      const above = [...frame.querySelectorAll('.canvas-pane')].filter((other) => other !== mine && Number(other.style.zIndex) > Number(mine.style.zIndex)).map((other) => other.getBoundingClientRect());
      const map = frame.querySelector('.minimap:not(.faded)');
      if (map) above.push(map.getBoundingClientRect());
      const inside = { left: Math.max(box.left, edge.left), top: Math.max(box.top, edge.top), right: Math.min(box.right, edge.right), bottom: Math.min(box.bottom, edge.bottom) };
      const parts = inside.left < inside.right && inside.top < inside.bottom ? uncovered(inside, above) : [];
      const at = (x, y) => `${(x - box.left) / scale} ${(y - box.top) / scale}`;
      page.style.clipPath = `path("${parts.map((p) => `M${at(p.left, p.top)}L${at(p.right, p.top)}L${at(p.right, p.bottom)}L${at(p.left, p.bottom)}Z`).join('') || 'M0 0Z'}")`;
    },
    /** Opens the page, on screen or not. */
    start() {
      if (page.isConnected) return;
      page.src = tab.web.url;
      Object.assign(page.style, { width: '1024px', height: '768px', visibility: 'hidden' });
      layer.append(page);
      watcher.observe(slot);
    },
    /** Has the page drawn while it is out of sight, to take its picture. */
    uncover(on) { uncovering = on; view.place(); },
    /** Keeps your keyboard where it is while an agent clicks in the page. Gives whether there was anything to keep. */
    async keepFocus(on) {
      if (on) { before = document.activeElement === page ? null : document.activeElement; return Boolean(before); }
      if (!before) return false;
      // News of the click's focus may still be on its way.
      await new Promise((done) => { setTimeout(done, 30); });
      if (document.activeElement === page) before.focus();
      before = null;
      return true;
    },
    /** An agent's session uses the page, on screen or not, until `on` is false. */
    drive({ on, size }) { driven = on ? size || { width: 1280, height: 800 } : null; view.place(); },
    /** What the page is known by outside this window, once it is there. */
    async pageId() {
      view.start();
      if (!ready) await new Promise((done, failed) => { page.addEventListener('dom-ready', done, { once: true }); setTimeout(() => failed(new Error('The page did not open.')), 15000); });
      return page.getWebContentsId();
    },
    show() {
      shown = true;
      view.start();
      view.place();
    },
    hide() { shown = false; view.place(); },
    fit() { view.place(); },
    zoom() {},
    focus() { if (tab.web.url === BLANK) focusAddress(); else focusPage(); },
    focusAddress,
    /** News from the page: of design mode, React Grab or focus mode. */
    heard({ design, grab, focusMode }) {
      if (design) {
        designButton.classList.toggle('on', design.on);
        if (design.on) { designBar.draw(design); if (!designBar.element.isConnected) slot.before(designBar.element); } else designBar.element.remove();
        view.place();
      }
      if (grab?.returnTo) grabbed(grab.returnTo, grab.content);
      if (focusMode !== undefined) focusNote.hidden = !focusMode;
    },
    designMode: () => act('design', 'toggle'),
    reactGrab: (returnTo) => act('grab', '', returnTo),
    focusMode: () => { focusPage(); act('focus'); },
    /** Zooms by steps, back to 0, or to a factor. Gives the factor it has then. */
    zoomPage({ step, factor }) { if (factor) zoomTo(Math.log(factor) / Math.log(1.2)); else setZoom(step || null); return 1.2 ** (tab.web.zoom || 0); },
    web: {
      find(query, forward) { if (!ready) return; page.findInPage(query, { forward, findNext: query !== finding }); finding = query; },
      clear() { finding = ''; if (ready) page.stopFindInPage('keepSelection'); },
      onCount: (callback) => { count = callback; },
    },
    /** What the browser's own keys do here. */
    command: (keys) => ({
      'Mod+L': focusAddress,
      'Mod+R': () => page.reload(), F5: () => page.reload(),
      'Mod+Shift+R': () => page.reloadIgnoringCache(), 'Mod+F5': () => page.reloadIgnoringCache(),
      'Mod+[': () => page.goBack(), 'Alt+Left': () => page.goBack(),
      'Mod+]': () => page.goForward(), 'Alt+Right': () => page.goForward(),
      'Mod+F': commandKeys.find,
      'Mod+Alt+I': tools, F12: tools,
      'Mod+=': () => setZoom(1), 'Mod+Shift+=': () => setZoom(1), 'Mod+-': () => setZoom(-1), 'Mod+0': () => setZoom(null),
    })[keys],
    dispose() {
      unwatch();
      watcher.unobserve(slot);
      for (const [id, other] of pages) if (other === view) pages.delete(id);
      page.remove();
    },
  };
  return view;
}
/** Keys the app keeps while a page has the keyboard, on top of its commands'. */
export const PAGE_KEYS = ['Mod+L', 'Mod+R', 'F5', 'Mod+Shift+R', 'Mod+F5', 'Mod+[', 'Alt+Left', 'Mod+]', 'Alt+Right', 'Mod+F', 'Mod+Alt+I', 'F12', 'Mod+=', 'Mod+Shift+=', 'Mod+-', 'Mod+0'];

host.onWebPrompt(async (number, question) => host.answerPrompt(number, await askText(question)));
host.onWebState((id, state) => pages.get(id)?.heard(state));
host.onWebOpen((id, url, behind) => pages.get(id)?.opened(url, behind));
