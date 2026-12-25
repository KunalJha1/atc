// Where panes sit on a canvas: placing, snapping and lining them up, by the
// same rules as the Mac app (Packages/macOS/CmuxCanvas). A frame is { x, y, w, h }.

export const GAP = 16;
const SNAP = 8;
export const MIN = { w: 200, h: 120 };
export const USUAL = { w: 640, h: 420 };

const right = (f) => f.x + f.w;
const bottom = (f) => f.y + f.h;
const midX = (f) => f.x + f.w / 2;
const midY = (f) => f.y + f.h / 2;
const overlap = (a, b) => a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);

/** The smallest frame around all of `frames`. */
export function around(frames) {
  const x = Math.min(...frames.map((f) => f.x));
  const y = Math.min(...frames.map((f) => f.y));
  return { x, y, w: Math.max(...frames.map(right)) - x, h: Math.max(...frames.map(bottom)) - y };
}

/** A free place for a new pane: beside `anchor`, on `side` when there is room. */
export function placeNew(size, anchor, taken, side = 'right') {
  if (!taken.length) return { x: 0, y: 0, ...size };
  const free = (f) => { const wide = { x: f.x - GAP + 0.5, y: f.y - GAP + 0.5, w: f.w + 2 * GAP - 1, h: f.h + 2 * GAP - 1 }; return !taken.some((t) => overlap(wide, t)); };
  const all = around(taken);
  const last = { x: right(all) + GAP, y: all.y, ...size };
  if (!anchor) return last;
  const beside = {
    right: { x: right(anchor) + GAP, y: anchor.y, ...size }, down: { x: anchor.x, y: bottom(anchor) + GAP, ...size },
    left: { x: anchor.x - GAP - size.w, y: anchor.y, ...size }, up: { x: anchor.x, y: anchor.y - GAP - size.h, ...size },
  };
  const near = [beside[side], ...Object.values(beside)].find(free);
  if (near) return near;
  for (let row = 0; row < 8; row++) {
    for (let column = 0; column < 16; column++) {
      const f = { x: right(anchor) + GAP + column * (size.w + GAP), y: anchor.y + row * (size.h + GAP), ...size };
      if (free(f)) return f;
    }
  }
  return last;
}

/** The nearest of `candidates` ([distance, guide, rank]) within reach. */
const nearest = (candidates) => candidates.filter(([by]) => Math.abs(by) <= SNAP).sort((a, b) => Math.abs(a[0]) - Math.abs(b[0]) || a[2] - b[2])[0];

/** A moved frame pulled to its neighbors' edges, with the lines to show: { frame, guides: [{ x } | { y }] }. */
export function snapMove(frame, others) {
  const next = { ...frame };
  const guides = [];
  const x = nearest(others.flatMap((o) => [[o.x - frame.x, o.x, 0], [right(o) - right(frame), right(o), 0],
    [right(o) + GAP - frame.x, right(o) + GAP, 1], [o.x - GAP - right(frame), o.x - GAP, 1], [midX(o) - midX(frame), midX(o), 2]]));
  const y = nearest(others.flatMap((o) => [[o.y - frame.y, o.y, 0], [bottom(o) - bottom(frame), bottom(o), 0],
    [bottom(o) + GAP - frame.y, bottom(o) + GAP, 1], [o.y - GAP - bottom(frame), o.y - GAP, 1], [midY(o) - midY(frame), midY(o), 2]]));
  if (x) { next.x += x[0]; guides.push({ x: x[1] }); }
  if (y) { next.y += y[0]; guides.push({ y: y[1] }); }
  return { frame: next, guides };
}

/** `frame` with the edges named in `edges` ("n", "se", ...) moved by (dx, dy), and snapped unless `others` is empty. */
export function resize(frame, edges, dx, dy, others) {
  const guides = [];
  const pull = (edge, targets, axis) => { const near = nearest(targets); if (near) guides.push({ [axis]: near[1] }); return near ? edge + near[0] : edge; };
  let [l, t, r, b] = [frame.x, frame.y, right(frame), bottom(frame)];
  if (edges.includes('w')) { l += dx; l = Math.min(pull(l, others.flatMap((o) => [[o.x - l, o.x, 0], [right(o) + GAP - l, right(o) + GAP, 1]]), 'x'), r - MIN.w); }
  if (edges.includes('e')) { r += dx; r = Math.max(pull(r, others.flatMap((o) => [[right(o) - r, right(o), 0], [o.x - GAP - r, o.x - GAP, 1]]), 'x'), l + MIN.w); }
  if (edges.includes('n')) { t += dy; t = Math.min(pull(t, others.flatMap((o) => [[o.y - t, o.y, 0], [bottom(o) + GAP - t, bottom(o) + GAP, 1]]), 'y'), b - MIN.h); }
  if (edges.includes('s')) { b += dy; b = Math.max(pull(b, others.flatMap((o) => [[bottom(o) - b, bottom(o), 0], [o.y - GAP - b, o.y - GAP, 1]]), 'y'), t + MIN.h); }
  return { frame: { x: l, y: t, w: r - l, h: b - t }, guides };
}

/** Lines up `frames` ({ id: frame }); returns them all. `reference` gives the size when making them equal. */
export function arrange(command, frames, reference) {
  const list = Object.entries(frames).map(([id, f]) => ({ id, ...f }));
  if (list.length < 2) return frames;
  const put = (change) => Object.fromEntries(list.map((f) => [f.id, { x: f.x, y: f.y, w: f.w, h: f.h, ...change(f) }]));
  const all = around(list);
  const like = frames[reference] || list[0];
  const spread = (axis, size) => {
    const placed = {};
    let at = null;
    for (const f of [...list].sort((a, b) => a[axis] - b[axis])) { placed[f.id] = at ?? f[axis]; at = placed[f.id] + f[size] + GAP; }
    return put((f) => ({ [axis]: placed[f.id] }));
  };
  const commands = {
    left: () => put(() => ({ x: all.x })), right: () => put((f) => ({ x: right(all) - f.w })),
    top: () => put(() => ({ y: all.y })), bottom: () => put((f) => ({ y: bottom(all) - f.h })),
    widths: () => put(() => ({ w: like.w })), heights: () => put(() => ({ h: like.h })),
    across: () => spread('x', 'w'), down: () => spread('y', 'h'),
    tidy: () => {
      const rows = [];
      let end = -Infinity;
      for (const f of [...list].sort((a, b) => midY(a) - midY(b) || midX(a) - midX(b))) {
        if (midY(f) >= end) { rows.push([f]); end = bottom(f); } else { rows.at(-1).push(f); end = Math.max(end, bottom(f)); }
      }
      const placed = {};
      let { y } = all;
      for (const row of rows) {
        let { x } = all;
        for (const f of row.sort((a, b) => midX(a) - midX(b))) { placed[f.id] = { x, y }; x += f.w + GAP; }
        y += Math.max(...row.map((f) => f.h)) + GAP;
      }
      return put((f) => placed[f.id]);
    },
  };
  return commands[command]();
}

/** The corner to scroll one axis to, so that `from`-`to` is in a view of `length` starting at `at`. */
export function reveal(from, to, at, length, margin = 24) {
  if (from >= at && to <= at + length) return at;
  let next = at;
  if (to - from + 2 * margin >= length || from - margin < at) next = from - margin;
  else if (to + margin > at + length) next = to + margin - length;
  return to - from > length ? next : Math.min(Math.max(next, to - length), from);
}
