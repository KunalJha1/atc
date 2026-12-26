// What a `cmux` command has this window do. Nothing here moves your keyboard
// unless the command asks for it.
import { addItem, editItem, inferred, moveItem, removeItem, setItem, setItems, setStatus, statusOf, nextStatus, todoOf } from './checklist.js';
import { forget, rememberOlder, visited } from './profiles.js';
import { askSignIn, endSignIn } from './sign-in.js';

const { host } = window;

/** `app` is what these need of the app; see where it is made in app.js. */
export function answerCommands(app) {
  const { locate, panesOf, places, tabsOf } = app;
  const typeOf = (tab) => (tab.web ? 'browser' : tab.diff ? 'diff' : tab.subagent ? 'agent' : tab.file ? 'file' : 'terminal');
  const tabOf = ({ surface }) => locate(surface) || app.fail('That tab is closed.');
  const workspaceOf = ({ workspace }) => places().find((each) => each.id === workspace) || app.fail('That workspace is closed.');
  const spotOf = (tab) => { const { workspace, pane } = locate(tab.id); return { workspace: workspace.id, pane: pane.id, surface: tab.id }; };
  const states = (workspace) => app.statesOf(workspace);
  /** Runs `change`, then puts the keyboard back where it was, unless `focus`. */
  const quietly = (focus, change) => {
    const before = app.focused();
    const result = change();
    if (!focus) app.restore(before);
    app.render();
    return result;
  };
  /** Adds `tab` to a pane, on one side of it, or 'beside' it: in the next pane that shows such a tab. */
  function put(found, tab, direction, focus) {
    const { workspace, pane } = found;
    return quietly(focus, () => {
      const kind = typeOf(tab);
      const next = direction === 'beside' && panesOf(workspace.root).find((each) => each !== pane && each.tabs.some((other) => typeOf(other) === kind));
      if (next || !direction) {
        const into = next || pane;
        into.tabs.push(tab);
        if (focus || next) into.active = tab.id;
        if (focus) app.goTo(tab.id);
      } else {
        const shown = workspace.pane;
        app.splitPane(workspace, pane, { id: crypto.randomUUID(), tabs: [tab], active: tab.id }, direction === 'beside' ? 'right' : direction);
        if (focus) app.goTo(tab.id); else workspace.pane = shown;
      }
      return spotOf(tab);
    });
  }
  /** A tab out of sight starts too: something may be waiting for it. */
  const start = (tab) => app.viewOf(tab).start();

  const pagesOf = (workspace) => tabsOf(workspace).filter((tab) => tab.web);
  const methods = {
    /** The web pages of a workspace, for the sessions of `cmux browser repl`; null when it is in another window. */
    pages({ workspace: id }) {
      const workspace = places().find((each) => each.id === id);
      if (!workspace) return null;
      const front = panesOf(workspace.root).toSorted((a, b) => (b.id === workspace.pane) - (a.id === workspace.pane)).map((pane) => pane.active || pane.tabs[0].id);
      const selected = front.find((each) => locate(each)?.tab.web);
      return { surface: front[0], pages: pagesOf(workspace).map((tab) => ({ id: tab.id, title: tab.title || '', url: tab.web.url, profile: tab.web.profile, partition: tab.web.partition, selected: tab.id === selected, started: app.isShown(tab) })) };
    },
    keepFocus: (params) => app.viewOf(tabOf(params).tab).keepFocus(params.on),
    drive: (params) => app.viewOf(tabOf(params).tab).drive(params),
    label(params) { const { tab } = tabOf(params); app.label(tab, params.label); app.render(); },
    visits: ({ profile }) => visited(profile),
    signIn: (params) => askSignIn(params),
    signInOver: ({ number }) => endSignIn(number),
    tree: () => ({ workspaces: places().map((w) => ({ id: w.id, name: w.name, folder: w.folder, dock: w.id === 'dock', selected: w === app.current(), pinned: Boolean(w.pinned), status: statusOf(w, states(w)) || inferred(states(w)),
      panes: panesOf(w.root).map((pane) => ({ id: pane.id, focused: pane.id === w.pane, surfaces: pane.tabs.map((tab) => ({ id: tab.id, type: typeOf(tab), title: app.titleOf(tab), url: tab.web?.url, profile: tab.web?.profile, file: tab.file, selected: tab.id === (pane.active || pane.tabs[0].id) })) })) })) }),
    async create(params) {
      const { type, url, profile, command, direction, focus, cwd } = params;
      const found = tabOf(params);
      const folder = cwd || found.tab.cwd || found.workspace.folder;
      const tab = type === 'browser' ? app.newWebTab(url, profile || found.tab.web?.profile, params.partition) : app.newTerminalTab(folder);
      if (command) tab.run = command;
      const spot = put(found, tab, direction, focus);
      await start(tab);
      return spot;
    },
    visited: ({ profile, pages }) => rememberOlder(profile, pages),
    forget: ({ profile }) => forget(profile),
    async createWorkspace({ name, folder, command, focus }) {
      const workspace = quietly(focus, () => { const added = app.addWorkspace(folder); if (name) added.name = name; if (command) added.root.tabs[0].run = command; if (focus) app.goTo(added.root.active); return added; });
      const [tab] = tabsOf(workspace);
      await start(tab);
      return spotOf(tab);
    },
    selectWorkspace: (params) => app.selectWorkspace(workspaceOf(params)),
    closeWorkspace: (params) => app.closeWorkspace(workspaceOf(params)),
    renameWorkspace(params) { workspaceOf(params).name = params.title; app.render(); },
    focus({ surface, front }) {
      const { pane } = tabOf({ surface });
      // To the front of its pane, or also with the keyboard.
      if (front) quietly(false, () => { pane.active = surface; }); else app.goTo(surface);
    },
    close: ({ surface }) => { tabOf({ surface }); const before = app.focused(); app.closeTab(surface); if (before.tab !== surface) { app.restore(before); app.render(); } },
    move(params) {
      tabOf(params);
      const pane = places().flatMap((w) => panesOf(w.root)).find((each) => each.id === params.to) || app.fail('That pane is closed.');
      quietly(params.focus, () => app.moveTab(params.surface, pane, params.index));
    },
    rename(params) { tabOf(params).tab.name = params.title || undefined; app.render(); },
    async send(params) {
      const { tab } = tabOf(params);
      await start(tab);
      const view = app.viewOf(tab);
      if (params.paste) view.term.paste(params.text); else { host.write(tab.id, params.text); view.at = Date.now(); view.draft = !/[\r\x03\x15\x1b]$/.test(params.text); }
    },
    async read(params) {
      const { term } = app.viewOf(tabOf(params).tab);
      if (params.selection) return term.getSelection();
      await new Promise((done) => { term.write('', done); });
      const { active } = term.buffer;
      const lines = [];
      for (let y = params.all || params.lines ? 0 : active.baseY; y < active.length; y++) {
        const line = active.getLine(y);
        if (line.isWrapped && lines.length) lines[lines.length - 1] += line.translateToString(true); else lines.push(line.translateToString(true));
      }
      while (lines.length && !lines.at(-1)) lines.pop();
      return (params.lines ? lines.slice(-params.lines) : lines).join('\n');
    },
    hibernate(params) {
      const { tab } = tabOf(params);
      const why = app.sleeper.reason({ tab, view: app.isRestored(tab) ? null : app.viewOf(tab) });
      return why ? app.fail(why) : app.sleeper.lay(tab);
    },
    wake(params) { const { tab } = tabOf(params); return tab.asleep ? start(tab) : app.fail('No agent sleeps there.'); },
    settings: async ({ change }) => { app.useSettings(await host.saveSettings(change)); },
    notify: (params) => app.attention(tabOf(params).tab.id, params.body),
    openFile(params) {
      const found = tabOf(params);
      const open = tabsOf(found.workspace).find((tab) => tab.file === params.file);
      if (open) { quietly(params.focus, () => { locate(open.id).pane.active = open.id; if (params.focus) app.goTo(open.id); }); return spotOf(open); }
      return put(found, app.newFileTab(params.file), params.direction || 'beside', params.focus);
    },
    openDiff(params) {
      const { source, cwd, focus } = params;
      const found = tabOf(params);
      return put(found, { id: crypto.randomUUID(), title: 'Changes', diff: { cwd, source, terminal: found.tab.id } }, 'beside', focus);
    },
    uncover: (params) => app.viewOf(tabOf(params).tab).uncover(params.on),
    zoomPage: (params) => app.viewOf(tabOf(params).tab).zoomPage(params),
    page: async (params) => app.viewOf(tabOf(params).tab).pageId(),
    status(params) {
      const workspace = workspaceOf(params);
      const { set } = params;
      const now = () => statusOf(workspace, states(workspace));
      if (set) {
        setStatus(workspace, set === 'auto' ? null : set === 'none' ? undefined : set === 'cycle' ? nextStatus(now() || inferred(states(workspace))) : set, states(workspace));
        app.changed();
      }
      const auto = inferred(states(workspace));
      return { effective: now() || auto, inferred: auto, override: now() && now() !== auto ? now() : null };
    },
    todo(params) {
      const workspace = workspaceOf(params);
      const { action, id, text, state, items, to } = params;
      const list = () => todoOf(workspace).items;
      if (action === 'open') app.showChecklist(workspace);
      if (action === 'add') { const item = addItem(workspace, text) || app.fail('The list is full.'); if (state && state !== 'pending') setItem(workspace, item.id, state); }
      if (action === 'state') setItem(workspace, id, state);
      if (action === 'edit') editItem(workspace, id, { text });
      if (action === 'remove') removeItem(workspace, id);
      if (action === 'clear') setItems(workspace, []);
      if (action === 'set') setItems(workspace, items);
      if (action === 'move') { const at = () => list().findIndex((item) => item.id === id); for (let left = list().length; left > 0 && at() !== to; left--) moveItem(workspace, id, Math.sign(to - at())); }
      if (action !== 'list' && action !== 'open') app.changed();
      return { items: list().map((item) => ({ id: item.id, text: item.text, state: item.state })) };
    },
  };
  host.onAsk(async (number, method, params) => {
    try { host.answer(number, { value: await methods[method](params || {}) }); } catch (error) { host.answer(number, { error: error.message }); }
  });
}
