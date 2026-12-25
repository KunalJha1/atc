// How a key combination is written, for the page and for web pages shown in it.
const NAMES = { BracketLeft: '[', BracketRight: ']', Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';',
  Quote: "'", Backquote: '`', Equal: '=', Minus: '-', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down' };

const nameOf = (code) => NAMES[code] || code.replace(/^(Key|Digit)/, '');

/** The keys held, as "Mod+Alt+Shift+T"; null while only modifiers are down. */
function keysHeld({ code, ctrl, alt, shift, meta }, isMac) {
  if (/^(Control|Shift|Alt|Meta|OS)/.test(code) || !code || (!isMac && meta)) return null;
  const held = [(isMac ? meta : ctrl) && 'Mod', isMac && ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift'];
  return [...held.filter(Boolean), nameOf(code)].join('+');
}

module.exports = { keysHeld, nameOf };
