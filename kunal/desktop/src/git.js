// What Git says about a folder: its files, what changed, and the changes themselves.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const MAX_PATCH = 12 * 1024 * 1024;
const MAX_NEW_FILES = 200;
const MAX_NEW_FILE = 1024 * 1024;

/** Runs git in `cwd`. Never takes the index's lock, so it can't get in an agent's way. */
function git(cwd, args, { ok = [0], maxBuffer = MAX_PATCH, env, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['--no-optional-locks', '-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', ...args],
      { cwd, maxBuffer, windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env } }, (error, stdout, stderr) => {
        if (error && !ok.includes(error.code)) reject(new Error(String(stderr || error.message).trim().split('\n')[0]));
        else resolve(stdout);
      });
    if (input !== undefined) child.stdin.on('error', () => { /* git has ended; its error says why */ }).end(input);
  });
}
const rootOf = async (folder) => path.normalize((await git(folder, ['rev-parse', '--show-toplevel'])).trim());

/** The state of each changed file under `folder`: { path: letter }. Null outside a repository. */
async function status(folder) {
  try {
    const root = await rootOf(folder);
    const fields = (await git(folder, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'])).split('\0');
    const files = {};
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i];
      if (field.length < 4) continue;
      const [index, work] = field;
      if (index === 'R' || index === 'C') i += 1; // its old name follows
      files[path.join(root, field.slice(3))] = field.startsWith('??') ? 'U' : work !== ' ' ? work : index;
    }
    return files;
  } catch { return null; }
}

/** Files Git knows or would add, relative to `folder`. Null outside a repository. */
async function files(folder) {
  try {
    return (await git(folder, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { maxBuffer: 64 * 1024 * 1024 })).split('\0').filter(Boolean);
  } catch { return null; }
}

/** The branch this one is compared with: the remote's default, or main or master. */
async function baseBranch(root) {
  const tried = [
    async () => (await git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).trim(),
    ...['origin/main', 'origin/master', 'main', 'master'].map((name) => async () => { await git(root, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]); return name; }),
  ];
  for (const attempt of tried) try { return await attempt(); } catch { /* the next one */ }
  return null;
}

/** A new file as the patch that adds it. */
async function added(root, name) {
  const head = `diff --git a/${name} b/${name}\nnew file mode 100644\n`;
  const file = path.join(root, name);
  const info = await fs.promises.lstat(file).catch(() => null);
  if (!info?.isFile()) return '';
  if (info.size > MAX_NEW_FILE) return `${head}Binary files /dev/null and b/${name} differ\n`;
  const data = await fs.promises.readFile(file).catch(() => null);
  if (!data) return '';
  if (data.subarray(0, 8000).includes(0)) return `${head}Binary files /dev/null and b/${name} differ\n`;
  const text = data.toString('utf8');
  if (!text) return head;
  const lines = text.split('\n');
  const ended = lines.at(-1) === '';
  if (ended) lines.pop();
  return `${head}--- /dev/null\n+++ b/${name}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}\n`).join('')}${ended ? '' : '\\ No newline at end of file\n'}`;
}

/**
 * The changes in `folder`'s repository as one patch.
 * `source` is 'unstaged' (new files too), 'staged', 'branch' (since it left the base branch),
 * or 'turn': `sinceTurn(root, options)` gives those.
 */
async function diff(folder, source, sinceTurn) {
  let root;
  try { root = await rootOf(folder); } catch { return { error: 'This folder is not in a Git repository.' }; }
  const options = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '--src-prefix=a/', '--dst-prefix=b/'];
  try {
    const branch = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
    let base = null;
    let patch;
    if (source === 'turn') return { root, branch, patch: await sinceTurn(root, options) };
    if (source === 'staged') patch = await git(root, [...options, '--cached']);
    else if (source === 'branch') {
      base = await baseBranch(root);
      if (!base) return { root, branch, error: 'There is no main or master branch to compare with.' };
      patch = await git(root, [...options, (await git(root, ['merge-base', base, 'HEAD'])).trim()]);
    } else patch = await git(root, options);
    if (source !== 'staged') {
      const fresh = (await git(root, ['ls-files', '-z', '--others', '--exclude-standard'])).split('\0').filter(Boolean);
      patch += (await Promise.all(fresh.slice(0, MAX_NEW_FILES).map((name) => added(root, name)))).join('');
    }
    return { root, branch, base, patch };
  } catch (error) {
    return { root, error: /maxBuffer/.test(error.message) ? 'The changes are too large to show.' : error.message };
  }
}

module.exports = { git, rootOf, status, files, diff };
