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

// A split's workspaces are one block in the list: linked at the same
// level, they move together, and the app's own order follows.
const field = (id, split) => ({ id, title: id.toUpperCase(), directory: `/Users/me/${id}`, split, tabs: [], agents: [] });
const listed = () => shown().filter((text) => /^[A-E]$/.test(text)).join('');
const list = () => walk().find(({ node }) => node.type === 'reorderable').node;
const ordersSent = () => calls.filter((call) => call.method === 'workspace.reorder_many').map((call) => JSON.parse(call.params.workspace_ids).join(''));
const move = (id, index, side = 'above') => context.__dispatch(list().id, 'move', JSON.stringify({ id, index, side, block: false }));
const links = () => walk().filter(({ node }) => node.type === 'rectangle' && node.props.fill === '#8E8E93').length;
calls.length = 0;
set('workspaces', ['a', 'b', 'c', 'd'].map((id) => field(id)));
assert.equal(links(), 0);
assert.deepEqual(ordersSent(), [], 'nothing moves without a split');
const apart = [field('a'), field('b', 2), field('c'), field('d', 1)];
set('workspaces', apart);
assert.equal(listed(), 'ACDB', 'the second goes under the first, wherever it was');
assert.ok(links() > 0);
const indent = (text) => find(text).path.reduce((sum, n) => sum + (n.props.marginLeading ?? 0) + (n.props.paddingLeading ?? 0), 0);
assert.equal(indent('D'), indent('A'));
assert.equal(indent('B'), indent('A'), 'neither is nested');
assert.deepEqual(JSON.parse(list().props.itemKeys), ['a', 'c', 'd'], 'nothing can be dropped between them');
assert.deepEqual(ordersSent(), ['acdb']);
set('workspaces', apart.map((w) => ({ ...w, branch: 'main' })));
assert.deepEqual(ordersSent(), ['acdb'], 'asked for only once');
const together = [field('a'), field('c'), field('d', 1), field('b', 2)];
set('workspaces', together);
assert.equal(listed(), 'ACDB');

calls.length = 0;
move('d', 0);
assert.deepEqual(ordersSent(), ['dbac'], 'dragging moves both');
assert.equal(listed(), 'DBAC');
set('workspaces', [field('d', 1), field('b', 2), field('a'), field('c')]);
calls.length = 0;
move('a', 0);
assert.deepEqual(calls.map((call) => call.params), [{ workspace_id: 'a', index: '0' }], 'another workspace lands before the pair');
set('workspaces', [field('a'), field('d', 1), field('b', 2), field('c')]);

const menuOf = (text) => find(text).path.toReversed().flatMap((n) => n.children.map((id) => nodes.get(id))).find((n) => n.type === 'contextMenu');
const choose = (text, item) => {
  const all = (n) => [n, ...n.children.flatMap((id) => all(nodes.get(id)))];
  context.__dispatch(all(menuOf(text)).find((n) => n.props.text === item).id, 'tap', '{}');
};
calls.length = 0;
choose('B', 'Move Down');
assert.deepEqual(ordersSent(), ['acdb'], 'the menu moves both too');
set('workspaces', together);
calls.length = 0;
choose('B', 'Move Up');
assert.deepEqual(ordersSent(), ['adbc']);
set('workspaces', [field('a'), field('d', 1), field('b', 2), field('c')]);

// A split row offers to end the split, keeping the workspace clicked shown.
const items = (text) => {
  const all = (n) => [n, ...n.children.flatMap((id) => all(nodes.get(id)))];
  return all(menuOf(text)).map((n) => n.props.text).filter(Boolean);
};
assert.ok(!items('A').includes('Unsplit Workspace'), 'a lone workspace has nothing to unsplit');
calls.length = 0;
choose('B', 'Unsplit Workspace');
assert.deepEqual(calls.map((call) => call.params), [{ action: 'show_only', workspace_id: 'b' }]);

// Ending the split drops the link and leaves them where they are.
calls.length = 0;
set('workspaces', [field('a'), field('d'), field('b'), field('c')]);
assert.equal(listed(), 'ADBC');
assert.equal(links(), 0);
// A pinned workspace stays with the pinned ones, and a group keeps its own.
set('workspaces', [{ ...field('a', 2), pinned: true }, field('b'), field('c', 1)]);
assert.equal(listed(), 'ABC');
assert.equal(links(), 0);
assert.deepEqual(ordersSent(), []);

// Two terminals side by side in one workspace are linked the same way, and
// listed together: the one each pane shows, even with another tab between.
const pane = (id, title, paneIndex, shown) => ({ id, surfaceId: 's' + id, title, pane: paneIndex, shown });
const lineOrder = () => shown().filter((text) => ['Left', 'Hidden', 'Right', 'Sub'].includes(text)).join(' ');
const sideBySide = (panes) => [{ id: 'p', title: 'Panes', directory: '/Users/me/panes', selected: true,
  tabs: panes, agents: [agent('l', 'working', [{ id: 'c9', label: 'Sub', running: true }]), agent('r', 'idle')] }];
set('selectedId', 'p');
set('workspaces', sideBySide([pane('l', 'Left', 0, true), pane('h', 'Hidden', 0, false), pane('r', 'Right', 1, true)]));
assert.equal(lineOrder(), 'Left Sub Right Hidden', 'the split terminals stay together, subagents under theirs');
assert.ok(links() > 0, 'the split terminals are linked');
set('workspaces', sideBySide([pane('l', 'Left', 0, true), pane('h', 'Hidden', 0, false), pane('r', 'Right', 0, false)]));
assert.equal(lineOrder(), 'Left Sub Hidden Right', 'tabs of one pane keep their order');
assert.equal(links(), 0, 'one pane: nothing to link');
set('workspaces', sideBySide([pane('l', 'Left', 0, true), pane('r', 'Right', 1, true)]));
click('Right');
assert.ok(calls.some((call) => call.method === 'surface.focus' && call.params.surface_id === 'sr'), 'a linked line still opens its terminal');
// A workspace's color, picked from its menu, shows as a dot by its name.
const dots = () => walk().filter(({ node }) => node.type === 'circle').map(({ node }) => node.props.fill);
set('selectedId', 'a');
set('workspaces', [field('a'), field('b')]);
assert.deepEqual(dots(), [], 'no color, no dot');
calls.length = 0;
choose('B', 'Blue');
assert.deepEqual(calls.map((call) => call.params), [{ action: 'set_color', workspace_id: 'b', color: '#0A84FF' }]);
set('workspaces', [field('a'), { ...field('b'), color: '#0A84FF' }]);
assert.deepEqual(dots(), ['#0A84FF'], 'the colored workspace gets a dot');
calls.length = 0;
choose('B', 'No Color');
assert.deepEqual(calls.map((call) => call.params), [{ action: 'clear_color', workspace_id: 'b' }]);

console.log('ok - robot colors, workspace colors, alerts, totals, folding, copying a path, opening subagents, split numbers, split workspaces kept together, unsplitting, and split terminals linked');
