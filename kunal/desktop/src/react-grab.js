// React Grab: point at a part of a React page and copy where it comes from
// (react-grab.com). The script is the one the Mac app uses, taken from the web
// when first needed and only if it is exactly that one.
const crypto = require('node:crypto');

const VERSION = '0.1.29';
const SHA256 = '4a1e71090e8ad8bb6049de80ccccdc0f5bb147b9f8fb88886d871612ac7ca04b';
const WORLD = 999;
const MAX = 131072;
const states = new WeakMap(); // web contents -> { on, token, returnTo, tell }
const stateOf = (page) => { if (!states.has(page)) states.set(page, { on: false, token: null, returnTo: null, tell: () => {} }); return states.get(page); };

let script;
async function load() {
  if (script) return script;
  const response = await fetch(`https://unpkg.com/react-grab@${VERSION}/dist/index.global.js`, { signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (!response?.ok) throw new Error('Could not load React Grab.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== SHA256) throw new Error('React Grab is not the version ATC knows, so it was not used.');
  script = bytes.toString('utf8');
  return script;
}

/* Both run in the page and can use nothing from this file. */
/** Beside the page's own code: passes on what the other says, and holds the token that lets a copy go to a terminal, once. */
function relay(max) {
  if (globalThis.atcReactGrab) return;
  let token = null;
  globalThis.atcReactGrab = { arm(next) { token = next; } };
  addEventListener('message', ({ source, data }) => {
    if (source !== window || data?.atcReactGrab !== true) return;
    const tell = globalThis.webkit.messageHandlers.cmuxReactGrab;
    if (data.type === 'state') tell.postMessage({ type: 'state', on: Boolean(data.on) });
    if (data.type !== 'copy' || !token || typeof data.content !== 'string' || data.content.length > max) return;
    tell.postMessage({ type: 'copy', content: data.content, token });
    token = null;
  });
}
/** Among the page's own code, where React Grab has to be. */
function bridge() {
  const say = (message) => window.postMessage({ ...message, atcReactGrab: true }, '*');
  const install = (api) => {
    if (!window.atcGrabInstalled) {
      window.atcGrabInstalled = true;
      let last;
      api.registerPlugin({ name: 'atc', hooks: {
        onStateChange({ isActive }) { if (isActive !== last) { last = isActive; say({ type: 'state', on: isActive }); } },
        onCopySuccess(_elements, content) { say({ type: 'copy', content: String(content || '') }); },
      } });
    }
    api.activate();
  };
  if (window.__REACT_GRAB__) install(window.__REACT_GRAB__);
  else window.addEventListener('react-grab:init', ({ detail }) => { if (detail) install(detail); }, { once: true });
}

/** Turns it on or off. What you grab next also goes to the terminal `returnTo`, if one is given. */
async function toggle(page, returnTo) {
  const state = stateOf(page);
  if (state.on) { await page.executeJavaScript('window.__REACT_GRAB__?.toggle(); null'); return; }
  if (!/^https?:/.test(page.getURL())) throw new Error('Open a page first.');
  const source = await load();
  Object.assign(state, { returnTo: returnTo || null, token: returnTo ? crypto.randomUUID() : null });
  await page.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `(${relay})(${MAX}); globalThis.atcReactGrab.arm(${JSON.stringify(state.token)}); null` }]);
  await page.executeJavaScript(`(${bridge})();\nif (!window.__REACT_GRAB__) {\n${source}\n}\n;null`);
}
function heard(page, message) {
  const state = stateOf(page);
  if (message?.type === 'state') { state.on = Boolean(message.on); state.tell({ on: state.on }); }
  if (message?.type !== 'copy' || !state.token || message.token !== state.token || typeof message.content !== 'string') return;
  const { returnTo } = state;
  Object.assign(state, { token: null, returnTo: null });
  // Letters that can't be seen could hide something from you.
  state.tell({ on: state.on, returnTo, content: message.content.slice(0, MAX).replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '') });
}
function follow(page, tell) {
  stateOf(page).tell = tell;
  page.on('did-navigate', () => { const state = stateOf(page); if (state.on) state.tell({ on: false }); Object.assign(state, { on: false, token: null, returnTo: null }); });
}

module.exports = { toggle, heard, follow };
