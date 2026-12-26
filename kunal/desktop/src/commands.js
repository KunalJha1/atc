// The `cmux` command on Windows and Linux. Names, arguments and answers follow
// the Mac's (CLI/cmux.swift), for the parts of the app that exist here.
const os = require('node:os');
const path = require('node:path');
const browser = require('./browser');

const HELP = `Usage: cmux [--json] [--id-format refs|uuids|both] <command> [arguments]

Commands act on the terminal they run in, unless told otherwise with
--surface, --pane or --workspace. A handle is a ref such as surface:3, a UUID,
or a number counted from 0. New panes and pages leave your keyboard where it is;
--focus true goes there.

Where things are
  identify | tree [--all] | current-workspace | ping | version
  workspace list | list-windows | list-panes | list-pane-surfaces [--pane <pane>]

Workspaces
  workspace create [--name <name>] [--cwd <folder>] [--command <text>] [--focus true]
  workspace select|close <workspace> | workspace rename <workspace> --title <name>
  workspace status [set <todo|working|needs-attention|review|done|auto|none> | cycle]
  todo list | add <text> | check|uncheck|start|rm <n> | edit <n> <text> | move <n> <to> | clear | set <json> | open

Panes and tabs
  new-split <left|right|up|down> [--command <text>]
  new-pane [--type terminal|browser] [--direction <direction>] [--url <url>] [--command <text>]
  new-surface [--type terminal|browser] [--pane <pane>] [--url <url>] [--cwd <folder>] [--command <text>]
  focus-pane <pane> | focus-surface <surface> | close-surface [--surface <surface>]
  move-surface --surface <surface> --pane <pane> | rename-tab [--surface <surface>] <name>

Terminals
  send [--surface <surface>] <text>       \\n sends Enter
  send-key [--surface <surface>] <key>    enter, tab, escape, up, ctrl+c, shift+tab, ...
  read-screen [--surface <surface>] [--lines <n>] [--scrollback]

Agents
  agent hibernate|wake <surface>          Ends an idle agent out of sight, or goes on with its chat
  agent-hibernation on|off                The same for the longest idle, once many run

Show and tell
  notify [--title <title>] [--subtitle <text>] --body <text>
  open <file, folder or url> | markdown open <file> [--direction <direction>]
  diff [--source unstaged|staged|branch|last-turn] [--cwd <folder>]
  browser <command>                       see cmux browser --help

Other agents
  hooks setup [agent] | hooks uninstall [agent]   Shows what Cursor, Gemini, Copilot, OpenCode and others do`;

class Fail extends Error {}
const fail = (message) => { throw new Fail(message); };

/** Splits `args` into `opts` and the `rest`. `values` take a value; `flags` do not. */
function parse(name, args, values = [], flags = []) {
  const opts = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { rest.push(...args.slice(i + 1)); break; }
    const [, key, given] = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(arg) || [];
    if (!key) { rest.push(arg); continue; }
    if (flags.includes(key)) opts[key] = true;
    else if (values.includes(key)) {
      const value = given ?? args[++i];
      if (value === undefined || value === '') fail(`${name}: --${key} requires a value`);
      opts[key] = value;
    } else fail(`${name}: unknown option --${key}`);
  }
  return { opts, rest };
}
const only = (name, rest, max) => { if (rest.length > max) fail(`${name}: unexpected argument ${rest[max]}`); return rest; };
const truth = (value) => (value === undefined ? false : /^(true|1|yes|on)$/i.test(value) || (/^(false|0|no|off)$/i.test(value) ? false : fail(`Expected true or false, not ${value}`)));
const oneOf = (value, list, what) => (list.includes(value) ? value : fail(`${what} must be one of ${list.join(', ')}`));

// ---------- names ----------

// Short names last while the app runs: "surface:3" stays the same tab.
const refs = { window: new Map(), workspace: new Map(), pane: new Map(), surface: new Map() };
function refOf(kind, id) {
  if (!refs[kind].has(id)) refs[kind].set(id, refs[kind].size + 1);
  return `${kind}:${refs[kind].get(id)}`;
}
const named = (kind, id) => (id === undefined || id === null ? {} : { [`${kind}_id`]: String(id), [`${kind}_ref`]: refOf(kind, id) });
const own = (kind, id) => ({ id: String(id), ref: refOf(kind, id) });
/** Leaves the short names, the UUIDs or both in an answer. */
function pickIds(value, format) {
  if (Array.isArray(value)) return value.map((each) => pickIds(each, format));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => {
    if (format === 'both') return true;
    const other = format === 'uuids' ? key.replace(/ref$/, 'id') : key.replace(/id$/, 'ref');
    return other === key || !(other in value);
  }).map(([key, each]) => [key, pickIds(each, format)]));
}

const folderOf = (cwd, text) => {
  let name = text.replace(/^~(?=$|[\\/])/, os.homedir());
  // As Git Bash writes a drive.
  if (process.platform === 'win32') name = name.replace(/^\/([a-z])(?=\/|$)/i, (_all, drive) => `${drive.toUpperCase()}:/`);
  return path.resolve(cwd || os.homedir(), name);
};

const KEYS = { enter: '\r', return: '\r', tab: '\t', 'shift+tab': '\x1b[Z', backtab: '\x1b[Z', escape: '\x1b', esc: '\x1b', space: ' ', backspace: '\x7f', delete: '\x1b[3~',
  up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', home: '\x1b[H', end: '\x1b[F', pageup: '\x1b[5~', pagedown: '\x1b[6~', 'shift+enter': '\x1b\r' };
function keyText(name) {
  const key = name.toLowerCase().replaceAll('-', '+').replace(/^control\+/, 'ctrl+');
  if (KEYS[key]) return KEYS[key];
  const letter = /^ctrl\+([a-z[\]\\])$/.exec(key)?.[1];
  if (letter) return String.fromCharCode(letter.toUpperCase().charCodeAt(0) & 31);
  return [...name].length === 1 ? name : fail(`send-key: unknown key ${name}`);
}

/**
 * Makes the command. `ask(window, method, params)` has a window do something,
 * `windows()` lists them as `{ id, focused }`.
 */
function createCommands({ ask, windows, version, openPath, repl }) {
  /** Everything that is open, and where the caller is in it. */
  async function look(request) {
    const all = await Promise.all(windows().map(async ({ id, focused }) => ({ id, focused, ...await ask(id, 'tree') })));
    const spots = all.flatMap((window) => window.workspaces.flatMap((workspace) => workspace.panes.flatMap((pane) => pane.surfaces.map((surface) => ({ window, workspace, pane, surface })))));
    const front = all.find((window) => window.focused) || all[0];
    if (!front) fail('No window is open.');
    const inFront = (workspace) => { const pane = workspace.panes.find((each) => each.focused) || workspace.panes[0]; return spots.find((each) => each.pane === pane && each.surface.selected); };
    const focused = inFront(front.workspaces.find((each) => each.selected));
    const caller = spots.find((each) => each.surface.id === request.surface) || null;
    return { all, spots, front, focused, caller, inFront };
  }
  const idOf = (kind, handle, list) => {
    const text = String(handle).trim();
    const number = /^(?:\w+:)?(\d+)$/.exec(text)?.[1];
    const found = text.startsWith(`${kind}:`) ? list.find((id) => refOf(kind, id) === text)
      : number && !text.includes(':') ? list[Number(number)] : list.find((id) => String(id).toLowerCase() === text.toLowerCase());
    return found ?? fail(`There is no ${kind} ${text}. See cmux tree --all.`);
  };
  /** The tab a command is about: as the options say, or the caller's. */
  async function target(request, opts, { need } = {}) {
    const seen = await look(request);
    const { spots } = seen;
    let spot = seen.caller || seen.focused;
    if (opts.window) {
      const window = seen.all.find((each) => each.id === idOf('window', opts.window, seen.all.map(({ id }) => id)));
      spot = seen.inFront(window.workspaces.find((each) => each.selected));
    }
    if (opts.workspace) {
      const id = idOf('workspace', opts.workspace, [...new Set(spots.map(({ workspace }) => workspace.id))]);
      if (spot.workspace.id !== id) spot = seen.inFront(spots.find(({ workspace }) => workspace.id === id).workspace);
    }
    if (opts.pane) {
      const id = idOf('pane', opts.pane, opts.pane.includes(':') || opts.pane.includes('-') ? spots.map(({ pane }) => pane.id) : spot.workspace.panes.map(({ id: each }) => each));
      spot = spots.find(({ pane, surface }) => pane.id === id && surface.selected);
    }
    if (opts.surface) {
      const id = idOf('surface', opts.surface, opts.surface.includes(':') || opts.surface.includes('-') ? spots.map(({ surface }) => surface.id) : spot.workspace.panes.flatMap(({ surfaces }) => surfaces.map(({ id: each }) => each)));
      spot = spots.find(({ surface }) => surface.id === id);
    }
    if (need && spot.surface.type !== need) fail(`${refOf('surface', spot.surface.id)} is not a ${need}.`);
    return { ...seen, spot, act: (method, params) => ask(spot.window.id, method, { surface: spot.surface.id, pane: spot.pane.id, workspace: spot.workspace.id, ...params }) };
  }
  const place = ({ window, workspace, pane, surface }) => ({ ...named('window', window.id), ...named('workspace', workspace.id), ...named('pane', pane.id), ...named('surface', surface.id),
    surface_type: surface.type, is_browser_surface: surface.type === 'browser', file_path: surface.file || null });
  const ok = (payload, kinds = ['surface', 'workspace']) => ({ payload, text: ['OK', ...kinds.map((kind) => payload[`${kind}_ref`]).filter(Boolean)].join(' ') });
  const where = (spot, extra = {}, kinds) => ok({ ...named('window', spot.window.id), ...named('workspace', spot.workspace.id), ...named('pane', spot.pane.id), ...named('surface', spot.surface.id), ...extra }, kinds);
  const made = (spot, { workspace, pane, surface }, kinds = ['surface', 'pane', 'workspace']) => ok({ ...named('window', spot.window.id), ...named('workspace', workspace), ...named('pane', pane), ...named('surface', surface) }, kinds);

  const TO = ['workspace', 'window'];
  const TAB = [...TO, 'surface', 'pane'];

  /** Opens a pane or tab; `direction` is null for a tab. */
  async function create(name, request, args, direction, extra = []) {
    const { opts, rest } = parse(name, args, [...TAB, 'panel', 'type', 'url', 'command', 'focus', 'cwd', 'working-directory', ...extra]);
    if (opts.panel) opts.surface ??= opts.panel;
    const type = oneOf(opts.type || (opts.url ? 'browser' : 'terminal'), ['terminal', 'browser'], '--type');
    if (type === 'browser' && opts.command) fail(`${name}: --command only works with a terminal`);
    const { spot, act } = await target(request, opts);
    const side = direction === null || direction === 'beside' ? direction : oneOf(direction || rest[0] || opts.direction || 'right', ['left', 'right', 'up', 'down'], 'The direction');
    only(name, rest, direction === undefined ? 1 : 0);
    const folder = opts.cwd || opts['working-directory'];
    return made(spot, await act('create', { type, url: opts.url && browser.addressOf(opts.url), profile: opts.profile, command: opts.command?.trim() || undefined, direction: side, focus: truth(opts.focus), cwd: folder && folderOf(request.cwd, folder) }));
  }

  const workspaceLines = (window) => window.workspaces.filter(({ dock }) => !dock).map((w) => `${w.selected ? '* ' : '  '}${refOf('workspace', w.id)}  ${w.name}${w.selected ? '  [selected]' : ''}`);
  const workspaceJson = (w, index) => ({ ...own('workspace', w.id), index, title: w.name, current_directory: w.folder, selected: w.selected, pinned: w.pinned, status: w.status });

  const todoItem = async (request, opts, handle, name) => {
    const found = await target(request, opts);
    const { items } = await found.act('todo', { action: 'list' });
    const item = /^\d+$/.test(handle || '') ? items[Number(handle) - 1] : items.find(({ id }) => id === handle);
    if (!item) fail(handle ? `There is no item ${handle}. See cmux todo list.` : `Usage: cmux todo ${name} <n>`);
    return { ...found, item };
  };
  const todoAnswer = (spot, { items }, { listed } = {}) => {
    const completed = items.filter(({ state }) => state === 'completed').length;
    const progress = { completed, total: items.length, first_unchecked_text: items.find(({ state }) => state !== 'completed')?.text ?? null };
    const lines = items.length ? [...items.map(({ text, state }, i) => `${i + 1}. ${state === 'completed' ? '[x]' : state === 'in-progress' ? '[>]' : '[ ]'} ${text}`), `${completed}/${items.length} completed`] : ['No todo items.'];
    return { payload: { items, progress, ...named('window', spot.window.id), ...named('workspace', spot.workspace.id) }, text: listed ? lines.join('\n') : items.length ? `OK (${completed}/${items.length} completed)` : 'OK' };
  };
  async function todo(request, [sub, ...args]) {
    const { opts, rest } = parse(`todo ${sub || ''}`.trim(), args, [...TO, 'state', 'origin']);
    const text = rest.join(' ').trim();
    const STATE = { check: 'completed', uncheck: 'pending', start: 'in-progress' };
    if (sub === 'list' || sub === 'ls' || sub === 'clear' || sub === 'open') {
      only(`todo ${sub}`, rest, 0);
      const { spot, act } = await target(request, opts);
      return todoAnswer(spot, await act('todo', { action: sub === 'ls' ? 'list' : sub }), { listed: sub === 'list' || sub === 'ls' });
    }
    if (sub === 'add') {
      if (!text) fail('Usage: cmux todo add "text" [--state <pending|in-progress|completed>]');
      const { spot, act } = await target(request, opts);
      return todoAnswer(spot, await act('todo', { action: 'add', text, state: opts.state && oneOf(opts.state, Object.values(STATE), '--state') }));
    }
    if (sub === 'set') {
      let items;
      try { items = JSON.parse(text && text !== '-' ? text : request.stdin); } catch { fail('Usage: cmux todo set \'[{"text":"...","state":"pending"}]\' (or pipe the JSON on stdin)'); }
      items = Array.isArray(items) ? items : items?.items;
      if (!Array.isArray(items) || !items.every((item) => typeof item?.text === 'string')) fail('todo set expects a JSON array of {text, state?} objects');
      const { spot, act } = await target(request, opts);
      return todoAnswer(spot, await act('todo', { action: 'set', items: items.map((item) => ({ id: String(item.id || ''), text: item.text, state: Object.values(STATE).includes(item.state) ? item.state : 'pending' })) }), { listed: true });
    }
    if (STATE[sub] || ['rm', 'remove', 'edit', 'move', 'mv'].includes(sub)) {
      const { spot, act, item } = await todoItem(request, opts, rest[0], sub);
      const value = rest.slice(1).join(' ').trim();
      if (sub === 'edit' && !value) fail('Usage: cmux todo edit <n> "new text"');
      if ((sub === 'move' || sub === 'mv') && !/^[1-9]\d*$/.test(value)) fail('Usage: cmux todo move <n> <new n>');
      const change = STATE[sub] ? { action: 'state', state: STATE[sub] } : sub === 'edit' ? { action: 'edit', text: value } : sub.startsWith('m') ? { action: 'move', to: Number(value) - 1 } : { action: 'remove' };
      return todoAnswer(spot, await act('todo', { ...change, id: item.id }));
    }
    return fail(`Unknown todo command${sub ? ` ${sub}` : ''}. Try: add, list, check, uncheck, start, edit, rm, move, clear, set, open`);
  }

  async function workspace(request, [sub, ...args]) {
    const name = `workspace ${sub || ''}`.trim();
    if (sub === 'list') {
      const { all, front, caller } = await look(request);
      const window = caller?.window || front;
      return { payload: { ...named('window', window.id), workspaces: (args.includes('--all') ? all : [window]).flatMap((each) => each.workspaces.filter(({ dock }) => !dock).map(workspaceJson)) }, text: workspaceLines(window).join('\n') };
    }
    if (sub === 'create') {
      const { opts, rest } = parse(name, args, ['name', 'title', 'cwd', 'command', 'focus', 'window']);
      const { spot, act } = await target(request, opts);
      const folder = opts.cwd || rest[0];
      return made(spot, await act('createWorkspace', { name: opts.name || opts.title, folder: folderOf(request.cwd, folder || '.'), command: opts.command?.trim() || undefined, focus: truth(opts.focus) }), ['workspace', 'surface']);
    }
    if (sub === 'status') {
      const { opts, rest } = parse(name, args, TO);
      const set = rest[0] === 'set' ? oneOf(rest[1], ['todo', 'working', 'needs-attention', 'review', 'done', 'auto', 'none'], 'The status') : rest[0] === 'cycle' ? 'cycle' : rest[0] ? fail(`Unknown workspace status command ${rest[0]}`) : undefined;
      const { spot, act } = await target(request, opts);
      const status = await act('status', { set });
      return { payload: { ...status, ...named('workspace', spot.workspace.id) }, text: `${status.effective}\ninferred: ${status.inferred}\noverride: ${status.override || 'none (auto)'}` };
    }
    if (['close', 'select', 'rename'].includes(sub)) {
      const { opts, rest } = parse(name, args, [...TO, 'title']);
      opts.workspace ??= rest.shift() ?? (sub === 'rename' ? undefined : fail(`Usage: cmux ${name} <workspace>`));
      const title = opts.title || rest.join(' ');
      if (sub === 'rename' && !title) fail('Usage: cmux workspace rename <workspace> --title <name>');
      const { spot, act } = await target(request, opts);
      if (spot.workspace.dock) fail('The dock can not be closed, selected or renamed.');
      // Closing its own workspace ends the command before it can answer.
      if (sub === 'close' && spot.workspace.panes.some((pane) => pane.surfaces.some(({ id }) => id === request.surface))) setTimeout(() => act('closeWorkspace').catch(() => {}), 200);
      else await act(`${sub}Workspace`, { title });
      return where(spot, {}, ['workspace']);
    }
    return fail(`Unknown workspace command${sub ? ` ${sub}` : ''}. Try: list, create, select, close, rename, status`);
  }

  async function tree(request, args) {
    const { opts } = parse('tree', args, TO, ['all']);
    const { all, spot, caller, focused } = await target(request, opts);
    const shown = (opts.all ? all : [spot.window]).map((window, index) => ({ window, index, workspaces: window.workspaces.filter((w) => !opts.workspace || w.id === spot.workspace.id) }));
    const lines = shown.flatMap(({ window, workspaces }) => {
      const branch = (list, draw) => list.flatMap((each, i) => { const last = i === list.length - 1; const [head, ...more] = draw(each); return [`${last ? '└── ' : '├── '}${head}`, ...more.map((line) => `${last ? '    ' : '│   '}${line}`)]; });
      return [`window ${refOf('window', window.id)}${window.focused ? ' [current]' : ''}`, ...branch(workspaces, (w) => [`workspace ${refOf('workspace', w.id)} "${w.name}"${w.selected ? ' [selected]' : ''}`,
        ...branch(w.panes, (pane) => [`pane ${refOf('pane', pane.id)}${pane.focused ? ' [focused]' : ''}`,
          ...branch(pane.surfaces, (s) => [`surface ${refOf('surface', s.id)} [${s.type}] "${s.title}"${s.selected ? ' [selected]' : ''}${s.id === request.surface ? ' ◀ here' : ''}`])])])];
    });
    return { text: lines.join('\n'), payload: { active: place(focused), caller: caller && place(caller), windows: shown.map(({ window, index, workspaces }) => ({ ...own('window', window.id), index, current: window.focused, workspace_count: window.workspaces.length,
      workspaces: workspaces.map((w, i) => ({ ...workspaceJson(w, i), panes: w.panes.map((pane, j) => ({ ...own('pane', pane.id), index: j, focused: pane.focused, surface_count: pane.surfaces.length,
        surfaces: pane.surfaces.map((s, k) => ({ ...own('surface', s.id), index: k, type: s.type, title: s.title, url: s.url ?? null, file_path: s.file ?? null, selected: s.selected, here: s.id === request.surface })) })) })) })) } };
  }

  const COMMANDS = {
    ping: () => ({ text: 'PONG', payload: { pong: true } }),
    version: () => ({ text: `ATC ${version}`, payload: { version } }),
    async identify(request, args) {
      const { opts } = parse('identify', args, TAB);
      const { caller, focused, spot } = await target(request, opts);
      const payload = { app: 'ATC', version, platform: process.platform, caller: Object.keys(opts).length ? place(spot) : caller && place(caller), focused: place(focused) };
      return { payload, json: true };
    },
    tree,
    workspace,
    todo,
    'list-workspaces': (request, args) => workspace(request, ['list', ...args]),
    'new-workspace': (request, args) => workspace(request, ['create', ...args]),
    'select-workspace': (request, args) => workspace(request, ['select', ...args]),
    'close-workspace': (request, args) => workspace(request, ['close', ...args]),
    'rename-workspace': (request, args) => workspace(request, ['rename', ...args]),
    async 'current-workspace'(request) { const { caller, focused } = await look(request); const { workspace: w } = caller || focused; return { payload: named('workspace', w.id), text: refOf('workspace', w.id) }; },
    async 'list-windows'(request) {
      const { all } = await look(request);
      return { payload: { windows: all.map((window, index) => ({ ...own('window', window.id), index, key: window.focused, workspace_count: window.workspaces.length })) }, text: all.map((window) => `${window.focused ? '* ' : '  '}${refOf('window', window.id)}`).join('\n') };
    },
    async 'list-panes'(request, args) {
      const { opts } = parse('list-panes', args, TO);
      const { spot: { workspace: w, window } } = await target(request, opts);
      return { payload: { ...named('window', window.id), ...named('workspace', w.id), panes: w.panes.map((pane, index) => ({ ...own('pane', pane.id), index, focused: pane.focused, surface_count: pane.surfaces.length })) },
        text: w.panes.map((pane) => `${pane.focused ? '* ' : '  '}${refOf('pane', pane.id)}  [${pane.surfaces.length} surface${pane.surfaces.length === 1 ? '' : 's'}]${pane.focused ? '  [focused]' : ''}`).join('\n') };
    },
    async 'list-pane-surfaces'(request, args) {
      const { opts } = parse('list-pane-surfaces', args, [...TO, 'pane']);
      const { spot: { workspace: w, pane } } = await target(request, opts);
      return { payload: { ...named('workspace', w.id), ...named('pane', pane.id), surfaces: pane.surfaces.map((s, index) => ({ ...own('surface', s.id), index, type: s.type, title: s.title, url: s.url ?? null, selected: s.selected })) },
        text: pane.surfaces.map((s) => `${s.selected ? '* ' : '  '}${refOf('surface', s.id)}  ${s.title}${s.selected ? '  [selected]' : ''}`).join('\n') };
    },
    'new-split': (request, [direction, ...args]) => (/^--/.test(direction || '') ? create('new-split', request, [direction, ...args]) : create('new-split', request, args, oneOf(direction, ['left', 'right', 'up', 'down'], 'new-split: the direction'))),
    'new-pane': (request, args) => create('new-pane', request, args, undefined, ['direction']),
    'new-surface': (request, args) => create('new-surface', request, args, null),
    async 'focus-pane'(request, args) {
      const { opts, rest } = parse('focus-pane', args, [...TO, 'pane']);
      opts.pane ??= rest[0] ?? fail('focus-pane requires --pane <pane>');
      const { spot, act } = await target(request, opts);
      await act('focus');
      return where(spot, {}, ['pane', 'workspace']);
    },
    async 'focus-surface'(request, args) {
      const { opts, rest } = parse('focus-surface', args, TAB);
      opts.surface ??= rest[0] ?? fail('focus-surface requires a surface');
      const { spot, act } = await target(request, opts);
      await act('focus');
      return where(spot);
    },
    async 'close-surface'(request, args) {
      const { opts, rest } = parse('close-surface', args, TAB);
      opts.surface ??= rest[0];
      const { spot, act } = await target(request, opts);
      // Closing its own terminal ends the command before it can answer.
      if (spot.surface.id === request.surface) setTimeout(() => act('close').catch(() => {}), 200); else await act('close');
      return where(spot);
    },
    async 'move-surface'(request, args) {
      const { opts, rest } = parse('move-surface', args, [...TAB, 'index', 'focus']);
      opts.surface ??= rest[0] ?? fail('move-surface requires --surface <surface>');
      if (!opts.pane) fail('move-surface requires --pane <pane>');
      const { pane, surface: _surface, ...others } = opts;
      const to = (await target(request, { ...others, pane })).spot;
      const { spot, act } = await target(request, { surface: opts.surface });
      if (to.window.id !== spot.window.id) fail('A tab can not move to another window from here. Move its workspace from the sidebar.');
      await act('move', { to: to.pane.id, index: opts.index === undefined ? undefined : Number(opts.index), focus: truth(opts.focus) });
      return made(spot, { workspace: to.workspace.id, pane: to.pane.id, surface: spot.surface.id });
    },
    async 'rename-tab'(request, args) {
      const { opts, rest } = parse('rename-tab', args, [...TAB, 'title']);
      const { spot, act } = await target(request, opts);
      await act('rename', { title: opts.title || rest.join(' ') });
      return where(spot);
    },
    async send(request, args) {
      const { opts, rest } = parse('send', args, TAB, ['paste', 'force']);
      const text = rest.join(' ') || fail('send requires text');
      const { spot, act } = await target(request, opts, { need: 'terminal' });
      await act('send', opts.paste ? { text, paste: true } : { text: text.replaceAll('\\n', '\r').replaceAll('\\r', '\r').replaceAll('\\t', '\t') });
      return where(spot);
    },
    async 'send-key'(request, args) {
      const { opts, rest } = parse('send-key', args, TAB, ['force']);
      const text = keyText(only('send-key', rest, 1)[0] ?? fail('send-key requires a key'));
      const { spot, act } = await target(request, opts, { need: 'terminal' });
      await act('send', { text });
      return where(spot);
    },
    async 'read-screen'(request, args) {
      const { opts, rest } = parse('read-screen', args, [...TAB, 'lines'], ['scrollback', 'selection']);
      only('read-screen', rest, 0);
      if (opts.lines && !/^[1-9]\d*$/.test(opts.lines)) fail('--lines must be greater than 0');
      const { spot, act } = await target(request, opts, { need: 'terminal' });
      const text = await act('read', { lines: Number(opts.lines) || undefined, all: opts.scrollback, selection: opts.selection });
      return { payload: { ...named('surface', spot.surface.id), text }, text };
    },
    async 'agent-hibernation'(request, args) {
      const { opts, rest } = parse('agent-hibernation', args, TAB);
      const [verb, surface] = rest;
      if (verb === 'on' || verb === 'off') { const { act } = await target(request, opts); await act('settings', { change: { hibernate: verb === 'on' } }); return { payload: { enabled: verb === 'on' }, text: 'OK' }; }
      if (verb !== 'hibernate' && verb !== 'wake') fail('Usage: cmux agent-hibernation <on|off> | cmux agent <hibernate|wake> <surface>');
      opts.surface ??= surface ?? fail(`cmux agent ${verb} requires a surface`);
      const { spot, act } = await target(request, opts, { need: 'terminal' });
      await act(verb);
      return where(spot);
    },
    agent: (request, args) => COMMANDS['agent-hibernation'](request, args),
    async notify(request, args) {
      const { opts, rest } = parse('notify', args, [...TAB, 'title', 'subtitle', 'body']);
      const body = [opts.title, opts.subtitle, opts.body || rest.join(' ')].filter(Boolean).join(' — ') || fail('notify requires --body <text>');
      const { spot, act } = await target(request, opts);
      await act('notify', { body });
      return where(spot);
    },
    async open(request, args) {
      const { opts, rest } = parse('open', args, [...TAB, 'focus']);
      if (!rest.length) fail('Usage: cmux open <file, folder or url>...');
      const { spot, act } = await target(request, opts);
      let result = where(spot);
      for (const each of rest) {
        if (/^(https?:\/\/|localhost[:/])/i.test(each)) result = made(spot, await act('create', { type: 'browser', url: browser.addressOf(each), direction: 'beside', focus: truth(opts.focus) }));
        else {
          const file = folderOf(request.cwd, each);
          const kind = openPath(file);
          if (kind === 'none') fail(`There is no file or folder ${file}`);
          result = made(spot, await act(kind === 'folder' ? 'createWorkspace' : 'openFile', kind === 'folder' ? { folder: file, focus: truth(opts.focus) } : { file, focus: truth(opts.focus) }));
        }
      }
      return result;
    },
    async markdown(request, args) {
      const { opts, rest } = parse('markdown', args[0] === 'open' ? args.slice(1) : args, [...TAB, 'direction', 'focus']);
      const file = folderOf(request.cwd, only('markdown', rest, 1)[0] || fail('Usage: cmux markdown open <file>'));
      if (openPath(file) !== 'file') fail(`There is no file ${file}`);
      const { spot, act } = await target(request, opts);
      return made(spot, await act('openFile', { file, direction: oneOf(opts.direction || 'right', ['left', 'right', 'up', 'down'], '--direction'), focus: truth(opts.focus) }));
    },
    async diff(request, args) {
      const { opts, rest } = parse('diff', args, [...TAB, 'source', 'cwd', 'focus'], ['unstaged', 'staged', 'branch', 'last-turn']);
      only('diff', rest, 0);
      const source = oneOf(opts.source || ['staged', 'branch', 'last-turn'].find((each) => opts[each]) || 'unstaged', ['unstaged', 'staged', 'branch', 'last-turn'], '--source');
      const { spot, act } = await target(request, opts);
      return made(spot, await act('openDiff', { source: source === 'last-turn' ? 'turn' : source, cwd: folderOf(request.cwd, opts.cwd || '.'), focus: truth(opts.focus) }));
    },
    browser: async (request, args) => browser.run(args, { parse, fail, oneOf, folderOf: (text) => folderOf(request.cwd, text), create: (rest) => create('browser open', request, ['--type', 'browser', ...rest], 'beside', ['profile']),
      look: () => look(request), tellWindow: async (method, params) => ask((await look(request)).front.id, method, params),
      target: (opts) => target(request, opts), place, where, named }),
  };

  /** `cmux browser repl`: a session is its workspace's alone. */
  async function useRepl(request) {
    const { workspace, all, ...params } = request.repl;
    if (params.op === 'version') return { version };
    if (params.op !== 'guide') {
      const { caller, spots } = await look(request);
      if (!caller) fail('No workspace to bind the REPL session to');
      if (all) fail("--all-workspaces is refused in a terminal: a REPL call from a terminal acts only on its own workspace's sessions");
      if (workspace && idOf('workspace', workspace, [...new Set(spots.map((spot) => spot.workspace.id))]) !== caller.workspace.id) fail(`A REPL call from a terminal acts only on its own workspace's sessions; run it from a terminal of that workspace: ${workspace}`);
      params.at = caller.workspace.id;
    }
    return repl().run(params, params.at);
  }

  return async function run(request) {
    if (request.repl) { try { return { payload: await useRepl(request) }; } catch (error) { return { error: error.message }; } }
    const args = request.args.map(String);
    let json = false;
    let format = 'refs';
    // The app's own options work anywhere before `--`.
    for (let i = 0; i < args.length && args[i] !== '--';) {
      if (args[i] === '--json') { json = true; args.splice(i, 1); } else if (args[i] === '--id-format') { format = args.splice(i, 2)[1]; } else i += 1;
    }
    try {
      oneOf(format, ['refs', 'uuids', 'both'], '--id-format');
      const [name, ...rest] = args;
      if (!name || ['help', '--help', '-h'].includes(name)) return { out: HELP };
      if (name === '--version') return { out: `ATC ${version}` };
      if (!Object.hasOwn(COMMANDS, name)) fail(`cmux has no command ${name} here. See cmux help.`);
      if (rest.includes('--help') || rest.includes('-h')) return { out: name === 'browser' ? browser.HELP : HELP };
      const { payload, text, json: always } = await COMMANDS[name](request, rest);
      return { out: json || always ? JSON.stringify(pickIds(payload, format), null, 2) : text };
    } catch (error) {
      return { error: error.message };
    }
  };
}

module.exports = { createCommands };
