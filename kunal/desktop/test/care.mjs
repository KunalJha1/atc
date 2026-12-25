// What the app does for agents besides showing them: it carries your answers to
// them, puts idle ones to sleep, and names workspaces after their chats.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function testCare(t, { env, cmux, json, project }) {
  const { MOD, isWin, out, root, step, until } = t;
  /** Tells the app what an agent's hook would, for the terminal `surface`. */
  const tell = (agent, event, surface, input) => fetch(`${env.ATC_URL}/hook/${agent}`, { method: 'POST', headers: { authorization: `Bearer ${env.ATC_KEY}`, 'x-surface': surface }, body: JSON.stringify({ event, input: { cwd: project, ...input } }) });
  const lines = async () => (await t.page.locator('.line.agent').allTextContents()).join('\n');
  const shows = (...texts) => until(texts.join(' '), async () => (await t.page.locator('.line.agent').allTextContents()).some((line) => texts.every((text) => line.includes(text))));
  /** Puts `folder` first on the app's PATH. Gives what puts it back. */
  const onPath = async (folder) => {
    const before = await t.app.evaluate((_electron, added) => { const name = Object.keys(process.env).find((each) => each.toUpperCase() === 'PATH'); const was = process.env[name]; process.env[name] = added + (process.platform === 'win32' ? ';' : ':') + was; return [name, was]; }, folder);
    return () => t.app.evaluate((_electron, [name, was]) => { process.env[name] = was; }, before);
  };
  const card = (text) => t.page.locator('.request', { hasText: text });
  /** Changes settings as you would: `change` gives a field's label its value. */
  const save = async (change) => {
    await t.page.keyboard.press(`${MOD}+,`);
    for (const [label, value] of Object.entries(change)) {
      const field = t.page.locator(`#settings [aria-label="${label}"]`);
      if (typeof value === 'boolean') await field.setChecked(value); else { await field.fill(String(value)); await field.press('Tab'); }
    }
    await t.page.locator('#settings').screenshot({ path: path.join(out, 'settings-agents.png') });
    await t.page.locator('#settings footer button').click();
  };

  await step('Kiro and OpenCode get your answers from the feed', async () => {
    const isOpen = await t.page.evaluate(() => document.body.classList.contains('right-open'));
    if (!isOpen) await t.page.keyboard.press(`${MOD}+Alt+E`);
    await t.page.locator('.right-modes [aria-label="Feed"], .right-modes [title^="Feed"]').first().click();
    const program = path.join(path.dirname(env.ATC_HOOKS), isWin ? 'atc-hook.cmd' : 'atc-hook');
    const kiro = (tool, input) => new Promise((done) => {
      const [file, args] = isWin ? ['cmd.exe', ['/d', '/s', '/c', `""${program}" kiro ask"`]] : ['/bin/sh', ['-c', `'${program}' kiro ask`]];
      const child = execFile(file, args, { env, cwd: project, windowsVerbatimArguments: true }, (error, stdout, stderr) => done({ code: error?.code || 0, out: stdout.trim(), error: stderr.trim() }));
      child.stdin.end(JSON.stringify({ hook_event_name: 'preToolUse', cwd: project, tool_name: tool, tool_input: input }));
    });
    assert.deepEqual(await kiro('fs_read', { path: 'a' }), { code: 0, out: '{}', error: '' }, 'reading needs no answer');
    const first = kiro('execute_bash', { command: 'npm run deploy' });
    await card('Kiro wants to use execute_bash').getByRole('button', { name: 'Deny' }).waitFor();
    await until('the sidebar to say so', async () => (await lines()).includes('Needs you'));
    await t.page.screenshot({ path: path.join(out, 'kiro-asks.png') });
    await card('npm run deploy').getByRole('button', { name: 'Deny' }).click();
    const denied = await first;
    assert.equal(denied.code, 2);
    assert.match(denied.error, /denied permission/);
    const second = kiro('fs_write', { path: 'notes.md' });
    await card('notes.md').getByRole('button', { name: 'Allow', exact: true }).click();
    assert.deepEqual(await second, { code: 0, out: '{}', error: '' });
    await tell('kiro', 'end', env.CMUX_SURFACE_ID, {});

    const load = path.join(root, 'open-code.mjs');
    fs.copyFileSync(path.resolve('src/bin/plugin-opencode.js'), path.join(root, 'plugin.mjs'));
    fs.writeFileSync(load, `
const { AtcSession } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'plugin.mjs')).href)});
const told = [];
const client = { _client: { post: async ({ url, path, body }) => { if (url.startsWith('/api')) throw new Error('older'); told.push([url, path.requestID, body]); } } };
const { event } = await AtcSession({ directory: process.cwd(), client });
const say = (type, properties) => event({ event: { type, properties } });
const until = async (count) => { while (told.length < count) await new Promise((done) => setTimeout(done, 20)); };
await say('session.created', { info: { id: 's1' } });
await say('permission.asked', { id: 'p1', sessionID: 's1', permission: 'bash', patterns: ['git push'], metadata: {} });
await until(1);
await say('question.asked', { id: 'q1', sessionID: 's1', questions: [{ question: 'Which one?', options: [{ label: 'Red, dark' }, { label: 'Blue' }] }] });
await until(2);
await say('permission.asked', { id: 'p2', sessionID: 's1', permission: 'edit', patterns: ['answered here'] });
await new Promise((done) => setTimeout(done, 1500));
await say('permission.replied', { requestID: 'p2', sessionID: 's1' });
await new Promise((done) => setTimeout(done, 500));
console.log(JSON.stringify(told));
`);
    const answers = new Promise((done, failed) => { execFile('node', [load], { env, cwd: project }, (error, stdout) => (error ? failed(error) : done(JSON.parse(stdout)))); });
    await card('git push').getByRole('button', { name: 'Always allow' }).click();
    await card('Which one?').locator('.request-choice', { hasText: 'Red, dark' }).click();
    await card('Which one?').getByRole('button', { name: 'Send' }).click();
    await card('answered here').waitFor();
    await until('the card to go once it is answered there', async () => (await t.page.locator('.request').count()) === 0);
    const [permission, question, ...more] = await answers;
    assert.deepEqual([permission[0], permission[1], permission[2].reply], ['/permission/{requestID}/reply', 'p1', 'always']);
    assert.deepEqual(question, ['/question/{requestID}/reply', 'q1', { answers: [['Red, dark']] }]);
    assert.equal(more.length, 0, 'no answer to what was answered there');
    await tell('opencode', 'end', env.CMUX_SURFACE_ID, {});
    if (!isOpen) await t.page.keyboard.press(`${MOD}+Alt+E`);
  });

  await step('idle agents out of sight sleep, and go on when you come back', async () => {
    // It keeps running, as an agent does: back at its prompt, a shell says the agent is gone.
    const bin = path.join(root, 'sleepers');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'campfire.mjs'), "console.log(`campfire-runs ${process.argv.slice(2).join(' ')}`); process.stdin.resume();");
    fs.writeFileSync(path.join(bin, isWin ? 'campfire.cmd' : 'campfire'), isWin ? '@node "%~dp0campfire.mjs" %*\r\n' : `#!/bin/sh\nexec node "${bin}/campfire.mjs" "$@"\n`, { mode: 0o755 });
    const putBack = await onPath(bin);
    const tabs = [];
    for (const [n, name] of [[1, 'first'], [2, 'second']]) {
      const { surface_ref: ref, surface_id: id } = await json('--id-format', 'both', 'new-surface', '--command', `campfire up-${n}`);
      await until('the agent', async () => (await cmux('read-screen', '--surface', ref)).includes(`campfire-runs up-${n}`));
      await tell('campfire', 'prompt', id, { session_id: `camp-${n}`, prompt: `The ${name} chat` });
      tabs.push({ ref, id });
    }
    const [one, two] = tabs;
    await shows('The first chat', 'Working');
    await assert.rejects(cmux('agent', 'hibernate', one.ref), /not idle/);
    for (const [i, { id }] of tabs.entries()) await tell('campfire', 'stop', id, { session_id: `camp-${i + 1}` });
    await shows('The first chat', 'Done');
    await cmux('send', '--surface', one.ref, 'half a thought');
    await assert.rejects(cmux('agent', 'hibernate', one.ref), /have not sent/);
    await cmux('send-key', '--surface', one.ref, 'enter');
    await cmux('agent', 'hibernate', one.ref);
    await shows('The first chat', 'Asleep');
    assert.equal(await t.page.evaluate((id) => window.host.shell(id), one.id), '', 'its terminal ended');
    await t.page.screenshot({ path: path.join(out, 'asleep.png') });
    await assert.rejects(cmux('agent', 'hibernate', one.ref), /sleeps already/);
    await cmux('agent', 'wake', one.ref);
    await until('the chat to go on', async () => (await cmux('read-screen', '--surface', one.ref)).includes('campfire-runs --session camp-1'));
    assert.match(await cmux('read-screen', '--surface', one.ref, '--scrollback'), /up-1/, 'what it showed is there');
    await until('no agent asleep', async () => !(await lines()).includes('Asleep'));

    // On its own, once more run than may stay awake: the one that was idle longest.
    await tell('campfire', 'prompt', one.id, { session_id: 'camp-1', prompt: 'The first chat' });
    await tell('campfire', 'stop', one.id, { session_id: 'camp-1' });
    await shows('The first chat', 'Done');
    await cmux('agent-hibernation', 'on');
    await save({ 'Agents that stay awake': 1 });
    await t.page.evaluate(() => { const now = Date.now; window.realNow = now; Date.now = () => now() + 120000; });
    await shows('The second chat', 'Asleep');
    await new Promise((done) => { setTimeout(done, 2500); });
    assert.doesNotMatch(await lines(), /The first chat[^\n]*Asleep/, 'only as many as needed');
    await t.page.evaluate(() => { Date.now = window.realNow; });
    await cmux('agent-hibernation', 'off');
    await save({ 'Agents that stay awake': 12 });
    await cmux('focus-surface', two.ref);
    await until('a visit to wake it', async () => (await cmux('read-screen', '--surface', two.ref)).includes('campfire-runs --session camp-2'));
    for (const { ref } of tabs) await cmux('close-surface', '--surface', ref);
    await putBack();
  });

  await step('workspaces are named after their chats, but not one you named', async () => {
    const bin = path.join(root, 'namers');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'omp.mjs'), `import fs from 'node:fs'; const args = process.argv.slice(2); const file = args.find((arg) => arg.startsWith('@')).slice(1);
fs.writeFileSync(${JSON.stringify(path.join(root, 'named.json'))}, JSON.stringify({ args, asked: fs.readFileSync(file, 'utf8'), key: process.env.ATC_KEY || '' })); console.log('\\n"Parser Repair"');`);
    fs.writeFileSync(path.join(bin, isWin ? 'omp.cmd' : 'omp'), isWin ? '@node "%~dp0omp.mjs" %*\r\n' : `#!/bin/sh\nexec node "${bin}/omp.mjs" "$@"\n`, { mode: 0o755 });
    const putBack = await onPath(bin);
    fs.writeFileSync(path.join(bin, 'hold.mjs'), "console.log('omp-' + 'runs'); process.stdin.resume();");
    const made = await json('--id-format', 'both', 'workspace', 'create', '--cwd', project, '--command', `node "${path.join(bin, 'hold.mjs')}"`);
    await until('the agent', async () => (await cmux('read-screen', '--surface', made.surface_ref)).includes('omp-runs'));
    const nameOf = async () => (await json('--id-format', 'both', 'workspace', 'list')).workspaces.find((each) => each.id === made.workspace_id).title;
    const turn = async (id, prompt) => {
      await tell('omp', 'prompt', made.surface_id, { session_id: id, prompt });
      await shows(prompt, 'Working');
      await tell('omp', 'stop', made.surface_id, { session_id: id, last_assistant_message: 'It is fixed.' });
    };
    await turn('omp-1', 'Mend the parser');
    await shows('Mend the parser', 'Done');
    await new Promise((done) => { setTimeout(done, 1500); });
    assert.equal(await nameOf(), 'agent project', 'off unless you turn it on');
    await save({ 'Name workspaces from chats': true });
    await turn('omp-2', 'Mend the parser again');
    await until('the name', async () => (await nameOf()) === 'Parser Repair');
    const { args, asked, key } = JSON.parse(fs.readFileSync(path.join(root, 'named.json'), 'utf8'));
    assert.ok(args.includes('--no-tools'));
    assert.match(asked, /user: Mend the parser again\nassistant: It is fixed\./);
    assert.equal(key, '', 'it is no agent of a terminal');
    await cmux('workspace', 'rename', made.workspace_ref, '--title', 'My own');
    await turn('omp-3', 'Something else');
    await shows('Something else', 'Done');
    await new Promise((done) => { setTimeout(done, 1500); });
    assert.equal(await nameOf(), 'My own');
    await save({ 'Name workspaces from chats': false });
    await cmux('workspace', 'close', made.workspace_ref);
    await putBack();
  });
}
