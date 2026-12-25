// Past chats with Claude Code and Codex, from the records they keep.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_CHATS = 300;
const HEAD = 128 * 1024;
const TAIL = 64 * 1024;
const claudeDir = () => process.env.ATC_CLAUDE_DIR || path.join(os.homedir(), '.claude');
const codexDir = () => process.env.CODEX_HOME || path.join(process.env.ATC_CLAUDE_DIR || os.homedir(), '.codex');

const known = new Map(); // file -> { at, chat }

async function ends(file, size) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const part = async (length, from) => { const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, from); return buffer.subarray(0, bytesRead).toString('utf8'); };
    return [await part(Math.min(size, HEAD), 0), size > HEAD ? await part(Math.min(TAIL, size - HEAD), Math.max(HEAD, size - TAIL)) : ''];
  } finally { await handle.close(); }
}
const rows = (text) => text.split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((part) => typeof part.text === 'string').map((part) => part.text).join(' ') : '');
// Text the programs put in themselves, not you.
const isPrompt = (text) => Boolean(text.trim()) && !/^\s*(<|Caveat:|\[Request interrupted|# AGENTS\.md)/.test(text);
const oneLine = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 160);

async function claudeChat(file, size) {
  const [head, tail] = await ends(file, size);
  const all = [...rows(head), ...rows(tail)];
  const cwd = all.find((row) => row.cwd)?.cwd;
  if (!cwd || all.some((row) => row.isSidechain && row.agentId)) return null;
  const last = (key) => all.findLast((row) => typeof row[key] === 'string' && row[key])?.[key];
  const prompt = all.find((row) => row.type === 'user' && !row.isMeta && isPrompt(textOf(row.message?.content)));
  const title = last('customTitle') || last('aiTitle') || last('summary') || (prompt && textOf(prompt.message.content));
  return title ? { agent: 'Claude', id: path.basename(file, '.jsonl'), cwd, title: oneLine(title) } : null;
}
async function codexChat(file, size) {
  const [head] = await ends(file, size);
  const all = rows(head);
  const meta = all.find((row) => row.type === 'session_meta')?.payload;
  if (!meta?.id || !meta.cwd) return null;
  const prompt = all.find((row) => row.payload?.type === 'message' && row.payload.role === 'user' && isPrompt(textOf(row.payload.content)));
  return prompt ? { agent: 'Codex', id: meta.id, cwd: meta.cwd, title: oneLine(textOf(prompt.payload.content)) } : null;
}

/** Files ending in .jsonl `depth` folders below `dir`. */
async function records(dir, depth) {
  const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
  if (!depth) return entries.filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl')).map((entry) => path.join(dir, entry.name));
  return (await Promise.all(entries.filter((entry) => entry.isDirectory()).map((entry) => records(path.join(dir, entry.name), depth - 1)))).flat();
}

/** The latest chats, newest first: { agent, id, cwd, title, at }. */
async function listChats() {
  const found = [
    ...(await records(path.join(claudeDir(), 'projects'), 1)).map((file) => ({ file, parse: claudeChat })),
    ...(await records(path.join(codexDir(), 'sessions'), 3)).map((file) => ({ file, parse: codexChat })),
  ];
  const dated = (await Promise.all(found.map(async (each) => ({ ...each, info: await fs.promises.stat(each.file).catch(() => null) })))).filter(({ info }) => info?.size);
  const latest = dated.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs).slice(0, MAX_CHATS);
  const list = [];
  // A few at a time: there can be hundreds of files.
  for (let i = 0; i < latest.length; i += 16) {
    list.push(...await Promise.all(latest.slice(i, i + 16).map(async ({ file, parse, info }) => {
      const at = `${info.size}:${info.mtimeMs}`;
      if (known.get(file)?.at !== at) known.set(file, { at, chat: await parse(file, info.size).catch(() => null) });
      const { chat } = known.get(file);
      return chat && /^[\w-]+$/.test(chat.id) ? { ...chat, at: info.mtimeMs } : null;
    })));
  }
  return list.filter(Boolean);
}

module.exports = { listChats, claudeDir, codexDir, ends, isPrompt, rows, textOf };
