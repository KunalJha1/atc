// Drives web pages, the right sidebar, files, changes, the canvas, the text box,
// checklists and layout templates. Run by e2e.mjs, in a copy of the app with no session.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export async function testPanels(t) {
  const { MOD, isWin, out, root, until, type, screen, tabs } = t;
  const project = path.join(root, 'side project');
  const git = (...args) => execFileSync('git', ['-C', project, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'core.autocrlf=false', ...args]);
  const lines = Array.from({ length: 120 }, (_, i) => `const line${i + 1} = ${i + 1};`);
  const source = path.join(project, 'src', 'numbers.js');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(project, 'notes.txt'), 'first note\nthe needle is here\n');
  fs.writeFileSync(path.join(project, 'dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  // Written before UTF-8: saving it as ATC reads it would lose the é.
  fs.writeFileSync(path.join(project, 'old.txt'), Buffer.from('caf\xe9\n', 'latin1'));
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'Start');
  fs.writeFileSync(source, `${lines.with(9, 'const changed = "a <b> string";').join('\n')}\n`);
  fs.writeFileSync(path.join(project, 'added.md'), '# New here\n');

  const hits = {};
  const server = http.createServer((request, response) => {
    hits[request.url] = (hits[request.url] || 0) + 1;
    const page = (title, body) => { response.setHeader('content-type', 'text/html'); response.end(`<title>${title}</title>${body}`); };
    if (request.url === '/') page('First page', '<h1>pear apple pear</h1><a href="/second" target="_blank">second</a><input id="field">');
    else if (request.url === '/second') page('Second page', '<h1>second</h1>');
    else { response.statusCode = 404; response.end(); }
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  const site = `127.0.0.1:${server.address().port}`;

  const shot = (name) => t.page.screenshot({ path: path.join(out, `${name}.png`) });
  /** Presses keys where the keyboard is: Playwright's own go past a web page that has it. */
  const press = async (keys) => {
    const guest = await t.page.evaluate(() => (document.activeElement?.tagName === 'WEBVIEW' ? document.activeElement.getWebContentsId() : null));
    if (guest === null) return t.page.keyboard.press(keys);
    const parts = keys.split('+');
    await t.app.evaluate(({ webContents }, [id, keyCode, modifiers]) => {
      for (const type of ['keyDown', 'keyUp']) webContents.fromId(id).sendInputEvent({ type, keyCode, modifiers });
    }, [guest, parts.at(-1), parts.slice(0, -1).map((name) => name.toLowerCase())]);
    await t.page.waitForTimeout(250);
  };
  // One run reports every step that fails, not only the first.
  const failed = [];
  const step = async (name, run) => {
    try { await t.step(name, run); } catch (error) {
      failed.push(name);
      console.error(`FAILED - ${name}\n${error.stack}`);
      await shot(`failed-${failed.length}`).catch(() => {});
      await t.page.keyboard.press('Escape');
    }
  };
  const command = async (name) => { await press(`${MOD}+Shift+P`); await t.page.keyboard.type(name); await press('Enter'); };
  const activeTitle = () => t.page.locator('.pane.focused .tab.active span').first().textContent();
  /** Runs code in the web page whose address ends in `end`. */
  const inPage = (end, code) => t.app.evaluate(({ webContents }, [wanted, script]) => {
    const page = webContents.getAllWebContents().find((each) => each.getType() === 'webview' && each.getURL().endsWith(wanted));
    return page ? page.executeJavaScript(script, true) : null;
  }, [end, code]);
  /** Types an address and goes there. The page takes the keyboard at once, so Playwright's own Enter would wait for a key-up it never sees. */
  const go = async (address) => {
    await until('the address bar', () => t.page.evaluate(() => document.activeElement?.className === 'address'));
    await t.page.keyboard.type(address);
    await t.page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })));
  };
  const open = async () => {
    await t.page.evaluate((folder) => window.host.addRecent(folder), project);
    await press(`${MOD}+P`);
    await t.page.keyboard.type('side project');
    await press('Enter');
    await until('the workspace', async () => (await t.page.locator('.workspace.active b').first().textContent()) === 'side project');
    await until('a prompt', async () => (await screen()).trim());
  };

  try {
    await open();

    await step('a web page opens in a tab, and keeps its state while panes move', async () => {
      await press(`${MOD}+Shift+L`);
      await go(site);
      await until('the page title on the tab', async () => (await activeTitle()) === 'First page');
      const [slot, view, under] = await t.page.evaluate(() => {
        const box = document.querySelector('.pane.focused .web-slot').getBoundingClientRect();
        return [box.toJSON(), document.querySelector('#webs webview').getBoundingClientRect().toJSON(), document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2).tagName];
      });
      assert.deepEqual([view.x, view.y, view.width, view.height].map(Math.round), [slot.x, slot.y, slot.width, slot.height].map(Math.round));
      assert.equal(under, 'WEBVIEW', 'clicks reach the page');
      await inPage('/', 'document.querySelector("#field").value = "kept"');
      await press(`${MOD}+Shift+D`);
      await until('the split', async () => (await t.page.locator('.pane').count()) === 2);
      await shot('browser');
      await press(`${MOD}+Shift+W`);
      await press(`${MOD}+1`);
      await press(`${MOD}+2`);
      assert.equal(await inPage('/', 'document.querySelector("#field").value'), 'kept');
      assert.equal(hits['/'], 1, 'the page was not loaded again');
      assert.equal(await inPage('/', 'typeof window.host + typeof window.require'), 'undefinedundefined', 'a page reaches nothing of the app');
    });

    await step("the app's keys work while a web page has the keyboard", async () => {
      await inPage('/', 'document.querySelector("a").click()');
      await until('the link to open in a tab', async () => (await activeTitle()) === 'Second page');
      const count = await tabs();
      await press(`${MOD}+Shift+W`);
      await until('its tab to close', async () => (await tabs()) === count - 1);
      await t.page.locator('.pane.focused .tab', { hasText: 'First page' }).click();
      await t.page.evaluate(() => document.querySelector('#webs webview').focus());
      await press(`${MOD}+F`);
      await until('the find bar', () => t.page.locator('#find').isVisible());
      await t.page.locator('#find-input').fill('pear');
      await until('the matches', async () => (await t.page.locator('#find-count').textContent()) === '1 of 2');
      await press('Enter');
      await until('the next match', async () => (await t.page.locator('#find-count').textContent()) === '2 of 2');
      await press('Escape');
      if (isWin) {
        // As a physical keyboard sends them, with the page in front.
        const hwnd = await t.app.evaluate(({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0];
          win.setAlwaysOnTop(true); win.show(); win.focus();
          return win.getNativeWindowHandle().readBigUInt64LE(0).toString();
        });
        await t.page.evaluate(() => document.querySelector('#webs webview').focus());
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', path.resolve('test/press-keys.ps1'), hwnd, 'ctrl+shift+w', ''], { stdio: 'pipe' });
        await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setAlwaysOnTop(false));
      } else await press(`${MOD}+Shift+W`);
      await until('the page to be gone', () => t.page.evaluate(() => !document.querySelector('#webs webview')));
    });

    await step('web links open in ATC when Settings says so', async () => {
      await press(`${MOD}+,`);
      await t.page.locator('#settings [aria-label="Open web links in ATC"]').check();
      await t.page.locator('#settings footer button').click();
      await type(`echo "http://${site}/second"`);
      await t.clickText(`${site}/second`, isWin ? 'Control' : 'Meta');
      await until('the page', async () => (await activeTitle()) === 'Second page');
      await press(`${MOD}+Shift+W`);
      await press(`${MOD}+,`);
      await t.page.locator('#settings [aria-label="Open web links in ATC"]').uncheck();
      await t.page.locator('#settings footer button').click();
    });

    await step('the right sidebar lists the files, with what Git says of them', async () => {
      await press(`${MOD}+Alt+E`);
      const file = (name) => t.page.locator('.file', { has: t.page.locator('.name', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) }) });
      await until('the files', async () => (await file('notes.txt').count()) === 1);
      await until('the new file', async () => (await file('added.md').locator('small').textContent()) !== '');
      await file('src').click();
      await until('the folder to open', async () => (await file('numbers.js').locator('small').textContent()) === 'M');
      await shot('files');
      await file('numbers.js').click();
      await until('the file', async () => (await t.page.locator('.pane.focused .code-line').count()) > 100);
      assert.ok(await t.page.locator('.pane.focused .hljs-keyword').count() > 100, 'it is colored');
      assert.equal(await t.page.locator('.pane.focused .code-line').nth(9).locator('code').textContent(), 'const changed = "a <b> string";');
      await file('old.txt').click();
      await until('the old file', async () => (await t.page.locator('.pane.focused .code-line').count()) === 2);
      assert.ok(await t.page.locator('.pane.focused [aria-label="Edit File"]').isDisabled(), 'a file that is not UTF-8 is not edited');
      await press(`${MOD}+Shift+W`);
      await file('dot.png').click();
      await until('the picture', () => t.page.evaluate(() => document.querySelector('.pane.focused .code-page img')?.naturalWidth === 1));
      await press(`${MOD}+Shift+W`);
      await press(`${MOD}+Shift+W`);
    });

    await step('Find in Files opens a file at the line, where it can be edited', async () => {
      await press(`${MOD}+Alt+Shift+F`);
      await t.page.keyboard.type('NEEDLE');
      await until('the result', async () => (await t.page.locator('.found-line').count()) === 1);
      await shot('find-in-files');
      await t.page.locator('.found-line').click();
      await until('the line', async () => (await t.page.locator('.pane.focused .code-line.found code').textContent().catch(() => '')) === 'the needle is here');
      await t.page.locator('.pane.focused [aria-label="Edit File"]').click();
      await press(isWin ? 'Control+End' : 'Meta+ArrowDown');
      await t.page.keyboard.type('typed in ATC');
      await until('it to be saved', () => fs.readFileSync(path.join(project, 'notes.txt'), 'utf8') === 'first note\nthe needle is here\ntyped in ATC');
      await press(`${MOD}+Shift+W`);
      git('checkout', '-q', 'notes.txt');
    });

    await step('past chats are listed, and go on in a new tab', async () => {
      const id = '0f3c1a52-0000-4000-8000-000000000001';
      const folder = path.join(t.claude, 'projects', 'side-project');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, `${id}.jsonl`), `${JSON.stringify({ type: 'user', cwd: project, sessionId: id, message: { role: 'user', content: 'Tidy up the numbers' } })}\n`);
      await command('Right Sidebar: Vault');
      await until('the chat', async () => (await t.page.locator('.chat b').allTextContents()).includes('Tidy up the numbers'));
      await shot('vault');
      const before = await tabs();
      await t.page.locator('.chat', { hasText: 'Tidy up the numbers' }).click();
      assert.equal(await tabs(), before + 1);
      await until('the chat to be resumed', async () => (await screen()).replaceAll('\n', '').includes(`--resume ${id}`));
      await press(`${MOD}+Shift+W`);
      await command('Right Sidebar: Feed');
      await until('an empty feed', async () => (await t.page.locator('.feed').textContent()).includes('No agents are running'));
    });

    await step('the dock keeps a terminal in view in every workspace', async () => {
      await command('Right Sidebar: Dock');
      await t.page.locator('.dock-empty button', { hasText: 'New Terminal' }).click();
      await until('a prompt in the dock', async () => (await t.page.locator('#right .pane.focused').count()) === 1 && (await screen()).trim());
      await type('echo "dock-$(40+2)"'.replace('$(40+2)', isWin ? '$(40+2)' : '$((40+2))'));
      await until('its output', async () => (await screen()).includes('dock-42'));
      await press(`${isWin ? 'Alt' : 'Control'}+1`);
      assert.equal(await t.page.locator('.workspace.active b').first().textContent(), 'Home');
      assert.equal(await t.page.locator('#right .pane').count(), 1);
      await press(`${isWin ? 'Alt' : 'Control'}+2`);
      await shot('dock');
    });

    await step('View Changes shows them by file, and in two columns', async () => {
      await t.page.locator('#stage .term').first().click();
      await press(`${MOD}+Alt+V`);
      await until('the changes', async () => (await t.page.locator('.diff-file').count()) === 2);
      await until('the lines', async () => (await t.page.locator('.diff-row.added').count()) === 2);
      assert.equal(await t.page.locator('.diff-row.removed code').textContent(), 'const line10 = 10;');
      assert.equal(await t.page.locator('.diff-totals').textContent(), '2 files +2 −1');
      await shot('changes');
      await t.page.locator('[aria-label="Side by side or in one column"]').click();
      await until('two columns', async () => (await t.page.locator('.diff-cell.removed').count()) === 1);
      await t.page.locator('.diff-cell.added i').first().click();
      await t.page.locator('.diff-comment textarea').fill('Use a shorter name');
      await press(`${MOD}+Enter`);
      await until('the comment', async () => (await t.page.locator('.diff-send').textContent()) === 'Send 1 comment to the agent');
      await shot('changes-split');
      await t.page.locator('[aria-label="Side by side or in one column"]').click();
      await t.page.locator('.viewed-box').first().check();
      assert.equal(await t.page.locator('.diff-file.viewed').count(), 1);
      await t.page.locator('.viewer-bar select').selectOption('staged');
      await until('nothing staged', async () => (await t.page.locator('.diff-empty').textContent().catch(() => '')) === 'Nothing is staged.');
      await press(`${MOD}+Shift+W`);
    });

    await step('panes lie freely on a canvas, and move, resize and zoom', async () => {
      await press(`${MOD}+Alt+E`);
      await press(`${MOD}+Shift+D`);
      await press(`${MOD}+Alt+C`);
      await until('the canvas', async () => (await t.page.locator('.canvas-pane').count()) === 2);
      const box = () => t.page.locator('.canvas-pane:has(.focused)').boundingBox();
      const drag = async (from, by) => { await t.page.mouse.move(from.x, from.y); await t.page.mouse.down(); await t.page.mouse.move(from.x + by.x / 2, from.y + by.y / 2); await t.page.mouse.move(from.x + by.x, from.y + by.y); await t.page.mouse.up(); };
      const before = await box();
      await drag({ x: before.x + before.width - 130, y: before.y + 14 }, { x: -90, y: 60 });
      const moved = await box();
      assert.deepEqual([moved.x - before.x, moved.y - before.y].map(Math.round), [-90, 60]);
      await drag({ x: moved.x - 2, y: moved.y + moved.height / 2 }, { x: 50, y: 0 });
      const { width } = await box();
      assert.equal(Math.round(width - moved.width), -50);
      await shot('canvas');

      await command('Canvas: Zoom Out');
      assert.equal(Math.round((await box()).width), Math.round(width / 1.2));
      // The mouse still finds the right text in a terminal drawn smaller.
      await type('echo "small word here"');
      await until('the text', async () => (await screen()).includes('\nsmall word here'));
      const at = await t.locateText('small word here');
      await t.page.mouse.dblclick(at.x, at.y);
      assert.equal(await t.page.evaluate(() => [...window.testViews.values()].find((v) => v.term?.hasSelection())?.term.getSelection()), 'word');
      await press(`${MOD}+Alt+Y`);
      const panes = await t.page.evaluate(() => [...document.querySelectorAll('.canvas-pane')].map((each) => each.getBoundingClientRect().toJSON()));
      assert.ok(panes[0].right <= panes[1].left || panes[1].right <= panes[0].left || panes[0].bottom <= panes[1].top || panes[1].bottom <= panes[0].top, 'tidy panes do not overlap');
      await press(`${MOD}+Alt+O`);
      await shot('canvas-overview');
      await press(`${MOD}+Alt+C`);
      assert.equal(await t.page.locator('.canvas').count(), 0);
      await press(`${MOD}+Shift+W`);
    });

    await step('the text box sends a prompt, and completes file names', async () => {
      await press(`${MOD}+Shift+A`);
      await until('the box', () => t.page.evaluate(() => document.activeElement?.ariaLabel === 'Prompt'));
      await t.page.keyboard.type("echo 'box-words @numb");
      await until('the file', async () => (await t.page.locator('.mention-list button').allTextContents()).includes('src/numbers.js'));
      await shot('text-box');
      await press('Enter');
      assert.equal(await t.page.locator('.text-box textarea').inputValue(), "echo 'box-words @src/numbers.js ");
      await type("end'");
      await until('it to run', async () => (await screen()).includes('\nbox-words @src/numbers.js end'));
      assert.equal(await t.page.locator('.text-box textarea').inputValue(), '');
      await press('Escape');
      assert.ok(await t.page.evaluate(() => document.activeElement.classList.contains('xterm-helper-textarea')));
    });

    await step('a workspace has a status and a checklist', async () => {
      await press(`${MOD}+Alt+L`);
      await t.page.waitForSelector('#checklist');
      await type('Write the code');
      await type('Ship it');
      await t.page.locator('#checklist [aria-label="Check Write the code"]').click();
      assert.deepEqual(await t.page.locator('#checklist .text').allTextContents(), ['Ship it', 'Write the code'], 'finished items go last');
      await shot('checklist');
      await press('Escape');
      await until('it to close', async () => (await t.page.locator('#checklist').count()) === 0);
      assert.equal(await t.page.locator('.workspace.active .todo').textContent(), '1/2Ship it');
      await press(`${MOD}+;`);
      assert.equal(await t.page.locator('.workspace.active .ws-status').getAttribute('title'), 'Done');
      await press(`${MOD}+Shift+;`);
      assert.equal(await t.page.locator('.workspace.active .ws-status').getAttribute('title'), 'To do');
    });

    await step('a layout is saved as a template, and opens as a new workspace', async () => {
      await press(`${MOD}+Shift+D`);
      await press(`${MOD}+Alt+S`);
      await t.page.keyboard.type('Two up');
      await press('Enter');
      await press(`${MOD}+Shift+W`);
      const count = await t.page.locator('.workspace').count();
      await command('New Workspace from Template');
      await t.page.keyboard.type('Two');
      await press('Enter');
      await until('the workspace', async () => (await t.page.locator('.workspace').count()) === count + 1);
      assert.equal(await t.page.locator('#stage .pane').count(), 2);
      await press(`${MOD}+Alt+W`);
      await until('it to close', async () => (await t.page.locator('.workspace').count()) === count);
    });

    await step('pages, the dock, the canvas and checklists come back after a restart', async () => {
      await t.page.locator('.workspace', { hasText: 'side project' }).click();
      await press(`${MOD}+Shift+T`);
      await until('a prompt', async () => (await screen()).trim());
      await type('echo "from-last-$(40+2)"'.replace('$(40+2)', isWin ? '$(40+2)' : '$((40+2))'));
      await until('its output', async () => (await screen()).includes('from-last-42'));
      await press(`${MOD}+Shift+L`);
      await go(`${site}/second`);
      await until('the page', async () => (await activeTitle()) === 'Second page');
      await press(`${MOD}+Alt+C`);
      await press(`${MOD}+Alt+E`);
      await until('the dock', async () => (await t.page.locator('#right .pane').count()) === 1);
      await t.page.waitForTimeout(800);
      await t.app.close();
      await t.launch();
      await until('the page', async () => (await activeTitle()) === 'Second page');
      assert.equal(await t.page.locator('.canvas-pane').count(), 1);
      assert.equal(await t.page.locator('#right .pane').count(), 1);
      assert.equal(await t.page.locator('.workspace.active .todo').textContent(), '1/2Ship it');
      await shot('restored');
      // A terminal not opened since is searched too.
      await press(`${MOD}+Alt+F`);
      await t.page.keyboard.type('from-last-42');
      await until('the line', async () => (await t.page.locator('#picker-list button').count()) > 0);
      await press('Enter');
      await until('the text to be found in it', () => t.page.evaluate(() => [...window.testViews.values()].some((v) => v.term?.getSelection() === 'from-last-42')));
    });
    assert.deepEqual(failed, []);
  } finally { server.close(); }
}
