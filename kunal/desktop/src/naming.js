// Short names for workspaces and tabs, made by the chat's own agent from what
// was said (the Mac's CLI/CMUXCLI+AutoNaming.swift). The agent is run once, with
// no tools, away from your files.
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { claudeDir, codexDir, ends, isPrompt, rows, textOf } = require('./chats');

const isWin = process.platform === 'win32';
const MIN_LINES = 12;
const MIN_GROWTH = 6;
const EVERY_MS = 180 * 1000;
const LIMIT_MS = 60 * 1000;
const MAX_TITLE = 50;
const ASK = 'Generate a 2-5 word title from the attached conversation excerpt. Output only the title.';

// ---------- the agents that can name ----------

const pi = (name, program, more) => ({ name, program, args: ({ file }) => ['--print', '--no-tools', '--no-session', '--no-extensions', '--no-skills', ...more, `@${file}`, ASK] });
const NAMERS = {
  claude: { name: 'Claude Code', program: 'claude', stdin: true,
    // Settings in files: a quote would not pass through every Windows shell.
    files: { 'mcp.json': '{"mcpServers":{}}', 'settings.json': '{"disableAllHooks":true}' },
    args: ({ dir }) => ['-p', '--model', process.env.ANTHROPIC_SMALL_FAST_MODEL?.trim() || 'haiku', '--tools', '', '--disable-slash-commands', '--no-session-persistence', '--strict-mcp-config', '--mcp-config', path.join(dir, 'mcp.json'), '--settings', path.join(dir, 'settings.json')] },
  codex: { name: 'Codex', program: 'codex', stdin: true, answer: 'answer.txt',
    args: ({ dir }) => ['exec', '-c', 'default_tools_enabled=false', '-c', 'tools={}', '-c', 'mcp_servers={}', '-c', "web_search='disabled'", '-c', 'approval_policy=never', '-c', 'shell_environment_policy.inherit=none',
      '--skip-git-repo-check', '--ephemeral', ...(ownProvider() ? [] : ['--ignore-user-config']), '--ignore-rules', '--sandbox', 'read-only', '--cd', dir, '--output-last-message', path.join(dir, 'answer.txt'), '-'] },
  grok: { name: 'Grok', program: 'grok', args: ({ file }) => ['--prompt-file', file, '--output-format', 'plain', '--tools', '', '--disable-web-search', '--no-subagents', '--no-memory', '--verbatim'] },
  opencode: { name: 'OpenCode', program: 'opencode', args: ({ dir, file }) => ['run', '--pure', '--format', 'default', '--dir', dir, '--file', file, ASK] },
  pi: pi('Pi', 'pi', ['--no-prompt-templates', '--no-context-files']), omp: pi('OMP', 'omp', ['--no-rules']),
};
/** Whether Codex is set to a model provider of your own, which its settings describe. */
function ownProvider() {
  try { return /^\s*model_provider\s*=/m.test(fs.readFileSync(path.join(codexDir(), 'config.toml'), 'utf8')); } catch { return false; }
}

// ---------- what was said ----------

async function claudeRecord(id, cwd) {
  const projects = path.join(claudeDir(), 'projects');
  const known = path.join(projects, String(cwd || '').replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`);
  for (const file of [known, ...(await fs.promises.readdir(projects).catch(() => [])).map((name) => path.join(projects, name, `${id}.jsonl`))]) if (fs.existsSync(file)) return file;
  return null;
}
const saidIn = {
  claude: (row) => (/^(user|assistant)$/.test(row.type) && !row.isMeta && !row.isSidechain ? { role: row.type, text: textOf(row.message?.content) } : null),
  codex: (row) => (row.type === 'response_item' && row.payload?.type === 'message' && /^(user|assistant)$/.test(row.payload.role) ? { role: row.payload.role, text: textOf(row.payload.content) } : null),
};
/** What was said in a chat, and how long it is by now. */
async function read({ agent, id, cwd, file, messages }) {
  // Agents that keep no record the app can read tell it in their hooks.
  if (!saidIn[agent]) return { messages: messages || [], length: (messages || []).length * MIN_LINES };
  const record = agent === 'claude' ? await claudeRecord(id, cwd) : file;
  const info = record && await fs.promises.stat(record).catch(() => null);
  if (!info?.size) return { messages: [], length: 0 };
  const all = (await ends(record, info.size)).flatMap(rows);
  return { messages: all.map(saidIn[agent]).filter((each) => each?.text.trim() && (each.role !== 'user' || isPrompt(each.text))), length: Math.max(all.length, Math.round(info.size / 4096)) };
}

/** The question: how the chat began, and where it is now. */
function promptOf(messages, title) {
  const seen = new Set();
  const lines = [...messages.filter(({ role }) => role === 'user').slice(0, 2), ...messages.slice(-4)]
    .map(({ role, text }) => `${role}: ${text.trim().slice(0, 240)}`).filter((line) => !seen.has(line) && seen.add(line));
  return ['You name terminal workspace tabs for a developer running coding agents.', 'Given a conversation excerpt, output ONLY a short title: 2-5 words,', 'in the same language as the conversation, no quotes, no trailing punctuation.', '',
    ...(title ? [`The current title is: ${title}`, "If that still accurately describes the conversation's main topic, output it EXACTLY as given.", ''] : []), 'Conversation excerpt:', ...lines].join('\n');
}
/** The title in an agent's answer, or '' when it holds none. */
function titleIn(answer) {
  // eslint-disable-next-line no-control-regex
  let title = String(answer || '').replace(/\x1b\[[\d;?]*[A-Za-z]/g, '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
  for (let inner; (inner = /^(?:"(.*)"|'(.*)'|“(.*)”)$/.exec(title));) title = (inner[1] ?? inner[2] ?? inner[3]).trim();
  title = title.replace(/\s+/g, ' ');
  if (title.length > MAX_TITLE) title = title.slice(0, MAX_TITLE).replace(/\s+\S*$/, '');
  return title;
}

// ---------- running the agent ----------

function programOf(name) {
  for (const folder of (process.env.PATH || process.env.Path || '').split(path.delimiter)) {
    for (const end of isWin ? ['.exe', '.cmd', '.bat'] : ['']) { const file = path.join(folder, name + end); if (folder && fs.existsSync(file)) return file; }
  }
  return null;
}
const quoted = (text) => (/^[\w@:./\\=-]+$/.test(text) ? text : `"${text}"`);
function launch(file, args, options) {
  if (!/\.(cmd|bat)$/i.test(file)) return spawn(file, args, options);
  return spawn('cmd.exe', ['/d', '/s', '/c', `"${[file, ...args].map(quoted).join(' ')}"`], { ...options, windowsVerbatimArguments: true });
}
const running = new Set();
function end(child) {
  if (isWin) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
  else try { process.kill(-child.pid, 'SIGTERM'); } catch { /* it ended */ }
}
async function answerOf(namer, prompt) {
  const program = programOf(namer.program) || (() => { throw new Error(`${namer.name} was not found`); })();
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'atc-name-'));
  try {
    const file = path.join(dir, 'excerpt.txt');
    for (const [name, text] of Object.entries({ 'excerpt.txt': prompt, ...namer.files })) await fs.promises.writeFile(path.join(dir, name), text, { mode: 0o600 });
    // Its own hooks must not take it for a chat in one of the terminals.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ATC|CMUX)_|^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SESSION|CHILD)/.test(name)));
    const child = launch(program, namer.args({ dir, file }), { cwd: dir, env, windowsHide: true, detached: !isWin, stdio: ['pipe', 'pipe', 'pipe'] });
    running.add(child);
    let out = '';
    let trouble = '';
    child.stdout.setEncoding('utf8').on('data', (part) => { out = (out + part).slice(0, 65536); });
    child.stderr.setEncoding('utf8').on('data', (part) => { trouble = (trouble + part).slice(-2000); });
    child.stdin.on('error', () => { /* it reads none */ });
    child.stdin.end(namer.stdin ? prompt : '');
    const timer = setTimeout(() => end(child), LIMIT_MS);
    const code = await new Promise((done, failed) => { child.on('error', failed).on('close', done); }).finally(() => { clearTimeout(timer); running.delete(child); });
    if (code !== 0) throw new Error(`${namer.name} could not name a chat${trouble.trim() ? `: ${trouble.trim().split('\n').at(-1).slice(0, 200)}` : ''}`);
    return namer.answer ? await fs.promises.readFile(path.join(dir, namer.answer), 'utf8') : out;
  } finally { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}); }
}

const known = new Map(); // chat -> { length, at, title, busy }
let trouble = '';
/**
 * A name for a chat that just ended a turn, or null to leave the one it has.
 * `by` is the agent that names, 'auto' for the chat's own.
 */
async function suggest(chat, by) {
  const namer = Object.hasOwn(NAMERS, by) ? by : chat.agent;
  if (!Object.hasOwn(NAMERS, chat.agent)) return null;
  const key = `${chat.agent} ${chat.id}`;
  const own = known.get(key) || { length: null, at: 0, title: '', busy: false };
  known.set(key, own);
  if (own.busy || Date.now() - own.at < EVERY_MS) return null;
  own.busy = true;
  try {
    const { messages, length } = await read(chat);
    if (!messages.length || length < MIN_LINES) return null;
    if (own.length !== null && length < own.length) own.length = length;
    if (own.length !== null && length - own.length < MIN_GROWTH) return null;
    own.at = Date.now();
    const title = titleIn(await answerOf(NAMERS[namer], promptOf(messages, own.title)));
    trouble = '';
    own.length = length;
    if (!title || title === own.title) return null;
    own.title = title;
    return title;
  } catch (error) { trouble = error.message; return null; } finally { own.busy = false; }
}

module.exports = { suggest, trouble: () => trouble, agents: () => Object.entries(NAMERS).map(([id, { name }]) => ({ id, name })), stop: () => { for (const child of running) end(child); } };
