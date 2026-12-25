// A workspace as a canvas: its panes lie freely on a plane you move and zoom,
// as in the Mac app. The splits underneath stay, for when you switch back.
import { arrange, around, placeNew, resize, reveal, snapMove, USUAL } from './canvas-layout.js';
import { el } from './dom.js';
import { placePages } from './web-view.js';

const SCALE = { min: 0.1, max: 3 };
const EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const canvases = new Map(); // workspace id -> its canvas on screen

export const canvasOf = (workspace) => canvases.get(workspace.id);

/** Turns the canvas on, with each pane where it is on screen now; or off. */
export function toggleCanvas(workspace, panes) {
  if (workspace.canvas?.on) { workspace.canvas.on = false; canvases.delete(workspace.id); return; }
  workspace.canvas ??= { frames: {}, order: [] };
  const boxes = panes.map(({ id }) => [id, document.querySelector(`#stage .pane[data-id="${id}"]`)?.getBoundingClientRect()]).filter(([, box]) => box?.width > 1);
  const origin = boxes.length ? around(boxes.map(([, b]) => ({ x: b.x, y: b.y, w: b.width, h: b.height }))) : { x: 0, y: 0 };
  // Panes it had before keep their places.
  if (!panes.some(({ id }) => workspace.canvas.frames[id])) {
    for (const [id, b] of boxes) workspace.canvas.frames[id] = { x: b.x - origin.x, y: b.y - origin.y, w: b.width, h: b.height };
    workspace.canvas.view = { x: -24, y: -24, k: 1 };
  }
  workspace.canvas.on = true;
}

/** Gives panes new to the canvas a place, and forgets the ones that closed. */
function sync(state, panes, focused, side) {
  const ids = panes.map((pane) => pane.id);
  for (const id of Object.keys(state.frames)) if (!ids.includes(id)) delete state.frames[id];
  state.order = state.order.filter((id) => ids.includes(id) && state.frames[id]);
  const added = ids.filter((id) => !state.frames[id]);
  // It goes beside the pane that was in front, which had the focus.
  for (const id of added) {
    const anchor = state.frames[state.order.at(-1)] || state.frames[focused];
    const size = anchor ? { w: anchor.w, h: anchor.h } : USUAL;
    state.frames[id] = placeNew(size, anchor, Object.values(state.frames), side);
  }
  for (const id of ids) if (!state.order.includes(id)) state.order.push(id);
  return added;
}

/** Draws a workspace's canvas. `drawPane(pane)` draws one pane; `save` keeps what changed. */
export function drawCanvas(workspace, panes, { drawPane, save, fitted }) {
  const state = workspace.canvas;
  state.view ??= { x: -24, y: -24, k: 1 };
  sync(state, panes, workspace.pane, workspace.canvasSide);
  delete workspace.canvasSide;
  const world = el('div', { className: 'world' });
  const map = el('div', { className: 'minimap faded' });
  const element = el('div', { className: 'canvas' }, world, map);
  const holders = new Map();
  const { frames } = state;
  let mapTimer = null;

  const drawMap = () => {
    const { x, y, k } = state.view;
    const seen = { x, y, w: element.clientWidth / k, h: element.clientHeight / k };
    const all = around([...Object.values(frames), seen]);
    const scale = Math.min(180 / all.w, 120 / all.h);
    const box = (f, className) => el('i', { className, style: `left:${(f.x - all.x) * scale}px;top:${(f.y - all.y) * scale}px;width:${f.w * scale}px;height:${f.h * scale}px` });
    map.style.width = `${all.w * scale}px`;
    map.style.height = `${all.h * scale}px`;
    map.replaceChildren(...state.order.map((id) => box(frames[id], id === workspace.pane ? 'on' : '')), box(seen, 'seen'));
    map.onpointerdown = (down) => {
      map.setPointerCapture(down.pointerId);
      const go = (event) => {
        const at = map.getBoundingClientRect();
        move({ x: (event.clientX - at.x) / scale + all.x - seen.w / 2, y: (event.clientY - at.y) / scale + all.y - seen.h / 2 });
      };
      go(down);
      map.onpointermove = go;
      map.onpointerup = () => { map.onpointermove = map.onpointerup = null; save(); };
    };
  };
  const showMap = () => {
    drawMap();
    map.classList.remove('faded');
    clearTimeout(mapTimer);
    mapTimer = setTimeout(() => { map.classList.add('faded'); placePages(); }, 1500);
  };
  /** Moves and zooms the view. */
  function move(change, { quiet = false } = {}) {
    Object.assign(state.view, change);
    const { x, y, k } = state.view;
    world.style.transform = `translate(${-x * k}px, ${-y * k}px) scale(${k})`;
    element.style.setProperty('--grid', `${24 * k}px`);
    element.style.backgroundPosition = `${-x * k}px ${-y * k}px`;
    if (!quiet) showMap();
    placePages();
  }
  const zoomAt = (k, at = { x: element.clientWidth / 2, y: element.clientHeight / 2 }) => {
    const next = Math.min(SCALE.max, Math.max(SCALE.min, k));
    const { x, y, k: now } = state.view;
    canvas.before = null;
    move({ k: next, x: x + at.x / now - at.x / next, y: y + at.y / now - at.y / next });
    save();
  };
  const put = (id) => {
    const { x, y, w, h } = frames[id];
    Object.assign(holders.get(id).style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`, zIndex: state.order.indexOf(id) + 1 });
  };
  const putAll = () => { for (const id of holders.keys()) put(id); placePages(); };
  const lines = (guides) => {
    for (const old of world.querySelectorAll('.guide')) old.remove();
    const all = around(Object.values(frames));
    for (const guide of guides) {
      world.append(el('i', { className: 'guide', style: 'x' in guide ? `left:${guide.x}px;top:${all.y - 40}px;width:${1 / state.view.k}px;height:${all.h + 80}px` : `left:${all.x - 40}px;top:${guide.y}px;width:${all.w + 80}px;height:${1 / state.view.k}px` }));
    }
  };
  /** Follows a drag that changes one pane's frame. Alt leaves it unsnapped. */
  const follow = (down, id, next) => {
    down.preventDefault();
    const start = { ...frames[id] };
    const others = Object.entries(frames).filter(([other]) => other !== id).map(([, f]) => f);
    const moving = (event) => {
      const { k } = state.view;
      const { frame, guides } = next(start, (event.clientX - down.clientX) / k, (event.clientY - down.clientY) / k, event.altKey ? [] : others);
      frames[id] = frame;
      put(id);
      lines(guides);
      placePages();
    };
    const end = () => {
      for (const [name, listener] of [['pointermove', moving], ['pointerup', end], ['pointercancel', end]]) window.removeEventListener(name, listener, true);
      lines([]);
      fitted(id);
      save();
    };
    for (const [name, listener] of [['pointermove', moving], ['pointerup', end], ['pointercancel', end]]) window.addEventListener(name, listener, true);
  };
  const front = (id) => {
    if (!frames[id] || state.order.at(-1) === id) return;
    state.order = [...state.order.filter((other) => other !== id), id];
    putAll();
  };

  for (const pane of panes) {
    const drawn = drawPane(pane);
    const holder = el('div', { className: 'canvas-pane' }, drawn, ...EDGES.map((edge) => {
      const grip = el('span', { className: `grip ${edge}` });
      grip.addEventListener('pointerdown', (event) => { if (event.button === 0) follow(event, pane.id, (start, dx, dy, others) => resize(start, edge, dx, dy, others)); });
      return grip;
    }));
    // The bar's free space moves the pane; a tab in it still drags as a tab.
    drawn.querySelector('.bar').addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('.tab, button')) return;
      follow(event, pane.id, (start, dx, dy, others) => snapMove({ ...start, x: start.x + dx, y: start.y + dy }, others));
    });
    holder.addEventListener('pointerdown', () => front(pane.id), true);
    holders.set(pane.id, holder);
    world.append(holder);
  }

  element.addEventListener('pointerdown', (down) => {
    const free = down.target === element || down.target === world;
    if (!(down.button === 1 || (down.button === 0 && free))) return;
    down.preventDefault();
    element.setPointerCapture(down.pointerId);
    const { x, y } = state.view;
    element.classList.add('panning');
    element.onpointermove = (event) => move({ x: x - (event.clientX - down.clientX) / state.view.k, y: y - (event.clientY - down.clientY) / state.view.k });
    element.onpointerup = element.onpointercancel = () => { element.onpointermove = element.onpointerup = element.onpointercancel = null; element.classList.remove('panning'); save(); };
  });
  element.addEventListener('wheel', (event) => {
    const free = event.target === element || event.target === world;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      event.stopPropagation();
      const box = element.getBoundingClientRect();
      zoomAt(state.view.k * Math.exp(-event.deltaY * 0.002), { x: event.clientX - box.x, y: event.clientY - box.y });
    } else if (free || event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      const [dx, dy] = event.shiftKey && !event.deltaX ? [event.deltaY, 0] : [event.deltaX, event.deltaY];
      move({ x: state.view.x + dx / state.view.k, y: state.view.y + dy / state.view.k });
      save();
    }
  }, { capture: true, passive: false });

  const canvas = {
    element, before: null, front,
    /** Scrolls a pane into view. */
    reveal(id) {
      const f = frames[id];
      if (!f || !element.isConnected) return;
      const { x, y, k } = state.view;
      const next = { x: reveal(f.x, f.x + f.w, x, element.clientWidth / k), y: reveal(f.y, f.y + f.h, y, element.clientHeight / k) };
      if (next.x !== x || next.y !== y) { move(next); save(); } else if (!map.classList.contains('faded')) drawMap();
    },
    /** Shows every pane, and goes back the next time. */
    overview() {
      if (canvas.before) { move(canvas.before); canvas.before = null; return save(); }
      const all = around(Object.values(frames));
      const before = { ...state.view };
      const k = Math.min(1, Math.max(SCALE.min, Math.min(element.clientWidth / (all.w + 80), element.clientHeight / (all.h + 80))));
      move({ k, x: all.x + all.w / 2 - element.clientWidth / k / 2, y: all.y + all.h / 2 - element.clientHeight / k / 2 });
      canvas.before = before;
      save();
    },
    zoomBy: (factor) => zoomAt(state.view.k * factor),
    zoomReset: () => zoomAt(1),
    arrange(command) {
      Object.assign(frames, arrange(command, frames, workspace.pane));
      putAll();
      for (const id of holders.keys()) fitted(id);
      showMap();
      save();
    },
  };
  canvases.set(workspace.id, canvas);
  putAll();
  move({}, { quiet: true });
  return element;
}

/**
 * Has a terminal place the mouse right while it is drawn larger or smaller:
 * xterm measures in unscaled pixels.
 */
export function scaleMouse(term) {
  const mouse = term._core?._mouseService;
  if (!mouse || mouse.scaled) return;
  mouse.scaled = true;
  for (const name of ['getCoords', 'getMouseReportCoords']) {
    const plain = mouse[name].bind(mouse);
    mouse[name] = (event, element, ...rest) => {
      const box = element.getBoundingClientRect();
      const scale = element.offsetWidth ? box.width / element.offsetWidth : 1;
      if (Math.abs(scale - 1) < 0.001) return plain(event, element, ...rest);
      return plain({ clientX: box.left + (event.clientX - box.left) / scale, clientY: box.top + (event.clientY - box.top) / scale }, element, ...rest);
    };
  }
}
