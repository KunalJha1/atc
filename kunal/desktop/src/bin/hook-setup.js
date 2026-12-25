// `cmux hooks setup` and `uninstall`: adds the app's hooks to an agent's own
// settings, and takes them out again. What else is in those files stays.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AGENTS = require('./hook-agents');

const isWin = process.platform === 'win32';
const PLUGIN_MARK = 'atc-session-plugin';
const isOurs = (command) => /atc-hook(\.cmd)?\b/.test(String(command));
class Fail extends Error {}

/**
 * What an agent runs for `event`. It may do so in Git Bash, PowerShell or the
 * Command Prompt, so this has to mean the same in each of them.
 */
function hookCommand(folder, agent, event) {
  if (!isWin) return `'${folder.replaceAll("'", "'\\''")}/atc-hook' ${agent} ${event}`;
  const file = `${folder.replaceAll('\\', '/')}/atc-hook.cmd`;
  return /^[\w:/.~-]+$/.test(file) ? `${file} ${agent} ${event}` : `powershell -NoProfile -ExecutionPolicy Bypass -Command "& '${file.replaceAll("'", "''")}' ${agent} ${event}"`;
}

/** The settings file of `agent`, as its own variables place it. */
function fileOf(agent, env = process.env) {
  const home = env.HOME && !isWin ? env.HOME : env.USERPROFILE || env.HOME || os.homedir();
  const full = (given) => path.resolve(home, given.replace(/^~(?=[\\/]|$)/, home));
  const folderOf = ({ dir, env: name, shared, sub = '' }) => {
    const given = env[name]?.trim() || env[shared]?.trim();
    return given ? path.join(full(given), sub) : path.join(home, dir);
  };
  let folder = folderOf(agent);
  if (agent.xdg && !env[agent.env]?.trim() && env.XDG_CONFIG_HOME?.trim()) folder = path.join(full(env.XDG_CONFIG_HOME.trim()), agent.xdg);
  // An older version of the agent keeps its settings elsewhere.
  if (agent.older && !fs.existsSync(folder) && fs.existsSync(folderOf(agent.older))) folder = folderOf(agent.older);
  return path.join(folder, agent.file);
}

// ---------- the ways agents write their hooks ----------
// Each gives the file's new text. `commands` is a list of [event, command], empty to take them out.

const without = (list, keep) => list.map(keep).filter(Boolean);
function json(change) {
  return (text, commands, agent) => {
    let settings = {};
    if (text.trim()) {
      try { settings = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Fail('is not plain JSON. Fix it first'); }
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Fail('does not hold settings. Fix it first');
    }
    change(settings, commands, agent);
    return `${JSON.stringify(settings, null, 2)}\n`;
  };
}
/** Lists of hooks by event, where `entry` makes one of ours and `keep` takes ours out of one that is there. */
const lists = (entry, keep) => (settings, commands, agent) => {
  const hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : {};
  for (const [event, list] of Object.entries(hooks)) {
    if (!Array.isArray(list)) continue;
    hooks[event] = without(list, keep);
    if (!hooks[event].length && list.length) delete hooks[event];
  }
  for (const [event, command] of commands) hooks[event] = [...(hooks[event] || []), entry(command, agent)];
  if (Object.keys(hooks).length) settings.hooks = hooks; else delete settings.hooks;
};
const flatKeep = (hook) => (isOurs(hook?.command) ? null : hook);
const nestedKeep = (group) => {
  if (!Array.isArray(group?.hooks) || !group.hooks.some((hook) => isOurs(hook?.command))) return group;
  const hooks = group.hooks.filter((hook) => !isOurs(hook?.command));
  return hooks.length ? { ...group, hooks } : null;
};
const nested = lists((command, { timeout }) => ({ hooks: [{ type: 'command', command, timeout }] }), nestedKeep);
const flat = lists((command) => ({ command }), flatKeep);
const kiro = lists((command) => ({ command, timeout_ms: / ask\b/.test(command) ? 125000 : 5000 }), flatKeep);

const linesOf = (text) => { const lines = text.split(/\r?\n/); if (lines.at(-1) === '') lines.pop(); return lines; };
const joined = (lines) => (lines.length ? `${lines.join('\n')}\n` : '');
/** Takes a block between our marks out of `lines`, with the empty line before it. */
function unmarked(lines, [begin, end]) {
  const result = [...lines];
  for (let at; (at = result.findIndex((line) => line.trim().startsWith(begin))) >= 0;) {
    const last = result.findIndex((line, index) => index > at && line.trim() === end);
    if (last < 0) throw new Fail(`has "${begin}" without its end. Take that line out first`);
    const was = result[at].split(' instead of ')[1];
    result.splice(at, last - at + 1, ...(was ? [was] : []));
    if (!was && at && !result[at - 1].trim()) result.splice(at - 1, 1);
  }
  return result;
}
const spaced = (lines) => (lines.length && lines.at(-1).trim() ? [...lines, ''] : lines);
const indentOf = (line) => /^\s*/.exec(line)[0];
const marks = (name, more = '') => [`# atc hooks ${name} begin${more}`, `# atc hooks ${name} end`];

function toml(text, commands, { timeout }) {
  const mark = marks('kimi');
  const lines = unmarked(linesOf(text), mark);
  if (!commands.length) return joined(lines);
  return joined([...spaced(lines), mark[0], ...commands.flatMap(([event, command]) => ['[[hooks]]', `event = ${JSON.stringify(event)}`, `command = ${JSON.stringify(command)}`, `timeout = ${timeout}`, '']), mark[1]]);
}
function rovodev(text, commands) {
  const mark = marks('rovodev');
  const lines = unmarked(linesOf(text), mark);
  if (!commands.length) return joined(lines);
  const items = (indent) => commands.flatMap(([event, command]) => [`${indent}- name: ${event}`, `${indent}  commands:`, `${indent}    - command: ${JSON.stringify(command)}`]);
  const top = lines.findIndex((line) => /^eventHooks:/.test(line));
  if (top < 0) return joined([...spaced(lines), mark[0], 'eventHooks:', '  events:', ...items('    '), mark[1]]);
  if (!/^eventHooks:\s*(#.*)?$/.test(lines[top])) throw new Fail('has eventHooks on one line. Give it lines of its own first');
  const next = lines.findIndex((line, index) => index > top && /^\S/.test(line));
  const inside = (index) => index > top && (next < 0 || index < next);
  const events = lines.findIndex((line, index) => inside(index) && /^\s+events:/.test(line));
  if (events < 0) lines.splice(top + 1, 0, `  ${mark[0]}`, '  events:', ...items('    '), `  ${mark[1]}`);
  else {
    if (!/^\s+events:\s*(#.*)?$/.test(lines[events])) throw new Fail('has its events on one line. Give them lines of their own first');
    // Beside the ones that are there, as far in as they are.
    const first = lines.findIndex((line, index) => index > events && inside(index) && /^\s*- /.test(line));
    const indent = first < 0 ? `${indentOf(lines[events])}  ` : indentOf(lines[first]);
    lines.splice(events + 1, 0, `${indent}${mark[0]}`, ...items(indent), `${indent}${mark[1]}`);
  }
  return joined(lines);
}
function hermes(text, commands, { timeout }) {
  const mark = marks('hermes');
  const lines = unmarked(linesOf(text), mark);
  if (!commands.length) return joined(lines);
  const items = (indent) => commands.flatMap(([event, command]) => [`${indent}${event}:`, `${indent}  - command: ${JSON.stringify(command)}`, `${indent}    timeout: ${timeout}`]);
  const top = lines.findIndex((line) => /^hooks:/.test(line));
  if (top < 0) return joined([...spaced(lines), mark[0], 'hooks:', ...items('  '), mark[1]]);
  if (/^hooks:\s*(\{\s*\}|\[\s*\]|null|~)\s*$/.test(lines[top])) {
    lines.splice(top, 1, `${mark[0]} instead of ${lines[top]}`, 'hooks:', ...items('  '), mark[1]);
    return joined(lines);
  }
  if (!/^hooks:\s*(#.*)?$/.test(lines[top])) throw new Fail('has its hooks on one line. Give them lines of their own first');
  const next = lines.findIndex((line, index) => index > top && /^\S/.test(line) && !line.startsWith('#'));
  const own = lines.slice(top + 1, next < 0 ? undefined : next);
  const taken = commands.find(([event]) => own.some((line) => new RegExp(`^\\s+${event}:`).test(line)));
  if (taken) throw new Fail(`already has hooks for ${taken[0]}. Add ATC's there yourself: ${taken[1]}`);
  const indent = indentOf(own.find((line) => line.trim() && !line.trim().startsWith('#')) || '  ') || '  ';
  lines.splice(top + 1, 0, `${indent}${mark[0]}`, ...items(indent), `${indent}${mark[1]}`);
  return joined(lines);
}

const FORMATS = {
  flat: json((settings, commands, agent) => { flat(settings, commands, agent); if (commands.length) settings.version ??= 1; }),
  nested: json((settings, commands, agent) => { if (agent.schema && commands.length) settings.schema_version ??= agent.schema; nested(settings, commands, agent); }),
  copilot: json((settings, commands) => Object.assign(settings, { version: 1, hooks: Object.fromEntries(commands.map(([event, command]) => [event, [{ type: 'command', bash: command, powershell: command, timeoutSec: 5 }]])) })),
  kiro: json((settings, commands, agent) => {
    if (commands.length) { settings.name ??= 'cmux'; settings.description ??= 'Tells ATC what Kiro is doing.'; settings.tools ??= ['*']; }
    kiro(settings, commands, agent);
  }),
  antigravity: json((settings, commands, { timeout }) => {
    if (commands.length) settings.cmux = Object.fromEntries(commands.map(([event, command]) => [event, [{ type: 'command', command, timeout }]])); else delete settings.cmux;
  }),
  toml, rovodev, hermes,
};

// ---------- the files ----------

const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
/** Replaces a file in one step. One that is a link keeps being one. */
function write(file, text) {
  let real = file;
  try { real = fs.realpathSync(file); } catch { fs.mkdirSync(path.dirname(file), { recursive: true }); }
  const mode = fs.existsSync(real) ? fs.statSync(real).mode : 0o600;
  fs.writeFileSync(`${real}.atc-tmp`, text, { mode });
  fs.renameSync(`${real}.atc-tmp`, real);
}
/** Hermes runs only the hooks you approved: setting them up is that. */
function approve(file, commands) {
  const list = path.join(path.dirname(file), 'shell-hooks-allowlist.json');
  const text = read(list);
  if (text === null && !commands.length) return;
  let saved;
  try { saved = JSON.parse(text || '{}'); } catch { throw new Fail(`needs ${list}, which is not plain JSON. Fix it first`); }
  const others = (Array.isArray(saved.approvals) ? saved.approvals : []).filter((each) => !isOurs(each?.command));
  saved.approvals = [...others, ...commands.map(([event, command]) => ({ event, command, approved_at: new Date().toISOString() }))];
  write(list, `${JSON.stringify(saved, null, 2)}\n`);
}

/** Adds the hooks of the agent `id`, or takes them out. Gives its file, or null when there was nothing to take out. */
function change(id, folder, install, env) {
  const agent = AGENTS[id];
  const file = fileOf(agent, env);
  try {
    const text = read(file);
    if (agent.format === 'plugin') {
      if (text !== null && !text.includes(PLUGIN_MARK)) { if (install) throw new Fail('is not ATC\'s. Move it away first'); return null; }
      if (install) write(file, fs.readFileSync(path.join(__dirname, agent.plugin), 'utf8').replace('AGENT_ID', id));
      else if (text === null) return null; else fs.rmSync(file);
      return file;
    }
    if (!install && text === null) return null;
    if (agent.whole && !install) { if (!isOurs(text)) return null; fs.rmSync(file); return file; }
    const commands = install ? Object.entries(agent.events).map(([event, name]) => [event, hookCommand(folder, id, name)]) : [];
    if (!install && !isOurs(text)) return null;
    const next = FORMATS[agent.format](text || '', commands, agent);
    if (id === 'hermes') approve(file, commands);
    if (next !== text) write(file, next);
    return file;
  } catch (error) {
    throw error instanceof Fail ? new Error(`${file} ${error.message}.`) : error;
  }
}

const isInstalled = (program, env = process.env) => (env.PATH || env.Path || '').split(path.delimiter)
  .some((folder) => folder && (isWin ? ['.exe', '.cmd', '.bat', '.ps1'] : ['']).some((end) => fs.existsSync(path.join(folder, program + end))));

const USAGE = `Usage: cmux hooks setup [agent]       Shows what an agent is doing in the sidebar
       cmux hooks uninstall [agent]

Without a name: every agent you have. Agents: ${Object.keys(AGENTS).join(', ')}.
Claude Code and Codex need no setup.`;

/** Runs `cmux hooks setup` or `uninstall`. `folder` holds the app's hook program. */
function run([verb, name], folder, say) {
  const install = verb === 'setup';
  const id = { agy: 'antigravity', rovo: 'rovodev', 'hermes-agent': 'hermes' }[name] || name;
  if (id === 'claude' || id === 'codex') return say(`${id === 'claude' ? 'Claude Code' : 'Codex'} needs no setup: start it in a terminal here.`);
  if (id && (id.startsWith('-') || !Object.hasOwn(AGENTS, id))) throw new Error(`There is no agent ${id}. ${USAGE}`);
  if (install && !folder) throw new Error('cmux hooks setup only works in a terminal of ATC.');
  const chosen = id ? [id] : Object.keys(AGENTS).filter((each) => !install || isInstalled(AGENTS[each].program));
  let done = 0;
  let failed = '';
  for (const each of chosen) {
    let file;
    try { file = change(each, folder, install); } catch (error) { failed += `${failed && '\n'}${AGENTS[each].name}: ${error.message}`; continue; }
    if (!file) continue;
    done += 1;
    say(`${AGENTS[each].name}: ${install ? 'hooks are in' : 'took the hooks out of'} ${file}`);
    if (install && AGENTS[each].note) say(`  ${AGENTS[each].note}`);
  }
  if (failed) throw new Error(failed);
  if (!done) return say(install ? `None of these agents is on the path. ${USAGE}` : 'There were no hooks to take out.');
  if (install) say('Chats you start from now on show what they are doing. To undo: cmux hooks uninstall');
}

module.exports = { run, change, hookCommand, fileOf, USAGE };
