// The sheet you type a sign-in into when an agent asks for one
// (sites.browserAuth.request). The values go from the sheet to the page's
// fields, and what the agent reads back has them hidden. What the fill script
// may do is in Resources/browser-repl/sites/auth-fill.js, the same as the Mac's.
const crypto = require('node:crypto');
const { trouble } = require('./page');

const TYPES = new Set(['text', 'email', 'password', 'tel', 'number', 'url']);
const isToken = (text, max) => typeof text === 'string' && text.length <= max && /^[\w-]+$/.test(text);
const isLoopback = (host) => host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\./.test(host);

/** Whether `policy` lets the session's tabs open nothing but `origin`. */
function keepsTo(policy, origin) {
  const { protocol, hostname, port } = new URL(origin);
  const wanted = port || (protocol === 'https:' ? '443' : '80');
  return Boolean(policy?.allowed?.length) && (protocol === 'https:' || isLoopback(hostname))
    && policy.allowed.every((pattern) => pattern.host === hostname && pattern.port === wanted && (pattern.scheme === protocol.slice(0, -1) || (!pattern.scheme && isLoopback(hostname))));
}
async function signIn({ tab, driver, params, ask, record }) {
  const { frameId, origin, fields, timeoutMs = 110000 } = params;
  const { page } = tab;
  const originNow = (id) => { try { return new URL(page.frame(id).url).origin; } catch { return null; } };
  if (tab.creator !== driver) throw trouble('invalid', 'auth.request: a sign-in is asked for only in a tab this session opened (tabs.open)');
  const place = originNow(frameId);
  if (!place || place === 'null') return { status: 'page_changed' };
  if (originNow(null) !== origin) return { status: 'origin_changed' };
  if (!keepsTo(driver.policy, place)) {
    const { protocol, hostname, port } = new URL(place);
    throw trouble('invalid', `auth.request: a sign-in on ${place} is asked for only while the domain policy keeps the session's tabs on exactly that host; call session.allowedDomains(["${protocol}//${hostname}:${port || (protocol === 'https:' ? 443 : 80)}"]) first`);
  }
  const ids = new Set();
  if (!Array.isArray(fields) || !fields.length || fields.length > 6 || !fields.every((field) => isToken(field?.id, 40) && !ids.has(field.id) && ids.add(field.id) && TYPES.has(field.type) && isToken(field.marker, 80))) return { status: 'locator_invalid' };
  const given = { __binding: crypto.randomUUID(), __fields: fields.map(({ id, type, marker }) => ({ id, type, marker })), __origin: place };
  const names = ['__phase', '__binding', '__fields', '__values', '__origin'];
  const { read } = require('./session').load();
  const fill = (phase, values) => page.look(frameId, `async (given) => { const { ${names.join(', ')} } = given; ${read('sites/auth-fill.js')}\n}`, { ...given, __phase: phase, __values: values }).catch(() => ({ status: 'page_changed' }));
  const bound = await fill('bind', {});
  if (bound?.status !== 'bound') return { status: bound?.status || 'page_changed' };
  if (!Array.isArray(bound.kinds) || bound.kinds.length !== fields.length || !bound.kinds.every((kind) => ['username', 'password', 'one-time-code'].includes(kind))) return { status: 'page_changed' };
  const wait = Math.min(Math.max(Number(timeoutMs) || 0, 1000), 600000);
  const number = crypto.randomUUID();
  const stop = () => { ask(tab.windowId, 'signInOver', { number }).catch(() => {}); };
  driver.aborts.add(stop);
  // The sheet names the site and the kind of each field, and nothing that the page or the agent says.
  const answer = await ask(tab.windowId, 'signIn', { number, surface: tab.id, origin: place, page: origin, fields: bound.kinds.map((kind, i) => ({ kind, required: fields[i].required !== false })), wait }, wait + 5000).catch(() => ({ status: 'cancelled' }));
  driver.aborts.delete(stop);
  if (!answer.values) return { status: answer.status };
  if (tab.creator !== driver || originNow(null) !== origin || !keepsTo(driver.policy, place)) return { status: 'origin_changed' };
  const values = Object.fromEntries(fields.map(({ id }, i) => [id, answer.values[i]]));
  record(driver, answer.values.filter(Boolean), place);
  return { status: (await fill('fill', values))?.status || 'page_changed' };
}

module.exports = { signIn };
