// Cookies as Playwright writes them, within the rules a session has for sites.
const { trouble } = require('./page');

const SAME_SITE = { no_restriction: 'None', lax: 'Lax', strict: 'Strict', unspecified: 'Lax' };
const FROM = { None: 'no_restriction', Lax: 'lax', Strict: 'strict' };
const isLoopback = (host) => host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
/** Whether a request to `url` would take the cookie along. */
function goesTo({ domain, path = '/', secure }, url) {
  let to;
  try { to = new URL(url); } catch { return false; }
  const host = to.hostname.toLowerCase();
  const name = String(domain || '').toLowerCase();
  const isIP = /^\[.*\]$/.test(host) || /^\d+(\.\d+){3}$/.test(host);
  if (name.startsWith('.') ? host !== name.slice(1) && (isIP || !host.endsWith(name)) : host !== name) return false;
  const sent = to.pathname || '/';
  if (!sent.startsWith(path) || (sent.length !== path.length && !path.endsWith('/') && sent[path.length] !== '/')) return false;
  return !secure || to.protocol === 'https:' || isLoopback(host);
}
const written = ({ name, value, domain, path, expirationDate, httpOnly, secure, sameSite }) => ({ name, value, domain, path, expires: expirationDate ?? -1, httpOnly: Boolean(httpOnly), secure: Boolean(secure), sameSite: SAME_SITE[sameSite] || 'Lax' });
const addressOf = ({ domain, path = '/', secure }) => `http${secure ? 's' : ''}://${domain.replace(/^\./, '')}${path}`;

function createCookies({ driver, siteOf }) {
  const all = async (store) => (await store.cookies.get({})).map(written).filter(({ domain }) => !driver.cookieBlockReason?.(domain));
  return {
    async get(store, { urls } = {}) {
      for (const url of urls || []) { const reason = driver.blockReason?.(url); if (reason) throw trouble('blocked', `cookies.get: ${url} is blocked: ${reason}`); }
      const found = await all(store);
      return urls?.length ? found.filter((cookie) => urls.some((url) => goesTo(cookie, url))) : found;
    },
    async set(store, { cookies = [] }) {
      for (const cookie of cookies) {
        const reason = cookie.url && driver.blockReason?.(cookie.url);
        if (reason) throw trouble('blocked', `cookies.set: ${cookie.url} is blocked: ${reason}`);
        const domain = cookie.domain || (cookie.url ? new URL(cookie.url).hostname : '');
        const why = driver.cookieSetBlockReason?.(domain);
        if (why) throw trouble('blocked', `cookies.set: a cookie on ${domain} is blocked: ${why}`);
      }
      for (const { name, value, url, domain, path, expires, httpOnly, secure, sameSite } of cookies) {
        await store.cookies.set({ name, value, url: url || addressOf({ domain, path, secure }), ...(domain?.startsWith('.') && { domain }), ...((path || url) && { path: path || new URL(url).pathname.replace(/[^/]*$/, '') || '/' }), httpOnly, secure: secure ?? /^https:/i.test(url || ''), sameSite: FROM[sameSite] || 'unspecified', ...(expires > 0 && { expirationDate: expires }) })
          .catch((error) => { throw trouble('invalid', `cookies.set: ${name}: ${error.message}`); });
      }
      return null;
    },
    /** Clears the site of the page at `url`. Only a store of the session's own, `whole`, can be cleared of everything. */
    async clear(store, { all: everything, name, domain, path }, url, whole) {
      if (everything && !whole) throw trouble('invalid', "cookies.clear: { all: true } would clear every site in the user's browser profile, which a session may not do; clear the current tab's site instead (a private tab's store, or one from session.configure({ proxy }), may be cleared whole)");
      const why = domain && driver.cookieBlockReason?.(domain);
      if (why) throw trouble('blocked', `cookies.clear: ${domain} is blocked: ${why}`);
      const site = /^https?:/i.test(url) ? siteOf(new URL(url).hostname) : null;
      if (!site && !whole) throw trouble('invalid', `cookies.clear: the tab (${url || 'none'}) has no site to scope to; open the site first`);
      for (const cookie of await all(store)) {
        const host = cookie.domain.toLowerCase().replace(/^\.+/, '');
        if (!(whole && (everything || !site)) && host !== site && !host.endsWith(`.${site}`)) continue;
        if ((name && cookie.name !== name) || (domain && cookie.domain !== domain) || (path && cookie.path !== path)) continue;
        await store.cookies.remove(addressOf(cookie), cookie.name);
      }
      return null;
    },
  };
}

module.exports = { createCookies };
