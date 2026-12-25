// Brings what you visited, and from Firefox your sign-ins, into a browser
// profile. Chrome, Edge and Brave lock their cookies to themselves on Windows.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { session } = require('electron');
const { partitionOf } = require('./profiles');

const MAX_VISITED = 300;
const isWin = process.platform === 'win32';
const mac = path.join(os.homedir(), 'Library', 'Application Support');
const [local, roaming] = isWin ? [process.env.LOCALAPPDATA || '', process.env.APPDATA || ''] : [mac, mac];
const base = (windows, onMac, folder) => (process.env.ATC_BROWSERS_DIR ? path.join(process.env.ATC_BROWSERS_DIR, windows) : path.join(folder, isWin ? windows : onMac));
const BROWSERS = [
  { id: 'chrome', name: 'Chrome', folder: base('Google/Chrome/User Data', 'Google/Chrome', local) },
  { id: 'edge', name: 'Edge', folder: base('Microsoft/Edge/User Data', 'Microsoft Edge', local) },
  { id: 'brave', name: 'Brave', folder: base('BraveSoftware/Brave-Browser/User Data', 'BraveSoftware/Brave-Browser', local) },
  { id: 'firefox', name: 'Firefox', folder: base('Mozilla/Firefox/Profiles', 'Firefox/Profiles', roaming), firefox: true },
];

/** The profile used last in each browser that is here. */
function sources() {
  return BROWSERS.flatMap(({ id, name, folder, firefox }) => {
    const found = (fs.existsSync(folder) ? fs.readdirSync(folder) : [])
      .map((each) => path.join(folder, each, firefox ? 'places.sqlite' : 'History')).filter((file) => fs.existsSync(file))
      .map((file) => ({ file, at: fs.statSync(file).mtimeMs })).sort((a, b) => b.at - a.at)[0];
    return found ? [{ id, name, file: found.file, firefox }] : [];
  });
}

/** The rows of `query`, from a copy: the browser may have the file open. */
function rows(file, query) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'atc-import-'));
  try {
    const copy = path.join(folder, 'copy.sqlite');
    fs.copyFileSync(file, copy);
    if (fs.existsSync(`${file}-wal`)) fs.copyFileSync(`${file}-wal`, `${copy}-wal`);
    const db = new DatabaseSync(copy);
    // Times are larger than JavaScript counts exactly.
    try { const statement = db.prepare(query); statement.setReadBigInts(true); return statement.all(); } finally { db.close(); }
  } catch (error) {
    if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw new Error('That browser keeps its data locked while it runs. Close it and try again.');
    throw error;
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
}

/** Puts what `id` has into the profile `profile`. Gives the pages it visited, newest first, and how many cookies went in. */
async function importFrom(id, profile) {
  const source = sources().find((each) => each.id === id);
  if (!source) throw new Error(`There is no ${id} here to import from.`);
  const history = rows(source.file, source.firefox
    ? `select url, title from moz_places where hidden = 0 and last_visit_date is not null and url like 'http%' order by last_visit_date desc limit ${MAX_VISITED}`
    : `select url, title from urls where hidden = 0 and url like 'http%' order by last_visit_time desc limit ${MAX_VISITED}`).map(({ url, title }) => ({ url, title: title || '' }));
  let cookies = 0;
  const jar = path.join(path.dirname(source.file), 'cookies.sqlite');
  if (source.firefox && fs.existsSync(jar)) {
    const into = session.fromPartition(partitionOf(profile)).cookies;
    for (const each of rows(jar, "select name, value, host, path, expiry, isSecure, isHttpOnly, sameSite from moz_cookies where originAttributes = ''")) {
      // Seconds, or in newer versions milliseconds.
      const expirationDate = Number(each.expiry) > 1e11 ? Number(each.expiry) / 1000 : Number(each.expiry);
      if (expirationDate <= Date.now() / 1000) continue;
      const secure = Boolean(each.isSecure);
      const sameSite = { 0: secure ? 'no_restriction' : 'unspecified', 1: 'lax', 2: 'strict' }[Number(each.sameSite)] || 'unspecified';
      const set = await into.set({ url: `${secure ? 'https' : 'http'}://${each.host.replace(/^\./, '')}${each.path}`, name: each.name, value: each.value, path: each.path, secure, httpOnly: Boolean(each.isHttpOnly), sameSite, expirationDate,
        ...(each.host.startsWith('.') && { domain: each.host }) }).then(() => 1, () => 0); // one the browser refuses is left out
      cookies += set;
    }
    await into.flushStore();
  }
  return { from: source.name, history, cookies };
}

module.exports = { sources, importFrom };
