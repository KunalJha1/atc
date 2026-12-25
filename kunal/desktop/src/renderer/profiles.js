// The browser profiles, as a page's bar offers them.
import { askText } from './ask-text.js';

const { host } = window;
export const DEFAULT = 'default';
let profiles = await host.profiles();
const watching = new Set();
host.onProfiles((next) => { profiles = next; for (const each of watching) each(); });

/** A page of a profile that was deleted opens in the default one. */
export const known = (id = DEFAULT) => (profiles.some((each) => each.id === id) ? id : DEFAULT);
export const profileName = (id = DEFAULT) => (profiles.find((each) => each.id === id) || profiles[0]).name;
/** Calls `changed` when a profile is added, renamed or deleted. Gives what ends that. */
export function watchProfiles(changed) { watching.add(changed); return () => watching.delete(changed); }

const MAX_VISITED = 300;
const keyOf = (id = DEFAULT) => (id === DEFAULT ? 'visited' : `visited:${id}`);
export const visited = (id) => { try { return JSON.parse(localStorage[keyOf(id)] || '[]'); } catch { return []; } };
/** Notes pages as visited last, newest first. */
export function remember(id, pages) {
  const urls = new Set(pages.map(({ url }) => url));
  localStorage[keyOf(id)] = JSON.stringify([...pages, ...visited(id).filter(({ url }) => !urls.has(url))].slice(0, MAX_VISITED));
}
/** Adds what another browser had visited behind what was visited here. */
export function rememberOlder(id, pages) {
  const here = visited(id);
  const urls = new Set(here.map(({ url }) => url));
  localStorage[keyOf(id)] = JSON.stringify([...here, ...pages.filter(({ url }) => !urls.has(url))].slice(0, MAX_VISITED));
}
export const forget = (id) => { delete localStorage[keyOf(id)]; };

/** The menu of a page in the profile `current`. `choose` moves the page to another. */
export async function profileItems(current = DEFAULT, choose) {
  const attempt = async (work) => { const { value, error } = await work; if (error) host.notice(error); return value; };
  const create = async () => {
    const name = await askText({ title: 'New Browser Profile', message: 'Create a separate browser profile for cookies, history, and local storage.', placeholder: 'Profile name', ok: 'Create' });
    const made = name?.trim() && await attempt(host.changeProfile('add', name));
    if (made) choose(made.id);
  };
  const rename = async () => {
    const name = await askText({ title: 'Rename Browser Profile', value: profileName(current), ok: 'Rename' });
    if (name?.trim()) await attempt(host.changeProfile('rename', current, name));
  };
  const bring = async (id) => {
    const found = await attempt(host.importBrowser(id, current));
    if (!found) return;
    rememberOlder(current, found.history);
    host.notice(`Imported ${found.history.length} visited pages${found.cookies ? ` and ${found.cookies} cookies` : ''} from ${found.from}.${found.cookies ? '' : ' Its sign-ins can not be read by other apps.'}`);
  };
  const browsers = await host.browsers();
  return [
    ...profiles.map(({ id, name }) => [`${id === current ? '✓ ' : ''}${name}`, () => { if (id !== current) choose(id); }]),
    null,
    ['New Profile…', create],
    ...(current === DEFAULT ? [] : [['Rename Current Profile…', rename]]),
    { label: 'Import Browser Data From', enabled: browsers.length > 0, submenu: browsers.map(({ id, name }) => [name, () => bring(id)]) },
  ];
}
