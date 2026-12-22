import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import './style.css';
import { icon } from './icons.js';
import { markdownLinkProvider } from './links.js';
import { renderMarkdown } from './markdown.js';

const { host } = window;
const $ = (id) => document.getElementById(id);
const BASE_FONT = 13;
const { platform, windowsBuild, home, session, zoom: savedZoom } = await host.init();
const isMac = platform === 'darwin';
document.body.classList.toggle('mac', isMac);
$('header').prepend(icon('folder'));
// Terminals measure their cells once, so the font has to be ready first.
await Promise.all(['400', '700'].map((weight) => document.fonts.load(`${weight} 13px "JetBrains Mono"`)));
const uid = () => crypto.randomUUID();
const baseName = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;
const tilde = (p) => (p.startsWith(home) ? `~${p.slice(home.length)}` : p);
const shortPath = (p) => {
  const parts = tilde(p).split(/[\\/]/);
  return parts.length > 4 ? `…/${parts.slice(-3).join('/')}` : tilde(p);
};
// What a shell calls itself says nothing; its folder does.
const shellTitle = /^(|Terminal|(Administrator: )?(Windows )?PowerShell.*|.*\.exe|MINGW\d*:.*|[^\s@]+@[^\s:]+:.*)$/i;
const titleOf = (tab) => (tab.file || !shellTitle.test(tab.title || '') ? tab.title : shortPath(tab.cwd || home));
/** "Mod+Shift+T" as this system writes it. */
const keyName = (keys) => (isMac
  ? keys.replace(/\+(?=.)/g, '').replace('Mod', '⌘').replace('Shift', '⇧').replace('Alt', '⌥').replace('Ctrl', '⌃').replace('Right', '→')
  : keys.replace('Mod', 'Ctrl').replace('Right', '→'));
const mod = (event) => (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
const linkClick = (event) => event.ctrlKey || event.metaKey;
/** Whether a mouse release ends a click, not a drag that selects text. */
const isClick = (event) => Math.hypot(event.clientX - pressedAt.x, event.clientY - pressedAt.y) < 4;
let pressedAt = { x: 0, y: 0 };
window.addEventListener('mousedown', (event) => { pressedAt = { x: event.clientX, y: event.clientY }; }, true);

// A workspace holds a tree of splits; its leaves are panes with tabs.
let workspaces = [];
let current = null;
// Workspaces shown side by side: a tree of splits with { workspace: id } leaves.
// It shows while one of them is selected; any other workspace shows alone.
let beside = null;
let zoom = savedZoom || 0;
const views = new Map(); // tab id -> { element, show, hide, focus, dispose, ... }

const panesOf = (node) => (node.split ? [...panesOf(node.a), ...panesOf(node.b)] : [node]);
const focusedPane = () => panesOf(current.root).find((p) => p.id === current.pane) || panesOf(current.root)[0];
const activeTab = (pane) => pane.tabs.find((t) => t.id === pane.active) || pane.tabs[0];

const idsOf = (node) => (node.split ? [...idsOf(node.a), ...idsOf(node.b)] : [node.workspace]);
const shown = () => (beside && idsOf(beside).includes(current.id) ? idsOf(beside).map((id) => workspaces.find((w) => w.id === id)) : [current]);
const ownerOf = (paneId) => workspaces.find((w) => panesOf(w.root).some((p) => p.id === paneId));
/** The tree without the leaves `drop` picks, or null when nothing is left. */
function without(node, drop) {
  if (!node.split) return drop(node) ? null : node;
  node.a = without(node.a, drop);
  node.b = without(node.b, drop);
  return node.a && node.b ? node : node.a || node.b;
}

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
  // The Mac app's default theme, Apple System Colors.
  background: '#1e1e1e', foreground: '#ffffff', cursor: '#98989d', cursorAccent: '#ffffff', selectionBackground: '#3f638b', selectionForeground: '#ffffff',
  black: '#1a1a1a', red: '#cc372e', green: '#26a439', yellow: '#cdac08', blue: '#0869cb', magenta: '#9647bf', cyan: '#479ec2', white: '#98989d',
  brightBlack: '#464646', brightRed: '#ff453a', brightGreen: '#32d74b', brightYellow: '#ffd60a', brightBlue: '#0a84ff', brightMagenta: '#bf5af2', brightCyan: '#76d6ff', brightWhite: '#ffffff',
};

function createTerminalView(tab) {
  const element = document.createElement('div');
  element.className = 'term';
  const term = new Terminal({
    allowProposedApi: true,
    cursorBlink: true,
    fontFamily: '"JetBrains Mono", "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace',
    fontSize: BASE_FONT + zoom,
    scrollback: 10000,
    theme: THEME,
    macOptionIsMeta: true,
    ...(platform === 'win32' && { windowsPty: { backend: 'conpty', buildNumber: windowsBuild } }),
    linkHandler: {
      allowNonHttpProtocols: true,
      // A file opens on a click; a web link needs Ctrl, as anywhere in a terminal.
      activate: (event, uri) => {
        if (linkClick(event) || (/^file:/i.test(uri) && isClick(event))) openLink(uri, { terminal: tab.id });
      },
    },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  const search = new SearchAddon();
  term.loadAddon(search);
  term.loadAddon(new WebLinksAddon((event, uri) => { if (linkClick(event)) host.openUrl(uri); }));
  term.registerLinkProvider(markdownLinkProvider(
    term,
    (text) => host.resolveMarkdown(text, { terminal: tab.id }),
    (file, event) => { if (isClick(event)) openMarkdown(file, tab.id); },
  ));

  const view = { element, term, search, started: 0, webgl: null };
  const setCwd = (cwd) => {
    if (!cwd || cwd === tab.cwd) return;
    tab.cwd = cwd;
    host.reportCwd(tab.id, cwd);
    drawChrome();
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
    if (tab.title === title) return;
    tab.title = title;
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
  const source = el('pre', { className: 'source', hidden: true });
  element.append(article, source);
  const toggleSource = () => {
    source.hidden = !source.hidden;
    article.hidden = !source.hidden;
    element.scrollTop = 0;
    element.focus();
  };
  const viewer = el('div', { className: 'viewer' }, el('div', { className: 'viewer-bar' },
    el('span', { textContent: tilde(tab.file), title: tab.file }),
    tool('code', 'Show or hide the source', toggleSource, 'Mod+Shift+V'),
    tool('reload', 'Reload', () => load()),
    tool('copy', 'Copy the Markdown', async () => host.writeClipboard(await host.readMarkdown(tab.file)))), element);
  const load = async () => {
    try {
      const text = await host.readMarkdown(tab.file);
      source.textContent = text;
      await renderMarkdown(article, tab.file, text);
    } catch {
      source.textContent = '';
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
    element: viewer, load, toggleSource,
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

function addWorkspace(folder) {
  const root = newPane(folder);
  const workspace = { id: uid(), folder, name: folder === home ? 'Home' : baseName(folder), root, pane: root.id };
  workspaces.push(workspace);
  normalize();
  host.addRecent(folder);
  return workspace;
}

function openFolder(folder) {
  selectWorkspace(workspaces.find((w) => w.folder === folder) || addWorkspace(folder));
}

/** Shows `workspace` to the right of the current one and selects it. */
function showBeside(workspace) {
  const base = shown().length > 1 ? without(beside, (leaf) => leaf.workspace === workspace.id) : { workspace: current.id };
  const place = (node) => {
    if (node.workspace === current.id) return { split: 'row', ratio: 0.5, a: node, b: { workspace: workspace.id } };
    if (node.split) { node.a = place(node.a); node.b = place(node.b); }
    return node;
  };
  beside = place(base);
  // Listed right after the one it is shown beside, so the two are linked.
  if (workspace.group === current.group && tierOf(workspace) === tierOf(current) && workspaces.indexOf(workspace) !== workspaces.indexOf(current) + 1) {
    workspaces = workspaces.filter((w) => w !== workspace);
    workspaces.splice(workspaces.indexOf(current) + 1, 0, workspace);
  }
  current = workspace;
  render();
  refreshBranches();
}
function showOnly() {
  beside = null;
  render();
}

function selectWorkspace(workspace) {
  if (!workspace) return;
  workspace.unreadMark = false;
  if (workspace === current) return focusPane(current.pane);
  current = workspace;
  render();
  refreshBranches();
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

/**
 * Closing a workspace's last tab leaves the workspace open with a new terminal,
 * as on the Mac; Close Workspace passes `keepWorkspace: false`.
 */
function closeTab(tabId, { keepWorkspace = true } = {}) {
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
    workspace.root = without(workspace.root, (leaf) => leaf === pane);
    if (workspace.root) {
      if (workspace.pane === pane.id) workspace.pane = panesOf(workspace.root)[0].id;
    } else if (keepWorkspace) {
      workspace.root = newPane(workspace.folder);
      workspace.pane = workspace.root.id;
    } else {
      const position = workspaces.indexOf(workspace);
      const next = shown().find((w) => w !== workspace);
      workspaces.splice(position, 1);
      if (beside) beside = without(beside, (leaf) => leaf.workspace === workspace.id);
      if (!beside?.split) beside = null;
      if (!workspaces.length) return openFolder(home);
      if (current === workspace) current = next || workspaces[Math.min(position, workspaces.length - 1)];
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
  const owner = ownerOf(id) || current;
  if (owner !== current || current.pane !== id) {
    current = owner;
    current.pane = id;
    drawChrome();
    save();
  }
  const tab = activeTab(focusedPane());
  if (tab.unread) { tab.unread = false; drawChrome(); }
  visit(tab.id);
  views.get(tab.id)?.focus();
}

// ---------- back and forward ----------

const visited = [];
let place = -1;
let travelling = false;
function visit(tabId) {
  if (travelling || visited[place] === tabId) return;
  visited.splice(place + 1, Infinity, tabId);
  if (visited.length > 100) visited.shift();
  place = visited.length - 1;
  drawToolbar();
}
const nextVisit = (step) => {
  for (let i = place + step; i >= 0 && i < visited.length; i += step) if (locate(visited[i]) && visited[i] !== visited[place]) return i;
  return -1;
};
function travel(step) {
  const to = nextVisit(step);
  if (to < 0) return;
  place = to;
  travelling = true;
  activate(visited[to]);
  travelling = false;
  drawToolbar();
}

// ---------- attention ----------

const tabsOf = (workspace) => panesOf(workspace.root).flatMap((pane) => pane.tabs);
const unreadTabs = () => workspaces.flatMap(tabsOf).filter((tab) => tab.unread);
const nextUnread = () => { const tab = unreadTabs()[0]; if (tab) activate(tab.id); };

function attention(tabId, body) {
  const found = locate(tabId);
  if (!found) return;
  const visible = shown().includes(found.workspace) && found.pane.active === tabId;
  if (visible && document.hasFocus()) return;
  found.tab.unread = true;
  found.tab.message = String(body).slice(0, 200);
  drawChrome();
  host.notify({ title: found.workspace.name, body: found.tab.message, id: tabId });
}
window.addEventListener('focus', () => focusPane(focusedPane().id));

// ---------- drawing ----------

function el(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

function tool(name, label, onclick, keys) {
  const button = el('button', { className: 'tool', title: keys ? `${label} (${keyName(keys)})` : label, ariaLabel: label, onclick }, icon(name));
  button.addEventListener('mousedown', (event) => event.preventDefault());
  return button;
}

function drawToolbar() {
  const unread = unreadTabs().length;
  const bell = tool('bell', unread ? 'Go to the latest alert' : 'No alerts', nextUnread, 'Mod+Shift+U');
  bell.id = 'bell';
  if (unread) bell.append(el('span', { className: 'badge', textContent: unread }));
  const back = tool('back', 'Back', () => travel(-1), 'Mod+[');
  const forward = tool('forward', 'Forward', () => travel(1), 'Mod+]');
  back.disabled = nextVisit(-1) < 0;
  forward.disabled = nextVisit(1) < 0;
  $('toolbar').replaceChildren(
    tool('sidebar', 'Show or hide the sidebar', toggleSidebar, 'Mod+Shift+B'), bell,
    tool('plus', 'Open a folder', showPicker), back, forward,
  );
  document.documentElement.style.setProperty('--toolbar', `${$('toolbar').offsetWidth}px`);
}
function toggleSidebar() {
  document.body.classList.toggle('no-sidebar');
  localStorage.sidebarHidden = document.body.classList.contains('no-sidebar') ? '1' : '';
}

function drawTabs(pane, bar) {
  bar.replaceChildren(...pane.tabs.map((tab, index) => {
    const title = titleOf(tab);
    const item = el('div', { className: `tab${tab.id === pane.active ? ' active' : ''}${tab.unread ? ' unread' : ''}`, title: tab.file || (tab.cwd ? `${title}\n${tab.cwd}` : title) });
    item.setAttribute('role', 'tab');
    item.setAttribute('aria-selected', String(tab.id === pane.active));
    const close = el('button', { className: 'close', ariaLabel: `Close ${title}` }, icon('close'));
    close.addEventListener('click', (event) => { event.stopPropagation(); closeTab(tab.id); });
    item.append(icon(tab.file || tab.subagent ? 'document' : 'tab'), el('span', { textContent: title }), close);
    if (index < 9) item.append(el('kbd', { textContent: index + 1 }));
    item.addEventListener('mousedown', (event) => {
      if (close.contains(event.target)) return;
      event.preventDefault();
      if (event.button === 1) closeTab(tab.id);
      else if (event.button === 0) activate(tab.id);
    });
    item.addEventListener('contextmenu', () => menu([
      ['Close Tab', () => closeTab(tab.id)],
      ['Close Other Tabs', () => pane.tabs.filter((t) => t !== tab).forEach((t) => closeTab(t.id)), pane.tabs.length > 1],
    ]));
    return item;
  }));
  bar.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---------- sidebar ----------
// Every workspace with the terminals running in it, what each agent is doing,
// and the subagents it started, as in the Mac app's sidebar (kunal/sidebars/atc.js).
//
//   my project                      2
//   main  ~/my project
//   [robot] Fix the login bug       2m 10s
//      Working · 2 subagents
//      └ Read the auth code       34s
//   >_ npm run dev

let renaming = null;
let groups = [];
const groupById = (id) => groups.find((g) => g.id === id);
// Workspaces whose terminals and agents are folded away, and when you last
// arrived in one: a click that switches workspace must not fold it too.
const folded = new Set();
let arrivedAt = 0;
// The terminal last clicked in the sidebar, which Ctrl+Delete (Cmd+Delete on
// the Mac) closes until the next key or click.
let picked = null;
// Ctrl-click (Cmd-click on the Mac) and Shift-click pick several workspaces
// for the menu's group, copy and close.
const multi = new Set();
let lastClicked = null;
// What the agent in each terminal is doing: tab id -> status from ~/.claude.
let agents = new Map();

const STATUS = {
  needs_input: { color: '#ff453a', label: 'Needs you' },
  working: { color: '#ff9f0a', label: 'Working' },
  idle: { color: '#32d74b', label: 'Done' },
};
const runningOf = (agent) => agent.children.filter((c) => c.running).length;
// An agent whose subagents are still going is not done yet.
const stateOf = (agent) => (agent.status === 'idle' && runningOf(agent) ? 'working' : agent.status);
const MAX_SUBAGENTS = 6;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
const cleanTitle = (title) => String(title ?? '').replace(/^[^\p{L}\p{N}~/.…]+/u, '').trim();
// Agents name the terminal after their task; until then, use the chat's name.
function taskOf(tab, agent) {
  const title = cleanTitle(tab.title);
  const generic = !title || shellTitle.test(title) || /^(claude( code)?|codex|terminal|zsh|bash|fish|pwsh|powershell)$/i.test(title) || /^[~/…]/.test(title);
  return generic ? agent.name || 'Claude' : title;
}
const isViewer = (tab) => Boolean(tab.subagent);

const tierOf = (w) => ((w.group ? groupById(w.group)?.pinned : w.pinned) ? 0 : 1);
/** Keeps pinned workspaces first and each group together, which Alt+1-9 follows. */
function normalize() {
  for (const w of workspaces) if (w.group && !groupById(w.group)) w.group = null;
  groups = groups.filter((g) => workspaces.some((w) => w.group === g.id));
  const order = [];
  for (const tier of [0, 1]) {
    for (const w of workspaces) {
      if (tierOf(w) !== tier || order.includes(w)) continue;
      order.push(...(w.group ? workspaces.filter((x) => x.group === w.group) : [w]));
    }
  }
  workspaces = order;
}

/** The rows of the list: group headers, and workspaces outside folded groups. */
function entries() {
  const list = [];
  const seen = new Set();
  for (const w of workspaces) {
    if (!w.group) { list.push({ kind: 'ws', w }); continue; }
    if (seen.has(w.group)) continue;
    seen.add(w.group);
    const g = groupById(w.group);
    list.push({ kind: 'group', g });
    if (!g.collapsed) for (const m of workspaces.filter((x) => x.group === g.id)) list.push({ kind: 'ws', w: m });
  }
  return list;
}
const visibleWorkspaces = () => entries().filter((e) => e.kind === 'ws').map((e) => e.w);
/** The workspaces a menu acts on: the picked ones when this is one of them. */
const bulk = (w) => (multi.has(w.id) ? workspaces.filter((x) => multi.has(x.id)) : [w]);
/** Its number while shown side by side, as on its title bar. */
const splitNumber = (w) => (shown().length > 1 ? idsOf(beside).indexOf(w.id) + 1 : 0);

/** The lines under a workspace: each terminal, then its agent's subagents. */
function linesOf(w) {
  const panes = panesOf(w.root);
  let tabs = panes.flatMap((pane) => pane.tabs).filter((tab) => !isViewer(tab));
  // Terminals on screen side by side are listed together, where the first was.
  const linked = panes.length > 1 ? panes.map(activeTab).filter((tab) => !isViewer(tab)) : [];
  if (linked.length > 1) {
    const at = tabs.indexOf(linked[0]);
    const rest = tabs.filter((tab) => !linked.includes(tab));
    tabs = [...rest.slice(0, at), ...linked, ...rest.slice(at)];
  }
  const live = tabs.filter((tab) => agents.has(tab.id));
  // A lone shell says nothing the workspace's own row doesn't.
  if (tabs.length < 2 && !live.length) return [];
  const lines = [];
  for (const tab of tabs) {
    const place = linked.length > 1 ? linked.indexOf(tab) : -1;
    const link = place < 0 ? '' : place === 0 ? 'start' : place === linked.length - 1 ? 'end' : 'middle';
    const through = link === 'start' || link === 'middle' ? 'through' : '';
    const agent = agents.get(tab.id);
    lines.push({ kind: agent ? 'agent' : 'terminal', tab, agent, link });
    if (!agent) continue;
    const children = [...agent.children].sort((a, b) => (a.running === b.running ? a.started - b.started : a.running ? -1 : 1));
    for (const child of children.slice(0, MAX_SUBAGENTS)) lines.push({ kind: 'child', tab, agent, child, link: through });
    if (children.length > MAX_SUBAGENTS) lines.push({ kind: 'more', tab, more: children.length - MAX_SUBAGENTS, link: through });
  }
  return lines;
}
// An alert shows on its terminal's line; on the workspace when that line is
// folded away, or when no line has it.
function alertsOf(w) {
  const lines = linesOf(w);
  const listed = lines.filter((l) => (l.kind === 'agent' || l.kind === 'terminal') && l.tab.unread).length;
  if (listed) return folded.has(w.id) ? listed : 0;
  return tabsOf(w).filter((tab) => tab.unread).length || (w.unreadMark ? 1 : 0);
}

// The "bot" icon from Lucide (lucide.dev, ISC license), as on the Mac.
function robot(color) {
  const holder = document.createElement('template');
  holder.innerHTML = `<svg class="robot" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2M20 14h2M15 13v2M9 13v2"/></svg>`;
  return holder.content.firstChild;
}
const badge = (n, className = 'badge') => el('span', { className, textContent: String(n) });

function drawLine(w, line) {
  const { tab } = line;
  const focused = w === current && tab.id === activeTab(focusedPane()).id;
  const row = el('div', { className: `line ${line.kind}${focused && line.kind !== 'child' ? ' active' : ''}${line.link ? ` link-${line.link}` : ''}` });
  row.dataset.workspace = w.id;
  if (line.kind === 'agent') {
    const state = stateOf(line.agent);
    const running = runningOf(line.agent);
    const head = el('div', { className: 'task' }, el('span', { textContent: taskOf(tab, line.agent) }));
    if (tab.unread) head.append(badge(1));
    const status = el('span', { className: `status ${line.agent.status}`, textContent: STATUS[state].label + (running ? ` · ${plural(running, 'subagent')}` : '') });
    const time = el('span', { className: 'time' });
    if (line.agent.since) time.dataset.since = line.agent.since;
    row.append(robot(STATUS[state].color), el('div', { className: 'text' }, head, el('div', { className: 'state' }, status, time)));
    row.title = `${STATUS[state].label}: ${taskOf(tab, line.agent)}`;
  } else if (line.kind === 'terminal') {
    row.append(icon(tab.file ? 'document' : 'terminal'), el('span', { className: 'title', textContent: titleOf(tab) }));
    if (tab.unread) row.append(badge(1));
    row.title = tab.file || tab.cwd || '';
  } else if (line.kind === 'child') {
    const { child } = line;
    const viewing = tabsOf(w).some((t) => t.subagent?.file === child.file && t.id === activeTab(focusedPane()).id);
    row.classList.toggle('active', w === current && viewing);
    row.classList.toggle('running', child.running);
    const time = el('span', { className: 'time', textContent: child.running ? '' : 'done' });
    if (child.running) time.dataset.since = child.started;
    row.append(el('span', { className: 'corner', textContent: '└' }), el('span', { className: 'mark', textContent: child.running ? '⑂' : '✓' }),
      el('span', { className: 'title', textContent: child.label }), time);
    row.title = `${child.label}: ${child.running ? 'running' : 'done'}. Click to follow it.`;
  } else {
    row.append(el('span', { className: 'title', textContent: `+${line.more} more` }));
  }
  row.addEventListener('mousedown', (event) => { if (event.button === 0) event.preventDefault(); });
  row.addEventListener('click', (event) => {
    event.stopPropagation();
    multi.clear();
    if (line.kind === 'child') return openSubagent(w, line);
    activate(tab.id);
    picked = tab.id;
  });
  row.addEventListener('contextmenu', (event) => {
    event.stopPropagation();
    menu([['Close Tab', () => closeTab(tab.id)]]);
  });
  return row;
}

/** Opens a tab beside the agent that follows a subagent's record. */
function openSubagent(w, line) {
  const open = tabsOf(w).find((t) => t.subagent?.file === line.child.file);
  if (open) return activate(open.id);
  const found = locate(line.tab.id);
  if (!found) return;
  const tab = { id: uid(), title: `↳ ${line.child.label}`, subagent: { file: line.child.file, label: line.child.label } };
  found.pane.tabs.splice(found.pane.tabs.indexOf(line.tab) + 1, 0, tab);
  activate(tab.id);
}

function nameEditor(value, label, done) {
  const input = el('input', { value, ariaLabel: label });
  let finished = false;
  const finish = (keep) => {
    if (finished) return;
    finished = true;
    renaming = null;
    done(keep ? input.value.trim() : null);
    input.remove();
    drawChrome();
    save();
    focusPane(current.pane);
  };
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') finish(true);
    if (event.key === 'Escape') finish(false);
  });
  requestAnimationFrame(() => { input.focus(); input.select(); });
  return input;
}

function drawWorkspaceRow(w, index) {
  const lines = linesOf(w);
  const on = w === current;
  const chevron = el('span', { className: `chevron${lines.length ? '' : ' none'}${folded.has(w.id) ? '' : ' open'}`, textContent: '›' });
  const name = el('div', { className: 'name' }, chevron);
  const number = splitNumber(w);
  if (number) name.append(el('span', { className: 'split-number', textContent: String(number) }));
  if (renaming === w) {
    name.append(nameEditor(w.name, 'Workspace name', (value) => { if (value !== null) w.name = value || baseName(w.folder); }));
  } else {
    name.append(el('b', { textContent: w.name }));
  }
  const alerts = alertsOf(w);
  const corner = el('span', { className: 'corner' });
  if (alerts) corner.append(badge(alerts));
  else if (w.pinned) corner.append(el('span', { className: 'pin', textContent: '📌', title: 'Pinned' }));
  const close = el('button', { className: 'close', title: 'Close workspace', ariaLabel: `Close ${w.name}` }, icon('close'));
  const item = el('div', { className: `workspace${on ? ' active' : ''}${multi.has(w.id) ? ' multi' : ''}`, title: w.folder },
    name, el('small', { className: 'path', textContent: [w.branch, tilde(w.folder)].filter(Boolean).join('  ') }), corner, close);
  if (index < 9) item.append(el('kbd', { textContent: index + 1 }));
  item.dataset.workspace = w.id;
  item.draggable = renaming !== w;
  item.setAttribute('role', 'option');
  item.setAttribute('aria-selected', String(on));
  close.addEventListener('click', (event) => { event.stopPropagation(); closeWorkspace(w); });
  chevron.addEventListener('click', (event) => {
    if (!lines.length) return;
    event.stopPropagation();
    toggleFold(w);
  });
  item.addEventListener('click', (event) => {
    if (event.target.tagName === 'INPUT') return;
    if (mod(event) || (event.shiftKey && lastClicked)) return pickRows(w, event.shiftKey);
    multi.clear();
    lastClicked = w.id;
    // Clicking the workspace you're in folds its list; clicking another goes there.
    if (!on) arrivedAt = Date.now();
    else if (lines.length && Date.now() - arrivedAt > 500 && event.detail === 1) toggleFold(w);
    selectWorkspace(w);
    drawWorkspaces();
  });
  item.addEventListener('dblclick', (event) => { if (!mod(event) && !event.shiftKey) rename(w); });
  item.addEventListener('contextmenu', () => workspaceMenu(w));
  return [item, ...(folded.has(w.id) ? [] : lines.map((line) => drawLine(w, line)))];
}
function toggleFold(w) {
  if (folded.has(w.id)) folded.delete(w.id); else folded.add(w.id);
  drawWorkspaces();
}
function pickRows(w, range) {
  if (range) {
    const order = visibleWorkspaces().map((x) => x.id);
    const [a, b] = [order.indexOf(lastClicked), order.indexOf(w.id)].sort((x, y) => x - y);
    if (a >= 0) for (const id of order.slice(a, b + 1)) multi.add(id);
  } else {
    // The workspace you're in counts as picked when you start picking.
    if (!multi.size && current && current !== w) multi.add(current.id);
    if (multi.has(w.id)) multi.delete(w.id); else multi.add(w.id);
  }
  lastClicked = w.id;
  drawWorkspaces();
}

function drawGroupHeader(g) {
  const members = workspaces.filter((w) => w.group === g.id);
  const on = members.includes(current);
  const chevron = el('span', { className: `chevron${g.collapsed ? '' : ' open'}`, textContent: '›' });
  const header = el('div', { className: `group${on && g.collapsed ? ' active' : ''}` }, chevron);
  if (renaming === g) {
    header.append(nameEditor(g.name, 'Group name', (value) => { if (value) g.name = value; }));
  } else {
    header.append(el('b', { textContent: g.name }), el('small', { textContent: String(members.length) }));
  }
  if (g.pinned) header.append(el('span', { className: 'pin', textContent: '📌', title: 'Pinned' }));
  header.dataset.group = g.id;
  header.draggable = renaming !== g;
  chevron.addEventListener('click', (event) => { event.stopPropagation(); toggleCollapse(g); });
  // Clicking the header goes to the group's first workspace.
  header.addEventListener('click', (event) => { if (event.target.tagName !== 'INPUT' && members[0]) selectWorkspace(members[0]); });
  header.addEventListener('dblclick', () => { renaming = g; drawWorkspaces(); });
  header.addEventListener('contextmenu', () => menu([
    ['Rename Group', () => { renaming = g; drawWorkspaces(); }],
    [g.collapsed ? 'Expand' : 'Collapse', () => toggleCollapse(g)],
    [g.pinned ? 'Unpin Group' : 'Pin Group', () => { g.pinned = !g.pinned; changedOrder(); }],
    null,
    ['Ungroup', () => { for (const w of members) w.group = null; changedOrder(); }],
    ['Delete Group', async () => {
      if (await host.confirm({ message: `Delete "${g.name}"?`, detail: `This closes its ${plural(members.length, 'workspace')}.`, ok: 'Delete' })) {
        for (const w of members) closeWorkspace(w);
      }
    }],
  ]));
  return header;
}
function toggleCollapse(g) {
  g.collapsed = !g.collapsed;
  drawWorkspaces();
  save();
}
function changedOrder() {
  normalize();
  drawChrome();
  save();
}

function workspaceMenu(w) {
  const ids = bulk(w);
  const many = ids.length > 1;
  const move = (step) => () => moveWorkspace(w, step);
  menu([
    [many ? `New Group from ${ids.length} Workspaces` : 'New Group with This', () => newGroup(ids)],
    null,
    ['Rename', () => rename(w)],
    [w.pinned ? 'Unpin' : 'Pin', () => { w.pinned = !w.pinned; changedOrder(); }, !w.group],
    [alertsOf(w) || tabsOf(w).some((t) => t.unread) ? 'Mark as Read' : 'Mark as Unread', () => {
      if (alertsOf(w) || tabsOf(w).some((t) => t.unread)) { w.unreadMark = false; for (const t of tabsOf(w)) t.unread = false; } else w.unreadMark = true;
      drawChrome();
    }],
    [many ? `Copy ${ids.length} Paths` : 'Copy Path', () => host.writeClipboard(ids.map((x) => x.folder).join('\n'))],
    null,
    ['Split Workspace…', () => { selectWorkspace(w); showBesidePicker(); }],
    ['Show Only This Workspace', () => { selectWorkspace(w); showOnly(); }, shown().length > 1],
    null,
    { label: 'Move', submenu: [['Move Up', move(-1)], ['Move Down', move(1)], ['Move to Top', move(-Infinity)]] },
    { label: 'Move to Group', submenu: groups.filter((g) => g.id !== w.group).map((g) => [g.name, () => { for (const x of ids) x.group = g.id; multi.clear(); changedOrder(); }]) },
    ['Remove from Group', () => { for (const x of ids) x.group = null; changedOrder(); }, ids.some((x) => x.group)],
    null,
    ['Close Others', () => { for (const x of workspaces.filter((x) => !ids.includes(x))) closeWorkspace(x); }, workspaces.length > ids.length],
    [many ? `Close ${ids.length} Workspaces` : 'Close', () => { multi.clear(); for (const x of ids) closeWorkspace(x); }],
  ]);
}
function newGroup(members) {
  const g = { id: uid(), name: 'New Group', collapsed: false, pinned: members.every((w) => tierOf(w) === 0) };
  groups.push(g);
  for (const w of members) w.group = g.id;
  multi.clear();
  changedOrder();
}

/**
 * Moves a workspace up or down past its neighbor: within its group, or past a
 * whole group or workspace outside one. -Infinity moves it to the top.
 */
function moveWorkspace(w, step) {
  if (w.group) {
    const members = workspaces.filter((x) => x.group === w.group);
    const at = members.indexOf(w);
    const to = step === -Infinity ? 0 : Math.max(0, Math.min(members.length - 1, at + step));
    members.splice(at, 1);
    members.splice(to, 0, w);
    const first = workspaces.indexOf(workspaces.find((x) => x.group === w.group));
    workspaces = workspaces.filter((x) => x.group !== w.group);
    workspaces.splice(first, 0, ...members);
    return changedOrder();
  }
  // Blocks are workspaces, or whole groups, of the same tier.
  const blocks = [];
  for (const x of workspaces) {
    if (tierOf(x) !== tierOf(w)) continue;
    const last = blocks.at(-1);
    if (x.group && last?.[0].group === x.group) last.push(x); else blocks.push([x]);
  }
  const at = blocks.findIndex((b) => b[0] === w);
  const to = step === -Infinity ? 0 : Math.max(0, Math.min(blocks.length - 1, at + step));
  const [mine] = blocks.splice(at, 1);
  blocks.splice(to, 0, mine);
  const others = workspaces.filter((x) => tierOf(x) !== tierOf(w));
  workspaces = tierOf(w) === 0 ? [...blocks.flat(), ...others] : [...others, ...blocks.flat()];
  changedOrder();
}

// Dragging a row moves it; dropping it among a group's workspaces adds it to the group.
let dragging = null;
function dropTarget(event) {
  const row = event.target.closest?.('.workspace, .group, .line');
  if (!row) return null;
  const box = row.getBoundingClientRect();
  const below = event.clientY > box.y + box.height / 2;
  if (row.classList.contains('group')) return { row, group: groupById(row.dataset.group), below };
  const w = workspaces.find((x) => x.id === row.dataset.workspace);
  // A line belongs to its workspace: drop below that workspace's last line.
  if (row.classList.contains('line')) {
    const rows = [...$('workspaces').querySelectorAll(`[data-workspace="${w.id}"]`)];
    return { row: rows.at(-1), w, below: true };
  }
  return { row, w, below };
}
function clearDropMarks() {
  for (const row of $('workspaces').querySelectorAll('.drop-above, .drop-below')) row.classList.remove('drop-above', 'drop-below');
}
$('workspaces').addEventListener('dragstart', (event) => {
  const row = event.target.closest('.workspace, .group');
  if (!row) return;
  const g = row.dataset.group && groupById(row.dataset.group);
  const w = workspaces.find((x) => x.id === row.dataset.workspace);
  dragging = g ? { group: g, moving: workspaces.filter((x) => x.group === g.id) } : { moving: bulk(w) };
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', g ? g.name : w.name);
});
$('workspaces').addEventListener('dragover', (event) => {
  if (!dragging) return;
  const target = dropTarget(event);
  clearDropMarks();
  if (!target || dragging.moving.includes(target.w)) return;
  event.preventDefault();
  target.row.classList.add(target.below ? 'drop-below' : 'drop-above');
});
$('workspaces').addEventListener('dragleave', (event) => { if (!$('workspaces').contains(event.relatedTarget)) clearDropMarks(); });
$('workspaces').addEventListener('dragend', () => { dragging = null; clearDropMarks(); drawWorkspaces(); });
$('workspaces').addEventListener('drop', (event) => {
  const target = dragging && dropTarget(event);
  clearDropMarks();
  if (!target || dragging.moving.includes(target.w)) return;
  event.preventDefault();
  const { moving, group } = dragging;
  dragging = null;
  dropRows(moving, group, target);
});
function dropRows(moving, group, target) {
  // Where they go: before or after a workspace, or around a group.
  let anchor; let after; let joins = null; let pinned;
  if (target.group) {
    const members = workspaces.filter((x) => x.group === target.group.id && !moving.includes(x));
    pinned = target.group.pinned;
    if (target.below && !target.group.collapsed && !group && members.length) {
      [anchor, after, joins] = [members[0], false, target.group.id];
    } else {
      [anchor, after] = target.below ? [members.at(-1), true] : [members[0], false];
    }
  } else {
    [anchor, after] = [target.w, target.below];
    pinned = tierOf(target.w) === 0;
    joins = target.w.group;
    // A group moves around a whole group, never into one.
    if (group && joins) {
      const members = workspaces.filter((x) => x.group === joins);
      anchor = after ? members.at(-1) : members[0];
      joins = null;
    }
  }
  if (!anchor) return;
  if (group) group.pinned = pinned;
  for (const w of moving) {
    if (!group) { w.group = joins; if (!joins) w.pinned = pinned; else delete w.pinned; }
  }
  const rest = workspaces.filter((x) => !moving.includes(x));
  rest.splice(rest.indexOf(anchor) + (after ? 1 : 0), 0, ...moving);
  workspaces = rest;
  multi.clear();
  changedOrder();
}

/** What the agents are doing: one line at the top. */
function summary() {
  const n = { needs_input: 0, working: 0, idle: 0, subagents: 0 };
  for (const agent of agents.values()) { n[stateOf(agent)] += 1; n.subagents += runningOf(agent); }
  const parts = [];
  if (n.needs_input) parts.push(`${n.needs_input} ${n.needs_input === 1 ? 'needs' : 'need'} you`);
  if (n.working) parts.push(`${n.working} working`);
  if (n.idle) parts.push(`${n.idle} done`);
  if (n.subagents) parts.push(plural(n.subagents, 'subagent'));
  $('summary').textContent = parts.join(' · ') || 'No agents running';
  $('summary').classList.toggle('needs', n.needs_input > 0);
}

function drawWorkspaces() {
  if (renaming && $('workspaces').querySelector('input')) return;
  if (dragging) return;
  summary();
  const rows = entries().flatMap((entry) => {
    if (entry.kind === 'group') return [drawGroupHeader(entry.g)];
    return drawWorkspaceRow(entry.w, workspaces.indexOf(entry.w));
  });
  // Workspaces shown side by side, next to each other in the list, are linked.
  const items = rows.filter((row) => row.classList.contains('workspace'));
  for (const [i, row] of items.entries()) {
    const w = workspaces.find((x) => x.id === row.dataset.workspace);
    const linkedTo = (other) => other && splitNumber(workspaces.find((x) => x.id === other.dataset.workspace));
    if (!splitNumber(w)) continue;
    const up = linkedTo(items[i - 1]) && rows.indexOf(items[i - 1]) < rows.indexOf(row);
    const down = linkedTo(items[i + 1]);
    if (up || down) row.classList.add(up && down ? 'joined-middle' : up ? 'joined-end' : 'joined-start');
  }
  $('workspaces').replaceChildren(...rows);
  tickTimes();
}
/** Updates the times without redrawing the list. */
function tickTimes() {
  for (const time of $('workspaces').querySelectorAll('[data-since]')) time.textContent = elapsed(Date.now() - Number(time.dataset.since));
}
function rename(target) {
  document.body.classList.remove('no-sidebar');
  if (target.group && groupById(target.group)?.collapsed) groupById(target.group).collapsed = false;
  renaming = target;
  drawWorkspaces();
}
function closeWorkspace(workspace) {
  multi.delete(workspace.id);
  for (const tab of tabsOf(workspace)) closeTab(tab.id, { keepWorkspace: false });
}

// Claude's status files are read once a second; the list redraws only when
// something it shows has changed.
let agentsKey = '';
async function refreshAgents() {
  const found = await host.agents().catch(() => ({}));
  const next = new Map(Object.entries(found).filter(([id]) => locate(id)));
  const key = JSON.stringify([...next].map(([id, a]) => [id, a.status, a.name, a.children.map((c) => [c.id, c.running])]));
  agents = next;
  if (key !== agentsKey) { agentsKey = key; drawWorkspaces(); } else tickTimes();
}

// ---------- subagent view ----------

/** A subagent's record as a readable conversation, kept up to date. q closes it. */
function createAgentView(tab) {
  const element = el('div', { className: 'agent-view', tabIndex: 0 });
  const body = el('div', { className: 'agent-log' });
  const status = el('span', { className: 'agent-status' });
  const viewer = el('div', { className: 'viewer' },
    el('div', { className: 'viewer-bar' }, el('span', { textContent: `↳ ${tab.subagent.label}` }), status), element);
  element.append(body);
  let shown = -1;
  let timer = null;
  const load = async () => {
    const record = await host.readAgent(tab.subagent.file);
    if (!record) { body.textContent = 'This subagent\'s record is gone.'; return; }
    status.textContent = record.finished ? 'Done' : 'Running';
    status.className = `agent-status${record.finished ? '' : ' running'}`;
    if (record.lines.length === shown) return;
    const atBottom = element.scrollTop + element.clientHeight >= element.scrollHeight - 30;
    body.replaceChildren(...record.lines.map((line) => {
      const text = line.kind === 'result' || line.kind === 'error' ? line.text.split('\n').slice(0, 6).join('\n') + (line.text.split('\n').length > 6 ? '\n…' : '') : line.text;
      return el('div', { className: `entry entry-${line.kind}`, textContent: (line.kind === 'tool' ? '⏺ ' : line.kind === 'user' ? '› ' : '') + text });
    }));
    shown = record.lines.length;
    if (atBottom) element.scrollTop = element.scrollHeight;
  };
  element.addEventListener('keydown', (event) => {
    if (event.key === 'q' && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); closeTab(tab.id); }
  });
  return {
    element: viewer,
    show() { load(); timer ??= setInterval(load, 1000); },
    hide() { clearInterval(timer); timer = null; },
    fit() {}, zoom() {},
    focus: () => element.focus(),
    dispose() { clearInterval(timer); timer = null; },
  };
}

/** Closes the terminal picked in the sidebar, asking first if something runs in it. */
async function closePicked() {
  const tab = picked && locate(picked)?.tab;
  picked = null;
  if (!tab) return;
  if (!tab.file && !shellTitle.test(tab.title || '')) {
    if (!await host.confirm({ message: `Close "${titleOf(tab)}"?`, detail: 'Something is still running in this terminal.', ok: 'Close' })) return;
  }
  closeTab(tab.id);
}

async function refreshBranches() {
  const before = workspaces.map((w) => w.branch).join('\n');
  await Promise.all(workspaces.map(async (w) => { w.branch = await host.branch(w.folder); }));
  if (workspaces.map((w) => w.branch).join('\n') !== before) drawWorkspaces();
}

/** Items are [label, action, enabled] or { label, submenu: [items] }; null draws a line. */
async function menu(items) {
  const wire = (list) => list.map((item) => (!item ? null : Array.isArray(item)
    ? { label: item[0], enabled: item[2] ?? true }
    : { label: item.label, enabled: item.enabled ?? true, submenu: wire(item.submenu) }));
  const chosen = await host.menu(wire(items));
  const path = Array.isArray(chosen) ? chosen : [chosen];
  if (path[0] < 0) return;
  let list = items;
  for (const index of path.slice(0, -1)) list = list[index].submenu;
  list[path.at(-1)]?.[1]();
}

function drawNode(node) {
  if (node.workspace) return drawNode(workspaces.find((w) => w.id === node.workspace).root);
  if (!node.split) {
    const bar = el('div', { className: 'tabs' });
    bar.setAttribute('role', 'tablist');
    const body = el('div', { className: 'body' });
    const enter = () => {
      const owner = ownerOf(node.id);
      if (owner === current && current.pane === node.id) return;
      current = owner;
      current.pane = node.id;
      drawChrome();
      save();
    };
    const inPane = (action) => () => { enter(); action(); };
    const tools = el('div', { className: 'tools' },
      tool('terminal', 'New terminal', inPane(newTab), 'Mod+Shift+T'),
      tool('columns', 'Split right', inPane(() => split('row')), 'Mod+Right'),
      tool('rows', 'Split down', inPane(() => split('column')), 'Mod+Shift+E'));
    const element = el('section', { className: 'pane' }, el('div', { className: 'bar' }, bar, tools), body);
    body.addEventListener('contextmenu', () => {
      const { term } = focusedView();
      const selected = term ? term.getSelection() : String(getSelection());
      menu([
        ['Copy', () => host.writeClipboard(selected), Boolean(selected)],
        ['Paste', paste, Boolean(term)],
        null,
        ['Split Right', () => split('row')],
        ['Split Down', () => split('column')],
        ['Split Workspace…', showBesidePicker],
        ...(shown().length > 1 ? [['Show Only This Workspace', showOnly]] : []),
        ['New Tab', newTab],
        null,
        ['Close Tab', () => closeTab(activeTab(focusedPane()).id)],
      ]);
    });
    element.dataset.id = node.id;
    element.addEventListener('mousedown', enter, true);
    const tab = activeTab(node);
    tab.unread = false;
    if (!views.has(tab.id)) views.set(tab.id, tab.file ? createMarkdownView(tab) : tab.subagent ? createAgentView(tab) : createTerminalView(tab));
    body.append(views.get(tab.id).element);
    return element;
  }
  const a = drawNode(node.a);
  const b = drawNode(node.b);
  const divider = el('div', { className: 'divider' });
  const element = el('div', { className: `split ${node.split}${idsOf(node)[0] ? ' workspaces' : ''}` }, a, divider, b);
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
  const onScreen = shown().flatMap((w) => panesOf(w.root));
  for (const element of document.querySelectorAll('.pane')) {
    const pane = onScreen.find((p) => p.id === element.dataset.id);
    if (!pane) continue;
    element.classList.toggle('focused', pane.id === current.pane);
    element.classList.toggle('alert', Boolean(activeTab(pane).unread));
    drawTabs(pane, element.querySelector('.tabs'));
  }
  drawWorkspaces();
  drawToolbar();
  const title = titleOf(activeTab(focusedPane()));
  $('title').textContent = title;
  document.title = `${title} - ATC`;
}

// The pane zoomed to fill the workspace, until it is toggled or focus moves on.
const zoomedPane = () => (shown().length === 1 && current.zoomed === current.pane && panesOf(current.root).length > 1
  ? focusedPane() : null);
function toggleSplitZoom() {
  current.zoomed = zoomedPane() ? null : current.pane;
  render();
}

function render() {
  if (current.zoomed !== current.pane) current.zoomed = null;
  $('stage').replaceChildren(drawNode(shown().length > 1 ? beside : zoomedPane() || current.root));
  $('stage').classList.toggle('zoomed', Boolean(zoomedPane()));
  drawChrome();
  const visible = new Set([...document.querySelectorAll('#stage .pane')]
    .map((element) => activeTab(panesOf(ownerOf(element.dataset.id).root).find((p) => p.id === element.dataset.id)).id));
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
      : { id: node.id, active: node.active, tabs: node.tabs.map(({ id, cwd, file, title, subagent }) => ({ id, cwd, file, subagent, title: file || subagent ? title : 'Terminal' })) });
    host.saveSession({ current: current.id, beside, groups, workspaces: workspaces.map((w) => ({ ...w, branch: undefined, zoomed: undefined, unreadMark: undefined, root: plain(w.root) })) });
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

// One list for folders and commands: { name, path, detail, run }. The first
// item shown of a `group` carries its label.
let listed = [];
let choices = [];
let selected = 0;
const matches = (text, query) => {
  let from = 0;
  for (const letter of query.toLowerCase().replace(/\s/g, '')) {
    from = text.toLowerCase().indexOf(letter, from) + 1;
    if (!from) return false;
  }
  return true;
};
function drawPicker() {
  const query = $('picker-input').value;
  const exact = (item) => (item.name.toLowerCase().includes(query.toLowerCase()) ? 0 : 1);
  choices = listed.filter((item) => item.always || matches(item.search, query))
    .sort((a, b) => (a.always ? 1 : 0) - (b.always ? 1 : 0) || exact(a) - exact(b));
  selected = Math.min(selected, Math.max(0, choices.length - 1));
  $('picker-list').replaceChildren(...(choices.length
    ? choices.map((item, index) => el('button', { className: index === selected ? 'selected' : '', onclick: () => choose(item) },
      el('span', { textContent: item.name }),
      ...(item.path ? [el('small', { className: 'path', textContent: item.path })] : []),
      el('small', { textContent: item.detail || (item.group && choices.find((c) => c.group === item.group) === item ? item.group : '') })))
    : [el('p', { textContent: 'Nothing matches.' })]));
  $('picker-list').querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
}
function openPicker(label, items) {
  listed = items;
  selected = 0;
  $('picker').setAttribute('aria-label', label);
  Object.assign($('picker-input'), { value: '', placeholder: label });
  drawPicker();
  if (!$('picker').open) $('picker').showModal();
}
const folderItem = (path) => ({ name: baseName(path), path: tilde(path), search: path, group: 'recently opened', run: () => openFolder(path) });
/** Open workspaces, then recent folders that are not open, like Cmd+P on the Mac. */
async function showQuickOpen() {
  const folders = (await host.recent()).filter((path) => !workspaces.some((w) => w.folder === path));
  openPicker('Search workspaces and recent folders', [
    ...workspaces.map((w) => ({ name: w.name, path: tilde(w.folder), detail: 'Workspace', search: `${w.name} ${w.folder}`, run: () => selectWorkspace(w) })),
    ...folders.map(folderItem),
  ]);
}
async function showPicker() {
  const folders = await host.recent();
  openPicker('Open a recent folder', [
    ...folders.map(folderItem),
    { name: 'Open another folder…', detail: keyName('Mod+Shift+O'), always: true, run: pickFolder },
  ]);
}
async function showBesidePicker() {
  const here = { name: 'New workspace here', path: tilde(current.folder), search: 'new workspace here', run: () => showBeside(addWorkspace(current.folder)) };
  const open = workspaces.filter((w) => !shown().includes(w));
  const folders = (await host.recent()).filter((path) => !workspaces.some((w) => w.folder === path));
  openPicker('Show a workspace beside this one', [
    here,
    ...open.map((w) => ({ name: w.name, path: tilde(w.folder), detail: 'Workspace', search: `${w.name} ${w.folder}`, run: () => showBeside(w) })),
    ...folders.map((path) => ({ ...folderItem(path), run: () => showBeside(addWorkspace(path)) })),
    { name: 'Choose another folder…', detail: '', always: true, run: async () => {
      const folder = await host.pickFolder();
      if (folder) showBeside(workspaces.find((w) => w.folder === folder && !shown().includes(w)) || addWorkspace(folder));
    } },
  ]);
}
function choose(item) {
  $('picker').close();
  item?.run();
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
$('picker').addEventListener('close', () => { if (!renaming) focusPane(current.pane); });
/** A new workspace in the current one's folder, like Cmd+N on the Mac. */
function newWorkspace() {
  selectWorkspace(addWorkspace(startFolder(focusedPane())));
}
function cycleTab(step) {
  const pane = focusedPane();
  const index = pane.tabs.indexOf(activeTab(pane));
  activate(pane.tabs[(index + step + pane.tabs.length) % pane.tabs.length].id);
}
function cycleWorkspace(step) {
  if (!workspaces.length) return;
  const index = workspaces.indexOf(current);
  selectWorkspace(workspaces[(index + step + workspaces.length) % workspaces.length]);
}
function clearTerminal() {
  focusedView()?.term?.clear();
}

// ---------- find ----------

const MATCHES = { matchBackground: '#4090f755', matchBorder: '#4090f7', matchOverviewRuler: '#4090f7',
  activeMatchBackground: '#f7c04088', activeMatchBorder: '#f7c040', activeMatchColorOverviewRuler: '#f7c040' };
let findListener = null;
function openFind() {
  const view = focusedView();
  if (!view?.search) return;
  $('find').hidden = false;
  const selection = view.term.getSelection();
  if (selection && !selection.includes('\n')) $('find-input').value = selection;
  $('find-input').select();
  $('find-input').focus();
  if ($('find-input').value) findStep(1, true);
}
function findStep(step, incremental = false) {
  const view = focusedView();
  const query = $('find-input').value;
  if (!view?.search) return;
  findListener?.dispose();
  findListener = view.search.onDidChangeResults(({ resultIndex, resultCount }) => {
    $('find-count').textContent = !query ? '' : resultCount ? `${resultIndex + 1} of ${resultCount}` : 'No results';
  });
  if (!query) { view.search.clearDecorations(); $('find-count').textContent = ''; return; }
  const options = { decorations: MATCHES, incremental };
  if (step > 0) view.search.findNext(query, options); else view.search.findPrevious(query, options);
}
function closeFind() {
  if ($('find').hidden) return;
  $('find').hidden = true;
  findListener?.dispose();
  findListener = null;
  for (const view of views.values()) view.search?.clearDecorations();
  focusPane(current.pane);
}
$('find-input').addEventListener('input', () => findStep(1, true));
$('find-input').addEventListener('keydown', (event) => {
  event.stopPropagation();
  if (event.key === 'Enter' || event.key === 'F3') { event.preventDefault(); findStep(event.shiftKey ? -1 : 1); }
  if (event.key === 'Escape') { event.preventDefault(); closeFind(); }
});
$('find-prev').addEventListener('click', () => findStep(-1));
$('find-next').addEventListener('click', () => findStep(1));
$('find-close').addEventListener('click', closeFind);
for (const id of ['find-prev', 'find-next', 'find-close']) $(id).addEventListener('mousedown', (event) => event.preventDefault());
async function pickFolder() {
  const folder = await host.pickFolder();
  if (folder) openFolder(folder);
}

const COMMANDS = [
  ['Go to Workspace or Recent Folder…', 'Mod+P', showQuickOpen],
  ['Open Recent Folder…', '', showPicker],
  ['Open Folder…', 'Mod+Shift+O', pickFolder],
  ['New Workspace', 'Mod+Shift+N', newWorkspace],
  ['New Tab', 'Mod+Shift+T', newTab],
  ['Next Tab', 'Mod+Shift+]', () => cycleTab(1)],
  ['Previous Tab', 'Mod+Shift+[', () => cycleTab(-1)],
  ['Close Tab', 'Mod+Shift+W', () => closeTab(activeTab(focusedPane()).id)],
  ['Split Right', 'Mod+Right', () => split('row')],
  ['Split Down', 'Mod+Shift+E', () => split('column')],
  ['Split Workspace…', '', showBesidePicker],
  ['Show Only This Workspace', '', showOnly],
  ['Next Workspace', isMac ? 'Mod+Ctrl+]' : 'Mod+Alt+]', () => cycleWorkspace(1)],
  ['Previous Workspace', isMac ? 'Mod+Ctrl+[' : 'Mod+Alt+[', () => cycleWorkspace(-1)],
  ['Rename Workspace…', 'Mod+Shift+R', () => rename(current)],
  ['Close Workspace', 'Mod+Alt+W', () => closeWorkspace(current)],
  ['Go to Latest Alert', 'Mod+Shift+U', nextUnread],
  ['Back', 'Mod+[', () => travel(-1)],
  ['Forward', 'Mod+]', () => travel(1)],
  ['Show or Hide Sidebar', 'Mod+Shift+B', toggleSidebar],
  ['Zoom In', 'Mod+=', () => setZoom(zoom + 1)],
  ['Zoom Out', 'Mod+-', () => setZoom(zoom - 1)],
  ['Reset Zoom', 'Mod+0', () => setZoom(0)],
  ['Clear Terminal', isMac ? 'Mod+K' : 'Mod+Shift+K', clearTerminal],
  ['Find…', 'Mod+Shift+F', openFind],
  ['Zoom Split', 'Mod+Shift+Enter', toggleSplitZoom],
];
const showCommands = () => openPicker('Run a command', COMMANDS.map(([name, keys, run]) => ({ name, detail: keyName(keys), search: name, run })));

// ---------- sidebar width ----------

const setSidebar = (width) => {
  const bounded = Math.min(480, Math.max(170, width));
  document.documentElement.style.setProperty('--sidebar', `${bounded}px`);
  return bounded;
};
if (Number(localStorage.sidebar)) setSidebar(Number(localStorage.sidebar));
document.body.classList.toggle('no-sidebar', localStorage.sidebarHidden === '1');
$('resizer').addEventListener('pointerdown', (down) => {
  $('resizer').setPointerCapture(down.pointerId);
  $('resizer').onpointermove = (event) => { localStorage.sidebar = setSidebar(event.clientX); };
  $('resizer').onpointerup = () => { $('resizer').onpointermove = null; };
});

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
  KeyO: pickFolder,
  KeyN: newWorkspace,
  KeyR: () => rename(current),
  KeyK: clearTerminal,
  KeyF: openFind,
  Enter: toggleSplitZoom,
  NumpadEnter: toggleSplitZoom,
  BracketLeft: () => cycleTab(-1),
  BracketRight: () => cycleTab(1),
  KeyB: toggleSidebar,
  KeyP: showCommands,
  KeyU: nextUnread,
  KeyV: paste,
  KeyC: () => { const text = focusedView().term?.getSelection() || String(getSelection()); if (text) host.writeClipboard(text); },
};

// Holding the key that switches tabs or workspaces shows their numbers.
let hintTimer;
const hideHints = () => { clearTimeout(hintTimer); document.body.classList.remove('hint-tabs', 'hint-workspaces'); };
window.addEventListener('keydown', (event) => {
  hideHints();
  const hint = { [isMac ? 'Meta' : 'Control']: 'hint-tabs', [isMac ? 'Control' : 'Alt']: 'hint-workspaces' }[event.key];
  if (hint) hintTimer = setTimeout(() => document.body.classList.add(hint), 400);
}, true);
window.addEventListener('keyup', hideHints, true);
window.addEventListener('blur', hideHints);

// The physical key, as `event.code` names it. Keys sent without a scan code (by
// key remappers, remote desktop and some virtual machines) have no code, so
// those fall back to the character, as typed on a US layout.
const CODES = { '[': 'BracketLeft', '{': 'BracketLeft', ']': 'BracketRight', '}': 'BracketRight',
  '=': 'Equal', '+': 'Equal', '-': 'Minus', '_': 'Minus' };
function codeOf(event) {
  if (event.code) return event.code;
  const { key } = event;
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return CODES[key] || key;
}
window.addEventListener('mousedown', () => { picked = null; }, true);
window.addEventListener('keydown', (event) => {
  if ($('picker').open || event.target.closest?.('#workspaces input, #find')) return;
  const code = codeOf(event);
  const pickedKey = isMac ? event.metaKey && code === 'Backspace' : event.ctrlKey && code === 'Delete';
  if (picked && pickedKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    event.stopPropagation();
    return closePicked();
  }
  if (!['Control', 'Meta', 'Shift', 'Alt'].includes(event.key)) picked = null;
  const run = (action) => {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat || action.repeats) action();
  };
  const repeating = (action) => Object.assign(action, { repeats: true });
  const digit = /^Digit([1-9])$/.exec(code)?.[1];
  const plainMod = mod(event) && !event.altKey && !event.shiftKey;

  if (digit && plainMod) {
    return run(() => { const tab = focusedPane().tabs[digit - 1]; if (tab) activate(tab.id); });
  }
  const workspaceKey = isMac ? event.ctrlKey && !event.metaKey : event.altKey && !event.ctrlKey;
  if (digit && workspaceKey && !event.shiftKey) return run(() => selectWorkspace(workspaces[digit - 1]));

  if (mod(event) && !event.altKey) {
    if (code === 'Equal' || code === 'NumpadAdd') return run(repeating(() => setZoom(zoom + 1)));
    if (code === 'Minus' || code === 'NumpadSubtract') return run(repeating(() => setZoom(zoom - 1)));
    if (code === 'Digit0' || code === 'Numpad0') return run(() => setZoom(0));
    // In a terminal this pastes; see `paste`.
    if (event.shiftKey && code === 'KeyV' && focusedView()?.toggleSource) return run(focusedView().toggleSource);
    if (event.shiftKey && withShift[code]) return run(withShift[code]);
  }
  // Ctrl+Tab / Ctrl+Shift+Tab cycle tabs on both platforms, as in the Mac app.
  if (code === 'Tab' && event.ctrlKey && !event.metaKey && !event.altKey) return run(() => cycleTab(event.shiftKey ? -1 : 1));
  // Mac Cmd+Ctrl+[ / ] (Ctrl+Alt on Windows) step through workspaces.
  const workspaceStep = isMac ? event.metaKey && event.ctrlKey : event.ctrlKey && event.altKey && !event.metaKey;
  if (workspaceStep && !event.shiftKey && code === 'BracketLeft') return run(() => cycleWorkspace(-1));
  if (workspaceStep && !event.shiftKey && code === 'BracketRight') return run(() => cycleWorkspace(1));
  if (plainMod && isMac && code === 'KeyK') return run(clearTerminal);
  if (mod(event) && event.altKey && !event.shiftKey && code === 'KeyW') return run(() => closeWorkspace(current));
  if (code === 'Escape' && !$('find').hidden) return run(closeFind);
  if (code === 'F3' && !$('find').hidden) return run(() => findStep(event.shiftKey ? -1 : 1));
  if (plainMod && code === 'ArrowRight') return run(() => split('row'));
  if (plainMod && code === 'KeyP') return run(showQuickOpen);
  if (plainMod && code === 'BracketLeft') return run(() => travel(-1));
  if (plainMod && code === 'BracketRight') return run(() => travel(1));
  if (mod(event) && event.altKey && event.key.startsWith('Arrow')) {
    return run(() => movePaneFocus(event.key.slice(5).toLowerCase()));
  }

  const term = focusedView()?.term;
  if (!term || !term.textarea?.matches(':focus')) return;
  if (plainMod && code === 'KeyV') return run(paste);
  if (plainMod && code === 'KeyC' && term.hasSelection()) {
    return run(() => { host.writeClipboard(term.getSelection()); term.clearSelection(); });
  }
  // Ctrl+Right splits, so Alt+arrows move by word, as Option does on the Mac.
  if (!isMac && event.altKey && !event.ctrlKey && !event.shiftKey && /^Arrow(Left|Right)$/.test(code)) {
    return run(repeating(() => host.write(activeTab(focusedPane()).id, code === 'ArrowRight' ? '\x1b[1;5C' : '\x1b[1;5D')));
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
    if (cwd && cwd !== tab.cwd) { tab.cwd = cwd; drawChrome(); save(); }
  }, 4000);
}

workspaces = session?.workspaces || [];
groups = session?.groups || [];
normalize();
if (session?.beside && idsOf(session.beside).every((id) => workspaces.some((w) => w.id === id))) beside = session.beside;
applyZoom();
if (workspaces.length) selectWorkspace(workspaces.find((w) => w.id === session.current) || workspaces[0]);
else openFolder(home);
refreshBranches();
setInterval(() => { if (document.hasFocus()) refreshBranches(); }, 3000);
refreshAgents();
setInterval(() => { if (!document.hidden) refreshAgents(); }, 1000);
document.body.dataset.ready = 'true';
if (new URLSearchParams(location.search).has('test')) window.testViews = views;
