// Pictures and PDFs of a page for `cmux browser repl`, without the secrets in it.
const crypto = require('node:crypto');
const { nativeImage } = require('electron');
const { mask } = require('./masks');
const { trouble } = require('./page');

const MAX_EDGE = 16384;
const MAX_AREA = 2 ** 25;
const PAPER = { letter: [8.5, 11], legal: [8.5, 14], tabloid: [11, 17], ledger: [17, 11], a0: [33.1, 46.8], a1: [23.4, 33.1], a2: [16.54, 23.4], a3: [11.7, 16.54], a4: [8.27, 11.7], a5: [5.83, 8.27], a6: [4.13, 5.83] };

/** Takes a picture with `take` while the secrets in it are dots. Without that being sure, there is none. */
async function hiding(tab, masks, urlMatches, take) {
  if (!masks?.length) return take();
  const { page } = tab;
  const token = crypto.randomUUID();
  const refused = (why) => trouble('invalid', `the capture was refused: ${why}; try again`);
  const places = () => page.tree().map((frame) => {
    let origin = '';
    try { origin = new URL(frame.url).origin; } catch { /* it shows no site */ }
    return { id: frame.id, origin, values: masks.filter(({ domains }) => domains.some((domain) => urlMatches(`${origin}/`, domain, true))).map(({ value }) => value) };
  }).filter(({ values }) => values.length);
  const step = async ({ id, origin, values }, mode) => {
    const left = await page.look(id, mask, values, mode, token).catch((error) => { throw refused(`secrets could not be masked in ${origin} (${error.message})`); });
    if (left) throw refused(mode === 'verify' ? `the page in ${origin} showed a secret unmasked while it was taken` : `a secret in ${origin} could not be masked`);
  };
  const done = [];
  try {
    for (const place of places()) { done.push(place); await step(place, 'on'); }
    const taken = await take();
    for (const place of places()) await step(place, 'verify');
    return taken;
  } finally { for (const { id } of done) await page.look(id, mask, [], 'off', token).catch(() => {}); }
}

/** Width and height of a PNG or JPEG. */
function sizeOf(data) {
  if (data.toString('latin1', 1, 4) === 'PNG') return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  for (let at = 2; at < data.length - 9;) {
    const kind = data[at + 1];
    if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) return { width: data.readUInt16BE(at + 7), height: data.readUInt16BE(at + 5) };
    at += 2 + data.readUInt16BE(at + 2);
  }
  return { width: 0, height: 0 };
}
// Runs in the page, in a world of the app's own. Scrolls it, waits until that is drawn, and gives where it is then.
const SCROLL = `async (x, y) => { scrollTo({ left: x, top: y, behavior: 'instant' });
  await new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); setTimeout(done, 500); }); return [scrollX, scrollY]; }`;
// Hides what stays in place while the page scrolls, such as a header, so that it is not in every part. Off shows it again.
const STUCK = `(on) => { const key = Symbol.for('atc.stuck');
  for (const [e, value, priority] of globalThis[key] || []) { if (value) e.style.setProperty('visibility', value, priority); else e.style.removeProperty('visibility'); }
  globalThis[key] = [];
  if (on) for (const e of document.querySelectorAll('*')) if (e.style && /^(fixed|sticky)$/.test(getComputedStyle(e).position)) { globalThis[key].push([e, e.style.getPropertyValue('visibility'), e.style.getPropertyPriority('visibility')]); e.style.setProperty('visibility', 'hidden', 'important'); } }`;

/** One after another: a picture of more than is in view scrolls the page for a moment. */
function inTurn(tab, work) {
  const mine = (tab.pictures || Promise.resolve()).then(work);
  tab.pictures = mine.catch(() => {});
  return mine;
}
const picture = (tab, { clip, fullPage, format = 'png', quality, secretMasks }, urlMatches) => hiding(tab, secretMasks, urlMatches, () => inTurn(tab, async () => {
  const { page } = tab;
  // What changed last has to be drawn first.
  const [left, top] = await page.look(null, '() => new Promise((done) => { const at = () => done([scrollX, scrollY]); requestAnimationFrame(() => requestAnimationFrame(at)); setTimeout(at, 500); })').catch(() => [0, 0]);
  const { cssContentSize: whole, cssVisualViewport: view } = await page.call('Page.getLayoutMetrics');
  const area = clip ? { x: clip.x, y: clip.y, width: clip.width, height: clip.height } : fullPage ? { x: 0, y: 0, width: whole.width, height: whole.height } : { x: 0, y: 0, width: view.clientWidth, height: view.clientHeight };
  if (!Object.values(area).every(Number.isFinite) || !(area.width > 0 && area.height > 0)) throw trouble('invalid', 'tab.screenshot: the area is empty');
  if (area.width > MAX_EDGE || area.height > MAX_EDGE || area.width * area.height > MAX_AREA) throw trouble('invalid', `tab.screenshot: ${Math.round(area.width)} by ${Math.round(area.height)} is too large: an edge is at most ${MAX_EDGE} and the area ${MAX_AREA} pixels; take a part of it with clip`);
  if (!fullPage) { area.x += view.pageX; area.y += view.pageY; }
  // One pixel for each of the page's own, as on every other computer.
  const scale = 1 / await page.look(null, '() => devicePixelRatio').catch(() => 1);
  const how = { format, ...(format !== 'png' && quality !== undefined && { quality }) };
  // Only what is in view is drawn: the protocol fills the rest of a larger picture with that again.
  const take = async (part, as) => Buffer.from((await page.call('Page.captureScreenshot', { ...as, clip: { ...part, scale }, captureBeyondViewport: false })).data, 'base64');
  const answer = (data) => ({ base64: data.toString('base64'), ...sizeOf(data) });
  const right = view.pageX + view.clientWidth + 1;
  if (area.x >= view.pageX && area.y >= view.pageY && area.x + area.width <= right && area.y + area.height <= view.pageY + view.clientHeight + 1) return answer(await take(area, how));

  const [wide, high] = [Math.max(1, Math.floor(view.clientWidth)), Math.max(1, Math.floor(view.clientHeight))];
  try {
    if (area.width <= wide && area.height <= high) {
      await page.look(null, SCROLL, area.x, area.y);
      return answer(await take(area, how));
    }
    const [width, height] = [Math.ceil(area.width), Math.ceil(area.height)];
    const pixels = Buffer.alloc(width * height * 4, 255);
    for (let y = 0; y < height; y += high) {
      for (let x = 0; x < width; x += wide) {
        const part = { x: area.x + x, y: area.y + y, width: Math.min(wide, width - x), height: Math.min(high, height - y) };
        await page.look(null, SCROLL, part.x, part.y);
        if (x || y) await page.look(null, STUCK, true);
        const image = nativeImage.createFromBuffer(await take(part, { format: 'png' }));
        const got = image.getSize();
        const bits = image.toBitmap();
        for (let row = 0; row < Math.min(got.height, height - y); row++) bits.copy(pixels, ((y + row) * width + x) * 4, row * got.width * 4, (row * got.width + Math.min(got.width, width - x)) * 4);
      }
    }
    const joined = nativeImage.createFromBitmap(pixels, { width, height });
    return { base64: (format === 'png' ? joined.toPNG() : joined.toJPEG(quality ?? 80)).toString('base64'), width, height };
  } finally {
    await page.look(null, STUCK, false).catch(() => {});
    await page.look(null, SCROLL, left, top).catch(() => {});
  }
}));

/** A length as Playwright takes it, in inches. */
function inches(value, name) {
  if (value === undefined || value === null) return undefined;
  const [, number, unit = 'px'] = /^\s*([\d.]+)\s*(px|in|cm|mm)?\s*$/.exec(String(value)) || [];
  if (!number) throw trouble('invalid', `tab.pdf: ${name}: expected a length such as "8.5in", got ${JSON.stringify(value)}`);
  return Number(number) / { px: 96, in: 1, cm: 2.54, mm: 25.4 }[unit];
}
const print = (tab, { format, width, height, landscape, printBackground, margin = {}, secretMasks }, urlMatches) => {
  const paper = format ? PAPER[String(format).toLowerCase()] : PAPER.letter;
  if (!paper) throw trouble('invalid', `tab.pdf: format: there is no paper ${format}`);
  const [across, down] = [inches(width, 'width') ?? paper[0], inches(height, 'height') ?? paper[1]];
  const margins = Object.fromEntries(['top', 'right', 'bottom', 'left'].map((side) => [side, inches(margin?.[side], `margin.${side}`) ?? 0]));
  const [w, h] = landscape ? [down, across] : [across, down];
  if (!(across > 0 && down > 0 && across <= 200 && down <= 200) || margins.left + margins.right >= w || margins.top + margins.bottom >= h) throw trouble('invalid', 'tab.pdf: the paper has no room between its margins');
  return hiding(tab, secretMasks, urlMatches, async () => ({ base64: (await tab.contents.printToPDF({ pageSize: { width: across, height: down }, landscape: Boolean(landscape), printBackground: Boolean(printBackground), margins })).toString('base64') }));
};

module.exports = { picture, print };
