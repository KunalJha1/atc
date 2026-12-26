// The files an agent's repl code may use: those in the folder it was started in,
// its own temporary folder, and what its tabs downloaded. As on the Mac, a link
// is never followed out of these.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_READ = 64 * 1024 * 1024;
const MAX_WRITTEN = 2 * 1024 * 1024 * 1024;
const trouble = (code, message) => Object.assign(new Error(`${code}: ${message}`), { code });
const same = process.platform === 'linux' ? (name) => name : (name) => name.toLowerCase();
const isIn = (folder, file) => { const rest = path.relative(same(folder), same(file)); return !rest || (rest.split(path.sep)[0] !== '..' && !path.isAbsolute(rest)); };

/** Why `folder` is too much to hand to an agent, or null. */
function tooBroad(folder) {
  let real;
  try { real = fs.realpathSync.native(folder); } catch { return `There is no folder ${folder}`; }
  if (path.parse(real).root === real || [os.homedir(), os.tmpdir()].some((each) => isIn(real, fs.realpathSync.native(each)))) return `browser repl gives code the files of the folder it runs in, and ${real} is too much. cd to a project or scratch folder first`;
  return null;
}

/** `place()` gives the folders `{ cwd, tmpdir }`; `readable` are files anywhere that may be read. */
function createFiles({ place, readable }) {
  let written = 0;
  const roots = () => { const { cwd, tmpdir } = place(); return [cwd, tmpdir]; };
  const exists = (file) => { try { fs.lstatSync(file); return true; } catch { return false; } };
  /** Where `file` really is, or null when a link on the way leads nowhere. */
  function real(file) {
    let head = path.resolve(file);
    const tail = [];
    while (!fs.existsSync(head) && path.dirname(head) !== head) {
      if (exists(head)) return null;
      tail.unshift(path.basename(head));
      head = path.dirname(head);
    }
    return path.join(fs.realpathSync.native(head), ...tail);
  }
  /** `raw` as a full path, if it may be used so. `itself` is for a link, and not what it leads to. */
  function check(raw, { write, itself } = {}) {
    if (typeof raw !== 'string' || !raw) throw trouble('EINVAL', 'missing path');
    if (raw.length > 1024) throw trouble('ENAMETOOLONG', 'the path is too long');
    // `file:stream` names a hidden part of a file, and `\\\\server` another computer.
    if (process.platform === 'win32' && (/^[\\/]{2}/.test(raw) || raw.replace(/^[a-z]:/i, '').includes(':'))) throw trouble('EACCES', `permission denied, '${raw}'`);
    const full = path.resolve(place().cwd, raw);
    const followed = real(full);
    const parent = itself && real(path.dirname(full));
    const file = itself ? parent && path.join(parent, path.basename(full)) : followed;
    if (file && (roots().some((root) => isIn(root, file)) || (!write && readable.has(file)))) return file;
    throw trouble('EACCES', `permission denied, '${raw}' is outside the REPL's directories`);
  }
  const typeOf = (stat) => (stat.isSymbolicLink() ? 'symlink' : stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : 'other');
  const about = (stat) => ({ size: stat.size, type: typeOf(stat), mtimeMs: stat.mtimeMs, birthtimeMs: stat.birthtimeMs });
  const spend = (bytes) => { if (written + bytes > MAX_WRITTEN) throw trouble('EDQUOT', 'this session wrote its 2 GiB'); written += bytes; };
  const ops = {
    resolve: ({ path: file }) => check(file),
    exists: ({ path: file }) => { try { return fs.existsSync(check(file)); } catch { return false; } },
    readFile({ path: file }) {
      const found = check(file);
      const { size } = fs.statSync(found);
      if (size > MAX_READ) throw trouble('ERR_FS_FILE_TOO_LARGE', `${file} is larger than 64 MiB`);
      return fs.readFileSync(found).toString('base64');
    },
    writeFile({ path: file, base64, append }) { const to = check(file, { write: true }); const data = Buffer.from(base64 || '', 'base64'); spend(data.length); fs[append ? 'appendFileSync' : 'writeFileSync'](to, data); return null; },
    mkdir: ({ path: file, recursive }) => { fs.mkdirSync(check(file, { write: true }), { recursive: Boolean(recursive) }); return null; },
    readdir({ path: file }) { return fs.readdirSync(check(file), { withFileTypes: true }).map((entry) => ({ name: entry.name, type: typeOf(entry) })).sort((a, b) => (a.name < b.name ? -1 : 1)); },
    stat: ({ path: file }) => about(fs.statSync(check(file))),
    lstat: ({ path: file }) => about(fs.lstatSync(check(file, { itself: true }))),
    rm({ path: file, recursive, force }) {
      const found = check(file, { write: true, itself: true });
      if (roots().some((root) => isIn(found, root))) throw trouble('EACCES', 'refusing to remove the REPL working directory');
      fs.rmSync(found, { recursive: Boolean(recursive), force: Boolean(force) });
      return null;
    },
    rename: ({ from, to }) => { fs.renameSync(check(from, { write: true, itself: true }), check(to, { write: true, itself: true })); return null; },
    copyFile({ from, to }) {
      const [source, target] = [check(from), check(to, { write: true })];
      spend(fs.statSync(source).size);
      // Beside its place first, so that a copy that fails leaves what was there.
      const beside = path.join(path.dirname(target), `.${path.basename(target)}.cmux-copy-${crypto.randomUUID()}`);
      try { fs.copyFileSync(source, beside); fs.renameSync(beside, target); } catch (error) { fs.rmSync(beside, { force: true }); throw error; }
      return null;
    },
  };
  return (op, args) => (Object.hasOwn(ops, op) ? ops[op](args || {}) : (() => { throw trouble('EINVAL', `unknown fs operation ${op}`); })());
}

module.exports = { createFiles, tooBroad };
