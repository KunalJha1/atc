// The tabs that `cmux browser repl` sessions drive: which session a tab belongs
// to, and which of them hears what happens in it. A tab a session opened is that
// session's alone while it runs. In your own tabs a session hears only what it
// asked for, and you keep answering the rest.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { app, session: sessionsOf, webContents } = require('electron');
const { stateOf } = require('../browser-page');
const profiles = require('../profiles');
const { Page, trouble } = require('./page');
const { createInput } = require('./input');

const CREDENTIAL = new Set(['cookie', 'set-cookie', 'set-cookie2', 'authorization', 'proxy-authorization', 'x-api-key', 'x-auth-token', 'x-csrf-token', 'x-xsrf-token']);
const PRIVATE = /token|secret|passw|pwd|api[-_]?key|^key$|auth|credential|session|^sid$|signature|^sig$|^code$|otp|jwt|^state$/i;
const newId = () => crypto.randomUUID();

/** An address as one who did not open its page gets it: without what could sign them in. */
function plainUrl(text) {
  if (/^(data|blob|javascript):/i.test(text)) return `${text.slice(0, text.indexOf(':'))}:…`;
  let url;
  try { url = new URL(text); } catch { return text; }
  const before = url.href;
  if (url.username || url.password) { url.username = 'redacted'; url.password = ''; }
  for (const name of new Set(url.searchParams.keys())) if (PRIVATE.test(name)) url.searchParams.set(name, 'redacted');
  if (/=/.test(url.hash)) { const parts = new URLSearchParams(url.hash.slice(1)); for (const name of new Set(parts.keys())) if (PRIVATE.test(name)) parts.set(name, 'redacted'); url.hash = parts; }
  return url.href === before ? text : url.href;
}
const plainText = (text) => String(text).replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`]+/gi, plainUrl);

function createHub({ ask, agentSource, clipboardSource }) {
  const tabs = new Map(); // surface id -> tab
  const byContents = new Map(); // web contents id -> tab
  const drivers = new Set();
  const watched = new WeakSet(); // Electron sessions whose requests go through the rules for sites

  const emit = (driver, event, payload) => { for (const handler of driver.listeners.get(event) || []) handler(payload); };
  /** Tells every session that is on the tab, each as much as it may know. */
  function tell(tab, event, payload, to = drivers) {
    for (const driver of to) {
      if (driver !== tab.creator && !tab.users.has(driver) && !event.startsWith('tab.c')) continue;
      const own = tab.creator === driver;
      const more = own ? payload : Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, key === 'url' ? plainUrl(value) : ['text', 'message', 'stack'].includes(key) && typeof value === 'string' ? plainText(value) : value]));
      emit(driver, event, { targetId: tab.id, ...more });
    }
  }
  /** The one session that answers `event` in a tab, or null when it is yours. */
  function routeOf(tab, event) {
    const wants = (driver) => drivers.has(driver) && tab.handled.get(driver)?.has(event);
    if (wants(tab.creator)) return tab.creator;
    const handler = [...tab.handled.keys()].find(wants);
    if (handler) return handler;
    if (drivers.has(tab.creator)) return tab.creator;
    return event === 'download' ? null : tab.acting.findLast((driver) => drivers.has(driver)) || null;
  }

  // ---------- what a page asks ----------

  function dialog(tab, question, answer) {
    const driver = routeOf(tab, 'dialog');
    if (!driver) return false;
    const refused = driver.blockReason?.(tab.page.url());
    if (tab.clipboardCommand || refused) {
      answer(false);
      if (!refused) emit(driver, 'dialog.opened', { targetId: tab.id, dialogId: newId(), defaultValue: '', ...question, dismissedDuring: tab.clipboardCommand });
      return true;
    }
    const id = newId();
    tab.dialogs.set(id, { driver, answer });
    emit(driver, 'dialog.opened', { targetId: tab.id, dialogId: id, defaultValue: '', ...question });
    return true;
  }
  /** A download of a session goes to a folder of its own. False for one of yours. */
  function download(tab, item) {
    const driver = routeOf(tab, 'download');
    if (!driver) return false;
    const reason = [...item.getURLChain(), item.getURL()].filter((url) => !/^(data|blob):/i.test(url)).map((url) => driver.blockReason?.(url)).find(Boolean);
    if (reason) { item.cancel(); if (tab.creator === driver) tell(tab, 'navigation.blocked', { url: item.getURL(), reason }); return true; }
    const downloadId = newId();
    const folder = path.join(driver.folder(), downloadId);
    fs.mkdirSync(folder, { recursive: true });
    const name = path.basename(item.getFilename()) || 'download';
    item.setSavePath(path.join(folder, name));
    const entry = { item, path: null };
    entry.done = new Promise((settled) => { item.once('done', () => setImmediate(settled)); });
    driver.downloads.set(downloadId, entry);
    emit(driver, 'download.started', { targetId: tab.id, downloadId, url: tab.creator === driver ? item.getURL() : plainUrl(item.getURL()), suggestedFilename: name });
    item.once('done', (_event, how) => {
      const file = item.getSavePath();
      const done = how === 'completed' && drivers.has(driver);
      if (done) entry.path = file; else fs.rm(folder, { recursive: true, force: true }, () => {});
      emit(driver, 'download.finished', { targetId: tab.id, downloadId, ...(done ? { path: file } : { error: how === 'cancelled' ? 'canceled' : 'the download failed' }) });
    });
    return true;
  }
  const permits = (tab, permission) => {
    if (!drivers.has(tab.creator)) return undefined;
    const NAMES = { 'clipboard-read': 'clipboard-read', notifications: 'notifications', geolocation: 'geolocation', midi: 'midi', media: 'camera' };
    return tab.creator.config.permissions?.includes(NAMES[permission] || permission) || undefined;
  };

  // ---------- requests ----------

  /** Has every request of an Electron session's tabs pass the rules their agents set for sites. */
  function watchRequests(session) {
    if (watched.has(session)) return;
    watched.add(session);
    session.webRequest.onBeforeRequest((details, answer) => {
      const tab = byContents.get(details.webContentsId);
      const driver = tab && drivers.has(tab.creator) && tab.creator;
      const reason = driver && !/^(devtools|chrome-extension):/.test(details.url) && driver.blockReason?.(details.url);
      if (reason && details.resourceType === 'mainFrame') { tell(tab, 'navigation.blocked', { url: details.url, reason }); tab.page.emit('stopped', trouble('blocked', `${details.url} is blocked: ${reason}`)); }
      answer({ cancel: Boolean(reason) });
    });
  }
  function followRequests(tab) {
    const { page } = tab;
    const open = new Map(); // request id -> { url, method, resourceType, headers, to }
    const send = (event, id, entry, more = {}) => {
      for (const driver of entry.to) {
        if (!drivers.has(driver)) continue;
        const own = driver === tab.creator;
        const headers = more.headers || entry.headers;
        emit(driver, event, { targetId: tab.id, requestId: id, method: entry.method, resourceType: entry.resourceType, ...more, url: own ? entry.url : plainUrl(entry.url),
          headers: own ? headers : Object.fromEntries(Object.entries(headers).filter(([name]) => !CREDENTIAL.has(name.toLowerCase()))) });
      }
    };
    const lower = (headers = {}) => Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
    page.on('Network.requestWillBeSent', ({ requestId, request, type = 'Other', redirectResponse }) => {
      const before = open.get(requestId);
      if (before && redirectResponse) { send('response', requestId, before, { status: redirectResponse.status, headers: lower(redirectResponse.headers) }); send('requestfinished', requestId, before); }
      const to = before?.to || new Set([...tab.handled].filter(([, events]) => events.has('network')).map(([driver]) => driver).concat(tab.creator || [], tab.acting));
      if (!to.size) return;
      const entry = { url: request.url + (request.urlFragment || ''), method: request.method, resourceType: type.toLowerCase(), headers: lower(request.headers), to };
      open.set(requestId, entry);
      if (open.size > 1000) open.delete(open.keys().next().value);
      send('request', requestId, entry);
    });
    page.on('Network.responseReceived', ({ requestId, response }) => { const entry = open.get(requestId); if (entry) { entry.status = response.status; send('response', requestId, entry, { status: response.status, headers: lower(response.headers) }); } });
    page.on('Network.loadingFinished', ({ requestId }) => { const entry = open.get(requestId); if (entry) { open.delete(requestId); send('requestfinished', requestId, entry, { status: entry.status }); } });
    page.on('Network.loadingFailed', ({ requestId, errorText }) => { const entry = open.get(requestId); if (entry) { open.delete(requestId); send('requestfailed', requestId, entry, { failure: errorText }); } });
  }

  // ---------- tabs ----------

  const wordsOf = ({ type, value, unserializableValue, description, subtype, preview }) => {
    if (type === 'string') return value;
    if (unserializableValue) return unserializableValue;
    if (type === 'object' && subtype === 'null') return 'null';
    if (type === 'object' && preview && subtype !== 'error') { const props = preview.properties.map((each) => (subtype === 'array' ? each.value : `${each.name}: ${each.value}`)).join(', '); return subtype === 'array' ? `[${props}]` : /^Object$/.test(description) ? `{${props}}` : description; }
    return value !== undefined ? String(value) : description || type;
  };
  /** The tab with its page ready to be driven. */
  async function attach(id, windowId) {
    const known = tabs.get(id);
    if (known) { await known.page.open(); return known; }
    const contents = webContents.fromId(await ask(windowId, 'page', { surface: id }));
    if (!contents) throw trouble('closed', `Tab ${id} is closed`);
    if (tabs.has(id)) return attach(id, windowId);
    const page = new Page(contents, agentSource);
    const tab = { id, windowId, contents, page, creator: null, partition: '', profile: undefined, users: new Set(), handled: new Map(), acting: [], clipboard: [], clipboardCommand: null, offs: [], dialogs: new Map(), choosers: new Map(), opener: null, title: '', size: null, going: 0, asked: null, leave: false, wanted: '', crashed: false };
    tab.input = createInput(page, (what) => require('./clipboard').shortcut(tab, what, drivers), async (on) => { stateOf(contents).kept = on && await ask(windowId, 'keepFocus', { surface: id, on }); if (!on) await ask(windowId, 'keepFocus', { surface: id, on }); });
    tabs.set(id, tab);
    byContents.set(contents.id, tab);
    stateOf(contents).repl = { dialog: (question, answer) => dialog(tab, question, answer), download: (item) => download(tab, item), permits: (permission) => permits(tab, permission), opens: (url) => opens(tab, url), over: () => tab.dialogs.clear() };
    page.on('navigated', (payload) => { if (!payload.sameDocument && payload.frameId === page.root) tab.crashed = false; tell(tab, 'tab.navigated', payload); });
    page.on('loadState', (state) => tell(tab, 'tab.loadState', { state }));
    page.on('Runtime.consoleAPICalled', ({ type, args, stackTrace, executionContextId }, cdp) => {
      const at = stackTrace?.callFrames[0];
      if (page.ours.has(`${cdp} ${executionContextId}`)) return;
      tell(tab, 'console', { type: type === 'warn' ? 'warning' : type, text: args.map(wordsOf).join(' '), location: { url: at?.url || '', lineNumber: at?.lineNumber ?? 0, columnNumber: at?.columnNumber ?? 0 } });
    });
    page.on('Runtime.exceptionThrown', ({ exceptionDetails: { exception, text } }) => {
      const stack = exception?.description || '';
      const message = exception?.className && stack ? stack.split('\n    at ')[0].replace(/^(Uncaught )?[A-Za-z]*(Error|Exception): /, '') : exception && 'value' in exception ? String(exception.value) : text;
      tell(tab, 'pageerror', { message, stack });
    });
    page.on('Page.fileChooserOpened', async ({ frameId, mode, backendNodeId }, cdp) => {
      const driver = routeOf(tab, 'filechooser');
      if (!driver || driver.blockReason?.(page.frame(frameId).url)) return;
      const chooserId = newId();
      tab.choosers.set(chooserId, { driver, backendNodeId, cdp, frameId, loader: page.frame(frameId).loader });
      const element = await handleOf(page, frameId, driver.world, backendNodeId).catch(() => null);
      emit(driver, 'filechooser.opened', { targetId: id, chooserId, frameId, element, multiple: mode === 'selectMultiple' });
    });
    page.on('Runtime.bindingCalled', ({ name, payload }) => {
      if (name !== '__cmuxReplClipboard' || !drivers.has(tab.creator)) return;
      try { const { items } = JSON.parse(payload); if (Array.isArray(items) && items.length <= 32 && items.every((item) => typeof item?.type === 'string' && typeof item.base64 === 'string')) tab.clipboard = items.map(({ type, base64 }) => ({ type, base64 })); } catch { /* not what the script sends */ }
    });
    followRequests(tab);
    const on = (event, heard) => { contents.on(event, heard); tab.offs.push(() => contents.off(event, heard)); };
    on('will-navigate', (event) => { tab.wanted = event.url; });
    on('render-process-gone', () => { tab.crashed = true; page.emit('stopped', trouble('crashed', 'The page crashed')); tell(tab, 'tab.crashed', {}); });
    // A page can only be asked whether it may be left at once, so it stays, and goes on when the agent says so.
    on('will-prevent-unload', (event) => {
      if (tab.leave) { tab.leave = false; event.preventDefault(); return; }
      if (!routeOf(tab, 'dialog')) return;
      const { going, wanted } = tab;
      tab.asked = new Promise((answered) => {
        dialog(tab, { type: 'beforeunload', message: '' }, (yes) => { tab.leave = yes; answered(yes); if (yes && !going && wanted) contents.loadURL(wanted).catch(() => {}); });
      });
    });
    on('destroyed', () => {
      tabs.delete(id);
      byContents.delete(contents.id);
      tell(tab, 'tab.closed', {});
      for (const driver of drivers) driver.opened.delete(id);
    });
    await page.open();
    contents.setBackgroundThrottling(false);
    await ask(windowId, 'drive', { surface: id, on: true });
    return tab;
  }
  async function handleOf(page, frameId, world, backendNodeId) {
    const { frame, contextId } = await page.withAgent(frameId, world);
    const { object } = await page.call('DOM.resolveNode', { backendNodeId, executionContextId: contextId }, frame.cdp);
    const { result } = await page.call('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: "function () { return globalThis[Symbol.for('cmux.browserRepl.agent')].handleFor(this); }", returnByValue: true }, frame.cdp);
    return result.value;
  }

  /** Makes a tab a session's own. */
  async function adopt(tab, driver) {
    Object.assign(tab, { creator: driver });
    driver.opened.add(tab.id);
    tab.users.add(driver);
    await tab.page.addScript(`(() => { const send = globalThis.__cmuxReplClipboard; delete globalThis.__cmuxReplClipboard; (${clipboardSource})((message) => { try { send(JSON.stringify(message)); return Promise.resolve(); } catch (error) { return Promise.reject(error); } }); })();`);
    await tab.page.call('Page.setInterceptFileChooserDialog', { enabled: true });
    await tab.page.bars(false);
    await configure(tab, driver.config);
    if (driver.name) label(tab, driver.name);
    if (driver.blockReason) watchRequests(tab.contents.session);
  }
  async function configure(tab, { userAgent, extraHTTPHeaders }) {
    for (const cdp of tab.page.sessions()) {
      if (userAgent !== undefined) await tab.page.call('Emulation.setUserAgentOverride', { userAgent: userAgent || tab.contents.session.getUserAgent() }, cdp);
      if (extraHTTPHeaders !== undefined) await tab.page.call('Network.setExtraHTTPHeaders', { headers: extraHTTPHeaders || {} }, cdp);
    }
  }
  const label = (tab, name) => ask(tab.windowId, 'label', { surface: tab.id, label: name || '' }).catch(() => {});
  /** Opens an empty tab for a session, behind the tab you see. */
  async function open(driver, { profile, partition, opener, home } = {}) {
    const spot = await driver.spot();
    const { surface } = await ask(spot.window, 'create', { type: 'browser', url: 'about:blank', surface: opener?.id || spot.surface, profile, partition, direction: null, focus: false });
    const tab = await attach(surface, spot.window);
    Object.assign(tab, { opener: opener || null, profile, partition: partition || profiles.partitionOf(profile || home) });
    await adopt(tab, driver);
    return tab;
  }
  /** A window or tab a session's page opens becomes a tab of that session. False for a page of yours. */
  function opens(tab, url) {
    const driver = tab.creator;
    if (!drivers.has(driver)) return false;
    if (driver.blockReason?.(url)) { tell(tab, 'navigation.blocked', { url, reason: driver.blockReason(url) }); return true; }
    open(driver, { opener: tab, profile: tab.profile || 'default', partition: tab.partition.startsWith('atc-repl-') ? tab.partition : undefined }).then(async (popup) => {
      emit(driver, 'tab.created', { targetId: popup.id, openerTargetId: tab.id, url });
      if (url && url !== 'about:blank') await popup.page.call('Page.navigate', { url, referrer: tab.page.url().startsWith('http') ? tab.page.url() : undefined });
    }).catch(() => { /* the session or the window went away */ });
    return true;
  }
  /** A session leaves a tab: what it holds there is let go. */
  async function leave(tab, driver) {
    tab.handled.delete(driver);
    tab.users.delete(driver);
    for (const [id, { driver: owner, answer }] of tab.dialogs) if (owner === driver) { tab.dialogs.delete(id); answer(false); }
    for (const [id, { driver: owner }] of tab.choosers) if (owner === driver) tab.choosers.delete(id);
    await tab.input.letGo(driver);
    if (tab.creator === driver) {
      Object.assign(tab, { creator: null, clipboard: [] });
      label(tab, '');
      await tab.page.call('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
      await tab.page.bars(true).catch(() => {});
      await configure(tab, { ...('userAgent' in driver.config && { userAgent: null }), ...('extraHTTPHeaders' in driver.config && { extraHTTPHeaders: null }) }).catch(() => {});
    }
    if (!tab.users.size) {
      tabs.delete(tab.id);
      byContents.delete(tab.contents.id);
      ask(tab.windowId, 'drive', { surface: tab.id, on: false }).catch(() => {});
      if (tab.contents.isDestroyed()) return;
      for (const off of tab.offs) off();
      delete stateOf(tab.contents).repl;
      tab.contents.setBackgroundThrottling(true);
      await tab.page.release();
    }
  }
  app.on('login', (event, contents, _details, { isProxy, host, port }, answer) => {
    const proxy = isProxy && byContents.get(contents?.id)?.creator?.config.proxy;
    if (!proxy?.username || !proxy.server.includes(host) || !proxy.server.includes(String(port))) return;
    event.preventDefault();
    answer(proxy.username, proxy.password || '');
  });

  /** A store of its own for a session with a proxy. */
  async function proxied({ server, bypass }) {
    const partition = profiles.addTemporary();
    const session = sessionsOf.fromPartition(partition);
    await session.setProxy({ proxyRules: server, proxyBypassRules: bypass || '' });
    return { partition, session };
  }
  /** Has a page left, once it agrees. */
  async function leaveFor(tab, close) {
    try {
      tab.asked = null;
      await tab.page.call('Page.navigate', { url: 'about:blank' });
      if (tab.asked && !await tab.asked) return;
      await close();
    } catch { /* it is gone already */ } finally { tab.going -= 1; }
  }
  /** A page that asked something in the middle of a click draws once a second after it, until its picture is taken. */
  const redraw = (tab) => { setTimeout(() => { if (!tab.contents.isDestroyed() && !tab.dialogs.size) tab.page.call('Page.captureScreenshot', { format: 'jpeg', quality: 1, clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } }).catch(() => {}); }, 20); };
  // What you typed into sign-in sheets. No session gets to read it, now or later.
  const typed = [];
  function recordTyped(_driver, values, origin) {
    for (const value of values) { const entry = { value, origin }; typed.push(entry); for (const driver of drivers) driver.hide?.(entry); }
  }

  return { salt: crypto.randomUUID(), typed, recordTyped, redraw, proxied, leaveFor, ask, sessionOf: (partition) => sessionsOf.fromPartition(partition || profiles.partitionOf()), tabs, drivers, emit, tell, attach, open, adopt, leave, configure, label, watchRequests, routeOf, plainUrl };
}

module.exports = { createHub };
