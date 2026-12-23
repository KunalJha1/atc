// Copy mode: select and copy a terminal's text from the keyboard, with the
// Mac's (and vi's) keys. The cursor is a one-letter selection until `v`.

/** `search` opens the find bar; `step` goes to its next (1) or previous (-1) match. */
export function startCopyMode(view, { copy, search, step, ended }) {
  const { term } = view;
  const buffer = () => term.buffer.active;
  const badge = Object.assign(document.createElement('div'), { className: 'copy-mode', textContent: 'Copy mode' });
  view.element.append(badge);
  const cursor = { x: buffer().cursorX, y: buffer().baseY + buffer().cursorY };
  let anchor = null;
  let lines = false;
  let count = '';
  let pending = '';

  const text = (y) => buffer().getLine(y)?.translateToString(true) || '';
  const clamp = (value, max) => Math.max(0, Math.min(max, value));
  function draw() {
    cursor.y = clamp(cursor.y, buffer().length - 1);
    cursor.x = clamp(cursor.x, term.cols - 1);
    const top = buffer().viewportY;
    if (cursor.y < top) term.scrollToLine(cursor.y);
    else if (cursor.y >= top + term.rows) term.scrollToLine(cursor.y - term.rows + 1);
    if (!anchor) return term.select(cursor.x, cursor.y, 1);
    const [from, to] = anchor.y * term.cols + anchor.x <= cursor.y * term.cols + cursor.x ? [anchor, cursor] : [cursor, anchor];
    if (lines) term.selectLines(from.y, to.y);
    else term.select(from.x, from.y, (to.y - from.y) * term.cols + to.x - from.x + 1);
  }
  function end() {
    badge.remove();
    term.clearSelection();
    term.scrollToBottom();
    ended();
  }
  const move = (x, y) => { cursor.x += x; cursor.y += y; draw(); };
  const to = (x, y) => { Object.assign(cursor, { x, y }); draw(); };
  function yank() { copy(term.getSelection()); end(); }
  function yankLines(rows) { term.selectLines(cursor.y, Math.min(cursor.y + rows - 1, buffer().length - 1)); yank(); }
  /** Moves to a match the find bar selected. */
  function follow() {
    const match = term.getSelectionPosition();
    if (match) to(match.start.x, match.start.y);
  }
  function toPrompt(direction, times) {
    const prompts = (view.prompts || []).filter((mark) => !mark.isDisposed).map((mark) => mark.line);
    const beyond = prompts.filter((y) => (direction > 0 ? y > cursor.y : y < cursor.y));
    const found = direction > 0 ? beyond[Math.min(times, beyond.length) - 1] : beyond.at(-Math.min(times, beyond.length));
    if (found !== undefined) to(0, found);
  }

  /** Handles a key; false leaves it to the app's own shortcuts. */
  function key(event) {
    const { key: name, ctrlKey, altKey, metaKey } = event;
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(name)) return true;
    if (metaKey || altKey) return false;
    const page = term.rows - 1;
    const half = Math.floor(term.rows / 2);
    if (ctrlKey) {
      const by = { u: -half, d: half, b: -page, f: page, y: -1, e: 1 }[name];
      if (!by) return false;
      move(0, by * (Number(count) || 1));
      count = '';
      return true;
    }
    if (/^[1-9]$/.test(name) || (name === '0' && count)) { count = String(Math.min(9999, Number(count + name))); return true; }
    const times = Number(count) || 1;
    const two = pending + name;
    count = '';
    pending = '';
    if (two === 'gg') { to(0, 0); return true; }
    if (two === 'yy') { yankLines(times); return true; }
    const last = buffer().length - 1;
    const action = {
      Escape: end, q: end,
      h: () => move(-times, 0), ArrowLeft: () => move(-times, 0),
      l: () => move(times, 0), ArrowRight: () => move(times, 0),
      k: () => move(0, -times), ArrowUp: () => move(0, -times),
      j: () => move(0, times), ArrowDown: () => move(0, times),
      PageUp: () => move(0, -page * times), PageDown: () => move(0, page * times),
      Home: () => to(0, 0), End: () => to(0, last), G: () => to(0, last),
      0: () => to(0, cursor.y), '^': () => to(0, cursor.y),
      $: () => to(Math.max(0, text(cursor.y).length - 1), cursor.y),
      '{': () => toPrompt(-1, times), '}': () => toPrompt(1, times),
      v: () => { anchor = anchor ? null : { ...cursor }; lines = false; draw(); },
      V: () => { anchor = { ...cursor }; lines = true; draw(); },
      Y: () => (anchor ? yank() : yankLines(times)),
      y: () => { if (anchor) yank(); else { pending = 'y'; count = times > 1 ? String(times) : ''; } },
      g: () => { pending = 'g'; },
      // The letter under the cursor is not what to look for.
      '/': () => { if (!anchor) term.clearSelection(); search(); },
      n: () => { step(1); follow(); },
      N: () => { step(-1); follow(); },
    }[name];
    action?.();
    return true;
  }
  draw();
  return { view, key, end, follow };
}
