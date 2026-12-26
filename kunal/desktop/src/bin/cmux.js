// The `cmux` command: hands its arguments to the app that runs this terminal, and prints the answer.
const http = require('node:http');
const path = require('node:path');

const args = process.argv.slice(2);
const { ATC_URL, ATC_KEY, ATC_HOOKS, CMUX_SURFACE_ID: surface, CMUX_WORKSPACE_ID: workspace } = process.env;
const fail = (message) => { process.stderr.write(`Error: ${message}\n`); process.exitCode = 1; };

// Tools of Kiro that change something, as the Mac's CLI/FeedEventClassifier.swift lists them.
const CHANGES = /^(bash|write|edit|multiedit|notebookedit|apply_patch|shell|execute_bash|fs_write|use_aws|aws|terminal|run_command|write_to_file|(multi_)?replace_file_content|manage_task|schedule|ask_permission|(invoke|define)_subagent|manage_subagents|generate_image)$/i;
/** Tells the agent your answer: a refusal is what went wrong, and 2. Without an answer the agent asks for itself. */
function decide(answer) {
  const { allow, message } = JSON.parse(answer || '{}');
  if (allow !== false) return process.stdout.write('{}\n');
  process.stderr.write(`${message || 'The user denied permission in the ATC feed.'}\n`);
  process.exitCode = 2;
}

/** An agent's hooks, which may never get in its way: nothing fails, and nothing is printed but the empty answer some want. */
async function report(agent, event) {
  if (agent !== 'codex' && event !== 'ask') process.stdout.write('{}\n');
  let text = '';
  if (event !== 'end') for await (const part of process.stdin.setEncoding('utf8')) text += part;
  if (!ATC_URL || !ATC_KEY) return;
  const input = JSON.parse(text || '{}');
  // Only what can change something is worth a question.
  const asks = event === 'ask' && CHANGES.test(input.tool_name || '');
  if (event === 'ask' && !asks) { process.stdout.write('{}\n'); event = 'working'; }
  const body = JSON.stringify({ event, input });
  await new Promise((done) => {
    http.request(`${ATC_URL}/hook/${agent}`, { method: 'POST', timeout: asks ? 125000 : surface ? 3000 : 15000, headers: { authorization: `Bearer ${ATC_KEY}`, 'x-surface': surface || '', 'x-pid': process.ppid, 'content-length': Buffer.byteLength(body) } },
      (response) => { let answer = ''; response.setEncoding('utf8').on('data', (part) => { answer += part; }).on('end', () => { if (asks) decide(answer); done(); }); }).on('timeout', function stop() { this.destroy(); }).on('error', done).end(body);
  });
}

/** Sends a command to the app, and gives its answer. */
const ask = (body) => new Promise((done) => {
  const text = JSON.stringify({ cwd: process.cwd(), surface, workspace, ...body });
  const request = http.request(`${ATC_URL}/command`, { method: 'POST', headers: { authorization: `Bearer ${ATC_KEY}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } }, (response) => {
    let answer = '';
    response.setEncoding('utf8').on('data', (part) => { answer += part; }).on('end', () => { try { done(JSON.parse(answer)); } catch { done({ error: `ATC answered ${response.statusCode}.` }); } }).on('error', () => done({ error: 'ATC ended.' }));
  });
  request.on('error', () => done({ error: 'ATC is not running, or was restarted since this terminal opened.' }));
  request.end(text);
});

async function main() {
  if (args[0] === 'hooks') {
    const hooks = require('./hook-setup');
    const [, name, verb] = args;
    try {
      if (name === 'setup' || name === 'uninstall') return hooks.run(args.slice(1).filter((arg) => arg !== '--yes' && arg !== '-y'), ATC_HOOKS && path.dirname(ATC_HOOKS), console.log);
      if (verb === 'install' || verb === 'uninstall') return hooks.run([verb === 'install' ? 'setup' : verb, name], ATC_HOOKS && path.dirname(ATC_HOOKS), console.log);
    } catch (error) { return fail(error.message); }
    if (name === 'codex' || Object.hasOwn(require('./hook-agents'), name || '')) return report(name, verb).catch(() => {});
    return name && name !== '--help' && name !== '-h' ? fail(hooks.USAGE) : console.log(hooks.USAGE);
  }
  if (!ATC_URL || !ATC_KEY) return fail('cmux only works in a terminal of ATC.');
  const [first, second, ...others] = args.filter((arg, i) => !(arg === '--json' && i < 3));
  if (first === 'browser' && second === 'repl' && !['--help', '-h'].includes(others[0])) {
    const send = async (repl) => { const { payload, error } = await ask({ args: [], repl }); if (error) throw new Error(error); return payload; };
    return require('./repl').run(others, send, args.slice(0, 3).includes('--json')).catch((error) => fail(error.message));
  }
  // `todo set` takes its list from a pipe when it has no argument.
  const piped = args.at(-1) === '-' || (args[0] === 'todo' && args[1] === 'set' && !args.slice(2).some((arg) => /^\s*[[{]/.test(arg)));
  let stdin = '';
  if (piped && !process.stdin.isTTY) for await (const part of process.stdin.setEncoding('utf8')) stdin += part;
  const { out, error } = await ask({ args, stdin });
  if (out) process.stdout.write(`${out}\n`);
  if (error) fail(error);
}
main();
