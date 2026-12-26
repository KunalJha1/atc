// The mouse and keyboard of an agent's repl code: real input, which a page can't
// tell from yours, and which never moves your own keyboard or pointer.
const { stateOf } = require('../browser-page');
const { focusedFrame } = require('./clipboard');
const { trouble } = require('./page');

const isMac = process.platform === 'darwin';
const BITS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
const BUTTONS = { left: 1, right: 2, middle: 4 };
const CODES = { Backspace: 8, Tab: 9, Enter: 13, NumpadEnter: 13, ShiftLeft: 16, ShiftRight: 16, ControlLeft: 17, ControlRight: 17, AltLeft: 18, AltRight: 18, Pause: 19, CapsLock: 20, Escape: 27, Space: 32, PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, PrintScreen: 44, Insert: 45, Delete: 46,
  MetaLeft: 91, MetaRight: 92, ContextMenu: 93, NumpadMultiply: 106, NumpadAdd: 107, NumpadSubtract: 109, NumpadDecimal: 110, NumpadDivide: 111, NumLock: 144, ScrollLock: 145, Semicolon: 186, Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191, Backquote: 192, BracketLeft: 219, Backslash: 220, BracketRight: 221, Quote: 222 };
const codeOf = (code) => CODES[code] || (/^Key[A-Z]$/.test(code) || /^Digit\d$/.test(code) ? code.charCodeAt(code.length - 1) : /^Numpad\d$/.test(code) ? 96 + Number(code[6]) : /^F\d+$/.test(code) ? 111 + Number(code.slice(1)) : 0);
// The runtime writes shortcuts as on the Mac. Elsewhere pages look for Control.
const native = (name) => (!isMac && name === 'Meta' ? 'Control' : name);
const COMMANDS = { KeyA: 'selectAll', KeyZ: 'undo', KeyB: 'bold', KeyI: 'italic', KeyU: 'underline' };
// What the Mac's text fields do with a key comes from the system, which such a key does not pass.
const MAC = { Backspace: 'deleteBackward', Delete: 'deleteForward', ArrowLeft: 'moveLeft', ArrowRight: 'moveRight', ArrowUp: 'moveUp', ArrowDown: 'moveDown', Home: 'scrollToBeginningOfDocument', End: 'scrollToEndOfDocument',
  'Shift+ArrowLeft': 'moveLeftAndModifySelection', 'Shift+ArrowRight': 'moveRightAndModifySelection', 'Shift+ArrowUp': 'moveUpAndModifySelection', 'Shift+ArrowDown': 'moveDownAndModifySelection', 'Meta+ArrowLeft': 'moveToLeftEndOfLine', 'Meta+ArrowRight': 'moveToRightEndOfLine' };

// Names Electron has for keys that are not one letter.
const NAMES = { ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Enter: 'Return', NumpadEnter: 'Return', NumpadMultiply: 'nummult', NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadDecimal: 'numdec', NumpadDivide: 'numdiv', CapsLock: 'Capslock', NumLock: 'Numlock', ScrollLock: 'Scrolllock', PrintScreen: 'PrintScreen',
  Semicolon: ';', Equal: '=', Comma: ',', Minus: '-', Period: '.', Slash: '/', Backquote: '`', BracketLeft: '[', Backslash: '\\', BracketRight: ']', Quote: "'" };
const nameOf = (code) => NAMES[code] || code.replace(/^(Key|Digit)(?=.$)/, '').replace(/^Numpad(?=\d$)/, 'num').replace(/(Left|Right)$/, '');

/** `run(name)` does a clipboard shortcut ('copy', 'cut' or 'paste') with the tab's own clipboard. */
function createInput(page, run, keep) {
  const mouse = { x: 0, y: 0, buttons: 0, drag: null, owner: null };
  const down = new Map(); // key code -> { driver, key }
  const heldBy = (driver) => [...down.values()].filter((each) => each.driver === driver && BITS[each.key]).map(({ key }) => key);
  const bits = (names) => [...new Set(names)].reduce((sum, name) => sum | BITS[native(name)], 0);
  page.on('Input.dragIntercepted', ({ data }) => { mouse.drag = data; });

  /** The app's own shortcuts don't hear keys that come from here. */
  async function typed(params, { held, location, autoRepeat }) {
    const state = stateOf(page.contents);
    const { cdp } = page.frame(await focusedFrame(page));
    state.typing = (state.typing || 0) + 1;
    try {
      if (cdp) { await page.call('Input.dispatchKeyEvent', params, cdp); return; }
      // The protocol gives a page's keys to whatever has your keyboard, such as a terminal. These go to the page itself.
      // The page is told the key by the layout, where a capital and `!` need Shift.
      const shifted = params.key.length === 1 && !held.includes('Shift') && /[A-Z~!@#$%^&*()_+{}|:"<>?]/.test(params.key);
      const modifiers = [...(shifted ? ['shift'] : []), ...held.map((name) => native(name).toLowerCase()), ...(autoRepeat ? ['isAutoRepeat'] : []), ...(location === 3 ? ['isKeypad'] : location ? [location === 1 ? 'left' : 'right'] : [])];
      const keyCode = nameOf(params.code) || params.key;
      page.contents.sendInputEvent({ type: params.type === 'keyUp' ? 'keyUp' : 'rawKeyDown', keyCode, modifiers });
      if (params.text) page.contents.sendInputEvent({ type: 'char', keyCode: params.text === '\r' ? 'Return' : params.text, modifiers });
      await page.look(null, '() => 0').catch(() => {});
      // On a Mac the system turns these into commands, and it does not see such keys.
      if (isMac && Object.values(COMMANDS).concat('redo').includes(params.commands?.[0])) await page.look(null, '(name) => { document.execCommand(name); }', params.commands[0]);
    } finally { state.typing--; }
  }
  async function key({ type, key: name, code = '', text, location = 0, modifiers = [], autoRepeat }, driver) {
    if ([name, code, text].some((each) => Buffer.byteLength(String(each ?? '')) > 64)) throw trouble('invalid', 'input.key: a key is at most 64 bytes; type longer text with input.insertText');
    const held = [...modifiers, ...heldBy(driver)];
    if (type === 'up') down.delete(code || name); else down.set(code || name, { driver, key: name, code });
    const main = isMac ? held.includes('Meta') : held.includes('Meta') || held.includes('Control');
    const clip = main && !held.includes('Alt') && { KeyC: 'copy', KeyX: 'cut', KeyV: 'paste' }[code];
    if (clip) { if (type === 'down') await run(clip, driver); return; }
    const real = { key: native(name), code: BITS[name] ? code.replace('Meta', native('Meta')) : code };
    const command = main && !(held.includes('Shift') && code !== 'KeyZ') ? (code === 'KeyZ' && held.includes('Shift') ? 'redo' : COMMANDS[code]) : null;
    const mac = isMac && MAC[[...['Meta', 'Shift'].filter((each) => held.includes(each)), code].join('+')];
    const typedText = type === 'down' && !main ? text || (code === 'Enter' || code === 'NumpadEnter' ? '\r' : undefined) : undefined;
    const number = codeOf(real.code);
    const all = held.concat(type === 'down' && BITS[name] ? [name] : []);
    await typed({ type: type === 'up' ? 'keyUp' : typedText ? 'keyDown' : 'rawKeyDown', ...real, windowsVirtualKeyCode: number, nativeVirtualKeyCode: number, modifiers: bits(all), location, autoRepeat: Boolean(autoRepeat),
      ...(typedText && { text: typedText, unmodifiedText: typedText }), ...(type === 'down' && (command || mac) && { commands: [command || mac] }), isKeypad: location === 3 }, { held: all, location, autoRepeat });
  }

  /**
   * The process that draws what is at a point of the page, and where the page
   * starts for it. A frame of another site has one of its own, which an event
   * sent to the page does not reach.
   */
  async function under(x, y) {
    let to = { cdp: '', left: 0, top: 0 };
    if (page.sessions().length === 1) return to;
    for (let id = page.root, left = 0, top = 0; ;) {
      const frame = page.frame(id);
      const found = await page.evaluateIn(frame, await page.world(id, 'atc-driver'), `(() => { let e = document.elementFromPoint(${x - left}, ${y - top}); while (e?.shadowRoot?.elementFromPoint(${x - left}, ${y - top}) && e.shadowRoot.elementFromPoint(${x - left}, ${y - top}) !== e) e = e.shadowRoot.elementFromPoint(${x - left}, ${y - top}); return /^I?FRAME$/.test(e?.tagName) ? e : null; })()`, { value: false });
      if (!found.objectId) return to;
      const [{ node }, { result }] = await Promise.all([page.call('DOM.describeNode', { objectId: found.objectId }, frame.cdp),
        page.call('Runtime.callFunctionOn', { objectId: found.objectId, returnByValue: true, functionDeclaration: 'function () { const r = this.getBoundingClientRect(); const s = getComputedStyle(this); return [r.left + this.clientLeft + parseFloat(s.paddingLeft), r.top + this.clientTop + parseFloat(s.paddingTop)]; }' }, frame.cdp)]);
      const child = page.frames.get(node.frameId);
      if (!child || child.id === id) return to;
      left += result.value[0];
      top += result.value[1];
      if (child.cdp !== frame.cdp) to = { cdp: child.cdp, left, top };
      id = child.id;
    }
  }
  /** Finds what the mouse is over. While a button is held, that is where it was pressed; a drag goes everywhere. */
  async function aim() {
    if (mouse.buttons && !mouse.drag) return;
    const before = mouse.to;
    mouse.to = await under(mouse.x, mouse.y).catch(() => ({ cdp: '', left: 0, top: 0 }));
    if (before && before.cdp !== mouse.to.cdp && page.sessions().includes(before.cdp) && !mouse.drag) await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: -1, y: -1 }, before.cdp).catch(() => {});
  }
  const spot = () => { const { left, top } = mouse.to || { left: 0, top: 0 }; return { x: mouse.x - left, y: mouse.y - top }; };
  const at = (type, more = {}) => page.call('Input.dispatchMouseEvent', { type, ...spot(), buttons: mouse.buttons, ...more }, mouse.to?.cdp);
  const dragged = (type, modifiers) => page.call('Input.dispatchDragEvent', { type, ...spot(), data: mouse.drag, modifiers }, mouse.to?.cdp);
  /** Waits while another session holds the mouse button. */
  async function take(driver) {
    for (const end = Date.now() + 10000; mouse.owner && mouse.owner !== driver; await new Promise((done) => { setTimeout(done, 50); })) if (Date.now() > end) throw trouble('timeout', `the session "${mouse.owner.sessionId}" holds the mouse in this tab`);
  }
  async function move(x, y, modifiers) {
    Object.assign(mouse, { x, y });
    await aim();
    if (mouse.drag) { await dragged('dragOver', modifiers); return; }
    const button = Object.keys(BUTTONS).find((name) => mouse.buttons & BUTTONS[name]) || 'none';
    await at('mouseMoved', { button, modifiers });
    if (!(mouse.buttons & 1)) return;
    // Whether the move began a drag is known once the page has dealt with it.
    await page.look(null, '() => new Promise((done) => setTimeout(done, 0))').catch(() => {});
    if (mouse.drag) { await dragged('dragEnter', modifiers); await dragged('dragOver', modifiers); }
  }
  async function press(button, clickCount, modifiers, driver) {
    await take(driver);
    mouse.owner = driver;
    await aim();
    if (button === 'left') await page.call('Input.setInterceptDrags', { enabled: true }, mouse.to?.cdp);
    mouse.from = mouse.to;
    mouse.buttons |= BUTTONS[button];
    // A press would take your keyboard to the page.
    await keep(true);
    await at('mousePressed', { button, clickCount, modifiers });
  }
  async function release(button, clickCount, modifiers, { drop = true } = {}) {
    mouse.buttons &= ~BUTTONS[button];
    const { drag } = mouse;
    mouse.owner = null;
    try {
      if (drag) { await dragged(drop ? 'drop' : 'dragCancel', modifiers); mouse.drag = null; }
      await at('mouseReleased', { button, clickCount, modifiers });
    } finally { mouse.drag = null; await keep(false); if (button === 'left') await page.call('Input.setInterceptDrags', { enabled: false }, mouse.from?.cdp).catch(() => {}); }
  }
  const all = (names, driver) => bits([...(names || []), ...heldBy(driver)]);

  return {
    key,
    // A page behind others has no keyboard for the protocol to type with, so its editor is told.
    insertText: async (text) => { await page.look(await focusedFrame(page), `(text) => {
      let e = document.activeElement;
      while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement;
      // Nothing, in place of what is selected, takes that away.
      if (text || (typeof e?.selectionStart === 'number' ? e.selectionStart !== e.selectionEnd : !getSelection().isCollapsed)) document.execCommand(text ? 'insertText' : 'delete', false, text);
    }`, text); },
    async mouse({ type, x, y, button = 'left', clickCount = 1, modifiers, deltaX = 0, deltaY = 0 }, driver, check) {
      if (!BUTTONS[button]) throw trouble('invalid', `Unknown mouse button ${button}`);
      const held = all(modifiers, driver);
      await take(driver);
      if (type === 'move') return move(x, y, held);
      if (x !== undefined) Object.assign(mouse, { x, y });
      if (type === 'down') { await check(); return press(button, clickCount, held, driver); }
      if (type === 'up') return release(button, clickCount, held);
      if (type === 'wheel') await aim();
      if (type === 'wheel') return at('mouseWheel', { deltaX, deltaY, modifiers: held });
      throw trouble('invalid', `Unknown mouse event ${type}`);
    },
    async drag({ path, button = 'left', modifiers }, driver, checkPress, checkDrop) {
      const held = all(modifiers, driver);
      const [first, ...rest] = path;
      const glide = async (to) => { const from = { x: mouse.x, y: mouse.y }; for (let i = 1; i <= 5; i++) await move(from.x + ((to.x - from.x) * i) / 5, from.y + ((to.y - from.y) * i) / 5, held); };
      await take(driver);
      await move(first.x, first.y, held);
      await checkPress();
      await press(button, 1, held, driver);
      try { for (const point of rest) await glide(point); await checkDrop(); } catch (error) {
        const wasDrag = mouse.drag;
        if (!wasDrag) await glide(first).catch(() => {});
        await release(button, 1, held, { drop: false }).catch(() => {});
        throw error;
      }
      await release(button, 1, held);
    },
    /** Lets go of what a session that ends still holds. */
    async letGo(driver) {
      for (const each of [...down.values()].reverse()) if (each.driver === driver) await key({ type: 'up', key: each.key, code: each.code }, driver).catch(() => {});
      if (mouse.owner === driver) for (const button of Object.keys(BUTTONS)) if (mouse.buttons & BUTTONS[button]) await release(button, 1, 0, { drop: false }).catch(() => {});
    },
  };
}

module.exports = { createInput };
