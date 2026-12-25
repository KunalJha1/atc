// What each Claude Code chat is doing, from the files it keeps in ~/.claude,
// as the Mac app reads them (Sources/ClaudeLiveStatus.swift). A chat belongs to
// the terminal whose shell started it.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const isWin = process.platform === 'win32';
const claudeDir = () => process.env.ATC_CLAUDE_DIR || path.join(os.homedir(), '.claude');
const readJson = async (file) => { try { return JSON.parse(await fs.promises.readFile(file, 'utf8')); } catch { return null; } };
const isAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};
// A subagent that stopped writing this long ago, unfinished, has died with its chat.
const STALE_MS = 15 * 60 * 1000;
// A finished subagent is listed this long.
const FINISHED_MS = 60 * 1000;
// One no longer listed is looked at this often, in case its chat goes on with it.
const OVER_MS = 10 * 1000;

// ---------- which terminal a chat runs in ----------

/** Every process's parent. Slow on Windows, so it is read only for a new chat. */
function readParents() {
  return new Promise((resolve) => {
    const done = (_error, stdout) => {
      const parents = new Map();
      for (const line of String(stdout || '').split(/\r?\n/)) {
        const [pid, parent] = line.trim().split(/\s+/).map(Number);
        if (pid) parents.set(pid, parent);
      }
      resolve(parents);
    };
    if (isWin) {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'],
      { windowsHide: true, timeout: 15000 }, done);
    } else {
      execFile('ps', ['-A', '-o', 'pid=,ppid='], { timeout: 5000 }, done);
    }
  });
}

/** The terminal whose shell started the process `pid`, itself or through others. */
function terminalIn(parents, pid, shells) {
  for (let at = pid, hops = 0; at && hops < 64; at = parents.get(at), hops++) if (shells().has(at)) return shells().get(at);
  return null;
}

// Chat pid -> terminal id, or null for a chat outside this app. A process keeps
// its parent, so one answer lasts as long as the chat does.
const chatTerminal = new Map();
let placing = null;
let failedAt = 0;
function placeChats(chats, shells) {
  const fresh = chats.filter((chat) => !chatTerminal.has(chat.pid));
  if (!fresh.length || placing || Date.now() - failedAt < 5000) return placing;
  placing = readParents().then((parents) => {
    for (const { pid } of fresh) {
      // Not listed: the list could not be read, so ask again later.
      if (!parents.has(pid)) { failedAt = Date.now(); continue; }
      chatTerminal.set(pid, terminalIn(parents, pid, shells));
    }
  }).finally(() => { placing = null; });
  return placing;
}

/** The terminal the process `pid` runs in, or null. */
async function terminalOf(pid, shells) {
  return terminalIn(await readParents(), pid, shells);
}

// ---------- subagents ----------

const folders = new Map(); // session id -> { folder, at }
/** The folder beside a chat's transcript. Claude names a project's after its path. */
async function sessionFolder(chat) {
  const known = folders.get(chat.sessionId);
  if (known?.folder || (known && Date.now() - known.at < 30000)) return known.folder;
  const projects = path.join(claudeDir(), 'projects');
  const exists = async (project) => {
    const folder = path.join(projects, project, chat.sessionId);
    return (await fs.promises.stat(folder).catch(() => null))?.isDirectory() ? folder : null;
  };
  let folder = chat.cwd ? await exists(String(chat.cwd).replace(/[^A-Za-z0-9]/g, '-')) : null;
  // Look through the others only now and then: a chat has no folder until it needs one.
  if (!folder && (!chat.cwd || known)) {
    for (const project of await fs.promises.readdir(projects).catch(() => [])) {
      folder = await exists(project);
      if (folder) break;
    }
  }
  folders.set(chat.sessionId, { folder, at: Date.now() });
  return folder;
}

const over = new Map(); // record of a subagent no longer listed -> when to look again
const startedAt = new Map(); // subagent record -> when its first line was written
async function firstStamp(file, fallback) {
  if (startedAt.has(file)) return startedAt.get(file);
  let stamp = fallback;
  let handle;
  try {
    handle = await fs.promises.open(file, 'r');
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096), 0, 4096, 0);
    const time = /"timestamp":"([^"]+)"/.exec(buffer.subarray(0, bytesRead).toString())?.[1];
    if (Date.parse(time)) stamp = Date.parse(time);
  } catch { /* use the fallback */ } finally { await handle?.close(); }
  startedAt.set(file, stamp);
  return stamp;
}

/**
 * The subagents a chat started, from the records Claude keeps beside its
 * transcript. A background chat also says itself which are done: `fan`.
 */
async function subagentsOf(chat, fan) {
  const folder = await sessionFolder(chat);
  if (!folder) return [];
  const dir = path.join(folder, 'subagents');
  const names = (await fs.promises.readdir(dir).catch(() => [])).filter((name) => name.endsWith('.meta.json'));
  const now = Date.now();
  const said = new Map((Array.isArray(fan) ? fan : []).filter((item) => item?.kind === 'agent').map((item) => [`agent-${item.id}.meta.json`, item]));
  const list = await Promise.all(names.map(async (name) => {
    const file = path.join(dir, `${name.slice(0, -'.meta.json'.length)}.jsonl`);
    if (over.get(file) > now) return null;
    const isOver = () => { over.set(file, now + OVER_MS); return null; };
    const changed = (await fs.promises.stat(file).catch(() => null))?.mtimeMs;
    if (!changed) return null;
    if (now - changed > STALE_MS) return isOver();
    const meta = await readJson(path.join(dir, name)) || {};
    const ended = Number(said.get(name)?.doneAt) || (meta.finished ? changed : null);
    if (ended && now - ended > FINISHED_MS) return isOver();
    return { id: name, label: meta.description || meta.name || said.get(name)?.label || 'Subagent', file,
      running: !ended, started: await firstStamp(file, changed), ended };
  }));
  return list.filter(Boolean);
}

// ---------- chats ----------

const SIDEBAR_STATUS = { busy: 'working', shell: 'working', idle: 'idle', waiting: 'needs_input' };

/**
 * The chat a terminal is showing. Once a chat has moved to the background, its
 * terminal can open any other background chat, which only its title names.
 */
function chatShown(own, chats, title) {
  if (!own.parkedJobId) return own;
  const parked = chats.find((chat) => chat.jobId === own.parkedJobId);
  const name = String(title || '').replace(/^[^\p{L}\p{N}]+/u, '');
  if (name && parked?.name !== name) {
    const named = chats.filter((chat) => chat.jobId && chat.name === name);
    if (named.length === 1) return named[0];
  }
  return parked || own;
}

/**
 * Terminal id -> what the chat in it is doing.
 * `shells` gives each shell's pid and terminal; `titles` each terminal's title.
 */
async function listAgents(shells, titles = {}) {
  const dir = path.join(claudeDir(), 'sessions');
  const files = (await fs.promises.readdir(dir).catch(() => [])).filter((name) => name.endsWith('.json'));
  const chats = (await Promise.all(files.map((name) => readJson(path.join(dir, name)))))
    .filter((chat) => chat && Number.isInteger(chat.pid) && typeof chat.sessionId === 'string' && isAlive(chat.pid));
  await placeChats(chats, shells);
  const pids = new Set(chats.map((chat) => chat.pid));
  for (const pid of chatTerminal.keys()) if (!pids.has(pid)) chatTerminal.delete(pid);

  const result = {};
  await Promise.all(chats.map(async (own) => {
    const terminal = chatTerminal.get(own.pid);
    if (!terminal) return;
    const chat = chatShown(own, chats, titles[terminal]);
    const job = /^[\w-]+$/.test(chat.jobId || '') ? await readJson(path.join(claudeDir(), 'jobs', chat.jobId, 'state.json')) : null;
    const status = job?.state === 'blocked' ? 'needs_input' : SIDEBAR_STATUS[chat.status];
    if (!status) return;
    const children = await subagentsOf(chat, job?.fan);
    const since = Number(chat.statusUpdatedAt) || null;
    if (result[terminal] && (result[terminal].at || 0) > (since || 0)) return;
    result[terminal] = { status, at: since, since: status === 'idle' ? null : since, name: chat.name || '', children,
      // What brings this chat back later. One with no prompt yet was never saved.
      sessionId: own.promptedAt ? own.sessionId : null, cwd: own.cwd || null };
  }));
  return result;
}

// ---------- a subagent's record ----------

const KEYS = ['description', 'command', 'file_path', 'pattern', 'url', 'query', 'prompt', 'skill'];
const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((part) => part.type === 'text').map((part) => part.text).join('\n') : '');

/**
 * A subagent's record as readable lines, or `{ same: true }` when it is still
 * at `version`. Only records under ~/.claude/projects are read.
 */
async function readAgent(file, version) {
  const projects = path.join(claudeDir(), 'projects') + path.sep;
  const resolved = path.resolve(String(file));
  if (!resolved.startsWith(projects) || !resolved.endsWith('.jsonl')) return null;
  const metaFile = resolved.replace(/\.jsonl$/, '.meta.json');
  const [now, metaNow] = await Promise.all([resolved, metaFile].map((name) => fs.promises.stat(name).catch(() => null)));
  if (!now) return null;
  const at = `${now.size}:${now.mtimeMs}:${metaNow?.mtimeMs}`;
  if (at === version) return { same: true };
  const text = await fs.promises.readFile(resolved, 'utf8').catch(() => null);
  if (text === null) return null;
  const meta = await readJson(metaFile) || {};
  const lines = [];
  for (const raw of text.split('\n')) {
    let row;
    try { row = JSON.parse(raw); } catch { continue; }
    const content = row.message?.content;
    const items = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    for (const item of items) {
      if (item.type === 'text' && item.text?.trim()) lines.push({ kind: row.type === 'user' ? 'user' : 'text', text: item.text });
      else if (item.type === 'tool_use') {
        const input = item.input || {};
        const key = KEYS.find((k) => typeof input[k] === 'string');
        lines.push({ kind: 'tool', text: `${item.name}${key ? ` ${input[key]}` : ''}` });
      } else if (item.type === 'tool_result') {
        lines.push({ kind: item.is_error ? 'error' : 'result', text: textOf(item.content) });
      }
    }
  }
  return { version: at, label: meta.description || meta.name || 'Subagent', finished: Boolean(meta.finished), lines };
}

module.exports = { listAgents, readAgent, terminalOf };
