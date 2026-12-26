// The clipboard of a tab an agent's repl session opened. Copy, cut and paste
// there never touch yours.
const { trouble } = require('./page');

const FOCUSED = "(() => { let e = document.activeElement || document.body; while (e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement; return e; })()";
/** The frame whose element has the keyboard, as the page sees it. */
async function focusedFrame(page) {
  for (let id = page.root; ;) {
    const frame = page.frame(id);
    const { objectId } = await page.evaluateIn(frame, await page.world(id, 'atc-driver'), FOCUSED, { value: false });
    const { node } = await page.call('DOM.describeNode', { objectId }, frame.cdp);
    if (!node.frameId || node.frameId === id || !page.frames.has(node.frameId)) return id;
    id = node.frameId;
  }
}
async function shortcut(tab, what, drivers) {
  const name = { copy: 'Copy', cut: 'Cut', paste: 'Paste' }[what];
  if (!drivers.has(tab.creator)) throw trouble('unsupported', `${name} is refused in a user's tab (one no attached session opened): the clipboard there is the system's, which agent input never reaches. Open the page with tabs.open() to use the tab's own clipboard`);
  const { page } = tab;
  const frame = await focusedFrame(page);
  tab.clipboardCommand = what;
  try {
    if (what === 'paste') {
      const words = ({ base64 }) => Buffer.from(base64, 'base64').toString('utf8');
      const entries = tab.clipboard.filter(({ type }) => /^[\w.+-]+\/[\w.+-]+$/.test(type)).map((item) => [item.type, words(item)]);
      const stopped = await page.look(frame, `(entries) => { const data = new DataTransfer(); for (const [type, value] of entries) data.setData(type, value);
        return !${FOCUSED}.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true, composed: true })); }`, entries);
      const text = entries.find(([type]) => type === 'text/plain')?.[1];
      if (!stopped && text) await tab.input.insertText(text);
      return;
    }
    const { selection, items } = await page.look(frame, `(type) => { const e = ${FOCUSED};
      const field = (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement) && e.selectionStart !== null;
      const selected = () => (field ? e.value.slice(e.selectionStart, e.selectionEnd) : String(getSelection() || ''));
      if (!selected()) return { selection: null, items: null };
      const data = new DataTransfer();
      const stopped = !e.dispatchEvent(new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true, composed: true }));
      return { selection: selected(), items: stopped ? [...data.types].map((each) => [each, data.getData(each)]) : null }; }`, what);
    const encode = (type, value) => ({ type, base64: Buffer.from(value).toString('base64') });
    if (items) tab.clipboard = items.map(([type, value]) => encode(type, value));
    else if (selection !== null) tab.clipboard = [encode('text/plain', selection)];
    if (what === 'cut' && !items && selection) await page.look(frame, "() => { document.execCommand('delete'); }");
  } finally { tab.clipboardCommand = null; }
}

module.exports = { shortcut, focusedFrame };
