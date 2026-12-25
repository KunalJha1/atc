// The files in a workspace's folder: listing them, reading one, and finding text in them.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { files: gitFiles } = require('./git');

const isWin = process.platform === 'win32';
const MAX_TEXT = 4 * 1024 * 1024;
const MAX_IMAGE = 24 * 1024 * 1024;
const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.avif': 'image/avif' };
const SKIPPED = new Set(['.git', '.hg', '.svn', 'node_modules', '.DS_Store']);
const MAX_WALK = 20000;
const MAX_FOUND = 2000;
const MAX_LINE = 400;

/** A full path on this computer. UNC paths would make Windows contact another one. */
function local(file) {
  const full = path.resolve(String(file));
  if (!path.isAbsolute(String(file)) || (isWin && /^[\\/]{2}/.test(full))) throw new Error('Not a file on this computer');
  return full;
}

/** What is in a folder, folders first. */
async function list(folder) {
  const entries = await fs.promises.readdir(local(folder), { withFileTypes: true }).catch(() => []);
  const rows = await Promise.all(entries.filter(({ name }) => name !== '.git' && name !== '.DS_Store').map(async (entry) => {
    const full = path.join(folder, entry.name);
    const directory = entry.isDirectory() || (entry.isSymbolicLink() && Boolean((await fs.promises.stat(full).catch(() => null))?.isDirectory()));
    return { name: entry.name, path: full, directory };
  }));
  return rows.sort((a, b) => b.directory - a.directory || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

/** A file as { text }, { image } (a data: address), or { why } it can't be shown. `fixed` text isn't UTF-8: saving it would damage the file. */
async function read(file) {
  const full = local(file);
  const { size } = await fs.promises.stat(full);
  const type = IMAGES[path.extname(full).toLowerCase()];
  if (type && size <= MAX_IMAGE) return { image: `data:${type};base64,${(await fs.promises.readFile(full)).toString('base64')}` };
  if (size > MAX_TEXT) return { why: 'This file is too large to show here.' };
  const data = await fs.promises.readFile(full);
  if (data.subarray(0, 8000).includes(0)) return { why: 'This file is not text.' };
  const text = data.toString('utf8');
  return { text, fixed: !Buffer.from(text).equals(data) };
}
/** Saves `text`, unless the file is no longer `before`. */
async function write(file, text, before) {
  const full = local(file);
  const now = await fs.promises.readFile(full, 'utf8').catch(() => null);
  if (now !== before && now !== text) return false;
  if (now !== text) await fs.promises.writeFile(full, text);
  return true;
}

/** Every file under `folder` that isn't a dependency, relative to it. */
async function walk(folder) {
  const found = [];
  const waiting = [''];
  while (waiting.length && found.length < MAX_WALK) {
    const at = waiting.shift();
    for (const entry of await fs.promises.readdir(path.join(folder, at), { withFileTypes: true }).catch(() => [])) {
      if (SKIPPED.has(entry.name)) continue;
      const name = at ? `${at}/${entry.name}` : entry.name;
      if (entry.isDirectory()) waiting.push(name); else if (entry.isFile()) found.push(name);
    }
  }
  return found;
}
const names = async (folder) => (await gitFiles(local(folder))) ?? walk(local(folder));

const clip = (line) => { const text = line.replace(/\r$/, ''); return text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}…` : text; };

/** Searches with Git, which reads its files far faster. Null where there is no repository. */
function gitGrep(folder, query, { regex, matchCase }, signal) {
  return new Promise((resolve) => {
    const args = ['--no-optional-locks', '-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', 'grep', '-n', '-I', '-z', '--no-color', '--untracked', regex ? '-E' : '-F', ...(matchCase ? [] : ['-i']), '-e', query, '--', '.'];
    const child = spawn('git', args, { cwd: folder, windowsHide: true, signal });
    const found = [];
    let rest = '';
    let complaint = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data) => {
      const lines = (rest + data).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        const [name, number, ...text] = line.split('\0');
        if (text.length && found.length < MAX_FOUND) found.push({ name, line: Number(number), text: clip(text.join('\0')) });
      }
      if (found.length >= MAX_FOUND) child.kill();
    });
    child.stderr.on('data', (data) => { complaint += data; });
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      if (code === 128 || code === 129) resolve(/not a git repository/i.test(complaint) ? null : { found: [], error: complaint.trim().split('\n')[0].replace(/^fatal: /, '') });
      else resolve({ found, more: found.length >= MAX_FOUND });
    });
  });
}
async function plainSearch(folder, query, { regex, matchCase }, signal) {
  let test;
  try {
    const wanted = regex ? new RegExp(query, matchCase ? '' : 'i') : null;
    const lower = query.toLowerCase();
    test = (line) => (wanted ? wanted.test(line) : matchCase ? line.includes(query) : line.toLowerCase().includes(lower));
  } catch (error) { return { found: [], error: error.message }; }
  const found = [];
  for (const name of await walk(folder)) {
    if (signal.aborted || found.length >= MAX_FOUND) break;
    const { text } = await read(path.join(folder, name)).catch(() => ({}));
    if (!text) continue;
    text.split('\n').forEach((line, index) => { if (found.length < MAX_FOUND && test(line)) found.push({ name, line: index + 1, text: clip(line) }); });
  }
  return { found, more: found.length >= MAX_FOUND };
}

let searching = null;
/** Lines that hold `query`: { found: [{ name, line, text }], more, error }. A new search ends the last one. */
async function search(folder, query, options) {
  searching?.abort();
  const mine = new AbortController();
  searching = mine;
  const full = local(folder);
  const result = await gitGrep(full, query, options, mine.signal) ?? await plainSearch(full, query, options, mine.signal);
  return mine.signal.aborted ? null : result;
}

module.exports = { list, read, write, names, search, local };
