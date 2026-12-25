// Drives the app as an agent does: with the `cmux` command and Claude's hooks.
// Run by e2e.mjs after the panels, in the same copy of the app.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export async function testCommands(t) {
  const { MOD, isWin, out, root, step, until, type, screen } = t;
  const project = path.join(root, 'agent project');
  const git = (...args) => execFileSync('git', ['-C', project, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'core.autocrlf=false', ...args]).toString();
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'kept.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(project, 'plan.md'), '# The agent plan\n');
  fs.writeFileSync(path.join(project, 'env.mjs'), "import fs from 'node:fs'; fs.writeFileSync('env.json', JSON.stringify(process.env));\n");
  fs.writeFileSync(path.join(project, '.gitignore'), 'env.json\n');
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'Start');
  const server = http.createServer((request, response) => {
    if (request.url === '/atc-test-file.txt') { response.setHeader('content-disposition', 'attachment'); return response.end('a file'); }
    response.setHeader('content-type', 'text/html');
    if (request.url === '/tools') return response.end(`<title>Tools</title><button id="ask" onclick="document.querySelector('p').textContent = 'answer ' + confirm('Sure?')">Ask</button><p></p><input type="file" id="file"><a id="get" href="/atc-test-file.txt">Get</a><iframe srcdoc="<b id=inside>In the frame</b>"></iframe>`);
    response.end(request.url.startsWith('/done') ? `<title>Done</title><h1>Hello ${new URL(request.url, 'http://x').searchParams.get('name')}</h1>`
      : '<title>Form</title><form action="/done"><label>Your name <input name="name"></label><label><input type="checkbox" id="terms"> Terms</label><button>Go on</button></form><script>console.log("page is up")</script>');
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  const site = `http://127.0.0.1:${server.address().port}`;

  let env;
  /** Runs `cmux`, as a program in the project's terminal would. */
  const cmux = (...args) => new Promise((resolve, reject) => {
    // The Command Prompt's own quoting is not what is tested here.
    const child = execFile(env.ATC_APP, [env.ATC_CLI, ...args], { cwd: project, env: { ...env, ELECTRON_RUN_AS_NODE: '1' } }, (error, stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve(stdout.trimEnd())));
    child.stdin.end();
  });
  const json = async (...args) => JSON.parse(await cmux('--json', ...args));
  const here = () => t.page.evaluate(() => [document.querySelector('.workspace.active b').textContent, document.querySelector('.pane.focused').dataset.id, document.activeElement.className]);
  /** Sends what Claude sends for a hook, as the settings file it is given says. */
  const hook = async (event, body) => {
    const [{ hooks: [{ url, headers }] }] = JSON.parse(fs.readFileSync(env.ATC_HOOKS, 'utf8')).hooks[event];
    const filled = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, value.replace(/\$(\w+)/g, (_all, key) => env[key])]));
    return (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...filled }, body: JSON.stringify({ cwd: project, ...body }) })).json();
  };

  try {
    await step('cmux in a terminal knows where it runs', async () => {
      if (await t.page.evaluate(() => document.body.classList.contains('right-open'))) await t.page.keyboard.press(`${MOD}+Alt+E`);
      await t.page.evaluate((folder) => window.host.addRecent(folder), project);
      await t.page.keyboard.press(`${MOD}+P`);
      await t.page.keyboard.type('agent project');
      await t.page.keyboard.press('Enter');
      await until('a prompt', async () => (await screen()).trim());
      await type('node env.mjs');
      await until('the environment', () => fs.existsSync(path.join(project, 'env.json')) && fs.readFileSync(path.join(project, 'env.json'), 'utf8').endsWith('}'));
      env = JSON.parse(fs.readFileSync(path.join(project, 'env.json'), 'utf8'));
      await type('cmux current-workspace');
      await until('its answer', async () => /workspace:\d+/.test(await screen()));
      const { caller, focused } = await json('identify');
      assert.equal(caller.surface_ref, focused.surface_ref);
      assert.match(await cmux('tree'), /agent project[\s\S]*here/);
      await assert.rejects(cmux('no-such-command'), /no command no-such-command/);
      const other = await fetch(`${env.ATC_URL}/command`, { method: 'POST', body: '{"args":["ping"]}' });
      assert.equal(other.status, 403, 'only with the key of a terminal');
      if (isWin) {
        // Git Bash, which Claude runs its commands in.
        const bash = 'C:\\Program Files\\Git\\bin\\bash.exe';
        assert.equal(execFileSync(bash, ['-c', 'cmux todo add "50% of a & b" >/dev/null; cmux todo list | head -1; cmux todo clear >/dev/null'], { env, cwd: project }).toString().trim(), '1. [ ] 50% of a & b');
      }
    });

    await step('an agent opens a terminal beside its own, writes in it and reads it', async () => {
      const before = await here();
      const { surface_ref: surface, pane_ref: pane } = await json('new-split', 'right', '--command', 'echo "ran-$(node -p 40+2)"');
      await until('the command to run', async () => (await cmux('read-screen', '--surface', surface)).includes('ran-42'));
      await cmux('send', '--surface', surface, 'echo "sent-$(node -p 40+3)"\\n');
      await until('what was sent to run', async () => (await cmux('read-screen', '--surface', surface, '--lines', '50')).includes('sent-43'));
      assert.deepEqual(await here(), before, 'the keyboard stays where it was');
      const tab = await json('new-surface', '--pane', pane, '--command', 'echo "hidden-$(node -p 40+4)"');
      await until('a tab out of sight to run', async () => (await cmux('read-screen', '--surface', tab.surface_ref)).includes('hidden-44'));
      await cmux('close-surface', '--surface', tab.surface_ref);
      await cmux('close-surface', '--surface', surface);
      await until('one pane', async () => (await t.page.locator('#stage .pane').count()) === 1);
      const made = await json('workspace', 'create', '--name', 'Made by an agent', '--cwd', project);
      assert.deepEqual(await here(), before);
      assert.match(await cmux('workspace', 'list'), /Made by an agent/);
      await cmux('workspace', 'close', made.workspace_ref);
      assert.doesNotMatch(await cmux('workspace', 'list'), /Made by an agent/);
    });

    await step('an agent uses a web page', async () => {
      const before = await here();
      const { surface_ref: surface } = await json('browser', 'open', site);
      await cmux('browser', surface, 'wait', '--load-state', 'complete', '--text', 'Your name');
      assert.deepEqual(await here(), before, 'the keyboard stays where it was');
      const list = await cmux('browser', surface, 'snapshot', '--interactive');
      const ref = (pattern) => pattern.exec(list)?.[1] ?? assert.fail(`${pattern} is not in\n${list}`);
      await cmux('browser', surface, 'fill', ref(/textbox "Your name".*\[ref=(e\d+)\]/), 'Ada Lovelace');
      await cmux('browser', surface, 'check', '#terms');
      assert.equal(await cmux('browser', surface, 'is', 'checked', '#terms'), 'true');
      assert.equal(await cmux('browser', surface, 'get', 'value', 'input[name=name]'), 'Ada Lovelace');
      assert.match(await cmux('browser', surface, 'console', 'list'), /page is up/);
      await cmux('browser', surface, 'click', ref(/button "Go on".*\[ref=(e\d+)\]/));
      await cmux('browser', surface, 'wait', '--url-contains', '/done', '--text', 'Hello Ada Lovelace');
      assert.equal(await cmux('browser', surface, 'eval', 'document.title + 1'), 'Done1');
      const picture = path.join(out, 'agent-page.png');
      await cmux('browser', surface, 'screenshot', '--out', picture);
      assert.ok(fs.statSync(picture).size > 1000);
      await cmux('browser', surface, 'back');
      await cmux('browser', surface, 'wait', '--text', 'Your name');
      await cmux('close-surface', '--surface', surface);
      // One out of sight works as well.
      const hidden = await json('new-surface', '--type', 'browser', '--url', `${site}/done?name=nobody`);
      await cmux('browser', hidden.surface_ref, 'wait', '--text', 'Hello nobody');
      await cmux('browser', hidden.surface_ref, 'screenshot', '--out', path.join(out, 'agent-hidden.png'));
      assert.ok(fs.statSync(path.join(out, 'agent-hidden.png')).size > 1000);
      await cmux('close-surface', '--surface', hidden.surface_ref);
      assert.deepEqual(await here(), before);
    });

    await step('an agent answers a page, uploads, downloads and sets its size', async () => {
      // Playwright dismisses what a page asks unless someone listens.
      const leave = () => {};
      t.page.context().on('dialog', leave);
      const { surface_ref: surface } = await json('browser', 'open', `${site}/tools`);
      const web = async (...args) => { try { return await cmux('browser', surface, ...args); } catch (error) { throw new Error(`${args.join(' ')}: ${error.message}`); } };
      await web('wait', '--load-state', 'complete', '--selector', '#ask');
      assert.match(await web('click', '#ask'), /The page asks \(confirm\): Sure\?/);
      await web('dialog', 'accept');
      await web('wait', '--text', 'answer true');
      assert.match(await web('click', '#ask'), /Sure/);
      await web('dialog', 'dismiss');
      await web('wait', '--text', 'answer false');
      await web('set-input-files', '--selector', '#file', '--file', 'plan.md');
      assert.equal(await web('eval', 'document.querySelector("#file").files[0].name'), 'plan.md');
      await web('set-input-files', '--selector', '#file', '--clear');
      assert.equal(await web('eval', 'document.querySelector("#file").files.length'), '0');
      await web('frame', 'iframe');
      assert.equal(await web('get', 'text', '#inside'), 'In the frame');
      await web('frame', 'main');
      await web('viewport', '1280', '640');
      assert.equal(await web('eval', 'innerWidth + "x" + innerHeight'), '1280x640');
      const picture = path.join(out, 'agent-viewport.png');
      await web('screenshot', '--out', picture);
      const png = fs.readFileSync(picture);
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1280, 640]);
      await web('viewport', 'reset');
      assert.notEqual(await web('eval', 'innerWidth'), '1280');
      await web('geolocation', '43.47', '-80.54');
      assert.match(await web('eval', 'new Promise((done) => navigator.geolocation.getCurrentPosition((p) => done(p.coords.latitude + " " + p.coords.longitude), (e) => done(e.message)))'), /43\.47 -80\.54/);
      await web('offline', 'true');
      assert.equal(await web('eval', 'navigator.onLine'), 'false');
      await web('offline', 'false');
      await web('storage', 'local', 'set', 'kept', 'yes');
      await web('cookies', 'set', '--name', 'who', '--value', 'ada');
      const saved = path.join(root, 'page-state.json');
      await web('state', 'save', saved);
      await web('storage', 'local', 'clear');
      await web('cookies', 'clear', '--all');
      await web('state', 'load', saved);
      await web('wait', '--load-state', 'complete', '--selector', '#ask');
      assert.equal(await web('storage', 'local', 'get', 'kept'), 'yes');
      assert.match(await web('cookies', 'get'), /who=ada/);
      const fetched = path.join(root, 'fetched.txt');
      await web('click', '#get');
      await web('download', 'wait', '--path', fetched);
      assert.equal(fs.readFileSync(fetched, 'utf8'), 'a file');
      const [{ status, path: kept }] = (await json('browser', surface, 'download', 'list')).downloads;
      assert.equal(status, 'saved');
      fs.rmSync(kept);
      await cmux('close-surface', '--surface', surface);
      t.page.context().off('dialog', leave);
    });

    await step('an agent keeps the checklist, and you hear when it is done', async () => {
      await cmux('todo', 'add', 'Write the code');
      await cmux('todo', 'add', 'Test it');
      await cmux('todo', 'start', '1');
      assert.equal(await cmux('todo', 'list'), '1. [>] Write the code\n2. [ ] Test it\n0/2 completed');
      await until('it in the sidebar', async () => (await t.page.locator('.workspace.active .todo').textContent()) === '0/2Write the code');
      await cmux('todo', 'check', '1');
      const others = t.page.locator('.workspace:not(.active)').first();
      await others.click();
      assert.equal(await cmux('todo', 'check', '1'), 'OK (2/2 completed)');
      await until('the news', () => t.page.locator('.workspace', { hasText: 'agent project' }).locator('.badge').count());
      await cmux('workspace', 'select', (await json('current-workspace')).workspace_ref);
      await cmux('todo', 'clear');
      await cmux('workspace', 'status', 'set', 'review');
      assert.match(await cmux('workspace', 'status'), /^review/);
      await cmux('workspace', 'status', 'set', 'none');
    });

    await step('an agent opens a file, and the changes of its last turn', async () => {
      const file = await json('markdown', 'open', 'plan.md');
      await until('the page', () => t.page.locator('.markdown h1', { hasText: 'The agent plan' }).count());
      await cmux('close-surface', '--surface', file.surface_ref);
      // Changed before the turn: not part of it.
      fs.writeFileSync(path.join(project, 'kept.txt'), 'one\ntwo\nbefore the turn\n');
      fs.writeFileSync(path.join(project, 'older.txt'), 'older\n');
      const status = git('status', '--porcelain');
      const objects = git('count-objects', '-v');
      await hook('UserPromptSubmit', { prompt: 'go' });
      const notes = path.join(t.data(), 'turns', 'turns.json');
      await until('the turn to be noted', () => fs.existsSync(notes) && fs.readFileSync(notes, 'utf8').includes(env.CMUX_SURFACE_ID));
      assert.deepEqual([git('status', '--porcelain'), git('count-objects', '-v')], [status, objects], 'the repository is left alone');
      fs.appendFileSync(path.join(project, 'kept.txt'), 'in the turn\n');
      fs.writeFileSync(path.join(project, 'fresh.txt'), 'fresh\n');
      const diff = await json('diff', '--last-turn');
      await until('the changes', async () => (await t.page.locator('.diff-file').count()) === 2);
      assert.deepEqual((await t.page.locator('.diff-file .diff-name').allTextContents()).sort(), ['fresh.txt', 'kept.txt']);
      await until('the lines', async () => (await t.page.locator('.diff-row.added').count()) === 2);
      await t.page.screenshot({ path: path.join(out, 'last-turn.png') });
      await cmux('close-surface', '--surface', diff.surface_ref);
    });

    await step('Claude\'s questions are answered from the feed', async () => {
      await t.page.keyboard.press(`${MOD}+Alt+E`);
      await t.page.locator('.right-modes [aria-label="Feed"], .right-modes [title^="Feed"]').first().click();
      const suggestion = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'localSettings' };
      const permission = hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test', description: 'Run the tests' }, permission_suggestions: [suggestion] });
      await until('the request', async () => (await t.page.locator('.request pre').textContent({ timeout: 2000 }).catch(() => '')) === 'npm test');
      await t.page.screenshot({ path: path.join(out, 'request.png') });
      await t.page.locator('.request button', { hasText: 'Always allow' }).click();
      assert.deepEqual(await permission, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedPermissions: [suggestion] } } });
      await until('it to go', async () => (await t.page.locator('.request').count()) === 0);

      const questions = [{ question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue', description: 'Cold' }] }];
      const question = hook('PermissionRequest', { tool_name: 'AskUserQuestion', tool_input: { questions } });
      await t.page.locator('.request-choice', { hasText: 'Blue' }).click();
      await t.page.locator('.request button', { hasText: 'Send' }).click();
      assert.deepEqual((await question).hookSpecificOutput.decision, { behavior: 'allow', updatedInput: { questions, answers: { 'Which color?': 'Blue' } } });

      const plan = hook('PermissionRequest', { tool_name: 'ExitPlanMode', tool_input: { plan: 'Do it all' } });
      await t.page.locator('.request .request-text').fill('Do half');
      await t.page.locator('.request button', { hasText: 'Reject' }).click();
      assert.match((await plan).hookSpecificOutput.decision.message, /wants this change: Do half/);

      // Answered in the terminal: Claude hangs up, and the card goes.
      const [{ hooks: [{ url }] }] = JSON.parse(fs.readFileSync(env.ATC_HOOKS, 'utf8')).hooks.PermissionRequest;
      const gone = new AbortController();
      fetch(url, { method: 'POST', signal: gone.signal, headers: { authorization: `Bearer ${env.ATC_KEY}`, 'x-surface': env.CMUX_SURFACE_ID }, body: '{"tool_name":"Edit","tool_input":{"file_path":"a.txt"}}' }).catch(() => {});
      await until('the request', async () => (await t.page.locator('.request').count()) === 1);
      gone.abort();
      await until('it to go', async () => (await t.page.locator('.request').count()) === 0);
      await t.page.keyboard.press(`${MOD}+Alt+E`);
    });

    await step('Codex shows what it is doing', async () => {
      const bin = path.join(root, 'codex bin');
      const told = path.join(root, 'codex-told');
      fs.mkdirSync(bin, { recursive: true });
      // Stands in for Codex: runs the hooks it is given, and keeps a record as Codex does.
      fs.writeFileSync(path.join(bin, 'fake.mjs'), `
import { execSync } from 'node:child_process';
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--help')) { console.log('--dangerously-bypass-hook-trust'); process.exit(); }
const record = ${JSON.stringify(path.join(root, 'rollout.jsonl'))};
const told = ${JSON.stringify(told)};
const hooks = Object.fromEntries(args.map((arg) => /^hooks\\.(\\w+)=.*command='([^']+)'/.exec(arg)).filter(Boolean).map((m) => [m[1], m[2]]));
console.log('codex got ' + Object.keys(hooks).length + ' hooks and ' + args.at(-1));
if (!Object.keys(hooks).length) process.exit();
const hook = (name, more) => execSync(hooks[name], { input: JSON.stringify({ hook_event_name: name, session_id: 'codex-1', transcript_path: record, cwd: process.cwd(), ...more }) });
const write = (type) => fs.appendFileSync(record, JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type } }) + '\\n');
fs.writeFileSync(record, '');
hook('SessionStart');
const steps = { prompt() { hook('UserPromptSubmit', { prompt: 'Fix the parser' }); write('task_started'); }, ask() { hook('PermissionRequest', { tool_name: 'Bash' }); },
  goOn() { write('item_completed'); }, stop() { write('turn_aborted'); }, quit() { process.exit(); } };
setInterval(() => { if (!fs.existsSync(told)) return; const step = fs.readFileSync(told, 'utf8'); if (!steps[step]) return; fs.rmSync(told); steps[step](); }, 50);
`);
      fs.writeFileSync(path.join(bin, isWin ? 'codex.cmd' : 'codex'), isWin ? '@node "%~dp0fake.mjs" %*\r\n' : `#!/bin/sh\nexec node "${bin}/fake.mjs" "$@"\n`, { mode: 0o755 });
      const tell = (step) => fs.writeFileSync(told, step);
      const shows = (text) => until(text, async () => (await t.page.locator('.line.agent').allTextContents()).some((line) => line.includes('Fix the parser') && line.includes(text)));
      await t.page.locator('.pane.focused .body').click();
      await type(isWin ? `$env:PATH = '${bin};' + $env:PATH; codex "a b"` : `PATH="${bin}:$PATH" "$(dirname "$ATC_CLI")/codex" "a b"`);
      await until('its arguments', async () => (await screen()).includes('codex got 4 hooks and a b'));
      tell('prompt'); await shows('Working');
      tell('ask'); await shows('Needs you');
      await new Promise((done) => { setTimeout(done, 1000); });
      tell('goOn'); await shows('Working');
      tell('stop'); await shows('Done');
      await t.page.screenshot({ path: path.join(out, 'codex.png') });
      tell('quit');
      await until('Codex to be gone', async () => (await t.page.locator('.line.agent').count()) === 0);
      await type(isWin ? 'codex login' : `PATH="${bin}:$PATH" "$(dirname "$ATC_CLI")/codex" login`);
      await until('a command without hooks', async () => (await screen()).includes('codex got 0 hooks and login'));
      if (!isWin) return;
      await type(`cmd /c 'atc-codex.cmd "c d"'`);
      await until('the same from the Command Prompt', async () => (await screen()).includes('codex got 4 hooks and c d'));
      tell('prompt'); await shows('Working');
      tell('quit');
      await until('Codex to be gone again', async () => (await t.page.locator('.line.agent').count()) === 0);
    });

    if (isWin) {
      await step('claude starts with the app\'s hooks', async () => {
        const bin = path.join(root, 'claude bin');
        fs.mkdirSync(bin, { recursive: true });
        fs.writeFileSync(path.join(bin, 'claude.cmd'), '@echo got: %*\r\n');
        await t.page.locator('.pane.focused .body').click();
        await type(`$env:PATH = '${bin};' + $env:PATH; claude --resume "a b"`);
        await until('its arguments', async () => /got: --settings .*claude-hooks\.json"? --resume "a b"/.test((await screen()).replace(/\s*\n\s*/g, '')));
      });
    }
  } finally { server.close(); }
}
