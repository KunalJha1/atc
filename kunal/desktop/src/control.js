// Where the `cmux` command and Claude's hooks reach the app: a server that only
// this computer can reach, and that answers only to the app's own terminals.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const AGENTS = require('./bin/hook-agents');

const MAX_BODY = 8 * 1024 * 1024;
const KEY = crypto.randomBytes(24).toString('hex');
// Kept in a file for agents that hide the other from their hooks. All it can do is report.
const HOOK_KEY = crypto.randomBytes(24).toString('hex');
const isWin = process.platform === 'win32';
const bin = path.join(__dirname, 'bin').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
let url = '';
let hooksFile = '';
let hereFile = '';

const allowed = (header, key = KEY) => {
  const [given, wanted] = [Buffer.from(String(header)), Buffer.from(`Bearer ${key}`)];
  return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
};

/** What Claude asks the app: the names it uses for its hooks, and how long each may take. */
const hookSettings = () => {
  const hook = (name, timeout) => [{ hooks: [{ type: 'http', url: `${url}/hook/${name}`, timeout,
    headers: { Authorization: 'Bearer $ATC_KEY', 'X-Surface': '$CMUX_SURFACE_ID' }, allowedEnvVars: ['ATC_KEY', 'CMUX_SURFACE_ID'] }] }];
  return { hooks: { UserPromptSubmit: hook('prompt', 5), PermissionRequest: hook('permission', 125) } };
};

/**
 * Starts the server. `command(request)` runs a `cmux` command and gives
 * `{ out, error }`; `hook(name, surface, input, response)` answers a hook.
 */
async function start(folder, { command, hook }) {
  const server = http.createServer((request, response) => {
    const name = /^\/hook\/(\w+)$/.exec(request.url)?.[1];
    const reports = Object.hasOwn(AGENTS, name || '') && allowed(request.headers.authorization, HOOK_KEY);
    if (request.method !== 'POST' || !(reports || allowed(request.headers.authorization))) { response.statusCode = 403; return response.end(); }
    const parts = [];
    let size = 0;
    request.on('data', (part) => { size += part.length; if (size > MAX_BODY) request.destroy(); else parts.push(part); });
    request.on('end', async () => {
      response.setHeader('content-type', 'application/json');
      let input;
      try { input = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { response.statusCode = 400; return response.end(); }
      if (name) return hook(name, reports ? '' : String(request.headers['x-surface'] || ''), input, response, Number(request.headers['x-pid']) || 0);
      let answer;
      try { answer = await command(input); } catch (error) { answer = { error: error.message }; }
      response.end(JSON.stringify(answer));
    });
  });
  // A permission request waits for you, a page for its content.
  server.requestTimeout = 0;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  url = `http://127.0.0.1:${server.address().port}`;
  hooksFile = path.join(folder, 'claude-hooks.json');
  await fs.promises.mkdir(folder, { recursive: true });
  await fs.promises.writeFile(hooksFile, JSON.stringify(hookSettings(), null, 2));
  await writeHookProgram(folder);
}

/**
 * The program `cmux hooks setup` has other agents run. Outside this app's
 * terminals it says nothing. An agent that hides the terminal's variables from
 * it is told of the app by the file beside it, which is there while the app runs.
 */
async function writeHookProgram(folder) {
  const values = { ATC_URL: url, ATC_KEY: HOOK_KEY, ATC_APP: process.execPath, ATC_CLI: path.join(bin, 'cmux.js') };
  const lines = Object.entries(values).map(([name, value]) => (isWin ? `set "${name}=${value.replaceAll('%', '%%')}"` : `export ${name}='${value.replaceAll("'", "'\\''")}'`));
  if (isWin && /[^\x20-\x7e]/.test(lines.join(''))) lines.unshift('chcp 65001 >nul');
  hereFile = path.join(folder, isWin ? 'atc-here.cmd' : 'atc-here');
  await fs.promises.writeFile(hereFile, `${(isWin ? ['@echo off', ...lines] : lines).join(isWin ? '\r\n' : '\n')}\n`, { mode: 0o600 });
  await fs.promises.writeFile(path.join(folder, isWin ? 'atc-hook.cmd' : 'atc-hook'), isWin
    ? ['@echo off', 'setlocal', 'if not defined ATC_KEY if exist "%~dp0atc-here.cmd" call "%~dp0atc-here.cmd"', 'if not defined ATC_KEY (', '  findstr "^" >nul', '  echo {}', '  exit /b 0', ')',
      'set ELECTRON_RUN_AS_NODE=1', '"%ATC_APP%" "%ATC_CLI%" hooks %1 %2', 'exit /b 0', ''].join('\r\n')
    : ['#!/bin/sh', '[ -n "$ATC_KEY" ] || { [ -f "${0%/*}/atc-here" ] && . "${0%/*}/atc-here"; }', '[ -n "$ATC_KEY" ] || { cat >/dev/null; echo "{}"; exit 0; }',
      'ELECTRON_RUN_AS_NODE=1 exec "$ATC_APP" "$ATC_CLI" hooks "$1" "$2"', ''].join('\n'), { mode: 0o700 });
}
/** The app ends: nothing answers here any more. */
const stop = () => { if (hereFile) fs.rmSync(hereFile, { force: true }); };

/** What a terminal's programs need to reach the app. `env` gets the folder with `cmux` in its path. */
function addTo(env, surface, workspace) {
  if (!url) return;
  const name = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') || 'PATH';
  Object.assign(env, { ATC_URL: url, ATC_KEY: KEY, ATC_APP: process.execPath, ATC_CLI: path.join(bin, 'cmux.js'), ATC_HOOKS: hooksFile,
    CMUX_SURFACE_ID: surface, CMUX_WORKSPACE_ID: workspace || '', [name]: `${bin}${path.delimiter}${env[name] || ''}` });
}

module.exports = { start, stop, addTo, hooksFile: () => hooksFile };
