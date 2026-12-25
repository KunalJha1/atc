// Where the `cmux` command and Claude's hooks reach the app: a server that only
// this computer can reach, and that answers only to the app's own terminals.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const MAX_BODY = 8 * 1024 * 1024;
const KEY = crypto.randomBytes(24).toString('hex');
const bin = path.join(__dirname, 'bin').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
let url = '';
let hooksFile = '';

const allowed = (header) => {
  const [given, wanted] = [Buffer.from(String(header)), Buffer.from(`Bearer ${KEY}`)];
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
    if (request.method !== 'POST' || !allowed(request.headers.authorization)) { response.statusCode = 403; return response.end(); }
    const parts = [];
    let size = 0;
    request.on('data', (part) => { size += part.length; if (size > MAX_BODY) request.destroy(); else parts.push(part); });
    request.on('end', async () => {
      response.setHeader('content-type', 'application/json');
      let input;
      try { input = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { response.statusCode = 400; return response.end(); }
      const name = /^\/hook\/(\w+)$/.exec(request.url)?.[1];
      if (name) return hook(name, String(request.headers['x-surface'] || ''), input, response);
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
}

/** What a terminal's programs need to reach the app. `env` gets the folder with `cmux` in its path. */
function addTo(env, surface, workspace) {
  if (!url) return;
  const name = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') || 'PATH';
  Object.assign(env, { ATC_URL: url, ATC_KEY: KEY, ATC_APP: process.execPath, ATC_CLI: path.join(bin, 'cmux.js'), ATC_HOOKS: hooksFile,
    CMUX_SURFACE_ID: surface, CMUX_WORKSPACE_ID: workspace || '', [name]: `${bin}${path.delimiter}${env[name] || ''}` });
}

module.exports = { start, addTo, hooksFile: () => hooksFile };
