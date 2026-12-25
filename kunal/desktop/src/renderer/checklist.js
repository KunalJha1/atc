// A workspace's status and checklist, by the Mac app's rules
// (Sources/Workspace+Todos.swift): a status you set lasts until what the agents
// do changes, and finished items go to the end of the list.
import { el } from './dom.js';
import { icon } from './icons.js';

const { host } = window;
const MAX_ITEMS = 50;
const MAX_TEXT = 500;
export const STATUSES = [['todo', 'To do', 'circle', '#8e8e93'], ['working', 'Working', 'half', '#ff9f0a'], ['needs-attention', 'Needs attention', 'circle', '#ff453a'], ['review', 'Review', 'half', '#0a84ff'], ['done', 'Done', 'done', '#32d74b']];

export const todoOf = (workspace) => workspace.todo || { items: [] };
/** What the agents in a workspace say its status is. */
export const inferred = (states) => (states.includes('needs_input') ? 'needs-attention' : states.includes('working') ? 'working' : 'todo');
/** A workspace's status, or null while it has none to show. */
export function statusOf(workspace, states) {
  const { status } = todoOf(workspace);
  if (!status) return null;
  const now = inferred(states);
  return status.set && status.over === now ? status.set : now;
}
/** Sets the status; null follows the agents, undefined hides it. */
export function setStatus(workspace, set, states) {
  workspace.todo = { ...todoOf(workspace), status: set === undefined ? undefined : set === null ? {} : { set, over: inferred(states) } };
}
export const nextStatus = (status) => STATUSES[(STATUSES.findIndex(([id]) => id === status) + 1) % STATUSES.length][0];

const tidy = (text) => text.trim().slice(0, MAX_TEXT);
let whenDone = () => {};
/** Calls `callback` with a workspace when the last open item on its list is done. */
export const onChecklistDone = (callback) => { whenDone = callback; };
const allDone = (items) => items.length > 0 && items.every((item) => item.state === 'completed');
/** Every change to a list goes through here. */
export function setItems(workspace, items) {
  const before = allDone(todoOf(workspace).items);
  const kept = items.slice(0, MAX_ITEMS).filter((item) => tidy(item.text)).map((item) => ({ ...item, id: item.id || crypto.randomUUID(), text: tidy(item.text) }));
  workspace.todo = { ...todoOf(workspace), items: [...kept.filter((item) => item.state !== 'completed'), ...kept.filter((item) => item.state === 'completed')] };
  if (!before && allDone(workspace.todo.items)) whenDone(workspace);
}
export const removeItem = (workspace, id) => setItems(workspace, todoOf(workspace).items.filter((item) => item.id !== id));
export const editItem = (workspace, id, values) => setItems(workspace, todoOf(workspace).items.map((item) => (item.id === id ? { ...item, ...values } : item)));
/** Adds an item and gives it back, or null when it is empty or the list is full. */
export function addItem(workspace, text) {
  const todo = todoOf(workspace);
  if (!tidy(text) || todo.items.length >= MAX_ITEMS) return null;
  const at = todo.items.findIndex((item) => item.state === 'completed');
  const item = { id: crypto.randomUUID(), text: tidy(text), state: 'pending' };
  setItems(workspace, todo.items.toSpliced(at < 0 ? todo.items.length : at, 0, item));
  return item;
}
/** Marks an item done or not; done ones go last. */
export function setItem(workspace, id, state) {
  const todo = todoOf(workspace);
  const items = todo.items.map((item) => (item.id === id ? { ...item, state } : item));
  const moved = items.find((item) => item.id === id);
  const others = items.filter((item) => item !== moved);
  const changed = (todo.items.find((item) => item.id === id).state === 'completed') !== (state === 'completed');
  const [open, done] = [others.filter((item) => item.state !== 'completed'), others.filter((item) => item.state === 'completed')];
  if (changed) (state === 'completed' ? done : open).push(moved);
  setItems(workspace, changed ? [...open, ...done] : items);
}
export function moveItem(workspace, id, step) {
  const items = [...todoOf(workspace).items];
  const at = items.findIndex((item) => item.id === id);
  const other = items[at + step];
  if (!other || (other.state === 'completed') !== (items[at].state === 'completed')) return;
  [items[at], items[at + step]] = [other, items[at]];
  setItems(workspace, items);
}

/** The line under a workspace: how far its list is, and what comes next. Null without a list. */
export function summaryOf(workspace) {
  const { items } = todoOf(workspace);
  if (!items.length) return null;
  const done = items.filter((item) => item.state === 'completed').length;
  return { done, total: items.length, next: items.find((item) => item.state !== 'completed')?.text || 'All done' };
}

/** Shows a workspace's list beside its row in the sidebar. `changed` is called on each change. */
export function openChecklist(workspace, anchor, { changed, closed }) {
  document.getElementById('checklist')?.remove();
  const list = el('div', { className: 'checklist-items' });
  const input = el('input', { type: 'text', placeholder: 'Add an item', maxLength: MAX_TEXT, ariaLabel: 'Add an item' });
  const box = el('div', { id: 'checklist', popover: 'auto' }, el('b', { textContent: workspace.name }), list, input);
  let chosen = null;
  const change = () => { draw(); changed(); };
  const toggle = (item) => { setItem(workspace, item.id, item.state === 'completed' ? 'pending' : 'completed'); change(); };
  const set = (item, values) => { editItem(workspace, item.id, values); change(); };
  const remove = (item) => { removeItem(workspace, item.id); change(); };
  const small = (name, label, onclick) => { const button = el('button', { className: 'small', title: label, ariaLabel: label, onclick }, icon(name)); return button; };
  function draw() {
    const { items } = todoOf(workspace);
    list.replaceChildren(...items.map((item) => {
      const check = el('button', { className: 'check', title: item.state === 'completed' ? 'Not done after all' : 'Done', ariaLabel: `${item.state === 'completed' ? 'Uncheck' : 'Check'} ${item.text}`, onclick: () => toggle(item) },
        icon(item.state === 'completed' ? 'done' : item.state === 'in-progress' ? 'half' : 'circle'));
      const text = el('span', { className: 'text', textContent: item.text, contentEditable: 'plaintext-only', spellcheck: false });
      text.addEventListener('focus', () => { chosen = item.id; });
      text.addEventListener('blur', () => { if (tidy(text.textContent) && tidy(text.textContent) !== item.text) set(item, { text: tidy(text.textContent) }); else text.textContent = item.text; });
      text.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) { event.preventDefault(); input.focus(); } });
      const line = el('div', { className: `checklist-item ${item.state}` }, check, text,
        small('half', item.state === 'in-progress' ? 'Not started' : 'In progress', () => set(item, { state: item.state === 'in-progress' ? 'pending' : 'in-progress' })),
        small('attach', 'Attach files', async () => { const files = await host.pickFiles(); if (files.length) set(item, { files: [...(item.files || []), ...files] }); }),
        small('close', 'Delete', () => remove(item)));
      if (item.state === 'completed') line.querySelector('.small').hidden = true;
      if (!item.files?.length) return line;
      return el('div', {}, line, el('div', { className: 'item-files' }, ...item.files.map((file) => el('span', {}, el('button', { textContent: file.split(/[\\/]/).pop(), title: file, onclick: () => host.showFile(file) }),
        small('close', 'Remove this file', () => set(item, { files: item.files.filter((other) => other !== file) }))))));
    }));
    input.hidden = items.length >= MAX_ITEMS;
  }
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && addItem(workspace, input.value)) { input.value = ''; change(); input.focus(); }
  });
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') return;
    event.stopPropagation();
    const item = todoOf(workspace).items.find((each) => each.id === chosen);
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && item) { event.preventDefault(); toggle(item); }
    if (event.altKey && item && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) { event.preventDefault(); moveItem(workspace, item.id, event.key === 'ArrowUp' ? -1 : 1); change(); }
  });
  box.addEventListener('toggle', (event) => { if (event.newState === 'closed') { box.remove(); closed(); } });
  draw();
  document.body.append(box);
  box.showPopover();
  const at = anchor?.getBoundingClientRect() || { right: 40, top: 60 };
  box.style.left = `${Math.min(at.right + 6, window.innerWidth - box.offsetWidth - 8)}px`;
  box.style.top = `${Math.max(8, Math.min(at.top, window.innerHeight - box.offsetHeight - 8))}px`;
  input.focus();
}
