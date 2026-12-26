// One `cmux browser repl` session: the thread its code runs in, and the guards
// between that code and everything else. What it prints, reads and is told goes
// through `boundary`, which hides secrets and keeps to the rules for sites (the
// same module that checks the Mac's runtime, tests/browser-parity).
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { MessageChannel, Worker } = require('node:worker_threads');
const { createFiles } = require('./files');
const { fetchFor } = require('./fetch');

const MAX_WAITING = 64;
const MAX_LINES = 16 * 1024 * 1024;
const STOP_MS = 2000;
const HEAP_MB = 512;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const runtime = path.join(__dirname, '..', '..', 'dist', 'browser-repl');

let loaded;
/** The runtime's files, the same as the Mac's, and what of them the app itself uses. */
function load() {
  if (loaded) return loaded;
  const read = (name) => fs.readFileSync(path.join(runtime, name), 'utf8');
  const manifest = JSON.parse(read('manifest.json'));
  // The app reads addresses the way the agent's code does.
  const tools = vm.createContext(Object.create(null));
  for (const name of manifest.repl) vm.runInContext(read(name), tools, { filename: name });
  const { createBoundary, siteOf } = require(path.join(runtime, 'boundary.js'));
  loaded = {
    scripts: manifest.repl.map((name) => ({ name, source: read(name) })),
    agent: `(() => {\nconst module = {};\n${read('vendor/playwright-injected.js')}\n;const __cmuxInjectedScriptFactory = module.exports.InjectedScript;\n${read('page-agent.js').replace('browserName: "webkit"', 'browserName: "chromium"')}\n})()`,
    clipboard: read('page-clipboard.js'), tools: vm.runInContext('CmuxBrowserRepl.agentTools', tools), createBoundary, siteOf, read,
  };
  return loaded;
}

// The app's own names for what you typed into a sign-in sheet.
const TYPED = /^typed\.[\da-f-]{36}$/;

function createSession({ name, cwd, driver, typed = [] }) {
  const { scripts, tools, createBoundary, read } = load();
  const boundary = createBoundary(tools);
  const parent = path.join(os.tmpdir(), 'cmux-browser-repl');
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const tmpdir = fs.realpathSync.native(fs.mkdtempSync(path.join(parent, `${name.slice(0, 40)}-`)));
  const real = (folder) => (folder ? fs.realpathSync.native(folder) : tmpdir);
  const place = { cwd: real(cwd), tmpdir };
  const readable = new Set();
  const files = createFiles({ place: () => place, readable });
  const host = boundary.wrapHost({ fsOp: files, print() {}, fetch: (url, init) => fetchFor(driver, url, init) });
  const guarded = boundary.wrapDriver(driver);
  driver.hide = ({ value, origin }) => boundary.secretsOp('set', { name: `typed.${crypto.randomUUID()}`, value, domains: [origin] });
  typed.forEach(driver.hide);
  /** What code asks of its secrets, which knows nothing of those. */
  const secrets = (op, args) => {
    const found = args.name && TYPED.test(args.name) ? (op === 'set' ? fail('invalid', 'secrets.set: this name is taken') : false) : host.secrets(op, args);
    return op === 'list' ? found.filter((each) => !TYPED.test(each.name)) : found;
  };
  const drive = (method, params) => (method === 'input.insertText' && TYPED.test(params.secret || '') ? fail('invalid', 'there is no such secret') : guarded.call(method, params));
  const now = {
    fs: (op, args) => { try { return host.fsOp(op, args); } catch (error) { error.message = boundary.redact(error.message); throw error; } },
    secrets, policy: host.policy,
    readResource(_op, { path: file }) { const full = path.resolve(runtime, String(file)); try { return full.startsWith(runtime + path.sep) ? read(path.relative(runtime, full)) : null; } catch { return null; } },
  };

  let worker = null;
  let current = null; // the cell that runs
  let last = 0;
  const waiting = [];
  const over = new Set(); // cells that timed out: what they started is stopped

  for (const event of ['tab.created', 'tab.closed', 'tab.crashed', 'tab.navigated', 'tab.loadState', 'navigation.blocked', 'dialog.opened', 'filechooser.opened', 'download.started', 'download.finished', 'console', 'pageerror', 'request', 'response', 'requestfailed', 'requestfinished']) {
    guarded.on(event, (payload) => {
      if (event === 'download.finished' && payload.path) readable.add(fs.realpathSync.native(payload.path));
      const text = JSON.stringify(payload);
      worker?.postMessage({ event: { name: event, payload: text.length > 1024 * 1024 ? JSON.stringify({ targetId: payload.targetId, withheld: 'it is larger than 1 MiB' }) : text } });
    });
  }

  function start() {
    const { port1, port2 } = new MessageChannel();
    const flag = new Int32Array(new SharedArrayBuffer(4));
    const made = new Worker(fs.readFileSync(path.join(__dirname, 'worker.js'), 'utf8'), { eval: true, env: {}, name: 'browser repl', stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: HEAP_MB },
      transferList: [port2], workerData: { scripts, port: port2, flag, about: { sessionId: name, cwd: place.cwd, tmpdir, homedir: os.homedir() } } });
    const answer = (id, work) => work().then((value) => ({ id, error: null, value: value === undefined ? null : JSON.stringify(value) }), (error) => ({ id, error: JSON.stringify({ code: typeof error.code === 'string' ? error.code : 'failed', message: boundary.redact(String(error.message)) }), value: null }))
      .then((result) => { if (worker === made) made.postMessage({ result }); });
    made.on('message', (message) => {
      if (worker !== made) return;
      if (message.now) {
        let reply;
        try { reply = { ok: now[message.now](message.op, JSON.parse(message.args)) ?? null }; } catch (error) { reply = { error: { code: error.code || 'invalid', message: error.message } }; }
        port1.postMessage(JSON.stringify(reply));
        Atomics.store(flag, 0, 1);
        Atomics.notify(flag, 0);
      } else if (message.print) print(message.print, message.text);
      else if (message.driver) answer(message.driver, async () => (over.has(message.cell) ? cancelled(message.method) : drive(message.method, JSON.parse(message.params))));
      else if (message.fetch) answer(message.fetch, async () => (over.has(message.cell) ? cancelled('fetch') : fetchIt(JSON.parse(message.request))));
      else if ('done' in message && current && message.done === current.id) finish(message.error && boundary.redact(message.error));
      else if (current && message.cancelled === current.id) finish(current.late);
    });
    made.on('error', (error) => { if (worker === made) { worker = null; finish(`The session ended: ${error.message}. Its variables are gone.`); } });
    made.on('exit', () => { if (worker === made) { worker = null; finish('The session ended. Its variables are gone.'); } });
    worker = made;
  }
  const cancelled = (what) => { throw Object.assign(new Error(`${what}: cancelled because the cell that started this work timed out`), { code: 'cancelled' }); };
  async function fetchIt({ url, headers, bodyBase64, ...init }) {
    const { base64, headers: got, ...rest } = await host.fetch(url, { ...init, headers, body: bodyBase64 });
    return { ...rest, headers: Object.entries(got), bodyBase64: base64 };
  }
  function print(level, text) {
    if (!current) return;
    const line = boundary.redact(text);
    current.size += line.length;
    if (current.size <= MAX_LINES) current.lines.push({ level, text: line }); else if (!current.full) { current.full = true; current.lines.push({ level: 'warn', text: '# output past 16 MiB was dropped' }); }
  }
  function finish(error) {
    if (!current) return;
    const { lines, started, done, timers } = current;
    timers.forEach(clearTimeout);
    current = null;
    done({ ok: !error, output: lines, duration_ms: Date.now() - started, ...(error && { error }) });
    next();
  }
  function next() {
    if (current || !waiting.length) return;
    const { code, folder, timeout, maxOutput, done } = waiting.shift();
    current = { id: ++last, lines: [], size: 0, started: Date.now(), done, timers: [] };
    try { if (folder) place.cwd = real(folder); } catch (error) { finish(error.message); return; }
    if (!worker) start();
    const { id } = current;
    current.timers.push(setTimeout(() => {
      const message = `The call took longer than ${timeout} ms and was stopped (--timeout <ms> allows more, up to 600000).`;
      current.late = message;
      over.add(id);
      driver.stop();
      worker?.postMessage({ cancel: { id, message } });
      // Code that never pauses can only be ended with everything it made.
      current.timers.push(setTimeout(() => { if (current?.id !== id) return; const stuck = worker; worker = null; stuck?.terminate(); finish(`${message} Its code did not pause, so the session's variables are gone.`); }, STOP_MS));
    }, timeout));
    worker.postMessage({ run: { id, code, cwd: place.cwd, options: JSON.stringify({ evalId: id, ...(maxOutput !== undefined && { maxOutput }) }) } });
  }

  return {
    get cwd() { return place.cwd; },
    get busy() { return Boolean(current); },
    evaluate: (cell) => new Promise((done, failed) => {
      if (waiting.length >= MAX_WAITING) { failed(new Error(`This session has ${MAX_WAITING} calls waiting already.`)); return; }
      waiting.push({ ...cell, done });
      next();
    }),
    async end() {
      const old = worker;
      worker = null;
      for (const cell of waiting.splice(0)) cell.done({ ok: false, output: [], duration_ms: 0, error: 'The session was reset.' });
      finish('The session was reset.');
      await old?.terminate();
      await driver.detach();
      // Files the agent left there stay: it may have told you of them.
      fs.rmdir(tmpdir, () => {});
    },
  };
}

module.exports = { createSession, load };
