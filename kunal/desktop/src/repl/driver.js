// What `cmux browser repl` code can have the app do, by the names of
// docs/browser-repl/driver-protocol.md: the Mac's runtime calls the same ones.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setViewport } = require('../browser-page');
const { createCookies } = require('./cookies');
const { trouble } = require('./page');
const { focusedFrame } = require('./clipboard');
const { picture, print } = require('./capture');
const { signIn } = require('./sign-in');

const EVENTS = ['dialog', 'filechooser', 'download', 'network'];
const STATES = ['commit', 'domcontentloaded', 'load', 'networkidle'];
// Calls a page the rules forbid does not get, those that are the agent's own doing in it, and those a crashed page still takes.
const GUARDED = /^(frame\.evaluate|input\.|auth\.|tab\.screenshot|tab\.pdf|clipboard\.|filechooser\.respond|cookies\.clear$)/;
const ACTIONS = /^(input\.|frame\.evaluate$|tab\.(navigate|reload|history)$)/;
const NAVIGATIONS = /^tab\.(navigate|reload|history)$/;
const IN_CRASHED = new Set(['tabs.close', 'tab.keep', 'tab.navigate', 'tab.reload', 'tab.history', 'tab.info', 'tabs.activate', 'tab.bringToFront', 'tab.handleEvents']);
const MAX_FILES = 256;
const originOf = (url) => { try { return new URL(url).origin; } catch { return url; } };

/** `scope()` gives the workspace a session works in: `{ window, surface, pages }`. */
function createDriver({ hub, scope, sessionId, urlMatches, siteOf }) {
  const { ask } = hub;
  let folder = null;
  let over = false;
  const driver = {
    name: '', sessionId, listeners: new Map(), opened: new Set(), downloads: new Map(), aborts: new Set(), config: {}, active: null, blockReason: null, cookieBlockReason: null, cookieSetBlockReason: null,
    world: `cmux-repl-${crypto.randomUUID()}`,
    folder() { folder ??= fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'atc-browser-files-'))); return folder; },
    spot: scope,
  };
  const live = (other) => other && other !== driver && hub.drivers.has(other);
  const storeOf = (partition) => crypto.createHash('sha256').update(`${hub.salt}${partition}`).digest('hex').slice(0, 32);
  const partitionOf = (page) => page.partition;

  /** The tab `id`, which must be in the session's workspace and nobody else's. */
  async function tabOf(id, method) {
    let tab = hub.tabs.get(id);
    if (!tab || !tab.users.has(driver)) {
      const { window, pages } = await scope();
      const page = pages.find((each) => each.id === id);
      if (!page && !tab) throw trouble('closed', `Tab ${id} is closed`);
      if (!page) throw trouble('denied', `the tab ${id} is in another workspace; a session drives only the tabs of its own`);
      if (live(tab?.creator)) throw trouble('denied', `the tab ${id} belongs to the REPL session "${tab.creator.sessionId}", which is still running; a session drives only the tabs it opened and the user's tabs (tabs.list({ all: true }) shows each tab's owner)`);
      if (method === 'tabs.close') throw trouble('denied', `the tab ${id} is the user's and this session has not used it; tabs.use(id) first`);
      if (over) throw trouble('cancelled', 'The session has ended');
      tab = await hub.attach(id, window);
      Object.assign(tab, { partition: page.partition, profile: page.profile });
      tab.users.add(driver);
    }
    if (live(tab.creator)) throw trouble('denied', `the tab ${id} belongs to the REPL session "${tab.creator.sessionId}", which is still running`);
    if (tab.crashed && !IN_CRASHED.has(method)) throw trouble('crashed', `${method}: tab ${id} (${tab.page.url()}) crashed. Call page.reload() or page.goto(url) to load it again; until then only navigation, tab.info and page.close() work on it`);
    if (!tab.crashed) await tab.page.open();
    return tab;
  }
  const readable = (tab, url) => (tab?.creator === driver ? url : hub.plainUrl(url));

  /** Checks that a press still reaches what it is meant for, in each frame up to the page. */
  async function checkPress(tab, expect, x, y) {
    const refused = (why) => trouble('stale', `no press was sent: ${why} when the press was about to be sent (the page changed under the pointer)`);
    const levels = [{ frameId: expect.frameId, handle: expect.handle, x: expect.x, y: expect.y, from: null }];
    for (const owner of expect.owners || []) { const below = levels.at(-1); levels.push({ ...owner, from: { x: below.x, y: below.y } }); }
    const last = levels.at(-1);
    if (typeof expect.handle !== 'string' || last.x !== x || last.y !== y) throw trouble('invalid', 'input.mouse: expect does not end at the press point');
    const frames = levels.map((level) => { try { return tab.page.frame(level.frameId); } catch { throw refused(`frame ${level.frameId} was detached`); } });
    frames.forEach((frame, i) => { if ((frame.parent || null) !== (frames[i + 1]?.id || null)) throw refused(i + 1 < frames.length ? `frame ${frame.id} is not in frame ${frames[i + 1].id}` : 'the press names no frame up to the main frame'); });
    const source = "(h, at, from) => { const a = globalThis[Symbol.for('cmux.browserRepl.agent')]; return a && typeof a.pressCheck === 'function' ? a.pressCheck(h, at, from) : 'the frame shows another document'; }";
    const found = await Promise.all(levels.map((level, i) => tab.page.evaluate(frames[i].id, { world: driver.world, source, args: [level.handle, { x: level.x, y: level.y }, level.from] }).catch((error) => String(error.message || error))));
    const why = found.find((each) => each !== null);
    if (why !== undefined) throw refused(why);
  }

  /** Runs `begin`, which starts a navigation, and waits until the page got to `waitUntil`. `begin` gives whether it is there. */
  async function travel(tab, begin, { waitUntil = 'load', timeoutMs = 30000 }) {
    const { page } = tab;
    if (!STATES.includes(waitUntil)) throw trouble('invalid', `waitUntil: expected one of ${STATES.join(', ')}`);
    const end = Date.now() + (timeoutMs || 2 ** 30);
    const late = () => trouble('timeout', `Timeout ${timeoutMs}ms exceeded.`);
    tab.going += 1;
    try {
      for (;;) {
        let halted = null;
        let halt;
        const stopped = new Promise((_done, failed) => { halt = (error) => { halted = error; failed(error); }; });
        stopped.catch(() => {});
        page.on('stopped', halt);
        tab.asked = null;
        let timer;
        try {
          const begun = await Promise.race([begin(), stopped, new Promise((_done, failed) => { timer = setTimeout(() => failed(late()), Math.min(end - Date.now(), 2 ** 31 - 1)); })]);
          if (begun === null) return null;
          await page.until(waitUntil, begun, Math.min(Math.max(1, end - Date.now()), 2 ** 31 - 1)).catch((error) => { throw error.code === 'timeout' ? late() : error; });
          return { url: readable(tab, page.url()), status: page.statuses.get(page.loader) };
        } catch (error) {
          // The page asked whether it may be left, and stays until that is answered.
          if (tab.asked && error.code !== 'timeout' && await tab.asked) continue;
          throw halted || error;
        } finally { clearTimeout(timer); page.off('stopped', halt); }
      }
    } finally { tab.going -= 1; }
  }
  const moved = (page) => { const before = page.loader; let seen = false; const mark = () => { seen = true; }; page.once('navigated', mark); return () => seen || page.loader !== before; };

  // ---------- files ----------

  async function writeFiles(files) {
    if (!Array.isArray(files) || files.length > MAX_FILES) throw trouble('invalid', `files: expected at most ${MAX_FILES} files`);
    const names = files.map(({ name }) => path.basename(String(name)).replace(/[<>:"|?*\x00-\x1f]/g, '_') || 'file');
    if (new Set(names).size !== names.length) throw trouble('invalid', 'files: two files have the same name');
    const into = path.join(driver.folder(), crypto.randomUUID());
    await fs.promises.mkdir(into);
    return Promise.all(files.map(async ({ base64 }, i) => { const file = path.join(into, names[i]); await fs.promises.writeFile(file, Buffer.from(base64 || '', 'base64')); return file; }));
  }
  const ownClipboard = (tab) => { if (tab.creator !== driver) throw trouble('unsupported', "page.clipboard is refused in a user's tab (one no attached session opened): a tab's clipboard belongs to the session that opened the tab, and other sessions may drive a user's tab. Open the page with tabs.open() to use it"); return tab; };

  const answered = (tab, map, id, what) => {
    const entry = tab[map].get(id);
    if (!entry || entry.driver !== driver) throw trouble('not_found', `${what} ${id} is gone`);
    return entry;
  };
  const frameInfo = (tab, frame) => {
    const main = originOf(tab.page.url());
    return { frameId: frame.id, parentFrameId: frame.parent, url: driver.blockReason?.(frame.url) ? hub.plainUrl(frame.url) : readable(tab, frame.url), name: frame.name, crossOrigin: originOf(frame.url) !== main };
  };
  const childOf = async (tab, frameId, element) => {
    const { frame, objectId } = await tab.page.element(frameId, driver.world, element);
    const { node } = await tab.page.call('DOM.describeNode', { objectId }, frame.cdp);
    return node.frameId && node.frameId !== frame.id && tab.page.frames.has(node.frameId) ? { frameId: node.frameId } : null;
  };
  /** What a page says of itself. While it asks something, no script runs in it, so then as it was last. */
  async function titleOf(tab) {
    if (!tab.dialogs.size && !tab.crashed) tab.title = await Promise.race([tab.page.look(null, '() => document.title'), new Promise((done) => { setTimeout(() => done(tab.title || ''), 2000); })]).catch(() => tab.title || '');
    return tab.title || '';
  }

  const cookies = createCookies({ driver, siteOf });
  /** The Electron session whose cookies a call is about. */
  async function storeFor(tab) {
    if (tab) return tab.contents.session;
    if (driver.proxied) return driver.proxied.session;
    const { pages } = await scope();
    const own = hub.tabs.get(driver.active);
    if (own && !live(own.creator)) return own.contents.session;
    const page = pages.find((each) => each.selected && !live(hub.tabs.get(each.id)?.creator)) || pages.find((each) => !live(hub.tabs.get(each.id)?.creator));
    return hub.sessionOf(page?.partition);
  }

  const methods = {
    async 'tabs.list'() {
      const { pages } = await scope();
      const active = pages.some(({ id }) => id === driver.active) ? driver.active : pages.find(({ selected }) => selected)?.id;
      return Promise.all(pages.map(async (page) => {
        const tab = hub.tabs.get(page.id);
        const owner = live(tab?.creator) ? tab.creator : null;
        return { targetId: page.id, title: tab && !owner ? await titleOf(tab) : page.title, url: readable(tab, tab ? tab.page.url() : page.url), active: page.id === active, windowId: 1, state: tab?.crashed ? 'crashed' : page.started ? 'live' : 'hibernated',
          ...(owner ? { ownerSession: owner.sessionId } : { dataStore: storeOf(partitionOf(page)) }), ...(tab?.opener && { openerTargetId: tab.opener.id }) };
      }));
    },
    async 'tabs.dataStore'(_params, tab) {
      if (tab) return { dataStore: storeOf(tab.partition) };
      if (driver.proxied) return { dataStore: storeOf(driver.proxied.partition) };
      const { pages } = await scope();
      const page = pages.find(({ id }) => id === driver.active) || pages.find(({ selected }) => selected) || pages[0];
      return { dataStore: storeOf(page?.partition || 'persist:browser') };
    },
    async 'tabs.open'({ url, background, dataStore }) {
      let like = driver.proxied ? { partition: driver.proxied.partition, isOwn: true } : null;
      if (dataStore !== undefined) {
        const { pages } = await scope();
        const page = pages.find((each) => storeOf(partitionOf(each)) === dataStore && !live(hub.tabs.get(each.id)?.creator));
        if (page) like = page; else if (dataStore !== storeOf('persist:browser') && !(driver.proxied && dataStore === storeOf(driver.proxied.partition))) throw trouble('invalid', `tabs.open: no open tab uses data store ${JSON.stringify(dataStore)}`);
      }
      const tab = await hub.open(driver, { profile: like?.profile, partition: like?.isOwn ? like.partition : undefined });
      if (over) { await ask(tab.windowId, 'close', { surface: tab.id }); throw trouble('cancelled', 'The session has ended'); }
      if (!background) driver.active = tab.id;
      if (url) await methods['tab.navigate']({ url, waitUntil: 'commit' }, tab);
      return { targetId: tab.id };
    },
    async 'tabs.close'({ runBeforeUnload }, tab) {
      const gone = new Promise((done) => { if (tab.contents.isDestroyed()) done(); else tab.contents.once('destroyed', done); setTimeout(done, 3000).unref(); });
      const close = () => ask(tab.windowId, 'close', { surface: tab.id });
      if (runBeforeUnload && await tab.page.look(null, '() => navigator.userActivation.hasBeenActive').catch(() => false)) {
        // The page is asked first. If it wants to stay, the agent answers.
        tab.going += 1;
        hub.leaveFor(tab, close);
        return null;
      }
      await close();
      await gone;
      return null;
    },
    'tabs.activate': (_params, tab) => methods['tab.bringToFront']({}, tab),
    async 'tab.bringToFront'(_params, tab) { driver.active = tab.id; await ask(tab.windowId, 'focus', { surface: tab.id, front: true }); return null; },
    async 'tab.navigate'({ url, waitUntil, timeoutMs }, tab) {
      const { page } = tab;
      if (!/^(https?:|about:|data:|blob:)/i.test(url)) throw trouble('invalid', `Cannot navigate to ${url}: a tab shows web pages only`);
      tab.crashed = false;
      const start = async () => {
        const { loaderId, errorText } = await page.call('Page.navigate', { url });
        if (errorText) throw trouble('invalid', `${errorText} at ${url}`);
        let seen = !loaderId;
        return () => { seen ||= page.loader === loaderId; return seen; };
      };
      return travel(tab, start, { waitUntil, timeoutMs });
    },
    async 'tab.history'({ delta, waitUntil, timeoutMs }, tab) {
      const { page } = tab;
      const result = await travel(tab, async () => {
        const { currentIndex, entries } = await page.call('Page.getNavigationHistory');
        const entry = entries[currentIndex + Math.sign(delta)];
        // The empty page a tab opens on is not one to go back to.
        if (!entry || (currentIndex + delta === 0 && entry.url === 'about:blank')) return null;
        const reason = tab.creator === driver && driver.blockReason?.(entry.url);
        if (reason) throw trouble('blocked', `${entry.url} is blocked: ${reason}`);
        const begun = moved(page);
        await page.call('Page.navigateToHistoryEntry', { entryId: entry.id });
        return begun;
      }, { waitUntil, timeoutMs });
      return result && { url: result.url };
    },
    async 'tab.reload'({ waitUntil, timeoutMs }, tab) {
      const { page } = tab;
      if (tab.crashed) { tab.contents.reload(); tab.crashed = false; await new Promise((done) => { tab.contents.once('dom-ready', done); setTimeout(done, 30000).unref(); }); await page.open(); return { status: 200 }; }
      const result = await travel(tab, async () => { const before = page.loader; tab.contents.reload(); return () => page.loader !== before; }, { waitUntil, timeoutMs });
      return { status: result.status };
    },
    async 'tab.info'(_params, tab) {
      const { page } = tab;
      const state = page.states.has('load') ? 'load' : page.states.has('DOMContentLoaded') ? 'domcontentloaded' : 'commit';
      const title = await titleOf(tab);
      if (!tab.dialogs.size && !tab.crashed) tab.size = await page.look(null, '() => ({ width: innerWidth, height: innerHeight, scale: devicePixelRatio })').catch(() => tab.size);
      const { width = 1280, height = 800, scale = 1 } = tab.size || {};
      return { url: readable(tab, page.url()), title, state: tab.crashed ? 'crashed' : 'live', loadState: state, viewport: { width, height }, deviceScaleFactor: scale, webProcessId: tab.contents.getOSProcessId() };
    },
    async 'tab.setViewport'({ width, height, reset }, tab) {
      if (!reset && !(width >= 1 && height >= 1 && width <= 10000 && height <= 10000)) throw trouble('invalid', 'tab.setViewport: expected a width and height of 1 to 10000');
      await ask(tab.windowId, 'drive', { surface: tab.id, on: true, size: reset ? null : { width, height } });
      await tab.page.look(null, '(width, height) => new Promise((done) => { const end = Date.now() + 1000; const look = () => (Date.now() > end || !width || (innerWidth === width && innerHeight === height) ? done() : setTimeout(look, 15)); look(); })', reset ? 0 : width, height).catch(() => {});
      const shown = await tab.page.look(null, '() => [innerWidth, innerHeight]').catch(() => []);
      // On screen the page has the size of its pane, so it is told another.
      await setViewport(tab.contents, reset || (shown[0] === width && shown[1] === height) ? null : { width, height });
      return null;
    },
    async 'tab.keep'(_params, tab) { driver.opened.delete(tab.id); return null; },
    async 'tab.handleEvents'({ events }, tab) {
      if (!Array.isArray(events) || events.some((each) => !EVENTS.includes(each))) throw trouble('invalid', `tab.handleEvents: events must be an array of ${EVENTS.join(', ')}`);
      tab.handled.set(driver, new Set(events));
      if (events.includes('filechooser')) await tab.page.call('Page.setInterceptFileChooserDialog', { enabled: true });
      return null;
    },
    async 'session.name'({ name }) {
      driver.name = String(name || '').trim();
      for (const tab of hub.tabs.values()) if (tab.creator === driver) await hub.label(tab, driver.name);
      return null;
    },
    async 'session.configure'(params) {
      const { userAgent, extraHTTPHeaders, proxy } = params;
      for (const name of Object.keys(extraHTTPHeaders || {})) if (/^(:|proxy-|sec-|host$|connection$|content-length$|transfer-encoding$|upgrade$|te$|trailer$|keep-alive$|expect$)/i.test(name) || /[\r\n\0]/.test(extraHTTPHeaders[name])) throw trouble('invalid', `session.configure: the header ${name} can not be set`);
      for (const key of ['userAgent', 'extraHTTPHeaders', 'permissions']) if (key in params) driver.config[key] = params[key];
      if ('proxy' in params) {
        driver.config.proxy = proxy;
        driver.proxied = proxy ? await hub.proxied(proxy) : null;
      }
      for (const tab of hub.tabs.values()) if (tab.creator === driver) await hub.configure(tab, { userAgent, extraHTTPHeaders });
      return { proxy: Boolean(proxy) };
    },
    async 'history.search'({ queries = [], from, to, limit = 100 }) {
      const { window, pages } = await scope();
      const profiles = [...new Set([undefined, ...pages.map(({ profile }) => profile)])];
      const words = queries.map((each) => String(each).toLowerCase());
      const rows = (await Promise.all(profiles.map((profile) => ask(window, 'visits', { profile })))).flat().map(({ url, title, at }) => ({ url: hub.plainUrl(url), title: title || '', dateVisited: at || 0 }));
      return rows.filter(({ url, title, dateVisited }) => (from === undefined || dateVisited >= from) && (to === undefined || dateVisited <= to) && !driver.blockReason?.(url)
        && (!words.length || words.some((word) => url.toLowerCase().includes(word) || title.toLowerCase().includes(word)))).sort((a, b) => b.dateVisited - a.dateVisited).slice(0, limit);
    },

    'frames.list': async (_params, tab) => tab.page.tree().map((frame) => frameInfo(tab, frame)),
    'frame.evaluate'({ frameId, world = 'page', source, args, handles, timeoutMs }, tab) {
      if (world !== 'page' && world !== 'agent') throw trouble('invalid', `frame.evaluate: world: expected "page" or "agent", got ${JSON.stringify(world)}`);
      const { url } = tab.page.frame(frameId);
      const reason = driver.blockReason?.(url);
      if (reason) throw trouble('blocked', `the frame shows ${hub.plainUrl(url)}, which the domain policy blocks: ${reason}`);
      return tab.page.evaluate(frameId, { world: world === 'agent' ? driver.world : '', agentWorld: driver.world, source, args, handles, timeoutMs });
    },
    async 'frame.ownerBox'({ frameId }, tab) {
      const parent = tab.page.frame(tab.page.frame(frameId).parent);
      const { backendNodeId } = await tab.page.call('DOM.getFrameOwner', { frameId }, parent.cdp);
      const { object } = await tab.page.call('DOM.resolveNode', { backendNodeId }, parent.cdp);
      const { result } = await tab.page.call('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true, functionDeclaration: `function () { const r = this.getBoundingClientRect(); const s = getComputedStyle(this); const px = (v) => parseFloat(v) || 0;
        return { x: r.left + this.clientLeft + px(s.paddingLeft), y: r.top + this.clientTop + px(s.paddingTop), width: this.clientWidth - px(s.paddingLeft) - px(s.paddingRight), height: this.clientHeight - px(s.paddingTop) - px(s.paddingBottom) }; }` }, parent.cdp);
      return result.value;
    },
    'frame.contentFrame': ({ frameId, element }, tab) => childOf(tab, frameId, element),
    'frame.contentFrames': ({ frameId, elements = [] }, tab) => Promise.all(elements.map((element) => childOf(tab, frameId, element).catch(() => null))),

    'input.mouse': ({ expect, ...event }, tab) => tab.input.mouse(event, driver, async () => { if (expect) await checkPress(tab, expect, event.x, event.y); }),
    'input.key': (event, tab) => tab.input.key(event, driver),
    async 'input.insertText'({ text, secretName, secretDomains }, tab) {
      if (secretName) {
        const name = JSON.stringify(secretName);
        if (tab.creator !== driver) throw trouble('invalid', `secret ${name} is typed only into a tab this session opened (tabs.open), where its domain policy keeps the page from sending it elsewhere; this tab is the user's`);
        const origin = originOf(tab.page.frame(await focusedFrame(tab.page)).url);
        if (!secretDomains.some((domain) => urlMatches(`${origin}/`, domain, true))) throw trouble('invalid', `secret ${name} may not be typed into ${origin}; its domains are ${secretDomains.map(({ raw }) => raw).join(', ')}`);
      }
      return tab.input.insertText(text);
    },
    'input.drag'({ expect, dropExpect, ...drag }, tab) {
      const points = drag.path;
      if (!Array.isArray(points) || points.length < 2) throw trouble('invalid', 'input.drag: path: expected at least two points');
      return tab.input.drag(drag, driver, async () => { if (expect) await checkPress(tab, expect, points[0].x, points[0].y); },
        async () => { if (dropExpect) await checkPress(tab, dropExpect, points.at(-1).x, points.at(-1).y).catch((error) => { throw error.code === 'stale' ? trouble('stale', error.message.replace(/^no press was sent: /, 'no drop was made: ').replace('when the press was about to be sent', 'when the drop was about to be made')) : error; }); });
    },
    async 'input.setFiles'({ frameId, element, files }, tab) {
      const { frame, objectId } = await tab.page.element(frameId, driver.world, element);
      await tab.page.call('DOM.setFileInputFiles', { files: await writeFiles(files), objectId }, frame.cdp);
      return null;
    },
    async 'filechooser.respond'({ chooserId, files, cancel }, tab) {
      const { backendNodeId, cdp, frameId, loader } = answered(tab, 'choosers', chooserId, 'File chooser');
      if (!cancel) {
        const frame = tab.page.frames.get(frameId);
        if (frame?.loader !== loader) throw trouble('stale', 'the page that asked for files is not there any more; no file was given');
        const reason = driver.blockReason?.(frame.url);
        if (reason) throw trouble('blocked', `the frame that asked for files is blocked: ${reason}`);
        await tab.page.call('DOM.setFileInputFiles', { files: await writeFiles(files), backendNodeId }, cdp);
      }
      tab.choosers.delete(chooserId);
      return null;
    },
    async 'dialog.respond'({ dialogId, accept, promptText }, tab) { const { answer } = answered(tab, 'dialogs', dialogId, 'Dialog'); tab.dialogs.delete(dialogId); answer(Boolean(accept), promptText); hub.redraw(tab); return null; },
    async 'download.path'({ downloadId }) {
      const download = driver.downloads.get(downloadId);
      if (!download) throw trouble('not_found', `Download ${downloadId} is gone`);
      await download.done;
      if (!download.path) throw trouble('invalid', `Download ${downloadId} did not finish`);
      return { path: download.path };
    },

    'tab.screenshot': (params, tab) => picture(tab, params, urlMatches),
    'tab.pdf': (params, tab) => print(tab, params, urlMatches),
    'cookies.get': async (params, tab) => cookies.get(await storeFor(tab), params),
    'cookies.set': async (params, tab) => cookies.set(await storeFor(tab), params),
    async 'cookies.clear'(params, tab) {
      const { pages } = await scope();
      const active = tab || hub.tabs.get(driver.active) || hub.tabs.get(pages.find(({ selected }) => selected)?.id);
      return cookies.clear(await storeFor(tab), params, active?.page.url() || '', Boolean(driver.proxied && active?.partition === driver.proxied.partition));
    },
    'clipboard.read': async (_params, tab) => ({ items: ownClipboard(tab).clipboard }),
    async 'clipboard.write'({ items }, tab) {
      ownClipboard(tab);
      if (!Array.isArray(items) || items.length > 32 || !items.every((item) => /^(web )?[\w.+-]+\/[\w.+-]+$/.test(item?.type) && typeof item.base64 === 'string') || items.reduce((sum, item) => sum + item.base64.length, 0) > 64 * 1024 * 1024) throw trouble('invalid', 'clipboard.write: expected at most 32 items, each with a MIME type and Base64 data, 64 MiB in all');
      tab.clipboard = items.map(({ type, base64 }) => ({ type, base64 }));
      return null;
    },
    'auth.request': (params, tab) => signIn({ tab, driver, params, ask, record: hub.recordTyped }),
  };

  return Object.assign(driver, {
    on(event, handler) { if (!driver.listeners.has(event)) driver.listeners.set(event, new Set()); driver.listeners.get(event).add(handler); return () => driver.listeners.get(event).delete(handler); },
    capabilities: () => [],
    async sessionOf(targetId) { return targetId ? (await tabOf(targetId, 'fetch')).contents.session : storeFor(null); },
    /** The rules for sites changed. */
    setDomainPolicy(policy, blockReason, cookieBlockReason, cookieSetBlockReason) {
      const active = Boolean(policy.allowed || policy.prohibited.length || policy.blockIPs);
      Object.assign(driver, active ? { policy, blockReason, cookieBlockReason, cookieSetBlockReason } : { policy: null, blockReason: null, cookieBlockReason: null, cookieSetBlockReason: null });
      if (active) for (const tab of hub.tabs.values()) if (tab.creator === driver) hub.watchRequests(tab.contents.session);
    },
    async call(method, params = {}) {
      if (!Object.hasOwn(methods, method)) throw trouble('unsupported', `Unsupported driver method ${method}`);
      if (over) throw trouble('cancelled', 'The session has ended');
      const tab = params.targetId ? await tabOf(params.targetId, method) : null;
      if (tab && driver.blockReason && GUARDED.test(method)) {
        const reason = driver.blockReason(tab.page.url());
        if (reason) throw trouble('blocked', `the tab shows ${readable(tab, tab.page.url())}, which the domain policy blocks: ${reason}`);
      }
      // The runtime's own looks at a page are not the agent's doing.
      if (!tab || !ACTIONS.test(method) || (method === 'frame.evaluate' && params.world === 'agent')) return methods[method](params, tab);
      tab.acting.push(driver);
      let ended = false;
      const end = () => { if (ended) return; ended = true; tab.acting.splice(tab.acting.lastIndexOf(driver), 1); };
      const committed = ({ frameId, sameDocument }) => { if (!sameDocument && frameId === tab.page.root) end(); };
      if (NAVIGATIONS.test(method)) tab.page.on('navigated', committed);
      const bound = method === 'frame.evaluate' ? setTimeout(end, 1000) : null;
      try {
        const result = await methods[method](params, tab);
        // What the page opened because of it is told of before the call is done.
        if (/^input\.(mouse|key)$/.test(method) && !tab.contents.isDestroyed()) await Promise.race([tab.page.look(null, '() => 0'), new Promise((done) => { setTimeout(done, 1000); })]).catch(() => {});
        return result ?? null;
      } finally { tab.page.off('navigated', committed); clearTimeout(bound); end(); }
    },
    /** What still runs for a call that took too long ends. */
    stop() { for (const abort of driver.aborts) abort(trouble('cancelled', 'cancelled because the cell that started this work timed out')); },
    async detach() {
      if (over) return;
      over = true;
      driver.stop();
      hub.drivers.delete(driver);
      for (const { item } of driver.downloads.values()) if (item.getState() === 'progressing') item.cancel();
      const mine = [...hub.tabs.values()].filter((tab) => tab.users.has(driver));
      await Promise.all(mine.map((tab) => (driver.opened.has(tab.id) ? ask(tab.windowId, 'close', { surface: tab.id }) : hub.leave(tab, driver)).catch(() => {})));
      driver.listeners.clear();
      if (folder && ![...driver.downloads.values()].some(({ path: file }) => file)) fs.rm(folder, { recursive: true, force: true }, () => {});
    },
  });
}

module.exports = { createDriver };
