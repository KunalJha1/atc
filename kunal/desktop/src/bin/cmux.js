// The `cmux` command: hands its arguments to the app that runs this terminal, and prints the answer.
const http = require('node:http');
const path = require('node:path');

const args = process.argv.slice(2);
const { ATC_URL, ATC_KEY, ATC_HOOKS, CMUX_SURFACE_ID: surface, CMUX_WORKSPACE_ID: workspace } = process.env;
const fail = (message) => { process.stderr.write(`Error: ${message}\n`); process.exitCode = 1; };

/** An agent's hooks, which may never get in its way: nothing fails, and nothing is printed but the empty answer some want. */
async function report(agent, event) {
  if (agent !== 'codex') process.stdout.write('{}\n');
  let input = '';
  if (event !== 'end') for await (const part of process.stdin.setEncoding('utf8')) input += part;
  if (!ATC_URL || !ATC_KEY) return;
  const body = JSON.stringify({ event, input: JSON.parse(input || '{}') });
  await new Promise((done) => {
    http.request(`${ATC_URL}/hook/${agent}`, { method: 'POST', timeout: surface ? 3000 : 15000, headers: { authorization: `Bearer ${ATC_KEY}`, 'x-surface': surface || '', 'x-pid': process.ppid, 'content-length': Buffer.byteLength(body) } },
      (response) => response.resume().on('end', done)).on('timeout', function stop() { this.destroy(); }).on('error', done).end(body);
  });
}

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
  // `todo set` takes its list from a pipe when it has no argument.
  const piped = args.at(-1) === '-' || (args[0] === 'todo' && args[1] === 'set' && !args.slice(2).some((arg) => /^\s*[[{]/.test(arg)));
  let stdin = '';
  if (piped && !process.stdin.isTTY) for await (const part of process.stdin.setEncoding('utf8')) stdin += part;
  const body = JSON.stringify({ args, cwd: process.cwd(), surface, workspace, stdin });
  await new Promise((done) => {
    const request = http.request(`${ATC_URL}/command`, { method: 'POST', headers: { authorization: `Bearer ${ATC_KEY}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (response) => {
      let text = '';
      response.setEncoding('utf8').on('data', (part) => { text += part; }).on('end', () => {
        let answer;
        try { answer = JSON.parse(text); } catch { answer = { error: `ATC answered ${response.statusCode}.` }; }
        if (answer.out) process.stdout.write(`${answer.out}\n`);
        if (answer.error) fail(answer.error);
        done();
      });
    });
    request.on('error', () => { fail('ATC is not running, or was restarted since this terminal opened.'); done(); });
    request.end(body);
  });
}
main();
