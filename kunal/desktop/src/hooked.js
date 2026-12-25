// What each chat of an agent other than Claude Code is doing, as its hooks tell.
// Codex is given its hooks when it starts; the others get theirs from `cmux hooks setup`.
const AGENTS = require('./bin/hook-agents');
const codex = require('./codex');

const chats = new Map(); // terminal id -> its chat
const STATUS = { prompt: 'working', working: 'working', permission: 'needs_input', stop: 'idle' };
// The rest is about a chat that is known. Told late, it brings none back.
const OPENS = new Set(['start', 'prompt', 'permission']);
const WAITS = /permission|approv|confirm|waiting|needs? your|input|allow/i;

function set(chat, status, at) {
  if (chat.status === status) return;
  chat.status = status;
  chat.at = at;
}
/** Keeps the first and the last of what was said, to name the chat by. */
function say(chat, role, said) {
  if (!said) return;
  chat.said.push({ role, text: said.slice(0, 1000) });
  if (chat.said.length > 12) chat.said.splice(2, 1);
}
const text = (...values) => values.find((value) => typeof value === 'string' && value.trim())?.trim() || '';
const idOf = (input) => [input, input.session, input.data, input.context, input.extra].filter((each) => each && typeof each === 'object')
  .map((each) => text(each.session_id, each.sessionId, each.sessionID, each.conversation_id, each.conversationId, each === input.session && each.id)).find(Boolean) || '';

/** The agent `agent` in `terminal` reports `event`. False when that says nothing about a chat there. */
function report(agent, event, terminal, input) {
  if (event === 'end') return chats.delete(terminal);
  if (event !== 'start' && event !== 'notice' && !STATUS[event]) return false;
  const id = idOf(input);
  let chat = chats.get(terminal);
  if (chat?.agent !== agent || (id && chat.id !== id)) {
    if (!OPENS.has(event) || (agent === 'codex' && !id)) return false;
    chat = { agent, id, status: 'idle', at: Date.now(), name: '', prompted: false, read: null, said: [] };
    chats.set(terminal, chat);
  }
  chat.cwd = text(input.cwd, input.workspace_roots?.[0]) || chat.cwd;
  if (agent === 'codex' && input.transcript_path) chat.file = input.transcript_path;
  if (event === 'prompt') {
    chat.prompted = true;
    chat.name = text(input.prompt, input.user_message, input.message).split('\n')[0].slice(0, 120) || chat.name;
    say(chat, 'user', text(input.prompt, input.user_message, input.message));
  }
  if (event === 'stop') say(chat, 'assistant', text(input.last_assistant_message, input.assistant_message, input.response));
  if (event === 'notice') event = WAITS.test(text(input.notification_type, input.type)) || WAITS.test(text(input.message, input.title, input.body)) ? 'permission' : '';
  chat.asked = event === 'permission' ? Date.now() : 0;
  if (STATUS[event]) set(chat, STATUS[event], Date.now());
  return true;
}

/** Terminal id -> what the chat in it is doing, as `listAgents` gives it. `isOpen` tells whether a terminal still runs. */
async function listHooked(isOpen) {
  const result = {};
  await Promise.all([...chats].map(async ([terminal, chat]) => {
    if (!isOpen(terminal)) { chats.delete(terminal); return; }
    await codex.follow(chat, set).catch(() => { /* not written yet */ });
    result[terminal] = { status: chat.status, at: chat.at, since: chat.status === 'idle' ? null : chat.at, name: chat.name, children: [],
      agent: chat.agent === 'codex' ? 'Codex' : AGENTS[chat.agent].name, sessionId: chat.prompted && chat.id ? chat.id : null, cwd: chat.cwd || null };
  }));
  return result;
}

const places = new Map(); // chat -> terminal id, or null for one outside this app
/** The terminal of a hook that doesn't know it. `find` looks it up, which is slow, so once for each chat. */
async function placeOf(agent, input, event, find) {
  const key = `${agent} ${idOf(input)}`;
  if (event === 'start' || !places.has(key)) places.set(key, find().catch(() => null));
  return places.get(key);
}

/** What is known of the chat in a terminal, to name it by: `agent` is its id. */
const chatIn = (terminal) => { const chat = chats.get(terminal); return chat && { agent: chat.agent, id: chat.id, cwd: chat.cwd, file: chat.file, messages: chat.said }; };

module.exports = { chatIn, report, listHooked, placeOf, AGENTS };
