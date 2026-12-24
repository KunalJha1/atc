// Dragging a tab: along its bar, into another pane, to a pane's edge to split
// it, or onto a workspace in the sidebar. It follows the pointer itself: picking
// a tab redraws the panes, which would end a drag the browser runs.
import { el } from './dom.js';

const EDGE = 0.25;

/** Where a drop at (x, y) goes, and the box that shows it. */
function targetAt(x, y) {
  const over = document.elementFromPoint(x, y);
  const row = over?.closest('.workspace');
  if (row) return { workspace: row.dataset.workspace, box: row.getBoundingClientRect() };
  const pane = over?.closest('.pane');
  if (!pane) return null;
  const id = pane.dataset.id;
  if (over.closest('.bar')) {
    const tabs = [...pane.querySelectorAll('.tab')];
    const index = tabs.filter((tab) => { const box = tab.getBoundingClientRect(); return x > box.x + box.width / 2; }).length;
    const box = (tabs[index] || tabs.at(-1)).getBoundingClientRect();
    return { pane: id, index, box: { x: (tabs[index] ? box.x : box.right) - 1, y: box.y, width: 2, height: box.height } };
  }
  const box = pane.querySelector('.body').getBoundingClientRect();
  const across = (x - box.x) / box.width;
  const down = (y - box.y) / box.height;
  const [near, side] = [[across, 'left'], [1 - across, 'right'], [down, 'up'], [1 - down, 'down']].sort((a, b) => a[0] - b[0])[0];
  if (near > EDGE) return { pane: id, box };
  const half = { x: box.x, y: box.y, width: box.width, height: box.height };
  if (side === 'left' || side === 'right') half.width /= 2; else half.height /= 2;
  if (side === 'right') half.x += half.width;
  if (side === 'down') half.y += half.height;
  return { pane: id, side, box: half };
}

/** Follows a press on a tab; calls `drop(target)` if it becomes a drag. */
export function followTab(down, label, drop) {
  let ghost = null;
  let mark = null;
  let target = null;
  const move = (event) => {
    if (!ghost) {
      if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 6) return;
      ghost = el('div', { className: 'tab-ghost', textContent: label });
      mark = el('div', { className: 'drop-mark', hidden: true });
      document.body.append(mark, ghost);
    }
    ghost.style.translate = `${event.clientX + 10}px ${event.clientY + 10}px`;
    target = targetAt(event.clientX, event.clientY);
    mark.hidden = !target;
    if (!target) return;
    const { x, y, width, height } = target.box;
    Object.assign(mark.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
  };
  const end = (event) => {
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', end, true);
    window.removeEventListener('pointercancel', end, true);
    window.removeEventListener('keydown', cancel, true);
    ghost?.remove();
    mark?.remove();
    if (ghost && target && event.type === 'pointerup') drop(target);
  };
  const cancel = (event) => { if (event.key === 'Escape' && ghost) { event.stopPropagation(); event.preventDefault(); end(event); } };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', end, true);
  window.addEventListener('pointercancel', end, true);
  window.addEventListener('keydown', cancel, true);
}
