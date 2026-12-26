// `cmux browser`: lets an agent read and use a web page in a tab. What it does
// in a page runs apart from the page's own code, except what `eval` is given.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { webContents } = require('electron');
const extra = require('./browser-page');
const design = require('./design');
const { profileCommand, importCommand } = require('./browser-profiles');
const profiles = require('./profiles');
const reactGrab = require('./react-grab');

const HELP = `Usage: cmux browser [--surface <surface> | <surface>] <command> [arguments]

  open|open-split|new [url] [--focus true] [--profile <name>]   Opens a page beside this terminal
  profiles <list | add <name> | rename <profile> <name> | clear <profile|--all> [--force] | delete <profile>>
  import [--from <chrome|edge|brave|firefox>] [--profile <name>]
  goto <url> | back | forward | reload | url | tab <list|new [url]|switch|close>
  snapshot [--interactive]                      The page as a list; e1, e2 name its parts
  click|dblclick|hover|focus|check|uncheck|scroll-into-view|highlight <e1 or css>
  fill|type <e1 or css> <text> | press <key> | select <e1 or css> <value>
  scroll [--selector <css>] [--dx <n>] [--dy <n>]
  wait [--selector <css>] [--text <text>] [--url-contains <text>] [--load-state <interactive|complete>] [--function <js>] [--timeout-ms <ms>]
  get <url|title|text|html|value|attr|count|box|styles> [<e1 or css>] [--attr <name>] [--property <name>]
  is <visible|enabled|checked> <e1 or css>
  find <role|text|label|placeholder|alt|title|testid|first|last|nth> <value> [--name <text>] [--exact] [--index <n>]
  eval <js> | addscript <js> | addstyle <css>
  screenshot [--out <file>] | console <list|clear> | errors <list|clear>
  cookies <get|set|clear> [--name <name>] [--value <value>] [--url <url>] [--all]
  storage <local|session> <get|set|clear> [key] [value]
  state <save|load> <file>                      Cookies and storage of the page's site
  dialog <accept [text]|dismiss>                Answers an alert, a confirm or a prompt
  download list [--limit <n>] | download [wait] [--path <file>] [--timeout-ms <ms>]
  set-input-files --selector <css> <--file <path> ... | --clear>
  frame <css or e1 | main>                      Where the commands after it act
  viewport <width> <height> | viewport reset
  geolocation <latitude> <longitude> | geolocation clear | offline <true|false>
  design-mode <enable|disable|toggle|status>    You pick parts of the page and say what to change
  react-grab [toggle] [--return-to <terminal>]  You pick a part of a React page to copy where it comes from
  focus-mode <enter|exit|toggle>                The page gets every key
  devtools [toggle|console] | zoom <in|out|reset|<factor>> | history clear --force
  focus-webview | is-webview-focused
  repl [--session <name>] [--eval <code>|-] [--timeout <ms>] [--max-output <chars>] [<code>]
                                                Runs Playwright-style JavaScript for this workspace's pages
  repl guide | list | reset <name>              How to use it, and the sessions that are open
  repl mcp [--session <name>] [--timeout <ms>]  The same as an MCP server on stdio

Commands that change the page take --snapshot-after.`;

const WORLD = 1011;
const MAX_LOG = 200;
const BLANK = 'about:blank';
const logs = new WeakMap(); // web contents -> { console, errors }

/** Keeps what a page prints, for `console` and `errors`. */
function follow(page) {
  const log = { console: [], errors: [] };
  logs.set(page, log);
  extra.follow(page);
  page.on('console-message', ({ level, message, lineNumber, sourceId }) => {
    const list = level === 'error' ? log.errors : log.console;
    list.push({ level, text: String(message).slice(0, 4000), source: sourceId ? `${sourceId}:${lineNumber}` : '' });
    if (list.length > MAX_LOG) list.shift();
  });
}

const addressOf = (text) => (/^(https?:\/\/|about:blank$)/i.test(text) ? text : `${/^(localhost|127\.|\[::1\]|10\.|192\.168\.)/.test(text) ? 'http' : 'https'}://${text}`);

/* What runs in the page. It is sent there as text, so it can use nothing from this file. */
function inPage(action, given) {
  const refs = globalThis.atcRefs ??= new Map(); // e1 -> element
  const seen = (element) => { const box = element.getBoundingClientRect(); return box.width > 0 && box.height > 0 && element.checkVisibility({ visibilityProperty: true }); };
  const find = (name) => {
    const ref = /^@?(e\d+)$/.exec(name || '')?.[1];
    const element = ref ? refs.get(ref) : document.querySelector(name);
    if (!element?.isConnected) throw new Error(ref ? `${ref} is not on the page any more. Take a new snapshot.` : `Nothing matches ${name}`);
    return element;
  };
  const NATIVE = { A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', IMG: 'img', NAV: 'navigation', MAIN: 'main', LI: 'listitem', UL: 'list', OL: 'list', TABLE: 'table', TR: 'row', TD: 'cell', TH: 'columnheader', FORM: 'form', P: 'paragraph', SUMMARY: 'button', DIALOG: 'dialog' };
  const INPUT = { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', range: 'slider', number: 'spinbutton', search: 'searchbox' };
  const roleOf = (e) => e.getAttribute('role') || (e.tagName === 'INPUT' ? INPUT[e.type] || 'textbox' : /^H[1-6]$/.test(e.tagName) ? 'heading' : e.tagName === 'A' && !e.href ? '' : NATIVE[e.tagName] || (e.isContentEditable && !e.parentElement?.isContentEditable ? 'textbox' : ''));
  const tidy = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const nameOf = (e) => tidy(e.getAttribute('aria-label') || (e.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => id && document.getElementById(id)?.textContent).join(' ').trim()
    || e.labels?.[0]?.textContent || e.alt || e.placeholder || (e.tagName === 'INPUT' && /button|submit|reset/.test(e.type) ? e.value : '') || (/^(INPUT|SELECT|TEXTAREA|FORM|TABLE|UL|OL|NAV|MAIN|TR)$/.test(e.tagName) ? '' : e.innerText) || e.title);
  const ACTIVE = new Set(['link', 'button', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'slider', 'spinbutton', 'switch', 'tab', 'menuitem', 'option']);
  const mark = (e) => { const ref = `e${globalThis.atcNext = (globalThis.atcNext || 0) + 1}`; refs.set(ref, e); return ref; };
  const send = (e, types, Type = MouseEvent, extra = {}) => { const box = e.getBoundingClientRect(); for (const type of types) e.dispatchEvent(new Type(type, { bubbles: true, cancelable: true, composed: true, view: window, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, ...extra })); };
  const write = (e, text) => {
    e.focus();
    if (e.isContentEditable) { e.textContent = text; } else {
      const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement : e.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement;
      if (!(e instanceof proto)) throw new Error('This is not a field to write in');
      Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(e, text);
    }
    e.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const click = (e) => { e.scrollIntoView({ block: 'center', inline: 'nearest' }); send(e, ['pointerover', 'mouseover', 'pointermove', 'mousemove']); send(e, ['pointerdown', 'mousedown'], MouseEvent, { buttons: 1 }); e.focus?.(); send(e, ['pointerup', 'mouseup']); e.click(); };
  const { selector, text } = given;
  const actions = {
    snapshot() {
      refs.clear();
      const lines = [`- document "${tidy(document.title).replaceAll('"', "'") || 'page'}"`];
      const entries = {};
      const walk = (parent, depth) => {
        for (const e of parent.children) {
          if (/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(e.tagName) || e.getAttribute('aria-hidden') === 'true') continue;
          const role = seen(e) && roleOf(e);
          const wanted = role && (ACTIVE.has(role) || (!given.interactive && (role !== 'paragraph' || tidy(e.innerText)))) && lines.length < 1500;
          if (wanted) {
            const ref = mark(e);
            const name = nameOf(e).replaceAll('"', "'");
            const state = [e.checked && 'checked', e.disabled && 'disabled', 'value' in e && !/^(LI|BUTTON)$/.test(e.tagName) && !/^(checkbox|radio|submit|button|reset|password)$/.test(e.type) && e.value && `value="${tidy(e.value)}"`].filter(Boolean).join(' ');
            lines.push(`${'  '.repeat(depth)}- ${role}${name ? ` "${name}"` : ''}${state ? ` ${state}` : ''} [ref=${ref}]`);
            entries[ref] = { role, ...(name && { name }) };
          }
          walk(e.shadowRoot || e, wanted ? depth + 1 : depth);
        }
      };
      if (document.body) walk(selector ? { children: [find(selector)] } : document.body, 1);
      if (lines.length === 1 && document.body?.innerText.trim()) lines.push(`  - text "${tidy(document.body.innerText)}"`);
      return { title: document.title, url: location.href, ready_state: document.readyState, snapshot: lines.join('\n'), refs: entries };
    },
    click: () => click(find(selector)),
    dblclick: () => { const e = find(selector); click(e); click(e); send(e, ['dblclick']); },
    hover: () => send(find(selector), ['pointerover', 'mouseover', 'pointerenter', 'mouseenter', 'pointermove', 'mousemove']),
    focus: () => find(selector).focus(),
    check: () => { const e = find(selector); if (!e.checked) click(e); },
    uncheck: () => { const e = find(selector); if (e.checked) click(e); },
    'scroll-into-view': () => find(selector).scrollIntoView({ block: 'center' }),
    highlight: () => { const e = find(selector); e.scrollIntoView({ block: 'center' }); e.animate([{ outline: '3px solid #ff453a' }, { outline: '3px solid #ff453a' }], 2000); },
    fill: () => write(find(selector), text),
    type: () => { const e = find(selector); write(e, (e.isContentEditable ? e.textContent : e.value) + text); },
    select: () => { const e = find(selector); const option = [...(e.options || [])].find((o) => o.value === text || o.label === text); if (!option) throw new Error(`There is no choice ${text}`); write(e, option.value); },
    press() {
      const e = document.activeElement || document.body;
      const go = e.dispatchEvent(new KeyboardEvent('keydown', { key: text, code: text === ' ' ? 'Space' : text, bubbles: true, cancelable: true, composed: true }));
      if (go && text === 'Enter') { if (e.tagName === 'TEXTAREA') write(e, `${e.value}\n`); else if (e.form) e.form.requestSubmit(); else if (/^(A|BUTTON)$/.test(e.tagName)) e.click(); }
      else if (go && text === ' ' && /^(BUTTON|INPUT)$/.test(e.tagName) && !/^(text|search|url|email|password|tel|number)$/.test(e.type)) e.click();
      else if (go && text.length === 1 && (e.isContentEditable || 'value' in e)) write(e, (e.isContentEditable ? e.textContent : e.value) + text);
      else if (go && text === 'Backspace' && 'value' in e) write(e, e.value.slice(0, -1));
      e.dispatchEvent(new KeyboardEvent('keyup', { key: text, bubbles: true, composed: true }));
    },
    scroll: () => (selector ? find(selector) : window).scrollBy(given.dx, given.dy),
    waited: () => ({ selector: () => { try { return seen(find(selector)); } catch (error) { if (error.name === 'SyntaxError') throw error; return false; } }, text: () => Boolean(document.body?.innerText.includes(text)),
      state: () => document.readyState === 'complete' || document.readyState === text }[given.kind]()),
    get() {
      if (given.what === 'count') return document.querySelectorAll(selector).length;
      const e = selector ? find(selector) : document.body;
      const box = e.getBoundingClientRect();
      const style = getComputedStyle(e);
      return { text: () => e.innerText ?? e.textContent, html: () => (selector ? e.innerHTML : document.documentElement.outerHTML), value: () => e.value ?? '', attr: () => e.getAttribute(given.name),
        box: () => ({ x: box.x, y: box.y, width: box.width, height: box.height }), styles: () => (given.name ? style.getPropertyValue(given.name) : Object.fromEntries([...style].map((name) => [name, style.getPropertyValue(name)]))) }[given.what]();
    },
    is: () => { const e = find(selector); return { visible: seen(e), enabled: !e.disabled, checked: Boolean(e.checked) }[given.what]; },
    find() {
      const all = [...document.querySelectorAll('body *')].filter((e) => !/^(SCRIPT|STYLE)$/.test(e.tagName));
      const same = (value) => (given.exact ? tidy(value) === text : tidy(value).toLowerCase().includes(text.toLowerCase()));
      const inner = (list) => list.filter((e) => !list.some((other) => other !== e && e.contains(other)));
      const matches = { role: () => all.filter((e) => roleOf(e) === text && (!given.name || nameOf(e).toLowerCase().includes(given.name.toLowerCase()))), text: () => inner(all.filter((e) => seen(e) && same(e.innerText))),
        label: () => all.filter((e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && same(nameOf(e))), placeholder: () => all.filter((e) => e.placeholder && same(e.placeholder)), alt: () => all.filter((e) => e.alt && same(e.alt)),
        title: () => all.filter((e) => e.title && same(e.title)), testid: () => all.filter((e) => same(e.dataset.testid || '') && e.dataset.testid),
        first: () => [document.querySelector(text)], last: () => [[...document.querySelectorAll(text)].at(-1)], nth: () => [document.querySelectorAll(text)[given.index]] }[given.what]();
      const e = matches.find(Boolean);
      if (!e) throw new Error(`Nothing found by ${given.what} ${text}`);
      return { ref: mark(e), role: roleOf(e) || e.tagName.toLowerCase(), name: nameOf(e), count: matches.length };
    },
    storage() {
      const store = given.what === 'session' ? sessionStorage : localStorage;
      if (given.name === 'set') { store.setItem(given.key, text); return null; }
      if (given.name === 'clear') { if (given.key) store.removeItem(given.key); else store.clear(); return null; }
      return given.key ? store.getItem(given.key) : Object.fromEntries(Object.entries(store));
    },
    frame: () => { const e = find(selector); const index = e.contentWindow ? Array.from({ length: window.length }, (_, i) => window[i]).indexOf(e.contentWindow) : -1; if (index < 0) throw new Error(`${selector} is not a frame`); return index; },
    file: () => { const e = find(selector); if (e.type !== 'file') throw new Error(`${selector} is not a file field`); if (given.count > 1 && !e.multiple) throw new Error('This field takes one file'); if (!given.count) { e.value = ''; send(e, ['input', 'change'], Event); return; } e.setAttribute(given.mark, ''); },
    unmark: () => { document.querySelector(`[${given.mark}]`)?.removeAttribute(given.mark); },
    addstyle: () => { document.head.append(Object.assign(document.createElement('style'), { textContent: text })); },
  };
  return actions[action]();
}

const CHANGES = new Set(['click', 'dblclick', 'hover', 'focus', 'check', 'uncheck', 'scroll-into-view', 'highlight', 'fill', 'type', 'press', 'select', 'scroll']);
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });
const KEY = { enter: 'Enter', return: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape', backspace: 'Backspace', delete: 'Delete', space: ' ', spacebar: ' ', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown' };

async function run(args, tools) {
  const { parse, fail, oneOf, target, create, where, named, folderOf } = tools;
  const handle = /^(surface:\d+|\d+|[\da-f]{8}-[\da-f-]{27})$/i;
  let given;
  if (args[0] === '--surface') given = args.splice(0, 2)[1];
  else if (args[0]?.startsWith('--surface=')) given = args.shift().slice(10);
  else if (handle.test(args[0] || '')) given = args.shift();
  let name = args.shift() || fail('browser requires a command. See cmux browser --help.');
  name = { navigate: 'goto', 'get-url': 'url', key: 'press', keydown: 'press', geo: 'geolocation', addinitscript: 'addscript', 'scrollintoview': 'scroll-into-view', 'open-split': 'open', new: 'open' }[name] || name;

  if (name === 'open') {
    const { opts, rest } = parse('browser open', args, ['workspace', 'window', 'surface', 'pane', 'focus', 'url', 'profile']);
    if (opts.profile) opts.profile = (profiles.find(opts.profile) || fail(`There is no browser profile ${opts.profile}`)).id;
    const url = opts.url || rest[0];
    delete opts.url;
    return create([...(url ? ['--url', url] : []), ...Object.entries(opts).flatMap(([key, value]) => [`--${key}`, value])]);
  }
  if (name === 'profile' || name === 'profiles') return profileCommand(args, tools);
  if (name === 'import') return importCommand(args, tools);
  // `--file` can be given more than once.
  const files = [];
  if (name === 'set-input-files') for (let at; (at = args.findIndex((arg) => /^--file(=|$)/.test(arg))) >= 0;) { const [arg] = args.splice(at, 1); files.push(arg.includes('=') ? arg.slice(7) : args.splice(at, 1)[0] || fail('browser set-input-files: --file requires a value')); }
  const { opts, rest } = parse(`browser ${name}`, args, ['surface', 'workspace', 'window', 'selector', 'text', 'url', 'url-contains', 'load-state', 'function', 'timeout-ms', 'timeout', 'attr', 'property', 'script', 'css', 'value', 'key', 'dx', 'dy', 'out', 'name', 'index', 'domain', 'path', 'expires', 'max-depth', 'limit', 'return-to'],
    ['snapshot-after', 'interactive', 'compact', 'cursor', 'exact', 'all', 'secure', 'http-only', 'i', 'clear', 'force', 'yes']);
  if (rest[0] === '-i') { opts.interactive = true; rest.shift(); }
  if (name === 'history') {
    if (rest[0] !== 'clear' || !(opts.force || opts.yes)) fail('Usage: cmux browser history clear --force. It can not be undone.');
    await tools.tellWindow('forget', { profile: 'default' });
    return { payload: { cleared: true }, text: 'OK' };
  }
  const surface = given || opts.surface;
  const { spot, act } = await target({ workspace: opts.workspace, window: opts.window, ...(surface && { surface }) });
  if (name === 'identify') return { payload: tools.place(spot), json: true };
  if (spot.surface.type !== 'browser') fail('Say which page: cmux browser --surface <surface> … (cmux tree --all lists them)');
  if (name === 'tab') {
    const pages = spot.pane.surfaces.filter(({ type }) => type === 'browser');
    if (rest[0] === 'new') return create(['--surface', spot.surface.id, ...(rest[1] ? ['--url', rest[1]] : [])]);
    if (rest[0] === 'close') { await act('close'); return where(spot); }
    if (rest[0] === 'switch' || /^\d+$/.test(rest[0] || '')) {
      const index = Number(rest[0] === 'switch' ? rest[1] : rest[0]);
      const page = pages[index] || fail(`There is no page ${index} in this pane`);
      await act('focus', { surface: page.id, front: true });
      return where({ ...spot, surface: page });
    }
    const list = pages.map(({ id, title, url }, index) => ({ index, ...named('surface', id), title, url }));
    return { payload: { tabs: list }, text: list.map((tab) => `${tab.index}  ${tab.surface_ref}  ${tab.title || tab.url}`).join('\n') };
  }

  const contents = webContents.fromId(await act('page')) || fail('The page is not there any more.');
  extra.used(contents);
  const waitsFor = ({ type, message }) => `The page asks (${type}): ${message}\nAnswer it with: cmux browser dialog accept${type === 'prompt' ? ' <text>' : ''}, or dismiss`;
  /** What `work` gives. A page that asks something does nothing else until it is answered. */
  const answered = async (work) => { const { value, dialog } = await extra.untilAsked(contents, work); return dialog ? fail(waitsFor(dialog)) : value; };
  const runScript = (script) => answered((extra.frameOf(contents) || contents).executeJavaScript(script, true));
  const page = async (action, values = {}) => {
    // An error can't leave the page's world whole, so its text comes back instead.
    const code = `(() => { try { return { value: (${inPage})(${JSON.stringify(action)}, ${JSON.stringify(values)}) }; } catch (error) { return { error: error.message }; } })()`;
    const frame = action === 'frame' ? null : extra.frameOf(contents);
    const { value, error } = await answered(frame ? frame.executeJavaScript(code, true) : contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }], true));
    return error ? fail(error) : value;
  };
  const byName = ['get', 'is', 'find', 'storage', 'cookies', 'console', 'errors'].includes(name) ? rest.shift() : null;
  const pick = () => opts.selector || rest.shift() || fail(`browser ${name} requires a selector`);
  const plain = (value) => (typeof value === 'string' ? value : value === undefined ? 'undefined' : JSON.stringify(value, null, 2));
  const show = (value, key = 'value') => ({ payload: { ...named('surface', spot.surface.id), [key]: value ?? null }, text: plain(value ?? null) });
  const done = async () => {
    if (!opts['snapshot-after']) return where(spot);
    await pause(150);
    const after = await settle(() => page('snapshot', { interactive: true }));
    return { payload: { ...named('surface', spot.surface.id), ...after }, text: `OK\n${after.snapshot}` };
  };
  /** Runs `action` again while the page is being replaced by the next one. */
  const settle = async (action) => { for (let i = 0; ; i++) try { return await action(); } catch (error) { if (i === 20 || error.constructor !== Error) throw error; await pause(100); } };
  const load = (url) => contents.loadURL(url).catch((error) => { if (error.code !== 'ERR_ABORTED') fail(`Could not open ${url} (${error.code || error.message})`); });

  if (name === 'goto') { await load(addressOf(opts.url || rest[0] || fail('Usage: cmux browser goto <url>'))); return done(); }
  if (name === 'back' || name === 'forward') {
    const past = contents.navigationHistory;
    if (name === 'back' ? !past.canGoBack() : !past.canGoForward()) fail(`There is no page to go ${name} to`);
    if (name === 'back') past.goBack(); else past.goForward();
    await pause(100);
    return done();
  }
  if (name === 'reload') { contents.reload(); await pause(100); return done(); }
  if (name === 'url' || byName === 'url') return show(contents.getURL() || BLANK, 'url');
  if (name === 'get' && byName === 'title') return show(contents.getTitle(), 'title');
  if (name === 'snapshot') { const result = await settle(() => page('snapshot', { interactive: opts.interactive, selector: opts.selector })); return { payload: { ...named('surface', spot.surface.id), ...result }, text: result.snapshot }; }
  if (name === 'eval') {
    const script = opts.script || rest.join(' ') || fail('Usage: cmux browser eval <js>');
    return show(await runScript(script).catch((error) => fail(error.message)));
  }
  if (name === 'addscript') { await runScript(`${opts.script || rest.join(' ')}\n;null`).catch((error) => fail(error.message)); return where(spot); }
  if (name === 'addstyle') { await contents.insertCSS(opts.css || rest.join(' ')); return where(spot); }
  if (name === 'wait') {
    const limit = Number(opts['timeout-ms'] || Number(opts.timeout || 10) * 1000);
    const tests = [
      opts['url-contains'] || opts.url ? () => contents.getURL().includes(opts['url-contains'] || opts.url) : null,
      opts.selector || rest[0] ? () => page('waited', { kind: 'selector', selector: opts.selector || rest[0] }) : null,
      opts.text ? () => page('waited', { kind: 'text', text: opts.text }) : null,
      opts['load-state'] ? () => !contents.isWaitingForResponse() && page('waited', { kind: 'state', text: oneOf(opts['load-state'], ['interactive', 'complete'], '--load-state') }) : null,
      opts.function ? () => runScript(`Boolean(${opts.function})`) : null,
    ].filter(Boolean);
    if (!tests.length) fail('browser wait requires what to wait for. See cmux browser --help.');
    let trouble = '';
    for (const end = Date.now() + limit; Date.now() < end; await pause(100)) {
      // A page can be between two addresses, and answer none of this.
      try { if ((await Promise.all(tests.map((test) => Promise.race([test(), pause(2000).then(() => false)])))).every(Boolean)) return where(spot); } catch (error) { trouble = error.message; }
    }
    return fail(`Waited ${limit} ms in vain${trouble ? ` (${trouble})` : ''}`);
  }
  if (CHANGES.has(name)) {
    const values = {};
    if (name === 'press') { const key = opts.key || rest.join(' ') || fail('browser press requires a key'); values.text = KEY[key.toLowerCase()] || key; } else if (name === 'scroll') Object.assign(values, { selector: opts.selector, dx: Number(opts.dx || 0), dy: Number(opts.dy ?? rest[0] ?? 400) });
    else values.selector = pick();
    if (['fill', 'type', 'select'].includes(name)) values.text = opts.text ?? opts.value ?? rest.join(' ');
    // A click can make the page ask something: that is its result, not a failure.
    const { dialog } = await extra.untilAsked(contents, page(name, values).catch((error) => { if (!extra.stateOf(contents).dialog) throw error; }));
    const asks = dialog || extra.stateOf(contents).dialog;
    return asks ? { payload: { ...named('surface', spot.surface.id), dialog: { type: asks.type, message: asks.message } }, text: waitsFor(asks) } : done();
  }
  if (name === 'get') {
    oneOf(byName, ['text', 'html', 'value', 'attr', 'count', 'box', 'styles'], 'get');
    const selector = ['text', 'html'].includes(byName) ? opts.selector || rest.shift() : pick();
    return show(await page('get', { what: byName, selector, name: opts.attr || opts.property || rest[0] }));
  }
  if (name === 'is') return show(await page('is', { what: oneOf(byName, ['visible', 'enabled', 'checked'], 'is'), selector: pick() }));
  if (name === 'find') {
    oneOf(byName, ['role', 'text', 'label', 'placeholder', 'alt', 'title', 'testid', 'first', 'last', 'nth'], 'find');
    const index = byName === 'nth' ? Number(opts.index ?? rest.shift()) : undefined;
    const found = await page('find', { what: byName, text: opts.selector || opts.text || rest.join(' '), name: opts.name, exact: opts.exact, index });
    return { payload: { ...named('surface', spot.surface.id), element: found }, text: `${found.ref}  ${found.role}${found.name ? ` "${found.name}"` : ''}` };
  }
  if (name === 'screenshot') {
    const file = opts.out ? folderOf(opts.out) : path.join(os.tmpdir(), `atc-page-${Date.now()}.png`);
    let data;
    // A page behind others isn't drawn, so it is shown for the moment, see-through.
    await act('uncover', { on: true });
    try {
      let image;
      for (let i = 0; i < 30 && !(image && !image.isEmpty()); i++) { image = await contents.capturePage(undefined, { stayHidden: false }).catch(() => null); if (!image || image.isEmpty()) await pause(100); }
      if (!image || image.isEmpty()) fail('Could not take a picture of the page.');
      data = extra.cropped(contents, image).toPNG();
    } finally { await act('uncover', { on: false }); }
    await fs.promises.writeFile(file, data);
    return { payload: { ...named('surface', spot.surface.id), path: file }, text: file };
  }
  if (name === 'console' || name === 'errors') {
    const log = logs.get(contents) || { console: [], errors: [] };
    if (byName === 'clear') { log[name].length = 0; return where(spot); }
    return { payload: { [name === 'errors' ? 'errors' : 'messages']: log[name] }, text: log[name].map((each) => `[${each.level}] ${each.text}${each.source ? `  (${each.source})` : ''}`).join('\n') || 'Nothing.' };
  }
  if (name === 'storage') { const [what] = rest; const value = await page('storage', { what: oneOf(byName, ['local', 'session'], 'storage'), name: what || 'get', key: rest[1], text: rest.slice(2).join(' ') }); return what === 'set' || what === 'clear' ? where(spot) : show(value); }
  if (name === 'cookies') {
    const jar = contents.session.cookies;
    const url = opts.url || contents.getURL();
    const filter = opts.all ? {} : { ...(opts.domain ? { domain: opts.domain } : { url }), ...(opts.name && { name: opts.name }) };
    if (byName === 'set') { await jar.set({ url, name: opts.name || rest[0] || fail('cookies set requires --name'), value: opts.value ?? rest[1] ?? '', domain: opts.domain, path: opts.path, secure: opts.secure, httpOnly: opts['http-only'], expirationDate: opts.expires && Number(opts.expires) }).catch((error) => fail(error.message)); return where(spot); }
    const found = await jar.get(filter);
    if (byName === 'clear') { await Promise.all(found.map((each) => jar.remove(`${each.secure ? 'https' : 'http'}://${each.domain.replace(/^\./, '')}${each.path}`, each.name))); return where(spot); }
    return { payload: { cookies: found }, text: found.map((each) => `${each.name}=${each.value}  (${each.domain})`).join('\n') || 'No cookies.' };
  }
  if (name === 'dialog') {
    const yes = oneOf(rest[0], ['accept', 'dismiss'], 'dialog') === 'accept';
    const { dialog } = extra.stateOf(contents);
    if (!dialog) fail('The page asks nothing.');
    dialog.answer(yes, rest.length > 1 ? rest.slice(1).join(' ') : undefined);
    return where(spot);
  }
  if (name === 'download') {
    if (rest[0] === 'list') {
      const list = extra.downloadsOf(contents, Math.max(1, Math.min(25, Number(opts.limit) || 25)));
      return { payload: { downloads: list }, text: list.map((each) => `${each.download_id}  ${each.status}  ${each.path || each.filename}`).join('\n') || 'No downloads.' };
    }
    if (rest[0] === 'wait') rest.shift();
    const wanted = opts.path || opts.out || rest[0];
    const limit = Number(opts['timeout-ms'] || Number(opts.timeout || 10) * 1000);
    for (const end = Date.now() + limit; Date.now() < end; await pause(100)) {
      const entry = extra.takeDownload(contents);
      if (!entry) continue;
      if (entry.status === 'failed') fail(`${entry.filename} could not be downloaded`);
      if (wanted) { const file = folderOf(wanted); await fs.promises.copyFile(entry.path, file).catch((error) => fail(error.message)); return { payload: { ...entry, path: file }, text: file }; }
      return { payload: entry, text: entry.path };
    }
    return fail(`No download finished in ${limit} ms`);
  }
  if (name === 'set-input-files') {
    const selector = pick();
    if (!files.length === !opts.clear) fail('set-input-files requires --selector <css> and either --file <path> (repeatable) or --clear');
    const full = files.map(folderOf);
    for (const file of full) if (!(await fs.promises.stat(file).catch(() => null))?.isFile()) fail(`There is no file ${file}`);
    if (extra.frameOf(contents)) fail('set-input-files works in the page itself only. Use cmux browser frame main first.');
    const mark = `data-atc-file-${Date.now()}`;
    await page('file', { selector, mark, count: full.length });
    if (full.length) try { await extra.setFiles(contents, mark, full).catch((error) => fail(error.message)); } finally { await page('unmark', { mark }); }
    return done();
  }
  if (name === 'frame') {
    const state = extra.stateOf(contents);
    const selector = pick();
    state.frame = selector === 'main' ? null : contents.mainFrame.frames[await page('frame', { selector })] || fail('The frame is not loaded yet.');
    return where(spot);
  }
  if (name === 'viewport') {
    const [width, height] = rest.map(Number);
    if (rest[0] !== 'reset' && ![width, height].every((side) => Number.isInteger(side) && side >= 1 && side <= 4096)) fail('Usage: cmux browser viewport <width> <height>, from 1 to 4096, or viewport reset');
    await extra.setViewport(contents, rest[0] === 'reset' ? null : { width, height }).catch((error) => fail(error.message));
    return where(spot);
  }
  if (name === 'geolocation') {
    const [latitude, longitude] = rest.map(Number);
    const right = Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
    if (rest[0] !== 'clear' && !right) fail('browser geolocation requires: <latitude> <longitude>');
    await extra.setPlace(contents, right ? { latitude, longitude } : null).catch((error) => fail(error.message));
    return where(spot);
  }
  if (name === 'offline') { await extra.setOffline(contents, oneOf(rest[0], ['true', 'false'], 'offline') === 'true').catch((error) => fail(error.message)); return where(spot); }
  if (name === 'zoom') {
    const factor = Number(rest[0]);
    if (!['in', 'out', 'reset'].includes(rest[0]) && !(factor > 0)) fail('Usage: cmux browser zoom <in|out|reset|factor>');
    return show(Math.round(await act('zoomPage', factor > 0 ? { factor } : { step: { in: 1, out: -1, reset: 0 }[rest[0]] }) * 100) / 100, 'zoom');
  }
  if (name === 'devtools') {
    if (oneOf(rest[0] || 'toggle', ['toggle', 'console'], 'devtools') === 'toggle') { contents.toggleDevTools(); return where(spot); }
    if (!contents.isDevToolsOpened()) { const opened = new Promise((resolve) => { contents.once('devtools-opened', resolve); }); contents.openDevTools(); await Promise.race([opened, pause(5000)]); }
    await contents.devToolsWebContents?.executeJavaScript("globalThis.DevToolsAPI?.showPanel?.('console'); null").catch(() => { /* it opens on another panel */ });
    return where(spot);
  }
  if (name === 'focus-mode') {
    const what = { enter: true, on: true, exit: false, off: false }[oneOf(rest[0] || 'toggle', ['enter', 'exit', 'toggle', 'on', 'off'], 'focus-mode')];
    const on = require('./web').setFocusMode(contents, what);
    if (on) await act('focus', { surface: spot.surface.id });
    return { payload: { ...named('surface', spot.surface.id), focus_mode: on }, text: on ? 'on' : 'off' };
  }
  if (name === 'design-mode') {
    const what = oneOf(rest[0] || 'status', ['enable', 'disable', 'toggle', 'status'], 'design-mode');
    if (what !== 'status') await (what === 'toggle' ? design.act(contents, 'toggle') : design.act(contents, 'set', what === 'enable')).catch((error) => fail(error.message));
    const status = design.status(contents);
    return { payload: { ...named('surface', spot.surface.id), ...status }, text: status.enabled ? `on, ${status.selection_count} picked` : 'off' };
  }
  if (name === 'react-grab') {
    oneOf(rest[0] || 'toggle', ['toggle'], 'react-grab');
    const to = opts['return-to'] && (await target({ surface: opts['return-to'] })).spot.surface;
    if (to && to.type !== 'terminal') fail('--return-to needs a terminal.');
    await reactGrab.toggle(contents, to?.id).catch((error) => fail(error.message));
    return where(spot);
  }
  if (name === 'focus-webview') { await act('focus', { surface: spot.surface.id, front: true }); return where(spot); }
  if (name === 'is-webview-focused') return show(contents.isFocused(), 'focused');
  if (name === 'state') {
    const what = oneOf(rest[0], ['save', 'load'], 'state');
    const file = folderOf(rest[1] || fail(`Usage: cmux browser state ${what} <file>`));
    const jar = contents.session.cookies;
    if (what === 'save') {
      const [local, own] = [await page('storage', { what: 'local', name: 'get' }), await page('storage', { what: 'session', name: 'get' })];
      // It holds sign-ins, so only you may read it.
      await fs.promises.writeFile(file, JSON.stringify({ url: contents.getURL(), cookies: await jar.get({ url: contents.getURL() }), storage: { local, session: own } }, null, 2), { mode: 0o600 }).catch((error) => fail(error.message));
      return { payload: { ...named('surface', spot.surface.id), path: file }, text: file };
    }
    let saved;
    try { saved = JSON.parse(await fs.promises.readFile(file, 'utf8')); } catch (error) { fail(error.message); }
    const urlOf = (each) => `${each.secure ? 'https' : 'http'}://${each.domain.replace(/^\./, '')}${each.path || '/'}`;
    for (const { hostOnly, session: _short, domain, ...each } of saved.cookies || []) await jar.set({ ...each, url: urlOf({ ...each, domain }), ...(!hostOnly && { domain }) }).catch((error) => fail(`${each.name}: ${error.message}`));
    if (saved.url) await load(addressOf(saved.url));
    for (const [what, values] of Object.entries(saved.storage || {})) for (const [key, text] of Object.entries(values || {})) await page('storage', { what, name: 'set', key, text });
    contents.reload();
    await pause(100);
    return done();
  }
  return fail(`cmux browser has no command ${name} here. See cmux browser --help.`);
}

module.exports = { HELP, addressOf, follow, run };
