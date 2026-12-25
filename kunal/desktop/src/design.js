// Design mode: you point at parts of a page, or draw around them, say what to
// change, and copy that with pictures for an agent. What runs in the page is the
// Mac app's own script; this is what the Mac does around it in
// Sources/Panels/BrowserDesignModeController.swift.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { clipboard } = require('electron');
const { send } = require('./browser-page');

// The world of page-preload.js: apart from the page's own code, with a way to tell the app.
const WORLD = 999;
const AROUND = 48; // points shown around what you drew
const MAX_SIDE = 4096;
const KEEP_MS = 24 * 60 * 60 * 1000;
const folder = path.join(os.tmpdir(), 'atc-design');
const states = new WeakMap(); // web contents -> { on, mode, pictures, tell }
const stateOf = (page) => { if (!states.has(page)) states.set(page, { on: false, mode: 'select', pictures: new Map(), selections: [], tell: () => {} }); return states.get(page); };
let script;

/** Runs `code` with the page's design script, `it`. */
const run = (page, code) => page.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `(() => { const it = globalThis.__cmuxDesignMode; return it ? (${code}) : null; })()` }]);
const call = (page, name, ...args) => run(page, `it.${name}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`);

function told(page, more = {}) {
  const { on, mode, selections } = stateOf(page);
  const state = { on, mode, selections: selections.map(({ selector, tag_name: tag, color }) => ({ selector, tag, color })), ...more };
  stateOf(page).tell(state);
  return state;
}
async function inject(page) {
  script ??= await fs.promises.readFile(path.join(__dirname, '..', 'dist', 'design-mode.js'), 'utf8');
  await page.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `${script}\n;null` }]);
  const { mode } = stateOf(page);
  await call(page, 'enable');
  await call(page, 'setMode', mode);
}
async function set(page, on) {
  const state = stateOf(page);
  if (on === state.on) return told(page);
  if (on && !/^https?:/.test(page.getURL())) throw new Error('Open a page first.');
  if (on) await inject(page); else await call(page, 'destroy').catch(() => { /* the page is gone */ });
  Object.assign(state, { on, selections: [], pictures: new Map() });
  return told(page);
}

/** A picture of `area`, in the page's own points from its top left corner. */
async function picture(page, area, beyond) {
  const side = (value) => Math.max(1, Math.min(MAX_SIDE, Math.ceil(value)));
  const { data } = await send(page, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: beyond, clip: { x: area.x, y: area.y, width: side(area.width), height: side(area.height), scale: 1 } });
  return Buffer.from(data, 'base64');
}
/** You drew around something: takes its picture, the drawing included. */
async function drawn(page, { id }) {
  const about = await call(page, 'prepareAnnotationCapture', id);
  if (!about) return;
  const { stroke_bounds: stroke, viewport, scroll_x: left, scroll_y: top } = about;
  const inside = (value, most) => Math.max(0, Math.min(most, value));
  const [x, y] = [inside(stroke.x - AROUND, viewport.width), inside(stroke.y - AROUND, viewport.height)];
  const [width, height] = [inside(stroke.x + stroke.width + AROUND, viewport.width) - x, inside(stroke.y + stroke.height + AROUND, viewport.height) - y];
  try {
    const image = await picture(page, { x: x + left, y: y + top, width, height }, false);
    const done = await call(page, 'completeAnnotationCapture', id, x, y, width, height, left, top, viewport.width, viewport.height);
    if (!done) throw new Error('The page moved.');
    stateOf(page).pictures.set(`@annotation(${id})`, image);
  } catch { await call(page, 'cancelAnnotationCapture', id).catch(() => {}); told(page, { error: 'Could not take a picture of that. Draw it again.' }); }
}
/** What the script in the page says. */
function heard(page, message) {
  const state = stateOf(page);
  if (!state.on || !message) return;
  if (message.type === 'snapshot') { state.selections = message.snapshot?.selections || []; told(page); }
  if (message.type === 'annotation_capture_requested') drawn(page, message.request).catch(() => { /* the page went away */ });
  if (message.type === 'interaction_mode_changed') { state.mode = message.mode; told(page); }
  if (message.type === 'prompt_reset') told(page, { reset: true });
  if (message.type === 'exit_requested') set(page, false);
}

/** The address without what may be private: its paths and values. */
function plainAddress(address) {
  let url;
  try { url = new URL(address); } catch { return ''; }
  const route = (text) => text.split('/').map((part) => part && '%3Credacted%3E').join('/');
  const names = [...url.searchParams.keys()].map((name) => `${encodeURIComponent(name)}=%3Credacted%3E`).join('&');
  return `${url.protocol}//${url.host}${route(url.pathname)}${names && `?${names}`}${url.hash && `#${route(url.hash.slice(1))}`}`;
}
/** Copies `change` for an agent, with pictures and all that is known of what you picked. */
async function copy(page, change) {
  const state = stateOf(page);
  const snapshot = await call(page, 'prepareCapture');
  const pictures = [];
  try {
    if (!snapshot?.selections?.length) throw new Error('Pick something on the page first.');
    for (const { selector, bounds, viewport } of snapshot.selections) {
      pictures.push(state.pictures.get(selector) || await picture(page, { x: bounds.x + viewport.scroll_x, y: bounds.y + viewport.scroll_y, width: bounds.width, height: bounds.height }, true));
    }
  } finally { await call(page, 'finishCapture').catch(() => {}); }
  await clean();
  const dir = path.join(folder, String(Date.now()));
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const files = pictures.map((_image, at) => path.join(dir, `selection-${at + 1}.png`));
  await Promise.all(files.map((file, at) => fs.promises.writeFile(file, pictures[at], { mode: 0o600 })));
  const requested = String(change || '').trim();
  const address = plainAddress(page.getURL());
  const details = path.join(dir, 'context.json');
  await fs.promises.writeFile(details, `${JSON.stringify({ page_url: address, requested_change: requested, revision: snapshot.revision, css_diff: snapshot.css_diff, edits: snapshot.edits,
    selections: snapshot.selections.map((each, at) => ({ ...each, screenshot_path: files[at] })), prompt: [] }, null, 2)}\n`, { mode: 0o600 });
  clipboard.writeText([requested || 'Design-mode context for the selected page elements.', '', `Page: ${address}`, ...files, `Details: ${details}`].join('\n'));
  return { copied: files.length };
}
/** Deletes what was copied a day ago or longer. */
async function clean() {
  for (const name of await fs.promises.readdir(folder).catch(() => [])) if (Date.now() - Number(name) > KEEP_MS) await fs.promises.rm(path.join(folder, name), { recursive: true, force: true });
}

/** Lets `tell` know of design mode in `page`, which goes on when another page opens in it. */
function follow(page, tell) {
  stateOf(page).tell = tell;
  page.on('dom-ready', () => { const state = stateOf(page); if (!state.on) return; Object.assign(state, { selections: [], pictures: new Map() }); inject(page).catch(() => {}); told(page); });
}
/** What the bar and `cmux browser design-mode` ask for. */
async function act(page, what, value) {
  const state = stateOf(page);
  if (what === 'toggle') return set(page, !state.on);
  if (what === 'set') return set(page, value);
  if (what === 'copy') return copy(page, value);
  if (what === 'mode') { state.mode = value; await call(page, 'setMode', value); return told(page); }
  if (what === 'remove') await call(page, 'removeSelection', value);
  if (what === 'hover') await call(page, 'setSelectionHover', value);
  if (what === 'select') await call(page, 'select', value, true);
  return told(page);
}

module.exports = { act, follow, heard, status: (page) => { const { on, mode, selections } = stateOf(page); return { enabled: on, mode, selection_count: selections.length }; } };
