// What a repository held when an agent's last turn began, for "Last turn" in
// Changes. Snapshots are Git trees, kept in a store of the app's own: nothing
// is written to the repository.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { git, rootOf } = require('./git');

const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_NEW_FILES = 2000;
const MAX_NEW_FILE = 1024 * 1024;
let folder = '';
let turns = {}; // terminal id -> { root, tree, at }
const storeOf = (root) => path.join(folder, crypto.createHash('sha1').update(root).digest('hex').slice(0, 16));

/** Reads what is known of past turns, and drops the old. */
function open(dir) {
  folder = dir;
  try { turns = JSON.parse(fs.readFileSync(path.join(folder, 'turns.json'), 'utf8')); } catch { turns = {}; }
  turns = Object.fromEntries(Object.entries(turns).filter(([, turn]) => Date.now() - turn.at < KEEP_MS));
  const used = new Set(Object.values(turns).map((turn) => path.basename(storeOf(turn.root))));
  fs.promises.readdir(folder, { withFileTypes: true }).then((entries) => Promise.all(entries
    .filter((entry) => entry.isDirectory() && !used.has(entry.name)).map((entry) => fs.promises.rm(path.join(folder, entry.name), { recursive: true, force: true })))).catch(() => { /* none yet */ });
}

let running = Promise.resolve();
/** The files of `root` as they are now, as a Git tree. One at a time: two would share an index. */
function snapshot(root) {
  const next = running.then(async () => {
    const store = storeOf(root);
    await fs.promises.mkdir(path.join(store, 'objects'), { recursive: true });
    const inRepo = async (name) => path.resolve(root, (await git(root, ['rev-parse', '--git-path', name])).trim());
    const index = path.join(store, 'index');
    await fs.promises.copyFile(await inRepo('index'), index).catch(() => fs.promises.rm(index, { force: true }));
    const env = { GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: path.join(store, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: await inRepo('objects') };
    const quiet = ['-c', 'core.safecrlf=false', '-c', 'advice.addEmbeddedRepo=false', '-c', 'core.splitIndex=false'];
    await git(root, [...quiet, 'add', '-u', '--', '.'], { env });
    const fresh = (await git(root, ['ls-files', '-z', '--others', '--exclude-standard'], { env })).split('\0').filter((name) => name && !name.endsWith('/')).slice(0, MAX_NEW_FILES);
    const small = (await Promise.all(fresh.map(async (name) => ((await fs.promises.lstat(path.join(root, name)).catch(() => null))?.size ?? Infinity) <= MAX_NEW_FILE && name))).filter(Boolean);
    if (small.length) await git(root, [...quiet, '--literal-pathspecs', 'add', '--ignore-errors', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input: small.join('\0'), ok: [0, 1] });
    return { env, tree: (await git(root, ['write-tree'], { env })).trim() };
  });
  running = next.catch(() => {});
  return next;
}

/** An agent in `terminal` begins a turn in `cwd`. */
async function begin(terminal, cwd) {
  let root;
  try { root = await rootOf(cwd); } catch { return; }
  try {
    const { tree } = await snapshot(root);
    turns[terminal] = { root, tree, at: Date.now() };
    await fs.promises.writeFile(path.join(folder, 'turns.json'), JSON.stringify(turns));
  } catch (error) { console.error('Could not note the start of a turn:', error.message); }
}

/** The changes in `root` since the last turn in `terminal` began, or else since the latest turn there. */
async function diff(root, terminal, options) {
  const own = turns[terminal]?.root === root ? turns[terminal] : null;
  const turn = own || Object.values(turns).filter((each) => each.root === root).sort((a, b) => b.at - a.at)[0];
  if (!turn) return '';
  const { env, tree } = await snapshot(root);
  return git(root, [...options, turn.tree, tree], { env });
}

module.exports = { open, begin, diff };
