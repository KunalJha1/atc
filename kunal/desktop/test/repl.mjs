// `cmux browser repl`: what the Mac's own scenarios say of it, and what is ATC's.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scenarios = fileURLToPath(new URL('../../../tests/browser-parity/run.mjs', import.meta.url));
// Chromium takes a content rule here that the Mac's WebKit refuses, which is what this one is about.
const OTHERWISE = ['39-policy-rules'];

export async function testRepl(t, { cmux, env, project, site }) {
  const { out, until, screen } = t;
  // Each is told, so that one run says all that is wrong.
  const wrongs = [];
  const step = (name, work) => t.step(name, work).catch((error) => { console.log(`FAILED - ${name}\n${error.stack}`); wrongs.push(name); });
  // Playwright, which starts the app here, would answer a page's questions itself.
  t.app.context().on('page', (page) => page.on('dialog', () => {}));
  const repl = (...args) => cmux('browser', 'repl', ...args);

  await step('an agent drives a page and leaves your keyboard alone', async () => {
    await t.page.locator('.pane.focused .body').click();
    const focused = () => t.page.evaluate(() => document.activeElement.tagName);
    const tabs = await t.page.locator('.tab').count();
    const active = () => t.page.evaluate(() => document.querySelector('.pane.focused').dataset.id);
    const mine = await active();
    assert.equal(await focused(), 'TEXTAREA');
    const said = await repl('--session', 'keys', `await page.goto('${site}'); const name = page.locator('[name=name]'); await name.focus(); await page.keyboard.type('Ada '); await name.click(); await page.keyboard.type('Love'); console.log('field: ' + await name.inputValue());`);
    assert.match(said, /field: Ada Love/);
    await until('your keyboard', async () => (await focused()) === 'TEXTAREA');
    assert.doesNotMatch(await screen(), /Ada|Love/, 'no key went to the terminal');
    assert.equal(await active(), mine, 'your tab is still the one you see');
    assert.match(await repl('list'), /keys/);
    assert.match(await repl('reset', 'keys'), /OK/);
    assert.doesNotMatch(await repl('list'), /keys/);
    await until('its tab to go', async () => (await t.page.locator('.tab').count()) === tabs);
    assert.match(await repl('guide'), /page\./);
  });

  await step('a picture of a whole page is all of it', async () => {
    const said = await repl(`await page.goto('${site}'); await page.evaluate(() => { document.body.style.margin = 0; document.body.innerHTML = Array.from({ length: 30 }, (_, i) => '<div style="height:100px;background:rgb(' + i * 8 + ',0,0)"></div>').join(''); scrollTo(0, 300); });
      await page.screenshot({ path: 'whole.png', fullPage: true }); await page.screenshot({ path: 'far.png', clip: { x: 0, y: 1500, width: 50, height: 50 } }); console.log('at ' + await page.evaluate(() => scrollY));`);
    assert.match(said, /at 300/, 'the page is where it was');
    const reds = await t.app.evaluate(({ nativeImage }, [whole, far]) => {
      const red = (file, y) => { const image = nativeImage.createFromPath(file); return image.toBitmap()[(y * image.getSize().width + 5) * 4 + 2]; };
      return [red(whole, 50), red(whole, 1250), red(whole, 2950), red(far, 25)];
    }, ['whole.png', 'far.png'].map((name) => path.join(project, name)));
    [0, 96, 232, 144].forEach((want, i) => assert.ok(Math.abs(reds[i] - want) < 12, `${reds}`));
    fs.copyFileSync(path.join(project, 'whole.png'), path.join(out, 'repl-whole.png'));
    for (const name of ['whole.png', 'far.png']) fs.rmSync(path.join(project, name));
  });

  await step('a script can not run on, or read what is not the project\'s', async () => {
    await assert.rejects(repl('--timeout', '1500', 'for (;;) {}'), /longer than 1500 ms/);
    await assert.rejects(repl(`await fs.readFile(${JSON.stringify(process.execPath)})`));
    await assert.rejects(repl('process.exit()'));
    assert.match(await repl('console.log(1 + 1)'), /^2/);
  });

  await step('an agent has it as an MCP server', async () => {
    const child = execFile(env.ATC_APP, [env.ATC_CLI, 'browser', 'repl', 'mcp'], { cwd: project, env: { ...env, ELECTRON_RUN_AS_NODE: '1' } });
    try {
      let said = '';
      child.stdout.on('data', (data) => { said += data; });
      const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
      const answer = (id) => until(`answer ${id}`, () => said.split('\n').filter((line) => line.endsWith('}')).map((line) => JSON.parse(line)).find((each) => each.id === id));
      send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
      assert.ok((await answer(1)).result.serverInfo);
      send({ method: 'notifications/initialized' });
      send({ id: 2, method: 'tools/list' });
      assert.ok((await answer(2)).result.tools.length);
    } finally { child.kill(); }
  });

  await step('the Mac\'s scenarios come out the same', async () => {
    const run = (...only) => new Promise((resolve) => {
      const child = spawn(process.execPath, [scenarios, 'check', '--backend', 'cmux', ...only], { env: { ...env, ELECTRON_RUN_AS_NODE: '1', PARITY_CMUX_CLI: env.ATC_APP, PARITY_CMUX_CLI_ARGS: JSON.stringify([env.ATC_CLI]) } });
      let said = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { said += data; });
      child.on('close', () => resolve(said));
    });
    // Other tests left cookies on this computer's own sites, which one of them lists.
    await t.app.evaluate(({ session }) => session.fromPartition('persist:browser').clearStorageData({ storages: ['cookies'] }));
    const said = await run();
    fs.writeFileSync(path.join(out, 'repl-scenarios.txt'), said);
    assert.match(said, /\d+\/\d+ scenarios match/, said.slice(-2000));
    const wrong = [];
    for (const [, name] of said.matchAll(/^FAIL (\S+)/gm)) {
      if (OTHERWISE.includes(name)) continue;
      // Once more, for a slow computer.
      const again = await run('--only', name, '-v');
      if (!again.includes(`PASS ${name}`)) wrong.push(again); else console.log(`      ${name} came out the second time`);
    }
    fs.appendFileSync(path.join(out, 'repl-scenarios.txt'), `\nSecond time:\n${wrong.join('\n')}`);
    assert.equal(wrong.length, 0, wrong.join('\n').slice(0, 30000));
  });
  assert.deepEqual(wrongs, []);
}
