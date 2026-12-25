// The `cmux` command: hands its arguments to the app that runs this terminal, and prints the answer.
const http = require('node:http');

const args = process.argv.slice(2);
const { ATC_URL, ATC_KEY, CMUX_SURFACE_ID: surface, CMUX_WORKSPACE_ID: workspace } = process.env;
const fail = (message) => { process.stderr.write(`Error: ${message}\n`); process.exitCode = 1; };

/** Codex's hooks, which may never get in its way: nothing is printed, and nothing fails. */
async function report(event) {
  let input = '';
  if (event !== 'end') for await (const part of process.stdin.setEncoding('utf8')) input += part;
  const body = JSON.stringify({ event, input: JSON.parse(input || '{}') });
  await new Promise((done) => {
    http.request(`${ATC_URL}/hook/codex`, { method: 'POST', timeout: 3000, headers: { authorization: `Bearer ${ATC_KEY}`, 'x-surface': surface, 'content-length': Buffer.byteLength(body) } },
      (response) => response.resume().on('end', done)).on('timeout', function stop() { this.destroy(); }).on('error', done).end(body);
  });
}

async function main() {
  if (args[0] === 'hooks' && args[1] === 'codex') return report(args[2]).catch(() => {});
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
