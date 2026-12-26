import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { SerializeAddon } from '@xterm/addon-serialize';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import './style.css';
import { createAgentView } from './agent-view.js';
import { canvasOf, drawCanvas, scaleMouse, toggleCanvas } from './canvas.js';
import { nextStatus, onChecklistDone, openChecklist, setStatus, STATUSES, statusOf, summaryOf, todoOf } from './checklist.js';
import { answerCommands } from './control.js';
import { startCopyMode } from './copy-mode.js';
import { createDiffView } from './diff-view.js';
import { el, isMac, keyName, patch, tool as toolButton } from './dom.js';
import { createFileView } from './file-view.js';
import { icon } from './icons.js';
import { markdownLinkProvider } from './links.js';
import { createMarkdownView } from './markdown-view.js';
import { DEFAULT as DEFAULT_PROFILE, profileItems } from './profiles.js';
import { createRightSidebar, MODES } from './right-sidebar.js';
import AGENTS from '../bin/hook-agents.js';
import { openSettings } from './settings.js';
import { bindings, keysOf, nameOf } from './shortcuts.js';
import { createSleeper } from './sleep.js';
import { followTab } from './tab-drag.js';
import { capture, rebuild } from './templates.js';
import { plainLines, terminalSearch } from './terminal-search.js';
import { createTextBox } from './text-box.js';
import { createWebView, PAGE_KEYS, placePages } from './web-view.js';

const { host } = window;
const $ = (id) => document.getElementById(id);
const BASE_FONT = 13;
const { platform, windowsBuild, home, session, live, zoom: savedZoom, settings: savedSettings } = await host.init();
let settings = savedSettings;
const useSettings = (next) => { settings = next; sendPageKeys(); drawChrome(); };
host.onSettings(useSettings);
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
const isTerminal = (tab) => !tab.file && !tab.subagent && !tab.web && !tab.diff;
const labels = new Map(); // tab id -> what the agent that opened it calls its session
const titleOf = (tab) => tab.name || (tab.web ? `${labels.has(tab.id) ? `${labels.get(tab.id)} · ` : ''}${tab.title || 'New Tab'}` : !isTerminal(tab) || !shellTitle.test(tab.title || '') ? tab.title : shortPath(tab.cwd || home));
const iconOf = (tab) => (tab.web ? 'globe' : tab.diff ? 'diff' : 'document');
/** Whether an element is a field you type in, other than a terminal. */
const isField = (element) => Boolean(element?.isContentEditable || element?.matches?.('input, select, textarea:not(.xterm-helper-textarea)'));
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

// Terminals and pages in the right sidebar: a workspace that isn't in the list.
// It has no `root` while it is empty. `inDock` says it has the focus.
const dock = { id: 'dock', name: 'Dock', folder: home, root: null, pane: null };
let inDock = false;
const here = () => (inDock && dock.root ? dock : current);
const places = () => (dock.root ? [...workspaces, dock] : workspaces);
const panesOf = (node) => (node.split ? [...panesOf(node.a), ...panesOf(node.b)] : [node]);
const focusedPane = () => panesOf(here().root).find((p) => p.id === here().pane) || panesOf(here().root)[0];
const activeTab = (pane) => pane.tabs.find((t) => t.id === pane.active) || pane.tabs[0];

const idsOf = (node) => (node.split ? [...idsOf(node.a), ...idsOf(node.b)] : [node.workspace]);
const shown = () => (beside && idsOf(beside).includes(current.id) ? idsOf(beside).map((id) => workspaces.find((w) => w.id === id)) : [current]);
const ownerOf = (paneId) => places().find((w) => panesOf(w.root).some((p) => p.id === paneId));
/** The tree without the leaves `drop` picks, or null when nothing is left. */
function without(node, drop) {
  if (!node.split) return drop(node) ? null : node;
  node.a = without(node.a, drop);
  node.b = without(node.b, drop);
  return node.a && node.b ? node : node.a || node.b;
}

function locate(tabId) {
  for (const workspace of places()) {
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
  scrollbarSliderBackground: '#ffffff26', scrollbarSliderHoverBackground: '#ffffff40', scrollbarSliderActiveBackground: '#ffffff55', overviewRulerBorder: '#1e1e1e',
  background: '#1e1e1e', foreground: '#ffffff', cursor: '#98989d', cursorAccent: '#ffffff', selectionBackground: '#3f638b', selectionForeground: '#ffffff',
  black: '#1a1a1a', red: '#cc372e', green: '#26a439', yellow: '#cdac08', blue: '#0869cb', magenta: '#9647bf', cyan: '#479ec2', white: '#98989d',
  brightBlack: '#464646', brightRed: '#ff453a', brightGreen: '#32d74b', brightYellow: '#ffd60a', brightBlue: '#0a84ff', brightMagenta: '#bf5af2', brightCyan: '#76d6ff', brightWhite: '#ffffff',
};

// What a terminal showed comes back with it, as on the Mac.
const HISTORY_LINES = 4000;
const HISTORY_LENGTH = 400000;
const restored = new Set(); // terminals from the last session, not started yet

/** Starts a tab's shell, under what it showed before, and resumes the chat it had. */
async function startShell(tab, term) {
  const past = tab.history ?? (restored.has(tab.id) ? await host.readHistory(tab.id) : '');
  restored.delete(tab.id);
  delete tab.history;
  if (past) {
    await new Promise((done) => { term.write(`${past}\x1b[0m`, done); });
    // Scroll it up, out of the way of a new shell that clears the screen.
    const lines = term.buffer.active.cursorY + 1;
    term.write(`\x1b[${term.rows};1H${'\n'.repeat(lines)}\x1b[H`);
  }
  const { run } = tab;
  delete tab.run;
  const chat = (settings.resumeChats || tab.asleep) && /^[\w-]+$/.test(tab.chat?.id || '') ? tab.chat : null;
  if (tab.asleep) { delete tab.asleep; drawChromeSoon(); setTimeout(() => { if (locate(tab.id) && !agents.has(tab.id)) attention(tab.id, 'The agent did not come back'); }, 90000); }
  await host.createTerminal({ id: tab.id, workspace: locate(tab.id)?.workspace.id, cwd: chat?.cwd || tab.cwd, cols: term.cols, rows: term.rows,
    run: run || (chat && resumeCommand(chat)) });
}
/** What goes on with a chat, or with a copy of it. */
function resumeCommand({ id, agent }, copy) {
  if (agent === 'Codex') return `codex ${copy ? 'fork' : 'resume'} ${id}`;
  if (!agent || agent === 'Claude') return `claude --resume ${id}${copy ? ' --fork-session' : ''}`;
  const other = agentNamed(agent);
  return (copy ? other?.fork : other?.resume)?.(id);
}
const agentNamed = (name) => Object.values(AGENTS).find((each) => each.name === name);
/** Not every agent can go on with a copy of a chat. */
const canFork = ({ agent }) => !agent || agent === 'Claude' || agent === 'Codex' || Boolean(agentNamed(agent)?.fork);

/** A workspace can make its terminals' text larger or smaller than the rest. */
const fontOf = (tab) => Math.max(6, BASE_FONT + zoom + (locate(tab.id)?.workspace.textSize || 0));

function createTerminalView(tab) {
  const holder = el('div', { className: 'term' });
  const element = el('div', { className: 'term-view' }, holder);
  const term = new Terminal({
    allowProposedApi: true,
    cursorBlink: true,
    fontFamily: '"JetBrains Mono", "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace',
    fontSize: fontOf(tab),
    scrollback: 10000,
    overviewRuler: { width: 8 },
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
  const serializer = new SerializeAddon();
  term.loadAddon(serializer);
  term.loadAddon(new WebLinksAddon((event, uri) => { if (linkClick(event)) openAddress(uri, tab.id); }));
  term.registerLinkProvider(markdownLinkProvider(
    term,
    (text) => host.resolveMarkdown(text, { terminal: tab.id }),
    (file, event) => { if (isClick(event)) openMarkdown(file, tab.id); },
  ));

  // `prompted`: this shell reports its prompts; `busy`: a command runs since the last one.
  const view = { element, term, search, started: 0, webgl: null, prompted: false, busy: false, changed: false };
  view.history = () => serializer.serialize({ scrollback: HISTORY_LINES, excludeAltBuffer: true, excludeModes: true }).slice(-HISTORY_LENGTH);
  const setCwd = (cwd) => {
    if (!cwd || cwd === tab.cwd) return;
    tab.cwd = cwd;
    host.reportCwd(tab.id, cwd);
    drawChromeSoon();
    save();
  };
  term.parser.registerOscHandler(7, (data) => {
    try { setCwd(decodeURIComponent(new URL(data).pathname).replace(/^\/([A-Za-z]:)/, '$1')); } catch { /* malformed */ }
    return true;
  });
  term.parser.registerOscHandler(9, (data) => {
    if (data.startsWith('9;')) {
      view.prompted = true;
      view.busy = false;
      host.agentOver(tab.id);
      view.prompts = [...(view.prompts || []).filter((mark) => !mark.isDisposed), term.registerMarker(0)].filter(Boolean).slice(-1000);
      setCwd(data.slice(2).replace(/^"|"$/g, ''));
    } else if (!data.startsWith('4;')) attention(tab.id, data);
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
    drawChromeSoon();
  });
  term.onData((data) => {
    // What the terminal itself answers or tells of the mouse is no text of yours.
    if (!/^\x1b(\[(?!200~)|\]|P|O)/.test(data)) { view.at = Date.now(); view.draft = !/[\r\x03\x15]$/.test(data) && (view.draft || data !== '\x1b'); }
    if (view.ended) closeTab(tab.id);
    else {
      if (data.includes('\r')) {
        view.busy = true;
        if (agents.has(tab.id)) lastPrompt = tab.id;
      }
      host.write(tab.id, data);
    }
  });
  term.onResize(({ cols, rows }) => host.resize(tab.id, cols, rows));

  view.fit = () => {
    if (holder.isConnected && holder.clientWidth > 40 && holder.clientHeight > 20) fit.fit();
  };
  /** What another window needs to show this terminal while it keeps running. */
  view.handOver = async () => {
    if (!view.started || view.ended || !await host.hold(tab.id)) return null;
    await new Promise((done) => { term.write('', done); }); // all it was sent is now drawn
    const { started, hadChat, prompted, busy } = view;
    return { screen: serializer.serialize(), cols: term.cols, rows: term.rows, state: { started, hadChat, prompted, busy } };
  };
  /** Shows a terminal handed over by another window. */
  view.takeOver = ({ screen, cols, rows, state }) => {
    Object.assign(view, state, { changed: true });
    term.resize(cols, rows);
    term.write(screen, () => host.attach(tab.id));
  };
  /** Starts the shell, once; a command can want it before the tab is ever seen. */
  view.start = () => {
    if (view.started) return view.starting;
    view.started = Date.now();
    view.starting = startShell(tab, term)
      .catch((error) => { view.ended = true; term.writeln(`Could not start the shell: ${error.message}`); });
    return view.starting;
  };
  view.show = () => {
    if (!term.element) { term.open(holder); scaleMouse(term); term.textarea.addEventListener('focus', () => { view.inBox = false; }); }
    view.fit();
    view.start();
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
  view.focus = () => (view.inBox && tab.box ? view.box.focus() : term.focus());
  view.box = null;
  /** Shows or hides the box to write a prompt in. */
  view.showBox = (on, focus = true) => {
    tab.box = on || undefined;
    if (on && !view.box) {
      view.box = createTextBox({
        hasAgent: () => agents.has(tab.id), action: () => settings.textBoxAction, setAction: saveTextBoxAction,
        shell: () => host.shell(tab.id), folder: () => tab.cwd || current.folder, menu, closed: () => { view.inBox = false; term.focus(); },
        send: (text) => sendPrompt(tab, text),
      });
      view.box.element.addEventListener('focusin', () => { view.inBox = true; });
    }
    if (on) element.append(view.box.element); else view.box?.element.remove();
    view.inBox = on && focus;
    if (focus) view.focus();
  };
  if (tab.box) view.showBox(true, false);
  view.zoom = () => { term.options.fontSize = fontOf(tab); view.fit(); };
  view.release = () => { view.hide(); term.dispose(); };
  view.dispose = () => { host.kill(tab.id); view.release(); };
  new ResizeObserver(() => view.fit()).observe(holder);
  return view;
}

/** Types a prompt into a terminal and sends it. */
function sendPrompt(tab, text) {
  const view = views.get(tab.id);
  if (!view?.term || view.ended) return false;
  view.term.paste(text);
  view.busy = true;
  if (agents.has(tab.id)) lastPrompt = tab.id;
  // Agents take text and Enter in one piece as a pasted new line.
  setTimeout(() => { host.write(tab.id, '\r'); view.draft = false; }, 120);
  return true;
}
const saveTextBoxAction = async (textBoxAction) => { settings = { ...settings, textBoxAction }; useSettings(await host.saveSettings({ textBoxAction })); };
/** Goes to the box under the terminal, opening it; pressed there, closes it. */
function toggleTextBox() {
  const view = focusedView();
  if (view?.term) view.showBox(!(view.inBox && view.box?.hasFocus()));
  save();
}
function attachToTextBox() {
  const view = focusedView();
  if (!view?.term) return;
  view.showBox(true);
  view.box.attach();
}

// ---------- links ----------

/** Opens a web address: in the default browser, or in a tab if Settings says so. */
function openAddress(url, fromTab) {
  if (settings.linksInside && /^https?:/i.test(url)) openWeb(url, { fromTab }); else host.openUrl(url);
}

async function openLink(href, from, tabId = from.terminal) {
  if (/^(https?|mailto):/i.test(href)) return openAddress(href, tabId);
  let target = href.split('#')[0];
  try { target = /^file:/i.test(target) ? target : decodeURIComponent(target); } catch { /* keep as written */ }
  const file = await host.resolveMarkdown(target, from);
  if (file) openMarkdown(file, tabId);
  else if (from.terminal && /^file:/i.test(href)) host.openFile(href);
}

const MARKDOWN = /\.(md|markdown|mdx|mkd)$/i;
const newFileTab = (file) => ({ id: uid(), file, title: baseName(file) });
/** Opens a file in a tab, at `line` if given. */
function openFile(file, line) {
  openMarkdown(file, activeTab(focusedPane()).id);
  if (line) focusedView()?.goTo?.(line);
}
function openMarkdown(file, fromTab) {
  const pane = locate(fromTab)?.pane || focusedPane();
  const open = pane.tabs.find((t) => t.file === file);
  if (open) return activate(open.id);
  const tab = newFileTab(file);
  pane.tabs.splice(pane.tabs.findIndex((t) => t.id === fromTab) + 1, 0, tab);
  activate(tab.id);
}

// ---------- web pages and changes ----------

function newWebTab(url = 'about:blank', profile, partition) {
  const web = { url, ...(profile && profile !== DEFAULT_PROFILE && { profile }) };
  // Pages that go through an agent's proxy. It is not saved, as the proxy ends with the agent's session.
  if (partition) Object.defineProperty(web, 'partition', { value: partition });
  return { id: uid(), title: '', web };
}
/** Opens a page in a tab beside `fromTab`; `behind` leaves the current one in front. */
function openWeb(url, { fromTab, behind = false } = {}) {
  const found = locate(fromTab) || { pane: focusedPane(), tab: activeTab(focusedPane()) };
  const tab = newWebTab(url, found.tab.web?.profile);
  found.pane.tabs.splice(found.pane.tabs.indexOf(found.tab) + 1, 0, tab);
  pinnedFirst(found.pane);
  if (!behind) return activate(tab.id);
  drawChrome();
  save();
}
/** Opens a page again in another profile: a page can't change its own. */
function useProfile(tab, profile) {
  const old = views.get(tab.id);
  tab.web = { ...tab.web, profile: profile === DEFAULT_PROFILE ? undefined : profile };
  old?.dispose();
  old?.element.remove();
  views.delete(tab.id);
  render();
}
function splitWeb(direction) {
  const tab = newWebTab();
  addPane({ id: uid(), tabs: [tab], active: tab.id }, direction);
}
/** Has the page in front do something: `work` gets what shows it. */
const onPage = (work) => () => { const view = views.get(activeTab(focusedPane()).id); if (view?.web) work(view); };
/** React Grab in the page in front. From a terminal, in the only page beside it, and what you grab comes back here. */
function toggleReactGrab() {
  const tab = activeTab(focusedPane());
  if (tab.web) return viewOf(tab).reactGrab();
  const pages = panesOf(here().root).map(activeTab).filter((each) => each.web);
  if (isTerminal(tab) && pages.length === 1) { activate(pages[0].id); viewOf(pages[0]).reactGrab(tab.id); }
}
/** The changes in the focused terminal's repository, or its workspace's. */
function openDiff() {
  const from = activeTab(focusedPane());
  if (from.diff) return views.get(from.id)?.load();
  const cwd = from.cwd || (from.file ? from.file.replace(/[\\/][^\\/]*$/, '') : current.folder);
  const open = focusedPane().tabs.find((tab) => tab.diff?.cwd === cwd);
  if (open) return activate(open.id);
  openTabBeside(from.id, { id: uid(), title: 'Changes', diff: { cwd, source: 'unstaged', terminal: from.id } });
}
/** Gives review comments to the chat the changes were opened from, or the only one in the workspace. */
function sendReview(tab, text) {
  const chats = tabsOf(locate(tab.id).workspace).filter((each) => agents.has(each.id));
  const chat = chats.find((each) => each.id === tab.diff.terminal) || (chats.length === 1 && chats[0]);
  if (chat) { activate(chat.id); return sendPrompt(chat, text); }
  host.writeClipboard(text);
  host.confirm({ message: 'No agent to send this to', detail: 'The comments are copied, so you can paste them into a chat.', ok: 'OK' });
  return false;
}

// ---------- workspaces, panes and tabs ----------

const newTerminalTab = (cwd) => ({ id: uid(), cwd, title: 'Terminal', ...(settings.textBox && { box: true }) });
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
  inDock = false;
  if (workspace === current) return focusPane(current.pane);
  current = workspace;
  render();
  refreshBranches();
}

function activate(tabId) {
  const found = locate(tabId);
  if (!found) return;
  inDock = found.workspace === dock;
  if (!inDock) current = found.workspace;
  found.workspace.pane = found.pane.id;
  found.pane.active = tabId;
  if (inDock && !right.showsDock()) return right.show('dock');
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
  addPane(newPane(startFolder(focusedPane())), direction);
}
function addPane(added, direction) {
  const side = direction === 'row' ? 'right' : 'down';
  // On a canvas it is placed on that side too.
  here().canvasSide = side;
  splitPane(here(), focusedPane(), added, side);
  render();
}
/**
 * Adds a pane and arranges them all in equal columns, as on the Mac: one on the
 * left and up to four on the right, then columns of four, the first the shortest.
 */
function newPaneAutoLayout() {
  const added = newPane(startFolder(focusedPane()));
  const panes = [...panesOf(here().root), added];
  const first = panes.length <= 5 ? 1 : panes.length % 4 || 4;
  const columns = [panes.slice(0, first)];
  for (let i = first; i < panes.length; i += 4) columns.push(panes.slice(i, i + 4));
  const share = (nodes, direction) => (nodes.length === 1 ? nodes[0]
    : { split: direction, ratio: 1 / nodes.length, a: nodes[0], b: share(nodes.slice(1), direction) });
  here().root = share(columns.map((column) => share(column, 'column')), 'row');
  here().zoomed = undefined;
  here().pane = added.id;
  render();
}
/** Puts `added` on one side of `pane`. */
function splitPane(workspace, pane, added, side) {
  const direction = side === 'left' || side === 'right' ? 'row' : 'column';
  const first = side === 'left' || side === 'up';
  const replace = (node) => {
    if (node === pane) return { split: direction, ratio: 0.5, a: first ? added : pane, b: first ? pane : added };
    if (node.split) { node.a = replace(node.a); node.b = replace(node.b); }
    return node;
  };
  workspace.root = replace(workspace.root);
  workspace.pane = added.id;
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
  const view = views.get(tabId);
  closed.push({ tab: { ...found.tab, history: view?.term && view.started ? view.history() : undefined },
    workspace: workspace.id, folder: workspace.folder, pane: pane.id, index });
  if (closed.length > 20) closed.shift();
  pane.tabs.splice(index, 1);
  views.get(tabId)?.dispose();
  views.get(tabId)?.element.remove();
  views.delete(tabId);
  if (pane.active === tabId) pane.active = pane.tabs[Math.min(index, pane.tabs.length - 1)]?.id;
  if (!pane.tabs.length) {
    workspace.root = without(workspace.root, (leaf) => leaf === pane);
    if (workspace.root) {
      if (workspace.pane === pane.id) workspace.pane = panesOf(workspace.root)[0].id;
    } else if (workspace === dock) {
      inDock = false;
    } else if (keepWorkspace) {
      workspace.root = newPane(workspace.folder);
      workspace.pane = workspace.root.id;
    } else {
      removeWorkspace(workspace);
      if (!workspaces.length) return openFolder(home);
    }
  }
  render();
}
/** Takes a workspace off the list, and shows another in its place. */
function removeWorkspace(workspace) {
  const position = workspaces.indexOf(workspace);
  const next = shown().find((w) => w !== workspace);
  workspaces.splice(position, 1);
  if (beside) beside = without(beside, (leaf) => leaf.workspace === workspace.id);
  if (!beside?.split) beside = null;
  if (current === workspace) current = next || workspaces[Math.min(position, workspaces.length - 1)];
}

// ---------- moving tabs ----------

/** Pinned tabs come first in their pane. */
const pinnedFirst = (pane) => { pane.tabs.sort((a, b) => Boolean(b.pinned) - Boolean(a.pinned)); };
/** Takes a tab out of its pane, and the pane out of its workspace when it was the last. */
function detach({ workspace, pane, tab }) {
  const index = pane.tabs.indexOf(tab);
  pane.tabs.splice(index, 1);
  if (pane.active === tab.id) pane.active = pane.tabs[Math.min(index, pane.tabs.length - 1)]?.id;
  if (pane.tabs.length) return;
  workspace.root = without(workspace.root, (leaf) => leaf === pane) || (workspace === dock ? null : newPane(workspace.folder));
  if (!workspace.root) { inDock = false; return; }
  if (!panesOf(workspace.root).some((p) => p.id === workspace.pane)) workspace.pane = panesOf(workspace.root)[0].id;
}
function moveTab(tabId, pane, index = pane.tabs.length) {
  const found = locate(tabId);
  if (!found || (found.pane === pane && pane.tabs.length < 2)) return;
  const from = pane.tabs.indexOf(found.tab);
  const to = from >= 0 && from < index ? index - 1 : index;
  if (from >= 0) pane.tabs.splice(from, 1); else detach(found);
  pane.tabs.splice(to, 0, found.tab);
  pinnedFirst(pane);
  activate(tabId);
}
/** Moves a tab into a new pane on one side of another. */
function moveTabBeside(tabId, pane, side) {
  const found = locate(tabId);
  if (!found || (found.pane === pane && pane.tabs.length < 2)) return;
  detach(found);
  splitPane(ownerOf(pane.id), pane, { id: uid(), tabs: [found.tab], active: tabId }, side);
  activate(tabId);
}
function moveTabToWorkspace(tabId, workspace) {
  const found = locate(tabId);
  if (!found || found.workspace === workspace) return;
  moveTab(tabId, panesOf(workspace.root).find((p) => p.id === workspace.pane) || panesOf(workspace.root)[0]);
}
function moveTabToNewWorkspace(tabId) {
  const found = locate(tabId);
  if (!found) return;
  const workspace = addWorkspace(found.tab.cwd || found.workspace.folder);
  detach(found);
  Object.assign(workspace.root, { tabs: [found.tab], active: tabId });
  activate(tabId);
}
const paneById = (id) => { const owner = ownerOf(id); return owner && panesOf(owner.root).find((p) => p.id === id); };
function moveTabToward(direction) {
  const pane = paneById(paneToward(direction));
  if (pane) moveTab(activeTab(focusedPane()).id, pane);
}
function shiftTab(step) {
  const pane = focusedPane();
  const at = pane.tabs.indexOf(activeTab(pane));
  const to = at + step;
  if (to >= 0 && to < pane.tabs.length) moveTab(pane.active, pane, step > 0 ? to + 1 : to);
}
function dropTab(tabId, target) {
  if (target.workspace) return moveTabToWorkspace(tabId, workspaces.find((w) => w.id === target.workspace));
  const pane = paneById(target.pane);
  if (!pane) return;
  if (target.side) moveTabBeside(tabId, pane, target.side); else moveTab(tabId, pane, target.index);
}

function openTabBeside(tabId, added) {
  const { pane } = locate(tabId);
  pane.tabs.splice(pane.tabs.findIndex((t) => t.id === tabId) + 1, 0, added);
  pinnedFirst(pane);
  activate(added.id);
}
/** Continues a copy of the chat in a tab somewhere else, leaving the first as it is. */
function forkChat(tabId, where) {
  const found = locate(tabId);
  const chat = found?.tab.chat;
  if (!chat || !/^[\w-]+$/.test(chat.id)) return;
  const added = { ...newTerminalTab(chat.cwd || found.tab.cwd), run: resumeCommand(chat, true) };
  if (where === 'tab') return openTabBeside(tabId, added);
  if (where === 'workspace') {
    const workspace = addWorkspace(added.cwd || found.workspace.folder);
    Object.assign(workspace.root, { tabs: [added], active: added.id });
  } else {
    splitPane(found.workspace, found.pane, { id: uid(), tabs: [added], active: added.id }, where);
  }
  activate(added.id);
}

function tabMenu(tabId) {
  const { workspace, pane, tab } = locate(tabId);
  const at = pane.tabs.indexOf(tab);
  // Pinned tabs stay when the ones around them close.
  const closable = (list) => list.filter((t) => t !== tab && !t.pinned);
  const group = (name, list) => [name, () => closeTabs(list), list.length > 0];
  const others = workspaces.filter((w) => w !== workspace);
  const toward = (label, direction) => {
    const next = shown().includes(workspace) && paneById(paneToward(direction, pane.id));
    return [label, () => moveTab(tabId, next), Boolean(next)];
  };
  menu([
    ['Rename Tab…', () => renameTab(tab)],
    ...(tab.name ? [['Remove Custom Tab Name', () => { delete tab.name; drawChrome(); save(); }]] : []),
    null,
    ['Close Tab', () => closeTabs([tab])],
    group('Close Tabs to Left', closable(pane.tabs.slice(0, at))),
    group('Close Tabs to Right', closable(pane.tabs.slice(at + 1))),
    group('Close Other Tabs', closable(pane.tabs)),
    null,
    { label: 'Move Tab', submenu: [
      ['Move Tab to New Workspace', () => moveTabToNewWorkspace(tabId)],
      toward('Move to Left Pane', 'left'),
      toward('Move to Right Pane', 'right'),
      ...(others.length ? [null, ...others.map((w) => [w.name, () => moveTabToWorkspace(tabId, w)])] : []),
    ] },
    ['New Terminal Tab to Right', () => openTabBeside(tabId, newTerminalTab(workspace.folder === home && tab.cwd ? tab.cwd : workspace.folder))],
    ...(tab.chat && agents.has(tabId) && canFork(tab.chat) ? [{ label: 'Fork Conversation To', submenu: [
      ['Right Split', () => forkChat(tabId, 'right')], ['Left Split', () => forkChat(tabId, 'left')],
      ['Top Split', () => forkChat(tabId, 'up')], ['Bottom Split', () => forkChat(tabId, 'down')],
      ['New Tab', () => forkChat(tabId, 'tab')], ['New Workspace', () => forkChat(tabId, 'workspace')],
    ] }] : []),
    null,
    ['Zoom Pane', () => { activate(tabId); toggleSplitZoom(); }, panesOf(workspace.root).length > 1],
    [tab.pinned ? 'Unpin Tab' : 'Pin Tab', () => { tab.pinned = !tab.pinned; pinnedFirst(pane); drawChrome(); save(); }],
    [tab.unread ? 'Mark Tab as Read' : 'Mark Tab as Unread', () => { tab.unread = !tab.unread; drawChrome(); }],
  ]);
}
function renameTab(tab) {
  activate(tab.id);
  renaming = tab;
  drawChrome();
}

// ---------- moving between panes, and their sizes ----------

/** Gives every pane in a row or column of splits the same room. */
function equalizeSplits() {
  const along = (node, direction) => (node.split === direction ? along(node.a, direction) + along(node.b, direction) : 1);
  const even = (node) => {
    if (!node.split) return;
    const a = along(node.a, node.split);
    node.ratio = a / (a + along(node.b, node.split));
    even(node.a);
    even(node.b);
  };
  even(here().root);
  render();
}
/** Moves the nearest divider beside the focused pane. */
function resizePane(direction) {
  const wanted = direction === 'left' || direction === 'right' ? 'row' : 'column';
  let nearest = null;
  const find = (node) => {
    if (!node.split) return node.id === here().pane;
    if (!find(node.a) && !find(node.b)) return false;
    if (!nearest && node.split === wanted) nearest = node;
    return true;
  };
  find(here().root);
  if (!nearest) return;
  nearest.ratio = Math.min(0.9, Math.max(0.1, nearest.ratio + (direction === 'left' || direction === 'up' ? -0.04 : 0.04)));
  render();
}

/** The id of the pane on one side of another, by default the focused one. */
function paneToward(direction, fromId = here().pane) {
  const panes = [...document.querySelectorAll('.pane')];
  const from = panes.find((element) => element.dataset.id === fromId)?.getBoundingClientRect();
  if (!from) return null;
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
  return next?.element.dataset.id ?? null;
}
function movePaneFocus(direction) {
  const next = paneToward(direction);
  if (next) focusPane(next);
}

function focusPane(id) {
  const owner = ownerOf(id) || current;
  if (owner !== here() || owner.pane !== id) {
    inDock = owner === dock;
    if (!inDock) current = owner;
    owner.pane = id;
    drawChrome();
    save();
  }
  const canvas = canvasOf(owner);
  canvas?.front(id);
  canvas?.reveal(id);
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
const unreadTabs = () => places().flatMap(tabsOf).filter((tab) => tab.unread);
let lastPrompt = null;
/** Goes to the terminal where a chat last got a prompt from you. */
const goToLastPrompt = () => { if (locate(lastPrompt)) activate(lastPrompt); };
const nextUnread = () => { const tab = unreadTabs().sort((a, b) => (b.alertedAt || 0) - (a.alertedAt || 0))[0]; if (tab) activate(tab.id); };

/** Leaves this tab's alert for last, and goes to the newest other one. */
function laterAndNext() {
  const tab = activeTab(focusedPane());
  const waiting = unreadTabs().filter((other) => other !== tab);
  tab.unread = true;
  tab.alertedAt = Math.min(Date.now(), ...waiting.map((other) => other.alertedAt || 0)) - 1;
  if (waiting.length) nextUnread();
  else drawChrome();
}
function markAllRead() {
  for (const w of places()) {
    w.unreadMark = false;
    for (const tab of tabsOf(w)) tab.unread = false;
  }
  drawChrome();
}

function attention(tabId, body) {
  const found = locate(tabId);
  if (!found) return;
  const visible = (found.workspace === dock ? right.showsDock() : shown().includes(found.workspace)) && found.pane.active === tabId;
  if (visible && document.hasFocus()) return;
  found.tab.unread = true;
  found.tab.alertedAt = Date.now();
  found.tab.message = String(body).slice(0, 200);
  drawChromeSoon();
  host.notify({ title: found.workspace.name, body: found.tab.message, id: tabId });
}
window.addEventListener('focus', () => {
  const tab = activeTab(focusedPane());
  if (tab.unread) { tab.unread = false; drawChrome(); }
  // Coming from a web page, the click that brought you here may be on a field.
  setTimeout(() => { if (document.activeElement === document.body) refocus(); });
});
const refocus = () => focusPane(here().pane);

// ---------- drawing ----------

const tool = (name, label, onclick, usual) => toolButton(name, label, onclick, usual && keys().shown(usual));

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

const tabScroll = new Map(); // pane id -> its active tab and how far its bar is scrolled
function drawTabs(pane, bar) {
  if (pane.tabs.includes(renaming) && bar.querySelector('input')) return;
  patch(bar, pane.tabs.map((tab, index) => {
    const title = titleOf(tab);
    const item = el('div', { className: `tab${tab.id === pane.active ? ' active' : ''}${tab.unread ? ' unread' : ''}`, title: tab.file || tab.web?.url || (tab.cwd ? `${title}\n${tab.cwd}` : title) });
    item.dataset.id = tab.id;
    item.setAttribute('role', 'tab');
    item.setAttribute('aria-selected', String(tab.id === pane.active));
    const close = el('button', { className: 'close', ariaLabel: `Close ${title}` }, icon('close'));
    close.addEventListener('click', (event) => { event.stopPropagation(); closeTabs([tab]); });
    item.append(icon(tab.pinned ? 'pin' : isTerminal(tab) ? 'tab' : iconOf(tab)), renaming === tab
      ? nameEditor(title, 'Tab name', (value) => { if (value) tab.name = value; else if (value === '') delete tab.name; })
      : el('span', { textContent: title }), close);
    if (index < 9) item.append(el('kbd', { textContent: index + 1 }));
    item.addEventListener('mousedown', (event) => {
      if (close.contains(event.target) || event.target.tagName === 'INPUT') return;
      event.preventDefault();
      if (event.button === 1) closeTabs([tab]);
      if (event.button !== 0) return;
      followTab(event, title, (target) => dropTab(tab.id, target));
      activate(tab.id);
    });
    item.addEventListener('dblclick', (event) => { if (!close.contains(event.target)) renameTab(tab); });
    item.addEventListener('contextmenu', () => tabMenu(tab.id));
    return item;
  }));
  // Only a tab that just became the active one is scrolled to.
  const last = tabScroll.get(pane.id);
  if (last && !bar.dataset.placed) bar.scrollLeft = last.left;
  bar.dataset.placed = 'true';
  if (last?.active !== pane.active) bar.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  tabScroll.set(pane.id, { active: pane.active, left: bar.scrollLeft });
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
  asleep: { color: '#8e8e93', label: 'Asleep' },
};
const runningOf = (agent) => agent.children.filter((c) => c.running).length;
// An agent whose subagents are still going is not done yet.
const stateOf = (agent) => (agent.status === 'idle' && runningOf(agent) ? 'working' : agent.status);
const MAX_SUBAGENTS = 6;
// Colors a workspace can carry, shown as a dot by its name.
const WORKSPACE_COLORS = [
  ['Red', '#FF453A'], ['Orange', '#FF9F0A'], ['Yellow', '#FFD60A'], ['Green', '#32D74B'],
  ['Teal', '#64D2FF'], ['Blue', '#0A84FF'], ['Purple', '#BF5AF2'], ['Pink', '#FF375F'],
];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
const cleanTitle = (title) => String(title ?? '').replace(/^[^\p{L}\p{N}~/.…]+/u, '').trim();
// Agents name the terminal after their task; until then, use the chat's name.
function taskOf(tab, agent) {
  if (tab.name) return tab.name;
  const title = cleanTitle(tab.title);
  const generic = !title || shellTitle.test(title) || /^(claude( code)?|codex|terminal|zsh|bash|fish|pwsh|powershell)$/i.test(title) || /^[~/…]/.test(title);
  return generic ? agent.name || agent.agent || 'Claude' : title;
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
  const agentIn = (tab) => agents.get(tab.id) || (tab.asleep && { ...tab.asleep, status: 'asleep', children: [] });
  const live = tabs.filter(agentIn);
  // A lone shell says nothing the workspace's own row doesn't.
  if (tabs.length < 2 && !live.length) return [];
  const lines = [];
  for (const tab of tabs) {
    const place = linked.length > 1 ? linked.indexOf(tab) : -1;
    const link = place < 0 ? '' : place === 0 ? 'start' : place === linked.length - 1 ? 'end' : 'middle';
    const through = link === 'start' || link === 'middle' ? 'through' : '';
    const agent = agentIn(tab);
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
  row.dataset.line = line.child?.file || tab.id;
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
    row.append(icon(isTerminal(tab) ? 'terminal' : iconOf(tab)), el('span', { className: 'title', textContent: titleOf(tab) }));
    if (tab.unread) row.append(badge(1));
    row.title = tab.file || tab.web?.url || tab.cwd || '';
  } else if (line.kind === 'child') {
    const { child } = line;
    const viewing = tabsOf(w).some((t) => t.subagent?.file === child.file && t.id === activeTab(focusedPane()).id);
    row.classList.toggle('active', w === current && viewing);
    row.classList.toggle('running', child.running);
    const time = el('span', { className: 'time', textContent: child.running ? '' : 'done' });
    if (child.running) time.dataset.since = child.started;
    row.append(el('span', { className: 'corner', textContent: '└' }), el('span', { className: 'mark' }, icon(child.running ? 'branch' : 'check')),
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
    tabMenu(tab.id);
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
    refocus();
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
  const chevron = el('span', { className: `chevron${lines.length ? '' : ' none'}${folded.has(w.id) ? '' : ' open'}` }, icon('chevron'));
  const name = el('div', { className: 'name' }, chevron);
  const status = STATUSES.find(([id]) => id === statusOf(w, statesOf(w)));
  if (status) name.append(el('span', { className: 'ws-status', title: status[1], style: `color: ${on ? '#fff' : status[3]}` }, icon(status[2])));
  const number = splitNumber(w);
  if (number) name.append(el('span', { className: 'split-number', textContent: String(number) }));
  if (w.color) name.append(el('span', { className: 'dot', style: `background: ${w.color}` }));
  if (renaming === w) {
    name.append(nameEditor(w.name, 'Workspace name', (value) => { if (value !== null) w.name = value || baseName(w.folder); }));
  } else {
    name.append(el('b', { textContent: w.name }));
  }
  const alerts = alertsOf(w);
  const corner = el('span', { className: 'corner' });
  if (alerts) corner.append(badge(alerts));
  else if (w.pinned) corner.append(el('span', { className: 'pin', title: 'Pinned' }, icon('pin')));
  const close = el('button', { className: 'close', title: 'Close workspace', ariaLabel: `Close ${w.name}` }, icon('close'));
  const item = el('div', { className: `workspace${on ? ' active' : ''}${multi.has(w.id) ? ' multi' : ''}`, title: w.folder },
    name, el('small', { className: 'path', textContent: [w.branch, tilde(w.folder)].filter(Boolean).join('  ') }), corner, close);
  const todo = summaryOf(w);
  if (todo) {
    const list = el('button', { className: 'todo', title: 'Checklist', ariaLabel: `Checklist of ${w.name}` }, icon('checklist'), el('b', { textContent: `${todo.done}/${todo.total}` }), el('span', { textContent: todo.next }));
    list.addEventListener('click', (event) => { event.stopPropagation(); showChecklist(w); });
    item.append(list);
  }
  if (index < 9) item.append(el('kbd', { textContent: index + 1 }));
  item.dataset.workspace = w.id;
  item.draggable = renaming !== w;
  item.setAttribute('role', 'option');
  item.setAttribute('aria-selected', String(on));
  close.addEventListener('click', (event) => { event.stopPropagation(); closeWorkspaces([w]); });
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
const statesOf = (w) => tabsOf(w).flatMap((tab) => (agents.has(tab.id) ? [stateOf(agents.get(tab.id))] : []));
function mark(w, status) {
  setStatus(w, status, statesOf(w));
  drawWorkspaces();
  save();
}
function showChecklist(w) {
  document.body.classList.remove('no-sidebar');
  const row = $('workspaces').querySelector(`.workspace[data-workspace="${w.id}"]`);
  openChecklist(w, row, { changed: () => { drawWorkspaces(); save(); }, closed: refocus });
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
  const chevron = el('span', { className: `chevron${g.collapsed ? '' : ' open'}` }, icon('chevron'));
  const header = el('div', { className: `group${on && g.collapsed ? ' active' : ''}` }, chevron);
  if (renaming === g) {
    header.append(nameEditor(g.name, 'Group name', (value) => { if (value) g.name = value; }));
  } else {
    header.append(el('b', { textContent: g.name }));
  }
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

const hasUnread = (w) => alertsOf(w) > 0 || tabsOf(w).some((tab) => tab.unread);
function toggleUnread(w) {
  w.unreadMark = !hasUnread(w);
  if (!w.unreadMark) for (const tab of tabsOf(w)) tab.unread = false;
  drawChrome();
}
async function workspaceMenu(w) {
  const ids = bulk(w);
  const many = ids.length > 1;
  const move = (step) => () => moveWorkspace(w, step);
  const others = await host.otherWindows();
  menu([
    [many ? `New Group from ${ids.length} Workspaces` : 'New Group with This', () => newGroup(ids)],
    null,
    ['Rename', () => rename(w)],
    [w.pinned ? 'Unpin' : 'Pin', () => { w.pinned = !w.pinned; changedOrder(); }, !w.group],
    [hasUnread(w) ? 'Mark as Read' : 'Mark as Unread', () => toggleUnread(w)],
    { label: 'Color', submenu: [
      ...WORKSPACE_COLORS.map(([name, color]) => [name, () => paint(ids, color)]),
      null,
      ['No Color', () => paint(ids, undefined)],
    ] },
    { label: 'Status', submenu: [
      ...STATUSES.map(([status, label]) => [label, () => { for (const x of ids) mark(x, status); }]),
      null,
      ['Follow the Agents', () => { for (const x of ids) mark(x, null); }],
      ['Hide', () => { for (const x of ids) mark(x, undefined); }, ids.some((x) => todoOf(x).status)],
    ] },
    ['Checklist…', () => showChecklist(w)],
    [many ? `Copy ${ids.length} Paths` : 'Copy Path', () => host.writeClipboard(ids.map((x) => x.folder).join('\n'))],
    null,
    ['Split Workspace…', () => { selectWorkspace(w); showBesidePicker(); }],
    // In a split, showing only this one is what ends the split.
    [splitNumber(w) ? 'Unsplit Workspace' : 'Show Only This Workspace', () => { selectWorkspace(w); showOnly(); }],
    null,
    { label: 'Move', submenu: [['Move Up', move(-1)], ['Move Down', move(1)], ['Move to Top', move(-Infinity)]] },
    { label: 'Move to Group', submenu: groups.filter((g) => g.id !== w.group).map((g) => [g.name, () => { for (const x of ids) x.group = g.id; multi.clear(); changedOrder(); }]) },
    ['Remove from Group', () => { for (const x of ids) x.group = null; changedOrder(); }, ids.some((x) => x.group)],
    { label: many ? 'Move Workspaces to Window' : 'Move Workspace to Window', submenu: [
      ['New Window', () => moveToWindow(ids), workspaces.length > ids.length],
      ...others.map(({ id, name }) => [name, () => moveToWindow(ids, id)]),
    ] },
    null,
    ['Close Others', () => closeWorkspaces(workspaces.filter((x) => !ids.includes(x))), workspaces.length > ids.length],
    [many ? `Close ${ids.length} Workspaces` : 'Close', () => { multi.clear(); closeWorkspaces(ids); }],
  ]);
}
function paint(list, color) {
  for (const w of list) w.color = color;
  multi.clear();
  drawWorkspaces();
  save();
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
$('workspaces').addEventListener('dragend', () => { dragging = null; clearDropMarks(); drawWorkspaces(); refocus(); });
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
  // Times count as equal when comparing, so a second passing redraws nothing.
  tickTimes();
  tickTimes(rows);
  patch($('workspaces'), rows);
}
/** Updates the times without redrawing the list. */
function tickTimes(rows = [$('workspaces')]) {
  const now = Date.now();
  for (const row of rows) for (const time of row.querySelectorAll('[data-since]')) time.textContent = elapsed(now - Number(time.dataset.since));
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

// The chats' status files are read once a second; the list redraws only when
// something it shows has changed.
let agentsKey = '';
async function refreshAgents() {
  const titles = {};
  for (const w of places()) for (const tab of tabsOf(w)) if (isTerminal(tab)) titles[tab.id] = tab.title;
  const found = await host.agents(titles).catch(() => null);
  if (!found) return;
  const next = new Map(Object.entries(found).filter(([id]) => locate(id)));
  const done = [...next].filter(([id, agent]) => stateOf(agent) === 'idle' && agents.has(id) && stateOf(agents.get(id)) !== 'idle');
  const key = JSON.stringify([...next].map(([id, a]) => [id, a.status, a.name, a.children.map((c) => [c.id, c.running])]));
  agents = next;
  // Each terminal remembers its chat, to resume it after a restart.
  let changed = false;
  for (const id of Object.keys(titles)) {
    const tab = locate(id)?.tab;
    const view = views.get(id);
    // One not started yet, or starting, still has the chat it came back for.
    if (!tab || !view?.started || (!next.has(id) && !view.hadChat && Date.now() - view.started < 60000)) continue;
    const agent = next.get(id);
    if (agent) view.hadChat = true;
    const chat = agent?.sessionId ? { id: agent.sessionId, cwd: agent.cwd, ...(agent.agent && { agent: agent.agent }) } : undefined;
    if (chat?.id !== tab.chat?.id) { tab.chat = chat; changed = true; }
  }
  if (changed) save();
  if (key !== agentsKey) { agentsKey = key; drawWorkspaces(); for (const view of views.values()) view.box?.draw(); } else tickTimes();
  right.feedChanged();
  for (const [id, agent] of done) nameChat(id, agent);
  await sleeper.look(Object.values(found).filter(({ sessionId }) => sessionId).length);
}

const sleeper = createSleeper({
  settings: () => settings, tabs: () => places().flatMap(tabsOf).filter(isTerminal).map((tab) => ({ tab, view: views.get(tab.id) })), agentIn: (id) => agents.get(id),
  isSeen: (tab) => Boolean(views.get(tab.id)?.element.isConnected), command: resumeCommand,
  /** Ends what runs in `tab`. It is then as one from the last session: visiting it goes on with the chat. */
  async lay(tab) {
    const view = views.get(tab.id);
    const { name, agent } = agents.get(tab.id);
    await host.saveHistory({ [tab.id]: view.history() }, places().flatMap(tabsOf).filter(isTerminal).map(({ id }) => id));
    tab.asleep = { name, agent };
    restored.add(tab.id);
    views.delete(tab.id);
    agents.delete(tab.id);
    host.agentOver(tab.id);
    view.dispose();
    view.element.remove();
    drawChrome();
    save();
  },
});
/** Names a workspace after the chat that just ended a turn there, unless you named it. */
async function nameChat(id, agent) {
  const isOwn = ({ workspace: w }) => w === dock || ![baseName(w.folder), 'Home', w.autoName].includes(w.name);
  if (!settings.autoName || !agent.sessionId || isOwn(locate(id))) return;
  const title = await host.nameChat(id, { agent: agent.agent, sessionId: agent.sessionId, cwd: agent.cwd });
  const found = locate(id);
  if (!title || !found || isOwn(found)) return;
  const { workspace, tab } = found;
  workspace.name = workspace.autoName = title;
  if (tabsOf(workspace).length > 1 && (!tab.name || tab.name === tab.autoName)) tab.name = tab.autoName = title;
  drawChrome();
  save();
}

// ---------- closing ----------

/** Whether closing a tab would end something that runs in it. */
async function isBusy(tab) {
  const view = views.get(tab.id);
  if (!view?.term || !view.started || view.ended) return false;
  if (agents.has(tab.id)) return true;
  const running = await host.running(tab.id);
  if (running !== null) return running;
  return view.prompted ? view.busy : !shellTitle.test(tab.title || '');
}
/** Asks before `tabs` close, if something still runs in them. */
async function mayClose(tabs, message, detail) {
  const busy = (await Promise.all(tabs.map(async (tab) => (await isBusy(tab) ? tab : null)))).filter(Boolean);
  if (!busy.length) return true;
  const names = busy.slice(0, 5).map((tab) => `"${titleOf(tab)}"`).join(', ') + (busy.length > 5 ? ` and ${busy.length - 5} more` : '');
  return host.confirm({ message, detail: `${names} ${busy.length === 1 ? 'is' : 'are'} still running. ${detail}`, ok: 'Close' });
}
async function closeTabs(tabs) {
  if (!tabs.length) return;
  const many = tabs.length > 1;
  if (await mayClose(tabs, many ? 'Close tabs?' : 'Close tab?', many ? 'This will close them.' : 'This will close the tab.')) for (const tab of tabs) closeTab(tab.id);
}
const closeCurrentTab = () => closeTabs([activeTab(focusedPane())]);
async function closeWorkspaces(list) {
  const many = list.length > 1;
  if (await mayClose(list.flatMap(tabsOf), many ? `Close ${list.length} workspaces?` : `Close "${list[0]?.name}"?`,
    `This will close the ${many ? 'workspaces' : 'workspace'} and everything in ${many ? 'them' : 'it'}.`)) for (const w of list) closeWorkspace(w);
}
/** Closes the terminal picked in the sidebar. */
function closePicked() {
  const tab = picked && locate(picked)?.tab;
  picked = null;
  if (tab) closeTabs([tab]);
}

const closed = []; // tabs closed lately, newest last
function reopenTab() {
  const last = closed.pop();
  if (!last) return;
  if (last.workspace === dock.id && !dock.root) return openInDock({ ...last.tab, id: uid(), unread: false });
  const workspace = places().find((w) => w.id === last.workspace) || workspaces.find((w) => w.folder === last.folder) || addWorkspace(last.folder);
  const pane = panesOf(workspace.root).find((p) => p.id === last.pane) || panesOf(workspace.root)[0];
  pane.tabs.splice(Math.min(last.index, pane.tabs.length), 0, { ...last.tab, id: uid(), unread: false });
  activate(pane.tabs[Math.min(last.index, pane.tabs.length - 1)].id);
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
  // The right-click took the keyboard from the terminal.
  if (!renaming && !$('picker').open && !right.hasFocus() && !isField(document.activeElement)) refocus();
  const path = Array.isArray(chosen) ? chosen : [chosen];
  if (path[0] < 0) return;
  let list = items;
  for (const index of path.slice(0, -1)) list = list[index].submenu;
  list[path.at(-1)]?.[1]();
}

/** A workspace's panes, as splits or on its canvas. */
function drawWorkspace(w) {
  if (!w.canvas?.on) return drawNode(w.root);
  return drawCanvas(w, panesOf(w.root), { drawPane: drawNode, save, fitted: (id) => views.get(activeTab(paneById(id)).id)?.fit() });
}
function openInDock(tab) {
  dock.root = { id: uid(), tabs: [tab], active: tab.id };
  activate(tab.id);
}
function drawDock() {
  if (dock.root) return drawNode(dock.root);
  return el('div', { className: 'dock-empty' }, el('p', { textContent: 'Terminals and pages here stay in view whichever workspace you are in.' }),
    el('button', { textContent: 'New Terminal', onclick: () => openInDock(newTerminalTab(current.folder)) }), el('button', { textContent: 'New Browser', onclick: () => openInDock(newWebTab()) }));
}
function drawNode(node) {
  if (node.workspace) return drawWorkspace(workspaces.find((w) => w.id === node.workspace));
  if (!node.split) {
    const bar = el('div', { className: 'tabs' });
    bar.setAttribute('role', 'tablist');
    bar.addEventListener('scroll', () => { const last = tabScroll.get(node.id); if (last) last.left = bar.scrollLeft; });
    const body = el('div', { className: 'body' });
    const enter = () => {
      const owner = ownerOf(node.id);
      if (!owner || (owner === here() && owner.pane === node.id)) return;
      inDock = owner === dock;
      if (!inDock) current = owner;
      owner.pane = node.id;
      drawChrome();
      save();
    };
    const inPane = (action) => () => { enter(); action(); };
    const tools = el('div', { className: 'tools' },
      tool('terminal', 'New terminal', inPane(newTab), 'Mod+Shift+T'),
      tool('globe', 'New browser tab', inPane(() => openWeb()), 'Mod+Shift+L'),
      tool('columns', 'Split right', inPane(() => split('row')), 'Mod+Right'),
      tool('rows', 'Split down', inPane(() => split('column')), 'Mod+Shift+E'));
    const element = el('section', { className: 'pane' }, el('div', { className: 'bar' }, bar, tools), body);
    body.addEventListener('contextmenu', () => {
      const { term } = focusedView();
      const selected = term ? term.getSelection() : String(getSelection());
      menu([
        ['Copy', () => host.writeClipboard(selected), Boolean(selected)],
        ['Paste', paste, Boolean(term || isField(document.activeElement))],
        null,
        ['Split Right', () => split('row')],
        ['Split Down', () => split('column')],
        ['Split Workspace…', showBesidePicker],
        ...(shown().length > 1 ? [['Show Only This Workspace', showOnly]] : []),
        ['New Tab', newTab],
        null,
        ['Close Tab', closeCurrentTab],
      ]);
    });
    element.dataset.id = node.id;
    element.addEventListener('mousedown', enter, true);
    const tab = activeTab(node);
    tab.unread = false;
    body.append(viewOf(tab).element);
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

// Agents change their title several times a second; the labels follow at most ten.
let chromeTimer = null;
function drawChromeSoon() { chromeTimer ??= setTimeout(drawChrome, 100); }
/** Redraws labels only, leaving terminals in place. */
function drawChrome() {
  clearTimeout(chromeTimer);
  chromeTimer = null;
  const onScreen = [...shown(), ...(right.showsDock() && dock.root ? [dock] : [])].flatMap((w) => panesOf(w.root));
  for (const element of document.querySelectorAll('.pane')) {
    const pane = onScreen.find((p) => p.id === element.dataset.id);
    if (!pane) continue;
    element.classList.toggle('focused', pane.id === here().pane);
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
const zoomedPane = () => (shown().length === 1 && current.zoomed && current.zoomed === current.pane && panesOf(current.root).length > 1
  ? panesOf(current.root).find((pane) => pane.id === current.pane) : null);
function toggleSplitZoom() {
  current.zoomed = zoomedPane() ? null : current.pane;
  render();
}

function render() {
  if (current.zoomed !== current.pane) current.zoomed = null;
  if (!right.showsDock()) inDock = false;
  const zoomed = zoomedPane();
  $('stage').replaceChildren(shown().length > 1 ? drawNode(beside) : zoomed ? drawNode(zoomed) : drawWorkspace(current));
  if (right.showsDock()) right.draw();
  $('stage').classList.toggle('zoomed', Boolean(zoomedPane()));
  drawChrome();
  const visible = new Set([...document.querySelectorAll('.pane')]
    .map((element) => activeTab(panesOf(ownerOf(element.dataset.id).root).find((p) => p.id === element.dataset.id)).id));
  for (const [id, view] of views) if (!visible.has(id)) view.hide();
  for (const id of visible) views.get(id)?.show();
  refocus();
  placePages();
  right.follow();
  save();
}

let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 200);
}
function saveNow() {
  clearTimeout(saveTimer);
  host.saveSession({ current: current.id, beside, groups, workspaces: workspaces.map(plainWorkspace), dock: dock.root ? plainWorkspace(dock) : null });
}
/** A workspace as it is saved, or handed to another window. */
function plainWorkspace(w) {
  const plain = (node) => (node.split
      ? { split: node.split, ratio: node.ratio, a: plain(node.a), b: plain(node.b) }
      : { id: node.id, active: node.active, tabs: node.tabs.map(({ id, cwd, file, title, subagent, name, pinned, chat, web, diff, box, asleep, autoName }) => (
        { id, cwd, file, subagent, name, pinned, chat, web, diff, box, asleep, autoName, title: file || subagent || chat || web || diff ? title : 'Terminal' })) });
  return { ...w, branch: undefined, zoomed: undefined, unreadMark: undefined, canvasSide: undefined, root: plain(w.root) };
}

/** What a tab shows, made when first needed. */
function viewOf(tab) {
  if (!views.has(tab.id)) views.set(tab.id, tab.web ? createWebView(tab, {
    changed: () => { drawChromeSoon(); save(); },
    entered: () => { const pane = locate(tab.id)?.pane; if (pane && pane.id !== here().pane) focusPane(pane.id); },
    opened: (url, behind) => openWeb(url, { fromTab: tab.id, behind }),
    commandKeys: { find: () => openFind() },
    grabbed: (terminal, text) => { const to = locate(terminal)?.tab; if (to && views.get(to.id)?.term) { activate(to.id); views.get(to.id).term.paste(text); } },
    pickProfile: async () => menu(await profileItems(tab.web.profile, (id) => useProfile(tab, id))),
  })
    : tab.diff ? createDiffView(tab, { openFile, send: (text) => sendReview(tab, text), changed: save })
    : tab.file && !MARKDOWN.test(tab.file) ? createFileView(tab, { label: tilde(tab.file) })
    : tab.file ? createMarkdownView(tab, { label: tilde(tab.file), openLink: (href) => openLink(href, { file: tab.file }, tab.id) })
    : tab.subagent ? createAgentView(tab, () => closeTab(tab.id)) : createTerminalView(tab));
  return views.get(tab.id);
}

// ---------- windows ----------

/** Moves workspaces to another window, or a new one. What runs in them keeps running. */
async function moveToWindow(list, id) {
  multi.clear();
  const tabs = list.flatMap(tabsOf);
  for (const tab of tabs) {
    const view = views.get(tab.id);
    if (view?.closeEditor && !await view.closeEditor()) return activate(tab.id);
  }
  await saveHistory();
  const running = {};
  for (const tab of tabs) {
    const taken = await views.get(tab.id)?.handOver?.();
    if (taken) running[tab.id] = { ...taken, title: tab.title };
  }
  const moved = list.map((w) => ({ ...plainWorkspace(w), group: null }));
  for (const tab of tabs) {
    const view = views.get(tab.id);
    if (!view) continue;
    if (running[tab.id]) view.release(); else view.dispose();
    view.element.remove();
    views.delete(tab.id);
  }
  for (const w of list) removeWorkspace(w);
  normalize();
  if (workspaces.length) { render(); saveNow(); }
  await host.moveWorkspaces(moved, running, id);
  if (!workspaces.length) host.close('window');
}
/** Readies the terminals of workspaces from the last session or another window. */
function takeIn(list, running) {
  for (const tab of list.flatMap(tabsOf)) {
    if (!isTerminal(tab)) continue;
    if (!running[tab.id]) { restored.add(tab.id); continue; }
    tab.title = running[tab.id].title;
    viewOf(tab).takeOver(running[tab.id]);
  }
}
host.onAdopt((list, running) => {
  workspaces.push(...list);
  normalize();
  takeIn(list, running);
  selectWorkspace(workspaces.find((w) => w.id === list[0].id));
});

/** Saves what the terminals that printed something since last time show. */
async function saveHistory() {
  const changed = {};
  for (const [id, view] of views) {
    if (!view.changed) continue;
    view.changed = false;
    changed[id] = view.history();
  }
  if (Object.keys(changed).length) {
    await host.saveHistory(changed, places().flatMap(tabsOf).filter(isTerminal).map((tab) => tab.id));
  }
}
setInterval(saveHistory, 60000);

let asking = false;
host.onClosing(async (why) => {
  if (asking) return;
  asking = true;
  const yes = why === 'rest' || (why === 'quit' && !settings.confirmQuit) || await host.confirm(why === 'quit'
    ? { message: 'Quit ATC?', detail: 'This will close all workspaces and what runs in them. Claude and Codex chats resume when you open ATC again.', ok: 'Quit' }
    : { message: 'Close window?', detail: 'This will close its workspaces and what runs in them.', ok: 'Close' });
  asking = false;
  if (!yes) return;
  for (const [id, view] of views) if (view.closeEditor && !await view.closeEditor()) { host.stay(); return activate(id); }
  saveNow();
  await saveHistory().catch(() => { /* the disk is full, say */ });
  host.close(why);
});

// ---------- zoom ----------

let zoomTimer;
function setZoom(next) {
  const bounded = Math.min(27, Math.max(-6, next));
  zoom = bounded;
  applyZoom();
  host.saveZoom(zoom);
  showSize(BASE_FONT + zoom);
}
/** Changes the text size in this workspace's terminals only; null goes back to the usual one. */
function setTextSize(step) {
  current.textSize = step === null ? undefined : Math.max(-6 - zoom, Math.min(27 - zoom, (current.textSize || 0) + step)) || undefined;
  for (const tab of tabsOf(current)) views.get(tab.id)?.zoom();
  save();
  showSize(BASE_FONT + zoom + (current.textSize || 0));
}
function showSize(size) {
  const badge = $('zoom');
  badge.textContent = `${Math.round((size / BASE_FONT) * 100)}%`;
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
let emptyHint = '';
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
  choices = typeof listed === 'function' ? listed(query) : listed.filter((item) => item.always || matches(item.search, query))
    .sort((a, b) => (a.always ? 1 : 0) - (b.always ? 1 : 0) || exact(a) - exact(b));
  selected = Math.min(selected, Math.max(0, choices.length - 1));
  $('picker-list').replaceChildren(...(choices.length
    ? choices.map((item, index) => el('button', { className: index === selected ? 'selected' : '', onclick: () => choose(item) },
      el('span', { textContent: item.name }),
      ...(item.path ? [el('small', { className: 'path', textContent: item.path })] : []),
      el('small', { textContent: item.detail || (item.group && choices.find((c) => c.group === item.group) === item ? item.group : '') })))
    : [el('p', { textContent: typeof listed === 'function' && query.trim().length < 2 ? emptyHint : 'Nothing matches.' })]));
  $('picker-list').querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
}
/** `items` is the list to filter, or a function that finds the items for a query. */
function openPicker(label, items, hint = 'Type two letters or more.') {
  emptyHint = hint;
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
    { name: 'Open another folder…', detail: keyName(keys().shown('Mod+Shift+O')), always: true, run: pickFolder },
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
$('picker').addEventListener('close', () => { if (!renaming) refocus(); });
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
/** Has the program redraw at the top; what was on screen moves into the history. */
function clearScreen() {
  const tab = activeTab(focusedPane());
  const { term } = views.get(tab.id);
  if (!term) return;
  term.options.scrollOnEraseInDisplay = true;
  setTimeout(() => { term.options.scrollOnEraseInDisplay = false; }, 500);
  host.write(tab.id, '\f');
}
function openFind() {
  const view = focusedView();
  if (!view?.search && !view?.web) return;
  $('find').hidden = false;
  const selection = view.term?.getSelection();
  if (selection && !selection.includes('\n')) $('find-input').value = selection;
  $('find-input').select();
  $('find-input').focus();
  if ($('find-input').value) findStep(1, true);
}
function findStep(step, incremental = false) {
  const view = focusedView();
  const query = $('find-input').value;
  if (view?.web) {
    view.web.onCount((at, total) => { $('find-count').textContent = total ? `${at} of ${total}` : 'No results'; });
    if (query) view.web.find(query, step > 0); else { view.web.clear(); $('find-count').textContent = ''; }
    return;
  }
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
  copyMode?.follow();
  for (const view of views.values()) { view.search?.clearDecorations(); view.web?.clear(); }
  refocus();
}
$('find-input').addEventListener('input', () => findStep(1, true));
$('find-input').addEventListener('keydown', (event) => {
  event.stopPropagation();
  if (event.key === 'Enter' || event.key === 'F3') { event.preventDefault(); findStep(event.shiftKey ? -1 : 1); }
  if (event.key === 'Escape') { event.preventDefault(); closeFind(); }
});
/** Searches every terminal, and what the ones not opened yet showed before ATC last closed. */
async function searchTerminals() {
  const all = places().flatMap((w) => tabsOf(w).filter(isTerminal).map((tab) => ({ tab, w })));
  const find = terminalSearch(all.map(({ tab, w }) => ({ term: views.get(tab.id)?.started ? views.get(tab.id).term : null, tab, w })).filter(({ term }) => term));
  const past = (await Promise.all(all.filter(({ tab }) => restored.has(tab.id)).map(async (about) => plainLines(await host.readHistory(about.tab.id)).map((text) => ({ ...about, text }))))).flat();
  openPicker('Search every terminal', (query) => {
    const now = find(query).map(({ term, about: { tab, w }, row, text, at, length }) => ({
      name: text.trim(), detail: `${w.name} · ${titleOf(tab)}`, run: () => { activate(tab.id); showMatch(term, row, at, length); } }));
    const wanted = query.trim().toLowerCase();
    const before = wanted.length < 2 ? [] : past.filter(({ text }) => text.toLowerCase().includes(wanted)).slice(0, 200)
      .map(({ tab, w, text }) => ({ name: text.trim(), detail: `${w.name} · ${titleOf(tab)}`, run: () => openAt(tab, text, wanted) }));
    return [...now, ...before].slice(0, 200);
  });
}
function showMatch(term, row, at, length) {
  term.scrollToLine(Math.max(0, row - Math.floor(term.rows / 2)));
  term.select(at, row, length);
}
/** Opens a terminal from the last session, and goes to a line it showed then once it is back. */
async function openAt(tab, line, wanted) {
  activate(tab.id);
  const { term } = views.get(tab.id);
  for (let tries = 0; tries < 40; tries++) {
    const { active } = term.buffer;
    for (let row = active.length - 1; row >= 0; row--) {
      const text = active.getLine(row).translateToString(true);
      const at = text.toLowerCase().indexOf(wanted);
      if (at >= 0 && line.includes(text.trim())) return showMatch(term, row, at, wanted.length);
    }
    await new Promise((done) => { setTimeout(done, 100); });
  }
}

let copyMode = null;
function toggleCopyMode() {
  if (copyMode) return copyMode.end();
  const view = focusedView();
  if (!view?.term) return;
  copyMode = startCopyMode(view, { copy: host.writeClipboard, search: openFind, step: findStep, ended: () => { copyMode = null; } });
}
$('find-prev').addEventListener('click', () => findStep(-1));
$('find-next').addEventListener('click', () => findStep(1));
$('find-close').addEventListener('click', closeFind);
for (const id of ['find-prev', 'find-next', 'find-close']) $(id).addEventListener('mousedown', (event) => event.preventDefault());
async function pickFolder() {
  const folder = await host.pickFolder();
  if (folder) openFolder(folder);
}

const closeOthers = () => { const pane = focusedPane(); closeTabs(pane.tabs.filter((tab) => tab !== activeTab(pane) && !tab.pinned)); };
const groupPicked = () => newGroup(bulk(current));
const foldGroup = () => { if (current.group) toggleCollapse(groupById(current.group)); };
/** The alerts waiting, newest first. */
function showAlerts() {
  const items = workspaces.flatMap((w) => tabsOf(w).filter((tab) => tab.unread).map((tab) => (
    { name: titleOf(tab), path: tab.message || '', detail: w.name, search: `${titleOf(tab)} ${w.name} ${tab.message || ''}`, at: tab.alertedAt || 0, run: () => activate(tab.id) })));
  openPicker('Go to an alert', items.sort((a, b) => b.at - a.at));
}

// ---------- layout templates ----------

const saveTemplates = async (templates) => useSettings(await host.saveSettings({ templates }));
/** Saves the workspace's splits and tabs under the name typed. */
function saveTemplate() {
  const keep = (name) => saveTemplates([...settings.templates.filter((each) => each.name !== name), { name, workspace: capture(current) }]);
  openPicker('Name this layout', (query) => {
    const name = query.trim();
    const same = settings.templates.filter((each) => matches(each.name, query));
    return [...(name && !same.some((each) => each.name === name) ? [{ name: `Save as “${name}”`, detail: 'New template', run: () => keep(name) }] : []),
      ...same.map((each) => ({ name: each.name, detail: 'Replace', run: () => keep(each.name) }))];
  }, 'Type a name.');
}
function openTemplate({ name, workspace }) {
  const made = addWorkspace(workspace.folder);
  Object.assign(made, rebuild(workspace, uid), { name: made.name === baseName(workspace.folder) || made.name === 'Home' ? name : made.name });
  selectWorkspace(made);
}
const templateItems = (detail, run) => settings.templates.map((each) => ({ name: each.name, path: tilde(each.workspace.folder), detail, search: each.name, run: () => run(each) }));
const showTemplates = () => openPicker('New workspace from a template', templateItems('Template', openTemplate));
const deleteTemplate = () => openPicker('Delete a template', templateItems('Delete', ({ name }) => saveTemplates(settings.templates.filter((each) => each.name !== name))));

// ---------- the right sidebar ----------

/** What the agents and terminals are waiting for, most pressing first. */
function feedItems() {
  const order = { needs_input: 0, alert: 1, working: 2, idle: 3 };
  return places().flatMap((w) => tabsOf(w).flatMap((tab) => {
    const agent = agents.get(tab.id);
    if (!agent && !tab.unread) return [];
    const state = agent ? stateOf(agent) : 'alert';
    return [{ state, label: agent ? STATUS[state].label : 'Alert', title: agent ? taskOf(tab, agent) : titleOf(tab), at: tab.alertedAt || agent?.at || 0,
      detail: [w.name, tab.unread && tab.message].filter(Boolean).join(' · '), run: () => activate(tab.id) }];
  })).sort((a, b) => order[a.state] - order[b.state] || b.at - a.at);
}
const chatTab = (chat) => places().flatMap(tabsOf).find((tab) => tab.chat?.id === chat.id && (agents.has(tab.id) || !views.get(tab.id)?.started));
/** Goes on with a past chat, in a workspace on its folder. */
function openChat(chat) {
  const open = chatTab(chat);
  if (open) return activate(open.id);
  const slashes = (path) => path.replaceAll('\\', '/').toLowerCase();
  const inside = (w) => slashes(chat.cwd) === slashes(w.folder) || slashes(chat.cwd).startsWith(`${slashes(w.folder)}/`);
  if (!inside(current)) {
    const w = workspaces.find((each) => each.folder !== home && inside(each));
    if (w) selectWorkspace(w);
  }
  inDock = false;
  openTabBeside(activeTab(focusedPane()).id, { ...newTerminalTab(chat.cwd), run: resumeCommand(chat) });
}
/** Puts a file's path at the prompt of the focused terminal, or the last one used. */
function insertPath(path) {
  const pane = focusedPane();
  const tab = [activeTab(pane), ...pane.tabs, ...tabsOf(current)].find(isTerminal);
  if (!tab) return;
  activate(tab.id);
  const text = /\s/.test(path) ? `"${path}" ` : `${path} `;
  setTimeout(() => views.get(tab.id).term.paste(text), 50);
}
const TOGGLE_RIGHT = 'Mod+Alt+E';
const right = createRightSidebar({
  folder: () => current.folder, openFile: (path, line) => { inDock = false; openFile(path, line); }, menu, insertPath, openChat, isOpen: (chat) => Boolean(chatTab(chat)), feed: feedItems, drawDock,
  asker: ({ surface }) => { const found = locate(surface); return found && `${found.workspace.name} · ${agents.has(surface) ? taskOf(found.tab, agents.get(surface)) : titleOf(found.tab)}`; }, goTo: (id) => activate(id),
  toggleKeys: () => keys().shown(TOGGLE_RIGHT), leave: () => { inDock = false; refocus(); }, changed: () => render(),
  focusDock: () => { if (dock.root) focusPane(dock.pane); },
});
const toggleRightFocus = () => { if (right.isOpen() && !right.hasFocus()) right.focus(); else if (right.isOpen()) { inDock = false; refocus(); } else right.show(localStorage.rightMode || 'files'); };

// ---------- canvas ----------

function switchCanvas() {
  if (inDock) return;
  toggleCanvas(current, panesOf(current.root));
  render();
}
const onCanvas = (action) => () => { const canvas = canvasOf(current); if (canvas) action(canvas); };
const CANVAS_COMMANDS = [
  ['Canvas: Show Focused Pane', 'Mod+Alt+Shift+R', onCanvas((canvas) => canvas.reveal(current.pane))],
  ['Canvas: Overview', 'Mod+Alt+O', onCanvas((canvas) => canvas.overview())],
  ['Canvas: Zoom In', '', onCanvas((canvas) => canvas.zoomBy(1.2))],
  ['Canvas: Zoom Out', '', onCanvas((canvas) => canvas.zoomBy(1 / 1.2))],
  ['Canvas: Actual Size', '', onCanvas((canvas) => canvas.zoomReset())],
  ['Canvas: Tidy Panes', 'Mod+Alt+Y', onCanvas((canvas) => canvas.arrange('tidy'))],
  ...[['Align Left Edges', 'left'], ['Align Right Edges', 'right'], ['Align Top Edges', 'top'], ['Align Bottom Edges', 'bottom'],
    ['Equalize Widths', 'widths'], ['Equalize Heights', 'heights'], ['Distribute Horizontally', 'across'], ['Distribute Vertically', 'down']]
    .map(([name, command]) => [`Canvas: ${name}`, '', onCanvas((canvas) => canvas.arrange(command))]),
];

const showSettings = () => openSettings($('settings'), useSettings, { commands: COMMANDS.filter(([, keys]) => keys !== 'Alt+F4'), codeOf });
$('settings').addEventListener('close', () => { render(); refocus(); });

const COMMANDS = [
  ['Command Palette…', 'Mod+Shift+P', () => showCommands()],
  ['Go to Workspace or Recent Folder…', 'Mod+P', showQuickOpen],
  ['Open Recent Folder…', '', showPicker],
  ['Open Folder…', 'Mod+Shift+O', pickFolder],
  ['New Workspace', 'Mod+Shift+N', newWorkspace],
  ['New Tab', 'Mod+Shift+T', newTab],
  ['Reopen Closed Tab', 'Mod+Alt+Shift+T', reopenTab],
  ['Next Tab', 'Mod+Shift+]', () => cycleTab(1)],
  ['Previous Tab', 'Mod+Shift+[', () => cycleTab(-1)],
  ['Close Tab', 'Mod+Shift+W', closeCurrentTab],
  ['Close Other Tabs', 'Mod+Alt+T', closeOthers],
  ['Move Tab Left', 'Mod+Shift+PageUp', () => shiftTab(-1)],
  ['Move Tab Right', 'Mod+Shift+PageDown', () => shiftTab(1)],
  ['Move Tab to New Workspace', '', () => moveTabToNewWorkspace(activeTab(focusedPane()).id)],
  ['Split Right', 'Mod+Right', () => split('row')],
  ['Split Down', 'Mod+Shift+E', () => split('column')],
  ['New Pane (Auto Layout)', 'Mod+Alt+Shift+N', newPaneAutoLayout],
  ['Split Workspace…', '', showBesidePicker],
  ['Show Only This Workspace', '', showOnly],
  ['Next Workspace', isMac ? 'Mod+Ctrl+]' : 'Mod+Alt+]', () => cycleWorkspace(1)],
  ['Previous Workspace', isMac ? 'Mod+Ctrl+[' : 'Mod+Alt+[', () => cycleWorkspace(-1)],
  ['Rename Workspace…', 'Mod+Shift+R', () => rename(current)],
  ['Rename Tab…', 'Mod+Alt+R', () => renameTab(activeTab(focusedPane()))],
  ['Close Workspace', 'Mod+Alt+W', () => closeWorkspaces([current])],
  ['Move Workspace Up', 'Mod+Alt+Shift+[', () => moveWorkspace(current, -1)],
  ['Move Workspace Down', 'Mod+Alt+Shift+]', () => moveWorkspace(current, 1)],
  ['Group Selected Workspaces', 'Mod+Shift+G', groupPicked],
  ['Fold or Unfold Group', 'Mod+Alt+G', foldGroup],
  ['Show Alerts…', 'Mod+Shift+I', showAlerts],
  ['Go to Latest Alert', 'Mod+Shift+U', nextUnread],
  ['Leave Alert for Later and Go to Next', 'Mod+Alt+Shift+U', laterAndNext],
  ['Mark All as Read', '', markAllRead],
  ['Go to Last Prompt', 'Mod+Alt+B', goToLastPrompt],
  ['Mark Workspace as Read or Unread', 'Mod+Alt+U', () => toggleUnread(current)],
  ['Back', 'Mod+[', () => travel(-1)],
  ['Forward', 'Mod+]', () => travel(1)],
  ['Show or Hide Sidebar', 'Mod+Shift+B', toggleSidebar],
  ['Zoom In', 'Mod+=', () => setZoom(zoom + 1)],
  ['Zoom Out', 'Mod+-', () => setZoom(zoom - 1)],
  ['Reset Zoom', 'Mod+0', () => setZoom(0)],
  ['Larger Text in This Workspace', 'Mod+Alt+Shift+=', () => setTextSize(1)],
  ['Smaller Text in This Workspace', 'Mod+Alt+Shift+-', () => setTextSize(-1)],
  ['Usual Text Size in This Workspace', 'Mod+Alt+Shift+0', () => setTextSize(null)],
  ['Put Idle Agents to Sleep: On or Off', '', async () => useSettings(await host.saveSettings({ hibernate: !settings.hibernate }))],
  ['Clear Terminal', isMac ? 'Mod+K' : 'Mod+Shift+K', clearTerminal],
  ['Clear Screen, Keep History', 'Mod+Alt+K', clearScreen],
  ['Find…', 'Mod+Shift+F', openFind],
  ['Search Every Terminal…', 'Mod+Alt+F', searchTerminals],
  ['Copy Mode', 'Mod+Shift+M', toggleCopyMode],
  ['Text Box', 'Mod+Shift+A', toggleTextBox],
  ['Attach File to Text Box…', 'Mod+Alt+Shift+A', attachToTextBox],
  ['Open Browser', 'Mod+Shift+L', () => openWeb()],
  ['Split Browser Right', 'Mod+Alt+D', () => splitWeb('row')],
  ['Split Browser Down', 'Mod+Alt+Shift+D', () => splitWeb('column')],
  ['Browser: Design Mode', 'Mod+Alt+M', onPage((view) => view.designMode())],
  ['Browser: Focus Mode', 'Mod+Alt+Enter', onPage((view) => view.focusMode())],
  ['Browser: React Grab', 'Mod+Alt+Shift+G', toggleReactGrab],
  ['View Changes', 'Mod+Alt+V', openDiff],
  ['Show or Hide Right Sidebar', TOGGLE_RIGHT, () => right.toggle()],
  ['Go to Right Sidebar and Back', 'Mod+Alt+Shift+E', toggleRightFocus],
  ['Find in Files…', 'Mod+Alt+Shift+F', () => right.show('find')],
  ...MODES.filter(([id]) => id !== 'find').map(([id, label]) => [`Right Sidebar: ${label}`, '', () => right.show(id)]),
  ['Canvas Layout', 'Mod+Alt+C', switchCanvas],
  ...CANVAS_COMMANDS,
  ['Workspace Checklist…', 'Mod+Alt+L', () => showChecklist(current)],
  ['Mark Workspace as Done', 'Mod+;', () => mark(current, 'done')],
  ['Next Workspace Status', 'Mod+Shift+;', () => mark(current, nextStatus(statusOf(current, statesOf(current)) || 'todo'))],
  ['Save Layout as Template…', 'Mod+Alt+S', saveTemplate],
  ['New Workspace from Template…', '', showTemplates],
  ['Delete Template…', '', deleteTemplate],
  ['Zoom Split', 'Mod+Shift+Enter', toggleSplitZoom],
  ['Equalize Splits', 'Mod+Alt+=', equalizeSplits],
  ['Settings…', 'Mod+,', showSettings],
  ['Full Screen', 'F11', host.fullScreen],
  ['New Window', 'Mod+Alt+N', host.newWindow],
  ['Move Workspace to New Window', '', () => { if (workspaces.length > 1) moveToWindow([current]); }],
  ['Close Window', isMac ? 'Mod+Ctrl+W' : 'Alt+F4', host.closeWindow],
  ['Quit ATC', '', host.quit],
];
const keys = () => bindings(COMMANDS, settings.shortcuts);
/** Tells web pages which keys stay the app's. Ctrl+Right moves by word in a page's fields. */
function sendPageKeys() {
  const { keysFor } = keys();
  const each = (list, name) => list.map((key) => `${name}+${key}`);
  const arrows = ['Left', 'Right', 'Up', 'Down'];
  const numbers = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  // The second keys some commands have. Pages copy and paste for themselves.
  const more = [[withShift, 'Mod+Shift+'], [withAlt, 'Mod+Alt+'], [withAltShift, 'Mod+Alt+Shift+']]
    .flatMap(([table, held]) => Object.keys(table).filter((code) => !['KeyV', 'KeyC'].includes(code)).map((code) => held + nameOf(code)));
  host.webKeys([...COMMANDS.map(([name, usual]) => keysFor(name, usual)), ...more, ...PAGE_KEYS, ...each(numbers, 'Mod'), ...each(numbers, isMac ? 'Ctrl' : 'Alt'),
    ...each(['Tab', 'Shift+Tab'], isMac ? 'Ctrl' : 'Mod'), ...each(arrows, 'Mod+Alt'), ...each(arrows, 'Mod+Alt+Shift'), ...each(arrows, 'Alt+Shift')].filter((held) => held && held !== 'Mod+Right'));
}
const showCommands = () => openPicker('Run a command', COMMANDS.map(([name, usual, run]) => ({ name, detail: keyName(keys().keysFor(name, usual)), search: name, run })));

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
  const view = focusedView();
  if (!text) return;
  if (view.term && !isField(document.activeElement)) view.term.paste(text);
  else if (isField(document.activeElement)) document.execCommand('insertText', false, text);
}
const withShift = {
  KeyT: newTab,
  KeyW: closeCurrentTab,
  KeyD: () => split('row'),
  KeyE: () => split('column'),
  KeyO: pickFolder,
  KeyN: newWorkspace,
  KeyR: () => rename(current),
  KeyK: clearTerminal,
  KeyF: openFind,
  KeyM: toggleCopyMode,
  Enter: toggleSplitZoom,
  NumpadEnter: toggleSplitZoom,
  BracketLeft: () => cycleTab(-1),
  BracketRight: () => cycleTab(1),
  KeyB: toggleSidebar,
  KeyP: showCommands,
  KeyU: nextUnread,
  KeyI: showAlerts,
  KeyG: groupPicked,
  PageUp: () => shiftTab(-1),
  PageDown: () => shiftTab(1),
  KeyV: paste,
  KeyC: () => { const text = focusedView().term?.getSelection() || String(getSelection()); if (text) host.writeClipboard(text); },
};

const withAlt = {
  KeyN: host.newWindow,
  KeyW: () => closeWorkspaces([current]),
  KeyR: () => renameTab(activeTab(focusedPane())),
  KeyT: closeOthers,
  KeyU: () => toggleUnread(current),
  KeyG: foldGroup,
  KeyF: searchTerminals,
  KeyB: goToLastPrompt,
  KeyK: clearScreen,
  Equal: () => { const canvas = canvasOf(current); if (canvas) canvas.zoomBy(1.2); else equalizeSplits(); },
  Minus: onCanvas((canvas) => canvas.zoomBy(1 / 1.2)),
  Digit0: onCanvas((canvas) => canvas.zoomReset()),
};
const withAltShift = {
  KeyT: reopenTab,
  KeyN: newPaneAutoLayout,
  KeyU: laterAndNext,
  Equal: Object.assign(() => setTextSize(1), { repeats: true }),
  Minus: Object.assign(() => setTextSize(-1), { repeats: true }),
  Digit0: () => setTextSize(null),
  BracketLeft: () => moveWorkspace(current, -1),
  BracketRight: () => moveWorkspace(current, 1),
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
  ',': 'Comma', '=': 'Equal', '+': 'Equal', '-': 'Minus', '_': 'Minus' };
function codeOf(event) {
  if (event.code) return event.code;
  const { key } = event;
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return CODES[key] || key;
}
window.addEventListener('mousedown', () => { picked = null; }, true);
window.addEventListener('keydown', (event) => {
  if ($('picker').open || $('settings').open || event.target.closest?.('#workspaces input, .tab input, #find, #checklist, .ask-text')) return;
  // AltGr reports itself as Ctrl+Alt, but writes a letter such as € or ą.
  if (event.getModifierState?.('AltGraph')) return;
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
  // Any key pressed elsewhere than in its own terminal ends copy mode.
  if (copyMode && copyMode.view !== focusedView()) copyMode.end();
  const held = keysOf(event, code);
  const command = keys().find(held);
  if (command) return run(command);
  // A page, or a file being read, has keys of its own.
  const own = !right.hasFocus() || inDock ? focusedView()?.command?.(held) : null;
  if (own) return run(own);
  // Copy mode takes the keys its terminal would get.
  if (copyMode?.key(event)) { event.preventDefault(); event.stopPropagation(); return; }
  // The usual keys of a command that was given others.
  if (command === null) return;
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
  if (mod(event) && event.altKey) {
    const action = (event.shiftKey ? withAltShift : withAlt)[code];
    if (action) return run(action);
  }
  if (code === 'F11') return run(host.fullScreen);
  if (isMac && code === 'KeyW' && event.metaKey && event.ctrlKey) return run(host.closeWindow);
  if (code === 'Escape' && !$('find').hidden) return run(closeFind);
  if (code === 'F3' && !$('find').hidden) return run(() => findStep(event.shiftKey ? -1 : 1));
  // In the Markdown editor the arrows move the cursor.
  if (plainMod && code === 'ArrowRight' && !isField(event.target)) return run(() => split('row'));
  if (plainMod && code === 'KeyP') return run(showQuickOpen);
  if (plainMod && code === 'Comma') return run(showSettings);
  if (plainMod && code === 'BracketLeft') return run(() => travel(-1));
  if (plainMod && code === 'BracketRight') return run(() => travel(1));
  const arrow = /^Arrow(\w+)$/.exec(code)?.[1].toLowerCase();
  if (arrow && mod(event) && event.altKey) return run(() => (event.shiftKey ? moveTabToward : movePaneFocus)(arrow));
  if (arrow && event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) return run(repeating(() => resizePane(arrow)));

  const usual = held && held !== 'Mod+Right' && COMMANDS.find(([, wanted]) => wanted === held);
  if (usual) return run(usual[2]);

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

host.onData((id, data) => {
  const view = views.get(id);
  if (!view?.term) return;
  view.changed = true;
  view.at = Date.now();
  view.term.write(data, () => host.drawn(id, data.length));
});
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
host.onWebKey((input) => document.body.dispatchEvent(new KeyboardEvent('keydown', { ...input, bubbles: true, cancelable: true })));
host.onMarkdownChanged((id) => views.get(id)?.load());
host.onFocusTab(activate);
host.onRequests((list) => right.asked(list));
onChecklistDone((w) => attention(activeTab(panesOf(w.root).find((pane) => pane.id === w.pane) || panesOf(w.root)[0]).id, 'Every checklist item is done.'));
answerCommands({
  sleeper, isRestored: (tab) => restored.has(tab.id), isShown: (tab) => views.has(tab.id), useSettings,
  label: (tab, text) => { if (text) labels.set(tab.id, text); else labels.delete(tab.id); },
  locate, panesOf, places, tabsOf, statesOf, titleOf, viewOf, splitPane, closeTab, moveTab, attention, addWorkspace, selectWorkspace, newWebTab, newTerminalTab, newFileTab, showChecklist, render,
  current: () => current, goTo: activate, fail: (message) => { throw new Error(message); },
  closeWorkspace: (w) => closeWorkspace(w), changed: () => { drawWorkspaces(); save(); },
  focused: () => ({ workspace: current, pane: current.pane, tab: activeTab(focusedPane()).id, inDock }),
  restore(before) { if (workspaces.includes(before.workspace)) { current = before.workspace; if (panesOf(current.root).some((pane) => pane.id === before.pane)) current.pane = before.pane; } inDock = before.inDock && Boolean(dock.root); },
});
if (platform !== 'win32') {
  setInterval(async () => {
    const tab = activeTab(focusedPane());
    if (!isTerminal(tab) || !document.hasFocus()) return;
    const cwd = await host.cwd(tab.id);
    if (cwd && cwd !== tab.cwd) { tab.cwd = cwd; drawChrome(); save(); }
  }, 4000);
}

workspaces = session?.workspaces || [];
takeIn(workspaces, live);
groups = session?.groups || [];
if (session?.dock?.root) { Object.assign(dock, session.dock); takeIn([dock], {}); }
normalize();
if (session?.beside && idsOf(session.beside).every((id) => workspaces.some((w) => w.id === id))) beside = session.beside;
applyZoom();
sendPageKeys();
$('header').append(tool('dock', 'Show or hide the right sidebar', () => right.toggle(), TOGGLE_RIGHT));
if (workspaces.length) selectWorkspace(workspaces.find((w) => w.id === session.current) || workspaces[0]);
else openFolder(home);
right.draw();
right.refresh();
if (right.showsDock()) render();
refreshBranches();
setInterval(() => { if (document.hasFocus()) refreshBranches(); }, 3000);
refreshAgents();
setInterval(() => { if (!document.hidden) refreshAgents(); }, 1000);
document.body.dataset.ready = 'true';
host.ready();
if (new URLSearchParams(location.search).has('test')) window.testViews = views;
