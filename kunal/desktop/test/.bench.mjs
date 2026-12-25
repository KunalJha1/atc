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
import { testCommands } from '/Users/kunaljha/atc-verify/kunal/desktop/test/commands.mjs';
import { testPanels } from '/Users/kunaljha/atc-verify/kunal/desktop/test/panels.mjs';

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const MOD = isMac ? 'Meta' : 'Control';
const SPACE = isMac ? 'Control' : 'Alt';
const out = '/private/tmp/claude-501/s/547200707079/scratchpad/out';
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
  app = await electron.launch({ ...(executablePath ? { executablePath } : { args: ['/private/tmp/claude-501/s/547200707079/scratchpad/hidden'] }), env, colorScheme: null });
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

const bin = path.join(root, 'bin'); fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, '.zshrc'), `PROMPT='%% '\n`); Object.assign(env, { SHELL: '/bin/zsh', ZDOTDIR: bin });
const cpu = async (ms) => {
  const read = () => Object.fromEntries(execFileSync('ps', ['-A', '-o', 'pid=,ppid=,time=,rss=,command=']).toString().split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/)).filter(Boolean)
    .map((m) => [m[1], { ppid: m[2], t: m[3].split(':').reduce((a, b) => a * 60 + Number(b), 0), rss: m[4] / 1024, c: m[5] }]));
  const top = String(app.process().pid);
  const a = read(); await new Promise((r) => setTimeout(r, ms)); const b = read();
  const out = {};
  for (const [pid, p] of Object.entries(b)) if ((pid === top || p.ppid === top) && /Electron/.test(p.c)) {
    const kind = p.c.match(/--type=([\w-]+)/)?.[1] || 'main';
    out[kind] = { cpu: `${(((out[kind]?.n || 0) + p.t - (a[pid]?.t || 0)) / ms * 1e5).toFixed(2)}%`, mb: Math.round((out[kind]?.mb || 0) + p.rss) };
  }
  return JSON.stringify(out);
};
try {
  const starts = [];
  for (let i = 0; i < 5; i++) { const t = Date.now(); await launch(); starts.push(Date.now() - t); if (i < 4) await app.close(); }
  console.log('start ms', starts.join(' '));
  for (let i = 0; i < 9; i++) { const d = path.join(root, `p${i}`); fs.mkdirSync(d); execFileSync('git', ['init', '-q', d]); await page.evaluate((x) => 0, d); await page.keyboard.press(`${MOD}+Shift+T`); }
  await page.waitForTimeout(4000);
  console.log('idle, 10 terminals     ', await cpu(15000));
  const all = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command=']).toString().split('\n').map((l) => l.trim().split(/\s+/));
  const shells = all.filter((p) => p[1] === String(app.process().pid) && /zsh/.test(p[2])).map((p) => Number(p[0]));
  console.log('shells', shells.length);
  fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true });
  shells.forEach((pid, i) => {
    fs.writeFileSync(path.join(claude, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: `s-${i}`, status: i % 2 ? 'busy' : 'idle', statusUpdatedAt: Date.now(), promptedAt: Date.now(), cwd: repo, name: `Chat ${i}` }));
    const dir = path.join(claude, 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'), `s-${i}`, 'subagents'); fs.mkdirSync(dir, { recursive: true });
    for (let n = 0; n < 150; n++) {
      fs.writeFileSync(path.join(dir, `agent-${n}.meta.json`), JSON.stringify({ description: `Agent ${n}`, finished: n > 2, prompt: 'x'.repeat(3000) }));
      const f = path.join(dir, `agent-${n}.jsonl`); fs.writeFileSync(f, `{"timestamp":"${new Date().toISOString()}"}\n`);
      if (n > 2) { const t = new Date(Date.now() - (n < 60 ? 300000 : 7200000)); fs.utimesSync(f, t, t); }
    }
  });
  await page.waitForTimeout(3000);
  console.log('agents listed', await page.evaluate(() => document.querySelectorAll('.line.agent').length));
  console.log('10 chats, 1500 subagents', await cpu(15000));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable'); await cdp.send('Profiler.start'); await page.waitForTimeout(8000);
  const { profile } = await cdp.send('Profiler.stop');
  const self = new Map(); const dt = profile.timeDeltas; const names = new Map(profile.nodes.map((n) => [n.id, `${n.callFrame.functionName || '(anon)'}`]));
  profile.samples.forEach((id, i) => self.set(names.get(id), (self.get(names.get(id)) || 0) + dt[i] / 1000));
  console.log('renderer self ms in 8 s', JSON.stringify([...self].sort((x, y) => y[1] - x[1]).slice(0, 9).map(([n, v]) => `${n} ${v.toFixed(0)}`)));
  const big = path.join(root, 'big.txt'); fs.writeFileSync(big, 'The quick brown fox jumps over the lazy dog 0123456789\n'.repeat(900000));
  for (let i = 0; i < 3; i++) { const t = Date.now(); await type(`cat ${big}; echo fin''ished-${i}`); await until('the end', async () => (await screen()).includes(`finished-${i}`), 120000); const ms = Date.now() - t; console.log('50 MB of text ms', ms); }
  await page.waitForTimeout(3000);
  console.log('after                  ', await cpu(5000));
} finally {
  await app?.close().catch(() => {});
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch (error) { console.warn(error.message); }
}
