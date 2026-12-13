// Runs the real sidebar in its real runtime with made-up workspaces, clicks
// rows and reads back what is shown: node kunal/sidebars/test/sidebar.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (path) => fs.readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const nodes = new Map();
const calls = [];
const copied = [];
let root;
let clock = 1000;
const context = vm.createContext({
  __host_applyOps(json) {
    for (const op of JSON.parse(json)) {
      if (op.op === 'create') nodes.set(op.id, { id: op.id, type: op.type, props: {}, children: [] });
      else if (op.op === 'update') nodes.get(op.id).props[op.key] = op.value;
      else if (op.op === 'children') nodes.get(op.id).children = op.children;
      else if (op.op === 'append') nodes.get(op.id).children.push(op.child);
      else if (op.op === 'remove') nodes.delete(op.id);
      else if (op.op === 'root') root = op.id;
      else throw new Error(`Unknown op ${op.op}`);
    }
  },
  __host_action(json) { calls.push(JSON.parse(json)); },
  __host_log: console.log,
  __host_clipboardWrite: (text) => { copied.push(text); return true; },
});
vm.runInContext(read('Packages/macOS/CmuxSwiftRenderUI/Sources/CmuxSwiftRenderUI/Resources/SidebarRuntime.js'), context);
context.clockNow = () => clock;
vm.runInContext('Date.now = () => clockNow()', context);

const agent = (panelId, status, children = []) => ({ id: `a${panelId}`, panelId, status, name: 'claude', children });
const workspaces = (selected) => [
  { id: 'w1', title: 'Tower', directory: '/Users/me/tower', selected: selected === 'w1',
    tabs: [{ id: 't1', surfaceId: 's1', title: 'Fix login' }, { id: 't2', surfaceId: 's2', title: 'Write docs' }, { id: 't3', surfaceId: 's3', title: 'Plan trip' }],
    agents: [agent('t1', 'working', [{ id: 'c1', label: 'Read the code', running: true }]), agent('t2', 'idle'), agent('t3', 'idle', [{ id: 'c2', label: 'Find flights', running: true }])] },
  { id: 'w2', title: 'Hangar', directory: '/Users/me/hangar', selected: selected === 'w2', tabs: [{ id: 't4', surfaceId: 's4', title: 'zsh' }], agents: [] },
];
const set = (key, value) => context.__setData(key, JSON.stringify(value));
set('groups', []); set('clock', { epoch: 5000 }); set('selectedId', 'w1'); set('workspaces', workspaces('w1'));
vm.runInContext(read('kunal/sidebars/atc.js'), context);

const walk = (id = root, path = []) => {
  const node = nodes.get(id);
  if (!node || node.type === 'contextMenu') return [];
  return [{ node, path }, ...node.children.flatMap((child) => walk(child, [...path, node]))];
};
const shown = () => walk().filter(({ node }) => node.type === 'text').map(({ node }) => node.props.text);
const find = (text) => walk().find(({ node }) => node.props.text === text);
/** Clicks the innermost clickable view holding `text`, as the app does. */
const click = (text) => {
  const { node, path } = find(text);
  const target = [node, ...path.toReversed()].find((n) => n.props.tappable);
  clock += 2000;
  context.__dispatch(target.id, 'tap', '{}');
};
const robots = () => walk().filter(({ node }) => node.type === 'roundedRectangle').map(({ node }) => node.props.stroke);

const GREEN = '#32D74B'; const ORANGE = '#FF9F0A'; const RED = '#FF453A';
assert.deepEqual(robots(), [ORANGE, GREEN, ORANGE], 'working, done, and still working through its own subagent');
assert.ok(shown().includes('2 working · 1 done · 2 subagents'), shown()[0]);
const asking = workspaces('w1');
asking[0].agents[0].status = 'needs_input';
set('workspaces', asking);
assert.deepEqual(robots(), [RED, GREEN, ORANGE], 'only a question is red');
assert.ok(shown().includes('1 needs you · 1 working · 1 done · 2 subagents'), shown()[0]);
set('workspaces', workspaces('w1'));
assert.ok(shown().includes('Read the code'));

click('Tower');
assert.deepEqual(robots(), [], 'clicking the current workspace folds it');
assert.ok(!shown().includes('Read the code') && shown().includes('Tower'));
click('Tower');
assert.equal(robots().length, 3, 'clicking again unfolds it');

click('Hangar');
set('selectedId', 'w2'); set('workspaces', workspaces('w2'));
assert.equal(robots().length, 3, 'going elsewhere leaves it open');
click('Tower');
assert.equal(robots().length, 3, 'coming back only switches');

// The arrow folds without switching.
const arrow = walk().find(({ node, path }) => node.props.systemName === 'chevron.right' && path.at(-1).children.includes(find('Tower').node.id)).node;
context.__dispatch(arrow.id, 'tap', '{}');
assert.equal(robots().length, 0, 'the arrow folds');
assert.equal(arrow.props.rotation, 0);
context.__dispatch(arrow.id, 'tap', '{}');

// A subagent opens in a tab of its own, and only once.
calls.length = 0;
click('Read the code');
const opened = calls.filter((call) => JSON.stringify(call).includes('surface.create'));
assert.equal(opened.length, 1);
assert.ok(JSON.stringify(opened).includes("atc-agent\\\" 'at1' 'Read the code' "), JSON.stringify(opened));
const withViewer = workspaces('w1');
withViewer[0].tabs.push({ id: 't9', surfaceId: 's9', title: '↳ Read the code', focused: true });
set('workspaces', withViewer);
assert.ok(!shown().includes('↳ Read the code'), 'the viewer is not listed as a terminal');
calls.length = 0;
click('Read the code');
assert.ok(JSON.stringify(calls).includes('s9') && !JSON.stringify(calls).includes('surface.create'), 'clicking again goes back to it');

// Right-clicking a workspace offers its full path, not the shortened one shown.
const { path: above } = find('Hangar');
const menu = above.toReversed().flatMap((n) => n.children.map((id) => nodes.get(id))).find((n) => n.type === 'contextMenu');
const copy = menu.children.map((id) => nodes.get(id)).find((n) => n.props.text === 'Copy Path');
context.__dispatch(copy.id, 'tap', '{}');
assert.deepEqual(copied, ['/Users/me/hangar']);

// Split Workspace acts on the workspace clicked, and the split's numbers show.
const split = menu.children.map((id) => nodes.get(id)).find((n) => n.props.text === 'Split Workspace');
calls.length = 0;
context.__dispatch(split.id, 'tap', '{}');
assert.ok(JSON.stringify(calls).includes('"split"') && JSON.stringify(calls).includes('w2'));
assert.ok(!shown().includes('1') && !shown().includes('2'));
set('workspaces', workspaces('w1').map((w, i) => ({ ...w, split: i + 1 })));
assert.equal(shown()[shown().indexOf('Tower') - 1], '1');
assert.equal(shown()[shown().indexOf('Hangar') - 1], '2');

// An alert is numbered on its terminal, and on the workspace only when the
// terminal isn't listed.
const badgesBeside = (text) => {
  const { path } = find(text);
  const row = path.findLast((n) => n.props.tappable);
  return walk(row.id).filter(({ node }) => node.type === 'text' && /^\d+$/.test(node.props.text)).map(({ node }) => node.props.text);
};
const alerted = workspaces('w1');
alerted[0].unread = 2; // a finished turn and the reminder about it
alerted[0].tabs[1].hasUnread = true;
alerted[1].unread = 1;
set('workspaces', alerted);
assert.deepEqual([badgesBeside('Tower'), badgesBeside('Fix login'), badgesBeside('Write docs')], [[], [], ['1']]);
assert.deepEqual(badgesBeside('Hangar'), ['1'], 'a lone shell has no line of its own');
click('Tower');
assert.deepEqual(badgesBeside('Tower'), ['1'], 'folding moves it to the workspace');
click('Tower');
assert.deepEqual([badgesBeside('Tower'), badgesBeside('Write docs')], [[], ['1']]);
set('workspaces', workspaces('w1'));
assert.deepEqual(badgesBeside('Write docs'), []);
console.log('ok - robot colors, alerts, totals, folding, copying a path, opening subagents, and split numbers');
