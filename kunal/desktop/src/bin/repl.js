// `cmux browser repl`: Playwright-style JavaScript for the pages of this
// workspace. Options, output and the MCP server are the Mac's
// (CLI/CMUXCLI+BrowserRepl.swift).
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const MAX_INPUT = 7 * 1024 * 1024;
const fail = (message) => { throw new Error(message); };
/** Text of a page, with what a terminal would act on made visible. */
const visible = (text) => String(text).replace(/[\0-\x08\x0b-\x1f\x7f-\x9f]/g, (c) => { const code = c.charCodeAt(0); return code === 0x7f ? '\u2421' : code < 0x20 ? String.fromCharCode(0x2400 + code) : `\\u{${code.toString(16).toUpperCase()}}`; });

/** Takes the `values` and `flags` out of `args`. Everything after `--` is code. */
function parse(args, values, flags = []) {
  const opts = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') { rest.push(...args.slice(i + 1)); break; }
    const [, key, given] = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(args[i]) || [];
    if (!key) rest.push(args[i]);
    else if (flags.includes(key)) opts[key] = true;
    else if (values.includes(key)) opts[key] = given ?? args[++i] ?? fail(`--${key} requires a value`);
    else fail(`browser repl does not support this option: --${key}`);
  }
  return { opts, rest };
}
async function readInput() {
  let text = '';
  for await (const part of process.stdin.setEncoding('utf8')) { text += part; if (text.length > MAX_INPUT) fail('REPL input is too large'); }
  return text;
}
function shared({ timeout, 'max-output': maxOutput, workspace }) {
  if (timeout !== undefined && !(Number.isInteger(Number(timeout)) && Number(timeout) > 0)) fail('--timeout must be a positive number of milliseconds');
  if (Number(timeout) > 600000) fail('--timeout must be 1 to 600000 milliseconds (10 minutes)');
  if (maxOutput !== undefined && !/^\d+$/.test(maxOutput)) fail('--max-output must be a number of characters, or 0 for no limit');
  return { cwd: process.cwd(), workspace, ...(timeout && { timeout: Number(timeout) }), ...(maxOutput !== undefined && { maxOutput: Number(maxOutput) }) };
}
const own = (prefix) => ({ name: `${prefix}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`, owner: crypto.randomBytes(16).toString('hex') });

function show(payload, json) {
  if (json) { console.log(JSON.stringify(payload, null, 2)); return; }
  for (const { text } of payload.output) console.log(visible(text));
  const color = process.stdout.isTTY && !process.env.NO_COLOR;
  const end = `[${payload.ok ? 'ok' : 'error'} | ${payload.duration_ms}ms]`;
  if (!payload.ok) console.log(color ? `\x1b[31m${visible(payload.error)}\x1b[0m` : visible(payload.error));
  console.log(color ? `\x1b[${payload.ok ? 2 : 31}m${end}\x1b[0m` : end);
}

const TOOLS = [
  ['eval', "Run JavaScript in the cmux browser REPL session (Playwright API: page, tabs, snapshot, screenshot, locators; top-level await; const/let persist across calls). Returns what the code printed and the last expression's value. Run `session.guide()` for the full guide.", { code: ['string', 'JavaScript to evaluate'] }, ['code']],
  ['snapshot', 'Accessibility snapshot of the current tab with refs (e12, f1e3) usable as locators in eval. Prints the diff against the previous snapshot when that is shorter.', { target: ['string', 'A ref or selector to scope the snapshot to'], interactive: ['boolean', 'Only interactive elements and the page outline'], viewport: ['boolean', 'Only elements in the viewport'] }],
  ['screenshot', "PNG of the current tab's viewport, the full page, or one element.", { target: ['string', 'A ref or selector to capture'], fullPage: ['boolean', 'Capture the whole page'] }],
  ['tabs', "The session's tabs: id, title, URL and which one is current.", {}],
  ['reset', 'End the REPL session: close its tabs and forget its variables.', {}],
].map(([name, description, properties, required]) => ({ name, description, inputSchema: { type: 'object', properties: Object.fromEntries(Object.entries(properties).map(([key, [type, words]]) => [key, { type, description: words }])), ...(required && { required }) } }));
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

/** An MCP server on this program's input and output. */
async function serve(args, send) {
  const { opts, rest } = parse(args, ['session', 'workspace', 'timeout', 'max-output']);
  if (rest.length) fail(`browser repl does not support this option: ${rest[0]}`);
  const base = shared(opts);
  // Servers are often started in the home folder, which is too much to hand out.
  const holds = (folder) => { const to = path.relative(base.cwd, folder); return !to || (!to.startsWith('..') && !path.isAbsolute(to)); };
  if (path.parse(base.cwd).root === base.cwd || holds(os.homedir()) || holds(os.tmpdir())) delete base.cwd;
  const who = opts.session ? { name: opts.session } : own('mcp');
  const evaluate = (code, more) => send({ op: 'eval', ...base, ...who, code, ...more });
  const { version } = await send({ op: 'version' });
  const text = (words, isError = false) => ({ content: [{ type: 'text', text: words }], isError });
  async function use(name, given) {
    if (name === 'reset') return text((await send({ op: 'reset', workspace: base.workspace, ...who })).existed ? `Session ${who.name} reset` : `Session ${who.name} had no state`);
    const target = typeof given.target === 'string' && given.target ? JSON.stringify(given.target) : null;
    if (name === 'screenshot') {
      const mark = 'cmux-mcp-image:';
      const taken = target ? `await page.locator(${target}).screenshot()` : `await page.screenshot({ fullPage: ${given.fullPage === true} })`;
      const { output, error } = await evaluate(`console.log(${JSON.stringify(mark)} + (${taken}).toString("base64")); undefined`, { maxOutput: 0 });
      const lines = output.map((line) => line.text);
      const image = lines.findLast((line) => line.startsWith(mark));
      return error || !image ? text([...lines, ...(error ? [error] : [])].join('\n'), true) : { content: [{ type: 'image', data: image.slice(mark.length), mimeType: 'image/png' }], isError: false };
    }
    const { output, error, duration_ms: ms } = await evaluate(name === 'eval' ? given.code : name === 'tabs' ? 'await tabs.list()' : `await snapshot(${target || 'undefined'}, { interactive: ${given.interactive === true}, viewport: ${given.viewport === true} })`);
    return text([...output.map((line) => line.text), ...(error ? [error] : []), `[${error ? 'error' : 'ok'} | ${ms}ms]`].join('\n'), Boolean(error));
  }
  async function answer(message) {
    const { id, method, params = {} } = message;
    const wrong = (code, words) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message: words } });
    const right = (result) => ({ jsonrpc: '2.0', id, result });
    if (typeof method !== 'string') return id === undefined || 'result' in message || 'error' in message ? null : wrong(-32600, 'Invalid Request');
    if (id === undefined || id === null) return null;
    if (method === 'ping') return right({});
    if (method === 'tools/list') return right({ tools: TOOLS });
    if (method === 'initialize') {
      return right({ protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'cmux-browser-repl', version },
        instructions: 'Drive cmux browser tabs with Playwright-style JavaScript through the eval tool; read pages with snapshot and act on its refs.' });
    }
    if (method !== 'tools/call') return wrong(-32601, `Method not found: ${method}`);
    if (typeof params.name !== 'string') return wrong(-32602, 'tools/call needs a tool name');
    if (!TOOLS.some(({ name }) => name === params.name)) return wrong(-32602, `Unknown tool: ${params.name}`);
    if (params.name === 'eval' && typeof params.arguments?.code !== 'string') return wrong(-32602, 'eval needs code, a string');
    return right(await use(params.name, params.arguments || {}).catch((error) => text(error.message, true)));
  }
  for await (const line of readline.createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    let reply;
    if (line.length > MAX_INPUT) reply = { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large: a message is at most 7 MiB' } };
    else {
      let message;
      try { message = JSON.parse(line); } catch { /* answered below */ }
      reply = message && typeof message === 'object' && !Array.isArray(message) ? await answer(message) : { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } };
    }
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  }
  if (!opts.session) await send({ op: 'reset', workspace: base.workspace, ...who }).catch(() => {});
}

/** `send(params)` has the app do something for a session, and gives its answer. */
async function run(args, send, json) {
  const [verb] = args;
  if (verb === 'guide') { console.log((await send({ op: 'guide' })).text); return; }
  if (verb === 'mcp') { await serve(args.slice(1), send); return; }
  if (verb === 'list' || verb === 'reset') {
    const { opts, rest } = parse(args.slice(1), ['workspace', 'session'], ['all-workspaces']);
    const payload = await send({ op: verb, workspace: opts.workspace, all: opts['all-workspaces'], ...(verb === 'reset' && { name: opts.session || rest[0] || fail('A session name is required') }) });
    if (json) console.log(JSON.stringify(payload, null, 2));
    else if (verb === 'reset') console.log('OK');
    else for (const { session, idle_seconds: idle, cwd } of payload.sessions) console.log(`${visible(session)}\t${idle}s\t${visible(cwd)}`);
    return;
  }
  const { opts, rest } = parse(args, ['session', 'eval', 'timeout', 'workspace', 'max-output']);
  const base = shared(opts);
  const code = opts.eval === '-' ? await readInput() : opts.eval ?? (rest.length ? rest.join(' ') : process.stdin.isTTY ? null : await readInput());
  if (code !== null) {
    const payload = await send({ op: 'eval', ...base, name: opts.session, code });
    show(payload, json);
    if (!payload.ok) process.exitCode = 1;
    return;
  }
  // One line at a time, until the input ends.
  const who = opts.session ? { name: opts.session } : own('cli');
  const lines = readline.createInterface({ input: process.stdin, output: process.stderr, prompt: '> ' });
  lines.on('SIGINT', () => lines.close());
  lines.prompt();
  for await (const line of lines) {
    if (line.trim()) await send({ op: 'eval', ...base, ...who, code: line }).then((payload) => show(payload, json), (error) => process.stderr.write(`Error: ${error.message}\n`));
    lines.prompt();
  }
  if (!opts.session) await send({ op: 'reset', workspace: base.workspace, ...who }).catch(() => {});
}

module.exports = { run };
