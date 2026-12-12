import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import './style.css';
import { markdownLinkProvider } from './links.js';
import { renderMarkdown } from './markdown.js';

const { host } = window;
const $ = (id) => document.getElementById(id);
const BASE_FONT = 13;
const { platform, windowsBuild, home, session, zoom: savedZoom } = await host.init();
const isMac = platform === 'darwin';
const uid = () => crypto.randomUUID();
const baseName = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;
const tilde = (p) => (p.startsWith(home) ? `~${p.slice(home.length)}` : p);
const mod = (event) => (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
const linkClick = (event) => event.ctrlKey || event.metaKey;

// A workspace holds a tree of splits; its leaves are panes with tabs.
let workspaces = [];
let current = null;
let zoom = savedZoom || 0;
const views = new Map(); // tab id -> { element, show, hide, focus, dispose, ... }

const panesOf = (node) => (node.split ? [...panesOf(node.a), ...panesOf(node.b)] : [node]);
const focusedPane = () => panesOf(current.root).find((p) => p.id === current.pane) || panesOf(current.root)[0];
const activeTab = (pane) => pane.tabs.find((t) => t.id === pane.active) || pane.tabs[0];

function locate(tabId) {
  for (const workspace of workspaces) {
    for (const pane of panesOf(workspace.root)) {
      const tab = pane.tabs.find((t) => t.id === tabId);
      if (tab) return { workspace, pane, tab };
    }
  }
  return null;
}

// ---------- terminals ----------

const THEME = {
  background: '#0f1115', foreground: '#e6e8ec', cursor: '#e6e8ec', selectionBackground: '#3b4a6b',
  black: '#20242d', red: '#f7768e', green: '#9ece6a', yellow: '#e0af68', blue: '#7aa2f7', magenta: '#bb9af7', cyan: '#7dcfff', white: '#c8ccd4',
  brightBlack: '#6b7382', brightRed: '#ff8fa3', brightGreen: '#b4e084', brightYellow: '#f3c784', brightBlue: '#96b7ff', brightMagenta: '#cdb2ff', brightCyan: '#9bddff', brightWhite: '#ffffff',
};

function createTerminalView(tab) {
  const element = document.createElement('div');
  element.className = 'term';
  const term = new Terminal({
    allowProposedApi: true,
    cursorBlink: true,
    fontFamily: '"Cascadia Mono", "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace',
    fontSize: BASE_FONT + zoom,
    scrollback: 10000,
    theme: THEME,
    macOptionIsMeta: true,
    ...(platform === 'win32' && { windowsPty: { backend: 'conpty', buildNumber: windowsBuild } }),
    linkHandler: {
      allowNonHttpProtocols: true,
      activate: (event, uri) => { if (linkClick(event)) openLink(uri, { terminal: tab.id }); },
    },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  term.loadAddon(new WebLinksAddon((event, uri) => { if (linkClick(event)) host.openUrl(uri); }));
  term.registerLinkProvider(markdownLinkProvider(
    term,
    (text) => host.resolveMarkdown(text, { terminal: tab.id }),
    (file) => openMarkdown(file, tab.id),
  ));

  const view = { element, term, started: 0, webgl: null };
  const setCwd = (cwd) => {
    if (!cwd || cwd === tab.cwd) return;
    tab.cwd = cwd;
    host.reportCwd(tab.id, cwd);
    save();
  };
  term.parser.registerOscHandler(7, (data) => {
    try { setCwd(decodeURIComponent(new URL(data).pathname).replace(/^\/([A-Za-z]:)/, '$1')); } catch { /* malformed */ }
    return true;
  });
  term.parser.registerOscHandler(9, (data) => {
    if (data.startsWith('9;')) setCwd(data.slice(2).replace(/^"|"$/g, ''));
    else if (!data.startsWith('4;')) attention(tab.id, data);
    return true;
  });
  term.parser.registerOscHandler(777, (data) => {
    const [kind, title, ...body] = data.split(';');
    if (kind === 'notify') attention(tab.id, body.join(';') || title);
    return true;
  });
  term.onBell(() => attention(tab.id, 'Waiting for you'));
  term.onTitleChange((title) => {
    tab.title = /\.exe$/i.test(title) ? baseName(title).replace(/\.exe$/i, '') : title;
    drawChrome();
  });
  term.onData((data) => {
    if (view.ended) closeTab(tab.id);
    else host.write(tab.id, data);
  });
  term.onResize(({ cols, rows }) => host.resize(tab.id, cols, rows));

  view.fit = () => {
    if (element.isConnected && element.clientWidth > 40 && element.clientHeight > 20) fit.fit();
  };
  view.show = () => {
    if (!view.started) {
      view.started = Date.now();
      term.open(element);
      view.fit();
      host.createTerminal({ id: tab.id, cwd: tab.cwd, cols: term.cols, rows: term.rows })
        .catch((error) => { view.ended = true; term.writeln(`Could not start the shell: ${error.message}`); });
    }
    // Browsers cap live WebGL contexts, so only visible terminals hold one.
    if (!view.webgl) {
      try {
        view.webgl = new WebglAddon();
        view.webgl.onContextLoss(() => { view.webgl?.dispose(); view.webgl = null; });
        term.loadAddon(view.webgl);
      } catch { view.webgl = null; }
    }
    view.fit();
  };
  view.hide = () => { view.webgl?.dispose(); view.webgl = null; };
  view.focus = () => term.focus();
  view.zoom = () => { term.options.fontSize = BASE_FONT + zoom; view.fit(); };
  view.dispose = () => { view.hide(); host.kill(tab.id); term.dispose(); };
  new ResizeObserver(() => view.fit()).observe(element);
  return view;
}

// ---------- Markdown ----------

function createMarkdownView(tab) {
  const element = document.createElement('div');
  element.className = 'markdown';
  element.tabIndex = 0;
  const article = document.createElement('article');
  element.append(article);
  const load = async () => {
    try {
      await renderMarkdown(article, tab.file, await host.readMarkdown(tab.file));
    } catch {
      article.textContent = `Could not open ${tab.file}. It may have been moved or deleted.`;
    }
  };
  element.addEventListener('click', (event) => {
    const link = event.target.closest('a[href]');
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute('href');
    if (href.startsWith('#')) {
      const heading = [...article.querySelectorAll('h1,h2,h3,h4,h5,h6')].find((h) => slug(h.textContent) === decodeURIComponent(href.slice(1)));
      heading?.scrollIntoView();
    } else {
      openLink(href, { file: tab.file }, tab.id);
    }
  });
  load();
  host.watchMarkdown(tab.id, tab.file);
  return {
    element, load,
    show() {}, hide() {}, fit() {}, zoom() {},
    focus: () => element.focus(),
    dispose: () => host.unwatchMarkdown(tab.id),
  };
}
const slug = (text) => text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

async function openLink(href, from, tabId = from.terminal) {
  if (/^(https?|mailto):/i.test(href)) return host.openUrl(href);
  let target = href.split('#')[0];
  try { target = /^file:/i.test(target) ? target : decodeURIComponent(target); } catch { /* keep as written */ }
  const file = await host.resolveMarkdown(target, from);
  if (file) openMarkdown(file, tabId);
}

function openMarkdown(file, fromTab) {
  const pane = locate(fromTab)?.pane || focusedPane();
  const open = pane.tabs.find((t) => t.file === file);
  if (open) return activate(open.id);
  const tab = { id: uid(), file, title: baseName(file) };
  pane.tabs.splice(pane.tabs.findIndex((t) => t.id === fromTab) + 1, 0, tab);
  activate(tab.id);
}

// ---------- workspaces, panes and tabs ----------

const newTerminalTab = (cwd) => ({ id: uid(), cwd, title: 'Terminal' });
function newPane(cwd) {
  const tab = newTerminalTab(cwd);
  return { id: uid(), tabs: [tab], active: tab.id };
}

function openFolder(folder) {
  const open = workspaces.find((w) => w.folder === folder);
  if (open) return selectWorkspace(open);
  const root = newPane(folder);
  const workspace = { id: uid(), folder, name: folder === home ? 'Home' : baseName(folder), root, pane: root.id };
  workspaces.push(workspace);
  host.addRecent(folder);
  selectWorkspace(workspace);
}

function selectWorkspace(workspace) {
  if (!workspace) return;
  current = workspace;
  render();
}

function activate(tabId) {
  const found = locate(tabId);
  if (!found) return;
  current = found.workspace;
  current.pane = found.pane.id;
  found.pane.active = tabId;
  render();
}

// New terminals start in the workspace's folder, as in VS Code. The Home
// workspace has no project, so there they follow the focused terminal.
const startFolder = (pane) => (current.folder === home && activeTab(pane).cwd) || current.folder;

function newTab() {
  const pane = focusedPane();
  const tab = newTerminalTab(startFolder(pane));
  pane.tabs.push(tab);
  activate(tab.id);
}

function split(direction) {
  const pane = focusedPane();
  const added = newPane(startFolder(pane));
  const replace = (node) => {
    if (node === pane) return { split: direction, ratio: 0.5, a: pane, b: added };
    if (node.split) { node.a = replace(node.a); node.b = replace(node.b); }
    return node;
  };
  current.root = replace(current.root);
  current.pane = added.id;
  render();
}

function closeTab(tabId) {
  const found = locate(tabId);
  if (!found) return;
  const { workspace, pane } = found;
  const index = pane.tabs.findIndex((t) => t.id === tabId);
  pane.tabs.splice(index, 1);
  views.get(tabId)?.dispose();
  views.get(tabId)?.element.remove();
  views.delete(tabId);
  if (pane.active === tabId) pane.active = pane.tabs[Math.min(index, pane.tabs.length - 1)]?.id;
  if (!pane.tabs.length) {
    const remove = (node) => {
      if (node === pane) return null;
      if (!node.split) return node;
      node.a = remove(node.a);
      node.b = remove(node.b);
      return node.a && node.b ? node : node.a || node.b;
    };
    workspace.root = remove(workspace.root);
    if (workspace.root) {
      if (workspace.pane === pane.id) workspace.pane = panesOf(workspace.root)[0].id;
    } else {
      const position = workspaces.indexOf(workspace);
      workspaces.splice(position, 1);
      if (!workspaces.length) return openFolder(home);
      if (current === workspace) current = workspaces[Math.min(position, workspaces.length - 1)];
    }
  }
  render();
}

function movePaneFocus(direction) {
  const panes = [...document.querySelectorAll('.pane')];
  const from = document.querySelector('.pane.focused')?.getBoundingClientRect();
  if (!from) return;
  const horizontal = direction === 'left' || direction === 'right';
  const sign = direction === 'left' || direction === 'up' ? -1 : 1;
  const center = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  const origin = center(from);
  const next = panes
    .map((element) => ({ element, to: center(element.getBoundingClientRect()) }))
    .map(({ element, to }) => ({
      element,
      ahead: sign * (horizontal ? to.x - origin.x : to.y - origin.y),
      aside: Math.abs(horizontal ? to.y - origin.y : to.x - origin.x),
    }))
    .filter(({ ahead, aside }) => ahead > 10 && ahead >= aside)
    .sort((a, b) => a.ahead + a.aside - (b.ahead + b.aside))[0];
  if (next) focusPane(next.element.dataset.id);
}

function focusPane(id) {
  if (current.pane !== id) {
    current.pane = id;
    drawChrome();
  }
  const tab = activeTab(focusedPane());
  tab.unread = false;
  views.get(tab.id)?.focus();
}

// ---------- attention ----------

function attention(tabId, body) {
  const found = locate(tabId);
  if (!found) return;
  const visible = current === found.workspace && found.pane.active === tabId;
  if (visible && document.hasFocus()) return;
  found.tab.unread = true;
  drawChrome();
  host.notify({ title: found.workspace.name, body: String(body).slice(0, 200), id: tabId });
}
window.addEventListener('focus', () => focusPane(focusedPane().id));

// ---------- drawing ----------

function el(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

function drawTabs(pane, bar) {
  bar.replaceChildren(
    ...pane.tabs.map((tab, index) => {
      const item = el('div', { className: `tab${tab.id === pane.active ? ' active' : ''}${tab.unread ? ' unread' : ''}`, title: tab.file || tab.title });
      item.setAttribute('role', 'tab');
      item.setAttribute('aria-selected', String(tab.id === pane.active));
      if (index < 9) item.append(el('kbd', { textContent: index + 1 }));
      const close = el('button', { textContent: '×', ariaLabel: `Close ${tab.title}` });
      close.addEventListener('click', (event) => { event.stopPropagation(); closeTab(tab.id); });
      item.append(el('span', { textContent: tab.title }), close);
      item.addEventListener('mousedown', (event) => {
        if (event.target === close) return;
        event.preventDefault();
        if (event.button === 1) closeTab(tab.id);
        else if (event.button === 0) activate(tab.id);
      });
      return item;
    }),
    el('button', { textContent: '+', title: `New tab (${isMac ? '⌘⇧T' : 'Ctrl+Shift+T'})`, ariaLabel: 'New tab', onclick: () => { current.pane = pane.id; newTab(); } }),
  );
}

function drawNode(node) {
  if (!node.split) {
    const bar = el('div', { className: 'tabs' });
    bar.setAttribute('role', 'tablist');
    const body = el('div', { className: 'body' });
    const element = el('section', { className: 'pane' }, bar, body);
    element.dataset.id = node.id;
    element.addEventListener('mousedown', () => {
      if (current.pane !== node.id) { current.pane = node.id; drawChrome(); }
    }, true);
    const tab = activeTab(node);
    tab.unread = false;
    if (!views.has(tab.id)) views.set(tab.id, tab.file ? createMarkdownView(tab) : createTerminalView(tab));
    body.append(views.get(tab.id).element);
    return element;
  }
  const a = drawNode(node.a);
  const b = drawNode(node.b);
  const divider = el('div', { className: 'divider' });
  const element = el('div', { className: `split ${node.split}` }, a, divider, b);
  const apply = () => { a.style.flexGrow = node.ratio; b.style.flexGrow = 1 - node.ratio; };
  divider.addEventListener('pointerdown', (down) => {
    divider.setPointerCapture(down.pointerId);
    const box = element.getBoundingClientRect();
    divider.onpointermove = (event) => {
      const ratio = node.split === 'row' ? (event.clientX - box.x) / box.width : (event.clientY - box.y) / box.height;
      node.ratio = Math.min(0.9, Math.max(0.1, ratio));
      apply();
    };
    divider.onpointerup = () => { divider.onpointermove = divider.onpointerup = null; save(); };
  });
  apply();
  return element;
}

/** Redraws labels only, leaving terminals in place. */
function drawChrome() {
  for (const element of document.querySelectorAll('.pane')) {
    const pane = panesOf(current.root).find((p) => p.id === element.dataset.id);
    if (!pane) continue;
    element.classList.toggle('focused', pane.id === current.pane);
    drawTabs(pane, element.querySelector('.tabs'));
  }
  $('workspaces').replaceChildren(...workspaces.map((workspace) => {
    const unread = panesOf(workspace.root).some((p) => p.tabs.some((t) => t.unread));
    const item = el('button', { className: `workspace${workspace === current ? ' active' : ''}${unread ? ' unread' : ''}`, title: workspace.folder },
      el('b', { textContent: workspace.name }), el('small', { textContent: tilde(workspace.folder) }));
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(workspace === current));
    item.addEventListener('click', () => selectWorkspace(workspace));
    return item;
  }));
  document.title = `${current.name} - kunal-cmux`;
}

function render() {
  $('stage').replaceChildren(drawNode(current.root));
  drawChrome();
  const visible = new Set(panesOf(current.root).map((p) => p.active));
  for (const [id, view] of views) if (!visible.has(id)) view.hide();
  for (const id of visible) views.get(id)?.show();
  focusPane(current.pane);
  save();
}

let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const plain = (node) => (node.split
      ? { split: node.split, ratio: node.ratio, a: plain(node.a), b: plain(node.b) }
      : { id: node.id, active: node.active, tabs: node.tabs.map(({ id, cwd, file, title }) => ({ id, cwd, file, title: file ? title : 'Terminal' })) });
    host.saveSession({ current: current.id, workspaces: workspaces.map((w) => ({ ...w, root: plain(w.root) })) });
  }, 200);
}

// ---------- zoom ----------

let zoomTimer;
function setZoom(next) {
  const bounded = Math.min(27, Math.max(-6, next));
  zoom = bounded;
  applyZoom();
  host.saveZoom(zoom);
  const badge = $('zoom');
  badge.textContent = `${Math.round(((BASE_FONT + zoom) / BASE_FONT) * 100)}%`;
  badge.hidden = false;
  badge.classList.remove('fading');
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => {
    badge.classList.add('fading');
    zoomTimer = setTimeout(() => { badge.hidden = true; }, 300);
  }, 1100);
}
function applyZoom() {
  document.documentElement.style.setProperty('--zoom', (BASE_FONT + zoom) / BASE_FONT);
  for (const view of views.values()) view.zoom();
}

// ---------- recent folders ----------

let choices = [];
let selected = 0;
let recents = [];
const matches = (path, query) => {
  let from = 0;
  for (const letter of query.toLowerCase().replace(/\s/g, '')) {
    from = path.toLowerCase().indexOf(letter, from) + 1;
    if (!from) return false;
  }
  return true;
};
function drawPicker() {
  const query = $('picker-input').value;
  const exact = (p) => (baseName(p).toLowerCase().includes(query.toLowerCase()) ? 0 : 1);
  choices = recents.filter((p) => matches(p, query)).sort((a, b) => exact(a) - exact(b));
  selected = Math.min(selected, Math.max(0, choices.length - 1));
  $('picker-list').replaceChildren(...(choices.length
    ? choices.map((path, index) => el('button', { className: index === selected ? 'selected' : '', onclick: () => choose(path) },
      baseName(path), el('small', { textContent: tilde(path) })))
    : [el('p', { textContent: recents.length ? 'No folders match.' : 'No recent folders yet. Folders you open or cd into appear here.' })]));
  $('picker-list').querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
}
async function showPicker() {
  recents = await host.recent();
  selected = 0;
  $('picker-input').value = '';
  drawPicker();
  if (!$('picker').open) $('picker').showModal();
}
function choose(path) {
  $('picker').close();
  if (path) openFolder(path);
}
$('picker-input').addEventListener('input', () => { selected = 0; drawPicker(); });
$('picker').addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    selected = (selected + step + choices.length) % (choices.length || 1);
    drawPicker();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    if (choices[selected]) choose(choices[selected]);
  }
});
$('picker').addEventListener('click', (event) => { if (event.target === $('picker')) $('picker').close(); });
$('picker').addEventListener('close', () => focusPane(current.pane));
async function pickFolder() {
  const folder = await host.pickFolder();
  if (folder) openFolder(folder);
}
$('open-recent').addEventListener('click', showPicker);
$('open-folder').addEventListener('click', pickFolder);

// ---------- keyboard ----------

const focusedView = () => views.get(activeTab(focusedPane()).id);
async function paste() {
  const text = await host.readClipboard();
  if (text) focusedView().term?.paste(text);
}
const withShift = {
  KeyT: newTab,
  KeyW: () => closeTab(activeTab(focusedPane()).id),
  KeyD: () => split('row'),
  KeyE: () => split('column'),
  KeyO: showPicker,
  KeyN: pickFolder,
  KeyB: () => document.body.classList.toggle('no-sidebar'),
  KeyV: paste,
  KeyC: () => { const text = focusedView().term?.getSelection() || String(getSelection()); if (text) host.writeClipboard(text); },
};

window.addEventListener('keydown', (event) => {
  if ($('picker').open) return;
  const run = (action) => {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat || action.repeats) action();
  };
  const repeating = (action) => Object.assign(action, { repeats: true });
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
  const plainMod = mod(event) && !event.altKey && !event.shiftKey;

  if (digit && plainMod) {
    return run(() => { const tab = focusedPane().tabs[digit - 1]; if (tab) activate(tab.id); });
  }
  const workspaceKey = isMac ? event.ctrlKey && !event.metaKey : event.altKey && !event.ctrlKey;
  if (digit && workspaceKey && !event.shiftKey) return run(() => selectWorkspace(workspaces[digit - 1]));

  if (mod(event) && !event.altKey) {
    if (event.code === 'Equal' || event.code === 'NumpadAdd') return run(repeating(() => setZoom(zoom + 1)));
    if (event.code === 'Minus' || event.code === 'NumpadSubtract') return run(repeating(() => setZoom(zoom - 1)));
    if (event.code === 'Digit0' || event.code === 'Numpad0') return run(() => setZoom(0));
    if (event.shiftKey && withShift[event.code]) return run(withShift[event.code]);
  }
  if (mod(event) && event.altKey && event.key.startsWith('Arrow')) {
    return run(() => movePaneFocus(event.key.slice(5).toLowerCase()));
  }

  const term = focusedView()?.term;
  if (!term || !term.textarea?.matches(':focus')) return;
  if (plainMod && event.code === 'KeyV') return run(paste);
  if (plainMod && event.code === 'KeyC' && term.hasSelection()) {
    return run(() => { host.writeClipboard(term.getSelection()); term.clearSelection(); });
  }
  // Coding agents read this as "new line" instead of "send".
  if (event.key === 'Enter' && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
    return run(repeating(() => host.write(activeTab(focusedPane()).id, '\x1b\r')));
  }
}, true);

// ---------- start ----------

host.onData((id, data) => views.get(id)?.term.write(data));
host.onExit((id) => {
  const view = views.get(id);
  if (!view) return;
  // A shell that dies at once is a problem worth reading, not a finished tab.
  if (Date.now() - view.started < 1500) {
    view.ended = true;
    view.term.writeln('\r\nThe shell exited. Press any key to close this tab.');
  } else {
    closeTab(id);
  }
});
host.onMarkdownChanged((id) => views.get(id)?.load());
host.onFocusTab(activate);
if (platform !== 'win32') {
  setInterval(async () => {
    const tab = activeTab(focusedPane());
    if (tab.file || !document.hasFocus()) return;
    const cwd = await host.cwd(tab.id);
    if (cwd && cwd !== tab.cwd) { tab.cwd = cwd; save(); }
  }, 4000);
}

workspaces = session?.workspaces || [];
applyZoom();
if (workspaces.length) selectWorkspace(workspaces.find((w) => w.id === session.current) || workspaces[0]);
else openFolder(home);
document.body.dataset.ready = 'true';
if (new URLSearchParams(location.search).has('test')) window.testViews = views;
