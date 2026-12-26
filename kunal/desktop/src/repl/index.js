// The sessions of `cmux browser repl`. One belongs to the workspace its first
// call came from, and is known there by its name. Without a name a call has a
// session of its own, which ends with it.
const crypto = require('node:crypto');
const profiles = require('../profiles');
const { createDriver } = require('./driver');
const { tooBroad } = require('./files');
const { createHub } = require('./hub');
const { createSession, load } = require('./session');

const IDLE_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 32;
const MAX_PRIVATE = 24;
const MAX_TIMEOUT = 600000;
const NAME = /^[\w.-]{1,64}$/;
const fail = (message) => { throw new Error(message); };

/** `ask(window, method, params, ms)` has a window do something; `windows()` lists them. */
function createRepl({ ask, windows }) {
  const { agent, clipboard, tools, siteOf } = load();
  const sessions = new Map(); // workspace and name -> its entry
  const hub = createHub({ ask, agentSource: agent, clipboardSource: clipboard });
  let sweeping = null;

  /** What a workspace has open, wherever it is now. */
  async function look(workspace) {
    for (const { id } of windows()) {
      const found = await ask(id, 'pages', { workspace });
      if (found) return { window: id, ...found, pages: found.pages.map((page) => ({ ...page, partition: page.partition || profiles.partitionOf(page.profile) })) };
    }
    return fail('The workspace of this session is closed.');
  }
  async function end(key) {
    const entry = sessions.get(key);
    if (!entry) return false;
    sessions.delete(key);
    if (!sessions.size) { clearInterval(sweeping); sweeping = null; }
    await entry.session.end();
    return true;
  }
  const sweep = () => { for (const [key, entry] of sessions) if (!entry.session.busy && Date.now() - entry.used > IDLE_MS) end(key); };

  async function evaluate({ code, name, owner, timeout = 120000, maxOutput, cwd }, workspace) {
    if (typeof code !== 'string') fail('No code to evaluate');
    if (name && !NAME.test(name)) fail("A session name is 1 to 64 characters: letters, digits, '.', '_' and '-'");
    if (!(timeout >= 1 && timeout <= MAX_TIMEOUT)) fail(`--timeout must be 1 to ${MAX_TIMEOUT} milliseconds (10 minutes)`);
    const once = !name;
    const called = name || `oneshot-${crypto.randomUUID()}`;
    const secret = once ? crypto.randomUUID() : owner;
    const key = `${workspace} ${called}`;
    const why = cwd && tooBroad(cwd);
    if (why) fail(why);
    let entry = sessions.get(key);
    if (entry && entry.owner !== secret) fail('That REPL session belongs to another client; name a session with --session to share one');
    if (!entry) {
      if (sessions.size >= MAX_SESSIONS) fail(`Too many browser REPL sessions are open; reset one with \`cmux browser repl reset NAME\` (\`cmux browser repl list\` lists this workspace's) (${MAX_SESSIONS})`);
      if (secret && [...sessions.values()].filter((each) => each.owner).length >= MAX_PRIVATE) fail(`Too many private browser REPL sessions are open (runs without --session); quit REPL clients you no longer use or wait 30 minutes for idle ones to end (${MAX_PRIVATE})`);
      const driver = createDriver({ hub, scope: () => look(workspace), sessionId: called, urlMatches: tools.urlMatches, siteOf });
      hub.drivers.add(driver);
      entry = { name: called, workspace, owner: secret, used: Date.now(), session: createSession({ name: called, cwd, driver, typed: hub.typed }) };
      sessions.set(key, entry);
      sweeping ??= setInterval(sweep, 60 * 1000);
    }
    entry.used = Date.now();
    try { return { ...await entry.session.evaluate({ code, folder: cwd, timeout, maxOutput }), session: called }; } finally { entry.used = Date.now(); if (once) await end(key); }
  }

  const ops = {
    eval: evaluate,
    list: (_params, workspace) => ({ sessions: [...sessions.values()].filter((entry) => entry.workspace === workspace && !entry.owner).map(({ name, used, session }) => ({ session: name, cwd: session.cwd, idle_seconds: session.busy ? 0 : Math.floor((Date.now() - used) / 1000) })) }),
    async reset({ name, owner }, workspace) {
      if (!name) fail('A session name is required');
      const key = `${workspace} ${name}`;
      if (sessions.get(key)?.owner !== owner && sessions.has(key)) fail('That REPL session belongs to another client; name a session with --session to share one');
      return { session: name, existed: await end(key) };
    },
    guide: () => ({ text: load().read('guide.md').trimEnd() }),
  };
  return {
    run: (params, workspace) => (Object.hasOwn(ops, params.op) ? ops[params.op](params, workspace) : fail(`browser repl has no ${params.op}`)),
    end: () => Promise.all([...sessions.keys()].map(end)),
  };
}

module.exports = { createRepl };
