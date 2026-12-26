// fetch() of `cmux browser repl`: a request with the cookies of the session's tab.
const { net } = require('electron');

const MAX_BODY = 64 * 1024 * 1024;
const MAX_HOPS = 20;

/** `init.blockReason(url)` is asked again for every address the request is sent on to. */
async function fetchFor(driver, url, { method = 'GET', headers = [], body, targetId, credentials = 'include', origin, blockReason }) {
  if (!/^https?:/i.test(url)) throw new Error(`fetch: ${url} is not a web address`);
  const session = await driver.sessionOf(targetId);
  return new Promise((done, failed) => {
    let hops = 0;
    let at = url;
    const cookies = credentials === 'include' || (credentials === 'same-origin' && origin === new URL(url).origin);
    const request = net.request({ url, method, session, useSessionCookies: cookies, credentials: cookies ? 'include' : 'omit', redirect: 'manual' });
    const stop = (error) => { request.abort(); failed(error); };
    try { for (const [name, value] of headers) request.setHeader(name, value); } catch (error) { stop(error); return; }
    driver.aborts.add(stop);
    request.on('close', () => driver.aborts.delete(stop));
    request.on('redirect', (_status, _method, next) => {
      const reason = blockReason?.(next);
      if (reason) stop(Object.assign(new Error(`fetch: redirect to ${next} is blocked: ${reason}`), { code: 'blocked' }));
      else if (++hops > MAX_HOPS) stop(new Error('fetch: too many redirects'));
      else { at = next; request.followRedirect(); }
    });
    request.on('error', (error) => failed(new Error(`fetch: ${error.message}`)));
    request.on('response', (response) => {
      const parts = [];
      let size = 0;
      response.on('data', (part) => { size += part.length; if (size > MAX_BODY) stop(new Error('fetch: the response body is larger than 64 MiB; download it in a tab (page.waitForEvent("download")) instead')); else parts.push(part); });
      response.on('error', (error) => failed(new Error(`fetch: ${error.message}`)));
      response.on('end', () => done({ url: at, status: response.statusCode, statusText: response.statusMessage, redirected: hops > 0, base64: Buffer.concat(parts).toString('base64'),
        headers: Object.fromEntries(Object.entries(response.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(', ') : value])) }));
    });
    if (body) request.write(Buffer.from(body, 'base64'));
    request.end();
  });
}

module.exports = { fetchFor };
