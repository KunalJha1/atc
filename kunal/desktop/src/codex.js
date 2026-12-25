// What each Codex chat is doing. Codex's hooks say which terminal a chat runs
// in and when it asks for something; its own record says when a turn starts and
// ends, also for one you stop with Escape, of which no hook tells.
const fs = require('node:fs');

const EVENTS = { SessionStart: 'start', UserPromptSubmit: 'prompt', PermissionRequest: 'permission', Stop: 'stop' };
/** What starts Codex with the app's hooks. Single quotes only: they pass through every Windows shell. */
const ARGS = ['--enable', 'hooks', '--dangerously-bypass-hook-trust',
  ...Object.entries(EVENTS).flatMap(([event, name]) => ['-c', `hooks.${event}=[{hooks=[{type='command',command='cmux hooks codex ${name}',timeout=10}]}]`])];
/** Commands of Codex that start no chat to follow. */
const OTHER = ['agents', 'exec', 'e', 'review', 'login', 'logout', 'mcp', 'plugin', 'mcp-server', 'app-server', 'remote-control', 'app', 'completion', 'update', 'doctor',
  'sandbox', 'debug', 'apply', 'a', 'queue', 'archive', 'delete', 'migrate-rollouts', 'unarchive', 'cloud', 'exec-server', 'features', 'help', '--help', '-h', '--version', '-V'];

const chats = new Map(); // terminal id -> its chat
const MAX_READ = 4 * 1024 * 1024;
// A record is written a moment after its hook ran.
const LAG_MS = 700;

function set(chat, status, at) {
  if (chat.status === status) return;
  chat.status = status;
  chat.at = at;
}

/** Codex in `terminal` reports `event`. */
function report(event, terminal, input) {
  if (event === 'end') return chats.delete(terminal);
  if (!input.session_id || !Object.values(EVENTS).includes(event)) return false;
  let chat = chats.get(terminal);
  if (chat?.id !== input.session_id) {
    chat = { id: input.session_id, status: 'idle', at: Date.now(), name: '', prompted: false, read: null };
    chats.set(terminal, chat);
  }
  if (input.cwd) chat.cwd = input.cwd;
  if (input.transcript_path) chat.file = input.transcript_path;
  if (event === 'prompt') {
    chat.prompted = true;
    chat.name = String(input.prompt || '').trim().split('\n')[0].slice(0, 120);
  }
  chat.asked = event === 'permission' ? Date.now() : 0;
  if (event !== 'start') set(chat, { prompt: 'working', permission: 'needs_input', stop: 'idle' }[event], Date.now());
  return true;
}

/** Takes in what the record says since it was last read. */
async function follow(chat) {
  if (!chat.file) return;
  const { size } = await fs.promises.stat(chat.file);
  // What came before the first hook is over.
  if (chat.read === null || size < chat.read) { chat.read = size; return; }
  if (size === chat.read) return;
  const from = Math.max(chat.read, size - MAX_READ);
  const handle = await fs.promises.open(chat.file, 'r');
  let text;
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(size - from), 0, size - from, from);
    const end = buffer.lastIndexOf(10, bytesRead - 1) + 1; // the last line may be half written
    if (!end) return;
    text = buffer.toString('utf8', 0, end);
    chat.read = from + end;
  } finally { await handle.close(); }
  for (const line of text.split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const at = Date.parse(row.timestamp) || Date.now();
    const type = row.type === 'event_msg' ? row.payload?.type : '';
    if (/^(task|turn)_started$/.test(type)) { chat.prompted = true; if (at > chat.at) set(chat, 'working', at); }
    else if (/^(task|turn)_complete$|^turn_aborted$/.test(type)) { chat.asked = 0; if (at > chat.at - LAG_MS) set(chat, 'idle', at); }
    // It goes on once you have answered.
    else if (chat.asked && at > chat.asked + LAG_MS) { chat.asked = 0; set(chat, 'working', at); }
  }
}

/** Terminal id -> what the chat in it is doing, as `listAgents` gives it. `isOpen` tells whether a terminal still runs. */
async function listCodex(isOpen) {
  const result = {};
  await Promise.all([...chats].map(async ([terminal, chat]) => {
    if (!isOpen(terminal)) { chats.delete(terminal); return; }
    await follow(chat).catch(() => { /* not written yet */ });
    result[terminal] = { status: chat.status, at: chat.at, since: chat.status === 'idle' ? null : chat.at, name: chat.name, children: [],
      agent: 'Codex', sessionId: chat.prompted ? chat.id : null, cwd: chat.cwd || null };
  }));
  return result;
}

module.exports = { ARGS, OTHER, report, listCodex };
