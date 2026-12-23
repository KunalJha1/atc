// The keys that run commands, and the list in Settings that changes them.
import { el, isMac, keyName } from './dom.js';

const NAMES = { BracketLeft: '[', BracketRight: ']', Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';',
  Quote: "'", Backquote: '`', Equal: '=', Minus: '-', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down' };

// Keys that always do the same: numbers, copy and paste, tab switching, and arrows between panes.
const FIXED = /^(Mod|Ctrl|Alt)\+[1-9]$|^Mod\+(Shift\+)?[CV]$|^(Mod|Ctrl)\+(Shift\+)?Tab$|^(Mod\+Alt|Mod\+Alt\+Shift|Alt|Alt\+Shift)\+(Left|Right|Up|Down)$|^Alt\+F4$/;

/** The keys an event holds, as "Mod+Alt+Shift+T"; null while only modifiers are down. */
export function keysOf(event, code) {
  if (/^(Control|Shift|Alt|Meta|OS)/.test(code) || !code || (!isMac && event.metaKey)) return null;
  const name = NAMES[code] || code.replace(/^(Key|Digit)/, '');
  const held = [(isMac ? event.metaKey : event.ctrlKey) && 'Mod', isMac && event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift'];
  return [...held.filter(Boolean), name].join('+');
}

/** What `commands` ([name, keys, run]) are bound to once `custom` ({ name: keys }) is applied. */
export function bindings(commands, custom = {}) {
  const keysFor = (name, keys) => custom[name] ?? keys;
  return {
    keysFor,
    /** The keys to show where the app names a command's usual ones. */
    shown: (usual) => { const command = commands.find(([, keys]) => keys === usual); return command ? keysFor(command[0], usual) : usual; },
    /** The command these keys were given; null when their own command lost them; undefined to go on as usual. */
    find(keys) {
      const given = commands.find(([name]) => custom[name] && custom[name] === keys);
      if (given) return given[2];
      return commands.some(([name, usual]) => usual && usual === keys && custom[name] !== undefined) ? null : undefined;
    },
  };
}

/** A row per command. `save` gets the new { name: keys }, with only what differs from the usual. */
export function shortcutList(commands, custom, codeOf, save) {
  const note = el('small', { textContent: 'Click a shortcut, then press the new keys. Delete removes it, Esc keeps it.' });
  const list = el('div', { className: 'shortcuts' });
  let waiting = null;
  const draw = () => {
    const { keysFor } = bindings(commands, custom);
    list.replaceChildren(...commands.map(([name, usual]) => {
      const keys = keysFor(name, usual);
      const button = el('button', { textContent: waiting === name ? 'Press keys…' : keys ? keyName(keys) : 'None', ariaLabel: `Shortcut for ${name}` });
      button.onclick = () => { waiting = name; draw(); list.querySelector('.waiting').focus(); };
      if (waiting === name) button.className = 'waiting';
      return el('div', {}, el('span', { textContent: name }),
        ...(custom[name] === undefined ? [] : [el('button', { textContent: 'Reset', ariaLabel: `Reset ${name}`, onclick: () => set(name, usual) })]), button);
    }));
  };
  function set(name, keys) {
    const usual = commands.find((command) => command[0] === name)[1];
    const other = keys && commands.find((command) => command[0] !== name && bindings(commands, custom).keysFor(command[0], command[1]) === keys);
    if (other) note.textContent = `${keyName(keys)} already runs “${other[0]}”.`;
    else if (FIXED.test(keys)) note.textContent = `${keyName(keys)} can't be changed.`;
    else {
      custom = { ...custom };
      if (keys === usual) delete custom[name]; else custom[name] = keys;
      save(custom);
    }
    waiting = null;
    draw();
  }
  list.addEventListener('keydown', (event) => {
    if (!waiting) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') { waiting = null; return draw(); }
    if (['Backspace', 'Delete'].includes(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) return set(waiting, '');
    const keys = keysOf(event, codeOf(event));
    if (!keys) return;
    // A plain letter has to reach the terminal.
    if (!/^(Mod|Ctrl|Alt)\+|^(Shift\+)?F\d+$/.test(keys)) { note.textContent = `Add ${isMac ? '⌘, ⌃ or ⌥' : 'Ctrl or Alt'} to the shortcut.`; return; }
    set(waiting, keys);
  });
  draw();
  return el('details', { className: 'setting-list' }, el('summary', { textContent: 'Keyboard shortcuts' }), note, list);
}
