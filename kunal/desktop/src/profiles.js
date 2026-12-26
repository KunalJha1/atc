// Browser profiles: each keeps its own cookies, storage and history.
const crypto = require('node:crypto');
const { session } = require('electron');

const DEFAULT = { id: 'default', name: 'Default' };
let store = { read: () => [], write() {} };
/** `read` gives the saved profiles, and `write` saves them. */
const open = (given) => { store = given; };

const list = () => [DEFAULT, ...store.read()];
/** The profile called `name`, by its name or id. */
function find(name) {
  const wanted = String(name ?? '').trim().toLowerCase();
  return list().find(({ id }) => id === wanted) || list().find((each) => each.name.toLowerCase() === wanted);
}
/** Where a profile keeps its data. The first one's is from before there were others. */
const partitionOf = (id) => (!id || id === DEFAULT.id ? 'persist:browser' : `persist:browser-${id}`);
/** Pages of an agent's session that has a proxy of its own keep nothing. */
const temporary = new Set();
const addTemporary = () => { const partition = `atc-repl-${crypto.randomUUID()}`; temporary.add(partition); return partition; };
const isKnown = (partition) => temporary.has(partition) || list().some(({ id }) => partitionOf(id) === partition);
const sessions = () => list().map(({ id }) => session.fromPartition(partitionOf(id)));

function named(name, except) {
  const text = String(name || '').trim().slice(0, 60);
  if (!text) throw new Error('A profile needs a name.');
  const other = find(text);
  if (other && other.id !== except) throw new Error(`There is a profile ${other.name} already.`);
  return text;
}
function add(name) {
  const profile = { id: crypto.randomUUID(), name: named(name) };
  store.write([...store.read(), profile]);
  return profile;
}
const mine = (id, what) => { if (id === DEFAULT.id) throw new Error(`The default profile can not be ${what}.`); };
function rename(id, name) {
  mine(id, 'renamed');
  const text = named(name, id);
  store.write(store.read().map((each) => (each.id === id ? { ...each, name: text } : each)));
  return find(id);
}
async function clear(id) {
  const data = session.fromPartition(partitionOf(id));
  await data.clearStorageData();
  await data.clearCache();
}
async function remove(id) {
  mine(id, 'deleted');
  await clear(id);
  store.write(store.read().filter((each) => each.id !== id));
}

module.exports = { open, list, find, partitionOf, addTemporary, isKnown, sessions, add, rename, clear, remove };
