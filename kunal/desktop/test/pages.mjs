// What you do with a web page to tell an agent about it: design mode, React
// Grab, focus mode, and the page's zoom and tools.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

export async function testPages(t, { cmux, json, site }) {
  const { MOD, out, step, until } = t;
  /** Runs `work` in the main process with the page at `address`. */
  const inMain = (work, ...given) => t.app.evaluate(({ webContents, clipboard }, [code, args]) => {
    const page = webContents.getAllWebContents().find((each) => each.getType() === 'webview' && /\/design/.test(each.getURL()));
    // eslint-disable-next-line no-new-func
    return new Function('page', 'clipboard', 'args', `return (${code})(page, clipboard, ...args)`)(page, clipboard, args);
  }, [String(work), given]);
  const click = (x, y) => inMain((page, _clipboard, left, top) => { for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) page.sendInputEvent({ type, x: left, y: top, button: 'left', clickCount: 1 }); }, x, y);
  const middle = async (surface, selector) => { const box = JSON.parse(await cmux('browser', surface, 'eval', `(({ x, y, width, height }) => ({ x: Math.round(x + width / 2), y: Math.round(y + height / 2) }))(document.querySelector('${selector}').getBoundingClientRect())`)); return [box.x, box.y]; };
  const open = async (address) => { const { surface_ref: surface } = await json('browser', 'open', address, '--focus', 'true'); await cmux('browser', surface, 'wait', '--load-state', 'complete'); return surface; };

  await step('design mode copies what you pick for an agent', async () => {
    const surface = await open(`${site}/design?key=private`);
    assert.equal(await cmux('browser', surface, 'design-mode'), 'off');
    await t.page.locator('.pane.focused [aria-label="Design mode"]').click();
    await t.page.locator('.design-bar').waitFor();
    assert.equal(await t.page.locator('.design-copy').isDisabled(), true);
    await click(...await middle(surface, '#buy'));
    await until('what was picked', async () => (await t.page.locator('.design-pick').allTextContents()).join() === 'button×');
    assert.equal(await cmux('browser', surface, 'eval', 'String(window.bought)'), 'undefined', 'the page did not get the click');
    await click(...await middle(surface, '#far'));
    await until('both', async () => (await t.page.locator('.design-pick').count()) === 2);
    await t.page.getByRole('button', { name: 'Draw a capture area' }).click();
    const [x, y] = await middle(surface, 'h1');
    await inMain((page, _clipboard, left, top) => {
      const send = (type, dx, dy) => page.sendInputEvent({ type, x: left + dx, y: top + dy, button: 'left', modifiers: ['leftButtonDown'], clickCount: 1 });
      send('mouseDown', -40, -10);
      for (let i = -40; i <= 40; i += 8) send('mouseMove', i, 12);
      send('mouseUp', 40, 12);
    }, x, y);
    await until('the drawing', async () => (await t.page.locator('.design-pick').allTextContents()).includes('drawing×'));
    await t.page.getByLabel('Describe the change').fill('Make it green');
    await t.page.screenshot({ path: path.join(out, 'design-mode.png') });
    await t.page.locator('.design-copy').click();
    const text = await until('the copy', async () => { const copied = await inMain((_page, clipboard) => clipboard.readText()); return copied.startsWith('Make it green') && copied; });
    assert.match(text, /\nPage: http:\/\/127\.0\.0\.1:\d+\/%3Credacted%3E\?key=%3Credacted%3E\n/, 'nothing private of the address');
    const files = text.split('\n').filter((line) => line.endsWith('.png'));
    assert.equal(files.length, 3);
    for (const file of files) assert.ok(fs.statSync(file).size > 200, file);
    const details = JSON.parse(fs.readFileSync(/Details: (.*)$/m.exec(text)[1], 'utf8'));
    assert.deepEqual(details.selections.map(({ selector }) => selector.slice(0, 11)), ['#buy', '#far', '@annotation']);
    assert.equal(details.selections[0].screenshot_path, files[0]);
    fs.copyFileSync(files[2], path.join(out, 'design-drawing.png'));
    fs.rmSync(path.dirname(files[0]), { recursive: true });
    assert.match(await cmux('browser', surface, 'design-mode', 'status'), /^on, 3 picked$/);
    await t.page.locator('.design-pick button').first().click();
    await until('one to go', async () => (await t.page.locator('.design-pick').count()) === 2);
    // It stays on for the next page.
    await cmux('browser', surface, 'goto', `${site}/design?second`);
    await until('nothing picked there', async () => (await t.page.locator('.design-pick').count()) === 0);
    await t.page.getByRole('button', { name: 'Select elements' }).click();
    await click(...await middle(surface, '#buy'));
    await until('to pick there', async () => (await t.page.locator('.design-pick').count()) === 1);
    await cmux('browser', surface, 'design-mode', 'disable');
    await until('the bar to go', async () => (await t.page.locator('.design-bar').count()) === 0);
    await click(...await middle(surface, '#buy'));
    await until('the page to get the click', async () => (await cmux('browser', surface, 'eval', 'String(window.bought)')) === 'true');
    await cmux('close-surface', '--surface', surface);
  });

  await step('focus mode gives a page every key', async () => {
    const surface = await open(`${site}/design`);
    await cmux('browser', surface, 'eval', 'window.keys = []; addEventListener("keydown", (event) => window.keys.push(event.key)); 1');
    const press = (keyCode, ...modifiers) => inMain((page, _clipboard, code, held) => { for (const type of ['keyDown', 'keyUp']) page.sendInputEvent({ type, keyCode: code, modifiers: held }); }, keyCode, modifiers);
    const held = MOD === 'Meta' ? 'meta' : 'control';
    const keys = () => cmux('browser', surface, 'eval', 'window.keys.filter((key) => key.length === 1 || key === "Escape").join()');
    const tabs = await t.page.locator('.tab').count();
    assert.equal(await cmux('browser', surface, 'focus-mode', 'enter'), 'on');
    await t.page.locator('.web-focus').waitFor();
    await press('l', held);
    await until('the page to get it', async () => (await keys()).toLowerCase() === 'l');
    await press('Escape');
    await until('a first Escape', async () => (await keys()).endsWith('Escape'));
    await press('Escape');
    await t.page.locator('.web-focus').waitFor({ state: 'hidden' });
    await press('l', held);
    await until('the address bar', () => t.page.evaluate(() => document.activeElement.className === 'address'));
    assert.equal((await keys()).toLowerCase(), 'l,escape');
    assert.equal(await t.page.locator('.tab').count(), tabs);

    assert.equal(await cmux('browser', surface, 'zoom', '1.5'), '1.5');
    assert.equal(await inMain((page) => Math.round(page.getZoomFactor() * 10)), 15);
    assert.equal(await cmux('browser', surface, 'zoom', 'reset'), '1');
    assert.equal(await cmux('browser', surface, 'zoom', 'in'), '1.2');
    await assert.rejects(cmux('browser', surface, 'zoom', 'huge'), /Usage/);
    await assert.rejects(cmux('browser', 'history', 'clear'), /--force/);
    await cmux('browser', 'history', 'clear', '--force');
    assert.equal(await t.page.evaluate(() => localStorage.visited), undefined);
    await cmux('close-surface', '--surface', surface);
  });

  await step('React Grab sends what you grab to the terminal', async () => {
    const surface = await open(`${site}/design`);
    const { caller } = await json('identify');
    await cmux('browser', surface, 'react-grab', 'toggle', '--return-to', caller.surface_ref);
    await until('React Grab', async () => (await cmux('browser', surface, 'eval', 'String(Boolean(window.__REACT_GRAB__?.isActive()))')) === 'true');
    // What a page says by itself reaches no terminal without the token, which goes with the first copy.
    await cmux('browser', surface, 'eval', 'window.postMessage({ atcReactGrab: true, type: "copy", content: "grab\\u200bbed-button" }, "*"); window.postMessage({ atcReactGrab: true, type: "copy", content: "not-this" }, "*"); 1');
    await until('it in the terminal', async () => (await cmux('read-screen', '--surface', caller.surface_ref)).includes('grabbed-button'));
    assert.doesNotMatch(await cmux('read-screen', '--surface', caller.surface_ref), /not-this/);
    await cmux('send-key', '--surface', caller.surface_ref, 'ctrl+c');
    await cmux('close-surface', '--surface', surface);
  });
}
