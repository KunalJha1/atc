// What `cmux browser` needs from a page beyond its document: its questions, its
// downloads, its frames, and the size, place and connection it is told it has.
const fs = require('node:fs');
const path = require('node:path');
const { app, nativeImage } = require('electron');

// A page an agent used this recently answers to the agent, not to you.
const AGENT_MS = 60 * 1000;
const HOLD_MS = 30 * 1000;
const MAX_DOWNLOADS = 25;
const states = new WeakMap(); // web contents -> its state
const stateOf = (page) => {
  if (!states.has(page)) states.set(page, { used: 0, dialog: null, asked: [], downloads: [], taken: new Set(), frame: null, located: false, size: null, focusMode: false, escapedAt: 0 });
  return states.get(page);
};
const byAgent = (page) => Date.now() - stateOf(page).used < AGENT_MS;

// ---------- questions ----------

/** Has the agent that uses the page answer `question`, or you. */
function hold(page, question, answer, askYou) {
  if (stateOf(page).repl?.dialog(question, answer)) return undefined;
  if (!byAgent(page)) return askYou();
  const state = stateOf(page);
  const done = (run) => { clearTimeout(timer); state.dialog = null; run(); };
  const timer = setTimeout(() => done(askYou), HOLD_MS);
  state.dialog = { ...question, answer: (yes, text) => done(() => answer(yes, text)) };
  for (const tell of state.asked.splice(0)) tell(state.dialog);
}
/** Holds an alert or a confirm for the agent that uses the page. After a while, or without one, you are asked as usual. */
function holdDialogs(page) {
  const usual = page.listeners('-run-dialog');
  page.removeAllListeners('-run-dialog');
  page.on('-run-dialog', (info, answer) => hold(page, { type: info.dialogType, message: info.messageText, defaultValue: info.defaultPromptText || '' },
    (yes, text) => answer(yes, text || ''), () => { for (const each of usual) each.call(page, info, answer); }));
  // The page went away, and its question with it.
  page.on('-cancel-dialogs', () => { const state = stateOf(page); state.dialog = null; state.repl?.over(); });
}
/** `work`, unless the page asks something first: until that is answered, the page does nothing. */
async function untilAsked(page, work) {
  const state = stateOf(page);
  if (state.dialog) { work.catch(() => {}); return { dialog: state.dialog }; }
  let tell;
  const asked = new Promise((resolve) => { tell = (dialog) => resolve({ dialog }); state.asked.push(tell); });
  try { return await Promise.race([work.then((value) => ({ value })), asked]); } finally { state.asked = state.asked.filter((each) => each !== tell); work.catch(() => {}); }
}

// ---------- downloads ----------

const freeName = (folder, name) => {
  const { name: stem, ext } = path.parse(name);
  for (let i = 0; ; i++) { const file = path.join(folder, `${stem}${i ? ` (${i})` : ''}${ext}`); if (!fs.existsSync(file)) return file; }
};
/** Notes each download. One an agent starts goes to the Downloads folder without asking you where. */
function followDownloads(session) {
  let last = 0;
  session.on('will-download', (_event, item, page) => {
    if (!page || stateOf(page).repl?.download(item)) return;
    const { downloads } = stateOf(page);
    if (byAgent(page)) item.setSavePath(freeName(app.getPath('downloads'), path.basename(item.getFilename()) || 'download'));
    const entry = { download_id: `download-${++last}`, filename: item.getFilename(), url: item.getURL(), path: null, status: 'downloading', bytes: null };
    downloads.unshift(entry);
    downloads.length = Math.min(downloads.length, MAX_DOWNLOADS);
    item.once('done', (_done, how) => Object.assign(entry, { status: how === 'completed' ? 'saved' : 'failed', path: item.getSavePath() || null, bytes: item.getReceivedBytes() }));
  });
}
const downloadsOf = (page, limit = MAX_DOWNLOADS) => stateOf(page).downloads.slice(0, limit).map((entry) => ({ ...entry, ...(entry.path && { path_exists: fs.existsSync(entry.path) }) }));
/** The oldest finished download no earlier call was given, or null. */
function takeDownload(page) {
  const { downloads, taken } = stateOf(page);
  const entry = downloads.findLast(({ status, download_id: id }) => status !== 'downloading' && !taken.has(id));
  if (entry) taken.add(entry.download_id);
  return entry || null;
}

// ---------- what the page is told of its surroundings ----------

async function send(page, method, params) {
  if (!page.debugger.isAttached()) page.debugger.attach('1.3');
  return page.debugger.sendCommand(method, params);
}
async function setViewport(page, size) {
  const state = stateOf(page);
  await send(page, 'Emulation.clearDeviceMetricsOverride');
  state.size = null;
  if (!size) return;
  const { cssLayoutViewport: pane } = await send(page, 'Page.getLayoutMetrics');
  const scale = Math.min(1, (pane.clientWidth || size.width) / size.width, (pane.clientHeight || size.height) / size.height);
  await send(page, 'Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 0, mobile: false, scale });
  state.size = { ...size, scale };
}
/** A picture of the whole pane, cut down to the page when it has a size of its own. */
function cropped(page, image) {
  const { size } = stateOf(page);
  if (!size) return image;
  const pane = image.getSize();
  const area = { x: 0, y: 0, width: Math.min(pane.width, Math.round(size.width * size.scale)), height: Math.min(pane.height, Math.round(size.height * size.scale)) };
  return nativeImage.createFromBuffer(image.crop(area).resize({ width: size.width, height: size.height, quality: 'best' }).toPNG({ scaleFactor: 1 }));
}
async function setPlace(page, place) {
  stateOf(page).located = Boolean(place);
  await (place ? send(page, 'Emulation.setGeolocationOverride', { ...place, accuracy: 10 }) : send(page, 'Emulation.clearGeolocationOverride'));
}
const setOffline = async (page, offline) => { await send(page, 'Network.enable'); await send(page, 'Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); };
/** Whether the page may know where it is: only when an agent told it. */
const isLocated = (page) => Boolean(page && states.get(page)?.located);

async function setFiles(page, mark, files) {
  const { result } = await send(page, 'Runtime.evaluate', { expression: `document.querySelector('[${mark}]')` });
  if (!result.objectId) throw new Error('The file field could not be reached.');
  await send(page, 'DOM.setFileInputFiles', { files, objectId: result.objectId });
}

// ---------- frames ----------

/** The frame commands act in, or null for the page itself. */
function frameOf(page) {
  const state = stateOf(page);
  if (state.frame && (state.frame.isDestroyed() || state.frame.detached)) { state.frame = null; throw new Error('The frame is not there any more. Commands act in the whole page again.'); }
  return state.frame;
}

function follow(page) {
  holdDialogs(page);
  page.on('did-navigate', () => { stateOf(page).frame = null; });
}
const used = (page) => { stateOf(page).used = Date.now(); };

module.exports = { send, hold, follow, followDownloads, used, stateOf, untilAsked, downloadsOf, takeDownload, setViewport, cropped, setPlace, setOffline, isLocated, setFiles, frameOf };
