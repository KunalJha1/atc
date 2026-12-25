// Drives the real app: real shells, key presses and clicks.
// Usage: node test/e2e.mjs [path to a packaged executable]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { testCommands } from './commands.mjs';
import { testPanels } from './panels.mjs';

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const MOD = isMac ? 'Meta' : 'Control';
const SPACE = isMac ? 'Control' : 'Alt';
const out = path.resolve('test/out');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.homedir(), '.atc-test-')));
const repo = path.join(root, 'my project');
fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
execFileSync('git', ['init', '-q', repo]);
const plan = path.join(repo, 'docs', 'plan.md');
fs.writeFileSync(plan, '# The plan\n\nSee [next](next.md) and [site](https://example.com/docs).\n\n```mermaid\nflowchart LR\n  You --> Claude --> Review\n```\n\n<img src=x onerror="window.pwned=1">\n\n| a | b |\n|---|---|\n| 1 | 2 |\n');
fs.writeFileSync(path.join(repo, 'docs', 'next.md'), '# Next page\n');

// Stands in for VS Code's own database.
const vscodeDb = path.join(root, 'state.vscdb');
const vscodeOpened = (...folders) => {
  const db = new DatabaseSync(vscodeDb);
  db.exec('create table if not exists ItemTable (key text primary key, value blob)');
  db.prepare('insert or replace into ItemTable values (?, ?)').run('history.recentlyOpenedPathsList',
    JSON.stringify({ entries: [{ fileUri: 'file:///x.txt' }, ...folders.map((f) => ({ folderUri: pathToFileURL(f).href }))] }));
  db.close();
};
const [older, newer] = ['vs older', 'vs newer'].map((name) => path.join(root, name));
fs.mkdirSync(older); fs.mkdirSync(newer);
vscodeOpened(older);

const executablePath = process.argv[2];
// Stands in for ~/.claude, where Claude Code says what each chat is doing.
const claude = path.join(root, 'claude');
const env = { ...process.env, ATC_DATA: path.join(root, 'data'), ATC_TEST: '1', ATC_VSCODE_DB: vscodeDb, ATC_CLAUDE_DIR: claude, ATC_BROWSERS_DIR: path.join(root, 'browsers') };
let app; let page;
async function launch() {
  app = await electron.launch({ ...(executablePath ? { executablePath } : { args: ['.'] }), env, colorScheme: null });
  page = await app.firstWindow();
  // Other windows may take the real focus while this runs.
  await (await page.context().newCDPSession(page)).send('Emulation.setFocusEmulationEnabled', { enabled: true });
  page.on('pageerror', (error) => { console.error('page error:', error); process.exitCode = 1; });
  await page.waitForSelector('body[data-ready]');
}

const screen = () => page.evaluate(() => {
  const id = [...window.testViews].find(([, v]) => v.term && v.element.isConnected && v.element.closest('.pane.focused'))?.[0];
  const b = window.testViews.get(id)?.term.buffer.active;
  return b ? Array.from({ length: b.length }, (_, y) => b.getLine(y).translateToString(true)).join('\n') : '';
});
async function until(what, check, timeout = 30000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) {
      await page.screenshot({ path: path.join(out, 'failure.png') });
      throw new Error(`Timed out waiting for ${what}\n--- screen ---\n${await screen()}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}
const type = async (text) => { await page.keyboard.type(text); await page.keyboard.press('Enter'); };
const tabs = () => page.locator('.pane.focused .tab').count();
const activeIndex = () => page.evaluate(() => [...document.querySelectorAll('.pane.focused .tab')].findIndex((t) => t.classList.contains('active')) + 1);
/** Center of `text` in the focused terminal, in page coordinates. */
const locateText = (text) => page.evaluate((wanted) => {
  const view = [...window.testViews.values()].find((v) => v.term && v.element.isConnected && v.element.closest('.pane.focused'));
  const { term } = view; const b = term.buffer.active;
  const box = view.element.querySelector('.xterm-screen').getBoundingClientRect();
  for (let y = b.viewportY + term.rows - 1; y >= b.viewportY; y--) {
    const x = b.getLine(y)?.translateToString(true).lastIndexOf(wanted) ?? -1;
    if (x >= 0) return { x: box.x + (x + wanted.length / 2) * (box.width / term.cols), y: box.y + (y - b.viewportY + 0.5) * (box.height / term.rows) };
  }
  return null;
}, text);
async function clickText(text, modifier) {
  const at = await until(`"${text}" on screen`, () => locateText(text));
  await page.mouse.move(at.x - 12, at.y);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.waitForTimeout(700);
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.down();
  await page.mouse.up();
  if (modifier) await page.keyboard.up(modifier);
  await page.waitForTimeout(400);
}
const step = async (name, run) => { await run(); console.log(`ok - ${name}`); };

try {
  await launch();
  await step('a shell starts and runs commands', async () => {
    await until('a prompt', async () => (await screen()).trim());
    await type(isWin ? 'echo "sum-$(40+2)"' : 'echo "sum-$((40+2))"');
    await until('command output', async () => (await screen()).includes('sum-42'));
  });

  await step(`${MOD}+number switches tabs`, async () => {
    await page.keyboard.press(`${MOD}+Shift+T`);
    await page.keyboard.press(`${MOD}+Shift+T`);
    assert.equal(await tabs(), 3);
    for (const n of [1, 3, 2, 1]) {
      await page.keyboard.press(`${MOD}+${n}`);
      assert.equal(await activeIndex(), n);
    }
    await page.keyboard.press(`${MOD}+7`);
    assert.equal(await activeIndex(), 1);
    assert.ok((await screen()).includes('sum-42'), 'the first tab kept its contents');
  });

  await step('the zoom badge shows in the bottom-right corner, then fades', async () => {
    await page.keyboard.press(`${MOD}+=`);
    await page.keyboard.press(`${MOD}+=`);
    assert.equal(await page.locator('#zoom').textContent(), '115%');
    const [badge, view] = await page.evaluate(() => [document.querySelector('#zoom').getBoundingClientRect().toJSON(), { w: innerWidth, h: innerHeight }]);
    assert.ok(view.w - badge.right < 40 && view.h - badge.bottom < 40);
    await page.screenshot({ path: path.join(out, 'zoom.png') });
    await page.keyboard.press(`${MOD}+0`);
    assert.equal(await page.locator('#zoom').textContent(), '100%');
    await page.waitForSelector('#zoom', { state: 'hidden', timeout: 5000 });
  });

  await step('a folder visited with cd appears in recents and opens as a workspace', async () => {
    await type(`cd "${repo}"`);
    await until('the folder to be recorded', () => page.evaluate(async (p) => (await window.host.recent()).some((r) => r.toLowerCase() === p.toLowerCase()), repo));
    await page.keyboard.press(`${MOD}+P`);
    await page.keyboard.type('myproj');
    await page.screenshot({ path: path.join(out, 'recent.png') });
    await page.keyboard.press('Enter');
    await until('the workspace', async () => (await page.locator('.workspace.active b').textContent()) === 'my project');
    await page.keyboard.press(`${SPACE}+1`);
    assert.equal(await page.locator('.workspace.active b').textContent(), 'Home');
    await page.keyboard.press(`${SPACE}+2`);
    assert.equal(await page.locator('.workspace.active b').textContent(), 'my project');
  });

  await step('the Mac shortcuts for tabs and workspaces work here too', async () => {
    const active = () => page.locator('.workspace.active b').textContent();
    const STEP = isMac ? 'Meta+Control' : 'Control+Alt';
    await page.keyboard.press(`${STEP}+[`);
    assert.equal(await active(), 'Home');
    await page.keyboard.press(`${STEP}+]`);
    assert.equal(await active(), 'my project');
    await page.keyboard.press(`${MOD}+Shift+T`);
    await until('the new tab', async () => (await activeIndex()) === 2);
    await page.keyboard.press(`${MOD}+Shift+[`);
    await until('the previous tab', async () => (await activeIndex()) === 1);
    await page.keyboard.press('Control+Tab');
    await until('the next tab', async () => (await activeIndex()) === 2);
    await page.keyboard.press(`${MOD}+Shift+W`);
    const count = await page.locator('.workspace').count();
    await page.keyboard.press(`${MOD}+Shift+N`);
    await until('a new workspace', async () => (await page.locator('.workspace').count()) === count + 1);
    assert.equal(await active(), 'my project');
    await page.keyboard.press(`${MOD}+Shift+R`);
    await page.waitForFunction(() => document.activeElement?.matches('#workspaces input'));
    await page.keyboard.press('Enter');
    await page.locator('#workspaces input').waitFor({ state: 'detached' });
    await until('a prompt', async () => (await screen()).trim());
    await page.keyboard.press(`${MOD}+Alt+W`);
    await until('the new workspace to close', async () => (await page.locator('.workspace').count()) === count);
    assert.equal(await active(), 'my project');
  });

  await step("closing a workspace's last tab leaves it open with a new terminal", async () => {
    const count = await page.locator('.workspace').count();
    await page.keyboard.press(`${MOD}+Shift+N`);
    await until('a new workspace', async () => (await page.locator('.workspace').count()) === count + 1);
    await until('a prompt', async () => (await screen()).trim());
    await type('echo old-terminal');
    await until('output', async () => (await screen()).includes('\nold-terminal'));
    await page.keyboard.press(`${MOD}+Shift+W`);
    await until('a new terminal', async () => !(await screen()).includes('old-terminal') && (await screen()).trim());
    assert.equal(await page.locator('.workspace').count(), count + 1);
    await page.keyboard.press(`${MOD}+Alt+W`);
    await until('the workspace to close', async () => (await page.locator('.workspace').count()) === count);
  });

  if (isWin) {
    await step('Ctrl+Shift+T and Ctrl+Shift+W work when pressed through Windows', async () => {
      // Every other step types into the page. These keys go through Windows, so
      // anything that catches them on the way, before the page, fails here.
      await page.evaluate(() => {
        window.keysSeen = [];
        window.addEventListener('keydown', (e) => window.keysSeen.push(`${e.ctrlKey ? 'Ctrl+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.altKey ? 'Alt+' : ''}${e.code}`), true);
      });
      const hwnd = await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.setAlwaysOnTop(true);
        win.show();
        win.focus();
        return win.getNativeWindowHandle().readBigUInt64LE(0).toString();
      });
      const press = (keys, mode = '') => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', path.resolve('test/press-keys.ps1'), hwnd, keys, mode], { stdio: 'pipe' });
      const before = await tabs();
      // On a failure, say which keys reached the page, if any.
      const expect = async (what, check) => {
        try { await until(what, check, 10000); } catch (error) {
          error.message += `\nKeys the page saw: ${JSON.stringify(await page.evaluate(() => window.keysSeen))}`;
          throw error;
        }
      };
      // As a physical keyboard sends them, then without scan codes.
      for (const mode of ['', 'noscan']) {
        press('ctrl+shift+t', mode);
        await expect(`a new tab ${mode}`, async () => (await tabs()) === before + 1);
        await until('a prompt', async () => (await screen()).trim());
        press('ctrl+shift+w', mode);
        await expect(`the tab to close ${mode}`, async () => (await tabs()) === before);
      }
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setAlwaysOnTop(false));
    });
  }

  await step('folders opened in VS Code join the recents, newest on top', async () => {
    const names = () => page.evaluate(async () => (await window.host.recent()).map((p) => p.split(/[\\/]/).pop()));
    assert.deepEqual(await names(), ['my project', 'vs older']);
    vscodeOpened(newer, older);
    assert.deepEqual(await names(), ['vs newer', 'my project', 'vs older']);
  });

  await step(`${MOD}+P lists open workspaces, then recent folders`, async () => {
    await page.keyboard.press(`${MOD}+p`);
    await page.waitForSelector('#picker-input[placeholder^="Search workspaces"]');
    const rows = await page.locator('#picker-list button').evaluateAll((all) => all.map((b) => [b.children[0].textContent, b.lastChild.textContent]));
    assert.deepEqual(rows, [['Home', 'Workspace'], ['my project', 'Workspace'], ['vs newer', 'recently opened'], ['vs older', '']]);
    await page.screenshot({ path: path.join(out, 'quick-open.png') });
    await page.keyboard.type('home');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.workspace.active b').textContent(), 'Home');
    await page.keyboard.press(`${MOD}+p`);
    await page.waitForSelector('#picker-input[placeholder^="Search workspaces"]');
    await page.keyboard.type('my proj');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.workspace.active b').textContent(), 'my project');
  });

  await step("new tabs and splits start in the workspace's folder", async () => {
    const where = isWin ? 'echo "at=$($PWD.Path)="' : 'echo "at=$PWD="';
    const startsInRepo = async () => {
      await until('a prompt', async () => (await screen()).trim());
      await type(where);
      await until('the folder', async () => (await screen()).replace(/\n/g, '').toLowerCase().includes(`at=${repo}=`.toLowerCase()));
    };
    await until('a prompt', async () => (await screen()).trim());
    await type('cd docs');
    await page.waitForTimeout(1500);
    await page.keyboard.press(`${MOD}+Shift+T`);
    await startsInRepo();
    await page.keyboard.press(`${MOD}+Shift+W`);
    await page.keyboard.press(`${MOD}+Shift+D`);
    await startsInRepo();
    await page.keyboard.press(`${MOD}+Shift+W`);
    assert.equal(await page.locator('.pane').count(), 1);
    await type('cd ..');
    await page.waitForTimeout(1500);
  });

  await step('clicking a .md path opens it rendered, with Mermaid', async () => {
    await until('a prompt', async () => (await screen()).trim());
    await type('echo "wrote docs/plan.md ok"');
    await until('the path', async () => (await screen()).includes('\nwrote docs/plan.md ok'));
    await clickText('wrote docs');
    assert.equal(await page.locator('.markdown').count(), 0, 'a click beside the path must not open it');
    const at = await locateText('docs/plan.md');
    await page.mouse.move(at.x - 20, at.y);
    await page.waitForTimeout(700);
    await page.mouse.down();
    await page.mouse.move(at.x + 20, at.y, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.markdown').count(), 0, 'dragging across the path must only select it');
    await clickText('docs/plan.md');
    await page.waitForSelector('.markdown h1', { timeout: 10000 });
    assert.equal(await page.locator('.markdown h1').textContent(), 'The plan');
    await page.waitForSelector('.markdown .mermaid svg', { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.pwned), undefined);
    await page.screenshot({ path: path.join(out, 'markdown.png') });
  });

  await step('Mod+Shift+V shows the source, and again the rendered page', async () => {
    const source = page.locator('.markdown .source');
    assert.equal(await source.isVisible(), false);
    await page.keyboard.press(`${MOD}+Shift+V`);
    assert.ok((await source.textContent()).startsWith('# The plan'));
    assert.deepEqual([await source.isVisible(), await page.locator('.markdown h1').isVisible()], [true, false]);
    await page.screenshot({ path: path.join(out, 'markdown-source.png') });
    await page.keyboard.press(`${MOD}+Shift+V`);
    assert.deepEqual([await source.isVisible(), await page.locator('.markdown h1').isVisible()], [false, true]);
  });

  await step('a Markdown file can be edited in place, as on the Mac', async () => {
    const crlf = '# Windows lines\r\n\r\nFirst.\r\n';
    const before = fs.readFileSync(plan, 'utf8');
    fs.writeFileSync(plan, crlf);
    await page.waitForSelector('.markdown h1:has-text("Windows lines")');
    await page.locator('.viewer-bar [aria-label="Edit Document"]').click();
    const editor = page.locator('.editing .ProseMirror');
    await editor.waitFor();
    await editor.locator('p', { hasText: 'First.' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Added in ATC');
    await until('the edit to be saved', () => fs.readFileSync(plan, 'utf8').includes('First. Added in ATC'));
    assert.equal(fs.readFileSync(plan, 'utf8').replaceAll('\r\n', '').includes('\n'), false, 'the file keeps its Windows line ends');
    assert.ok(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), 'the editor uses its dark colors');
    await page.locator('.editing').evaluate((view) => { view.scrollTop = 0; });
    await page.screenshot({ path: path.join(out, 'markdown-edit.png') });

    // Another program's change is never overwritten by an edit made on the old text.
    await page.keyboard.type(' and more');
    fs.writeFileSync(plan, '# Changed elsewhere\n');
    await page.waitForTimeout(2500);
    assert.equal(fs.readFileSync(plan, 'utf8'), '# Changed elsewhere\n');
    const answers = page.locator('.cmux-editor-banner button');
    await answers.last().click(); // keep my edits
    await until('the edits to win', () => fs.readFileSync(plan, 'utf8').includes('Added in ATC and more'));
    await page.locator('.editing p').first().click();
    await page.keyboard.type('x');
    fs.writeFileSync(plan, before);
    await answers.first().click(); // reload from disk
    await until('the file as it is now', async () => (await editor.locator('h1').textContent()) === 'The plan');
    await page.locator('.viewer-bar [aria-label="Show Preview"]').click();
    await page.waitForSelector('.markdown article h1:has-text("The plan")');
    assert.equal(fs.readFileSync(plan, 'utf8'), before, 'looking does not change the file');
  });

  await step('the viewer reloads when the file changes', async () => {
    fs.appendFileSync(plan, '\n## Added later\n');
    await page.waitForSelector('.markdown h2:has-text("Added later")', { timeout: 10000 });
  });

  await step('Vega charts are drawn, from their own text only', async () => {
    const before = fs.readFileSync(plan, 'utf8');
    const chart = (data) => '```vega-lite\n' + JSON.stringify({ data, transform: [{ calculate: 'datum.b * 2', as: 'c' }], mark: 'bar', encoding: { x: { field: 'a', type: 'nominal' }, y: { field: 'c', type: 'quantitative' } } }) + '\n```\n';
    const asked = [];
    const listen = (request) => { if (request.url().includes('chart-data')) asked.push(request.url()); };
    page.on('request', listen);
    fs.writeFileSync(plan, `# Charts\n\n${chart({ values: [{ a: 'One', b: 3 }, { a: 'Two', b: 5 }] })}\n${chart({ url: 'https://example.com/chart-data.json' })}`);
    await page.waitForSelector('.markdown .chart svg', { timeout: 20000 });
    await page.waitForSelector('.markdown .diagram-error:has-text("may not load")', { timeout: 20000 });
    assert.equal(await page.locator('.markdown .chart').count(), 1);
    assert.equal(await page.locator('.markdown .chart .mark-rect path').count(), 2, 'one bar for each value');
    assert.deepEqual(asked, [], 'a chart must not reach the network');
    await page.screenshot({ path: path.join(out, 'chart.png') });
    page.off('request', listen);
    fs.writeFileSync(plan, before);
    await page.waitForSelector('.markdown h1:has-text("The plan")');
  });

  await step('links open in the default browser, not in the app', async () => {
    const before = page.url();
    await page.locator('.markdown a:has-text("site")').click();
    await page.keyboard.press(`${MOD}+1`);
    await type('echo "see https://example.com/from-terminal now"');
    await until('the link', async () => (await screen()).includes('\nsee https://example.com/from-terminal now'));
    await clickText('https://example.com/from-terminal', MOD);
    const opened = await until('links to open', () => app.evaluate(() => global.openedUrls.length >= 2 && global.openedUrls)).catch(async (error) => {
      throw new Error(`${error.message}\nopened: ${await app.evaluate(() => global.openedUrls)}`);
    });
    assert.deepEqual(opened, ['https://example.com/docs', 'https://example.com/from-terminal']);
    assert.equal(page.url(), before);
  });

  await step('a file:// link shows a file or opens a folder, and never runs it', async () => {
    const script = path.join(repo, 'run me.cmd');
    fs.writeFileSync(script, 'echo ran');
    const link = (target, text) => `\x1b]8;;${pathToFileURL(target).href}\x07${text}\x1b]8;;\x07\r\n`;
    await page.evaluate((text) => {
      [...window.testViews.values()].find((v) => v.term && v.element.isConnected && v.element.closest('.pane.focused')).term.write(text);
    }, `\r\n${link(script, 'the-script')}${link(repo, 'the-folder')}`);
    await clickText('the-script');
    await clickText('the-folder');
    const opened = await until('both links', () => app.evaluate(() => (global.openedUrls.filter((u) => /^(shown|folder): /.test(u)).length === 2 ? global.openedUrls.slice(-2) : null)));
    assert.deepEqual(opened, [`shown: ${script}`, `folder: ${repo}`]);
    fs.rmSync(script);
  });

  await step('an absolute path with spaces opens', async () => {
    if (!isWin) return;
    await page.keyboard.press(`${MOD}+2`);
    await page.keyboard.press(`${MOD}+Shift+W`);
    await type('Resolve-Path docs/next.md | % Path');
    await until('the path', async () => (await screen()).includes('next.md\n'));
    await clickText('next.md', MOD);
    await page.waitForSelector('.markdown h1:has-text("Next page")', { timeout: 10000 });
    await page.keyboard.press(`${MOD}+1`);
  });

  await step('splits open side by side and keep their own tabs', async () => {
    await page.keyboard.press(`${MOD}+Shift+D`);
    assert.equal(await page.locator('.pane').count(), 2);
    await until('a prompt', async () => (await screen()).trim());
    await type('echo right-pane');
    await until('output', async () => (await screen()).includes('\nright-pane'));
    await page.keyboard.press(`${MOD}+Alt+ArrowLeft`);
    assert.ok((await screen()).includes('from-terminal'));
    await page.screenshot({ path: path.join(out, 'split.png') });
  });

  await step('a split zooms to fill the workspace, and back', async () => {
    assert.equal(await page.locator('.workspace.active ~ .line.link-start').count(), 1, 'the sidebar links the split terminals');
    await page.keyboard.press(`${MOD}+Shift+Enter`);
    assert.equal(await page.locator('.pane').count(), 1);
    assert.ok((await screen()).includes('from-terminal'), 'the focused pane is the one zoomed');
    await page.keyboard.press(`${MOD}+Shift+Enter`);
    assert.equal(await page.locator('.pane').count(), 2);
  });

  await step(`${MOD}+Shift+F finds text in the terminal`, async () => {
    await type('echo needle-$((40+2))');
    await until('output', async () => (await screen()).includes('\nneedle-42'));
    await page.keyboard.press(`${MOD}+Shift+F`);
    await page.keyboard.type('needle-42');
    await until('a match', async () => /^1 of 1$|^\d+ of \d+$/.test(await page.locator('#find-count').textContent()));
    await page.keyboard.press('Escape');
    assert.ok(await page.locator('#find').isHidden());
    assert.ok(await page.evaluate(() => document.activeElement.matches('.xterm-helper-textarea')), 'typing goes back to the terminal');
  });

  await step(`${MOD}+Right splits right with a new terminal, focused`, async () => {
    const before = await page.locator('.pane').count();
    await page.keyboard.press(`${MOD}+ArrowRight`);
    assert.equal(await page.locator('.pane').count(), before + 1);
    await until('a prompt', async () => (await screen()).trim());
    await type('echo fresh-terminal');
    await until('output', async () => (await screen()).includes('\nfresh-terminal'));
    if (!isMac) {
      await page.keyboard.type('one two');
      await page.keyboard.press('Alt+ArrowLeft');
      await page.keyboard.type('X');
      await until('the cursor to move by word', async () => (await screen()).includes('one Xtwo'));
      await page.keyboard.press('Control+c');
    }
    await page.keyboard.press(`${MOD}+Shift+W`);
    assert.equal(await page.locator('.pane').count(), before);
  });

  await step('a terminal clicked in the sidebar closes with Ctrl+Delete', async () => {
    const CLOSE = isMac ? 'Meta+Backspace' : 'Control+Delete';
    await page.keyboard.press(`${MOD}+Shift+T`);
    await until('a prompt', async () => (await screen()).trim());
    const before = await tabs();
    await page.locator('.line.active').click();
    await page.keyboard.press('x');
    await page.keyboard.press(CLOSE);
    assert.equal(await tabs(), before, 'after a key, it is an ordinary key again');
    await page.locator('.line.active').click();
    await page.keyboard.press(CLOSE);
    await until('the tab to close', async () => (await tabs()) === before - 1);
  });

  // Chooses from the menu a right-click opens, by labels.
  const pick = async (target, ...labels) => {
    await app.evaluate((_electron, choice) => { global.menuChoice = choice; }, labels);
    await target.click({ button: 'right' });
    await until(`"${labels.join(' > ')}" to be chosen`, () => app.evaluate(() => global.menuChoice === null));
  };
  const tabTitles = () => page.locator('.pane.focused .tab > span').allTextContents();
  const tabNamed = (name) => page.locator('.tab', { has: page.locator('span', { hasText: new RegExp(`^${name}$`) }) });

  await step('tabs can be renamed, pinned, reopened and dragged between panes', async () => {
    const press = (keys) => page.keyboard.press(keys);
    const start = await tabs();
    for (const name of ['one', 'two']) {
      await press(`${MOD}+Shift+T`);
      await until('a prompt', async () => (await screen()).trim());
      await press(`${MOD}+Alt+R`);
      await page.waitForSelector('.tab input:focus');
      await page.keyboard.type(name);
      await press('Enter');
      await until(`the tab to be "${name}"`, async () => (await tabTitles()).at(-1) === name);
    }
    await type('echo kept-text');
    await until('output', async () => (await screen()).includes('\nkept-text'));

    await pick(tabNamed('two'), 'Pin Tab');
    await until('it to go first', async () => (await tabTitles())[0] === 'two');
    await pick(tabNamed('two'), 'Unpin Tab');

    // A closed tab comes back with its name and what it showed.
    await press(`${MOD}+Shift+W`);
    await until('it to close', async () => (await tabNamed('two').count()) === 0);
    await press(`${MOD}+Alt+Shift+T`);
    await until('it to come back', async () => (await tabNamed('two').count()) === 1);
    await until('its text', async () => (await screen()).includes('\nkept-text'));

    // Dragged onto the right side of the pane, it gets a pane of its own.
    const drag = async (from, x, y) => {
      const box = await from.boundingBox();
      await page.mouse.move(box.x + 20, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(x, y, { steps: 6 });
      await page.mouse.up();
    };
    const panes = await page.locator('.pane').count();
    const body = await page.locator('.pane.focused .body').boundingBox();
    await drag(tabNamed('two'), body.x + body.width - 12, body.y + body.height / 2);
    await until('a new pane', async () => (await page.locator('.pane').count()) === panes + 1);
    assert.deepEqual(await tabTitles(), ['two']);
    assert.ok((await screen()).includes('kept-text'), 'the terminal moved, still running');
    await tabNamed('one').scrollIntoViewIfNeeded();
    const target = await tabNamed('one').boundingBox();
    await drag(tabNamed('two'), target.x + target.width - 5, target.y + 10);
    await until('the pane to go', async () => (await page.locator('.pane').count()) === panes);
    assert.deepEqual((await tabTitles()).slice(-2), ['one', 'two']);

    await pick(tabNamed('two'), 'Move Tab', 'Move Tab to New Workspace');
    await until('its own workspace', async () => (await tabTitles()).join() === 'two');
    assert.ok((await screen()).includes('kept-text'));
    await press(`${MOD}+Alt+W`);
    await until('to be back', async () => (await tabTitles()).includes('one'));
    await pick(tabNamed('one'), 'Close Tab');
    await until('the tabs to be as before', async () => (await tabs()) === start);
  });

  await step('closing a tab asks first when a command runs in it', async () => {
    const asked = () => app.evaluate(() => global.confirmed?.length ?? 0);
    const before = await asked();
    await page.keyboard.press(`${MOD}+Shift+T`);
    await until('a prompt', async () => (await screen()).trim());
    await page.waitForTimeout(500);
    const open = await tabs();
    await page.keyboard.press(`${MOD}+Shift+W`);
    await until('the idle one to close', async () => (await tabs()) === open - 1);
    assert.equal(await asked(), before, 'an idle shell closes at once');
    await page.keyboard.press(`${MOD}+Shift+T`);
    await until('a prompt', async () => (await screen()).trim());
    await type(isWin ? 'ping -n 60 127.0.0.1' : 'sleep 60');
    await page.waitForTimeout(1500);
    await page.keyboard.press(`${MOD}+Shift+W`);
    await until('the busy one to close', async () => (await tabs()) === open - 1);
    assert.equal(await asked(), before + 1);
  });

  await step('a program that prints without end can still be stopped', async () => {
    await page.keyboard.press(`${MOD}+Shift+T`);
    await until('a prompt', async () => (await screen()).trim());
    await type(isWin ? 'while ($true) { "y" * 200 }' : 'yes "$(printf %0200d 7)"');
    await page.waitForTimeout(3000);
    const began = Date.now();
    await page.keyboard.press('Control+C');
    await page.waitForTimeout(300);
    await type('echo stopped-now');
    await until('the prompt back', async () => (await screen()).includes('\nstopped-now'), 15000);
    console.log(`     stopped in ${Date.now() - began} ms`);
    await page.keyboard.press(`${MOD}+Shift+W`);
  });

  await step('back and forward retrace the tabs visited', async () => {
    await page.keyboard.press(`${MOD}+2`);
    await page.keyboard.press(`${MOD}+1`);
    await page.keyboard.press(`${MOD}+[`);
    assert.equal(await activeIndex(), 2);
    await page.keyboard.press(`${MOD}+]`);
    assert.equal(await activeIndex(), 1);
  });

  await step('the command palette renames a workspace', async () => {
    const rename = async (name) => {
      await page.keyboard.press(`${MOD}+Shift+P`);
      await page.keyboard.type('rename');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.workspace input:focus');
      await page.keyboard.type(name);
      await page.keyboard.press('Enter');
      await until('the name', async () => (await page.locator('.workspace.active b').textContent()) === name);
    };
    await rename('Tower');
    await rename('my project');
    assert.ok(await page.evaluate(() => document.activeElement.matches('.xterm-helper-textarea')), 'typing goes back to the terminal');
  });

  await step('the sidebar shows the branch, and numbers while the tab key is held', async () => {
    execFileSync('git', ['-C', repo, 'checkout', '-q', '-b', 'runway-27']);
    await until('the branch', async () => (await page.locator('.workspace.active').textContent()).includes('runway-27'));
    await page.keyboard.down(MOD);
    await page.waitForSelector('.pane.focused .tab kbd', { state: 'visible', timeout: 3000 });
    await page.keyboard.up(MOD);
    await page.waitForSelector('.pane.focused .tab kbd', { state: 'hidden', timeout: 3000 });
  });

  await step('an agent notification marks its tab', async () => {
    await page.keyboard.press(`${MOD}+Shift+T`);
    const count = await tabs();
    await until('a prompt', async () => (await screen()).trim());
    await type(isWin
      ? 'sleep 2; Write-Host "$([char]27)]777;notify;Claude;Needs you$([char]7)"'
      : "sleep 2; printf '\\033]777;notify;Claude;Needs you\\007'");
    await page.keyboard.press(`${MOD}+1`);
    await page.waitForSelector('.pane.focused .tab.unread', { timeout: 10000 });
    assert.equal(await page.locator('#bell .badge').textContent(), '1');
    // As on the Mac, the alert shows on its terminal's line in the sidebar.
    assert.equal(await page.locator('.workspace.active ~ .line.terminal .badge').count(), 1);
    await page.screenshot({ path: path.join(out, 'alert.png') });
    if (process.platform === 'win32') {
      // Page screenshots leave out the window's own buttons.
      execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size); $i.Save('${path.resolve(out, 'desktop.png')}')`]);
    }
    await page.keyboard.press(`${MOD}+${count}`);
    assert.equal(await page.locator('.tab.unread').count(), 0);
  });

  await step('an alert can wait while the next one is shown, and all can be marked read', async () => {
    // Each alert comes from a tab in the background.
    const alert = (name) => (isWin
      ? `sleep 2; Write-Host "$([char]27)]777;notify;Claude;${name}$([char]7)"`
      : `sleep 2; printf '\\033]777;notify;Claude;${name}\\007'`);
    const before = await tabs();
    for (const name of ['one', 'two']) {
      await page.keyboard.press(`${MOD}+Shift+T`);
      await until('a prompt', async () => (await screen()).trim());
      await type(alert(name));
    }
    await page.keyboard.press(`${MOD}+1`);
    const unread = () => page.locator('.pane.focused .tab.unread').count();
    await until('both alerts', async () => (await unread()) === 2);
    const active = () => page.locator('.pane.focused .tab').evaluateAll((list) => list.findIndex((tab) => tab.classList.contains('active')));
    await page.keyboard.press(`${MOD}+Shift+U`);
    assert.equal(await active(), before + 1, 'the newest comes first');
    await page.keyboard.press(`${MOD}+Alt+Shift+U`);
    assert.equal(await active(), before);
    assert.equal(await unread(), 1, 'the one left for later still waits');
    await page.keyboard.press(`${MOD}+Shift+P`);
    await page.keyboard.type('mark all as read');
    await page.keyboard.press('Enter');
    await until('no alerts', async () => (await unread()) === 0);
    await page.keyboard.press(`${MOD}+Shift+W`);
    await until('a tab to close', async () => (await tabs()) === before + 1);
    await page.locator('.pane.focused .tab').last().click();
    await page.keyboard.press(`${MOD}+Shift+W`);
    await until('the other to close', async () => (await tabs()) === before);
  });

  await step('the screen clears and keeps its history', async () => {
    await page.keyboard.press(`${MOD}+Shift+T`);
    await until('a prompt', async () => (await screen()).trim());
    await type('echo "still-in-history"');
    await until('output', async () => (await screen()).includes('\nstill-in-history'));
    await page.keyboard.press(`${MOD}+Alt+K`);
    const held = () => page.evaluate(() => {
      const id = document.querySelector('.pane.focused .tab.active').dataset.id;
      const { active } = window.testViews.get(id).term.buffer;
      const text = (from, to) => Array.from({ length: to - from }, (_, i) => active.getLine(from + i)?.translateToString(true) || '').join('\n');
      return { above: text(0, active.baseY), shown: text(active.baseY, active.length) };
    });
    await until('an empty screen', async () => { const { shown } = await held(); return shown.trim() && !shown.includes('still-in-history'); });
    assert.ok((await held()).above.includes('still-in-history'), 'scrolling up shows it');
    await page.keyboard.press(`${MOD}+Shift+W`);
  });

  await step('copy mode selects and copies with the keyboard', async () => {
    await page.keyboard.press(`${MOD}+Shift+T`);
    await until('a prompt', async () => (await screen()).trim());
    // Written so that only the output holds the words looked for.
    await type(isWin ? '"first"+"-line"; "second"+"-line"' : 'echo first""-line; echo second""-line');
    await until('output', async () => (await screen()).includes('\nsecond-line'));
    const before = await screen();
    const copied = () => app.evaluate(({ clipboard }) => clipboard.readText());
    const find = async (text) => {
      await page.keyboard.press('/');
      await page.locator('#find-input').fill(text);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
    };
    await page.keyboard.press(`${MOD}+Shift+M`);
    await page.waitForSelector('.copy-mode');
    await find('second-line');
    await page.keyboard.press('0');
    await page.keyboard.press('k');
    await page.keyboard.press('v');
    for (let i = 0; i < 4; i++) await page.keyboard.press('l');
    await page.keyboard.press('y');
    await until('it to end', async () => (await page.locator('.copy-mode').count()) === 0);
    assert.equal(await copied(), 'first');
    await page.keyboard.press(`${MOD}+Shift+M`);
    await find('second-line');
    await page.keyboard.press('k');
    await page.keyboard.press('2');
    await page.keyboard.press('Shift+Y');
    assert.equal((await copied()).replaceAll('\r', '').trim(), 'first-line\nsecond-line');
    assert.equal(await screen(), before, 'the shell got none of these keys');
    await page.keyboard.press(`${MOD}+Shift+M`);
    await page.keyboard.press('q');
    assert.equal(await page.locator('.copy-mode').count(), 0);
  });

  await step('text can be found in any terminal', async () => {
    await page.keyboard.press(`${MOD}+1`);
    await page.keyboard.press(`${MOD}+Alt+F`);
    await page.locator('#picker-input').fill('SECOND-line');
    await until('results', async () => (await page.locator('#picker-list button').count()) > 0);
    await page.screenshot({ path: path.join(out, 'search.png') });
    await page.keyboard.press('Enter');
    await until('its terminal', async () => (await screen()).includes('\nsecond-line'));
    const selected = await page.evaluate(() => window.testViews.get(document.querySelector('.pane.focused .tab.active').dataset.id).term.getSelection());
    assert.equal(selected.toLowerCase(), 'second-line');
    await page.keyboard.press(`${MOD}+Shift+W`);
  });

  await step('one workspace can have larger text', async () => {
    const size = () => page.evaluate(() => window.testViews.get(document.querySelector('.pane.focused .tab.active').dataset.id).term.options.fontSize);
    const usual = await size();
    await page.keyboard.press(`${MOD}+Alt+Shift+Equal`);
    await page.keyboard.press(`${MOD}+Alt+Shift+Equal`);
    assert.equal(await size(), usual + 2);
    await page.keyboard.press(`${MOD}+Shift+N`);
    await until('a prompt', async () => (await screen()).trim());
    assert.equal(await size(), usual, 'other workspaces keep theirs');
    await page.keyboard.press(`${MOD}+Alt+W`);
    await page.locator('.workspace', { hasText: 'my project' }).first().click();
    assert.equal(await size(), usual + 2);
    await page.keyboard.press(`${MOD}+Alt+Shift+0`);
    assert.equal(await size(), usual);
  });

  await step('shortcuts can be changed', async () => {
    const saved = () => JSON.parse(fs.readFileSync(path.join(root, 'data', 'state.json'), 'utf8')).shortcuts;
    const keysFor = (name) => page.getByRole('button', { name: `Shortcut for ${name}`, exact: true });
    const open = async () => {
      await page.keyboard.press(`${MOD}+,`);
      await page.locator('#settings summary').click();
    };
    await open();
    await keysFor('New Tab').click();
    await page.keyboard.press(`${MOD}+Shift+P`);
    assert.match(await page.locator('.setting-list > small').textContent(), /already runs/);
    await keysFor('New Tab').click();
    await page.keyboard.press(`${MOD}+V`);
    assert.match(await page.locator('.setting-list > small').textContent(), /can't be changed/);
    await keysFor('New Tab').click();
    await page.keyboard.press(`${MOD}+Alt+J`);
    await until('it to be saved', () => saved()?.['New Tab'] === 'Mod+Alt+J');
    await page.screenshot({ path: path.join(out, 'shortcuts.png') });
    await page.keyboard.press('Escape');
    const before = await tabs();
    await page.keyboard.press(`${MOD}+Shift+T`);
    assert.equal(await tabs(), before, 'the old keys do nothing');
    await page.keyboard.press(`${MOD}+Alt+J`);
    assert.equal(await tabs(), before + 1);
    await page.keyboard.press(`${MOD}+Shift+W`);
    await open();
    await page.getByRole('button', { name: 'Reset New Tab', exact: true }).click();
    await until('the usual keys', () => saved()?.['New Tab'] === undefined);
    await page.keyboard.press('Escape');
    await page.keyboard.press(`${MOD}+Shift+T`);
    assert.equal(await tabs(), before + 1);
    await page.keyboard.press(`${MOD}+Shift+W`);
  });

  await step('new panes with automatic layout fill equal columns, as on the Mac', async () => {
    await page.keyboard.press(`${MOD}+Shift+N`);
    const columns = async () => {
      const boxes = await page.locator('.pane').evaluateAll((list) => list.map((pane) => Math.round(pane.getBoundingClientRect().left)));
      return [...new Set(boxes)].sort((a, b) => a - b).map((left) => boxes.filter((x) => x === left).length);
    };
    const start = await page.locator('.workspace').count();
    for (const expected of [[1, 1], [1, 2], [1, 3], [1, 4], [2, 4]]) {
      await page.keyboard.press(`${MOD}+Alt+Shift+N`);
      assert.deepEqual(await columns(), expected);
    }
    await page.screenshot({ path: path.join(out, 'auto-layout.png') });
    await page.keyboard.press(`${MOD}+Alt+W`);
    await until('the workspace to close', async () => (await page.locator('.workspace').count()) === start - 1);
  });

  await step('Split Workspace shows two workspaces side by side', async () => {
    const before = await page.locator('.pane').count();
    const pick = async (text) => {
      await page.keyboard.press(`${MOD}+Shift+P`);
      await page.keyboard.type('split workspace');
      await page.keyboard.press('Enter');
      await page.waitForSelector('#picker-input[placeholder^="Show a workspace"]');
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
    };
    await pick('new workspace here');
    await page.waitForSelector('.split.workspaces');
    assert.equal(await page.locator('.pane').count(), before + 1);
    const rows = await page.locator('.workspace').count();
    assert.ok((await page.locator('.workspace').nth(rows - 1).getAttribute('class')).includes('active'), 'the new workspace is selected');
    await until('a prompt', async () => (await screen()).trim());
    await type('echo second-workspace');
    await until('output', async () => (await screen()).includes('\nsecond-workspace'));
    // Pressing the other side selects its workspace, and its tabs stay its own.
    await page.locator('.pane').first().locator('.body').click();
    assert.ok(!(await page.locator('.workspace').nth(rows - 1).getAttribute('class')).includes('active'));
    assert.ok(!(await screen()).includes('second-workspace'));
    await page.screenshot({ path: path.join(out, 'split-workspaces.png') });
    // Another workspace shows alone; coming back restores the split.
    await page.locator('.workspace').first().click();
    assert.equal(await page.locator('.split.workspaces').count(), 0);
    await page.locator('.workspace').nth(rows - 1).click();
    assert.equal(await page.locator('.pane').count(), before + 1);
    await page.waitForTimeout(800);
    await app.close();
    await launch();
    assert.equal(await page.locator('.split.workspaces').count(), 1, 'the split comes back after a restart');
    // Closing one side leaves the other.
    await page.keyboard.press(`${MOD}+Alt+W`);
    assert.equal(await page.locator('.split.workspaces').count(), 0);
    assert.equal(await page.locator('.workspace.active b').textContent(), 'my project');
    assert.equal(await page.locator('.pane').count(), before);
  });

  await step('a copied image pastes as a file', async () => {
    await until('a prompt', async () => (await screen()).trim());
    await app.evaluate(async ({ clipboard, ClipboardItem, nativeImage }) => {
      const png = nativeImage.createFromBitmap(Buffer.alloc(8 * 8 * 4, 200), { width: 8, height: 8 }).toPNG();
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
    });
    const pasted = (await page.evaluate(() => window.host.readClipboard())).replaceAll('"', '');
    assert.match(pasted, /atc-pasted-images.image-\d+\.png$/);
    assert.equal(fs.readFileSync(pasted).subarray(1, 4).toString(), 'PNG');
    await page.keyboard.press(`${MOD}+V`);
    await until('the path to be typed', async () => (await screen()).replace(/\s/g, '').includes('atc-pasted-images'));
    await page.keyboard.press('Control+C');
    await page.waitForTimeout(500); // the shell draws its prompt again
    await app.evaluate(({ clipboard }) => clipboard.writeText('plain words'));
    assert.equal(await page.evaluate(() => window.host.readClipboard()), 'plain words');
    if (process.platform === 'win32') {
      execFileSync('powershell.exe', ['-NoProfile', '-Command', `Set-Clipboard -LiteralPath '${pasted}'`]);
      const copied = (await page.evaluate(() => window.host.readClipboard())).replaceAll('"', '');
      assert.equal(path.basename(copied).toLowerCase(), path.basename(pasted), `a file copied in Explorer, got "${copied}"`);
    }
  });

  await step('the sidebar shows what an agent in a terminal is doing, and its subagents', async () => {
    // A process in this terminal stands in for Claude.
    await until('a prompt', async () => (await screen()).trim());
    await type(isWin
      ? '$p = Start-Process ping -ArgumentList "-n","600","127.0.0.1" -WindowStyle Hidden -PassThru; "chat-pid=$($p.Id)="'
      : 'sleep 600 & echo "chat-pid=$!="');
    const pid = Number(await until('the pid', async () => [...(await screen()).matchAll(/chat-pid=(\d+)=/g)].at(-1)?.[1]));
    const session = (status) => fs.writeFileSync(path.join(claude, 'sessions', `${pid}.json`),
      JSON.stringify({ pid, sessionId: 'chat-1', status, statusUpdatedAt: Date.now() - 65000, name: 'Fix the login bug' }));
    const subagents = path.join(claude, 'projects', 'my-project', 'chat-1', 'subagents');
    fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true });
    fs.mkdirSync(subagents, { recursive: true });
    const record = (name, meta, rows) => {
      fs.writeFileSync(path.join(subagents, `${name}.meta.json`), JSON.stringify(meta));
      fs.writeFileSync(path.join(subagents, `${name}.jsonl`), rows.map((row) => JSON.stringify({ timestamp: new Date().toISOString(), ...row })).join('\n'));
    };
    record('agent-a', { description: 'Read the auth code' }, [
      { type: 'user', message: { content: 'Find where logins are checked' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Grep', input: { pattern: 'checkLogin' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', content: 'src/auth.js:12' }] } },
    ]);
    record('agent-b', { description: 'Run the tests', finished: true }, [{ type: 'user', message: { content: 'npm test' } }]);
    session('busy');
    const agentLine = page.locator('.workspace.active ~ .line.agent');
    await until('the agent', async () => (await agentLine.count()) === 1, 15000);
    assert.equal(await agentLine.locator('.task').textContent(), 'Fix the login bug');
    assert.equal(await agentLine.locator('.status').textContent(), 'Working · 1 subagent');
    assert.match(await agentLine.locator('.time').textContent(), /^1m \d+s$/);
    assert.equal(await page.locator('#summary').textContent(), '1 working · 1 subagent');
    assert.deepEqual(await page.locator('.line.child .title').allTextContents(), ['Read the auth code', 'Run the tests']);
    await page.screenshot({ path: path.join(out, 'agents.png') });

    // The terminal a chat last got a prompt in is one key away.
    const chatTab = await page.locator('.pane.focused .tab.active').getAttribute('data-id');
    await page.keyboard.press('Enter');
    await page.keyboard.press(`${MOD}+Shift+T`);
    await page.keyboard.press(`${MOD}+Alt+B`);
    assert.equal(await page.locator('.pane.focused .tab.active').getAttribute('data-id'), chatTab);
    await page.locator('.pane.focused .tab').last().click();
    await page.keyboard.press(`${MOD}+Shift+W`);

    session('waiting');
    await until('it to need you', async () => (await agentLine.locator('.status').textContent()).startsWith('Needs you'));
    assert.equal(await page.locator('#summary').textContent(), '1 needs you · 1 subagent');

    // A subagent opens in a tab that follows its record; q closes it.
    const before = await tabs();
    await page.locator('.line.child', { hasText: 'Read the auth code' }).click();
    await page.waitForSelector('.agent-log .entry-tool');
    assert.equal(await page.locator('.agent-log .entry-tool').textContent(), '⏺ Grep checkLogin');
    assert.equal(await tabs(), before + 1);
    await page.screenshot({ path: path.join(out, 'subagent.png') });
    await page.keyboard.press('q');
    await until('the tab to close', async () => (await tabs()) === before);

    process.kill(pid);
    await until('the agent to go', async () => (await agentLine.count()) === 0, 15000);
    assert.equal(await page.locator('#summary').textContent(), 'No agents running');
  });

  await step('a workspace can carry a color', async () => {
    const active = page.locator('.workspace.active');
    assert.equal(await active.locator('.dot').count(), 0);
    await pick(active, 'Color', 'Blue');
    await until('the dot', async () => (await active.locator('.dot').count()) === 1);
    assert.equal(await active.locator('.dot').evaluate((dot) => getComputedStyle(dot).backgroundColor), 'rgb(10, 132, 255)');
  });

  await step('a workspace moves to another window and back while its shell keeps running', async () => {
    const first = page;
    const opened = async (press) => {
      const next = app.waitForEvent('window');
      await press();
      const window = await next;
      await (await window.context().newCDPSession(window)).send('Emulation.setFocusEmulationEnabled', { enabled: true });
      window.on('pageerror', (error) => { console.error('page error:', error); process.exitCode = 1; });
      await window.waitForSelector('body[data-ready]');
      return window;
    };
    const names = (window) => window.locator('.workspace b').allTextContents();
    const move = async (window, name, to) => {
      page = window;
      await until(`a window named ${to}`, () => window.evaluate(async (name) => (await window.host.otherWindows()).some((w) => w.name.startsWith(name)), to));
      await app.evaluate((_electron, choice) => { global.menuChoice = choice; }, ['Move Workspace to Window', to]);
      await window.locator('.workspace', { hasText: name }).click({ button: 'right' });
    };
    const before = await names(first);
    // A click on the open workspace would collapse it.
    await first.locator('.workspace:not(.active)', { hasText: 'my project' }).click({ timeout: 500 }).catch(() => {});
    await first.keyboard.press(`${MOD}+Shift+T`);
    await until('a prompt', async () => (await screen()).trim());
    await type(isWin ? '$kept = 40+2; "set-$kept"' : 'kept=$((40+2)); echo "set-$kept"');
    await until('the variable', async () => (await screen()).includes('set-42'));

    const second = await opened(() => first.keyboard.press(`${MOD}+Alt+N`));
    assert.deepEqual(await names(second), ['Home']);
    page = second;
    await until('a prompt', async () => (await screen()).trim());
    page = first;
    await move(first, 'my project', 'Home');
    await until('it to arrive', async () => (await names(second)).includes('my project'));
    assert.deepEqual(await names(first), before.filter((name) => name !== 'my project'));
    page = second;
    await until('what it showed', async () => (await screen()).includes('set-42'));
    await type('echo "still-$kept"');
    await until('the same shell to answer', async () => (await screen()).includes('still-42'));
    await second.screenshot({ path: path.join(out, 'second-window.png') });

    await move(second, 'my project', 'Home');
    await until('it to come back', async () => (await names(first)).includes('my project'));
    page = first;
    await until('what it showed', async () => (await screen()).includes('still-42'));
    await type('echo "back-$kept"');
    await until('the same shell to answer', async () => (await screen()).includes('back-42'));
    assert.deepEqual(await names(first), before);
    await first.keyboard.press(`${MOD}+Shift+W`);

    // Closing one of two windows drops its workspaces; the other stays.
    const gone = second.waitForEvent('close');
    await second.evaluate(() => window.host.closeWindow());
    await gone;
    assert.equal(app.windows().length, 1);
    await until('it to be forgotten', () => JSON.parse(fs.readFileSync(path.join(root, 'data', 'state.json'), 'utf8')).windows.length === 1);
  });

  await step('workspaces can be pinned, grouped, picked together, moved and dragged', async () => {
    const names = () => page.locator('.workspace b').allTextContents();
    const choose = async (row, ...labels) => {
      await app.evaluate((_electron, choice) => { global.menuChoice = choice; }, labels);
      await row.click({ button: 'right' });
      await until(`"${labels.join(' > ')}" to be chosen`, () => app.evaluate(() => global.menuChoice === null));
    };
    const row = (name) => page.locator('.workspace', { has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });
    assert.deepEqual(await names(), ['Home', 'my project']);
    await choose(row('my project'), 'Pin');
    await until('it to go first', async () => (await names())[0] === 'my project');
    assert.equal(await row('my project').locator('.pin').count(), 1);
    await choose(row('my project'), 'Unpin');
    await choose(row('my project'), 'Move', 'Move Down');
    await until('it to move down', async () => (await names())[1] === 'my project');

    // Ctrl-click picks a second workspace; the menu then groups both.
    await row('Home').click({ modifiers: [isMac ? 'Meta' : 'Control'] });
    assert.equal(await page.locator('.workspace.multi').count(), 2);
    await choose(row('Home'), 'New Group from 2 Workspaces');
    await until('the group', async () => (await page.locator('.group b').textContent()) === 'New Group');
    assert.equal(await page.locator('.workspace').count(), 2);
    await page.locator('.group .chevron').click();
    assert.equal(await page.locator('.workspace').count(), 0, 'a collapsed group hides its workspaces');
    await page.keyboard.press(`${MOD}+Alt+G`);
    await until('the group to open', async () => (await page.locator('.workspace').count()) === 2);
    await choose(page.locator('.group'), 'Ungroup');
    await until('the group to go', async () => (await page.locator('.group').count()) === 0);

    // Dragging one workspace below the other.
    const [first, second] = await names();
    await row(first).dragTo(row(second), { targetPosition: { x: 20, y: 30 } });
    await until('the order to change', async () => (await names()).join() === [second, first].join());
    // Alt+1 (Ctrl+1 on the Mac) follows the list.
    await page.keyboard.press(`${SPACE}+1`);
    assert.equal(await page.locator('.workspace.active b').textContent(), second);
    await choose(row('my project'), 'New Group with This');
    await until('the group', async () => (await page.locator('.group').count()) === 1);
  });

  await step('workspaces come back after a restart', async () => {
    // A stand-in for the claude command says how it was started.
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, isWin ? 'claude.cmd' : 'claude'), isWin ? '@echo resumed: %*\r\n' : '#!/bin/sh\necho "resumed: $*"\n', { mode: 0o755 });
    await until('a prompt', async () => (await screen()).trim());
    await type(isWin
      ? '$p = Start-Process ping -ArgumentList "-n","600","127.0.0.1" -WindowStyle Hidden -PassThru; "later-pid=$($p.Id)="'
      : 'sleep 600 & echo "later-pid=$!="');
    const chatPid = Number(await until('the pid', async () => [...(await screen()).matchAll(/later-pid=(\d+)=/g)].at(-1)?.[1]));
    fs.writeFileSync(path.join(claude, 'sessions', `${chatPid}.json`), JSON.stringify(
      { pid: chatPid, sessionId: 'chat-2', status: 'idle', statusUpdatedAt: Date.now(), promptedAt: Date.now(), cwd: repo, name: 'Write the docs' }));
    await until('the chat', async () => (await page.locator('.line.agent').count()) === 1, 15000);
    const before = await page.evaluate(() => [...document.querySelectorAll('.workspace b, .pane')].length);
    await page.waitForTimeout(800);
    await app.close();
    assert.ok(fs.readdirSync(path.join(root, 'data', 'history')).length > 0, 'what the terminals showed is saved');
    try { process.kill(chatPid); } catch { /* gone with its terminal */ }
    env[Object.keys(env).find((name) => name.toUpperCase() === 'PATH')] = `${bin}${path.delimiter}${process.env.PATH}`;
    if (!isWin) {
      // A login shell sorts PATH its own way, which would find the real claude.
      Object.assign(env, { SHELL: '/bin/zsh', ZDOTDIR: bin });
      fs.writeFileSync(path.join(bin, '.zshrc'), `PATH="${bin}:$PATH"\n`);
    }
    await launch();
    await until('the chat to be resumed', async () => /resumed: (--settings .*claude-hooks\.json"? )?--resume chat-2/.test((await screen()).replace(/\s*\n/g, '')));
    assert.match(await screen(), /later-pid=\d+=/, 'the terminal shows what it showed before');
    assert.equal(await page.locator('.workspace .dot').count(), 1, 'colors come back too');
    assert.equal(await page.locator('.workspace.active b').textContent(), 'my project');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.workspace b, .pane')].length), before);
    assert.equal(await page.locator('.group b').textContent(), 'New Group', 'groups come back too');
    await until('a prompt', async () => (await screen()).trim());
    await type('git rev-parse --show-prefix; echo "in-repo"');
    await until('output', async () => (await screen()).includes('\nin-repo'));
    assert.ok(!(await screen()).includes('not a git repository'));
  });

  await step('Settings chooses the shell, and is kept', async () => {
    const saved = () => JSON.parse(fs.readFileSync(path.join(root, 'data', 'state.json'), 'utf8'));
    await page.keyboard.press(`${MOD}+,`);
    await page.waitForSelector('#settings[open]');
    await page.locator('#settings [aria-label="Shell"]').selectOption({ label: 'Other…' });
    const command = page.locator('#settings [aria-label="Shell command"]');
    await command.fill(isWin ? 'cmd.exe /k "echo from settings"' : '/bin/sh -c "echo from settings; exec /bin/sh"');
    await command.press('Tab');
    await until('the shell to be saved', () => saved().shell?.args.at(-1).startsWith('echo from settings'));
    await page.locator('#settings [aria-label="Ask before quitting"]').uncheck();
    await until('the choice to be saved', () => saved().confirmQuit === false);
    await page.screenshot({ path: path.join(out, 'settings.png') });
    await page.locator('#settings footer button').click();
    await page.keyboard.press(`${MOD}+Shift+T`);
    await until('the chosen shell', async () => (await screen()).includes('from settings'));
    await page.keyboard.press(`${MOD}+,`);
    await page.locator('#settings [aria-label="Shell"]').selectOption({ label: 'Automatic' });
    await until('the usual shell', () => saved().shell === null);
    await page.keyboard.press('Escape');
    await page.keyboard.press(`${MOD}+Shift+W`);
  });

  await step('every window comes back after quitting', async () => {
    const next = app.waitForEvent('window');
    await page.keyboard.press(`${MOD}+Alt+N`);
    await (await next).waitForSelector('body[data-ready]');
    await page.waitForTimeout(800);
    await app.evaluate(() => { global.confirmed = []; });
    await app.close();
    await launch();
    await until('both windows', () => app.windows().length === 2);
    const shown = await Promise.all(app.windows().map(async (window) => {
      await window.waitForSelector('body[data-ready]');
      return window.locator('.workspace b').allTextContents();
    }));
    assert.deepEqual(shown.map((list) => list.includes('my project')).sort(), [false, true]);
  });
  await app.close();
  env.ATC_DATA = path.join(root, 'data 2');
  await launch();
  const tools = { MOD, isWin, out, root, claude, step, until, type, screen, tabs, locateText, clickText, launch, data: () => env.ATC_DATA, get app() { return app; }, get page() { return page; } };
  await testPanels(tools);
  await testCommands(tools);
  console.log('all passed');
} finally {
  await app?.close().catch(() => {});
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch (error) { console.warn(error.message); }
}
