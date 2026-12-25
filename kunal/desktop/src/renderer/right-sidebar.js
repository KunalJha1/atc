// The sidebar on the right: the workspace's files, a search through them, past
// chats, what the agents are waiting for, and a dock for terminals and pages.
import { el, keyName, patch, tool } from './dom.js';
import { icon } from './icons.js';
import { drawRequests } from './requests.js';

const { host } = window;
export const MODES = [['files', 'Files', 'files'], ['find', 'Find', 'find'], ['vault', 'Vault', 'vault'], ['feed', 'Feed', 'feed'], ['dock', 'Dock', 'dock']];
const WIDTH = { min: 200, max: 900, usual: 300 };

const ago = (at) => {
  const minutes = Math.floor((Date.now() - at) / 60000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
};
/** A button that leaves the keyboard where it is. */
const row = (className, title, onclick, ...children) => el('button', { className, title, onclick }, ...children);

/**
 * `app` is what the sidebar needs of it: folder(), openFile(path, line), menu(items),
 * insertPath(path), openChat(chat), isOpen(chat), feed(), drawDock(), changed().
 */
export function createRightSidebar(app) {
  const element = document.getElementById('right');
  const bar = el('div', { className: 'right-modes' });
  const body = el('div', { className: 'right-body' });
  const grip = el('div', { className: 'right-grip' });
  element.append(bar, body, grip);
  let mode = MODES.some(([id]) => id === localStorage.rightMode) ? localStorage.rightMode : 'files';
  const isOpen = () => document.body.classList.contains('right-open');

  const setWidth = (width) => {
    const bounded = Math.min(WIDTH.max, Math.max(WIDTH.min, Math.min(width, window.innerWidth - 320)));
    document.documentElement.style.setProperty('--right', `${bounded}px`);
    return bounded;
  };
  setWidth(Number(localStorage.right) || WIDTH.usual);
  grip.addEventListener('pointerdown', (down) => {
    grip.setPointerCapture(down.pointerId);
    grip.onpointermove = (event) => { localStorage.right = setWidth(window.innerWidth - event.clientX); };
    grip.onpointerup = () => { grip.onpointermove = null; };
  });

  // ---------- files ----------

  const tree = el('div', { className: 'tree', tabIndex: 0, ariaLabel: 'Files' });
  const unfolded = new Set();
  const listings = new Map(); // folder -> its entries, for the folders shown
  let treeRoot = '';
  let states = {};
  let chosen = null;
  const separator = () => (treeRoot.includes('\\') ? '\\' : '/');
  const relative = (path) => (path.startsWith(treeRoot) ? path.slice(treeRoot.length).replace(/^[\\/]/, '') : path);

  function fileRows(folder, depth) {
    return (listings.get(folder) || []).flatMap((entry) => {
      const open = entry.directory && unfolded.has(entry.path);
      const changed = entry.directory ? Object.keys(states).some((path) => path.startsWith(entry.path + separator())) && '•' : states[entry.path];
      const item = row(`file${entry.path === chosen ? ' chosen' : ''}${changed ? ` state-${changed === '•' ? 'some' : changed}` : ''}`, entry.path, () => { chosen = entry.path; act(entry); },
        el('span', { className: `chevron${open ? ' open' : ''}${entry.directory ? '' : ' none'}` }, icon('chevron')), icon(entry.directory ? 'files' : 'document'),
        el('span', { className: 'name', textContent: entry.name }), el('small', { textContent: changed || '' }));
      item.style.paddingLeft = `${6 + depth * 12}px`;
      item.dataset.path = entry.path;
      item.dataset.directory = entry.directory ? '1' : '';
      return [item, ...(open ? fileRows(entry.path, depth + 1) : [])];
    });
  }
  const drawFiles = () => {
    const rows = fileRows(treeRoot, 0);
    patch(tree, rows.length ? rows : [el('p', { textContent: 'This folder is empty.' })]);
  };
  async function readFiles() {
    const root = app.folder();
    if (root !== treeRoot) { treeRoot = root; listings.clear(); states = {}; chosen = null; }
    const folders = [root, ...[...unfolded].filter((path) => path.startsWith(root))];
    const found = await Promise.all(folders.map((folder) => host.listFolder(folder).catch(() => [])));
    const next = await host.gitStatus(root);
    if (root !== treeRoot) return;
    folders.forEach((folder, i) => listings.set(folder, found[i]));
    states = next || {};
    drawFiles();
  }
  const act = async (entry) => {
    if (!entry.directory) { drawFiles(); return app.openFile(entry.path); }
    if (unfolded.has(entry.path)) unfolded.delete(entry.path);
    else { unfolded.add(entry.path); listings.set(entry.path, await host.listFolder(entry.path).catch(() => [])); }
    drawFiles();
  };
  // Rows are redrawn as files change, so the list listens for them all.
  tree.addEventListener('contextmenu', (event) => {
    const path = event.target.closest('.file')?.dataset.path;
    if (!path) return;
    const directory = Boolean(event.target.closest('.file').dataset.directory);
    chosen = path;
    drawFiles();
    app.menu([
      ...(directory ? [] : [['Open', () => app.openFile(path)]]),
      ['Insert Path in Terminal', () => app.insertPath(path)],
      null,
      ['Copy Path', () => host.writeClipboard(path)],
      ['Copy Relative Path', () => host.writeClipboard(relative(path))],
      null,
      ['Show in File Manager', () => host.showFile(path)],
    ]);
  });
  tree.addEventListener('keydown', (event) => {
    const rows = [...tree.querySelectorAll('.file')];
    const at = rows.findIndex((each) => each.dataset.path === chosen);
    const pick = (index) => { const next = rows[Math.max(0, Math.min(rows.length - 1, index))]; if (next) { chosen = next.dataset.path; drawFiles(); tree.querySelector('.chosen')?.scrollIntoView({ block: 'nearest' }); } };
    const entry = rows[at] && { path: chosen, directory: Boolean(rows[at].dataset.directory) };
    const action = {
      ArrowDown: () => pick(at + 1), ArrowUp: () => pick(at - 1), Home: () => pick(0), End: () => pick(rows.length - 1),
      ArrowRight: () => { if (entry?.directory && !unfolded.has(entry.path)) act(entry); else pick(at + 1); },
      ArrowLeft: () => {
        if (entry?.directory && unfolded.has(entry.path)) return act(entry);
        const parent = chosen?.slice(0, chosen.lastIndexOf(separator()));
        pick(rows.findIndex((each) => each.dataset.path === parent));
      },
      Enter: () => { if (entry) act(entry); },
    }[event.key];
    if (!action || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    action();
  });
  // A click picks a row but leaves the keyboard on the list, for the arrows.
  tree.addEventListener('mousedown', (event) => { event.preventDefault(); tree.focus(); });

  // ---------- find ----------

  const query = el('input', { type: 'text', placeholder: 'Find in files', spellcheck: false, ariaLabel: 'Find in files' });
  const matchCase = el('button', { className: 'toggle', textContent: 'Aa', title: 'Match case', ariaPressed: 'false' });
  const regex = el('button', { className: 'toggle', textContent: '.*', title: 'Regular expression', ariaPressed: 'false' });
  const count = el('p', { className: 'find-total' });
  const results = el('div', { className: 'found-list' });
  const finder = el('div', { className: 'finder' }, el('div', { className: 'find-row' }, query, matchCase, regex), count, results);
  let findTimer = null;
  async function find() {
    clearTimeout(findTimer);
    const text = query.value;
    if (text.length < 2) { count.textContent = text ? 'Type two letters or more.' : ''; return results.replaceChildren(); }
    count.textContent = 'Searching…';
    const root = app.folder();
    foundIn = root;
    const answer = await host.searchFolder(root, text, { matchCase: matchCase.ariaPressed === 'true', regex: regex.ariaPressed === 'true' });
    if (!answer || text !== query.value) return; // a newer search took over
    const files = Map.groupBy(answer.found, (each) => each.name);
    count.textContent = answer.error || (answer.found.length ? `${answer.found.length}${answer.more ? '+' : ''} in ${files.size} ${files.size === 1 ? 'file' : 'files'}` : 'Nothing found.');
    const slash = root.includes('\\') ? '\\' : '/';
    results.replaceChildren(...[...files].map(([name, lines]) => el('details', { open: true }, el('summary', { title: name }, el('b', { textContent: name.split('/').pop() }), el('small', { textContent: name.split('/').slice(0, -1).join('/') }), el('span', { className: 'count', textContent: lines.length })),
      ...lines.map(({ line, text: said }) => row('found-line', `${name}:${line}`, () => app.openFile(`${root}${slash}${name.replaceAll('/', slash)}`, line), el('i', { textContent: line }), el('code', { textContent: said.trim() }))))));
  }
  query.addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(find, 250); });
  query.addEventListener('keydown', (event) => { if (event.key === 'Enter') find(); if (event.key === 'Escape') app.leave(); });
  for (const button of [matchCase, regex]) button.addEventListener('click', () => { button.ariaPressed = String(button.ariaPressed !== 'true'); find(); });

  // ---------- vault ----------

  let foundIn = null;
  const chatFilter = el('input', { type: 'text', placeholder: 'Search past chats', spellcheck: false, ariaLabel: 'Search past chats' });
  const here = el('button', { className: 'toggle', textContent: 'This folder', title: 'Only chats in this folder', ariaPressed: localStorage.vaultHere === '' ? 'false' : 'true' });
  const chatList = el('div', { className: 'chat-list' });
  const vault = el('div', { className: 'finder' }, el('div', { className: 'find-row' }, chatFilter, here), chatList);
  let chats = null;
  const within = (path, folder) => { const [a, b] = [path, folder].map((p) => p.replaceAll('\\', '/').toLowerCase()); return a === b || a.startsWith(`${b}/`); };
  const drawChats = () => {
    const words = chatFilter.value.toLowerCase().split(/\s+/).filter(Boolean);
    const list = (chats || []).filter((chat) => (here.ariaPressed !== 'true' || within(chat.cwd, app.folder())) && words.every((word) => `${chat.title} ${chat.cwd} ${chat.agent}`.toLowerCase().includes(word)));
    const rows = list.map((chat) => Object.assign(row('chat', `${chat.title}\n${chat.cwd}`, () => app.openChat(chat),
      el('b', { textContent: chat.title }), el('small', {}, el('span', { textContent: `${chat.agent} · ${chat.cwd.split(/[\\/]/).pop()}` }), el('span', { textContent: app.isOpen(chat) ? 'open' : ago(chat.at) }))), { name: chat.id }));
    patch(chatList, rows.length ? rows : [el('p', { textContent: chats === null ? 'Reading past chats…' : 'No chats found.' })]);
  };
  const readChats = async () => { drawChats(); chats = await host.chats().catch(() => []); drawChats(); };
  chatFilter.addEventListener('input', drawChats);
  chatFilter.addEventListener('keydown', (event) => { if (event.key === 'Enter') chatList.querySelector('.chat')?.click(); if (event.key === 'Escape') app.leave(); });
  here.addEventListener('click', () => { here.ariaPressed = String(here.ariaPressed !== 'true'); localStorage.vaultHere = here.ariaPressed === 'true' ? '1' : ''; drawChats(); });

  // ---------- feed ----------

  const asked = el('div', { className: 'requests' });
  const feedList = el('div');
  const feed = el('div', { className: 'feed' }, asked, feedList);
  let requests = [];
  const drawFeed = () => {
    const rows = app.feed().map(({ state, label, title, detail, run }) => {
      const item = row(`feed-item ${state}`, title, null, el('span', { className: 'feed-state', textContent: label }), el('b', { textContent: title }), el('small', { textContent: detail }));
      item.run = run;
      return item;
    });
    drawRequests(asked, requests, { about: app.asker, open: ({ surface }) => app.goTo(surface) });
    patch(feedList, rows.length ? rows : [el('p', { textContent: 'No agents are running and nothing is waiting for you.' })]);
    // Rows that stayed keep going to the right place.
    [...feedList.children].forEach((item, i) => { item.run = rows[i]?.run; });
  };
  feed.addEventListener('click', (event) => event.target.closest('.feed-item')?.run());

  // ---------- the sidebar itself ----------

  const contents = { files: () => tree, find: () => finder, vault: () => vault, feed: () => feed, dock: () => app.drawDock() };
  const drawBar = () => {
    bar.replaceChildren(...MODES.map(([id, label, image]) => {
      const button = tool(image, label, () => sidebar.show(id));
      button.classList.toggle('on', id === mode);
      button.ariaPressed = String(id === mode);
      if (id === 'feed' && requests.length) button.append(el('i', { className: 'count', textContent: requests.length }));
      return button;
    }), el('span', { className: 'space' }), tool('close', `Hide the right sidebar (${keyName(app.toggleKeys())})`, () => sidebar.toggle()));
  };
  const refresh = () => {
    if (!isOpen()) return;
    if (mode === 'files') readFiles();
    if (mode === 'vault') readChats();
    if (mode === 'feed') drawFeed();
  };
  const draw = () => { drawBar(); body.replaceChildren(...(isOpen() ? [contents[mode]()] : [])); };
  const sidebar = {
    isOpen,
    /** Whether the dock's terminals are on screen. */
    showsDock: () => isOpen() && mode === 'dock',
    /** Shows one of the tools, and gives it the keyboard. */
    show(id, { focus = true } = {}) {
      mode = id;
      localStorage.rightMode = id;
      document.body.classList.add('right-open');
      localStorage.rightOpen = '1';
      draw();
      app.changed();
      refresh();
      if (focus) sidebar.focus();
    },
    toggle() {
      if (!isOpen()) return sidebar.show(mode, { focus: false });
      document.body.classList.remove('right-open');
      localStorage.rightOpen = '';
      draw();
      app.changed();
      app.leave();
    },
    focus() {
      if (mode === 'dock') return app.focusDock();
      ({ files: tree, find: query, vault: chatFilter, feed })[mode].focus();
      if (mode === 'find') query.select();
    },
    hasFocus: () => element.contains(document.activeElement),
    draw, refresh,
    /** The workspace changed: show the new one's files and chats. */
    follow() {
      if (!isOpen()) return;
      if (mode === 'files' && app.folder() !== treeRoot) readFiles();
      if (mode === 'vault') drawChats();
      if (mode === 'find' && query.value && app.folder() !== foundIn) find();
    },
    /** What Claude asks permission for changed. */
    asked(list) { requests = list; drawBar(); sidebar.feedChanged(); },
    /** Something an agent does changed. */
    feedChanged() { if (isOpen() && mode === 'feed') drawFeed(); },
  };
  feed.tabIndex = 0;
  document.body.classList.toggle('right-open', localStorage.rightOpen === '1');
  setInterval(() => { if (isOpen() && mode === 'files' && document.hasFocus()) readFiles(); }, 3000);
  return sidebar;
}
